import React, { useState } from 'react';
import { ArrowRight, FolderOpen, Monitor, Plus, Smartphone } from 'lucide-react';
import { FALLBACK_CHAIN } from './data';
import { ALL_UI_STATES } from './UiStates';
import {
  WORKBENCH_PAGE_ORDER,
  type BackgroundJob,
  type LayoutMode,
  type StudioProject,
  type StudioSettings,
  type UiStateKind,
  type WorkbenchPage,
} from './types';

/* -------------------------------------------------------------------------- */
/*  Home Shell Page                                                           */
/* -------------------------------------------------------------------------- */

interface HomeShellProps {
  activeProject: StudioProject;
  bridgeMode: 'wasm' | 'js-mirror';
  settings: StudioSettings;
  onOpenEditor: (page?: WorkbenchPage) => void;
  onOpenProjects: () => void;
  onSetLayoutMode: (mode: LayoutMode) => void;
  onLaunchGame?: () => void;
}

export const HomeShellPage: React.FC<HomeShellProps> = ({
  activeProject,
  bridgeMode,
  settings,
  onOpenEditor,
  onOpenProjects,
  onSetLayoutMode,
  onLaunchGame,
}) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#0A0A0B] p-4 md:p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-[#26262A]">
          <div>
            <div className="font-mono text-xs text-[#4A9EFF] uppercase tracking-wider">
              The ShutBerry Engine · Phase A2 Workbench
            </div>
            <h1 className="text-2xl font-semibold text-[#FFFFFF] mt-1">TSBE Studio</h1>
            <p className="text-sm text-[#9A9AA5] mt-1 max-w-2xl">
              6-page Rust workbench (Viewport, Modeling, Animation, Files, Terminal, Code Editor)
              paired with the authoritative C++ PBR renderer and native egui parity.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenEditor('viewport')}
              className="min-h-[40px] px-4 py-2 text-xs font-medium bg-[#4A9EFF] text-[#0A0A0B] rounded-[4px] flex items-center gap-1.5 cursor-pointer"
            >
              <span>Open Workbench</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            {onLaunchGame && (
              <button
                type="button"
                onClick={onLaunchGame}
                className="min-h-[40px] px-4 py-2 text-xs font-medium bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] hover:bg-[#26262A] cursor-pointer"
              >
                Launch Stories of Empires
              </button>
            )}
            <button
              type="button"
              onClick={onOpenProjects}
              className="min-h-[40px] px-4 py-2 text-xs font-medium bg-[#1E1E22] border border-[#26262A] text-[#FFFFFF] rounded-[4px] hover:border-[#4A9EFF] cursor-pointer"
            >
              Switch Project
            </button>
          </div>
        </div>

        {/* Active Project + Golden Preview Strip */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-[#141416] border border-[#26262A] rounded-[4px] p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-[#9A9AA5] uppercase">
                  Active Workspace
                </span>
                <span className="font-mono text-[11px] text-[#4A9EFF]">
                  bridge: {bridgeMode} · host: {settings.uiHost}
                </span>
              </div>
              <h2 className="text-base font-medium text-[#FFFFFF] mt-1">{activeProject.name}</h2>
              <p className="text-xs text-[#9A9AA5] mt-1.5 leading-relaxed">
                {activeProject.description}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[#26262A] font-mono text-xs">
              <div>
                <div className="text-[10px] text-[#9A9AA5]">WORKBENCH</div>
                <div className="text-[#FFFFFF] mt-0.5">6 / 6 Lazy Pages</div>
              </div>
              <div>
                <div className="text-[10px] text-[#9A9AA5]">NATIVE UI</div>
                <div className="text-[#FFFFFF] mt-0.5">egui 6-Page Parity</div>
              </div>
              <div>
                <div className="text-[10px] text-[#9A9AA5]">GOLDEN RENDER</div>
                <div className="text-[#FFFFFF] mt-0.5">5,362 tris</div>
              </div>
              <div>
                <div className="text-[10px] text-[#9A9AA5]">LAYOUT</div>
                <div className="text-[#4A9EFF] mt-0.5">{settings.layoutMode}</div>
              </div>
            </div>
          </div>

          <div className="bg-[#141416] border border-[#26262A] rounded-[4px] overflow-hidden flex flex-col">
            <div className="px-3 py-2 border-b border-[#26262A] bg-[#1E1E22] font-mono text-[11px] text-[#FFFFFF] flex items-center justify-between">
              <span>C++ SW PBR Golden</span>
              <span className="text-[#9A9AA5]">0x64daa462</span>
            </div>
            <div className="flex-1 bg-[#0A0A0B] p-2 flex items-center justify-center">
              <img
                src="/tsbe-golden-pbr.png"
                alt="TSBE Software PBR Golden Reference"
                className="w-full h-auto rounded-[4px] border border-[#26262A]"
              />
            </div>
          </div>
        </div>

        {/* Same Core, Two Layouts Quick Switch */}
        <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[#FFFFFF]">Two Layouts · Same Rust Core</div>
            <div className="text-[11px] text-[#9A9AA5] mt-0.5">
              Switch live between Desktop landscape (mouse/keyboard) and Android touch (portrait/landscape).
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'desktop', label: 'Desktop Landscape', Icon: Monitor },
                { id: 'android-portrait', label: 'Android Portrait', Icon: Smartphone },
                { id: 'android-landscape', label: 'Android Landscape', Icon: Smartphone },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onSetLayoutMode(id);
                  onOpenEditor('viewport');
                }}
                className={`min-h-[36px] px-3 text-xs rounded-[4px] border flex items-center gap-1.5 cursor-pointer ${
                  settings.layoutMode === id
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 text-[#4A9EFF]" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 6-Page Workbench Quick Launch */}
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#9A9AA5] mb-2.5">
            6-Page Workbench Switcher
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'viewport',
                  title: '1. Viewport',
                  desc: 'Scene hierarchy, selection, XYZ gizmos, camera presets, Play-in-Editor, and FPS/RAM HUD.',
                },
                {
                  id: 'modeling',
                  title: '2. Modeling',
                  desc: 'Primitives, CSG booleans, 6 sculpt brushes, UV unwrap/pack, texture painting, and PBR presets.',
                },
                {
                  id: 'animation',
                  title: '3. Animation',
                  desc: 'Keyframe timeline scrubber, 11-bone humanoid rig, 2-bone analytical IK, and mocap clips.',
                },
                {
                  id: 'files',
                  title: '4. Files',
                  desc: 'Rust VFS tree, native file picker, auto-WebP photo conversion, glTF/OBJ & WAV previews.',
                },
                {
                  id: 'terminal',
                  title: '5. Terminal',
                  desc: 'Session::run_command console with 300ms autocomplete, pagination, and live scene control.',
                },
                {
                  id: 'code',
                  title: '6. Code Editor',
                  desc: 'Multi-file VFS editor, VScript JSON graph VM with trace output, and Ctrl+S hot-reload sync.',
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onOpenEditor(item.id)}
                className="text-left p-3.5 bg-[#141416] border border-[#26262A] rounded-[4px] hover:border-[#4A9EFF] cursor-pointer"
              >
                <div className="text-sm font-medium text-[#FFFFFF]">{item.title}</div>
                <div className="text-xs text-[#9A9AA5] mt-1 leading-relaxed">{item.desc}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Projects Shell Page                                                       */
/* -------------------------------------------------------------------------- */

interface ProjectsShellProps {
  projects: StudioProject[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onCreateProject: (name: string, description: string) => void;
}

export const ProjectsShellPage: React.FC<ProjectsShellProps> = ({
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
}) => {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreateProject(
      name.trim(),
      desc.trim() || 'General-purpose TSBE Core scene targeting Vulkan 1.1+ and GLES 3.0.',
    );
    setName('');
    setDesc('');
    setCreating(false);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#0A0A0B] p-4 md:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#26262A]">
          <div>
            <h1 className="text-xl font-semibold text-[#FFFFFF]">Projects</h1>
            <p className="text-xs text-[#9A9AA5] mt-1">
              General-purpose TSBE Core workspaces built independently of any single game.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="min-h-[38px] px-3 py-1.5 text-xs font-medium bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#4A9EFF]" />
            <span>New Project</span>
          </button>
        </div>

        {creating && (
          <form
            onSubmit={handleSubmit}
            className="p-4 bg-[#141416] border border-[#4A9EFF] rounded-[4px] space-y-3"
          >
            <div className="text-xs font-medium text-[#FFFFFF]">Create TSBE Core Project</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Project name (e.g. Terrain Physics Test)"
                className="px-3 py-2 text-xs bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none focus:border-[#4A9EFF]"
              />
              <input
                type="text"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Short description"
                className="px-3 py-2 text-xs bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none focus:border-[#4A9EFF]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="px-3 py-1.5 text-xs bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#9A9AA5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium bg-[#4A9EFF] text-[#0A0A0B] rounded-[4px] cursor-pointer"
              >
                Create & Open
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {projects.map((proj) => {
            const isActive = proj.id === activeProjectId;
            return (
              <div
                key={proj.id}
                className={`p-4 bg-[#141416] border rounded-[4px] flex flex-col justify-between ${
                  isActive ? 'border-[#4A9EFF]' : 'border-[#26262A]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <FolderOpen className="w-4 h-4 text-[#4A9EFF]" />
                    <span className="font-mono text-[10px] text-[#9A9AA5]">
                      {proj.lastModified}
                    </span>
                  </div>
                  <h2 className="text-sm font-medium text-[#FFFFFF] mt-2.5">{proj.name}</h2>
                  <div className="font-mono text-[11px] text-[#9A9AA5] mt-0.5 truncate">
                    {proj.path}
                  </div>
                  <p className="text-xs text-[#9A9AA5] mt-2 leading-relaxed">{proj.description}</p>
                </div>
                <div className="mt-4 pt-3 border-t border-[#26262A] flex items-center justify-between">
                  <span className="font-mono text-[10px] text-[#9A9AA5]">
                    {proj.triangleBudget.toLocaleString()} tris max
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectProject(proj.id)}
                    className="min-h-[34px] px-2.5 py-1 text-xs bg-[#1E1E22] border border-[#26262A] rounded-[4px] text-[#FFFFFF] hover:border-[#4A9EFF] cursor-pointer"
                  >
                    {isActive ? 'Open Editor' : 'Load Project'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*  Settings Shell Page                                                       */
/* -------------------------------------------------------------------------- */

interface SettingsShellProps {
  settings: StudioSettings;
  uiStateOverride: UiStateKind;
  jobs: BackgroundJob[];
  cacheStats: { size: number; capacity: number; hits: number; misses: number; hitRate: number };
  usageCount: number;
  onUpdate: (patch: Partial<StudioSettings>) => void;
  onSelectUiState: (state: UiStateKind) => void;
  onRunSampleJob: () => void;
}

export const SettingsShellPage: React.FC<SettingsShellProps> = ({
  settings,
  uiStateOverride,
  jobs,
  cacheStats,
  usageCount,
  onUpdate,
  onSelectUiState,
  onRunSampleJob,
}) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#0A0A0B] p-4 md:p-6">
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="pb-4 border-b border-[#26262A]">
          <h1 className="text-xl font-semibold text-[#FFFFFF]">Settings</h1>
          <p className="text-xs text-[#9A9AA5] mt-1">
            Native UI host parity, Desktop/Android layout switching, 8 UI/UX state verification, and
            performance pipeline controls.
          </p>
        </div>

        {/* UI Host + Native 6-Page Parity */}
        <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-[#FFFFFF]">Studio UI Host (ui_host)</div>
              <div className="text-xs text-[#9A9AA5] mt-0.5">
                Both WebView and Rust/egui native UI (`tsbe-native-ui/src/shell.rs`) share the exact
                same 6-page workbench switcher.
              </div>
            </div>
            <div className="flex bg-[#0A0A0B] border border-[#26262A] rounded-[4px] p-0.5 text-xs font-mono">
              {(['webview', 'native'] as const).map((host) => (
                <button
                  key={host}
                  type="button"
                  onClick={() => onUpdate({ uiHost: host })}
                  className={`min-h-[34px] px-3 py-1 rounded-[4px] cursor-pointer ${
                    settings.uiHost === host
                      ? 'bg-[#1E1E22] text-[#FFFFFF] border border-[#4A9EFF]'
                      : 'text-[#9A9AA5] border border-transparent'
                  }`}
                >
                  {host}
                </button>
              ))}
            </div>
          </div>

          <div className="p-2.5 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px] space-y-1">
            <div className="text-[#4A9EFF]">
              tsbe-native-ui::Page::ALL (6/6 parity with Studio):
            </div>
            <div className="text-[#FFFFFF]">
              {WORKBENCH_PAGE_ORDER.map((p, i) => `${i + 1}:${p}`).join(' · ')}
            </div>
            {settings.uiHost === 'native' && (
              <div className="text-[#9A9AA5] pt-1">
                Native mode active: Desktop runs `tsbe-native-ui` (winit/egui) and Android loads
                `libtsbe_native_ui.so` via TsbeNativeHostPlugin.
              </div>
            )}
          </div>
        </div>

        {/* Two Layouts: Desktop & Android Portrait / Landscape */}
        <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
          <div>
            <div className="text-sm font-medium text-[#FFFFFF]">Responsive Layout Mode</div>
            <div className="text-xs text-[#9A9AA5] mt-0.5">
              Auto adapts by viewport width (&lt; 768px = Android Touch), or force Desktop / Android
              Portrait / Android Landscape preview directly.
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: 'auto', label: 'Auto', sub: 'Responsive' },
                { id: 'desktop', label: 'Desktop', sub: 'Landscape · KB' },
                { id: 'android-portrait', label: 'Android Port.', sub: '390×844 Touch' },
                { id: 'android-landscape', label: 'Android Land.', sub: '844×390 Touch' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdate({ layoutMode: opt.id })}
                className={`min-h-[48px] p-2.5 text-left rounded-[4px] border cursor-pointer ${
                  settings.layoutMode === opt.id
                    ? 'bg-[#1E1E22] border-[#4A9EFF]'
                    : 'bg-[#0A0A0B] border-[#26262A]'
                }`}
              >
                <div className="text-xs font-medium text-[#FFFFFF]">{opt.label}</div>
                <div className="font-mono text-[10px] text-[#9A9AA5] mt-0.5">{opt.sub}</div>
              </button>
            ))}
          </div>
        </div>

        {/* 8 UI/UX States Interactive Verifier */}
        <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-[#FFFFFF]">UI/UX State Inspector (8 States)</div>
              <div className="text-xs text-[#9A9AA5] mt-0.5">
                Trigger any state directly to inspect banners, empty cards, disabled controls, skeleton,
                or splash.
              </div>
            </div>
            <span className="font-mono text-[11px] text-[#4A9EFF]">active: {uiStateOverride}</span>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
            {ALL_UI_STATES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => onSelectUiState(st.id)}
                className={`min-h-[38px] px-2.5 text-xs font-mono rounded-[4px] border cursor-pointer ${
                  uiStateOverride === st.id
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        {/* Performance Pipeline & Background Job Queue */}
        <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-[#FFFFFF]">Performance Pipeline (9 Features)</div>
              <div className="text-xs text-[#9A9AA5] mt-0.5">
                LRU Cache ({cacheStats.size}/{cacheStats.capacity}, {cacheStats.hitRate}% hit) · Usage
                Index ({usageCount} tracked) · Background Job Queue
              </div>
            </div>
            <button
              type="button"
              onClick={onRunSampleJob}
              className="min-h-[36px] px-3 text-xs font-mono bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer"
            >
              Queue Asset Job
            </button>
          </div>

          {(
            [
              {
                key: 'autoWebpConvert',
                label: 'Auto-Convert Imported Photos to WebP',
                desc: 'Encode PNG/JPEG uploads via HTMLCanvas into compact image/webp buffers.',
              },
              {
                key: 'hotReloadOnSave',
                label: 'Hot-Reload Scene on Code Save (Ctrl+S)',
                desc: 'Push script & VScript edits to the Rust workbench via BackgroundJobQueue.',
              },
              { key: 'showGrid', label: 'Ground Calibration Grid', desc: 'Render world-space XZ reference grid.' },
              { key: 'showHud', label: 'Performance HUD', desc: 'Show FPS · Frame ms · Triangles · RAM MB overlay.' },
              { key: 'wireframe', label: 'Wireframe Topology Overlay', desc: 'Draw triangle edges over PBR shading.' },
              {
                key: 'preferVulkan13Ext',
                label: 'Enable Optional Vulkan 1.3 Extensions',
                desc: 'Use VK_KHR_dynamic_rendering and synchronization2 when driver supports 1.3.',
              },
            ] as const
          ).map((row) => (
            <div
              key={row.key}
              className="flex items-center justify-between gap-3 py-2 border-t border-[#26262A]"
            >
              <div>
                <div className="text-xs text-[#FFFFFF]">{row.label}</div>
                <div className="text-[11px] text-[#9A9AA5]">{row.desc}</div>
              </div>
              <button
                type="button"
                onClick={() => onUpdate({ [row.key]: !settings[row.key] })}
                className={`min-h-[34px] px-3 py-1 text-[11px] font-mono rounded-[4px] border shrink-0 cursor-pointer ${
                  settings[row.key]
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {settings[row.key] ? 'ENABLED' : 'DISABLED'}
              </button>
            </div>
          ))}

          {jobs.length > 0 && (
            <div className="pt-2 border-t border-[#26262A] space-y-1 font-mono text-[11px]">
              <div className="text-[#9A9AA5]">Recent Background Jobs:</div>
              {jobs.slice(0, 5).map((j) => (
                <div
                  key={j.id}
                  className="flex items-center justify-between px-2.5 py-1.5 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]"
                >
                  <span className="text-[#FFFFFF] truncate pr-2">{j.label}</span>
                  <span className="text-[#4A9EFF] shrink-0">
                    {j.status}
                    {j.durationMs !== undefined ? ` · ${j.durationMs}ms` : ` · ${j.progress}%`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Authoritative Renderer Policy */}
        <div className="p-4 bg-[#141416] border border-[#26262A] rounded-[4px] space-y-3">
          <div className="text-sm font-medium text-[#FFFFFF]">Authoritative C++ Renderer Policy</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(
              [
                { id: 'desktop-vk11', label: 'Desktop Vulkan 1.1+', sub: 'Optional 1.3 ext' },
                { id: 'android-gles3', label: 'Android Mali-G57', sub: 'Vulkan 1.1 / GLES 3.0' },
                { id: 'ci-sw-pbr', label: 'Headless CI Golden', sub: 'Software PBR lock' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdate({ targetProfile: opt.id })}
                className={`min-h-[48px] p-3 text-left rounded-[4px] border cursor-pointer ${
                  settings.targetProfile === opt.id
                    ? 'bg-[#1E1E22] border-[#4A9EFF]'
                    : 'bg-[#0A0A0B] border-[#26262A]'
                }`}
              >
                <div className="text-xs font-medium text-[#FFFFFF]">{opt.label}</div>
                <div className="font-mono text-[10px] text-[#9A9AA5] mt-0.5">{opt.sub}</div>
              </button>
            ))}
          </div>

          <div className="pt-2 space-y-1.5">
            {FALLBACK_CHAIN.map((stage) => (
              <div
                key={stage.tier}
                className="flex items-center justify-between px-2.5 py-1.5 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] font-mono text-[11px]"
              >
                <span className="text-[#FFFFFF]">
                  {stage.tier} · {stage.name}
                </span>
                <span className="text-[#9A9AA5]">{stage.target}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
