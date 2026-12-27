// TSBE Phase B4 — Deterministic Lockstep Multiplayer Runtime
// Mirrors `_engine/TSBE/core-rust/crates/tsbe-net/src/lib.rs`:
//   - Transport fallback chain: UDP/QUIC -> TCP -> WebSocket -> Local Co-op
//   - Integer fixed-point simulation + FNV-1a 32-bit desync checksums
//   - Bit-packed binary delta snapshots
//   - Client prediction + rollback ring buffer + authoritative reconciliation
//   - Lobby / Matchmaking with idempotent join & ready-check

export type TransportKind = 'UDP_QUIC' | 'TCP' | 'WEBSOCKET' | 'LOCAL_COOP';

export interface TransportCaps {
  udpQuicAvailable: boolean;
  tcpAvailable: boolean;
  websocketAvailable: boolean;
}

export interface TransportResolution {
  selected: TransportKind;
  log: string[];
}

export function resolveTransportFallback(caps: TransportCaps): TransportResolution {
  const log: string[] = [];
  if (caps.udpQuicAvailable) {
    log.push('Selected UDP/QUIC low-latency transport');
    return { selected: 'UDP_QUIC', log };
  }
  log.push('UDP/QUIC unavailable -> trying TCP');
  if (caps.tcpAvailable) {
    log.push('Selected TCP reliable fallback');
    return { selected: 'TCP', log };
  }
  log.push('TCP unavailable -> trying WebSocket');
  if (caps.websocketAvailable) {
    log.push('Selected WebSocket fallback');
    return { selected: 'WEBSOCKET', log };
  }
  log.push('WebSocket unavailable -> falling back to Local Co-op');
  log.push('Selected Local Co-op deterministic host');
  return { selected: 'LOCAL_COOP', log };
}

export interface PlayerInput {
  tick: number;
  playerId: number;
  moveXQ: number; // integer -1000..1000
  moveZQ: number; // integer -1000..1000
  actionBits: number; // 0..255
}

export interface NetEntity {
  id: number;
  xMm: number;
  zMm: number;
  hp: number;
  flags: number;
}

export class LockstepWorld {
  tick = 0;
  readonly seed: number;
  readonly entities = new Map<number, NetEntity>();

  constructor(seed: number) {
    this.seed = seed | 0;
  }

  clone(): LockstepWorld {
    const copy = new LockstepWorld(this.seed);
    copy.tick = this.tick;
    for (const [id, ent] of this.entities.entries()) {
      copy.entities.set(id, { ...ent });
    }
    return copy;
  }

  spawnIdempotent(entity: NetEntity): void {
    if (!this.entities.has(entity.id)) {
      this.entities.set(entity.id, {
        id: entity.id & 0xffff,
        xMm: entity.xMm | 0,
        zMm: entity.zMm | 0,
        hp: Math.max(0, Math.min(65535, entity.hp | 0)),
        flags: entity.flags & 0xff,
      });
    }
  }

  stepTick(inputs: PlayerInput[]): void {
    this.tick = (this.tick + 1) >>> 0;
    const sorted = [...inputs].sort((a, b) => a.playerId - b.playerId);
    for (const inp of sorted) {
      const ent = this.entities.get(inp.playerId);
      if (!ent) continue;
      const dx = Math.max(-1000, Math.min(1000, Math.trunc(inp.moveXQ))) * 5;
      const dz = Math.max(-1000, Math.min(1000, Math.trunc(inp.moveZQ))) * 5;
      ent.xMm = Math.max(-1_000_000, Math.min(1_000_000, (ent.xMm + dx) | 0));
      ent.zMm = Math.max(-1_000_000, Math.min(1_000_000, (ent.zMm + dz) | 0));
      ent.flags = inp.actionBits & 0xff;
    }
  }

  checksumU32(): number {
    let h = 2166136261 >>> 0;
    const mixU8 = (b: number) => {
      h ^= b & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
    };
    const mixU16 = (v: number) => {
      mixU8(v & 0xff);
      mixU8((v >>> 8) & 0xff);
    };
    const mixI32 = (v: number) => {
      mixU8(v & 0xff);
      mixU8((v >>> 8) & 0xff);
      mixU8((v >>> 16) & 0xff);
      mixU8((v >>> 24) & 0xff);
    };

    mixI32(this.tick);
    mixI32(this.seed);
    const ids = [...this.entities.keys()].sort((a, b) => a - b);
    for (const id of ids) {
      const e = this.entities.get(id)!;
      mixU16(e.id);
      mixI32(e.xMm);
      mixI32(e.zMm);
      mixU16(e.hp);
      mixU8(e.flags);
    }
    return h >>> 0;
  }
}

const FIELD_X = 1 << 0;
const FIELD_Z = 1 << 1;
const FIELD_HP = 1 << 2;
const FIELD_FLAGS = 1 << 3;

export function encodeDeltaSnapshot(prev: LockstepWorld, curr: LockstepWorld): Uint8Array {
  const dirty: Array<{ ent: NetEntity; mask: number }> = [];
  const ids = [...curr.entities.keys()].sort((a, b) => a - b);

  for (const id of ids) {
    const ent = curr.entities.get(id)!;
    const old = prev.entities.get(id);
    let mask = 0;
    if (!old) {
      mask = FIELD_X | FIELD_Z | FIELD_HP | FIELD_FLAGS;
    } else {
      if (old.xMm !== ent.xMm) mask |= FIELD_X;
      if (old.zMm !== ent.zMm) mask |= FIELD_Z;
      if (old.hp !== ent.hp) mask |= FIELD_HP;
      if (old.flags !== ent.flags) mask |= FIELD_FLAGS;
    }
    if (mask !== 0) dirty.push({ ent, mask });
  }

  let totalBytes = 10;
  for (const { mask } of dirty) {
    totalBytes += 3;
    if (mask & FIELD_X) totalBytes += 4;
    if (mask & FIELD_Z) totalBytes += 4;
    if (mask & FIELD_HP) totalBytes += 2;
    if (mask & FIELD_FLAGS) totalBytes += 1;
  }

  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, curr.tick, true);
  dv.setUint32(4, curr.checksumU32(), true);
  dv.setUint16(8, dirty.length, true);

  let off = 10;
  for (const { ent, mask } of dirty) {
    dv.setUint16(off, ent.id, true);
    out[off + 2] = mask;
    off += 3;
    if (mask & FIELD_X) { dv.setInt32(off, ent.xMm, true); off += 4; }
    if (mask & FIELD_Z) { dv.setInt32(off, ent.zMm, true); off += 4; }
    if (mask & FIELD_HP) { dv.setUint16(off, ent.hp, true); off += 2; }
    if (mask & FIELD_FLAGS) { out[off] = ent.flags; off += 1; }
  }
  return out;
}

export function applyDeltaSnapshot(
  world: LockstepWorld,
  bytes: Uint8Array
): { ok: boolean; checksumMatched: boolean; error?: string } {
  if (bytes.byteLength < 10) {
    return { ok: false, checksumMatched: false, error: 'Delta snapshot too short' };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const targetTick = dv.getUint32(0, true);
  const expectedChecksum = dv.getUint32(4, true);
  const count = dv.getUint16(8, true);

  let off = 10;
  for (let i = 0; i < count; i++) {
    if (off + 3 > bytes.byteLength) {
      return { ok: false, checksumMatched: false, error: 'Truncated entity header' };
    }
    const id = dv.getUint16(off, true);
    const mask = bytes[off + 2];
    off += 3;

    let ent = world.entities.get(id);
    if (!ent) {
      ent = { id, xMm: 0, zMm: 0, hp: 100, flags: 0 };
      world.entities.set(id, ent);
    }
    if (mask & FIELD_X) {
      if (off + 4 > bytes.byteLength) return { ok: false, checksumMatched: false, error: 'Truncated xMm' };
      ent.xMm = dv.getInt32(off, true);
      off += 4;
    }
    if (mask & FIELD_Z) {
      if (off + 4 > bytes.byteLength) return { ok: false, checksumMatched: false, error: 'Truncated zMm' };
      ent.zMm = dv.getInt32(off, true);
      off += 4;
    }
    if (mask & FIELD_HP) {
      if (off + 2 > bytes.byteLength) return { ok: false, checksumMatched: false, error: 'Truncated hp' };
      ent.hp = dv.getUint16(off, true);
      off += 2;
    }
    if (mask & FIELD_FLAGS) {
      if (off + 1 > bytes.byteLength) return { ok: false, checksumMatched: false, error: 'Truncated flags' };
      ent.flags = bytes[off];
      off += 1;
    }
  }
  world.tick = targetTick;
  return { ok: true, checksumMatched: world.checksumU32() === expectedChecksum };
}

export class RollbackClient {
  world: LockstepWorld;
  private readonly history: LockstepWorld[] = [];
  private readonly inputLog = new Map<number, PlayerInput[]>();
  readonly maxRollbackTicks: number;
  rollbackCount = 0;

  constructor(initial: LockstepWorld, maxRollbackTicks = 32) {
    this.world = initial.clone();
    this.maxRollbackTicks = Math.max(4, Math.min(120, maxRollbackTicks));
    this.history.push(initial.clone());
  }

  predictTick(inputs: PlayerInput[]): void {
    const nextTick = this.world.tick + 1;
    this.inputLog.set(nextTick, [...inputs]);
    this.world.stepTick(inputs);
    this.history.push(this.world.clone());
    while (this.history.length > this.maxRollbackTicks) {
      this.history.shift();
    }
  }

  receiveAuthoritativeInput(pastTick: number, authInputs: PlayerInput[]): boolean {
    const currentTick = this.world.tick;
    if (pastTick > currentTick) return false;
    const base = this.history.find((s) => s.tick + 1 === pastTick);
    if (!base) return false;

    this.inputLog.set(pastTick, [...authInputs]);
    const replay = base.clone();
    for (let t = pastTick; t <= currentTick; t++) {
      replay.stepTick(this.inputLog.get(t) ?? []);
      const idx = this.history.findIndex((s) => s.tick === t);
      if (idx >= 0) this.history[idx] = replay.clone();
    }
    this.world = replay;
    this.rollbackCount += 1;
    return true;
  }
}

export class LobbyRoom {
  readonly roomId: string;
  readonly seed: number;
  readonly maxPlayers: number;
  readonly players = new Map<number, { name: string; ready: boolean }>();

  constructor(roomId: string, seed: number, maxPlayers = 8) {
    this.roomId = roomId;
    this.seed = seed;
    this.maxPlayers = Math.max(2, Math.min(16, maxPlayers));
  }

  joinIdempotent(playerId: number, name: string): boolean {
    if (this.players.has(playerId)) return true;
    if (this.players.size >= this.maxPlayers) return false;
    this.players.set(playerId, { name, ready: false });
    return true;
  }

  setReady(playerId: number, ready: boolean): void {
    const p = this.players.get(playerId);
    if (p) p.ready = ready;
  }

  canStart(): boolean {
    if (this.players.size < 2) return false;
    for (const p of this.players.values()) {
      if (!p.ready) return false;
    }
    return true;
  }
}
