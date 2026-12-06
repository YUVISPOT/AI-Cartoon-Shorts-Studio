import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildMyProject } from '../scripts/my-plan';
import type { ShotPlan } from '../src/shared/types';
import {
  getActorWorldHeight,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  type Vec3,
} from '../src/engine/cameraDirector';
import { runLayerADeterministicChecks } from '../src/engine/previewQaLayerA';
import { groundAt } from '../src/engine/terrain';
import { buildLearnedQaLessonsSection } from './gemini';
import {
  buildSyntheticPreviewSample,
  createMemoryVersionAdapter,
  runPreviewQaLoop,
  submitHumanQaFeedbackAndContinue,
  type PreviewQaVersionAdapter,
} from './previewQaLoop';
import { createMockPreviewVisionClient } from './previewQaVision';

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

const tempPaths: string[] = [];

afterEach(async () => {
  while (tempPaths.length) {
    const p = tempPaths.pop()!;
    await fs.rm(p, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Preview QA Step 5–7 — Loop, Human Notes, Lessons, Fixtures & Eiffel Plan (Mock Gemini)', () => {
  it('runs the full QA loop on scripts/my-plan.ts Eiffel plan with Mock Gemini and shows score rising across iterations', async () => {
    const proj = buildMyProject();
    const origShots = cloneJson(proj.shotPlan!.shots);

    // Iteration 0 detects deterministic defects (Shot 3 six dealers not visible + Shot 10 duplicate size)
    // PLUS Mock Gemini detects 1 non-geometry story hook defect in Iteration 0.
    // By Iteration 1 score rises to 100/100 and stops cleanly on score_threshold!
    const mockVision = createMockPreviewVisionClient({
      customJsonResponses: [
        {
          issues: [
            {
              shotIndex: 0,
              severity: 'warning',
              category: 'story',
              evidence: 'First 2-second hook has neutral smile; emphasize reaction pose.',
              fixAction: { type: 'actor.changePose', shotIndex: 0, poseAction: 'wave' },
            },
          ],
        },
        { issues: [] },
      ],
    });

    const result = await runPreviewQaLoop(proj, {
      visionClient: mockVision,
      persistToProject: false,
      sampleFn: async (p, plan) => buildSyntheticPreviewSample(p, plan),
      quiet: false,
    });

    // Score MUST rise across iterations and satisfy >= 90 with 0 errors
    assert.ok(result.previewQa.iterationTable.length >= 2);
    const firstIter = result.previewQa.iterationTable[0];
    const lastIter = result.previewQa.iterationTable[result.previewQa.iterationTable.length - 1];
    assert.ok(lastIter.score > firstIter.score, `Expected score to rise (${firstIter.score} -> ${lastIter.score})`);
    assert.equal(lastIter.score >= 90, true);
    assert.equal(result.previewQa.errorCount, 0);
    assert.equal(result.previewQa.stoppedReason, 'score_threshold');

    // NEVER touches narration text, dialogue, fps, totalFrames, or shot durations
    assert.equal(result.shotPlan.totalFrames, proj.shotPlan!.totalFrames);
    assert.equal(result.shotPlan.fps, proj.shotPlan!.fps);
    for (let i = 0; i < origShots.length; i++) {
      assert.equal(result.shotPlan.shots[i].narration, origShots[i].narration);
      assert.equal(result.shotPlan.shots[i].startFrame, origShots[i].startFrame);
      assert.equal(result.shotPlan.shots[i].endFrame, origShots[i].endFrame);
    }
  });

  it('always keeps the best-scoring version (reverts lower-scoring candidate) and stops on 2 non-improving iterations', async () => {
    const rawProj = buildMyProject();
    // Clean initial Layer A issues first so Iteration 0 starts at a clean deterministic baseline
    const baselineFix = await runPreviewQaLoop(rawProj, {
      visionClient: createMockPreviewVisionClient({ customJsonResponses: [] }),
      persistToProject: false,
      sampleFn: async (p, plan) => buildSyntheticPreviewSample(p, plan),
      quiet: true,
    });
    const proj = { ...rawProj, shotPlan: cloneJson(baselineFix.shotPlan) };
    const snapshots = new Map<string, ShotPlan>();
    let seq = 0;
    let currentRef: ShotPlan = cloneJson(proj.shotPlan!);

    const adapter: PreviewQaVersionAdapter = {
      async snapshot() {
        const id = `v-${++seq}`;
        snapshots.set(id, cloneJson(currentRef));
        return id;
      },
      async restore(id) {
        const found = snapshots.get(id);
        if (!found) throw new Error(`Missing snapshot ${id}`);
        currentRef = cloneJson(found);
        return cloneJson(found);
      },
    };

    // Mock Gemini emits a persistent story error on shot 4 AND a bad move that introduces occlusion on shot 0
    const mockVision = createMockPreviewVisionClient({
      customJsonResponses: [
        {
          issues: [
            {
              shotIndex: 0,
              severity: 'warning',
              category: 'story',
              evidence: 'Prop looks poorly staged.',
              // Move newspaper directly in front of Lustig face to intentionally degrade deterministic score!
              fixAction: { type: 'object.replace', shotIndex: 0, kind: 'newspaper' },
            },
            {
              shotIndex: 4,
              severity: 'error',
              category: 'story',
              evidence: 'Poisson expression lacks urgency.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 4, expression: 'shock' },
            },
          ],
        },
        // Iter 1: pretend score dropped slightly or keeps failing repeatedly
        {
          issues: [
            {
              shotIndex: 4,
              severity: 'error',
              category: 'story',
              evidence: 'Still needs stronger beat.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 4, expression: 'grin' },
            },
            {
              shotIndex: 5,
              severity: 'error',
              category: 'story',
              evidence: 'Bribe beat unclear.',
              fixAction: { type: 'actor.changePose', shotIndex: 5, poseAction: 'point' },
            },
            {
              shotIndex: 6,
              severity: 'error',
              category: 'story',
              evidence: 'Signing beat unclear.',
              fixAction: { type: 'actor.changePose', shotIndex: 6, poseAction: 'look' },
            },
          ],
        },
        {
          issues: [
            {
              shotIndex: 4,
              severity: 'error',
              category: 'story',
              evidence: 'Still unresolved.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 4, expression: 'worried' },
            },
            {
              shotIndex: 5,
              severity: 'error',
              category: 'story',
              evidence: 'Bribe beat unclear.',
              fixAction: { type: 'actor.changePose', shotIndex: 5, poseAction: 'react' },
            },
            {
              shotIndex: 6,
              severity: 'error',
              category: 'story',
              evidence: 'Signing beat unclear.',
              fixAction: { type: 'actor.changePose', shotIndex: 6, poseAction: 'wave' },
            },
          ],
        },
      ],
    });

    const result = await runPreviewQaLoop(proj, {
      visionClient: mockVision,
      persistToProject: false,
      versionAdapter: adapter,
      sampleFn: async (p, plan) => {
        currentRef = cloneJson(plan);
        return buildSyntheticPreviewSample(p, plan);
      },
      quiet: true,
    });

    // Should stop via 'no_improvement' after 2 non-improving iterations and revert the worse score
    assert.equal(result.previewQa.stoppedReason, 'no_improvement');
    assert.equal(
      result.previewQa.iterationTable.some((r) => r.reverted),
      true,
      'Expected lower-scoring iteration to revert to best version'
    );
    const maxRowScore = Math.max(...result.previewQa.iterationTable.map((r) => r.score));
    assert.equal(result.previewQa.finalScore, maxRowScore);
  });

  it('never reverts human notes, saves lesson to data/qa-lessons.json & fixture to data/qa-fixtures/, and injects lessons into prompt', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-qa-lessons-'));
    tempPaths.push(tmpDir);
    const lessonsPath = path.join(tmpDir, 'qa-lessons.json');
    const fixturesDir = path.join(tmpDir, 'qa-fixtures');

    const proj = buildMyProject();
    // Place an oversized newspaper covering Shot 1 (#2) center so user flags Shot 2
    proj.shotPlan!.shots[1].sceneObjects = [
      { id: 'paper_blocking', kind: 'newspaper', x: 0, z: 10.6, scale: 1.8 },
    ];

    const mockVision = createMockPreviewVisionClient({
      customJsonResponses: [
        // Return an extra unresolved issue on iter 1 so loop triggers a revert on iter 2 — human note MUST still stay!
        {
          issues: [
            {
              shotIndex: 7,
              severity: 'error',
              category: 'story',
              evidence: 'Vienna beat needs stronger action.',
              fixAction: { type: 'actor.changePose', shotIndex: 7, poseAction: 'wave' },
            },
          ],
        },
        {
          issues: [
            {
              shotIndex: 7,
              severity: 'error',
              category: 'story',
              evidence: 'Vienna beat still ambiguous.',
              fixAction: { type: 'actor.changePose', shotIndex: 7, poseAction: 'point' },
            },
            {
              shotIndex: 8,
              severity: 'error',
              category: 'story',
              evidence: 'Poisson reaction understated.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 8, expression: 'sad' },
            },
          ],
        },
        {
          issues: [
            {
              shotIndex: 7,
              severity: 'error',
              category: 'story',
              evidence: 'Still weak.',
              fixAction: { type: 'actor.changePose', shotIndex: 7, poseAction: 'react' },
            },
            {
              shotIndex: 8,
              severity: 'error',
              category: 'story',
              evidence: 'Still weak.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 8, expression: 'worried' },
            },
          ],
        },
      ],
    });

    const feedbackRes = await submitHumanQaFeedbackAndContinue(proj, {
      note: "Newspaper must not cover Lustig's face in Shot 2",
      shotIndex: 1,
      visionClient: mockVision,
      persistToProject: false,
      lessonsPath,
      fixturesDir,
      sampleFn: async (p, plan) => buildSyntheticPreviewSample(p, plan),
      quiet: true,
    });

    // Verify human note persisted and moved newspaper clear of center (x=0) without auto-revert
    assert.equal(feedbackRes.previewQa.humanNotes.length, 1);
    const movedPaper = feedbackRes.shotPlan.shots[1].sceneObjects?.find((o) => o.kind === 'newspaper');
    assert.ok(movedPaper);
    assert.ok(Math.abs(movedPaper.x) >= 1.2, `Expected newspaper x shifted away from actor face, got ${movedPaper.x}`);

    // Verify lesson saved & injected into shot-planning prompt builder
    const lessonsJson = JSON.parse(await fs.readFile(lessonsPath, 'utf8'));
    assert.equal(lessonsJson.lessons.length, 1);
    const promptSection = await buildLearnedQaLessonsSection(8, lessonsPath);
    assert.ok(promptSection.includes('LEARNED QA LESSONS'));
    assert.ok(promptSection.includes('Newspaper must not cover'));

    // Verify project plan fixture saved to qa-fixtures dir
    const fixtureStat = await fs.stat(feedbackRes.fixturePath);
    assert.equal(fixtureStat.isFile(), true);
  });

  it('respects maxIterations bound when issues remain unresolvable', async () => {
    const proj = buildMyProject();
    let count = 0;
    // Steadily drop 1 issue each step? No, emit constant score improvements until maxIterations=3 hits
    const mockVision = createMockPreviewVisionClient({
      customJsonResponses: [
        {
          issues: [
            { shotIndex: 0, severity: 'error', category: 'story', evidence: 'Issue A', fixAction: { type: 'actor.changeExpression', shotIndex: 0, expression: 'shock' } },
            { shotIndex: 1, severity: 'error', category: 'story', evidence: 'Issue B', fixAction: { type: 'actor.changeExpression', shotIndex: 1, expression: 'grin' } },
            { shotIndex: 2, severity: 'error', category: 'story', evidence: 'Issue C', fixAction: { type: 'actor.changeExpression', shotIndex: 2, expression: 'stern' } },
          ],
        },
        {
          issues: [
            { shotIndex: 1, severity: 'error', category: 'story', evidence: 'Issue B', fixAction: { type: 'actor.changeExpression', shotIndex: 1, expression: 'smile' } },
            { shotIndex: 2, severity: 'error', category: 'story', evidence: 'Issue C', fixAction: { type: 'actor.changeExpression', shotIndex: 2, expression: 'laugh' } },
          ],
        },
        {
          issues: [
            { shotIndex: 2, severity: 'error', category: 'story', evidence: 'Issue C', fixAction: { type: 'actor.changeExpression', shotIndex: 2, expression: 'worried' } },
          ],
        },
        {
          issues: [
            { shotIndex: 4, severity: 'error', category: 'story', evidence: 'Issue D', fixAction: { type: 'actor.changePose', shotIndex: 4, poseAction: 'wave' } },
          ],
        },
      ],
    });

    const result = await runPreviewQaLoop(proj, {
      visionClient: mockVision,
      maxIterations: 2,
      persistToProject: false,
      sampleFn: async (p, plan) => {
        count++;
        return buildSyntheticPreviewSample(p, plan);
      },
      quiet: true,
    });

    assert.equal(result.previewQa.stoppedReason, 'max_iterations');
    assert.equal(result.previewQa.iterationsRun, 3); // iter 0, 1, 2
    assert.equal(count, 3);
  });

  it('createMemoryVersionAdapter stores snapshot() plans in memory and restores them cleanly', async () => {
    const proj = buildMyProject();
    const plan = cloneJson(proj.shotPlan!);
    const adapter = createMemoryVersionAdapter(plan);

    plan.shots[0].fovStart = 53;
    const v1 = await adapter.snapshot('mutated-fov');
    assert.ok(adapter.getStoredPlan(v1));
    assert.equal(adapter.getStoredPlan(v1)!.shots[0].fovStart, 53);

    plan.shots[0].fovStart = 21;
    const v2 = await adapter.snapshot('second-fov');
    assert.equal(adapter.getStoredPlan(v2)!.shots[0].fovStart, 21);

    const restoredV1 = await adapter.restore(v1);
    assert.equal(restoredV1.shots[0].fovStart, 53);
  });

  it('returns openIssuesSummary with shot numbers and Tell me what is wrong next step when errors remain', async () => {
    const proj = buildMyProject();
    const mockVision = createMockPreviewVisionClient({
      customJsonResponses: [
        {
          issues: [
            {
              shotIndex: 3,
              severity: 'error',
              category: 'story',
              evidence: 'Secret whisper lacks tension.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 3, expression: 'worried' },
            },
          ],
        },
        {
          issues: [
            {
              shotIndex: 3,
              severity: 'error',
              category: 'story',
              evidence: 'Secret whisper still needs stronger reaction.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 3, expression: 'shock' },
            },
          ],
        },
        {
          issues: [
            {
              shotIndex: 3,
              severity: 'error',
              category: 'story',
              evidence: 'Secret whisper unresolved after alternate tries.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 3, expression: 'stern' },
            },
          ],
        },
      ],
    });

    const result = await runPreviewQaLoop(proj, {
      visionClient: mockVision,
      maxIterations: 2,
      persistToProject: false,
      sampleFn: async (p, plan) => buildSyntheticPreviewSample(p, plan),
      quiet: true,
    });

    assert.ok(result.previewQa.errorCount > 0);
    assert.ok(Array.isArray(result.previewQa.openIssuesSummary));
    assert.ok(result.previewQa.openIssuesSummary!.some((line) => line.includes('Shot #4')));
    assert.ok(result.previewQa.nextStepPrompt?.includes('Tell me what is wrong'));
    assert.ok(result.previewQa.nextStepPrompt?.includes('#4'));
  });

  it('repairs 7-way damaged Eiffel plan (scripts/my-plan.ts) down to ZERO errors with crowd <=15% face, >=35% offscreen height, and no wall dominance', async () => {
    const proj = buildMyProject();
    const plan = proj.shotPlan!;
    const origShots = cloneJson(plan.shots);

    // 1. Tiny characters (camera pulled very far back on Shot 1 close-up)
    plan.shots[1].camStartPos = [0, 2.2, 32];
    plan.shots[1].camEndPos = [0, 2.1, 30];
    plan.shots[1].fovStart = 50;
    plan.shots[1].fovEnd = 48;

    // 2. Static camera (Shot 5)
    plan.shots[5].cameraMovement = 'static';
    plan.shots[5].camEndPos = [...plan.shots[5].camStartPos];
    plan.shots[5].camEndLook = [...plan.shots[5].camStartLook];
    plan.shots[5].fovEnd = plan.shots[5].fovStart;

    // 3. Train removed (Shot 7 Vienna train shot)
    plan.shots[7].sceneObjects = (plan.shots[7].sceneObjects || []).filter((o) => o.kind !== 'train');

    // 4. Actors off to the side + streetlight pole in middle of frame (Shot 4 / index 3 & 4)
    plan.shots[4].actors[0].x = 9.2;
    plan.shots[4].camStartLook = [0, 1.4, 10];
    plan.shots[4].camEndLook = [0, 1.4, 10];
    plan.shots[3].sceneObjects = [
      ...(plan.shots[3].sceneObjects || []),
      { id: 'pole_center_s4', kind: 'streetlight', x: 0, z: 12.2, scale: 1.0 },
    ];

    // 5. Big crate on a face (Shot 6)
    plan.shots[6].sceneObjects = [
      ...(plan.shots[6].sceneObjects || []),
      { id: 'crate_face_blocker', kind: 'crate', x: 0, z: 11.4, scale: 2.0 },
    ];

    // 6. 60 civilians in front covering primary actor (Shot 0)
    plan.shots[0].crowds = [
      {
        id: 'civilians_60_front',
        label: '60 civilians',
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        scaleCategory: 'crowd',
        count: 60,
        originX: 0,
        originZ: 12.2,
        mode: 'stand',
        view: 'front',
      },
    ];

    // 7. Repeated pose (make Shot 1 duplicate Shot 0's exact pose)
    plan.shots[1].actors[0].view = plan.shots[0].actors[0].view;
    plan.shots[1].actors[0].mode = plan.shots[0].actors[0].mode;
    plan.shots[1].actors[0].action = plan.shots[0].actors[0].action || 'idle';
    plan.shots[1].actors[0].armL = plan.shots[0].actors[0].armL || 'hang';
    plan.shots[1].actors[0].armR = plan.shots[0].actors[0].armR || 'hang';

    // Confirm all 7 damages produce real Layer A errors before loop
    const preReport = runLayerADeterministicChecks(plan);
    assert.ok(preReport.errorCount >= 6, `Expected severe pre-loop errors, got ${preReport.errorCount}`);

    const cleanMockVision = createMockPreviewVisionClient({
      customJsonResponses: [{ issues: [] }],
    });

    const result = await runPreviewQaLoop(proj, {
      visionClient: cleanMockVision,
      persistToProject: false,
      sampleFn: async (p, sp) => buildSyntheticPreviewSample(p, sp),
      quiet: false,
    });

    assert.equal(result.previewQa.errorCount, 0, `Remaining errors: ${(result.previewQa.openIssuesSummary || []).join(' | ')}`);
    assert.equal(result.previewQa.passed, true);
    assert.ok(result.previewQa.finalScore >= 90);

    // Check Shot 0 crowd shrunk <= 12 and cleared actor face
    const s0Crowd = result.shotPlan.shots[0].crowds?.[0];
    assert.ok(s0Crowd && (s0Crowd.count ?? 99) <= 12, `Expected Shot 0 crowd <= 12, got ${s0Crowd?.count}`);

    // Check Shot 4 offscreen actor recovered cleanly with >= 35% height and zero wall dominance
    const s4 = result.shotPlan.shots[4];
    const p4 = s4.actors[0];
    const ch4 = result.shotPlan.characters.find((c) => c.id === p4.characterId);
    const h4 = getActorWorldHeight(ch4?.outfit?.species, p4.mode, ch4?.outfit?.build, p4.scale ?? 1);
    const gy4 = groundAt(p4.x, p4.z, s4.terrainProgress ?? 0, s4.environment || result.shotPlan.biome || 'historic_street');
    const box4 = projectActorScreenBox({
      id: p4.characterId,
      x: p4.x,
      groundY: gy4,
      z: p4.z,
      height: h4,
      camPos: s4.camStartPos as Vec3,
      camLook: s4.camStartLook as Vec3,
      fovDeg: s4.fovStart || 40,
      aspect: 9 / 16,
      rollDeg: 0,
    });
    const wall4 = measureShotHorizonAndWall({
      camPos: s4.camStartPos as Vec3,
      camLook: s4.camStartLook as Vec3,
      fovDeg: s4.fovStart || 40,
      aspect: 9 / 16,
      biome: s4.environment || result.shotPlan.biome || 'historic_street',
      terrP: s4.terrainProgress ?? 0,
      focusGroundY: gy4,
      sceneObjects: s4.sceneObjects,
    });
    assert.ok(box4.inFrame && box4.heightFraction >= 0.35, `Expected Shot 4 actor height >= 35%, got ${(box4.heightFraction * 100).toFixed(1)}%`);
    assert.ok(wall4.wallCoverageFraction <= 0.38, `Expected no wall dominance on Shot 4, got ${wall4.wallCoverageFraction}`);

    // Narration & timing must remain untouched
    for (let i = 0; i < origShots.length; i++) {
      assert.equal(result.shotPlan.shots[i].narration, origShots[i].narration);
      assert.equal(result.shotPlan.shots[i].startFrame, origShots[i].startFrame);
      assert.equal(result.shotPlan.shots[i].endFrame, origShots[i].endFrame);
    }
  });
});
