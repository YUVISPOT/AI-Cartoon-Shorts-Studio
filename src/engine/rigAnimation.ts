import type {
  ActorActionId,
  CharacterOutfit,
  ExpressionId,
} from '../shared/types';
import { resolveRigTemplate, type CharacterRigTemplate } from './master';

export type Vec3 = [number, number, number];

export interface TwoBoneIKResult {
  hipPitch: number; // X-axis swing (rad): positive swings limb forward/up depending on limb
  hipRoll: number; // Z-axis abduction/adduction (rad)
  kneeBend: number; // X-axis bend at mid joint (rad >= 0)
  endPos: Vec3; // reachable target clamped within len1+len2
  reached: boolean;
}

export interface JointEuler {
  x: number;
  y: number;
  z: number;
}

export interface SkeletonPose {
  pelvisPos: Vec3;
  pelvisRot: JointEuler;
  spineRot: JointEuler;
  chestRot: JointEuler;
  neckRot: JointEuler;
  headRot: JointEuler;
  armL: { shoulder: JointEuler; elbowX: number; wrist: JointEuler };
  armR: { shoulder: JointEuler; elbowX: number; wrist: JointEuler };
  legL: { hip: JointEuler; kneeX: number; ankleX: number };
  legR: { hip: JointEuler; kneeX: number; ankleX: number };
  // Expressive face & comic state
  mouthOpen: number; // 0..1
  mouthSmile: number; // -1..1
  browTilt: number; // -1 (angry/stern) .. 0 .. +1 (worried/surprised)
  blink: number; // 0..1
  eyeYaw: number; // -0.55..0.55 rad
  eyePitch: number; // -0.35..0.35 rad
  squashY: number; // 0.85..1.18
  /** World/local hand override state for diagnostics & IK verification */
  handReachL: number;
  handReachR: number;
  footPlantL: number; // 0..1 grounded contact weight
  footPlantR: number; // 0..1 grounded contact weight
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function lerpEuler(a: JointEuler, b: JointEuler, t: number): JointEuler {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

export function createNeutralPose(template?: CharacterRigTemplate): SkeletonPose {
  const tpl = template || resolveRigTemplate('human', 'adult');
  return {
    pelvisPos: [0, tpl.pelvisHeight, 0],
    pelvisRot: { x: 0, y: 0, z: 0 },
    spineRot: { x: 0, y: 0, z: 0 },
    chestRot: { x: 0, y: 0, z: 0 },
    neckRot: { x: 0, y: 0, z: 0 },
    headRot: { x: 0, y: 0, z: 0 },
    armL: { shoulder: { x: 0, y: 0, z: 0.14 }, elbowX: -0.18, wrist: { x: 0, y: 0, z: 0 } },
    armR: { shoulder: { x: 0, y: 0, z: -0.14 }, elbowX: -0.18, wrist: { x: 0, y: 0, z: 0 } },
    legL: { hip: { x: 0, y: 0, z: 0.02 }, kneeX: 0.06, ankleX: -0.04 },
    legR: { hip: { x: 0, y: 0, z: -0.02 }, kneeX: 0.06, ankleX: -0.04 },
    mouthOpen: 0.04,
    mouthSmile: 0.1,
    browTilt: 0,
    blink: 0,
    eyeYaw: 0,
    eyePitch: 0,
    squashY: 1,
    handReachL: 0,
    handReachR: 0,
    footPlantL: 1,
    footPlantR: 1,
  };
}

/**
 * Analytical 2-bone Inverse Kinematics solver in character-local space.
 * Coordinates: +X = actor left, +Y = up, +Z = forward (facing).
 * bendSign = +1 bends elbow forward (-X rot = forward raise) or knee backward (+X rot = knee bends back).
 */
export function solveTwoBoneIK(
  rootLocal: Vec3,
  targetLocal: Vec3,
  len1: number,
  len2: number,
  limbKind: 'arm' | 'leg' = 'leg'
): TwoBoneIKResult {
  const l1 = Math.max(0.05, len1);
  const l2 = Math.max(0.05, len2);
  let dx = targetLocal[0] - rootLocal[0];
  let dy = targetLocal[1] - rootLocal[1];
  let dz = targetLocal[2] - rootLocal[2];

  const rawDist = Math.hypot(dx, dy, dz);
  const maxReach = (l1 + l2) * 0.992;
  const minReach = Math.max(0.08, Math.abs(l1 - l2) + 0.04);
  const d = clamp(rawDist, minReach, maxReach);
  const reached = rawDist <= maxReach + 0.02;

  if (rawDist > 1e-5) {
    const s = d / rawDist;
    dx *= s;
    dy *= s;
    dz *= s;
  } else {
    dx = 0;
    dy = -d;
    dz = 0.02;
  }

  // Law of cosines for triangle formed by l1, l2, d
  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const alpha = Math.acos(cosAlpha);
  const cosGamma = clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1);
  const interior = Math.acos(cosGamma);
  const bendMag = clamp(Math.PI - interior, 0.04, 2.35);

  // Direction down from root is (0, -1, 0). Project into sagittal plane (Y, Z) and lateral X.
  const planarYZ = Math.hypot(dy, dz) || 1e-5;
  // Angle from straight-down -Y toward +Z forward
  const aimPitch = Math.atan2(dz, -dy);
  // Lateral roll around Z
  const aimRoll = clamp(Math.atan2(dx, planarYZ), -1.1, 1.1);

  if (limbKind === 'leg') {
    // Knee bends backward in our rig (+X rot on shin = shin swings back; thigh swings forward by -alpha in X when +Z is forward -> wait:
    // In Three.js right-hand coords (+X right/actor-left, +Y up, +Z forward):
    // Rotating a vector (0, -1, 0) around +X by +theta gives (0, -cos, -sin) -> goes backward (-Z)!
    // Rotating around +X by -theta gives (0, -cos, +sin) -> goes forward (+Z)!
    // So forward swing = negative rotation.x; backward knee bend = positive rotation.x!
    const hipPitch = clamp(-(aimPitch + alpha), -1.85, 1.15);
    const kneeBend = bendMag;
    return {
      hipPitch,
      hipRoll: aimRoll,
      kneeBend,
      endPos: [rootLocal[0] + dx, rootLocal[1] + dy, rootLocal[2] + dz],
      reached,
    };
  }

  // Arm: forearm bends forward (negative X rotation bends forearm (0,-1,0) toward +Z).
  // Therefore upperArm aims slightly lower (+alpha around X) and forearm bends by -bendMag!
  const shoulderPitch = clamp(-(aimPitch - alpha), -2.95, 1.35);
  return {
    hipPitch: shoulderPitch,
    hipRoll: aimRoll,
    kneeBend: -bendMag,
    endPos: [rootLocal[0] + dx, rootLocal[1] + dy, rootLocal[2] + dz],
    reached,
  };
}

/**
 * Smoothly interpolates between two SkeletonPose frames without gimbal snapping.
 */
export function blendSkeletonPoses(a: SkeletonPose, b: SkeletonPose, alpha: number): SkeletonPose {
  const t = smoothstep(alpha);
  if (t <= 0.001) return a;
  if (t >= 0.999) return b;
  return {
    pelvisPos: [
      lerp(a.pelvisPos[0], b.pelvisPos[0], t),
      lerp(a.pelvisPos[1], b.pelvisPos[1], t),
      lerp(a.pelvisPos[2], b.pelvisPos[2], t),
    ],
    pelvisRot: lerpEuler(a.pelvisRot, b.pelvisRot, t),
    spineRot: lerpEuler(a.spineRot, b.spineRot, t),
    chestRot: lerpEuler(a.chestRot, b.chestRot, t),
    neckRot: lerpEuler(a.neckRot, b.neckRot, t),
    headRot: lerpEuler(a.headRot, b.headRot, t),
    armL: {
      shoulder: lerpEuler(a.armL.shoulder, b.armL.shoulder, t),
      elbowX: lerp(a.armL.elbowX, b.armL.elbowX, t),
      wrist: lerpEuler(a.armL.wrist, b.armL.wrist, t),
    },
    armR: {
      shoulder: lerpEuler(a.armR.shoulder, b.armR.shoulder, t),
      elbowX: lerp(a.armR.elbowX, b.armR.elbowX, t),
      wrist: lerpEuler(a.armR.wrist, b.armR.wrist, t),
    },
    legL: {
      hip: lerpEuler(a.legL.hip, b.legL.hip, t),
      kneeX: lerp(a.legL.kneeX, b.legL.kneeX, t),
      ankleX: lerp(a.legL.ankleX, b.legL.ankleX, t),
    },
    legR: {
      hip: lerpEuler(a.legR.hip, b.legR.hip, t),
      kneeX: lerp(a.legR.kneeX, b.legR.kneeX, t),
      ankleX: lerp(a.legR.ankleX, b.legR.ankleX, t),
    },
    mouthOpen: lerp(a.mouthOpen, b.mouthOpen, t),
    mouthSmile: lerp(a.mouthSmile, b.mouthSmile, t),
    browTilt: lerp(a.browTilt, b.browTilt, t),
    blink: lerp(a.blink, b.blink, t),
    eyeYaw: lerp(a.eyeYaw, b.eyeYaw, t),
    eyePitch: lerp(a.eyePitch, b.eyePitch, t),
    squashY: lerp(a.squashY, b.squashY, t),
    handReachL: lerp(a.handReachL, b.handReachL, t),
    handReachR: lerp(a.handReachR, b.handReachR, t),
    footPlantL: lerp(a.footPlantL, b.footPlantL, t),
    footPlantR: lerp(a.footPlantR, b.footPlantR, t),
  };
}

/**
 * Computes clamped natural eye-tracking yaw & pitch toward a world look target.
 */
export function solveEyeTracking(
  headWorldPos: Vec3,
  actorForwardYaw: number,
  targetWorldPos?: Vec3 | null,
  fallbackLook = 0
): { eyeYaw: number; eyePitch: number; headYawDelta: number } {
  if (!targetWorldPos) {
    return {
      eyeYaw: clamp(fallbackLook * 0.45, -0.45, 0.45),
      eyePitch: 0,
      headYawDelta: clamp(fallbackLook * 0.35, -0.4, 0.4),
    };
  }
  const dx = targetWorldPos[0] - headWorldPos[0];
  const dy = targetWorldPos[1] - headWorldPos[1];
  const dz = targetWorldPos[2] - headWorldPos[2];
  const horiz = Math.hypot(dx, dz);
  if (horiz < 0.1) {
    return { eyeYaw: 0, eyePitch: clamp(Math.atan2(dy, 1), -0.35, 0.35), headYawDelta: 0 };
  }
  const worldYaw = Math.atan2(dx, dz);
  let relYaw = worldYaw - actorForwardYaw;
  while (relYaw > Math.PI) relYaw -= Math.PI * 2;
  while (relYaw < -Math.PI) relYaw += Math.PI * 2;

  const pitch = Math.atan2(dy, horiz);
  // Split total turn between subtle neck/head turn and eye pupil offset
  const headYawDelta = clamp(relYaw * 0.55, -0.58, 0.58);
  const eyeYaw = clamp(relYaw - headYawDelta, -0.48, 0.48);
  const eyePitch = clamp(pitch * 0.5, -0.3, 0.3);
  return { eyeYaw, eyePitch, headYawDelta };
}

function expressionToFacialParams(expr: ExpressionId | string, talkMouth?: string) {
  let mouthOpen = 0.04;
  let mouthSmile = 0.12;
  let browTilt = 0;

  switch (expr) {
    case 'grin':
      mouthOpen = 0.25;
      mouthSmile = 0.9;
      browTilt = 0.3;
      break;
    case 'laugh':
      mouthOpen = 0.72;
      mouthSmile = 1.0;
      browTilt = 0.45;
      break;
    case 'smile':
    case 'smile_closed':
    case 'soft':
    case 'relief':
    case 'relief_open':
      mouthOpen = expr === 'relief_open' ? 0.32 : 0.08;
      mouthSmile = 0.75;
      browTilt = 0.22;
      break;
    case 'stern':
    case 'stubborn':
    case 'strain':
    case 'glare':
      mouthOpen = expr === 'strain' ? 0.22 : 0.03;
      mouthSmile = -0.55;
      browTilt = -0.85;
      break;
    case 'shock':
    case 'dazed':
    case 'pained':
      mouthOpen = expr === 'shock' ? 0.85 : 0.4;
      mouthSmile = -0.25;
      browTilt = 0.95;
      break;
    case 'worried':
    case 'nervous':
    case 'sad':
      mouthOpen = 0.12;
      mouthSmile = -0.65;
      browTilt = 0.55;
      break;
    case 'mock':
    case 'squint':
      mouthOpen = 0.16;
      mouthSmile = 0.35;
      browTilt = -0.35;
      break;
    case 'whistle':
    case 'lick':
      mouthOpen = 0.28;
      mouthSmile = 0.35;
      browTilt = 0.18;
      break;
    default:
      break;
  }

  if (talkMouth) {
    if (talkMouth === 'wide' || talkMouth === 'O') mouthOpen = Math.max(mouthOpen, 0.78);
    else if (talkMouth === 'mid' || talkMouth === 'ah') mouthOpen = Math.max(mouthOpen, 0.52);
    else if (talkMouth === 'small' || talkMouth === 'ee') mouthOpen = Math.max(mouthOpen, 0.26);
    else mouthOpen = Math.max(mouthOpen, 0.12);
  }

  return { mouthOpen, mouthSmile, browTilt };
}

export interface SolvePoseInput {
  outfit?: CharacterOutfit;
  mode: string;
  action?: ActorActionId | string;
  phase?: number; // gait phase 0..N
  frame?: number;
  seed?: number;
  expression?: ExpressionId | string;
  talkMouth?: string;
  blink?: number;
  look?: number;
  tilt?: number; // degrees
  headTilt?: number; // degrees
  armL?: string;
  armR?: string;
  wave?: number;
  k?: number; // hammer strike progress 0..1
  aimSlope?: number;
  roll?: number; // fall roll deg
  pose?: number; // push / interaction intensity 0..1
  interactionProgress?: number; // 0..1 within interaction window
  interactionKind?: 'pickup' | 'push_cart' | 'open_door' | 'sit_on' | 'talk_to' | 'interact';
  hasCarriedObject?: boolean;
  seatHeight?: number;
  lookTargetWorld?: Vec3 | null;
  actorWorldPos?: Vec3;
  actorForwardYaw?: number;
}

/**
 * Generates an articulated 3D SkeletonPose from high-level frame actor state & interactions.
 * Includes foot-ground IK, shoulder/elbow/wrist articulation, spine anticipation, facial rig, and gaze tracking.
 */
export function solveCharacterPose(input: SolvePoseInput): SkeletonPose {
  const tpl = resolveRigTemplate(input.outfit?.species, input.outfit?.build);
  const pose = createNeutralPose(tpl);
  const f = input.frame ?? 0;
  const seed = input.seed ?? 1;
  const mode = input.mode || 'stand';
  const action = input.action || 'idle';
  const phase = input.phase ?? 0;

  // Facial & gaze baseline
  const face = expressionToFacialParams(input.expression || 'neutral', input.talkMouth);
  pose.mouthOpen = face.mouthOpen;
  pose.mouthSmile = face.mouthSmile;
  pose.browTilt = face.browTilt;
  pose.blink = clamp(input.blink ?? 0, 0, 1);

  const gaze = solveEyeTracking(
    input.actorWorldPos ? [input.actorWorldPos[0], input.actorWorldPos[1] + tpl.pelvisHeight + tpl.torsoLen, input.actorWorldPos[2]] : [0, 1.4, 0],
    input.actorForwardYaw ?? 0,
    input.lookTargetWorld,
    input.look ?? 0
  );
  pose.eyeYaw = gaze.eyeYaw;
  pose.eyePitch = gaze.eyePitch;

  // Idle chest breath
  const breath = Math.sin(f * 0.075 + seed * 1.1);
  pose.chestRot.x = breath * 0.025;
  pose.spineRot.z = ((input.tilt ?? 0) * Math.PI) / 180 * 0.55;
  pose.headRot.x = ((input.headTilt ?? 0) * Math.PI) / 180 * 0.7;
  pose.headRot.y = gaze.headYawDelta;

  const isLocomotion = mode === 'walk' || mode === 'stroll' || mode === 'run' || mode === 'march';

  if (isLocomotion && !tpl.quadruped) {
    const rad = phase * Math.PI * 2;
    const isRun = mode === 'run';
    const isMarch = mode === 'march';
    const swingAmp = isRun ? 0.85 : isMarch ? 0.72 : mode === 'stroll' ? 0.42 : 0.62;
    const armAmp = isRun ? 0.92 : isMarch ? 0.68 : 0.48;
    const strideLen = (isRun ? 0.42 : mode === 'stroll' ? 0.22 : 0.32) * (tpl.thighLen / 0.36);

    // Solve feet with 2-bone IK so feet follow natural ground-contact arc & knee bends forward/back properly
    const legH = tpl.pelvisHeight;
    const footLiftL = Math.max(0, Math.sin(rad)) * (isRun ? 0.22 : 0.12);
    const footLiftR = Math.max(0, Math.sin(rad + Math.PI)) * (isRun ? 0.22 : 0.12);
    const footZL = Math.cos(rad) * strideLen * (swingAmp / 0.62);
    const footZR = Math.cos(rad + Math.PI) * strideLen * (swingAmp / 0.62);

    const ikL = solveTwoBoneIK(
      [tpl.hipHalfWidth, legH, 0],
      [tpl.hipHalfWidth, Math.max(0.02, footLiftL), footZL],
      tpl.thighLen,
      tpl.shinLen,
      'leg'
    );
    const ikR = solveTwoBoneIK(
      [-tpl.hipHalfWidth, legH, 0],
      [-tpl.hipHalfWidth, Math.max(0.02, footLiftR), footZR],
      tpl.thighLen,
      tpl.shinLen,
      'leg'
    );

    const bounce = Math.abs(Math.sin(rad)) * (isRun ? 0.065 : 0.032);
    const swayX = Math.cos(rad) * (isRun ? 0.035 : 0.024);
    pose.pelvisPos = [swayX, tpl.pelvisHeight + (isRun ? -0.04 : -0.015) + bounce, 0];
    pose.pelvisRot.y = -Math.cos(rad) * 0.1;
    pose.spineRot.x = isRun ? 0.24 : 0.06; // athletic forward lean when running
    pose.spineRot.y = Math.cos(rad) * 0.12; // counter-twist shoulders vs hips
    pose.squashY = isRun ? 1 + Math.sin(rad * 2) * 0.04 : 1 + Math.sin(rad * 2) * 0.018;

    pose.legL = { hip: { x: ikL.hipPitch, y: 0, z: 0.02 }, kneeX: ikL.kneeBend, ankleX: -ikL.hipPitch * 0.45 - ikL.kneeBend * 0.35 };
    pose.legR = { hip: { x: ikR.hipPitch, y: 0, z: -0.02 }, kneeX: ikR.kneeBend, ankleX: -ikR.hipPitch * 0.45 - ikR.kneeBend * 0.35 };
    pose.footPlantL = footLiftL < 0.025 ? 1 : 0;
    pose.footPlantR = footLiftR < 0.025 ? 1 : 0;

    // Counter-swing arms naturally
    pose.armL = {
      shoulder: { x: Math.cos(rad) * armAmp, y: 0, z: 0.14 },
      elbowX: isRun ? -1.25 : -0.35 - Math.max(0, -Math.cos(rad)) * 0.28,
      wrist: { x: 0, y: 0, z: 0 },
    };
    pose.armR = {
      shoulder: { x: -Math.cos(rad) * armAmp, y: 0, z: -0.14 },
      elbowX: isRun ? -1.25 : -0.35 - Math.max(0, Math.cos(rad)) * 0.28,
      wrist: { x: 0, y: 0, z: 0 },
    };
  } else if (isLocomotion && tpl.quadruped) {
    const rad = phase * Math.PI * 2;
    const step = 0.55;
    pose.pelvisPos = [0, tpl.pelvisHeight + Math.abs(Math.sin(rad)) * 0.035, 0];
    pose.pelvisRot.z = Math.sin(rad) * 0.06;
    pose.legL.hip.x = Math.sin(rad) * step;
    pose.legR.hip.x = -Math.sin(rad) * step;
    pose.legL.kneeX = Math.max(0.08, Math.cos(rad) * 0.45);
    pose.legR.kneeX = Math.max(0.08, -Math.cos(rad) * 0.45);
    pose.armL.shoulder.x = -Math.sin(rad) * step;
    pose.armR.shoulder.x = Math.sin(rad) * step;
    pose.armL.elbowX = -Math.max(0.08, -Math.cos(rad) * 0.45);
    pose.armR.elbowX = -Math.max(0.08, Math.cos(rad) * 0.45);
  } else if (mode === 'sit' || action === 'sit_on') {
    const targetSeat = input.seatHeight ?? 0.46;
    pose.pelvisPos = [0, Math.max(0.28, targetSeat), -0.04];
    pose.spineRot.x = 0.06;
    pose.legL = { hip: { x: -1.42, y: 0.08, z: 0.06 }, kneeX: 1.48, ankleX: -0.06 };
    pose.legR = { hip: { x: -1.42, y: -0.08, z: -0.06 }, kneeX: 1.48, ankleX: -0.06 };
    pose.armL = { shoulder: { x: -0.45, y: 0, z: 0.16 }, elbowX: -0.65, wrist: { x: 0, y: 0, z: 0 } };
    pose.armR = { shoulder: { x: -0.45, y: 0, z: -0.16 }, elbowX: -0.65, wrist: { x: 0, y: 0, z: 0 } };
    pose.footPlantL = 0.8;
    pose.footPlantR = 0.8;
  } else if (mode === 'fall' || action === 'fall') {
    const fallT = clamp(Math.abs(input.roll ?? 35) / 40, 0, 1);
    pose.pelvisPos = [0, lerp(tpl.pelvisHeight, 0.22, fallT), -0.2 * fallT];
    pose.pelvisRot.x = -1.25 * fallT;
    pose.armL.shoulder = { x: -1.6 * fallT, y: 0, z: 0.85 * fallT };
    pose.armR.shoulder = { x: -1.4 * fallT, y: 0, z: -0.85 * fallT };
    pose.legL.hip.x = -0.35 * fallT;
    pose.legR.hip.x = -0.15 * fallT;
    pose.legL.kneeX = 0.45 * fallT;
    pose.footPlantL = 0;
    pose.footPlantR = 0;
  } else if (mode === 'hammer' || action === 'work') {
    const k = clamp(input.k ?? 0.5, 0, 1);
    const swing = lerp(-1.85, 0.45, smoothstep(k));
    pose.pelvisPos = [0, tpl.pelvisHeight - 0.04, 0];
    pose.spineRot.x = lerp(-0.14, 0.28, k);
    pose.legL = { hip: { x: -0.3, y: 0, z: 0.06 }, kneeX: 0.42, ankleX: -0.12 };
    pose.legR = { hip: { x: 0.22, y: 0, z: -0.06 }, kneeX: 0.28, ankleX: -0.1 };
    pose.armR = { shoulder: { x: swing, y: 0, z: -0.18 }, elbowX: -0.45, wrist: { x: k * 0.35, y: 0, z: 0 } };
    pose.armL = { shoulder: { x: swing * 0.82, y: 0.25, z: 0.22 }, elbowX: -0.58, wrist: { x: 0, y: 0, z: 0 } };
    pose.handReachR = 0.8;
  } else if (mode === 'push' || action === 'push_cart') {
    const strideRad = phase * Math.PI * 2;
    const ikL = solveTwoBoneIK(
      [tpl.shoulderHalfWidth, tpl.pelvisHeight + tpl.torsoLen * 0.85, 0],
      [tpl.shoulderHalfWidth * 0.8, tpl.pelvisHeight + 0.14, 0.48],
      tpl.upperArmLen,
      tpl.forearmLen,
      'arm'
    );
    const ikR = solveTwoBoneIK(
      [-tpl.shoulderHalfWidth, tpl.pelvisHeight + tpl.torsoLen * 0.85, 0],
      [-tpl.shoulderHalfWidth * 0.8, tpl.pelvisHeight + 0.14, 0.48],
      tpl.upperArmLen,
      tpl.forearmLen,
      'arm'
    );
    pose.spineRot.x = 0.28 + Math.sin(strideRad) * 0.03;
    pose.pelvisPos = [0, tpl.pelvisHeight - 0.05, 0];
    pose.armL = { shoulder: { x: ikL.hipPitch, y: 0, z: ikL.hipRoll }, elbowX: ikL.kneeBend, wrist: { x: -0.25, y: 0, z: 0 } };
    pose.armR = { shoulder: { x: ikR.hipPitch, y: 0, z: ikR.hipRoll }, elbowX: ikR.kneeBend, wrist: { x: -0.25, y: 0, z: 0 } };
    pose.legL = { hip: { x: Math.sin(strideRad) * 0.45 - 0.18, y: 0, z: 0.04 }, kneeX: 0.38, ankleX: -0.18 };
    pose.legR = { hip: { x: -Math.sin(strideRad) * 0.45 - 0.18, y: 0, z: -0.04 }, kneeX: 0.38, ankleX: -0.18 };
    pose.handReachL = 1;
    pose.handReachR = 1;
  }

  // Hand-object interaction IK overlays
  if (action === 'pickup' || input.interactionKind === 'pickup') {
    const p = clamp(input.interactionProgress ?? 0.5, 0, 1);
    const reachBell = Math.sin(p * Math.PI);
    const carryPose = input.hasCarriedObject ? smoothstep((p - 0.48) / 0.3) : 0;
    const bendY = lerp(tpl.pelvisHeight + 0.12, 0.28, reachBell);
    const reachZ = lerp(0.28, 0.48, reachBell);
    const shoulderRoot: Vec3 = [-tpl.shoulderHalfWidth, tpl.pelvisHeight + tpl.torsoLen * 0.82, 0];
    const ikReach = solveTwoBoneIK(shoulderRoot, [-tpl.shoulderHalfWidth * 0.4, bendY, reachZ], tpl.upperArmLen, tpl.forearmLen, 'arm');
    pose.spineRot.x = Math.max(pose.spineRot.x, reachBell * 0.42);
    pose.pelvisPos[1] -= reachBell * 0.1;
    pose.armR = {
      shoulder: { x: lerp(pose.armR.shoulder.x, carryPose > 0.35 ? -0.75 : ikReach.hipPitch, Math.max(reachBell, carryPose)), y: 0, z: -0.12 },
      elbowX: lerp(pose.armR.elbowX, carryPose > 0.35 ? -1.1 : ikReach.kneeBend, Math.max(reachBell, carryPose)),
      wrist: { x: 0.1, y: 0, z: 0 },
    };
    pose.handReachR = Math.max(reachBell, carryPose);
  } else if (action === 'open_door' || input.interactionKind === 'open_door') {
    const p = clamp(input.interactionProgress ?? 0.5, 0, 1);
    const reach = Math.sin(clamp(p / 0.85, 0, 1) * Math.PI);
    const ikDoor = solveTwoBoneIK(
      [-tpl.shoulderHalfWidth, tpl.pelvisHeight + tpl.torsoLen * 0.85, 0],
      [-tpl.shoulderHalfWidth * 0.35, tpl.pelvisHeight + 0.22, 0.46],
      tpl.upperArmLen,
      tpl.forearmLen,
      'arm'
    );
    pose.armR = {
      shoulder: { x: lerp(pose.armR.shoulder.x, ikDoor.hipPitch, reach), y: 0.15 * reach, z: -0.1 },
      elbowX: lerp(pose.armR.elbowX, ikDoor.kneeBend, reach),
      wrist: { x: 0, y: 0, z: 0 },
    };
    pose.handReachR = reach;
  } else if (input.hasCarriedObject) {
    // Carrying object cleanly at hip/chest level while standing or walking
    pose.armR = {
      shoulder: { x: -0.72, y: 0.1, z: -0.14 },
      elbowX: -1.15,
      wrist: { x: 0.12, y: 0, z: 0 },
    };
    pose.handReachR = 0.85;
  }

  // Expressive arm poses & gun/action overlays
  if (action === 'shoot' || action === 'aim') {
    const slope = clamp(input.aimSlope ?? 0, -0.45, 0.55);
    pose.spineRot.y = -0.35;
    pose.armR = { shoulder: { x: -Math.PI * 0.48 + slope, y: 0.18, z: -0.05 }, elbowX: -0.22, wrist: { x: 0, y: 0, z: 0 } };
    pose.armL = { shoulder: { x: -Math.PI * 0.44 + slope, y: -0.38, z: 0.2 }, elbowX: -0.65, wrist: { x: 0, y: 0, z: 0 } };
    pose.handReachR = 1;
  } else if (action === 'sign') {
    const scribble = Math.sin(f * 0.42 + seed) * 0.08;
    pose.spineRot.x = 0.22;
    pose.headRot.x = 0.26;
    pose.armR = { shoulder: { x: -0.82, y: 0.15 + scribble, z: -0.12 }, elbowX: -0.78, wrist: { x: scribble * 1.4, y: scribble, z: 0 } };
    pose.armL = { shoulder: { x: -0.62, y: -0.18, z: 0.16 }, elbowX: -0.85, wrist: { x: 0, y: 0, z: 0 } };
  } else if (action === 'wave' || input.wave !== undefined) {
    const w = input.wave ?? Math.sin(f * 0.36 + seed);
    pose.armR = { shoulder: { x: -2.25, y: 0, z: -0.42 - w * 0.35 }, elbowX: -0.55 + w * 0.25, wrist: { x: 0, y: 0, z: w * 0.3 } };
  } else {
    const applyArmPose = (arm: SkeletonPose['armL'], armId: string | undefined, side: 'L' | 'R') => {
      if (!armId || armId === 'hang') return;
      const sign = side === 'L' ? 1 : -1;
      if (armId === 'hip') {
        arm.shoulder = { x: 0.12, y: 0, z: sign * 0.46 };
        arm.elbowX = -1.25;
      } else if (armId === 'belly') {
        arm.shoulder = { x: -0.32, y: sign * -0.35, z: sign * 0.15 };
        arm.elbowX = -1.1;
      } else if (armId === 'point') {
        arm.shoulder = { x: -1.42, y: 0, z: sign * 0.08 };
        arm.elbowX = -0.12;
      } else if (armId === 'up') {
        arm.shoulder = { x: -2.65, y: 0, z: sign * 0.24 };
        arm.elbowX = -0.25;
      } else if (armId === 'temple' || armId === 'chin') {
        arm.shoulder = { x: -1.18, y: sign * -0.25, z: sign * 0.25 };
        arm.elbowX = -1.85;
      } else if (armId === 'shoulder') {
        arm.shoulder = { x: -0.88, y: 0, z: sign * 0.12 };
        arm.elbowX = -1.65;
      }
    };
    if (!isLocomotion && action !== 'pickup' && action !== 'open_door') {
      applyArmPose(pose.armL, input.armL, 'L');
      if (!input.hasCarriedObject) applyArmPose(pose.armR, input.armR, 'R');
    }
  }

  return pose;
}
