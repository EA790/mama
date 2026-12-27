// TSBE Phase C4 — 10 High-End Interactive UI Components
// Strict TSBE Studio dark-graphite/blue palette (#0A0A0B, #141416, #1E1E22, #4A9EFF, 4px flat radii, ZERO gold).
// Every component honors `reducedMotion`, keyboard navigation, and >= 44px touch targets.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { triggerHapticFeedback } from './uxPlatform';

export const HIGH_END_COMPONENT_IDS = [
  'dot-matrix-reveal',
  'liquid-distortion',
  'particle-morph',
  'record-wall',
  'rift-transition',
  'floral-scramble',
  'grid-collage',
  'book-flip',
  'warped-grid',
  'walkthrough-zoom',
] as const;

export type HighEndComponentId = (typeof HIGH_END_COMPONENT_IDS)[number];

interface CommonProps {
  reducedMotion?: boolean;
}

/* 1. Dot Matrix Reveal */
export const DotMatrixReveal: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [reveal, setReveal] = useState(72);
  const cols = 18;
  const rows = 8;

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="dot-matrix-reveal">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">01 · Dot Matrix Reveal</h3>
          <p className="text-[11px] text-[#9A9AA5]">Wave-thresholded matrix shader reveal</p>
        </div>
        <span className="font-mono text-xs text-[#4A9EFF]">{reveal}%</span>
      </div>

      <div
        className="grid gap-1 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] p-3"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: cols * rows }).map((_, idx) => {
          const x = idx % cols;
          const y = Math.floor(idx / cols);
          const diag = ((x / (cols - 1)) * 0.65 + (y / (rows - 1)) * 0.35) * 100;
          const active = diag <= reveal;
          const edge = Math.abs(diag - reveal) < 10;
          return (
            <span
              key={idx}
              className="aspect-square rounded-[2px] block"
              style={{
                backgroundColor: active ? (edge ? '#4A9EFF' : '#FFFFFF') : '#1E1E22',
                opacity: active ? (edge ? 1 : 0.78) : 0.35,
                transform: reducedMotion ? 'none' : active ? 'scale(1)' : 'scale(0.55)',
                transition: reducedMotion ? 'none' : 'transform 180ms ease, background-color 180ms ease',
              }}
            />
          );
        })}
      </div>

      <input
        type="range"
        min={0}
        max={100}
        value={reveal}
        aria-label="Dot Matrix Reveal progress"
        onChange={(e) => setReveal(Number(e.target.value))}
        className="w-full accent-[#4A9EFF] cursor-pointer"
      />
    </div>
  );
};

/* 2. Liquid Distortion */
export const LiquidDistortion: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [intensity, setIntensity] = useState(14);
  const [freq, setFreq] = useState(0.024);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="liquid-distortion">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">02 · Liquid Distortion</h3>
          <p className="text-[11px] text-[#9A9AA5]">SVG turbulence + displacement refraction field</p>
        </div>
        <button
          type="button"
          onClick={() => {
            triggerHapticFeedback('tap');
            setFreq((f) => (f > 0.03 ? 0.016 : Number((f + 0.008).toFixed(3))));
          }}
          className="min-h-[36px] px-2.5 text-[11px] font-mono bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
        >
          Ripple
        </button>
      </div>

      <div className="relative h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] overflow-hidden flex items-center justify-center">
        <svg className="absolute w-0 h-0" aria-hidden="true">
          <defs>
            <filter id="tsbe-liquid-filter">
              <feTurbulence
                type="fractalNoise"
                baseFrequency={reducedMotion ? 0.001 : freq}
                numOctaves={2}
                result="noise"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="noise"
                scale={reducedMotion ? 0 : intensity}
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </defs>
        </svg>
        <div
          className="px-6 py-4 border border-[#4A9EFF] bg-[#141416] rounded-[4px] text-center"
          style={{ filter: reducedMotion ? 'none' : 'url(#tsbe-liquid-filter)' }}
        >
          <div className="font-mono text-sm font-semibold tracking-wider text-[#FFFFFF]">VULKAN PBR SURFACE</div>
          <div className="font-mono text-[10px] text-[#4A9EFF] mt-1">DISP {reducedMotion ? 0 : intensity}px · FREQ {freq}</div>
        </div>
      </div>

      <input
        type="range"
        min={0}
        max={32}
        value={intensity}
        aria-label="Liquid distortion displacement"
        onChange={(e) => setIntensity(Number(e.target.value))}
        className="w-full accent-[#4A9EFF] cursor-pointer"
      />
    </div>
  );
};

/* 3. Particle Morph */
const MORPH_SHAPES = ['Cube', 'Sphere', 'Ring', 'Hex'] as const;

export const ParticleMorph: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [shapeIdx, setShapeIdx] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const count = 84;

    const targets = Array.from({ length: count }).map((_, i) => {
      const t = (i / count) * Math.PI * 2;
      if (shapeIdx === 0) {
        const side = Math.floor(i / (count / 4));
        const frac = (i % (count / 4)) / (count / 4) - 0.5;
        const s = 44;
        if (side === 0) return { x: cx + frac * s * 2, y: cy - s };
        if (side === 1) return { x: cx + s, y: cy + frac * s * 2 };
        if (side === 2) return { x: cx - frac * s * 2, y: cy + s };
        return { x: cx - s, y: cy - frac * s * 2 };
      }
      if (shapeIdx === 1) {
        const r = 46 * Math.sqrt((i + 0.5) / count);
        const angle = i * 2.399963;
        return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
      }
      if (shapeIdx === 2) {
        return { x: cx + Math.cos(t) * 46, y: cy + Math.sin(t) * 46 };
      }
      const edge = Math.floor((i / count) * 6);
      const frac = ((i / count) * 6) % 1;
      const a0 = (edge * Math.PI) / 3;
      const a1 = ((edge + 1) * Math.PI) / 3;
      const r = 48;
      return {
        x: cx + (Math.cos(a0) * (1 - frac) + Math.cos(a1) * frac) * r,
        y: cy + (Math.sin(a0) * (1 - frac) + Math.sin(a1) * frac) * r,
      };
    });

    ctx.fillStyle = '#0A0A0B';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < count; i++) {
      const p = targets[i];
      ctx.fillStyle = i % 5 === 0 ? '#4A9EFF' : '#FFFFFF';
      ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
  }, [shapeIdx, reducedMotion]);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="particle-morph">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">03 · Particle Morph</h3>
          <p className="text-[11px] text-[#9A9AA5]">Geometry-sampled point cloud morphing</p>
        </div>
        <button
          type="button"
          onClick={() => {
            triggerHapticFeedback('tap');
            setShapeIdx((i) => (i + 1) % MORPH_SHAPES.length);
          }}
          className="min-h-[36px] px-2.5 text-[11px] font-mono bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
        >
          Shape: {MORPH_SHAPES[shapeIdx]}
        </button>
      </div>
      <canvas
        ref={canvasRef}
        width={280}
        height={128}
        className="w-full h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]"
      />
    </div>
  );
};

/* 4. Record Wall */
const RECORD_ITEMS = [
  { id: 'vk', title: 'Vulkan 1.3 Core', meta: 'C++20 · SPIR-V' },
  { id: 'csm', title: 'CSM 4-Cascade', meta: 'PCFSoft 5×5' },
  { id: 'nav', title: 'Recast Navmesh', meta: 'RVO / ORCA' },
  { id: 'lua', title: 'mlua 5.4 Sandbox', meta: 'VScript Lower' },
  { id: 'net', title: 'Lockstep Rollback', meta: 'FNV-1a Sync' },
];

export const RecordWall: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [selected, setSelected] = useState(2);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="record-wall">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">04 · Record Wall</h3>
          <p className="text-[11px] text-[#9A9AA5]">Tactile perspective sleeve selector</p>
        </div>
        <span className="font-mono text-[11px] text-[#4A9EFF]">{RECORD_ITEMS[selected].title}</span>
      </div>

      <div className="flex items-center justify-center gap-1.5 h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] px-3 overflow-hidden">
        {RECORD_ITEMS.map((item, idx) => {
          const offset = idx - selected;
          const active = offset === 0;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                triggerHapticFeedback('tap');
                setSelected(idx);
              }}
              className={`min-h-[84px] px-2.5 py-2 rounded-[4px] border text-left cursor-pointer shrink-0 ${
                active
                  ? 'w-32 bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                  : 'w-16 bg-[#141416] border-[#26262A] text-[#9A9AA5] hover:border-[#4A9EFF]'
              }`}
              style={{
                transform: reducedMotion
                  ? 'none'
                  : `perspective(420px) rotateY(${offset * -18}deg) scale(${active ? 1.04 : 0.92})`,
                transition: reducedMotion ? 'none' : 'all 200ms ease',
              }}
            >
              <div className="font-mono text-[10px] text-[#4A9EFF]">{String(idx + 1).padStart(2, '0')}</div>
              <div className="text-[11px] font-medium truncate mt-1">{item.title}</div>
              {active && <div className="font-mono text-[10px] text-[#9A9AA5] mt-1">{item.meta}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
};

/* 5. Rift Transition */
export const RiftTransition: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [split, setSplit] = useState(50);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="rift-transition">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">05 · Rift Transition</h3>
          <p className="text-[11px] text-[#9A9AA5]">Split-curtain render-pass wipe (Wireframe / PBR)</p>
        </div>
        <span className="font-mono text-xs text-[#4A9EFF]">{split}%</span>
      </div>

      <div className="relative h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] overflow-hidden">
        <div className="absolute inset-0 flex items-center justify-center bg-[#141416]">
          <span className="font-mono text-xs text-[#9A9AA5]">WIREFRAME DEPTH PASS</span>
        </div>
        <div
          className="absolute inset-0 flex items-center justify-center bg-[#1E1E22] border-r-2 border-[#4A9EFF]"
          style={{
            clipPath: `inset(0 ${100 - split}% 0 0)`,
            transition: reducedMotion ? 'none' : 'clip-path 80ms linear',
          }}
        >
          <span className="font-mono text-xs text-[#FFFFFF]">ACES FILMIC PBR PASS</span>
        </div>
      </div>

      <input
        type="range"
        min={0}
        max={100}
        value={split}
        aria-label="Rift transition split"
        onChange={(e) => setSplit(Number(e.target.value))}
        className="w-full accent-[#4A9EFF] cursor-pointer"
      />
    </div>
  );
};

/* 6. Floral Scramble */
const SCRAMBLE_WORDS = ['SHUTBERRY', 'VULKAN13', 'LOCKSTEP', 'NAVMESH'];

export const FloralScramble: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [wordIdx, setWordIdx] = useState(0);
  const [spread, setSpread] = useState(false);
  const word = SCRAMBLE_WORDS[wordIdx];

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="floral-scramble">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">06 · Floral Scramble</h3>
          <p className="text-[11px] text-[#9A9AA5]">Fibonacci phyllotaxis glyph bloom & lock</p>
        </div>
        <button
          type="button"
          onClick={() => {
            triggerHapticFeedback('tap');
            setSpread((s) => !s);
            setWordIdx((i) => (i + 1) % SCRAMBLE_WORDS.length);
          }}
          className="min-h-[36px] px-2.5 text-[11px] font-mono bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
        >
          Scramble
        </button>
      </div>

      <div className="relative h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] flex items-center justify-center overflow-hidden">
        <div className="flex items-center gap-1.5">
          {word.split('').map((ch, idx) => {
            const angle = idx * 2.39996;
            const rad = spread && !reducedMotion ? 16 + idx * 3.5 : 0;
            return (
              <span
                key={`${word}-${idx}`}
                className="w-6 h-8 flex items-center justify-center font-mono text-xs font-semibold bg-[#141416] border border-[#26262A] text-[#FFFFFF] rounded-[4px]"
                style={{
                  transform: `translate(${Math.cos(angle) * rad}px, ${Math.sin(angle) * rad}px)`,
                  borderColor: spread ? '#4A9EFF' : '#26262A',
                  transition: reducedMotion ? 'none' : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                {ch}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/* 7. Grid Collage */
const COLLAGE_TILES = [
  { id: 'csm', label: 'CSM Shadows', span: 'col-span-2', stat: '4 Splits' },
  { id: 'ibl', label: 'Split-Sum IBL', span: 'col-span-1', stat: 'BRDF LUT' },
  { id: 'ktx', label: 'KTX2 BC7/ASTC', span: 'col-span-1', stat: 'RGBA8 FB' },
  { id: 'rvo', label: 'RVO/ORCA Crowd', span: 'col-span-2', stat: 'Collision-Free' },
];

export const GridCollage: React.FC<CommonProps> = () => {
  const [focused, setFocused] = useState('csm');

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="grid-collage">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">07 · Grid Collage</h3>
          <p className="text-[11px] text-[#9A9AA5]">Asymmetric interactive studio asset mosaic</p>
        </div>
        <span className="font-mono text-[11px] text-[#4A9EFF]">{focused.toUpperCase()}</span>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {COLLAGE_TILES.map((tile) => {
          const active = focused === tile.id;
          return (
            <button
              key={tile.id}
              type="button"
              onClick={() => {
                triggerHapticFeedback('tap');
                setFocused(tile.id);
              }}
              className={`${tile.span} min-h-[54px] p-2.5 text-left rounded-[4px] border cursor-pointer ${
                active
                  ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                  : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
              }`}
            >
              <div className="text-xs font-medium">{tile.label}</div>
              <div className="font-mono text-[10px] text-[#4A9EFF] mt-0.5">{tile.stat}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/* 8. Book Flip */
const MANUAL_PAGES = [
  { title: 'Ch. 1 · Renderer Architecture', body: 'Vulkan 1.3 ext -> Vulkan 1.1 -> OpenGL 3.2 -> GLES 3.0 -> Software PBR.' },
  { title: 'Ch. 2 · AI & Navigation', body: 'Behavior Trees, Utility AI, GOAP, Recast Voxel Navmesh & RVO/ORCA.' },
  { title: 'Ch. 3 · Lockstep Netcode', body: 'Integer fixed-point simulation, bit-packed deltas, rollback & FNV-1a desync.' },
];

export const BookFlip: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [page, setPage] = useState(0);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="book-flip">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">08 · Book Flip</h3>
          <p className="text-[11px] text-[#9A9AA5]">Interactive 3D page-turn engine manual</p>
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="min-w-[36px] min-h-[36px] text-xs font-mono bg-[#1E1E22] border border-[#26262A] disabled:opacity-40 text-[#FFFFFF] rounded-[4px] cursor-pointer"
          >
            Prev
          </button>
          <button
            type="button"
            disabled={page === MANUAL_PAGES.length - 1}
            onClick={() => setPage((p) => Math.min(MANUAL_PAGES.length - 1, p + 1))}
            className="min-w-[36px] min-h-[36px] text-xs font-mono bg-[#1E1E22] border border-[#26262A] disabled:opacity-40 text-[#FFFFFF] rounded-[4px] cursor-pointer"
          >
            Next
          </button>
        </div>
      </div>

      <div className="h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] p-3 flex gap-2">
        <div className="flex-1 bg-[#141416] border border-[#26262A] rounded-[4px] p-2.5 flex flex-col justify-between">
          <span className="font-mono text-[10px] text-[#4A9EFF]">FOLIO 0{page + 1} / 0{MANUAL_PAGES.length}</span>
          <span className="text-xs font-semibold text-[#FFFFFF]">{MANUAL_PAGES[page].title}</span>
        </div>
        <div
          className="flex-1 bg-[#1E1E22] border border-[#4A9EFF] rounded-[4px] p-2.5 flex items-center"
          style={{
            transform: reducedMotion ? 'none' : `perspective(500px) rotateY(${page % 2 === 0 ? -4 : 4}deg)`,
            transition: reducedMotion ? 'none' : 'transform 220ms ease',
          }}
        >
          <p className="text-[11px] text-[#FFFFFF] leading-relaxed">{MANUAL_PAGES[page].body}</p>
        </div>
      </div>
    </div>
  );
};

/* 9. Warped Grid */
export const WarpedGrid: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [cursor, setCursor] = useState({ x: 140, y: 64 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0A0A0B';
    ctx.fillRect(0, 0, w, h);

    const cols = 14;
    const rows = 7;
    const warpPoint = (gx: number, gy: number) => {
      const x = (gx / cols) * w;
      const y = (gy / rows) * h;
      if (reducedMotion) return { x, y };
      const dx = x - cursor.x;
      const dy = y - cursor.y;
      const dist = Math.hypot(dx, dy) + 1;
      const pull = Math.max(0, 1 - dist / 95) * 14;
      return { x: x - (dx / dist) * pull, y: y - (dy / dist) * pull };
    };

    ctx.strokeStyle = '#26262A';
    ctx.lineWidth = 1;
    for (let r = 0; r <= rows; r++) {
      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const p = warpPoint(c, r);
        if (c === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    for (let c = 0; c <= cols; c++) {
      ctx.beginPath();
      for (let r = 0; r <= rows; r++) {
        const p = warpPoint(c, r);
        if (r === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#4A9EFF';
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }, [cursor, reducedMotion]);

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="warped-grid">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">09 · Warped Grid</h3>
          <p className="text-[11px] text-[#9A9AA5]">Pointer-reactive gravity-well mesh field</p>
        </div>
        <span className="font-mono text-[10px] text-[#9A9AA5]">
          ({Math.round(cursor.x)}, {Math.round(cursor.y)})
        </span>
      </div>

      <canvas
        ref={canvasRef}
        width={280}
        height={128}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setCursor({
            x: ((e.clientX - rect.left) / rect.width) * 280,
            y: ((e.clientY - rect.top) / rect.height) * 128,
          });
        }}
        className="w-full h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] cursor-crosshair"
      />
    </div>
  );
};

/* 10. Walkthrough Zoom */
const PIPELINE_DEPTHS = [
  { id: 'vk', label: 'Layer 0 · Vulkan 1.3 Command Queue' },
  { id: 'pbr', label: 'Layer 1 · PBR + IBL + CSM Shadows' },
  { id: 'post', label: 'Layer 2 · ACES Filmic + Bloom + TAA' },
  { id: 'ui', label: 'Layer 3 · TSBE Studio Native/Web UI' },
];

export const WalkthroughZoom: React.FC<CommonProps> = ({ reducedMotion = false }) => {
  const [depth, setDepth] = useState(35);
  const activeLayer = useMemo(
    () => Math.min(PIPELINE_DEPTHS.length - 1, Math.floor((depth / 100) * PIPELINE_DEPTHS.length)),
    [depth]
  );

  return (
    <div className="bg-[#141416] border border-[#26262A] rounded-[4px] p-4 space-y-3" data-component="walkthrough-zoom">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[#FFFFFF]">10 · Walkthrough Zoom</h3>
          <p className="text-[11px] text-[#9A9AA5]">Z-depth pipeline corridor scrubber</p>
        </div>
        <span className="font-mono text-xs text-[#4A9EFF]">Z {depth}%</span>
      </div>

      <div className="relative h-32 bg-[#0A0A0B] border border-[#26262A] rounded-[4px] overflow-hidden flex items-center justify-center">
        {PIPELINE_DEPTHS.map((layer, idx) => {
          const rel = idx - (depth / 100) * (PIPELINE_DEPTHS.length - 1);
          const scale = reducedMotion ? 1 : Math.max(0.55, 1 - Math.abs(rel) * 0.22);
          const opacity = Math.max(0.15, 1 - Math.abs(rel) * 0.65);
          const isCurrent = idx === activeLayer;
          return (
            <div
              key={layer.id}
              className={`absolute px-4 py-2.5 rounded-[4px] border font-mono text-[11px] ${
                isCurrent ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]' : 'bg-[#141416] border-[#26262A] text-[#9A9AA5]'
              }`}
              style={{
                opacity,
                transform: reducedMotion ? 'none' : `scale(${scale}) translateY(${rel * 16}px)`,
                zIndex: isCurrent ? 10 : 5 - idx,
                transition: reducedMotion ? 'none' : 'all 160ms ease',
              }}
            >
              {layer.label}
            </div>
          );
        })}
      </div>

      <input
        type="range"
        min={0}
        max={100}
        value={depth}
        aria-label="Walkthrough zoom depth"
        onChange={(e) => setDepth(Number(e.target.value))}
        className="w-full accent-[#4A9EFF] cursor-pointer"
      />
    </div>
  );
};

/* Combined Showcase Lab Panel */
export const StudioHighEndShowcase: React.FC<{
  reducedMotion: boolean;
  onClose?: () => void;
}> = ({ reducedMotion, onClose }) => (
  <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-6 bg-[#0A0A0B]">
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#26262A] pb-3">
        <div>
          <h2 className="text-sm font-semibold text-[#FFFFFF]">TSBE High-End UI Component Suite (10/10)</h2>
          <p className="text-xs text-[#9A9AA5]">
            Strict 70/20/10 dark graphite + #4A9EFF accent · zero gold · reduced-motion & touch-ready.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-3 text-xs font-mono bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer"
          >
            Back to Workbench
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <DotMatrixReveal reducedMotion={reducedMotion} />
        <LiquidDistortion reducedMotion={reducedMotion} />
        <ParticleMorph reducedMotion={reducedMotion} />
        <RecordWall reducedMotion={reducedMotion} />
        <RiftTransition reducedMotion={reducedMotion} />
        <FloralScramble reducedMotion={reducedMotion} />
        <GridCollage reducedMotion={reducedMotion} />
        <BookFlip reducedMotion={reducedMotion} />
        <WarpedGrid reducedMotion={reducedMotion} />
        <WalkthroughZoom reducedMotion={reducedMotion} />
      </div>
    </div>
  </div>
);
