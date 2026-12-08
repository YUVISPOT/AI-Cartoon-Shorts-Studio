import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { buildMyPlan } from '../../scripts/my-plan';
import type { ShotPlan } from '../shared/types';
import { globalAssetLibrary } from './assetLibrary';
import {
  buildDeclarativeEiffelTowerJson,
  classifyPropSizeCategory,
  MAX_GENERATED_PROP_JSON_BYTES,
  MAX_GENERATED_PROP_PRIMITIVES,
  resolveBuiltinSceneObjectKind,
  validateGeneratedPropJson,
} from './generatedPropSchema';
import { runLayerADeterministicChecks } from './previewQaLayerA';
import { buildGeneratedPropGroup } from './propBuilder3d';
import { placePropInShotSafely } from './sceneValidation';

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

  it('pads 2-number dims [radius, height] for cone and cylinder to [radius, height, radius]', () => {
    const res = validateGeneratedPropJson({
      name: 'Brass Bell',
      category: 'prop',
      description: 'Two-part bell using 2-number dims for cylinder and cone',
      parts: [
        { id: 'handle', role: 'secondary', shape: 'cylinder', position: [0, 0.45, 0], dims: [0.05, 0.3], colorHex: '#6b4226', materialClass: 'wood' },
        { id: 'body', role: 'primary', shape: 'cone', position: [0, 0.2, 0], dims: [0.22, 0.4], colorHex: '#d4af37', materialClass: 'copper' },
      ],
    });
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.ok(res.spec);
    assert.equal(res.spec!.parts[0].dims?.length, 3);
    assert.equal(res.spec!.parts[1].dims?.length, 3);
    // Padded 3rd element equals first radius (proportionally scaled if category-normalized)
    assert.equal(res.spec!.parts[0].dims![0], res.spec!.parts[0].dims![2]);
    assert.equal(res.spec!.parts[1].dims![0], res.spec!.parts[1].dims![2]);

    const group = buildGeneratedPropGroup(res.spec!, { addCreaseOutlines: true });
    const box = new THREE.Box3().setFromObject(group);
    assert.ok(box.max.y - box.min.y > 0.25);
  });

  it('normalizes generated prop bounding boxes to category-based heights (landmark, building, vehicle, small_prop)', () => {
    const tinyLighthouse = validateGeneratedPropJson({
      name: 'Coastal Lighthouse',
      category: 'structure',
      description: 'Harbor stone lighthouse monument',
      parts: [
        { id: 'shaft', role: 'primary', shape: 'cylinder', position: [0, 0.5, 0], dims: [0.2, 1.0, 0.25], colorHex: '#f1f5f9', materialClass: 'stone' },
        { id: 'roof', role: 'secondary', shape: 'cone', position: [0, 1.1, 0], dims: [0.22, 0.2, 0.22], colorHex: '#b91c1c', materialClass: 'copper' },
      ],
    });
    assert.equal(tinyLighthouse.ok, true, tinyLighthouse.errors.join('; '));
    assert.equal(classifyPropSizeCategory(tinyLighthouse.spec!), 'landmark');
    assert.ok(tinyLighthouse.spec!.boundsHeight >= 14 && tinyLighthouse.spec!.boundsHeight <= 22);

    const giantStall = validateGeneratedPropJson({
      name: 'Market Stall',
      category: 'structure',
      description: 'Wooden street stall',
      parts: [
        { id: 'base', role: 'primary', shape: 'box', position: [0, 7, 0], dims: [4, 14, 2], colorHex: '#7c5032', materialClass: 'wood' },
        { id: 'roof', role: 'secondary', shape: 'box', position: [0, 14.5, 0], dims: [4.5, 1, 2.5], colorHex: '#b45309', materialClass: 'fabric' },
      ],
    });
    assert.equal(giantStall.ok, true, giantStall.errors.join('; '));
    assert.equal(classifyPropSizeCategory(giantStall.spec!), 'building');
    assert.ok(giantStall.spec!.boundsHeight >= 2.5 && giantStall.spec!.boundsHeight <= 7.5);

    const tinyCar = validateGeneratedPropJson({
      name: 'Vintage Coupe',
      category: 'vehicle',
      description: 'Classic sedan',
      parts: [
        { id: 'body', role: 'primary', shape: 'box', position: [0, 0.1, 0], dims: [0.2, 0.15, 0.4], colorHex: '#1e3a8a', materialClass: 'iron' },
        { id: 'cabin', role: 'secondary', shape: 'box', position: [0, 0.2, 0], dims: [0.16, 0.12, 0.2], colorHex: '#334155', materialClass: 'iron' },
      ],
    });
    assert.equal(tinyCar.ok, true, tinyCar.errors.join('; '));
    assert.equal(classifyPropSizeCategory(tinyCar.spec!), 'vehicle');
    assert.ok(tinyCar.spec!.boundsHeight >= 1.4 && tinyCar.spec!.boundsHeight <= 2.8);

    const giantKey = validateGeneratedPropJson({
      name: 'Telegraph Key',
      category: 'prop',
      description: 'Handheld brass key',
      parts: [
        { id: 'plinth', role: 'primary', shape: 'box', position: [0, 3, 0], dims: [4, 6, 4], colorHex: '#6b4226', materialClass: 'wood' },
        { id: 'arm', role: 'secondary', shape: 'box', position: [0, 7, 0], dims: [1, 2, 3], colorHex: '#d4af37', materialClass: 'copper' },
      ],
    });
    assert.equal(giantKey.ok, true, giantKey.errors.join('; '));
    assert.equal(classifyPropSizeCategory(giantKey.spec!), 'small_prop');
    assert.ok(giantKey.spec!.boundsHeight >= 0.35 && giantKey.spec!.boundsHeight <= 1.35);

    const keyGroup = buildGeneratedPropGroup(giantKey.spec!, { addCreaseOutlines: false });
    const keyBox = new THREE.Box3().setFromObject(keyGroup);
    const keyH = keyBox.max.y - keyBox.min.y;
    assert.ok(keyH >= 0.34 && keyH <= 1.4, `Expected small_prop Three.js height in [0.35, 1.35], got ${keyH}`);
  });

  it('prefers built-in kinds (eiffel_tower, train, hotel_facade) before custom prop generation', () => {
    assert.equal(resolveBuiltinSceneObjectKind('Eiffel Tower'), 'eiffel_tower');
    assert.equal(resolveBuiltinSceneObjectKind('Steam Locomotive', '1920s train'), 'train');
    assert.equal(resolveBuiltinSceneObjectKind('hotel_facade'), 'hotel_facade');
    assert.equal(resolveBuiltinSceneObjectKind('Grand Hotel'), 'hotel_facade');
    assert.equal(resolveBuiltinSceneObjectKind('Coastal Lighthouse'), null);
    assert.equal(resolveBuiltinSceneObjectKind('Market Stall'), null);
  });

  it('regression: realEiffelPlan baseline matches score 0 / 25 errors / 21 warnings and clean shot 1 framing', () => {
    const fixtureRaw = fsSync.readFileSync(
      new URL('./fixtures/realEiffelPlan.json', import.meta.url),
      'utf8'
    );
    const realPlan = JSON.parse(fixtureRaw) as ShotPlan;
    assert.equal(realPlan.shots.length, 21);

    const baselineReport = runLayerADeterministicChecks(realPlan);
    assert.equal(baselineReport.score, 0);
    assert.equal(baselineReport.errorCount, 25);
    assert.equal(baselineReport.warningCount, 21);

    const shot1BaselineIssues = baselineReport.issues.filter(
      (i) => i.shotIndex === 0 && (i.code === 'FACE_HIDDEN' || i.code === 'WALL_DOMINATES_FRAME')
    );
    assert.equal(shot1BaselineIssues.length, 0);
  });

  it('regression: realEiffelPlan shot 1 has no FACE_HIDDEN or WALL_DOMINATES_FRAME after attaching normalized generated props', () => {
    const fixtureRaw = fsSync.readFileSync(
      new URL('./fixtures/realEiffelPlan.json', import.meta.url),
      'utf8'
    );
    const realPlan = JSON.parse(fixtureRaw) as ShotPlan;

    const lighthouseRes = validateGeneratedPropJson({
      name: 'Harbor Lighthouse',
      category: 'structure',
      description: 'Tall beacon tower',
      parts: [
        { id: 'base', role: 'primary', shape: 'cylinder', position: [0, 1, 0], dims: [2, 2, 2.4], colorHex: '#7c7f85', materialClass: 'stone' },
        { id: 'shaft', role: 'primary', shape: 'cylinder', position: [0, 8, 0], dims: [1.1, 12, 1.8], colorHex: '#f8fafc', materialClass: 'plaster' },
        { id: 'roof', role: 'secondary', shape: 'cone', position: [0, 15, 0], dims: [1.3, 2], colorHex: '#b91c1c', materialClass: 'copper' },
      ],
    });
    assert.equal(lighthouseRes.ok, true);
    const lighthouseSpec = lighthouseRes.spec!;

    const stallRes = validateGeneratedPropJson({
      name: 'Street Newspaper Kiosk',
      category: 'structure',
      description: 'Wooden Parisian newsstand',
      parts: [
        { id: 'counter', role: 'primary', shape: 'box', position: [0, 0.5, 0], dims: [2.2, 1.0, 1.1], colorHex: '#6b4226', materialClass: 'wood' },
        { id: 'canopy', role: 'secondary', shape: 'box', position: [0, 2.3, 0], dims: [2.4, 0.2, 1.3], colorHex: '#1e3a8a', materialClass: 'fabric' },
      ],
    });
    assert.equal(stallRes.ok, true);
    const stallSpec = stallRes.spec!;

    const modifiedPlan = cloneJson(realPlan);
    const shot1 = modifiedPlan.shots[0];
    const placedLandmark = placePropInShotSafely(
      {
        id: 'genprop_lighthouse_s0',
        kind: 'generated_prop',
        label: 'Harbor Lighthouse',
        assetId: lighthouseSpec.id,
        modelId: lighthouseSpec.id,
        modelSpec: lighthouseSpec,
        x: 0,
        z: 0,
        scale: 1,
      },
      shot1,
      shot1.sceneObjects || [],
      modifiedPlan.biome,
      modifiedPlan.characters || []
    );

    const cam0 = shot1.camStartPos;
    const primary0 = shot1.actors[0];
    const distFromCam = Math.hypot(placedLandmark.x - cam0[0], placedLandmark.z - cam0[2]);
    assert.ok(distFromCam >= 18, `Expected landmark >= 18m from camera, got ${distFromCam.toFixed(2)}m`);
    const sideDist = Math.abs(placedLandmark.x - primary0.x);
    assert.ok(sideDist >= 3, `Expected landmark >= 3m sideways from primary actor, got ${sideDist.toFixed(2)}m`);

    const placedStall = placePropInShotSafely(
      {
        id: 'genprop_kiosk_s0',
        kind: 'generated_prop',
        label: 'Street Newspaper Kiosk',
        assetId: stallSpec.id,
        modelId: stallSpec.id,
        modelSpec: stallSpec,
        x: 0,
        z: 0,
        scale: 1,
      },
      shot1,
      [...(shot1.sceneObjects || []), placedLandmark],
      modifiedPlan.biome,
      modifiedPlan.characters || []
    );

    shot1.sceneObjects = [...(shot1.sceneObjects || []), placedLandmark, placedStall];
    modifiedPlan.proceduralModels = [
      ...(modifiedPlan.proceduralModels || []),
      lighthouseSpec,
      stallSpec,
    ];

    const postReport = runLayerADeterministicChecks(modifiedPlan);
    const shot1PostBad = postReport.issues.filter(
      (i) =>
        i.shotIndex === 0 &&
        (i.code === 'FACE_HIDDEN' ||
          i.code === 'WALL_DOMINATES_FRAME' ||
          i.code === 'LANDMARK_BLOCKS_ACTOR_HEAD')
    );
    assert.equal(
      shot1PostBad.length,
      0,
      `Expected zero FACE_HIDDEN / WALL_DOMINATES_FRAME / LANDMARK_BLOCKS_ACTOR_HEAD in shot 1, got: ${JSON.stringify(shot1PostBad)}`
    );
  });
});
