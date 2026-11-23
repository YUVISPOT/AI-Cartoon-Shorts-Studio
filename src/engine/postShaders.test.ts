import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import type { LightPresetId } from '../shared/types';
import {
  GRADE_PRESETS,
  MATERIAL_CLASS_PROPS,
  SKY_PALETTES,
  TWO_TONE_PRESETS,
  buildAoBlurFragmentShader,
  buildBloomExtractShader,
  buildBlurSeparableShader,
  buildDofBleedFragmentShader,
  buildInkGradeFragmentShader,
  buildSsaoFragmentShader,
  buildTransitionWhipFragmentShader,
  buildVolumetricShaftShader,
  evalHermiteCurve,
  gradeColorSRGB,
  resolvePresetLook,
} from './postShaders';

const PRESETS: LightPresetId[] = ['day', 'morning', 'golden', 'night', 'memory'];

test('all lighting presets provide complete TwoTone, Sky4, and Hermite Grade configs', () => {
  for (const id of PRESETS) {
    assert.ok(TWO_TONE_PRESETS[id], `missing TWO_TONE_PRESETS[${id}]`);
    assert.ok(SKY_PALETTES[id], `missing SKY_PALETTES[${id}]`);
    assert.ok(GRADE_PRESETS[id], `missing GRADE_PRESETS[${id}]`);
    assert.equal(SKY_PALETTES[id].colors.length, 4);
    assert.equal(SKY_PALETTES[id].stops.length, 3);
    assert.equal(GRADE_PRESETS[id].ky.length, 7);
    assert.equal(GRADE_PRESETS[id].km.length, 7);
  }
});

test('Hermite tone curve is bounded [0,1] and monotonically non-decreasing for all presets', () => {
  for (const id of PRESETS) {
    const g = GRADE_PRESETS[id];
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const x = i / 100;
      const y = evalHermiteCurve(x, g.ky, g.km);
      assert.ok(Number.isFinite(y) && y >= 0 && y <= 1, `${id} out of range at x=${x}: ${y}`);
      assert.ok(y + 1e-6 >= prev, `${id} decreased at x=${x}: ${y} < ${prev}`);
      prev = y;
    }
  }
});

test('gradeColorSRGB preserves bounded sRGB and applies expected contrast/saturation character', () => {
  const sample: [number, number, number] = [0.22, 0.56, 0.34];
  const dayOut = gradeColorSRGB(sample, GRADE_PRESETS.day);
  const memOut = gradeColorSRGB(sample, GRADE_PRESETS.memory);
  for (const c of [...dayOut, ...memOut]) {
    assert.ok(Number.isFinite(c) && c >= 0 && c <= 1);
  }
  const dayChroma = Math.max(...dayOut) - Math.min(...dayOut);
  const memChroma = Math.max(...memOut) - Math.min(...memOut);
  assert.ok(dayChroma > memChroma, 'memory grade should have lower chroma than day grade');
});

test('resolvePresetLook matches explicit id and infers blended presets accurately', () => {
  assert.equal(resolvePresetLook({ id: 'golden', el: 10, sun: [1.6, 0.98, 0.5], sat: 1.14 }).presetId, 'golden');
  assert.equal(resolvePresetLook({ el: 42, sun: [0.34, 0.44, 0.72], sat: 0.82 }).presetId, 'night');
  assert.equal(resolvePresetLook({ el: 13, sun: [1.0, 0.66, 0.58], sat: 0.7 }).presetId, 'memory');
  assert.equal(resolvePresetLook({ el: 50, sun: [1.2, 1.12, 0.97], sat: 1.1 }).presetId, 'day');
});

test('Three.js 0.160.0 shader chunks and cinematic post-shader builders expose expected hooks', () => {
  const lightsBegin = THREE.ShaderChunk.lights_fragment_begin;
  assert.match(
    lightsBegin,
    /directLight\.color\s*\*=\s*\(\s*directLight\.visible\s*&&\s*receiveShadow\s*\)\s*\?\s*getShadow\(/,
    'lights_fragment_begin shadow line anchor missing'
  );
  const lambertFrag = THREE.ShaderLib.lambert.fragmentShader;
  assert.ok(lambertFrag.includes('#include <lights_fragment_begin>'));
  assert.ok(lambertFrag.includes('#include <lights_fragment_end>'));
  assert.ok(
    lambertFrag.includes('vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;')
  );

  // Distinct surface physics per material class
  assert.ok(MATERIAL_CLASS_PROPS.copper[1] > 0.85, 'copper must be metallic');
  assert.ok(MATERIAL_CLASS_PROPS.wood[0] < MATERIAL_CLASS_PROPS.soil[0], 'wood smoother than soil');
  assert.ok(MATERIAL_CLASS_PROPS.foliage[3] > 0.4, 'foliage must support backlit subsurface wrap');

  const inkSrc = buildInkGradeFragmentShader(4, 1.0, true);
  assert.ok(inkSrc.includes('evalHermite'));
  assert.ok(inkSrc.includes('applyGradeSRGB'));
  assert.ok(inkSrc.includes('acesFilmic'));
  assert.ok(inkSrc.includes('tAO') && inkSrc.includes('tBloom') && inkSrc.includes('tVol'));
  const ssaoSrc = buildSsaoFragmentShader(8, true);
  assert.ok(ssaoSrc.includes('uAoRadius'));
  const aoBlurSrc = buildAoBlurFragmentShader(true);
  assert.ok(aoBlurSrc.includes('tAO'));
  const bloomSrc = buildBloomExtractShader(true);
  assert.ok(bloomSrc.includes('uThreshold'));
  const blurSrc = buildBlurSeparableShader(true);
  assert.ok(blurSrc.includes('uDir'));
  const volSrc = buildVolumetricShaftShader(12, true);
  assert.ok(volSrc.includes('uLightUv') && volSrc.includes('uVolColor'));
  const dofSrc = buildDofBleedFragmentShader(12, 8, true);
  assert.ok(dofSrc.includes('signedCoc'));
  assert.ok(dofSrc.includes('fgAcc'));
  const whipSrc = buildTransitionWhipFragmentShader(true);
  assert.ok(whipSrc.includes('uWhip'));
});
