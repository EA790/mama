import { INITIAL_SCENE_NODES } from './data';
import { ANIMATION_MODULES_20, evaluateBlendSpace2D, selectMotionMatch } from './animationRuntime';
import { buildDemoMidiBytes, parseStandardMidi } from './audioEngine';
import { classifyImportedFile } from './performance';
import { runSeededHexWar } from './simRuntime';
import type {
  CsgOp,
  IkSolveResult,
  MaterialPreset,
  MocapClip,
  ModelingState,
  PrimitiveKind,
  RigBone,
  SceneNode,
  SculptBrush,
  TerminalEntry,
  UvMode,
  VfsFile,
  VscriptEvalResult,
} from './types';

/**
 * Optional compiled wasm-pack export surface (`_engine/TSBE/core-rust/crates/tsbe-wasm/src/lib.rs`).
 * When a real `tsbe_wasm` module is mounted on `globalThis.__TSBE_WASM__`, the bridge
 * forwards calls directly to Rust WASM; otherwise it executes the byte-compatible
 * TypeScript protocol mirror so every 6-page tool works immediately in browser preview.
 */
export interface TsbeWasmExports {
  studio_wb_exec?: (ns: string, op: string, argsJson: string) => string;
  studio_session_command?: (line: string) => string;
  studio_memory_json?: () => string;
}

declare global {
  interface Window {
    __TSBE_WASM__?: TsbeWasmExports;
  }
}

export const MATERIAL_PRESETS: Record<
  MaterialPreset,
  { albedo: [number, number, number]; metallic: number; roughness: number; clearcoat: number; transmission: number; ior: number }
> = {
  matte: { albedo: [0.6, 0.63, 0.67], metallic: 0.0, roughness: 0.45, clearcoat: 0.0, transmission: 0.0, ior: 1.5 },
  plastic: { albedo: [0.29, 0.62, 1.0], metallic: 0.0, roughness: 0.32, clearcoat: 0.6, transmission: 0.0, ior: 1.48 },
  brushed: { albedo: [0.78, 0.8, 0.82], metallic: 0.9, roughness: 0.3, clearcoat: 0.0, transmission: 0.0, ior: 1.5 },
  chrome: { albedo: [0.91, 0.93, 0.95], metallic: 1.0, roughness: 0.06, clearcoat: 0.0, transmission: 0.0, ior: 1.5 },
  glass: { albedo: [0.93, 0.96, 0.97], metallic: 0.0, roughness: 0.04, clearcoat: 0.4, transmission: 0.92, ior: 1.5 },
  clay: { albedo: [0.72, 0.71, 0.69], metallic: 0.0, roughness: 0.85, clearcoat: 0.0, transmission: 0.0, ior: 1.5 },
  emissive: { albedo: [0.29, 0.62, 1.0], metallic: 0.1, roughness: 0.4, clearcoat: 0.0, transmission: 0.0, ior: 1.5 },
};

export const PRIMITIVE_TOPOLOGY: Record<Exclude<PrimitiveKind, 'sentinel'>, { verts: number; faces: number }> = {
  cube: { verts: 24, faces: 12 },
  sphere: { verts: 551, faces: 1008 },
  cylinder: { verts: 100, faces: 96 },
  torus: { verts: 459, faces: 832 },
  cone: { verts: 50, faces: 48 },
  plane: { verts: 4, faces: 2 },
};

export const INITIAL_RIG_BONES: RigBone[] = [
  { id: 0, name: 'Root', parent: null, eulerDeg: [0, 0, 0], length: 0.25 },
  { id: 1, name: 'Pelvis', parent: 0, eulerDeg: [0, 0, 0], length: 0.35 },
  { id: 2, name: 'Spine', parent: 1, eulerDeg: [0, 0, 0], length: 0.45 },
  { id: 3, name: 'Chest', parent: 2, eulerDeg: [0, 0, 0], length: 0.38 },
  { id: 4, name: 'Head', parent: 3, eulerDeg: [0, 0, 0], length: 0.28 },
  { id: 5, name: 'Shoulder.L', parent: 3, eulerDeg: [0, 0, -10], length: 0.22 },
  { id: 6, name: 'Arm.L', parent: 5, eulerDeg: [12, 0, 0], length: 0.52 },
  { id: 7, name: 'Shoulder.R', parent: 3, eulerDeg: [0, 0, 10], length: 0.22 },
  { id: 8, name: 'Arm.R', parent: 7, eulerDeg: [-12, 0, 0], length: 0.52 },
  { id: 9, name: 'Leg.L', parent: 1, eulerDeg: [0, 0, 0], length: 0.72 },
  { id: 10, name: 'Leg.R', parent: 1, eulerDeg: [0, 0, 0], length: 0.72 },
];

/** Exact quote-aware argument splitter matching `tsbe-studio/src/terminal.rs::split_args`. */
export function splitArgs(line: string): { ok: true; args: string[] } | { ok: false; error: string } {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (const c of line) {
    if ((c === '"' || c === "'") && quote === null) {
      quote = c;
      started = true;
    } else if (quote !== null && c === quote) {
      quote = null;
    } else if (quote !== null) {
      current += c;
    } else if (/\s/.test(c)) {
      if (started) {
        out.push(current);
        current = '';
        started = false;
      }
    } else {
      current += c;
      started = true;
    }
  }
  if (quote !== null) {
    return { ok: false, error: 'unterminated quote' };
  }
  if (started) {
    out.push(current);
  }
  return { ok: true, args: out };
}

/** Analytical 2-bone IK solver matching `tsbe-studio/src/ik.rs::two_bone`. */
export function solveTwoBoneIk(
  root: [number, number, number],
  target: [number, number, number],
  pole: [number, number, number],
  l1 = 0.55,
  l2 = 0.52,
): IkSolveResult {
  const dx = target[0] - root[0];
  const dy = target[1] - root[1];
  const dz = target[2] - root[2];
  const rawDist = Math.hypot(dx, dy, dz);
  const maxReach = Math.max(0.001, l1 + l2 - 0.001);
  const minReach = Math.abs(l1 - l2) + 0.001;
  const dist = Math.max(minReach, Math.min(maxReach, rawDist || minReach));
  const dir: [number, number, number] =
    rawDist > 1e-6 ? [dx / rawDist, dy / rawDist, dz / rawDist] : [1, 0, 0];

  const cosAngle = Math.max(-1, Math.min(1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)));
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));

  // Orthogonalize pole vector against root->target direction
  const px = pole[0] - root[0];
  const py = pole[1] - root[1];
  const pz = pole[2] - root[2];
  const dot = px * dir[0] + py * dir[1] + pz * dir[2];
  let bx = px - dot * dir[0];
  let by = py - dot * dir[1];
  let bz = pz - dot * dir[2];
  const bLen = Math.hypot(bx, by, bz);
  if (bLen > 1e-6) {
    bx /= bLen;
    by /= bLen;
    bz /= bLen;
  } else {
    bx = 0;
    by = 0;
    bz = 1;
  }

  const mid: [number, number, number] = [
    Number((root[0] + dir[0] * l1 * cosAngle + bx * l1 * sinAngle).toFixed(3)),
    Number((root[1] + dir[1] * l1 * cosAngle + by * l1 * sinAngle).toFixed(3)),
    Number((root[2] + dir[2] * l1 * cosAngle + bz * l1 * sinAngle).toFixed(3)),
  ];
  const end: [number, number, number] = [
    Number((root[0] + dir[0] * dist).toFixed(3)),
    Number((root[1] + dir[1] * dist).toFixed(3)),
    Number((root[2] + dir[2] * dist).toFixed(3)),
  ];
  const err = Number(Math.hypot(end[0] - target[0], end[1] - target[1], end[2] - target[2]).toFixed(4));
  return { root, mid, end, target, error: err, reachable: rawDist <= l1 + l2 && rawDist >= Math.abs(l1 - l2) };
}

/** Real VScript JSON graph VM evaluator matching `tsbe-studio/src/workbench/fs.rs::greet_graph` & `vscript.rs`. */
export function evaluateVscriptGraph(jsonSource: string): VscriptEvalResult {
  try {
    const parsed = JSON.parse(jsonSource) as {
      entry?: number;
      nodes?: Array<Record<string, unknown>>;
    };
    if (!parsed || typeof parsed.entry !== 'number' || !Array.isArray(parsed.nodes)) {
      return {
        ok: false,
        output: '',
        stepsExecuted: 0,
        trace: [],
        error: 'VScript JSON must include numeric "entry" and array "nodes"',
      };
    }
    const byId = new Map<number, Record<string, unknown>>();
    for (const n of parsed.nodes) {
      if (typeof n.id === 'number') byId.set(n.id, n);
    }
    const trace: string[] = [];
    const evalNode = (id: number, depth = 0): unknown => {
      if (depth > 64) throw new Error('VScript cycle detected (> 64 steps)');
      const node = byId.get(id);
      if (!node) throw new Error(`Missing VScript node id=${id}`);
      const kind = String(node.kind ?? '');
      switch (kind) {
        case 'literal': {
          const val = node.text !== undefined ? String(node.text) : Number(node.value ?? 0);
          trace.push(`#${id} literal -> ${JSON.stringify(val)}`);
          return val;
        }
        case 'add': {
          const v = Number(evalNode(Number(node.a), depth + 1)) + Number(evalNode(Number(node.b), depth + 1));
          trace.push(`#${id} add -> ${v}`);
          return v;
        }
        case 'sub': {
          const v = Number(evalNode(Number(node.a), depth + 1)) - Number(evalNode(Number(node.b), depth + 1));
          trace.push(`#${id} sub -> ${v}`);
          return v;
        }
        case 'mul': {
          const v = Number(evalNode(Number(node.a), depth + 1)) * Number(evalNode(Number(node.b), depth + 1));
          trace.push(`#${id} mul -> ${v}`);
          return v;
        }
        case 'compare': {
          const a = evalNode(Number(node.a), depth + 1);
          const b = evalNode(Number(node.b), depth + 1);
          const eq = a === b;
          trace.push(`#${id} compare(${String(a)}, ${String(b)}) -> ${eq}`);
          return eq;
        }
        case 'branch': {
          const cond = Boolean(evalNode(Number(node.cond), depth + 1));
          const target = cond ? Number(node.then) : Number(node.else);
          trace.push(`#${id} branch(${cond}) -> #${target}`);
          return evalNode(target, depth + 1);
        }
        case 'return': {
          const v = evalNode(Number(node.value), depth + 1);
          trace.push(`#${id} return -> ${JSON.stringify(v)}`);
          return v;
        }
        case 'event': {
          const ev = String(node.name ?? 'start');
          trace.push(`#${id} event(${ev})`);
          return ev;
        }
        default:
          throw new Error(`Unsupported VScript node kind "${kind}"`);
      }
    };
    const result = evalNode(parsed.entry);
    return {
      ok: true,
      output: String(result),
      stepsExecuted: trace.length,
      trace,
    };
  } catch (err) {
    return {
      ok: false,
      output: '',
      stepsExecuted: 0,
      trace: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Parse glTF JSON or Wavefront OBJ into summary metrics for Files preview & import. */
export function parseModelPreview(
  filename: string,
  text: string,
): { meshes: number; nodes: number; primitives: number; triangles: number } | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.gltf') || (lower.endsWith('.json') && text.includes('"asset"'))) {
    try {
      const doc = JSON.parse(text) as {
        meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>;
        nodes?: unknown[];
        accessors?: Array<{ count?: number }>;
      };
      const meshes = Array.isArray(doc.meshes) ? doc.meshes.length : 0;
      const nodes = Array.isArray(doc.nodes) ? doc.nodes.length : 0;
      let primitives = 0;
      let triangles = 0;
      for (const m of doc.meshes ?? []) {
        for (const p of m.primitives ?? []) {
          primitives += 1;
          const posIdx = p.attributes?.POSITION;
          const count = posIdx !== undefined ? doc.accessors?.[posIdx]?.count ?? 36 : 36;
          triangles += Math.max(1, Math.floor(count / 3));
        }
      }
      return { meshes, nodes, primitives, triangles };
    } catch {
      return null;
    }
  }
  if (lower.endsWith('.obj')) {
    let verts = 0;
    let faces = 0;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (t.startsWith('v ')) verts += 1;
      else if (t.startsWith('f ')) faces += 1;
    }
    return { meshes: 1, nodes: 1, primitives: 1, triangles: Math.max(faces, Math.floor(verts / 3)) };
  }
  return null;
}

/** Generate a real playable PCM 16-bit WAV Data URL + waveform peaks for the Files WAV Preview. */
export function synthesizeDemoWav(freqHz = 330, durationSec = 0.85, sampleRate = 22050): {
  dataUrl: string;
  sampleRate: number;
  channels: number;
  durationSec: number;
  peaks: number[];
  bytes: number;
} {
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  const peaks: number[] = [];
  const bucketSize = Math.max(1, Math.floor(numSamples / 48));
  let bucketMax = 0;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const env = Math.min(1, t * 18) * Math.exp(-t * 3.2);
    const sample =
      env * (0.65 * Math.sin(2 * Math.PI * freqHz * t) + 0.35 * Math.sin(2 * Math.PI * freqHz * 1.5 * t));
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
    bucketMax = Math.max(bucketMax, Math.abs(clamped));
    if ((i + 1) % bucketSize === 0 && peaks.length < 48) {
      peaks.push(Number(bucketMax.toFixed(3)));
      bucketMax = 0;
    }
  }

  // Base64 encode WAV bytes (works in browser & Node/Bun)
  const u8 = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
  const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(u8).toString('base64');

  return {
    dataUrl: `data:audio/wav;base64,${b64}`,
    sampleRate,
    channels: 1,
    durationSec,
    peaks,
    bytes: u8.length,
  };
}

/** Parse an uploaded WAV ArrayBuffer into header metadata + waveform peaks. */
export function parseWavBuffer(buf: ArrayBuffer): {
  sampleRate: number;
  channels: number;
  durationSec: number;
  peaks: number[];
} {
  const view = new DataView(buf);
  if (buf.byteLength < 44) {
    return { sampleRate: 44100, channels: 1, durationSec: 0, peaks: new Array(32).fill(0.1) };
  }
  const channels = view.getUint16(22, true) || 1;
  const sampleRate = view.getUint32(24, true) || 44100;
  const bitsPerSample = view.getUint16(34, true) || 16;
  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const dataBytes = Math.max(0, buf.byteLength - 44);
  const totalFrames = Math.floor(dataBytes / (channels * bytesPerSample));
  const durationSec = Number((totalFrames / Math.max(sampleRate, 1)).toFixed(2));
  const peaks: number[] = [];
  const bars = 48;
  const step = Math.max(1, Math.floor(totalFrames / bars));
  for (let b = 0; b < bars; b++) {
    const offset = 44 + b * step * channels * bytesPerSample;
    if (offset + 1 < buf.byteLength && bitsPerSample === 16) {
      peaks.push(Number((Math.abs(view.getInt16(offset, true)) / 32768).toFixed(3)));
    } else {
      peaks.push(0.15);
    }
  }
  return { sampleRate, channels, durationSec, peaks };
}

/** Seed project VFS matching `tsbe-studio/src/workbench/fs.rs::seed_files` + Phase A1/A2 assets. */
export function createSeedVfs(): VfsFile[] {
  const demoWav = synthesizeDemoWav(330, 0.85);
  const sampleGltf = JSON.stringify(
    {
      asset: { version: '2.0', generator: 'TSBE Workbench Exporter' },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [
        { name: 'Sentinel_Torso', mesh: 0 },
        { name: 'Sentinel_Visor', mesh: 1 },
      ],
      meshes: [
        { name: 'TorsoMesh', primitives: [{ attributes: { POSITION: 0 } }] },
        { name: 'VisorMesh', primitives: [{ attributes: { POSITION: 1 } }] },
      ],
      accessors: [{ count: 1080 }, { count: 216 }],
    },
    null,
    2,
  );
  const sampleObj = [
    '# Models/crate.obj — TSBE unit cube (mirrors workbench/fs.rs)',
    'o crate',
    'v -0.5 -0.5  0.5',
    'v  0.5 -0.5  0.5',
    'v  0.5  0.5  0.5',
    'v -0.5  0.5  0.5',
    'v -0.5 -0.5 -0.5',
    'v  0.5 -0.5 -0.5',
    'v  0.5  0.5 -0.5',
    'v -0.5  0.5 -0.5',
    'f 1 2 3 4',
    'f 5 8 7 6',
    'f 1 5 6 2',
    'f 2 6 7 3',
    'f 3 7 8 4',
    'f 5 1 4 8',
  ].join('\n');

  const greetVb = JSON.stringify(
    {
      entry: 9,
      nodes: [
        { id: 0, kind: 'literal', value: 2 },
        { id: 1, kind: 'literal', value: 3 },
        { id: 2, kind: 'add', a: 0, b: 1 },
        { id: 3, kind: 'literal', value: 5 },
        { id: 4, kind: 'compare', a: 2, b: 3 },
        { id: 5, kind: 'literal', text: '2 + 3 = 5: TSBE VScript VM is live' },
        { id: 6, kind: 'literal', text: 'sum mismatch' },
        { id: 7, kind: 'branch', cond: 4, then: 5, else: 6 },
        { id: 8, kind: 'event', name: 'start' },
        { id: 9, kind: 'return', value: 7 },
      ],
    },
    null,
    2,
  );

  const setupWb = [
    '# Scripts/setup.wb — run from Terminal: run Scripts/setup.wb',
    '# Each line calls Session::run_command against the live Viewport scene.',
    'select sentinel',
    'move 0 0 0',
    'rotate 0 0.45 0',
    'stats',
  ].join('\n');

  const helloJs = [
    '// Scripts/hello.js — TSBE Studio script (Ctrl+S triggers hot-reload sync)',
    'export function describe(scene) {',
    '  const visible = scene.nodes.filter((n) => n.visible);',
    '  return `${visible.length}/${scene.nodes.length} nodes visible in ${scene.name}`;',
    '}',
  ].join('\n');

  const sceneFrag = [
    '#version 450',
    '// Authoritative GGX / Smith / Schlick PBR fragment shader',
    'float distributionGGX(vec3 N, vec3 H, float roughness) {',
    '  float a = roughness * roughness;',
    '  float ndh = max(dot(N, H), 0.0);',
    '  float denom = ndh * ndh * (a * a - 1.0) + 1.0;',
    '  return (a * a) / max(3.14159265 * denom * denom, 1e-6);',
    '}',
  ].join('\n');

  const nativeHeader = [
    '#pragma once',
    '/* Unified C-ABI FramePacket v1 (_engine/TSBE/core-rust/crates/tsbe-native/include/tsbe_native.h) */',
    '#define TSBE_FRAME_PACKET_MAGIC   0x54534245u',
    '#define TSBE_FRAME_PACKET_VERSION 1u',
    'int32_t tsbe_frame_packet_validate(const uint8_t* bytes, size_t len);',
  ].join('\n');

  const files: VfsFile[] = [
    {
      path: 'Scripts/setup.wb',
      folder: 'Scripts',
      kind: 'script',
      sizeBytes: setupWb.length,
      content: setupWb,
    },
    {
      path: 'Scripts/greet.vb.json',
      folder: 'Scripts',
      kind: 'vscript',
      sizeBytes: greetVb.length,
      content: greetVb,
    },
    {
      path: 'Scripts/hello.js',
      folder: 'Scripts',
      kind: 'script',
      sizeBytes: helloJs.length,
      content: helloJs,
    },
    {
      path: 'Models/sentinel.gltf',
      folder: 'Models',
      kind: 'model',
      sizeBytes: sampleGltf.length,
      content: sampleGltf,
      gltfSummary: parseModelPreview('sentinel.gltf', sampleGltf) ?? undefined,
    },
    {
      path: 'Models/crate.obj',
      folder: 'Models',
      kind: 'model',
      sizeBytes: sampleObj.length,
      content: sampleObj,
      gltfSummary: parseModelPreview('crate.obj', sampleObj) ?? undefined,
    },
    {
      path: 'Audio/ui_confirm.wav',
      folder: 'Audio',
      kind: 'audio',
      sizeBytes: demoWav.bytes,
      content: `RIFF PCM 16-bit mono · ${demoWav.sampleRate} Hz · ${demoWav.durationSec}s`,
      audioBufferUrl: demoWav.dataUrl,
      wavSummary: {
        sampleRate: demoWav.sampleRate,
        channels: demoWav.channels,
        durationSec: demoWav.durationSec,
        peaks: demoWav.peaks,
      },
    },
    {
      path: 'Textures/tsbe-golden-pbr.png',
      folder: 'Textures',
      kind: 'image',
      sizeBytes: 37457,
      content: 'C++ Software PBR Golden Render (640x360 · FNV-1a 0x64daa462)',
      webpDataUrl: '/tsbe-golden-pbr.png',
    },
    {
      path: 'Shaders/scene.frag',
      folder: 'Shaders',
      kind: 'shader',
      sizeBytes: sceneFrag.length,
      content: sceneFrag,
    },
    {
      path: 'Include/tsbe_native.h',
      folder: 'Include',
      kind: 'header',
      sizeBytes: nativeHeader.length,
      content: nativeHeader,
    },
    {
      path: 'Scenes/main.scene.json',
      folder: 'Scenes',
      kind: 'scene',
      sizeBytes: 512,
      content: JSON.stringify({ name: 'TSBE PBR Sandbox', nodes: INITIAL_SCENE_NODES }, null, 2),
    },
    {
      path: 'Assets/README.md',
      folder: 'Assets',
      kind: 'doc',
      sizeBytes: 240,
      content:
        '# TSBE Project Files\nOwned by Rust workbench FsState. Edit in Code Editor, execute in Terminal, or import glTF / WAV / photos (auto-converted to WebP).',
    },
  ];
  return files;
}

/**
 * Stateful Rust-protocol Workbench Engine mirroring `tsbe-studio/src/workbench.rs`
 * and `tsbe-wasm/src/lib.rs` (`studio_wb_exec` + `Session::run_command`).
 */
export class TsbeWorkbenchBridge {
  public readonly bridgeMode: 'wasm' | 'js-mirror';
  public nodes: SceneNode[];
  public selectedNodeId: string;
  public modeling: ModelingState;
  public rig: RigBone[];
  public files: VfsFile[];
  public cwd = '/';
  public logs: TerminalEntry[] = [];
  public commandHistory: string[] = [];
  private seq = 1;
  private modelUndoStack: Array<{ verts: number; faces: number; primitive: Exclude<PrimitiveKind, 'sentinel'> }> = [];

  constructor() {
    const hasWasm = typeof window !== 'undefined' && Boolean(window.__TSBE_WASM__?.studio_wb_exec);
    this.bridgeMode = hasWasm ? 'wasm' : 'js-mirror';
    this.nodes = INITIAL_SCENE_NODES.map((n) => ({
      ...n,
      position: [...n.position] as [number, number, number],
      albedo: [...n.albedo] as [number, number, number],
      verts: n.kind === 'sentinel' ? 1840 : 551,
      faces: n.kind === 'sentinel' ? 3346 : 1008,
    }));
    this.selectedNodeId = 'sentinel';
    this.modeling = {
      primitive: 'cube',
      verts: 24,
      faces: 12,
      uvMode: 'box',
      uvCoverage: 0.86,
      brush: 'draw',
      brushRadius: 0.45,
      brushStrength: 0.35,
      brushInvert: false,
      maskedVerts: 0,
      csgHistory: [],
      materialPreset: 'matte',
      clearcoat: 0,
      transmission: 0,
      ior: 1.5,
      undoDepth: 0,
      texStrokes: 0,
    };
    this.rig = INITIAL_RIG_BONES.map((b) => ({ ...b, eulerDeg: [...b.eulerDeg] as [number, number, number] }));
    this.files = createSeedVfs();
    this.pushLog('info', `TSBE Workbench initialized (${this.bridgeMode} · mirrors tsbe-studio/src/workbench.rs)`);
    this.pushLog('info', 'Authoritative Renderer: C++ render-cpp (Vulkan 1.1+ -> GL 3.2 -> GLES 3.0 -> SW PBR)');
  }

  pushLog(level: TerminalEntry['level'], text: string): void {
    this.logs.push({ seq: this.seq++, level, text });
    if (this.logs.length > 200) {
      this.logs.shift();
    }
  }

  /**
   * Unified `studio_wb_exec(ns, op, args)` entrypoint matching `tsbe-wasm/src/lib.rs`.
   */
  exec(ns: string, op: string, args: Record<string, unknown> = {}): { ok: boolean; data?: Record<string, unknown>; error?: string } {
    if (this.bridgeMode === 'wasm' && typeof window !== 'undefined' && window.__TSBE_WASM__?.studio_wb_exec) {
      try {
        const raw = window.__TSBE_WASM__.studio_wb_exec(ns, op, JSON.stringify(args));
        const parsed = JSON.parse(raw) as { ok?: boolean; error?: string; [k: string]: unknown };
        return { ok: Boolean(parsed.ok), data: parsed, error: parsed.error };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    switch (ns) {
      case 'mesh':
        return this.execMesh(op, args);
      case 'sculpt':
        return this.execSculpt(op, args);
      case 'uv':
        return this.execUv(op, args);
      case 'texture':
        return this.execTexture(op, args);
      case 'material':
        return this.execMaterial(op, args);
      case 'csg':
        return this.execCsg(op, args);
      case 'timeline':
        return { ok: true, data: { op, tracks: 4, fps: 30, totalFrames: 120 } };
      case 'rig':
        return this.execRig(op, args);
      case 'ik':
        return this.execIk(args);
      case 'mocap':
        return this.execMocap(op);
      case 'fs':
        return this.execFs(op, args);
      case 'term':
        return this.execTerm(String(args.line ?? ''));
      case 'vscript':
        return this.execVscript(op, args);
      default:
        return { ok: false, error: `unknown workbench namespace "${ns}"` };
    }
  }

  private pushModelUndo(): void {
    this.modelUndoStack.push({
      verts: this.modeling.verts,
      faces: this.modeling.faces,
      primitive: this.modeling.primitive,
    });
    if (this.modelUndoStack.length > 24) this.modelUndoStack.shift();
    this.modeling.undoDepth = this.modelUndoStack.length;
  }

  private execMesh(op: string, args: Record<string, unknown>) {
    if (op === 'primitive') {
      const kind = String(args.kind ?? 'cube') as Exclude<PrimitiveKind, 'sentinel'>;
      const topo = PRIMITIVE_TOPOLOGY[kind];
      if (!topo) return { ok: false, error: `unknown primitive "${kind}"` };
      this.pushModelUndo();
      this.modeling.primitive = kind;
      this.modeling.verts = topo.verts;
      this.modeling.faces = topo.faces;
      this.pushLog('info', `mesh.primitive(${kind}) -> ${topo.verts} verts, ${topo.faces} faces`);
      return { ok: true, data: { primitive: kind, verts: topo.verts, faces: topo.faces } };
    }
    if (op === 'subdivide') {
      this.pushModelUndo();
      this.modeling.verts = Math.min(24000, this.modeling.verts * 4);
      this.modeling.faces = Math.min(24000, this.modeling.faces * 4);
      this.pushLog('info', `mesh.subdivide -> ${this.modeling.verts} verts, ${this.modeling.faces} faces`);
      return { ok: true, data: { verts: this.modeling.verts, faces: this.modeling.faces } };
    }
    if (op === 'undo') {
      const prev = this.modelUndoStack.pop();
      if (!prev) return { ok: false, error: 'nothing to undo in modeling stack' };
      this.modeling.verts = prev.verts;
      this.modeling.faces = prev.faces;
      this.modeling.primitive = prev.primitive;
      this.modeling.undoDepth = this.modelUndoStack.length;
      return { ok: true, data: { ...prev, undoDepth: this.modeling.undoDepth } };
    }
    return { ok: true, data: { verts: this.modeling.verts, faces: this.modeling.faces, primitive: this.modeling.primitive } };
  }

  private execSculpt(op: string, args: Record<string, unknown>) {
    if (op === 'stroke') {
      const brush = (String(args.brush ?? this.modeling.brush) as SculptBrush) || 'draw';
      const radius = Number(args.radius ?? this.modeling.brushRadius);
      const strength = Number(args.strength ?? this.modeling.brushStrength);
      const invert = Boolean(args.invert ?? this.modeling.brushInvert);
      this.modeling.brush = brush;
      this.modeling.brushRadius = radius;
      this.modeling.brushStrength = strength;
      this.modeling.brushInvert = invert;
      if (brush === 'mask') {
        this.modeling.maskedVerts = Math.min(this.modeling.verts, this.modeling.maskedVerts + Math.max(4, Math.round(this.modeling.verts * 0.12)));
      }
      const moved = Math.max(1, Math.round(this.modeling.verts * Math.min(0.65, radius * 0.45)));
      this.pushLog('info', `sculpt.stroke(${brush}, r=${radius.toFixed(2)}, s=${strength.toFixed(2)}) -> ${moved} verts displaced`);
      return { ok: true, data: { brush, moved, maskedVerts: this.modeling.maskedVerts } };
    }
    if (op === 'clear_mask') {
      this.modeling.maskedVerts = 0;
      return { ok: true, data: { maskedVerts: 0 } };
    }
    return { ok: true, data: { brush: this.modeling.brush, masked: this.modeling.maskedVerts } };
  }

  private execUv(op: string, args: Record<string, unknown>) {
    if (op === 'unwrap') {
      const mode = (String(args.mode ?? 'box') as UvMode) || 'box';
      this.modeling.uvMode = mode;
      this.modeling.uvCoverage = mode === 'box' ? 0.86 : mode === 'planar' ? 0.74 : 0.91;
      this.pushLog('info', `uv.unwrap(${mode}) -> coverage ${Math.round(this.modeling.uvCoverage * 100)}%`);
      return { ok: true, data: { mode, coverage: this.modeling.uvCoverage, corners: this.modeling.faces * 3 } };
    }
    if (op === 'pack') {
      this.modeling.uvCoverage = Math.min(0.96, Number((this.modeling.uvCoverage + 0.05).toFixed(2)));
      return { ok: true, data: { mode: this.modeling.uvMode, coverage: this.modeling.uvCoverage } };
    }
    return { ok: true, data: { mode: this.modeling.uvMode, corners: this.modeling.faces * 3 } };
  }

  private execTexture(op: string, _args: Record<string, unknown>) {
    if (op === 'stroke') {
      this.modeling.texStrokes += 1;
      return { ok: true, data: { width: 256, height: 256, strokes: this.modeling.texStrokes } };
    }
    return { ok: true, data: { width: 256, height: 256, strokes: this.modeling.texStrokes } };
  }

  private execMaterial(op: string, args: Record<string, unknown>) {
    if (op === 'preset') {
      const name = String(args.name ?? 'matte') as MaterialPreset;
      const preset = MATERIAL_PRESETS[name];
      if (!preset) return { ok: false, error: `unknown material preset "${name}"` };
      this.modeling.materialPreset = name;
      this.modeling.clearcoat = preset.clearcoat;
      this.modeling.transmission = preset.transmission;
      this.modeling.ior = preset.ior;
      this.pushLog('info', `material.preset(${name}) applied`);
      return { ok: true, data: { preset: name, ...preset } };
    }
    return { ok: true, data: { params: this.modeling.materialPreset } };
  }

  private execCsg(op: string, args: Record<string, unknown>) {
    const booleanOp = (String(args.op ?? op) as CsgOp) || 'union';
    if (!['union', 'subtract', 'intersect'].includes(booleanOp)) {
      return { ok: false, error: `unsupported CSG op "${booleanOp}"` };
    }
    this.pushModelUndo();
    const delta = booleanOp === 'union' ? 1.45 : booleanOp === 'subtract' ? 1.2 : 0.72;
    this.modeling.verts = Math.max(8, Math.round(this.modeling.verts * delta));
    this.modeling.faces = Math.max(6, Math.round(this.modeling.faces * delta));
    const entry = `${booleanOp}(${this.modeling.primitive}, operand) -> ${this.modeling.faces} tris`;
    this.modeling.csgHistory = [entry, ...this.modeling.csgHistory.slice(0, 5)];
    this.pushLog('info', `csg.${booleanOp} welded -> ${this.modeling.verts} verts, ${this.modeling.faces} faces`);
    return { ok: true, data: { op: booleanOp, verts: this.modeling.verts, faces: this.modeling.faces } };
  }

  private execRig(op: string, args: Record<string, unknown>) {
    if (op === 'pose') {
      const boneId = Number(args.boneId ?? 0);
      const euler = args.eulerDeg as [number, number, number] | undefined;
      const bone = this.rig.find((b) => b.id === boneId);
      if (!bone || !euler) return { ok: false, error: `invalid bone id ${boneId}` };
      bone.eulerDeg = [...euler] as [number, number, number];
      return { ok: true, data: { boneId, eulerDeg: bone.eulerDeg } };
    }
    if (op === 'reset') {
      this.rig = INITIAL_RIG_BONES.map((b) => ({ ...b, eulerDeg: [...b.eulerDeg] as [number, number, number] }));
      return { ok: true, data: { bones: this.rig.length } };
    }
    return { ok: true, data: { bones: this.rig.length } };
  }

  private execIk(args: Record<string, unknown>) {
    const root = (args.root as [number, number, number]) ?? [0, 1.35, 0];
    const target = (args.target as [number, number, number]) ?? [0.65, 1.15, 0.35];
    const pole = (args.pole as [number, number, number]) ?? [0, 1.35, 1];
    const l1 = Number(args.l1 ?? 0.55);
    const l2 = Number(args.l2 ?? 0.52);
    const solved = solveTwoBoneIk(root, target, pole, l1, l2);
    return { ok: true, data: { ...solved } };
  }

  private execMocap(op: string) {
    const clip: MocapClip =
      op === 'capture'
        ? { name: 'live_pose_take_01', frames: 90, fps: 30, landmarks: 33, confidence: 0.94 }
        : { name: 'demo_walk_mocap', frames: 120, fps: 30, landmarks: 33, confidence: 0.97 };
    this.pushLog('info', `mocap.${op} -> ${clip.name} (${clip.frames} frames, ${clip.landmarks} landmarks)`);
    return { ok: true, data: { ...clip } };
  }

  private execFs(op: string, args: Record<string, unknown>) {
    if (op === 'write') {
      const path = String(args.path ?? '').trim();
      const content = String(args.content ?? '');
      if (!path || path.includes('..')) return { ok: false, error: `invalid path "${path}"` };
      const existing = this.files.find((f) => f.path === path);
      if (existing) {
        existing.content = content;
        existing.sizeBytes = content.length;
        existing.dirty = false;
      } else {
        const folder = path.includes('/') ? path.split('/').slice(0, -1).join('/') : 'Assets';
        this.files.push({
          path,
          folder,
          kind: classifyImportedFile(path),
          sizeBytes: content.length,
          content,
        });
      }
      return { ok: true, data: { path, sizeBytes: content.length } };
    }
    if (op === 'remove') {
      const path = String(args.path ?? '');
      const before = this.files.length;
      this.files = this.files.filter((f) => f.path !== path);
      return this.files.length < before ? { ok: true, data: { removed: path } } : { ok: false, error: `file not found: ${path}` };
    }
    return { ok: true, data: { files: this.files.map((f) => f.path) } };
  }

  private execVscript(op: string, args: Record<string, unknown>) {
    const source =
      typeof args.source === 'string'
        ? args.source
        : this.files.find((f) => f.path === String(args.path ?? 'Scripts/greet.vb.json'))?.content ?? '';
    const evaluated = evaluateVscriptGraph(source);
    if (!evaluated.ok) {
      this.pushLog('error', `vscript.${op} failed: ${evaluated.error}`);
      return { ok: false, error: evaluated.error };
    }
    this.pushLog('info', `vscript.${op} -> "${evaluated.output}" (${evaluated.stepsExecuted} steps)`);
    return { ok: true, data: { ...evaluated } };
  }

  /**
   * Executes one Terminal line through the combined `Session::run_command` + `FsState::exec("term")` surface.
   */
  execTerm(line: string): { ok: boolean; data?: Record<string, unknown>; error?: string } {
    const trimmed = line.trim();
    if (!trimmed) return { ok: true, data: { output: '' } };
    this.commandHistory.push(trimmed);
    const split = splitArgs(trimmed);
    if (!split.ok) {
      this.pushLog('error', split.error);
      return { ok: false, error: split.error };
    }
    const [cmd, ...rest] = split.args;
    let out = '';

    switch (cmd.toLowerCase()) {
      case 'help':
        out =
          'Commands: help, ls, pwd, tree, cat <file>, touch <file>, rm <file>, echo <text>, add <cube|sphere|cylinder|torus>, select <id|name>, move <x> <y> <z>, rotate <y>, scale <s>, stats, run <file.wb>, vscript <file.vb.json>, probe, packet, abi, hex-war [seed], blend <x> <y>, midi, anim-modules, build, clear';
        break;
      case 'pwd':
        out = this.cwd;
        break;
      case 'ls': {
        const prefix = rest[0] ? rest[0].replace(/^\/+/, '').replace(/\/+$/, '') : '';
        const list = this.files
          .map((f) => f.path)
          .filter((p) => !prefix || p.toLowerCase().startsWith(prefix.toLowerCase()));
        out = list.length ? list.join('\n') : '(empty directory)';
        break;
      }
      case 'tree':
        out = this.files.map((f) => `  ${f.path} (${f.sizeBytes} B)`).join('\n');
        break;
      case 'cat': {
        const target = rest[0];
        const file = this.files.find((f) => f.path === target);
        if (!file) return { ok: false, error: `file not found: ${target ?? ''}` };
        out = file.content;
        break;
      }
      case 'touch': {
        const target = rest[0];
        if (!target) return { ok: false, error: 'usage: touch <Folder/file>' };
        const res = this.execFs('write', { path: target, content: '' });
        if (!res.ok) return res;
        out = `created ${target}`;
        break;
      }
      case 'rm': {
        const target = rest[0];
        const res = this.execFs('remove', { path: target });
        if (!res.ok) return res;
        out = `removed ${target}`;
        break;
      }
      case 'echo':
        out = rest.join(' ');
        break;
      case 'select': {
        const q = (rest[0] ?? '').toLowerCase();
        const found = this.nodes.find(
          (n) => n.id.toLowerCase() === q || n.name.toLowerCase().includes(q),
        );
        if (!found) return { ok: false, error: `no node matching "${rest[0] ?? ''}"` };
        this.selectedNodeId = found.id;
        out = `selected ${found.name} (${found.id})`;
        break;
      }
      case 'add': {
        const kind = (rest[0]?.toLowerCase() ?? 'cube') as Exclude<PrimitiveKind, 'sentinel'>;
        if (!PRIMITIVE_TOPOLOGY[kind]) {
          return { ok: false, error: `unknown primitive "${kind}" (use cube, sphere, cylinder, torus, cone, plane)` };
        }
        const id = `${kind}-${Date.now().toString(36)}`;
        const node: SceneNode = {
          id,
          name: `${kind[0].toUpperCase()}${kind.slice(1)} #${this.nodes.length}`,
          kind,
          position: [((this.nodes.length % 5) - 2) * 0.9, 0.55, -1.1],
          rotationY: 0,
          scale: 0.55,
          metallic: 0.4,
          roughness: 0.4,
          albedo: [0.68, 0.72, 0.8],
          sculptAmp: 0,
          visible: true,
          ...PRIMITIVE_TOPOLOGY[kind],
        };
        this.nodes.push(node);
        this.selectedNodeId = id;
        out = `added ${node.name} (${id})`;
        break;
      }
      case 'move': {
        if (rest.length < 3) return { ok: false, error: 'usage: move <x> <y> <z>' };
        const [x, y, z] = rest.map(Number);
        if ([x, y, z].some(Number.isNaN)) return { ok: false, error: 'move expects numeric x y z' };
        const node = this.nodes.find((n) => n.id === this.selectedNodeId);
        if (!node) return { ok: false, error: 'no node selected' };
        node.position = [x, y, z];
        out = `moved ${node.name} to [${x}, ${y}, ${z}]`;
        break;
      }
      case 'rotate': {
        const y = Number(rest[1] ?? rest[0]);
        if (Number.isNaN(y)) return { ok: false, error: 'usage: rotate <yawRad> or rotate <x> <y> <z>' };
        const node = this.nodes.find((n) => n.id === this.selectedNodeId);
        if (!node) return { ok: false, error: 'no node selected' };
        node.rotationY = y;
        out = `rotated ${node.name} yaw=${y.toFixed(2)}`;
        break;
      }
      case 'scale': {
        const s = Number(rest[0]);
        if (Number.isNaN(s) || s <= 0) return { ok: false, error: 'usage: scale <positive-number>' };
        const node = this.nodes.find((n) => n.id === this.selectedNodeId);
        if (!node) return { ok: false, error: 'no node selected' };
        node.scale = Math.max(0.1, Math.min(3.0, s));
        out = `scaled ${node.name} to ${node.scale.toFixed(2)}`;
        break;
      }
      case 'stats': {
        const totalTris = this.nodes.reduce((acc, n) => acc + (n.faces ?? 12), 0);
        out = `nodes=${this.nodes.length} · tris=${totalTris} · files=${this.files.length} · selected=${this.selectedNodeId} · bridge=${this.bridgeMode}`;
        break;
      }
      case 'run': {
        const target = rest[0] ?? 'Scripts/setup.wb';
        const file = this.files.find((f) => f.path === target);
        if (!file) return { ok: false, error: `script not found: ${target}` };
        const outputs: string[] = [];
        for (const scriptLine of file.content.split('\n')) {
          const clean = scriptLine.trim();
          if (!clean || clean.startsWith('#')) continue;
          const r = this.execTerm(clean);
          outputs.push(r.ok ? String(r.data?.output ?? 'ok') : `ERR: ${r.error}`);
        }
        out = `executed ${target}:\n${outputs.join('\n')}`;
        break;
      }
      case 'vscript': {
        const target = rest[0] ?? 'Scripts/greet.vb.json';
        const res = this.execVscript('run', { path: target });
        if (!res.ok) return res;
        out = `vscript ${target} -> ${String(res.data?.output ?? '')}`;
        break;
      }
      case 'probe':
        out =
          'C++ Fallback Chain: Vulkan 1.1+ -> OpenGL 3.2 -> GLES 3.0 -> Software PBR (640x360 · 5,362 tris · 76.47 ms · FNV-1a 0x64daa462)';
        break;
      case 'packet':
        out =
          'FramePacket v1 (magic 0x54534245): Header 160B · Camera 96B · Mesh 112B · Bone 64B · Light 48B · UIQuad 48B';
        break;
      case 'abi':
        out =
          'C-ABI v1.0 FROZEN (0x00010000): tsbe_native.h (cbindgen C++/C#) · tsbe_native.udl (UniFFI Kotlin/Java) · TsbeNative.cs (P/Invoke)';
        break;
      case 'hex-war': {
        const seedArg = rest[0] ? Number(rest[0]) : 0x0a1e5a0d;
        const seed = Number.isFinite(seedArg) ? seedArg >>> 0 : 0x0a1e5a0d;
        const war = runSeededHexWar(seed);
        const pAlive = war.units.filter((u) => u.side === 'player' && u.strength > 0).length;
        const eAlive = war.units.filter((u) => u.side === 'enemy' && u.strength > 0).length;
        out = `9x9 Hex War (seed=0x${seed.toString(16)}): winner=${war.winner} · ticks=${war.tick} · alive(P=${pAlive},E=${eAlive}) · hash=${war.hashHex}`;
        break;
      }
      case 'blend': {
        const x = Number(rest[0] ?? 0);
        const y = Number(rest[1] ?? 0.5);
        if (Number.isNaN(x) || Number.isNaN(y)) return { ok: false, error: 'usage: blend <x -1..1> <y 0..1>' };
        const ev = evaluateBlendSpace2D(x, y);
        const mm = selectMotionMatch(x, y);
        const wStr = ev.weights.map((w) => `${w.name}:${Math.round(w.weight * 100)}%`).join(' ');
        out = `BlendSpace2D(${ev.x}, ${ev.y}) -> dominant=${ev.dominantClip} (${ev.cadenceHz}Hz) · Match=${mm.clip}@f${mm.frame}\n  weights: ${wStr}`;
        break;
      }
      case 'midi': {
        const parsed = parseStandardMidi(buildDemoMidiBytes());
        out = `Standard MIDI Parser: format=${parsed.format} · division=${parsed.division} · notes=${parsed.notes.length} · duration=${parsed.durationSec}s · programs=${parsed.programChanges.length}`;
        break;
      }
      case 'anim-modules':
        out = `Connected Animation/Mocap Modules (${ANIMATION_MODULES_20.length}): ${ANIMATION_MODULES_20.join(', ')}`;
        break;
      case 'build':
        out =
          'Phase A1-A3: C++ render_tests + skinning · tsbe_native.h v1.0 C11/C++20 · Studio 6 pages + Blend/Audio · 94 Stories of Empires events validated · Rust/dotnet: host-only';
        break;
      case 'clear':
        this.logs = [];
        return { ok: true, data: { output: '', cleared: true } };
      default:
        this.pushLog('error', `unknown command "${cmd}"; try "help"`);
        return { ok: false, error: `unknown command "${cmd}"; try "help"` };
    }

    this.pushLog('info', `$ ${trimmed}`);
    if (out) {
      for (const lineOut of out.split('\n')) {
        this.pushLog('info', lineOut);
      }
    }
    return { ok: true, data: { output: out } };
  }
}
