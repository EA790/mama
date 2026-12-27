//! `tsbe-sim` — Deterministic Simulation Engine for TSBE.
//!
//! Zero wall-clock or OS randomness: every tick, diplomacy check, narrative
//! decision, and 9x9 Hex War engagement derives purely from an explicit `u64`
//! seed (SplitMix64) and produces a verifiable FNV-1a state hash.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use tsbe_content::{StoryEnding, StoryEvent, StoryPack};

/// Deterministic SplitMix64 PRNG.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SimRng {
    pub state: u64,
}

impl SimRng {
    pub fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn range_i32(&mut self, min: i32, max: i32) -> i32 {
        if max <= min {
            return min;
        }
        let span = (max - min + 1) as u64;
        min + (self.next_u64() % span) as i32
    }
}

/// Deterministic 4-season historical calendar.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Calendar {
    pub year: i32,
    pub season: u8, // 0=Spring, 1=Summer, 2=Autumn, 3=Winter
    pub turn: u32,
}

impl Calendar {
    pub fn advance(&mut self) {
        self.turn += 1;
        if self.season >= 3 {
            self.season = 0;
            self.year += 1;
        } else {
            self.season += 1;
        }
    }
}

/// Character core stats (`0..=100`).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct CharacterStats {
    pub smart: i32,
    pub looks: i32,
    pub happiness: i32,
    pub sadness: i32,
    pub fitness: i32,
}

impl Default for CharacterStats {
    fn default() -> Self {
        Self { smart: 55, looks: 55, happiness: 55, sadness: 15, fitness: 60 }
    }
}

impl CharacterStats {
    pub fn get(&self, key: &str) -> i32 {
        match key {
            "smart" => self.smart,
            "looks" => self.looks,
            "happiness" => self.happiness,
            "sadness" => self.sadness,
            "fitness" => self.fitness,
            _ => 0,
        }
    }

    pub fn apply_delta(&mut self, key: &str, delta: i32) {
        let clamp = |v: i32| v.clamp(0, 100);
        match key {
            "smart" => self.smart = clamp(self.smart + delta),
            "looks" => self.looks = clamp(self.looks + delta),
            "happiness" => self.happiness = clamp(self.happiness + delta),
            "sadness" => self.sadness = clamp(self.sadness + delta),
            "fitness" => self.fitness = clamp(self.fitness + delta),
            _ => {}
        }
    }
}

/// Realm treasury and resources.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Economy {
    pub coin: i64,
    pub influence: i64,
    pub manpower: i64,
    pub food: i64,
    pub tax_rate_bps: u16, // basis points (e.g. 1200 = 12%)
}

impl Default for Economy {
    fn default() -> Self {
        Self { coin: 120, influence: 50, manpower: 8_000, food: 5_000, tax_rate_bps: 1200 }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum DiplomaticStance {
    Allied,
    Neutral,
    Rival,
    AtWar,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiplomacyRelation {
    pub faction: String,
    pub trust: i32, // -100..=100
    pub stance: DiplomaticStance,
}

/// 9x9 Hex War terrain & unit structs.
pub const HEX_GRID_SIZE: usize = 9;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum HexTerrain {
    Plains,
    Forest,
    Hill,
    River,
}

impl HexTerrain {
    pub fn defense_bonus(self) -> i32 {
        match self {
            HexTerrain::Plains => 0,
            HexTerrain::Forest => 15,
            HexTerrain::Hill => 25,
            HexTerrain::River => -10,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum ArmySide {
    Player,
    Enemy,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct HexUnit {
    pub id: u32,
    pub side: ArmySide,
    pub q: usize,
    pub r: usize,
    pub strength: i32,
    pub morale: i32,
    pub attack: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct HexWarState {
    pub seed: u64,
    pub tick: u32,
    pub terrain: Vec<HexTerrain>, // 9*9 = 81 tiles
    pub units: Vec<HexUnit>,
    pub winner: Option<ArmySide>,
}

impl HexWarState {
    /// Generates a deterministic 9x9 battlefield from `seed`.
    pub fn new(seed: u64) -> Self {
        let mut rng = SimRng::new(seed);
        let mut terrain = Vec::with_capacity(HEX_GRID_SIZE * HEX_GRID_SIZE);
        for _ in 0..(HEX_GRID_SIZE * HEX_GRID_SIZE) {
            let roll = rng.range_i32(0, 9);
            terrain.push(match roll {
                0..=4 => HexTerrain::Plains,
                5..=6 => HexTerrain::Forest,
                7..=8 => HexTerrain::Hill,
                _ => HexTerrain::River,
            });
        }

        let units = vec![
            HexUnit { id: 1, side: ArmySide::Player, q: 1, r: 2, strength: 120, morale: 90, attack: 26 },
            HexUnit { id: 2, side: ArmySide::Player, q: 1, r: 4, strength: 140, morale: 95, attack: 30 },
            HexUnit { id: 3, side: ArmySide::Player, q: 1, r: 6, strength: 110, morale: 88, attack: 24 },
            HexUnit { id: 4, side: ArmySide::Enemy, q: 7, r: 2, strength: 115, morale: 85, attack: 25 },
            HexUnit { id: 5, side: ArmySide::Enemy, q: 7, r: 4, strength: 135, morale: 88, attack: 28 },
            HexUnit { id: 6, side: ArmySide::Enemy, q: 7, r: 6, strength: 110, morale: 82, attack: 23 },
        ];

        Self { seed, tick: 0, terrain, units, winner: None }
    }

    pub fn terrain_at(&self, q: usize, r: usize) -> HexTerrain {
        self.terrain[r * HEX_GRID_SIZE + q]
    }

    /// Executes one deterministic tactical tick on the 9x9 hex grid.
    pub fn step(&mut self, rng: &mut SimRng) {
        if self.winner.is_some() {
            return;
        }
        self.tick += 1;

        // Deterministic marching toward opposing center & adjacent engagement
        let snapshot = self.units.clone();
        for i in 0..self.units.len() {
            if self.units[i].strength <= 0 {
                continue;
            }
            let side = self.units[i].side;
            let (uq, ur) = (self.units[i].q, self.units[i].r);

            // Find nearest living enemy
            let target_idx = snapshot
                .iter()
                .enumerate()
                .filter(|(_, o)| o.side != side && o.strength > 0)
                .min_by_key(|(_, o)| uq.abs_diff(o.q) + ur.abs_diff(o.r))
                .map(|(idx, _)| idx);

            if let Some(t_idx) = target_idx {
                let (tq, tr) = (snapshot[t_idx].q, snapshot[t_idx].r);
                let dist = uq.abs_diff(tq) + ur.abs_diff(tr);
                if dist <= 1 {
                    let def_bonus = self.terrain_at(tq, tr).defense_bonus();
                    let variance = rng.range_i32(-3, 4);
                    let morale_factor = (self.units[i].morale.max(20) as f32) / 100.0;
                    let dmg = (((self.units[i].attack + variance) as f32 * morale_factor) as i32
                        - def_bonus / 5)
                        .max(4);
                    self.units[t_idx].strength = (self.units[t_idx].strength - dmg).max(0);
                    self.units[t_idx].morale = (self.units[t_idx].morale - dmg / 3).max(10);
                } else {
                    if uq < tq {
                        self.units[i].q = (uq + 1).min(HEX_GRID_SIZE - 1);
                    } else if uq > tq {
                        self.units[i].q = uq.saturating_sub(1);
                    }
                    if ur < tr {
                        self.units[i].r = (ur + 1).min(HEX_GRID_SIZE - 1);
                    } else if ur > tr {
                        self.units[i].r = ur.saturating_sub(1);
                    }
                }
            }
        }

        let player_alive = self.units.iter().any(|u| u.side == ArmySide::Player && u.strength > 0);
        let enemy_alive = self.units.iter().any(|u| u.side == ArmySide::Enemy && u.strength > 0);
        if player_alive && !enemy_alive {
            self.winner = Some(ArmySide::Player);
        } else if !player_alive && enemy_alive {
            self.winner = Some(ArmySide::Enemy);
        } else if self.tick >= 64 {
            let p_str: i32 = self.units.iter().filter(|u| u.side == ArmySide::Player).map(|u| u.strength).sum();
            let e_str: i32 = self.units.iter().filter(|u| u.side == ArmySide::Enemy).map(|u| u.strength).sum();
            self.winner = Some(if p_str >= e_str { ArmySide::Player } else { ArmySide::Enemy });
        }
    }

    pub fn hash_fnv1a(&self) -> u32 {
        let mut h: u32 = 2_166_136_261;
        let mix = |h: &mut u32, v: i32| {
            for b in v.to_le_bytes() {
                *h ^= u32::from(b);
                *h = h.wrapping_mul(16_777_619);
            }
        };
        mix(&mut h, self.tick as i32);
        for u in &self.units {
            mix(&mut h, u.q as i32);
            mix(&mut h, u.r as i32);
            mix(&mut h, u.strength);
            mix(&mut h, u.morale);
        }
        h
    }
}

/// Complete deterministic campaign simulation state.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SimWorld {
    pub seed: u64,
    pub rng: SimRng,
    pub calendar: Calendar,
    pub character_name: String,
    pub stats: CharacterStats,
    pub economy: Economy,
    pub diplomacy: BTreeMap<String, DiplomacyRelation>,
    pub flags: BTreeSet<String>,
    pub visited_events: Vec<String>,
    pub active_war: Option<HexWarState>,
}

impl SimWorld {
    pub fn new(seed: u64, character_name: &str, start_year: i32) -> Self {
        let mut diplomacy = BTreeMap::new();
        diplomacy.insert(
            "Persia".into(),
            DiplomacyRelation { faction: "Persia".into(), trust: -35, stance: DiplomaticStance::Rival },
        );
        diplomacy.insert(
            "Greece".into(),
            DiplomacyRelation { faction: "Greece".into(), trust: 25, stance: DiplomaticStance::Allied },
        );
        Self {
            seed,
            rng: SimRng::new(seed),
            calendar: Calendar { year: start_year, season: 0, turn: 0 },
            character_name: character_name.to_string(),
            stats: CharacterStats::default(),
            economy: Economy::default(),
            diplomacy,
            flags: BTreeSet::new(),
            visited_events: Vec::new(),
            active_war: None,
        }
    }

    /// Advances one seasonal turn deterministically (economy yield + diplomacy drift + war step).
    pub fn step_season(&mut self) {
        self.calendar.advance();
        let tax_income = (self.economy.manpower / 100) * (self.economy.tax_rate_bps as i64) / 1000;
        let harvest = if self.calendar.season == 2 { 450 } else { 150 };
        self.economy.coin += tax_income.max(10);
        self.economy.food = (self.economy.food + harvest - self.economy.manpower / 40).max(0);
        if self.economy.food == 0 {
            self.stats.apply_delta("happiness", -4);
        }
        if let Some(ref mut war) = self.active_war {
            war.step(&mut self.rng);
        }
    }

    /// Applies a chosen option from a `StoryEvent` to economy, stats, and narrative flags.
    pub fn apply_event_choice(&mut self, event: &StoryEvent, option_id: &str) -> Result<Option<String>, String> {
        let opt = event
            .options
            .iter()
            .find(|o| o.id == option_id)
            .ok_or_else(|| format!("option '{option_id}' not found on event '{}'", event.id))?;

        for eff in &opt.effects {
            if let Some(res) = eff.resource.as_deref() {
                match res {
                    "coin" => self.economy.coin += eff.amount,
                    "influence" => self.economy.influence += eff.amount,
                    "manpower" => self.economy.manpower = (self.economy.manpower + eff.amount).max(0),
                    "food" => self.economy.food = (self.economy.food + eff.amount).max(0),
                    _ => {}
                }
            }
            if let Some(ref flag) = eff.flag {
                self.flags.insert(flag.clone());
            }
        }
        for (k, v) in &opt.stats {
            self.stats.apply_delta(k, *v);
        }
        self.visited_events.push(event.id.clone());
        self.flags.insert(format!("{}:{}", event.id, opt.id));
        Ok(opt.ending.clone())
    }

    /// Checks whether a stats-gated ending's requirements are satisfied by current `stats` & `flags`.
    pub fn is_ending_unlocked(&self, ending: &StoryEnding) -> bool {
        let Some(ref req) = ending.requires else {
            return true;
        };
        let stats_ok = req
            .stats
            .iter()
            .all(|s| self.stats.get(&s.key) >= s.min);
        let flags_ok = req.flags.iter().all(|f| self.flags.contains(f));
        stats_ok && flags_ok
    }

    /// Resolves all unlocked endings for a story pack (falls back to `canon_ending` if none unlocked).
    pub fn resolve_unlocked_endings<'a>(&self, pack: &'a StoryPack) -> Vec<&'a StoryEnding> {
        let mut unlocked: Vec<&StoryEnding> = pack
            .endings
            .iter()
            .filter(|e| self.is_ending_unlocked(e))
            .collect();
        if unlocked.is_empty() {
            unlocked.push(&pack.canon_ending);
        }
        unlocked
    }
}

/// Generic starting stat profile for a narrative character (data-driven; game crates supply concrete values).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct StoryBaselineProfile {
    pub smart: i32,
    pub looks: i32,
    pub happiness: i32,
    pub sadness: i32,
    pub fitness: i32,
}

impl StoryBaselineProfile {
    pub const fn neutral() -> Self {
        Self { smart: 50, looks: 50, happiness: 50, sadness: 15, fitness: 50 }
    }

    pub fn from_table(
        table: &BTreeMap<String, StoryBaselineProfile>,
        character: &str,
    ) -> Self {
        table.get(character).copied().unwrap_or_else(Self::neutral)
    }
}

pub fn story_baseline_profile(_character: &str) -> StoryBaselineProfile {
    StoryBaselineProfile::neutral()
}

/// Deterministic event battle seed derivation for 9x9 Hex War (migrated from TS).
pub fn hex_war_seed_for_event(event_id: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in event_id.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// DBH Fan Tree Geometry constants (migrated from TS `treeLayout.ts`).
pub const TREE_BOX_W: f32 = 360.0;
pub const TREE_BOX_H: f32 = 140.0;
pub const TREE_ROW: f32 = 206.0;
pub const TREE_FAN_NEAR: f32 = 470.0;
pub const TREE_FAN_STEP: f32 = 78.0;
pub const TREE_FAN_DROP: f32 = 40.0;
pub const TREE_FAN_SWEEP: f32 = 9.0;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct TreePoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TreeCardPlacement {
    pub id: String,
    pub point: TreePoint,
    pub is_ending: bool,
}

/// Computes collision-free DBH fan tree coordinates for a `StoryPack`:
/// canon events run down the quill (`x = 0`), divergences alternate left/right
/// wings fanning outward, and `canon_ending` anchors beneath the final chapter.
pub fn layout_story_tree(pack: &StoryPack) -> Vec<TreeCardPlacement> {
    let mut out = Vec::with_capacity(pack.events.len() + pack.endings.len() + 1);
    let mut event_y = BTreeMap::new();
    for (idx, ev) in pack.events.iter().enumerate() {
        let y = (idx as f32) * TREE_ROW;
        event_y.insert(ev.id.as_str(), y);
        out.push(TreeCardPlacement {
            id: format!("event:{}", ev.id),
            point: TreePoint { x: 0.0, y },
            is_ending: false,
        });
    }

    let mut left_idx = 0usize;
    let mut right_idx = 0usize;
    for (i, end) in pack.endings.iter().enumerate() {
        let base_y = event_y.get(end.event_id.as_str()).copied().unwrap_or(0.0);
        let go_left = i % 2 == 0;
        let wing_i = if go_left {
            let v = left_idx;
            left_idx += 1;
            v
        } else {
            let v = right_idx;
            right_idx += 1;
            v
        };
        let sign = if go_left { -1.0 } else { 1.0 };
        let x = sign * (TREE_FAN_NEAR + (wing_i as f32) * TREE_FAN_STEP);
        let y = base_y + TREE_FAN_DROP + (wing_i as f32) * TREE_FAN_SWEEP;
        out.push(TreeCardPlacement {
            id: format!("ending:{}", end.id),
            point: TreePoint { x, y },
            is_ending: true,
        });
    }

    let tail_y = ((pack.events.len().max(1)) as f32) * TREE_ROW;
    out.push(TreeCardPlacement {
        id: format!("ending:{}", pack.canon_ending.id),
        point: TreePoint { x: 0.0, y: tail_y },
        is_ending: true,
    });
    out
}

/// Returns pairs of overlapping card IDs (must be empty on a valid DBH layout).
pub fn layout_collisions(placements: &[TreeCardPlacement], gap: f32) -> Vec<(String, String)> {
    let mut hits = Vec::new();
    let hw = TREE_BOX_W * 0.5;
    let hh = TREE_BOX_H * 0.5;
    for i in 0..placements.len() {
        for j in (i + 1)..placements.len() {
            let a = placements[i].point;
            let b = placements[j].point;
            let sep_x = (a.x + hw + gap <= b.x - hw) || (b.x + hw + gap <= a.x - hw);
            let sep_y = (a.y + hh + gap <= b.y - hh) || (b.y + hh + gap <= a.y - hh);
            if !sep_x && !sep_y {
                hits.push((placements[i].id.clone(), placements[j].id.clone()));
            }
        }
    }
    hits
}

/// Checksummed Save Slot envelope (migrated from TS `storySaves.ts`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SaveSlotEnvelope {
    pub version: u32,
    pub slot: u8,
    pub saved_at_iso: String,
    pub checksum_fnv1a: u32,
    pub payload_json: String,
}

pub fn fnv1a_32_str(s: &str) -> u32 {
    let mut h: u32 = 2_166_136_261;
    for b in s.as_bytes() {
        h ^= u32::from(*b);
        h = h.wrapping_mul(16_777_619);
    }
    h
}

impl SaveSlotEnvelope {
    pub fn seal(slot: u8, saved_at_iso: String, payload_json: String) -> Self {
        let checksum_fnv1a = fnv1a_32_str(&payload_json);
        Self { version: 1, slot, saved_at_iso, checksum_fnv1a, payload_json }
    }

    pub fn verify(&self) -> bool {
        self.version == 1 && fnv1a_32_str(&self.payload_json) == self.checksum_fnv1a
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_war_9x9_is_bit_exact_deterministic() {
        let mut a = HexWarState::new(0xA1E_5A0D);
        let mut b = HexWarState::new(0xA1E_5A0D);
        let mut ra = SimRng::new(0xA1E_5A0D);
        let mut rb = SimRng::new(0xA1E_5A0D);
        for _ in 0..40 {
            a.step(&mut ra);
            b.step(&mut rb);
        }
        assert_eq!(a.hash_fnv1a(), b.hash_fnv1a());
        assert_eq!(a.winner, b.winner);
    }

    #[test]
    fn stats_gated_ending_respects_thresholds() {
        let mut world = SimWorld::new(42, "Alexander", -356);
        let ending = StoryEnding {
            id: "end-test".into(),
            kind: "alt-history".into(),
            title: "Scholar King".into(),
            text: "Test".into(),
            event_id: "atg-001".into(),
            requires: Some(tsbe_content::EndingRequirements {
                stats: vec![tsbe_content::StatRequirement { key: "smart".into(), min: 70 }],
                flags: vec![],
            }),
        };
        assert!(!world.is_ending_unlocked(&ending));
        world.stats.apply_delta("smart", 20);
        assert!(world.is_ending_unlocked(&ending));
    }

    #[test]
    fn save_slot_envelope_detects_tampering() {
        let mut env = SaveSlotEnvelope::seal(1, "2026-12-26T00:00:00Z".into(), "{\"turn\":5}".into());
        assert!(env.verify());
        env.payload_json = "{\"turn\":99}".into();
        assert!(!env.verify());
    }
}
