import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildMyProject } from '../scripts/my-plan';
import type { ShotPlan } from '../src/shared/types';
import { buildLearnedQaLessonsSection } from './gemini';
import {
  buildSyntheticPreviewSample,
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
    const proj = buildMyProject();
    // Clean initial issues so baseline score = 96, only 1 synthetic Layer B story issue remains;
    // then make Layer B suggest a destructive pushIn/pullBack OR keep score flat/lower across iterations.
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
});
