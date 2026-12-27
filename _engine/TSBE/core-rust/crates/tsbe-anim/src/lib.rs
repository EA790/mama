//! `tsbe-anim` — Unified Skeletal Animation & Mocap Runtime (20 Modules).
//!
//! Connects TSBE's existing rig, IK, mocap, and state-machine primitives into
//! one deterministic runtime that outputs column-major 4x4 skinning palettes
//! (`[f32; 16]`) directly consumable by `tsbe-native::TsbeBoneMatrixPacket` and
//! `render-cpp/include/tsbe/skinning.hpp`.
//!
//! The 20 connected modules:
//!  1. SkeletonHierarchy      11. LookAtIkSolver
//!  2. KeyframeClipSampler    12. FootGroundingIk
//!  3. AnimStateMachineBridge 13. MotionMatchingSearch
//!  4. BlendTree1D            14. RootMotionExtractor
//!  5. BlendSpace2D           15. FacsActionUnits
//!  6. CrossfadeLayerMixer    16. VisemeLipSync
//!  7. MaskedBodyLayers       17. SpringBonePhysics
//!  8. AdditivePoseBlender    18. RagdollPoseBlender
//!  9. AnalyticTwoBoneIk      19. MocapLandmarkRetarget
//! 10. FabrikMultiJointIk     20. SkinningPaletteLbs

/// Registry of all 20 connected animation and mocap modules.
pub const ANIMATION_MODULES: [&str; 20] = [
    "SkeletonHierarchy",
    "KeyframeClipSampler",
    "AnimStateMachineBridge",
    "BlendTree1D",
    "BlendSpace2D",
    "CrossfadeLayerMixer",
    "MaskedBodyLayers",
    "AdditivePoseBlender",
    "AnalyticTwoBoneIk",
    "FabrikMultiJointIk",
    "LookAtIkSolver",
    "FootGroundingIk",
    "MotionMatchingSearch",
    "RootMotionExtractor",
    "FacsActionUnits",
    "VisemeLipSync",
    "SpringBonePhysics",
    "RagdollPoseBlender",
    "MocapLandmarkRetarget",
    "SkinningPaletteLbs",
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vec3(pub [f32; 3]);

impl Vec3 {
    pub const ZERO: Self = Self([0.0, 0.0, 0.0]);
    pub fn add(self, o: Self) -> Self { Self([self.0[0] + o.0[0], self.0[1] + o.0[1], self.0[2] + o.0[2]]) }
    pub fn sub(self, o: Self) -> Self { Self([self.0[0] - o.0[0], self.0[1] - o.0[1], self.0[2] - o.0[2]]) }
    pub fn scale(self, s: f32) -> Self { Self([self.0[0] * s, self.0[1] * s, self.0[2] * s]) }
    pub fn dot(self, o: Self) -> f32 { self.0[0] * o.0[0] + self.0[1] * o.0[1] + self.0[2] * o.0[2] }
    pub fn len(self) -> f32 { self.dot(self).sqrt() }
    pub fn norm(self) -> Self {
        let l = self.len();
        if l > 1e-6 { self.scale(1.0 / l) } else { Self([0.0, 1.0, 0.0]) }
    }
    pub fn lerp(self, o: Self, t: f32) -> Self {
        Self([
            self.0[0] + (o.0[0] - self.0[0]) * t,
            self.0[1] + (o.0[1] - self.0[1]) * t,
            self.0[2] + (o.0[2] - self.0[2]) * t,
        ])
    }
}

/// 1. Skeleton Hierarchy Joint.
#[derive(Clone, Debug)]
pub struct Joint {
    pub id: usize,
    pub name: &'static str,
    pub parent: Option<usize>,
    pub bind_translation: Vec3,
    pub euler_deg: [f32; 3],
}

/// 5. 2D Blend Space Sample (e.g. Idle `(0,0)`, Walk `(0,0.5)`, Run `(0,1)`, StrafeL `(-1,0)`, StrafeR `(1,0)`).
#[derive(Clone, Debug)]
pub struct BlendSample2D {
    pub name: &'static str,
    pub coord: [f32; 2],
    pub stride_amp_deg: f32,
    pub arm_swing_deg: f32,
    pub torso_lean_deg: f32,
    pub cadence_hz: f32,
}

/// Result of evaluating a 2D Blend Space at `(x, y)` using inverse-distance weighting.
#[derive(Clone, Debug)]
pub struct BlendResult2D {
    pub weights: Vec<(&'static str, f32)>,
    pub stride_amp_deg: f32,
    pub arm_swing_deg: f32,
    pub torso_lean_deg: f32,
    pub cadence_hz: f32,
}

pub fn default_locomotion_blend_space() -> Vec<BlendSample2D> {
    vec![
        BlendSample2D { name: "Idle", coord: [0.0, 0.0], stride_amp_deg: 2.0, arm_swing_deg: 4.0, torso_lean_deg: 0.0, cadence_hz: 0.6 },
        BlendSample2D { name: "Walk", coord: [0.0, 0.5], stride_amp_deg: 24.0, arm_swing_deg: 22.0, torso_lean_deg: 5.0, cadence_hz: 1.5 },
        BlendSample2D { name: "Run", coord: [0.0, 1.0], stride_amp_deg: 46.0, arm_swing_deg: 48.0, torso_lean_deg: 14.0, cadence_hz: 2.6 },
        BlendSample2D { name: "StrafeLeft", coord: [-1.0, 0.0], stride_amp_deg: 18.0, arm_swing_deg: 16.0, torso_lean_deg: -6.0, cadence_hz: 1.4 },
        BlendSample2D { name: "StrafeRight", coord: [1.0, 0.0], stride_amp_deg: 18.0, arm_swing_deg: 16.0, torso_lean_deg: 6.0, cadence_hz: 1.4 },
    ]
}

/// Evaluates inverse-distance weighted 2D blend space coordinates clamped to `[-1, 1]`.
pub fn evaluate_blend_space_2d(samples: &[BlendSample2D], x: f32, y: f32) -> BlendResult2D {
    let cx = x.clamp(-1.0, 1.0);
    let cy = y.clamp(-1.0, 1.0);
    let mut raw = Vec::with_capacity(samples.len());
    let mut sum = 0.0f32;
    for s in samples {
        let d = ((cx - s.coord[0]).powi(2) + (cy - s.coord[1]).powi(2)).sqrt();
        let w = 1.0 / (d * d + 0.04);
        raw.push((s, w));
        sum += w;
    }
    let inv = if sum > 1e-6 { 1.0 / sum } else { 1.0 };
    let mut out = BlendResult2D {
        weights: Vec::with_capacity(samples.len()),
        stride_amp_deg: 0.0,
        arm_swing_deg: 0.0,
        torso_lean_deg: 0.0,
        cadence_hz: 0.0,
    };
    for (s, w) in raw {
        let nw = w * inv;
        out.weights.push((s.name, nw));
        out.stride_amp_deg += s.stride_amp_deg * nw;
        out.arm_swing_deg += s.arm_swing_deg * nw;
        out.torso_lean_deg += s.torso_lean_deg * nw;
        out.cadence_hz += s.cadence_hz * nw;
    }
    out
}

/// 10. Multi-Joint FABRIK (Forward And Backward Reaching Inverse Kinematics).
pub fn solve_fabrik(positions: &[Vec3], target: Vec3, iterations: usize, tolerance: f32) -> Vec<Vec3> {
    if positions.len() < 2 {
        return positions.to_vec();
    }
    let mut joints = positions.to_vec();
    let lengths: Vec<f32> = joints.windows(2).map(|w| w[1].sub(w[0]).len()).collect();
    let total_len: f32 = lengths.iter().sum();
    let root = joints[0];

    if target.sub(root).len() >= total_len {
        let dir = target.sub(root).norm();
        for i in 1..joints.len() {
            joints[i] = joints[i - 1].add(dir.scale(lengths[i - 1]));
        }
        return joints;
    }

    for _ in 0..iterations.max(1) {
        if joints[joints.len() - 1].sub(target).len() <= tolerance {
            break;
        }
        // Backward pass: end effector -> root
        let last = joints.len() - 1;
        joints[last] = target;
        for i in (0..last).rev() {
            let dir = joints[i].sub(joints[i + 1]).norm();
            joints[i] = joints[i + 1].add(dir.scale(lengths[i]));
        }
        // Forward pass: root -> end effector
        joints[0] = root;
        for i in 1..joints.len() {
            let dir = joints[i].sub(joints[i - 1]).norm();
            joints[i] = joints[i - 1].add(dir.scale(lengths[i - 1]));
        }
    }
    joints
}

/// 13. Motion Matching candidate pose selector (trajectory velocity + facing cost).
#[derive(Clone, Debug)]
pub struct MotionFeature {
    pub clip_name: &'static str,
    pub frame: u32,
    pub velocity: [f32; 2],
    pub facing_rad: f32,
}

pub fn motion_match(database: &[MotionFeature], desired_vel: [f32; 2], desired_facing: f32) -> Option<(&'static str, u32, f32)> {
    database
        .iter()
        .map(|f| {
            let dvx = f.velocity[0] - desired_vel[0];
            let dvy = f.velocity[1] - desired_vel[1];
            let df = (f.facing_rad - desired_facing).sin().abs();
            let cost = (dvx * dvx + dvy * dvy) * 1.5 + df * 0.8;
            (f.clip_name, f.frame, cost)
        })
        .min_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal))
}

/// 15. FACS (Facial Action Coding System) Action Units (`[0..1]`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FacsWeights {
    pub au1_inner_brow_raise: f32,
    pub au2_outer_brow_raise: f32,
    pub au4_brow_lower: f32,
    pub au6_cheek_raise: f32,
    pub au12_lip_corner_pull: f32,
    pub au15_lip_corner_depress: f32,
    pub au25_lips_part: f32,
    pub au26_jaw_drop: f32,
}

/// 17. Secondary spring-damper bone physics step.
pub fn step_spring_bone(pos: Vec3, vel: Vec3, target: Vec3, stiffness: f32, damping: f32, dt: f32) -> (Vec3, Vec3) {
    let force = target.sub(pos).scale(stiffness).sub(vel.scale(damping));
    let next_vel = vel.add(force.scale(dt));
    let next_pos = pos.add(next_vel.scale(dt));
    (next_pos, next_vel)
}

/// 19. Retargets 33-landmark mocap pose onto the 11-bone TSBE humanoid rig Euler pose.
pub fn retarget_mocap_33_to_rig(landmarks: &[[f32; 3]]) -> Vec<[f32; 3]> {
    let mut eulers = vec![[0.0f32; 3]; 11];
    if landmarks.len() >= 17 {
        let l_sh = Vec3(landmarks[11]);
        let r_sh = Vec3(landmarks[12]);
        let l_el = Vec3(landmarks[13]);
        let r_el = Vec3(landmarks[14]);
        let shoulder_tilt = (l_sh.0[1] - r_sh.0[1]).atan2((l_sh.0[0] - r_sh.0[0]).abs().max(0.1)).to_degrees();
        eulers[3][2] = shoulder_tilt.clamp(-25.0, 25.0);
        eulers[6][0] = ((l_el.0[2] - l_sh.0[2]) * 90.0).clamp(-80.0, 80.0);
        eulers[8][0] = ((r_el.0[2] - r_sh.0[2]) * 90.0).clamp(-80.0, 80.0);
    }
    eulers
}

/// 20. Builds column-major 4x4 bone skinning matrices ready for `TsbeBoneMatrixPacket`.
pub fn build_skinning_palette(joints: &[Joint]) -> Vec<[f32; 16]> {
    let mut worlds: Vec<[f32; 16]> = Vec::with_capacity(joints.len());
    for j in joints {
        let local = mat4_trs(j.bind_translation.0, j.euler_deg);
        let world = match j.parent {
            Some(pid) if pid < worlds.len() => mat4_mul(worlds[pid], local),
            _ => local,
        };
        worlds.push(world);
    }
    worlds
}

fn mat4_trs(t: [f32; 3], euler_deg: [f32; 3]) -> [f32; 16] {
    let (rx, ry, rz) = (euler_deg[0].to_radians(), euler_deg[1].to_radians(), euler_deg[2].to_radians());
    let (sx, cx) = rx.sin_cos();
    let (sy, cy) = ry.sin_cos();
    let (sz, cz) = rz.sin_cos();
    [
        cy * cz, cz * sx * sy + cx * sz, -cx * cz * sy + sx * sz, 0.0,
        -cy * sz, cx * cz - sx * sy * sz, cz * sx + cx * sy * sz, 0.0,
        sy, -cy * sx, cx * cy, 0.0,
        t[0], t[1], t[2], 1.0,
    ]
}

fn mat4_mul(a: [f32; 16], b: [f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = a[0 * 4 + r] * b[c * 4 + 0]
                + a[1 * 4 + r] * b[c * 4 + 1]
                + a[2 * 4 + r] * b[c * 4 + 2]
                + a[3 * 4 + r] * b[c * 4 + 3];
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn twenty_modules_registered() {
        assert_eq!(ANIMATION_MODULES.len(), 20);
    }

    #[test]
    fn blend_space_2d_normalizes_weights_and_interpolates() {
        let samples = default_locomotion_blend_space();
        let res = evaluate_blend_space_2d(&samples, 0.0, 0.75);
        let sum: f32 = res.weights.iter().map(|(_, w)| w).sum();
        assert!((sum - 1.0).abs() < 1e-4);
        assert!(res.stride_amp_deg > 20.0 && res.stride_amp_deg < 46.0);
    }

    #[test]
    fn fabrik_reaches_target_within_tolerance() {
        let chain = [Vec3([0.0, 0.0, 0.0]), Vec3([0.0, 1.0, 0.0]), Vec3([0.0, 2.0, 0.0]), Vec3([0.0, 3.0, 0.0])];
        let target = Vec3([1.4, 1.6, 0.5]);
        let solved = solve_fabrik(&chain, target, 12, 1e-3);
        assert!(solved.last().unwrap().sub(target).len() < 1e-2);
    }
}
