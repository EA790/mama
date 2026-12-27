// TSBE Phase B2 — Runtime Advanced AI & Recast-Style Voxel Navmesh Engine
// Mirrors `_engine/TSBE/core-rust/crates/tsbe-ai/src/lib.rs` with 1:1 algorithms
// and explicit fallback chains for Studio simulation & verification:
//   - Behavior Trees (Selector/Sequence/Parallel/Inverter/Condition/Action) -> Simple FSM fallback
//   - Utility AI (Linear/Quadratic/Logistic/InverseLinear curves) -> Behavior Tree fallback
//   - GOAP A* Planner -> Utility AI fallback
//   - Recast Voxel Navmesh Baking + Dynamic Obstacle Carving + RVO/ORCA Crowd -> Grid A* fallback
//   - Full APC (Sight/Sound/Touch/Smell/Memory) -> Simplified proximity fallback

export type BtStatus = 'success' | 'failure' | 'running';

export interface Blackboard {
  floats: Record<string, number>;
  bools: Record<string, boolean>;
  log: string[];
}

export type BtNode =
  | { type: 'sequence'; children: BtNode[] }
  | { type: 'selector'; children: BtNode[] }
  | { type: 'parallel'; children: BtNode[]; successThreshold: number }
  | { type: 'inverter'; child: BtNode }
  | { type: 'condition'; key: string; expected: boolean }
  | { type: 'action'; name: string; setBool?: [string, boolean] };

export type SimpleFsmState = 'Idle' | 'Patrol' | 'Engage' | 'Retreat';

export class BehaviorTreeRunner {
  maxDepth = 16;
  fallbackToFsm = false;
  activeMode: 'BT' | 'SIMPLE_FSM_FALLBACK' = 'BT';
  fsmState: SimpleFsmState = 'Idle';

  tick(root: BtNode, bb: Blackboard): BtStatus {
    if (this.fallbackToFsm) return this.tickFsmFallback(bb);
    this.activeMode = 'BT';
    const result = this.evalNode(root, bb, 0);
    return result === null ? this.tickFsmFallback(bb) : result;
  }

  private evalNode(node: BtNode, bb: Blackboard, depth: number): BtStatus | null {
    if (depth > this.maxDepth) return null;
    switch (node.type) {
      case 'sequence': {
        for (const c of node.children) {
          const st = this.evalNode(c, bb, depth + 1);
          if (st === null) return null;
          if (st !== 'success') return st;
        }
        return 'success';
      }
      case 'selector': {
        for (const c of node.children) {
          const st = this.evalNode(c, bb, depth + 1);
          if (st === null) return null;
          if (st !== 'failure') return st;
        }
        return 'failure';
      }
      case 'parallel': {
        let ok = 0;
        for (const c of node.children) {
          const st = this.evalNode(c, bb, depth + 1);
          if (st === null) return null;
          if (st === 'success') ok += 1;
        }
        return ok >= node.successThreshold ? 'success' : 'failure';
      }
      case 'inverter': {
        const st = this.evalNode(node.child, bb, depth + 1);
        if (st === null) return null;
        if (st === 'success') return 'failure';
        if (st === 'failure') return 'success';
        return 'running';
      }
      case 'condition':
        return (bb.bools[node.key] ?? false) === node.expected ? 'success' : 'failure';
      case 'action':
        bb.log.push(node.name);
        if (node.setBool) bb.bools[node.setBool[0]] = node.setBool[1];
        return 'success';
    }
  }

  tickFsmFallback(bb: Blackboard): BtStatus {
    this.activeMode = 'SIMPLE_FSM_FALLBACK';
    const hp = bb.floats.health ?? 1;
    const threat = bb.bools.enemy_visible ?? false;
    this.fsmState = hp < 0.25 ? 'Retreat' : threat ? 'Engage' : 'Patrol';
    bb.log.push(`FSM:${this.fsmState}`);
    return 'success';
  }
}

export type ResponseCurve =
  | { kind: 'linear' }
  | { kind: 'quadratic' }
  | { kind: 'logistic'; k: number; midpoint: number }
  | { kind: 'inverse_linear' };

export function evaluateCurve(curve: ResponseCurve, x: number): number {
  const cx = Math.max(0, Math.min(1, x));
  switch (curve.kind) {
    case 'linear':
      return cx;
    case 'quadratic':
      return cx * cx;
    case 'logistic':
      return Math.max(0, Math.min(1, 1 / (1 + Math.exp(-curve.k * (cx - curve.midpoint)))));
    case 'inverse_linear':
      return 1 - cx;
  }
}

export interface UtilityConsideration {
  blackboardKey: string;
  curve: ResponseCurve;
  weight: number;
}

export interface UtilityAction {
  name: string;
  considerations: UtilityConsideration[];
}

export interface UtilityDecision {
  action: string;
  score: number;
  usedBtFallback: boolean;
}

export function evaluateUtilityAi(
  actions: UtilityAction[],
  bb: Blackboard,
  btFallback?: BtNode
): UtilityDecision {
  let bestAction = '';
  let bestScore = 0;

  for (const act of actions) {
    if (act.considerations.length === 0) continue;
    let sum = 0;
    let totalW = 0;
    for (const c of act.considerations) {
      const w = Math.max(0, c.weight);
      sum += evaluateCurve(c.curve, bb.floats[c.blackboardKey] ?? 0) * w;
      totalW += w;
    }
    const score = totalW > 1e-6 ? sum / totalW : 0;
    if (score > bestScore) {
      bestScore = score;
      bestAction = act.name;
    }
  }

  if (bestAction && bestScore > 0.05) {
    bb.log.push(`UTILITY:${bestAction}`);
    return { action: bestAction, score: bestScore, usedBtFallback: false };
  }

  if (btFallback) {
    const runner = new BehaviorTreeRunner();
    runner.tick(btFallback, bb);
  }
  return { action: 'BT_FALLBACK', score: 0, usedBtFallback: true };
}

export interface GoapAction {
  name: string;
  cost: number;
  preconditions: Array<[string, boolean]>;
  effects: Array<[string, boolean]>;
}

export interface GoapPlanResult {
  steps: string[];
  totalCost: number;
  activeMode: 'GOAP' | 'UTILITY_FALLBACK';
}

function satisfies(state: Record<string, boolean>, reqs: Array<[string, boolean]>): boolean {
  return reqs.every(([k, v]) => (state[k] ?? false) === v);
}

function stateSig(state: Record<string, boolean>): string {
  return Object.keys(state)
    .sort()
    .map((k) => `${k}=${state[k] ? 1 : 0}`)
    .join(';');
}

export function planGoapWithFallback(
  initial: Record<string, boolean>,
  goal: Array<[string, boolean]>,
  actions: GoapAction[],
  maxExpansions: number,
  utilityFallback: UtilityAction[],
  bb: Blackboard
): GoapPlanResult {
  const heuristic = (st: Record<string, boolean>) =>
    goal.reduce((acc, [k, v]) => acc + ((st[k] ?? false) === v ? 0 : 1), 0);

  interface Node {
    f: number;
    g: number;
    state: Record<string, boolean>;
    plan: string[];
  }

  const open: Node[] = [{ f: heuristic(initial), g: 0, state: { ...initial }, plan: [] }];
  const bestG = new Map<string, number>([[stateSig(initial), 0]]);

  let expansions = 0;
  while (open.length > 0 && expansions < maxExpansions) {
    open.sort((a, b) => a.f - b.f || a.g - b.g);
    const cur = open.shift()!;
    expansions += 1;

    if (satisfies(cur.state, goal)) {
      return { steps: cur.plan, totalCost: cur.g, activeMode: 'GOAP' };
    }
    for (const act of actions) {
      if (!satisfies(cur.state, act.preconditions)) continue;
      const nextState = { ...cur.state };
      for (const [k, v] of act.effects) nextState[k] = v;
      const nextG = cur.g + Math.max(1, act.cost);
      const sig = stateSig(nextState);
      const prev = bestG.get(sig);
      if (prev === undefined || nextG < prev) {
        bestG.set(sig, nextG);
        open.push({
          f: nextG + heuristic(nextState),
          g: nextG,
          state: nextState,
          plan: [...cur.plan, act.name],
        });
      }
    }
  }

  const util = evaluateUtilityAi(utilityFallback, bb);
  return { steps: [util.action], totalCost: 0, activeMode: 'UTILITY_FALLBACK' };
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface NavTriangle {
  a: Vec3;
  b: Vec3;
  c: Vec3;
}

export interface DynamicObstacle {
  x: number;
  z: number;
  radius: number;
}

export interface NavmeshConfig {
  cellSize: number;
  maxSlopeDeg: number;
  agentRadius: number;
  gridWidth: number;
  gridDepth: number;
  originX: number;
  originZ: number;
}

export class VoxelNavmesh {
  readonly config: NavmeshConfig;
  readonly walkable: boolean[];
  readonly heights: number[];
  readonly baked: boolean;

  constructor(config: NavmeshConfig, walkable: boolean[], heights: number[], baked: boolean) {
    this.config = config;
    this.walkable = walkable;
    this.heights = heights;
    this.baked = baked;
  }

  static bake(triangles: NavTriangle[], cfg: NavmeshConfig): VoxelNavmesh {
    const w = Math.max(4, Math.min(256, Math.floor(cfg.gridWidth)));
    const d = Math.max(4, Math.min(256, Math.floor(cfg.gridDepth)));
    const cs = Math.max(0.1, cfg.cellSize);
    const minNy = Math.cos((Math.max(1, Math.min(89, cfg.maxSlopeDeg)) * Math.PI) / 180);

    const raw = new Array<boolean>(w * d).fill(false);
    const heights = new Array<number>(w * d).fill(-Infinity);

    for (const t of triangles) {
      const ab = { x: t.b.x - t.a.x, y: t.b.y - t.a.y, z: t.b.z - t.a.z };
      const ac = { x: t.c.x - t.a.x, y: t.c.y - t.a.y, z: t.c.z - t.a.z };
      const nx = ab.y * ac.z - ab.z * ac.y;
      const ny = ab.z * ac.x - ab.x * ac.z;
      const nz = ab.x * ac.y - ab.y * ac.x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-6 || Math.abs(ny) / len < minNy) continue;

      const minX = Math.min(t.a.x, t.b.x, t.c.x);
      const maxX = Math.max(t.a.x, t.b.x, t.c.x);
      const minZ = Math.min(t.a.z, t.b.z, t.c.z);
      const maxZ = Math.max(t.a.z, t.b.z, t.c.z);
      const avgY = (t.a.y + t.b.y + t.c.y) / 3;

      const gx0 = Math.max(0, Math.min(w - 1, Math.floor((minX - cfg.originX) / cs)));
      const gx1 = Math.max(0, Math.min(w - 1, Math.ceil((maxX - cfg.originX) / cs)));
      const gz0 = Math.max(0, Math.min(d - 1, Math.floor((minZ - cfg.originZ) / cs)));
      const gz1 = Math.max(0, Math.min(d - 1, Math.ceil((maxZ - cfg.originZ) / cs)));

      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const idx = gz * w + gx;
          if (avgY > heights[idx]) {
            heights[idx] = avgY;
            raw[idx] = true;
          }
        }
      }
    }

    const erode = Math.floor(cfg.agentRadius / cs);
    const walkable = [...raw];
    if (erode > 0) {
      for (let gz = 0; gz < d; gz++) {
        for (let gx = 0; gx < w; gx++) {
          if (!raw[gz * w + gx]) continue;
          let ok = true;
          for (let dz = -erode; dz <= erode && ok; dz++) {
            for (let dx = -erode; dx <= erode; dx++) {
              const nx = gx + dx;
              const nz = gz + dz;
              if (nx < 0 || nz < 0 || nx >= w || nz >= d || !raw[nz * w + nx]) {
                ok = false;
                break;
              }
            }
          }
          walkable[gz * w + gx] = ok;
        }
      }
    }

    return new VoxelNavmesh(
      { ...cfg, gridWidth: w, gridDepth: d, cellSize: cs },
      walkable,
      heights,
      walkable.some(Boolean)
    );
  }

  carveDynamicObstacles(obstacles: DynamicObstacle[]): void {
    const { gridWidth: w, gridDepth: d, cellSize: cs, originX, originZ, agentRadius } = this.config;
    for (const obs of obstacles) {
      const r = Math.max(0, obs.radius + agentRadius);
      for (let gz = 0; gz < d; gz++) {
        const wz = originZ + (gz + 0.5) * cs;
        for (let gx = 0; gx < w; gx++) {
          const wx = originX + (gx + 0.5) * cs;
          if (Math.hypot(wx - obs.x, wz - obs.z) <= r) {
            this.walkable[gz * w + gx] = false;
          }
        }
      }
    }
  }

  findPathWithFallback(
    start: [number, number],
    goal: [number, number]
  ): { path: Array<[number, number]>; mode: 'RECAST_NAVMESH' | 'ASTAR_GRID_FALLBACK' | 'INVALID_BOUNDS' } {
    const { gridWidth: w, gridDepth: d } = this.config;
    if (start[0] < 0 || start[1] < 0 || start[0] >= w || start[1] >= d ||
        goal[0] < 0 || goal[1] < 0 || goal[0] >= w || goal[1] >= d) {
      return { path: [], mode: 'INVALID_BOUNDS' };
    }
    const mode = this.baked ? 'RECAST_NAVMESH' : 'ASTAR_GRID_FALLBACK';
    const key = (p: [number, number]) => `${p[0]},${p[1]}`;
    const h = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

    const open: Array<{ p: [number, number]; g: number; f: number }> = [
      { p: start, g: 0, f: h(start, goal) },
    ];
    const cameFrom = new Map<string, [number, number]>();
    const gScore = new Map<string, number>([[key(start), 0]]);
    const closed = new Set<string>();
    const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    while (open.length > 0) {
      open.sort((a, b) => a.f - b.f || a.g - b.g);
      const cur = open.shift()!;
      const ck = key(cur.p);
      if (cur.p[0] === goal[0] && cur.p[1] === goal[1]) {
        const path: Array<[number, number]> = [cur.p];
        let k = ck;
        while (cameFrom.has(k)) {
          const prev = cameFrom.get(k)!;
          path.push(prev);
          k = key(prev);
        }
        path.reverse();
        return { path, mode };
      }
      if (closed.has(ck)) continue;
      closed.add(ck);

      for (const [dx, dz] of dirs) {
        const nx = cur.p[0] + dx;
        const nz = cur.p[1] + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= d) continue;
        const np: [number, number] = [nx, nz];
        const isEndpoint = (nx === start[0] && nz === start[1]) || (nx === goal[0] && nz === goal[1]);
        if (this.baked && !this.walkable[nz * w + nx] && !isEndpoint) continue;
        const nk = key(np);
        const ng = cur.g + 1;
        const prev = gScore.get(nk);
        if (prev === undefined || ng < prev) {
          cameFrom.set(nk, cur.p);
          gScore.set(nk, ng);
          open.push({ p: np, g: ng, f: ng + h(np, goal) });
        }
      }
    }
    return { path: [], mode };
  }
}

export interface CrowdAgent {
  id: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  prefVx: number;
  prefVz: number;
  radius: number;
  maxSpeed: number;
}

export function stepRvoOrcaCrowd(agents: CrowdAgent[], dt: number, timeHorizon = 1.5): void {
  const dtClamped = Math.max(0.001, Math.min(0.1, dt));
  const tau = Math.max(0.25, timeHorizon);
  const snap = agents.map((a) => ({ ...a }));

  for (let i = 0; i < agents.length; i++) {
    const a = snap[i];
    let vx = a.prefVx;
    let vz = a.prefVz;

    for (let j = 0; j < snap.length; j++) {
      if (i === j) continue;
      const b = snap[j];
      const relPx = b.x - a.x;
      const relPz = b.z - a.z;
      const distSq = relPx * relPx + relPz * relPz;
      const combinedR = (a.radius + b.radius) * 1.15;
      if (distSq > (combinedR * 6) ** 2) continue;

      const dist = Math.max(1e-4, Math.sqrt(distSq));
      const invTau = 1 / tau;
      const wx = vx - b.vx - relPx * invTau;
      const wz = vz - b.vz - relPz * invTau;
      const wLen = Math.hypot(wx, wz);
      const cutoffR = combinedR * invTau;

      if (wLen < cutoffR || dist < combinedR) {
        const nx = wLen > 1e-4 ? wx / wLen : -relPx / dist;
        const nz = wLen > 1e-4 ? wz / wLen : -relPz / dist;
        const push = Math.max(cutoffR - wLen, (combinedR - dist) / dtClamped) * 0.55;
        vx += nx * push;
        vz += nz * push;
      }
    }

    const speed = Math.hypot(vx, vz);
    if (speed > a.maxSpeed && speed > 1e-5) {
      vx = (vx / speed) * a.maxSpeed;
      vz = (vz / speed) * a.maxSpeed;
    }
    agents[i].vx = vx;
    agents[i].vz = vz;
    agents[i].x += vx * dtClamped;
    agents[i].z += vz * dtClamped;
  }
}

export type SenseKind = 'sight' | 'sound' | 'touch' | 'smell';

export interface PerceptionStimulus {
  targetId: number;
  sense: SenseKind;
  position: Vec3;
  strength: number;
  lineOfSightBlocked?: boolean;
}

export interface PerceptionMemoryEntry {
  targetId: number;
  lastKnownPos: Vec3;
  strongestSense: SenseKind;
  confidence: number;
  ageSeconds: number;
}

export class AiPerceptionSystem {
  sightRange = 24;
  sightHalfFovCos = 0.5;
  soundRange = 18;
  touchRange = 1.8;
  smellRange = 12;
  memoryDecayPerSec = 0.15;
  useSimplifiedFallback = false;
  memory: PerceptionMemoryEntry[] = [];

  get activeMode(): 'FULL_APC' | 'SIMPLIFIED_FALLBACK' {
    return this.useSimplifiedFallback ? 'SIMPLIFIED_FALLBACK' : 'FULL_APC';
  }

  perceive(agentPos: Vec3, agentForward: Vec3, stimuli: PerceptionStimulus[], dtSeconds: number): void {
    const dt = Math.max(0, dtSeconds);
    const fLen = Math.hypot(agentForward.x, agentForward.y, agentForward.z) || 1;
    const fx = agentForward.x / fLen;
    const fy = agentForward.y / fLen;
    const fz = agentForward.z / fLen;

    for (const m of this.memory) {
      m.ageSeconds += dt;
      m.confidence = Math.max(0, m.confidence - this.memoryDecayPerSec * dt);
    }
    this.memory = this.memory.filter((m) => m.confidence > 0.01);

    for (const s of stimuli) {
      const dx = s.position.x - agentPos.x;
      const dy = s.position.y - agentPos.y;
      const dz = s.position.z - agentPos.z;
      const dist = Math.hypot(dx, dy, dz);
      let conf = 0;

      if (this.useSimplifiedFallback) {
        if (dist <= this.sightRange) {
          conf = Math.max(0, Math.min(1, (1 - dist / Math.max(1, this.sightRange)) * s.strength));
        }
      } else if (s.sense === 'sight') {
        if (!s.lineOfSightBlocked && dist <= this.sightRange) {
          const cosAng = dist > 1e-4 ? (dx * fx + dy * fy + dz * fz) / dist : 1;
          if (cosAng >= this.sightHalfFovCos) {
            conf = Math.max(0, Math.min(1, (1 - dist / Math.max(1, this.sightRange)) * s.strength));
          }
        }
      } else if (s.sense === 'sound' && dist <= this.soundRange) {
        conf = Math.max(0, Math.min(1, (1 - dist / Math.max(1, this.soundRange)) * s.strength));
      } else if (s.sense === 'touch' && dist <= this.touchRange) {
        conf = 1;
      } else if (s.sense === 'smell' && dist <= this.smellRange) {
        conf = Math.max(0, Math.min(1, (1 - dist / Math.max(1, this.smellRange)) * s.strength * 0.85));
      }

      if (conf <= 0.01) continue;
      const existing = this.memory.find((m) => m.targetId === s.targetId);
      if (existing) {
        existing.lastKnownPos = s.position;
        if (conf >= existing.confidence) {
          existing.confidence = conf;
          existing.strongestSense = s.sense;
        }
        existing.ageSeconds = 0;
      } else {
        this.memory.push({
          targetId: s.targetId,
          lastKnownPos: s.position,
          strongestSense: s.sense,
          confidence: conf,
          ageSeconds: 0,
        });
      }
    }
  }
}
