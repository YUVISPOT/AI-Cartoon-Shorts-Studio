import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMyPlan } from '../../scripts/my-plan';
import type { ShotPlan } from '../shared/types';
import { QA_FIX_ACTION_TYPES } from '../shared/previewQaTypes';
import { computeShotSamplePoints, runLayerADeterministicChecks } from './previewQaLayerA';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeCleanSingleShotPlan(): ShotPlan {
  const base = cloneJson(buildMyPlan());
  const shot0 = {
    ...base.shots[0],
    id: 'shot_clean_0',
    index: 0,
    startFrame: 0,
    endFrame: 90,
    narration: 'Victor Lustig walked down the street.',
    sceneDescription: 'Victor Lustig stands in a Paris street.',
    shotType: 'medium' as const,
    cameraAngle: 'Medium shot',
    cameraMovement: 'push_in' as const,
    camStartPos: [0, 1.4, 15.2] as [number, number, number],
    camStartLook: [0, 1.5, 10] as [number, number, number],
    camEndPos: [0, 1.4, 14.1] as [number, number, number],
    camEndLook: [0, 1.5, 10] as [number, number, number],
    fovStart: 40,
    fovEnd: 37,
    actors: [
      {
        characterId: 'lustig',
        view: 'front' as const,
        x: 0,
        z: 10,
        mode: 'stand' as const,
        action: 'idle' as const,
        expression: 'smile' as const,
        armL: 'hang' as const,
        armR: 'hang' as const,
      },
    ],
    crowds: [],
    sceneObjects: [{ id: 'tower_bg', kind: 'eiffel_tower' as const, x: 4.0, z: -38, scale: 1.0 }],
  };
  return {
    ...base,
    totalFrames: 90,
    shots: [shot0],
  };
}

describe('Preview QA Layer A — deterministic validators & calibration', () => {
  it('computes exact 5 sample points (start, 25%, 50%, 75%, end) per shot', () => {
    const pts = computeShotSamplePoints({ startFrame: 100, endFrame: 200 });
    assert.deepEqual(
      pts.map((p) => p.label),
      ['start', '25%', '50%', '75%', 'end']
    );
    assert.deepEqual(
      pts.map((p) => p.frame),
      [100, 125, 150, 174, 199]
    );
  });

  it('produces valid {shotIndex, frame, severity, code, evidence, fixAction} entries on every issue', () => {
    const plan = buildMyPlan();
    const report = runLayerADeterministicChecks(plan);
    assert.ok(report.checksRun.length >= 10);
    assert.ok(report.issues.length > 0);
    for (const issue of report.issues) {
      assert.equal(typeof issue.shotIndex, 'number');
      assert.equal(typeof issue.frame, 'number');
      assert.ok(issue.severity === 'error' || issue.severity === 'warning');
      assert.equal(typeof issue.code, 'string');
      assert.ok(issue.evidence.length > 5);
      assert.equal(QA_FIX_ACTION_TYPES.has(issue.fixAction.type), true);
    }
  });

  it('Calibration 1: flags 120 soldiers injected into every shot of a non-military plan', () => {
    const plan = cloneJson(buildMyPlan());
    for (let i = 0; i < plan.shots.length; i++) {
      plan.shots[i].crowds = [
        {
          id: `bad_army_${i}`,
          label: 'Marching Regiment (120 soldiers)',
          faction: 'american',
          role: 'soldier',
          formation: 'march_column',
          scaleCategory: 'army',
          count: 120,
          originX: 0,
          originZ: 6,
          mode: 'march',
          prop: 'rifle',
        },
      ];
    }
    const report = runLayerADeterministicChecks(plan);
    const crowdShotsFlagged = new Set(
      report.issues
        .filter((x) => x.code === 'CROWD_OUTFIT_ROLE_MISMATCH')
        .map((x) => x.shotIndex)
    );
    assert.equal(crowdShotsFlagged.size, plan.shots.length);
  });

  it('Calibration 2: flags giant newspaper covering the primary character face', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].narration = 'He read a newspaper.';
    plan.shots[0].sceneObjects = [
      {
        id: 'giant_paper',
        kind: 'newspaper',
        label: 'EIFFEL RUST SCANDAL',
        x: 0,
        z: 11.4, // directly between actor (z=10) and camera (z=15.2 -> 14.1)
        scale: 3.4,
      },
    ];
    const report = runLayerADeterministicChecks(plan);
    const faceOrOcc = report.issues.filter(
      (x) => x.code === 'FACE_HIDDEN' || x.code === 'OBJECT_OCCLUDES_ACTOR'
    );
    assert.ok(faceOrOcc.length > 0);
    assert.equal(faceOrOcc[0].fixAction.type, 'object.move');
  });

  it('Calibration 3: flags primary character missing / out of frame at the end of a shot', () => {
    const plan = makeCleanSingleShotPlan();
    // Move actor well off-frame right only at the end sample frame
    plan.shots[0].actors[0] = {
      ...plan.shots[0].actors[0],
      mode: 'run',
      x: 0.2,
      z: 10,
      moveToX: 16,
      moveToZ: 10,
    };
    const report = runLayerADeterministicChecks(plan);
    const oof = report.issues.filter((x) => x.code === 'PRIMARY_ACTOR_OUT_OF_FRAME');
    assert.ok(oof.length > 0);
    assert.ok(oof[0].frame > 0);
  });

  it('flags crowd member covering > 15% of primary actor box', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].narration = 'He met civilians on the street.';
    plan.shots[0].crowds = [
      {
        id: 'blocker_crowd',
        label: 'street pedestrians',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        count: 1,
        originX: 0,
        originZ: 11.6, // directly between actor (10) and camera (14.1)
        mode: 'stand',
      },
    ];
    const report = runLayerADeterministicChecks(plan);
    const crowdOcc = report.issues.filter((x) => x.code === 'CROWD_OCCLUDES_ACTOR');
    assert.ok(crowdOcc.length > 0);
  });

  it('flags civilians dressed in military uniforms / holding rifles', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].crowds = [
      {
        id: 'civilian_uniforms',
        label: 'scrap dealers',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        count: 5,
        originX: 2.5,
        originZ: 10,
        mode: 'stand',
        prop: 'rifle',
        outfit: { hat: 'shako_tall', rifle: true },
      },
    ];
    const report = runLayerADeterministicChecks(plan);
    const roleMismatch = report.issues.filter((x) => x.code === 'CROWD_OUTFIT_ROLE_MISMATCH');
    assert.ok(roleMismatch.length > 0);
    assert.equal(roleMismatch[0].fixAction.type, 'crowd.changeRole');
  });

  it('flags caption overlapping primary actor face when actor fills frame vertically', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].shotType = 'extreme_closeup';
    plan.shots[0].cameraAngle = 'Extreme close-up';
    // Tight extreme close-up on face so both upper and lower caption bands intersect the face box
    plan.shots[0].camStartPos = [0, 1.55, 11.0];
    plan.shots[0].camStartLook = [0, 1.50, 10];
    plan.shots[0].camEndPos = [0, 1.55, 10.95];
    plan.shots[0].camEndLook = [0, 1.50, 10];
    plan.shots[0].fovStart = 30;
    plan.shots[0].fovEnd = 28;
    const report = runLayerADeterministicChecks(plan);
    const capFace = report.issues.filter((x) => x.code === 'CAPTION_OVERLAPS_FACE');
    assert.ok(capFace.length > 0);
  });

  it('flags no camera motion when pixel diff frame 0 -> frame 4 is zero and camera is static', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].cameraMovement = 'static';
    plan.shots[0].camEndPos = [...plan.shots[0].camStartPos];
    plan.shots[0].fovEnd = plan.shots[0].fovStart;
    const pixelDiffsByShot = new Map([
      [0, { frame0: 0, frame4: 89, meanAbsDiff: 0.0004, changedFraction: 0.001, maxChannelDiff: 0.02 }],
    ]);
    const report = runLayerADeterministicChecks(plan, { pixelDiffsByShot });
    const noMotion = report.issues.filter((x) => x.code === 'NO_CAMERA_MOTION');
    assert.ok(noMotion.length > 0);
    assert.equal(noMotion[0].fixAction.type, 'camera.pushIn');
  });

  it('flags consecutive identical shot size and consecutive identical pose', () => {
    const base = makeCleanSingleShotPlan();
    const s0 = base.shots[0];
    const s1 = {
      ...cloneJson(base.shots[0]),
      id: 'shot_clean_1',
      index: 1,
      startFrame: 90,
      endFrame: 180,
    };
    const twoShotPlan: ShotPlan = {
      ...base,
      totalFrames: 180,
      shots: [s0, s1],
    };
    const report = runLayerADeterministicChecks(twoShotPlan);
    assert.equal(
      report.issues.some((x) => x.code === 'CONSECUTIVE_IDENTICAL_SHOT_SIZE'),
      true
    );
    assert.equal(
      report.issues.some((x) => x.code === 'CONSECUTIVE_IDENTICAL_POSE'),
      true
    );
  });

  it('flags blur coverage out of ~1/3 range when all shots use DOF', () => {
    const plan = cloneJson(buildMyPlan());
    // Force dofStrength = 10 on all 12 shots (100% blur coverage -> must flag)
    plan.shots = plan.shots.map((s) => ({ ...s, dofStrength: 10 }));
    const report = runLayerADeterministicChecks(plan);
    assert.ok(report.blurCoverageFraction > 0.8);
    assert.equal(
      report.issues.some((x) => x.code === 'BLUR_COVERAGE_OUT_OF_RANGE'),
      true
    );
  });

  it('keeps compliant <= 6 frame whip cuts clean on EXCESSIVE_CUT_BLUR', () => {
    const base = makeCleanSingleShotPlan();
    const plan: ShotPlan = {
      ...cloneJson(base),
      usesMountainManDemo: false,
      totalFrames: 200,
      shots: [
        { ...cloneJson(base.shots[0]), id: 'c0', index: 0, startFrame: 0, endFrame: 100 },
        {
          ...cloneJson(base.shots[0]),
          id: 'c1',
          index: 1,
          startFrame: 100,
          endFrame: 200,
          shotType: 'medium',
          cameraAngle: 'Medium shot',
          cameraMovement: 'whip_dramatic',
          transition: 'whip',
        },
      ],
    };
    const reportOk = runLayerADeterministicChecks(plan);
    assert.equal(
      reportOk.issues.some((x) => x.code === 'EXCESSIVE_CUT_BLUR'),
      false
    );
  });

  it('flags flat ground filling > 50% of frame and missing story-critical objects from narration', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].narration = 'Lustig drove a police car past the train in Paris.';
    // Tilt camera downward so horizon is high in top 30% -> ground fills > 70% of frame
    plan.shots[0].camStartPos = [0, 7.5, 16];
    plan.shots[0].camStartLook = [0, 0.2, 10];
    plan.shots[0].camEndPos = [0, 7.0, 15];
    plan.shots[0].camEndLook = [0, 0.2, 10];
    plan.shots[0].sceneObjects = [];
    const report = runLayerADeterministicChecks(plan);
    assert.equal(
      report.issues.some((x) => x.code === 'FLAT_GROUND_DOMINATES'),
      true
    );
    assert.equal(
      report.issues.some((x) => x.code === 'MISSING_STORY_OBJECT'),
      true
    );
  });

  it('flags CROWD_COUNT_NOT_VISIBLE when narration states "six dealers" or "four warships" and less than half are visible', () => {
    const plan = makeCleanSingleShotPlan();
    plan.shots[0].narration = 'He invited six scrap dealers to a fancy hotel.';
    plan.shots[0].crowds = [
      {
        id: 'offscreen_dealers',
        label: 'scrap dealers',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        count: 6,
        originX: 8.5, // far offscreen right
        originZ: 11,
        mode: 'stand',
      },
    ];
    const reportPeople = runLayerADeterministicChecks(plan);
    const peopleIssue = reportPeople.issues.find((x) => x.code === 'CROWD_COUNT_NOT_VISIBLE');
    assert.ok(peopleIssue, 'expected CROWD_COUNT_NOT_VISIBLE for offscreen six scrap dealers');
    assert.equal(peopleIssue.fixAction.type, 'camera.pullBack');

    // Now test counted objects: narration asks for 4 warships, only 1 is placed
    const objPlan = makeCleanSingleShotPlan();
    objPlan.shots[0].narration = 'Four warships anchored in the bay.';
    objPlan.shots[0].sceneObjects = [
      { id: 'ship_0', kind: 'warship', x: 0, z: 4, scale: 1 },
    ];
    const reportObj = runLayerADeterministicChecks(objPlan);
    const objIssue = reportObj.issues.find((x) => x.code === 'CROWD_COUNT_NOT_VISIBLE');
    assert.ok(objIssue, 'expected CROWD_COUNT_NOT_VISIBLE when only 1 of 4 warships is present');
    assert.equal(objIssue.fixAction.type, 'object.replace');

    // Verify scripts/my-plan.ts real Eiffel plan checks cleanly and inspects Shot 3 ("six scrap dealers")
    const eiffelReport = runLayerADeterministicChecks(buildMyPlan());
    assert.ok(eiffelReport.checksRun.includes('layerA.statedCountVisible'));
  });

  it('flags streetlight/pole, tree, or bench overlapping central 30% width and actor box as FACE_HIDDEN or OBJECT_OCCLUDES_ACTOR', () => {
    for (const kind of ['streetlight', 'tree', 'bench'] as const) {
      const plan = makeCleanSingleShotPlan();
      plan.shots[0].sceneObjects = [
        {
          id: `central_${kind}`,
          kind,
          x: 0.05,
          z: 11.8, // directly in front of actor (0, 10) inside central 30% [0.35..0.65]
          scale: 1.0,
        },
      ];
      const report = runLayerADeterministicChecks(plan);
      const occ = report.issues.filter(
        (x) => x.code === 'FACE_HIDDEN' || x.code === 'OBJECT_OCCLUDES_ACTOR'
      );
      assert.ok(occ.length > 0, `Expected ${kind} in central 30% overlapping actor to flag FACE_HIDDEN/OBJECT_OCCLUDES_ACTOR`);
      assert.equal(occ[0].fixAction.type, 'object.move');
    }
  });

  it('emits crowd.reduceCount for >12 occluding crowd and crowd.moveAway for <=12 occluding crowd', () => {
    const bigPlan = makeCleanSingleShotPlan();
    bigPlan.shots[0].narration = 'He walked past civilians.';
    bigPlan.shots[0].crowds = [
      {
        id: 'crowd_60',
        label: 'onlookers',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        count: 60,
        originX: 0,
        originZ: 12.2,
        mode: 'stand',
      },
    ];
    const rBig = runLayerADeterministicChecks(bigPlan);
    const iBig = rBig.issues.find((x) => x.code === 'CROWD_OCCLUDES_ACTOR');
    assert.ok(iBig);
    assert.equal(iBig.fixAction.type, 'crowd.reduceCount');

    const smallPlan = makeCleanSingleShotPlan();
    smallPlan.shots[0].narration = 'He walked past civilians.';
    smallPlan.shots[0].crowds = [
      {
        id: 'crowd_6',
        label: 'onlookers',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        count: 6,
        originX: 0,
        originZ: 11.6,
        mode: 'stand',
      },
    ];
    const rSmall = runLayerADeterministicChecks(smallPlan);
    const iSmall = rSmall.issues.find((x) => x.code === 'CROWD_OCCLUDES_ACTOR');
    assert.ok(iSmall);
    assert.equal(iSmall.fixAction.type, 'crowd.moveAway');
  });
});
