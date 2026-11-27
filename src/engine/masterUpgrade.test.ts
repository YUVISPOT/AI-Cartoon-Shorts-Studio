import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMasterEngineCatalog, resolveRigTemplate } from './master';
import {
  blendSkeletonPoses,
  solveCharacterPose,
  solveEyeTracking,
  solveTwoBoneIK,
} from './rigAnimation';
import {
  getBiomeStaticObstacles,
  placeObjectCollisionFree,
  resolveActorInteractionState,
  sampleSteeredPath,
  steerAroundObstacles,
} from './worldModules';
import {
  computeDirectedCameraForShot,
  projectPointToNdc,
  resolveStoryShotType,
} from './cameraDirector';
import { directShotLighting } from './lightingDirector';
import { LIGHT_PRESETS, compileShotPlanFrameState } from './storyCompiler';
import type { ShotPlan, ShotSpec } from '../shared/types';

describe('Master Engine & Character Rig 2.0', () => {
  it('exposes complete reusable catalog separated from story data', () => {
    const cat = getMasterEngineCatalog();
    assert.ok(cat.rigs.length >= 6);
    assert.equal(cat.biomes.length, 10);
    assert.ok(cat.biomes.some((b) => b.biome === 'supermarket'));
    assert.ok(cat.biomes.some((b) => b.biome === 'highway_gas_station'));
    assert.ok(cat.biomes.some((b) => b.biome === 'historic_street'));
    assert.ok(cat.animations.some((a) => a.id === 'push_cart'));
    assert.ok(cat.animations.some((a) => a.id === 'open_door'));
    assert.ok(cat.animations.some((a) => a.id === 'pickup'));
    assert.ok(cat.cameras.some((c) => c.type === 'ots'));
    assert.ok(cat.lightingEmotions.some((l) => l.emotion === 'tension'));
    assert.equal(resolveRigTemplate('pig').quadruped, true);
    assert.equal(resolveRigTemplate('human', 'kid').build, 'kid');
  });

  it('solves 2-bone analytical IK without NaNs and clamps unreachable targets cleanly', () => {
    const legReach = solveTwoBoneIK([0.13, 0.72, 0], [0.13, 0.05, 0.16], 0.36, 0.36, 'leg');
    assert.equal(legReach.reached, true);
    assert.ok(Number.isFinite(legReach.hipPitch));
    assert.ok(legReach.kneeBend > 0.04);

    const armOver = solveTwoBoneIK([-0.24, 1.2, 0], [-0.24, 1.2, 5.0], 0.28, 0.26, 'arm');
    assert.equal(armOver.reached, false);
    assert.ok(Number.isFinite(armOver.hipPitch));
    assert.ok(armOver.kneeBend < 0);
  });

  it('blends poses smoothly and solves eye tracking within anatomical yaw limits', () => {
    const standPose = solveCharacterPose({ mode: 'stand', action: 'idle', frame: 10 });
    const runPose = solveCharacterPose({ mode: 'run', action: 'run', phase: 0.25, frame: 12 });
    const mid = blendSkeletonPoses(standPose, runPose, 0.5);
    assert.ok(mid.spineRot.x > standPose.spineRot.x && mid.spineRot.x < runPose.spineRot.x);

    const gaze = solveEyeTracking([0, 1.5, 0], 0, [3, 1.8, 3]);
    assert.ok(Math.abs(gaze.eyeYaw) <= 0.48);
    assert.ok(Math.abs(gaze.headYawDelta) <= 0.58);
  });
});

describe('Modular World Engine & Interactive Prop Timelines', () => {
  it('steers walking paths cleanly around blocking fountain obstacles', () => {
    const obs = getBiomeStaticObstacles('town_square');
    const waypoints = steerAroundObstacles(0, 14, 0, 2, obs, 0.45);
    assert.equal(waypoints.length, 3);
    const mid = sampleSteeredPath(waypoints, 0.5);
    const distToFountain = Math.hypot(mid.x - 0, mid.z - 8);
    assert.ok(distToFountain >= 3.7, `expected detour outside fountain radius 3.7, got ${distToFountain}`);
  });

  it('places scene objects collision-free relative to static biome structures', () => {
    const placed = placeObjectCollisionFree(
      { id: 'crate_1', kind: 'crate', x: 0.1, z: 8.1 },
      [],
      'town_square',
      0
    );
    const dist = Math.hypot(placed.x - 0, placed.z - 8);
    assert.ok(dist >= 4.0, `expected crate pushed clear of fountain, got dist=${dist}`);
  });

  it('synchronizes cart pushing, door hinge opening, and item carrying inside compiled frame state', () => {
    const plan: ShotPlan = {
      biome: 'town_square',
      fps: 30,
      totalFrames: 90,
      twistFrame: 45,
      musicMood: 'folk_march',
      characters: [
        { id: 'hero', name: 'Hero', role: 'Lead', seed: 3, outfitKey: 'hero', outfit: { jacket: '#2563eb' } },
      ],
      shots: [
        {
          id: 's0',
          index: 0,
          title: 'Push & Open',
          startFrame: 0,
          endFrame: 90,
          narration: 'Hero pushes cart past door.',
          sceneDescription: 'Town square cart push',
          environment: 'town_square',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'tracking',
          camStartPos: [6, 2.5, 22],
          camStartLook: [0, 1.2, 16],
          camEndPos: [6, 2.5, 22],
          camEndLook: [0, 1.2, 16],
          fovStart: 40,
          fovEnd: 40,
          actors: [
            {
              characterId: 'hero',
              view: 'side',
              x: -3,
              z: 18,
              moveToX: 3,
              moveToZ: 18,
              mode: 'push',
              action: 'push_cart',
              interaction: { kind: 'push_cart', objectId: 'cart_0', startFrac: 0, endFrac: 1 },
              expression: 'strain',
            },
          ],
          sceneObjects: [
            { id: 'cart_0', kind: 'cart', x: -2.1, z: 18 },
            { id: 'door_0', kind: 'door', x: 4, z: 15, openProgress: 0.75 },
          ],
          sfxCues: [],
        },
      ],
    };

    const stStart = compileShotPlanFrameState(plan, 10);
    const stEnd = compileShotPlanFrameState(plan, 80);
    const cartStart = stStart.sceneObjects?.find((o) => o.id === 'cart_0');
    const cartEnd = stEnd.sceneObjects?.find((o) => o.id === 'cart_0');
    assert.ok(cartStart && cartEnd);
    assert.ok(cartEnd.x > cartStart.x + 3.5, 'cart should move with pushing actor across shot');

    const inter = resolveActorInteractionState(
      {
        characterId: 'hero',
        view: 'front',
        x: 0,
        z: 16,
        mode: 'stand',
        action: 'open_door',
        expression: 'calm',
        interaction: { kind: 'open_door', objectId: 'door_0', startFrac: 0.1, endFrac: 0.9 },
      },
      [{ id: 'door_0', kind: 'door', x: 0.5, z: 15.5 }],
      0.7,
      0,
      16,
      0,
      -1
    );
    assert.ok((inter.doorOpenProgress ?? 0) > 0.5);
  });
});

describe('Camera Director & Emotion Lighting', () => {
  it('frames OTS and establishing shots without clipping subject head above top viewport', () => {
    const shot: ShotSpec = {
      id: 'dlg_1',
      index: 1,
      title: 'Conversation',
      startFrame: 0,
      endFrame: 90,
      narration: 'Dialogue exchange.',
      dialogue: 'Hold right there!',
      speakerId: 'a1',
      sceneDescription: 'Two characters conversing',
      environment: 'town_square',
      lighting: 'day',
      cameraAngle: 'Over-the-shoulder',
      shotType: 'ots',
      cameraMovement: 'push_in',
      camStartPos: [0, 2, 24],
      camStartLook: [0, 1.2, 16],
      camEndPos: [0, 2, 23],
      camEndLook: [0, 1.2, 16],
      fovStart: 38,
      fovEnd: 36,
      actors: [
        { characterId: 'a1', view: 'front', x: -1.2, z: 16, mode: 'stand', expression: 'stern' },
        { characterId: 'a2', view: 'front', x: 1.2, z: 16, mode: 'stand', expression: 'worried' },
      ],
      sfxCues: [],
    };
    assert.equal(resolveStoryShotType(shot), 'ots');
    const dir = computeDirectedCameraForShot({ shot, defaultBiome: 'town_square' });
    const headProj = projectPointToNdc([-1.2, 1.78, 16], dir.camStartPos, dir.camStartLook, dir.fovStart, 9 / 16);
    assert.ok(headProj.inFrame && headProj.y < 0.9, `expected head inside safe frustum, got y=${headProj.y}`);
  });

  it('modulates lighting contrast and warmth per shot emotion', () => {
    const base = {
      biome: 'town_square' as const,
      presetId: 'day' as const,
      light: LIGHT_PRESETS.day,
      sunDir: [0.4, 0.7, 0.5] as [number, number, number],
      camPos: [0, 2.2, 24] as [number, number, number],
      camLook: [0, 1.2, 16] as [number, number, number],
      actors: [{ pos: [0, 16] as [number, number], visible: true }],
      shadow: { c: [0, 0, 16] as [number, number, number], r: 16 },
      texArt: {
        surfaceStyle: 'crisp_hd_toon' as const,
        microRelief: 1,
        materialContrast: 1,
        inkWeight: 1,
        fillLightBoost: 1,
        specularBoost: 1,
        warmthShift: 0,
        shadowSoftness: 1.5,
      },
      envArt: {
        biome: 'town_square' as const,
        atmosphere: 'crisp' as const,
        fogDensity: 1,
        skySaturation: 1,
        cloudDensity: 1,
        propRichness: 'balanced' as const,
      },
      viewportWidth: 1080,
    };

    const warmRig = directShotLighting({ ...base, shot: { title: 'Joy', sceneDescription: 'Happy', narration: 'Joyful', emotion: 'warm_joy' } });
    const tenseRig = directShotLighting({ ...base, shot: { title: 'Crisis', sceneDescription: 'Tense', narration: 'Crisis', emotion: 'tension' } });
    assert.ok(warmRig.fillIntensity > tenseRig.fillIntensity);
    assert.ok(tenseRig.contrastBoost > warmRig.contrastBoost);
    assert.ok(tenseRig.vignetteAmount > warmRig.vignetteAmount);
  });

  it('forces strictly 2D characters and configures indoor supermarket lighting & obstacles', () => {
    const obs = getBiomeStaticObstacles('supermarket');
    assert.ok(obs.some((o) => o.id === 'supermarket_aisle_left'));
    assert.ok(obs.some((o) => o.id === 'supermarket_aisle_right'));

    const marketRig = directShotLighting({
      biome: 'supermarket',
      presetId: 'day',
      light: LIGHT_PRESETS.day,
      sunDir: [0.3, 0.9, 0.2],
      camPos: [0, 2.2, 13.8],
      camLook: [0, 1.15, 2.0],
      actors: [{ pos: [0, 3.0], visible: true }],
      shadow: { c: [0, 0, 3], r: 12 },
      texArt: {
        surfaceStyle: 'crisp_hd_toon',
        microRelief: 1,
        materialContrast: 1,
        inkWeight: 1,
        fillLightBoost: 1,
        specularBoost: 1,
        warmthShift: 0,
        shadowSoftness: 1.5,
      },
      envArt: {
        biome: 'supermarket',
        atmosphere: 'crisp',
        fogDensity: 0.48,
        skySaturation: 1,
        cloudDensity: 0,
        propRichness: 'dense',
      },
      viewportWidth: 1080,
      shot: { title: 'Aisle Entry', sceneDescription: 'Supermarket aisle', narration: 'Shopping', emotion: 'warm_joy' },
    });
    assert.ok(marketRig.pointLights.length >= 2, 'supermarket interior should emit overhead fluorescent point lights');

    const marketPlan: ShotPlan = {
      biome: 'supermarket',
      fps: 30,
      totalFrames: 90,
      twistFrame: 45,
      musicMood: 'brass_parade',
      rigMode: '3d',
      characters: [{ id: 'maya', name: 'Maya', role: 'Shopper', seed: 4, outfitKey: 'villager', outfit: { jacket: '#f59e0b' } }],
      shots: [
        {
          id: 's0',
          index: 0,
          title: 'Cart Push',
          startFrame: 0,
          endFrame: 90,
          narration: 'Maya pushes cart.',
          sceneDescription: 'Supermarket cart push',
          environment: 'supermarket',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'tracking',
          camStartPos: [0, 2.2, 12],
          camStartLook: [0, 1.1, 4],
          camEndPos: [0, 2.2, 12],
          camEndLook: [0, 1.1, 4],
          fovStart: 40,
          fovEnd: 40,
          actors: [
            {
              characterId: 'maya',
              view: 'side',
              x: -2,
              z: 3,
              moveToX: 2,
              moveToZ: 3,
              mode: 'push',
              action: 'push_cart',
              rigMode: '3d',
              interaction: { kind: 'push_cart', objectId: 'cart_sm', startFrac: 0, endFrac: 1 },
              expression: 'smile',
            },
          ],
          sceneObjects: [{ id: 'cart_sm', kind: 'shopping_cart', x: -1.1, z: 3 }],
          sfxCues: [],
        },
      ],
    };
    const fs = compileShotPlanFrameState(marketPlan, 45);
    assert.equal(fs.actors[0]?.rigMode, '2d');
    assert.equal(fs.actors[0]?.pull, 0);
    const cart = fs.sceneObjects?.find((o) => o.id === 'cart_sm');
    assert.ok(cart && cart.x > 0, `expected shopping_cart synced with Maya, got x=${cart?.x}`);
  });
});
