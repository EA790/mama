//! The native Studio screen: immediate-mode layout, real interaction, real paint.
//!
//! Phase A2 Parity: mirrors the exact 6-page Studio workbench navigation
//! (`Viewport`, `Modeling`, `Animation`, `Files`, `Terminal`, `CodeEditor`) in
//! egui so `ui_host = "native"` is truthful on both Desktop X11 and Android JNI.
//!
//! One frame does four things: lay out with egui, capture any edits into the
//! `Session` + `Workbench`, tessellate, and paint. Nothing is deferred to a
//! second thread, so a frame either completes or returns an error the host can
//! log.

use std::collections::HashMap;
use std::time::Instant;

use egui::{Align, Color32, Layout, Rect, RichText, Sense, Stroke};

use crate::{paint::{PaintStats, Painter}, theme::{metrics, Theme}, view::StudioView};
use tsbe_studio::studio_session::Session;
use tsbe_studio::workbench::{parse_args, Workbench};

/// The 6 canonical Studio workbench pages, mirrored 1:1 with the React shell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Viewport,
    Modeling,
    Animation,
    Files,
    Terminal,
    CodeEditor,
}

impl Page {
    pub const ALL: [Page; 6] = [
        Page::Viewport,
        Page::Modeling,
        Page::Animation,
        Page::Files,
        Page::Terminal,
        Page::CodeEditor,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Page::Viewport => "Viewport",
            Page::Modeling => "Modeling",
            Page::Animation => "Animation",
            Page::Files => "Files",
            Page::Terminal => "Terminal",
            Page::CodeEditor => "Code Editor",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Page::Viewport => "VP",
            Page::Modeling => "MD",
            Page::Animation => "AN",
            Page::Files => "FS",
            Page::Terminal => "TM",
            Page::CodeEditor => "CD",
        }
    }

    pub fn from_slot(slot: usize) -> Option<Page> {
        Page::ALL.get(slot).copied()
    }

    pub fn index(self) -> usize {
        Page::ALL.iter().position(|p| *p == self).unwrap_or(0)
    }

    pub fn next(self) -> Page {
        Page::ALL[(self.index() + 1) % Page::ALL.len()]
    }

    pub fn prev(self) -> Page {
        Page::ALL[(self.index() + Page::ALL.len() - 1) % Page::ALL.len()]
    }
}

/// One painted frame, ready for a window or for an image test.
#[derive(Clone, Debug)]
pub struct NativeFrame {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
    pub stats: PaintStats,
    pub view: StudioView,
    /// Why the frame is empty, if it is. Empty otherwise.
    pub error: Option<String>,
    pub duration_ms: f32,
}

impl NativeFrame {
    pub fn is_blank(&self) -> bool {
        self.pixels.is_empty()
    }

    /// Distinct colours in the frame. A blank screen has one; a real one has
    /// text, borders and a viewport, so this is a cheap "did we draw?" probe.
    pub fn colour_count(&self) -> usize {
        let mut seen = std::collections::HashSet::new();
        for chunk in self.pixels.chunks_exact(4) {
            seen.insert([chunk[0], chunk[1], chunk[2]]);
        }
        seen.len()
    }

    /// Reads an RGBA pixel, or black outside the frame.
    pub fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        if x >= self.width || y >= self.height {
            return [0, 0, 0, 255];
        }
        let at = (y * self.width + x) * 4;
        [self.pixels[at], self.pixels[at + 1], self.pixels[at + 2], self.pixels[at + 3]]
    }
}

pub struct NativeShell {
    pub session: Session,
    pub workbench: Workbench,
    pub page: Page,
    pub terminal_input: String,
    pub active_file: String,
    pub play_in_editor: bool,
    theme: Theme,
    ctx: egui::Context,
    painter: Painter,
    yaw: f32,
    pitch: f32,
    distance: f32,
    /// Hierarchy rows from the last frame, for hit-testing from a host that
    /// delivers a pointer without egui's widget state (and for tests).
    rows: HashMap<u32, Rect>,
    last_error: Option<String>,
}

impl NativeShell {
    pub fn new(session: Session) -> NativeShell {
        let ctx = egui::Context::default();
        ctx.set_style(Theme::DARK.egui_style());
        NativeShell {
            session,
            workbench: Workbench::new(),
            page: Page::Viewport,
            terminal_input: String::new(),
            active_file: "Scripts/setup.wb".to_string(),
            play_in_editor: false,
            theme: Theme::DARK,
            ctx,
            painter: Painter::new(),
            yaw: 0.72,
            pitch: 0.42,
            distance: 6.0,
            rows: HashMap::new(),
            last_error: None,
        }
    }

    pub fn with_session<F>(&mut self, apply: F)
    where
        F: FnOnce(&mut Session),
    {
        apply(&mut self.session);
    }

    pub fn set_page(&mut self, page: Page) {
        self.page = page;
    }

    pub fn select(&mut self, id: u32) -> bool {
        if self.session.scene.find(id).is_some() {
            self.session.selection = Some(id);
            true
        } else {
            false
        }
    }

    /// Execute a command directly against the live `Session` (Terminal page parity).
    pub fn run_terminal_command(&mut self, line: &str) -> Result<String, String> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let result = self.session.run_command(trimmed);
        match &result {
            Ok(out) => self.session.log("info", format!("$ {trimmed} -> {out}")),
            Err(err) => self.session.log("error", format!("$ {trimmed} -> {err}")),
        }
        result
    }

    /// Where the hierarchy row for `id` was drawn, in pixels.
    pub fn row_rect(&self, id: u32) -> Option<Rect> {
        self.rows.get(&id).copied()
    }

    /// Every hierarchy row with its last painted rectangle, for hit-testing by
    /// a host that delivers pointer events outside egui.
    pub fn row_rects(&self) -> Vec<(u32, Rect)> {
        self.rows.iter().map(|(id, rect)| (*id, *rect)).collect()
    }

    pub fn last_error(&self) -> Option<&str> {
        self.last_error.as_deref()
    }

    /// Paints one frame at `width` × `height` device pixels.
    pub fn frame(&mut self, width: usize, height: usize) -> NativeFrame {
        let started = Instant::now();
        let width = width.clamp(240, 8192);
        let height = height.clamp(180, 8192);
        let size = egui::vec2(width as f32, height as f32);

        let mut input = egui::RawInput {
            screen_rect: Some(Rect::from_min_size(egui::Pos2::ZERO, size)),
            ..Default::default()
        };
        input.time = Some(started.elapsed().as_secs_f64());

        let ctx = self.ctx.clone();
        let rows = &mut self.rows;
        let session = &mut self.session;
        let workbench = &mut self.workbench;
        let page = &mut self.page;
        let terminal_input = &mut self.terminal_input;
        let active_file = &mut self.active_file;
        let play_in_editor = &mut self.play_in_editor;
        let theme = self.theme;
        let (yaw, pitch, distance) = (&mut self.yaw, &mut self.pitch, &mut self.distance);

        let output = ctx.run(input, |ctx| {
            ctx.set_style(theme.egui_style());
            top_bar(ctx, session, page, play_in_editor, &theme);
            status_bar(ctx, session, *page, &theme);
            rail(ctx, page, &theme);
            match *page {
                Page::Viewport => {
                    hierarchy_panel(ctx, session, &theme, rows, false);
                    viewport(ctx, session, &theme, yaw, pitch, distance, *play_in_editor);
                }
                Page::Modeling => {
                    modeling_panel(ctx, session, workbench, &theme, rows);
                    viewport(ctx, session, &theme, yaw, pitch, distance, *play_in_editor);
                }
                Page::Animation => {
                    animation_panel(ctx, workbench, &theme);
                    viewport(ctx, session, &theme, yaw, pitch, distance, *play_in_editor);
                }
                Page::Files => {
                    files_panel(ctx, workbench, active_file, page, &theme);
                }
                Page::Terminal => {
                    terminal_panel(ctx, session, workbench, terminal_input, &theme);
                }
                Page::CodeEditor => {
                    code_editor_panel(ctx, session, workbench, active_file, &theme);
                }
            }
        });

        let uploads = match self.painter.apply_textures(&output.textures_delta) {
            Ok(count) => count,
            Err(error) => {
                self.last_error = Some(format!("texture upload failed: {error}"));
                0
            }
        };

        let shapes = ctx.tessellate(output.shapes, output.pixels_per_point);
        let stats = self.painter.paint(&shapes, width, height, theme.background);
        let mut view = StudioView::capture(&self.session);
        view.frame_ms = started.elapsed().as_secs_f32() * 1000.0;
        if let Some(error) = &self.last_error {
            view.renderer_note = error.clone();
        }

        NativeFrame {
            width,
            height,
            pixels: self.painter.pixels().to_vec(),
            stats: PaintStats { textures: uploads as u32, ..stats },
            view,
            error: self.last_error.clone(),
            duration_ms: started.elapsed().as_secs_f32() * 1000.0,
        }
    }
}

fn top_bar(
    ctx: &egui::Context,
    session: &Session,
    page: &mut Page,
    play_in_editor: &mut bool,
    theme: &Theme,
) {
    egui::TopBottomPanel::top("tsbe-top")
        .exact_height(metrics::TOP_BAR)
        .frame(egui::Frame::none().fill(theme.surface))
        .show(ctx, |ui| {
            ui.horizontal_centered(|ui| {
                ui.add_space(10.0);
                ui.label(RichText::new("TSBE").strong().size(13.0));
                ui.add_space(4.0);
                ui.label(RichText::new("STUDIO").size(10.0).color(theme.secondary));
                ui.add_space(10.0);
                // 6-page workbench switcher mirrored in top bar as well as left rail
                for entry in Page::ALL {
                    let active = *page == entry;
                    let button = egui::Button::new(
                        RichText::new(entry.title())
                            .size(11.0)
                            .color(if active { theme.text } else { theme.secondary }),
                    )
                    .fill(if active { theme.elevated } else { theme.surface })
                    .stroke(Stroke::new(
                        1.0,
                        if active { theme.accent } else { Color32::TRANSPARENT },
                    ));
                    if ui.add(button).clicked() {
                        *page = entry;
                    }
                }
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.add_space(10.0);
                    let host = egui::Frame::none()
                        .fill(theme.elevated)
                        .rounding(metrics::RADIUS)
                        .inner_margin(egui::Margin::symmetric(8.0, 3.0))
                        .show(ui, |ui| {
                            ui.label(RichText::new("Native · egui").size(11.0).color(theme.text));
                        });
                    host.response.on_hover_text(
                        "6-page Studio workbench drawn by the Rust native host",
                    );
                    ui.add_space(6.0);
                    let pie_label = if *play_in_editor { "Stop PIE" } else { "Play" };
                    let pie_btn = egui::Button::new(
                        RichText::new(pie_label).size(11.0).color(if *play_in_editor {
                            theme.accent
                        } else {
                            theme.text
                        }),
                    )
                    .fill(theme.elevated)
                    .stroke(Stroke::new(
                        1.0,
                        if *play_in_editor { theme.accent } else { theme.border },
                    ));
                    if ui.add(pie_btn).clicked() {
                        *play_in_editor = !*play_in_editor;
                    }
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(format!(
                            "{}{}",
                            session.name,
                            if session.dirty { " *" } else { "" }
                        ))
                        .size(11.0)
                        .color(theme.secondary),
                    );
                });
            });
        });
}

fn status_bar(ctx: &egui::Context, session: &Session, page: Page, theme: &Theme) {
    let view = StudioView::capture(session);
    egui::TopBottomPanel::bottom("tsbe-status")
        .exact_height(metrics::STATUS_BAR)
        .frame(egui::Frame::none().fill(theme.surface))
        .show(ctx, |ui| {
            ui.horizontal_centered(|ui| {
                ui.add_space(10.0);
                ui.label(
                    RichText::new(format!("{} · {}", page.title(), view.status_line()))
                        .size(11.0)
                        .color(theme.secondary),
                );
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.add_space(10.0);
                    ui.label(
                        RichText::new(format!("native 6-page v{}", env!("CARGO_PKG_VERSION")))
                            .size(11.0)
                            .color(theme.secondary),
                    );
                });
            });
        });
}

fn rail(ctx: &egui::Context, page: &mut Page, theme: &Theme) {
    egui::SidePanel::left("tsbe-rail")
        .exact_width(metrics::RAIL)
        .resizable(false)
        .frame(egui::Frame::none().fill(theme.surface))
        .show(ctx, |ui| {
            ui.add_space(8.0);
            for entry in Page::ALL {
                let active = *page == entry;
                let text = RichText::new(entry.short_label())
                    .size(11.0)
                    .monospace()
                    .color(if active { theme.accent } else { theme.secondary });
                let button = egui::Button::new(text)
                    .frame(true)
                    .fill(if active { theme.elevated } else { theme.surface })
                    .stroke(Stroke::new(
                        if active { 2.0_f32 } else { 0.0_f32 },
                        if active { theme.accent } else { Color32::TRANSPARENT },
                    ));
                let response = ui.add_sized([32.0, 32.0], button);
                if response.clicked() {
                    *page = entry;
                }
                response.on_hover_text(entry.title());
            }
        });
}

fn hierarchy_panel(
    ctx: &egui::Context,
    session: &mut Session,
    theme: &Theme,
    rows: &mut HashMap<u32, Rect>,
    show_material: bool,
) {
    egui::SidePanel::left("tsbe-props")
        .exact_width(metrics::HIERARCHY)
        .resizable(false)
        .frame(egui::Frame::none().fill(theme.background).inner_margin(egui::Margin::same(8.0)))
        .show(ctx, |ui| {
            ui.label(RichText::new("HIERARCHY").size(10.0).color(theme.secondary));
            ui.add_space(2.0);
            rows.clear();
            let ids = session.scene.nodes.iter().map(|n| n.id).collect::<Vec<_>>();
            egui::ScrollArea::vertical().max_height(220.0).show(ui, |ui| {
                for id in ids {
                    let (name, kind, visible) = match session.scene.find(id) {
                        Some(node) => (node.name.clone(), session.kind_of(id), node.visible),
                        None => continue,
                    };
                    let selected = session.selection == Some(id);
                    let label = format!(
                        "{} {}",
                        match kind {
                            "mesh" => "#",
                            "light" => "*",
                            "camera" => "()",
                            _ => "-",
                        },
                        name
                    );
                    let text = RichText::new(label).size(12.0).color(if visible {
                        theme.text
                    } else {
                        theme.secondary
                    });
                    let button = egui::Button::new(text)
                        .frame(true)
                        .fill(if selected { theme.elevated } else { theme.background })
                        .stroke(Stroke::new(
                            if selected { 1.0_f32 } else { 0.0_f32 },
                            if selected { theme.accent } else { Color32::TRANSPARENT },
                        ));
                    let response = ui.add_sized([ui.available_width(), 22.0], button);
                    rows.insert(id, response.rect);
                    if response.clicked() {
                        session.selection = Some(id);
                    }
                }
            });

            ui.add_space(8.0);
            ui.horizontal(|ui| {
                if ui.button("+ Mesh").clicked() {
                    session.add_node("mesh");
                }
                if ui.button("+ Light").clicked() {
                    session.add_node("light");
                }
            });
            ui.add_space(6.0);
            if let Some(id) = session.selection {
                if ui.button("Toggle visible").clicked() {
                    if let Some(node) = session.scene.find_mut(id) {
                        node.visible = !node.visible;
                        session.dirty = true;
                    }
                }
            }
            ui.separator();
            inspector(ui, session, theme);
            if show_material {
                material_editor(ui, session, theme);
            }
        });
}

fn modeling_panel(
    ctx: &egui::Context,
    session: &mut Session,
    workbench: &mut Workbench,
    theme: &Theme,
    rows: &mut HashMap<u32, Rect>,
) {
    hierarchy_panel(ctx, session, theme, rows, true);
    egui::SidePanel::right("tsbe-modeling")
        .exact_width(metrics::INSPECTOR)
        .resizable(false)
        .frame(egui::Frame::none().fill(theme.surface).inner_margin(egui::Margin::same(8.0)))
        .show(ctx, |ui| {
            ui.label(RichText::new("MODELING WORKBENCH").size(10.0).color(theme.secondary));
            ui.add_space(4.0);
            ui.horizontal_wrapped(|ui| {
                for prim in ["cube", "sphere", "cylinder", "torus"] {
                    if ui.button(prim).clicked() {
                        let args = parse_args(&format!("{{\"kind\":\"{prim}\",\"size\":1.0}}"));
                        let _ = workbench.model.exec("mesh", "primitive", &args);
                    }
                }
            });
            ui.add_space(6.0);
            ui.label(
                RichText::new(format!(
                    "Mesh: {} verts · {} faces · UV: {}",
                    workbench.model.mesh.positions.len(),
                    workbench.model.mesh.faces.len(),
                    workbench.model.uv_mode
                ))
                .size(11.0)
                .monospace()
                .color(theme.secondary),
            );
            ui.add_space(6.0);
            if ui.button("Apply Workbench Mesh to Scene").clicked() {
                let _ = workbench.apply(session);
            }
            ui.separator();
            ui.label(RichText::new("PBR MATERIAL").size(10.0).color(theme.secondary));
            ui.add(egui::Slider::new(&mut workbench.model.mat.metallic, 0.0..=1.0).text("Metallic"));
            ui.add(egui::Slider::new(&mut workbench.model.mat.roughness, 0.0..=1.0).text("Roughness"));
        });
}

fn animation_panel(ctx: &egui::Context, workbench: &mut Workbench, theme: &Theme) {
    egui::SidePanel::left("tsbe-anim")
        .exact_width(metrics::INSPECTOR)
        .resizable(false)
        .frame(egui::Frame::none().fill(theme.surface).inner_margin(egui::Margin::same(8.0)))
        .show(ctx, |ui| {
            ui.label(RichText::new("ANIMATION & RIG").size(10.0).color(theme.secondary));
            ui.add_space(6.0);
            ui.label(
                RichText::new(format!("Rig bones: {}", workbench.anim.rig.bones.len()))
                    .size(12.0)
                    .color(theme.text),
            );
            ui.label(
                RichText::new(format!(
                    "Playhead: {:.2}s",
                    workbench.anim.player.time
                ))
                .size(11.0)
                .monospace()
                .color(theme.accent),
            );
            ui.add_space(6.0);
            if ui.button("Step +1/30s").clicked() {
                let _ = workbench.anim.exec("timeline", "step", &parse_args("{\"dt\":0.0333}"));
            }
            if ui.button("Solve 2-Bone IK").clicked() {
                let _ = workbench.anim.exec(
                    "ik",
                    "two_bone",
                    &parse_args("{\"root\":[0,0,0],\"target\":[0.6,0.3,0],\"pole\":[0,0,1],\"l1\":0.5,\"l2\":0.5}"),
                );
            }
            if ui.button("Load Demo Mocap").clicked() {
                let _ = workbench.anim.exec("mocap", "demo", &parse_args("{}"));
            }
        });
}

fn files_panel(
    ctx: &egui::Context,
    workbench: &mut Workbench,
    active_file: &mut String,
    page: &mut Page,
    theme: &Theme,
) {
    egui::CentralPanel::default()
        .frame(egui::Frame::none().fill(theme.background).inner_margin(egui::Margin::same(12.0)))
        .show(ctx, |ui| {
            ui.label(RichText::new("PROJECT FILES (Rust FsState)").size(11.0).color(theme.secondary));
            ui.add_space(6.0);
            let paths: Vec<String> = workbench.fs.files.keys().cloned().collect();
            egui::ScrollArea::vertical().show(ui, |ui| {
                for path in paths {
                    let selected = *active_file == path;
                    let btn = egui::Button::new(
                        RichText::new(&path).monospace().size(12.0).color(if selected {
                            theme.accent
                        } else {
                            theme.text
                        }),
                    )
                    .fill(if selected { theme.elevated } else { theme.surface });
                    if ui.add_sized([ui.available_width(), 26.0], btn).clicked() {
                        *active_file = path;
                        *page = Page::CodeEditor;
                    }
                }
            });
        });
}

fn terminal_panel(
    ctx: &egui::Context,
    session: &mut Session,
    workbench: &mut Workbench,
    terminal_input: &mut String,
    theme: &Theme,
) {
    egui::CentralPanel::default()
        .frame(egui::Frame::none().fill(theme.background).inner_margin(egui::Margin::same(12.0)))
        .show(ctx, |ui| {
            ui.label(RichText::new("TERMINAL (Session::run_command)").size(11.0).color(theme.secondary));
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                let resp = ui.text_edit_singleline(terminal_input);
                if ui.button("Run").clicked()
                    || (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
                {
                    let line = terminal_input.trim().to_string();
                    if !line.is_empty() {
                        let args = parse_args(&format!(
                            "{{\"line\":\"{}\"}}",
                            tsbe_studio::workbench::esc(&line)
                        ));
                        let mut scene = |cmd: &str| session.run_command(cmd);
                        let mut checks = || (1usize, 1usize, 0usize);
                        let _ = workbench.fs.exec("term", "exec", &args, &mut scene, &mut checks);
                        terminal_input.clear();
                    }
                }
            });
            ui.separator();
            egui::ScrollArea::vertical().show(ui, |ui| {
                for line in session.logs.iter().rev().take(80) {
                    let colour = match line.level {
                        "error" => theme.danger,
                        "warn" => theme.warn,
                        _ => theme.secondary,
                    };
                    ui.label(
                        RichText::new(format!("{:<5} {}", line.level, line.text))
                            .size(11.0)
                            .monospace()
                            .color(colour),
                    );
                }
            });
        });
}

fn code_editor_panel(
    ctx: &egui::Context,
    session: &mut Session,
    workbench: &mut Workbench,
    active_file: &mut String,
    theme: &Theme,
) {
    egui::CentralPanel::default()
        .frame(egui::Frame::none().fill(theme.background).inner_margin(egui::Margin::same(12.0)))
        .show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new(format!("CODE EDITOR · {active_file}")).size(11.0).monospace());
                if ui.button("Hot-Reload Sync").clicked() {
                    if let Some(source) = workbench.fs.files.get(active_file).cloned() {
                        for line in source.lines() {
                            let trimmed = line.trim();
                            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                                let _ = session.run_command(trimmed);
                            }
                        }
                        session.log("info", format!("Hot-reloaded {active_file}"));
                    }
                }
            });
            ui.separator();
            if let Some(buf) = workbench.fs.files.get_mut(active_file) {
                egui::ScrollArea::vertical().show(ui, |ui| {
                    ui.add(
                        egui::TextEdit::multiline(buf)
                            .font(egui::TextStyle::Monospace)
                            .desired_width(f32::INFINITY),
                    );
                });
            } else {
                ui.label(
                    RichText::new("Select a file from Files to edit")
                        .size(12.0)
                        .color(theme.secondary),
                );
            }
        });
}

fn inspector(ui: &mut egui::Ui, session: &mut Session, theme: &Theme) {
    ui.label(RichText::new("INSPECTOR").size(10.0).color(theme.secondary));
    let Some(id) = session.selection else {
        ui.label(RichText::new("Nothing selected").size(11.0).color(theme.secondary));
        return;
    };
    let (name, translation, scale) = match session.scene.find(id) {
        Some(node) => (node.name.clone(), node.translation, node.scale),
        None => {
            ui.label(RichText::new("Selection is stale").size(11.0).color(theme.danger));
            return;
        }
    };

    ui.label(RichText::new(&name).size(13.0).strong());
    ui.label(RichText::new(session.kind_of(id)).size(11.0).color(theme.secondary));

    let mut translation = translation;
    ui.horizontal(|ui| {
        ui.label(RichText::new("X").size(11.0).color(theme.secondary));
        let x = ui.add(egui::DragValue::new(&mut translation[0]).speed(0.01));
        ui.label(RichText::new("Y").size(11.0).color(theme.secondary));
        let y = ui.add(egui::DragValue::new(&mut translation[1]).speed(0.01));
        ui.label(RichText::new("Z").size(11.0).color(theme.secondary));
        let z = ui.add(egui::DragValue::new(&mut translation[2]).speed(0.01));
        if x.changed() || y.changed() || z.changed() {
            if let Some(node) = session.scene.find_mut(id) {
                node.translation = translation;
                session.dirty = true;
            }
        }
    });

    let mut scale = scale;
    ui.horizontal(|ui| {
        ui.label(RichText::new("Scale").size(11.0).color(theme.secondary));
        let changed = ui
            .add(egui::DragValue::new(&mut scale[0]).speed(0.01).range(0.01..=100.0))
            .changed()
            | ui.add(egui::DragValue::new(&mut scale[1]).speed(0.01).range(0.01..=100.0))
                .changed()
            | ui.add(egui::DragValue::new(&mut scale[2]).speed(0.01).range(0.01..=100.0))
                .changed();
        if changed {
            if let Some(node) = session.scene.find_mut(id) {
                node.scale = scale;
                session.dirty = true;
            }
        }
    });

    if let Some(mesh) = session.meshes.get(&id) {
        ui.label(
            RichText::new(format!(
                "{} verts · {} faces",
                mesh.positions.len(),
                mesh.faces.len()
            ))
            .size(11.0)
            .color(theme.secondary),
        );
    }
}

fn material_editor(ui: &mut egui::Ui, session: &mut Session, theme: &Theme) {
    let Some(id) = session.selection else {
        return;
    };
    if !session.materials.contains_key(&id) {
        return;
    }
    ui.separator();
    ui.label(RichText::new("MATERIAL").size(10.0).color(theme.secondary));
    let mut material = session.materials.get(&id).copied().unwrap_or_default();
    let mut changed = false;
    ui.horizontal(|ui| {
        ui.label(RichText::new("R").size(11.0).color(theme.secondary));
        changed |= ui
            .add(egui::DragValue::new(&mut material.albedo[0]).speed(0.005).range(0.0..=1.0))
            .changed();
        ui.label(RichText::new("G").size(11.0).color(theme.secondary));
        changed |= ui
            .add(egui::DragValue::new(&mut material.albedo[1]).speed(0.005).range(0.0..=1.0))
            .changed();
        ui.label(RichText::new("B").size(11.0).color(theme.secondary));
        changed |= ui
            .add(egui::DragValue::new(&mut material.albedo[2]).speed(0.005).range(0.0..=1.0))
            .changed();
    });
    changed |= ui
        .add(egui::Slider::new(&mut material.metallic, 0.0..=1.0).text("Metallic"))
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut material.roughness, 0.0..=1.0).text("Roughness"))
        .changed();
    if changed {
        session.materials.insert(id, material);
        session.dirty = true;
    }
}

fn viewport(
    ctx: &egui::Context,
    session: &mut Session,
    theme: &Theme,
    yaw: &mut f32,
    pitch: &mut f32,
    distance: &mut f32,
    play_in_editor: bool,
) {
    egui::CentralPanel::default()
        .frame(egui::Frame::none().fill(theme.background).inner_margin(egui::Margin::ZERO))
        .show(ctx, |ui| {
            let rect = ui.available_rect_before_wrap();
            let response = ui.allocate_rect(rect, Sense::click_and_drag());
            if response.dragged() {
                *yaw -= response.drag_delta().x * 0.01;
                *pitch = (*pitch + response.drag_delta().y * 0.01).clamp(-1.35, 1.45);
            }
            if response.hovered() {
                let scroll = ctx.input(|i| i.smooth_scroll_delta.y);
                if scroll.abs() > 0.0 {
                    *distance = (*distance * (1.0 - scroll * 0.002)).clamp(1.5, 60.0);
                }
            }
            if play_in_editor {
                *yaw += 0.015;
            }

            let painter = ui.painter_at(rect);
            draw_grid(&painter, rect, *yaw, *pitch, *distance, theme);
            for node in &session.scene.nodes {
                if !node.visible {
                    continue;
                }
                let selected = session.selection == Some(node.id);
                let positions = session
                    .meshes
                    .get(&node.id)
                    .map(|mesh| bounds(&mesh.positions))
                    .unwrap_or(([-0.2, 0.0, -0.2], [0.2, 0.4, 0.2]));
                draw_box(
                    &painter,
                    rect,
                    (node.translation, node.scale),
                    positions,
                    *yaw,
                    *pitch,
                    *distance,
                    if selected { theme.accent } else { theme.border },
                );
            }
            let tag = if play_in_editor {
                "PERSPECTIVE · native · PIE ACTIVE"
            } else {
                "PERSPECTIVE · native"
            };
            ui.painter().text(
                rect.left_top() + egui::vec2(10.0, 8.0),
                egui::Align2::LEFT_TOP,
                tag,
                egui::FontId::monospace(10.0),
                if play_in_editor { theme.accent } else { theme.secondary },
            );
        });
}

type Bounds = ([f32; 3], [f32; 3]);

fn bounds(positions: &[tsbe_studio::scene::Vec3]) -> Bounds {
    let mut min = [f32::MAX; 3];
    let mut max = [f32::MIN; 3];
    for point in positions {
        for axis in 0..3 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    if min[0] > max[0] {
        ([-0.5; 3], [0.5; 3])
    } else {
        (min, max)
    }
}

fn project(
    point: [f32; 3],
    rect: Rect,
    yaw: f32,
    pitch: f32,
    distance: f32,
) -> Option<egui::Pos2> {
    let target = [0.0f32, 1.0, 0.0];
    let relative = [point[0] - target[0], point[1] - target[1], point[2] - target[2]];
    let (sy, cy) = yaw.sin_cos();
    let x = relative[0] * cy - relative[2] * sy;
    let z = relative[0] * sy + relative[2] * cy;
    let (sp, cp) = pitch.sin_cos();
    let y = relative[1] * cp - z * sp;
    let depth = relative[1] * sp + z * cp + distance;
    if depth <= 0.05 {
        return None;
    }
    let fov = 45.0f32.to_radians();
    let focal = 1.0 / (fov * 0.5).tan();
    let aspect = if rect.height() > 0.0 { rect.width() / rect.height() } else { 1.0 };
    let nx = (x * focal / aspect) / depth;
    let ny = (y * focal) / depth;
    Some(egui::pos2(
        rect.center().x + nx * rect.height() * 0.5,
        rect.center().y - ny * rect.height() * 0.5,
    ))
}

fn draw_grid(
    painter: &egui::Painter,
    rect: Rect,
    yaw: f32,
    pitch: f32,
    distance: f32,
    theme: &Theme,
) {
    let minor = Stroke::new(1.0, theme.border);
    let major = Stroke::new(1.0, theme.elevated);
    for i in -12..=12 {
        let p = i as f32;
        let stroke = if i % 5 == 0 { major } else { minor };
        if let (Some(a), Some(b)) = (
            project([p, 0.0, -12.0], rect, yaw, pitch, distance),
            project([p, 0.0, 12.0], rect, yaw, pitch, distance),
        ) {
            painter.line_segment([a, b], stroke);
        }
        if let (Some(a), Some(b)) = (
            project([-12.0, 0.0, p], rect, yaw, pitch, distance),
            project([12.0, 0.0, p], rect, yaw, pitch, distance),
        ) {
            painter.line_segment([a, b], stroke);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_box(
    painter: &egui::Painter,
    rect: Rect,
    transform: ([f32; 3], [f32; 3]),
    bounds: Bounds,
    yaw: f32,
    pitch: f32,
    distance: f32,
    colour: Color32,
) {
    let (translation, scale) = transform;
    let mut corners = [[0.0f32; 3]; 8];
    for (index, corner) in corners.iter_mut().enumerate() {
        for axis in 0..3 {
            let low = bounds.0[axis];
            let high = bounds.1[axis];
            let value = if (index >> axis) & 1 == 0 { low } else { high };
            corner[axis] = value * scale[axis] + translation[axis];
        }
    }
    const EDGES: [(usize, usize); 12] = [
        (0, 1), (1, 3), (3, 2), (2, 0),
        (4, 5), (5, 7), (7, 6), (6, 4),
        (0, 4), (1, 5), (2, 6), (3, 7),
    ];
    let stroke = Stroke::new(1.0, colour);
    for (a, b) in EDGES {
        if let (Some(from), Some(to)) = (
            project(corners[a], rect, yaw, pitch, distance),
            project(corners[b], rect, yaw, pitch, distance),
        ) {
            painter.line_segment([from, to], stroke);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn six_page_navigation_mirrors_studio_workbench() {
        assert_eq!(Page::ALL.len(), 6);
        assert_eq!(Page::Viewport.next(), Page::Modeling);
        assert_eq!(Page::Modeling.next(), Page::Animation);
        assert_eq!(Page::Animation.next(), Page::Files);
        assert_eq!(Page::Files.next(), Page::Terminal);
        assert_eq!(Page::Terminal.next(), Page::CodeEditor);
        assert_eq!(Page::CodeEditor.next(), Page::Viewport);
        assert_eq!(Page::Viewport.prev(), Page::CodeEditor);
    }

    #[test]
    fn every_native_page_paints_a_non_blank_frame() {
        let mut shell = NativeShell::new(Session::new_project("SixPages"));
        for page in Page::ALL {
            shell.set_page(page);
            let frame = shell.frame(960, 600);
            assert!(!frame.is_blank(), "{page:?} painted a blank frame");
            assert!(frame.colour_count() >= 4, "{page:?} too few colours");
        }
    }
}
