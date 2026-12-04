import type {
  CameraShotType,
  CharacterDef,
  DialogueSegment,
  EnvironmentBiome,
  SceneObjectPlacement,
  ShotActorPlacement,
  ShotSpec,
} from '../shared/types';
import { CAMERA_SHOT_PRESETS } from './master';
import { groundAt } from './terrain';
import { extractSceneObjectObstacles, getBiomeStaticObstacles } from './worldModules';

export type Vec3 = [number, number, number];

export interface ProjectedNdcPoint {
  x: number; // -1 (left) .. +1 (right)
  y: number; // -1 (bottom) .. +1 (top)
  depth: number; // distance along camera forward axis (>0 in front of camera)
  inFrame: boolean;
}

export interface ActorScreenBox {
  id: string;
  x0: number; // normalized screen 0 (left) .. 1 (right)
  y0: number; // normalized screen 0 (top) .. 1 (bottom)
  x1: number;
  y1: number;
  heightFraction: number;
  centerScreenY: number;
  ndcX: number;
  headNdcY: number;
  depth: number;
  inFrame: boolean;
  isPrimary: boolean;
  isFocal: boolean;
}

export interface HorizonAndWallMetrics {
  horizonNdcY: number;
  horizonScreenY: number;
  wallCoverageFraction: number;
  maxColumnWallCoverage: number;
}

const LOW_SPECIES = new Set(['pig', 'frog', 'duck', 'cat', 'rabbit']);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function getActorWorldHeight(
  species?: string,
  mode?: string,
  build?: string,
  scale = 1
): number {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (species && LOW_SPECIES.has(species)) return 0.85 * s;
  if (mode === 'sit') return 1.48 * s;
  if (build === 'kid') return 1.35 * s;
  return 1.75 * s;
}

export function getShotFramingBounds(shotType: CameraShotType): {
  minHeight: number;
  targetHeight: number;
  maxHeight: number;
  requireMiddleThird: boolean;
  isCloseupClass: boolean;
  isWideClass: boolean;
} {
  if (shotType === 'closeup' || shotType === 'extreme_closeup' || shotType === 'reaction') {
    const isExt = shotType === 'extreme_closeup';
    return {
      minHeight: 0.55,
      targetHeight: isExt ? 0.72 : 0.64,
      maxHeight: 0.88,
      requireMiddleThird: false,
      isCloseupClass: true,
      isWideClass: false,
    };
  }
  if (shotType === 'wide' || shotType === 'establishing') {
    return {
      minHeight: 0.15,
      targetHeight: 0.22,
      maxHeight: 0.30,
      requireMiddleThird: true,
      isCloseupClass: false,
      isWideClass: true,
    };
  }
  if (shotType === 'high_angle') {
    return {
      minHeight: 0.15,
      targetHeight: 0.26,
      maxHeight: 0.55,
      requireMiddleThird: false,
      isCloseupClass: false,
      isWideClass: false,
    };
  }
  // medium, two_shot, ots, tracking, low_angle
  return {
    minHeight: 0.35,
    targetHeight: shotType === 'two_shot' || shotType === 'ots' ? 0.43 : 0.47,
    maxHeight: 0.68,
    requireMiddleThird: false,
    isCloseupClass: false,
    isWideClass: false,
  };
}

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
  const rx = -F[2];
  const ry = 0;
  const rz = F[0];
  const rLen = Math.hypot(rx, ry, rz);
  const R: Vec3 = rLen > 1e-4 ? [rx / rLen, 0, rz / rLen] : [1, 0, 0];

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

export function projectActorScreenBox(params: {
  id: string;
  x: number;
  groundY: number;
  z: number;
  height: number;
  camPos: Vec3;
  camLook: Vec3;
  fovDeg?: number;
  aspect?: number;
  rollDeg?: number;
  isPrimary?: boolean;
  isFocal?: boolean;
}): ActorScreenBox {
  const {
    id,
    x,
    groundY,
    z,
    height,
    camPos,
    camLook,
    fovDeg = 40,
    aspect = 9 / 16,
    rollDeg = 0,
    isPrimary = true,
    isFocal = true,
  } = params;

  const fx = camLook[0] - camPos[0];
  const fz = camLook[2] - camPos[2];
  const fl = Math.hypot(fx, fz) || 1;
  const rightX = -fz / fl;
  const rightZ = fx / fl;
  const halfW = clamp(height * 0.24, 0.22, 0.42);

  const feetProj = projectPointToNdc([x, groundY, z], camPos, camLook, fovDeg, aspect, rollDeg);
  const headProj = projectPointToNdc([x, groundY + height, z], camPos, camLook, fovDeg, aspect, rollDeg);
  const centerProj = projectPointToNdc([x, groundY + height * 0.5, z], camPos, camLook, fovDeg, aspect, rollDeg);
  const leftProj = projectPointToNdc(
    [x - rightX * halfW, groundY + height * 0.55, z - rightZ * halfW],
    camPos,
    camLook,
    fovDeg,
    aspect,
    rollDeg
  );
  const rightProj = projectPointToNdc(
    [x + rightX * halfW, groundY + height * 0.55, z + rightZ * halfW],
    camPos,
    camLook,
    fovDeg,
    aspect,
    rollDeg
  );

  const inFront = centerProj.depth > 0.25 && (headProj.depth > 0.2 || feetProj.depth > 0.2);
  if (!inFront) {
    return {
      id,
      x0: -1,
      y0: -1,
      x1: -1,
      y1: -1,
      heightFraction: 0,
      centerScreenY: 0.5,
      ndcX: centerProj.x,
      headNdcY: headProj.y,
      depth: centerProj.depth,
      inFrame: false,
      isPrimary,
      isFocal,
    };
  }

  const rawTop = headProj.depth > 0.2 ? (1 - headProj.y) * 0.5 : 0;
  const rawBot = feetProj.depth > 0.2 ? (1 - feetProj.y) * 0.5 : 1;
  const y0 = Math.min(rawTop, rawBot);
  const y1 = Math.max(rawTop, rawBot);
  const visTop = clamp(y0, 0, 1);
  const visBot = clamp(y1, 0, 1);
  const heightFraction = Math.max(0, visBot - visTop);

  const sxL = (leftProj.x + 1) * 0.5;
  const sxR = (rightProj.x + 1) * 0.5;
  const x0 = Math.min(sxL, sxR);
  const x1 = Math.max(sxL, sxR);

  return {
    id,
    x0,
    y0,
    x1,
    y1,
    heightFraction,
    centerScreenY: (y0 + y1) * 0.5,
    ndcX: centerProj.x,
    headNdcY: headProj.y,
    depth: centerProj.depth,
    inFrame: Math.abs(centerProj.x) <= 1.05 && visBot > visTop && heightFraction > 0.005,
    isPrimary,
    isFocal,
  };
}

export function measureShotHorizonAndWall(params: {
  camPos: Vec3;
  camLook: Vec3;
  fovDeg: number;
  aspect: number;
  biome: EnvironmentBiome;
  terrP: number;
  focusGroundY: number;
  sceneObjects?: ReadonlyArray<SceneObjectPlacement>;
}): HorizonAndWallMetrics {
  const { camPos, camLook, fovDeg, aspect, biome, terrP, focusGroundY, sceneObjects } = params;
  const fdx = camLook[0] - camPos[0];
  const fdz = camLook[2] - camPos[2];
  const fLenXZ = Math.hypot(fdx, fdz);
  const dirX = fLenXZ > 1e-4 ? fdx / fLenXZ : 0;
  const dirZ = fLenXZ > 1e-4 ? fdz / fLenXZ : -1;

  let horizonNdcY: number;
  if (fLenXZ <= 1e-4) {
    horizonNdcY = camLook[1] < camPos[1] ? 2.5 : -2.5;
  } else {
    const hProj = projectPointToNdc(
      [camPos[0] + dirX * 5000, camPos[1], camPos[2] + dirZ * 5000],
      camPos,
      camLook,
      fovDeg,
      aspect,
      0
    );
    horizonNdcY = hProj.depth > 1 ? hProj.y : 0;
  }
  const horizonScreenY = (1 - horizonNdcY) * 0.5;

  const rightX = -dirZ;
  const rightZ = dirX;
  const tanHalfY = Math.tan((Math.max(15, fovDeg) * Math.PI) / 360);
  const tanHalfX = tanHalfY * Math.max(0.25, aspect);

  const staticWalls = getBiomeStaticObstacles(biome).filter(
    (ob) => (ob.kind === 'biome_wall' || ob.kind === 'historic_building') && ob.height >= 1.8 && Math.max(ob.halfW, ob.halfD) >= 1.0
  );
  const tallObjects = extractSceneObjectObstacles(sceneObjects || []).filter(
    (ob) => ob.kind !== 'eiffel_tower' && ob.height >= 1.8 && Math.max(ob.halfW, ob.halfD) >= 1.0
  );
  const allWalls = [...staticWalls, ...tallObjects];

  const xFracs = [-0.7, -0.45, -0.2, 0, 0.2, 0.45, 0.7];
  const dists = [2, 3.5, 5, 6.5, 8, 9.5, 11, 12.5, 14, 15.5, 17, 18.5, 20, 22, 24, 27, 31, 36, 42, 48, 56, 65, 80];
  let totalCol = 0;
  let maxCol = 0;

  for (const xFrac of xFracs) {
    let colCov = 0;
    for (const d of dists) {
      const wx = camPos[0] + dirX * d + rightX * (xFrac * d * tanHalfX);
      const wz = camPos[2] + dirZ * d + rightZ * (xFrac * d * tanHalfX);
      const hTerr = groundAt(wx, wz, terrP, biome);
      let topY = -Infinity;

      // Terrain counts as an occluding cliff/wall or large sloped sandy surface when taller than the stage floor
      if (hTerr > focusGroundY + 1.2 && (hTerr - focusGroundY >= 1.5 || (hTerr - focusGroundY) / d >= 0.07)) {
        topY = hTerr;
      }

      for (const ob of allWalls) {
        if (Math.abs(wx - ob.x) <= ob.halfW && Math.abs(wz - ob.z) <= ob.halfD) {
          topY = Math.max(topY, focusGroundY + ob.height);
        }
      }

      if (topY > focusGroundY + 1.2) {
        const pTop = projectPointToNdc([wx, topY, wz], camPos, camLook, fovDeg, aspect, 0);
        if (pTop.depth > 0.25) {
          const pBot = projectPointToNdc([wx, focusGroundY, wz], camPos, camLook, fovDeg, aspect, 0);
          const screenTop = clamp((1 - pTop.y) * 0.5, 0, 1);
          const screenBot = pBot.depth > 0.2 ? clamp((1 - pBot.y) * 0.5, 0, 1) : 1.0;
          const span = Math.max(0, screenBot - screenTop);
          if (span > colCov) colCov = span;
        }
      }
    }
    totalCol += colCov;
    if (colCov > maxCol) maxCol = colCov;
  }

  return {
    horizonNdcY,
    horizonScreenY,
    wallCoverageFraction: totalCol / xFracs.length,
    maxColumnWallCoverage: maxCol,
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
  const actorCount = (shot.actors || []).length;
  const crowdTotal = (shot.crowds || []).reduce((sum, c) => sum + Math.max(0, c.count || 0), 0);
  const hasCloseupWording =
    angle.includes('close') || angle.includes('extreme close') || angle.includes('detail');
  const hasMediumWording =
    /\bmcu\b/.test(angle) || angle.includes('medium') || angle.includes('two-shot') || angle.includes('two shot');
  const hasCloseupOrMediumWording = hasCloseupWording || hasMediumWording;

  // Authored close-up must win whenever there are 2 or fewer principal actors
  if (hasCloseupWording && actorCount <= 2) {
    return angle.includes('extreme close') ? 'extreme_closeup' : 'closeup';
  }

  const isMassWideComposition =
    (crowdTotal >= 20 && !hasCloseupOrMediumWording) ||
    (!hasCloseupOrMediumWording &&
      (shot.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat')) ||
    (!hasCloseupOrMediumWording &&
      shot.visualAnalysis?.cameraFraming === 'wide' &&
      ((shot.visualAnalysis?.minActorCount || 0) >= 5 || (shot.visualAnalysis?.minVehicleCount || 0) > 0));
  if (isMassWideComposition) return 'wide';

  if (/\bmcu\b/.test(angle) || angle.includes('medium')) return 'medium';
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

  if (shot.visualAnalysis?.cameraFraming === 'wide') {
    return 'wide';
  }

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
  actors?: ShotActorPlacement[];
}

function resolvePrimaryActorIndex(
  actors: ReadonlyArray<ShotActorPlacement>,
  shot: ShotSpec,
  shotType: CameraShotType,
  dialogue?: DialogueSegment[],
  fps = 30
): number {
  if (!actors.length) return -1;
  const midSec = ((shot.startFrame + shot.endFrame) * 0.5) / Math.max(1, fps);
  const activeDlg = (dialogue || []).find((d) => midSec >= d.startSec && midSec <= d.endSec);
  const speakerId = shot.speakerId || activeDlg?.speakerId || shot.followActorId;
  if (speakerId) {
    const idx = actors.findIndex(
      (a) => a.characterId === speakerId || a.characterId.startsWith(`${speakerId}_`)
    );
    if (idx >= 0) return idx;
  }
  if (shotType === 'reaction') {
    const idx = actors.findIndex(
      (a) => a.action === 'react' || a.action === 'shock' || a.action === 'laugh'
    );
    if (idx >= 0) return idx;
  }
  return 0;
}

function getBiomeMaxDist(biome: EnvironmentBiome): number {
  if (biome === 'supermarket' || biome === 'lab_workshop') return 14.5;
  if (biome === 'historic_street') return 22;
  return 54;
}

function clampCamToBiomeBounds(pos: Vec3, biome: EnvironmentBiome, terrP: number): Vec3 {
  let [cx, cy, cz] = pos;
  if (biome === 'lab_workshop' || biome === 'supermarket') {
    const maxX = biome === 'supermarket' ? 12.2 : 12.8;
    const maxY = biome === 'supermarket' ? 5.2 : 8.5;
    cx = clamp(cx, -maxX, maxX);
    cz = clamp(cz, -9.8, 19.5);
    cy = clamp(cy, 0.85, maxY);
  } else if (biome === 'historic_street') {
    cx = clamp(cx, -5.8, 5.8);
    cz = clamp(cz, -45, 28);
    cy = clamp(cy, 0.85, 9.0);
  } else {
    cx = clamp(cx, -75, 75);
    cz = clamp(cz, -70, 100);
    cy = clamp(cy, 0.85, 48);
  }
  const camGround = groundAt(cx, cz, terrP, biome);
  cy = Math.max(cy, camGround + 0.35);
  return [cx, cy, cz];
}

function getOpenFloorAnchorForWallEscape(biome: EnvironmentBiome, ax: number, az: number): [number, number] {
  if (biome === 'mountain_village') return [0, Math.max(az, 38)];
  if (biome === 'castle_cliff') return [clamp(ax, -10, 10), Math.max(az, 14)];
  if (biome === 'historic_street') return [clamp(ax, -3.8, 3.8), az];
  if (biome === 'supermarket') return [clamp(ax, -3.5, 3.5), clamp(az, -4, 14)];
  return [ax, az];
}

interface KeyframePose {
  camPos: Vec3;
  camLook: Vec3;
  fov: number;
}

function enforceKeyframeFraming(params: {
  camPos: Vec3;
  camLook: Vec3;
  fov: number;
  primaryPos: [number, number];
  secondaryPos?: [number, number];
  actorHeight: number;
  shotType: CameraShotType;
  biome: EnvironmentBiome;
  terrP: number;
  sceneObjects?: ReadonlyArray<SceneObjectPlacement>;
  aspect: number;
  isAerial: boolean;
}): KeyframePose {
  const {
    primaryPos,
    secondaryPos,
    actorHeight,
    shotType,
    biome,
    terrP,
    sceneObjects,
    aspect,
    isAerial,
  } = params;

  const bounds = getShotFramingBounds(shotType);
  const gy = groundAt(primaryPos[0], primaryPos[1], terrP, biome);
  const roll = 0;

  let camPos: Vec3 = [...params.camPos];
  let camLook: Vec3 = [...params.camLook];
  let fov = clamp(params.fov || 40, 26, 54);

  if (isAerial) {
    // Still enforce wall clearance if aerial path hits terrain
    const gCam = groundAt(camPos[0], camPos[2], terrP, biome);
    camPos[1] = Math.max(camPos[1], gCam + 1.0);
    return {
      camPos: camPos.map((v) => Number(v.toFixed(2))) as Vec3,
      camLook: camLook.map((v) => Number(v.toFixed(2))) as Vec3,
      fov,
    };
  }

  // Anchor look horizontally near focal actor (or pair midpoint if close enough in two_shot/wide)
  let lookX = primaryPos[0];
  let lookZ = primaryPos[1];
  if ((shotType === 'two_shot' || shotType === 'wide' || shotType === 'establishing') && secondaryPos) {
    const pairDist = Math.hypot(primaryPos[0] - secondaryPos[0], primaryPos[1] - secondaryPos[1]);
    if (pairDist <= 4.5) {
      lookX = primaryPos[0] * 0.55 + secondaryPos[0] * 0.45;
      lookZ = primaryPos[1] * 0.55 + secondaryPos[1] * 0.45;
    }
  }

  let dx = camPos[0] - lookX;
  let dz = camPos[2] - lookZ;
  let dXZ = Math.hypot(dx, dz);
  if (dXZ < 0.25) {
    dx = 0.25;
    dz = 1.0;
    dXZ = Math.hypot(dx, dz);
  }
  let az = Math.atan2(dx, dz);

  // Check if the authored pose already satisfies all Task B framing, horizon, and wall bounds
  const authoredBox = projectActorScreenBox({
    id: 'p',
    x: primaryPos[0],
    groundY: gy,
    z: primaryPos[1],
    height: actorHeight,
    camPos,
    camLook,
    fovDeg: fov,
    aspect,
    rollDeg: roll,
  });
  const authoredMetrics = measureShotHorizonAndWall({
    camPos,
    camLook,
    fovDeg: fov,
    aspect,
    biome,
    terrP,
    focusGroundY: gy,
    sceneObjects,
  });
  const authoredCamG = groundAt(camPos[0], camPos[2], terrP, biome);
  const authoredMinClear = Math.min(0.85, Math.max(0.32, actorHeight * 0.44));
  const authoredOk =
    camPos[1] >= authoredCamG + authoredMinClear &&
    authoredBox.inFrame &&
    authoredBox.heightFraction >= bounds.minHeight &&
    authoredBox.heightFraction <= bounds.maxHeight &&
    authoredBox.y0 >= (bounds.isCloseupClass ? 0.025 : 0.04) &&
    (!bounds.requireMiddleThird || (authoredBox.centerScreenY >= 1 / 3 && authoredBox.centerScreenY <= 2 / 3)) &&
    authoredMetrics.horizonScreenY >= 0.5 &&
    authoredMetrics.wallCoverageFraction <= 0.38;

  if (authoredOk) {
    return {
      camPos: clampCamToBiomeBounds(camPos, biome, terrP).map((v) => Number(v.toFixed(2))) as Vec3,
      camLook: camLook.map((v) => Number(v.toFixed(2))) as Vec3,
      fov: Number(fov.toFixed(1)),
    };
  }

  // For two_shot / ots with horizontally separated actors, steer azimuth toward 3/4 front diagonal so both fit 9:16 width while keeping primary >= 35%
  if ((shotType === 'two_shot' || shotType === 'ots') && secondaryPos) {
    const sx = secondaryPos[0] - primaryPos[0];
    const sz = secondaryPos[1] - primaryPos[1];
    const sep = Math.hypot(sx, sz);
    if (sep > 1.4) {
      const pairAz = Math.atan2(sx, sz);
      const candidates = [pairAz + 0.58, pairAz - 0.58, pairAz + Math.PI + 0.58, pairAz + Math.PI - 0.58];
      const curLateral = Math.abs(sx * Math.cos(az) - sz * Math.sin(az));
      let bestDiag = az;
      let bestAlign = -Infinity;
      for (const c of candidates) {
        const candLat = Math.abs(sx * Math.cos(c) - sz * Math.sin(c));
        const dotFront = Math.cos(c - az);
        if (candLat < curLateral * 0.85 && dotFront > 0.15 && dotFront > bestAlign) {
          bestAlign = dotFront;
          bestDiag = c;
        }
      }
      if (bestAlign > -Infinity) {
        az = bestDiag;
      }
    }
  }

  const maxBiomeDist = getBiomeMaxDist(biome);

  const solveAtAzimuthAndDist = (testAz: number, targetDist: number, tryFov: number): KeyframePose => {
    const dist = clamp(targetDist, 1.85, maxBiomeDist);
    // Keep camera eye height near or below actor lookY so horizon always lands in the lower half (screenY >= 0.50)
    const idealLookY = bounds.isCloseupClass
      ? gy + actorHeight * 0.68
      : bounds.isWideClass
      ? gy + actorHeight * 0.52
      : gy + actorHeight * 0.55;
    const rawCamX = lookX + Math.sin(testAz) * dist;
    const rawCamZ = lookZ + Math.cos(testAz) * dist;
    const camG = groundAt(rawCamX, rawCamZ, terrP, biome);

    const minEyeClearance = Math.min(0.85, Math.max(0.32, actorHeight * 0.44));
    let eyeY = clamp(
      shotType === 'low_angle' ? gy + actorHeight * 0.46 : idealLookY - 0.08,
      camG + minEyeClearance,
      Math.max(camG + minEyeClearance, gy + actorHeight * 0.82)
    );
    let targetY = Math.max(idealLookY, eyeY + 0.06);

    let candPos = clampCamToBiomeBounds([rawCamX, eyeY, rawCamZ], biome, terrP);
    if (candPos[1] > targetY - 0.05) {
      targetY = candPos[1] + 0.06;
    }
    let candLook: Vec3 = [lookX, targetY, lookZ];

    // If wide/establishing, fine-tune lookY via secant search so actor center sits in middle third [0.38, 0.60]
    if (bounds.isWideClass) {
      for (let it = 0; it < 4; it++) {
        const box = projectActorScreenBox({
          id: 'p',
          x: primaryPos[0],
          groundY: gy,
          z: primaryPos[1],
          height: actorHeight,
          camPos: candPos,
          camLook: candLook,
          fovDeg: tryFov,
          aspect,
          rollDeg: roll,
        });
        const err = box.centerScreenY - 0.5;
        if (Math.abs(err) <= 0.06 && box.heightFraction >= bounds.minHeight) break;
        const stepY = -err * Math.max(1.5, dist * 0.35);
        const minLookForHorizon = candPos[1] + 0.04;
        targetY = clamp(targetY + stepY, minLookForHorizon, gy + Math.max(4.5, dist * 0.25));
        candLook = [lookX, targetY, lookZ];
      }
    }

    return { camPos: candPos, camLook: candLook, fov: clamp(tryFov, 26, 54) };
  };

  // Clamp authored distance into the valid [minDistForMaxH, maxDistForMinH] band when possible to preserve push/pull contrast
  const tanHalf = Math.tan((fov * Math.PI) / 360);
  const minDistForMaxH = actorHeight / (2 * Math.max(0.15, bounds.maxHeight * 0.94) * Math.max(0.15, tanHalf));
  const maxDistForMinH = actorHeight / (2 * Math.max(0.08, bounds.minHeight + 0.03) * Math.max(0.15, tanHalf));
  const desiredDist = clamp(dXZ, minDistForMaxH, Math.max(minDistForMaxH, maxDistForMinH));
  let best = solveAtAzimuthAndDist(az, desiredDist, fov);

  // Tighten heightFraction & headroom iteratively
  for (let step = 0; step < 8; step++) {
    const box = projectActorScreenBox({
      id: 'p',
      x: primaryPos[0],
      groundY: gy,
      z: primaryPos[1],
      height: actorHeight,
      camPos: best.camPos,
      camLook: best.camLook,
      fovDeg: best.fov,
      aspect,
      rollDeg: roll,
    });
    const curTan = Math.tan((best.fov * Math.PI) / 360);
    const curD = Math.hypot(best.camPos[0] - best.camLook[0], best.camPos[2] - best.camLook[2]);
    const headTooHigh = box.y0 < (bounds.isCloseupClass ? 0.025 : 0.045);

    if (box.heightFraction < bounds.minHeight + 0.015) {
      // Too small -> zoom closer or narrow FOV
      const nextDist = curD * 0.8;
      if (nextDist >= 1.9) {
        best = solveAtAzimuthAndDist(az, nextDist, best.fov);
      } else {
        best = solveAtAzimuthAndDist(az, curD, Math.max(26, best.fov - 4));
      }
    } else if (headTooHigh || (bounds.isWideClass && box.heightFraction > bounds.maxHeight)) {
      const nextDist = curD * 1.2;
      if (nextDist <= maxBiomeDist) {
        best = solveAtAzimuthAndDist(az, nextDist, best.fov);
      } else {
        best = solveAtAzimuthAndDist(az, curD, Math.min(54, best.fov + 5));
      }
    } else if (!bounds.isCloseupClass && !bounds.isWideClass && box.heightFraction > bounds.maxHeight && curTan > 0.2) {
      best = solveAtAzimuthAndDist(az, Math.min(maxBiomeDist, curD * 1.15), best.fov);
    } else {
      break;
    }
  }

  // Check wall domination & horizon: swing azimuth / step back while scaling FOV to preserve heightFraction
  let metrics = measureShotHorizonAndWall({
    camPos: best.camPos,
    camLook: best.camLook,
    fovDeg: best.fov,
    aspect,
    biome,
    terrP,
    focusGroundY: gy,
    sceneObjects,
  });

  if (metrics.wallCoverageFraction > 0.38 || metrics.horizonScreenY < 0.5) {
    const azOffsets = [0, 0.25, -0.25, 0.55, -0.55, 1.05, -1.05, 1.57, -1.57, 2.2, -2.2, Math.PI];
    const distScales = [0.85, 1.0, 1.25, 1.55];
    const baseDist = Math.hypot(best.camPos[0] - best.camLook[0], best.camPos[2] - best.camLook[2]);
    let bestScore = Infinity;

    for (const dScale of distScales) {
      const scaledDist = clamp(baseDist * dScale, 1.85, maxBiomeDist);
      const scaledFov = clamp(
        (2 * Math.atan(Math.tan((best.fov * Math.PI) / 360) / dScale) * 180) / Math.PI,
        26,
        54
      );
      for (const da of azOffsets) {
        const testPose = solveAtAzimuthAndDist(az + da, scaledDist, scaledFov);
        const box = projectActorScreenBox({
          id: 'p',
          x: primaryPos[0],
          groundY: gy,
          z: primaryPos[1],
          height: actorHeight,
          camPos: testPose.camPos,
          camLook: testPose.camLook,
          fovDeg: testPose.fov,
          aspect,
          rollDeg: roll,
        });
        if (!box.inFrame || box.heightFraction < bounds.minHeight) continue;
        if (bounds.requireMiddleThird && (box.centerScreenY < 0.35 || box.centerScreenY > 0.65)) continue;
        const m = measureShotHorizonAndWall({
          camPos: testPose.camPos,
          camLook: testPose.camLook,
          fovDeg: testPose.fov,
          aspect,
          biome,
          terrP,
          focusGroundY: gy,
          sceneObjects,
        });
        const penalty =
          m.wallCoverageFraction +
          (m.horizonScreenY < 0.5 ? 2.0 + (0.5 - m.horizonScreenY) : 0) +
          Math.abs(da) * 0.02;
        if (penalty < bestScore) {
          bestScore = penalty;
          best = testPose;
          metrics = m;
        }
        if (m.wallCoverageFraction <= 0.34 && m.horizonScreenY >= 0.5) {
          return {
            camPos: best.camPos.map((v) => Number(v.toFixed(2))) as Vec3,
            camLook: best.camLook.map((v) => Number(v.toFixed(2))) as Vec3,
            fov: Number(best.fov.toFixed(1)),
          };
        }
      }
    }
  }

  return {
    camPos: best.camPos.map((v) => Number(v.toFixed(2))) as Vec3,
    camLook: best.camLook.map((v) => Number(v.toFixed(2))) as Vec3,
    fov: Number(best.fov.toFixed(1)),
  };
}

/**
 * Enforces vertical 9:16 portrait framing guarantees for any authored or AI-generated shot:
 * - medium >= 35% height, closeup >= 55%, wide >= 15% vertically in middle third
 * - horizon in lower half (screenY >= 0.50)
 * - wall/cliff occlusion <= 40% (rotates/backs camera, or advances actor out of pocket if walled in)
 */
export function enforceShotCameraFraming(params: {
  shot: ShotSpec;
  characters: ReadonlyArray<CharacterDef>;
  biome: EnvironmentBiome;
  terrP?: number;
  shotType?: CameraShotType;
  dialogue?: DialogueSegment[];
  fps?: number;
  aspect?: number;
  allowRelocateActors?: boolean;
}): DirectedCameraPlanResult {
  const {
    shot,
    characters,
    biome,
    terrP = shot.terrainProgress ?? 0,
    dialogue,
    fps = 30,
    aspect = 9 / 16,
    allowRelocateActors = true,
  } = params;

  const shotType = params.shotType || resolveStoryShotType(shot, dialogue, fps);
  let actors = (shot.actors || []).map((a) => ({ ...a }));
  const charById = new Map(characters.map((c) => [c.id, c]));

  const primaryIdx = resolvePrimaryActorIndex(actors, shot, shotType, dialogue, fps);
  const primary = primaryIdx >= 0 ? actors[primaryIdx] : undefined;
  const secondary = actors.find((_, idx) => idx !== primaryIdx);

  const angleLower = (shot.cameraAngle || '').toLowerCase();
  const hasWarships = (shot.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat');
  const isAerial =
    shot.cameraMovement === 'aerial_reveal' ||
    shotType === 'high_angle' ||
    angleLower.includes('aerial') ||
    angleLower.includes('overhead') ||
    (hasWarships && shot.camStartPos[1] > 9.5);

  if (!primary) {
    return {
      shotType,
      camStartPos: [...shot.camStartPos] as Vec3,
      camStartLook: [...shot.camStartLook] as Vec3,
      camEndPos: [...shot.camEndPos] as Vec3,
      camEndLook: [...shot.camEndLook] as Vec3,
      fovStart: clamp(shot.fovStart || 40, 26, 54),
      fovEnd: clamp(shot.fovEnd || 38, 26, 54),
    };
  }

  const ch = charById.get(primary.characterId);
  const actorHeight = getActorWorldHeight(
    ch?.outfit?.species,
    primary.mode,
    ch?.outfit?.build,
    primary.scale ?? 1
  );

  let startRes = enforceKeyframeFraming({
    camPos: shot.camStartPos as Vec3,
    camLook: shot.camStartLook as Vec3,
    fov: shot.fovStart || 40,
    primaryPos: [primary.x, primary.z],
    secondaryPos: secondary ? [secondary.x, secondary.z] : undefined,
    actorHeight,
    shotType,
    biome,
    terrP,
    sceneObjects: shot.sceneObjects,
    aspect,
    isAerial,
  });

  // If wall STILL > 40% even after sweeping camera azimuth & distance, move actor forward to open ground
  if (!isAerial && allowRelocateActors) {
    const startGy = groundAt(primary.x, primary.z, terrP, biome);
    let wallCheck = measureShotHorizonAndWall({
      camPos: startRes.camPos,
      camLook: startRes.camLook,
      fovDeg: startRes.fov,
      aspect,
      biome,
      terrP,
      focusGroundY: startGy,
      sceneObjects: shot.sceneObjects,
    });
    if (wallCheck.wallCoverageFraction > 0.4) {
      const [openX, openZ] = getOpenFloorAnchorForWallEscape(biome, primary.x, primary.z);
      for (const frac of [0.35, 0.7, 1.0]) {
        const shiftX = (openX - primary.x) * frac;
        const shiftZ = (openZ - primary.z) * frac;
        const candPrimary: [number, number] = [
          Number((primary.x + shiftX).toFixed(2)),
          Number((primary.z + shiftZ).toFixed(2)),
        ];
        const candSecondary: [number, number] | undefined = secondary
          ? [Number((secondary.x + shiftX).toFixed(2)), Number((secondary.z + shiftZ).toFixed(2))]
          : undefined;
        const candStart = enforceKeyframeFraming({
          camPos: [startRes.camPos[0] + shiftX, startRes.camPos[1], startRes.camPos[2] + shiftZ],
          camLook: [candPrimary[0], startRes.camLook[1], candPrimary[1]],
          fov: startRes.fov,
          primaryPos: candPrimary,
          secondaryPos: candSecondary,
          actorHeight,
          shotType,
          biome,
          terrP,
          sceneObjects: shot.sceneObjects,
          aspect,
          isAerial: false,
        });
        const gTest = groundAt(candPrimary[0], candPrimary[1], terrP, biome);
        const mTest = measureShotHorizonAndWall({
          camPos: candStart.camPos,
          camLook: candStart.camLook,
          fovDeg: candStart.fov,
          aspect,
          biome,
          terrP,
          focusGroundY: gTest,
          sceneObjects: shot.sceneObjects,
        });
        if (mTest.wallCoverageFraction < wallCheck.wallCoverageFraction) {
          wallCheck = mTest;
          startRes = candStart;
          if (mTest.wallCoverageFraction <= 0.4 || frac === 1.0) {
            actors = actors.map((a) => ({
              ...a,
              x: Number((a.x + shiftX).toFixed(2)),
              z: Number((a.z + shiftZ).toFixed(2)),
              moveToX: a.moveToX !== undefined ? Number((a.moveToX + shiftX).toFixed(2)) : undefined,
              moveToZ: a.moveToZ !== undefined ? Number((a.moveToZ + shiftZ).toFixed(2)) : undefined,
            }));
            break;
          }
        }
      }
    }
  }

  const updPrimary = actors[primaryIdx] || primary;
  const updSecondary = actors.find((_, idx) => idx !== primaryIdx);

  if (shot.cameraMovement === 'static') {
    return {
      shotType,
      focusSubjectId: updPrimary.characterId,
      camStartPos: startRes.camPos,
      camStartLook: startRes.camLook,
      camEndPos: [...startRes.camPos] as Vec3,
      camEndLook: [...startRes.camLook] as Vec3,
      fovStart: startRes.fov,
      fovEnd: startRes.fov,
      actors,
    };
  }

  const endPrimaryX = updPrimary.moveToX ?? updPrimary.x;
  const endPrimaryZ = updPrimary.moveToZ ?? updPrimary.z;
  const endRes = enforceKeyframeFraming({
    camPos: shot.camEndPos as Vec3,
    camLook: shot.camEndLook as Vec3,
    fov: shot.fovEnd || startRes.fov,
    primaryPos: [endPrimaryX, endPrimaryZ],
    secondaryPos: updSecondary ? [updSecondary.moveToX ?? updSecondary.x, updSecondary.moveToZ ?? updSecondary.z] : undefined,
    actorHeight,
    shotType,
    biome,
    terrP,
    sceneObjects: shot.sceneObjects,
    aspect,
    isAerial,
  });

  return {
    shotType,
    focusSubjectId: updPrimary.characterId,
    camStartPos: startRes.camPos,
    camStartLook: startRes.camLook,
    camEndPos: endRes.camPos,
    camEndLook: endRes.camLook,
    fovStart: startRes.fov,
    fovEnd: endRes.fov,
    actors,
  };
}

/**
 * Story-aware camera director: frames active speaker, reaction listener, important story objects,
 * prevents cut-off heads and wall/obstacle intersections, and supports OTS/establishing/closeup/tracking.
 */
export function computeDirectedCameraForShot(params: {
  shot: ShotSpec;
  defaultBiome: EnvironmentBiome;
  dialogue?: DialogueSegment[];
  characters?: ReadonlyArray<CharacterDef>;
  fps?: number;
  aspect?: number;
}): DirectedCameraPlanResult {
  const { shot, defaultBiome, dialogue, characters = [], fps = 30, aspect = 9 / 16 } = params;
  const biome = shot.environment || defaultBiome;
  const terrP = shot.terrainProgress ?? 0;
  const shotType = resolveStoryShotType(shot, dialogue, fps);
  const preset = CAMERA_SHOT_PRESETS[shotType];
  const actors = shot.actors || [];

  const primaryIdx = Math.max(0, resolvePrimaryActorIndex(actors, shot, shotType, dialogue, fps));
  const primary = actors[primaryIdx] || actors[0];
  const secondary = actors.find((_, i) => i !== primaryIdx);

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
    gyStart + (shotType === 'extreme_closeup' ? 1.25 : shotType === 'closeup' ? 1.18 : 1.02),
    baseAnchorZ,
  ];
  let lookEnd: Vec3 = [
    baseEndX,
    gyEnd + (shotType === 'extreme_closeup' ? 1.25 : shotType === 'closeup' ? 1.18 : 1.02),
    baseEndZ,
  ];

  if ((shotType === 'two_shot' || shotType === 'establishing' || shotType === 'wide') && secondary && primary) {
    lookStart = [
      (primary.x + secondary.x) * 0.5,
      gyStart + 1.02,
      (primary.z + secondary.z) * 0.5,
    ];
    lookEnd = [
      ((primary.moveToX ?? primary.x) + (secondary.moveToX ?? secondary.x)) * 0.5,
      gyEnd + 1.02,
      ((primary.moveToZ ?? primary.z) + (secondary.moveToZ ?? secondary.z)) * 0.5,
    ];
  } else if (importantObj && primary) {
    lookStart = [
      primary.x * 0.65 + importantObj.x * 0.35,
      gyStart + 0.98,
      primary.z * 0.65 + importantObj.z * 0.35,
    ];
    lookEnd = [
      (primary.moveToX ?? primary.x) * 0.6 + importantObj.x * 0.4,
      gyEnd + 0.98,
      (primary.moveToZ ?? primary.z) * 0.6 + importantObj.z * 0.4,
    ];
  }

  let az = 0.28;
  if (shotType === 'ots' && primary && secondary) {
    const vx = secondary.x - primary.x;
    const vz = secondary.z - primary.z;
    const distPair = Math.hypot(vx, vz) || 1;
    const ux = vx / distPair;
    const uz = vz / distPair;
    const latX = -uz * 0.72;
    const latZ = ux * 0.72;
    const camDist = Math.max(3.6, distPair + 2.4);
    const startPos: Vec3 = [lookStart[0] + ux * camDist + latX, gyStart + 0.96, lookStart[2] + uz * camDist + latZ];
    const endPos: Vec3 = [lookEnd[0] + ux * (camDist * 0.92) + latX, gyEnd + 0.94, lookEnd[2] + uz * (camDist * 0.92) + latZ];
    const resolved = resolveSafeObstructionFreeCamera({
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
    return enforceShotCameraFraming({
      shot: { ...shot, ...resolved },
      characters,
      biome,
      terrP,
      shotType,
      dialogue,
      fps,
      aspect,
    });
  } else if (shotType === 'tracking' && primary) {
    az = 1.05;
  } else if (shotType === 'establishing' || shotType === 'wide') {
    az = 0.45;
  } else if (shotType === 'low_angle') {
    az = 0.22;
  } else if (shotType === 'two_shot') {
    az = 0.65;
  }

  const sep =
    secondary && primary ? Math.hypot(primary.x - secondary.x, primary.z - secondary.z) : 0;
  const baseDist =
    shotType === 'establishing' || shotType === 'wide'
      ? 10.5
      : shotType === 'extreme_closeup'
      ? 2.4
      : shotType === 'closeup' || shotType === 'reaction'
      ? 3.2
      : 4.8 + sep * (shotType === 'two_shot' ? 0.45 : 0);

  const mv = shot.cameraMovement;
  const isOpeningHook = shot.index === 0 || shot.startFrame < 60;
  const distEnd =
    mv === 'pull_back' || mv === 'pull_out'
      ? baseDist * 1.18
      : mv === 'push_in' || mv === 'dolly' || mv === 'dolly_smooth' || shotType === 'closeup' || shotType === 'extreme_closeup' || isOpeningHook
      ? Math.max(2.3, baseDist * 0.88)
      : baseDist;

  // Keep default directed eye height level or slightly below look target for lower-half horizon
  const heightOff = shotType === 'high_angle' ? preset.heightOffset : -0.06;
  const camStartPos: Vec3 = [
    lookStart[0] + Math.sin(az) * baseDist,
    lookStart[1] + heightOff,
    lookStart[2] + Math.cos(az) * baseDist,
  ];
  const endAz =
    mv === 'pan_orbit' || mv === 'pan' || mv === 'pan_smooth'
      ? az + 0.24
      : isOpeningHook && mv === 'static'
      ? az + 0.12
      : az;
  const endYDelta = shotType === 'high_angle' && mv === 'crane_down' ? -0.9 : 0;
  const camEndPos: Vec3 = [
    lookEnd[0] + Math.sin(endAz) * distEnd,
    lookEnd[1] + heightOff + endYDelta,
    lookEnd[2] + Math.cos(endAz) * distEnd,
  ];

  const resolved = resolveSafeObstructionFreeCamera({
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

  return enforceShotCameraFraming({
    shot: { ...shot, ...resolved },
    characters,
    biome,
    terrP,
    shotType,
    dialogue,
    fps,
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
    const gy = groundAt(look[0], look[2], params.terrP, params.biome);
    const headTop: Vec3 = [look[0], gy + 1.78, look[2]];
    let proj = projectPointToNdc(headTop, [cx, cy, cz], look, fov, params.aspect, 0);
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
