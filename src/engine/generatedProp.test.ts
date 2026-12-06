import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { buildMyPlan } from '../../scripts/my-plan';
import type { ShotPlan } from '../shared/types';
import { globalAssetLibrary } from './assetLibrary';
import {
  buildDeclarativeEiffelTowerJson,
  MAX_GENERATED_PROP_JSON_BYTES,
  MAX_GENERATED_PROP_PRIMITIVES,
  validateGeneratedPropJson,
} from './generatedPropSchema';
import { runLayerADeterministicChecks } from './previewQaLayerA';
import { buildGeneratedPropGroup } from './propBuilder3d';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('Declarative 3D Prop Schema, Three.js Builder & Preview QA Layer A', () => {
  it('rejects oversized primitive counts (> 60) and oversized byte payloads (> 48KB)', () => {
    const tooManyParts = Array.from({ length: MAX_GENERATED_PROP_PRIMITIVES + 1 }, (_, i) => ({
      id: `box_${i}`,
      role: 'secondary',
      shape: 'box',
      position: [0, i * 0.2, 0],
      dims: [0.5, 0.2, 0.5],
      colorHex: '#8b5e3c',
      materialClass: 'wood',
    }));

    const overCountRes = validateGeneratedPropJson({
      name: 'Oversized Tower',
      category: 'structure',
      parts: tooManyParts,
    });
    assert.equal(overCountRes.ok, false);
    assert.ok(overCountRes.errors.some((e) => e.includes('60')));

    const hugeDescription = 'A'.repeat(MAX_GENERATED_PROP_JSON_BYTES + 200);
    const overBytesRes = validateGeneratedPropJson({
      name: 'Huge JSON Prop',
      description: hugeDescription,
      parts: [
        {
          id: 'p1',
          shape: 'box',
          position: [0, 0.5, 0],
          dims: [1, 1, 1],
          colorHex: '#4b5563',
        },
      ],
    });
    assert.equal(overBytesRes.ok, false);
    assert.ok(overBytesRes.errors.some((e) => /byte limit/i.test(e)));
  });

  it('rejects malicious JSON (prototype pollution, code-injection tokens, bad shapes/colors, out-of-bounds coords)', () => {
    const protoPayload =
      '{"__proto__":{"polluted":true},"name":"Prototype Prop","parts":[{"shape":"box","position":[0,0.5,0],"dims":[1,1,1],"colorHex":"#112233"}]}';
    const protoRes = validateGeneratedPropJson(protoPayload);
    assert.equal(protoRes.ok, false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const scriptInjection = validateGeneratedPropJson({
      name: 'Evil Prop',
      description: '() => { eval("process.env"); } <script>alert(1)</script>',
      parts: [
        {
          id: 'p1',
          shape: 'box',
          position: [0, 0.5, 0],
          dims: [1, 1, 1],
          colorHex: '#112233',
        },
      ],
    });
    assert.equal(scriptInjection.ok, false);

    const badShapeAndBounds = validateGeneratedPropJson({
      name: 'Out of Bounds Prop',
      parts: [
        {
          id: 'bad1',
          shape: 'script_mesh',
          position: [500, 0, 0],
          dims: [1, 1, 1],
          colorHex: 'not-a-hex',
        },
      ],
    });
    assert.equal(badShapeAndBounds.ok, false);
    assert.ok(badShapeAndBounds.errors.length >= 1);

    const nonFiniteStr = validateGeneratedPropJson({
      name: 'Out of Bounds Coords',
      parts: [
        {
          id: 'p1',
          shape: 'box',
          position: [999, 0, 0],
          dims: [1, 1, 1],
          colorHex: '#334455',
        },
      ],
    });
    assert.equal(nonFiniteStr.ok, false);
  });

  it('regenerates the Eiffel Tower from declarative JSON alone and builds a grounded Three.js Group', () => {
    const rawJson = JSON.stringify(buildDeclarativeEiffelTowerJson());
    const result = validateGeneratedPropJson(rawJson);
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.ok(result.spec);

    const spec = result.spec!;
    assert.equal(spec.parts.length, 24);
    assert.equal(spec.inkOutline, true);
    assert.ok(spec.boundsHeight > 15, `Expected Eiffel Tower boundsHeight > 15, got ${spec.boundsHeight}`);

    const shapes = new Set(spec.parts.map((p) => p.shape));
    for (const expectedShape of ['box', 'rounded_box', 'cylinder', 'cone', 'sphere', 'lathe', 'extrude']) {
      assert.ok(shapes.has(expectedShape as typeof spec.parts[number]['shape']), `Missing shape ${expectedShape}`);
    }

    const group = buildGeneratedPropGroup(spec, { addCreaseOutlines: true });
    let meshCount = 0;
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) meshCount++;
    });
    assert.equal(meshCount, 24);

    const bbox = new THREE.Box3().setFromObject(group);
    assert.ok(Math.abs(bbox.min.y) < 0.05, `Expected grounded Eiffel Tower min.y ~ 0, got ${bbox.min.y}`);
    assert.ok(bbox.max.y - bbox.min.y > 15, 'Expected built Three.js Eiffel Tower height > 15');
  });

  it('passes Preview QA Layer A MISSING_STORY_OBJECT check when Eiffel Tower exists as a generated_prop', () => {
    const rawJson = JSON.stringify(buildDeclarativeEiffelTowerJson());
    const validated = validateGeneratedPropJson(rawJson, {
      idHint: 'genprop_eiffel_test',
      nameHint: 'Eiffel Tower',
    });
    assert.equal(validated.ok, true);
    const eiffelSpec = validated.spec!;

    globalAssetLibrary.registerGeneratedPropAsset({
      id: eiffelSpec.id,
      name: eiffelSpec.name,
      category: eiffelSpec.category,
      description: eiffelSpec.description,
      promptHash: 'eiffel-test-hash',
    });

    const base = cloneJson(buildMyPlan());
    const makeShotPlan = (includeGeneratedEiffel: boolean): ShotPlan => ({
      ...base,
      totalFrames: 90,
      proceduralModels: includeGeneratedEiffel ? [eiffelSpec] : [],
      shots: [
        {
          ...base.shots[0],
          id: 'shot_eiffel_generated_0',
          index: 0,
          startFrame: 0,
          endFrame: 90,
          narration: 'Victor Lustig stood beneath the towering Eiffel Tower in Paris.',
          sceneDescription: 'Victor Lustig stands on a Paris boulevard with the Eiffel Tower rising behind him.',
          shotType: 'medium',
          cameraAngle: 'Medium shot',
          cameraMovement: 'push_in',
          camStartPos: [0, 1.4, 15.2],
          camStartLook: [0, 1.5, 10],
          camEndPos: [0, 1.4, 14.1],
          camEndLook: [0, 1.5, 10],
          fovStart: 40,
          fovEnd: 37,
          actors: [
            {
              characterId: 'lustig',
              view: 'front',
              x: -0.9,
              z: 10,
              mode: 'stand',
              action: 'idle',
              expression: 'smile',
              armL: 'hang',
              armR: 'hang',
            },
          ],
          crowds: [],
          sceneObjects: includeGeneratedEiffel
            ? [
                {
                  id: 'eiffel_generated_1',
                  kind: 'generated_prop',
                  label: 'Eiffel Tower',
                  assetId: eiffelSpec.id,
                  modelId: eiffelSpec.id,
                  modelSpec: eiffelSpec,
                  x: 2.2,
                  z: -24,
                  scale: 0.48,
                },
              ]
            : [],
        },
      ],
    });

    const missingReport = runLayerADeterministicChecks(makeShotPlan(false));
    assert.ok(
      missingReport.issues.some((i) => i.code === 'MISSING_STORY_OBJECT'),
      'Expected MISSING_STORY_OBJECT when Eiffel Tower is absent from sceneObjects'
    );

    const presentReport = runLayerADeterministicChecks(makeShotPlan(true));
    const storyObjectIssues = presentReport.issues.filter(
      (i) =>
        i.code === 'MISSING_STORY_OBJECT' ||
        i.code === 'STORY_OBJECT_OUT_OF_FRAME'
    );
    assert.equal(
      storyObjectIssues.length,
      0,
      `Expected zero MISSING_STORY_OBJECT / STORY_OBJECT_OUT_OF_FRAME issues for generated_prop Eiffel Tower, got: ${JSON.stringify(storyObjectIssues)}`
    );
  });
});
