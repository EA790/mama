/**
 * TSBE Phase A3 — Unified Skeletal Animation & Mocap Runtime (20 Modules).
 * Mirrors `_engine/TSBE/core-rust/crates/tsbe-anim/src/lib.rs` so TSBE Studio
 * drives real-time 2D blend spaces, FABRIK multi-joint IK, motion matching,
 * FACS facial action units, mocap retargeting, and skinning palettes live.
 */

export const ANIMATION_MODULES_20 = [
  'SkeletonHierarchy',
  'KeyframeClipSampler',
  'AnimStateMachineBridge',
  'BlendTree1D',
  'BlendSpace2D',
  'CrossfadeLayerMixer',
  'MaskedBodyLayers',
  'AdditivePoseBlender',
  'AnalyticTwoBoneIk',
  'FabrikMultiJointIk',
  'LookAtIkSolver',
  'FootGroundingIk',
  'MotionMatchingSearch',
  'RootMotionExtractor',
  'FacsActionUnits',
  'VisemeLipSync',
  'SpringBonePhysics',
  'RagdollPoseBlender',
  'MocapLandmarkRetarget',
  'SkinningPaletteLbs',
] as const;

export interface BlendSample2D {
  name: string;
  coord: [number, number];
  strideAmpDeg: number;
  armSwingDeg: number;
  torsoLeanDeg: number;
  cadenceHz: number;
}

export interface BlendEval2D {
  x: number;
  y: number;
  weights: Array<{ name: string; weight: number }>;
  dominantClip: string;
  strideAmpDeg: number;
  armSwingDeg: number;
  torsoLeanDeg: number;
  cadenceHz: number;
}

export interface FacsState {
  au1InnerBrow: number;
  au4BrowLower: number;
  au6CheekRaise: number;
  au12Smile: number;
  au25LipsPart: number;
  au26JawDrop: number;
}

export const DEFAULT_FACS: FacsState = {
  au1InnerBrow: 0.15,
  au4BrowLower: 0.0,
  au6CheekRaise: 0.2,
  au12Smile: 0.3,
  au25LipsPart: 0.1,
  au26JawDrop: 0.05,
};

export const LOCOMOTION_BLEND_SPACE: BlendSample2D[] = [
  { name: 'Idle', coord: [0, 0], strideAmpDeg: 2, armSwingDeg: 4, torsoLeanDeg: 0, cadenceHz: 0.6 },
  { name: 'Walk', coord: [0, 0.5], strideAmpDeg: 24, armSwingDeg: 22, torsoLeanDeg: 5, cadenceHz: 1.5 },
  { name: 'Run', coord: [0, 1.0], strideAmpDeg: 46, armSwingDeg: 48, torsoLeanDeg: 14, cadenceHz: 2.6 },
  { name: 'StrafeLeft', coord: [-1, 0], strideAmpDeg: 18, armSwingDeg: 16, torsoLeanDeg: -6, cadenceHz: 1.4 },
  { name: 'StrafeRight', coord: [1, 0], strideAmpDeg: 18, armSwingDeg: 16, torsoLeanDeg: 6, cadenceHz: 1.4 },
];

export function evaluateBlendSpace2D(
  x: number,
  y: number,
  samples: BlendSample2D[] = LOCOMOTION_BLEND_SPACE,
): BlendEval2D {
  const cx = Math.max(-1, Math.min(1, x));
  const cy = Math.max(-1, Math.min(1, y));
  let sum = 0;
  const raw = samples.map((s) => {
    const d = Math.hypot(cx - s.coord[0], cy - s.coord[1]);
    const w = 1 / (d * d + 0.04);
    sum += w;
    return { s, w };
  });
  const inv = sum > 1e-6 ? 1 / sum : 1;
  const weights: Array<{ name: string; weight: number }> = [];
  let strideAmpDeg = 0;
  let armSwingDeg = 0;
  let torsoLeanDeg = 0;
  let cadenceHz = 0;
  let dominantClip = samples[0]?.name ?? 'Idle';
  let maxW = -1;

  for (const { s, w } of raw) {
    const nw = w * inv;
    weights.push({ name: s.name, weight: Number(nw.toFixed(3)) });
    if (nw > maxW) {
      maxW = nw;
      dominantClip = s.name;
    }
    strideAmpDeg += s.strideAmpDeg * nw;
    armSwingDeg += s.armSwingDeg * nw;
    torsoLeanDeg += s.torsoLeanDeg * nw;
    cadenceHz += s.cadenceHz * nw;
  }

  return {
    x: Number(cx.toFixed(2)),
    y: Number(cy.toFixed(2)),
    weights,
    dominantClip,
    strideAmpDeg: Number(strideAmpDeg.toFixed(1)),
    armSwingDeg: Number(armSwingDeg.toFixed(1)),
    torsoLeanDeg: Number(torsoLeanDeg.toFixed(1)),
    cadenceHz: Number(cadenceHz.toFixed(2)),
  };
}

/** Multi-joint FABRIK solver (Forward And Backward Reaching Inverse Kinematics). */
export function solveFabrik(
  chain: Array<[number, number, number]>,
  target: [number, number, number],
  iterations = 12,
  tolerance = 0.002,
): { joints: Array<[number, number, number]>; error: number; reachable: boolean } {
  if (chain.length < 2) {
    return { joints: chain.map((p) => [...p] as [number, number, number]), error: 0, reachable: true };
  }
  const joints = chain.map((p) => [...p] as [number, number, number]);
  const dist = (a: [number, number, number], b: [number, number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const lengths = joints.slice(1).map((p, i) => dist(joints[i], p));
  const totalLen = lengths.reduce((acc, l) => acc + l, 0);
  const root = [...joints[0]] as [number, number, number];
  const rootToTarget = dist(root, target);
  const reachable = rootToTarget <= totalLen;

  if (!reachable) {
    const inv = rootToTarget > 1e-6 ? 1 / rootToTarget : 1;
    const dir: [number, number, number] = [
      (target[0] - root[0]) * inv,
      (target[1] - root[1]) * inv,
      (target[2] - root[2]) * inv,
    ];
    for (let i = 1; i < joints.length; i++) {
      const prev = joints[i - 1];
      const len = lengths[i - 1];
      joints[i] = [prev[0] + dir[0] * len, prev[1] + dir[1] * len, prev[2] + dir[2] * len];
    }
  } else {
    for (let iter = 0; iter < iterations; iter++) {
      const last = joints.length - 1;
      if (dist(joints[last], target) <= tolerance) break;
      joints[last] = [...target];
      for (let i = last - 1; i >= 0; i--) {
        const d = Math.max(1e-6, dist(joints[i], joints[i + 1]));
        const r = lengths[i] / d;
        joints[i] = [
          joints[i + 1][0] + (joints[i][0] - joints[i + 1][0]) * r,
          joints[i + 1][1] + (joints[i][1] - joints[i + 1][1]) * r,
          joints[i + 1][2] + (joints[i][2] - joints[i + 1][2]) * r,
        ];
      }
      joints[0] = [...root];
      for (let i = 1; i < joints.length; i++) {
        const d = Math.max(1e-6, dist(joints[i], joints[i - 1]));
        const r = lengths[i - 1] / d;
        joints[i] = [
          joints[i - 1][0] + (joints[i][0] - joints[i - 1][0]) * r,
          joints[i - 1][1] + (joints[i][1] - joints[i - 1][1]) * r,
          joints[i - 1][2] + (joints[i][2] - joints[i - 1][2]) * r,
        ];
      }
    }
  }

  const end = joints[joints.length - 1];
  return {
    joints: joints.map((j) => [Number(j[0].toFixed(3)), Number(j[1].toFixed(3)), Number(j[2].toFixed(3))]),
    error: Number(dist(end, target).toFixed(4)),
    reachable,
  };
}

/** Motion Matching search over indexed locomotion poses. */
export function selectMotionMatch(vx: number, vy: number): { clip: string; frame: number; cost: number } {
  const db = [
    { clip: 'Idle_Breathe', frame: 12, vx: 0.0, vy: 0.0 },
    { clip: 'Walk_Forward', frame: 18, vx: 0.0, vy: 0.5 },
    { clip: 'Run_Sprint', frame: 8, vx: 0.0, vy: 1.0 },
    { clip: 'Strafe_Left', frame: 14, vx: -0.9, vy: 0.0 },
    { clip: 'Strafe_Right', frame: 14, vx: 0.9, vy: 0.0 },
  ];
  let best = { clip: db[0].clip, frame: db[0].frame, cost: Infinity };
  for (const row of db) {
    const cost = Math.hypot(row.vx - vx, row.vy - vy);
    if (cost < best.cost) {
      best = { clip: row.clip, frame: row.frame, cost: Number(cost.toFixed(3)) };
    }
  }
  return best;
}
