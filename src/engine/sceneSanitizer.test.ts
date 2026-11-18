import assert from 'node:assert/strict';
import test from 'node:test';
import type { CharacterDef, ShotPlan } from '../shared/types';
import { hydrateCharacterFromAi } from './cast';
import {
  isPlaceholderCharacterList,
  resolveActorCharacterId,
  sanitizeActorPosition,
  sanitizeShotPlan,
} from './sceneSanitizer';
import { compileShotPlanFrameState } from './storyCompiler';
import { groundAt } from './terrain';

test('bridge_river groundAt keeps actors on wooden bridge deck at y=1.725 instead of river water', () => {
  const deckY = groundAt(0, 0, 0, 'bridge_river');
  assert.ok(Math.abs(deckY - 1.725) < 0.001, `expected deck y=1.725, got ${deckY}`);

  const rampY = groundAt(0, 19.25, 0, 'bridge_river');
  assert.ok(rampY >= 1.7 && rampY <= 2.4, `expected smooth approach ramp height between 1.7 and 2.4, got ${rampY}`);

  const offBridgeY = groundAt(8, 0, 0, 'bridge_river');
  assert.equal(offBridgeY, 0, `expected river bed at 0 off-bridge, got ${offBridgeY}`);
});

test('isPlaceholderCharacterList detects default blank placeholders vs custom script cast', () => {
  assert.equal(isPlaceholderCharacterList([]), true);
  assert.equal(
    isPlaceholderCharacterList([
      {
        id: 'hero',
        name: 'Lead Character',
        role: 'Protagonist',
        outfitKey: 'gentleman',
        outfit: { jacket: '#31445c', pants: '#22262e', hat: 'tophat', hair: '#2a1d17' },
        seed: 7,
      },
    ]),
    true
  );
  assert.equal(
    isPlaceholderCharacterList([
      {
        id: 'chef_marco',
        name: 'Chef Marco',
        role: 'Head Chef',
        outfitKey: 'chef',
        outfit: { jacket: '#f4f6f9', pants: '#343b46', hat: 'chef', hair: '#3b2417' },
        seed: 3,
      },
    ]),
    false
  );
});

test('sanitizeActorPosition prevents actors from spawning inside obstacles or river water', () => {
  // Town square fountain at (0, 8)
  const [tx, tz] = sanitizeActorPosition(0.5, 8.2, 'town_square');
  assert.ok(Math.hypot(tx - 0, tz - 8) >= 4.3, `actor stuck in town square fountain: (${tx}, ${tz})`);

  // Lab workshop bench around x=[-3.5..3.5], z=[-3.7..-1.3] and room walls x=±16, z=-12
  const [lx, lz] = sanitizeActorPosition(0, -2.1, 'lab_workshop');
  assert.ok(lz >= -0.65 || lz <= -4.35, `actor inside lab workbench: (${lx}, ${lz})`);
  const [wx, wz] = sanitizeActorPosition(30, -20, 'lab_workshop');
  assert.ok(Math.abs(wx) <= 11.5 && wz >= -9.5, `actor outside lab walls: (${wx}, ${wz})`);

  // Bridge river open water at (6, 2) -> clamped onto bridge deck x in [-1.75, 1.75]
  const [bx, bz] = sanitizeActorPosition(6, 2, 'bridge_river');
  assert.ok(Math.abs(bx) <= 1.75 && Math.abs(bz) < 18, `actor fell into river: (${bx}, ${bz})`);

  // Mountain village notch & castle courtyard
  const [mx, mz] = sanitizeActorPosition(10, 5, 'mountain_village');
  assert.ok(Math.abs(mx) <= 2.8 && mz < 24, `actor embedded in mountain ridge: (${mx}, ${mz})`);
  const [cx, cz] = sanitizeActorPosition(0, -30, 'castle_cliff');
  assert.ok(cz >= -15.5, `actor inside castle keep: (${cx}, ${cz})`);
});

test('sanitizeShotPlan fixes camera height underground, off-target look, overlapping actors, and static holds', () => {
  const hero = hydrateCharacterFromAi(
    {
      id: 'king_aldric',
      name: 'King Aldric',
      role: 'Monarch',
      presetId: 'king_royal',
      appearance: { hat: 'crown', beardColor: '#c8c4bc' },
    },
    0
  );
  const scientist = hydrateCharacterFromAi(
    {
      id: 'dr_nova',
      name: 'Dr. Nova',
      role: 'Inventor',
      presetId: 'scientist',
    },
    1
  );

  const sanitized = sanitizeShotPlan({
    biome: 'bridge_river',
    fps: 30,
    totalFrames: 90,
    twistFrame: 45,
    musicMood: 'mystery_box',
    characters: [hero, scientist],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        title: 'Confrontation on the bridge',
        startFrame: 0,
        endFrame: 90,
        narration: 'King Aldric confronted Dr. Nova on the wooden bridge.',
        sceneDescription: 'They face each other on the bridge deck.',
        environment: 'bridge_river',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'push_in',
        // Deliberately terrible Gemini values: camera underwater & static, look off-stage 30m away, stacked actors, name as characterId
        camStartPos: [0, -2.0, 4],
        camStartLook: [25, 1, 25],
        camEndPos: [0, -2.0, 4],
        camEndLook: [25, 1, 25],
        fovStart: 40,
        fovEnd: 40,
        actors: [
          { characterId: 'King Aldric', view: 'front', x: 5, z: 0, mode: 'stand', expression: 'stern' },
          { characterId: 'dr_nova', view: 'front', x: 5, z: 0, mode: 'stand', expression: 'shock' },
        ],
        sfxCues: [],
      },
    ],
  });

  const shot = sanitized.shots[0];
  assert.equal(shot.actors[0].characterId, 'king_aldric');
  assert.equal(shot.actors[1].characterId, 'dr_nova');
  // Spread apart & clamped onto bridge deck
  assert.ok(Math.abs(shot.actors[0].x) <= 1.75);
  assert.ok(Math.hypot(shot.actors[0].x - shot.actors[1].x, shot.actors[0].z - shot.actors[1].z) >= 0.9);
  // Camera lifted above bridge deck (y >= 1.725 + 1.25 = 2.975)
  const floorY = groundAt(shot.camStartPos[0], shot.camStartPos[2], 0, 'bridge_river');
  assert.ok(shot.camStartPos[1] >= floorY + 1.24, `camera below ground: ${shot.camStartPos[1]} vs ${floorY}`);
  // Look pulled back near actors instead of (25, 1, 25)
  assert.ok(Math.hypot(shot.camStartLook[0], shot.camStartLook[2]) < 10);
  // Non-static camera motion
  assert.ok(
    Math.hypot(
      shot.camEndPos[0] - shot.camStartPos[0],
      shot.camEndPos[1] - shot.camStartPos[1],
      shot.camEndPos[2] - shot.camStartPos[2]
    ) >= 0.2
  );
  // Two actors ~1.5m apart must have enough camera distance to fit in 9:16 portrait width
  const camDist = Math.hypot(
    shot.camEndPos[0] - shot.camEndLook[0],
    shot.camEndPos[2] - shot.camEndLook[2]
  );
  assert.ok(camDist >= 6.5, `expected portrait framing distance >= 6.5m, got ${camDist}`);
});

test('hydrateCharacterFromAi accurately creates Pig and Rabbit animal models with species protection', () => {
  // Test 1: Direct presetId
  const oliverDirect = hydrateCharacterFromAi(
    {
      id: 'oliver',
      name: 'Oliver',
      role: 'Protagonist Pig',
      presetId: 'pig',
      appearance: { species: 'pig', furColor: '#f8a5b5' },
    },
    0
  );
  assert.equal(oliverDirect.outfit.species, 'pig');
  assert.equal(oliverDirect.useExtendedBody, false);
  assert.equal(oliverDirect.outfit.hat, 'none');
  assert.equal(oliverDirect.outfit.skin, '#f8a5b5');

  // Test 2: Name-based inference when presetId was mistakenly human
  const oliverInferred = hydrateCharacterFromAi(
    {
      id: 'oliver_pig',
      name: 'Oliver the Little Pig',
      role: 'Curious Pig',
      presetId: 'modern_man', // AI mistakenly passed human preset
    },
    1
  );
  assert.equal(oliverInferred.outfit.species, 'pig');
  assert.equal(oliverInferred.outfitKey, 'pig');
  assert.equal(oliverInferred.useExtendedBody, false);
  assert.equal(oliverInferred.outfit.hat, 'none');

  // Test 3: Rabbit character
  const rabbitInferred = hydrateCharacterFromAi(
    {
      id: 'fluffy_rabbit',
      name: 'Lost Bunny Rabbit',
      role: 'Lost friend in forest',
      presetId: 'modern_kid',
    },
    2
  );
  assert.equal(rabbitInferred.outfit.species, 'rabbit');
  assert.equal(rabbitInferred.outfitKey, 'rabbit');
  assert.equal(rabbitInferred.useExtendedBody, false);
  assert.equal(rabbitInferred.outfit.hat, 'none');

  // Test 4: Monkey, Lion, Robot inference
  const monkey = hydrateCharacterFromAi({ id: 'm1', name: 'Bobo the Chimp', role: 'Guide', presetId: 'detective' }, 3);
  assert.equal(monkey.outfit.species, 'monkey');
  const lion = hydrateCharacterFromAi({ id: 'l1', name: 'Simba the Young Lion', role: 'King', presetId: 'king_royal' }, 4);
  assert.equal(lion.outfit.species, 'lion');
  const robot = hydrateCharacterFromAi({ id: 'r1', name: 'Rusty the Robot', role: 'Mechanic', presetId: 'scientist' }, 5);
  assert.equal(robot.outfit.species, 'robot');
});

test('sanitizeShotPlan preserves static camera shots without forced artificial drift', () => {
  const oliver = hydrateCharacterFromAi({ id: 'oliver', name: 'Oliver', role: 'Pig', presetId: 'pig' }, 0);
  const bunny = hydrateCharacterFromAi({ id: 'bunny', name: 'Bunny', role: 'Rabbit', presetId: 'rabbit' }, 1);

  const plan = sanitizeShotPlan({
    biome: 'town_square',
    fps: 30,
    totalFrames: 60,
    twistFrame: 30,
    musicMood: 'folk_march',
    characters: [oliver, bunny],
    shots: [
      {
        id: 'shot_static',
        index: 0,
        title: 'Oliver meets Bunny',
        startFrame: 0,
        endFrame: 60,
        narration: 'Oliver discovers the lost rabbit.',
        sceneDescription: 'Static conversation shot.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium close-up',
        cameraMovement: 'static',
        camStartPos: [0, 1.8, 22],
        camStartLook: [0, 1.2, 16],
        camEndPos: [0, 1.8, 22],
        camEndLook: [0, 1.2, 16],
        fovStart: 38,
        fovEnd: 38,
        actors: [
          { characterId: 'oliver', view: 'front', x: -1.0, z: 16, mode: 'stand', expression: 'smile' },
          { characterId: 'bunny', view: 'front', x: 1.0, z: 16, mode: 'stand', expression: 'soft' },
        ],
        sfxCues: [],
      },
    ],
  });

  const shot = plan.shots[0];
  assert.equal(shot.cameraMovement, 'static');
  // For static shots, camEndPos must equal camStartPos
  assert.equal(shot.camEndPos[0], shot.camStartPos[0]);
  assert.equal(shot.camEndPos[1], shot.camStartPos[1]);
  assert.equal(shot.camEndPos[2], shot.camStartPos[2]);
});

test('compileShotPlanFrameState renders custom cast and never falls back to Mountain Man demo when empty', () => {
  const chef = hydrateCharacterFromAi(
    { id: 'chef_ben', name: 'Chef Ben', role: 'Chef', presetId: 'chef' },
    0
  );
  const emptyPlan: ShotPlan = {
    biome: 'lab_workshop',
    fps: 30,
    totalFrames: 60,
    twistFrame: 30,
    musicMood: 'workshop_tick',
    characters: [chef],
    shots: [],
    usesMountainManDemo: false,
  };

  const fs = compileShotPlanFrameState(emptyPlan, 15);
  assert.equal(fs.biome, 'lab_workshop');
  assert.notEqual(fs.shot, 's01_hero');
  assert.equal(fs.actors.length, 1);
  assert.equal(fs.actors[0].outfit.hat, 'chef');
  assert.equal(resolveActorCharacterId('Chef Ben', [chef]), 'chef_ben');
});

test('sanitizeShotPlan centers single off-center quadruped pig, avoids town_square fountain, and avoids X-creep flips', () => {
  const pig = hydrateCharacterFromAi({ id: 'oliver', name: 'Oliver', role: 'Pig', presetId: 'pig' }, 0);
  const plan = sanitizeShotPlan({
    biome: 'town_square',
    fps: 30,
    totalFrames: 60,
    twistFrame: 30,
    musicMood: 'folk_march',
    characters: [pig],
    shots: [
      {
        id: 'pig_walk',
        index: 0,
        title: 'Pig trot',
        startFrame: 0,
        endFrame: 60,
        narration: 'Oliver trots across the square.',
        sceneDescription: 'Oliver trots along.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium shot',
        cameraMovement: 'pan_smooth',
        // Deliberately inside fountain (0, 8) and looking far off-center (-5, 16)
        camStartPos: [0.2, 1.4, 8.1],
        camStartLook: [-5.0, 2.5, 16.0],
        camEndPos: [0.2, 1.5, 8.2],
        camEndLook: [-5.0, 2.5, 22.0],
        fovStart: 40,
        fovEnd: 40,
        actors: [
          { characterId: 'oliver', view: 'side', x: 0.0, z: 16.0, moveToX: 0.0, moveToZ: 22.0, mode: 'walk', expression: 'smile' },
        ],
        sfxCues: [],
      },
    ],
  });

  const s = plan.shots[0];
  // Camera pushed outside town_square stone fountain (center 0, 8, radius >= 4.45)
  assert.ok(Math.hypot(s.camStartPos[0] - 0, s.camStartPos[2] - 8) >= 4.4, `camera inside fountain: ${s.camStartPos}`);
  // Look pulled toward single actor instead of staying at x=-5 off-screen
  assert.ok(Math.abs(s.camStartLook[0]) <= 2.2, `single actor look too far off-center: ${s.camStartLook}`);
  // Quadruped pig eye-height target stays low (y <= 1.2m on flat y=0 plaza)
  assert.ok(s.camStartLook[1] <= 1.2, `pig look Y too high: ${s.camStartLook[1]}`);

  // No horizontal X-creep during compileShotPlanFrameState
  const f1 = compileShotPlanFrameState(plan, 10);
  const f2 = compileShotPlanFrameState(plan, 40);
  assert.equal(f1.actors[0].pos[0], 0);
  assert.equal(f2.actors[0].pos[0], 0);
  assert.ok(Number.isFinite(f2.cam.pos[0]));
});

test('Quadruped pig front and side rigs draw inside 600x1000 bounds grounded at sole=975 with 4 legs', async () => {
  const { Pen, bodyFront, bodySide } = await import('./toonbase');
  const pigOutfit = hydrateCharacterFromAi({ id: 'oliver', name: 'Oliver', role: 'Pig', presetId: 'pig' }, 0).outfit;

  const makeMockCtx = () => {
    const pts: [number, number][] = [];
    const grad = { addColorStop: () => undefined };
    return {
      pts,
      ctx: {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
        save: () => undefined,
        restore: () => undefined,
        clip: () => undefined,
        beginPath: () => undefined,
        closePath: () => undefined,
        fill: () => undefined,
        stroke: () => undefined,
        createRadialGradient: () => grad,
        createLinearGradient: () => grad,
        moveTo: (x: number, y: number) => pts.push([x, y]),
        lineTo: (x: number, y: number) => pts.push([x, y]),
        arc: (x: number, y: number, r: number) => {
          pts.push([x - r, y - r], [x + r, y + r]);
        },
      } as unknown as CanvasRenderingContext2D,
    };
  };

  for (const mode of ['stand', 'walk', 'sit', 'fall'] as const) {
    const mf = makeMockCtx();
    bodyFront(new Pen(mf.ctx), pigOutfit, { mode, phase: 0.2, expr: 'smile', seed: 3 });
    const xs = mf.pts.map((p) => p[0]);
    const ys = mf.pts.map((p) => p[1]);
    assert.ok(Math.min(...xs) > 40 && Math.max(...xs) < 560, `front pig X out of bounds for ${mode}`);
    assert.ok(Math.min(...ys) > 400 && Math.max(...ys) <= 990, `front pig Y out of bounds for ${mode}: [${Math.min(...ys)}, ${Math.max(...ys)}]`);

    const ms = makeMockCtx();
    bodySide(new Pen(ms.ctx), pigOutfit, { mode, phase: 0.35, expr: 'smile', seed: 3 });
    const sxs = ms.pts.map((p) => p[0]);
    const sys = ms.pts.map((p) => p[1]);
    assert.ok(Math.min(...sxs) > 40 && Math.max(...sxs) < 560, `side pig X out of bounds for ${mode}`);
    assert.ok(Math.min(...sys) > 400 && Math.max(...sys) <= 990, `side pig Y out of bounds for ${mode}: [${Math.min(...sys)}, ${Math.max(...sys)}]`);
    if (mode === 'stand' || mode === 'walk') {
      assert.ok(Math.max(...sys) >= 970, `side pig hooves must ground near 975, maxY=${Math.max(...sys)}`);
    }
  }
});

test('sanitizeShotPlan clears fountain sightlines, avoids coastal trees, elevates ship angles, and frames signing desks from +Z', () => {
  const hero = hydrateCharacterFromAi({ id: 'hero', name: 'General', role: 'Leader', presetId: 'king_royal' }, 0);

  const plan = sanitizeShotPlan({
    biome: 'town_square',
    fps: 30,
    totalFrames: 240,
    twistFrame: 120,
    musicMood: 'brass_parade',
    characters: [hero],
    shots: [
      // 1. Sightline across town_square fountain at (0, 8) -> camera lifts over 2.75m fountain rim
      {
        id: 'fountain_sightline',
        index: 0,
        title: 'Across the plaza',
        startFrame: 0,
        endFrame: 60,
        narration: 'The general stood beyond the fountain.',
        sceneDescription: 'General in town square.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'static',
        camStartPos: [0, 1.5, 1.5],
        camStartLook: [0, 1.2, 16],
        camEndPos: [0, 1.5, 1.5],
        camEndLook: [0, 1.2, 16],
        fovStart: 40,
        fovEnd: 40,
        actors: [{ characterId: 'hero', view: 'front', x: 0, z: 16, mode: 'stand', expression: 'stern' }],
        sfxCues: [],
      },
      // 2. Island coast tree clearance at (-17, 16) + elevated framing for warships
      {
        id: 'coastal_ships',
        index: 1,
        title: 'Warships arrive',
        startFrame: 60,
        endFrame: 120,
        narration: 'Warships approached the island.',
        sceneDescription: 'Ships offshore.',
        environment: 'island_coast',
        lighting: 'day',
        cameraAngle: 'Wide',
        cameraMovement: 'pull_back',
        camStartPos: [-17, 2.2, 16],
        camStartLook: [0, 1.2, -10],
        camEndPos: [-17, 2.2, 16],
        camEndLook: [0, 1.2, -10],
        fovStart: 42,
        fovEnd: 42,
        actors: [{ characterId: 'hero', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'stern' }],
        sceneObjects: [{ id: 'ship_1', kind: 'warship', x: -10, z: -26, y: 0.05 }],
        sfxCues: [],
      },
      // 3. Signing desk mistakenly viewed from -Z behind the desk -> corrected to +Z front side
      {
        id: 'signing_front',
        index: 2,
        title: 'Signing treaty',
        startFrame: 120,
        endFrame: 180,
        narration: 'The emperor signed the treaty at his desk.',
        sceneDescription: 'Treaty desk.',
        environment: 'island_coast',
        lighting: 'morning',
        cameraAngle: 'Medium',
        cameraMovement: 'pan_orbit',
        camStartPos: [0, 2.2, 2.0],
        camStartLook: [0, 1.2, 8],
        camEndPos: [0, 2.2, 2.0],
        camEndLook: [0, 1.2, 8],
        fovStart: 38,
        fovEnd: 38,
        actors: [
          { characterId: 'hero', view: 'front', x: 0, z: 7.5, mode: 'stand', expression: 'calm', prop: 'document', action: 'sign' },
        ],
        sceneObjects: [{ id: 'treaty_desk', kind: 'desk', x: 0, z: 8.6 }],
        sfxCues: [],
      },
    ],
  });

  const [fountainShot, shipShot, signShot] = plan.shots;
  assert.ok(fountainShot.camStartPos[1] > 2.8, `expected fountain sightline lift > 2.8m, got ${fountainShot.camStartPos[1]}`);

  assert.ok(shipShot.camStartPos[1] >= 9.5, `expected coastal ship camera elevation >= 9.5m, got ${shipShot.camStartPos[1]}`);
  assert.ok(shipShot.camEndPos[1] >= 8.0, `expected coastal ship end elevation >= 8.0m, got ${shipShot.camEndPos[1]}`);
  const startShipDist = Math.hypot(
    shipShot.camStartPos[0] - shipShot.camStartLook[0],
    shipShot.camStartPos[2] - shipShot.camStartLook[2]
  );
  const endShipDist = Math.hypot(
    shipShot.camEndPos[0] - shipShot.camEndLook[0],
    shipShot.camEndPos[2] - shipShot.camEndLook[2]
  );
  assert.ok(endShipDist > startShipDist + 0.2, `expected pull_back to increase distance (${startShipDist} -> ${endShipDist})`);
  assert.ok(shipShot.fovEnd >= shipShot.fovStart, `expected pull_back FOV to stay wide or widen (${shipShot.fovStart} -> ${shipShot.fovEnd})`);

  assert.ok(signShot.camStartPos[2] >= 8.6 + 2.4, `expected +Z desk start framing, got z=${signShot.camStartPos[2]}`);
  assert.ok(signShot.camEndPos[2] >= 8.6 + 2.4, `expected +Z desk end framing, got z=${signShot.camEndPos[2]}`);
  assert.ok(
    Math.abs(signShot.camEndPos[0] - signShot.camStartPos[0]) > 0.25,
    `expected pan_orbit lateral travel, got ${signShot.camStartPos[0]} -> ${signShot.camEndPos[0]}`
  );
});

