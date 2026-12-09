import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject, createPigWarDemoProject } from '../shared/demoProject';
import { classifyShotEnergy } from './actionChoreography';
import {
  analyzePixelLumaStats,
  autoRepairPlanIssues,
  formatRenderedPixelQaSummary,
  reviewShotPlanFrames,
} from './frameReview';

test('Pig War demo passes 5-point frameReview with 0 errors and zero unexpected lip-sync', () => {
  const pigWar = createPigWarDemoProject();
  assert.ok(pigWar.shotPlan);
  const report = reviewShotPlanFrames(pigWar.shotPlan!, pigWar.timing);
  assert.equal(report.passed, true, report.issues.map((i) => i.message).join(' | '));
  assert.equal(
    report.issues.filter((i) => i.severity === 'error').length,
    0,
    `Unexpected errors: ${JSON.stringify(report.issues)}`
  );
  assert.ok(report.sampledFrames >= pigWar.shotPlan!.shots.length * 3);
  assert.equal(
    report.issues.some((i) => i.code === 'UNEXPECTED_LIPSYNC'),
    false,
    'Narrator-only Pig War demo must never trigger talkMouth lip-sync'
  );
});

test('classifyShotEnergy distinguishes calm intimate shots from dynamic action shots', () => {
  const pigWar = createPigWarDemoProject();
  const shots = pigWar.shotPlan!.shots;
  const shootShot = shots.find((s) => s.actors.some((a) => a.action === 'shoot'));
  const signShot = shots.find((s) => s.actors.some((a) => a.action === 'sign'));
  assert.ok(shootShot);
  assert.ok(signShot);
  assert.equal(classifyShotEnergy(shootShot!), 'dynamic');
  assert.equal(classifyShotEnergy(signShot!), 'calm');
});

test('frameReview detects terrain clipping & frozen shots and autoRepairPlanIssues fixes them cleanly', () => {
  const pigWar = createPigWarDemoProject();
  const brokenPlan = structuredClone(pigWar.shotPlan!);
  brokenPlan.shots[0] = {
    ...brokenPlan.shots[0],
    cameraMovement: 'push_in',
    camStartPos: [0, -8, 12],
    camEndPos: [0, -8, 12],
    camStartLook: [0, 1.2, 6],
    camEndLook: [0, 1.2, 6],
  };

  const report = reviewShotPlanFrames(brokenPlan, pigWar.timing);
  assert.equal(report.passed, false);
  assert.ok(report.issues.some((i) => i.code === 'TERRAIN_CLIPPING'));

  const repaired = autoRepairPlanIssues(brokenPlan, report);
  const report2 = reviewShotPlanFrames(repaired, pigWar.timing);
  assert.equal(report2.issues.some((i) => i.code === 'TERRAIN_CLIPPING'), false);
});

test('Mountain Man demo passes frameReview with 0 framing or continuity errors across all 12 shots', () => {
  const mm = createMountainManDemoProject();
  const report = reviewShotPlanFrames(mm.shotPlan!, mm.timing);
  assert.equal(report.passed, true, report.issues.map((i) => i.message).join(' | '));
  assert.equal(report.issues.filter((i) => i.severity === 'error').length, 0);
  assert.equal(report.totalShots, 12);
});

test('analyzePixelLumaStats identifies dark, blown, flat, and balanced RGBA buffers', () => {
  const w = 16;
  const h = 16;
  const makeSolid = (r: number, g: number, b: number) => {
    const arr = new Uint8Array(w * h * 4);
    for (let i = 0; i < arr.length; i += 4) {
      arr[i] = r;
      arr[i + 1] = g;
      arr[i + 2] = b;
      arr[i + 3] = 255;
    }
    return arr;
  };

  const dark = analyzePixelLumaStats(makeSolid(8, 10, 14), w, h);
  assert.equal(dark.isDark, true);
  assert.equal(dark.isFlat, true);

  const blown = analyzePixelLumaStats(makeSolid(250, 248, 245), w, h);
  assert.equal(blown.isBlown, true);

  const varied = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      varied[idx] = Math.round((x / w) * 200) + 30;
      varied[idx + 1] = Math.round((y / h) * 180) + 40;
      varied[idx + 2] = 110;
      varied[idx + 3] = 255;
    }
  }
  const healthy = analyzePixelLumaStats(varied, w, h);
  assert.equal(healthy.isDark, false);
  assert.equal(healthy.isBlown, false);
  assert.equal(healthy.isFlat, false);
  assert.ok(healthy.mean > 0.3 && healthy.mean < 0.8);

  const report = reviewShotPlanFrames(createPigWarDemoProject().shotPlan!);
  const summary = formatRenderedPixelQaSummary(report, [healthy]);
  assert.ok(summary.includes('Visual exposure mean='));
});

test('frameReview flags near-identical consecutive camera scales as REPETITIVE_FRAMING and repairs them', () => {
  const pigWar = createPigWarDemoProject();
  const plan = structuredClone(pigWar.shotPlan!);
  plan.shots = plan.shots.slice(0, 3).map((s, idx) => ({
    ...s,
    id: `rep_${idx}`,
    index: idx,
    startFrame: idx * 60,
    endFrame: (idx + 1) * 60,
    cameraMovement: 'push_in',
    camStartPos: [idx * 0.05, 1.05, 21],
    camStartLook: [0, 1.12, 16],
    camEndPos: [0, 1.05, 20.4],
    camEndLook: [0, 1.12, 16],
    fovStart: 40,
    fovEnd: 38,
    crowds: undefined,
    sceneObjects: undefined,
    visualAnalysis: undefined,
    actors: [{ characterId: plan.characters[0].id, view: 'front', x: 0, z: 16, mode: 'stand', expression: 'calm' }],
  }));

  const report = reviewShotPlanFrames(plan, null);
  assert.ok(report.issues.some((i) => i.code === 'REPETITIVE_FRAMING'));

  const repaired = autoRepairPlanIssues(plan, report);
  const report2 = reviewShotPlanFrames(repaired, null);
  assert.equal(report2.issues.some((i) => i.code === 'REPETITIVE_FRAMING'), false);
});

test('autoRepairPlanIssues resolves HORIZON_OUT_OF_LOWER_HALF across hilly mountain terrain, TERRAIN_CLIPPING, and actorless shots', () => {
  const mm = createMountainManDemoProject();
  const baseChar = mm.shotPlan!.characters[0];
  const plan = {
    ...structuredClone(mm.shotPlan!),
    usesMountainManDemo: false,
    biome: 'mountain_village' as const,
    shots: [
      {
        ...structuredClone(mm.shotPlan!.shots[0]),
        id: 'hill_horizon_actor',
        index: 0,
        startFrame: 0,
        endFrame: 90,
        narration: 'Across the steep mountain pass the lone traveler presses on.',
        environment: 'mountain_village' as const,
        shotType: 'medium' as const,
        cameraMovement: 'push_in' as const,
        camStartPos: [0, 3.2, 8.5] as [number, number, number],
        camStartLook: [0, 0.8, 0] as [number, number, number],
        camEndPos: [0, 3.0, 7.2] as [number, number, number],
        camEndLook: [0, 0.7, 0] as [number, number, number],
        crowds: undefined,
        sceneObjects: undefined,
        visualAnalysis: undefined,
        actors: [{ characterId: baseChar.id, view: 'front' as const, x: 0, z: 0, mode: 'stand' as const, expression: 'calm' as const }],
      },
      {
        ...structuredClone(mm.shotPlan!.shots[1]),
        id: 'hill_horizon_actorless',
        index: 1,
        startFrame: 90,
        endFrame: 180,
        narration: 'Silence settles over the ridge.',
        environment: 'mountain_village' as const,
        shotType: 'wide' as const,
        cameraMovement: 'pan' as const,
        camStartPos: [-3, -2, 12] as [number, number, number],
        camStartLook: [0, 1.0, 0] as [number, number, number],
        camEndPos: [3, -2, 12] as [number, number, number],
        camEndLook: [0, 1.0, 0] as [number, number, number],
        crowds: undefined,
        sceneObjects: undefined,
        visualAnalysis: undefined,
        actors: [],
      },
    ],
  };

  const before = reviewShotPlanFrames(plan, null);
  assert.ok(before.issues.some((i) => i.code === 'HORIZON_OUT_OF_LOWER_HALF' || i.code === 'TERRAIN_CLIPPING'));

  const repaired = autoRepairPlanIssues(plan, before, null);
  const after = reviewShotPlanFrames(repaired, null);
  const afterErrors = after.issues.filter((i) => i.severity === 'error');
  assert.equal(afterErrors.length, 0, afterErrors.map((i) => `shot ${i.shotIndex}:${i.code}:${i.message}`).join(' | '));
  // Narration and timing must never be modified
  assert.equal(repaired.shots[0].narration, plan.shots[0].narration);
  assert.equal(repaired.shots[0].startFrame, 0);
  assert.equal(repaired.shots[0].endFrame, 90);
});

test('autoRepairPlanIssues resolves SUBJECT_OUT_OF_FRAME on wide chord-arc sweeps and dolly_smooth walkers', () => {
  const mm = createMountainManDemoProject();
  const baseChar = mm.shotPlan!.characters[0];
  const plan = {
    ...structuredClone(mm.shotPlan!),
    usesMountainManDemo: false,
    biome: 'town_square' as const,
    shots: [
      {
        ...structuredClone(mm.shotPlan!.shots[0]),
        id: 'chord_oof_walk',
        index: 0,
        startFrame: 0,
        endFrame: 120,
        narration: 'He crosses the cobblestone square without looking back.',
        environment: 'town_square' as const,
        shotType: 'medium' as const,
        cameraMovement: 'dolly_smooth' as const,
        camStartPos: [-5.5, 1.2, 5.5] as [number, number, number],
        camStartLook: [-3.5, 1.4, 0] as [number, number, number],
        camEndPos: [5.5, 1.2, 5.5] as [number, number, number],
        camEndLook: [3.5, 1.4, 0] as [number, number, number],
        fovStart: 38,
        fovEnd: 38,
        crowds: undefined,
        sceneObjects: undefined,
        visualAnalysis: undefined,
        actors: [
          {
            characterId: baseChar.id,
            view: 'side' as const,
            x: -3.5,
            z: 0,
            moveToX: 3.5,
            moveToZ: 0,
            mode: 'walk' as const,
            action: 'walk' as const,
            expression: 'calm' as const,
          },
        ],
      },
    ],
  };

  const before = reviewShotPlanFrames(plan, null);
  const repaired = autoRepairPlanIssues(plan, before, null);
  const after = reviewShotPlanFrames(repaired, null);
  const afterErrors = after.issues.filter((i) => i.severity === 'error');
  assert.equal(afterErrors.length, 0, afterErrors.map((i) => `shot ${i.shotIndex}:${i.code}:${i.message}`).join(' | '));
});

test('autoRepairPlanIssues resolves CAPTION_OVERLAPS_CHARACTER on narrated tight framing without editing narration', () => {
  const mm = createMountainManDemoProject();
  const baseChar = mm.shotPlan!.characters[0];
  const originalNarration = 'Every single line spoken over this scene must clear the subtitle safe zones cleanly.';
  const plan = {
    ...structuredClone(mm.shotPlan!),
    usesMountainManDemo: false,
    biome: 'town_square' as const,
    shots: [
      {
        ...structuredClone(mm.shotPlan!.shots[0]),
        id: 'caption_overlap_tight',
        index: 0,
        startFrame: 0,
        endFrame: 90,
        narration: originalNarration,
        environment: 'town_square' as const,
        shotType: 'closeup' as const,
        cameraMovement: 'push_in' as const,
        camStartPos: [0, 1.35, 1.45] as [number, number, number],
        camStartLook: [0, 1.45, 0] as [number, number, number],
        camEndPos: [0, 1.35, 1.38] as [number, number, number],
        camEndLook: [0, 1.45, 0] as [number, number, number],
        fovStart: 30,
        fovEnd: 28,
        crowds: undefined,
        sceneObjects: undefined,
        visualAnalysis: undefined,
        actors: [{ characterId: baseChar.id, view: 'front' as const, x: 0, z: 0, mode: 'stand' as const, expression: 'calm' as const }],
      },
    ],
  };

  const before = reviewShotPlanFrames(plan, null);
  assert.ok(before.issues.some((i) => i.code === 'CAPTION_OVERLAPS_CHARACTER'));

  const repaired = autoRepairPlanIssues(plan, before, null);
  const after = reviewShotPlanFrames(repaired, null);
  const afterErrors = after.issues.filter((i) => i.severity === 'error');
  assert.equal(afterErrors.length, 0, afterErrors.map((i) => `shot ${i.shotIndex}:${i.code}:${i.message}`).join(' | '));
  assert.equal(repaired.shots[0].narration, originalNarration);
  assert.equal(repaired.shots[0].startFrame, 0);
  assert.equal(repaired.shots[0].endFrame, 90);
});

test('autoRepairPlanIssues resolves SUBJECT_TOO_SMALL + HORIZON_OUT_OF_LOWER_HALF on unmarked warship vistas and elevated pull_back shots', () => {
  const pigWar = createPigWarDemoProject();
  const basePlan = structuredClone(pigWar.shotPlan!);
  const baseChar = basePlan.characters[0];

  const brokenPlan = {
    ...basePlan,
    usesMountainManDemo: false,
    biome: 'island_coast' as const,
    shots: [
      {
        ...structuredClone(basePlan.shots[3]),
        id: 'warship_unmarked_wide',
        index: 0,
        startFrame: 0,
        endFrame: 90,
        shotType: 'wide' as const,
        cameraMovement: 'pan_smooth' as const,
        cameraAngle: 'Wide fleet view',
        camStartPos: [3.2, 13.5, 36.5] as [number, number, number],
        camStartLook: [0, 1.5, -16.0] as [number, number, number],
        camEndPos: [-1.6, 12.2, 34.5] as [number, number, number],
        camEndLook: [0, 1.4, -14.0] as [number, number, number],
        visualAnalysis: undefined,
      },
      {
        ...structuredClone(basePlan.shots[0]),
        id: 'pullback_high_camvia',
        index: 1,
        startFrame: 90,
        endFrame: 210,
        environment: 'town_square' as const,
        shotType: 'medium' as const,
        cameraMovement: 'pull_back' as const,
        cameraAngle: 'Medium shot',
        camStartPos: [0, 4.2, 26] as [number, number, number],
        camStartLook: [0, 1.0, 14] as [number, number, number],
        camVia: [1.5, 5.5, 30] as [number, number, number],
        camEndPos: [0, 4.8, 32] as [number, number, number],
        camEndLook: [0, 0.9, 14] as [number, number, number],
        fovStart: 42,
        fovEnd: 46,
        crowds: undefined,
        sceneObjects: undefined,
        visualAnalysis: undefined,
        actors: [{ characterId: baseChar.id, view: 'front' as const, x: 0, z: 14, mode: 'stand' as const, expression: 'calm' as const }],
      },
    ],
  };

  const before = reviewShotPlanFrames(brokenPlan, null);
  assert.ok(before.issues.some((i) => i.code === 'SUBJECT_TOO_SMALL'));
  assert.ok(before.issues.some((i) => i.code === 'HORIZON_OUT_OF_LOWER_HALF'));

  const repaired = autoRepairPlanIssues(brokenPlan, before, null);
  const after = reviewShotPlanFrames(repaired, null);
  const afterErrors = after.issues.filter((i) => i.severity === 'error');
  assert.equal(afterErrors.length, 0, afterErrors.map((i) => `shot ${i.shotIndex}:${i.code}:${i.message}`).join(' | '));
  assert.equal(repaired.shots[0].shotType, 'high_angle');
});

