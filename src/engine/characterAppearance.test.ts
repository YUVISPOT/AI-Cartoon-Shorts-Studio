import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hydrateCharacterFromAi } from './cast';
import {
  extractAppearanceFromText,
  resolveCharacterRenderMode,
  resolveConsistentCharacterOutfit,
  shouldUseSpriteCharacterModel,
  spriteTalkMouthOpenness,
} from './characterAppearance';
import { compileShotPlanFrameForShotIndex, compileShotPlanFrameState } from './storyCompiler';
import {
  createMountainManDemoProject,
  createPigWarDemoProject,
  createSupermarketDemoProject,
} from '../shared/demoProject';
import type { ShotPlan } from '../shared/types';

describe('Default Vector Toon Actor & Sprite Mode Gating', () => {
  it('defaults to vector actor even when modelImageUrl identity reference exists', () => {
    assert.equal(resolveCharacterRenderMode(), 'vector');
    assert.equal(
      shouldUseSpriteCharacterModel({
        modelImageUrl: '/api/assets/char_1/file',
        opts: { mode: 'stand', expr: 'calm' },
      }),
      false
    );
    assert.equal(
      shouldUseSpriteCharacterModel({
        modelImageUrl: '/api/assets/char_1/file',
        characterRenderMode: 'vector',
        opts: { mode: 'walk', expr: 'smile' },
      }),
      false
    );
  });

  it('activates sprite model path only when sprite mode is explicitly selected for compatible beats', () => {
    assert.equal(
      shouldUseSpriteCharacterModel({
        modelImageUrl: '/api/assets/char_1/file',
        characterRenderMode: 'sprite',
        opts: { mode: 'walk', expr: 'grin', talkMouth: 'O' },
      }),
      true
    );
    assert.equal(
      shouldUseSpriteCharacterModel({
        modelImageUrl: '/api/assets/char_1/file',
        characterRenderMode: 'sprite',
        opts: { mode: 'hammer', prop: 'hammer' },
      }),
      false
    );
    assert.equal(
      shouldUseSpriteCharacterModel({
        characterRenderMode: 'sprite',
        opts: { mode: 'stand' },
      }),
      false
    );
  });

  it('converts string and numeric talkMouth values without NaN for sprite bounce', () => {
    assert.ok(Number.isFinite(spriteTalkMouthOpenness('O')) && spriteTalkMouthOpenness('O') > 0.8);
    assert.ok(Number.isFinite(spriteTalkMouthOpenness('grin')) && spriteTalkMouthOpenness('grin') > 0.5);
    assert.ok(Number.isFinite(spriteTalkMouthOpenness('dash')) && spriteTalkMouthOpenness('dash') > 0);
    assert.equal(spriteTalkMouthOpenness(undefined), 0);
    assert.equal(spriteTalkMouthOpenness(0.5), 0.5);
  });
});

describe('Cast Appearance Extraction & Cross-Shot Consistency', () => {
  it('extracts outfit colors, hat, hair, skin tone, glasses, and age range from description text', () => {
    const ch = hydrateCharacterFromAi(
      {
        id: 'detective_rosa',
        name: 'Inspector Rosa',
        role: 'Elderly Investigator',
        presetId: 'modern_man',
        visualDescription:
          'Elderly woman with olive skin, long silver hair, round glasses, crimson jacket, black trousers, and a tan fedora hat',
        identityType: 'named',
      },
      0
    );

    assert.equal(ch.outfit.skin, '#d6a477');
    assert.equal(ch.outfit.jacket, '#b91c1c');
    assert.equal(ch.outfit.pants, '#1f232c');
    assert.equal(ch.outfit.hat, 'fedora');
    assert.equal(ch.outfit.cap, '#b59467');
    assert.equal(ch.outfit.glasses, 'round');
    assert.equal(ch.outfit.hair, '#d4d8df');
    assert.equal(ch.outfit.hairWhite, '#e6e8ec');
  });

  it('detects kid and stout age/body builds and facial hair accurately', () => {
    const kid = hydrateCharacterFromAi(
      {
        id: 'tommy',
        name: 'Tommy',
        role: '10-year-old newspaper boy',
        presetId: 'modern_man',
        visualDescription: 'Young boy with ginger hair, fair skin, navy blue hoodie, khaki shorts, and a green cap',
      },
      1
    );
    assert.equal(kid.outfit.build, 'kid');
    assert.equal(kid.outfit.hair, '#b85428');
    assert.equal(kid.outfit.skin, '#efcaa9');
    assert.equal(kid.outfit.jacket, '#1e3354');
    assert.equal(kid.outfit.hat, 'cap');
    assert.equal(kid.outfit.cap, '#347d4e');

    const stout = extractAppearanceFromText({
      name: 'Captain Barnaby',
      role: 'Stout harbor master',
      visualDescription: 'Burly man with dark brown skin, thick black beard, moustache, and blue jacket',
    });
    assert.equal(stout.build, 'stout');
    assert.equal(stout.skinColor, '#75462b');
    assert.equal(stout.beardColor, '#1f232c');
    assert.equal(stout.hasMoustache, true);
    assert.equal(stout.topColor, '#3665a8');
  });

  it('keeps explicit Gemini appearance hex overrides authoritative over text heuristics', () => {
    const ch = hydrateCharacterFromAi(
      {
        id: 'maya',
        name: 'Maya',
        role: 'Chemist',
        presetId: 'scholar_f',
        appearance: {
          topColor: '#123456',
          pantsColor: '#234567',
          skinColor: '#e0a97d',
          hairColor: '#332211',
          hat: 'long_hair',
          glasses: 'square',
          build: 'adult',
        },
        visualDescription: 'Chemist wearing a red coat and yellow trousers',
      },
      0
    );
    assert.equal(ch.outfit.jacket, '#123456');
    assert.equal(ch.outfit.pants, '#234567');
    assert.equal(ch.outfit.skin, '#e0a97d');
    assert.equal(ch.outfit.hair, '#332211');
    assert.equal(ch.outfit.glasses, 'square');
  });

  it('compiles identical outfits across consecutive shots with blink, mouth, walk, and gesture animation', () => {
    const ch = hydrateCharacterFromAi(
      {
        id: 'reporter',
        name: 'Clara',
        role: 'Field Journalist',
        presetId: 'modern_man',
        visualDescription: 'Woman with dark brown skin, emerald green coat, black pants, long hair, and aviator glasses',
      },
      0
    );
    ch.modelImageUrl = '/api/assets/reporter_ref/file';

    const plan: ShotPlan = {
      biome: 'town_square',
      fps: 30,
      totalFrames: 120,
      twistFrame: 60,
      musicMood: 'mystery_box',
      rigMode: '2d',
      characters: [ch],
      dialogue: [{ id: 'd1', speakerId: ch.id, text: 'Look at that sign!', startSec: 2.1, endSec: 3.4 }],
      shots: [
        {
          id: 'shot_1',
          index: 0,
          title: 'Walks in',
          startFrame: 0,
          endFrame: 60,
          narration: 'Clara walks across the square.',
          sceneDescription: 'Clara walks toward the center.',
          environment: 'town_square',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [0, 1.8, 22],
          camStartLook: [0, 1.2, 16],
          camEndPos: [0, 1.7, 20.5],
          camEndLook: [0, 1.2, 16],
          fovStart: 40,
          fovEnd: 38,
          actors: [
            {
              characterId: ch.id,
              view: 'side',
              x: -2,
              z: 16,
              moveToX: 1.5,
              moveToZ: 16,
              mode: 'walk',
              expression: 'curious' as any,
              armR: 'point',
            },
          ],
          sfxCues: [],
        },
        {
          id: 'shot_2',
          index: 1,
          title: 'Speaks',
          startFrame: 60,
          endFrame: 120,
          narration: 'She reacts.',
          dialogue: 'Look at that sign!',
          speakerId: ch.id,
          sceneDescription: 'Close-up reaction.',
          environment: 'town_square',
          lighting: 'day',
          cameraAngle: 'Close-up',
          cameraMovement: 'push_in',
          camStartPos: [0, 1.6, 19.5],
          camStartLook: [0, 1.3, 16],
          camEndPos: [0, 1.6, 19.0],
          camEndLook: [0, 1.3, 16],
          fovStart: 36,
          fovEnd: 34,
          actors: [
            {
              characterId: ch.id,
              view: 'front',
              x: 0,
              z: 16,
              mode: 'stand',
              expression: 'shock',
              armR: 'up',
            },
          ],
          sfxCues: [],
        },
      ],
    };

    const shot1Walk = compileShotPlanFrameForShotIndex(plan, 0, 20, null);
    const shot2Speak = compileShotPlanFrameForShotIndex(plan, 1, 75, null);

    const a1 = shot1Walk.actors[0];
    const a2 = shot2Speak.actors[0];
    assert.equal(a1.characterRenderMode, 'vector');
    assert.equal(a2.characterRenderMode, 'vector');
    assert.equal(a1.modelImageUrl, '/api/assets/reporter_ref/file');
    assert.deepEqual(a1.outfit, a2.outfit);
    assert.equal(a1.opts.mode, 'walk');
    assert.ok(typeof a1.opts.phase === 'number' && a1.opts.phase > 0);
    assert.equal(a1.opts.armR, 'point');
    assert.equal(a2.opts.expr, 'shock');
    assert.ok(typeof a2.opts.talkMouth === 'string' && a2.opts.talkMouth.length > 0);
    assert.equal(typeof a2.opts.blink, 'number');

    // Explicit sprite mode override works when requested
    const spritePlan: ShotPlan = { ...plan, characterRenderMode: 'sprite' };
    const spriteState = compileShotPlanFrameState(spritePlan, 75, null);
    assert.equal(spriteState.actors[0]?.characterRenderMode, 'sprite');
  });

  it('preserves existing saved and built-in demo projects cleanly', () => {
    for (const demo of [
      createMountainManDemoProject(),
      createPigWarDemoProject(),
      createSupermarketDemoProject(),
    ]) {
      const plan = demo.shotPlan!;
      for (const ch of plan.characters) {
        const resolved = resolveConsistentCharacterOutfit(ch);
        assert.equal(resolved.jacket, ch.outfit.jacket);
        assert.equal(resolved.top, ch.outfit.top);
        assert.equal(resolved.pants, ch.outfit.pants);
        assert.equal(resolved.sari, ch.outfit.sari);
        assert.equal(resolved.species, ch.outfit.species);
      }
      const frame = compileShotPlanFrameState(plan, 20, null);
      assert.ok(frame.actors.length > 0);
      assert.equal(frame.actors[0].rigMode ?? '2d', '2d');
    }
  });
});
