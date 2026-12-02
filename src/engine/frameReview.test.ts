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
