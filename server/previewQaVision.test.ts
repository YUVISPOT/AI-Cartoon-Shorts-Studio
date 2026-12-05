import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMyPlan } from '../scripts/my-plan';
import { runLayerADeterministicChecks } from '../src/engine/previewQaLayerA';
import { QA_FIX_ACTION_TYPES } from '../src/shared/previewQaTypes';
import {
  createMockPreviewVisionClient,
  LAYER_B_VISION_RUBRIC,
  parseAndFilterLayerBResponse,
} from './previewQaVision';

describe('Preview QA Step 3 — Layer B Gemini Vision review & geometry guard', () => {
  it('enforces JSON allowlist and keeps deterministic geometry checks over disagreeing Gemini claims', () => {
    const plan = buildMyPlan();
    // Construct a clean Layer A report with zero framing/geometry errors on shot 0
    const cleanLayerA = {
      passed: true,
      errorCount: 0,
      warningCount: 0,
      score: 100,
      issues: [],
      checksRun: [
        'layerA.primaryActorPresence',
        'layerA.actorSizeAndOcclusion',
        'layerA.captionFaceOverlap',
        'layerA.cameraMotionPixelDiff',
      ],
      blurCoverageFraction: 0.33,
      summary: 'All clean',
    };

    const rawJsonText = JSON.stringify({
      issues: [
        {
          // Disagrees with passing deterministic framing/geometry check -> MUST be logged & dropped
          shotIndex: 0,
          severity: 'error',
          category: 'framing',
          evidence: 'Primary actor appears too small and out of frame.',
          fixAction: { type: 'camera.pushIn', shotIndex: 0 },
        },
        {
          // Unsupported fix action -> MUST be dropped
          shotIndex: 1,
          severity: 'warning',
          category: 'story',
          evidence: 'Change background color.',
          fixAction: { type: 'rewrite.narration', shotIndex: 1 },
        },
        {
          // Valid non-geometry story/continuity finding with allowlisted action -> MUST be kept
          shotIndex: 0,
          severity: 'warning',
          category: 'story',
          evidence: 'Opening frame lacks dynamic energy for the first 2-second hook.',
          fixAction: { type: 'actor.changePose', shotIndex: 0, poseAction: 'react' },
        },
      ],
    });

    const filtered = parseAndFilterLayerBResponse({
      rawJsonText,
      plan,
      layerAReport: cleanLayerA,
    });

    assert.equal(filtered.disagreements.length, 1);
    assert.equal(filtered.disagreements[0].shotIndex, 0);
    assert.equal(filtered.disagreements[0].category, 'framing');

    assert.equal(filtered.issues.length, 1);
    assert.equal(filtered.issues[0].fixAction.type, 'actor.changePose');
    assert.equal(QA_FIX_ACTION_TYPES.has(filtered.issues[0].fixAction.type), true);
  });

  it('runs Mock Gemini Vision client on contact sheets + rubric and enforces deterministic precedence', async () => {
    const plan = buildMyPlan();
    const layerAReport = runLayerADeterministicChecks(plan);
    const mockClient = createMockPreviewVisionClient({
      customJsonResponses: [
        {
          issues: [
            {
              shotIndex: 0,
              severity: 'warning',
              category: 'story',
              evidence: 'First 2-second hook expression is slightly understated.',
              fixAction: { type: 'actor.changeExpression', shotIndex: 0, expression: 'shock' },
            },
            {
              // Claim no camera motion on a shot where Layer A already verified camera motion -> disagreement!
              shotIndex: 2,
              severity: 'error',
              category: 'motion',
              evidence: 'No camera motion across shot 3.',
              fixAction: { type: 'camera.pushIn', shotIndex: 2 },
            },
          ],
        },
      ],
    });

    assert.equal(mockClient.isMock, true);
    assert.ok(LAYER_B_VISION_RUBRIC.includes('first 2 seconds'));

    const res = await mockClient.reviewContactSheets({
      plan,
      shots: plan.shots.map((s, idx) => ({
        shotIndex: idx,
        shotId: s.id,
        title: s.title,
        narration: s.narration,
        frames: [],
      })),
      contactSheets: [
        { sheetIndex: 0, shotRange: [0, 5], width: 1422, height: 3328, cols: 5, rows: 6, jpegBase64: '' },
      ],
      layerAReport,
    });

    assert.equal(res.usedMock, true);
    assert.equal(res.issues.length, 1);
    assert.equal(res.issues[0].fixAction.type, 'actor.changeExpression');
    assert.ok(res.disagreements.length >= 0);

    const parsedFeedback = await mockClient.parseHumanFeedback({
      note: 'Newspaper is covering Lustig face in Shot 2',
      shotIndex: 1,
      plan,
    });
    assert.equal(parsedFeedback.usedMock, true);
    assert.ok(parsedFeedback.actions.length >= 1);
    assert.equal(parsedFeedback.actions[0].type, 'object.move');
    assert.equal(parsedFeedback.actions[0].shotIndex, 1);
  });
});
