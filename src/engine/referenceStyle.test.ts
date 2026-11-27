import assert from 'node:assert/strict';
import test from 'node:test';
import type { ShotPlan, ShotSpec, TimingSummary } from '../shared/types';
import {
  REFERENCE_STYLE,
  applyReferenceStyle,
  chooseNextScale,
  classifyShotScale,
  ensureCameraMotion,
  inferLightingCue,
  isCameraStatic,
  planBeatBoundaries,
  splitShotIntoBeats,
} from './referenceStyle';

const FPS = 30;

function shot(over: Partial<ShotSpec> = {}): ShotSpec {
  return {
    id: 'shot_1',
    index: 0,
    title: 't',
    startFrame: 0,
    endFrame: 270,
    narration: 'The general wheels a strange cart onto the field, and every soldier stops to stare at it.',
    sceneDescription: 'cart on the field',
    environment: 'castle_cliff',
    lighting: 'day',
    cameraAngle: 'Medium',
    cameraMovement: 'static',
    camStartPos: [0, 2.6, 9],
    camStartLook: [0, 1, 0],
    camEndPos: [0, 2.6, 9],
    camEndLook: [0, 1, 0],
    fovStart: 40,
    fovEnd: 40,
    actors: [
      { characterId: 'general', view: 'front', x: -1, z: 0, mode: 'walk', action: 'walk', expression: 'stern', moveToX: 2, moveToZ: 0 },
    ],
    sceneObjects: [{ id: 'cart_1', kind: 'cart', x: 2, z: 0 }],
    sfxCues: [
      { kind: 'whoosh', offsetSec: 0.5 },
      { kind: 'clink', offsetSec: 6.0 },
    ],
    ...over,
  } as ShotSpec;
}

function plan(shots: ShotSpec[]): ShotPlan {
  const total = shots[shots.length - 1].endFrame;
  return {
    biome: 'castle_cliff',
    fps: FPS,
    totalFrames: total,
    twistFrame: Math.round(total * 0.8),
    musicMood: 'folk_march',
    characters: [],
    shots,
  } as ShotPlan;
}

test('long shots are split into contiguous beats no longer than the profile maximum', () => {
  const beats = splitShotIntoBeats(shot(), null, FPS);
  assert.ok(beats.length >= 3, `expected >=3 beats, got ${beats.length}`);
  assert.equal(beats[0].startFrame, 0);
  assert.equal(beats[beats.length - 1].endFrame, 270);
  for (let i = 0; i < beats.length; i++) {
    const len = beats[i].endFrame - beats[i].startFrame;
    assert.ok(len <= REFERENCE_STYLE.rhythm.maxShotSec * FPS + 1, `beat ${i} too long: ${len}`);
    assert.ok(len >= REFERENCE_STYLE.rhythm.minShotSec * FPS - 1, `beat ${i} too short: ${len}`);
    if (i > 0) assert.equal(beats[i].startFrame, beats[i - 1].endFrame);
  }
});

test('splitting never drops or duplicates narration words', () => {
  const original = shot();
  const beats = splitShotIntoBeats(original, null, FPS);
  const joined = beats.map((b) => b.narration).join(' ');
  assert.equal(joined, original.narration);
});

test('beats prefer to cut right after clause-ending words over an even split', () => {
  const narration = 'One two three four five, six seven eight nine ten eleven, twelve thirteen fourteen fifteen sixteen seventeen';
  const words = narration.split(' ');
  const timing = {
    duration: 9,
    frames: 270,
    segments: [],
    thresholdDb: -40,
    rateSylPerSec: 3,
    cost: 0,
    phrases: [],
    words: words.map((word, i) => ({ word, start: i * 0.5, end: i * 0.5 + 0.4, f: i * 15 })),
  } as TimingSummary;
  const profile = { ...REFERENCE_STYLE, rhythm: { ...REFERENCE_STYLE.rhythm, maxShotSec: 4 } };
  const cuts = planBeatBoundaries(shot({ narration }), timing, FPS, profile);
  // commas follow word 5 and word 11, so beats should start at words 6 and 12 (frames 75 and 165)
  assert.deepEqual(cuts, [75, 165]);
});

test('word timings from the voiceover decide where beats are cut', () => {
  const words = shot().narration.split(' ');
  const timing = {
    duration: 9,
    frames: 270,
    segments: [],
    thresholdDb: -40,
    rateSylPerSec: 3,
    cost: 0,
    phrases: [],
    words: words.map((word, i) => ({ word, start: i * 0.5, end: i * 0.5 + 0.4, f: i * 15 })),
  } as TimingSummary;
  const cuts = planBeatBoundaries(shot(), timing, FPS);
  assert.ok(cuts.length >= 2);
  for (const c of cuts) assert.equal(c % 15, 0, `cut ${c} should sit on a word start`);
});

test('shots with spoken dialogue are never split', () => {
  const beats = splitShotIntoBeats(shot({ dialogue: 'Halt!', speakerId: 'general' }), null, FPS);
  assert.equal(beats.length, 1);
});

test('short shots are left whole', () => {
  const beats = splitShotIntoBeats(shot({ endFrame: 80, narration: 'Then it began.' }), null, FPS);
  assert.equal(beats.length, 1);
});

test('walking actors stay continuous across beats instead of teleporting back', () => {
  const beats = splitShotIntoBeats(shot(), null, FPS);
  for (let i = 1; i < beats.length; i++) {
    const prev = beats[i - 1].actors[0];
    const cur = beats[i].actors[0];
    assert.ok(Math.abs((prev.moveToX as number) - cur.x) < 1e-6, 'beat should start where the previous one ended');
  }
  const last = beats[beats.length - 1].actors[0];
  assert.ok(Math.abs((last.moveToX as number) - 2) < 1e-6);
  assert.equal(beats[0].actors[0].x, -1);
});

test('sfx cues land in the beat that contains them with offsets relative to that beat', () => {
  const beats = splitShotIntoBeats(shot(), null, FPS);
  const all = beats.flatMap((b, i) => b.sfxCues.map((c) => ({ i, c, abs: b.startFrame / FPS + c.offsetSec })));
  assert.equal(all.length, 2);
  const abs = all.map((x) => Number(x.abs.toFixed(2))).sort((a, b) => a - b);
  assert.deepEqual(abs, [0.5, 6]);
  assert.ok(all.every((x) => x.c.offsetSec >= 0));
});

test('flash and twist flags only fire on the first beat', () => {
  const beats = splitShotIntoBeats(shot({ flashAtStart: true, isTwist: true }), null, FPS);
  assert.equal(beats[0].flashAtStart, true);
  assert.equal(beats[0].isTwist, true);
  for (const b of beats.slice(1)) {
    assert.equal(b.flashAtStart, false);
    assert.equal(b.isTwist, false);
  }
});

test('a plan of identical static medium shots is re-cut so no scale repeats more than twice in a row', () => {
  const shots = Array.from({ length: 6 }, (_, i) =>
    shot({ id: `shot_${i + 1}`, index: i, startFrame: i * 60, endFrame: (i + 1) * 60, narration: 'It rolls on.' })
  );
  const out = applyReferenceStyle(plan(shots), { fps: FPS });
  const scales = out.shots.map(classifyShotScale);
  for (let i = 2; i < scales.length; i++) {
    assert.ok(!(scales[i] === scales[i - 1] && scales[i] === scales[i - 2]), `run of 3 at ${i}: ${scales.join(',')}`);
  }
  assert.ok(new Set(scales).size >= 3, `expected scale variety, got ${scales.join(',')}`);
});

test('every shot in the output has camera motion (reference has zero static frames)', () => {
  const out = applyReferenceStyle(plan([shot(), shot({ id: 'shot_2', index: 1, startFrame: 270, endFrame: 330, narration: 'Silence.' })]), { fps: FPS });
  for (const s of out.shots) assert.equal(isCameraStatic(s), false, `${s.id} is static`);
});

test('ensureCameraMotion adds a dolly-in without moving the start frame', () => {
  const s = shot();
  const m = ensureCameraMotion(s);
  assert.deepEqual(m.camStartPos, s.camStartPos);
  assert.notDeepEqual(m.camEndPos, s.camEndPos);
  assert.equal(m.cameraMovement, 'push_in');
});

test('close-ups and inserts get depth of field, wides do not', () => {
  const shots = Array.from({ length: 5 }, (_, i) =>
    shot({ id: `shot_${i + 1}`, index: i, startFrame: i * 60, endFrame: (i + 1) * 60, narration: 'Go.' })
  );
  const out = applyReferenceStyle(plan(shots), { fps: FPS });
  for (const s of out.shots) {
    const sc = classifyShotScale(s);
    if (sc === 'insert' || sc === 'close') assert.ok((s.dofStrength ?? 0) > 5, `${sc} should have DOF`);
    if (sc === 'wide') assert.equal(s.dofStrength, undefined);
  }
});

test('retargeted cameras stay above the ground and never closer than the scale minimum', () => {
  const shots = Array.from({ length: 8 }, (_, i) =>
    shot({ id: `shot_${i + 1}`, index: i, startFrame: i * 60, endFrame: (i + 1) * 60, narration: 'Go.' })
  );
  const out = applyReferenceStyle(plan(shots), { fps: FPS });
  for (const s of out.shots) {
    assert.ok(s.camStartPos[1] >= 0.7 && s.camEndPos[1] >= 0.7);
    for (const v of [...s.camStartPos, ...s.camEndPos, ...s.camStartLook, ...s.camEndLook, s.fovStart, s.fovEnd]) {
      assert.ok(Number.isFinite(v));
    }
  }
});

test('chooseNextScale refuses a third identical scale in a row', () => {
  assert.notEqual(chooseNextScale(['close', 'close'], 'close'), 'close');
  assert.equal(chooseNextScale(['close', 'wide'], 'close'), 'close');
});

test('lighting cues persist until the next cue and become dissolves', () => {
  const mk = (i: number, narration: string, lighting: ShotSpec['lighting'] = 'day') =>
    shot({ id: `shot_${i + 1}`, index: i, startFrame: i * 60, endFrame: (i + 1) * 60, narration, lighting });
  const out = applyReferenceStyle(
    plan([mk(0, 'In the day it was calm.'), mk(1, 'That night, rain hammered the fort.'), mk(2, 'He hid the coat.'), mk(3, 'By morning it was gone.')]),
    { fps: FPS }
  );
  assert.deepEqual(out.shots.map((s) => s.lighting), ['day', 'night', 'night', 'morning']);
  assert.equal(out.shots[1].transition, 'dissolve');
  assert.equal(out.shots[3].transition, 'dissolve');
});

test('lighting inference does not override a deliberate non-day preset', () => {
  const out = applyReferenceStyle(plan([shot({ narration: 'That night it rained.', endFrame: 60 }), shot({ id: 'shot_2', index: 1, startFrame: 60, endFrame: 120, narration: 'Years earlier.', lighting: 'memory' })]), { fps: FPS });
  assert.equal(out.shots[1].lighting, 'memory');
});

test('inferLightingCue', () => {
  assert.equal(inferLightingCue('It was midnight.'), 'night');
  assert.equal(inferLightingCue('At dawn they marched.'), 'morning');
  assert.equal(inferLightingCue('The sun set at dusk.'), 'golden');
  assert.equal(inferLightingCue('They walked.'), null);
});

test('explosion and burst narration add fx hints without duplicating existing ones', () => {
  const out = applyReferenceStyle(plan([shot({ endFrame: 60, narration: 'It explodes and fires off all at once.', fxHints: ['explosion'] })]), { fps: FPS });
  assert.deepEqual([...(out.shots[0].fxHints || [])].sort(), ['burst', 'explosion']);
});

test('total frame coverage and plan metadata are preserved', () => {
  const p = plan([shot(), shot({ id: 'shot_2', index: 1, startFrame: 270, endFrame: 540, narration: 'A second long sentence, with a comma, to cut into several beats.' })]);
  const out = applyReferenceStyle(p, { fps: FPS });
  assert.equal(out.totalFrames, p.totalFrames);
  assert.equal(out.twistFrame, p.twistFrame);
  assert.equal(out.shots[0].startFrame, 0);
  assert.equal(out.shots[out.shots.length - 1].endFrame, 540);
  for (let i = 1; i < out.shots.length; i++) assert.equal(out.shots[i].startFrame, out.shots[i - 1].endFrame);
  assert.deepEqual(out.shots.map((s) => s.index), out.shots.map((_, i) => i));
  assert.equal(new Set(out.shots.map((s) => s.id)).size, out.shots.length, 'ids must stay unique');
});

test('applying the style twice does not keep splitting beats', () => {
  const once = applyReferenceStyle(plan([shot()]), { fps: FPS });
  const twice = applyReferenceStyle(once, { fps: FPS });
  assert.equal(twice.shots.length, once.shots.length);
});
