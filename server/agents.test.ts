import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultAgentAssignments } from '../src/shared/agents';
import type { ShotPlan } from '../src/shared/types';
import {
  applyAudioCuesToPlan,
  applyCinematographySpecToPlan,
  applyEnvironmentSpecToPlan,
  applyTextureSpecToPlan,
  formatAgentDirectivesBlock,
} from './agents';

function buildFixturePlan(): ShotPlan {
  return {
    biome: 'town_square',
    fps: 30,
    totalFrames: 180,
    twistFrame: 90,
    musicMood: 'brass_parade',
    characters: [
      {
        id: 'hero',
        name: 'Clara',
        role: 'Protagonist',
        seed: 7,
        outfitKey: 'villager',
        outfit: { presetId: 'villager', species: 'human' },
      },
      {
        id: 'rival',
        name: 'Bram',
        role: 'Rival',
        seed: 12,
        outfitKey: 'merchant',
        outfit: { presetId: 'merchant', species: 'human' },
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        title: 'Plaza Arrival',
        startFrame: 0,
        endFrame: 90,
        narration: 'Clara steps onto the cobblestone plaza at dawn.',
        sceneDescription: 'Clara holds a blueprint beside the fountain.',
        environment: 'town_square',
        lighting: 'morning',
        cameraAngle: 'Wide establishing',
        cameraMovement: 'push_in',
        camStartPos: [0, 3, 28],
        camStartLook: [0, 1.3, 18],
        camEndPos: [0, 2.5, 24],
        camEndLook: [0, 1.3, 18],
        fovStart: 42,
        fovEnd: 38,
        actors: [
          { characterId: 'hero', view: 'front', x: -1, z: 18, mode: 'stand', expression: 'calm' },
          { characterId: 'rival', view: 'side', x: 2, z: 18, mode: 'stand', expression: 'mock' },
        ],
        sfxCues: [{ kind: 'step_soft', offsetSec: 0.4 }],
      },
      {
        id: 'shot_2',
        index: 1,
        title: 'The Wager',
        startFrame: 90,
        endFrame: 180,
        narration: 'Bram laughs as the sun climbs higher.',
        sceneDescription: 'Bram points at the fountain rim.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium two-shot',
        cameraMovement: 'pan_orbit',
        camStartPos: [3, 2.2, 24],
        camStartLook: [0, 1.3, 18],
        camEndPos: [-3, 2.2, 24],
        camEndLook: [0, 1.3, 18],
        fovStart: 38,
        fovEnd: 36,
        actors: [
          { characterId: 'hero', view: 'front', x: -1, z: 18, mode: 'stand', expression: 'stern' },
          { characterId: 'rival', view: 'front', x: 1.5, z: 18, mode: 'stand', expression: 'laugh' },
        ],
        sfxCues: [{ kind: 'clink', offsetSec: 0.8 }],
      },
    ],
  };
}

test('applyTextureSpecToPlan updates texture shaders & lighting presets without mutating cameras or SFX', () => {
  const base = buildFixturePlan();
  const next = applyTextureSpecToPlan(
    base,
    {
      qualityProfile: 'balanced',
      surfaceStyle: 'cinematic_film',
      microRelief: 1.75,
      inkWeight: 0.85,
      specularBoost: 1.5,
      keyLightIntensity: 1.3,
      ambientIntensity: 0.85,
      rimLightIntensity: 1.25,
      aoIntensity: 0.8,
      bloomIntensity: 0.4,
      exposure: 1.15,
      envIntensity: 0.9,
      volumetricIntensity: 0.7,
      lightingDiagnosis: 'Added warm key separation and rim light against plaza sky.',
    },
    [{ index: 1, lighting: 'golden' }]
  );

  assert.equal(next.artDirection?.texture?.qualityProfile, 'balanced');
  assert.equal(next.artDirection?.texture?.surfaceStyle, 'cinematic_film');
  assert.equal(next.artDirection?.texture?.microRelief, 1.75);
  assert.equal(next.artDirection?.texture?.keyLightIntensity, 1.3);
  assert.equal(next.artDirection?.texture?.rimLightIntensity, 1.25);
  assert.equal(next.artDirection?.texture?.aoIntensity, 0.8);
  assert.equal(next.artDirection?.texture?.bloomIntensity, 0.4);
  assert.equal(next.artDirection?.texture?.exposure, 1.15);
  assert.equal(next.artDirection?.texture?.envIntensity, 0.9);
  assert.equal(next.artDirection?.texture?.volumetricIntensity, 0.7);
  assert.equal(
    next.artDirection?.texture?.lightingDiagnosis,
    'Added warm key separation and rim light against plaza sky.'
  );
  assert.equal(next.shots[0].lighting, 'morning');
  assert.equal(next.shots[1].lighting, 'golden');
  assert.deepEqual(next.shots[1].camStartPos, base.shots[1].camStartPos);
  assert.deepEqual(next.shots[1].sfxCues, base.shots[1].sfxCues);
});

test('applyEnvironmentSpecToPlan updates biome, atmosphere & sceneObjects without altering actor expressions or lighting', () => {
  const base = buildFixturePlan();
  const next = applyEnvironmentSpecToPlan(
    base,
    {
      biome: 'island_coast',
      atmosphere: 'misty',
      fogDensity: 1.35,
      cloudDensity: 1.2,
    },
    [
      {
        index: 0,
        sceneObjects: [{ kind: 'lantern', x: -4, z: 14, scale: 1 }],
      },
    ]
  );

  assert.equal(next.biome, 'island_coast');
  assert.equal(next.artDirection?.environment?.atmosphere, 'misty');
  assert.equal(next.artDirection?.environment?.fogDensity, 1.35);
  assert.equal(next.shots[0].environment, 'island_coast');
  assert.equal(next.shots[1].environment, 'island_coast');
  assert.equal(next.shots[0].sceneObjects?.[0].kind, 'lantern');
  assert.equal(next.shots[0].lighting, 'morning');
  assert.equal(next.shots[1].actors[1].expression, 'laugh');
});

test('applyCinematographySpecToPlan updates camera arcs & blocking while preserving lighting and SFX', () => {
  const base = buildFixturePlan();
  const next = applyCinematographySpecToPlan(
    base,
    { pacingStyle: 'dramatic_epic', cameraEnergy: 'dynamic' },
    [
      {
        index: 0,
        cameraAngle: 'Dramatic low orbit',
        cameraMovement: 'pan_orbit',
        camVia: [2.5, 2.0, 25],
        rollDeg: 7,
        transition: 'whip',
        actorBlocking: [{ characterId: 'hero', expression: 'shock', lookAtTargetId: 'rival' }],
      },
    ]
  );

  assert.equal(next.artDirection?.cinematography?.pacingStyle, 'dramatic_epic');
  assert.equal(next.shots[0].cameraAngle, 'Dramatic low orbit');
  assert.equal(next.shots[0].rollDeg, 7);
  assert.equal(next.shots[0].transition, 'whip');
  assert.equal(next.shots[0].actors[0].expression, 'shock');
  assert.equal(next.shots[0].actors[0].lookAtTargetId, 'rival');
  assert.equal(next.shots[0].lighting, 'morning');
  assert.deepEqual(next.shots[0].sfxCues, base.shots[0].sfxCues);
});

test('applyAudioCuesToPlan updates mood and SFX cues while keeping scene visuals untouched', () => {
  const base = buildFixturePlan();
  const next = applyAudioCuesToPlan(base, {
    musicMood: 'mystery_box',
    perShotCues: [
      {
        index: 1,
        sfxCues: [
          { kind: 'whoosh', offsetSec: 0.1 },
          { kind: 'ting', offsetSec: -0.5 },
        ],
      },
    ],
  });

  assert.equal(next.musicMood, 'mystery_box');
  assert.equal(next.shots[1].sfxCues.length, 2);
  assert.equal(next.shots[1].sfxCues[1].offsetSec, 0);
  assert.equal(next.shots[1].cameraAngle, base.shots[1].cameraAngle);
});

test('formatAgentDirectivesBlock excludes disabled agents', () => {
  const agents = createDefaultAgentAssignments();
  agents.texture.focusNote = 'High-contrast weathered stone';
  agents.environment.enabled = false;
  const block = formatAgentDirectivesBlock(agents, ['texture', 'environment']);
  assert.match(block, /High-contrast weathered stone/);
  assert.doesNotMatch(block, /Environment Agent/);
});
