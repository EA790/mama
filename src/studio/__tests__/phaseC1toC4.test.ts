import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classifyFormFactor,
  getColorBlindFilterCss,
  loadStudioAutosave,
  resolveAndroidUiHost,
  resolveDesktopUiHost,
  saveStudioAutosave,
  TouchGestureRecognizer,
  UndoRedoStack,
} from '../uxPlatform.ts';
import { HIGH_END_COMPONENT_IDS } from '../HighEndComponents.tsx';

test('Phase C1: Android UI fallback chain (Native UI -> WebView -> Native UI) and >=44px touch targets', () => {
  const r1 = resolveAndroidUiHost({ preferNative: true, nativeAvailable: false, webviewAvailable: true });
  assert.equal(r1.active, 'webview-capacitor');
  assert.ok(r1.fallbackChain.length >= 2);

  const r2 = resolveAndroidUiHost({ preferNative: false, nativeAvailable: true, webviewAvailable: false });
  assert.equal(r2.active, 'native-egui');

  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(appSrc.includes('min-w-[44px] min-h-[44px]'), 'Android touch header must enforce >=44px touch targets');
});

test('Phase C2: Desktop UI fallback chain (Tauri -> egui -> Tauri)', () => {
  const d1 = resolveDesktopUiHost({ preferTauri: true, tauriAvailable: false, eguiAvailable: true });
  assert.equal(d1.active, 'egui-native');

  const d2 = resolveDesktopUiHost({ preferTauri: false, tauriAvailable: true, eguiAvailable: false });
  assert.equal(d2.active, 'tauri-react');
});

test('Phase C3: Touch gestures (swipe, long-press, pinch, multi-touch), responsive reflow, and accessibility filters', () => {
  const g = new TouchGestureRecognizer();

  // Swipe right
  g.onStart([{ id: 1, x: 40, y: 100 }], 1000);
  const swipe = g.onEnd([{ id: 1, x: 140, y: 108 }], 1150);
  assert.equal(swipe?.kind, 'swipe');
  if (swipe?.kind === 'swipe') assert.equal(swipe.direction, 'right');

  // Long-press >= 450ms
  g.onStart([{ id: 1, x: 200, y: 200 }], 2000);
  const lp = g.onEnd([{ id: 1, x: 203, y: 202 }], 2520);
  assert.equal(lp?.kind, 'long-press');

  // Pinch zoom
  g.onStart([{ id: 1, x: 100, y: 100 }, { id: 2, x: 200, y: 100 }], 3000);
  const pinch = g.onMove([{ id: 1, x: 75, y: 100 }, { id: 2, x: 225, y: 100 }]);
  assert.equal(pinch?.kind, 'pinch');
  if (pinch?.kind === 'pinch') assert.ok(pinch.scale > 1.4);

  // 3-finger multi-touch
  g.onStart(
    [{ id: 1, x: 50, y: 50 }, { id: 2, x: 90, y: 50 }, { id: 3, x: 130, y: 50 }],
    4000
  );
  const mt = g.onMove([
    { id: 1, x: 10, y: 50 },
    { id: 2, x: 50, y: 50 },
    { id: 3, x: 90, y: 50 },
  ]);
  assert.equal(mt?.kind, 'multi-touch');

  // Responsive reflow form factors
  assert.equal(classifyFormFactor(390, 844), 'phone-portrait');
  assert.equal(classifyFormFactor(740, 390), 'phone-landscape');
  assert.equal(classifyFormFactor(720, 720), 'foldable');
  assert.equal(classifyFormFactor(960, 720), 'tablet');
  assert.equal(classifyFormFactor(1440, 900), 'desktop');

  // Color-blind SVG filter hooks
  assert.equal(getColorBlindFilterCss('none'), 'none');
  assert.equal(getColorBlindFilterCss('deuteranopia'), 'url(#tsbe-cb-deuteranopia)');
  assert.equal(getColorBlindFilterCss('protanopia'), 'url(#tsbe-cb-protanopia)');
  assert.equal(getColorBlindFilterCss('tritanopia'), 'url(#tsbe-cb-tritanopia)');
});

test('Phase C4: All 10 High-End UI components, zero gold in Studio chrome, Undo/Redo, and Autosave', () => {
  assert.equal(HIGH_END_COMPONENT_IDS.length, 10);
  const compSrc = fs.readFileSync('src/studio/HighEndComponents.tsx', 'utf8');
  for (const id of HIGH_END_COMPONENT_IDS) {
    assert.ok(compSrc.includes(`data-component="${id}"`), `Missing high-end component ${id}`);
  }
  // Strict Gold Palette Isolation check: zero #D6B26E or #0A0907 in Studio components
  assert.ok(!compSrc.toUpperCase().includes('#D6B26E'), 'Studio HighEndComponents must contain zero gold');
  assert.ok(!compSrc.toUpperCase().includes('#0A0907'), 'Studio HighEndComponents must contain zero game background');

  // Undo / Redo stack
  const stack = new UndoRedoStack<number>(1, 10);
  stack.push(2);
  stack.push(3);
  assert.equal(stack.undo(), 2);
  assert.equal(stack.undo(), 1);
  assert.equal(stack.redo(), 2);
  stack.push(99);
  assert.equal(stack.canRedo(), false);
  assert.equal(stack.current(), 99);

  // Autosave roundtrip
  const mem = new Map<string, string>();
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  assert.equal(saveStudioAutosave('tsbe.test', { workbench: 'viewport', nodes: 4 }, store), true);
  const loaded = loadStudioAutosave<{ workbench: string; nodes: number }>('tsbe.test', store);
  assert.equal(loaded?.payload.workbench, 'viewport');
  assert.equal(loaded?.payload.nodes, 4);
});
