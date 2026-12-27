//! TSBE Phase B4 — Deterministic Lockstep Multiplayer Engine.
//!
//! Architecture:
//!   - Strict integer fixed-point simulation (1 unit = 1/1000m, zero float drift across CPUs).
//!   - Bit-packed binary delta snapshots (only dirty entities + dirty fields encoded).
//!   - Client prediction with snapshot ring-buffer rollback & deterministic replay.
//!   - FNV-1a 32-bit integer state checksums for immediate desync detection.
//!   - Server-authoritative lobby & matchmaking with idempotent join/leave.
//!   - Explicit logged transport fallback chain: UDP/QUIC -> TCP -> WebSocket -> Local Co-op.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// 1. Transport Fallback Chain
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TransportKind {
    UdpQuic,
    Tcp,
    WebSocket,
    LocalCoop,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TransportCaps {
    pub udp_quic_available: bool,
    pub tcp_available: bool,
    pub websocket_available: bool,
}

#[derive(Debug, Clone)]
pub struct TransportResolution {
    pub selected: TransportKind,
    pub log: Vec<String>,
}

pub fn resolve_transport_fallback(caps: TransportCaps) -> TransportResolution {
    let mut log = Vec::new();
    if caps.udp_quic_available {
        log.push("Selected UDP/QUIC low-latency transport".into());
        return TransportResolution {
            selected: TransportKind::UdpQuic,
            log,
        };
    }
    log.push("UDP/QUIC unavailable -> trying TCP".into());
    if caps.tcp_available {
        log.push("Selected TCP reliable fallback".into());
        return TransportResolution {
            selected: TransportKind::Tcp,
            log,
        };
    }
    log.push("TCP unavailable -> trying WebSocket".into());
    if caps.websocket_available {
        log.push("Selected WebSocket browser/firewall fallback".into());
        return TransportResolution {
            selected: TransportKind::WebSocket,
            log,
        };
    }
    log.push("WebSocket unavailable -> falling back to Local Co-op".into());
    log.push("Selected Local Co-op deterministic host".into());
    TransportResolution {
        selected: TransportKind::LocalCoop,
        log,
    }
}

// ---------------------------------------------------------------------------
// 2. Deterministic Fixed-Point Simulation & Integer Checksums
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerInput {
    pub tick: u32,
    pub player_id: u16,
    pub move_x_q: i16, // -1000..=1000
    pub move_z_q: i16, // -1000..=1000
    pub action_bits: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetEntity {
    pub id: u16,
    pub x_mm: i32,
    pub z_mm: i32,
    pub hp: u16,
    pub flags: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockstepWorld {
    pub tick: u32,
    pub seed: u64,
    pub entities: BTreeMap<u16, NetEntity>,
}

impl LockstepWorld {
    pub fn new(seed: u64) -> Self {
        Self {
            tick: 0,
            seed,
            entities: BTreeMap::new(),
        }
    }

    pub fn spawn_idempotent(&mut self, entity: NetEntity) {
        self.entities.entry(entity.id).or_insert(entity);
    }

    /// Advances simulation by exactly 1 fixed tick using pure integer arithmetic.
    pub fn step_tick(&mut self, inputs: &[PlayerInput]) {
        self.tick = self.tick.wrapping_add(1);
        let mut sorted = inputs.to_vec();
        sorted.sort_by_key(|i| i.player_id);

        for inp in sorted {
            if let Some(ent) = self.entities.get_mut(&inp.player_id) {
                let dx = (inp.move_x_q.clamp(-1000, 1000) as i32) * 5; // max 5m/s * tick
                let dz = (inp.move_z_q.clamp(-1000, 1000) as i32) * 5;
                ent.x_mm = ent.x_mm.saturating_add(dx).clamp(-1_000_000, 1_000_000);
                ent.z_mm = ent.z_mm.saturating_add(dz).clamp(-1_000_000, 1_000_000);
                ent.flags = inp.action_bits;
            }
        }
    }

    /// Deterministic FNV-1a 32-bit integer checksum for desync detection.
    pub fn checksum_u32(&self) -> u32 {
        let mut h: u32 = 2166136261;
        let mut mix = |bytes: &[u8]| {
            for &b in bytes {
                h ^= b as u32;
                h = h.wrapping_mul(16777619);
            }
        };
        mix(&self.tick.to_le_bytes());
        mix(&self.seed.to_le_bytes());
        for ent in self.entities.values() {
            mix(&ent.id.to_le_bytes());
            mix(&ent.x_mm.to_le_bytes());
            mix(&ent.z_mm.to_le_bytes());
            mix(&ent.hp.to_le_bytes());
            mix(&[ent.flags]);
        }
        h
    }
}

// ---------------------------------------------------------------------------
// 3. Bit-Packed Binary Delta Snapshots
// ---------------------------------------------------------------------------

const FIELD_X: u8 = 1 << 0;
const FIELD_Z: u8 = 1 << 1;
const FIELD_HP: u8 = 1 << 2;
const FIELD_FLAGS: u8 = 1 << 3;

pub fn encode_delta_snapshot(prev: &LockstepWorld, curr: &LockstepWorld) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&curr.tick.to_le_bytes());
    out.extend_from_slice(&curr.checksum_u32().to_le_bytes());

    let mut changed: Vec<(NetEntity, u8)> = Vec::new();
    for (&id, &ent) in &curr.entities {
        let mask = match prev.entities.get(&id) {
            None => FIELD_X | FIELD_Z | FIELD_HP | FIELD_FLAGS,
            Some(old) => {
                let mut m = 0u8;
                if old.x_mm != ent.x_mm { m |= FIELD_X; }
                if old.z_mm != ent.z_mm { m |= FIELD_Z; }
                if old.hp != ent.hp { m |= FIELD_HP; }
                if old.flags != ent.flags { m |= FIELD_FLAGS; }
                m
            }
        };
        if mask != 0 {
            changed.push((ent, mask));
        }
    }

    out.extend_from_slice(&(changed.len() as u16).to_le_bytes());
    for (ent, mask) in changed {
        out.extend_from_slice(&ent.id.to_le_bytes());
        out.push(mask);
        if (mask & FIELD_X) != 0 { out.extend_from_slice(&ent.x_mm.to_le_bytes()); }
        if (mask & FIELD_Z) != 0 { out.extend_from_slice(&ent.z_mm.to_le_bytes()); }
        if (mask & FIELD_HP) != 0 { out.extend_from_slice(&ent.hp.to_le_bytes()); }
        if (mask & FIELD_FLAGS) != 0 { out.push(ent.flags); }
    }
    out
}

pub fn apply_delta_snapshot(world: &mut LockstepWorld, bytes: &[u8]) -> Result<bool, String> {
    if bytes.len() < 10 {
        return Err("Delta snapshot too short".into());
    }
    let target_tick = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    let expected_checksum = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let count = u16::from_le_bytes(bytes[8..10].try_into().unwrap()) as usize;

    let mut pos = 10usize;
    for _ in 0..count {
        if pos + 3 > bytes.len() {
            return Err("Truncated entity header in delta snapshot".into());
        }
        let id = u16::from_le_bytes(bytes[pos..pos + 2].try_into().unwrap());
        let mask = bytes[pos + 2];
        pos += 3;

        let ent = world.entities.entry(id).or_insert(NetEntity {
            id,
            x_mm: 0,
            z_mm: 0,
            hp: 100,
            flags: 0,
        });
        if (mask & FIELD_X) != 0 {
            if pos + 4 > bytes.len() { return Err("Truncated x_mm".into()); }
            ent.x_mm = i32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap());
            pos += 4;
        }
        if (mask & FIELD_Z) != 0 {
            if pos + 4 > bytes.len() { return Err("Truncated z_mm".into()); }
            ent.z_mm = i32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap());
            pos += 4;
        }
        if (mask & FIELD_HP) != 0 {
            if pos + 2 > bytes.len() { return Err("Truncated hp".into()); }
            ent.hp = u16::from_le_bytes(bytes[pos..pos + 2].try_into().unwrap());
            pos += 2;
        }
        if (mask & FIELD_FLAGS) != 0 {
            if pos + 1 > bytes.len() { return Err("Truncated flags".into()); }
            ent.flags = bytes[pos];
            pos += 1;
        }
    }
    world.tick = target_tick;
    Ok(world.checksum_u32() == expected_checksum)
}

// ---------------------------------------------------------------------------
// 4. Client Prediction + Rollback Buffer + Lobby Matchmaking
// ---------------------------------------------------------------------------

pub struct RollbackClient {
    pub world: LockstepWorld,
    history: VecDeque<LockstepWorld>,
    input_log: BTreeMap<u32, Vec<PlayerInput>>,
    pub max_rollback_ticks: usize,
    pub rollback_count: u32,
}

impl RollbackClient {
    pub fn new(initial: LockstepWorld, max_rollback_ticks: usize) -> Self {
        let mut history = VecDeque::new();
        history.push_back(initial.clone());
        Self {
            world: initial,
            history,
            input_log: BTreeMap::new(),
            max_rollback_ticks: max_rollback_ticks.clamp(4, 120),
            rollback_count: 0,
        }
    }

    pub fn predict_tick(&mut self, inputs: Vec<PlayerInput>) {
        let next_tick = self.world.tick + 1;
        self.input_log.insert(next_tick, inputs.clone());
        self.world.step_tick(&inputs);
        self.history.push_back(self.world.clone());
        while self.history.len() > self.max_rollback_ticks {
            self.history.pop_front();
        }
    }

    /// Reconciles late authoritative input at `past_tick`, rolling back and replaying forward.
    pub fn receive_authoritative_input(&mut self, past_tick: u32, auth_inputs: Vec<PlayerInput>) -> bool {
        let current_tick = self.world.tick;
        if past_tick > current_tick {
            return false;
        }
        let Some(base_snapshot) = self
            .history
            .iter()
            .find(|s| s.tick + 1 == past_tick)
            .cloned()
        else {
            return false;
        };

        self.input_log.insert(past_tick, auth_inputs);
        let mut replay = base_snapshot;
        for t in past_tick..=current_tick {
            let frame_inputs = self.input_log.get(&t).cloned().unwrap_or_default();
            replay.step_tick(&frame_inputs);
            if let Some(slot) = self.history.iter_mut().find(|s| s.tick == t) {
                *slot = replay.clone();
            }
        }
        self.world = replay;
        self.rollback_count += 1;
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LobbyRoom {
    pub room_id: String,
    pub seed: u64,
    pub players: BTreeMap<u16, (String, bool)>, // id -> (name, ready)
    pub max_players: usize,
}

impl LobbyRoom {
    pub fn new(room_id: impl Into<String>, seed: u64, max_players: usize) -> Self {
        Self {
            room_id: room_id.into(),
            seed,
            players: BTreeMap::new(),
            max_players: max_players.clamp(2, 16),
        }
    }

    pub fn join_idempotent(&mut self, player_id: u16, name: impl Into<String>) -> Result<(), String> {
        if self.players.contains_key(&player_id) {
            return Ok(());
        }
        if self.players.len() >= self.max_players {
            return Err("Lobby room is full".into());
        }
        self.players.insert(player_id, (name.into(), false));
        Ok(())
    }

    pub fn set_ready(&mut self, player_id: u16, ready: bool) {
        if let Some(p) = self.players.get_mut(&player_id) {
            p.1 = ready;
        }
    }

    pub fn can_start(&self) -> bool {
        self.players.len() >= 2 && self.players.values().all(|(_, ready)| *ready)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_fallback_logs_chain() {
        let r = resolve_transport_fallback(TransportCaps::default());
        assert_eq!(r.selected, TransportKind::LocalCoop);
        assert!(r.log.len() >= 4);
    }

    #[test]
    fn delta_snapshot_and_rollback_match_authoritative_checksum() {
        let mut server = LockstepWorld::new(42);
        server.spawn_idempotent(NetEntity { id: 1, x_mm: 0, z_mm: 0, hp: 100, flags: 0 });
        server.spawn_idempotent(NetEntity { id: 2, x_mm: 5000, z_mm: 0, hp: 100, flags: 0 });

        let mut client = RollbackClient::new(server.clone(), 16);
        let p1_t1 = PlayerInput { tick: 1, player_id: 1, move_x_q: 500, move_z_q: 0, action_bits: 1 };
        let p2_t1 = PlayerInput { tick: 1, player_id: 2, move_x_q: -400, move_z_q: 200, action_bits: 0 };

        // Client predicts tick 1 without p2's late packet
        client.predict_tick(vec![p1_t1]);
        // Server steps tick 1 with both inputs
        let before_server = server.clone();
        server.step_tick(&[p1_t1, p2_t1]);

        assert_ne!(client.world.checksum_u32(), server.checksum_u32());
        assert!(client.receive_authoritative_input(1, vec![p1_t1, p2_t1]));
        assert_eq!(client.world.checksum_u32(), server.checksum_u32());
        assert_eq!(client.rollback_count, 1);

        // Delta snapshot roundtrip matches exact checksum
        let delta = encode_delta_snapshot(&before_server, &server);
        let mut peer = before_server;
        assert!(apply_delta_snapshot(&mut peer, &delta).unwrap());
        assert_eq!(peer.checksum_u32(), server.checksum_u32());
    }
}
