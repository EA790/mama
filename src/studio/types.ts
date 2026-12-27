export type ShellSection = 'home' | 'projects' | 'settings' | 'components' | 'editor';

export type WorkbenchPage =
  | 'viewport'
  | 'modeling'
  | 'animation'
  | 'files'
  | 'terminal'
  | 'code';

export const WORKBENCH_PAGE_ORDER: readonly WorkbenchPage[] = [
  'viewport',
  'modeling',
  'animation',
  'files',
  'terminal',
  'code',
] as const;

export type ViewportDisplayMode = 'webgl2' | 'golden';
export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type CameraPreset = 'perspective' | 'front' | 'top' | 'side';
export type PrimitiveKind = 'sentinel' | 'sphere' | 'cube' | 'cylinder' | 'torus' | 'cone' | 'plane';

export type SculptBrush = 'draw' | 'inflate' | 'smooth' | 'pinch' | 'flatten' | 'mask';
export type UvMode = 'box' | 'planar' | 'spherical';
export type CsgOp = 'union' | 'subtract' | 'intersect';
export type MaterialPreset = 'matte' | 'plastic' | 'brushed' | 'chrome' | 'glass' | 'clay' | 'emissive';

export type UiStateKind =
  | 'normal'
  | 'empty'
  | 'offline'
  | 'loading'
  | 'success'
  | 'disabled'
  | 'error'
  | 'skeleton'
  | 'splash';

export type LayoutMode = 'auto' | 'desktop' | 'android-portrait' | 'android-landscape';

export interface SceneNode {
  id: string;
  name: string;
  kind: PrimitiveKind;
  position: [number, number, number];
  rotationY: number;
  scale: number;
  metallic: number;
  roughness: number;
  clearcoat?: number;
  transmission?: number;
  albedo: [number, number, number];
  sculptAmp: number;
  visible: boolean;
  locked?: boolean;
  verts?: number;
  faces?: number;
}

export interface KeyframeTrack {
  id: string;
  name: string;
  interp: 'step' | 'linear' | 'cubic';
  keys: number[];
}

export interface RigBone {
  id: number;
  name: string;
  parent: number | null;
  eulerDeg: [number, number, number];
  length: number;
}

export interface IkSolveResult {
  root: [number, number, number];
  mid: [number, number, number];
  end: [number, number, number];
  target: [number, number, number];
  error: number;
  reachable: boolean;
}

export interface MocapClip {
  name: string;
  frames: number;
  fps: number;
  landmarks: number;
  confidence: number;
}

export interface AnimationState {
  playing: boolean;
  frame: number;
  totalFrames: number;
  fps: number;
  speed: number;
  loop: boolean;
  activeClip: string;
  tracks: KeyframeTrack[];
  rig: RigBone[];
  selectedBoneId: number;
  ikTarget: [number, number, number];
  ikResult: IkSolveResult;
  mocap: MocapClip | null;
}

export interface ModelingState {
  primitive: Exclude<PrimitiveKind, 'sentinel'>;
  verts: number;
  faces: number;
  uvMode: UvMode;
  uvCoverage: number;
  brush: SculptBrush;
  brushRadius: number;
  brushStrength: number;
  brushInvert: boolean;
  maskedVerts: number;
  csgHistory: string[];
  materialPreset: MaterialPreset;
  clearcoat: number;
  transmission: number;
  ior: number;
  undoDepth: number;
  texStrokes: number;
}

export type VfsKind = 'scene' | 'script' | 'vscript' | 'model' | 'audio' | 'image' | 'shader' | 'header' | 'doc';

export interface VfsFile {
  path: string;
  folder: string;
  kind: VfsKind;
  sizeBytes: number;
  content: string;
  dirty?: boolean;
  webpDataUrl?: string;
  originalBytes?: number;
  audioBufferUrl?: string;
  gltfSummary?: { meshes: number; nodes: number; primitives: number; triangles: number };
  wavSummary?: { sampleRate: number; channels: number; durationSec: number; peaks: number[] };
}

export interface TerminalEntry {
  seq: number;
  level: 'trace' | 'info' | 'warn' | 'error';
  text: string;
}

export interface BackgroundJob {
  id: string;
  label: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  detail?: string;
  durationMs?: number;
}

export interface ViewportMetrics {
  fps: number;
  frameMs: number;
  triangles: number;
  ramMb: number | null;
  contextLost: boolean;
  webgl2Supported: boolean;
}

export interface StudioSettings {
  uiHost: 'webview' | 'native';
  showGrid: boolean;
  showHud: boolean;
  wireframe: boolean;
  targetProfile: 'desktop-vk11' | 'android-gles3' | 'ci-sw-pbr';
  preferVulkan13Ext: boolean;
  layoutMode: LayoutMode;
  autoWebpConvert: boolean;
  hotReloadOnSave: boolean;
}

export interface StudioProject {
  id: string;
  name: string;
  path: string;
  rendererTarget: string;
  triangleBudget: number;
  lastModified: string;
  description: string;
}

export interface VscriptEvalResult {
  ok: boolean;
  output: string;
  stepsExecuted: number;
  trace: string[];
  error?: string;
}

export interface WorkspaceFileEntry {
  id: string;
  path: string;
  folder: string;
  language: string;
  status: string;
  summary: string;
  content: string;
  codeTabId?: string;
}
