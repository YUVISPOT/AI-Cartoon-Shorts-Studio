import assert from 'node:assert/strict';
import test from 'node:test';
import type { CharacterDef, DialogueSegment, ShotPlan, ShotSpec } from '../shared/types';
import {
  computeActionReactionMods,
  computeActorTravel,
  computeShotCameraPose,
  gaitFor,
} from './actionChoreography';
import { leadAt, lollAt, swapBlinkAt } from './motion';
import {
  analyzeSentenceVisuals,
  ensurePlanCompleteness,
  repairShotWithVisualAnalysis,
  validateShotVisualCompleteness,
} from './sceneValidation';
import { compileShotPlanFrameState } from './storyCompiler';

const CAST: CharacterDef[] = [
  {
    id: 'alice',
    name: 'Alice',
    role: 'Hero',
    seed: 5,
    outfitKey: 'custom',
    outfit: { jacket: '#2563eb', pants: '#1e293b', hat: 'hair', hair: '#4a2c1d' },
  },
  {
    id: 'bob',
    name: 'Bob',
    role: 'Companion',
    seed: 13,
    outfitKey: 'custom',
    outfit: { jacket: '#dc2626', pants: '#334155', hat: 'cap', cap: '#991b1b' },
  },
];

function mkShot(partial: Partial<ShotSpec>): ShotSpec {
  return {
    id: 's1',
    index: 0,
    title: 'Beat',
    startFrame: 0,
    endFrame: 120,
    narration: 'Alice walked to the lantern.',
    sceneDescription: 'Test scene',
    environment: 'town_square',
    lighting: 'day',
    cameraAngle: 'Medium',
    cameraMovement: 'push_in',
    camStartPos: [1, 2, 24],
    camStartLook: [0, 1.2, 16],
    camEndPos: [0.5, 1.9, 22],
    camEndLook: [0, 1.2, 16],
    fovStart: 40,
    fovEnd: 38,
    actors: [{ characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', expression: 'neutral' }],
    sfxCues: [],
    ...partial,
  };
}

function mkPlan(shots: ShotSpec[], dialogue?: DialogueSegment[]): ShotPlan {
  return {
    biome: 'town_square',
    fps: 30,
    totalFrames: shots[shots.length - 1]?.endFrame || 120,
    twistFrame: 60,
    musicMood: 'folk_march',
    characters: CAST,
    shots,
    ...(dialogue ? { dialogue } : {}),
  };
}

test('computeActorTravel runs with high stride for run mode and prevents treadmilling on static positions', () => {
  const runner = computeActorTravel(
    {
      characterId: 'alice',
      view: 'side',
      x: -4,
      z: 18,
      moveToX: 4,
      moveToZ: 18,
      mode: 'run',
      action: 'run',
      expression: 'nervous',
    },
    0,
    60,
    30,
    30,
    'town_square',
    0
  );
  assert.equal(runner.isMoving, true);
  assert.equal(runner.effectiveMode, 'run');
  assert.ok(runner.gait && runner.gait.stride > 1.2);
  assert.equal(typeof runner.phase, 'number');

  const stationaryWalker = computeActorTravel(
    { characterId: 'alice', view: 'side', x: 0, z: 18, mode: 'walk', expression: 'neutral' },
    0,
    60,
    30,
    30,
    'town_square',
    0
  );
  assert.equal(stationaryWalker.isMoving, false);
  assert.equal(stationaryWalker.effectiveMode, 'stand');
  assert.equal(stationaryWalker.phase, undefined);

  assert.equal(gaitFor(3.2, 'run').mode, 'run');
});

test('action reaction mods drive shock 2-frame anticipation + swap blink, laugh bounce, wave, glare, and seated loll', () => {
  assert.equal(leadAt(50, 2), 48);
  assert.ok(swapBlinkAt(48, 5, [48]) >= 0.5);

  const shockBefore = computeActionReactionMods({
    act: { characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', action: 'shock', expression: 'neutral' },
    effectiveMode: 'stand',
    effectiveExpr: 'neutral',
    frame: 47,
    startFrame: 0,
    endFrame: 120,
    seed: 5,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
    reactionEventFrame: 50,
  });
  const shockAtBeat = computeActionReactionMods({
    act: { characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', action: 'shock', expression: 'neutral' },
    effectiveMode: 'stand',
    effectiveExpr: 'neutral',
    frame: 50,
    startFrame: 0,
    endFrame: 120,
    seed: 5,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
    reactionEventFrame: 50,
  });
  assert.equal(shockAtBeat.expr, 'shock');
  assert.ok(shockAtBeat.blink >= 0.5);
  assert.notEqual(shockBefore.tilt, shockAtBeat.tilt);

  const laughMods = computeActionReactionMods({
    act: { characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', action: 'laugh', expression: 'laugh' },
    effectiveMode: 'stand',
    effectiveExpr: 'laugh',
    frame: 14,
    startFrame: 0,
    endFrame: 120,
    seed: 5,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
  });
  assert.equal(laughMods.armL, 'belly');
  assert.equal(laughMods.armR, 'belly');
  assert.ok(laughMods.bob <= 0);

  const waveMods = computeActionReactionMods({
    act: { characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', action: 'wave', expression: 'neutral' },
    effectiveMode: 'stand',
    effectiveExpr: 'neutral',
    frame: 20,
    startFrame: 0,
    endFrame: 120,
    seed: 5,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
  });
  assert.equal(typeof waveMods.wave, 'number');
  assert.equal(waveMods.expr, 'smile');

  const seatHeadTilts = new Set<number>();
  for (let f = 0; f < 110; f += 4) {
    assert.ok(Math.abs(lollAt(f, 5, 110)) <= 1);
    const sitMods = computeActionReactionMods({
      act: { characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'sit', expression: 'sad' },
      effectiveMode: 'sit',
      effectiveExpr: 'sad',
      frame: f,
      startFrame: 0,
      endFrame: 120,
      seed: 5,
      viewKind: 'front',
      speechPulse: { blend: 0, onset: 0 },
      speakerRelativeX: null,
      targetRelativeX: null,
    });
    seatHeadTilts.add(sitMods.headTilt);
  }
  assert.ok(seatHeadTilts.size >= 3, 'seated character shifts head/look naturally across hold');
});

test('lookAtTargetId and active dialogue speaker drive listener gaze and speaker head pulse', () => {
  const plan = mkPlan(
    [
      mkShot({
        actors: [
          {
            characterId: 'alice',
            view: 'front',
            x: -2,
            z: 18,
            mode: 'stand',
            action: 'look',
            lookAtTargetId: 'bob',
            expression: 'neutral',
          },
          { characterId: 'bob', view: 'front', x: 2, z: 18, mode: 'stand', expression: 'neutral' },
        ],
      }),
    ],
    [{ id: 'd1', speakerId: 'bob', text: 'Watch that lantern on the left!', startSec: 0.5, endSec: 3.5 }]
  );

  const st = compileShotPlanFrameState(plan, 45, null);
  const alice = st.actors.find((a) => a.id.startsWith('alice'))!;
  const bob = st.actors.find((a) => a.id.startsWith('bob'))!;
  assert.equal(alice.opts.talkMouth, undefined);
  assert.ok(Number(alice.opts.look) > 0, 'alice should look right toward bob');
  assert.ok(Number(alice.opts.facing) > 0, 'alice head/torso should subtly angle toward bob');
  assert.ok(bob.opts.talkMouth !== undefined, 'bob should lip-sync during explicit dialogue');
});

test('computeShotCameraPose curves through camVia, breathes on non-static holds, tracks moving followActorId, and respects static lock', () => {
  const curved = mkShot({
    cameraMovement: 'pan_orbit',
    camStartPos: [-4, 3, 24],
    camVia: [0, 5.5, 21],
    camEndPos: [4, 3, 24],
    camStartLook: [0, 1.2, 16],
    camEndLook: [0, 1.2, 16],
  });
  const midCam = computeShotCameraPose({ shot: curved, frame: 60, fps: 30, biome: 'town_square' });
  assert.ok(midCam.pos[1] > 4.0, `Expected camVia curve lift at midpoint, got y=${midCam.pos[1]}`);

  const heldPush = mkShot({
    cameraMovement: 'push_in',
    camStartPos: [0, 2.2, 26],
    camEndPos: [0, 2.2, 26],
  });
  const p0 = computeShotCameraPose({ shot: heldPush, frame: 0, fps: 30, biome: 'town_square' });
  const pEnd = computeShotCameraPose({ shot: heldPush, frame: 110, fps: 30, biome: 'town_square' });
  assert.ok(pEnd.pos[2] < p0.pos[2], 'Non-static hold gently pushes closer toward look point');

  const lockedStatic = mkShot({
    cameraMovement: 'static',
    camStartPos: [0, 2.5, 25],
    camEndPos: [0, 2.5, 25],
  });
  const s0 = computeShotCameraPose({ shot: lockedStatic, frame: 0, fps: 30, biome: 'town_square' });
  const sEnd = computeShotCameraPose({ shot: lockedStatic, frame: 110, fps: 30, biome: 'town_square' });
  assert.deepEqual(s0.pos, sEnd.pos);

  const followPlan = mkPlan([
    mkShot({
      cameraMovement: 'tracking',
      followActorId: 'alice',
      actors: [
        {
          characterId: 'alice',
          view: 'side',
          x: -4,
          z: 18,
          moveToX: 4,
          moveToZ: 18,
          mode: 'run',
          action: 'run',
          expression: 'nervous',
        },
      ],
    }),
  ]);
  const fStart = compileShotPlanFrameState(followPlan, 5, null);
  const fLate = compileShotPlanFrameState(followPlan, 110, null);
  assert.ok(fLate.cam.look[0] > fStart.cam.look[0] + 1.0, 'Tracking camera follows running actor across X');
});

test('script-aware scene validation & repair stage mentioned props, real walk/run travel, sitting, and diverse cameras', () => {
  const analyses = [
    analyzeSentenceVisuals('Alice ran past the tall oak tree and crate toward the glowing lantern.', 0, CAST),
    analyzeSentenceVisuals('Alice sat down by the wooden table and waved at Bob.', 1, CAST),
    analyzeSentenceVisuals('Alice gasped in shock at the giant boulder.', 2, CAST),
  ];

  assert.ok(analyses[0].actions.some((a) => a.action === 'run'));
  assert.ok(analyses[0].structures.includes('tree'));
  assert.ok(analyses[0].structures.includes('crate'));
  assert.ok(analyses[0].structures.includes('lantern'));
  assert.ok(analyses[1].actions.some((a) => a.action === 'sit'));
  assert.ok(analyses[1].actions.some((a) => a.action === 'wave'));
  assert.ok(analyses[1].structures.includes('table'));
  assert.ok(analyses[2].actions.some((a) => a.action === 'shock'));
  assert.ok(analyses[2].structures.includes('boulder'));

  const identicalStaticShot = (idx: number, narration: string): ShotSpec =>
    mkShot({
      id: `s_${idx}`,
      index: idx,
      startFrame: idx * 90,
      endFrame: (idx + 1) * 90,
      narration,
      cameraMovement: 'push_in',
      camStartPos: [0, 2.2, 24],
      camEndPos: [0, 2.2, 24],
      actors: [{ characterId: 'alice', view: 'front', x: 0, z: 18, mode: 'stand', expression: 'neutral' }],
    });

  const repairedPlan = ensurePlanCompleteness(
    mkPlan([
      identicalStaticShot(0, analyses[0].narration),
      identicalStaticShot(1, analyses[1].narration),
      identicalStaticShot(2, analyses[2].narration),
    ])
  );

  // Shot 0 repaired with real running travel + tree/crate/lantern props
  const s0 = repairedPlan.shots[0];
  assert.equal(s0.actors[0].mode, 'run');
  assert.ok(s0.actors[0].moveToX !== undefined && Math.abs(s0.actors[0].moveToX - s0.actors[0].x) >= 2.0);
  assert.ok((s0.sceneObjects || []).some((o) => o.kind === 'tree'));
  assert.ok((s0.sceneObjects || []).some((o) => o.kind === 'crate'));
  assert.ok((s0.sceneObjects || []).some((o) => o.kind === 'lantern'));

  // Shot 1 repaired with seated mode & table
  const s1 = repairedPlan.shots[1];
  assert.equal(s1.actors[0].mode, 'sit');
  assert.ok((s1.sceneObjects || []).some((o) => o.kind === 'table'));

  // Shot 2 repaired with shock action + boulder
  const s2 = repairedPlan.shots[2];
  assert.equal(s2.actors[0].action, 'shock');
  assert.ok((s2.sceneObjects || []).some((o) => o.kind === 'boulder'));

  // Camera variety across consecutive non-static shots
  const sameCam01 =
    Math.hypot(
      s1.camStartPos[0] - s0.camStartPos[0],
      s1.camStartPos[1] - s0.camStartPos[1],
      s1.camStartPos[2] - s0.camStartPos[2]
    ) < 0.35;
  assert.equal(sameCam01, false, 'Consecutive shots must diversify camera angle/position');

  // Re-validate every shot passes completeness check after repairShotWithVisualAnalysis
  for (let i = 0; i < repairedPlan.shots.length; i++) {
    const fixed = repairShotWithVisualAnalysis(repairedPlan.shots[i], analyses[i], CAST, 'town_square');
    const check = validateShotVisualCompleteness(fixed, analyses[i], CAST);
    assert.equal(check.valid, true, `Shot ${i} missing: ${check.missing.join(', ')}`);
  }
});

test('compileShotPlanFrameState emits stars, note, creak, splash, and flat ring FX on matching beats and cues', () => {
  const plan = mkPlan([
    mkShot({
      id: 'fx_test',
      startFrame: 0,
      endFrame: 90,
      sfxCues: [
        { kind: 'tap', offsetSec: 0.4 },
        { kind: 'splash_big', offsetSec: 0.5 },
      ],
      actors: [
        { characterId: 'alice', view: 'front', x: -2, z: 16, mode: 'stand', expression: 'dazed' },
        { characterId: 'bob', view: 'front', x: 2, z: 16, mode: 'stand', action: 'celebrate', expression: 'smile' },
      ],
    }),
  ]);

  const stEarly = compileShotPlanFrameState(plan, 12, null);
  assert.ok(stEarly.fx.some((x) => x.kind === 'stars'), 'dazed actor should emit orbiting stars FX');
  assert.ok(stEarly.fx.some((x) => x.kind === 'note'), 'celebrating actor should emit music note FX');
  assert.ok(stEarly.fx.some((x) => x.kind === 'creak'), 'tap sfxCue should emit creak FX');

  const stSplash = compileShotPlanFrameState(plan, 20, null);
  const splashFx = stSplash.fx.find((x) => x.kind === 'splash');
  const ringFx = stSplash.fx.find((x) => x.kind === 'ring');
  assert.ok(splashFx, 'splash_big cue should emit splash FX');
  assert.ok(ringFx && ringFx.flat === true, 'splash_big cue should emit flat expanding ring FX');

  const pushPlan = mkPlan([
    mkShot({
      id: 'push_fx',
      startFrame: 0,
      endFrame: 60,
      actors: [{ characterId: 'alice', view: 'side', x: 0, z: 16, mode: 'push', expression: 'strain' }],
    }),
  ]);
  const stPush = compileShotPlanFrameState(pushPlan, 10, null);
  assert.ok(stPush.fx.some((x) => x.kind === 'creak'), 'push mode actor should emit effort creak FX');
});

test('dynamic whip/dolly shots add smooth mid-shot FOV push and motivated roll while static remains locked', () => {
  const dynamicWhip = mkShot({
    cameraMovement: 'whip_dramatic',
    energy: 'dynamic',
    startFrame: 0,
    endFrame: 90,
    fovStart: 42,
    fovEnd: 42,
    camStartPos: [-3, 2.2, 24],
    camEndPos: [3, 2.2, 24],
  });
  const c0 = computeShotCameraPose({ shot: dynamicWhip, frame: 0, fps: 30, biome: 'town_square' });
  const cMid = computeShotCameraPose({ shot: dynamicWhip, frame: 50, fps: 30, biome: 'town_square' });
  assert.ok(cMid.fov < c0.fov - 1.0, `Expected mid-shot FOV push bell, got start=${c0.fov}, mid=${cMid.fov}`);
  assert.ok((cMid.roll || 0) > 0.5, `Expected subtle Dutch roll on dynamic whip shot, got ${cMid.roll}`);

  const staticShot = mkShot({
    cameraMovement: 'static',
    energy: 'calm',
    startFrame: 0,
    endFrame: 90,
    fovStart: 42,
    fovEnd: 42,
  });
  const s0 = computeShotCameraPose({ shot: staticShot, frame: 0, fps: 30, biome: 'town_square' });
  const sMid = computeShotCameraPose({ shot: staticShot, frame: 45, fps: 30, biome: 'town_square' });
  assert.equal(s0.fov, sMid.fov);
  assert.equal(sMid.roll || 0, 0);
});

test('applyDirectorVarietyPass diversifies shot scale, assigns lookAtTargetId, infers transitions, and covers expressions & subtitles', async () => {
  const { applyDirectorVarietyPass } = await import('./sceneValidation');
  const { FACE } = await import('./toonbase');
  const { computeSubtitleLayout } = await import('./subtitles');

  const rawPlan = mkPlan([
    mkShot({
      id: 'd0',
      index: 0,
      startFrame: 0,
      endFrame: 60,
      lighting: 'day',
      cameraMovement: 'push_in',
      camStartPos: [0, 2.2, 24],
      camEndPos: [0, 2.0, 22],
      actors: [
        { characterId: 'alice', view: 'front', x: -1.2, z: 16, mode: 'stand', expression: 'calm' },
        { characterId: 'bob', view: 'front', x: 1.2, z: 16, mode: 'stand', expression: 'worried' },
      ],
    }),
    mkShot({
      id: 'd1',
      index: 1,
      startFrame: 60,
      endFrame: 120,
      lighting: 'night',
      narration: 'Years later, Alice spotted a lantern.',
      cameraMovement: 'push_in',
      camStartPos: [0, 2.2, 24],
      camEndPos: [0, 2.0, 22],
      actors: [{ characterId: 'alice', view: 'front', x: 0, z: 16, mode: 'stand', expression: 'strain' }],
    }),
    mkShot({
      id: 'd2',
      index: 2,
      startFrame: 120,
      endFrame: 180,
      lighting: 'night',
      isTwist: true,
      cameraMovement: 'whip_dramatic',
      actors: [{ characterId: 'bob', view: 'front', x: 0, z: 16, mode: 'stand', expression: 'mock' }],
    }),
  ]);

  const directed = applyDirectorVarietyPass(rawPlan);
  assert.ok(directed.shots[0].actors[0].lookAtTargetId, 'Two-actor shot should auto-wire eye-line lookAtTargetId');
  assert.equal(directed.shots[1].transition, 'dissolve', 'Lighting/time shift should infer dissolve transition');
  assert.equal(directed.shots[2].transition, 'whip', 'Twist shot should infer whip transition');
  assert.notEqual(directed.shots[1].cameraMovement, directed.shots[0].cameraMovement);

  // Listener attentive reaction check
  const listenerNod = computeActionReactionMods({
    act: { characterId: 'alice', view: 'front', x: -1.5, z: 16, mode: 'stand', action: 'look', lookAtTargetId: 'bob', expression: 'calm' },
    effectiveMode: 'stand',
    effectiveExpr: 'calm',
    frame: 40,
    startFrame: 0,
    endFrame: 120,
    seed: 5,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: 3.0,
    targetRelativeX: 3.0,
  });
  assert.equal(listenerNod.armL, 'hip');

  // All schema expressions exist cleanly in FACE
  for (const expr of ['calm', 'soft', 'sad', 'worried', 'strain', 'stubborn', 'squint', 'mock']) {
    assert.ok(FACE[expr], `Missing FACE expression spec for "${expr}"`);
  }

  // Subtitle layout stays in lower y 0.70-0.80 safe zone (clear of Shorts bottom UI)
  const mockCtx = {
    font: '',
    measureText: (s: string) => ({ width: s.length * 14 }),
  } as unknown as CanvasRenderingContext2D;
  const subLayout = computeSubtitleLayout(
    mockCtx,
    {
      text: 'The lantern glowed brightly.',
      start: 0,
      end: 2,
      words: [
        { word: 'The', active: false },
        { word: 'lantern', active: true },
        { word: 'glowed', active: false },
        { word: 'brightly.', active: false },
      ],
    },
    1080,
    1920
  );
  assert.ok(subLayout.centerY >= 1344 && subLayout.centerY <= 1536);
  assert.ok(subLayout.lines.length >= 1);
});

