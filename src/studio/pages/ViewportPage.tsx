import React, { useMemo, useState } from 'react';
import { Eye, EyeOff, Maximize2, Move, Plus, RotateCw, Trash2 } from 'lucide-react';
import { FALLBACK_CHAIN } from '../data';
import { useDebouncedValue } from '../performance';
import { EmptyStateCard } from '../UiStates';
import type { GizmoMode, PrimitiveKind, SceneNode, StudioSettings } from '../types';

export interface ViewportInspectorProps {
  nodes: SceneNode[];
  selectedNodeId: string;
  gizmoMode: GizmoMode;
  settings: StudioSettings;
  disabled: boolean;
  forceEmpty: boolean;
  isTouchLayout: boolean;
  bridgeMode: 'wasm' | 'js-mirror';
  onSelectNode: (id: string) => void;
  onUpdateNode: (id: string, patch: Partial<SceneNode>) => void;
  onAddPrimitive: (kind: Exclude<PrimitiveKind, 'sentinel'>) => void;
  onDeleteNode: (id: string) => void;
  onGizmoModeChange: (mode: GizmoMode) => void;
  onUpdateSettings: (patch: Partial<StudioSettings>) => void;
}

const ViewportInspectorPage: React.FC<ViewportInspectorProps> = ({
  nodes,
  selectedNodeId,
  gizmoMode,
  settings,
  disabled,
  forceEmpty,
  isTouchLayout,
  bridgeMode,
  onSelectNode,
  onUpdateNode,
  onAddPrimitive,
  onDeleteNode,
  onGizmoModeChange,
  onUpdateSettings,
}) => {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);

  const visibleNodes = useMemo(() => {
    if (forceEmpty) return [];
    const q = debouncedSearch.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((n) => n.name.toLowerCase().includes(q) || n.kind.includes(q));
  }, [nodes, debouncedSearch, forceEmpty]);

  const selected = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0];
  const btnHeight = isTouchLayout ? 'min-h-[44px]' : 'min-h-[28px]';

  return (
    <aside
      className={`${
        isTouchLayout ? 'w-full border-t' : 'w-[280px] shrink-0 border-l'
      } border-[#26262A] bg-[#141416] flex flex-col min-h-0 overflow-y-auto`}
    >
      {/* Gizmo Bar */}
      <div className="p-3 border-b border-[#26262A]">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] font-medium text-[#9A9AA5]">Transform Gizmo</span>
          <span className="font-mono text-[10px] text-[#4A9EFF]">bridge: {bridgeMode}</span>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              { id: 'translate', label: 'Move', Icon: Move },
              { id: 'rotate', label: 'Rotate', Icon: RotateCw },
              { id: 'scale', label: 'Scale', Icon: Maximize2 },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              disabled={disabled}
              onClick={() => onGizmoModeChange(id)}
              className={`${btnHeight} px-2 rounded-[4px] border text-xs flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                gizmoMode === id
                  ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                  : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Scene-Graph Hierarchy */}
      <div className="p-3 border-b border-[#26262A] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#9A9AA5]">Scene Hierarchy</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onAddPrimitive('cube')}
            className="px-2 py-1 text-[11px] bg-[#1E1E22] border border-[#26262A] hover:border-[#4A9EFF] rounded-[4px] text-[#FFFFFF] flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Plus className="w-3 h-3 text-[#4A9EFF]" />
            <span>Node</span>
          </button>
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter scene nodes (300ms)..."
          className="w-full px-2.5 py-1.5 text-xs bg-[#0A0A0B] border border-[#26262A] rounded-[4px] text-[#FFFFFF] placeholder:text-[#9A9AA5] focus:outline-none focus:border-[#4A9EFF]"
        />

        {visibleNodes.length === 0 ? (
          <EmptyStateCard
            title="No scene nodes match"
            description="Clear the hierarchy filter or spawn a new mesh node."
            actionLabel="Reset Filter"
            onAction={() => setSearch('')}
          />
        ) : (
          <div className="space-y-1 max-h-[180px] overflow-y-auto">
            {visibleNodes.map((node) => {
              const active = node.id === selected?.id;
              return (
                <div
                  key={node.id}
                  onClick={() => onSelectNode(node.id)}
                  className={`${
                    isTouchLayout ? 'min-h-[44px]' : 'min-h-[30px]'
                  } flex items-center justify-between px-2 rounded-[4px] text-xs cursor-pointer border ${
                    active
                      ? 'bg-[#1E1E22] border-[#4A9EFF] text-[#FFFFFF]'
                      : 'bg-[#0A0A0B] border-[#26262A] text-[#9A9AA5] hover:text-[#FFFFFF]'
                  }`}
                >
                  <span className="truncate pr-2">{node.name}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateNode(node.id, { visible: !node.visible });
                      }}
                      className="p-1 text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      title={node.visible ? 'Hide node' : 'Show node'}
                    >
                      {node.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      disabled={disabled || Boolean(node.locked)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteNode(node.id);
                      }}
                      className="p-1 text-[#9A9AA5] hover:text-[#FFFFFF] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      title={node.locked ? 'Sentinel root is locked' : 'Delete node'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Node Transform */}
      {selected && !forceEmpty && (
        <div className="p-3 border-b border-[#26262A] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#9A9AA5]">Transform</span>
            <span className="font-mono text-[10px] text-[#4A9EFF]">{selected.kind}</span>
          </div>

          {(
            [
              { label: 'Pos X', val: selected.position[0], min: -3.5, max: 3.5, axis: 0 },
              { label: 'Pos Y', val: selected.position[1], min: 0, max: 2.5, axis: 1 },
              { label: 'Pos Z', val: selected.position[2], min: -3.5, max: 3.5, axis: 2 },
            ] as const
          ).map((row) => (
            <div key={row.label} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[#9A9AA5]">{row.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-[#FFFFFF]">
                  {row.val.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                disabled={disabled}
                min={row.min}
                max={row.max}
                step={0.05}
                value={row.val}
                onChange={(e) => {
                  const next = [...selected.position] as [number, number, number];
                  next[row.axis] = parseFloat(e.target.value);
                  onUpdateNode(selected.id, { position: next });
                }}
                className="w-full disabled:opacity-45"
              />
            </div>
          ))}

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9A9AA5]">Yaw (rad)</span>
              <span className="font-mono text-[11px] tabular-nums text-[#FFFFFF]">
                {selected.rotationY.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              disabled={disabled}
              min={-3.14}
              max={3.14}
              step={0.05}
              value={selected.rotationY}
              onChange={(e) => onUpdateNode(selected.id, { rotationY: parseFloat(e.target.value) })}
              className="w-full disabled:opacity-45"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-[#9A9AA5]">Wireframe</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUpdateSettings({ wireframe: !settings.wireframe })}
              className="px-2.5 py-1 text-[11px] font-mono rounded-[4px] border border-[#26262A] bg-[#0A0A0B] text-[#FFFFFF] hover:border-[#4A9EFF] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {settings.wireframe ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
      )}

      {/* Authoritative C++ Fallback Chain */}
      <div className="p-3 space-y-1.5">
        <div className="text-[11px] font-medium text-[#9A9AA5]">C++ Renderer Chain</div>
        {FALLBACK_CHAIN.map((stage, idx) => (
          <div
            key={stage.tier}
            className={`px-2 py-1.5 rounded-[4px] border text-[11px] font-mono ${
              idx === 3 ? 'bg-[#1E1E22] border-[#4A9EFF]' : 'bg-[#0A0A0B] border-[#26262A]'
            }`}
          >
            <div className="flex justify-between text-[#FFFFFF]">
              <span>{stage.name}</span>
              <span className={idx === 3 ? 'text-[#4A9EFF]' : 'text-[#9A9AA5]'}>{stage.tier}</span>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
};

export default ViewportInspectorPage;
