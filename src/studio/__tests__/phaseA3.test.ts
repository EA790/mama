import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  ANIMATION_MODULES_20,
  DEFAULT_FACS,
  evaluateBlendSpace2D,
  selectMotionMatch,
  solveFabrik,
} from '../animationRuntime';
import {
  buildDemoMidiBytes,
  downmix51ToStereo,
  downmix71ToStereo,
  parseStandardMidi,
} from '../audioEngine';
import {
  validateStoryCollection,
  validateStoryPack,
  type StoryPackRecord,
} from '../contentValidator';
import {
  applyStoryChoice,
  createSimWorld,
  isEndingUnlocked,
  resolveUnlockedEndings,
  runSeededHexWar,
  stepSimSeason,
} from '../simRuntime';
import { TsbeWorkbenchBridge } from '../workbenchBridge';

const ROOT = process.cwd();

function loadRealStories(): StoryPackRecord[] {
  const names = ['alexander.json', 'napoleon.json', 'muhammad_ali.json'];
  return names.map((name) => {
    const raw = fs.readFileSync(path.join(ROOT, 'data', 'stories', name), 'utf8');
    return JSON.parse(raw) as StoryPackRecord;
  });
}

test('Phase A3.1: Real OS Audio drivers exist and Standard MIDI parser handles running status & tempo map', () => {
  const driversRs = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-audio/src/drivers.rs'),
    'utf8',
  );
  assert.ok(driversRs.includes('start_desktop_cpal'), 'Desktop cpal driver must exist');
  assert.ok(driversRs.includes('start_android_oboe'), 'Android Oboe/AAudio driver must exist');
  assert.ok(driversRs.includes('pull_web_audio_block'), 'Web Audio host pull bridge must exist');

  const audioLibRs = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-audio/src/lib.rs'),
    'utf8',
  );
  assert.ok(audioLibRs.includes('audio_dsp'), 'tsbe-audio must wire behind audio_dsp.rs');
  assert.ok(audioLibRs.includes('midi'), 'tsbe-audio must wire midi.rs');

  const midiBytes = buildDemoMidiBytes();
  const parsed = parseStandardMidi(midiBytes);
  assert.equal(parsed.format, 0);
  assert.equal(parsed.division, 480);
  assert.equal(parsed.notes.length, 4, 'Demo SMF uses running status for 4 notes');
  assert.equal(parsed.programChanges.length, 1);
  assert.equal(parsed.notes[0].note, 60);
  assert.equal(parsed.notes[0].durationSec, 0.25);
  assert.equal(parsed.notes[3].note, 72);
  assert.equal(parsed.notes[3].durationSec, 0.5);
  assert.equal(parsed.durationSec, 1.25);

  const [l51, r51] = downmix51ToStereo([0.5, 0.25, 0.4, 0.2, 0.3, 0.1]);
  assert.ok(l51 > r51 && l51 > 0.8);
  const [l71, r71] = downmix71ToStereo([0.5, 0.25, 0.4, 0.2, 0.3, 0.1, 0.2, 0.05]);
  assert.ok(l71 > l51 && r71 > r51);
});

test('Phase A3.2: 20 skeletal animation/mocap modules, 2D blend space, FABRIK IK, motion matching, and FACS', () => {
  assert.equal(ANIMATION_MODULES_20.length, 20);
  assert.ok(ANIMATION_MODULES_20.includes('FabrikMultiJointIk'));
  assert.ok(ANIMATION_MODULES_20.includes('BlendSpace2D'));
  assert.ok(ANIMATION_MODULES_20.includes('MotionMatchingSearch'));
  assert.ok(ANIMATION_MODULES_20.includes('FacsActionUnits'));
  assert.ok(ANIMATION_MODULES_20.includes('MocapLandmarkRetarget'));

  const rustAnim = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-anim/src/lib.rs'),
    'utf8',
  );
  assert.ok(rustAnim.includes('ANIMATION_MODULES: [&str; 20]'), 'Rust tsbe-anim must declare 20 modules');

  const idle = evaluateBlendSpace2D(0, 0);
  const walk = evaluateBlendSpace2D(0, 0.5);
  const run = evaluateBlendSpace2D(0, 1.0);
  assert.equal(idle.dominantClip, 'Idle');
  assert.equal(walk.dominantClip, 'Walk');
  assert.equal(run.dominantClip, 'Run');
  assert.ok(run.strideAmpDeg > walk.strideAmpDeg && walk.strideAmpDeg > idle.strideAmpDeg);

  const weightSum = walk.weights.reduce((acc, w) => acc + w.weight, 0);
  assert.ok(Math.abs(weightSum - 1.0) < 0.02, `Blend weights must sum to ~1.0, got ${weightSum}`);

  const fabrik = solveFabrik(
    [
      [0, 0, 0],
      [0, 0.5, 0],
      [0, 1.0, 0],
      [0, 1.5, 0],
    ],
    [0.6, 0.9, 0.2],
  );
  assert.equal(fabrik.reachable, true);
  assert.ok(fabrik.error < 0.01, `FABRIK must converge tightly, error=${fabrik.error}`);

  const mm = selectMotionMatch(0, 0.92);
  assert.equal(mm.clip, 'Run_Sprint');
  assert.ok(DEFAULT_FACS.au12Smile >= 0 && DEFAULT_FACS.au12Smile <= 1);
});

test('Phase A3.3: tsbe-content validates all 94 real Stories of Empires events & 56 endings with 0 issues', () => {
  const stories = loadRealStories();
  const report = validateStoryCollection(stories);

  assert.equal(report.ok, true, `Expected 0 issues, got: ${JSON.stringify(report.issues)}`);
  assert.equal(report.storiesChecked, 3);
  assert.equal(report.totalEvents, 94, 'Alexander (32) + Napoleon (33) + Muhammad Ali (29) = 94 events');
  assert.equal(report.totalEndings, 56, '53 alt-history endings + 3 canon endings = 56');
  assert.equal(report.issues.length, 0);

  const byCode = Object.fromEntries(report.perStory.map((p) => [p.codename, p]));
  assert.equal(byCode.ATG.events, 32);
  assert.equal(byCode.NAP.events, 33);
  assert.equal(byCode.MAH.events, 29);

  // Negative check: validator MUST catch broken ending link, bad stat key, and chronology regression
  const broken = structuredClone(stories[0]);
  broken.events[1].year = broken.events[0].year - 10;
  broken.events[0].options = [
    {
      id: 'bad-opt',
      label: 'Bad',
      ending: 'nonexistent-ending-id',
      stats: { ['invalid_stat' as 'smart']: 5 },
    },
  ];
  const badIssues = validateStoryPack(broken);
  assert.ok(badIssues.some((i) => i.message.includes('chronology regression')));
  assert.ok(badIssues.some((i) => i.message.includes('unknown stat key')));
  assert.ok(badIssues.some((i) => i.message.includes('missing ending')));
});

test('Phase A3.4: tsbe-sim runs deterministically (9x9 Hex War + calendar + economy + stats-gated endings)', () => {
  const warA = runSeededHexWar(0x0a1e5a0d);
  const warB = runSeededHexWar(0x0a1e5a0d);
  const warDifferentSeed = runSeededHexWar(0x18150618);

  assert.equal(warA.terrain.length, 81, 'Hex War grid must be 9x9 = 81 tiles');
  assert.equal(warA.hashHex, warB.hashHex, 'Same seed must produce bit-exact Hex War hash');
  assert.equal(warA.winner, warB.winner);
  assert.equal(warA.tick, warB.tick);
  assert.deepEqual(warA.units, warB.units);
  assert.notEqual(warA.hashHex, warDifferentSeed.hashHex, 'Different seed must alter Hex War outcome hash');

  // Step deterministic world & apply real Alexander event choice + verify stats-gated ending
  const alexander = loadRealStories()[0];
  let world = createSimWorld(42, 'Alexander', -356);
  const afterSeason = stepSimSeason(world);
  assert.equal(afterSeason.turn, 1);
  assert.equal(afterSeason.season, 1);
  assert.ok(afterSeason.economy.coin > world.economy.coin);

  const firstEventWithOptions = alexander.events.find((e) => (e.options?.length ?? 0) > 0);
  assert.ok(firstEventWithOptions);
  const firstOpt = firstEventWithOptions.options![0];
  world = applyStoryChoice(afterSeason, firstEventWithOptions, firstOpt.id);
  assert.ok(world.visitedEvents.includes(firstEventWithOptions.id));

  // Verify stats-gated ending threshold behavior
  const statGatedEnding = alexander.endings.find((e) => (e.requires?.stats?.length ?? 0) > 0);
  assert.ok(statGatedEnding, 'Alexander pack must include stats-gated endings');
  const lowStatsWorld = createSimWorld(99, 'Alexander', -330);
  lowStatsWorld.stats = { smart: 5, looks: 5, happiness: 5, sadness: 5, fitness: 5 };
  assert.equal(isEndingUnlocked(lowStatsWorld, statGatedEnding), false);

  const highStatsWorld = createSimWorld(99, 'Alexander', -330);
  highStatsWorld.stats = { smart: 99, looks: 99, happiness: 99, sadness: 99, fitness: 99 };
  highStatsWorld.flags = [...(statGatedEnding.requires?.flags ?? [])];
  assert.equal(isEndingUnlocked(highStatsWorld, statGatedEnding), true);

  const resolved = resolveUnlockedEndings(highStatsWorld, alexander);
  assert.ok(resolved.some((e) => e.id === statGatedEnding.id));
});

test('Phase A3.5: Frozen C-ABI v1.0 consistency across Rust, C header, UniFFI UDL, C# P/Invoke & Android Spike', () => {
  const nativeRs = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-native/src/lib.rs'),
    'utf8',
  );
  const nativeH = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-native/include/tsbe_native.h'),
    'utf8',
  );
  const nativeUdl = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-native/src/tsbe_native.udl'),
    'utf8',
  );
  const csharp = fs.readFileSync(
    path.join(ROOT, '_engine/TSBE/core-rust/crates/tsbe-native/bindings/csharp/TsbeNative.cs'),
    'utf8',
  );
  const spikeDoc = fs.readFileSync(path.join(ROOT, '_agent_docs/ANDROID_CSHARP_SPIKE.md'), 'utf8');

  const frozenSymbols = [
    'tsbe_abi_version',
    'tsbe_audio_pull_stereo',
    'tsbe_anim_eval_blend_space_2d',
    'tsbe_content_validate_story_json',
    'tsbe_sim_hex_war_run',
  ];
  for (const sym of frozenSymbols) {
    assert.ok(nativeRs.includes(sym), `tsbe-native/src/lib.rs missing ${sym}`);
    assert.ok(nativeH.includes(sym), `tsbe_native.h missing ${sym}`);
    assert.ok(csharp.includes(sym), `TsbeNative.cs missing ${sym}`);
  }
  assert.ok(nativeUdl.includes('tsbe_abi_version'), 'UniFFI UDL must expose tsbe_abi_version');
  assert.ok(nativeUdl.includes('tsbe_sim_hex_war_run'), 'UniFFI UDL must expose tsbe_sim_hex_war_run');
  assert.ok(spikeDoc.includes('NativeAOT') && spikeDoc.includes('Mono'), 'Android C# spike must evaluate NativeAOT vs Mono');

  // Verify new Phase A3 Terminal commands in WorkbenchBridge
  const wb = new TsbeWorkbenchBridge();
  assert.equal(wb.execTerm('abi').ok, true);
  const hexRes = wb.execTerm('hex-war 0x0a1e5a0d');
  assert.equal(hexRes.ok, true);
  assert.ok(String(hexRes.data?.output).includes('hash=0x'));
  const blendRes = wb.execTerm('blend 0 0.8');
  assert.equal(blendRes.ok, true);
  assert.ok(String(blendRes.data?.output).includes('BlendSpace2D'));
  assert.equal(wb.execTerm('midi').ok, true);
  assert.equal(wb.execTerm('anim-modules').ok, true);
});
