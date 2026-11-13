import assert from 'node:assert/strict';
import test from 'node:test';
import { CHARACTER_CATALOG, hydrateCharacterFromAi, inferSpeciesFromText } from '../src/engine/cast.ts';
import { sanitizeShotPlan } from '../src/engine/sceneSanitizer.ts';
import { compileShotPlanFrameState } from '../src/engine/storyCompiler.ts';
import type { CharacterDef, ShotPlan } from '../src/shared/types.ts';
import { reconcileShotPlanResult } from './gemini.ts';

test('End-to-End Animal Production: Oliver the Pig and the Lost Rabbit', () => {
  const storyText =
    'A little pig named Oliver lives in a forest. One morning, he discovers a lost rabbit near a tree. Oliver decides to help the rabbit find its home.';

  // 1. Verify species inference detects both animals directly from script
  assert.equal(inferSpeciesFromText('Oliver the Little Pig'), 'pig');
  assert.equal(inferSpeciesFromText('Barnaby', 'Lost rabbit in forest'), 'rabbit');

  // 2. Simulate Gemini ShotPlan response for this story
  const plan: ShotPlan = reconcileShotPlanResult({
    raw: {
      recommendedBiome: 'mountain_village',
      twistFrame: 45,
      characters: [
        {
          id: 'oliver',
          name: 'Oliver the Little Pig',
          role: 'Hero Pig',
          presetId: 'pig',
          appearance: {
            species: 'pig',
            furColor: '#f7b0be',
          },
        },
        {
          id: 'rabbit',
          name: 'Lost Bunny Rabbit',
          role: 'Lost friend',
          presetId: 'rabbit',
          appearance: {
            species: 'rabbit',
            furColor: '#f4ede6',
          },
        },
      ],
      shots: [
        {
          index: 0,
          title: 'Oliver in the forest',
          sceneDescription: 'Oliver the pig strolls happily through the forest clearing.',
          lighting: 'morning',
          cameraAngle: 'Establishing wide shot',
          cameraMovement: 'track_side',
          camStartPos: [0, 2.0, 32],
          camStartLook: [0, 1.2, 26],
          camEndPos: [1.8, 2.0, 31],
          camEndLook: [0.8, 1.2, 26],
          fovStart: 42,
          fovEnd: 40,
          actors: [
            { characterId: 'oliver', view: 'side', x: -2.0, z: 26, moveToX: 0.5, moveToZ: 26, mode: 'stroll', expression: 'smile' },
          ],
          sfxCues: [{ kind: 'bird_chirps', offsetSec: 0 }],
        },
        {
          index: 1,
          title: 'Discovering the lost rabbit',
          sceneDescription: 'Oliver discovers a shivering little rabbit huddled near a tree.',
          lighting: 'day',
          cameraAngle: 'Medium close-up',
          cameraMovement: 'push_in',
          camStartPos: [0, 1.8, 24],
          camStartLook: [0, 1.2, 20],
          camEndPos: [0, 1.7, 22.8],
          camEndLook: [0, 1.2, 20],
          fovStart: 38,
          fovEnd: 36,
          actors: [
            { characterId: 'oliver', view: 'front', x: -1.2, z: 20, mode: 'stand', expression: 'soft' },
            { characterId: 'rabbit', view: 'front', x: 1.2, z: 20, mode: 'stand', expression: 'worried' },
          ],
          sfxCues: [{ kind: 'breeze', offsetSec: 0 }],
        },
        {
          index: 2,
          title: 'Offering to help',
          sceneDescription: 'Oliver gently promises to help the rabbit find its way home.',
          lighting: 'golden',
          cameraAngle: 'Close-up emotional beat',
          cameraMovement: 'static', // Cinematic static conversation shot
          camStartPos: [0, 1.6, 22.5],
          camStartLook: [0, 1.2, 20],
          camEndPos: [0, 1.6, 22.5],
          camEndLook: [0, 1.2, 20],
          fovStart: 34,
          fovEnd: 34,
          actors: [
            { characterId: 'oliver', view: 'front', x: -0.9, z: 20, mode: 'stand', expression: 'grin' },
            { characterId: 'rabbit', view: 'front', x: 0.9, z: 20, mode: 'stand', expression: 'relief' },
          ],
          sfxCues: [{ kind: 'ting', offsetSec: 0.5 }],
        },
      ],
    },
    existingCharacters: [],
    preserveExistingCharacters: false,
    phraseWindows: [
      { index: 0, text: 'A little pig named Oliver lives in a forest.', startFrame: 0, endFrame: 45 },
      { index: 1, text: 'One morning, he discovers a lost rabbit near a tree.', startFrame: 45, endFrame: 90 },
      { index: 2, text: 'Oliver decides to help the rabbit find its home.', startFrame: 90, endFrame: 135 },
    ],
    chosenBiome: 'mountain_village',
    musicMood: 'folk_march',
  });

  // Verify Characters
  assert.equal(plan.characters.length, 2);
  const pigChar = plan.characters[0];
  const rabbitChar = plan.characters[1];

  // 1. Oliver is visibly a pig
  assert.equal(pigChar.outfit.species, 'pig');
  assert.equal(pigChar.outfitKey, 'pig');
  assert.equal(pigChar.useExtendedBody, false);
  assert.equal(pigChar.outfit.hat, 'none');

  // 2. Second character is visibly a rabbit
  assert.equal(rabbitChar.outfit.species, 'rabbit');
  assert.equal(rabbitChar.outfitKey, 'rabbit');
  assert.equal(rabbitChar.useExtendedBody, false);
  assert.equal(rabbitChar.outfit.hat, 'none');

  // 3. Neither character looks human or uses human clothing extensions
  assert.notEqual(pigChar.outfit.species, 'human');
  assert.notEqual(rabbitChar.outfit.species, 'human');
  assert.equal(pigChar.outfit.dhoti, undefined);
  assert.equal(rabbitChar.outfit.dhoti, undefined);

  // 4. Both characters retain their appearance across every shot
  for (const shot of plan.shots) {
    for (const actor of shot.actors) {
      const charDef = plan.characters.find((c) => c.id === actor.characterId);
      assert.ok(charDef, `Actor characterId ${actor.characterId} must exist in plan characters`);
      assert.ok(charDef.outfit.species === 'pig' || charDef.outfit.species === 'rabbit');
    }
  }

  // 5. Environment consistency
  assert.equal(plan.biome, 'mountain_village');
  assert.ok(plan.shots.every((s) => s.environment === 'mountain_village'));

  // 6. Character actions
  assert.equal(plan.shots[0].actors[0].mode, 'stroll');
  assert.equal(plan.shots[1].actors[1].expression, 'worried');
  assert.equal(plan.shots[2].actors[1].expression, 'relief');

  // 7. Camera angles & Static Camera movement
  assert.equal(plan.shots[2].cameraMovement, 'static');
  assert.equal(plan.shots[2].camStartPos[0], plan.shots[2].camEndPos[0]);
  assert.equal(plan.shots[2].camStartPos[1], plan.shots[2].camEndPos[1]);
  assert.equal(plan.shots[2].camStartPos[2], plan.shots[2].camEndPos[2]);

  // 8. Compile frame state at each shot boundary
  const f0 = compileShotPlanFrameState(plan, 20);
  assert.equal(f0.actors.length, 1);
  assert.equal(f0.actors[0].outfit.species, 'pig');

  const f1 = compileShotPlanFrameState(plan, 65);
  assert.equal(f1.actors.length, 2);
  assert.equal(f1.actors[0].outfit.species, 'pig');
  assert.equal(f1.actors[1].outfit.species, 'rabbit');

  const f2 = compileShotPlanFrameState(plan, 110);
  assert.equal(f2.actors.length, 2);
  assert.equal(f2.actors[0].outfit.species, 'pig');
  assert.equal(f2.actors[1].outfit.species, 'rabbit');
});

test('Human-only story retains full human styling without regression', () => {
  const plan: ShotPlan = reconcileShotPlanResult({
    raw: {
      recommendedBiome: 'town_square',
      twistFrame: 30,
      characters: [
        {
          id: 'baker_john',
          name: 'Baker John',
          role: 'Master Baker',
          presetId: 'chef',
          appearance: {
            species: 'human',
            topColor: '#f8fafc',
            hat: 'chef',
          },
        },
        {
          id: 'lady_eleanor',
          name: 'Lady Eleanor',
          role: 'Town Resident',
          presetId: 'townsfolk_f',
          appearance: {
            species: 'human',
            hat: 'bonnet',
            dressColor: '#4f46e5',
          },
        },
      ],
      shots: [
        {
          index: 0,
          title: 'Morning at the bakery',
          sceneDescription: 'John greets Lady Eleanor outside the shop.',
          lighting: 'morning',
          cameraAngle: 'Medium shot',
          cameraMovement: 'push_in',
          camStartPos: [0, 2, 22],
          camStartLook: [0, 1.2, 16],
          camEndPos: [0, 2, 20],
          camEndLook: [0, 1.2, 16],
          fovStart: 40,
          fovEnd: 38,
          actors: [
            { characterId: 'baker_john', view: 'front', x: -1, z: 16, mode: 'stand', expression: 'smile' },
            { characterId: 'lady_eleanor', view: 'front', x: 1, z: 16, mode: 'stand', expression: 'soft' },
          ],
          sfxCues: [],
        },
      ],
    },
    existingCharacters: [],
    preserveExistingCharacters: false,
    phraseWindows: [{ index: 0, text: 'Baker John greeted Lady Eleanor outside the shop.', startFrame: 0, endFrame: 60 }],
    chosenBiome: 'town_square',
    musicMood: 'brass_parade',
  });

  assert.equal(plan.characters[0].outfit.species, 'human');
  assert.equal(plan.characters[0].outfit.hat, 'chef');
  assert.equal(plan.characters[1].outfit.species, 'human');
  assert.equal(plan.characters[1].outfit.hat, 'bonnet');

  const fs = compileShotPlanFrameState(plan, 25);
  assert.equal(fs.actors[0].outfit.hat, 'chef');
  assert.equal(fs.actors[1].outfit.hat, 'bonnet');
});
