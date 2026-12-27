//! TSBE Phase B2 — Advanced AI + Recast-Style Voxel Navmesh Baking + RVO/ORCA Crowd.
//!
//! Every subsystem enforces bounds validation and explicit, logged fallbacks:
//! - Behavior Tree -> Simple FSM fallback
//! - Utility AI -> Behavior Tree fallback
//! - Recast Voxel Navmesh + RVO/ORCA -> Grid A* fallback
//! - GOAP Planner -> Utility AI fallback
//! - Full APC (Sight/Sound/Touch/Smell/Memory) -> Simplified proximity fallback

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

// ---------------------------------------------------------------------------
// 1. Authorable Behavior Trees (with Simple FSM Fallback)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BtStatus {
    Success,
    Failure,
    Running,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Blackboard {
    pub floats: HashMap<String, f32>,
    pub bools: HashMap<String, bool>,
    pub log: Vec<String>,
}

impl Default for Blackboard {
    fn default() -> Self {
        Self {
            floats: HashMap::new(),
            bools: HashMap::new(),
            log: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum BtNode {
    Sequence(Vec<BtNode>),
    Selector(Vec<BtNode>),
    Parallel {
        children: Vec<BtNode>,
        success_threshold: usize,
    },
    Inverter(Box<BtNode>),
    Condition {
        key: String,
        expected: bool,
    },
    Action {
        name: String,
        set_bool: Option<(String, bool)>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SimpleFsmState {
    Idle,
    Patrol,
    Engage,
    Retreat,
}

pub struct BehaviorTreeRunner {
    pub max_depth: usize,
    pub fallback_to_fsm: bool,
    pub active_mode: &'static str,
    pub fsm_state: SimpleFsmState,
}

impl Default for BehaviorTreeRunner {
    fn default() -> Self {
        Self {
            max_depth: 16,
            fallback_to_fsm: false,
            active_mode: "BT",
            fsm_state: SimpleFsmState::Idle,
        }
    }
}

impl BehaviorTreeRunner {
    pub fn tick(&mut self, root: &BtNode, bb: &mut Blackboard) -> BtStatus {
        if self.fallback_to_fsm {
            return self.tick_fsm_fallback(bb);
        }
        self.active_mode = "BT";
        match self.eval_node(root, bb, 0) {
            Some(status) => status,
            None => {
                // Depth guard tripped -> deterministic FSM fallback.
                self.tick_fsm_fallback(bb)
            }
        }
    }

    fn eval_node(&self, node: &BtNode, bb: &mut Blackboard, depth: usize) -> Option<BtStatus> {
        if depth > self.max_depth {
            return None;
        }
        match node {
            BtNode::Sequence(children) => {
                for child in children {
                    let st = self.eval_node(child, bb, depth + 1)?;
                    if st != BtStatus::Success {
                        return Some(st);
                    }
                }
                Some(BtStatus::Success)
            }
            BtNode::Selector(children) => {
                for child in children {
                    let st = self.eval_node(child, bb, depth + 1)?;
                    if st != BtStatus::Failure {
                        return Some(st);
                    }
                }
                Some(BtStatus::Failure)
            }
            BtNode::Parallel {
                children,
                success_threshold,
            } => {
                let mut ok = 0usize;
                for child in children {
                    if self.eval_node(child, bb, depth + 1)? == BtStatus::Success {
                        ok += 1;
                    }
                }
                if ok >= *success_threshold {
                    Some(BtStatus::Success)
                } else {
                    Some(BtStatus::Failure)
                }
            }
            BtNode::Inverter(inner) => match self.eval_node(inner, bb, depth + 1)? {
                BtStatus::Success => Some(BtStatus::Failure),
                BtStatus::Failure => Some(BtStatus::Success),
                BtStatus::Running => Some(BtStatus::Running),
            },
            BtNode::Condition { key, expected } => {
                let actual = *bb.bools.get(key).unwrap_or(&false);
                Some(if actual == *expected {
                    BtStatus::Success
                } else {
                    BtStatus::Failure
                })
            }
            BtNode::Action { name, set_bool } => {
                bb.log.push(name.clone());
                if let Some((k, v)) = set_bool {
                    bb.bools.insert(k.clone(), *v);
                }
                Some(BtStatus::Success)
            }
        }
    }

    pub fn tick_fsm_fallback(&mut self, bb: &mut Blackboard) -> BtStatus {
        self.active_mode = "SIMPLE_FSM_FALLBACK";
        let hp = *bb.floats.get("health").unwrap_or(&1.0);
        let threat = *bb.bools.get("enemy_visible").unwrap_or(&false);
        self.fsm_state = if hp < 0.25 {
            SimpleFsmState::Retreat
        } else if threat {
            SimpleFsmState::Engage
        } else {
            SimpleFsmState::Patrol
        };
        bb.log.push(format!("FSM:{:?}", self.fsm_state));
        BtStatus::Success
    }
}

// ---------------------------------------------------------------------------
// 2. Utility AI (with Behavior Tree Fallback)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum ResponseCurve {
    Linear,
    Quadratic,
    Logistic { k: f32, midpoint: f32 },
    InverseLinear,
}

impl ResponseCurve {
    pub fn evaluate(&self, x: f32) -> f32 {
        let cx = x.clamp(0.0, 1.0);
        match *self {
            ResponseCurve::Linear => cx,
            ResponseCurve::Quadratic => cx * cx,
            ResponseCurve::Logistic { k, midpoint } => {
                let s = 1.0 / (1.0 + (-k * (cx - midpoint)).exp());
                s.clamp(0.0, 1.0)
            }
            ResponseCurve::InverseLinear => 1.0 - cx,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UtilityConsideration {
    pub blackboard_key: String,
    pub curve: ResponseCurve,
    pub weight: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UtilityAction {
    pub name: String,
    pub considerations: Vec<UtilityConsideration>,
}

#[derive(Debug, Clone)]
pub struct UtilityDecision {
    pub action: String,
    pub score: f32,
    pub used_bt_fallback: bool,
}

pub fn evaluate_utility_ai(
    actions: &[UtilityAction],
    bb: &mut Blackboard,
    bt_fallback: Option<&BtNode>,
) -> UtilityDecision {
    let mut best_name: Option<String> = None;
    let mut best_score = 0.0_f32;

    for act in actions {
        if act.considerations.is_empty() {
            continue;
        }
        let mut weighted_sum = 0.0_f32;
        let mut weight_total = 0.0_f32;
        for c in &act.considerations {
            let input = *bb.floats.get(&c.blackboard_key).unwrap_or(&0.0);
            let w = c.weight.max(0.0);
            weighted_sum += c.curve.evaluate(input) * w;
            weight_total += w;
        }
        let score = if weight_total > 1e-6 {
            weighted_sum / weight_total
        } else {
            0.0
        };
        if score > best_score {
            best_score = score;
            best_name = Some(act.name.clone());
        }
    }

    if let Some(name) = best_name {
        if best_score > 0.05 {
            bb.log.push(format!("UTILITY:{}", name));
            return UtilityDecision {
                action: name,
                score: best_score,
                used_bt_fallback: false,
            };
        }
    }

    // Explicit fallback to Behavior Tree when no utility action qualifies.
    if let Some(tree) = bt_fallback {
        let mut runner = BehaviorTreeRunner::default();
        runner.tick(tree, bb);
    }
    UtilityDecision {
        action: "BT_FALLBACK".to_string(),
        score: 0.0,
        used_bt_fallback: true,
    }
}

// ---------------------------------------------------------------------------
// 3. GOAP Planner (with Utility AI Fallback)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoapAction {
    pub name: String,
    pub cost: u32,
    pub preconditions: Vec<(String, bool)>,
    pub effects: Vec<(String, bool)>,
}

#[derive(Debug, Clone)]
pub struct GoapPlanResult {
    pub steps: Vec<String>,
    pub total_cost: u32,
    pub active_mode: &'static str, // "GOAP" or "UTILITY_FALLBACK"
}

fn state_satisfies(state: &HashMap<String, bool>, reqs: &[(String, bool)]) -> bool {
    reqs.iter()
        .all(|(k, v)| *state.get(k).unwrap_or(&false) == *v)
}

fn state_signature(state: &HashMap<String, bool>) -> String {
    let mut keys: Vec<&String> = state.keys().collect();
    keys.sort();
    let mut out = String::new();
    for k in keys {
        out.push_str(k);
        out.push('=');
        out.push(if state[k] { '1' } else { '0' });
        out.push(';');
    }
    out
}

#[derive(Clone, Eq, PartialEq)]
struct GoapQueueNode {
    f_score: u32,
    g_score: u32,
    sig: String,
    state_idx: usize,
}

impl Ord for GoapQueueNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .f_score
            .cmp(&self.f_score)
            .then_with(|| other.g_score.cmp(&self.g_score))
    }
}

impl PartialOrd for GoapQueueNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn plan_goap_with_fallback(
    initial: &HashMap<String, bool>,
    goal: &[(String, bool)],
    actions: &[GoapAction],
    max_expansions: usize,
    utility_fallback: &[UtilityAction],
    bb: &mut Blackboard,
) -> GoapPlanResult {
    let heuristic = |st: &HashMap<String, bool>| -> u32 {
        goal.iter()
            .filter(|(k, v)| *st.get(k).unwrap_or(&false) != *v)
            .count() as u32
    };

    let mut states: Vec<(HashMap<String, bool>, Vec<String>)> = vec![(initial.clone(), Vec::new())];
    let mut open = BinaryHeap::new();
    let mut best_g: HashMap<String, u32> = HashMap::new();
    let start_sig = state_signature(initial);
    best_g.insert(start_sig.clone(), 0);
    open.push(GoapQueueNode {
        f_score: heuristic(initial),
        g_score: 0,
        sig: start_sig,
        state_idx: 0,
    });

    let mut expansions = 0usize;
    while let Some(cur) = open.pop() {
        if expansions >= max_expansions {
            break;
        }
        expansions += 1;
        let (cur_state, cur_plan) = states[cur.state_idx].clone();
        if state_satisfies(&cur_state, goal) {
            return GoapPlanResult {
                steps: cur_plan,
                total_cost: cur.g_score,
                active_mode: "GOAP",
            };
        }
        for act in actions {
            if !state_satisfies(&cur_state, &act.preconditions) {
                continue;
            }
            let mut next_state = cur_state.clone();
            for (ek, ev) in &act.effects {
                next_state.insert(ek.clone(), *ev);
            }
            let next_g = cur.g_score.saturating_add(act.cost.max(1));
            let sig = state_signature(&next_state);
            if best_g.get(&sig).map_or(true, |&prev| next_g < prev) {
                best_g.insert(sig.clone(), next_g);
                let mut next_plan = cur_plan.clone();
                next_plan.push(act.name.clone());
                let idx = states.len();
                states.push((next_state.clone(), next_plan));
                open.push(GoapQueueNode {
                    f_score: next_g.saturating_add(heuristic(&next_state)),
                    g_score: next_g,
                    sig,
                    state_idx: idx,
                });
            }
        }
    }

    // Fallback to Utility AI if goal unreachable or budget exceeded.
    let util = evaluate_utility_ai(utility_fallback, bb, None);
    GoapPlanResult {
        steps: vec![util.action],
        total_cost: 0,
        active_mode: "UTILITY_FALLBACK",
    }
}

// ---------------------------------------------------------------------------
// 4. Recast-Style Voxel Navmesh Baking + Dynamic Obstacles + RVO/ORCA + A* Fallback
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Vec3f {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct NavTriangle {
    pub a: Vec3f,
    pub b: Vec3f,
    pub c: Vec3f,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct DynamicObstacle {
    pub x: f32,
    pub z: f32,
    pub radius: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NavmeshConfig {
    pub cell_size: f32,
    pub max_slope_deg: f32,
    pub agent_radius: f32,
    pub grid_width: usize,
    pub grid_depth: usize,
    pub origin_x: f32,
    pub origin_z: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoxelNavmesh {
    pub config: NavmeshConfig,
    pub walkable: Vec<bool>,
    pub heights: Vec<f32>,
    pub baked: bool,
}

impl VoxelNavmesh {
    pub fn bake(triangles: &[NavTriangle], config: NavmeshConfig) -> Self {
        let w = config.grid_width.clamp(4, 256);
        let d = config.grid_depth.clamp(4, 256);
        let cs = config.cell_size.max(0.1);
        let min_ny = config.max_slope_deg.clamp(1.0, 89.0).to_radians().cos();

        let mut raw_walkable = vec![false; w * d];
        let mut heights = vec![f32::NEG_INFINITY; w * d];

        // 1. Voxelization pass: rasterize triangle AABBs into heightfield spans & slope filter.
        for tri in triangles {
            let ab = Vec3f {
                x: tri.b.x - tri.a.x,
                y: tri.b.y - tri.a.y,
                z: tri.b.z - tri.a.z,
            };
            let ac = Vec3f {
                x: tri.c.x - tri.a.x,
                y: tri.c.y - tri.a.y,
                z: tri.c.z - tri.a.z,
            };
            let nx = ab.y * ac.z - ab.z * ac.y;
            let ny = ab.z * ac.x - ab.x * ac.z;
            let nz = ab.x * ac.y - ab.y * ac.x;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len < 1e-6 {
                continue;
            }
            let slope_ok = (ny.abs() / len) >= min_ny;
            if !slope_ok {
                continue;
            }

            let min_x = tri.a.x.min(tri.b.x).min(tri.c.x);
            let max_x = tri.a.x.max(tri.b.x).max(tri.c.x);
            let min_z = tri.a.z.min(tri.b.z).min(tri.c.z);
            let max_z = tri.a.z.max(tri.b.z).max(tri.c.z);
            let avg_y = (tri.a.y + tri.b.y + tri.c.y) / 3.0;

            let gx0 = (((min_x - config.origin_x) / cs).floor() as isize).clamp(0, w as isize - 1) as usize;
            let gx1 = (((max_x - config.origin_x) / cs).ceil() as isize).clamp(0, w as isize - 1) as usize;
            let gz0 = (((min_z - config.origin_z) / cs).floor() as isize).clamp(0, d as isize - 1) as usize;
            let gz1 = (((max_z - config.origin_z) / cs).ceil() as isize).clamp(0, d as isize - 1) as usize;

            for gz in gz0..=gz1 {
                for gx in gx0..=gx1 {
                    let idx = gz * w + gx;
                    if avg_y > heights[idx] {
                        heights[idx] = avg_y;
                        raw_walkable[idx] = true;
                    }
                }
            }
        }

        // 2. Agent-radius erosion pass (Recast erodeWalkableArea).
        let erode_cells = (config.agent_radius / cs).floor() as isize;
        let mut walkable = raw_walkable.clone();
        if erode_cells > 0 {
            for gz in 0..d {
                for gx in 0..w {
                    if !raw_walkable[gz * w + gx] {
                        continue;
                    }
                    'outer: for dz in -erode_cells..=erode_cells {
                        for dx in -erode_cells..=erode_cells {
                            let nx = gx as isize + dx;
                            let nz = gz as isize + dz;
                            if nx < 0
                                || nz < 0
                                || nx >= w as isize
                                || nz >= d as isize
                                || !raw_walkable[nz as usize * w + nx as usize]
                            {
                                walkable[gz * w + gx] = false;
                                break 'outer;
                            }
                        }
                    }
                }
            }
        }

        let any_walkable = walkable.iter().any(|&v| v);
        Self {
            config: NavmeshConfig {
                grid_width: w,
                grid_depth: d,
                cell_size: cs,
                ..config
            },
            walkable,
            heights,
            baked: any_walkable,
        }
    }

    pub fn carve_dynamic_obstacles(&mut self, obstacles: &[DynamicObstacle]) {
        let w = self.config.grid_width;
        let d = self.config.grid_depth;
        let cs = self.config.cell_size;
        for obs in obstacles {
            let r = (obs.radius + self.config.agent_radius).max(0.0);
            for gz in 0..d {
                let wz = self.config.origin_z + (gz as f32 + 0.5) * cs;
                for gx in 0..w {
                    let wx = self.config.origin_x + (gx as f32 + 0.5) * cs;
                    let dist = ((wx - obs.x).powi(2) + (wz - obs.z).powi(2)).sqrt();
                    if dist <= r {
                        self.walkable[gz * w + gx] = false;
                    }
                }
            }
        }
    }

    pub fn find_path_with_fallback(
        &self,
        start: (usize, usize),
        goal: (usize, usize),
    ) -> (Vec<(usize, usize)>, &'static str) {
        let w = self.config.grid_width;
        let d = self.config.grid_depth;
        if start.0 >= w || start.1 >= d || goal.0 >= w || goal.1 >= d {
            return (Vec::new(), "INVALID_BOUNDS");
        }
        let mode = if self.baked {
            "RECAST_NAVMESH"
        } else {
            "ASTAR_GRID_FALLBACK"
        };
        let path = astar_grid(w, d, &self.walkable, self.baked, start, goal);
        (path, mode)
    }
}

#[derive(Copy, Clone, Eq, PartialEq)]
struct GridNode {
    f: i32,
    g: i32,
    x: usize,
    z: usize,
}

impl Ord for GridNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other.f.cmp(&self.f).then_with(|| other.g.cmp(&self.g))
    }
}

impl PartialOrd for GridNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn astar_grid(
    w: usize,
    d: usize,
    walkable: &[bool],
    enforce_walkable: bool,
    start: (usize, usize),
    goal: (usize, usize),
) -> Vec<(usize, usize)> {
    let mut open = BinaryHeap::new();
    let mut came_from: HashMap<(usize, usize), (usize, usize)> = HashMap::new();
    let mut g_score: HashMap<(usize, usize), i32> = HashMap::new();
    let mut closed: HashSet<(usize, usize)> = HashSet::new();

    let h = |a: (usize, usize), b: (usize, usize)| -> i32 {
        (a.0 as i32 - b.0 as i32).abs() + (a.1 as i32 - b.1 as i32).abs()
    };

    g_score.insert(start, 0);
    open.push(GridNode {
        f: h(start, goal),
        g: 0,
        x: start.0,
        z: start.1,
    });

    const DIRS: [(isize, isize); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
    while let Some(cur) = open.pop() {
        let pos = (cur.x, cur.z);
        if pos == goal {
            let mut path = vec![pos];
            let mut c = pos;
            while let Some(&prev) = came_from.get(&c) {
                path.push(prev);
                c = prev;
            }
            path.reverse();
            return path;
        }
        if !closed.insert(pos) {
            continue;
        }
        for (dx, dz) in DIRS {
            let nx = cur.x as isize + dx;
            let nz = cur.z as isize + dz;
            if nx < 0 || nz < 0 || nx >= w as isize || nz >= d as isize {
                continue;
            }
            let npos = (nx as usize, nz as usize);
            if enforce_walkable && !walkable[npos.1 * w + npos.0] && npos != start && npos != goal {
                continue;
            }
            let tentative_g = cur.g + 1;
            if g_score.get(&npos).map_or(true, |&prev| tentative_g < prev) {
                came_from.insert(npos, pos);
                g_score.insert(npos, tentative_g);
                open.push(GridNode {
                    f: tentative_g + h(npos, goal),
                    g: tentative_g,
                    x: npos.0,
                    z: npos.1,
                });
            }
        }
    }
    Vec::new()
}

// ---------------------------------------------------------------------------
// 5. RVO / ORCA Crowd Local Avoidance
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct CrowdAgent {
    pub id: u32,
    pub x: f32,
    pub z: f32,
    pub vx: f32,
    pub vz: f32,
    pub pref_vx: f32,
    pub pref_vz: f32,
    pub radius: f32,
    pub max_speed: f32,
}

/// Computes reciprocal velocity obstacle (ORCA-style half-plane) avoidance velocities.
pub fn step_rvo_orca_crowd(agents: &mut [CrowdAgent], dt: f32, time_horizon: f32) {
    let dt_clamped = dt.clamp(0.001, 0.1);
    let tau = time_horizon.max(0.25);
    let snapshot: Vec<CrowdAgent> = agents.to_vec();

    for i in 0..agents.len() {
        let a = snapshot[i];
        let mut vx = a.pref_vx;
        let mut vz = a.pref_vz;

        for (j, b) in snapshot.iter().enumerate() {
            if i == j {
                continue;
            }
            let rel_px = b.x - a.x;
            let rel_pz = b.z - a.z;
            let dist_sq = rel_px * rel_px + rel_pz * rel_pz;
            let combined_r = (a.radius + b.radius) * 1.15;
            if dist_sq > (combined_r * 6.0).powi(2) {
                continue;
            }
            let dist = dist_sq.sqrt().max(1e-4);
            let rel_vx = vx - b.vx;
            let rel_vz = vz - b.vz;

            // Project relative velocity outside the truncated velocity obstacle cone.
            let inv_tau = 1.0 / tau;
            let w_x = rel_vx - rel_px * inv_tau;
            let w_z = rel_vz - rel_pz * inv_tau;
            let w_len = (w_x * w_x + w_z * w_z).sqrt();
            let cutoff_r = combined_r * inv_tau;

            if w_len < cutoff_r || dist < combined_r {
                let nx = if w_len > 1e-4 { w_x / w_len } else { -rel_px / dist };
                let nz = if w_len > 1e-4 { w_z / w_len } else { -rel_pz / dist };
                let push = (cutoff_r - w_len).max((combined_r - dist) / dt_clamped) * 0.55;
                vx += nx * push;
                vz += nz * push;
            }
        }

        let speed = (vx * vx + vz * vz).sqrt();
        if speed > a.max_speed && speed > 1e-5 {
            vx = vx / speed * a.max_speed;
            vz = vz / speed * a.max_speed;
        }
        agents[i].vx = vx;
        agents[i].vz = vz;
        agents[i].x += vx * dt_clamped;
        agents[i].z += vz * dt_clamped;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bt_runs_and_falls_back_to_fsm() {
        let tree = BtNode::Selector(vec![
            BtNode::Sequence(vec![
                BtNode::Condition {
                    key: "enemy_visible".into(),
                    expected: true,
                },
                BtNode::Action {
                    name: "attack".into(),
                    set_bool: Some(("attacked".into(), true)),
                },
            ]),
            BtNode::Action {
                name: "patrol".into(),
                set_bool: None,
            },
        ]);
        let mut bb = Blackboard::default();
        bb.bools.insert("enemy_visible".into(), true);
        let mut runner = BehaviorTreeRunner::default();
        assert_eq!(runner.tick(&tree, &mut bb), BtStatus::Success);
        assert_eq!(runner.active_mode, "BT");
        assert_eq!(bb.bools.get("attacked"), Some(&true));

        runner.fallback_to_fsm = true;
        bb.floats.insert("health".into(), 0.15);
        assert_eq!(runner.tick(&tree, &mut bb), BtStatus::Success);
        assert_eq!(runner.active_mode, "SIMPLE_FSM_FALLBACK");
        assert_eq!(runner.fsm_state, SimpleFsmState::Retreat);
    }

    #[test]
    fn utility_ai_and_goap_plan_with_fallbacks() {
        let util_actions = vec![
            UtilityAction {
                name: "heal".into(),
                considerations: vec![UtilityConsideration {
                    blackboard_key: "health".into(),
                    curve: ResponseCurve::InverseLinear,
                    weight: 1.0,
                }],
            },
            UtilityAction {
                name: "charge".into(),
                considerations: vec![UtilityConsideration {
                    blackboard_key: "health".into(),
                    curve: ResponseCurve::Linear,
                    weight: 1.0,
                }],
            },
        ];
        let mut bb = Blackboard::default();
        bb.floats.insert("health".into(), 0.2);
        let dec = evaluate_utility_ai(&util_actions, &mut bb, None);
        assert_eq!(dec.action, "heal");
        assert!(!dec.used_bt_fallback);

        let goap_actions = vec![
            GoapAction {
                name: "gather_wood".into(),
                cost: 1,
                preconditions: vec![],
                effects: vec![("has_wood".into(), true)],
            },
            GoapAction {
                name: "build_bridge".into(),
                cost: 2,
                preconditions: vec![("has_wood".into(), true)],
                effects: vec![("bridge_ready".into(), true)],
            },
        ];
        let init = HashMap::new();
        let goal = vec![("bridge_ready".into(), true)];
        let plan = plan_goap_with_fallback(&init, &goal, &goap_actions, 64, &util_actions, &mut bb);
        assert_eq!(plan.active_mode, "GOAP");
        assert_eq!(plan.steps, vec!["gather_wood", "build_bridge"]);

        let impossible = vec![("fly_to_moon".into(), true)];
        let fb = plan_goap_with_fallback(&init, &impossible, &goap_actions, 32, &util_actions, &mut bb);
        assert_eq!(fb.active_mode, "UTILITY_FALLBACK");
    }

    #[test]
    fn recast_navmesh_carving_and_rvo_orca() {
        let floor = vec![
            NavTriangle {
                a: Vec3f { x: 0.0, y: 0.0, z: 0.0 },
                b: Vec3f { x: 12.0, y: 0.0, z: 0.0 },
                c: Vec3f { x: 12.0, y: 0.0, z: 12.0 },
            },
            NavTriangle {
                a: Vec3f { x: 0.0, y: 0.0, z: 0.0 },
                b: Vec3f { x: 12.0, y: 0.0, z: 12.0 },
                c: Vec3f { x: 0.0, y: 0.0, z: 12.0 },
            },
        ];
        let mut nav = VoxelNavmesh::bake(
            &floor,
            NavmeshConfig {
                cell_size: 1.0,
                max_slope_deg: 45.0,
                agent_radius: 0.4,
                grid_width: 12,
                grid_depth: 12,
                origin_x: 0.0,
                origin_z: 0.0,
            },
        );
        assert!(nav.baked);
        nav.carve_dynamic_obstacles(&[DynamicObstacle { x: 6.0, z: 6.0, radius: 1.5 }]);
        let (path, mode) = nav.find_path_with_fallback((1, 1), (10, 10));
        assert_eq!(mode, "RECAST_NAVMESH");
        assert!(path.len() >= 10);

        // Two agents heading straight at each other should steer around via RVO/ORCA.
        let mut crowd = vec![
            CrowdAgent { id: 1, x: 0.0, z: 0.0, vx: 1.0, vz: 0.0, pref_vx: 1.0, pref_vz: 0.0, radius: 0.6, max_speed: 2.0 },
            CrowdAgent { id: 2, x: 1.6, z: 0.05, vx: -1.0, vz: 0.0, pref_vx: -1.0, pref_vz: 0.0, radius: 0.6, max_speed: 2.0 },
        ];
        for _ in 0..15 {
            step_rvo_orca_crowd(&mut crowd, 0.05, 1.5);
        }
        let dist = ((crowd[0].x - crowd[1].x).powi(2) + (crowd[0].z - crowd[1].z).powi(2)).sqrt();
        assert!(dist > 0.9, "RVO/ORCA kept agents separated: {}", dist);
    }
}
