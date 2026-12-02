import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMountainManDemoProject, createPigWarDemoProject, createSupermarketDemoProject } from '../shared/demoProject';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import type { ShotPlan } from '../shared/types';
import {
  validateAnimationContinuity,
  validateCameraFraming,
  validateSceneGeometry,
  validateShotPlanQuality,
} from './qcValidators';

function baseCleanPlan(): ShotPlan {
  return {
    biome: 'town_square',
    fps: 30,
    totalFrames: 90,
    twistFrame: 45,
    musicMood: 'brass_parade',
    characters: [
      { id: 'hero', name: 'Hero', role: 'Lead', seed: 1, outfitKey: 'hero', outfit: { jacket: '#2563eb' } },
      { id: 'friend', name: 'Friend', role: 'Sidekick', seed: 2, outfitKey: 'friend', outfit: { jacket: '#16a34a' } },
    ],
    shots: [
      {
        id: 's0',
        index: 0,
        title: 'Clean Establishing',
        startFrame: 0,
        endFrame: 90,
        narration: 'Two friends meet in the plaza away from the fountain.',
        sceneDescription: 'Clean town plaza meeting.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'medium two-shot',
        cameraMovement: 'push_in',
        camStartPos: [-2.4, 1.05, 19.2],
        camStartLook: [-0.2, 1.12, 14],
        camEndPos: [-1.8, 1.05, 18.8],
        camEndLook: [-0.2, 1.12, 14],
        fovStart: 42,
        fovEnd: 40,
        actors: [
          { characterId: 'hero', view: 'front', x: -1.1, z: 14, mode: 'stand', dirX: 0.4, action: 'wave', expression: 'smile' },
          { characterId: 'friend', view: 'front', x: 1.1, z: 14, mode: 'stand', dirX: -0.4, action: 'idle', expression: 'calm' },
        ],
        sceneObjects: [{ id: 'crate_ok', kind: 'crate', x: 2.8, z: 14.5 }],
        sfxCues: [],
      },
    ],
  };
}

describe('Automated Quality Control Validators', () => {
  it('passes a cleanly staged 3D plan with zero blocking errors', () => {
    const report = validateShotPlanQuality(baseCleanPlan());
    assert.equal(report.passed, true, `Expected pass, got errors: ${JSON.stringify(report.issues.filter((i) => i.severity === 'error'))}`);
    assert.equal(report.blockingErrorCount, 0);
  });

  it('catches overlapping actors and floating/obstacle props in Scene Validator', () => {
    const broken = baseCleanPlan();
    broken.shots[0].actors[1].x = -1.05; // overlap with hero at -1.1
    broken.shots[0].sceneObjects = [
      { id: 'floating_crate', kind: 'crate', x: 3.0, y: 2.5, z: 14 },
      { id: 'fountain_crate', kind: 'crate', x: 0.2, z: 8.1 }, // inside town_square fountain
    ];
    const issues = validateSceneGeometry(broken);
    assert.ok(issues.some((i) => i.code === 'ACTOR_OVERLAP'));
    assert.ok(issues.some((i) => i.code === 'FLOATING_OBJECT'));
    assert.ok(issues.some((i) => i.code === 'OBJECT_OBSTACLE_COLLISION'));
  });

  it('catches cut-off head and wall intersection in Camera Validator', () => {
    const broken = baseCleanPlan();
    // Place camera way too close and low looking at feet so top of head exceeds +1.0 NDC
    broken.shots[0].camStartPos = [0, 1.0, 15.6];
    broken.shots[0].camStartLook = [0, 0.2, 14.0];
    broken.shots[0].camEndPos = [0, 1.0, 15.6];
    broken.shots[0].camEndLook = [0, 0.2, 14.0];
    // Add wall hit shot
    broken.shots.push({
      ...broken.shots[0],
      id: 's1',
      index: 1,
      title: 'Camera In Fountain',
      startFrame: 90,
      endFrame: 150,
      camStartPos: [0, 1.2, 8.0],
      camEndPos: [0, 1.2, 8.0],
      camStartLook: [0, 1.2, 14.0],
      camEndLook: [0, 1.2, 14.0],
    });
    const issues = validateCameraFraming(broken);
    assert.ok(issues.some((i) => i.code === 'HEAD_CUTOFF'));
    assert.ok(issues.some((i) => i.code === 'CAMERA_WALL_INTERSECTION'));
  });

  it('catches treadmill walk and teleportation jumps while keeping cartoon exaggeration non-blocking', () => {
    const plan = baseCleanPlan();
    plan.shots[0].actors[0].mode = 'walk'; // walks for 3s without moveTo displacement
    plan.shots[0].actors[1].action = 'laugh';
    plan.shots[0].actors[1].steamEars = true;
    plan.shots[0].emotion = 'comedy';
    const animIssues = validateAnimationContinuity(plan);
    assert.ok(animIssues.some((i) => i.code === 'TREADMILL_WALK'));
    const report = validateShotPlanQuality(plan);
    const comedyInfo = report.issues.find((i) => i.cartoonExaggeration);
    assert.ok(comedyInfo && comedyInfo.severity !== 'error', 'cartoon exaggeration must never fail QC');
  });

  it('passes Mountain Man, Pig War, and Supermarket demos on framing & QC checks while rejecting synthetic cliff domination', () => {
    const mm = createMountainManDemoProject();
    const mmReport = validateShotPlanQuality(mm.shotPlan!);
    assert.equal(mmReport.passed, true, `Mountain Man demo QC errors: ${JSON.stringify(mmReport.issues.filter((i) => i.severity === 'error'))}`);
    assert.equal(mmReport.blockingErrorCount, 0);

    const badWallPlan = baseCleanPlan();
    badWallPlan.biome = 'mountain_village';
    badWallPlan.shots[0].environment = 'mountain_village';
    badWallPlan.shots[0].terrainProgress = 0;
    badWallPlan.shots[0].actors = [{ characterId: 'hero', view: 'side', x: 0.25, z: 18, mode: 'stand', expression: 'stubborn' }];
    badWallPlan.shots[0].camStartPos = [0.25, 2.5, 28];
    badWallPlan.shots[0].camStartLook = [0.25, 4.0, 12];
    badWallPlan.shots[0].camEndPos = [0.25, 2.5, 27];
    badWallPlan.shots[0].camEndLook = [0.25, 4.0, 12];
    const wallReport = validateShotPlanQuality(badWallPlan);
    assert.equal(wallReport.passed, false);
    assert.ok(wallReport.issues.some((i) => i.code === 'WALL_DOMINATES_FRAME' && i.severity === 'error'));

    const pw = createPigWarDemoProject();
    const pwReport = validateShotPlanQuality(pw.shotPlan!);
    assert.equal(pwReport.categories.length, 3);
    assert.equal(pwReport.blockingErrorCount, 0, `Pig War demo QC errors: ${JSON.stringify(pwReport.issues.filter((i) => i.severity === 'error'))}`);

    const sm = createSupermarketDemoProject();
    const smReport = validateShotPlanQuality(sm.shotPlan!);
    assert.equal(smReport.categories.length, 3);
    assert.equal(smReport.blockingErrorCount, 0, `Supermarket demo QC errors: ${JSON.stringify(smReport.issues.filter((i) => i.severity === 'error'))}`);
    for (let i = 0; i < sm.shotPlan!.shots.length; i++) {
      const s = sm.shotPlan!.shots[i];
      const st = compileShotPlanFrameForShotIndex(sm.shotPlan!, i, Math.round((s.startFrame + s.endFrame) * 0.5));
      for (const act of st.actors) {
        assert.equal(act.rigMode, '2d', `Expected strictly 2D actor rigMode for ${act.id}`);
      }
    }
  });
});
