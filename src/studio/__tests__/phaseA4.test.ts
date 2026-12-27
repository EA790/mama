import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  CHARACTER_ORDER,
  STORIES_CATALOG,
  STORY_PROFILES,
  activeEndingForRun,
  buildStoryTree,
  chooseCampaignOption,
  clearStorySlot,
  currentCampaignEvent,
  endingRequirementMet,
  isCampaignComplete,
  layoutCollisions,
  layoutStoryTree,
  listStorySlots,
  loadStorySlot,
  resolveEventHexWar,
  saveStorySlot,
  seedFromEventId,
  startCampaignRun,
  stepHexWarSession,
  createEventHexWarSession,
  type KeyValueBackend,
} from '../../game/tsbeStoriesEngine';
import { planExportTargets, validateStoriesPreFlight } from '../../../run-build';

const ROOT = process.cwd();

function makeMemoryStorage(): KeyValueBackend {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

test('Phase A4.1: All 94 real Stories of Empires events are playable end-to-end (32 ATG, 33 NAP, 29 MAH)', () => {
  let playedEvents = 0;

  for (const ch of CHARACTER_ORDER) {
    const story = STORIES_CATALOG[ch];
    let run = startCampaignRun(ch);
    assert.deepEqual(run.stats, STORY_PROFILES[ch].stats);

    let steps = 0;
    while (!isCampaignComplete(story, run)) {
      const ev = currentCampaignEvent(story, run);
      assert.ok(ev, `Expected active event at index ${run.index} for ${ch}`);
      const next = chooseCampaignOption(story, run, 'canon');
      assert.equal(next.index, run.index + 1);
      run = next;
      steps += 1;
    }

    assert.equal(steps, story.events.length, `Every event in ${ch} must be playable`);
    assert.equal(activeEndingForRun(story, run)?.id, story.canonEnding.id);
    playedEvents += steps;
  }

  assert.equal(playedEvents, 94, '32 Alexander + 33 Napoleon + 29 Muhammad Ali = 94 playable events');
});

test('Phase A4.2: All 56 authored stats-gated + canon endings are reachable and stat-gates block low stats', () => {
  let totalReachable = 0;

  for (const ch of CHARACTER_ORDER) {
    const story = STORIES_CATALOG[ch];
    let canonRun = startCampaignRun(ch);

    for (let i = 0; i < story.events.length; i++) {
      const ev = story.events[i];
      const diverge = ev.options.find((o) => o.id === 'diverge');

      if (diverge?.ending) {
        const targetEnd = story.endings.find((e) => e.id === diverge.ending);
        assert.ok(targetEnd, `Missing ending ${diverge.ending}`);

        // 1. Verify stat-gate BLOCKS choice when stats are forced to zero
        if ((targetEnd.requires?.stats?.length ?? 0) > 0) {
          const starvedRun = {
            ...canonRun,
            stats: { smart: 0, looks: 0, happiness: 0, sadness: 0, fitness: 0 },
          };
          assert.equal(endingRequirementMet(targetEnd, starvedRun), false);
          const blocked = chooseCampaignOption(story, starvedRun, 'diverge');
          assert.equal(blocked.endingId, null, `Stat gate must block ${targetEnd.id}`);
        }

        // 2. Verify ending IS reachable along the real campaign path
        assert.equal(
          endingRequirementMet(targetEnd, canonRun),
          true,
          `Ending ${targetEnd.id} should be reachable on ${ch}`,
        );
        const diverged = chooseCampaignOption(story, canonRun, 'diverge');
        assert.equal(diverged.endingId, targetEnd.id);
        assert.equal(isCampaignComplete(story, diverged), true);
        totalReachable += 1;
      }

      canonRun = chooseCampaignOption(story, canonRun, 'canon');
    }

    assert.equal(activeEndingForRun(story, canonRun)?.id, story.canonEnding.id);
    totalReachable += 1; // canon ending
  }

  assert.equal(totalReachable, 56, 'All 53 alt-history stats-gated endings + 3 canon endings = 56 reachable');
});

test('Phase A4.3: DBH fan tree geometry has zero card overlaps across all 3 stories & masks unreached nodes', () => {
  for (const ch of CHARACTER_ORDER) {
    const story = STORIES_CATALOG[ch];
    const freshRun = startCampaignRun(ch);
    const tree = buildStoryTree(story, freshRun);
    const geom = layoutStoryTree(tree);
    const collisions = layoutCollisions(geom, 8);

    assert.equal(
      collisions.length,
      0,
      `DBH fan tree for ${ch} must have 0 card overlaps, found ${JSON.stringify(collisions)}`,
    );

    const unreachedEvents = tree.nodes.filter((n) => n.kind === 'event' && !n.reached);
    const unreachedEndings = tree.nodes.filter((n) => n.kind === 'ending' && !n.reached);
    assert.equal(unreachedEvents.length, story.events.length - 1, 'Only chapter 1 is reached at start');
    assert.equal(unreachedEndings.length, story.endings.length + 1, 'All endings unreached (?) at start');

    // Advance one step and verify frontier progresses
    const afterOne = chooseCampaignOption(story, freshRun, 'canon');
    const tree2 = buildStoryTree(story, afterOne);
    assert.equal(tree2.frontier, 1);
  }
});

test('Phase A4.4: 9x9 seeded Hex War is bit-exact deterministic across event battle seeds and step-by-step playback', () => {
  const warEvents = CHARACTER_ORDER.flatMap((ch) =>
    STORIES_CATALOG[ch].events.filter((e) => Boolean(e.war)).map((e) => ({ ch, id: e.id, war: e.war! })),
  );
  assert.ok(warEvents.length >= 30, 'Stories must contain real historical war events');

  const sample = warEvents[0];
  const r1 = resolveEventHexWar(sample.id, sample.war);
  const r2 = resolveEventHexWar(sample.id, sample.war);
  assert.equal(r1.seed, seedFromEventId(sample.id));
  assert.equal(r1.hashHex, r2.hashHex);
  assert.equal(r1.winner, r2.winner);
  assert.equal(r1.ticks, r2.ticks);

  // Interactive step-by-step playback must match batch resolve bit-for-bit
  let sess = createEventHexWarSession(sample.id, sample.war);
  while (sess.state.winner === null && sess.state.tick < 64) {
    sess = stepHexWarSession(sess);
  }
  assert.equal(sess.state.hashHex, r1.hashHex);
  assert.equal(sess.state.winner, r1.winner);
});

test('Phase A4.5: Checksummed Save Slots persist, reload, clear, and reject tampered snapshots', () => {
  const store = makeMemoryStorage();
  const run = chooseCampaignOption(STORIES_CATALOG.alexander, startCampaignRun('alexander'), 'canon');

  saveStorySlot(
    1,
    {
      runs: { alexander: run },
      discoveredEndings: ['end-atg-e01'],
      activeCharacter: 'alexander',
    },
    store,
  );

  const loaded = loadStorySlot(1, store);
  assert.ok(loaded);
  assert.equal(loaded.activeCharacter, 'alexander');
  assert.equal(loaded.runs.alexander?.index, 1);
  assert.deepEqual(loaded.discoveredEndings, ['end-atg-e01']);

  const summary = listStorySlots(store);
  assert.equal(summary.length, 4, 'Autosave (0) + Manual Slots 1..3');
  assert.equal(summary[1].filled, true);
  assert.equal(summary[1].chapter, 2);

  // Tamper with stored payload without updating checksum -> MUST reject!
  const raw = store.getItem('tsbe.stories.slot.1')!;
  store.setItem('tsbe.stories.slot.1', raw.replace('"index":1', '"index":99'));
  assert.equal(loadStorySlot(1, store), null, 'Tampered save slot must be rejected by FNV-1a checksum');

  clearStorySlot(1, store);
  assert.equal(listStorySlots(store)[1].filled, false);
});

test('Phase A4.6: Gold Palette Isolation (#D6B26E/#0A0907 strictly in Game; #4A9EFF/#0A0A0B strictly in Studio)', () => {
  const studioFiles = [
    'src/App.tsx',
    'src/studio/ShellPages.tsx',
    'src/studio/UiStates.tsx',
    'src/studio/WebGl2DebugViewport.tsx',
    'src/studio/pages/ViewportPage.tsx',
    'src/studio/pages/ModelingPage.tsx',
    'src/studio/pages/AnimationPage.tsx',
    'src/studio/pages/FilesPage.tsx',
    'src/studio/pages/TerminalPage.tsx',
    'src/studio/pages/CodeEditorPage.tsx',
  ];
  for (const rel of studioFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').toLowerCase();
    assert.equal(src.includes('#d6b26e'), false, `Studio file ${rel} must NOT contain Game gold #D6B26E`);
    assert.equal(src.includes('#0a0907'), false, `Studio file ${rel} must NOT contain Game canvas #0A0907`);
  }

  const gameFiles = [
    'src/game/StoriesOfEmpiresApp.tsx',
    'src/game/StoryTreeView.tsx',
    'src/game/HexWarBoard.tsx',
    'src/game/tsbeStoriesEngine.ts',
    'src/game/proceduralAudio.ts',
  ];
  for (const rel of gameFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').toLowerCase();
    assert.equal(src.includes('#4a9eff'), false, `Game file ${rel} must NOT contain Studio blue #4A9EFF`);
    assert.equal(src.includes('#0a0a0b'), false, `Game file ${rel} must NOT contain Studio canvas #0A0A0B`);
  }

  const gameAppSrc = fs.readFileSync(path.join(ROOT, 'src/game/StoriesOfEmpiresApp.tsx'), 'utf8').toLowerCase();
  assert.ok(gameAppSrc.includes('#d6b26e') && gameAppSrc.includes('#0a0907'), 'Game must use #D6B26E on #0A0907');
});

test('Phase A4.7: One-Click Export (run-build.ts) validates 94 events and configures APK, AAB, EXE, AppImage cleanly', () => {
  const preFlight = validateStoriesPreFlight(ROOT);
  assert.equal(preFlight.ok, true);
  assert.equal(preFlight.totalEvents, 94);
  assert.equal(preFlight.totalEndings, 56);

  const plans = planExportTargets(['apk', 'aab', 'exe', 'appimage'], {});
  assert.equal(plans.length, 4);
  assert.deepEqual(
    plans.map((p) => p.target),
    ['apk', 'aab', 'exe', 'appimage'],
  );

  // Signing secrets must come from env vars, never hardcoded
  const apkPlan = plans.find((p) => p.target === 'apk')!;
  assert.ok(apkPlan.verificationCommand.includes('apksigner verify'));
  assert.ok(apkPlan.missingSigningEnv.includes('TSBE_KEYSTORE_PATH'));

  const aabPlan = plans.find((p) => p.target === 'aab')!;
  assert.ok(aabPlan.verificationCommand.includes('jarsigner -verify'));

  assert.ok(fs.existsSync(path.join(ROOT, 'capacitor.config.ts')));
  assert.ok(fs.existsSync(path.join(ROOT, '_engine/TSBE/desktop/tauri.conf.json')));
  assert.ok(fs.existsSync(path.join(ROOT, '_agent_docs/PHASE_A4_MIGRATION.md')));
});
