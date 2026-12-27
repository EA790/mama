import React, { useMemo, useRef, useState } from 'react';
import { Focus, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import {
  TREE_BOX,
  buildStoryTree,
  findEndingById,
  formatHistoricalYear,
  layoutCollisions,
  layoutStoryTree,
  type CampaignRun,
  type StoryPackFull,
  type StoryTreeNode,
} from './tsbeStoriesEngine';

export interface StoryTreeViewProps {
  story: StoryPackFull;
  run: CampaignRun;
  discoveredEndings: ReadonlySet<string>;
  onSelectTapSfx: () => void;
}

export const StoryTreeView: React.FC<StoryTreeViewProps> = ({
  story,
  run,
  discoveredEndings,
  onSelectTapSfx,
}) => {
  const tree = useMemo(
    () => buildStoryTree(story, run, discoveredEndings),
    [story, run, discoveredEndings],
  );
  const geometry = useMemo(() => layoutStoryTree(tree), [tree]);
  const collisions = useMemo(() => layoutCollisions(geometry, 8), [geometry]);

  const currentNode = tree.nodes.find((n) => n.kind === 'event' && n.current) ?? tree.nodes[0];
  const initialPt = currentNode ? geometry.positions.get(currentNode.id) : { x: 0, y: 0 };

  const [zoom, setZoom] = useState(0.55);
  const [pan, setPan] = useState<{ x: number; y: number }>({
    x: -(initialPt?.x ?? 0),
    y: -(initialPt?.y ?? 0) + 180,
  });
  const [selectedId, setSelectedId] = useState<string | null>(currentNode?.id ?? null);
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; px: number; py: number }>({
    active: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
  });

  const selectedNode: StoryTreeNode | null =
    tree.nodes.find((n) => n.id === selectedId) ?? null;

  const handleFitAll = () => {
    onSelectTapSfx();
    const { bounds } = geometry;
    const w = Math.max(1, bounds.maxX - bounds.minX);
    const h = Math.max(1, bounds.maxY - bounds.minY);
    const nextZoom = Math.max(0.16, Math.min(0.75, Math.min(960 / w, 560 / h)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: -(bounds.minX + bounds.maxX) / 2,
      y: -(bounds.minY + bounds.maxY) / 2,
    });
  };

  const handleFocusCurrent = () => {
    onSelectTapSfx();
    const pt = currentNode ? geometry.positions.get(currentNode.id) : { x: 0, y: 0 };
    setZoom(0.6);
    setPan({ x: -(pt?.x ?? 0), y: -(pt?.y ?? 0) + 140 });
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as HTMLElement).closest('[data-tree-card="true"]')) return;
    dragRef.current = {
      active: true,
      sx: e.clientX,
      sy: e.clientY,
      px: pan.x,
      py: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    const dx = (e.clientX - dragRef.current.sx) / zoom;
    const dy = (e.clientY - dragRef.current.sy) / zoom;
    setPan({ x: dragRef.current.px + dx, y: dragRef.current.py + dy });
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
  };

  const reachedEvents = tree.nodes.filter((n) => n.kind === 'event' && n.reached).length;
  const totalEvents = story.events.length;
  const reachedEndings = tree.nodes.filter((n) => n.kind === 'ending' && n.reached).length;
  const totalEndings = story.endings.length + 1;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0A0907] text-[#F2ECE0] overflow-hidden">
      {/* Toolbar */}
      <div className="px-4 py-2.5 border-b border-[#2D281E] bg-[#14120E] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#A89E8A]">
          <span className="font-display text-sm text-[#F2ECE0] tracking-wide">
            Chronicle Fan Tree
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            {reachedEvents}/{totalEvents} chapters
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-[#D6B26E]">
            {reachedEndings}/{totalEndings} endings
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            {collisions.length === 0 ? '0 overlaps' : `${collisions.length} overlaps`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onSelectTapSfx();
              setZoom((z) => Math.max(0.16, Number((z - 0.12).toFixed(2))));
            }}
            className="min-h-[40px] min-w-[40px] px-2.5 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-[#F2ECE0] flex items-center justify-center cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectTapSfx();
              setZoom((z) => Math.min(1.1, Number((z + 0.12).toFixed(2))));
            }}
            className="min-h-[40px] min-w-[40px] px-2.5 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-[#F2ECE0] flex items-center justify-center cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleFocusCurrent}
            className="min-h-[40px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#F2ECE0] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Focus className="w-3.5 h-3.5 text-[#D6B26E]" />
            <span>Current</span>
          </button>
          <button
            type="button"
            onClick={handleFitAll}
            className="min-h-[40px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#D6B26E] text-xs text-[#D6B26E] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Fit Tree</span>
          </button>
        </div>
      </div>

      {/* Interactive SVG Canvas + Selected Node Drawer */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        <div className="flex-1 min-h-0 relative overflow-hidden">
          <svg
            className="w-full h-full touch-none select-none cursor-grab active:cursor-grabbing"
            viewBox="-640 -340 1280 680"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <g transform={`scale(${zoom}) translate(${pan.x}, ${pan.y})`}>
              {/* Central Historical Quill Spine */}
              <line
                x1={geometry.quillX}
                y1={-TREE_BOX.h * 0.6}
                x2={geometry.quillX}
                y2={geometry.tailY + TREE_BOX.h * 0.6}
                stroke="#2D281E"
                strokeWidth={4}
              />

              {/* Cubic Bezier Edges (Canon Spine + Alternating Divergent Wings) */}
              {tree.edges.map((edge, idx) => {
                const a = geometry.positions.get(edge.from);
                const b = geometry.positions.get(edge.to);
                if (!a || !b) return null;
                const isBranch = edge.kind === 'diverge' && Math.abs(b.x - a.x) > 10;
                const d = isBranch
                  ? `M ${a.x} ${a.y} C ${a.x + (b.x - a.x) * 0.45} ${a.y}, ${b.x - (b.x - a.x) * 0.25} ${b.y - 30}, ${b.x} ${b.y}`
                  : `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
                return (
                  <path
                    key={`${edge.from}-${edge.to}-${idx}`}
                    d={d}
                    fill="none"
                    stroke={edge.reached ? '#D6B26E' : '#3A3327'}
                    strokeWidth={edge.reached ? 4.5 : 2.5}
                    strokeDasharray={isBranch && !edge.reached ? '10 8' : undefined}
                    opacity={edge.reached ? 0.95 : 0.65}
                  />
                );
              })}

              {/* Nodes (Unreached strictly masked as "?") */}
              {tree.nodes.map((node) => {
                const pt = geometry.positions.get(node.id);
                if (!pt) return null;
                const x = pt.x - TREE_BOX.w / 2;
                const y = pt.y - TREE_BOX.h / 2;
                const isSelected = selectedId === node.id;
                const isCurrent = node.kind === 'event' && node.current;
                const border = isCurrent
                  ? '#D6B26E'
                  : isSelected
                    ? '#F2ECE0'
                    : node.reached
                      ? '#8F7648'
                      : '#2D281E';
                const fill = node.reached ? '#1D1A14' : '#12100C';

                return (
                  <g
                    key={node.id}
                    data-tree-card="true"
                    transform={`translate(${x}, ${y})`}
                    onClick={() => {
                      onSelectTapSfx();
                      setSelectedId(node.id);
                    }}
                    className="cursor-pointer"
                  >
                    <rect
                      width={TREE_BOX.w}
                      height={TREE_BOX.h}
                      rx={6}
                      fill={fill}
                      stroke={border}
                      strokeWidth={isCurrent || isSelected ? 3.5 : 2}
                    />
                    {node.reached ? (
                      <>
                        <text
                          x={20}
                          y={38}
                          fill="#D6B26E"
                          fontSize={16}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {node.kind === 'event'
                            ? `${formatHistoricalYear(node.year)} · Ch. ${node.depth + 1}${node.isFateNode ? ' · FATE' : ''}`
                            : node.canon
                              ? 'HISTORICAL CLOSE'
                              : 'ALT-HISTORY ENDING'}
                        </text>
                        <text
                          x={20}
                          y={82}
                          fill="#F2ECE0"
                          fontSize={22}
                          fontWeight={600}
                          fontFamily="Cinzel, Georgia, serif"
                        >
                          {node.title.length > 26 ? `${node.title.slice(0, 25)}…` : node.title}
                        </text>
                        <text
                          x={20}
                          y={114}
                          fill="#A89E8A"
                          fontSize={15}
                          fontFamily="Source Serif 4, Georgia, serif"
                        >
                          {node.kind === 'event'
                            ? node.current
                              ? 'Active chapter'
                              : node.taken
                                ? `Recorded: ${node.taken}`
                                : 'Visited'
                            : node.requirementLabel ?? 'Unlocked'}
                        </text>
                      </>
                    ) : (
                      <>
                        <text
                          x={TREE_BOX.w / 2}
                          y={78}
                          textAnchor="middle"
                          fill="#6E6556"
                          fontSize={44}
                          fontWeight={600}
                          fontFamily="Cinzel, Georgia, serif"
                        >
                          ?
                        </text>
                        <text
                          x={TREE_BOX.w / 2}
                          y={114}
                          textAnchor="middle"
                          fill="#6E6556"
                          fontSize={14}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {node.kind === 'ending'
                            ? node.requirementLabel ?? 'Unreached Fate'
                            : `Chapter ${node.depth + 1}`}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>

        {/* Selected Node Inspector */}
        <aside className="w-full lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-l border-[#2D281E] bg-[#14120E] p-4 overflow-y-auto space-y-3">
          <div className="text-xs font-mono text-[#A89E8A]">Selected Node</div>
          {!selectedNode ? (
            <p className="text-sm text-[#A89E8A]">
              Select any chapter or branching ending along the quill to inspect its historical record.
            </p>
          ) : !selectedNode.reached ? (
            <div className="space-y-2">
              <div className="font-display text-2xl text-[#D6B26E]">?</div>
              <p className="text-sm text-[#A89E8A] leading-relaxed">
                This path remains sealed in the chronicle. Advance the story or diverge with the required character stats to reveal it.
              </p>
              {selectedNode.kind === 'ending' && selectedNode.requirementLabel && (
                <div className="pt-2 border-t border-[#2D281E] font-mono text-xs text-[#D6B26E]">
                  Gate: {selectedNode.requirementLabel}
                </div>
              )}
            </div>
          ) : selectedNode.kind === 'event' ? (
            (() => {
              const ev = story.events.find((e) => e.id === selectedNode.eventId);
              return (
                <div className="space-y-2">
                  <div className="font-mono text-xs text-[#D6B26E]">
                    {formatHistoricalYear(selectedNode.year)} · Chapter {selectedNode.depth + 1}
                    {selectedNode.isFateNode ? ' · Fate Node' : ''}
                  </div>
                  <h3 className="font-display text-lg text-[#F2ECE0]">{selectedNode.title}</h3>
                  {ev && (
                    <>
                      <div className="text-xs text-[#A89E8A]">{ev.place.name}</div>
                      <p className="text-sm text-[#F2ECE0]/90 leading-relaxed">{ev.summary}</p>
                      {ev.war && (
                        <div className="pt-2 border-t border-[#2D281E] font-mono text-xs text-[#D6B26E]">
                          Battlefield: {ev.war}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()
          ) : (
            (() => {
              const end = findEndingById(story, selectedNode.endingId);
              return (
                <div className="space-y-2">
                  <div className="font-mono text-xs text-[#D6B26E]">
                    {selectedNode.canon ? 'Historical Close' : 'Alternate Ending'}
                  </div>
                  <h3 className="font-display text-lg text-[#F2ECE0]">{selectedNode.title}</h3>
                  {end && <p className="text-sm text-[#F2ECE0]/90 leading-relaxed">{end.text}</p>}
                  {selectedNode.requirementLabel && (
                    <div className="pt-2 border-t border-[#2D281E] font-mono text-xs text-[#A89E8A]">
                      Requirement: {selectedNode.requirementLabel}
                    </div>
                  )}
                </div>
              );
            })()
          )}
        </aside>
      </div>
    </div>
  );
};
