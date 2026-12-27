import React, { useMemo, useState } from 'react';
import { FastForward, Play, RotateCcw, Swords } from 'lucide-react';
import { HEX_GRID_SIZE, type HexTerrain } from '../studio/simRuntime';
import {
  createEventHexWarSession,
  stepHexWarSession,
  type BattleRecord,
  type InteractiveHexWarSession,
} from './tsbeStoriesEngine';

export interface HexWarBoardProps {
  eventId: string;
  battleName: string;
  onBattleResolved?: (record: BattleRecord) => void;
  onPlaySfx: (kind: 'march' | 'hit' | 'victory' | 'tap') => void;
}

const TERRAIN_FILL: Record<HexTerrain, string> = {
  plains: '#191611',
  forest: '#1D2218',
  hill: '#292218',
  river: '#161E24',
};

const TERRAIN_LETTER: Record<HexTerrain, string> = {
  plains: '',
  forest: 'F',
  hill: 'H',
  river: 'R',
};

function hexPolygonPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = ((60 * i - 30) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`);
  }
  return pts.join(' ');
}

export const HexWarBoard: React.FC<HexWarBoardProps> = ({
  eventId,
  battleName,
  onBattleResolved,
  onPlaySfx,
}) => {
  const [session, setSession] = useState<InteractiveHexWarSession>(() =>
    createEventHexWarSession(eventId, battleName),
  );

  // Sync when switching to another event's battle
  React.useEffect(() => {
    setSession(createEventHexWarSession(eventId, battleName));
  }, [eventId, battleName]);

  const hexRadius = 24;
  const hexW = Math.sqrt(3) * hexRadius;
  const hexH = 2 * hexRadius;

  const unitMap = useMemo(() => {
    const map = new Map<string, (typeof session.state.units)[number]>();
    for (const u of session.state.units) {
      if (u.strength > 0) {
        map.set(`${u.q},${u.r}`, u);
      }
    }
    return map;
  }, [session.state.units]);

  const handleStep = () => {
    if (session.state.winner !== null) return;
    const prevStrength = session.state.units.reduce((a, u) => a + u.strength, 0);
    const next = stepHexWarSession(session);
    const nextStrength = next.state.units.reduce((a, u) => a + u.strength, 0);
    setSession(next);
    if (next.state.winner !== null) {
      onPlaySfx('victory');
      onBattleResolved?.({
        eventId: next.eventId,
        battleName: next.battleName,
        seed: next.state.seed,
        winner: next.state.winner,
        ticks: next.state.tick,
        hashHex: next.state.hashHex,
      });
    } else {
      onPlaySfx(nextStrength < prevStrength ? 'hit' : 'march');
    }
  };

  const handleAutoResolve = () => {
    let cur = session;
    while (cur.state.winner === null && cur.state.tick < 64) {
      cur = stepHexWarSession(cur);
    }
    setSession(cur);
    onPlaySfx('victory');
    onBattleResolved?.({
      eventId: cur.eventId,
      battleName: cur.battleName,
      seed: cur.state.seed,
      winner: cur.state.winner ?? 'player',
      ticks: cur.state.tick,
      hashHex: cur.state.hashHex,
    });
  };

  const handleReset = () => {
    onPlaySfx('tap');
    setSession(createEventHexWarSession(eventId, battleName));
  };

  const playerTotal = session.state.units
    .filter((u) => u.side === 'player')
    .reduce((acc, u) => acc + u.strength, 0);
  const enemyTotal = session.state.units
    .filter((u) => u.side === 'enemy')
    .reduce((acc, u) => acc + u.strength, 0);

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0A0907] text-[#F2ECE0] overflow-y-auto">
      <div className="px-4 py-3 border-b border-[#2D281E] bg-[#14120E] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Swords className="w-4 h-4 text-[#D6B26E]" />
            <h2 className="font-display text-base text-[#F2ECE0]">{battleName}</h2>
          </div>
          <div className="mt-0.5 text-xs font-mono text-[#A89E8A] tabular-nums">
            9×9 Seeded Hex War · Seed 0x{session.state.seed.toString(16).padStart(8, '0')} · Tick{' '}
            {session.state.tick} · Hash {session.state.hashHex}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={session.state.winner !== null}
            onClick={handleStep}
            className="min-h-[44px] px-3.5 rounded-[4px] bg-[#1D1A14] border border-[#D6B26E] text-xs font-medium text-[#D6B26E] hover:bg-[#2A241A] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Step Tick</span>
          </button>
          <button
            type="button"
            disabled={session.state.winner !== null}
            onClick={handleAutoResolve}
            className="min-h-[44px] px-3.5 rounded-[4px] bg-[#D6B26E] text-[#0A0907] text-xs font-semibold hover:opacity-90 flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            <FastForward className="w-3.5 h-3.5" />
            <span>Resolve Battle</span>
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="min-h-[44px] px-3 rounded-[4px] bg-[#1D1A14] border border-[#2D281E] hover:border-[#D6B26E] text-xs text-[#F2ECE0] flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Replay Seed</span>
          </button>
        </div>
      </div>

      <div className="flex-1 p-4 grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6 items-start max-w-6xl w-full mx-auto">
        {/* 9x9 Hex Grid */}
        <div className="bg-[#14120E] border border-[#2D281E] rounded-[4px] p-4 flex flex-col items-center overflow-x-auto">
          <svg
            viewBox="0 0 430 375"
            className="w-full max-w-[540px] h-auto"
            role="img"
            aria-label={`9 by 9 Hex War tactical board for ${battleName}`}
          >
            {Array.from({ length: HEX_GRID_SIZE }).map((_, r) =>
              Array.from({ length: HEX_GRID_SIZE }).map((__, q) => {
                const cx = 34 + q * hexW + (r % 2 === 1 ? hexW * 0.5 : 0);
                const cy = 32 + r * (hexH * 0.75);
                const terrain = session.state.terrain[r * HEX_GRID_SIZE + q];
                const unit = unitMap.get(`${q},${r}`);

                return (
                  <g key={`${q}-${r}`}>
                    <polygon
                      points={hexPolygonPoints(cx, cy, hexRadius - 1.5)}
                      fill={TERRAIN_FILL[terrain]}
                      stroke={unit ? (unit.side === 'player' ? '#D6B26E' : '#B85A4A') : '#2D281E'}
                      strokeWidth={unit ? 2.2 : 1}
                    />
                    {!unit && TERRAIN_LETTER[terrain] && (
                      <text
                        x={cx}
                        y={cy + 4}
                        textAnchor="middle"
                        fill="#6E6556"
                        fontSize={10}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {TERRAIN_LETTER[terrain]}
                      </text>
                    )}
                    {unit && (
                      <>
                        <circle
                          cx={cx}
                          cy={cy - 1}
                          r={13}
                          fill={unit.side === 'player' ? '#D6B26E' : '#B85A4A'}
                        />
                        <text
                          x={cx}
                          y={cy + 3}
                          textAnchor="middle"
                          fill="#0A0907"
                          fontSize={10}
                          fontWeight={700}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {unit.strength}
                        </text>
                      </>
                    )}
                  </g>
                );
              }),
            )}
          </svg>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-4 text-xs text-[#A89E8A] font-mono">
            <span>F = Forest (+15% def)</span>
            <span>·</span>
            <span>H = Hill (+25% def)</span>
            <span>·</span>
            <span>R = River (-10% def)</span>
          </div>
        </div>

        {/* Tactical Ledger */}
        <aside className="bg-[#14120E] border border-[#2D281E] rounded-[4px] p-4 space-y-4">
          <div className="space-y-1">
            <div className="text-xs font-mono text-[#A89E8A]">Force Balance</div>
            <div className="flex justify-between text-sm">
              <span className="text-[#D6B26E] font-medium">Your Army</span>
              <span className="font-mono tabular-nums text-[#F2ECE0]">{playerTotal} str</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-[#B85A4A] font-medium">Opposing Force</span>
              <span className="font-mono tabular-nums text-[#F2ECE0]">{enemyTotal} str</span>
            </div>
          </div>

          {session.state.winner && (
            <div className="p-3 bg-[#1D1A14] border border-[#D6B26E] rounded-[4px] space-y-1">
              <div className="font-display text-sm text-[#D6B26E]">
                {session.state.winner === 'player' ? 'Field Victory' : 'Tactical Defeat'}
              </div>
              <div className="text-xs text-[#A89E8A] font-mono tabular-nums">
                Settled at tick {session.state.tick} · Verified hash {session.state.hashHex}
              </div>
            </div>
          )}

          <div className="space-y-2 border-t border-[#2D281E] pt-3">
            <div className="text-xs font-mono text-[#A89E8A]">Active Regiments</div>
            {session.state.units.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between text-xs font-mono tabular-nums"
              >
                <span className={u.side === 'player' ? 'text-[#D6B26E]' : 'text-[#B85A4A]'}>
                  {u.side === 'player' ? `Player #${u.id}` : `Enemy #${u.id}`} ({u.q},{u.r})
                </span>
                <span className="text-[#F2ECE0]">
                  {u.strength > 0 ? `${u.strength} · M${u.morale}` : 'Routed'}
                </span>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
};
