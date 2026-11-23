import assert from 'node:assert/strict';
import test from 'node:test';
import { clampTextureLightingSpec, resolveDefaultEnvironmentArtSpec } from '../shared/agents';
import { LIGHT_PRESETS } from './storyCompiler';
import { directShotLighting, resolveEffectiveQualityProfile } from './lightingDirector';

const baseTex = clampTextureLightingSpec(undefined);

test('lightingDirector produces practical point lights for lanterns and workshop interior', () => {
  const envWorkshop = resolveDefaultEnvironmentArtSpec('lab_workshop');
  const rig = directShotLighting({
    biome: 'lab_workshop',
    presetId: 'morning',
    light: LIGHT_PRESETS.morning,
    sunDir: [0.5, 0.5, 0.5],
    camPos: [0, 2.2, 6.2],
    camLook: [0, 1.5, -1.5],
    actors: [{ pos: [0, -1], visible: true }],
    sceneObjects: [{ id: 'desk_1', kind: 'desk', x: 0, z: -0.5 }],
    fx: [],
    shadow: { c: [0, 0, 0], r: 20 },
    texArt: baseTex,
    envArt: envWorkshop,
    viewportWidth: 540,
  });

  assert.equal(rig.moodTag, 'indoor_practical');
  assert.ok(rig.pointLights.length >= 2, 'workshop should activate workbench globe & desk lamp practical lights');
  assert.ok(rig.aoStrength > 0.5, 'indoor workshop should preserve strong subtle contact AO');
  assert.ok(rig.rimIntensity > 0.7, 'indoor hero needs warm rim separation');
});

test('lightingDirector attaches warm point lights to lantern objects and active explosions', () => {
  const envTown = resolveDefaultEnvironmentArtSpec('town_square');
  const rig = directShotLighting({
    biome: 'town_square',
    presetId: 'night',
    light: LIGHT_PRESETS.night,
    sunDir: [-0.4, 0.65, 0.5],
    camPos: [0, 2.5, 10],
    camLook: [0, 1.4, 0],
    actors: [{ pos: [-1, 0], visible: true }],
    sceneObjects: [
      { id: 'lan1', kind: 'lantern', x: -2, y: 0, z: 1 },
      { id: 'lan2', kind: 'lantern', x: 3, y: 0, z: -2 },
    ],
    fx: [{ kind: 'explosion', pos: [1, 1.2, 0], alpha: 1 }],
    shadow: { c: [0, 0, 0], r: 22 },
    texArt: baseTex,
    envArt: envTown,
    viewportWidth: 1080,
  });

  assert.equal(rig.moodTag, 'nocturne_moon_rim');
  assert.equal(rig.pointLights.length, 3, 'should cap practical point lights at 3 shader slots');
  assert.equal(rig.pointLights[0].source, 'lantern');
  assert.equal(rig.pointLights[2].source, 'explosion');
  assert.ok(rig.rimColor[2] > rig.rimColor[0], 'night shot should produce cool moonlight rim tint');
  assert.ok(rig.rimIntensity > 1.0, 'night shot should boost rim separation');
});

test('lightingDirector disables heavy post passes on performance profile and scales shadow res cleanly', () => {
  const envIsland = resolveDefaultEnvironmentArtSpec('island_coast');
  const perfTex = clampTextureLightingSpec({ qualityProfile: 'performance' });
  const cineTex = clampTextureLightingSpec({ qualityProfile: 'cinematic' });

  const perfRig = directShotLighting({
    biome: 'island_coast',
    presetId: 'golden',
    light: LIGHT_PRESETS.golden,
    sunDir: [0.2, 0.2, -0.9],
    camPos: [0, 2, 12],
    camLook: [0, 1.2, 0],
    actors: [{ pos: [0, 0], visible: true }],
    shadow: { c: [0, 0, 0], r: 22 },
    texArt: perfTex,
    envArt: envIsland,
    viewportWidth: 540,
  });

  const cineRig = directShotLighting({
    biome: 'island_coast',
    presetId: 'golden',
    light: LIGHT_PRESETS.golden,
    sunDir: [0.2, 0.2, -0.9],
    camPos: [0, 2, 12],
    camLook: [0, 1.2, 0],
    actors: [{ pos: [0, 0], visible: true }],
    shadow: { c: [0, 0, 0], r: 22 },
    texArt: cineTex,
    envArt: envIsland,
    viewportWidth: 1080,
  });

  assert.equal(perfRig.aoStrength, 0);
  assert.equal(perfRig.bloomStrength, 0);
  assert.equal(perfRig.volumetricStrength, 0);
  assert.ok(cineRig.aoStrength > 0.6);
  assert.ok(cineRig.bloomStrength > 0.3);
  assert.ok(cineRig.volumetricStrength > 0.35);
  assert.ok(cineRig.shadowMapSize > perfRig.shadowMapSize);
  assert.equal(resolveEffectiveQualityProfile('cinematic', { width: 360, isSoftwareGl: true }), 'balanced');
});

test('lightingDirector tightens shadow frustum around nearby closeup actors', () => {
  const env = resolveDefaultEnvironmentArtSpec('mountain_village');
  const closeupRig = directShotLighting({
    biome: 'mountain_village',
    presetId: 'day',
    light: LIGHT_PRESETS.day,
    sunDir: [0.4, 0.8, 0.4],
    camPos: [0, 1.8, 5],
    camLook: [0, 1.3, 0],
    actors: [
      { pos: [-1, 0], visible: true },
      { pos: [1, 0.5], visible: true },
    ],
    shadow: { c: [0, 0, 0], r: 22 },
    texArt: baseTex,
    envArt: env,
    viewportWidth: 540,
  });

  assert.ok(closeupRig.shadowRadiusWorld < 20, `expected tight shadow frustum for closeups, got ${closeupRig.shadowRadiusWorld}`);
  assert.ok(closeupRig.shadowNormalBias > 0 && closeupRig.shadowBias < 0);
});
