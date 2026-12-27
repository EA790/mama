import React, { useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { MATERIAL_PRESETS } from '../workbenchBridge';
import type {
  CsgOp,
  MaterialPreset,
  ModelingState,
  PrimitiveKind,
  SceneNode,
  SculptBrush,
  UvMode,
} from '../types';

export interface ModelingPageProps {
  selectedNode: SceneNode | undefined;
  modeling: ModelingState;
  disabled: boolean;
  isTouchLayout: boolean;
  onAddPrimitive: (kind: Exclude<PrimitiveKind, 'sentinel'>) => void;
  onRunModelOp: (ns: 'mesh' | 'sculpt' | 'uv' | 'texture' | 'material' | 'csg', op: string, args?: Record<string, unknown>) => void;
  onUpdateNode: (id: string, patch: Partial<SceneNode>) => void;
  onExportPaintedWebP: (dataUrl: string) => void;
}

type ModelingTab = 'mesh' | 'sculpt' | 'uv' | 'texture' | 'material';

const ModelingPage: React.FC<ModelingPageProps> = ({
  selectedNode,
  modeling,
  disabled,
  isTouchLayout,
  onAddPrimitive,
  onRunModelOp,
  onUpdateNode,
  onExportPaintedWebP,
}) => {
  const [subTab, setSubTab] = useState<ModelingTab>('mesh');
  const uvCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const texCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const paintingRef = useRef(false);
  const [paintColor, setPaintColor] = useState<'#4A9EFF' | '#FFFFFF' | '#9A9AA5' | '#1E1E22'>('#4A9EFF');

  // Draw deterministic UV island layout when UV tab is active
  useEffect(() => {
    if (subTab !== 'uv') return;
    const canvas = uvCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0A0A0B';
    ctx.fillRect(0, 0, w, h);

    // UV grid
    ctx.strokeStyle = '#26262A';
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const p = (i * w) / 8;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, h);
      ctx.moveTo(0, p);
      ctx.lineTo(w, p);
      ctx.stroke();
    }

    ctx.strokeStyle = '#4A9EFF';
    ctx.fillStyle = '#1E1E22';
    ctx.lineWidth = 1.5;

    if (modeling.uvMode === 'box') {
      const boxes = [
        [16, 16, 62, 62],
        [86, 16, 62, 62],
        [156, 16, 62, 62],
        [16, 86, 62, 62],
        [86, 86, 62, 62],
        [156, 86, 62, 62],
      ];
      boxes.forEach(([x, y, bw, bh]) => {
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeRect(x, y, bw, bh);
      });
    } else if (modeling.uvMode === 'planar') {
      ctx.fillRect(28, 28, w - 56, h - 56);
      ctx.strokeRect(28, 28, w - 56, h - 56);
      ctx.beginPath();
      ctx.moveTo(28, 28);
      ctx.lineTo(w - 28, h - 28);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, w * 0.4, h * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (let i = 1; i <= 5; i++) {
        ctx.beginPath();
        ctx.ellipse(w / 2, h / 2, (w * 0.4 * i) / 6, h * 0.34, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }, [subTab, modeling.uvMode, modeling.uvCoverage]);

  // Initialize texture paint pad once when texture tab opens
  useEffect(() => {
    if (subTab !== 'texture') return;
    const canvas = texCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.dataset.inited === '1') return;
    canvas.dataset.inited = '1';
    ctx.fillStyle = '#141416';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#26262A';
    for (let x = 0; x < canvas.width; x += 32) {
      for (let y = 0; y < canvas.height; y += 32) {
        if (((x + y) / 32) % 2 === 0) {
          ctx.fillStyle = '#1E1E22';
          ctx.fillRect(x, y, 32, 32);
        }
      }
    }
  }, [subTab]);

  const paintAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const canvas = texCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    ctx.fillStyle = paintColor;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
  };

  const btnMin = isTouchLayout ? 'min-h-[44px]' : 'min-h-[28px]';

  return (
    <aside
      className={`${
        isTouchLayout ? 'w-full border-t' : 'w-[300px] shrink-0 border-l'
      } border-[#26262A] bg-[#141416] flex flex-col min-h-0 overflow-y-auto`}
    >
      {/* Sub-tool Switcher: Mesh/CSG | Sculpt | UV | Texture | Material */}
      <div className="p-2 border-b border-[#26262A] grid grid-cols-5 gap-1 bg-[#0A0A0B]">
        {(
          [
            { id: 'mesh', label: 'Mesh' },
            { id: 'sculpt', label: 'Sculpt' },
            { id: 'uv', label: 'UV' },
            { id: 'texture', label: 'Tex' },
            { id: 'material', label: 'PBR' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`${isTouchLayout ? 'min-h-[40px]' : 'py-1.5'} text-[11px] font-medium rounded-[4px] border cursor-pointer ${
              subTab === tab.id
                ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                : 'bg-[#141416] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Topology Header + Undo */}
      <div className="px-3 py-2 border-b border-[#26262A] flex items-center justify-between font-mono text-[11px]">
        <span className="text-[#9A9AA5]">
          {modeling.verts}v · {modeling.faces}f · {modeling.primitive}
        </span>
        <button
          type="button"
          disabled={disabled || modeling.undoDepth === 0}
          onClick={() => onRunModelOp('mesh', 'undo')}
          className="px-2 py-0.5 rounded-[4px] bg-[#1E1E22] border border-[#26262A] text-[#FFFFFF] flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Undo2 className="w-3 h-3" />
          <span>Undo ({modeling.undoDepth})</span>
        </button>
      </div>

      {/* 1. MESH & CSG */}
      {subTab === 'mesh' && (
        <div className="p-3 space-y-4">
          <div>
            <div className="text-[11px] font-medium text-[#9A9AA5] mb-2">Primitives (mesh_tools)</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['cube', 'sphere', 'cylinder', 'torus', 'cone', 'plane'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onRunModelOp('mesh', 'primitive', { kind });
                    onAddPrimitive(kind);
                  }}
                  className={`${btnMin} px-2 text-xs capitalize bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
                >
                  + {kind}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onRunModelOp('mesh', 'subdivide')}
              className={`${btnMin} mt-2 w-full text-xs bg-[#0A0A0B] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
            >
              Subdivide Active Mesh (4x)
            </button>
          </div>

          <div className="pt-3 border-t border-[#26262A]">
            <div className="text-[11px] font-medium text-[#9A9AA5] mb-2">CSG Boolean (workbench/csg.rs)</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['union', 'subtract', 'intersect'] as CsgOp[]).map((op) => (
                <button
                  key={op}
                  type="button"
                  disabled={disabled}
                  onClick={() => onRunModelOp('csg', op, { op })}
                  className={`${btnMin} px-2 text-xs capitalize bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
                >
                  {op}
                </button>
              ))}
            </div>
            {modeling.csgHistory.length > 0 && (
              <div className="mt-2 space-y-1 font-mono text-[10px] text-[#9A9AA5]">
                {modeling.csgHistory.map((h, i) => (
                  <div key={i} className="px-2 py-1 bg-[#0A0A0B] border border-[#26262A] rounded-[4px]">
                    {h}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. SCULPT BRUSHES */}
      {subTab === 'sculpt' && (
        <div className="p-3 space-y-3">
          <div className="text-[11px] font-medium text-[#9A9AA5]">Sculpt Brushes (sculpt_tools)</div>
          <div className="grid grid-cols-3 gap-1.5">
            {(['draw', 'inflate', 'smooth', 'pinch', 'flatten', 'mask'] as SculptBrush[]).map((brush) => (
              <button
                key={brush}
                type="button"
                disabled={disabled}
                onClick={() =>
                  onRunModelOp('sculpt', 'stroke', {
                    brush,
                    radius: modeling.brushRadius,
                    strength: modeling.brushStrength,
                    invert: modeling.brushInvert,
                  })
                }
                className={`${btnMin} px-2 text-xs capitalize rounded-[4px] border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  modeling.brush === brush
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
                }`}
              >
                {brush}
              </button>
            ))}
          </div>

          {selectedNode && (
            <div className="space-y-2.5 pt-2 border-t border-[#26262A]">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9A9AA5]">Live 3D Displace</span>
                  <span className="font-mono text-[11px] text-[#FFFFFF]">
                    {selectedNode.sculptAmp.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  disabled={disabled}
                  min={0}
                  max={1}
                  step={0.02}
                  value={selectedNode.sculptAmp}
                  onChange={(e) =>
                    onUpdateNode(selectedNode.id, { sculptAmp: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>

              <div className="flex items-center justify-between text-xs font-mono text-[#9A9AA5]">
                <span>Masked verts: {modeling.maskedVerts}</span>
                <button
                  type="button"
                  disabled={disabled || modeling.maskedVerts === 0}
                  onClick={() => onRunModelOp('sculpt', 'clear_mask')}
                  className="px-2 py-1 bg-[#1E1E22] border border-[#26262A] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Clear Mask
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. UV UNWRAP */}
      {subTab === 'uv' && (
        <div className="p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#9A9AA5]">UV Unwrap (uv_tools)</span>
            <span className="font-mono text-[11px] text-[#4A9EFF]">
              {Math.round(modeling.uvCoverage * 100)}% packed
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(['box', 'planar', 'spherical'] as UvMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={disabled}
                onClick={() => onRunModelOp('uv', 'unwrap', { mode })}
                className={`${btnMin} text-xs capitalize rounded-[4px] border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  modeling.uvMode === mode
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
          <canvas
            ref={uvCanvasRef}
            width={236}
            height={176}
            className="w-full h-auto border border-[#26262A] rounded-[4px]"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRunModelOp('uv', 'pack')}
            className={`${btnMin} w-full text-xs bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
          >
            Repack UV Islands
          </button>
        </div>
      )}

      {/* 4. TEXTURE PAINTER */}
      {subTab === 'texture' && (
        <div className="p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#9A9AA5]">Texture Pad (texture_tools)</span>
            <span className="font-mono text-[10px] text-[#9A9AA5]">{modeling.texStrokes} strokes</span>
          </div>
          <div className="flex items-center gap-1.5">
            {(['#4A9EFF', '#FFFFFF', '#9A9AA5', '#1E1E22'] as const).map((col) => (
              <button
                key={col}
                type="button"
                onClick={() => setPaintColor(col)}
                className={`h-7 flex-1 rounded-[4px] border cursor-pointer ${
                  paintColor === col ? 'border-[#4A9EFF]' : 'border-[#26262A]'
                }`}
                style={{ backgroundColor: col }}
                title={`Paint with ${col}`}
              />
            ))}
          </div>
          <canvas
            ref={texCanvasRef}
            width={256}
            height={192}
            onPointerDown={(e) => {
              paintingRef.current = true;
              paintAt(e);
              onRunModelOp('texture', 'stroke');
            }}
            onPointerMove={(e) => {
              if (paintingRef.current) paintAt(e);
            }}
            onPointerUp={() => {
              paintingRef.current = false;
            }}
            onPointerLeave={() => {
              paintingRef.current = false;
            }}
            className="w-full h-auto border border-[#26262A] rounded-[4px] touch-none cursor-crosshair"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              const url = texCanvasRef.current?.toDataURL('image/webp', 0.85);
              if (url) onExportPaintedWebP(url);
            }}
            className={`${btnMin} w-full text-xs bg-[#1E1E22] border border-[#4A9EFF] text-[#FFFFFF] rounded-[4px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
          >
            Save Painted Texture as WebP
          </button>
        </div>
      )}

      {/* 5. PBR MATERIAL */}
      {subTab === 'material' && selectedNode && (
        <div className="p-3 space-y-3">
          <div className="text-[11px] font-medium text-[#9A9AA5]">PBR Presets (material_tools)</div>
          <div className="grid grid-cols-3 gap-1">
            {(Object.keys(MATERIAL_PRESETS) as MaterialPreset[]).map((presetName) => (
              <button
                key={presetName}
                type="button"
                disabled={disabled}
                onClick={() => {
                  onRunModelOp('material', 'preset', { name: presetName });
                  const p = MATERIAL_PRESETS[presetName];
                  onUpdateNode(selectedNode.id, {
                    albedo: p.albedo,
                    metallic: p.metallic,
                    roughness: p.roughness,
                    clearcoat: p.clearcoat,
                    transmission: p.transmission,
                  });
                }}
                className={`${btnMin} text-[11px] capitalize rounded-[4px] border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  modeling.materialPreset === presetName
                    ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                    : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5]'
                }`}
              >
                {presetName}
              </button>
            ))}
          </div>

          <div className="space-y-2.5 pt-2 border-t border-[#26262A]">
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#9A9AA5]">Metallic</span>
                <span className="font-mono text-[11px] text-[#FFFFFF]">
                  {selectedNode.metallic.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={0}
                max={1}
                step={0.01}
                value={selectedNode.metallic}
                onChange={(e) => onUpdateNode(selectedNode.id, { metallic: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#9A9AA5]">Roughness</span>
                <span className="font-mono text-[11px] text-[#FFFFFF]">
                  {selectedNode.roughness.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={0.05}
                max={1}
                step={0.01}
                value={selectedNode.roughness}
                onChange={(e) => onUpdateNode(selectedNode.id, { roughness: parseFloat(e.target.value) })}
                className="w-full"
              />
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};

export default ModelingPage;
