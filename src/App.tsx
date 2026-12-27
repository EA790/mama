/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Code2,
  Film,
  FolderKanban,
  FolderTree,
  Home,
  Layers,
  Monitor,
  PanelRight,
  Redo2,
  Settings,
  Smartphone,
  Sparkles,
  Terminal,
  Undo2,
  View,
} from 'lucide-react';
import { INITIAL_PROJECTS } from './studio/data';
import {
  DEFAULT_A11Y_CONFIG,
  UndoRedoStack,
  classifyFormFactor,
  getColorBlindFilterCss,
  saveStudioAutosave,
  triggerHapticFeedback,
  type AccessibilityConfig,
  type ColorBlindMode,
} from './studio/uxPlatform';
import { StudioHighEndShowcase } from './studio/HighEndComponents';
import {
  BackgroundJobQueue,
  LruCache,
  UsageIndex,
  classifyImportedFile,
  convertPhotoToWebP,
} from './studio/performance';
import { HomeShellPage, ProjectsShellPage, SettingsShellPage } from './studio/ShellPages';
import {
  ALL_UI_STATES,
  DisabledStateNotice,
  ErrorBanner,
  LoadingBanner,
  OfflineBanner,
  StudioSplashScreen,
  SuccessBanner,
  WorkbenchSkeleton,
} from './studio/UiStates';
import {
  INITIAL_RIG_BONES,
  TsbeWorkbenchBridge,
  parseModelPreview,
  parseWavBuffer,
  solveTwoBoneIk,
} from './studio/workbenchBridge';
import { WebGl2DebugViewport } from './studio/WebGl2DebugViewport';
import type {
  AnimationState,
  BackgroundJob,
  CameraPreset,
  GizmoMode,
  ModelingState,
  PrimitiveKind,
  SceneNode,
  ShellSection,
  StudioProject,
  StudioSettings,
  TerminalEntry,
  UiStateKind,
  VfsFile,
  ViewportDisplayMode,
  VscriptEvalResult,
  WorkbenchPage,
} from './studio/types';

/* Perf #3: React.lazy code-splitting for all 6 workbench pages */
const LazyViewportInspector = lazy(() => import('./studio/pages/ViewportPage'));
const LazyModelingPage = lazy(() => import('./studio/pages/ModelingPage'));
const LazyAnimationPage = lazy(() => import('./studio/pages/AnimationPage'));
const LazyFilesPage = lazy(() => import('./studio/pages/FilesPage'));
const LazyTerminalPage = lazy(() => import('./studio/pages/TerminalPage'));
const LazyCodeEditorPage = lazy(() => import('./studio/pages/CodeEditorPage'));
const LazyStoriesOfEmpires = lazy(() => import('./game/StoriesOfEmpiresApp'));

const SHELL_ITEMS: Array<{ id: ShellSection; label: string; Icon: typeof Home }> = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'projects', label: 'Projects', Icon: FolderKanban },
  { id: 'components', label: 'Components', Icon: Sparkles },
  { id: 'settings', label: 'Settings', Icon: Settings },
  { id: 'editor', label: 'Editor', Icon: Layers },
];

const WORKBENCH_PAGES: Array<{
  id: WorkbenchPage;
  label: string;
  shortLabel: string;
  Icon: typeof View;
}> = [
  { id: 'viewport', label: 'Viewport', shortLabel: 'View', Icon: View },
  { id: 'modeling', label: 'Modeling', shortLabel: 'Model', Icon: Box },
  { id: 'animation', label: 'Animation', shortLabel: 'Anim', Icon: Film },
  { id: 'files', label: 'Files', shortLabel: 'Files', Icon: FolderTree },
  { id: 'terminal', label: 'Terminal', shortLabel: 'Term', Icon: Terminal },
  { id: 'code', label: 'Code Editor', shortLabel: 'Code', Icon: Code2 },
];

function createInitialAnimation(): AnimationState {
  const defaultTarget: [number, number, number] = [0.65, 1.15, 0.35];
  return {
    playing: true,
    frame: 0,
    totalFrames: 120,
    fps: 30,
    speed: 1,
    loop: true,
    activeClip: 'Idle Sentinel',
    tracks: [
      { id: 'torso-bob', name: 'Sentinel.Torso.Y', interp: 'cubic', keys: [0, 30, 60, 90, 120] },
      { id: 'arm-l', name: 'Sentinel.ArmL.RotX', interp: 'cubic', keys: [0, 20, 60, 100, 120] },
      { id: 'arm-r', name: 'Sentinel.ArmR.RotX', interp: 'linear', keys: [0, 40, 80, 120] },
      { id: 'lights', name: 'PointLights.Orbit', interp: 'linear', keys: [0, 60, 120] },
    ],
    rig: INITIAL_RIG_BONES.map((b) => ({ ...b, eulerDeg: [...b.eulerDeg] as [number, number, number] })),
    selectedBoneId: 6,
    ikTarget: defaultTarget,
    ikResult: solveTwoBoneIk([0, 1.35, 0], defaultTarget, [0, 1.35, 1]),
    mocap: null,
  };
}

export default function App() {
  // Singleton engine & performance refs
  const bridgeRef = useRef<TsbeWorkbenchBridge | null>(null);
  if (!bridgeRef.current) {
    bridgeRef.current = new TsbeWorkbenchBridge();
  }
  const jobQueueRef = useRef<BackgroundJobQueue | null>(null);
  if (!jobQueueRef.current) {
    jobQueueRef.current = new BackgroundJobQueue();
  }
  const usageIndexRef = useRef<UsageIndex | null>(null);
  if (!usageIndexRef.current) {
    const idx = new UsageIndex();
    idx.record('Scripts/setup.wb');
    idx.record('Scripts/greet.vb.json');
    idx.record('Assets/sentinel.gltf');
    usageIndexRef.current = idx;
  }
  const assetCacheRef = useRef<LruCache<string, string> | null>(null);
  if (!assetCacheRef.current) {
    const cache = new LruCache<string, string>(48);
    for (const f of bridgeRef.current.files) {
      cache.set(f.path, f.webpDataUrl ?? f.content);
    }
    assetCacheRef.current = cache;
  }

  // Shell & Workbench navigation
  const [section, setSection] = useState<ShellSection>('editor');
  const [workbench, setWorkbench] = useState<WorkbenchPage>('viewport');
  const [displayMode, setDisplayMode] = useState<ViewportDisplayMode>('webgl2');
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('perspective');
  const [playInEditor, setPlayInEditor] = useState(false);
  const [runningGame, setRunningGame] = useState(false);

  // Responsive & Android Touch layout state
  const [windowWidth, setWindowWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [touchDrawerOpen, setTouchDrawerOpen] = useState(false);

  // Projects & Settings
  const [projects, setProjects] = useState<StudioProject[]>(INITIAL_PROJECTS);
  const [activeProjectId, setActiveProjectId] = useState<string>(INITIAL_PROJECTS[0].id);
  const [settings, setSettings] = useState<StudioSettings>({
    uiHost: 'webview',
    showGrid: true,
    showHud: true,
    wireframe: false,
    targetProfile: 'desktop-vk11',
    preferVulkan13Ext: true,
    layoutMode: 'auto',
    autoWebpConvert: true,
    hotReloadOnSave: true,
  });

  // Live Rust Workbench mirrored state
  const [nodes, setNodes] = useState<SceneNode[]>(() => bridgeRef.current!.nodes.map((n) => ({ ...n })));
  const [selectedNodeId, setSelectedNodeId] = useState<string>(bridgeRef.current!.selectedNodeId);
  const [modeling, setModeling] = useState<ModelingState>(() => ({ ...bridgeRef.current!.modeling }));
  const [animation, setAnimation] = useState<AnimationState>(createInitialAnimation);
  const [files, setFiles] = useState<VfsFile[]>(() => bridgeRef.current!.files.map((f) => ({ ...f })));
  const [activeFilePath, setActiveFilePath] = useState<string>('Scripts/greet.vb.json');
  const [logs, setLogs] = useState<TerminalEntry[]>(() => [...bridgeRef.current!.logs]);
  const [cmdHistory, setCmdHistory] = useState<string[]>(() => [...bridgeRef.current!.commandHistory]);
  const [vscriptResult, setVscriptResult] = useState<VscriptEvalResult | null>(null);

  // Performance Telemetry & 8 UI/UX States
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);
  const [usageVersion, setUsageVersion] = useState(0);
  const [showBootSplash, setShowBootSplash] = useState(true);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [uiStateOverride, setUiStateOverride] = useState<UiStateKind>('normal');
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Phase C3–C4: Accessibility, Undo/Redo, Autosave & Drag-Drop state
  const [a11y, setA11y] = useState<AccessibilityConfig>(DEFAULT_A11Y_CONFIG);
  const [srAnnouncement, setSrAnnouncement] = useState<string>('TSBE Studio ready.');
  const [dragOverStudio, setDragOverStudio] = useState(false);
  const undoStackRef = useRef<UndoRedoStack<SceneNode[]> | null>(null);
  if (!undoStackRef.current) {
    undoStackRef.current = new UndoRedoStack<SceneNode[]>(
      bridgeRef.current!.nodes.map((n) => ({ ...n, position: [...n.position] as [number, number, number] })),
      100,
    );
  }
  const [historyVersion, setHistoryVersion] = useState(0);

  // Auto-dismiss brief boot splash after 450ms (user can also re-open Splash via State Inspector)
  useEffect(() => {
    const t = setTimeout(() => setShowBootSplash(false), 450);
    return () => clearTimeout(t);
  }, []);

  // Phase C4: Automatic Studio autosave (localStorage with safe fallback)
  useEffect(() => {
    saveStudioAutosave('tsbe.studio.autosave.v1', {
      activeProjectId,
      workbench,
      nodeCount: nodes.length,
      a11y,
    });
  }, [activeProjectId, workbench, nodes.length, a11y]);

  // Subscribe to BackgroundJobQueue
  useEffect(() => {
    return jobQueueRef.current!.subscribe((snap) => setJobs(snap));
  }, []);

  // Track real browser resize + online/offline events
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    const onOnline = () => {
      setIsOffline(false);
      setSuccessMsg('Connection restored — TSBE Studio online.');
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener('resize', onResize);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Resolve effective layout mode (Desktop vs Android Portrait/Landscape)
  const resolvedLayout = useMemo<'desktop' | 'android-portrait' | 'android-landscape'>(() => {
    if (settings.layoutMode === 'desktop') return 'desktop';
    if (settings.layoutMode === 'android-portrait') return 'android-portrait';
    if (settings.layoutMode === 'android-landscape') return 'android-landscape';
    return windowWidth < 768 ? 'android-portrait' : 'desktop';
  }, [settings.layoutMode, windowWidth]);

  const isTouchLayout = resolvedLayout !== 'desktop';
  const isFramedAndroidPreview =
    (settings.layoutMode === 'android-portrait' || settings.layoutMode === 'android-landscape') &&
    windowWidth >= 900;

  // Derived 8 UI States flags
  const effectiveSplash = showBootSplash || uiStateOverride === 'splash';
  const effectiveSkeleton = uiStateOverride === 'skeleton';
  const effectiveDisabled = uiStateOverride === 'disabled';
  const effectiveEmpty = uiStateOverride === 'empty';
  const effectiveOffline = isOffline || uiStateOverride === 'offline';
  const effectiveLoading = uiStateOverride === 'loading';
  const effectiveError =
    errorMsg ??
    (uiStateOverride === 'error'
      ? 'Simulated Vulkan device-lost recovery check — click Retry to restore.'
      : null);
  const effectiveSuccess =
    successMsg ??
    (uiStateOverride === 'success'
      ? 'Workbench synced to Rust session and hot-reload verified.'
      : null);

  // Sync helper after bridge mutations
  const syncFromBridge = useCallback(() => {
    const wb = bridgeRef.current!;
    setNodes(wb.nodes.map((n) => ({ ...n, position: [...n.position] as [number, number, number] })));
    setSelectedNodeId(wb.selectedNodeId);
    setModeling({ ...wb.modeling, csgHistory: [...wb.modeling.csgHistory] });
    setFiles(wb.files.map((f) => ({ ...f })));
    setLogs([...wb.logs]);
    setCmdHistory([...wb.commandHistory]);
  }, []);

  // Desktop keyboard shortcuts (Alt+1..6 switch pages, W/E/R gizmos, Space play/pause)
  useEffect(() => {
    if (isTouchLayout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if (e.altKey && e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        const idx = Number(e.key) - 1;
        const page = WORKBENCH_PAGES[idx];
        if (page) {
          setSection('editor');
          setWorkbench(page.id);
        }
        return;
      }

      if (typing || effectiveDisabled) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          const redone = undoStackRef.current!.redo();
          bridgeRef.current!.nodes = redone.map((n) => ({ ...n }));
          setNodes(redone.map((n) => ({ ...n })));
          setHistoryVersion((v) => v + 1);
          setSrAnnouncement('Redid scene edit.');
        } else {
          const undone = undoStackRef.current!.undo();
          bridgeRef.current!.nodes = undone.map((n) => ({ ...n }));
          setNodes(undone.map((n) => ({ ...n })));
          setHistoryVersion((v) => v + 1);
          setSrAnnouncement('Undid scene edit.');
        }
        return;
      }

      if (e.key.toLowerCase() === 'w') setGizmoMode('translate');
      else if (e.key.toLowerCase() === 'e') setGizmoMode('rotate');
      else if (e.key.toLowerCase() === 'r') setGizmoMode('scale');
      else if (e.key === ' ' && section === 'editor' && (workbench === 'viewport' || workbench === 'animation')) {
        e.preventDefault();
        setAnimation((prev) => ({ ...prev, playing: !prev.playing }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTouchLayout, effectiveDisabled, section, workbench]);

  // Deterministic animation clock
  useEffect(() => {
    if (!animation.playing && !playInEditor) return;
    let last = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dtSec = Math.min(0.1, (now - last) / 1000);
      last = now;
      setAnimation((prev) => {
        if (!prev.playing && !playInEditor) return prev;
        let next = prev.frame + dtSec * prev.fps * prev.speed;
        if (next > prev.totalFrames) {
          next = prev.loop ? next % prev.totalFrames : prev.totalFrames;
        }
        return { ...prev, frame: next };
      });
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [animation.playing, playInEditor]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0];

  /* ---------------------- Workbench Action Handlers ----------------------- */

  const handleRecordUsage = useCallback((key: string) => {
    usageIndexRef.current!.record(key);
    assetCacheRef.current!.get(key);
    setUsageVersion((v) => v + 1);
  }, []);

  const handleSelectNode = useCallback((id: string) => {
    bridgeRef.current!.selectedNodeId = id;
    setSelectedNodeId(id);
  }, []);

  const handleUpdateNode = useCallback((id: string, patch: Partial<SceneNode>) => {
    const wb = bridgeRef.current!;
    wb.nodes = wb.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n));
    const snapshot = wb.nodes.map((n) => ({ ...n, position: [...n.position] as [number, number, number] }));
    undoStackRef.current!.push(snapshot);
    setNodes(snapshot);
    setHistoryVersion((v) => v + 1);
  }, []);

  const handleUndo = useCallback(() => {
    const undone = undoStackRef.current!.undo();
    bridgeRef.current!.nodes = undone.map((n) => ({ ...n }));
    setNodes(undone.map((n) => ({ ...n })));
    setHistoryVersion((v) => v + 1);
    triggerHapticFeedback('tap');
    setSrAnnouncement('Undid scene change.');
  }, []);

  const handleRedo = useCallback(() => {
    const redone = undoStackRef.current!.redo();
    bridgeRef.current!.nodes = redone.map((n) => ({ ...n }));
    setNodes(redone.map((n) => ({ ...n })));
    setHistoryVersion((v) => v + 1);
    triggerHapticFeedback('tap');
    setSrAnnouncement('Redid scene change.');
  }, []);

  const handleAddPrimitive = useCallback(
    (kind: Exclude<PrimitiveKind, 'sentinel'>) => {
      const wb = bridgeRef.current!;
      const res = wb.execTerm(`add ${kind}`);
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Failed to spawn primitive');
        return;
      }
      syncFromBridge();
      setSuccessMsg(`Spawned ${kind} in scene graph.`);
    },
    [syncFromBridge],
  );

  const handleDeleteNode = useCallback((id: string) => {
    const wb = bridgeRef.current!;
    wb.nodes = wb.nodes.filter((n) => n.id !== id);
    if (wb.selectedNodeId === id) {
      wb.selectedNodeId = wb.nodes[0]?.id ?? 'sentinel';
    }
    setNodes(wb.nodes.map((n) => ({ ...n })));
    setSelectedNodeId(wb.selectedNodeId);
  }, []);

  const handleRunModelOp = useCallback(
    (
      ns: 'mesh' | 'sculpt' | 'uv' | 'texture' | 'material' | 'csg',
      op: string,
      args: Record<string, unknown> = {},
    ) => {
      const wb = bridgeRef.current!;
      const res = wb.exec(ns, op, args);
      if (!res.ok) {
        setErrorMsg(res.error ?? `${ns}.${op} failed`);
        return;
      }
      syncFromBridge();
    },
    [syncFromBridge],
  );

  const handleExportPaintedWebP = useCallback(
    (dataUrl: string) => {
      const wb = bridgeRef.current!;
      const path = `Textures/painted_${Date.now().toString(36)}.webp`;
      const sizeBytes = Math.round((dataUrl.length * 3) / 4);
      const entry: VfsFile = {
        path,
        folder: 'Textures',
        kind: 'image',
        sizeBytes,
        content: `/* Painted WebP Texture (${sizeBytes} bytes) */`,
        webpDataUrl: dataUrl,
      };
      wb.files.unshift(entry);
      assetCacheRef.current!.set(path, dataUrl);
      usageIndexRef.current!.record(path);
      syncFromBridge();
      setSuccessMsg(`Saved painted texture as ${path} (WebP cached).`);
    },
    [syncFromBridge],
  );

  const handleUpdateBoneEuler = useCallback((boneId: number, axis: 0 | 1 | 2, deg: number) => {
    setAnimation((prev) => {
      const nextRig = prev.rig.map((b) => {
        if (b.id !== boneId) return b;
        const euler = [...b.eulerDeg] as [number, number, number];
        euler[axis] = deg;
        bridgeRef.current!.exec('rig', 'pose', { boneId, eulerDeg: euler });
        return { ...b, eulerDeg: euler };
      });
      return { ...prev, rig: nextRig };
    });
  }, []);

  const handleResetRig = useCallback(() => {
    bridgeRef.current!.exec('rig', 'reset');
    setAnimation((prev) => ({
      ...prev,
      rig: INITIAL_RIG_BONES.map((b) => ({ ...b, eulerDeg: [...b.eulerDeg] as [number, number, number] })),
    }));
  }, []);

  const handleSolveIk = useCallback((target: [number, number, number]) => {
    const res = bridgeRef.current!.exec('ik', 'solve', {
      root: [0, 1.35, 0],
      target,
      pole: [0, 1.35, 1],
      l1: 0.55,
      l2: 0.52,
    });
    if (res.ok && res.data) {
      const solved = solveTwoBoneIk([0, 1.35, 0], target, [0, 1.35, 1]);
      setAnimation((prev) => ({ ...prev, ikTarget: target, ikResult: solved }));
    }
  }, []);

  const handleLoadMocap = useCallback(
    (mode: 'demo' | 'capture') => {
      void jobQueueRef.current!.enqueue(`Mocap ${mode} solve (33 landmarks)`, async (onProgress) => {
        onProgress(40);
        await new Promise((r) => setTimeout(r, 120));
        const res = bridgeRef.current!.exec('mocap', mode);
        onProgress(100);
        if (res.ok && res.data) {
          const clip = {
            name: String(res.data.name),
            frames: Number(res.data.frames),
            fps: Number(res.data.fps),
            landmarks: Number(res.data.landmarks),
            confidence: Number(res.data.confidence),
          };
          setAnimation((prev) => ({
            ...prev,
            activeClip: clip.name,
            totalFrames: clip.frames,
            mocap: clip,
            playing: true,
          }));
          syncFromBridge();
          setSuccessMsg(`Loaded mocap clip "${clip.name}" (${clip.frames} frames @ ${clip.fps}fps).`);
        }
      });
    },
    [syncFromBridge],
  );

  const handleAddKeyframe = useCallback((trackId: string, frame: number) => {
    setAnimation((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const keys = Array.from(new Set([...t.keys, frame])).sort((a, b) => a - b);
        return { ...t, keys };
      }),
    }));
  }, []);

  // Perf #1 + #2 + #5 + #8: Native File Picker -> BackgroundJobQueue -> Photo WebP conversion -> LRU Cache
  const handleImportFiles = useCallback(
    (fileList: FileList) => {
      const picked = Array.from(fileList);
      for (const file of picked) {
        void jobQueueRef.current!
          .enqueue(`Import ${file.name}`, async (onProgress) => {
            const kind = classifyImportedFile(file.name);
            onProgress(25);
            let folder = 'Assets';
            if (kind === 'image') folder = 'Textures';
            else if (kind === 'audio') folder = 'Audio';
            else if (kind === 'script' || kind === 'vscript') folder = 'Scripts';
            else if (kind === 'shader') folder = 'Shaders';

            let targetPath = `${folder}/${file.name}`;
            let content = '';
            let webpDataUrl: string | undefined;
            let originalBytes: number | undefined;
            let sizeBytes = file.size;
            let gltfSummary: VfsFile['gltfSummary'];
            let wavSummary: VfsFile['wavSummary'];
            let audioBufferUrl: string | undefined;

            if (kind === 'image') {
              if (settings.autoWebpConvert) {
                onProgress(55);
                const conv = await convertPhotoToWebP(file, 0.82);
                webpDataUrl = conv.webpDataUrl;
                originalBytes = conv.originalBytes;
                sizeBytes = conv.webpBytes;
                targetPath = `${folder}/${file.name.replace(/\.[^.]+$/, '')}.webp`;
                content = `/* Auto-converted to WebP: ${conv.width}x${conv.height}, saved ${conv.savedPercent}% */`;
              } else {
                const buf = await file.arrayBuffer();
                const blob = new Blob([buf], { type: file.type || 'image/png' });
                webpDataUrl = URL.createObjectURL(blob);
                content = `/* Imported image (${file.size} bytes) */`;
              }
            } else if (kind === 'audio') {
              onProgress(55);
              const buf = await file.arrayBuffer();
              wavSummary = parseWavBuffer(buf);
              audioBufferUrl = URL.createObjectURL(file);
              content = `/* WAV Audio · ${wavSummary.sampleRate} Hz · ${wavSummary.channels}ch · ${wavSummary.durationSec}s */`;
            } else {
              onProgress(60);
              content = await file.text();
              if (kind === 'model') {
                gltfSummary = parseModelPreview(file.name, content) ?? undefined;
              }
            }

            onProgress(90);
            const wb = bridgeRef.current!;
            wb.files = wb.files.filter((f) => f.path !== targetPath);
            wb.files.unshift({
              path: targetPath,
              folder,
              kind,
              sizeBytes,
              originalBytes,
              content,
              webpDataUrl,
              audioBufferUrl,
              gltfSummary,
              wavSummary,
            });
            assetCacheRef.current!.set(targetPath, webpDataUrl ?? content);
            usageIndexRef.current!.record(targetPath);
            wb.pushLog('info', `fs.import -> ${targetPath} (${sizeBytes} bytes)`);
            syncFromBridge();
            setUsageVersion((v) => v + 1);
            setSuccessMsg(
              kind === 'image' && settings.autoWebpConvert
                ? `Imported & converted ${file.name} -> ${targetPath} (WebP).`
                : `Imported ${targetPath} into project VFS.`,
            );
          })
          .catch((err) => {
            setErrorMsg(err instanceof Error ? err.message : 'Asset import failed');
          });
      }
    },
    [settings.autoWebpConvert, syncFromBridge],
  );

  const handleCreateFile = useCallback(
    (path: string) => {
      const wb = bridgeRef.current!;
      const res = wb.exec('fs', 'write', {
        path,
        content: path.endsWith('.vb.json')
          ? JSON.stringify(
              {
                entry: 1,
                nodes: [
                  { id: 0, kind: 'literal', text: 'TSBE Hot-Reload Ready' },
                  { id: 1, kind: 'return', value: 0 },
                ],
              },
              null,
              2,
            )
          : `# ${path}\nstats\n`,
      });
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not create file');
        return;
      }
      assetCacheRef.current!.set(path, '');
      usageIndexRef.current!.record(path);
      syncFromBridge();
      setUsageVersion((v) => v + 1);
      setSuccessMsg(`Created ${path}`);
    },
    [syncFromBridge],
  );

  const handleDeleteFile = useCallback(
    (path: string) => {
      const res = bridgeRef.current!.exec('fs', 'remove', { path });
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Could not delete file');
        return;
      }
      syncFromBridge();
    },
    [syncFromBridge],
  );

  const handleImportModelToScene = useCallback(
    (file: VfsFile) => {
      const wb = bridgeRef.current!;
      const id = `mesh-${Date.now().toString(36)}`;
      const tris = file.gltfSummary?.triangles ?? 240;
      const newNode: SceneNode = {
        id,
        name: file.path.split('/').pop() ?? 'Imported Mesh',
        kind: 'torus',
        position: [((wb.nodes.length % 5) - 2) * 0.85, 0.7, -0.6],
        rotationY: 0,
        scale: 0.65,
        metallic: 0.6,
        roughness: 0.28,
        albedo: [0.45, 0.64, 0.88],
        sculptAmp: 0,
        visible: true,
        verts: Math.round(tris * 0.6),
        faces: tris,
      };
      wb.nodes.push(newNode);
      wb.selectedNodeId = id;
      wb.pushLog('info', `scene.spawn(${file.path}) -> ${tris} tris`);
      syncFromBridge();
      setWorkbench('viewport');
      setSuccessMsg(`Spawned ${newNode.name} in Viewport.`);
    },
    [syncFromBridge],
  );

  const handleRunTerminal = useCallback(
    (line: string) => {
      const wb = bridgeRef.current!;
      const res = wb.execTerm(line);
      usageIndexRef.current!.record(line.trim());
      setUsageVersion((v) => v + 1);
      syncFromBridge();
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Command failed');
      }
    },
    [syncFromBridge],
  );

  const handleRunVscript = useCallback(
    (source: string) => {
      const res = bridgeRef.current!.exec('vscript', 'run', { source });
      syncFromBridge();
      if (res.ok && res.data) {
        setVscriptResult({
          ok: true,
          output: String(res.data.output ?? ''),
          stepsExecuted: Number(res.data.stepsExecuted ?? 0),
          trace: (res.data.trace as string[]) ?? [],
        });
        setSuccessMsg(`VScript VM executed (${String(res.data.output ?? 'ok')}).`);
      } else {
        setVscriptResult({
          ok: false,
          output: '',
          stepsExecuted: 0,
          trace: [],
          error: res.error ?? 'VScript parse error',
        });
        setErrorMsg(res.error ?? 'VScript evaluation failed');
      }
    },
    [syncFromBridge],
  );

  const handleSaveAndHotReload = useCallback(
    (path: string, content: string) => {
      void jobQueueRef.current!.enqueue(`Hot-reload ${path}`, async (onProgress) => {
        onProgress(35);
        const wb = bridgeRef.current!;
        const writeRes = wb.exec('fs', 'write', { path, content });
        if (!writeRes.ok) {
          throw new Error(writeRes.error ?? 'Save failed');
        }
        assetCacheRef.current!.set(path, content);
        usageIndexRef.current!.record(path);
        onProgress(70);

        if (settings.hotReloadOnSave) {
          if (path.endsWith('.vb.json')) {
            const evalRes = wb.exec('vscript', 'run', { source: content });
            if (evalRes.ok && evalRes.data) {
              setVscriptResult({
                ok: true,
                output: String(evalRes.data.output ?? ''),
                stepsExecuted: Number(evalRes.data.stepsExecuted ?? 0),
                trace: (evalRes.data.trace as string[]) ?? [],
              });
            }
          } else if (path.endsWith('.wb')) {
            wb.pushLog('info', `hot-reload synced ${path} (${content.length} B)`);
          } else {
            wb.pushLog('info', `hot-reload synced ${path} to C++/Rust assets`);
          }
        }
        onProgress(100);
        syncFromBridge();
        setUsageVersion((v) => v + 1);
        setSuccessMsg(`Saved & hot-reloaded ${path}`);
      });
    },
    [settings.hotReloadOnSave, syncFromBridge],
  );

  const handleRunSampleJob = useCallback(() => {
    void jobQueueRef.current!.enqueue('Re-index project VFS & warm LRU cache', async (onProgress) => {
      onProgress(30);
      await new Promise((r) => setTimeout(r, 150));
      for (const f of bridgeRef.current!.files) {
        assetCacheRef.current!.set(f.path, f.webpDataUrl ?? f.content);
      }
      onProgress(80);
      await new Promise((r) => setTimeout(r, 120));
      onProgress(100);
      setUsageVersion((v) => v + 1);
      setSuccessMsg('Background job complete: VFS indexed and LRU cache warmed.');
    });
  }, []);

  const handleCreateProject = useCallback((name: string, description: string) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const created: StudioProject = {
      id: `${slug}-${Date.now().toString(36)}`,
      name,
      path: `projects/${slug}/`,
      rendererTarget: 'Vulkan 1.1+ / GL 3.2 / GLES 3.0 / SW PBR',
      triangleBudget: 100000,
      lastModified: 'Just created',
      description,
    };
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setSection('editor');
    setWorkbench('viewport');
    setSuccessMsg(`Created project "${name}".`);
  }, []);

  const cacheStats = useMemo(() => {
    void usageVersion;
    return assetCacheRef.current!.stats();
  }, [usageVersion]);

  const showViewportSurface =
    section === 'editor' &&
    (workbench === 'viewport' || workbench === 'modeling' || workbench === 'animation');

  /* ------------------------- Main Workspace Content ----------------------- */
  const renderEditorContent = () => {
    if (effectiveSkeleton) {
      return <WorkbenchSkeleton label={`Loading ${workbench} workbench`} />;
    }

    return (
      <Suspense fallback={<WorkbenchSkeleton label={`Lazy-loading ${workbench} page`} />}>
        {showViewportSurface && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className={`flex-1 min-h-0 flex ${isTouchLayout ? 'flex-col' : 'flex-row'} overflow-hidden`}>
              <WebGl2DebugViewport
                nodes={effectiveEmpty ? [] : nodes}
                selectedNodeId={selectedNodeId}
                animation={animation}
                settings={settings}
                displayMode={displayMode}
                gizmoMode={gizmoMode}
                cameraPreset={cameraPreset}
                playInEditor={playInEditor}
                isPageActive={showViewportSurface}
                isTouchLayout={isTouchLayout}
                onDisplayModeChange={setDisplayMode}
                onTogglePlayInEditor={() => setPlayInEditor((p) => !p)}
                onCameraPresetChange={setCameraPreset}
              />

              {/* Desktop inline side inspector OR Android collapsible bottom drawer */}
              {(workbench === 'viewport' || workbench === 'modeling') &&
                (!isTouchLayout || touchDrawerOpen) && (
                  <div
                    className={
                      isTouchLayout
                        ? 'max-h-[46%] overflow-y-auto shrink-0 flex flex-col'
                        : 'flex min-h-0'
                    }
                  >
                    {workbench === 'viewport' && (
                      <LazyViewportInspector
                        nodes={nodes}
                        selectedNodeId={selectedNodeId}
                        gizmoMode={gizmoMode}
                        settings={settings}
                        disabled={effectiveDisabled}
                        forceEmpty={effectiveEmpty}
                        isTouchLayout={isTouchLayout}
                        bridgeMode={bridgeRef.current!.bridgeMode}
                        onSelectNode={handleSelectNode}
                        onUpdateNode={handleUpdateNode}
                        onAddPrimitive={handleAddPrimitive}
                        onDeleteNode={handleDeleteNode}
                        onGizmoModeChange={setGizmoMode}
                        onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
                      />
                    )}
                    {workbench === 'modeling' && (
                      <LazyModelingPage
                        selectedNode={selectedNode}
                        modeling={modeling}
                        disabled={effectiveDisabled}
                        isTouchLayout={isTouchLayout}
                        onAddPrimitive={handleAddPrimitive}
                        onRunModelOp={handleRunModelOp}
                        onUpdateNode={handleUpdateNode}
                        onExportPaintedWebP={handleExportPaintedWebP}
                      />
                    )}
                  </div>
                )}
            </div>

            {workbench === 'animation' && (
              <LazyAnimationPage
                animation={animation}
                disabled={effectiveDisabled}
                isTouchLayout={isTouchLayout}
                onUpdateAnimation={(patch) => setAnimation((prev) => ({ ...prev, ...patch }))}
                onUpdateBoneEuler={handleUpdateBoneEuler}
                onResetRig={handleResetRig}
                onSolveIk={handleSolveIk}
                onLoadMocap={handleLoadMocap}
                onAddKeyframe={handleAddKeyframe}
              />
            )}
          </div>
        )}

        {workbench === 'files' && (
          <LazyFilesPage
            files={files}
            usageIndex={usageIndexRef.current!}
            cacheStats={cacheStats}
            disabled={effectiveDisabled}
            forceEmpty={effectiveEmpty}
            isTouchLayout={isTouchLayout}
            onImportFiles={handleImportFiles}
            onCreateFile={handleCreateFile}
            onDeleteFile={handleDeleteFile}
            onOpenInCodeEditor={(path) => {
              setActiveFilePath(path);
              setWorkbench('code');
            }}
            onImportModelToScene={handleImportModelToScene}
            onRecordUsage={handleRecordUsage}
          />
        )}

        {workbench === 'terminal' && (
          <LazyTerminalPage
            logs={logs}
            history={cmdHistory}
            usageIndex={usageIndexRef.current!}
            disabled={effectiveDisabled}
            forceEmpty={effectiveEmpty}
            isTouchLayout={isTouchLayout}
            onRunCommand={handleRunTerminal}
          />
        )}

        {workbench === 'code' && (
          <LazyCodeEditorPage
            files={files}
            activeFilePath={activeFilePath}
            disabled={effectiveDisabled}
            isTouchLayout={isTouchLayout}
            vscriptResult={vscriptResult}
            onSelectFile={(path) => {
              setActiveFilePath(path);
              handleRecordUsage(path);
            }}
            onSaveAndHotReload={handleSaveAndHotReload}
            onRunVscript={handleRunVscript}
          />
        )}
      </Suspense>
    );
  };

  /* ------------------------- Complete App Shell --------------------------- */
  void historyVersion;
  const formFactor = classifyFormFactor(
    windowWidth,
    typeof window !== 'undefined' ? window.innerHeight : 720,
  );
  const studioShell = (
    <div
      data-form-factor={formFactor}
      data-high-contrast={a11y.highContrast ? 'true' : 'false'}
      data-reduced-motion={a11y.reducedMotion ? 'true' : 'false'}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOverStudio(true);
      }}
      onDragLeave={() => setDragOverStudio(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverStudio(false);
        if (e.dataTransfer?.files?.length) {
          handleImportFiles(e.dataTransfer.files);
          setSrAnnouncement(`Imported ${e.dataTransfer.files.length} dropped asset(s).`);
        }
      }}
      style={{ filter: getColorBlindFilterCss(a11y.colorBlindMode) }}
      className={`h-full w-full flex flex-col md:flex-row bg-[#0A0A0B] text-[#FFFFFF] overflow-hidden relative ${
        a11y.highContrast ? 'contrast-125' : ''
      }`}
    >
      {/* Screen Reader Live Region + SVG Color-Blind Matrices */}
      <div className="sr-only" role="status" aria-live="polite">
        {a11y.screenReaderAnnouncements ? srAnnouncement : ''}
      </div>
      <svg className="absolute w-0 h-0 pointer-events-none" aria-hidden="true">
        <defs>
          <filter id="tsbe-cb-deuteranopia">
            <feColorMatrix type="matrix" values="0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0" />
          </filter>
          <filter id="tsbe-cb-protanopia">
            <feColorMatrix type="matrix" values="0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0" />
          </filter>
          <filter id="tsbe-cb-tritanopia">
            <feColorMatrix type="matrix" values="0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0" />
          </filter>
        </defs>
      </svg>
      {dragOverStudio && (
        <div className="absolute inset-0 z-50 bg-[#0A0A0B]/85 border-2 border-dashed border-[#4A9EFF] flex items-center justify-center pointer-events-none">
          <div className="px-4 py-3 bg-[#141416] border border-[#4A9EFF] rounded-[4px] font-mono text-xs text-[#FFFFFF]">
            Drop glTF / WAV / Image / Script files to import into TSBE VFS
          </div>
        </div>
      )}
      {/* 1. Splash State */}
      {effectiveSplash && (
        <StudioSplashScreen
          onDismiss={() => {
            setShowBootSplash(false);
            if (uiStateOverride === 'splash') setUiStateOverride('normal');
          }}
        />
      )}

      {/* Desktop Left Primary Shell Rail */}
      {!isTouchLayout && (
        <nav className="w-[56px] lg:w-[172px] shrink-0 bg-[#141416] border-r border-[#26262A] flex flex-col justify-between">
          <div>
            <div className="h-11 px-3 border-b border-[#26262A] flex items-center gap-2.5">
              <svg
                viewBox="0 0 24 24"
                className="w-5 h-5 shrink-0 text-[#4A9EFF]"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
                <polyline points="3 7 12 12 21 7" />
                <line x1="12" y1="12" x2="12" y2="22" />
              </svg>
              <div className="hidden lg:flex flex-col min-w-0">
                <span className="text-xs font-semibold tracking-wide text-[#FFFFFF] leading-none">
                  TSBE STUDIO
                </span>
                <span className="font-mono text-[10px] text-[#9A9AA5] mt-0.5 leading-none">
                  Phase C4 · Ready
                </span>
              </div>
            </div>

            <div className="p-2 space-y-1">
              {SHELL_ITEMS.map(({ id, label, Icon }) => {
                const active = section === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSection(id)}
                    title={label}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[4px] text-xs border cursor-pointer ${
                      active
                        ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                        : 'bg-transparent border-transparent text-[#9A9AA5] hover:text-[#FFFFFF] hover:bg-[#1E1E22]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#4A9EFF]' : ''}`} />
                    <span className="hidden lg:inline font-medium">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hidden lg:block p-3 border-t border-[#26262A] space-y-1">
            <div className="font-mono text-[10px] uppercase text-[#9A9AA5]">Workspace</div>
            <div className="text-xs text-[#FFFFFF] truncate">{activeProject.name}</div>
            <div className="font-mono text-[10px] text-[#9A9AA5]">
              host: <span className="text-[#4A9EFF]">{settings.uiHost}</span> ·{' '}
              {bridgeRef.current!.bridgeMode}
            </div>
          </div>
        </nav>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Top Bar: Desktop 6-Page Switcher OR Android Compact Header (keeps sticky chrome <= 15%) */}
        {!isTouchLayout ? (
          <header className="h-11 px-3 border-b border-[#26262A] bg-[#141416] flex items-center justify-between gap-2 shrink-0">
            {section === 'editor' ? (
              <div className="flex items-center gap-1 overflow-x-auto">
                {WORKBENCH_PAGES.map(({ id, label, Icon }, idx) => {
                  const active = workbench === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setWorkbench(id)}
                      title={`${label} (Alt+${idx + 1})`}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-[4px] text-xs border whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                          : 'bg-transparent border-transparent text-[#9A9AA5] hover:text-[#FFFFFF] hover:bg-[#1E1E22]'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#4A9EFF]' : ''}`} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="font-mono text-xs text-[#9A9AA5]">
                TSBE Studio · <span className="text-[#FFFFFF] capitalize">{section}</span>
              </div>
            )}

            {/* Quick QoL Undo/Redo + Accessibility + Game Launch + Layout Switcher + State Verifier */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleUndo}
                disabled={!undoStackRef.current!.canUndo()}
                title="Undo (Ctrl+Z)"
                aria-label="Undo"
                className="h-7 w-7 flex items-center justify-center rounded-[4px] bg-[#0A0A0B] border border-[#26262A] disabled:opacity-35 text-[#FFFFFF] hover:border-[#4A9EFF] cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={!undoStackRef.current!.canRedo()}
                title="Redo (Ctrl+Shift+Z)"
                aria-label="Redo"
                className="h-7 w-7 flex items-center justify-center rounded-[4px] bg-[#0A0A0B] border border-[#26262A] disabled:opacity-35 text-[#FFFFFF] hover:border-[#4A9EFF] cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <select
                aria-label="Accessibility Vision Mode"
                value={a11y.colorBlindMode}
                onChange={(e) => {
                  const mode = e.target.value as ColorBlindMode;
                  setA11y((prev) => ({ ...prev, colorBlindMode: mode }));
                  setSrAnnouncement(`Color mode set to ${mode}.`);
                }}
                className="h-7 px-1.5 text-[11px] font-mono bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] focus:outline-none focus:border-[#4A9EFF]"
              >
                <option value="none">Vision: Std</option>
                <option value="deuteranopia">Vision: Deutan</option>
                <option value="protanopia">Vision: Protan</option>
                <option value="tritanopia">Vision: Tritan</option>
              </select>
              <button
                type="button"
                onClick={() => setA11y((prev) => ({ ...prev, reducedMotion: !prev.reducedMotion }))}
                title="Toggle Reduced Motion"
                className={`h-7 px-2 rounded-[4px] border text-[11px] font-mono cursor-pointer ${
                  a11y.reducedMotion
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {a11y.reducedMotion ? 'Motion: Off' : 'Motion: On'}
              </button>
              <button
                type="button"
                onClick={() => setRunningGame(true)}
                title="Launch Stories of Empires on TSBE (isolated warm-gold game surface)"
                className="h-7 px-2.5 rounded-[4px] bg-[#4A9EFF] text-[#0A0A0B] text-[11px] font-semibold whitespace-nowrap cursor-pointer hover:opacity-90"
              >
                Play Stories
              </button>
              <div className="flex bg-[#0A0A0B] border border-[#26262A] rounded-[4px] p-0.5">
                <button
                  type="button"
                  onClick={() => setSettings((s) => ({ ...s, layoutMode: 'desktop' }))}
                  title="Desktop Landscape Layout"
                  className={`px-2 py-1 rounded-[4px] text-[11px] font-mono flex items-center gap-1 cursor-pointer ${
                    resolvedLayout === 'desktop'
                      ? 'bg-[#1E1E22] text-[#FFFFFF]'
                      : 'text-[#9A9AA5] hover:text-[#FFFFFF]'
                  }`}
                >
                  <Monitor className="w-3 h-3 text-[#4A9EFF]" />
                  <span className="hidden xl:inline">Desktop</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettings((s) => ({ ...s, layoutMode: 'android-portrait' }))}
                  title="Android Portrait Touch Layout"
                  className="px-2 py-1 rounded-[4px] text-[11px] font-mono flex items-center gap-1 cursor-pointer text-[#9A9AA5] hover:text-[#FFFFFF]"
                >
                  <Smartphone className="w-3 h-3 text-[#4A9EFF]" />
                  <span className="hidden xl:inline">Android</span>
                </button>
              </div>

              <select
                aria-label="Inspect UI State"
                value={uiStateOverride}
                onChange={(e) => {
                  const next = e.target.value as UiStateKind;
                  setUiStateOverride(next);
                  if (next === 'normal') {
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }
                }}
                className="h-7 px-2 text-[11px] font-mono bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] focus:outline-none focus:border-[#4A9EFF]"
              >
                {ALL_UI_STATES.map((st) => (
                  <option key={st.id} value={st.id}>
                    State: {st.label}
                  </option>
                ))}
              </select>
            </div>
          </header>
        ) : (
          /* Android Touch Compact Top Bar (strict >= 44px touch targets) */
          <header className="min-h-[52px] px-1.5 py-1 border-b border-[#26262A] bg-[#141416] flex items-center justify-between gap-1 shrink-0 overflow-x-auto">
            <div className="flex items-center gap-1">
              {SHELL_ITEMS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    triggerHapticFeedback('tap');
                    setSection(id);
                  }}
                  aria-label={label}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-[4px] border cursor-pointer ${
                    section === id
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-transparent border-transparent text-[#9A9AA5]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  triggerHapticFeedback('confirm');
                  setRunningGame(true);
                }}
                className="min-h-[44px] px-2.5 text-xs font-semibold rounded-[4px] bg-[#4A9EFF] text-[#0A0A0B] whitespace-nowrap cursor-pointer"
              >
                Play
              </button>
              {section === 'editor' && (workbench === 'viewport' || workbench === 'modeling') && (
                <button
                  type="button"
                  onClick={() => setTouchDrawerOpen((v) => !v)}
                  className={`min-h-[44px] px-2.5 text-xs rounded-[4px] border flex items-center gap-1 cursor-pointer ${
                    touchDrawerOpen
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                  }`}
                >
                  <PanelRight className="w-3.5 h-3.5 text-[#4A9EFF]" />
                  <span>Tools</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setSettings((s) => ({
                    ...s,
                    layoutMode:
                      resolvedLayout === 'android-portrait'
                        ? 'android-landscape'
                        : resolvedLayout === 'android-landscape'
                          ? 'desktop'
                          : 'android-portrait',
                  }))
                }
                className="min-h-[44px] px-2 text-[11px] font-mono bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] cursor-pointer"
                title="Cycle Android Portrait -> Android Landscape -> Desktop"
              >
                {resolvedLayout === 'android-portrait' ? 'Land.' : 'Desk.'}
              </button>
            </div>
          </header>
        )}

        {/* Active UX State Banners (Offline / Loading / Disabled / Error / Success) */}
        {effectiveOffline && (
          <OfflineBanner
            onRetry={() => {
              if (uiStateOverride === 'offline') setUiStateOverride('normal');
              setIsOffline(typeof navigator !== 'undefined' ? !navigator.onLine : false);
            }}
          />
        )}
        <LoadingBanner jobs={jobs} forced={effectiveLoading} />
        {effectiveDisabled && (
          <DisabledStateNotice reason="Scene writes & script execution paused while locked." />
        )}
        {effectiveError && (
          <ErrorBanner
            message={effectiveError}
            onRetry={() => {
              setErrorMsg(null);
              if (uiStateOverride === 'error') setUiStateOverride('normal');
            }}
            onDismiss={() => {
              setErrorMsg(null);
              if (uiStateOverride === 'error') setUiStateOverride('normal');
            }}
          />
        )}
        {effectiveSuccess && (
          <SuccessBanner
            message={effectiveSuccess}
            onDismiss={() => {
              setSuccessMsg(null);
              if (uiStateOverride === 'success') setUiStateOverride('normal');
            }}
          />
        )}

        {/* Shell Pages or 6-Page Editor Workbench */}
        {section === 'home' && (
          <HomeShellPage
            activeProject={activeProject}
            bridgeMode={bridgeRef.current!.bridgeMode}
            settings={settings}
            onOpenEditor={(page) => {
              setSection('editor');
              if (page) setWorkbench(page);
            }}
            onOpenProjects={() => setSection('projects')}
            onSetLayoutMode={(mode) => setSettings((s) => ({ ...s, layoutMode: mode }))}
            onLaunchGame={() => setRunningGame(true)}
          />
        )}

        {section === 'projects' && (
          <ProjectsShellPage
            projects={projects}
            activeProjectId={activeProject.id}
            onSelectProject={(id) => {
              setActiveProjectId(id);
              setSection('editor');
              setWorkbench('viewport');
            }}
            onCreateProject={handleCreateProject}
          />
        )}

        {section === 'settings' && (
          <SettingsShellPage
            settings={settings}
            uiStateOverride={uiStateOverride}
            jobs={jobs}
            cacheStats={cacheStats}
            usageCount={usageIndexRef.current!.size()}
            onUpdate={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
            onSelectUiState={(st) => {
              setUiStateOverride(st);
              if (st === 'splash') setShowBootSplash(true);
            }}
            onRunSampleJob={handleRunSampleJob}
          />
        )}

        {section === 'components' && (
          <StudioHighEndShowcase
            reducedMotion={a11y.reducedMotion}
            onClose={() => setSection('editor')}
          />
        )}

        {section === 'editor' && renderEditorContent()}

        {/* Android Touch Thumb-Zone Bottom 6-Page Navigation Bar (>= 44x44px touch targets) */}
        {isTouchLayout && section === 'editor' && (
          <nav
            aria-label="Mobile 6-page workbench navigation"
            className="h-14 shrink-0 border-t border-[#26262A] bg-[#141416] grid grid-cols-6 gap-0.5 px-1 py-1"
          >
            {WORKBENCH_PAGES.map(({ id, shortLabel, Icon }) => {
              const active = workbench === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setWorkbench(id)}
                  className={`min-h-[44px] rounded-[4px] border flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                    active
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-transparent border-transparent text-[#9A9AA5]'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${active ? 'text-[#4A9EFF]' : ''}`} />
                  <span className="text-[10px] font-medium leading-none">{shortLabel}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </div>
  );

  const activeSurface = runningGame ? (
    <Suspense fallback={<WorkbenchSkeleton label="Loading Stories of Empires on TSBE" />}>
      <LazyStoriesOfEmpires
        isTouchLayout={isTouchLayout}
        onExitToStudio={() => setRunningGame(false)}
      />
    </Suspense>
  ) : (
    studioShell
  );

  // When Android Portrait / Landscape preview is explicitly selected on a desktop screen,
  // render it inside an honest aspect-locked touch viewport frame with a 1-click Return to Desktop bar.
  if (isFramedAndroidPreview) {
    const isPortrait = resolvedLayout === 'android-portrait';
    return (
      <div className="h-screen w-screen bg-[#0A0A0B] flex flex-col items-center justify-center p-4 gap-3 overflow-auto">
        <div className="flex items-center gap-2 font-mono text-xs text-[#9A9AA5]">
          <Smartphone className="w-3.5 h-3.5 text-[#4A9EFF]" />
          <span>
            Android Touch Preview ({isPortrait ? 'Portrait 390×780' : 'Landscape 844×390'})
          </span>
          <button
            type="button"
            onClick={() =>
              setSettings((s) => ({
                ...s,
                layoutMode: isPortrait ? 'android-landscape' : 'android-portrait',
              }))
            }
            className="px-2.5 py-1 bg-[#141416] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer"
          >
            Rotate ({isPortrait ? 'Landscape' : 'Portrait'})
          </button>
          <button
            type="button"
            onClick={() => setSettings((s) => ({ ...s, layoutMode: 'desktop' }))}
            className="px-2.5 py-1 bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] cursor-pointer"
          >
            Back to Desktop
          </button>
        </div>
        <div
          className="border border-[#4A9EFF] rounded-[4px] overflow-hidden shrink-0"
          style={{
            width: isPortrait ? 390 : 844,
            height: isPortrait ? 780 : 390,
            maxWidth: '100%',
            maxHeight: 'calc(100vh - 64px)',
          }}
        >
          {activeSurface}
        </div>
      </div>
    );
  }

  return <div className="h-screen w-screen overflow-hidden bg-[#0A0A0B]">{activeSurface}</div>;
}
