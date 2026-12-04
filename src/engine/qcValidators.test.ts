import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMountainManDemoProject, createPigWarDemoProject, createSupermarketDemoProject } from '../shared/demoProject';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import type { ShotPlan } from '../shared/types';
import {
  isExplicitMapOrAerialShot,
  measureShotCameraMotion,
  sampleShotFrames,
  validateAnimationContinuity,
  validateCameraFraming,
  validateCameraMotion,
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

  it('samples >=8 frames per shot, flags SUBJECT_OUT_OF_FRAME after >6 consecutive absent frames, and fails unmarked shots <8% height', () => {
    const samples = sampleShotFrames(0, 90);
    assert.ok(samples.length >= 8, `Expected >=8 samples, got ${samples.length}`);

    const motionPlan = baseCleanPlan();
    const motionStats = measureShotCameraMotion(motionPlan, 0);
    assert.ok(motionStats.sampledFrames >= 8, `Expected validateCameraMotion to inspect >=8 frames, got ${motionStats.sampledFrames}`);

    // Actor walks far out of frame (x: 0 -> 10) and stays absent for > 6 consecutive frames -> MUST flag SUBJECT_OUT_OF_FRAME
    const briefExitPlan = baseCleanPlan();
    briefExitPlan.shots[0].endFrame = 70;
    briefExitPlan.totalFrames = 70;
    briefExitPlan.shots[0].camStartPos = [0, 1.05, 19.2];
    briefExitPlan.shots[0].camStartLook = [0, 1.12, 14];
    briefExitPlan.shots[0].camEndPos = [0, 1.05, 18.8];
    briefExitPlan.shots[0].camEndLook = [0, 1.12, 14];
    briefExitPlan.shots[0].actors = [
      { characterId: 'hero', view: 'front', x: 0, z: 14, moveToX: 8.5, moveToZ: 14, mode: 'walk', expression: 'calm' },
    ];
    const oofIssues = validateCameraFraming(briefExitPlan);
    assert.ok(oofIssues.some((i) => i.code === 'SUBJECT_OUT_OF_FRAME' && i.severity === 'error'));

    // Actor exits right at the very end for <= 6 consecutive frames -> MUST NOT flag SUBJECT_OUT_OF_FRAME
    const shortExitPlan = baseCleanPlan();
    shortExitPlan.shots[0].endFrame = 70;
    shortExitPlan.totalFrames = 70;
    shortExitPlan.shots[0].camStartPos = [0, 1.05, 19.2];
    shortExitPlan.shots[0].camStartLook = [0, 1.12, 14];
    shortExitPlan.shots[0].camEndPos = [0, 1.05, 18.8];
    shortExitPlan.shots[0].camEndLook = [0, 1.12, 14];
    shortExitPlan.shots[0].actors = [
      { characterId: 'hero', view: 'front', x: 0, z: 14, moveToX: 1.14, moveToZ: 14, mode: 'walk', expression: 'calm' },
    ];
    const okIssues = validateCameraFraming(shortExitPlan);
    assert.equal(okIssues.some((i) => i.code === 'SUBJECT_OUT_OF_FRAME'), false);

    // Unmarked high shot (cam.pos.y = 14 > 10.5) where hero is ~6% height (< 8%) MUST FAIL
    const unmarkedTinyPlan = baseCleanPlan();
    unmarkedTinyPlan.shots[0].shotType = 'wide';
    unmarkedTinyPlan.shots[0].cameraAngle = 'Distant canyon shot';
    unmarkedTinyPlan.shots[0].camStartPos = [0, 14, 52];
    unmarkedTinyPlan.shots[0].camStartLook = [0, 1.0, 14];
    unmarkedTinyPlan.shots[0].camEndPos = [0, 13.5, 50];
    unmarkedTinyPlan.shots[0].camEndLook = [0, 1.0, 14];
    unmarkedTinyPlan.shots[0].actors = [{ characterId: 'hero', view: 'front', x: 0, z: 14, mode: 'stand', expression: 'calm' }];
    assert.equal(isExplicitMapOrAerialShot(unmarkedTinyPlan.shots[0]), false);
    const tinyIssues = validateCameraFraming(unmarkedTinyPlan);
    assert.ok(tinyIssues.some((i) => i.code === 'SUBJECT_TOO_SMALL' && i.severity === 'error'));

    // Explicitly marked aerial/map shot skips height check cleanly
    unmarkedTinyPlan.shots[0].cameraMovement = 'aerial_reveal';
    unmarkedTinyPlan.shots[0].cameraAngle = 'Aerial map view';
    assert.equal(isExplicitMapOrAerialShot(unmarkedTinyPlan.shots[0]), true);
    const aerialIssues = validateCameraFraming(unmarkedTinyPlan);
    assert.equal(aerialIssues.some((i) => i.code === 'SUBJECT_TOO_SMALL'), false);
    assert.equal(aerialIssues.some((i) => i.code === 'SUBJECT_OUT_OF_FRAME'), false);
    assert.equal(validateCameraMotion(unmarkedTinyPlan).length, 0);

    // Large flat textured background surface (any tall wide backdrop/wall prop >40% behind a small hero) must trigger WALL_DOMINATES_FRAME
    const flatWallPlan = baseCleanPlan();
    flatWallPlan.shots[0].shotType = 'wide';
    flatWallPlan.shots[0].camStartPos = [0, 1.5, 16];
    flatWallPlan.shots[0].camStartLook = [0, 1.8, 4];
    flatWallPlan.shots[0].camEndPos = [0, 1.5, 15.2];
    flatWallPlan.shots[0].camEndLook = [0, 1.8, 4];
    flatWallPlan.shots[0].actors = [
      { characterId: 'hero', view: 'front', x: 0, z: 4, mode: 'stand', expression: 'calm' },
    ];
    flatWallPlan.shots[0].sceneObjects = [
      { id: 'bg_sandy_wall', kind: 'rock_cliff' as never, x: 0, z: 0, scale: 6 },
    ];
    const flatWallIssues = validateCameraFraming(flatWallPlan);
    assert.ok(flatWallIssues.some((i) => i.code === 'WALL_DOMINATES_FRAME' && i.severity === 'error'));
  });
});
