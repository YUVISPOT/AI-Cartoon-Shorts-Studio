import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject } from '../shared/demoProject';
import {
  getActiveDialogue,
  getDialogueLipSync,
  getSpeechPulse,
  isSpeakingDialogue,
  sanitizeDialogue,
} from '../shared/dialogue';
import { spreadWords } from '../shared/timing';
import type {
  CharacterDef,
  DialogueSegment,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';
import { glanceAt } from './motion';
import { compileShotPlanFrameState, gaitFor } from './storyCompiler';

// ---------------------------------------------------------------------------------------------
// Fixture: the "Pig War" narration from the bug report, 7 shots (one per sentence).
// ---------------------------------------------------------------------------------------------
const NARRATION = [
  'In eighteen fifty-nine, America and Britain nearly went to war over a pig.',
  "It wandered into an American farmer's potato patch, and he shot it.",
  'The pig belonged to a British company. Both nations claimed the island.',
  'Soldiers arrived. Then warships. Then more soldiers.',
  'For twelve years, two armies camped on one island, glaring at each other.',
  'In the end, a German emperor settled it with a signature.',
  'And the only casualty of the whole war? The pig.',
];

const FPS = 30;
const SHOT_FRAMES = 120; // 4 s per shot
const TOTAL = SHOT_FRAMES * NARRATION.length;

const mkChar = (id: string, name: string, seed: number, species?: 'pig'): CharacterDef => ({
  id,
  name,
  role: 'cast',
  seed,
  outfitKey: species === 'pig' ? 'pig' : 'custom',
  outfit: species === 'pig' ? { species: 'pig', hat: 'none' } : { jacket: '#3d6ea8', pants: '#2d3546', hat: 'hair', hair: '#2f241f' },
});

const CHARACTERS: CharacterDef[] = [
  mkChar('pig', 'The Pig', 11, 'pig'),
  mkChar('farmer', 'American Farmer', 21),
  mkChar('soldier_a', 'Soldier A', 31),
  mkChar('soldier_b', 'Soldier B', 41),
  mkChar('emperor', 'German Emperor', 51),
];

// NOTE: every actor deliberately carries the legacy `lipSync: true` flag (what old saved projects and the old
// UI default produced). It must have NO effect any more.
const actor = (characterId: string, x: number, extra: Partial<ShotActorPlacement> = {}): ShotActorPlacement => ({
  characterId,
  view: 'front',
  x,
  z: 16,
  mode: 'stand',
  expression: 'neutral',
  lipSync: true,
  ...extra,
});

const mkShot = (i: number, actors: ShotActorPlacement[]): ShotSpec => ({
  id: `shot_${i}`,
  index: i,
  title: `Shot ${i + 1}`,
  startFrame: i * SHOT_FRAMES,
  endFrame: (i + 1) * SHOT_FRAMES,
  narration: NARRATION[i],
  sceneDescription: 'test',
  environment: 'town_square',
  lighting: 'day',
  cameraAngle: 'medium',
  cameraMovement: 'static',
  camStartPos: [0, 2, 24],
  camStartLook: [0, 1.2, 16],
  camEndPos: [0, 2, 24],
  camEndLook: [0, 1.2, 16],
  fovStart: 40,
  fovEnd: 40,
  actors,
  sfxCues: [],
});

const buildPlan = (dialogue?: DialogueSegment[]): ShotPlan => ({
  biome: 'town_square',
  fps: FPS,
  totalFrames: TOTAL,
  twistFrame: TOTAL - 1,
  musicMood: 'folk_march',
  characters: CHARACTERS,
  shots: [
    mkShot(0, [actor('pig', -1.2), actor('farmer', 1.2)]),
    mkShot(1, [actor('farmer', -1.2), actor('pig', 1.2)]),
    mkShot(2, [actor('pig', -1.5), actor('soldier_a', 0.2), actor('soldier_b', 1.6)]),
    mkShot(3, [actor('soldier_a', -1.5), actor('soldier_b', 0), actor('farmer', 1.5)]),
    mkShot(4, [actor('soldier_a', -1.5), actor('soldier_b', 1.5), actor('pig', 0)]),
    mkShot(5, [actor('emperor', 0), actor('soldier_a', -1.6), actor('soldier_b', 1.6)]),
    mkShot(6, [actor('pig', 0), actor('soldier_a', -1.6)]),
  ],
  ...(dialogue ? { dialogue } : {}),
});

/** Narrator voice timing: the narrator speaks continuously for the whole piece. */
const narrationTiming = (): TimingSummary => {
  const full = NARRATION.join(' ');
  const dur = TOTAL / FPS;
  const words = spreadWords(full, 0.1, dur - 0.1).map((w) => ({ ...w, f: Math.round(w.start * FPS) }));
  return {
    duration: dur,
    frames: TOTAL,
    segments: [[0.1, dur - 0.1]],
    thresholdDb: -32,
    rateSylPerSec: 3.5,
    cost: 0,
    words,
    phrases: [],
  };
};

const talkers = (plan: ShotPlan, f: number, timing: TimingSummary | null): string[] => {
  const st = compileShotPlanFrameState(plan, f, timing);
  return st.actors.filter((a) => a.opts.talkMouth !== undefined).map((a) => a.id);
};

// ---------------------------------------------------------------------------------------------
// PRIORITY 1 - narration is not dialogue
// ---------------------------------------------------------------------------------------------
test('Pig War narration: the narrator speaks all the way through but NO character ever moves its mouth', () => {
  const plan = buildPlan(); // narration only, no dialogue
  const timing = narrationTiming();
  assert.ok(timing.words.length > 40, 'narrator really is speaking throughout');

  let narratorActiveFrames = 0;
  for (let f = 0; f < TOTAL; f++) {
    if (timing.words.some((w) => f / FPS >= w.start && f / FPS <= w.end)) narratorActiveFrames++;
    const who = talkers(plan, f, timing);
    assert.deepEqual(who, [], `frame ${f}: nobody may lip-sync during narration (got ${who.join(', ')})`);
  }
  assert.ok(narratorActiveFrames > TOTAL * 0.8, 'narration was active for most of the film');
});

test('Pig War narration: pig and soldiers specifically never get a talk mouth (also without any timing)', () => {
  const plan = buildPlan();
  for (const timing of [narrationTiming(), null]) {
    for (let f = 0; f < TOTAL; f += 2) {
      const st = compileShotPlanFrameState(plan, f, timing);
      for (const a of st.actors) {
        assert.equal(a.opts.talkMouth, undefined, `${a.id} at frame ${f}`);
      }
    }
  }
});

test('legacy lipSync:true flags and first-actor position do not make anyone speak', () => {
  const plan = buildPlan();
  assert.ok(plan.shots.every((s) => s.actors.every((a) => a.lipSync === true)));
  const st = compileShotPlanFrameState(plan, 30, narrationTiming());
  assert.equal(st.actors[0].opts.talkMouth, undefined); // actor idx 0 used to be the guessed speaker
});

test('silent characters keep natural idle life: blinks, sway, head movement', () => {
  const plan = buildPlan();
  const timing = narrationTiming();
  const blinkSeen: Record<string, boolean> = {};
  const tilts: Record<string, Set<unknown>> = {};
  const heads: Record<string, Set<unknown>> = {};
  for (let f = 0; f < SHOT_FRAMES * 2; f++) {
    const st = compileShotPlanFrameState(plan, f, timing);
    for (const a of st.actors) {
      const key = a.id.replace(/_\d+$/, '');
      if (Number(a.opts.blink) > 0) blinkSeen[key] = true;
      (tilts[key] ??= new Set()).add(a.opts.tilt);
      (heads[key] ??= new Set()).add(a.opts.headTilt);
    }
  }
  for (const id of ['pig', 'farmer']) {
    assert.ok(blinkSeen[id], `${id} blinks while silent`);
    assert.ok(tilts[id].size > 2, `${id} body sways while silent`);
    assert.ok(heads[id].size > 2, `${id} head moves while silent`);
  }
});

test('Mountain Man demo (narration-only) never lip-syncs anyone either', () => {
  const demoPlan = createMountainManDemoProject().shotPlan;
  if (!demoPlan) throw new Error('demo project has no shot plan');
  const timing = narrationTiming();
  for (let f = 0; f < demoPlan.totalFrames; f += 3) {
    const st = compileShotPlanFrameState(demoPlan, f, timing);
    for (const a of st.actors) assert.equal(a.opts.talkMouth, undefined, `${a.id} @${f}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Explicit dialogue: ONLY the assigned speaker lip-syncs, ONLY during their line
// ---------------------------------------------------------------------------------------------
const SOLDIER_LINE: DialogueSegment = {
  id: 'd1',
  speakerId: 'soldier_a',
  text: 'Hold the line, lads, and keep your powder dry!',
  startSec: 13.0, // inside shot 3 (12 s - 16 s)
  endSec: 15.5,
};

test('explicit soldier dialogue: only that soldier lip-syncs, only during the line, while narration continues', () => {
  const plan = buildPlan([SOLDIER_LINE]);
  const timing = narrationTiming();
  let soldierMoved = 0;
  for (let f = 0; f < TOTAL; f++) {
    const t = f / FPS;
    const who = talkers(plan, f, timing);
    if (t < SOLDIER_LINE.startSec || t > SOLDIER_LINE.endSec) {
      assert.deepEqual(who, [], `frame ${f} is outside the line: nobody talks`);
    } else {
      // Either the soldier is mid-word, or between words with a closed mouth. Never anybody else.
      assert.ok(who.every((id) => id.startsWith('soldier_a')), `frame ${f}: only soldier_a may talk, got ${who}`);
      if (who.length) soldierMoved++;
    }
  }
  assert.ok(soldierMoved > 15, 'the assigned soldier really lip-syncs during the line');
});

test('explicit dialogue: the other soldier, the pig and the farmer stay silent in the same shot', () => {
  const plan = buildPlan([SOLDIER_LINE]);
  const timing = narrationTiming();
  for (let f = 13 * FPS; f <= 15.5 * FPS; f++) {
    const st = compileShotPlanFrameState(plan, f, timing);
    for (const a of st.actors) {
      if (!a.id.startsWith('soldier_a')) assert.equal(a.opts.talkMouth, undefined, `${a.id} @${f}`);
    }
  }
});

test('speaker is never guessed: unknown / non-matching / absent speakerId makes nobody talk', () => {
  const timing = narrationTiming();
  const bad: DialogueSegment[] = [
    { ...SOLDIER_LINE, id: 'x1', speakerId: 'soldier' }, // not an exact id
    { ...SOLDIER_LINE, id: 'x2', speakerId: 'Soldier A' }, // a display name, not an id
    { ...SOLDIER_LINE, id: 'x3', speakerId: '' },
    { ...SOLDIER_LINE, id: 'x4', speakerId: 'emperor' }, // exists, but is not in shot 3
  ];
  const plan = buildPlan(bad);
  for (let f = 12 * FPS; f < 16 * FPS; f++) {
    assert.deepEqual(talkers(plan, f, timing), [], `frame ${f}`);
  }
});

test('a character id placed twice in one shot: only the first placement speaks', () => {
  const plan = buildPlan([{ ...SOLDIER_LINE, startSec: 1, endSec: 3 }]);
  plan.shots[0].actors = [actor('soldier_a', -1), actor('soldier_a', 1), actor('pig', 0)];
  let sawFirst = false;
  for (let f = 30; f < 90; f++) {
    const who = talkers(plan, f, narrationTiming());
    assert.ok(!who.includes('soldier_a_1'), 'second clone never speaks');
    assert.ok(!who.includes('pig_2'));
    if (who.includes('soldier_a_0')) sawFirst = true;
  }
  assert.ok(sawFirst);
});

test('dialogue assigned to the pig makes the pig talk (explicit), nobody else, and only then', () => {
  const plan = buildPlan([{ id: 'p', speakerId: 'pig', text: 'Oink oink!', startSec: 1, endSec: 2.5 }]);
  for (let f = 0; f < SHOT_FRAMES; f++) {
    const who = talkers(plan, f, narrationTiming());
    if (f / FPS < 1 || f / FPS > 2.5) assert.deepEqual(who, []);
    else assert.ok(who.every((id) => id.startsWith('pig')));
  }
});

// ---------------------------------------------------------------------------------------------
// Dialogue module unit tests
// ---------------------------------------------------------------------------------------------
test('getDialogueLipSync: resting mouth for everyone outside their own line', () => {
  const d = [SOLDIER_LINE];
  assert.equal(getDialogueLipSync(d, 'soldier_a', 5 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync(d, 'soldier_b', 14 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync(d, 'pig', 14 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync(undefined, 'soldier_a', 14 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync([], 'soldier_a', 14 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync(d, undefined, 14 * FPS, FPS).speaking, false);
  assert.equal(getDialogueLipSync(d, 'soldier_a', 14 * FPS, FPS).mouth !== undefined, true);
});

test('getDialogueLipSync: opens the mouth during the assigned line', () => {
  let open = 0;
  for (let f = 13 * FPS; f <= 15.5 * FPS; f++) {
    const s = getDialogueLipSync([SOLDIER_LINE], 'soldier_a', f, FPS);
    if (s.speaking && s.openness > 0.5) open++;
  }
  assert.ok(open > 10);
});

test('getDialogueLipSync honours explicit word timings and closes the mouth between words', () => {
  const seg: DialogueSegment = {
    id: 'w',
    speakerId: 'soldier_a',
    text: 'Halt now',
    startSec: 1,
    endSec: 3,
    words: [
      { word: 'Halt', start: 1.0, end: 1.4 },
      { word: 'now', start: 2.5, end: 3.0 },
    ],
  };
  assert.equal(getDialogueLipSync([seg], 'soldier_a', 2.0 * FPS, FPS).speaking, false); // pause between words
  assert.equal(getDialogueLipSync([seg], 'soldier_a', 1.2 * FPS, FPS).speaking, true);
});

test('invalid dialogue windows never speak', () => {
  const zero: DialogueSegment = { ...SOLDIER_LINE, id: 'z', startSec: 5, endSec: 5 };
  const empty: DialogueSegment = { ...SOLDIER_LINE, id: 'e', text: '   ' };
  assert.equal(getActiveDialogue([zero], 'soldier_a', 5), null);
  assert.equal(getActiveDialogue([empty], 'soldier_a', 14), null);
  assert.equal(isSpeakingDialogue([SOLDIER_LINE], 'soldier_a', 14 * FPS, FPS), true);
});

test('sanitizeDialogue keeps only well-formed lines whose speakerId is an exact character id', () => {
  const clean = sanitizeDialogue(
    [
      SOLDIER_LINE,
      { ...SOLDIER_LINE, id: 'n', speakerId: 'Soldier A' },
      { ...SOLDIER_LINE, id: 'm', speakerId: 'nobody' },
      { ...SOLDIER_LINE, id: 't', text: '' },
      { ...SOLDIER_LINE, id: 'w', startSec: 4, endSec: 3 },
      { ...SOLDIER_LINE, id: 'nan', startSec: Number.NaN },
      'garbage',
      null,
    ],
    CHARACTERS
  );
  assert.deepEqual(clean.map((d) => d.id), ['d1']);
  assert.deepEqual(sanitizeDialogue(undefined, CHARACTERS), []);
  assert.deepEqual(sanitizeDialogue({}, CHARACTERS), []);
});

test('speech body-language envelope exists only for the speaker and eases in/out', () => {
  const d = [SOLDIER_LINE];
  assert.equal(getSpeechPulse(d, 'pig', 14 * FPS, FPS).blend, 0);
  assert.equal(getSpeechPulse(d, 'soldier_a', 5 * FPS, FPS).blend, 0);
  const mid = getSpeechPulse(d, 'soldier_a', 14 * FPS, FPS).blend;
  assert.equal(mid, 1);
  const tail = getSpeechPulse(d, 'soldier_a', (SOLDIER_LINE.endSec + 0.15) * FPS, FPS).blend;
  assert.ok(tail > 0 && tail < 1, 'relaxes gradually after the line');
});

// ---------------------------------------------------------------------------------------------
// PRIORITY 2 - locomotion has no foot sliding / treadmilling
// ---------------------------------------------------------------------------------------------
const walkPlan = (act: Partial<ShotActorPlacement>, view: 'side' | 'front' = 'side'): ShotPlan => {
  const plan = buildPlan();
  plan.shots = [{ ...mkShot(0, [actor('soldier_a', -4, { view, z: 16, ...act })]), endFrame: 120 }];
  return plan;
};

test('a walker that does not travel stands still instead of treadmilling in place', () => {
  const plan = walkPlan({ mode: 'walk' });
  for (const f of [0, 40, 80]) {
    const a = compileShotPlanFrameState(plan, f, null).actors[0];
    assert.equal(a.opts.mode, 'stand');
    assert.equal(a.opts.phase, undefined);
  }
});

test('a character that travels while "standing" walks instead of gliding', () => {
  const plan = walkPlan({ mode: 'stand', moveToX: 4 });
  const a = compileShotPlanFrameState(plan, 60, null).actors[0];
  assert.equal(a.opts.mode, 'walk');
  assert.equal(typeof a.opts.phase, 'number');
});

test('foot phase advances in proportion to ground distance travelled (no sliding)', () => {
  for (const view of ['side', 'front'] as const) {
    for (const [moveToX, label] of [[-1.6, 'slow'], [-0.5, 'slower'], [2, 'mid'], [5, 'fast']] as const) {
      const plan = walkPlan({ mode: 'walk', moveToX }, view);
      const at = (f: number) => compileShotPlanFrameState(plan, f, null).actors[0];
      const a0 = at(20);
      const a1 = at(100);
      if (a0.opts.mode === 'stand') continue;
      const dist = Math.abs(a1.pos[0] - a0.pos[0]);
      const stride = Number(a1.opts.stride ?? 1);
      const cycles = Number(a1.opts.phase) - Number(a0.opts.phase);
      const cycleLen = 1.25 * (view === 'side' ? stride : 1);
      // One cycle of the foot = cycleLen of ground. Allow 1/24-cycle quantisation either end.
      assert.ok(Math.abs(cycles * cycleLen - dist) < (2 / 24) * cycleLen + 0.02, `${view}/${label}: ${cycles * cycleLen} vs ${dist}`);
    }
  }
});

test('stride lengthens with speed and cadence stays sane', () => {
  const slow = gaitFor(0.6, undefined);
  const normal = gaitFor(1.35, undefined);
  const fast = gaitFor(4, undefined);
  assert.equal(slow.mode, 'stroll');
  assert.ok(slow.stride < normal.stride && normal.stride < fast.stride);
  assert.ok(fast.stride <= 1.5 && slow.stride >= 0.75);
  assert.equal(gaitFor(2, 'march').mode, 'march');
});

test('idle glance is mostly centred, deterministic and bounded', () => {
  let off = 0;
  for (let f = 0; f < 1200; f++) {
    const g = glanceAt(f, 7);
    assert.ok([-0.5, 0, 0.5].includes(g));
    assert.equal(g, glanceAt(f, 7));
    if (g !== 0) off++;
  }
  assert.ok(off > 0 && off < 600);
});
