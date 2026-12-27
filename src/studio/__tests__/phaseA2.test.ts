import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  BackgroundJobQueue,
  LAZY_WORKBENCH_PAGES,
  LruCache,
  NATIVE_FILE_PICKER_ACCEPT,
  SEARCH_DEBOUNCE_MS,
  UsageIndex,
  classifyImportedFile,
  convertPhotoToWebP,
  debounce,
  paginate,
  rankAutocomplete,
  shouldRenderViewport,
} from '../performance';
import { ALL_UI_STATES } from '../UiStates';
import { WORKBENCH_PAGE_ORDER } from '../types';
import {
  TsbeWorkbenchBridge,
  evaluateVscriptGraph,
  parseModelPreview,
  parseWavBuffer,
  solveTwoBoneIk,
  splitArgs,
  synthesizeDemoWav,
} from '../workbenchBridge';

describe('Phase A2 — 1. 6-Page Workbench Switcher & Native UI Parity', () => {
  test('WORKBENCH_PAGE_ORDER defines all 6 canonical pages in order', () => {
    assert.deepEqual([...WORKBENCH_PAGE_ORDER], [
      'viewport',
      'modeling',
      'animation',
      'files',
      'terminal',
      'code',
    ]);
  });

  test('ui_host="native" Rust egui shell.rs mirrors all 6 pages with slot mapping', () => {
    const shellRs = readFileSync(
      resolve(process.cwd(), '_engine/TSBE/core-rust/crates/tsbe-native-ui/src/shell.rs'),
      'utf8',
    );
    const inputRs = readFileSync(
      resolve(process.cwd(), '_engine/TSBE/core-rust/crates/tsbe-native-ui/src/input.rs'),
      'utf8',
    );
    for (const variant of ['Viewport', 'Modeling', 'Animation', 'Files', 'Terminal', 'CodeEditor']) {
      assert.ok(shellRs.includes(variant), `shell.rs missing Page::${variant}`);
    }
    assert.ok(shellRs.includes('pub const ALL: [Page; 6]'));
    assert.ok(shellRs.includes('pub fn from_slot(slot: usize)'));
    assert.ok(inputRs.includes('Page::from_slot(slot.floor() as usize)'));
  });
});

describe('Phase A2 — 2. All 6 Pages Wired to Rust Workbench Protocol', () => {
  test('Page 1 (Viewport) & Page 5 (Terminal): Session::run_command mutates scene & parses quotes', () => {
    assert.deepEqual(splitArgs('add "cube" \'test\''), { ok: true, args: ['add', 'cube', 'test'] });
    assert.equal(splitArgs('echo "unterminated').ok, false);

    const wb = new TsbeWorkbenchBridge();
    const initialCount = wb.nodes.length;
    assert.equal(wb.execTerm('add torus').ok, true);
    assert.equal(wb.nodes.length, initialCount + 1);

    const addedId = wb.selectedNodeId;
    assert.equal(wb.execTerm('move 1.5 0.75 -0.5').ok, true);
    const moved = wb.nodes.find((n) => n.id === addedId);
    assert.ok(moved);
    assert.deepEqual(moved.position, [1.5, 0.75, -0.5]);

    assert.equal(wb.execTerm('rotate 1.25').ok, true);
    assert.equal(moved.rotationY, 1.25);

    assert.equal(wb.execTerm('scale 1.4').ok, true);
    assert.equal(moved.scale, 1.4);

    const runRes = wb.execTerm('run Scripts/setup.wb');
    assert.equal(runRes.ok, true);
    assert.ok(String(runRes.data?.output).includes('executed Scripts/setup.wb'));

    const badRes = wb.execTerm('unknown_cmd_xyz');
    assert.equal(badRes.ok, false);
  });

  test('Page 2 (Modeling): mesh, csg, sculpt, uv, texture, material presets + undo', () => {
    const wb = new TsbeWorkbenchBridge();
    assert.equal(wb.exec('mesh', 'primitive', { kind: 'sphere' }).ok, true);
    assert.equal(wb.modeling.primitive, 'sphere');

    const vertsBefore = wb.modeling.verts;
    assert.equal(wb.exec('mesh', 'subdivide').ok, true);
    assert.ok(wb.modeling.verts > vertsBefore);

    assert.equal(wb.exec('csg', 'subtract').ok, true);
    assert.ok(wb.modeling.csgHistory.length > 0);

    assert.equal(wb.exec('sculpt', 'stroke', { brush: 'mask', radius: 0.4, strength: 0.5 }).ok, true);
    assert.ok(wb.modeling.maskedVerts > 0);
    assert.equal(wb.exec('sculpt', 'clear_mask').ok, true);
    assert.equal(wb.modeling.maskedVerts, 0);

    assert.equal(wb.exec('uv', 'unwrap', { mode: 'spherical' }).ok, true);
    assert.equal(wb.modeling.uvMode, 'spherical');
    assert.equal(wb.exec('uv', 'pack').ok, true);

    assert.equal(wb.exec('texture', 'stroke').ok, true);
    assert.equal(wb.modeling.texStrokes, 1);

    assert.equal(wb.exec('material', 'preset', { name: 'chrome' }).ok, true);
    assert.equal(wb.modeling.materialPreset, 'chrome');

    assert.equal(wb.exec('mesh', 'undo').ok, true);
  });

  test('Page 3 (Animation): timeline, rig pose/reset, 2-bone analytical IK, mocap', () => {
    const wb = new TsbeWorkbenchBridge();
    assert.equal(wb.exec('timeline', 'state').ok, true);

    assert.equal(wb.exec('rig', 'pose', { boneId: 6, eulerDeg: [35, 10, -5] }).ok, true);
    assert.deepEqual(wb.rig.find((b) => b.id === 6)?.eulerDeg, [35, 10, -5]);
    assert.equal(wb.exec('rig', 'reset').ok, true);
    assert.deepEqual(wb.rig.find((b) => b.id === 6)?.eulerDeg, [12, 0, 0]);

    const ik = solveTwoBoneIk([0, 1.35, 0], [0.65, 1.15, 0.35], [0, 1.35, 1], 0.55, 0.52);
    assert.equal(ik.reachable, true);
    assert.ok(ik.error < 0.01);

    const mocapRes = wb.exec('mocap', 'demo');
    assert.equal(mocapRes.ok, true);
    assert.equal(mocapRes.data?.landmarks, 33);
  });

  test('Page 4 (Files) & Page 6 (Code Editor): VFS CRUD, glTF/WAV preview, VScript VM', () => {
    const wb = new TsbeWorkbenchBridge();
    assert.equal(wb.exec('fs', 'write', { path: 'Scripts/test.wb', content: 'stats\n' }).ok, true);
    assert.equal(wb.files.some((f) => f.path === 'Scripts/test.wb'), true);
    assert.equal(wb.exec('fs', 'remove', { path: 'Scripts/test.wb' }).ok, true);

    const gltf = parseModelPreview(
      'hero.gltf',
      JSON.stringify({
        nodes: [{ name: 'root' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ count: 360 }],
      }),
    );
    assert.ok(gltf);
    assert.equal(gltf.meshes, 1);
    assert.equal(gltf.triangles, 120);

    const wav = synthesizeDemoWav();
    const b64 = wav.dataUrl.split(',')[1];
    const rawBytes = Buffer.from(b64, 'base64');
    const wavArrayBuffer = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength);
    const parsedWav = parseWavBuffer(wavArrayBuffer);
    assert.equal(parsedWav.sampleRate, 22050);
    assert.equal(parsedWav.channels, 1);
    assert.equal(parsedWav.peaks.length, 48);

    const vscriptRes = wb.exec('vscript', 'run', { path: 'Scripts/greet.vb.json' });
    assert.equal(vscriptRes.ok, true);
    assert.equal(vscriptRes.data?.output, '2 + 3 = 5: TSBE VScript VM is live');

    const badGraph = evaluateVscriptGraph('{ invalid json');
    assert.equal(badGraph.ok, false);
  });
});

describe('Phase A2 — 4. All 8 UI/UX States Covered', () => {
  test('ALL_UI_STATES exposes Empty, Offline, Loading, Success, Disabled, Error, Skeleton, Splash', () => {
    const ids = ALL_UI_STATES.map((s) => s.id);
    for (const required of [
      'empty',
      'offline',
      'loading',
      'success',
      'disabled',
      'error',
      'skeleton',
      'splash',
    ] as const) {
      assert.ok(ids.includes(required), `missing UI state: ${required}`);
    }
  });
});

describe('Phase A2 — 6. All 9 Performance Features', () => {
  test('Perf 1: Native File Picker accepts glTF/OBJ/WAV/images and classifies correctly', () => {
    assert.ok(NATIVE_FILE_PICKER_ACCEPT.includes('.gltf'));
    assert.ok(NATIVE_FILE_PICKER_ACCEPT.includes('.wav'));
    assert.ok(NATIVE_FILE_PICKER_ACCEPT.includes('.png'));
    assert.equal(classifyImportedFile('armor.gltf'), 'model');
    assert.equal(classifyImportedFile('click.wav'), 'audio');
    assert.equal(classifyImportedFile('albedo.jpg'), 'image');
    assert.equal(classifyImportedFile('logic.vb.json'), 'vscript');
  });

  test('Perf 2: WebP photo conversion produces compact WebP output', async () => {
    const fakePhoto = new Blob([new Uint8Array(4096)], { type: 'image/png' });
    const res = await convertPhotoToWebP(fakePhoto, 0.82);
    assert.equal(res.converted, true);
    assert.ok(res.webpDataUrl.startsWith('data:image/webp'));
    assert.ok(res.webpBytes < res.originalBytes);
  });

  test('Perf 3: Lazy load registry maps all 6 workbench pages to distinct chunks', () => {
    const chunks = Object.values(LAZY_WORKBENCH_PAGES).map((p) => p.chunk);
    assert.equal(chunks.length, 6);
    assert.equal(new Set(chunks).size, 6);
  });

  test('Perf 4: UsageIndex ranks most-used keys first', () => {
    const idx = new UsageIndex();
    idx.record('a.wb', 100);
    idx.record('b.wb', 101);
    idx.record('b.wb', 102);
    idx.record('b.wb', 103);
    const top = idx.top(2);
    assert.equal(top[0].key, 'b.wb');
    assert.equal(top[0].count, 3);
  });

  test('Perf 5: LruCache evicts least-recently-used and tracks hit rate', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('k1', 1);
    cache.set('k2', 2);
    assert.equal(cache.get('k1'), 1); // refresh k1
    cache.set('k3', 3); // evicts k2
    assert.equal(cache.has('k2'), false);
    assert.equal(cache.has('k1'), true);
    assert.equal(cache.has('k3'), true);
    assert.equal(cache.stats().hits, 1);
  });

  test('Perf 6: 300ms Debounce + Autocomplete ranking', async () => {
    assert.equal(SEARCH_DEBOUNCE_MS, 300);
    let calls = 0;
    const fn = debounce(() => {
      calls += 1;
    }, 30);
    fn();
    fn();
    fn();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls, 1);

    const idx = new UsageIndex();
    idx.record('Scripts/setup.wb');
    idx.record('Scripts/setup.wb');
    const ranked = rankAutocomplete('scr', ['Scripts/greet.vb.json', 'Scripts/setup.wb', 'Assets/a.gltf'], idx);
    assert.equal(ranked[0], 'Scripts/setup.wb');
  });

  test('Perf 7: Pagination slices deterministically', () => {
    const items = Array.from({ length: 15 }, (_, i) => i + 1);
    const p1 = paginate(items, 1, 6);
    assert.deepEqual(p1.items, [1, 2, 3, 4, 5, 6]);
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.hasPrev, false);
    assert.equal(p1.hasNext, true);

    const p3 = paginate(items, 3, 6);
    assert.deepEqual(p3.items, [13, 14, 15]);
    assert.equal(p3.hasPrev, true);
    assert.equal(p3.hasNext, false);
  });

  test('Perf 8: BackgroundJobQueue executes priority jobs asynchronously', async () => {
    const q = new BackgroundJobQueue();
    const order: string[] = [];
    const p1 = q.enqueue(
      'First',
      async (prog) => {
        prog(50);
        await new Promise((r) => setTimeout(r, 15));
        order.push('first');
        return 1;
      },
      1,
    );
    const p2 = q.enqueue(
      'Low',
      async () => {
        order.push('low');
        return 2;
      },
      0,
    );
    const p3 = q.enqueue(
      'High',
      async () => {
        order.push('high');
        return 3;
      },
      10,
    );
    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.deepEqual(order, ['first', 'high', 'low']);
    assert.equal(
      q.snapshot().every((j) => j.status === 'done'),
      true,
    );
  });

  test('Perf 9: Viewport lazy load pauses when offscreen, inactive tab, or hidden document', () => {
    assert.equal(shouldRenderViewport(true, true, true), true);
    assert.equal(shouldRenderViewport(false, true, true), false);
    assert.equal(shouldRenderViewport(true, false, true), false);
    assert.equal(shouldRenderViewport(true, true, false), false);
  });
});
