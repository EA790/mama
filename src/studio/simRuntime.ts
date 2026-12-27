/**
 * TSBE Phase A3 — `tsbe-sim` Deterministic Simulation Runtime (TypeScript mirror).
 *
 * Mirrors `_engine/TSBE/core-rust/crates/tsbe-sim/src/lib.rs`:
 *   - Deterministic seeded PRNG (Mulberry32 / SplitMix-style deterministic sequence)
 *   - 4-season Calendar, Character Stats (smart/looks/happiness/sadness/fitness),
 *     Economy (coin/influence/manpower/food), Diplomacy, Narrative choice runner
 *   - Seeded 9×9 Hex War tactical combat simulation with deterministic FNV-1a battle hash
 *   - Stats-gated ending resolver against real Stories of Empires endings
 */

import type { StatKey, StoryEndingRecord, StoryEventRecord, StoryPackRecord } from './contentValidator';

export const HEX_GRID_SIZE = 9;

export type HexTerrain = 'plains' | 'forest' | 'hill' | 'river';
export type ArmySide = 'player' | 'enemy';

export interface HexUnit {
  id: number;
  side: ArmySide;
  q: number;
  r: number;
  strength: number;
  morale: number;
  attack: number;
}

export interface HexWarState {
  seed: number;
  tick: number;
  terrain: HexTerrain[]; // 9 * 9 = 81 tiles
  units: HexUnit[];
  winner: ArmySide | null;
  hashHex: string;
}

export interface CharacterStats {
  smart: number;
  looks: number;
  happiness: number;
  sadness: number;
  fitness: number;
}

export interface SimEconomy {
  coin: number;
  influence: number;
  manpower: number;
  food: number;
  taxRateBps: number;
}

export interface SimWorldState {
  seed: number;
  rngState: number;
  year: number;
  season: number;
  turn: number;
  characterName: string;
  stats: CharacterStats;
  economy: SimEconomy;
  diplomacy: Record<string, { trust: number; stance: 'allied' | 'neutral' | 'rival' | 'at_war' }>;
  flags: string[];
  visitedEvents: string[];
}

/** Deterministic 32-bit seeded PRNG (no Math.random). */
export function nextDeterministicU32(state: number): { value: number; nextState: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return { value: (t ^ (t >>> 14)) >>> 0, nextState };
}

function terrainDefenseBonus(t: HexTerrain): number {
  if (t === 'forest') return 15;
  if (t === 'hill') return 25;
  if (t === 'river') return -10;
  return 0;
}

export function computeHexWarHash(tick: number, units: HexUnit[]): string {
  let h = 2166136261 >>> 0;
  const mix = (n: number) => {
    const v = n | 0;
    for (let shift = 0; shift < 32; shift += 8) {
      h ^= (v >>> shift) & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  mix(tick);
  for (const u of units) {
    mix(u.q);
    mix(u.r);
    mix(u.strength);
    mix(u.morale);
  }
  return `0x${h.toString(16).padStart(8, '0')}`;
}

export function createHexWar(seed: number): HexWarState {
  let rng = seed >>> 0;
  const terrain: HexTerrain[] = [];
  for (let i = 0; i < HEX_GRID_SIZE * HEX_GRID_SIZE; i++) {
    const step = nextDeterministicU32(rng);
    rng = step.nextState;
    const roll = step.value % 10;
    terrain.push(roll <= 4 ? 'plains' : roll <= 6 ? 'forest' : roll <= 8 ? 'hill' : 'river');
  }
  const units: HexUnit[] = [
    { id: 1, side: 'player', q: 1, r: 2, strength: 120, morale: 90, attack: 26 },
    { id: 2, side: 'player', q: 1, r: 4, strength: 140, morale: 95, attack: 30 },
    { id: 3, side: 'player', q: 1, r: 6, strength: 110, morale: 88, attack: 24 },
    { id: 4, side: 'enemy', q: 7, r: 2, strength: 115, morale: 85, attack: 25 },
    { id: 5, side: 'enemy', q: 7, r: 4, strength: 135, morale: 88, attack: 28 },
    { id: 6, side: 'enemy', q: 7, r: 6, strength: 110, morale: 82, attack: 23 },
  ];
  return {
    seed: seed >>> 0,
    tick: 0,
    terrain,
    units,
    winner: null,
    hashHex: computeHexWarHash(0, units),
  };
}

export function runSeededHexWar(seed: number, maxTicks = 64): HexWarState {
  const war = createHexWar(seed);
  let rng = (seed ^ 0x9e3779b9) >>> 0;

  while (war.winner === null && war.tick < maxTicks) {
    war.tick += 1;
    const snap = war.units.map((u) => ({ ...u }));

    for (let i = 0; i < war.units.length; i++) {
      if (war.units[i].strength <= 0) continue;
      const u = war.units[i];
      let targetIdx = -1;
      let bestDist = 999;
      for (let j = 0; j < snap.length; j++) {
        if (snap[j].side === u.side || snap[j].strength <= 0) continue;
        const d = Math.abs(u.q - snap[j].q) + Math.abs(u.r - snap[j].r);
        if (d < bestDist) {
          bestDist = d;
          targetIdx = j;
        }
      }
      if (targetIdx === -1) continue;
      const target = snap[targetIdx];
      if (bestDist <= 1) {
        const defBonus = terrainDefenseBonus(war.terrain[target.r * HEX_GRID_SIZE + target.q]);
        const r = nextDeterministicU32(rng);
        rng = r.nextState;
        const variance = (r.value % 8) - 3;
        const moraleFactor = Math.max(20, u.morale) / 100;
        const dmg = Math.max(4, Math.floor((u.attack + variance) * moraleFactor - defBonus / 5));
        war.units[targetIdx].strength = Math.max(0, war.units[targetIdx].strength - dmg);
        war.units[targetIdx].morale = Math.max(10, war.units[targetIdx].morale - Math.floor(dmg / 3));
      } else {
        if (u.q < target.q) u.q = Math.min(HEX_GRID_SIZE - 1, u.q + 1);
        else if (u.q > target.q) u.q = Math.max(0, u.q - 1);
        if (u.r < target.r) u.r = Math.min(HEX_GRID_SIZE - 1, u.r + 1);
        else if (u.r > target.r) u.r = Math.max(0, u.r - 1);
      }
    }

    const pAlive = war.units.some((u) => u.side === 'player' && u.strength > 0);
    const eAlive = war.units.some((u) => u.side === 'enemy' && u.strength > 0);
    if (pAlive && !eAlive) war.winner = 'player';
    else if (!pAlive && eAlive) war.winner = 'enemy';
  }

  if (war.winner === null) {
    const pSum = war.units.filter((u) => u.side === 'player').reduce((a, u) => a + u.strength, 0);
    const eSum = war.units.filter((u) => u.side === 'enemy').reduce((a, u) => a + u.strength, 0);
    war.winner = pSum >= eSum ? 'player' : 'enemy';
  }
  war.hashHex = computeHexWarHash(war.tick, war.units);
  return war;
}

export function createSimWorld(seed: number, characterName = 'Alexander', startYear = -356): SimWorldState {
  return {
    seed: seed >>> 0,
    rngState: seed >>> 0,
    year: startYear,
    season: 0,
    turn: 0,
    characterName,
    stats: { smart: 55, looks: 55, happiness: 55, sadness: 15, fitness: 60 },
    economy: { coin: 120, influence: 50, manpower: 8000, food: 5000, taxRateBps: 1200 },
    diplomacy: {
      Persia: { trust: -35, stance: 'rival' },
      Greece: { trust: 25, stance: 'allied' },
    },
    flags: [],
    visitedEvents: [],
  };
}

export function stepSimSeason(world: SimWorldState): SimWorldState {
  const next: SimWorldState = {
    ...world,
    stats: { ...world.stats },
    economy: { ...world.economy },
    diplomacy: { ...world.diplomacy },
    flags: [...world.flags],
    visitedEvents: [...world.visitedEvents],
  };
  next.turn += 1;
  if (next.season >= 3) {
    next.season = 0;
    next.year += 1;
  } else {
    next.season += 1;
  }
  const taxIncome = Math.max(10, Math.floor(((next.economy.manpower / 100) * next.economy.taxRateBps) / 1000));
  const harvest = next.season === 2 ? 450 : 150;
  next.economy.coin += taxIncome;
  next.economy.food = Math.max(0, next.economy.food + harvest - Math.floor(next.economy.manpower / 40));
  if (next.economy.food === 0) {
    next.stats.happiness = Math.max(0, next.stats.happiness - 4);
  }
  return next;
}

export function applyStoryChoice(
  world: SimWorldState,
  event: StoryEventRecord,
  optionId: string,
): SimWorldState {
  const opt = (event.options ?? []).find((o) => o.id === optionId);
  if (!opt) throw new Error(`Option "${optionId}" not found on event "${event.id}"`);
  const next: SimWorldState = {
    ...world,
    stats: { ...world.stats },
    economy: { ...world.economy },
    diplomacy: { ...world.diplomacy },
    flags: [...world.flags, `${event.id}:${opt.id}`],
    visitedEvents: [...world.visitedEvents, event.id],
  };
  for (const eff of opt.effects ?? []) {
    if (eff.resource === 'coin') next.economy.coin += eff.amount;
    else if (eff.resource === 'influence') next.economy.influence += eff.amount;
    else if (eff.resource === 'manpower') next.economy.manpower = Math.max(0, next.economy.manpower + eff.amount);
    else if (eff.resource === 'food') next.economy.food = Math.max(0, next.economy.food + eff.amount);
  }
  if (opt.stats) {
    for (const [k, delta] of Object.entries(opt.stats)) {
      const key = k as StatKey;
      if (typeof delta === 'number' && key in next.stats) {
        next.stats[key] = Math.max(0, Math.min(100, next.stats[key] + delta));
      }
    }
  }
  return next;
}

export function isEndingUnlocked(world: SimWorldState, ending: StoryEndingRecord): boolean {
  if (!ending.requires) return true;
  const statsOk = (ending.requires.stats ?? []).every((req) => {
    const key = req.key as StatKey;
    return (world.stats[key] ?? 0) >= req.min;
  });
  const flagsOk = (ending.requires.flags ?? []).every((f) => world.flags.includes(f));
  return statsOk && flagsOk;
}

export function resolveUnlockedEndings(world: SimWorldState, pack: StoryPackRecord): StoryEndingRecord[] {
  const unlocked = pack.endings.filter((e) => isEndingUnlocked(world, e));
  return unlocked.length > 0 ? unlocked : [pack.canonEnding];
}
