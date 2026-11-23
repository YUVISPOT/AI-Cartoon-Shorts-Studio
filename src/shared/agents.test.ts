import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_ROLES_META,
  clampCinematographySpec,
  clampEnvironmentArtSpec,
  clampTextureLightingSpec,
  createDefaultAgentAssignments,
  isAgentRoleId,
  mergeAgentAssignmentUpdate,
  normalizeAgentAssignments,
  resolvePlanArtDirection,
} from './agents';

test('defines all 6 focused specialist video production agents', () => {
  const roles = AGENT_ROLES_META.map((m) => m.role);
  assert.deepEqual(roles.sort(), ['audio', 'character', 'cinematography', 'environment', 'script', 'texture']);
  assert.equal(isAgentRoleId('texture'), true);
  assert.equal(isAgentRoleId('unknown'), false);
});

test('createDefaultAgentAssignments and normalizeAgentAssignments preserve custom focus notes', () => {
  const defaults = createDefaultAgentAssignments();
  assert.equal(defaults.texture.enabled, true);
  assert.equal(defaults.environment.status, 'idle');

  const updated = mergeAgentAssignmentUpdate(defaults, 'texture', {
    focusNote: 'Deep weathered stone relief with warm rim bounce',
    status: 'ready',
    lastSummary: 'Applied weathered_natural micro-relief 1.45',
  });
  const normalized = normalizeAgentAssignments(updated);
  assert.equal(normalized.texture.focusNote, 'Deep weathered stone relief with warm rim bounce');
  assert.equal(normalized.texture.status, 'ready');
  assert.equal(normalized.character.focusNote, defaults.character.focusNote);
});

test('art direction clamp helpers bound out-of-range numeric values cleanly', () => {
  const env = clampEnvironmentArtSpec(
    {
      biome: 'island_coast',
      atmosphere: 'misty',
      fogDensity: 99,
      skySaturation: -5,
      cloudDensity: 4,
      propRichness: 'dense',
    },
    'town_square'
  );
  assert.equal(env.biome, 'island_coast');
  assert.equal(env.atmosphere, 'misty');
  assert.equal(env.fogDensity, 1.8);
  assert.equal(env.skySaturation, 0.6);
  assert.equal(env.cloudDensity, 1.5);

  const tex = clampTextureLightingSpec({
    qualityProfile: 'balanced',
    surfaceStyle: 'cinematic_film',
    microRelief: 10,
    materialContrast: 0.1,
    inkWeight: 9,
    fillLightBoost: 0,
    specularBoost: 5,
    warmthShift: -2,
    shadowSoftness: 12,
    keyLightIntensity: 10,
    ambientIntensity: 0,
    rimLightIntensity: 9,
    aoIntensity: 5,
    bloomIntensity: 5,
    exposure: 5,
    envIntensity: 5,
    volumetricIntensity: 5,
  });
  assert.equal(tex.qualityProfile, 'balanced');
  assert.equal(tex.microRelief, 2.2);
  assert.equal(tex.materialContrast, 0.6);
  assert.equal(tex.inkWeight, 1.6);
  assert.equal(tex.fillLightBoost, 0.5);
  assert.equal(tex.specularBoost, 1.8);
  assert.equal(tex.warmthShift, -0.25);
  assert.equal(tex.shadowSoftness, 3.2);
  assert.equal(tex.keyLightIntensity, 1.6);
  assert.equal(tex.ambientIntensity, 0.5);
  assert.equal(tex.rimLightIntensity, 1.8);
  assert.equal(tex.aoIntensity, 1.5);
  assert.equal(tex.bloomIntensity, 1.2);
  assert.equal(tex.exposure, 1.5);
  assert.equal(tex.envIntensity, 1.6);
  assert.equal(tex.volumetricIntensity, 1.4);

  const cam = clampCinematographySpec({ pacingStyle: 'dramatic_epic', cameraEnergy: 'dynamic' });
  assert.equal(cam.pacingStyle, 'dramatic_epic');
  assert.equal(cam.cameraEnergy, 'dynamic');

  const resolved = resolvePlanArtDirection({ biome: 'lab_workshop' });
  assert.equal(resolved.environment.biome, 'lab_workshop');
  assert.equal(resolved.texture.surfaceStyle, 'crisp_hd_toon');
  assert.equal(resolved.texture.qualityProfile, 'balanced');
  assert.ok(resolved.texture.rimLightIntensity > 0);
  assert.ok(resolved.texture.aoIntensity > 0);
});
