import type {
  CameraShotType,
  DialogueSegment,
  EnvironmentBiome,
  ShotSpec,
} from '../shared/types';
import { CAMERA_SHOT_PRESETS } from './master';
import { getBiomeStaticObstacles, extractSceneObjectObstacles } from './worldModules';
import { groundAt } from './terrain';

export type Vec3 = [number, number, number];

export interface ProjectedNdcPoint {
  x: number; // -1 (left) .. +1 (right)
  y: number; // -1 (bottom) .. +1 (top)
  depth: number; // distance along camera forward axis (>0 in front of camera)
  inFrame: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Deterministic camera perspective projection matching Three.js PerspectiveCamera (Y-up).
 */
export function projectPointToNdc(
  worldPoint: Vec3,
  camPos: Vec3,
  camLook: Vec3,
  fovDeg = 40,
  aspect = 9 / 16,
  rollDeg = 0
): ProjectedNdcPoint {
  const fx = camLook[0] - camPos[0];
  const fy = camLook[1] - camPos[1];
  const fz = camLook[2] - camPos[2];
  const fLen = Math.hypot(fx, fy, fz) || 1;
  const F: Vec3 = [fx / fLen, fy / fLen, fz / fLen];

  // Camera right = normalize(F x Up)
  let rx = F[1] * 0 - F[2] * 1;
  let ry = F[2] * 0 - F[0] * 0;
  let rz = F[0] * 1 - F[1] * 0;
  const rLen = Math.hypot(rx, ry, rz);
  const R: Vec3 = rLen > 1e-4 ? [rx / rLen, ry / rLen, rz / rLen] : [1, 0, 0];

  // Camera up = R x F
  const U: Vec3 = [
    R[1] * F[2] - R[2] * F[1],
    R[2] * F[0] - R[0] * F[2],
    R[0] * F[1] - R[1] * F[0],
  ];

  const vx = worldPoint[0] - camPos[0];
  const vy = worldPoint[1] - camPos[1];
  const vz = worldPoint[2] - camPos[2];

  const depth = vx * F[0] + vy * F[1] + vz * F[2];
  let cx = vx * R[0] + vy * R[1] + vz * R[2];
  let cy = vx * U[0] + vy * U[1] + vz * U[2];

  if (Math.abs(rollDeg) > 0.01) {
    const rad = (-rollDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const nx = cx * c - cy * s;
    const ny = cx * s + cy * c;
    cx = nx;
    cy = ny;
  }

  if (depth <= 0.15) {
    return { x: cx >= 0 ? 2 : -2, y: cy >= 0 ? 2 : -2, depth, inFrame: false };
  }

  const tanHalfY = Math.tan((Math.max(15, fovDeg) * Math.PI) / 360);
  const tanHalfX = tanHalfY * Math.max(0.25, aspect);
  const ndcX = cx / (depth * tanHalfX);
  const ndcY = cy / (depth * tanHalfY);

  return {
    x: ndcX,
    y: ndcY,
    depth,
    inFrame: Math.abs(ndcX) <= 1.0 && Math.abs(ndcY) <= 1.0 && depth > 0.3,
  };
}

/**
 * Infers narrative shot type when not explicitly authored on ShotSpec.
 */
export function resolveStoryShotType(
  shot: ShotSpec,
  dialogue?: DialogueSegment[],
  fps = 30
): CameraShotType {
  if (shot.shotType) return shot.shotType;

  const angle = (shot.cameraAngle || '').toLowerCase();
  if (angle.includes('establish') || angle.includes('aerial')) {
    return 'establishing';
  }
  if (angle.includes('wide')) return 'wide';
  if (angle.includes('extreme close')) return 'extreme_closeup';
  if (angle.includes('low angle') || angle.includes('low-angle')) return 'low_angle';
  if (angle.includes('high angle') || angle.includes('high-angle') || angle.includes('overhead')) return 'high_angle';
  if (angle.includes('over-the-shoulder') || angle.includes('ots')) return 'ots';
  if (angle.includes('reaction')) return 'reaction';
  if (angle.includes('close')) return 'closeup';

  const midF = (shot.startFrame + shot.endFrame) * 0.5;
  const midSec = midF / Math.max(1, fps);
  const hasDialogueNow =
    Boolean(shot.speakerId && shot.dialogue) ||
    Boolean((dialogue || []).find((d) => midSec >= d.startSec && midSec <= d.endSec));

  const hasMoving = (shot.actors || []).some(
    (a) => a.moveToX !== undefined || a.moveToZ !== undefined || a.mode === 'walk' || a.mode === 'run'
  );
  if (hasMoving || shot.cameraMovement === 'tracking' || shot.cameraMovement === 'track_side') {
    return 'tracking';
  }

  const hasReaction = (shot.actors || []).some(
    (a) => a.action === 'shock' || a.action === 'react' || a.action === 'laugh'
  );
  if (hasReaction && !hasDialogueNow) return 'reaction';

  if (hasDialogueNow && (shot.actors || []).length >= 2) {
    return 'ots';
  }
  if ((shot.actors || []).length >= 2) {
    return 'two_shot';
  }
  if (shot.isTwist || shot.emotion === 'shock' || shot.emotion === 'tension') {
    return 'closeup';
  }
  if (shot.index === 0) return 'establishing';
  return 'medium';
}

export interface DirectedCameraPlanResult {
  shotType: CameraShotType;
  focusSubjectId?: string;
  camStartPos: Vec3;
  camStartLook: Vec3;
  camEndPos: Vec3;
  camEndLook: Vec3;
  fovStart: number;
  fovEnd: number;
}

/**
 * Story-aware camera director: frames active speaker, reaction listener, important story objects,
 * prevents cut-off heads and wall/obstacle intersections, and supports OTS/establishing/closeup/tracking.
 */
export function computeDirectedCameraForShot(params: {
  shot: ShotSpec;
  defaultBiome: EnvironmentBiome;
  dialogue?: DialogueSegment[];
  fps?: number;
  aspect?: number;
}): DirectedCameraPlanResult {
  const { shot, defaultBiome, dialogue, fps = 30, aspect = 9 / 16 } = params;
  const biome = shot.environment || defaultBiome;
  const terrP = shot.terrainProgress ?? 0;
  const shotType = resolveStoryShotType(shot, dialogue, fps);
  const preset = CAMERA_SHOT_PRESETS[shotType];
  const actors = shot.actors || [];

  // Identify primary focal subject: explicit speaker -> dialogue speaker -> reaction actor -> main actor[0]
  const midSec = ((shot.startFrame + shot.endFrame) * 0.5) / Math.max(1, fps);
  const activeDlg = (dialogue || []).find((d) => midSec >= d.startSec && midSec <= d.endSec);
  const speakerId = shot.speakerId || activeDlg?.speakerId;

  const primaryIdx = Math.max(
    0,
    actors.findIndex((a) =>
      speakerId
        ? a.characterId === speakerId
        : shotType === 'reaction'
        ? a.action === 'react' || a.action === 'shock' || a.action === 'laugh'
        : true
    )
  );
  const primary = actors[primaryIdx] || actors[0];
  const secondary = actors.find((_, i) => i !== primaryIdx);

  // Include important story object if designated
  const importantObj = shot.importantObjectId
    ? (shot.sceneObjects || []).find((o, i) => (o.id || `${o.kind}_${i}`) === shot.importantObjectId)
    : undefined;

  const baseAnchorX = primary ? primary.x : shot.camStartLook[0];
  const baseAnchorZ = primary ? primary.z : shot.camStartLook[2];
  const baseEndX = primary ? primary.moveToX ?? primary.x : shot.camEndLook[0];
  const baseEndZ = primary ? primary.moveToZ ?? primary.z : shot.camEndLook[2];
  const gyStart = groundAt(baseAnchorX, baseAnchorZ, terrP, biome);
  const gyEnd = groundAt(baseEndX, baseEndZ, terrP, biome);

  let lookStart: Vec3 = [
    baseAnchorX,
    gyStart + (shotType === 'extreme_closeup' ? 1.44 : shotType === 'closeup' ? 1.38 : 1.12),
    baseAnchorZ,
  ];
  let lookEnd: Vec3 = [
    baseEndX,
    gyEnd + (shotType === 'extreme_closeup' ? 1.44 : shotType === 'closeup' ? 1.38 : 1.12),
    baseEndZ,
  ];

  if ((shotType === 'two_shot' || shotType === 'establishing' || shotType === 'wide') && secondary && primary) {
    lookStart = [
      (primary.x + secondary.x) * 0.5,
      gyStart + (shotType === 'establishing' || shotType === 'wide' ? 1.25 : 1.15),
      (primary.z + secondary.z) * 0.5,
    ];
    lookEnd = [
      ((primary.moveToX ?? primary.x) + (secondary.moveToX ?? secondary.x)) * 0.5,
      gyEnd + (shotType === 'establishing' || shotType === 'wide' ? 1.25 : 1.15),
      ((primary.moveToZ ?? primary.z) + (secondary.moveToZ ?? secondary.z)) * 0.5,
    ];
  } else if (importantObj && primary) {
    lookStart = [
      primary.x * 0.65 + importantObj.x * 0.35,
      gyStart + 1.05,
      primary.z * 0.65 + importantObj.z * 0.35,
    ];
    lookEnd = [
      (primary.moveToX ?? primary.x) * 0.6 + importantObj.x * 0.4,
      gyEnd + 1.05,
      (primary.moveToZ ?? primary.z) * 0.6 + importantObj.z * 0.4,
    ];
  }

  // Camera placement azimuth relative to primary/secondary pair
  let az = 0.28;
  if (shotType === 'ots' && primary && secondary) {
    // Behind secondary shoulder looking cleanly toward primary face
    const vx = secondary.x - primary.x;
    const vz = secondary.z - primary.z;
    const distPair = Math.hypot(vx, vz) || 1;
    const ux = vx / distPair;
    const uz = vz / distPair;
    // Slight lateral offset so foreground shoulder frames screen edge without occluding speaker
    const latX = -uz * 0.72;
    const latZ = ux * 0.72;
    const camDist = Math.max(3.6, distPair + 2.4);
    const startPos: Vec3 = [lookStart[0] + ux * camDist + latX, gyStart + 1.55, lookStart[2] + uz * camDist + latZ];
    const endPos: Vec3 = [lookEnd[0] + ux * (camDist * 0.92) + latX, gyEnd + 1.5, lookEnd[2] + uz * (camDist * 0.92) + latZ];
    return resolveSafeObstructionFreeCamera({
      shotType,
      focusSubjectId: primary?.characterId,
      camStartPos: startPos,
      camStartLook: lookStart,
      camEndPos: endPos,
      camEndLook: lookEnd,
      fovStart: preset.fov,
      fovEnd: Math.max(28, preset.fov - 2),
      biome,
      terrP,
      sceneObjects: shot.sceneObjects,
      aspect,
    });
  } else if (shotType === 'tracking' && primary) {
    az = 1.05; // 3/4 side tracking
  } else if (shotType === 'establishing' || shotType === 'wide') {
    az = 0.45;
  } else if (shotType === 'low_angle') {
    az = 0.22;
  }

  const sep =
    secondary && primary
      ? Math.hypot(primary.x - secondary.x, primary.z - secondary.z)
      : 0;
  const baseDist =
    (shotType === 'establishing' || shotType === 'wide'
      ? 10.5
      : shotType === 'extreme_closeup'
      ? 2.4
      : shotType === 'closeup' || shotType === 'reaction'
      ? 3.2
      : 5.2) *
      (preset.distanceMult * 0.85) +
    sep * (shotType === 'two_shot' || shotType === 'establishing' || shotType === 'wide' ? 0.85 : 0);

  const mv = shot.cameraMovement;
  const isOpeningHook = shot.index === 0 || shot.startFrame < 60;
  const distEnd =
    mv === 'pull_back' || mv === 'pull_out'
      ? baseDist * 1.24
      : mv === 'push_in' || mv === 'dolly' || mv === 'dolly_smooth' || shotType === 'closeup' || shotType === 'extreme_closeup' || isOpeningHook
      ? Math.max(2.3, baseDist * 0.86)
      : baseDist;

  const camStartPos: Vec3 = [
    lookStart[0] + Math.sin(az) * baseDist,
    lookStart[1] + preset.heightOffset,
    lookStart[2] + Math.cos(az) * baseDist,
  ];
  const endAz =
    mv === 'pan_orbit' || mv === 'pan' || mv === 'pan_smooth'
      ? az + 0.28
      : isOpeningHook && mv === 'static'
      ? az + 0.14
      : az;
  const endYDelta = mv === 'crane_up' || mv === 'tilt' ? 1.4 : mv === 'crane_down' ? -0.9 : 0;
  const camEndPos: Vec3 = [
    lookEnd[0] + Math.sin(endAz) * distEnd,
    lookEnd[1] + preset.heightOffset + endYDelta,
    lookEnd[2] + Math.cos(endAz) * distEnd,
  ];

  return resolveSafeObstructionFreeCamera({
    shotType,
    focusSubjectId: primary?.characterId,
    camStartPos,
    camStartLook: lookStart,
    camEndPos,
    camEndLook: lookEnd,
    fovStart: preset.fov,
    fovEnd: mv === 'push_in' || isOpeningHook ? Math.max(26, preset.fov - 3) : preset.fov,
    biome,
    terrP,
    sceneObjects: shot.sceneObjects,
    aspect,
  });
}

function resolveSafeObstructionFreeCamera(params: {
  shotType: CameraShotType;
  focusSubjectId?: string;
  camStartPos: Vec3;
  camStartLook: Vec3;
  camEndPos: Vec3;
  camEndLook: Vec3;
  fovStart: number;
  fovEnd: number;
  biome: EnvironmentBiome;
  terrP: number;
  sceneObjects?: ShotSpec['sceneObjects'];
  aspect: number;
}): DirectedCameraPlanResult {
  const obstacles = [
    ...getBiomeStaticObstacles(params.biome),
    ...extractSceneObjectObstacles(params.sceneObjects || []),
  ];

  const fixPos = (pos: Vec3, look: Vec3, fov: number): Vec3 => {
    let [cx, cy, cz] = pos;
    // Push outside any obstacle sphere/wall along ray toward look or lifted up
    for (const ob of obstacles) {
      const dx = cx - ob.x;
      const dz = cz - ob.z;
      const d = Math.hypot(dx, dz);
      const minClear = ob.radius + 0.9;
      if (d < minClear && cy < ob.height + 0.6) {
        if (ob.kind === 'biome_wall') {
          cz = Math.max(cz, ob.z + ob.halfD + 1.2);
        } else {
          cy = Math.max(cy, ob.height + 0.8);
        }
      }
    }
    // Check head headroom at anchor (assume actor ~1.72m tall at ground below look)
    const gy = groundAt(look[0], look[2], params.terrP, params.biome);
    const headTop: Vec3 = [look[0], gy + 1.78, look[2]];
    let proj = projectPointToNdc(headTop, [cx, cy, cz], look, fov, params.aspect, 0);
    // If head clips near or above top viewport edge (> 0.88), step back smoothly
    let safety = 0;
    while (proj.y > 0.86 && safety < 5) {
      const vx = cx - look[0];
      const vy = cy - look[1];
      const vz = cz - look[2];
      cx = look[0] + vx * 1.16;
      cy = look[1] + vy * 1.1;
      cz = look[2] + vz * 1.16;
      proj = projectPointToNdc(headTop, [cx, cy, cz], look, fov, params.aspect, 0);
      safety++;
    }
    const camG = groundAt(cx, cz, params.terrP, params.biome);
    cy = Math.max(cy, camG + 0.8);
    return [Number(cx.toFixed(2)), Number(cy.toFixed(2)), Number(cz.toFixed(2))];
  };

  return {
    shotType: params.shotType,
    focusSubjectId: params.focusSubjectId,
    camStartPos: fixPos(params.camStartPos, params.camStartLook, params.fovStart),
    camStartLook: params.camStartLook.map((v) => Number(v.toFixed(2))) as Vec3,
    camEndPos: fixPos(params.camEndPos, params.camEndLook, params.fovEnd),
    camEndLook: params.camEndLook.map((v) => Number(v.toFixed(2))) as Vec3,
    fovStart: clamp(params.fovStart, 26, 56),
    fovEnd: clamp(params.fovEnd, 26, 56),
  };
}
