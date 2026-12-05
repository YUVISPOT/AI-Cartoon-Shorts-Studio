import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMyPlan } from '../../scripts/my-plan';
import { QA_FIX_ACTION_LIST, type QaFixAction, type QaFixActionType } from '../shared/previewQaTypes';
import type { ShotPlan } from '../shared/types';
import {
  applyQaFixAction,
  assertPlanTimingAndNarrationPreserved,
  getMissingQaFixExecutors,
  QA_FIX_EXECUTOR_MAP,
} from './previewQaFixer';
import { runLayerADeterministicChecks } from './previewQaLayerA';

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe('Preview QA Step 4 — Fix Action Executors & Invariants', () => {
  it('implements an executor for EVERY fixAction type in QA_FIX_ACTION_LIST (exhaustive coverage test)', () => {
    const missing = getMissingQaFixExecutors();
    assert.deepEqual(missing, [], `Missing executors for: ${missing.join(', ')}`);

    for (const type of QA_FIX_ACTION_LIST) {
      assert.equal(
        typeof QA_FIX_EXECUTOR_MAP[type],
        'function',
        `Expected executor function in QA_FIX_EXECUTOR_MAP for '${type}'`
      );
    }
    assert.equal(Object.keys(QA_FIX_EXECUTOR_MAP).length, QA_FIX_ACTION_LIST.length);
  });

  it('guarantees every fixAction type Layer A can emit has an executor in QA_FIX_EXECUTOR_MAP', () => {
    // Run Layer A across clean + perturbed plans to collect emitted fixAction types and confirm all have executors
    const plans: ShotPlan[] = [
      buildMyPlan(),
      (() => {
        const p = cloneJson(buildMyPlan());
        p.shots[0].sceneObjects = [{ id: 'paper_big', kind: 'newspaper', x: 0, z: 12, scale: 3.2 }];
        p.shots[1].crowds = [
          {
            id: 'bad_armies',
            label: 'Marching Soldiers',
            faction: 'american',
            role: 'soldier',
            formation: 'march_column',
            count: 120,
            originX: 0,
            originZ: 8,
            prop: 'rifle',
          },
        ];
        p.shots[2].crowds![0].originX = 9.0;
        p.shots[3].actors[0].moveToX = 18;
        p.shots[4].cameraMovement = 'static';
        p.shots[4].camEndPos = [...p.shots[4].camStartPos];
        p.shots[4].fovEnd = p.shots[4].fovStart;
        p.shots = p.shots.map((s) => ({ ...s, dofStrength: 10 }));
        return p;
      })(),
    ];

    const emittedTypes = new Set<QaFixActionType>();
    for (const plan of plans) {
      const report = runLayerADeterministicChecks(plan);
      for (const issue of report.issues) {
        emittedTypes.add(issue.fixAction.type);
        assert.equal(
          typeof QA_FIX_EXECUTOR_MAP[issue.fixAction.type],
          'function',
          `Layer A emitted '${issue.fixAction.type}' without a Step 4 executor`
        );
      }
    }
    assert.ok(emittedTypes.size >= 4);
  });

  it('executes every single one of the 13 fixAction types cleanly while NEVER mutating narration or timing', () => {
    const base = buildMyPlan();

    const sampleActions: Record<QaFixActionType, QaFixAction> = {
      'camera.pullBack': { type: 'camera.pullBack', shotIndex: 2, params: { pullCrowdIntoFrame: true } },
      'camera.pushIn': { type: 'camera.pushIn', shotIndex: 1, params: { deltaFraction: 0.2 } },
      'camera.changeShotType': { type: 'camera.changeShotType', shotIndex: 9, params: { to: 'closeup' } },
      'actor.move': { type: 'actor.move', shotIndex: 0, params: { offsetX: 0.8 } },
      'actor.changePose': { type: 'actor.changePose', shotIndex: 0, params: { action: 'wave', armL: 'hang', armR: 'up' } },
      'actor.changeExpression': { type: 'actor.changeExpression', shotIndex: 0, params: { expression: 'shock' } },
      'object.move': { type: 'object.move', shotIndex: 0, params: { kind: 'newspaper' } },
      'object.remove': { type: 'object.remove', shotIndex: 0, params: { kind: 'crate' } },
      'object.replace': { type: 'object.replace', shotIndex: 3, params: { addKind: 'document' } },
      'crowd.changeRole': { type: 'crowd.changeRole', shotIndex: 2, params: { role: 'civilian', faction: 'neutral' } },
      'landmark.offset': { type: 'landmark.offset', shotIndex: 0, params: { minSidewaysM: 3.5 } },
      'transition.shorten': { type: 'transition.shorten', shotIndex: 10, params: { maxBlurFrames: 4 } },
      'shot.swapOrder': { type: 'shot.swapOrder', shotIndex: 0, params: { withShotIndex: 1 } },
    };

    for (const type of QA_FIX_ACTION_LIST) {
      const action = sampleActions[type];
      const working = cloneJson(base);
      // Ensure landmark exists for landmark.offset test
      if (type === 'landmark.offset') {
        working.shots[0].sceneObjects = [
          ...(working.shots[0].sceneObjects || []),
          { id: 'lm_eiffel', kind: 'eiffel_tower', x: 0, z: -20 },
        ];
      }
      const res = applyQaFixAction(working, action);
      assert.equal(res.applied, true, `Expected executor '${type}' to apply cleanly`);
      assertPlanTimingAndNarrationPreserved(working, res.plan);
    }
  });
});
