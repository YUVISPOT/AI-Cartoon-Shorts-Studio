import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveFaceSkin } from '../src/engine/toonbase';
import { compileShotPlanFrameState } from '../src/engine/storyCompiler';
import type { ShotPlan } from '../src/shared/types';

test('resolveFaceSkin tints character face for exaggerated rage/emotion', () => {
  const base = '#ffe2c2';
  assert.equal(resolveFaceSkin(base), base);
  const purple = resolveFaceSkin(base, 'purple');
  assert.notEqual(purple, base);
  assert.ok(purple.startsWith('#') && purple.length === 7);
});

test('compileShotPlanFrameState propagates emotion FX and explosion/heat hints', () => {
  const plan: ShotPlan = {
    biome: 'desert_dunes',
    fps: 30,
    totalFrames: 60,
    twistFrame: 30,
    musicMood: 'desert_drum',
    characters: [
      {
        id: 'boss',
        name: 'Boss',
        role: 'Railroad Boss',
        seed: 1,
        outfitKey: 'boss',
        outfit: { jacket: '#ca8a04', hat: 'tophat' },
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        title: 'Purple Rage',
        startFrame: 0,
        endFrame: 60,
        narration: 'His face goes purple!',
        sceneDescription: 'Boss turns purple with steam from ears and heat.',
        environment: 'desert_dunes',
        lighting: 'day',
        cameraAngle: 'Low angle',
        cameraMovement: 'push_in',
        camStartPos: [0, 1.5, 5],
        camStartLook: [0, 1.1, 0],
        camEndPos: [0, 1.5, 3.8],
        camEndLook: [0, 1.1, 0],
        fovStart: 42,
        fovEnd: 38,
        rollDeg: 8,
        actors: [
          {
            characterId: 'boss',
            view: 'front',
            x: 0,
            z: 0,
            mode: 'stand',
            expression: 'stern',
            faceTint: 'purple',
            steamEars: true,
            sweatDrop: true,
          },
        ],
        fxHints: ['explosion', 'heat'],
        sfxCues: [],
      },
    ],
  };

  const state = compileShotPlanFrameState(plan, 10, null);
  assert.equal(state.actors.length, 1);
  assert.equal(state.actors[0].opts.faceTint, 'purple');
  assert.equal(state.actors[0].opts.steamEars, true);
  assert.equal(state.actors[0].opts.sweatDrop, true);
  assert.ok(state.fx.some((f) => f.kind === 'explosion'));
  assert.ok(state.fx.some((f) => f.kind === 'heat'));
});
