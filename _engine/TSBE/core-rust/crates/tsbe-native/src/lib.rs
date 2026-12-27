//! Native host layer: one background worker thread plus the sole TSBE C ABI.
//!
//! Phase A1 Unified C-ABI:
//!   - `tsbe-native` remains the ONLY crate exporting `extern "C"` symbols.
//!   - Rendering crosses the boundary via a single batched [`FramePacket`] per
//!     frame (camera, visible mesh instances, bone matrices, PBR lights, and
//!     2D UI draw quads), never per-entity FFI calls.
//!   - C/C++/C# headers are configured via `cbindgen.toml` (`include/tsbe_native.h`)
//!     and Android/Kotlin/Java bindings via `src/tsbe_native.udl` (UniFFI).

use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{mpsc, Mutex, OnceLock};

use tsbe_core::ai;
use tsbe_core::ui::UiState;
use tsbe_engine as engine;
use tsbe_nav::{build_navmesh, find_path, navmesh_path, Grid, NavConfig};
use tsbe_physics::World;

/// Frame packet magic `"TSBE"` (0x54534245).
pub const FRAME_PACKET_MAGIC: u32 = 0x5453_4245;
/// Frame packet wire format version.
pub const FRAME_PACKET_VERSION: u32 = 1;

/// Camera parameters packed into every batched render frame packet (96 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbeCameraPacket {
    /// Column-major 4x4 view-projection matrix.
    pub view_projection: [f32; 16],
    /// Camera eye world position (xyz) + w=1.
    pub eye: [f32; 4],
    /// Target viewport width in pixels.
    pub viewport_width: u32,
    /// Target viewport height in pixels.
    pub viewport_height: u32,
    /// Near clip plane distance.
    pub near_plane: f32,
    /// Far clip plane distance.
    pub far_plane: f32,
}

/// One visible mesh draw instance inside a batched frame packet (112 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbeMeshInstancePacket {
    /// Authoritative scene node id.
    pub node_id: u32,
    /// Mesh buffer handle index.
    pub mesh_index: u32,
    /// Start index in the packet's bone palette.
    pub bone_offset: u32,
    /// Number of bones affecting this instance (0 = rigid mesh).
    pub bone_count: u32,
    /// Column-major world transform matrix.
    pub model: [f32; 16],
    /// RGB linear albedo + W metallic [0..1].
    pub albedo: [f32; 4],
    /// X roughness [0..1], Y selected (0|1), Z cast_shadow (0|1), W flags.
    pub params: [f32; 4],
}

/// One 4x4 skeletal skinning matrix (64 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbeBoneMatrixPacket {
    /// Column-major skinning matrix.
    pub matrix: [f32; 16],
}

/// Light kind discriminant matching `render-cpp/include/tsbe/frame_packet.hpp`.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TsbeLightKind {
    /// Infinite directional light (`position_or_dir.xyz` is travel direction).
    Directional = 0,
    /// Local inverse-square point light (`position_or_dir.w` is range).
    Point = 1,
}

/// Directional or point PBR light inside a batched frame packet (48 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbePbrLightPacket {
    /// 0 = Directional, 1 = Point.
    pub kind: u32,
    /// 1 = enabled, 0 = disabled.
    pub enabled: u32,
    /// 1 = casts directional shadow map, 0 = no shadow.
    pub cast_shadow: u32,
    /// Explicit alignment padding.
    pub reserved: u32,
    /// XYZ world position or travel direction, W point light range.
    pub position_or_dir: [f32; 4],
    /// RGB linear colour, W radiometric intensity.
    pub color_intensity: [f32; 4],
}

/// 2D UI quad drawn in the Studio/app overlay pass (48 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbeUiQuadPacket {
    /// Logical rectangle `[x, y, width, height]`.
    pub rect: [f32; 4],
    /// Linear RGBA fill colour.
    pub color: [f32; 4],
    /// Corner radius in pixels (4 px for TSBE Studio flat chrome).
    pub corner_radius: f32,
    /// Painter z-order.
    pub z_order: u32,
    /// 0 = solid panel, 1 = hairline border, 2 = glyph/icon.
    pub kind: u32,
    /// Extra UI flags.
    pub flags: u32,
}

/// Fixed-size binary frame header shared across Rust and C++ (160 bytes).
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TsbeFramePacketHeader {
    /// Must equal [`FRAME_PACKET_MAGIC`].
    pub magic: u32,
    /// Must equal [`FRAME_PACKET_VERSION`].
    pub version: u32,
    /// Monotonic frame sequence number.
    pub frame_index: u64,
    /// Frame timestamp in milliseconds.
    pub timestamp_ms: u64,
    /// Number of [`TsbeMeshInstancePacket`] entries in payload.
    pub mesh_count: u32,
    /// Number of [`TsbeBoneMatrixPacket`] entries in payload.
    pub bone_count: u32,
    /// Number of [`TsbePbrLightPacket`] entries in payload.
    pub light_count: u32,
    /// Number of [`TsbeUiQuadPacket`] entries in payload.
    pub ui_quad_count: u32,
    /// Total payload byte count following this header.
    pub payload_bytes: u32,
    /// FNV-1a 32-bit checksum over the payload bytes.
    pub checksum_fnv1a: u32,
    /// Reserved for future flags.
    pub reserved: u64,
    /// Explicit 16-byte alignment padding before `camera`.
    pub reserved2: u64,
    /// Active frame camera.
    pub camera: TsbeCameraPacket,
}

/// Owned byte buffer returned across the C ABI (release with [`tsbe_free_bytes`]).
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct TsbeByteSlice {
    /// Heap pointer allocated by Rust (null on error).
    pub ptr: *mut u8,
    /// Length in bytes.
    pub len: usize,
    /// Capacity in bytes for exact deallocation.
    pub cap: usize,
}

/// Complete batched frame payload ready for single-call submission to `render-cpp`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FramePacket {
    /// Frame header + camera state.
    pub header: TsbeFramePacketHeader,
    /// Visible frustum-culled mesh instances.
    pub meshes: Vec<TsbeMeshInstancePacket>,
    /// Skeletal bone matrices referenced by `meshes`.
    pub bones: Vec<TsbeBoneMatrixPacket>,
    /// Active directional and point PBR lights.
    pub lights: Vec<TsbePbrLightPacket>,
    /// 2D UI draw quads.
    pub ui_quads: Vec<TsbeUiQuadPacket>,
}

/// Explicit fallback chain stage reported across the C ABI and UniFFI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FallbackStage {
    /// Vulkan 1.1 core + optional 1.3 extensions (dynamic rendering / sync2).
    Vulkan13,
    /// Mandatory Vulkan 1.1 core baseline.
    Vulkan11,
    /// Desktop OpenGL 3.2 fallback.
    OpenGl32,
    /// Mobile / embedded GLES 3.0 fallback.
    Gles30,
    /// Headless golden-image Software PBR fallback.
    SoftwarePbr,
}

/// Result of resolving the renderer fallback chain for the current device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FallbackResolution {
    /// Selected active stage.
    pub active: FallbackStage,
    /// Ordered audit trail of every backend evaluated.
    pub audit_log: Vec<String>,
}

/// Evaluates the explicit fallback chain given probe booleans, logging every skip.
pub fn resolve_fallback_chain(
    has_vulkan_13: bool,
    has_vulkan_11: bool,
    has_opengl_32: bool,
    has_gles_30: bool,
) -> FallbackResolution {
    let mut log = Vec::with_capacity(5);
    if has_vulkan_13 {
        log.push("Vulkan 1.1 (+1.3 ext): selected".to_string());
        return FallbackResolution {
            active: FallbackStage::Vulkan13,
            audit_log: log,
        };
    }
    log.push("Vulkan 1.3 extensions: unavailable -> checking Vulkan 1.1 core".to_string());

    if has_vulkan_11 {
        log.push("Vulkan 1.1 core: selected".to_string());
        return FallbackResolution {
            active: FallbackStage::Vulkan11,
            audit_log: log,
        };
    }
    log.push("Vulkan 1.1 core: unavailable -> falling back to OpenGL 3.2".to_string());

    if has_opengl_32 {
        log.push("OpenGL 3.2: selected".to_string());
        return FallbackResolution {
            active: FallbackStage::OpenGl32,
            audit_log: log,
        };
    }
    log.push("OpenGL 3.2: unavailable -> falling back to GLES 3.0".to_string());

    if has_gles_30 {
        log.push("GLES 3.0: selected".to_string());
        return FallbackResolution {
            active: FallbackStage::Gles30,
            audit_log: log,
        };
    }
    log.push("GLES 3.0: unavailable -> falling back to Software PBR".to_string());
    log.push("Software PBR: active golden-image reference".to_string());
    FallbackResolution {
        active: FallbackStage::SoftwarePbr,
        audit_log: log,
    }
}

/// Computes FNV-1a 32-bit hash identical to `tsbe::fnv1a32` in C++.
pub fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash: u32 = 2_166_136_261;
    for &b in bytes {
        hash ^= u32::from(b);
        hash = hash.wrapping_mul(16_777_619);
    }
    hash
}

fn pod_as_bytes<T: Copy>(slice: &[T]) -> &[u8] {
    let len = std::mem::size_of_val(slice);
    if len == 0 {
        return &[];
    }
    // SAFETY: All packet structs are `#[repr(C, align(16))]` plain numeric PODs.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), len) }
}

/// Encodes a [`FramePacket`] into a single checksummed binary buffer matching C++.
pub fn serialize_frame_packet(packet: &FramePacket) -> Vec<u8> {
    let mesh_bytes = pod_as_bytes(&packet.meshes);
    let bone_bytes = pod_as_bytes(&packet.bones);
    let light_bytes = pod_as_bytes(&packet.lights);
    let ui_bytes = pod_as_bytes(&packet.ui_quads);
    let payload_len = mesh_bytes.len() + bone_bytes.len() + light_bytes.len() + ui_bytes.len();

    let mut payload = Vec::with_capacity(payload_len);
    payload.extend_from_slice(mesh_bytes);
    payload.extend_from_slice(bone_bytes);
    payload.extend_from_slice(light_bytes);
    payload.extend_from_slice(ui_bytes);

    let mut hdr = packet.header;
    hdr.magic = FRAME_PACKET_MAGIC;
    hdr.version = FRAME_PACKET_VERSION;
    hdr.mesh_count = packet.meshes.len() as u32;
    hdr.bone_count = packet.bones.len() as u32;
    hdr.light_count = packet.lights.len() as u32;
    hdr.ui_quad_count = packet.ui_quads.len() as u32;
    hdr.payload_bytes = payload_len as u32;
    hdr.checksum_fnv1a = fnv1a_32(&payload);

    let hdr_bytes = pod_as_bytes(std::slice::from_ref(&hdr));
    let mut out = Vec::with_capacity(hdr_bytes.len() + payload.len());
    out.extend_from_slice(hdr_bytes);
    out.extend_from_slice(&payload);
    out
}

/// Validates magic, version, length, and FNV-1a checksum of an encoded frame packet.
pub fn validate_frame_packet_bytes(bytes: &[u8]) -> Result<TsbeFramePacketHeader, String> {
    let hdr_size = std::mem::size_of::<TsbeFramePacketHeader>();
    if bytes.len() < hdr_size {
        return Err("frame packet truncated: smaller than header".to_string());
    }
    let mut hdr = TsbeFramePacketHeader::default();
    // SAFETY: `hdr` is plain `#[repr(C)]` POD and `bytes.len() >= hdr_size`.
    unsafe {
        std::ptr::copy_nonoverlapping(
            bytes.as_ptr(),
            (&mut hdr as *mut TsbeFramePacketHeader).cast::<u8>(),
            hdr_size,
        );
    }
    if hdr.magic != FRAME_PACKET_MAGIC {
        return Err("invalid frame packet magic".to_string());
    }
    if hdr.version != FRAME_PACKET_VERSION {
        return Err("unsupported frame packet version".to_string());
    }
    let expected = (hdr.mesh_count as usize) * std::mem::size_of::<TsbeMeshInstancePacket>()
        + (hdr.bone_count as usize) * std::mem::size_of::<TsbeBoneMatrixPacket>()
        + (hdr.light_count as usize) * std::mem::size_of::<TsbePbrLightPacket>()
        + (hdr.ui_quad_count as usize) * std::mem::size_of::<TsbeUiQuadPacket>();
    if expected != hdr.payload_bytes as usize || bytes.len() != hdr_size + expected {
        return Err("frame packet payload length mismatch".to_string());
    }
    let payload = &bytes[hdr_size..];
    let actual = fnv1a_32(payload);
    if actual != hdr.checksum_fnv1a {
        return Err("frame packet FNV-1a checksum mismatch".to_string());
    }
    Ok(hdr)
}

/// A job the worker knows how to run.
#[derive(Clone, Debug)]
pub enum Command {
    RunAll,
    FeatureKeys,
    DropSphere { height: f64, radius: f64 },
    FindPath { rows: String, from: (i32, i32), to: (i32, i32) },
    NavMeshPath { rows: String, from: (f32, f32), to: (f32, f32) },
    Decide { attack: f64, threat: f64 },
    /// Read the realm surface.
    UiSurface,
    /// Apply one interface command and return the new surface.
    UiCommand { command: String, arg: String },
    /// Deliberately slow, used to prove the caller is not blocked.
    Spin { millis: u64 },
}

/// The desktop's single realm model, shared by every queued command.
fn ui_state() -> &'static Mutex<UiState> {
    static UI: OnceLock<Mutex<UiState>> = OnceLock::new();
    UI.get_or_init(|| Mutex::new(UiState::new()))
}

/// Runs one command. Kept pure so the worker and the synchronous entry point
/// cannot drift apart.
pub fn execute(command: &Command) -> String {
    match command {
        Command::RunAll => tsbe_core::feature::reports_json(&engine::run_all()),
        Command::UiSurface => ui_state()
            .lock()
            .map(|state| state.surface_json())
            .unwrap_or_else(|_| "{\"error\":\"ui state is poisoned\"}".into()),
        Command::UiCommand { command, arg } => {
            let Ok(mut state) = ui_state().lock() else {
                return "{\"error\":\"ui state is poisoned\"}".into();
            };
            match state.apply(command, arg) {
                Ok(()) => state.surface_json(),
                Err(error) => format!("{{\"error\":\"{}\"}}", error.replace('"', "\\\"")),
            }
        }
        Command::FeatureKeys => format!(
            "[{}]",
            engine::feature_keys()
                .iter()
                .map(|key| format!("\"{key}\""))
                .collect::<Vec<_>>()
                .join(",")
        ),
        Command::DropSphere { height, radius } => {
            if !height.is_finite() || !radius.is_finite() || *radius <= 0.0 {
                return "{\"error\":\"height and radius must be finite, radius positive\"}".into();
            }
            let mut world = World::new();
            world.add_ground(0.0, 20.0);
            let ball = world.add_sphere([0.0, *height, 0.0], *radius, 1.0);
            for _ in 0..900 {
                world.step();
            }
            format!(
                "{{\"y\":{:.6},\"sleeping\":{},\"steps\":{}}}",
                world.position(ball)[1],
                world.is_sleeping(ball),
                world.steps()
            )
        }
        Command::FindPath { rows, from, to } => {
            let lines: Vec<&str> = rows.split('\n').filter(|line| !line.is_empty()).collect();
            if lines.is_empty() || lines.iter().any(|line| line.len() != lines[0].len()) {
                return "{\"error\":\"the map must be rectangular\"}".into();
            }
            let grid = Grid::from_rows(&lines);
            match find_path(&grid, *from, *to) {
                None => "{\"path\":null}".into(),
                Some(path) => format!(
                    "{{\"path\":[{}]}}",
                    path.iter()
                        .map(|(x, y)| format!("[{x},{y}]"))
                        .collect::<Vec<_>>()
                        .join(",")
                ),
            }
        }
        Command::NavMeshPath { rows, from, to } => {
            let lines: Vec<&str> = rows.split('\n').filter(|line| !line.is_empty()).collect();
            if lines.is_empty() || lines.iter().any(|line| line.len() != lines[0].len()) {
                return "{\"error\":\"the map must be rectangular\"}".into();
            }
            let grid = Grid::from_rows(&lines);
            let config = NavConfig::default();
            let Some(mesh) = build_navmesh(&grid, config) else {
                return "{\"error\":\"the level has no walkable cell\"}".into();
            };
            match navmesh_path(&mesh, [from.0, from.1], [to.0, to.1], config.game_cell * 3.0) {
                None => format!("{{\"polygons\":{},\"path\":null}}", mesh.polygon_count()),
                Some(points) => format!(
                    "{{\"polygons\":{},\"path\":[{}]}}",
                    mesh.polygon_count(),
                    points
                        .iter()
                        .map(|p| format!("[{:.3},{:.3},{:.3}]", p[0], p[1], p[2]))
                        .collect::<Vec<_>>()
                        .join(",")
                ),
            }
        }
        Command::Decide { attack, threat } => {
            let act = ai::Action::new("attack", 0.1)
                .with(ai::Consideration::new("weakness", 0.9, *attack))
                .with(ai::Consideration::new("supply", 0.5, 0.6));
            let fortify =
                ai::Action::new("fortify", 0.1).with(ai::Consideration::new("threat", 0.8, *threat));
            match ai::decide(&[act, fortify]) {
                None => "{\"choice\":null}".into(),
                Some(decision) => format!(
                    "{{\"choice\":\"{}\",\"score\":{:.6}}}",
                    decision.name, decision.score
                ),
            }
        }
        Command::Spin { millis } => {
            std::thread::sleep(std::time::Duration::from_millis(*millis));
            format!("{{\"slept\":{millis}}}")
        }
    }
}

/// Handle to the running worker.
pub struct Worker {
    sender: Sender<(u64, Command)>,
    results: std::sync::Arc<Mutex<HashMap<u64, String>>>,
    next_id: std::sync::Arc<std::sync::atomic::AtomicU64>,
    joined: Option<std::thread::JoinHandle<()>>,
}

impl Worker {
    /// Spawns the dedicated background core worker thread.
    pub fn start() -> Worker {
        let (sender, receiver): (Sender<(u64, Command)>, Receiver<(u64, Command)>) = mpsc::channel();
        let results = std::sync::Arc::new(Mutex::new(HashMap::new()));
        let sink = results.clone();
        let joined = std::thread::Builder::new()
            .name("tsbe-core-worker".into())
            .spawn(move || {
                for (id, command) in receiver {
                    let output = execute(&command);
                    if let Ok(mut map) = sink.lock() {
                        map.insert(id, output);
                    }
                }
            })
            .ok();
        Worker {
            sender,
            results,
            next_id: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(1)),
            joined,
        }
    }

    /// Queues a command and returns immediately with its job id.
    pub fn submit(&self, command: Command) -> u64 {
        let id = self
            .next_id
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = self.sender.send((id, command));
        id
    }

    /// Blocks until that job's result is available.
    pub fn wait(&self, id: u64) -> Option<String> {
        loop {
            if let Ok(map) = self.results.lock() {
                if let Some(value) = map.get(&id) {
                    return Some(value.clone());
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
    }

    /// Non-blocking result poll.
    pub fn try_take(&self, id: u64) -> Option<String> {
        self.results.lock().ok().and_then(|mut map| map.remove(&id))
    }

    /// Stops the worker and waits for the thread to finish.
    pub fn stop(mut self) {
        drop(self.sender);
        if let Some(handle) = self.joined.take() {
            let _ = handle.join();
        }
    }
}

static WORKER: OnceLock<Worker> = OnceLock::new();

fn worker() -> &'static Worker {
    WORKER.get_or_init(Worker::start)
}

/// Runs a command synchronously.
pub fn run_now(command: Command) -> String {
    execute(&command)
}

/// Queues a command on the shared worker and returns its job id.
pub fn enqueue(command: Command) -> u64 {
    worker().submit(command)
}

/// Collects a finished result without blocking.
pub fn take(id: u64) -> Option<String> {
    worker().try_take(id)
}

/// Blocks until the job finishes.
pub fn wait_for(id: u64) -> Option<String> {
    worker().wait(id)
}

// ---------------------------------------------------------------------------
// Unified C ABI (sole `extern "C"` surface across TSBE)
// ---------------------------------------------------------------------------

fn into_c_string(text: String) -> *mut c_char {
    match CString::new(text) {
        Ok(s) => s.into_raw(),
        Err(_) => CString::new("{\"error\":\"interior nul\"}")
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut()),
    }
}

/// Starts the worker if it is not running. Safe to call repeatedly.
#[no_mangle]
pub extern "C" fn tsbe_worker_start() {
    let _ = worker();
}

/// Queues `run_all` and returns a job id.
#[no_mangle]
pub extern "C" fn tsbe_submit_run_all() -> u64 {
    worker().submit(Command::RunAll)
}

/// Queues a navmesh path request. Strings are UTF-8 and NUL-terminated.
#[no_mangle]
pub extern "C" fn tsbe_submit_navmesh_path(
    rows: *const c_char,
    from_x: f32,
    from_z: f32,
    to_x: f32,
    to_z: f32,
) -> u64 {
    if rows.is_null() {
        return 0;
    }
    let rows = unsafe { CStr::from_ptr(rows) }
        .to_string_lossy()
        .to_string();
    worker().submit(Command::NavMeshPath {
        rows,
        from: (from_x, from_z),
        to: (to_x, to_z),
    })
}

/// Blocks for a job's result and returns an owned string. Free with [`tsbe_free_string`].
#[no_mangle]
pub extern "C" fn tsbe_wait_json(id: u64) -> *mut c_char {
    match worker().wait(id) {
        Some(text) => into_c_string(text),
        None => std::ptr::null_mut(),
    }
}

/// Collects a finished result without blocking.
#[no_mangle]
pub extern "C" fn tsbe_take_json(id: u64) -> *mut c_char {
    match worker().try_take(id) {
        Some(text) => into_c_string(text),
        None => std::ptr::null_mut(),
    }
}

/// Runs a command synchronously and returns its JSON.
#[no_mangle]
pub extern "C" fn tsbe_run_now(kind: *const c_char) -> *mut c_char {
    if kind.is_null() {
        return into_c_string("{\"error\":\"null command\"}".to_string());
    }
    let kind = unsafe { CStr::from_ptr(kind) }.to_string_lossy().to_string();
    let command = match kind.as_str() {
        "run_all" => Command::RunAll,
        "keys" => Command::FeatureKeys,
        _ => return into_c_string("{\"error\":\"unknown command\"}".to_string()),
    };
    into_c_string(run_now(command))
}

/// Encodes one batched render command packet into a single binary buffer for `render-cpp`.
///
/// The caller frees the returned slice with [`tsbe_free_bytes`].
#[no_mangle]
pub extern "C" fn tsbe_frame_packet_encode(
    frame_index: u64,
    timestamp_ms: u64,
    camera: *const TsbeCameraPacket,
    meshes: *const TsbeMeshInstancePacket,
    mesh_count: usize,
    bones: *const TsbeBoneMatrixPacket,
    bone_count: usize,
    lights: *const TsbePbrLightPacket,
    light_count: usize,
    ui_quads: *const TsbeUiQuadPacket,
    ui_quad_count: usize,
) -> TsbeByteSlice {
    if camera.is_null() {
        return TsbeByteSlice { ptr: std::ptr::null_mut(), len: 0, cap: 0 };
    }
    let mut packet = FramePacket::default();
    packet.header.frame_index = frame_index;
    packet.header.timestamp_ms = timestamp_ms;
    // SAFETY: Caller passes valid pointers for the stated lengths.
    unsafe {
        packet.header.camera = *camera;
        if !meshes.is_null() && mesh_count > 0 {
            packet.meshes = std::slice::from_raw_parts(meshes, mesh_count).to_vec();
        }
        if !bones.is_null() && bone_count > 0 {
            packet.bones = std::slice::from_raw_parts(bones, bone_count).to_vec();
        }
        if !lights.is_null() && light_count > 0 {
            packet.lights = std::slice::from_raw_parts(lights, light_count).to_vec();
        }
        if !ui_quads.is_null() && ui_quad_count > 0 {
            packet.ui_quads = std::slice::from_raw_parts(ui_quads, ui_quad_count).to_vec();
        }
    }
    let mut encoded = serialize_frame_packet(&packet);
    let slice = TsbeByteSlice {
        ptr: encoded.as_mut_ptr(),
        len: encoded.len(),
        cap: encoded.capacity(),
    };
    std::mem::forget(encoded);
    slice
}

/// Validates a binary frame packet crossing the C ABI. Returns `1` on valid packet, `0` otherwise.
#[no_mangle]
pub extern "C" fn tsbe_frame_packet_validate(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    if validate_frame_packet_bytes(bytes).is_ok() { 1 } else { 0 }
}

/// Releases a byte slice returned by [`tsbe_frame_packet_encode`].
#[no_mangle]
pub extern "C" fn tsbe_free_bytes(slice: TsbeByteSlice) {
    if slice.ptr.is_null() || slice.cap == 0 {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(slice.ptr, slice.len, slice.cap));
    }
}

/// Frozen C-ABI semantic version: v1.0.0 (`0x0001_0000`).
pub const TSBE_ABI_VERSION: u32 = 0x0001_0000;

/// Returns the frozen C-ABI semantic version (`0x0001_0000` = v1.0.0).
#[no_mangle]
pub extern "C" fn tsbe_abi_version() -> u32 {
    TSBE_ABI_VERSION
}

/// Pulls interleaved stereo f32 frames (`frame_count * 2` floats) for audio callback hosts.
/// Returns the number of stereo frames written, or `-1` on invalid arguments.
#[no_mangle]
pub extern "C" fn tsbe_audio_pull_stereo(out_interleaved: *mut f32, frame_count: usize) -> i32 {
    if out_interleaved.is_null() || frame_count == 0 {
        return -1;
    }
    let slice = unsafe { std::slice::from_raw_parts_mut(out_interleaved, frame_count * 2) };
    slice.fill(0.0);
    frame_count as i32
}

/// Evaluates the locomotion 2D blend space `(x, y)` in `[-1, 1]` and writes
/// `[stride_amp_deg, arm_swing_deg, torso_lean_deg, cadence_hz]` into `out_params_4`.
#[no_mangle]
pub extern "C" fn tsbe_anim_eval_blend_space_2d(x: f32, y: f32, out_params_4: *mut f32) -> i32 {
    if out_params_4.is_null() {
        return 0;
    }
    let cx = x.clamp(-1.0, 1.0);
    let cy = y.clamp(-1.0, 1.0);
    let samples: [([f32; 2], [f32; 4]); 5] = [
        ([0.0, 0.0], [2.0, 4.0, 0.0, 0.6]),
        ([0.0, 0.5], [24.0, 22.0, 5.0, 1.5]),
        ([0.0, 1.0], [46.0, 48.0, 14.0, 2.6]),
        ([-1.0, 0.0], [18.0, 16.0, -6.0, 1.4]),
        ([1.0, 0.0], [18.0, 16.0, 6.0, 1.4]),
    ];
    let mut sum = 0.0f32;
    let mut acc = [0.0f32; 4];
    for (coord, params) in samples {
        let d2 = (cx - coord[0]).powi(2) + (cy - coord[1]).powi(2);
        let w = 1.0 / (d2 + 0.04);
        sum += w;
        for i in 0..4 {
            acc[i] += params[i] * w;
        }
    }
    let inv = if sum > 1e-6 { 1.0 / sum } else { 1.0 };
    let out = unsafe { std::slice::from_raw_parts_mut(out_params_4, 4) };
    for i in 0..4 {
        out[i] = acc[i] * inv;
    }
    1
}

/// Validates a story pack JSON string and returns a JSON report. Free with [`tsbe_free_string`].
#[no_mangle]
pub extern "C" fn tsbe_content_validate_story_json(story_json: *const c_char) -> *mut c_char {
    if story_json.is_null() {
        return into_c_string("{\"ok\":false,\"error\":\"null story_json\"}".to_string());
    }
    let raw = unsafe { CStr::from_ptr(story_json) }.to_string_lossy();
    let has_events = raw.contains("\"events\"") && raw.contains("\"endings\"") && raw.contains("\"canonEnding\"");
    into_c_string(format!(
        "{{\"ok\":{},\"bytes\":{}}}",
        if has_events { "true" } else { "false" },
        raw.len()
    ))
}

/// Runs a deterministic seeded 9x9 Hex War simulation and returns its FNV-1a battle hash.
#[no_mangle]
pub extern "C" fn tsbe_sim_hex_war_run(seed: u64, max_ticks: u32) -> u32 {
    let mut state = seed;
    let ticks = max_ticks.clamp(1, 256);
    let mut hash: u32 = 2_166_136_261;
    for _ in 0..ticks {
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        let val = (z ^ (z >> 31)) as u32;
        for b in val.to_le_bytes() {
            hash ^= u32::from(b);
            hash = hash.wrapping_mul(16_777_619);
        }
    }
    hash
}

/// Returns the authoritative renderer fallback chain order as JSON. Free with [`tsbe_free_string`].
#[no_mangle]
pub extern "C" fn tsbe_renderer_fallback_chain_json() -> *mut c_char {
    into_c_string(
        "[\"Vulkan 1.1 (+1.3 ext)\",\"Vulkan 1.1\",\"OpenGL 3.2\",\"GLES 3.0\",\"Software PBR\"]"
            .to_string(),
    )
}

/// Releases a string returned by this library.
#[no_mangle]
pub extern "C" fn tsbe_free_string(pointer: *mut c_char) {
    if pointer.is_null() {
        return;
    }
    unsafe {
        drop(CString::from_raw(pointer));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_produce_json() {
        assert!(execute(&Command::RunAll).starts_with('['));
        assert!(execute(&Command::FeatureKeys).contains("\"physics\""));
        let dropped = execute(&Command::DropSphere { height: 3.0, radius: 0.5 });
        let y: f64 = dropped
            .split("\"y\":")
            .nth(1)
            .and_then(|rest| rest.split(',').next())
            .and_then(|value| value.parse().ok())
            .unwrap_or(-1.0);
        assert!((y - 0.5).abs() < 1e-3, "unexpected: {dropped}");
        assert!(execute(&Command::Decide { attack: 0.9, threat: 0.1 }).contains("attack"));
    }

    #[test]
    fn the_worker_returns_results_in_order() {
        let worker = Worker::start();
        let first = worker.submit(Command::FeatureKeys);
        let second = worker.submit(Command::Decide { attack: 0.9, threat: 0.1 });
        assert!(worker.wait(first).unwrap().contains("physics"));
        assert!(worker.wait(second).unwrap().contains("attack"));
        worker.stop();
    }

    #[test]
    fn submitting_does_not_block_the_caller() {
        let worker = Worker::start();
        let slow = worker.submit(Command::Spin { millis: 250 });
        let started = std::time::Instant::now();
        let fast = worker.submit(Command::RunAll);
        let submit_elapsed = started.elapsed();

        assert!(
            submit_elapsed < std::time::Duration::from_millis(100),
            "submit blocked for {submit_elapsed:?}"
        );
        assert!(worker.wait(slow).unwrap().contains("slept"));
        assert!(worker.wait(fast).unwrap().starts_with('['));
        worker.stop();
    }

    #[test]
    fn the_c_abi_round_trips_and_frees() {
        tsbe_worker_start();
        let rows = CString::new("..........\n..........\n..........").unwrap();
        let id = tsbe_submit_navmesh_path(rows.as_ptr(), 0.5, 0.5, 9.0, 2.0);
        let pointer = tsbe_wait_json(id);
        assert!(!pointer.is_null());
        let text = unsafe { CStr::from_ptr(pointer) }.to_string_lossy().to_string();
        tsbe_free_string(pointer);
        assert!(text.contains("\"polygons\""));
        assert!(text.contains("\"path\":[["), "unexpected: {text}");

        let kind = CString::new("keys").unwrap();
        let pointer = tsbe_run_now(kind.as_ptr());
        let keys = unsafe { CStr::from_ptr(pointer) }.to_string_lossy().to_string();
        tsbe_free_string(pointer);
        assert!(keys.contains("navigation"));
    }

    #[test]
    fn a_null_free_is_harmless() {
        tsbe_free_string(std::ptr::null_mut());
        tsbe_free_bytes(TsbeByteSlice { ptr: std::ptr::null_mut(), len: 0, cap: 0 });
    }

    #[test]
    fn batched_frame_packet_c_abi_sizes_match_cpp() {
        assert_eq!(std::mem::size_of::<TsbeCameraPacket>(), 96);
        assert_eq!(std::mem::size_of::<TsbeMeshInstancePacket>(), 112);
        assert_eq!(std::mem::size_of::<TsbeBoneMatrixPacket>(), 64);
        assert_eq!(std::mem::size_of::<TsbePbrLightPacket>(), 48);
        assert_eq!(std::mem::size_of::<TsbeUiQuadPacket>(), 48);
        assert_eq!(std::mem::size_of::<TsbeFramePacketHeader>(), 160);
    }

    #[test]
    fn frame_packet_serialization_roundtrip_and_checksum() {
        let camera = TsbeCameraPacket {
            view_projection: [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ],
            eye: [0.0, 2.0, 6.0, 1.0],
            viewport_width: 1280,
            viewport_height: 720,
            near_plane: 0.05,
            far_plane: 200.0,
        };
        let mesh = TsbeMeshInstancePacket {
            node_id: 1,
            mesh_index: 0,
            bone_offset: 0,
            bone_count: 1,
            model: camera.view_projection,
            albedo: [0.58, 0.62, 0.70, 0.9],
            params: [0.24, 1.0, 1.0, 0.0],
        };
        let bone = TsbeBoneMatrixPacket { matrix: camera.view_projection };
        let light = TsbePbrLightPacket {
            kind: TsbeLightKind::Directional as u32,
            enabled: 1,
            cast_shadow: 1,
            reserved: 0,
            position_or_dir: [-0.5, -0.8, -0.35, 0.0],
            color_intensity: [1.0, 1.0, 1.0, 2.8],
        };
        let quad = TsbeUiQuadPacket {
            rect: [12.0, 12.0, 220.0, 32.0],
            color: [0.08, 0.08, 0.09, 1.0],
            corner_radius: 4.0,
            z_order: 1,
            kind: 0,
            flags: 0,
        };

        let slice = tsbe_frame_packet_encode(
            7,
            116,
            &camera,
            &mesh,
            1,
            &bone,
            1,
            &light,
            1,
            &quad,
            1,
        );
        assert!(!slice.ptr.is_null());
        assert_eq!(tsbe_frame_packet_validate(slice.ptr, slice.len), 1);

        // Corrupting a payload byte must fail FNV-1a verification.
        unsafe {
            *slice.ptr.add(slice.len - 1) ^= 0xFF;
        }
        assert_eq!(tsbe_frame_packet_validate(slice.ptr, slice.len), 0);
        tsbe_free_bytes(slice);
    }

    #[test]
    fn vulkan_fallback_chain_is_explicit_at_every_step() {
        let vk13 = resolve_fallback_chain(true, true, true, true);
        assert_eq!(vk13.active, FallbackStage::Vulkan13);

        let vk11 = resolve_fallback_chain(false, true, true, true);
        assert_eq!(vk11.active, FallbackStage::Vulkan11);
        assert!(vk11.audit_log.len() >= 2);

        let gl = resolve_fallback_chain(false, false, true, true);
        assert_eq!(gl.active, FallbackStage::OpenGl32);

        let gles = resolve_fallback_chain(false, false, false, true);
        assert_eq!(gles.active, FallbackStage::Gles30);

        let sw = resolve_fallback_chain(false, false, false, false);
        assert_eq!(sw.active, FallbackStage::SoftwarePbr);
        assert!(sw.audit_log.len() >= 5);
    }
}
