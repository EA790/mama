/**
 * TSBE Phase A4 — Stories of Empires Engine Bridge.
 *
 * Thin browser/Capacitor runtime mirroring Rust `tsbe-sim` & `tsbe-content`:
 *   - Loads all 94 real historical events (32 Alexander, 33 Napoleon, 29 Muhammad Ali)
 *     and all 56 authored stats-gated + canon endings.
 *   - Runs campaign progression, stat gating, DBH fan tree geometry (zero collisions),
 *     checksummed save slots (Autosave 0 + Manual 1..3), and seeded 9×9 Hex War.
 *   - Zero color/palette tokens live here; Gold Palette Isolation is enforced in UI.
 */

import alexanderJson from '../../data/stories/alexander.json';
import muhammadAliJson from '../../data/stories/muhammad_ali.json';
import napoleonJson from '../../data/stories/napoleon.json';
import type {
  StatKey,
  StoryEndingRecord,
  StoryEventOption,
  StoryEventRecord,
  StoryPackRecord,
} from '../studio/contentValidator';
import {
  HEX_GRID_SIZE,
  computeHexWarHash,
  createHexWar,
  nextDeterministicU32,
  runSeededHexWar,
  type HexWarState,
} from '../studio/simRuntime';

export type CharacterId = 'alexander' | 'napoleon' | 'muhammad_ali';

export interface StoryEventFull extends StoryEventRecord {
  choice?: string;
  people?: string[];
  war?: string | null;
  source?: string;
  options: StoryEventOption[];
}

export interface StoryPackFull extends Omit<StoryPackRecord, 'span'> {
  character: CharacterId;
  span?: { from: number; to: number };
  note?: string;
  events: StoryEventFull[];
}

export interface CampaignResources {
  influence: number;
  coin: number;
  manpower: number;
  food: number;
}

export interface CampaignStats {
  smart: number;
  looks: number;
  happiness: number;
  sadness: number;
  fitness: number;
}

export interface StoryProfile {
  character: CharacterId;
  displayName: string;
  codename: string;
  eraLabel: string;
  stats: CampaignStats;
  talent: string;
  traits: string[];
  epithet: string;
}

export interface CampaignChoiceRecord {
  eventId: string;
  optionId: 'canon' | 'diverge';
  label: string;
  outcome: string;
  deltas: Partial<CampaignResources>;
  statDeltas: Partial<CampaignStats>;
}

export interface BattleRecord {
  eventId: string;
  battleName: string;
  seed: number;
  winner: 'player' | 'enemy';
  ticks: number;
  hashHex: string;
}

export interface CampaignRun {
  storyId: CharacterId;
  index: number;
  resources: CampaignResources;
  stats: CampaignStats;
  endingId: string | null;
  choices: CampaignChoiceRecord[];
  flags: string[];
  battles: Record<string, BattleRecord>;
}

export const STAT_KEYS: readonly StatKey[] = ['smart', 'looks', 'happiness', 'sadness', 'fitness'];

export const STAT_LABELS: Record<StatKey, string> = {
  smart: 'Smart',
  looks: 'Looks',
  happiness: 'Happiness',
  sadness: 'Sadness',
  fitness: 'Fitness',
};

export const SEASON_NAMES = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;

export const CAMPAIGN_START_RESOURCES: Readonly<CampaignResources> = {
  influence: 10,
  coin: 20,
  manpower: 10,
  food: 20,
};

export const STORY_PROFILES: Readonly<Record<CharacterId, StoryProfile>> = {
  alexander: {
    character: 'alexander',
    displayName: 'Alexander the Great',
    codename: 'ATG',
    eraLabel: '356 BC – 323 BC',
    stats: { smart: 78, looks: 84, happiness: 62, sadness: 20, fitness: 92 },
    talent: 'Born Leader',
    traits: ['Brave', 'Ambitious', 'Reckless'],
    epithet: 'Tutored by Aristotle, crowned at twenty, dead at thirty-two.',
  },
  napoleon: {
    character: 'napoleon',
    displayName: 'Napoleon Bonaparte',
    codename: 'NAP',
    eraLabel: '1769 – 1821',
    stats: { smart: 94, looks: 48, happiness: 48, sadness: 32, fitness: 70 },
    talent: 'Tactical Genius',
    traits: ['Ambitious', 'Proud', 'Disciplined'],
    epithet: 'An artillery officer who made himself emperor of Europe.',
  },
  muhammad_ali: {
    character: 'muhammad_ali',
    displayName: 'Muhammad Ali Pasha',
    codename: 'MAH',
    eraLabel: '1769 – 1849',
    stats: { smart: 82, looks: 56, happiness: 44, sadness: 38, fitness: 74 },
    talent: 'Master Merchant',
    traits: ['Ruthless', 'Patient', 'Pragmatic'],
    epithet: 'A tobacco trader from Kavala who founded a dynasty in Egypt.',
  },
};

export const STORIES_CATALOG: Readonly<Record<CharacterId, StoryPackFull>> = {
  alexander: alexanderJson as unknown as StoryPackFull,
  napoleon: napoleonJson as unknown as StoryPackFull,
  muhammad_ali: muhammadAliJson as unknown as StoryPackFull,
};

export const CHARACTER_ORDER: readonly CharacterId[] = ['alexander', 'napoleon', 'muhammad_ali'];

export function formatHistoricalYear(year: number): string {
  return year < 0 ? `${Math.abs(year)} BC` : `${year} AD`;
}

export function formatHistoricalDate(year: number, season: number): string {
  const s = SEASON_NAMES[Math.max(0, Math.min(3, season))] ?? 'Spring';
  return `${s} · ${formatHistoricalYear(year)}`;
}

/* -------------------------------------------------------------------------- */
/*  Campaign State Machine (mirrors tsbe-sim)                                 */
/* -------------------------------------------------------------------------- */

function clampStat(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

export function startCampaignRun(character: CharacterId): CampaignRun {
  const profile = STORY_PROFILES[character];
  return {
    storyId: character,
    index: 0,
    resources: { ...CAMPAIGN_START_RESOURCES },
    stats: { ...profile.stats },
    endingId: null,
    choices: [],
    flags: [],
    battles: {},
  };
}

export function isCampaignComplete(story: StoryPackFull, run: CampaignRun): boolean {
  return run.endingId !== null || run.index >= story.events.length;
}

export function currentCampaignEvent(story: StoryPackFull, run: CampaignRun): StoryEventFull | null {
  if (isCampaignComplete(story, run)) return null;
  return story.events[run.index] ?? null;
}

export function findEndingById(story: StoryPackFull, id: string | null): StoryEndingRecord | null {
  if (!id) return null;
  if (story.canonEnding.id === id) return story.canonEnding;
  return story.endings.find((e) => e.id === id) ?? null;
}

export function endingRequirementMet(ending: StoryEndingRecord, run: CampaignRun): boolean {
  const reqs = ending.requires;
  if (!reqs) return true;
  const statsOk = (reqs.stats ?? []).every((w) => {
    const key = w.key as StatKey;
    return (run.stats[key] ?? 0) >= w.min;
  });
  const flagsOk = (reqs.flags ?? []).every((f) => run.flags.includes(f));
  return statsOk && flagsOk;
}

export function endingRequirementLabel(ending: StoryEndingRecord): string | null {
  const stats = ending.requires?.stats;
  if (!stats?.length) return null;
  return stats.map((w) => `${STAT_LABELS[w.key as StatKey] ?? w.key} ${w.min}+`).join(' · ');
}

export function chooseCampaignOption(
  story: StoryPackFull,
  run: CampaignRun,
  optionId: 'canon' | 'diverge',
): CampaignRun {
  const event = currentCampaignEvent(story, run);
  if (!event) return run;
  const option = event.options.find((o) => o.id === optionId);
  if (!option) return run;

  const endingTargetId = option.ending ?? null;
  if (endingTargetId) {
    const targetEnding = findEndingById(story, endingTargetId);
    if (targetEnding && !endingRequirementMet(targetEnding, run)) {
      return run;
    }
  }

  const resources: CampaignResources = { ...run.resources };
  const deltas: Partial<CampaignResources> = {};
  const flags = [...run.flags];
  for (const eff of option.effects ?? []) {
    const r = eff.resource as keyof CampaignResources;
    if (r in resources && typeof eff.amount === 'number') {
      resources[r] = Math.max(0, resources[r] + eff.amount);
      deltas[r] = (deltas[r] ?? 0) + eff.amount;
    }
  }

  const stats: CampaignStats = { ...run.stats };
  const statDeltas: Partial<CampaignStats> = {};
  if (option.stats) {
    for (const k of STAT_KEYS) {
      const d = option.stats[k] ?? 0;
      if (d !== 0) {
        stats[k] = clampStat(stats[k] + d);
        statDeltas[k] = d;
      }
    }
  }

  const flagTag = `${event.id}:${optionId}`;
  if (!flags.includes(flagTag)) flags.push(flagTag);

  return {
    ...run,
    index: endingTargetId ? story.events.length : run.index + 1,
    endingId: endingTargetId,
    resources,
    stats,
    flags,
    choices: [
      ...run.choices,
      {
        eventId: event.id,
        optionId,
        label: option.label,
        outcome: option.outcome ?? 'The record holds.',
        deltas,
        statDeltas,
      },
    ],
  };
}

export function activeEndingForRun(story: StoryPackFull, run: CampaignRun): StoryEndingRecord | null {
  if (!isCampaignComplete(story, run)) return null;
  return findEndingById(story, run.endingId) ?? story.canonEnding;
}

/* -------------------------------------------------------------------------- */
/*  DBH Fan Tree Geometry (mirrors tsbe-sim::layout_story_tree)               */
/* -------------------------------------------------------------------------- */

export const TREE_BOX = { w: 360, h: 140 } as const;
export const TREE_ROW = 206;
export const TREE_FAN_NEAR = 470;
export const TREE_FAN_STEP = 78;
export const TREE_FAN_DROP = 40;
export const TREE_FAN_SWEEP = 9;

export type StoryTreeNode =
  | {
      id: string;
      kind: 'event';
      eventId: string;
      depth: number;
      year: number;
      title: string;
      isFateNode: boolean;
      hasWar: boolean;
      reached: boolean;
      current: boolean;
      taken: 'canon' | 'diverge' | null;
      branchEndingId: string | null;
    }
  | {
      id: string;
      kind: 'ending';
      endingId: string;
      eventId: string;
      endingType: string;
      title: string;
      depth: number;
      reached: boolean;
      canon: boolean;
      requirementLabel: string | null;
    };

export interface StoryTreeEdge {
  from: string;
  to: string;
  kind: 'canon' | 'diverge';
  reached: boolean;
}

export interface StoryTree {
  nodes: StoryTreeNode[];
  edges: StoryTreeEdge[];
  frontier: number;
}

export interface TreePoint {
  x: number;
  y: number;
}

export interface TreeBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TreeGeometry {
  positions: Map<string, TreePoint>;
  bounds: TreeBounds;
  quillX: number;
  tailY: number;
  wingCounts: { left: number; right: number };
}

export function buildStoryTree(
  story: StoryPackFull,
  run: CampaignRun,
  discoveredEndings: ReadonlySet<string> = new Set(),
): StoryTree {
  const nodes: StoryTreeNode[] = [];
  const edges: StoryTreeEdge[] = [];
  const reachedCount = run.choices.length;
  const complete = isCampaignComplete(story, run);
  const canonReached = complete && run.endingId === null;
  const fateSet = new Set(story.fateNodes ?? []);

  const eventNodeId = (id: string) => `event:${id}`;
  const endingNodeId = (id: string) => `ending:${id}`;

  story.events.forEach((ev, i) => {
    const taken = run.choices[i]?.optionId ?? null;
    const diverge = ev.options.find((o) => o.id === 'diverge');
    nodes.push({
      id: eventNodeId(ev.id),
      kind: 'event',
      eventId: ev.id,
      depth: i,
      year: ev.year,
      title: ev.title,
      isFateNode: fateSet.has(ev.id),
      hasWar: Boolean(ev.war),
      reached: i < reachedCount || (!complete && i === run.index),
      current: !complete && i === run.index,
      taken,
      branchEndingId: diverge?.ending ?? null,
    });
  });

  const allEndings = [...story.endings, story.canonEnding];
  for (const end of allEndings) {
    const isCanon = end.type === 'canon';
    const reached =
      (isCanon ? canonReached : run.endingId === end.id) || discoveredEndings.has(end.id);
    const evIdx = story.events.findIndex((e) => e.id === end.eventId);
    nodes.push({
      id: endingNodeId(end.id),
      kind: 'ending',
      endingId: end.id,
      eventId: end.eventId,
      endingType: end.type,
      title: end.title,
      depth: evIdx >= 0 ? evIdx : story.events.length,
      reached,
      canon: isCanon,
      requirementLabel: endingRequirementLabel(end),
    });
  }

  story.events.forEach((ev, i) => {
    const taken = run.choices[i]?.optionId ?? null;
    const next = story.events[i + 1];
    if (next) {
      edges.push({
        from: eventNodeId(ev.id),
        to: eventNodeId(next.id),
        kind: 'canon',
        reached: taken === 'canon',
      });
    } else {
      edges.push({
        from: eventNodeId(ev.id),
        to: endingNodeId(story.canonEnding.id),
        kind: 'canon',
        reached: taken === 'canon',
      });
    }

    const diverge = ev.options.find((o) => o.id === 'diverge');
    if (diverge?.ending) {
      edges.push({
        from: eventNodeId(ev.id),
        to: endingNodeId(diverge.ending),
        kind: 'diverge',
        reached: taken === 'diverge',
      });
    } else if (next) {
      edges.push({
        from: eventNodeId(ev.id),
        to: eventNodeId(next.id),
        kind: 'diverge',
        reached: taken === 'diverge',
      });
    } else {
      edges.push({
        from: eventNodeId(ev.id),
        to: endingNodeId(story.canonEnding.id),
        kind: 'diverge',
        reached: taken === 'diverge',
      });
    }
  });

  return { nodes, edges, frontier: reachedCount };
}

export function boxAt(point: TreePoint): TreeBounds {
  return {
    minX: point.x - TREE_BOX.w / 2,
    maxX: point.x + TREE_BOX.w / 2,
    minY: point.y - TREE_BOX.h / 2,
    maxY: point.y + TREE_BOX.h / 2,
  };
}

export function boxesOverlap(a: TreeBounds, b: TreeBounds, gap = 0): boolean {
  return !(
    a.maxX + gap <= b.minX ||
    b.maxX + gap <= a.minX ||
    a.maxY + gap <= b.minY ||
    b.maxY + gap <= a.minY
  );
}

export function layoutStoryTree(tree: StoryTree): TreeGeometry {
  const positions = new Map<string, TreePoint>();
  const events = tree.nodes
    .filter((n): n is Extract<StoryTreeNode, { kind: 'event' }> => n.kind === 'event')
    .sort((a, b) => a.depth - b.depth);

  const spineY = new Map<string, number>();
  events.forEach((node, i) => {
    const y = i * TREE_ROW;
    spineY.set(node.eventId, y);
    positions.set(node.id, { x: 0, y });
  });

  const branches = tree.nodes
    .filter((n): n is Extract<StoryTreeNode, { kind: 'ending' }> => n.kind === 'ending' && !n.canon)
    .sort((a, b) => a.depth - b.depth);

  let left = 0;
  let right = 0;
  branches.forEach((node, i) => {
    const baseY = spineY.get(node.eventId) ?? node.depth * TREE_ROW;
    const goLeft = i % 2 === 0;
    const wingIdx = goLeft ? left++ : right++;
    const sign = goLeft ? -1 : 1;
    positions.set(node.id, {
      x: sign * (TREE_FAN_NEAR + wingIdx * TREE_FAN_STEP),
      y: baseY + TREE_FAN_DROP + wingIdx * TREE_FAN_SWEEP,
    });
  });

  const canon = tree.nodes.find((n) => n.kind === 'ending' && n.canon);
  const tailY = Math.max(TREE_ROW, events.length * TREE_ROW);
  if (canon) {
    positions.set(canon.id, { x: 0, y: tailY });
  }

  const bounds: TreeBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  let first = true;
  for (const pt of positions.values()) {
    const b = boxAt(pt);
    if (first) {
      bounds.minX = b.minX;
      bounds.maxX = b.maxX;
      bounds.minY = b.minY;
      bounds.maxY = b.maxY;
      first = false;
    } else {
      bounds.minX = Math.min(bounds.minX, b.minX);
      bounds.maxX = Math.max(bounds.maxX, b.maxX);
      bounds.minY = Math.min(bounds.minY, b.minY);
      bounds.maxY = Math.max(bounds.maxY, b.maxY);
    }
  }

  return {
    positions,
    bounds,
    quillX: 0,
    tailY: canon ? tailY : Math.max(0, (events.length - 1) * TREE_ROW),
    wingCounts: { left, right },
  };
}

export function layoutCollisions(geometry: TreeGeometry, gap = 8): Array<[string, string]> {
  const entries = [...geometry.positions.entries()];
  const out: Array<[string, string]> = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [idA, a] = entries[i];
      const [idB, b] = entries[j];
      if (boxesOverlap(boxAt(a), boxAt(b), gap)) {
        out.push([idA, idB]);
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*  9×9 Seeded Hex War Integration (mirrors tsbe-sim::HexWarState)            */
/* -------------------------------------------------------------------------- */

export function seedFromEventId(eventId: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < eventId.length; i++) {
    h ^= eventId.charCodeAt(i) & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export interface InteractiveHexWarSession {
  eventId: string;
  battleName: string;
  state: HexWarState;
  rngState: number;
}

export function createEventHexWarSession(eventId: string, battleName: string): InteractiveHexWarSession {
  const seed = seedFromEventId(eventId);
  return {
    eventId,
    battleName,
    state: createHexWar(seed),
    rngState: (seed ^ 0x9e3779b9) >>> 0,
  };
}

export function stepHexWarSession(session: InteractiveHexWarSession): InteractiveHexWarSession {
  if (session.state.winner !== null) return session;
  const terrain = session.state.terrain;
  const units = session.state.units.map((u) => ({ ...u }));
  const snap = session.state.units.map((u) => ({ ...u }));
  let rng = session.rngState;
  const tick = session.state.tick + 1;

  for (let i = 0; i < units.length; i++) {
    if (units[i].strength <= 0) continue;
    const u = units[i];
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
      const tKind = terrain[target.r * HEX_GRID_SIZE + target.q];
      const defBonus = tKind === 'forest' ? 15 : tKind === 'hill' ? 25 : tKind === 'river' ? -10 : 0;
      const r = nextDeterministicU32(rng);
      rng = r.nextState;
      const variance = (r.value % 8) - 3;
      const moraleFactor = Math.max(20, u.morale) / 100;
      const dmg = Math.max(4, Math.floor((u.attack + variance) * moraleFactor - defBonus / 5));
      units[targetIdx].strength = Math.max(0, units[targetIdx].strength - dmg);
      units[targetIdx].morale = Math.max(10, units[targetIdx].morale - Math.floor(dmg / 3));
    } else {
      if (u.q < target.q) u.q = Math.min(HEX_GRID_SIZE - 1, u.q + 1);
      else if (u.q > target.q) u.q = Math.max(0, u.q - 1);
      if (u.r < target.r) u.r = Math.min(HEX_GRID_SIZE - 1, u.r + 1);
      else if (u.r > target.r) u.r = Math.max(0, u.r - 1);
    }
  }

  let winner: 'player' | 'enemy' | null = null;
  const pAlive = units.some((u) => u.side === 'player' && u.strength > 0);
  const eAlive = units.some((u) => u.side === 'enemy' && u.strength > 0);
  if (pAlive && !eAlive) winner = 'player';
  else if (!pAlive && eAlive) winner = 'enemy';
  else if (tick >= 64) {
    const pSum = units.filter((u) => u.side === 'player').reduce((a, u) => a + u.strength, 0);
    const eSum = units.filter((u) => u.side === 'enemy').reduce((a, u) => a + u.strength, 0);
    winner = pSum >= eSum ? 'player' : 'enemy';
  }

  return {
    ...session,
    rngState: rng,
    state: {
      ...session.state,
      tick,
      units,
      winner,
      hashHex: computeHexWarHash(tick, units),
    },
  };
}

export function resolveEventHexWar(eventId: string, battleName: string): BattleRecord {
  const seed = seedFromEventId(eventId);
  const res = runSeededHexWar(seed);
  return {
    eventId,
    battleName,
    seed,
    winner: res.winner ?? 'player',
    ticks: res.tick,
    hashHex: res.hashHex,
  };
}

/* -------------------------------------------------------------------------- */
/*  Checksummed Save Slots (mirrors tsbe-sim::SaveSlotEnvelope)               */
/* -------------------------------------------------------------------------- */

export const STORY_SAVE_VERSION = 1;
export const STORY_SLOT_COUNT = 3; // Slot 0 = Autosave, Slots 1..3 = Manual
const STORAGE_PREFIX = 'tsbe.stories.slot.';

export interface StorySaveSnapshot {
  runs: Partial<Record<CharacterId, CampaignRun>>;
  discoveredEndings: string[];
  activeCharacter: CharacterId;
}

export interface StorySaveEnvelope {
  version: number;
  slot: number;
  savedAt: string;
  checksum: string;
  snapshot: StorySaveSnapshot;
}

export interface StorySlotSummary {
  slot: number;
  label: string;
  filled: boolean;
  savedAt: string | null;
  activeCharacter: CharacterId | null;
  chapter: number;
  totalEvents: number;
  discoveredEndings: number;
}

export interface KeyValueBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function fnv1aStringHex(input: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i) & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `0x${h.toString(16).padStart(8, '0')}`;
}

function defaultStorage(): KeyValueBackend {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

export function slotStorageKey(slot: number): string {
  const safe = Math.max(0, Math.min(STORY_SLOT_COUNT, Math.round(slot)));
  return safe === 0 ? `${STORAGE_PREFIX}auto` : `${STORAGE_PREFIX}${safe}`;
}

export function saveStorySlot(
  slot: number,
  snapshot: StorySaveSnapshot,
  backend: KeyValueBackend = defaultStorage(),
): StorySaveEnvelope {
  const serialized = JSON.stringify(snapshot);
  const env: StorySaveEnvelope = {
    version: STORY_SAVE_VERSION,
    slot,
    savedAt: new Date().toISOString(),
    checksum: fnv1aStringHex(serialized),
    snapshot,
  };
  backend.setItem(slotStorageKey(slot), JSON.stringify(env));
  return env;
}

export function loadStorySlot(
  slot: number,
  backend: KeyValueBackend = defaultStorage(),
): StorySaveSnapshot | null {
  const raw = backend.getItem(slotStorageKey(slot));
  if (!raw) return null;
  try {
    const env = JSON.parse(raw) as Partial<StorySaveEnvelope>;
    if (env.version !== STORY_SAVE_VERSION || !env.snapshot || typeof env.checksum !== 'string') {
      return null;
    }
    const expected = fnv1aStringHex(JSON.stringify(env.snapshot));
    if (expected !== env.checksum) {
      return null;
    }
    return env.snapshot;
  } catch {
    return null;
  }
}

export function clearStorySlot(slot: number, backend: KeyValueBackend = defaultStorage()): void {
  backend.removeItem(slotStorageKey(slot));
}

export function listStorySlots(backend: KeyValueBackend = defaultStorage()): StorySlotSummary[] {
  const out: StorySlotSummary[] = [];
  for (let slot = 0; slot <= STORY_SLOT_COUNT; slot++) {
    const label = slot === 0 ? 'Autosave' : `Slot ${slot}`;
    const raw = backend.getItem(slotStorageKey(slot));
    if (!raw) {
      out.push({
        slot,
        label,
        filled: false,
        savedAt: null,
        activeCharacter: null,
        chapter: 0,
        totalEvents: 0,
        discoveredEndings: 0,
      });
      continue;
    }
    try {
      const env = JSON.parse(raw) as Partial<StorySaveEnvelope>;
      if (
        env.version !== STORY_SAVE_VERSION ||
        !env.snapshot ||
        fnv1aStringHex(JSON.stringify(env.snapshot)) !== env.checksum
      ) {
        out.push({
          slot,
          label,
          filled: false,
          savedAt: null,
          activeCharacter: null,
          chapter: 0,
          totalEvents: 0,
          discoveredEndings: 0,
        });
        continue;
      }
      const ch = env.snapshot.activeCharacter;
      const activeRun = env.snapshot.runs[ch];
      const story = STORIES_CATALOG[ch];
      out.push({
        slot,
        label,
        filled: true,
        savedAt: env.savedAt ?? null,
        activeCharacter: ch,
        chapter: activeRun ? Math.min(activeRun.index + 1, story.events.length) : 1,
        totalEvents: story.events.length,
        discoveredEndings: env.snapshot.discoveredEndings?.length ?? 0,
      });
    } catch {
      out.push({
        slot,
        label,
        filled: false,
        savedAt: null,
        activeCharacter: null,
        chapter: 0,
        totalEvents: 0,
        discoveredEndings: 0,
      });
    }
  }
  return out;
}
