/**
 * server/cinematicDirector.test.ts
 *
 * Unit tests for the AI Camera Director system (RicksClips3000 rules).
 */

import {
  chooseCameraPreset,
  buildDirectorContext,
  applyCinematicDirectorToPlan,
} from './cinematicDirector';
import {
  CAMERA_PRESETS,
  type ShotScale,
} from '../src/shared/cinematicDirector';
import type { ShotPlan, ShotSpec } from '../src/shared/types';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

console.log('[test] Running Cinematic Director unit tests...');

// 1. Opening Shot Test
{
  const ctx = buildDirectorContext({
    shotIndex: 0,
    totalShots: 8,
    narration: 'In the deep quiet of space, a routine mission begins.',
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'opening_wide_establishing',
    `Expected opening_wide_establishing for shot 0, got ${decision.presetId}`
  );
  assert(decision.scale === 'wide', `Expected wide scale, got ${decision.scale}`);
  console.log('✓ Test 1 Passed: Opening shot chooses wide establishing crane');
}

// 2. Crowd / Army Opening Test
{
  const ctx = buildDirectorContext({
    shotIndex: 0,
    totalShots: 6,
    narration: 'Two massive armies faced each other across the valley.',
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'battle_army_pan',
    `Expected battle_army_pan for army shot, got ${decision.presetId}`
  );
  assert(decision.scale === 'extreme_wide', `Expected extreme_wide scale, got ${decision.scale}`);
  console.log('✓ Test 2 Passed: Crowd/army shot chooses battle_army_pan');
}

// 3. Comedy Beat Hold Test
{
  const ctx = buildDirectorContext({
    shotIndex: 3,
    totalShots: 7,
    narration: 'Turns out, the entire system had completely backfired.',
    prevShotScale: 'medium_close_up',
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'comedy_hold_static',
    `Expected comedy_hold_static, got ${decision.presetId}`
  );
  const preset = CAMERA_PRESETS[decision.presetId];
  assert(
    preset.cameraMovement === 'static',
    `Expected static camera for comedy hold, got ${preset.cameraMovement}`
  );
  console.log('✓ Test 3 Passed: Comedy beat chooses static deadpan hold');
}

// 4. Data / Sign Reveal Test
{
  const ctx = buildDirectorContext({
    shotIndex: 2,
    totalShots: 6,
    narration: 'A flashing red screen appeared: NO FLUSHING TONIGHT.',
    prevShotScale: 'wide',
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'extreme_closeup_insert',
    `Expected extreme_closeup_insert, got ${decision.presetId}`
  );
  assert(decision.needsDataSignage === true, 'Expected needsDataSignage to be true');
  console.log('✓ Test 4 Passed: Data/sign reveal triggers extreme close-up insert');
}

// 5. Final Shot Pull Back Test
{
  const ctx = buildDirectorContext({
    shotIndex: 5,
    totalShots: 6,
    narration: 'And humanity learned that even the simplest things require care.',
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'finale_pull_back',
    `Expected finale_pull_back for final shot, got ${decision.presetId}`
  );
  const preset = CAMERA_PRESETS[decision.presetId];
  assert(
    preset.cameraMovement === 'pull_back',
    `Expected pull_back movement, got ${preset.cameraMovement}`
  );
  console.log('✓ Test 5 Passed: Final shot chooses finale pull-back reveal');
}

// 6. Twist Beat Dutch Tilt Test
{
  const ctx = buildDirectorContext({
    shotIndex: 4,
    totalShots: 6,
    narration: 'Suddenly the cart dislodged and rolled down the slope!',
    isTwist: true,
  });
  const decision = chooseCameraPreset(ctx);
  assert(
    decision.presetId === 'dutch_tilt_chaos',
    `Expected dutch_tilt_chaos for twist, got ${decision.presetId}`
  );
  assert(decision.applyDutchTilt === true, 'Expected applyDutchTilt to be true');
  assert(decision.transition === 'whip', `Expected whip transition, got ${decision.transition}`);
  console.log('✓ Test 6 Passed: Twist beat triggers Dutch tilt and whip cut');
}

// 7. Scale Alternation Sequence Test (No 3 consecutive shots at same scale)
{
  const total = 8;
  const narrations = [
    'The train station was bustling with activity.',
    'The engineer adjusted his cap and inspected the tracks.',
    'Notice the tiny gap between the rails: only a finger wide.',
    'The morning express rolled into the platform.',
    'The heat of the desert expanded the metal rails.',
    'Unfortunately, the track buckled under the sun.',
    'A quick repair crew was dispatched.',
    'And the railway continued safely on its course.',
  ];

  let prevScale: ShotScale | undefined;
  let prevPrevScale: ShotScale | undefined;
  let prevMove: import('../src/shared/types').CameraMovementType | undefined;
  const scalesChosen: ShotScale[] = [];

  for (let i = 0; i < total; i++) {
    const ctx = buildDirectorContext({
      shotIndex: i,
      totalShots: total,
      narration: narrations[i],
      prevShotScale: prevScale,
      prevPrevShotScale: prevPrevScale,
      prevMovement: prevMove,
    });
    const decision = chooseCameraPreset(ctx);
    scalesChosen.push(decision.scale);
    prevPrevScale = prevScale;
    prevScale = decision.scale;
    prevMove = CAMERA_PRESETS[decision.presetId].cameraMovement;
  }

  // Verify no 3 consecutive identical scales
  for (let i = 2; i < scalesChosen.length; i++) {
    const s0 = scalesChosen[i - 2];
    const s1 = scalesChosen[i - 1];
    const s2 = scalesChosen[i];
    assert(
      !(s0 === s1 && s1 === s2),
      `Found 3 consecutive identical shot scales at index ${i}: ${s0}, ${s1}, ${s2}`
    );
  }
  console.log(`✓ Test 7 Passed: Shot scale rhythm enforced (${scalesChosen.join(' -> ')})`);
}

// 8. Full Plan Directing Pass Test
{
  const samplePlan: ShotPlan = {
    biome: 'town_square',
    fps: 30,
    totalFrames: 900,
    twistFrame: 600,
    musicMood: 'folk_march',
    characters: [
      {
        id: 'char_1',
        name: 'Inspector',
        role: 'Protagonist',
        seed: 1234,
        outfitKey: 'civilian_coat',
        outfit: {},
      },
    ],
    shots: [
      {
        id: 's0',
        index: 0,
        title: 'Opening',
        startFrame: 0,
        endFrame: 150,
        narration: 'A quiet morning in the town square.',
        sceneDescription: 'Inspector standing',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'default',
        cameraMovement: 'static',
        camStartPos: [0, 1.2, 5],
        camStartLook: [0, 1.2, 0],
        camEndPos: [0, 1.2, 5],
        camEndLook: [0, 1.2, 0],
        fovStart: 45,
        fovEnd: 45,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 18, mode: 'stand', expression: 'neutral' }],
        sfxCues: [],
      },
      {
        id: 's1',
        index: 1,
        title: 'Inspection',
        startFrame: 150,
        endFrame: 300,
        narration: 'He pointed out the document with 82 signatures.',
        sceneDescription: 'Inspecting sign',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'default',
        cameraMovement: 'static',
        camStartPos: [0, 1.2, 5],
        camStartLook: [0, 1.2, 0],
        camEndPos: [0, 1.2, 5],
        camEndLook: [0, 1.2, 0],
        fovStart: 45,
        fovEnd: 45,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 18, mode: 'stand', expression: 'neutral' }],
        sfxCues: [],
      },
      {
        id: 's2',
        index: 2,
        title: 'Twist',
        startFrame: 300,
        endFrame: 450,
        narration: 'Suddenly the cart crashed into the wall!',
        sceneDescription: 'Wall break',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'default',
        cameraMovement: 'static',
        camStartPos: [0, 1.2, 5],
        camStartLook: [0, 1.2, 0],
        camEndPos: [0, 1.2, 5],
        camEndLook: [0, 1.2, 0],
        fovStart: 45,
        fovEnd: 45,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 18, mode: 'stand', expression: 'shock' }],
        sfxCues: [],
      },
      {
        id: 's3',
        index: 3,
        title: 'Finale',
        startFrame: 450,
        endFrame: 600,
        narration: 'And order was once again restored.',
        sceneDescription: 'Looking at horizon',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'default',
        cameraMovement: 'static',
        camStartPos: [0, 1.2, 5],
        camStartLook: [0, 1.2, 0],
        camEndPos: [0, 1.2, 5],
        camEndLook: [0, 1.2, 0],
        fovStart: 45,
        fovEnd: 45,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 18, mode: 'stand', expression: 'calm' }],
        sfxCues: [],
      },
    ],
  };

  const directed = applyCinematicDirectorToPlan(samplePlan);
  assert(directed.shots.length === 4, 'Expected 4 directed shots');
  assert(
    directed.shots[0].cameraMovement === 'crane_down',
    `Shot 0: expected crane_down, got ${directed.shots[0].cameraMovement}`
  );
  assert(
    directed.shots[1].fovStart <= 36,
    `Shot 1: expected close-up FOV <= 36 for data reveal, got ${directed.shots[1].fovStart}`
  );
  assert(
    directed.shots[3].cameraMovement === 'pull_back',
    `Shot 3: expected pull_back for finale, got ${directed.shots[3].cameraMovement}`
  );
  // Verify camera positions are correctly anchored around biome stage (z=18 for town_square)
  assert(
    directed.shots[0].camStartPos[2] > 18,
    `Shot 0 cam Z should be offset from stage anchor, got ${directed.shots[0].camStartPos[2]}`
  );
  console.log('✓ Test 8 Passed: applyCinematicDirectorToPlan successfully directs full shot plan');
}

console.log('\n[test] ALL CINEMATIC DIRECTOR TESTS PASSED SUCCESSFULLY! ✅');
