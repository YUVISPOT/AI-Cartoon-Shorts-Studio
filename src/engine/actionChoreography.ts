import type {
  DialogueSegment,
  EnvironmentBiome,
  ShotActorPlacement,
  ShotSpec,
} from '../shared/types';
import { getDialogueLipSync, getSpeechPulse } from '../shared/dialogue';
import { spreadWords, type LipSyncState, type WordCueEvent, SILENT_LIP } from '../shared/timing';
import { sanitizeActorPosition } from './sceneSanitizer';
import {
  blendLinearEase,
  blinkAt,
  camKeys,
  clamp,
  easeIn,
  easeOut,
  emphasisPulseFactor,
  glanceAt,
  idle,
  leadAt,
  lerp,
  lin,
  lollAt,
  pushCam,
  q,
  smooth,
  smoother,
  swapBlinkAt,
} from './motion';
import { sampleSteeredPath, steerAroundObstacles, type WorldObstacle } from './worldModules';
import { groundAt } from './terrain';

export type LocomotionMode = 'stand' | 'stroll' | 'walk' | 'march' | 'run';
export type ShotEnergy = 'calm' | 'balanced' | 'dynamic';

/**
 * Automatically distinguishes calm contemplative/intimate shots from balanced dialogue
 * or dynamic action shots using camera movement, SFX impacts, actor verbs, and narration.
 */
export function classifyShotEnergy(shot: ShotSpec): ShotEnergy {
  if (shot.energy) return shot.energy;
  const mv = shot.cameraMovement;
  const hasHighSfx = (shot.sfxCues || []).some(
    (c) => c.kind === 'crack_sharp' || c.kind === 'crash_big' || c.kind === 'hammer_hit' || c.kind === 'splash_big'
  );
  const hasActionActor = (shot.actors || []).some(
    (a) =>
      a.action === 'shoot' ||
      a.action === 'run' ||
      a.action === 'fall' ||
      a.action === 'celebrate' ||
      a.action === 'laugh' ||
      a.action === 'push_cart' ||
      a.mode === 'run' ||
      a.mode === 'fall' ||
      a.mode === 'hammer' ||
      a.mode === 'march'
  );
  const dynamicText = /\b(shot|fired|charge|charged|ran|rushed|stormed|battled|marched|sailed|warship|armies|exploded|smashed)\b/i.test(
    `${shot.narration || ''} ${shot.sceneDescription || ''}`
  );
  if (
    shot.flashAtStart ||
    shot.isTwist ||
    mv === 'whip_dramatic' ||
    mv === 'tracking' ||
    mv === 'track_side' ||
    hasHighSfx ||
    hasActionActor ||
    dynamicText
  ) {
    return 'dynamic';
  }

  const allCalmActors =
    (shot.actors || []).length > 0 &&
    (shot.actors || []).every(
      (a) =>
        (a.mode === 'stand' || a.mode === 'sit') &&
        (!a.action || a.action === 'idle' || a.action === 'sit' || a.action === 'sit_on' || a.action === 'look' || a.action === 'sign') &&
        a.moveToX === undefined &&
        a.moveToZ === undefined
    );
  const calmText = /\b(peace|quiet|calm|signed|treaty|decided|agreed|listened|waited|watched|memory|evening|sunset)\b/i.test(
    `${shot.narration || ''} ${shot.sceneDescription || ''}`
  );
  if (
    mv === 'static' ||
    ((shot.lighting === 'memory' || shot.lighting === 'night' || calmText) && allCalmActors)
  ) {
    return 'calm';
  }
  return 'balanced';
}

export interface GaitSpec {
  mode: LocomotionMode;
  stride: number;
  cycleLen: number;
}

/**
 * Selects gait mode and ground-matched stride length from travel speed (m/s).
 * Keeps stride in [0.75, 1.5] strictly increasing with speed, and matches cycleLen
 * to the side/front walk-cycle renderer so planted feet never skate.
 */
export function gaitFor(
  speedMps: number,
  requestedMode?: string,
  view: 'front' | 'side' = 'side'
): GaitSpec {
  const safeSpeed = Math.max(0, Number.isFinite(speedMps) ? speedMps : 0);
  const stride = clamp(0.75 + 0.75 * clamp((safeSpeed - 0.35) / 3.45, 0, 1), 0.75, 1.5);

  let mode: LocomotionMode;
  if (requestedMode === 'march') {
    mode = 'march';
  } else if (requestedMode === 'run' || safeSpeed >= 2.6) {
    mode = 'run';
  } else if (requestedMode === 'stroll' || safeSpeed < 0.9) {
    mode = 'stroll';
  } else {
    mode = 'walk';
  }

  const cycleLen = 1.25 * (view === 'side' ? stride : 1);
  return { mode, stride: Number(stride.toFixed(3)), cycleLen };
}

/** Smooth C1 trapezoidal path easing: 10% ease-in, 80% steady stride, 10% ease-out. */
export function strideEase(u: number): number {
  const t = clamp(u, 0, 1);
  const ramp = 0.1;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const maxRate = 1 / (1 - ramp);
  if (t < ramp) {
    const r = t / ramp;
    return maxRate * ramp * (0.5 * r * r);
  }
  if (t > 1 - ramp) {
    const r = (1 - t) / ramp;
    return 1 - maxRate * ramp * (0.5 * r * r);
  }
  return maxRate * (t - 0.5 * ramp);
}

export interface ActorTravelResult {
  x: number;
  z: number;
  startX: number;
  startZ: number;
  targetX: number;
  targetZ: number;
  totalDist: number;
  traveledDist: number;
  dirX: number;
  dirZ: number;
  isMoving: boolean;
  effectiveMode: ShotActorPlacement['mode'];
  gait: GaitSpec | null;
  phase: number | undefined;
}

/**
 * Computes eased actor ground path (with optional obstacle-avoidance steering)
 * and ground-distance-locked foot phase.
 */
export function computeActorTravel(
  act: ShotActorPlacement,
  startFrame: number,
  endFrame: number,
  frame: number,
  fps: number,
  biome: EnvironmentBiome,
  idx: number,
  obstacles?: ReadonlyArray<WorldObstacle>
): ActorTravelResult {
  const [startX, startZ] = sanitizeActorPosition(act.x, act.z, biome);
  const [targetX, targetZ] = sanitizeActorPosition(
    act.moveToX !== undefined ? act.moveToX : startX,
    act.moveToZ !== undefined ? act.moveToZ : startZ,
    biome
  );

  const ignoreIds = act.interaction?.objectId ? new Set([act.interaction.objectId]) : undefined;
  const waypoints =
    obstacles && obstacles.length > 0 && Math.hypot(targetX - startX, targetZ - startZ) >= 0.35
      ? steerAroundObstacles(startX, startZ, targetX, targetZ, obstacles, 0.45, ignoreIds)
      : [[startX, startZ], [targetX, targetZ]] as [number, number][];

  const durSec = Math.max(0.2, (Math.max(startFrame + 1, endFrame) - startFrame) / Math.max(1, fps));
  const uRaw = lin(startFrame, Math.max(startFrame + 1, endFrame), frame);
  const uPath = act.action === 'run' || act.mode === 'run' ? smooth(uRaw) : strideEase(uRaw);
  const sampled = sampleSteeredPath(waypoints, uPath);
  const totalDist = sampled.totalDist;
  const avgSpeed = totalDist / durSec;

  const rawX = totalDist > 0.001 ? sampled.x : startX;
  const rawZ = totalDist > 0.001 ? sampled.z : startZ;
  const [x, z] = sanitizeActorPosition(rawX, rawZ, biome);
  const traveledDist = totalDist * uPath;

  const dirX =
    totalDist > 0.01 ? sampled.dirX : act.dirX ?? 0;
  const dirZ =
    totalDist > 0.01 ? sampled.dirZ : act.dirZ ?? -1;

  const isLocomotionReq =
    act.mode === 'walk' || act.mode === 'stroll' || act.mode === 'run';
  const wantsRun = act.mode === 'run' || act.action === 'run';
  const wantsWalk = act.action === 'walk' || act.action === 'wander' || act.action === 'push_cart';

  if (totalDist < 0.05) {
    if (isLocomotionReq) {
      return {
        x,
        z,
        startX,
        startZ,
        targetX,
        targetZ,
        totalDist,
        traveledDist: 0,
        dirX,
        dirZ,
        isMoving: false,
        effectiveMode: act.action === 'push_cart' ? 'push' : 'stand',
        gait: null,
        phase: undefined,
      };
    }
    if (act.mode === 'march') {
      const gait = gaitFor(1.45, 'march', act.view || 'front');
      const dSynthetic = Math.max(0, frame - startFrame) * (1.45 / Math.max(1, fps));
      return {
        x,
        z,
        startX,
        startZ,
        targetX,
        targetZ,
        totalDist,
        traveledDist: dSynthetic,
        dirX,
        dirZ,
        isMoving: true,
        effectiveMode: 'march',
        gait,
        phase: q(dSynthetic / gait.cycleLen + idx * 0.25, 1 / 24),
      };
    }
    return {
      x,
      z,
      startX,
      startZ,
      targetX,
      targetZ,
      totalDist,
      traveledDist: 0,
      dirX,
      dirZ,
      isMoving: false,
      effectiveMode: act.action === 'push_cart' ? 'push' : act.action === 'sit_on' ? 'sit' : act.mode,
      gait: null,
      phase: undefined,
    };
  }

  const effectiveReq =
    wantsRun
      ? 'run'
      : act.mode === 'march'
      ? 'march'
      : act.mode === 'stroll'
      ? 'stroll'
      : wantsWalk || act.mode === 'stand'
      ? 'walk'
      : act.mode;

  const isStaticPose =
    act.mode === 'sit' || act.mode === 'fall' || act.mode === 'hammer';
  if (isStaticPose) {
    return {
      x,
      z,
      startX,
      startZ,
      targetX,
      targetZ,
      totalDist,
      traveledDist,
      dirX,
      dirZ,
      isMoving: false,
      effectiveMode: act.mode,
      gait: null,
      phase: undefined,
    };
  }

  // Push mode walks legs cleanly while holding arms on cart!
  if (act.mode === 'push' || act.action === 'push_cart') {
    const gait = gaitFor(Math.max(0.75, avgSpeed), 'walk', act.view || 'front');
    const phase = q(traveledDist / gait.cycleLen + idx * 0.25, 1 / 24);
    return {
      x,
      z,
      startX,
      startZ,
      targetX,
      targetZ,
      totalDist,
      traveledDist,
      dirX,
      dirZ,
      isMoving: true,
      effectiveMode: 'push',
      gait,
      phase,
    };
  }

  const speedForGait = wantsRun ? Math.max(avgSpeed, 2.8) : avgSpeed;
  const gait = gaitFor(speedForGait, effectiveReq, act.view || 'front');
  const phase = q(traveledDist / gait.cycleLen + idx * 0.25, 1 / 24);

  return {
    x,
    z,
    startX,
    startZ,
    targetX,
    targetZ,
    totalDist,
    traveledDist,
    dirX,
    dirZ,
    isMoving: true,
    effectiveMode: gait.mode,
    gait,
    phase,
  };
}

/**
 * Resolves explicit character-only dialogue lip-sync and speech body-language pulse.
 * Narrator voiceover NEVER animates character mouths.
 * Supports both project-level `plan.dialogue` segments and legacy shot-level `shot.dialogue` + `shot.speakerId`.
 */
export function resolveActorDialogueState(params: {
  planDialogue?: DialogueSegment[];
  shot: ShotSpec;
  resolvedCharId: string;
  rawCharId: string;
  frame: number;
  fps: number;
  seenSpeakerIds: Set<string>;
}): { lip: LipSyncState; pulse: { blend: number; onset: number }; isActiveSpeaker: boolean } {
  const { planDialogue, shot, resolvedCharId, rawCharId, frame, fps, seenSpeakerIds } = params;

  // Deduplicate character placements within a single shot: only the first instance can speak
  if (seenSpeakerIds.has(resolvedCharId)) {
    return { lip: SILENT_LIP, pulse: { blend: 0, onset: 0 }, isActiveSpeaker: false };
  }

  // 1. Explicit project DialogueSegment timeline (matches exact speakerId — humans OR animals)
  if (planDialogue && planDialogue.length > 0) {
    const lip = getDialogueLipSync(planDialogue, resolvedCharId, frame, fps);
    const pulse = getSpeechPulse(planDialogue, resolvedCharId, frame, fps);
    if (lip.speaking || pulse.blend > 0) {
      seenSpeakerIds.add(resolvedCharId);
    }
    return {
      lip,
      pulse,
      isActiveSpeaker: lip.speaking || pulse.blend > 0.05,
    };
  }

  // 2. Shot-level explicit dialogue line paired with explicit speakerId
  if (shot.dialogue && shot.dialogue.trim() && shot.speakerId) {
    const matchesSpeaker =
      shot.speakerId === resolvedCharId || shot.speakerId === rawCharId;
    if (!matchesSpeaker) {
      return { lip: SILENT_LIP, pulse: { blend: 0, onset: 0 }, isActiveSpeaker: false };
    }
    seenSpeakerIds.add(resolvedCharId);
    const safeFps = Math.max(1, fps || 30);
    const startSec = shot.startFrame / safeFps;
    const endSec = Math.max(startSec + 0.2, shot.endFrame / safeFps);
    const synthSeg: DialogueSegment = {
      id: `shot_${shot.index}_dlg`,
      speakerId: resolvedCharId,
      text: shot.dialogue.trim(),
      startSec,
      endSec,
      words: spreadWords(shot.dialogue.trim(), startSec, endSec),
    };
    const lip = getDialogueLipSync([synthSeg], resolvedCharId, frame, safeFps);
    const pulse = getSpeechPulse([synthSeg], resolvedCharId, frame, safeFps);
    return {
      lip,
      pulse,
      isActiveSpeaker: lip.speaking || pulse.blend > 0.05,
    };
  }

  return { lip: SILENT_LIP, pulse: { blend: 0, onset: 0 }, isActiveSpeaker: false };
}

export interface ActionReactionMods {
  expr: string;
  blink: number;
  tilt: number;
  headTilt: number;
  bob: number;
  look: number;
  armL?: string;
  armR?: string;
  wave?: number;
  facing?: number;
}

/**
 * Applies script-aware physical acting beats, 2-frame anticipation, swap blinks,
 * seated loll beats, laugh bounce, wave oscillation, glare forward lean, and speech pulses.
 */
export function computeActionReactionMods(params: {
  act: ShotActorPlacement;
  effectiveMode: ShotActorPlacement['mode'];
  effectiveExpr: string;
  frame: number;
  startFrame: number;
  endFrame: number;
  seed: number;
  viewKind: 'front' | 'side';
  speechPulse: { blend: number; onset: number };
  speakerRelativeX: number | null;
  targetRelativeX: number | null;
  reactionEventFrame?: number;
  wordCues?: WordCueEvent[];
  energy?: ShotEnergy;
}): ActionReactionMods {
  const {
    act,
    effectiveMode,
    effectiveExpr,
    frame,
    startFrame,
    seed,
    viewKind,
    speechPulse,
    speakerRelativeX,
    targetRelativeX,
    reactionEventFrame,
    wordCues,
    energy = 'balanced',
  } = params;

  const id = idle(frame, seed);
  const idleScale = energy === 'calm' ? 0.52 : energy === 'dynamic' ? 0.85 : 0.7;
  let expr = effectiveExpr;
  let tilt = id.tilt * idleScale;
  let headTilt = id.head * idleScale;
  let bob = 0;
  let look = 0;
  let armL: string | undefined = act.armL;
  let armR: string | undefined = act.armR;
  let wave: number | undefined;
  let facing: number | undefined;

  // Match spoken word cue triggering 0-3 frames (2 frames default lead) BEFORE the cue word
  const activeWordCue = (wordCues || []).find((c) => {
    const triggerF = leadAt(c.cueFrame, 2);
    return frame >= triggerF && frame < c.cueFrame + 16;
  });
  const upcomingWordCue = (wordCues || []).find((c) => {
    const triggerF = leadAt(c.cueFrame, 2);
    return frame >= triggerF - 4 && frame < triggerF;
  });

  // 2-frame anticipation lead for reaction / shock beats (explicit event OR cue word)
  const reactionBeatF =
    reactionEventFrame !== undefined
      ? leadAt(reactionEventFrame, 2)
      : activeWordCue
      ? leadAt(activeWordCue.cueFrame, 2)
      : act.action === 'shock' || act.action === 'react'
      ? startFrame + 6
      : -1;

  const swapFrames: number[] = [];
  if (reactionBeatF > 0) swapFrames.push(reactionBeatF);
  for (const wc of wordCues || []) {
    const tf = leadAt(wc.cueFrame, 2);
    if (tf > 0 && !swapFrames.includes(tf)) swapFrames.push(tf);
  }

  if (upcomingWordCue) {
    // Subtle pre-cue anticipation dip right before swap
    tilt += 1.2;
    headTilt += 1.5;
  }

  if (activeWordCue && reactionEventFrame === undefined) {
    const triggerF = leadAt(activeWordCue.cueFrame, 2);
    const since = frame - triggerF;
    const pulse = since >= 0 && since < 14 ? Math.sin(clamp(since / 11, 0, 1) * Math.PI) : 0;
    if (activeWordCue.kind === 'shock') {
      if (expr === 'neutral' || expr === 'calm' || expr === 'soft') expr = 'surprised';
      tilt += -3.8 * pulse;
      headTilt += -4.2 * pulse;
      bob += -3.2 * pulse;
    } else if (activeWordCue.kind === 'laugh') {
      if (expr === 'neutral' || expr === 'calm') expr = 'laugh';
      headTilt += 3.2 * pulse;
      bob += -2.8 * pulse;
    } else if (activeWordCue.kind === 'sad') {
      if (expr === 'neutral' || expr === 'calm') expr = 'worried';
      headTilt += 4.0 * pulse;
      tilt += 1.8 * pulse;
    } else if (activeWordCue.kind === 'look') {
      look = look || 0.5;
      headTilt += -2.5 * pulse;
    } else {
      headTilt += -2.8 * pulse;
      tilt += -1.5 * pulse;
    }
  }

  // Orient eyes/head toward explicit look target or active speaker when front-facing
  if (targetRelativeX !== null && Math.abs(targetRelativeX) > 0.2) {
    look = clamp(targetRelativeX * 0.45, -0.5, 0.5);
    if (viewKind === 'front') facing = clamp(targetRelativeX * 0.5, -0.6, 0.6);
  } else if (speakerRelativeX !== null && Math.abs(speakerRelativeX) > 0.25 && speechPulse.blend === 0) {
    look = clamp(speakerRelativeX * 0.35, -0.5, 0.5);
    if (viewKind === 'front') facing = clamp(speakerRelativeX * 0.35, -0.4, 0.4);
  } else {
    look = glanceAt(frame, seed);
  }

  // Listener attentive reaction nod when watching an active speaker or partner
  const isListener =
    speechPulse.blend === 0 &&
    effectiveMode === 'stand' &&
    (speakerRelativeX !== null || (targetRelativeX !== null && (act.action === 'look' || act.action === 'react')));
  if (isListener && act.action !== 'shock') {
    const nodCycle = Math.sin((frame - startFrame) * 0.16 + seed * 1.3);
    if (nodCycle > 0.72) {
      headTilt += 2.2 * ((nodCycle - 0.72) / 0.28);
    }
    if (!armL && !armR && act.prop == null && act.action === 'look') {
      armL = 'hip';
    }
  }

  // Action-driven performance layers
  const action = act.action;
  if (action === 'laugh' || action === 'celebrate' || expr === 'laugh') {
    const t = frame - startFrame;
    if (action === 'celebrate' && t < 4) {
      // Crisp squat anticipation dip before joyful jump
      bob = 3;
      tilt += -2.0;
    } else {
      tilt += Math.sin(t * 0.9 + seed) * 3.2;
      bob = -Math.abs(Math.sin(t * 0.45 + seed)) * 5;
      headTilt += Math.cos(t * 0.7 + seed) * 3.5;
    }
    if (action === 'celebrate') {
      if (!armL) armL = 'up';
      if (!armR) armR = 'up';
    } else {
      if (!armL) armL = 'belly';
      if (!armR) armR = 'belly';
    }
  } else if (action === 'wave') {
    wave = q(Math.sin((frame - startFrame) * 0.38 + seed), 0.15);
    if (expr === 'neutral') expr = 'smile';
  } else if (action === 'point') {
    const t = frame - startFrame;
    if (t < 4) tilt += -1.5;
    else tilt += 1.5;
    if (!armR) armR = 'point';
  } else if (action === 'shock' || action === 'react') {
    if (reactionBeatF > 0 && frame >= reactionBeatF) {
      const since = frame - reactionBeatF;
      const jolt = since < 14 ? Math.sin(clamp(since / 10, 0, 1) * Math.PI) : 0;
      tilt += -5.5 * jolt;
      headTilt += -4 * jolt;
      bob = -4 * jolt;
      if (action === 'shock' && expr === 'neutral') expr = 'shock';
    } else if (reactionBeatF > 0 && frame >= reactionBeatF - 6) {
      // Subtle 2-frame+ anticipation dip right before reaction strike
      tilt += 1.5;
    }
  } else if (action === 'glare') {
    if (expr === 'neutral') expr = 'stern';
    const leanDir = targetRelativeX !== null ? Math.sign(targetRelativeX || 1) : 1;
    tilt += leanDir * 2.5;
  } else if (effectiveMode === 'sit') {
    // Motivated seated acting beats instead of frozen card
    const loll = lollAt(frame, seed, 108);
    headTilt = id.head * 0.5 + loll * 6.5;
    tilt = id.tilt * 0.4 + loll * 2.0;
    if (targetRelativeX === null && speakerRelativeX === null && Math.abs(loll) > 0.25) {
      look = loll > 0 ? 0.5 : -0.5;
    }
  }

  // Dialogue speech body pulse (only for character actively speaking a DialogueSegment)
  if (speechPulse.blend > 0.05) {
    headTilt += -speechPulse.onset * 5.0;
    tilt += Math.sin(frame * 0.18 + seed) * 1.4 * speechPulse.blend;
    if (!armR && !armL && effectiveMode === 'stand' && act.prop == null) {
      // Subtle conversational gesture while actively voicing a line
      armR = speechPulse.onset > 0.35 ? 'point' : 'belly';
    }
  }

  const blink = swapBlinkAt(frame, seed, swapFrames);
  return {
    expr,
    blink,
    tilt: q(tilt, 0.5),
    headTilt: q(headTilt, 1),
    bob: q(bob, 1),
    look,
    armL,
    armR,
    wave,
    facing,
  };
}

/**
 * Evaluates camera pose for a shot frame using multi-key Catmull-Rom paths,
 * continuous slow push-in (0.15%-0.35%/frame, ~0.6%/frame on emphasis words),
 * dramatic beat rolls (4-5 deg), optional actor follow-tracking, and terrain clearance.
 */
export function computeShotCameraPose(params: {
  shot: ShotSpec;
  frame: number;
  fps: number;
  biome: EnvironmentBiome;
  followOffset?: [number, number, number];
  followTargetXZ?: [number, number];
  followDeltaXZ?: [number, number];
  energy?: ShotEnergy;
  wordCueFrames?: number[];
}): { pos: [number, number, number]; look: [number, number, number]; fov: number; roll?: number } {
  const { shot, frame, fps, biome, followOffset, followTargetXZ, followDeltaXZ, energy, wordCueFrames = [] } = params;
  const a = shot.startFrame;
  const b = Math.max(a + 1, shot.endFrame);
  const mv = shot.cameraMovement;
  const resolvedEnergy = energy || classifyShotEnergy(shot);
  const dur = Math.max(1, b - a);
  const safeFps = Math.max(1, fps || 30);

  const curveEase =
    mv === 'whip_dramatic'
      ? blendLinearEase(easeOut, 0.35)
      : mv === 'dolly_smooth' || mv === 'dolly'
      ? blendLinearEase(easeIn, 0.38)
      : blendLinearEase(smoother, 0.42);

  const keys = shot.camVia
    ? [
        { f: a, pos: shot.camStartPos, look: shot.camStartLook, fov: shot.fovStart, roll: 0 },
        {
          f: b,
          pos: shot.camEndPos,
          look: shot.camEndLook,
          fov: shot.fovEnd,
          roll: shot.rollDeg || 0,
          path: [shot.camVia],
          ease: curveEase,
        },
      ]
    : [
        { f: a, pos: shot.camStartPos, look: shot.camStartLook, fov: shot.fovStart, roll: 0 },
        {
          f: b,
          pos: shot.camEndPos,
          look: shot.camEndLook,
          fov: shot.fovEnd,
          roll: shot.rollDeg || 0,
          ease: curveEase,
        },
      ];

  const cam = camKeys(keys, frame);

  // Track followActorId / active tracking subject without cancelling authored multi-point camera sweeps
  if (mv !== 'static' && (followTargetXZ || followOffset)) {
    const hasExplicitFollow = Boolean(shot.followActorId) || mv === 'tracking' || mv === 'track_side';
    const authoredLookSpan = Math.hypot(
      shot.camEndLook[0] - shot.camStartLook[0],
      shot.camEndLook[2] - shot.camStartLook[2]
    );
    const authoredPosSpan = Math.hypot(
      shot.camEndPos[0] - shot.camStartPos[0],
      shot.camEndPos[2] - shot.camStartPos[2]
    );
    const hasSynchronizedAuthoredSweep = authoredLookSpan >= 0.5 && authoredPosSpan >= 0.5;
    if (followTargetXZ && hasExplicitFollow) {
      const targetGain = shot.followActorId ? 0.92 : 0.78;
      const errX = followTargetXZ[0] - cam.look[0];
      const errZ = followTargetXZ[1] - cam.look[2];
      cam.look = [
        cam.look[0] + errX * targetGain,
        cam.look[1],
        cam.look[2] + errZ * targetGain,
      ];
      if (followDeltaXZ && !hasSynchronizedAuthoredSweep) {
        const keyPosDeltaX = cam.pos[0] - shot.camStartPos[0];
        const keyPosDeltaZ = cam.pos[2] - shot.camStartPos[2];
        const desiredPosDeltaX = followDeltaXZ[0] * (shot.followActorId ? 0.92 : 0.75);
        const desiredPosDeltaZ = followDeltaXZ[1] * (shot.followActorId ? 0.92 : 0.75);
        const resPosX = desiredPosDeltaX - keyPosDeltaX;
        const resPosZ = desiredPosDeltaZ - keyPosDeltaZ;
        const clampedX =
          biome === 'historic_street'
            ? Math.max(-5.8, Math.min(5.8, cam.pos[0] + resPosX))
            : cam.pos[0] + resPosX;
        cam.pos = [clampedX, cam.pos[1], cam.pos[2] + resPosZ];
      }
    } else if (followTargetXZ) {
      // Keep non-static moving-actor shots aimed at the actor so ease-in curves don't lag behind walkers
      const errX = followTargetXZ[0] - cam.look[0];
      const errZ = followTargetXZ[1] - cam.look[2];
      cam.look = [
        cam.look[0] + errX * 0.82,
        cam.look[1],
        cam.look[2] + errZ * 0.82,
      ];
    } else if (followOffset) {
      cam.look = [
        cam.look[0] + followOffset[0],
        cam.look[1] + followOffset[1],
        cam.look[2] + followOffset[2],
      ];
    }
  }

  // Enforce continuous slow push-in (0.15-0.35%/frame) + ~0.6%/frame emphasis pulses + 4.5deg dramatic roll
  const isOpeningHookWindow = frame < Math.max(60, safeFps * 2);
  if (mv !== 'static') {
    const baseDist = Math.max(
      1.5,
      Math.hypot(
        shot.camStartPos[0] - shot.camStartLook[0],
        shot.camStartPos[1] - shot.camStartLook[1],
        shot.camStartPos[2] - shot.camStartLook[2]
      )
    );
    const camTravel = Math.hypot(
      shot.camEndPos[0] - shot.camStartPos[0],
      shot.camEndPos[1] - shot.camStartPos[1],
      shot.camEndPos[2] - shot.camStartPos[2]
    );
    const authoredPerFrame = camTravel / (dur * baseDist);
    // Continuous 0.16%-0.31%/frame baseline + ~0.6%/frame emphasis pulses on word cues
    const isMultiActor = (shot.actors?.length || 0) >= 2;
    const isPullOut = mv === 'pull_back';
    const targetPosPerFrame =
      resolvedEnergy === 'calm'
        ? 0.0017
        : resolvedEnergy === 'dynamic'
        ? 0.0030
        : isOpeningHookWindow
        ? 0.0026
        : 0.0021;
    // On multi-actor wide two-shots or pull_back closeups cap radial zoom so subjects stay well framed
    const maxSafePushPerFrame =
      isMultiActor || isPullOut
        ? Math.min(targetPosPerFrame, 0.06 / dur)
        : Math.min(targetPosPerFrame, 0.22 / dur);
    const residualPushPerFrame =
      authoredPerFrame >= 0.0040
        ? 0
        : Math.max(0.0003, maxSafePushPerFrame - authoredPerFrame * 0.42);
    const boostPerFrame = isMultiActor ? 0.0018 : 0.0036;

    const clampedF = clamp(Math.round(frame), a, b);
    let integratedPush = 0;
    for (let k = a + 1; k <= clampedF; k++) {
      const pulse = emphasisPulseFactor(k, wordCueFrames, 2, 5);
      integratedPush += residualPushPerFrame + boostPerFrame * pulse;
    }
    if (integratedPush > 0) {
      const pushScale = isPullOut
        ? clamp(Math.exp(integratedPush), 1, 1.35)
        : clamp(Math.exp(-integratedPush), 0.55, 1);
      cam.pos = [
        cam.look[0] + (cam.pos[0] - cam.look[0]) * pushScale,
        cam.look[1] + (cam.pos[1] - cam.look[1]) * pushScale,
        cam.look[2] + (cam.pos[2] - cam.look[2]) * pushScale,
      ];
    }

    const t = clamp((frame - a) / dur, 0, 1);
    const hasShootingActor = (shot.actors || []).some((act) => act.action === 'shoot' || act.action === 'aim');
    const isDramaticBeat =
      Boolean(shot.isTwist) ||
      (Boolean(shot.flashAtStart) && !hasShootingActor) ||
      mv === 'whip_dramatic' ||
      shot.emotion === 'suspense' ||
      shot.emotion === 'tension' ||
      shot.emotion === 'shock' ||
      (resolvedEnergy === 'dynamic' &&
        !hasShootingActor &&
        (shot.actors || []).some((act) => act.action === 'shock' || act.action === 'celebrate'));

    // When framing constraints limit inward push-in, add a bounded orbital parallax float
    // (starts at exact 0 offset on frame a; applies equal Y lift to cam.look so horizon pitch never dips)
    if (authoredPerFrame < 0.0040 && residualPushPerFrame < targetPosPerFrame * 0.7) {
      const neededSpeed = Math.max(0.0015, targetPosPerFrame - residualPushPerFrame);
      const omega = 0.14;
      const radius = (neededSpeed / omega) * baseDist;
      const theta = (frame - a) * omega;
      const offX = radius * Math.sin(theta);
      const offY = radius * (1 - Math.cos(theta)) * 0.65;
      cam.pos = [cam.pos[0] + offX, cam.pos[1] + offY, cam.pos[2]];
      cam.look = [cam.look[0] + offX * 0.55, cam.look[1] + offY * 0.55, cam.look[2]];
    }

    if ((resolvedEnergy === 'dynamic' || isOpeningHookWindow) && dur >= 36 && !isMultiActor) {
      const bell = Math.sin(clamp((t - 0.12) / 0.88, 0, 1) * Math.PI);
      if (Math.abs(shot.fovEnd - shot.fovStart) < 1.5) {
        cam.fov = Math.max(26, cam.fov - (isOpeningHookWindow ? 2.4 : 2.0) * bell);
      }
    }

    if (!shot.rollDeg && isDramaticBeat) {
      const rollSign = shot.index % 2 === 0 ? 1 : -1;
      cam.roll = (cam.roll || 0) + rollSign * 4.5 * Math.sin(t * Math.PI);
    }
  }

  const terrP = shot.terrainProgress ?? 0;
  const breathAmp = mv === 'static' ? 0 : resolvedEnergy === 'calm' ? 0.014 : resolvedEnergy === 'dynamic' ? 0.032 : 0.024;
  const breathY = breathAmp * Math.sin((frame - a) * 0.04);
  let camGround = groundAt(cam.pos[0], cam.pos[2], terrP, biome);
  for (const [dx, dz] of [[0.65, 0], [-0.65, 0], [0, 0.65], [0, -0.65]] as const) {
    const h = groundAt(cam.pos[0] + dx, cam.pos[2] + dz, terrP, biome);
    if (h > camGround) camGround = h;
  }
  const isCloseupShot = shot.shotType === 'closeup' || shot.shotType === 'extreme_closeup';
  const startAuthoredClear = shot.camStartPos[1] - groundAt(shot.camStartPos[0], shot.camStartPos[2], terrP, biome);
  const endAuthoredClear = shot.camEndPos[1] - groundAt(shot.camEndPos[0], shot.camEndPos[2], terrP, biome);
  const minGroundClear = isCloseupShot && startAuthoredClear >= 0.38 && endAuthoredClear >= 0.38 ? 0.42 : 0.72;
  const isIntentionalHighAngle =
    shot.shotType === 'high_angle' ||
    mv === 'aerial_reveal' ||
    shot.camStartPos[1] > shot.camStartLook[1] + 0.15;
  const pitchMarginBefore = cam.look[1] - cam.pos[1];
  const terrainLift = Math.max(0, camGround + minGroundClear - (cam.pos[1] + breathY));
  const nextCamY = cam.pos[1] + breathY + terrainLift;
  const nextLookY =
    !isIntentionalHighAngle && mv !== 'static' && terrainLift > 0 && pitchMarginBefore > 0
      ? Math.max(cam.look[1], nextCamY + Math.min(0.14, Math.max(0.035, pitchMarginBefore * 0.72)))
      : cam.look[1];
  cam.pos = [cam.pos[0], nextCamY, cam.pos[2]];
  cam.look = [cam.look[0], nextLookY, cam.look[2]];
  return cam;
}
