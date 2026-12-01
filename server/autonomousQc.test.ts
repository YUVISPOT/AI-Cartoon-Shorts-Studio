import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  AUTONOMOUS_QC_WEIGHTS,
  buildCorrectionPlan,
  computeAutonomousQualityScore,
  computeProtectedSceneFingerprint,
  reconcileIssuesAcrossRounds,
  resolveDependentScenesForRepair,
  syncSceneLockRecords,
} from '../src/shared/autonomousQc';
import { createMountainManDemoProject } from '../src/shared/demoProject';
import type { AutonomousQcIssue, AutonomousQcSubsystem } from '../src/shared/types';
import { getFfmpegExecutable } from './desktopConfig';
import { ensureProjectDirs, projectPaths } from './storage';
import { validateRenderedMp4Technical } from './technicalValidator';

const execFileAsync = promisify(execFile);

function makeIssue(overrides: Partial<AutonomousQcIssue> = {}): AutonomousQcIssue {
  return {
    id: overrides.id || 'iss-1',
    sceneId: overrides.sceneId || '01',
    sceneIndex: overrides.sceneIndex ?? 0,
    timestamp: overrides.timestamp || '00:00–00:03',
    startSec: overrides.startSec ?? 0,
    endSec: overrides.endSec ?? 3,
    category: overrides.category || 'character_consistency',
    severity: overrides.severity || 'High',
    description: overrides.description || 'Main character coat color shifts between shots.',
    expectedResult: overrides.expectedResult || 'Maintain established coat design from reference sheet.',
    recommendedCorrection: overrides.recommendedCorrection || 'Regenerate Scene 01 with locked character sprite.',
    subsystem: overrides.subsystem || 'visual',
    autoRepairable: overrides.autoRepairable ?? true,
    status: overrides.status || 'detected',
    detectedInRound: overrides.detectedInRound ?? 1,
    ...overrides,
  };
}

test('Weighted scoring sums to 100 and Critical Gate rejects >=90 scores on blocking conditions', () => {
  const totalWeight = Object.values(AUTONOMOUS_QC_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.equal(totalWeight, 100);

  // Single High issue in Subtitles (weight 5%): numeric score stays high (~99/100), MUST NOT approve!
  const subHigh = makeIssue({
    id: 'sub-high',
    category: 'subtitles',
    severity: 'High',
    description: 'Subtitle caption overlaps lower subject face at 00:04.',
    subsystem: 'subtitles',
  });
  const blockedHigh = computeAutonomousQualityScore({
    issues: [subHigh],
    technicalPassed: true,
    totalScenes: 4,
    inspectedSceneIndices: [0, 1, 2, 3],
    continuityPassed: true,
  });
  assert.ok(blockedHigh.overallScore >= 90, `Expected high numeric score, got ${blockedHigh.overallScore}`);
  assert.equal(blockedHigh.blockingGateFailed, true);
  assert.equal(blockedHigh.approved, false);

  // Zero issues, but technical validation failed -> MUST NOT approve
  const blockedTech = computeAutonomousQualityScore({
    issues: [],
    technicalPassed: false,
    technicalBlockingReasons: ['Audio clipping detected'],
    totalScenes: 4,
    inspectedSceneIndices: [0, 1, 2, 3],
    continuityPassed: true,
  });
  assert.equal(blockedTech.blockingGateFailed, true);
  assert.equal(blockedTech.approved, false);

  // Zero issues, but continuity failed or scene skipped -> MUST NOT approve
  const blockedSkipped = computeAutonomousQualityScore({
    issues: [],
    technicalPassed: true,
    totalScenes: 4,
    inspectedSceneIndices: [0, 1, 2],
    continuityPassed: true,
  });
  assert.equal(blockedSkipped.blockingGateFailed, true);
  assert.equal(blockedSkipped.approved, false);

  // Clean Low-only minor issue with all checks passing -> approved
  const minorLow = makeIssue({
    id: 'low-1',
    category: 'cinematography',
    severity: 'Low',
    description: 'Slight camera settle wobble at end of shot.',
    subsystem: 'cinematography',
  });
  const approvedRes = computeAutonomousQualityScore({
    issues: [minorLow],
    technicalPassed: true,
    totalScenes: 4,
    inspectedSceneIndices: [0, 1, 2, 3],
    continuityPassed: true,
  });
  assert.equal(approvedRes.blockingGateFailed, false);
  assert.equal(approvedRes.approved, true);
});

test('Reinspection reconciliation only marks fixed after post-regeneration inspection verifies resolution', () => {
  const issueScene1 = makeIssue({
    id: 'r1-s1',
    sceneIndex: 1,
    sceneId: '02',
    category: 'environment',
    severity: 'High',
    description: 'Modern concrete traffic bollard visible inside 1859 frontier camp.',
    expectedResult: 'Period-accurate 1859 wooden fence and lanterns only.',
    recommendedCorrection: 'Remove modern bollard prop and regenerate Scene 02 environment.',
    subsystem: 'environment',
    status: 'detected',
  });
  const issueScene3 = makeIssue({
    id: 'r1-s3',
    sceneIndex: 3,
    sceneId: '04',
    category: 'animation',
    severity: 'Medium',
    description: 'Character arm gesture freezes briefly mid-sentence.',
    expectedResult: 'Smooth continuous arm gesture during speech.',
    recommendedCorrection: 'Increase gesture keyframes in Scene 04.',
    subsystem: 'animation',
    status: 'detected',
  });

  // Round 2 reinspects ONLY Scene 1 (Scene 3 untouched) and still finds the bollard issue -> must mark 'persists'
  const round2StillBroken = reconcileIssuesAcrossRounds({
    prevIssues: [issueScene1, issueScene3],
    newRoundIssues: [
      makeIssue({
        id: 'r2-s1',
        sceneIndex: 1,
        sceneId: '02',
        category: 'environment',
        severity: 'High',
        description: 'Modern concrete traffic bollard remains in 1859 camp background.',
        subsystem: 'environment',
        detectedInRound: 2,
      }),
    ],
    round: 2,
    reinspectedSceneIndices: [1],
  });

  const s1AfterR2 = round2StillBroken.mergedIssues.find((i) => i.id === 'r1-s1');
  const s3AfterR2 = round2StillBroken.mergedIssues.find((i) => i.id === 'r1-s3');
  assert.equal(s1AfterR2?.status, 'persists');
  assert.equal(s3AfterR2?.status, 'detected'); // Untouched scene stays unresolved
  assert.equal(round2StillBroken.fixedInThisRound, 0);

  // Round 3 reinspects Scene 1 with zero environment issues remaining -> now verified 'fixed'
  const round3Resolved = reconcileIssuesAcrossRounds({
    prevIssues: round2StillBroken.mergedIssues,
    newRoundIssues: [],
    round: 3,
    reinspectedSceneIndices: [1],
  });
  const s1AfterR3 = round3Resolved.mergedIssues.find((i) => i.id === 'r1-s1');
  assert.equal(s1AfterR3?.status, 'fixed');
  assert.equal(s1AfterR3?.fixedInRound, 3);
  assert.equal(round3Resolved.fixedInThisRound, 1);
  assert.equal(round3Resolved.mergedIssues.find((i) => i.id === 'r1-s3')?.status, 'detected');
});

test('Scene Approval Lock protects unrelated scenes and respects manual locks during selective repair planning', () => {
  const project = createMountainManDemoProject();
  const shots = project.shotPlan!.shots;
  assert.ok(shots.length >= 3, 'Expected demo project to have at least 3 shots');

  // Initial sync -> simulate clean inspection of scenes 0..N-1 except scene 1
  const fp0Before = computeProtectedSceneFingerprint(project, 0);
  const fp2Before = computeProtectedSceneFingerprint(project, 2);

  // Set scene 0 manually approved & locked, scene 2 approved & locked, scene 1 flagged High
  const initialLocks = syncSceneLockRecords(project, [], []);
  const customLocks = initialLocks.map((l) => {
    if (l.shotIndex === 0) {
      return { ...l, status: 'MANUALLY APPROVED' as const, manuallyLocked: true };
    }
    if (l.shotIndex === 2) {
      return { ...l, status: 'APPROVED & LOCKED' as const, manuallyLocked: false };
    }
    if (l.shotIndex === 1) {
      return { ...l, status: 'NEEDS CORRECTION' as const, manuallyLocked: false };
    }
    return { ...l, status: 'APPROVED & LOCKED' as const };
  });

  // Mutate Scene 1 description/camera -> Scene 0 and Scene 2 fingerprints MUST remain identical
  const modifiedProject = structuredClone(project);
  modifiedProject.shotPlan!.shots[1].sceneDescription = 'Updated dramatic low angle of mountain ridge.';
  modifiedProject.shotPlan!.shots[1].fovStart = 42;

  const fp0After = computeProtectedSceneFingerprint(modifiedProject, 0);
  const fp1After = computeProtectedSceneFingerprint(modifiedProject, 1);
  const fp2After = computeProtectedSceneFingerprint(modifiedProject, 2);

  assert.equal(fp0After.compositeHash, fp0Before.compositeHash);
  assert.equal(fp2After.compositeHash, fp2Before.compositeHash);
  assert.notEqual(fp1After.compositeHash, initialLocks[1].fingerprint.compositeHash);

  // Manually locked scene in target list must be blocked unless forceUnlockManual=true
  const depBlocked = resolveDependentScenesForRepair(
    project,
    [0, 1],
    customLocks,
    new Set<AutonomousQcSubsystem>(['visual'])
  );
  assert.ok(!depBlocked.scenesToRegenerate.includes(0));
  assert.ok(depBlocked.scenesToRegenerate.includes(1));
  assert.ok(depBlocked.blockedManualScenes.some((b) => b.shotIndex === 0));

  // Build correction plan for an issue on scene 1 and an issue on manually-locked scene 0
  const plan = buildCorrectionPlan(
    [
      makeIssue({
        id: 'lock-test-s0',
        sceneIndex: 0,
        sceneId: '01',
        severity: 'High',
        category: 'character_consistency',
        subsystem: 'visual',
      }),
      makeIssue({
        id: 'lock-test-s1',
        sceneIndex: 1,
        sceneId: '02',
        severity: 'Critical',
        category: 'environment',
        subsystem: 'environment',
      }),
    ],
    customLocks,
    project
  );

  assert.ok(!plan.scenesToRepair.includes(0), 'Manually locked Scene 01 must never auto-regenerate');
  assert.ok(plan.scenesToRepair.includes(1), 'Flagged unlocked Scene 02 must be scheduled');
  assert.ok(plan.blockedManualScenes.some((b) => b.shotIndex === 0));
});

test('validateRenderedMp4Technical catches missing MP4 and detects black frames in a real FFmpeg MP4', async (t) => {
  const testId = `test-autoqc-${Date.now()}`;
  const dirs = await ensureProjectDirs(testId);
  t.after(async () => {
    await fs.rm(dirs.dir, { recursive: true, force: true }).catch(() => undefined);
  });

  const baseProj = createMountainManDemoProject();
  const project = {
    ...baseProj,
    id: testId,
    shotPlan: {
      ...baseProj.shotPlan!,
      fps: 30,
      totalFrames: 90,
      shots: baseProj.shotPlan!.shots.slice(0, 2).map((s, idx) => ({
        ...s,
        index: idx,
        startFrame: idx * 45,
        endFrame: (idx + 1) * 45 - 1,
      })),
    },
  };

  // 1. Missing MP4 fails technical validation cleanly
  const missingRes = await validateRenderedMp4Technical(project, 1);
  assert.equal(missingRes.passed, false);
  assert.ok(missingRes.issues.some((i) => i.severity === 'Critical' && i.category === 'technical_video'));

  // 2. Synthesize a 3.0s 540x960 MP4 with a 1.0s black segment at [1.5s..2.5s] and an audio track
  const ffmpeg = await getFfmpegExecutable();
  const paths = projectPaths(testId);
  await execFileAsync(ffmpeg, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=orange:s=540x960:d=1.5:r=30',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=540x960:d=1.0:r=30',
    '-f',
    'lavfi',
    '-i',
    'color=c=teal:s=540x960:d=0.5:r=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=3.0',
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map',
    '[v]',
    '-map',
    '3:a',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    paths.finalMp4,
  ]);

  const techRes = await validateRenderedMp4Technical(project, 1);
  assert.equal(techRes.summary.mp4Exists, true);
  assert.equal(techRes.summary.mp4Readable, true);
  assert.equal(techRes.summary.width, 540);
  assert.equal(techRes.summary.height, 960);
  assert.ok(techRes.summary.blackSegments >= 1, `Expected blackSegments >= 1, got ${techRes.summary.blackSegments}`);
  assert.equal(techRes.passed, false);
  assert.ok(techRes.suspiciousTimestampsSec.length >= 1);
  const blackIssue = techRes.issues.find((i) => i.category === 'technical_video' && /black/i.test(i.description));
  assert.ok(blackIssue, 'Expected structured Critical black-frame issue');
  assert.equal(blackIssue.severity, 'Critical');
  assert.ok(path.isAbsolute(paths.finalMp4));
});
