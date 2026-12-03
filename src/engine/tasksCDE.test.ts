import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeActionReactionMods,
  computeShotCameraPose,
} from './actionChoreography';
import { createMountainManDemoProject, createPigWarDemoProject } from '../shared/demoProject';
import { reviewShotPlanFrames } from './frameReview';
import { kick } from './motion';
import { buildInkGradeFragmentShader } from './postShaders';
import {
  MIN_CAMERA_MOVE_PCT_PER_FRAME,
  measureShotCameraMotion,
  validateCameraMotion,
} from './qcValidators';
import { diversifyPlanCameras } from './sceneValidation';
import { createDefaultArtDirectionLock } from './scriptAnalysis';
import {
  compileShotPlanFrameForShotIndex,
  isSharpWideShot,
  mountainManFrameState,
  resolveShotDofSchedule,
  resolveTransitionAtFrame,
} from './storyCompiler';
import {
  BUILD,
  headBlob,
  INK,
  resolveFaceSkin,
  TOON_SHORT_SPEC,
  WORLD_INK,
} from './toonbase';
import { extractShotWordCueEvents } from '../shared/timing';
import type { ShotPlan } from '../shared/types';
import { createDefaultStyleBible, STYLE_PRESETS, syncStyleBibleToArtDirection } from '../../server/styleBible';

function makeStaticBrokenPlan(): ShotPlan {
  return {
    biome: 'town_square',
    fps: 30,
    totalFrames: 180,
    twistFrame: 90,
    musicMood: 'folk_march',
    characters: [
      {
        id: 'hero',
        name: 'Hero',
        role: 'protagonist',
        seed: 7,
        outfitKey: 'hero_coat',
        visualDescription: 'Brave hero in wool coat',
        outfit: { jacket: '#355c7d', pants: '#2f3e46', hat: 'cap', skin: '#f5c9a0' },
      },
    ],
    shots: [
      {
        id: 's1',
        index: 0,
        title: 'Frozen Opening',
        startFrame: 0,
        endFrame: 90,
        narration: 'The quiet square waited for a sudden shout.',
        sceneDescription: 'Hero stands in town square waiting calmly.',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium shot on hero',
        shotType: 'medium',
        cameraMovement: 'static',
        camStartPos: [0, 2.2, 7.0],
        camStartLook: [0, 1.4, 0],
        camEndPos: [0, 2.2, 7.0],
        camEndLook: [0, 1.4, 0],
        fovStart: 39,
        fovEnd: 39,
        actors: [
          { characterId: 'hero', view: 'front', x: 0, z: 0, mode: 'stand', expression: 'calm' },
        ],
        sfxCues: [],
      },
      {
        id: 's2',
        index: 1,
        title: 'Big Location Jump',
        startFrame: 90,
        endFrame: 180,
        narration: 'Across town the gate opened slowly.',
        sceneDescription: 'Hero reacts across town square.',
        environment: 'bridge_river',
        lighting: 'day',
        cameraAngle: 'Wide establishing',
        shotType: 'wide',
        cameraMovement: 'pan_orbit',
        camStartPos: [25, 4.0, 22.0],
        camStartLook: [12, 1.4, 4.0],
        camEndPos: [21, 4.0, 22.0],
        camEndLook: [12, 1.4, 4.0],
        fovStart: 42,
        fovEnd: 42,
        actors: [
          { characterId: 'hero', view: 'side', x: 12, z: 4.0, dirX: 1, dirZ: 0, mode: 'stand', expression: 'shock' },
        ],
        sfxCues: [],
      },
    ],
  };
}

test('Task C: validateCameraMotion rejects static holds / slow cameras and passes Mountain Man & Pig War demos', () => {
  const broken = makeStaticBrokenPlan();
  const brokenStats = measureShotCameraMotion(broken, 0);
  assert.ok(brokenStats.avgMovePctPerFrame < MIN_CAMERA_MOVE_PCT_PER_FRAME);
  assert.ok(brokenStats.maxStaticHoldFrames >= 4);

  const motionIssues = validateCameraMotion(broken);
  assert.ok(motionIssues.some((i) => i.code === 'INSUFFICIENT_CAMERA_MOTION' && i.severity === 'error'));
  assert.ok(motionIssues.some((i) => i.code === 'CAMERA_STATIC_HOLD' && i.severity === 'error'));

  const review = reviewShotPlanFrames(broken);
  assert.equal(review.passed, false);
  assert.ok(review.issues.some((i) => i.code === 'INSUFFICIENT_CAMERA_MOTION' || i.code === 'CAMERA_STATIC_HOLD'));

  for (const demo of [createMountainManDemoProject(), createPigWarDemoProject()]) {
    const issues = validateCameraMotion(demo.shotPlan!, demo.timing);
    assert.equal(issues.length, 0, `${demo.title} should pass Task C motion checks: ${JSON.stringify(issues)}`);
    for (let i = 0; i < demo.shotPlan!.shots.length; i++) {
      const stats = measureShotCameraMotion(demo.shotPlan!, i, demo.timing);
      assert.ok(
        stats.avgMovePctPerFrame >= MIN_CAMERA_MOVE_PCT_PER_FRAME,
        `${demo.title} shot ${i + 1} avg motion ${(stats.avgMovePctPerFrame * 100).toFixed(3)}%/f < 0.15%/f`
      );
      assert.ok(
        stats.maxStaticHoldFrames < 4,
        `${demo.title} shot ${i + 1} held static for ${stats.maxStaticHoldFrames} frames`
      );
    }
  }
});

test('Task C: computeShotCameraPose enforces continuous push-in, ~0.6% emphasis pulse, 4.5deg roll, 7-frame shake decay, glides, and big-jump cuts', () => {
  const plan = makeStaticBrokenPlan();
  const baseShot = { ...plan.shots[0], cameraMovement: 'push_in' as const, isTwist: true, emotion: 'suspense' as const };
  const d0 = computeShotCameraPose({ shot: baseShot, frame: 10, fps: 30, biome: 'town_square', wordCueFrames: [45] });
  const d1 = computeShotCameraPose({ shot: baseShot, frame: 11, fps: 30, biome: 'town_square', wordCueFrames: [45] });
  const focusDist = Math.hypot(d0.pos[0] - d0.look[0], d0.pos[1] - d0.look[1], d0.pos[2] - d0.look[2]);
  const baseDelta = Math.hypot(d1.pos[0] - d0.pos[0], d1.pos[1] - d0.pos[1], d1.pos[2] - d0.pos[2]) / focusDist;
  assert.ok(baseDelta >= 0.0014 && baseDelta <= 0.004, `Baseline push-in ${baseDelta} out of expected 0.15-0.35% range`);

  const e0 = computeShotCameraPose({ shot: baseShot, frame: 44, fps: 30, biome: 'town_square', wordCueFrames: [45] });
  const e1 = computeShotCameraPose({ shot: baseShot, frame: 45, fps: 30, biome: 'town_square', wordCueFrames: [45] });
  const pulseFocus = Math.hypot(e0.pos[0] - e0.look[0], e0.pos[1] - e0.look[1], e0.pos[2] - e0.look[2]);
  const pulseDelta = Math.hypot(e1.pos[0] - e0.pos[0], e1.pos[1] - e0.pos[1], e1.pos[2] - e0.pos[2]) / pulseFocus;
  assert.ok(pulseDelta >= 0.0045 && pulseDelta <= 0.0085, `Emphasis push pulse ${pulseDelta} should jump near ~0.6%`);

  const midRoll = computeShotCameraPose({ shot: baseShot, frame: 45, fps: 30, biome: 'town_square', wordCueFrames: [] });
  assert.ok(Math.abs(midRoll.roll || 0) >= 4.0 && Math.abs(midRoll.roll || 0) <= 5.0, `Expected ~4.5deg roll on dramatic beat, got ${midRoll.roll}`);

  // 7-frame decaying impact shake
  const [kx0, ky0] = kick(10, [{ f: 10, a: 0.28 }], 7);
  const [kx3, ky3] = kick(13, [{ f: 10, a: 0.28 }], 7);
  const [kx7, ky7] = kick(17, [{ f: 10, a: 0.28 }], 7);
  assert.ok(Math.hypot(kx0, ky0) > 0.15);
  assert.ok(Math.hypot(kx3, ky3) > 0.01);
  assert.equal(Math.hypot(kx7, ky7), 0);

  // diversifyPlanCameras with convertStaticToPushIn turns static holds to push_in and assigns hard cut on big jump
  const repairedShots = diversifyPlanCameras(plan.shots, plan.characters, plan.biome, true);
  assert.equal(repairedShots[0].cameraMovement, 'push_in');
  assert.equal(repairedShots[1].transition, 'cut');

  // Same-scene continuous camera transition without big jump defaults to glide
  const smallJumpShots = diversifyPlanCameras(
    [
      plan.shots[0],
      {
        ...plan.shots[1],
        environment: 'town_square',
        lighting: 'day',
        camStartPos: [1.5, 2.3, 6.2],
        camStartLook: [0.5, 1.4, 0],
        camEndPos: [1.0, 2.3, 5.4],
        camEndLook: [0.5, 1.4, 0],
      },
    ],
    plan.characters,
    plan.biome,
    true
  );
  assert.equal(smallJumpShots[1].transition, 'glide');

  // Same-scene glide span (~18-40 frames)
  const glidePlan: ShotPlan = {
    ...plan,
    shots: [
      { ...repairedShots[0], startFrame: 0, endFrame: 120 },
      { ...repairedShots[1], transition: 'glide', startFrame: 120, endFrame: 240, environment: 'town_square' },
    ],
  };
  let glideCount = 0;
  for (let f = 0; f < 240; f++) {
    if (resolveTransitionAtFrame(glidePlan, f)) glideCount++;
  }
  assert.ok(glideCount >= 18 && glideCount <= 40, `Expected 18-40 frame glide, got ${glideCount}`);
});

test('Task D: world ink silhouette shader avoids creases and DOF covers ~1/3 screen time focused on eyes with sharp wides', () => {
  const fragShader = buildInkGradeFragmentShader(4, 1.0, false);
  assert.ok(fragShader.includes('uSilhouetteOnly'));
  assert.ok(fragShader.includes('1.0 - clamp(uSilhouetteOnly, 0.0, 1.0)'));

  const engineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/CartoonEngine.ts'), 'utf8');
  assert.ok(engineSrc.includes('height / 1920'), 'CartoonEngine must scale pixel values with output height / 1920');
  assert.ok(engineSrc.includes('uSilhouetteOnly.value = 1.0'));
  assert.ok(engineSrc.includes('0x030303'));

  // Wide establishing must stay sharp
  const pigWar = createPigWarDemoProject().shotPlan!;
  const schedule = resolveShotDofSchedule(pigWar);
  let dofFrames = 0;
  let totalFrames = 0;
  for (let i = 0; i < pigWar.shots.length; i++) {
    const s = pigWar.shots[i];
    const dur = Math.max(1, s.endFrame - s.startFrame);
    totalFrames += dur;
    const entry = schedule.get(i);
    if (entry?.enabled) dofFrames += dur;
    if (isSharpWideShot(s, s.camStartPos)) {
      const midF = Math.round((s.startFrame + s.endFrame) * 0.5);
      const st = compileShotPlanFrameForShotIndex(pigWar, i, midF);
      assert.equal(st.dof.cInf, 0, `Wide shot "${s.title}" should remain sharp (cInf=0)`);
    }
  }
  const dofFraction = dofFrames / Math.max(1, totalFrames);
  assert.ok(dofFraction >= 0.2 && dofFraction <= 0.48, `Expected ~1/3 DOF screen time, got ${(dofFraction * 100).toFixed(1)}%`);

  // Close-up eye focus check on Mountain Man demo opening hook
  const mm = createMountainManDemoProject().shotPlan!;
  const mmHook = compileShotPlanFrameForShotIndex(mm, 0, 40);
  const mmWide = compileShotPlanFrameForShotIndex(mm, 1, 160);
  assert.ok(mmHook.dof.cInf > 0, 'Close/mid opening shot should apply eye-focused lens blur');
  assert.equal(mmWide.dof.cInf, 0, 'Mountain Man wide setting shot should stay sharp');

  // Item 2: Shot 6 ("memory") keeps Falguni visible until the cut; Shot 7 ("around") starts sharp on aerial route
  for (let f = 712; f < 815; f++) {
    const st6 = compileShotPlanFrameForShotIndex(mm, 6, f);
    assert.ok(
      st6.actors.some((a) => a.id === 'falguni' && a.visible !== false),
      `Mountain Man Shot 6 ("memory") missing Falguni at frame ${f}`
    );
  }
  const st7Start = compileShotPlanFrameForShotIndex(mm, 7, 815);
  assert.equal(st7Start.dof.cInf, 0, 'Shot 7 with no character subject must never blur');
  assert.ok((st7Start.world.routeLong?.reveal ?? 0) >= 0);

  // Generic plan: blur must only apply when a clear visible focus subject is in frame
  const noSubjectPlan: ShotPlan = {
    ...makeStaticBrokenPlan(),
    shots: [
      {
        ...makeStaticBrokenPlan().shots[0],
        shotType: 'closeup',
        dofStrength: 10,
        actors: [],
      },
    ],
  };
  const emptySt = compileShotPlanFrameForShotIndex(noSubjectPlan, 0, 20);
  assert.equal(emptySt.dof.cInf, 0, 'Empty shot without a clear focus subject must have cInf=0');
});

test('Task E: toon_short style preset, bean proportions, word pre-cue timing, legacy safety, and script prompt rules', () => {
  assert.equal(TOON_SHORT_SPEC.headHeightRatio, 0.94);
  assert.equal(TOON_SHORT_SPEC.adultHeadHeights, 3.5);
  assert.equal(TOON_SHORT_SPEC.limbWidthRatio, 0.055);
  assert.equal(TOON_SHORT_SPEC.handDotRatio, 0.055);
  assert.equal(INK, '#241726');
  assert.equal(WORLD_INK, '#030303');
  assert.equal(TOON_SHORT_SPEC.noBlush, true);
  assert.equal(TOON_SHORT_SPEC.noEyeHighlights, true);
  assert.equal(TOON_SHORT_SPEC.faceBrightness, 0.93);

  const hSpec = headBlob(42, 118, 0, true);
  assert.ok(Math.abs(hSpec.b / hSpec.a - 0.94) < 0.001);
  assert.equal(1 + BUILD.adult.torso + BUILD.adult.legs, 3.5);

  const brightFace = resolveFaceSkin('#ffe2c2', undefined, TOON_SHORT_SPEC.faceBrightness);
  const fullFace = resolveFaceSkin('#ffe2c2', undefined, 1.0);
  assert.notEqual(brightFace, fullFace);

  // Default StyleBible & ArtDirectionLock use toon_short
  const defBible = createDefaultStyleBible();
  assert.equal(defBible.outlineWeightPx, 3);
  assert.ok(defBible.paletteHex.includes('#241726'));
  assert.ok(defBible.paletteHex.includes('#030303'));
  assert.ok(STYLE_PRESETS.toon_short);

  const defLock = createDefaultArtDirectionLock('1990s', 'day');
  assert.equal(defLock.artStyle, 'toon_short');
  assert.equal(defLock.locked, true);

  // Legacy project without toon_short preserves its preset when not overwritten
  const syncedStorybook = syncStyleBibleToArtDirection(
    {
      id: 'legacy-1',
      title: 'Legacy Project',
      genre: 'History',
      targetDurationSec: 40,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      stage: 3,
      selectedIdea: null,
      ideas: [],
      script: 'Legacy text.',
      scriptApproved: true,
      visualPlanSummary: '',
      audio: {
        mode: 'tts',
        voiceName: 'Charon',
        voiceStyle: 'Calm',
        musicEnabled: false,
        sfxEnabled: false,
        musicMood: 'folk_march',
        hasVoiceAudio: false,
        hasMixedAudio: false,
      },
      timing: null,
      shotPlan: null,
      render: {
        state: 'idle',
        stageLabel: 'Ready',
        progress: 0,
        renderedFrames: 0,
        totalFrames: 0,
        etaSeconds: null,
        resolution: '720x1280',
        hasContactSheet: false,
        hasVideo: false,
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    },
    { ...STYLE_PRESETS.storybook_warm, analyzedAt: '2025-01-01T00:00:00.000Z', source: 'preset', referenceImages: [] }
  );
  assert.equal(syncedStorybook.artDirectionLock?.artStyle, '2d_cartoon_storybook');

  // Word timing: cue word triggers visual reaction 0-3 frames before the cue word frame
  const timing = {
    engine: 'estimated' as const,
    duration: 3,
    frames: 90,
    fps: 30,
    thresholdDb: -32,
    rateSylPerSec: 3.1,
    cost: 0,
    phrases: [],
    segments: [[0.1, 2.8] as [number, number]],
    words: [
      { word: 'Then', start: 0.2, end: 0.4, f: 6 },
      { word: 'suddenly', start: 1.5, end: 1.8, f: 45 },
      { word: 'it', start: 1.85, end: 2.0, f: 56 },
    ],
  };
  const cues = extractShotWordCueEvents(
    { startFrame: 0, endFrame: 90, narration: 'Then suddenly it broke.' },
    timing,
    30
  );
  const shockCue = cues.find((c) => c.cleanWord === 'suddenly');
  assert.ok(shockCue && shockCue.cueFrame === 45 && shockCue.kind === 'shock');

  // At frame 43 (2 frames BEFORE cueFrame=45), anticipation / reaction swap lands!
  const heroAct = { characterId: 'hero', view: 'front' as const, x: 0, z: 0, mode: 'stand' as const, expression: 'calm' as const };
  const preMods = computeActionReactionMods({
    act: heroAct,
    effectiveMode: 'stand',
    effectiveExpr: 'calm',
    frame: 43,
    startFrame: 0,
    endFrame: 90,
    seed: 1,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
    wordCues: [shockCue!],
  });
  const idleMods = computeActionReactionMods({
    act: heroAct,
    effectiveMode: 'stand',
    effectiveExpr: 'calm',
    frame: 12,
    startFrame: 0,
    endFrame: 90,
    seed: 1,
    viewKind: 'front',
    speechPulse: { blend: 0, onset: 0 },
    speakerRelativeX: null,
    targetRelativeX: null,
    wordCues: [shockCue!],
  });
  assert.ok(preMods.expr !== idleMods.expr || preMods.headTilt !== idleMods.headTilt || preMods.bob !== idleMods.bob);

  // Script prompt forbids narrating what the viewer already sees
  const geminiSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/gemini.ts'), 'utf8');
  assert.ok(geminiSrc.includes('Do NOT narrate what the viewer already sees on screen'));

  // Item 5: Mountain Man demo per-shot reaction cues land 0-3 frames before their cue words
  const mmProj = createMountainManDemoProject();
  const mmTiming = mmProj.timing;
  const mmShots = mmProj.shotPlan!.shots;
  const cueChecks: Array<{
    shotIdx: number;
    cueWord: string;
    findReaction: (a: number, b: number) => number;
  }> = [
    { shotIdx: 0, cueWord: 'chiseling', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'strain') return f; return -1; } },
    { shotIdx: 0, cueWord: 'hammer', findReaction: (_a, b) => { for (let f = 60; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'strain') return f; return -1; } },
    { shotIdx: 1, cueWord: 'nearest', findReaction: (_a, b) => { for (let f = 236; f < b; f++) if ((mountainManFrameState(f, mmTiming).actors[0]?.opts?.lean0 as number) !== 0) return f; return -1; } },
    { shotIdx: 2, cueWord: 'struck', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'strain') return f; return -1; } },
    { shotIdx: 3, cueWord: 'laughed', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'laugh') return f; return -1; } },
    { shotIdx: 3, cueWord: 'madman', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'mock') return f; return -1; } },
    { shotIdx: 4, cueWord: 'turned', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.outfitKey === 'm') return f; return -1; } },
    { shotIdx: 4, cueWord: 'deepened', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.outfitKey === 'o') return f; return -1; } },
    { shotIdx: 5, cueWord: 'cracked', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'shock') return f; return -1; } },
    { shotIdx: 5, cueWord: 'crashed', findReaction: (a, b) => { for (let f = a; f < b; f++) if ((mountainManFrameState(f, mmTiming).world.slab?.pos[2] ?? -14.5) > -14.499) return f; return -1; } },
    { shotIdx: 6, cueWord: 'fallen', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'shock') return f; return -1; } },
    { shotIdx: 7, cueWord: 'arrived', findReaction: (_a, b) => { for (let f = 865; f < b; f++) { const prev = mountainManFrameState(f - 1, mmTiming).fx[0]?.size ?? 0; const cur = mountainManFrameState(f, mmTiming).fx[0]?.size ?? 0; if (cur - prev > 1.5) return f; } return -1; } },
    { shotIdx: 8, cueWord: 'suffer', findReaction: (a, b) => { const base = mountainManFrameState(a, mmTiming).actors[0]?.opts?.headTilt as number; for (let f = a + 1; f < b; f++) if ((mountainManFrameState(f, mmTiming).actors[0]?.opts?.headTilt as number) !== base) return f; return -1; } },
    { shotIdx: 9, cueWord: 'gave', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).fx.some((x) => x.id === 'bb')) return f; return -1; } },
    { shotIdx: 10, cueWord: 'shorter', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors.some((act) => act.opts?.expr === 'laugh')) return f; return -1; } },
    { shotIdx: 11, cueWord: 'crazy', findReaction: (a, b) => { for (let f = a; f < b; f++) if (mountainManFrameState(f, mmTiming).actors[0]?.opts?.expr === 'soft') return f; return -1; } },
  ];
  for (const chk of cueChecks) {
    const sh = mmShots[chk.shotIdx];
    const cue = extractShotWordCueEvents(sh, mmTiming, 30).find((e) => e.cleanWord === chk.cueWord);
    assert.ok(cue, `Missing cue word "${chk.cueWord}" in shot ${chk.shotIdx}`);
    const rf = chk.findReaction(sh.startFrame, sh.endFrame);
    const offset = rf - cue.cueFrame;
    assert.ok(
      offset >= -3 && offset <= 0,
      `Shot ${chk.shotIdx} ("${chk.cueWord}" @${cue.cueFrame}) reaction landed at ${rf} (offset=${offset}, expected -3..0)`
    );
  }
});

