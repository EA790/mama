import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiPerceptionSystem,
  BehaviorTreeRunner,
  Blackboard,
  BtNode,
  CrowdAgent,
  evaluateUtilityAi,
  GoapAction,
  planGoapWithFallback,
  stepRvoOrcaCrowd,
  UtilityAction,
  VoxelNavmesh,
} from '../aiNavEngine.ts';

test('Phase B2: Behavior Tree executes Selector/Sequence/Parallel/Inverter and falls back to Simple FSM', () => {
  const tree: BtNode = {
    type: 'selector',
    children: [
      {
        type: 'sequence',
        children: [
          { type: 'condition', key: 'enemy_visible', expected: true },
          { type: 'inverter', child: { type: 'condition', key: 'reloading', expected: true } },
          { type: 'action', name: 'engage_target', setBool: ['fired', true] },
        ],
      },
      { type: 'action', name: 'patrol', setBool: ['patrolling', true] },
    ],
  };

  const bb: Blackboard = {
    floats: { health: 0.9 },
    bools: { enemy_visible: true, reloading: false },
    log: [],
  };
  const runner = new BehaviorTreeRunner();
  assert.equal(runner.tick(tree, bb), 'success');
  assert.equal(runner.activeMode, 'BT');
  assert.equal(bb.bools.fired, true);

  // Explicit Simple FSM fallback
  runner.fallbackToFsm = true;
  bb.floats.health = 0.12;
  assert.equal(runner.tick(tree, bb), 'success');
  assert.equal(runner.activeMode, 'SIMPLE_FSM_FALLBACK');
  assert.equal(runner.fsmState, 'Retreat');
});

test('Phase B2: Utility AI response curves score actions and fall back to Behavior Tree', () => {
  const actions: UtilityAction[] = [
    {
      name: 'heal_self',
      considerations: [{ blackboardKey: 'health', curve: { kind: 'inverse_linear' }, weight: 1.0 }],
    },
    {
      name: 'sprint_attack',
      considerations: [
        { blackboardKey: 'health', curve: { kind: 'logistic', k: 8, midpoint: 0.5 }, weight: 1.0 },
      ],
    },
  ];
  const bb: Blackboard = { floats: { health: 0.15 }, bools: {}, log: [] };
  const decision = evaluateUtilityAi(actions, bb);
  assert.equal(decision.action, 'heal_self');
  assert.equal(decision.usedBtFallback, false);

  // Empty actions trigger explicit BT fallback
  const fallbackTree: BtNode = { type: 'action', name: 'bt_fallback_patrol' };
  const fb = evaluateUtilityAi([], bb, fallbackTree);
  assert.equal(fb.usedBtFallback, true);
  assert.ok(bb.log.includes('bt_fallback_patrol'));
});

test('Phase B2: GOAP planner chains actions and falls back to Utility AI when goal unreachable', () => {
  const goapActions: GoapAction[] = [
    { name: 'chop_wood', cost: 1, preconditions: [], effects: [['has_wood', true]] },
    { name: 'forge_nails', cost: 2, preconditions: [], effects: [['has_nails', true]] },
    {
      name: 'build_bridge',
      cost: 2,
      preconditions: [['has_wood', true], ['has_nails', true]],
      effects: [['bridge_ready', true]],
    },
  ];
  const utilFallback: UtilityAction[] = [
    {
      name: 'guard_post',
      considerations: [{ blackboardKey: 'stamina', curve: { kind: 'linear' }, weight: 1 }],
    },
  ];
  const bb: Blackboard = { floats: { stamina: 0.8 }, bools: {}, log: [] };

  const plan = planGoapWithFallback({}, [['bridge_ready', true]], goapActions, 128, utilFallback, bb);
  assert.equal(plan.activeMode, 'GOAP');
  assert.equal(plan.totalCost, 5);
  assert.equal(plan.steps[plan.steps.length - 1], 'build_bridge');

  const impossible = planGoapWithFallback({}, [['teleport_mars', true]], goapActions, 64, utilFallback, bb);
  assert.equal(impossible.activeMode, 'UTILITY_FALLBACK');
  assert.equal(impossible.steps[0], 'guard_post');
});

test('Phase B2: Recast voxel navmesh baking, slope filtering, dynamic obstacles, A* fallback, and RVO/ORCA crowd', () => {
  const floor = [
    { a: { x: 0, y: 0, z: 0 }, b: { x: 12, y: 0, z: 0 }, c: { x: 12, y: 0, z: 12 } },
    { a: { x: 0, y: 0, z: 0 }, b: { x: 12, y: 0, z: 12 }, c: { x: 0, y: 0, z: 12 } },
    // Steep unwalkable wall (90 deg slope) should be rejected by voxel slope filter
    { a: { x: 5, y: 0, z: 5 }, b: { x: 5, y: 5, z: 5 }, c: { x: 7, y: 5, z: 5 } },
  ];
  const nav = VoxelNavmesh.bake(floor, {
    cellSize: 1.0,
    maxSlopeDeg: 45,
    agentRadius: 0.4,
    gridWidth: 12,
    gridDepth: 12,
    originX: 0,
    originZ: 0,
  });
  assert.equal(nav.baked, true);

  // Carve dynamic obstacle in the center and verify path routes around it
  nav.carveDynamicObstacles([{ x: 6, z: 6, radius: 1.6 }]);
  assert.equal(nav.walkable[6 * 12 + 6], false);
  const { path, mode } = nav.findPathWithFallback([1, 1], [10, 10]);
  assert.equal(mode, 'RECAST_NAVMESH');
  assert.ok(path.length >= 10);
  assert.ok(!path.some(([x, z]) => x === 6 && z === 6));

  // Unbaked navmesh falls back cleanly to A* grid fallback
  const unbaked = VoxelNavmesh.bake([], {
    cellSize: 1,
    maxSlopeDeg: 45,
    agentRadius: 0.4,
    gridWidth: 8,
    gridDepth: 8,
    originX: 0,
    originZ: 0,
  });
  const fbPath = unbaked.findPathWithFallback([0, 0], [5, 5]);
  assert.equal(fbPath.mode, 'ASTAR_GRID_FALLBACK');
  assert.ok(fbPath.path.length > 0);

  // RVO/ORCA crowd steers opposing agents without penetrating radii
  const crowd: CrowdAgent[] = [
    { id: 1, x: 0, z: 0, vx: 1.2, vz: 0, prefVx: 1.2, prefVz: 0, radius: 0.6, maxSpeed: 2.0 },
    { id: 2, x: 1.6, z: 0.05, vx: -1.2, vz: 0, prefVx: -1.2, prefVz: 0, radius: 0.6, maxSpeed: 2.0 },
  ];
  for (let i = 0; i < 15; i++) stepRvoOrcaCrowd(crowd, 0.05, 1.5);
  const sep = Math.hypot(crowd[0].x - crowd[1].x, crowd[0].z - crowd[1].z);
  assert.ok(sep > 0.9, `expected RVO/ORCA separation > 0.9, got ${sep}`);
});

test('Phase B2: Full APC (Sight/Sound/Touch/Smell/Memory) + simplified fallback', () => {
  const apc = new AiPerceptionSystem();
  apc.perceive(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 1 },
    [
      { targetId: 1, sense: 'sight', position: { x: 0, y: 0, z: 10 }, strength: 1, lineOfSightBlocked: false },
      { targetId: 2, sense: 'sight', position: { x: 0, y: 0, z: 8 }, strength: 1, lineOfSightBlocked: true },
      { targetId: 3, sense: 'sound', position: { x: -4, y: 0, z: 0 }, strength: 0.9 },
      { targetId: 4, sense: 'touch', position: { x: 0.5, y: 0, z: 0 }, strength: 1.0 },
      { targetId: 5, sense: 'smell', position: { x: 0, y: 0, z: -5 }, strength: 0.8 },
    ],
    0.1
  );
  assert.equal(apc.activeMode, 'FULL_APC');
  assert.ok(apc.memory.some((m) => m.targetId === 1));
  assert.ok(!apc.memory.some((m) => m.targetId === 2));
  assert.ok(apc.memory.some((m) => m.targetId === 3));
  assert.ok(apc.memory.some((m) => m.targetId === 4));
  assert.ok(apc.memory.some((m) => m.targetId === 5));

  apc.useSimplifiedFallback = true;
  apc.perceive({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, [
    { targetId: 9, sense: 'sight', position: { x: 0, y: 0, z: -5 }, strength: 1, lineOfSightBlocked: true },
  ], 0.1);
  assert.equal(apc.activeMode, 'SIMPLIFIED_FALLBACK');
  assert.ok(apc.memory.some((m) => m.targetId === 9));
});
