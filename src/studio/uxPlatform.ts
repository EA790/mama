// TSBE Phase C1–C4 — Platform Host Fallbacks, Touch Gestures, Accessibility,
// Responsive Reflow, Haptics, Undo/Redo Stack & Autosave Manager.

export type AndroidUiHost = 'native-egui' | 'webview-capacitor';
export type DesktopUiHost = 'tauri-react' | 'egui-native';

export interface HostResolution<T extends string> {
  active: T;
  fallbackChain: string[];
}

/** Phase C1: Android UI fallback chain: Native UI -> WebView -> Native UI */
export function resolveAndroidUiHost(opts: {
  preferNative: boolean;
  nativeAvailable: boolean;
  webviewAvailable: boolean;
}): HostResolution<AndroidUiHost> {
  const log: string[] = [];
  if (opts.preferNative) {
    if (opts.nativeAvailable) {
      log.push('Android: Native UI (egui) active');
      return { active: 'native-egui', fallbackChain: log };
    }
    log.push('Android: Native UI unavailable -> falling back to WebView (Capacitor)');
    if (opts.webviewAvailable) {
      log.push('Android: WebView (Capacitor) active');
      return { active: 'webview-capacitor', fallbackChain: log };
    }
    log.push('Android: WebView unavailable -> forcing Native UI software surface');
    return { active: 'native-egui', fallbackChain: log };
  }

  if (opts.webviewAvailable) {
    log.push('Android: WebView (Capacitor) active');
    return { active: 'webview-capacitor', fallbackChain: log };
  }
  log.push('Android: WebView unavailable -> falling back to Native UI (egui)');
  return { active: 'native-egui', fallbackChain: log };
}

/** Phase C2: Desktop UI fallback chain: Tauri -> egui -> Tauri */
export function resolveDesktopUiHost(opts: {
  preferTauri: boolean;
  tauriAvailable: boolean;
  eguiAvailable: boolean;
}): HostResolution<DesktopUiHost> {
  const log: string[] = [];
  if (opts.preferTauri) {
    if (opts.tauriAvailable) {
      log.push('Desktop: Tauri + React UI active');
      return { active: 'tauri-react', fallbackChain: log };
    }
    log.push('Desktop: Tauri unavailable -> falling back to Native egui');
    if (opts.eguiAvailable) {
      log.push('Desktop: Native egui active');
      return { active: 'egui-native', fallbackChain: log };
    }
    log.push('Desktop: Native egui unavailable -> recovering via Tauri/Browser shell');
    return { active: 'tauri-react', fallbackChain: log };
  }

  if (opts.eguiAvailable) {
    log.push('Desktop: Native egui active');
    return { active: 'egui-native', fallbackChain: log };
  }
  log.push('Desktop: Native egui unavailable -> falling back to Tauri + React UI');
  return { active: 'tauri-react', fallbackChain: log };
}

// ---------------------------------------------------------------------------
// Phase C3: Responsive Reflow & Accessibility Preferences
// ---------------------------------------------------------------------------

export type ViewportFormFactor =
  | 'phone-portrait'
  | 'phone-landscape'
  | 'foldable'
  | 'tablet'
  | 'desktop';

export function classifyFormFactor(width: number, height: number): ViewportFormFactor {
  const w = Math.max(240, width);
  const h = Math.max(240, height);
  const aspect = w / h;
  if (w >= 1120) return 'desktop';
  if (w >= 680 && w < 860 && aspect >= 0.85 && aspect <= 1.2) return 'foldable';
  if (w >= 768) return 'tablet';
  return w >= h ? 'phone-landscape' : 'phone-portrait';
}

export type ColorBlindMode = 'none' | 'deuteranopia' | 'protanopia' | 'tritanopia';

export interface AccessibilityConfig {
  colorBlindMode: ColorBlindMode;
  highContrast: boolean;
  reducedMotion: boolean;
  screenReaderAnnouncements: boolean;
}

export const DEFAULT_A11Y_CONFIG: AccessibilityConfig = {
  colorBlindMode: 'none',
  highContrast: false,
  reducedMotion: false,
  screenReaderAnnouncements: true,
};

export function getColorBlindFilterCss(mode: ColorBlindMode): string {
  switch (mode) {
    case 'deuteranopia':
      return 'url(#tsbe-cb-deuteranopia)';
    case 'protanopia':
      return 'url(#tsbe-cb-protanopia)';
    case 'tritanopia':
      return 'url(#tsbe-cb-tritanopia)';
    default:
      return 'none';
  }
}

// ---------------------------------------------------------------------------
// Phase C3: Touch Gesture Recognizer (Swipe, Long-Press, Pinch, Multi-Touch)
// ---------------------------------------------------------------------------

export interface TouchPointSample {
  id: number;
  x: number;
  y: number;
}

export type RecognizedGesture =
  | { kind: 'swipe'; direction: 'left' | 'right' | 'up' | 'down'; distancePx: number }
  | { kind: 'long-press'; durationMs: number; x: number; y: number }
  | { kind: 'pinch'; scale: number; centerX: number; centerY: number }
  | { kind: 'multi-touch'; fingerCount: number; deltaX: number; deltaY: number };

export class TouchGestureRecognizer {
  private startPoints: TouchPointSample[] = [];
  private startTimeMs = 0;
  private startPinchDist = 0;

  onStart(points: TouchPointSample[], nowMs: number): void {
    this.startPoints = points.map((p) => ({ ...p }));
    this.startTimeMs = nowMs;
    if (points.length >= 2) {
      this.startPinchDist = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
    } else {
      this.startPinchDist = 0;
    }
  }

  onMove(points: TouchPointSample[]): RecognizedGesture | null {
    if (points.length >= 3 && this.startPoints.length >= 3) {
      const dx = points[0].x - this.startPoints[0].x;
      const dy = points[0].y - this.startPoints[0].y;
      if (Math.hypot(dx, dy) >= 24) {
        return { kind: 'multi-touch', fingerCount: points.length, deltaX: dx, deltaY: dy };
      }
    }
    if (points.length === 2 && this.startPinchDist > 8) {
      const curDist = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
      const scale = curDist / this.startPinchDist;
      if (Math.abs(scale - 1) >= 0.08) {
        return {
          kind: 'pinch',
          scale: Number(scale.toFixed(3)),
          centerX: (points[0].x + points[1].x) * 0.5,
          centerY: (points[0].y + points[1].y) * 0.5,
        };
      }
    }
    return null;
  }

  onEnd(endPoints: TouchPointSample[], nowMs: number): RecognizedGesture | null {
    if (this.startPoints.length === 0 || endPoints.length === 0) return null;
    const p0 = this.startPoints[0];
    const p1 = endPoints[0];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dist = Math.hypot(dx, dy);
    const elapsed = Math.max(0, nowMs - this.startTimeMs);

    if (dist < 14 && elapsed >= 450) {
      return { kind: 'long-press', durationMs: elapsed, x: p1.x, y: p1.y };
    }
    if (dist >= 44) {
      const direction =
        Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
      return { kind: 'swipe', direction, distancePx: Math.round(dist) };
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Phase C4: QoL — Undo/Redo History Stack, Autosave, Haptics
// ---------------------------------------------------------------------------

export class UndoRedoStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  private present: T;
  private readonly maxDepth: number;

  constructor(initial: T, maxDepth = 100) {
    this.present = initial;
    this.maxDepth = Math.max(5, maxDepth);
  }

  current(): T {
    return this.present;
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  depth(): { past: number; future: number } {
    return { past: this.past.length, future: this.future.length };
  }

  push(next: T): void {
    this.past.push(this.present);
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    this.present = next;
    this.future = [];
  }

  undo(): T {
    const prev = this.past.pop();
    if (prev === undefined) return this.present;
    this.future.push(this.present);
    this.present = prev;
    return this.present;
  }

  redo(): T {
    const next = this.future.pop();
    if (next === undefined) return this.present;
    this.past.push(this.present);
    this.present = next;
    return this.present;
  }
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AutosaveEnvelope<T> {
  version: number;
  savedAtIso: string;
  payload: T;
}

export function saveStudioAutosave<T>(
  key: string,
  payload: T,
  storage?: StorageLike | null
): boolean {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return false;
  try {
    const envelope: AutosaveEnvelope<T> = {
      version: 1,
      savedAtIso: new Date().toISOString(),
      payload,
    };
    store.setItem(key, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function loadStudioAutosave<T>(
  key: string,
  storage?: StorageLike | null
): AutosaveEnvelope<T> | null {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AutosaveEnvelope<T>;
    if (!parsed || parsed.version !== 1 || !('payload' in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function triggerHapticFeedback(pattern: 'tap' | 'confirm' | 'warning' = 'tap'): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  const ms = pattern === 'confirm' ? [12, 24, 14] : pattern === 'warning' ? [30, 20, 30] : 10;
  try {
    return navigator.vibrate(ms);
  } catch {
    return false;
  }
}
