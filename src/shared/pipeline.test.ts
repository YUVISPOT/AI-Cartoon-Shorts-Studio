import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject } from './demoProject';
import {
  buildMasterTimeline,
  computeElevenStageSummary,
  diffSceneCache,
  exportTimingsJson,
  parseTimingsJson,
  resolveSpriteCellKey,
} from './pipeline';
import { compileShotPlanFrameState } from '../engine/storyCompiler';

test('diffSceneCache invalidates only edited scene k without dirtying clean scenes', () => {
  const project = createMountainManDemoProject();
  assert.ok(project.shotPlan && project.shotPlan.shots.length >= 3);

  const initial = diffSceneCache(project, []).records.map((r) => ({
    ...r,
    status: 'clean' as const,
    renderedFramesCount: r.expectedFramesCount,
  }));

  // Modify only shot index 1 narration & camera focal movement
  const edited = structuredClone(project);
  edited.shotPlan!.shots[1].narration = 'Dashrath carved day after day by the rocky ridge.';
  edited.shotPlan!.shots[1].cameraMovement = 'dolly';

  const diff = diffSceneCache(edited, initial);
  assert.deepEqual(diff.dirtySceneIndices, [1]);
  assert.ok(diff.cleanSceneIndices.includes(0));
  assert.ok(diff.cleanSceneIndices.includes(2));
  assert.equal(diff.records[1].status, 'stale');
  assert.equal(diff.records[0].status, 'clean');
});

test('exportTimingsJson and parseTimingsJson preserve word timestamps and mark imported_json engine', () => {
  const project = createMountainManDemoProject();
  const sampleWords = [
    { word: 'One', start: 0.1, end: 0.35, f: 3 },
    { word: 'man', start: 0.36, end: 0.65, f: 11 },
    { word: 'spent', start: 0.66, end: 1.05, f: 20 },
  ];
  project.timing = {
    ...project.timing!,
    words: sampleWords,
    alignmentEngine: 'whisper',
  };
  const timeline = buildMasterTimeline(project);
  const exported = exportTimingsJson(project.timing, timeline, project.title);
  assert.equal(exported.words.length, 3);

  const reimported = parseTimingsJson(exported, 'One man spent twenty years.', 30);
  assert.equal(reimported.alignmentEngine, 'imported_json');
  assert.equal(reimported.words.length, 3);
  assert.equal(reimported.words[1].word, 'man');
  assert.ok(reimported.frames > 0);
});

test('strict lip-sync rule: narrator-only shots produce zero speaking mouth open values', () => {
  const project = createMountainManDemoProject();
  const plan = structuredClone(project.shotPlan!);
  // Ensure shot 0 is pure narration with no speakerId or dialogue
  plan.shots[0].speakerId = undefined;
  plan.shots[0].dialogue = undefined;
  plan.dialogue = [];

  const tl = buildMasterTimeline({ ...project, shotPlan: plan });
  assert.ok(tl);
  assert.deepEqual(tl.scenes[0].lipSyncActorIds, []);

  const midFrame = Math.floor((plan.shots[0].startFrame + plan.shots[0].endFrame) / 2);
  const frameState = compileShotPlanFrameState(plan, midFrame, project.timing);
  for (const actor of frameState.actors) {
    assert.ok(
      !actor.opts?.talkMouth || actor.opts.talkMouth === 'dash',
      `Narrator-only shot must keep actor ${actor.id} mouth closed, got ${actor.opts?.talkMouth}`
    );
  }

  // Now attach a spoken line with explicit speakerId on shot 1
  const speakerCharId = plan.shots[1].actors[0]?.characterId;
  assert.ok(speakerCharId);
  const startSec = plan.shots[1].startFrame / (plan.fps || 30);
  const endSec = plan.shots[1].endFrame / (plan.fps || 30);
  plan.shots[1].speakerId = speakerCharId;
  plan.shots[1].dialogue = 'We cut through the mountain today!';
  plan.dialogue = [
    {
      id: 'dlg-1',
      speakerId: speakerCharId,
      text: 'We cut through the mountain today!',
      startSec,
      endSec,
      words: [{ word: 'mountain', start: startSec + 0.2, end: endSec - 0.1 }],
    },
  ];
  const tlWithDlg = buildMasterTimeline({ ...project, shotPlan: plan });
  assert.ok(tlWithDlg);
  assert.deepEqual(tlWithDlg.scenes[1].lipSyncActorIds, [speakerCharId]);
});

test('computeElevenStageSummary tracks AUTO vs REVIEW gates cleanly', () => {
  const project = createMountainManDemoProject();
  project.analysis = {
    analyzedAt: new Date().toISOString(),
    eraLabel: '1960s Rural Bihar',
    countryRegion: 'India',
    setting: 'Rocky mountain pass',
    recommendedBiome: 'mountain_village',
    timeOfDay: 'day',
    weather: 'clear',
    mood: 'determined',
    characters: [],
    crowdRequirements: [],
    keyProps: ['hammer', 'chisel'],
    vehicles: [],
    buildings: [],
    visualActionBeats: [],
  };
  project.research = {
    researchedAt: new Date().toISOString(),
    isGrounded: false,
    eraSummary: '1960s',
    countryRegion: 'India',
    architectureNotes: '',
    clothingNotes: '',
    vehicleNotes: '',
    propNotes: '',
    lightingWeatherNotes: '',
    verifiedFacts: [],
    artisticInterpretations: [],
    groundingSources: [],
    characterReferences: [],
  };
  project.lookDev = {
    generatedAt: new Date().toISOString(),
    status: 'pending',
    approvedSceneIndices: [],
    items: [
      {
        id: 'ld-1',
        category: 'scene_lookdev',
        title: 'Scene 1 Preview',
        sceneIndex: 0,
        imageUrl: '/api/projects/x/lookdev/s1.png',
        rendererLabel: 'blender',
        generatedAt: new Date().toISOString(),
      },
    ],
  };

  const paused = computeElevenStageSummary(project, {
    mode: 'review',
    pausedAtGate: 'look_development',
  });
  assert.equal(paused.mode, 'review');
  assert.equal(paused.pausedAtGate, 'look_development');
  const lookStage = paused.stages.find((s) => s.key === 'look_development');
  assert.equal(lookStage?.status, 'awaiting_approval');

  // Resolve sprite sheet cell mapping cleanly for speaking vs neutral states
  assert.equal(resolveSpriteCellKey({ view: 'front', talkMouth: 'open' }), 'front_talk');
  assert.equal(resolveSpriteCellKey({ view: 'side', mode: 'walk', walkPhase: 0.4 }), 'side_walk_1');
});
