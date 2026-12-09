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
import { resolveCaptionSafeZone } from './captionSafeZone';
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
  if (shotType === 'establishing') {
    return {
      minHeight: 0.18,
      targetHeight: 0.24,
      maxHeight: 0.30,
      requireMiddleThird: true,
      isCloseupClass: false,
      isWideClass: true,
    };
  }
  if (shotType === 'wide') {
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

export interface SceneObjectScreenBox {
  id: string;
  kind: SceneObjectPlacement['kind'];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  minDepth: number;
  maxDepth: number;
  centerDepth: number;
  inFrame: boolean;
}

export function getSceneObjectLocalBounds(obj: SceneObjectPlacement): {
  halfW: number;
  minY: number;
  maxY: number;
  halfD: number;
} {
  const s = Number.isFinite(obj.scale) && (obj.scale ?? 1) > 0 ? (obj.scale as number) : 1;
  switch (obj.kind) {
    case 'newspaper':
      return obj.carriedByActorId
        ? { halfW: 0.21 * s, minY: -0.09 * s, maxY: 0.21 * s, halfD: 0.03 * s }
        : { halfW: 0.28 * s, minY: 0.0, maxY: 1.17 * s, halfD: 0.06 * s };
    case 'document':
      return { halfW: 0.55 * s, minY: 0.72 * s, maxY: 1.05 * s, halfD: 0.65 * s };
    case 'desk':
    case 'table':
      return { halfW: 1.1 * s, minY: 0, maxY: 1.02 * s, halfD: 0.55 * s };
    case 'crate':
      return { halfW: 0.48 * s, minY: 0, maxY: 0.96 * s, halfD: 0.48 * s };
    case 'chair':
      return { halfW: 0.30 * s, minY: 0, maxY: 0.98 * s, halfD: 0.28 * s };
    case 'bench':
      return { halfW: 0.95 * s, minY: 0, maxY: 0.94 * s, halfD: 0.32 * s };
    case 'sign':
      return { halfW: 0.92 * s, minY: 0, maxY: 2.68 * s, halfD: 0.1 * s };
    case 'lantern':
      return { halfW: 0.24 * s, minY: 0, maxY: 2.38 * s, halfD: 0.24 * s };
    case 'streetlight':
      return { halfW: 0.22 * s, minY: 0, maxY: 4.6 * s, halfD: 0.22 * s };
    case 'pickup_item':
      return { halfW: 0.22 * s, minY: 0, maxY: 0.35 * s, halfD: 0.22 * s };
    case 'eiffel_tower':
      return { halfW: 3.1 * s, minY: 0, maxY: 22.5 * s, halfD: 3.1 * s };
    case 'background_plate':
      return obj.plateAspect === '9:16'
        ? { halfW: 2.8 * s, minY: 0, maxY: 9.6 * s, halfD: 0.22 * s }
        : obj.plateAspect === '4:1'
        ? { halfW: 8.0 * s, minY: 0, maxY: 4.5 * s, halfD: 0.22 * s }
        : { halfW: 5.6 * s, minY: 0, maxY: 6.3 * s, halfD: 0.22 * s };
    default: {
      const obs = extractSceneObjectObstacles([{ ...obj, rotY: 0 }])[0];
      return {
        halfW: obs ? obs.halfW : 0.65 * s,
        minY: 0,
        maxY: obs ? obs.height : 1.2 * s,
        halfD: obs ? obs.halfD : 0.65 * s,
      };
    }
  }
}

export function projectSceneObjectScreenBox(params: {
  id: string;
  obj: SceneObjectPlacement;
  groundY: number;
  camPos: Vec3;
  camLook: Vec3;
  fovDeg?: number;
  aspect?: number;
  rollDeg?: number;
  carrier?: {
    x: number;
    y: number;
    z: number;
    scale: number;
    kind: 'front' | 'side';
    dir: [number, number];
  };
}): SceneObjectScreenBox {
  const {
    id,
    obj,
    groundY,
    camPos,
    camLook,
    fovDeg = 40,
    aspect = 9 / 16,
    rollDeg = 0,
    carrier,
  } = params;

  const bounds = getSceneObjectLocalBounds(obj);
  let baseX = obj.x;
  let baseY = obj.y ?? groundY;
  let baseZ = obj.z;
  let rotY = obj.rotY ?? 0;

  if (obj.carriedByActorId && carrier) {
    const fdx = camLook[0] - camPos[0];
    const fdz = camLook[2] - camPos[2];
    const fl = Math.hypot(fdx, fdz) || 1;
    const camFx = fdx / fl;
    const camFz = fdz / fl;
    const camRx = -camFz;
    const camRz = camFx;
    const latMult = obj.kind === 'newspaper' ? 0.48 : 0.38;
    const yMult = obj.kind === 'newspaper' ? 0.88 : 0.94;
    baseY = carrier.y + yMult * carrier.scale;
    if (carrier.kind === 'front') {
      baseX = carrier.x + camRx * (latMult * carrier.scale) - camFx * 0.16;
      baseZ = carrier.z + camRz * (latMult * carrier.scale) - camFz * 0.16;
    } else {
      const dl = Math.hypot(carrier.dir[0], carrier.dir[1]) || 1;
      const dx = carrier.dir[0] / dl;
      const dz = carrier.dir[1] / dl;
      baseX = carrier.x + dx * (0.44 * carrier.scale) - camFx * 0.14;
      baseZ = carrier.z + dz * (0.44 * carrier.scale) - camFz * 0.14;
    }
    rotY = Math.atan2(camPos[0] - baseX, camPos[2] - baseZ);
  }

  const c = Math.cos(rotY);
  const s = Math.sin(rotY);

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let minDepth = Infinity;
  let maxDepth = -Infinity;

  for (const lx of [-bounds.halfW, bounds.halfW]) {
    for (const ly of [bounds.minY, bounds.maxY]) {
      for (const lz of [-bounds.halfD, bounds.halfD]) {
        const wx = baseX + lx * c + lz * s;
        const wy = baseY + ly;
        const wz = baseZ - lx * s + lz * c;
        const p = projectPointToNdc([wx, wy, wz], camPos, camLook, fovDeg, aspect, rollDeg);
        minDepth = Math.min(minDepth, p.depth);
        maxDepth = Math.max(maxDepth, p.depth);
        if (p.depth > 0.18) {
          const sx = (p.x + 1) * 0.5;
          const sy = (1 - p.y) * 0.5;
          x0 = Math.min(x0, sx);
          x1 = Math.max(x1, sx);
          y0 = Math.min(y0, sy);
          y1 = Math.max(y1, sy);
        }
      }
    }
  }

  const centerP = projectPointToNdc(
    [baseX, baseY + (bounds.minY + bounds.maxY) * 0.5, baseZ],
    camPos,
    camLook,
    fovDeg,
    aspect,
    rollDeg
  );

  const valid = Number.isFinite(x0) && Number.isFinite(y0) && maxDepth > 0.25 && x1 > 0 && x0 < 1 && y1 > 0 && y0 < 1;
  return {
    id,
    kind: obj.kind,
    x0: valid ? x0 : -1,
    y0: valid ? y0 : -1,
    x1: valid ? x1 : -1,
    y1: valid ? y1 : -1,
    minDepth,
    maxDepth,
    centerDepth: centerP.depth,
    inFrame: valid,
  };
}

export function computeScreenBoxOverlapFraction(
  occluder: { x0: number; y0: number; x1: number; y1: number; inFrame?: boolean },
  target: { x0: number; y0: number; x1: number; y1: number; inFrame?: boolean }
): number {
  if (occluder.inFrame === false || target.inFrame === false) return 0;
  const tx0 = clamp(target.x0, 0, 1);
  const ty0 = clamp(target.y0, 0, 1);
  const tx1 = clamp(target.x1, 0, 1);
  const ty1 = clamp(target.y1, 0, 1);
  const targetArea = Math.max(0, tx1 - tx0) * Math.max(0, ty1 - ty0);
  if (targetArea <= 1e-6) return 0;

  const ox0 = clamp(occluder.x0, 0, 1);
  const oy0 = clamp(occluder.y0, 0, 1);
  const ox1 = clamp(occluder.x1, 0, 1);
  const oy1 = clamp(occluder.y1, 0, 1);
  const ix = Math.max(0, Math.min(tx1, ox1) - Math.max(tx0, ox0));
  const iy = Math.max(0, Math.min(ty1, oy1) - Math.max(ty0, oy0));
  return clamp((ix * iy) / targetArea, 0, 1);
}

export const LANDMARK_OBJECT_KINDS = new Set<SceneObjectPlacement['kind']>([
  'eiffel_tower',
  'historic_building',
  'hotel_facade',
  'gas_station',
]);

export function computeLandmarkHeadLineOffset(
  landmarkPos: readonly [number, number],
  actorPos: readonly [number, number],
  camPos: readonly [number, number]
): { along: number; sideways: number } {
  const dx = actorPos[0] - camPos[0];
  const dz = actorPos[1] - camPos[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) {
    return {
      along: landmarkPos[1] - actorPos[1],
      sideways: landmarkPos[0] - actorPos[0],
    };
  }
  const fx = dx / len;
  const fz = dz / len;
  const rx = -fz;
  const rz = fx;
  const lx = landmarkPos[0] - actorPos[0];
  const lz = landmarkPos[1] - actorPos[1];
  return {
    along: lx * fx + lz * fz,
    sideways: lx * rx + lz * rz,
  };
}

export function isBoxWithinMargin(
  box: Pick<ActorScreenBox, 'x0' | 'y0' | 'x1' | 'y1' | 'inFrame'>,
  margin = 0.05
): boolean {
  return (
    box.inFrame &&
    box.x0 >= margin &&
    box.x1 <= 1 - margin &&
    box.y0 >= margin &&
    box.y1 <= 1 - margin
  );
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

  const isAuthoredOts = angle.includes('over-the-shoulder') || /\bots\b/.test(angle);
  const isAuthoredTwoShot =
    (angle.includes('two-shot') || angle.includes('two shot') || angle.includes('2-shot')) &&
    actorCount >= 2 &&
    !isAuthoredOts;

  // Authored close-up must win whenever there are 2 or fewer principal actors
  if (hasCloseupWording && actorCount <= 2) {
    return angle.includes('extreme close') ? 'extreme_closeup' : 'closeup';
  }
  if (isAuthoredOts) return 'ots';
  if (isAuthoredTwoShot) return 'two_shot';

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
  camVia?: Vec3;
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

function isCamInsideBiomeObstacle(pos: Vec3, biome: EnvironmentBiome): boolean {
  const staticObs = getBiomeStaticObstacles(biome);
  for (const ob of staticObs) {
    if (ob.kind === 'biome_wall') {
      if (
        Math.abs(pos[0] - ob.x) < ob.halfW + 0.3 &&
        Math.abs(pos[2] - ob.z) < ob.halfD + 0.3 &&
        pos[1] < ob.height + 0.25
      ) {
        return true;
      }
    } else if (
      Math.hypot(pos[0] - ob.x, pos[2] - ob.z) < ob.radius + 0.3 &&
      pos[1] < ob.height + 0.25
    ) {
      return true;
    }
  }
  return false;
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
  const staticObs = getBiomeStaticObstacles(biome);
  for (const ob of staticObs) {
    if (cy >= ob.height + 0.25) continue;
    if (ob.kind === 'biome_wall') {
      const dx = cx - ob.x;
      const dz = cz - ob.z;
      const penX = ob.halfW + 0.38 - Math.abs(dx);
      const penZ = ob.halfD + 0.38 - Math.abs(dz);
      if (penX > 0 && penZ > 0) {
        if (penX < penZ) cx = ob.x + (dx >= 0 ? 1 : -1) * (ob.halfW + 0.38);
        else cz = ob.z + (dz >= 0 ? 1 : -1) * (ob.halfD + 0.38);
      }
    } else {
      const dx = cx - ob.x;
      const dz = cz - ob.z;
      const d = Math.hypot(dx, dz);
      const minR = ob.radius + 0.38;
      if (d < minR) {
        const nx = d > 0.01 ? dx / d : 0;
        const nz = d > 0.01 ? dz / d : 1;
        cx = ob.x + nx * minR;
        cz = ob.z + nz * minR;
      }
    }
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
  secondaryHeight?: number;
  shotType: CameraShotType;
  biome: EnvironmentBiome;
  terrP: number;
  sceneObjects?: ReadonlyArray<SceneObjectPlacement>;
  aspect: number;
  isAerial: boolean;
  hasSpokenOrNarration?: boolean;
  forceSolve?: boolean;
}): KeyframePose {
  const {
    primaryPos,
    secondaryPos,
    actorHeight,
    secondaryHeight,
    shotType,
    biome,
    terrP,
    sceneObjects,
    aspect,
    isAerial,
    hasSpokenOrNarration = false,
    forceSolve = false,
  } = params;

  const bounds = getShotFramingBounds(shotType);
  const gy = groundAt(primaryPos[0], primaryPos[1], terrP, biome);
  const secGy = secondaryPos ? groundAt(secondaryPos[0], secondaryPos[1], terrP, biome) : gy;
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

  const clearsCaptions = (cPos: Vec3, cLook: Vec3, cFov: number): boolean => {
    if (!hasSpokenOrNarration) return true;
    const boxes: ActorScreenBox[] = [
      projectActorScreenBox({
        id: 'p',
        x: primaryPos[0],
        groundY: gy,
        z: primaryPos[1],
        height: actorHeight,
        camPos: cPos,
        camLook: cLook,
        fovDeg: cFov,
        aspect,
        rollDeg: roll,
        isPrimary: true,
        isFocal: true,
      }),
    ];
    if (secondaryPos) {
      boxes.push(
        projectActorScreenBox({
          id: 's',
          x: secondaryPos[0],
          groundY: secGy,
          z: secondaryPos[1],
          height: secondaryHeight ?? actorHeight,
          camPos: cPos,
          camLook: cLook,
          fovDeg: cFov,
          aspect,
          rollDeg: roll,
          isPrimary: true,
          isFocal: false,
        })
      );
    }
    return !resolveCaptionSafeZone(boxes, 0.085).overlapsActor;
  };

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

  // Check if the authored pose already satisfies all Task B framing, horizon, wall, and caption bounds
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
  const authoredCamG = Math.max(
    groundAt(camPos[0], camPos[2], terrP, biome),
    groundAt(camPos[0] + 0.65, camPos[2], terrP, biome),
    groundAt(camPos[0] - 0.65, camPos[2], terrP, biome),
    groundAt(camPos[0], camPos[2] + 0.65, terrP, biome),
    groundAt(camPos[0], camPos[2] - 0.65, terrP, biome)
  );
  const authoredMinClear = bounds.isCloseupClass
    ? Math.min(0.74, Math.max(0.44, actorHeight * 0.5))
    : Math.max(0.74, Math.min(0.85, actorHeight * 0.44));
  const authoredOk =
    !forceSolve &&
    !isCamInsideBiomeObstacle(camPos, biome) &&
    camPos[1] >= authoredCamG + authoredMinClear &&
    authoredBox.inFrame &&
    authoredBox.heightFraction >= bounds.minHeight &&
    authoredBox.heightFraction <= bounds.maxHeight &&
    authoredBox.y0 >= (bounds.isCloseupClass ? 0.025 : 0.04) &&
    (!bounds.requireMiddleThird || (authoredBox.centerScreenY >= 0.37 && authoredBox.centerScreenY <= 0.63)) &&
    authoredMetrics.horizonScreenY >= 0.515 &&
    authoredMetrics.wallCoverageFraction <= 0.38 &&
    clearsCaptions(camPos, camLook, fov);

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
    // Keep camera eye height comfortably below lookY so horizon always sits safely in the lower half (>= 0.52),
    // while raising human eye/target heights to natural chest/face level rather than hip/knee height.
    const idealLookY = bounds.isCloseupClass
      ? gy + actorHeight * 0.78
      : bounds.isWideClass
      ? gy + actorHeight * 0.56
      : gy + actorHeight * 0.68;
    const rawCamX = lookX + Math.sin(testAz) * dist;
    const rawCamZ = lookZ + Math.cos(testAz) * dist;
    const camG = Math.max(
      groundAt(rawCamX, rawCamZ, terrP, biome),
      groundAt(rawCamX + 0.65, rawCamZ, terrP, biome),
      groundAt(rawCamX - 0.65, rawCamZ, terrP, biome),
      groundAt(rawCamX, rawCamZ + 0.65, terrP, biome),
      groundAt(rawCamX, rawCamZ - 0.65, terrP, biome)
    );

    const isSmallCritter = actorHeight < 1.25;
    const minEyeClearance = isSmallCritter
      ? Math.max(0.74, Math.min(0.85, actorHeight * 0.44))
      : bounds.isCloseupClass
      ? Math.min(1.08, Math.max(0.62, actorHeight * 0.62))
      : Math.max(0.95, Math.min(1.12, actorHeight * 0.62));
    const minPitchY = Math.max(0.14, dist * 0.025);
    let eyeY = clamp(
      shotType === 'low_angle' ? gy + actorHeight * 0.48 : idealLookY - Math.max(0.08, dist * 0.015),
      camG + minEyeClearance,
      Math.max(camG + minEyeClearance, gy + actorHeight * 0.90)
    );
    let candPos = clampCamToBiomeBounds([rawCamX, eyeY, rawCamZ], biome, terrP);
    let targetY = Math.max(idealLookY, candPos[1] + minPitchY);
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
        const minLookForHorizon = candPos[1] + Math.max(0.12, dist * 0.02);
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

    const targetMinHeight = forceSolve ? bounds.minHeight + 0.028 : bounds.minHeight + 0.015;
    if (box.heightFraction < targetMinHeight) {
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
  const bestBox = projectActorScreenBox({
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
  const needsMidThirdFix =
    bounds.requireMiddleThird && (bestBox.centerScreenY < 0.37 || bestBox.centerScreenY > 0.63);

  const needsObstacleAvoid = !isAerial && isCamInsideBiomeObstacle(best.camPos, biome);

  if (metrics.wallCoverageFraction > 0.38 || metrics.horizonScreenY < 0.515 || needsMidThirdFix || needsObstacleAvoid) {
    const azOffsets = [0, 0.25, -0.25, 0.55, -0.55, 1.05, -1.05, 1.57, -1.57, 2.2, -2.2, Math.PI];
    const distScales = needsMidThirdFix ? [1.0, 1.25, 1.55, 0.85] : [0.85, 1.0, 1.25, 1.55];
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
        const capPen = hasSpokenOrNarration && !clearsCaptions(testPose.camPos, testPose.camLook, testPose.fov) ? 0.5 : 0;
        const obsPen = !isAerial && isCamInsideBiomeObstacle(testPose.camPos, biome) ? 2.5 : 0;
        const midThirdPen = bounds.requireMiddleThird ? Math.abs(box.centerScreenY - 0.5) * 1.6 : 0;
        const penalty =
          m.wallCoverageFraction +
          capPen +
          obsPen +
          midThirdPen +
          (m.horizonScreenY < 0.50 ? 2.0 + (0.50 - m.horizonScreenY) : 0) +
          Math.abs(da) * 0.02;
        if (penalty < bestScore) {
          bestScore = penalty;
          best = testPose;
          metrics = m;
        }
        const midThirdOk =
          !bounds.requireMiddleThird || (box.centerScreenY >= 0.35 && box.centerScreenY <= 0.65);
        if (m.wallCoverageFraction <= 0.36 && m.horizonScreenY >= 0.50 && capPen === 0 && obsPen === 0 && midThirdOk) {
          return {
            camPos: best.camPos.map((v) => Number(v.toFixed(2))) as Vec3,
            camLook: best.camLook.map((v) => Number(v.toFixed(2))) as Vec3,
            fov: Number(best.fov.toFixed(1)),
          };
        }
      }
    }
  }

  // Ensure spoken/narrated shots never overlap primary actors in BOTH upper and lower caption bands
  if (hasSpokenOrNarration && !clearsCaptions(best.camPos, best.camLook, best.fov)) {
    const baseDist = Math.hypot(best.camPos[0] - best.camLook[0], best.camPos[2] - best.camLook[2]);
    const distMultipliers = [1.0, 1.15, 1.32, 0.9, 1.5];
    const lookLifts = [0.12, 0.24, 0.36, 0.5, 0.68, -0.18, -0.35];
    const fovTweaks = [0, 4, 8];
    const bestAz = Math.atan2(best.camPos[0] - best.camLook[0], best.camPos[2] - best.camLook[2]);

    let resolvedCapPose: KeyframePose | null = null;
    for (const fAdj of fovTweaks) {
      const tryFov = clamp(best.fov + fAdj, 26, 54);
      for (const dMult of distMultipliers) {
        const tryDist = clamp(baseDist * dMult, 1.9, maxBiomeDist);
        const baseSolved = solveAtAzimuthAndDist(bestAz, tryDist, tryFov);
        for (const lift of lookLifts) {
          const candLookY = Math.max(baseSolved.camPos[1] + 0.12, baseSolved.camLook[1] + lift);
          const candPose: KeyframePose = {
            camPos: baseSolved.camPos,
            camLook: [baseSolved.camLook[0], candLookY, baseSolved.camLook[2]],
            fov: tryFov,
          };
          const box = projectActorScreenBox({
            id: 'p',
            x: primaryPos[0],
            groundY: gy,
            z: primaryPos[1],
            height: actorHeight,
            camPos: candPose.camPos,
            camLook: candPose.camLook,
            fovDeg: candPose.fov,
            aspect,
            rollDeg: roll,
          });
          if (!box.inFrame || box.heightFraction < bounds.minHeight - 0.002) continue;
          if (box.headNdcY > 0.94 && !bounds.isCloseupClass) continue;
          if (bounds.requireMiddleThird && (box.centerScreenY < 0.345 || box.centerScreenY > 0.655)) continue;
          const m = measureShotHorizonAndWall({
            camPos: candPose.camPos,
            camLook: candPose.camLook,
            fovDeg: candPose.fov,
            aspect,
            biome,
            terrP,
            focusGroundY: gy,
            sceneObjects,
          });
          if (m.horizonScreenY < 0.5 || m.wallCoverageFraction > 0.38) continue;
          if (clearsCaptions(candPose.camPos, candPose.camLook, candPose.fov)) {
            resolvedCapPose = candPose;
            break;
          }
        }
        if (resolvedCapPose) break;
      }
      if (resolvedCapPose) break;
    }
    if (resolvedCapPose) {
      best = resolvedCapPose;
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
  hasSpokenOrNarration?: boolean;
  forceReframe?: boolean;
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
    forceReframe = false,
  } = params;
  const hasSpokenOrNarration =
    params.hasSpokenOrNarration ??
    (Boolean(shot.narration && shot.narration.trim()) || Boolean(shot.dialogue && shot.dialogue.trim()));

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
    let sp = clampCamToBiomeBounds([...shot.camStartPos] as Vec3, biome, terrP);
    let sl = [...shot.camStartLook] as Vec3;
    let ep = clampCamToBiomeBounds([...shot.camEndPos] as Vec3, biome, terrP);
    let el = [...shot.camEndLook] as Vec3;
    if (!isAerial) {
      const gS = groundAt(sp[0], sp[2], terrP, biome);
      const gE = groundAt(ep[0], ep[2], terrP, biome);
      sp[1] = Math.max(sp[1], gS + 0.85);
      ep[1] = Math.max(ep[1], gE + 0.85);
      const dS = Math.hypot(sp[0] - sl[0], sp[2] - sl[2]);
      const dE = Math.hypot(ep[0] - el[0], ep[2] - el[2]);
      sl[1] = Math.max(sl[1], sp[1] + Math.max(0.16, dS * 0.025));
      el[1] = Math.max(el[1], ep[1] + Math.max(0.16, dE * 0.025));
    }
    return {
      shotType,
      camStartPos: sp.map((v) => Number(v.toFixed(2))) as Vec3,
      camStartLook: sl.map((v) => Number(v.toFixed(2))) as Vec3,
      camEndPos: ep.map((v) => Number(v.toFixed(2))) as Vec3,
      camEndLook: el.map((v) => Number(v.toFixed(2))) as Vec3,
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
  const chSecInit = secondary ? charById.get(secondary.characterId) : undefined;
  const secHeightInit = secondary
    ? getActorWorldHeight(chSecInit?.outfit?.species, secondary.mode, chSecInit?.outfit?.build, secondary.scale ?? 1)
    : undefined;

  let startRes = enforceKeyframeFraming({
    camPos: shot.camStartPos as Vec3,
    camLook: shot.camStartLook as Vec3,
    fov: shot.fovStart || 40,
    primaryPos: [primary.x, primary.z],
    secondaryPos: secondary ? [secondary.x, secondary.z] : undefined,
    actorHeight,
    secondaryHeight: secHeightInit,
    shotType,
    biome,
    terrP,
    sceneObjects: shot.sceneObjects,
    aspect,
    isAerial,
    hasSpokenOrNarration,
    forceSolve: forceReframe,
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
          hasSpokenOrNarration,
          forceSolve: forceReframe,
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

  // Two-shot 9:16 safe-margin enforcement (>= 5% margin on both principals); switch to OTS if unable to fit cleanly
  if (shotType === 'two_shot' && updSecondary && !isAerial) {
    const chSec = charById.get(updSecondary.characterId);
    const secHeight = getActorWorldHeight(
      chSec?.outfit?.species,
      updSecondary.mode,
      chSec?.outfit?.build,
      updSecondary.scale ?? 1
    );
    const twoBounds = getShotFramingBounds('two_shot');
    const maxBiomeDist = getBiomeMaxDist(biome);
    const minEyeClear = Math.min(0.85, Math.max(0.32, actorHeight * 0.44));

    const checkTwoShotPose = (
      pose: KeyframePose,
      pPos: [number, number],
      sPos: [number, number]
    ): boolean => {
      const pGy = groundAt(pPos[0], pPos[1], terrP, biome);
      const sGy = groundAt(sPos[0], sPos[1], terrP, biome);
      const camGy = groundAt(pose.camPos[0], pose.camPos[2], terrP, biome);
      if (pose.camPos[1] < camGy + minEyeClear) return false;
      const pBox = projectActorScreenBox({
        id: updPrimary.characterId,
        x: pPos[0],
        groundY: pGy,
        z: pPos[1],
        height: actorHeight,
        camPos: pose.camPos,
        camLook: pose.camLook,
        fovDeg: pose.fov,
        aspect,
        rollDeg: 0,
      });
      const sBox = projectActorScreenBox({
        id: updSecondary.characterId,
        x: sPos[0],
        groundY: sGy,
        z: sPos[1],
        height: secHeight,
        camPos: pose.camPos,
        camLook: pose.camLook,
        fovDeg: pose.fov,
        aspect,
        rollDeg: 0,
      });
      if (!isBoxWithinMargin(pBox, 0.05) || !isBoxWithinMargin(sBox, 0.05)) return false;
      if (pBox.heightFraction < twoBounds.minHeight - 0.005 || pBox.heightFraction > twoBounds.maxHeight) {
        return false;
      }
      if (sBox.heightFraction < 0.25 || sBox.heightFraction > 0.85) return false;
      if (computeScreenBoxOverlapFraction(pBox, sBox) >= 0.65) return false;
      const m = measureShotHorizonAndWall({
        camPos: pose.camPos,
        camLook: pose.camLook,
        fovDeg: pose.fov,
        aspect,
        biome,
        terrP,
        focusGroundY: pGy,
        sceneObjects: shot.sceneObjects,
      });
      if (m.horizonScreenY < 0.51 || m.wallCoverageFraction > 0.38) return false;
      if (hasSpokenOrNarration && resolveCaptionSafeZone([pBox, sBox], 0.085).overlapsActor) return false;
      return true;
    };

    const solveTwoShotKeyframe = (
      pPos: [number, number],
      sPos: [number, number],
      prefPose: KeyframePose
    ): KeyframePose | null => {
      if (checkTwoShotPose(prefPose, pPos, sPos)) return prefPose;

      const midX = (pPos[0] + sPos[0]) * 0.5;
      const midZ = (pPos[1] + sPos[1]) * 0.5;
      const gyMid = groundAt(midX, midZ, terrP, biome);
      const sx = sPos[0] - pPos[0];
      const sz = sPos[1] - pPos[1];
      const sep = Math.hypot(sx, sz);
      const pairAz = Math.atan2(sx, sz);
      const prefAz = Math.atan2(prefPose.camPos[0] - midX, prefPose.camPos[2] - midZ);
      // Normal perpendiculars to pair line plus oblique 3/4 angles
      const baseAzList = [
        pairAz + Math.PI * 0.5,
        pairAz - Math.PI * 0.5,
        pairAz + 1.05,
        pairAz - 1.05,
        pairAz + Math.PI + 1.05,
        pairAz + Math.PI - 1.05,
        pairAz + 0.72,
        pairAz - 0.72,
        pairAz + Math.PI + 0.72,
        pairAz + Math.PI - 0.72,
        prefAz,
      ];
      // Order angles closest to authored prefAz first
      baseAzList.sort((a, b) => Math.abs(Math.sin((a - prefAz) * 0.5)) - Math.abs(Math.sin((b - prefAz) * 0.5)));

      const dists = [4.0, 4.6, 5.2, 5.8, 6.5, 7.2, 8.2].filter((d) => d <= maxBiomeDist);
      const fovs = [54, 50, 46, 42];
      let bestCand: { pose: KeyframePose; score: number } | null = null;

      for (const tryFov of fovs) {
        for (const candDist of dists) {
          if (sep < 0.8 && candDist > 6.0) continue;
          for (const testAz of baseAzList) {
            const rawCamX = midX + Math.sin(testAz) * candDist;
            const rawCamZ = midZ + Math.cos(testAz) * candDist;
            const camG = groundAt(rawCamX, rawCamZ, terrP, biome);
            const lookY = gyMid + actorHeight * 0.54;
            const eyeY = clamp(lookY - 0.08, camG + minEyeClear, gyMid + actorHeight * 0.75);
            const candPos = clampCamToBiomeBounds([rawCamX, eyeY, rawCamZ], biome, terrP);
            const candLook: Vec3 = [midX, Math.max(lookY, candPos[1] + 0.06), midZ];
            const candPose: KeyframePose = {
              camPos: candPos.map((v) => Number(v.toFixed(2))) as Vec3,
              camLook: candLook.map((v) => Number(v.toFixed(2))) as Vec3,
              fov: tryFov,
            };
            if (!checkTwoShotPose(candPose, pPos, sPos)) continue;
            const pBox = projectActorScreenBox({
              id: updPrimary.characterId,
              x: pPos[0],
              groundY: groundAt(pPos[0], pPos[1], terrP, biome),
              z: pPos[1],
              height: actorHeight,
              camPos: candPose.camPos,
              camLook: candPose.camLook,
              fovDeg: candPose.fov,
              aspect,
            });
            const sBox = projectActorScreenBox({
              id: updSecondary.characterId,
              x: sPos[0],
              groundY: groundAt(sPos[0], sPos[1], terrP, biome),
              z: sPos[1],
              height: secHeight,
              camPos: candPose.camPos,
              camLook: candPose.camLook,
              fovDeg: candPose.fov,
              aspect,
            });
            const marginScore = Math.min(pBox.x0, 1 - pBox.x1, sBox.x0, 1 - sBox.x1);
            const azPenalty = Math.abs(Math.sin((testAz - prefAz) * 0.5)) * 0.25;
            const score = marginScore - azPenalty;
            if (!bestCand || score > bestCand.score) {
              bestCand = { pose: candPose, score };
            }
          }
          if (bestCand) return bestCand.pose;
        }
      }
      return null;
    };

    const startP: [number, number] = [updPrimary.x, updPrimary.z];
    const startS: [number, number] = [updSecondary.x, updSecondary.z];
    const endP: [number, number] = [updPrimary.moveToX ?? updPrimary.x, updPrimary.moveToZ ?? updPrimary.z];
    const endS: [number, number] = [updSecondary.moveToX ?? updSecondary.x, updSecondary.moveToZ ?? updSecondary.z];

    const solvedStart = solveTwoShotKeyframe(startP, startS, startRes);
    const baseEndPref: KeyframePose = {
      camPos: shot.cameraMovement === 'static' ? [...startRes.camPos] as Vec3 : (shot.camEndPos as Vec3),
      camLook: shot.cameraMovement === 'static' ? [...startRes.camLook] as Vec3 : (shot.camEndLook as Vec3),
      fov: shot.fovEnd || startRes.fov,
    };
    const solvedEnd =
      shot.cameraMovement === 'static'
        ? solvedStart
        : solveTwoShotKeyframe(
            endP,
            endS,
            solvedStart
              ? {
                  camPos: [
                    solvedStart.camPos[0] * 0.9 + endP[0] * 0.05 + endS[0] * 0.05,
                    solvedStart.camPos[1],
                    solvedStart.camPos[2] - 0.5,
                  ],
                  camLook: [(endP[0] + endS[0]) * 0.5, solvedStart.camLook[1], (endP[1] + endS[1]) * 0.5],
                  fov: Math.max(40, solvedStart.fov - 2),
                }
              : baseEndPref
          );

    if (solvedStart && solvedEnd) {
      return {
        shotType: 'two_shot',
        focusSubjectId: updPrimary.characterId,
        camStartPos: solvedStart.camPos,
        camStartLook: solvedStart.camLook,
        camEndPos: shot.cameraMovement === 'static' ? ([...solvedStart.camPos] as Vec3) : solvedEnd.camPos,
        camEndLook: shot.cameraMovement === 'static' ? ([...solvedStart.camLook] as Vec3) : solvedEnd.camLook,
        fovStart: solvedStart.fov,
        fovEnd: shot.cameraMovement === 'static' ? solvedStart.fov : solvedEnd.fov,
        actors,
      };
    }

    // Cannot fit both actors with >= 5% margin in 9:16 -> switch to over-the-shoulder (OTS)
    const otsEnforced = enforceShotCameraFraming({
      ...params,
      shot: {
        ...shot,
        actors,
        shotType: 'ots',
        cameraAngle: 'Over-the-shoulder shot',
      },
      shotType: 'ots',
    });
    return {
      ...otsEnforced,
      shotType: 'ots',
      actors: otsEnforced.actors || actors,
    };
  }

  // OTS framing: keep primary cleanly within 5% margin & >= 35% height while framing secondary's foreground shoulder on edge
  if (shotType === 'ots' && updSecondary && !isAerial) {
    const chSec = charById.get(updSecondary.characterId);
    const secHeight = getActorWorldHeight(
      chSec?.outfit?.species,
      updSecondary.mode,
      chSec?.outfit?.build,
      updSecondary.scale ?? 1
    );
    const otsBounds = getShotFramingBounds('ots');
    const maxBiomeDist = getBiomeMaxDist(biome);
    const minEyeClear = Math.min(0.85, Math.max(0.32, actorHeight * 0.44));

    const solveOtsKeyframe = (
      pPos: [number, number],
      sPos: [number, number],
      preferAz?: number,
      preferFov?: number
    ): { pose: KeyframePose; az: number } | null => {
      const pGy = groundAt(pPos[0], pPos[1], terrP, biome);
      const sx = sPos[0] - pPos[0];
      const sz = sPos[1] - pPos[1];
      const pairAz = Math.atan2(sx, sz);
      const candAzList = preferAz !== undefined
        ? [preferAz, preferAz + 0.05, preferAz - 0.05, 0.28, 0.22, -0.28, -0.22, 0.34, -0.34, 0.16, -0.16]
        : [
            0.28,
            0.22,
            0.34,
            -0.28,
            -0.22,
            -0.34,
            pairAz + 0.4,
            pairAz - 0.4,
            0.16,
            -0.16,
            Math.PI + 0.28,
            Math.PI - 0.28,
          ];
      const lerps = [0.35, 0.28, 0.42, 0.18, 0.0];
      const fovs = preferFov ? [preferFov, 52, 54, 48, 44] : [52, 54, 48, 44];
      const dists = [4.6, 4.2, 5.0, 3.8, 5.5].filter((d) => d <= maxBiomeDist);

      let best: { pose: KeyframePose; az: number; score: number } | null = null;
      for (const tryFov of fovs) {
        for (const lerp of lerps) {
          for (const testAz of candAzList) {
            for (const d of dists) {
              const lx = pPos[0] * (1 - lerp) + sPos[0] * lerp;
              const lz = pPos[1] * (1 - lerp) + sPos[1] * lerp;
              const rawCamX = lx + Math.sin(testAz) * d;
              const rawCamZ = lz + Math.cos(testAz) * d;
              const camG = groundAt(rawCamX, rawCamZ, terrP, biome);
              const lookY = pGy + actorHeight * 0.68;
              const otsMinEye = actorHeight < 1.25 ? minEyeClear : Math.max(0.96, Math.min(1.12, actorHeight * 0.60));
              const eyeY = clamp(lookY - 0.08, camG + otsMinEye, Math.max(camG + otsMinEye, pGy + actorHeight * 0.88));
              const candPos = clampCamToBiomeBounds([rawCamX, eyeY, rawCamZ], biome, terrP);
              const candLook: Vec3 = [lx, Math.max(lookY, candPos[1] + 0.06), lz];
              const pose: KeyframePose = {
                camPos: candPos.map((v) => Number(v.toFixed(2))) as Vec3,
                camLook: candLook.map((v) => Number(v.toFixed(2))) as Vec3,
                fov: tryFov,
              };
              const pBox = projectActorScreenBox({
                id: updPrimary.characterId,
                x: pPos[0],
                groundY: pGy,
                z: pPos[1],
                height: actorHeight,
                camPos: pose.camPos,
                camLook: pose.camLook,
                fovDeg: pose.fov,
                aspect,
              });
              if (!isBoxWithinMargin(pBox, 0.05)) continue;
              if (pBox.heightFraction < otsBounds.minHeight - 0.005 || pBox.heightFraction > otsBounds.maxHeight) {
                continue;
              }
              const sGy = groundAt(sPos[0], sPos[1], terrP, biome);
              const sBox = projectActorScreenBox({
                id: updSecondary.characterId,
                x: sPos[0],
                groundY: sGy,
                z: sPos[1],
                height: secHeight,
                camPos: pose.camPos,
                camLook: pose.camLook,
                fovDeg: pose.fov,
                aspect,
              });
              const ov = computeScreenBoxOverlapFraction(sBox, pBox);
              if (ov >= 0.35) continue;
              const m = measureShotHorizonAndWall({
                camPos: pose.camPos,
                camLook: pose.camLook,
                fovDeg: pose.fov,
                aspect,
                biome,
                terrP,
                focusGroundY: pGy,
                sceneObjects: shot.sceneObjects,
              });
              if (m.horizonScreenY < 0.51 || m.wallCoverageFraction > 0.38) continue;

              const capOverlapPen =
                hasSpokenOrNarration && resolveCaptionSafeZone([pBox, sBox], 0.085).overlapsActor ? 1.5 : 0;
              const hasFgShoulder =
                sBox.depth > 0.4 &&
                sBox.depth < pBox.depth - 0.1 &&
                sBox.x0 < 0.96 &&
                sBox.x1 > 0.04;
              const sCx = (sBox.x0 + sBox.x1) * 0.5;
              const pCx = (pBox.x0 + pBox.x1) * 0.5;
              const edgeMiss = sCx >= pCx ? Math.max(0, sBox.x0 - 0.88) : Math.max(0, 0.12 - sBox.x1);
              const shoulderEdgeScore = hasFgShoulder
                ? 2.0 - ov * 2.0 - edgeMiss * 2.5
                : 0;
              const marginBonus = Math.min(0.10, pBox.x0, 1 - pBox.x1) * 2.0;
              const azDiff = preferAz !== undefined ? Math.abs(testAz - preferAz) * 0.5 : 0;
              const score = shoulderEdgeScore + marginBonus + pBox.heightFraction * 0.5 - m.wallCoverageFraction * 0.4 - azDiff - capOverlapPen;
              if (!best || score > best.score) {
                best = { pose, az: testAz, score };
              }
            }
          }
          const foundBest = best as { pose: KeyframePose; az: number; score: number } | null;
          if (foundBest && foundBest.score >= 2.05) return { pose: foundBest.pose, az: foundBest.az };
        }
      }
      const finalBest = best as { pose: KeyframePose; az: number; score: number } | null;
      return finalBest ? { pose: finalBest.pose, az: finalBest.az } : null;
    };

    const startP: [number, number] = [updPrimary.x, updPrimary.z];
    const startS: [number, number] = [updSecondary.x, updSecondary.z];
    const endP: [number, number] = [updPrimary.moveToX ?? updPrimary.x, updPrimary.moveToZ ?? updPrimary.z];
    const endS: [number, number] = [updSecondary.moveToX ?? updSecondary.x, updSecondary.moveToZ ?? updSecondary.z];

    const otsStart = solveOtsKeyframe(startP, startS);
    if (otsStart) {
      if (shot.cameraMovement === 'static') {
        return {
          shotType: 'ots',
          focusSubjectId: updPrimary.characterId,
          camStartPos: otsStart.pose.camPos,
          camStartLook: otsStart.pose.camLook,
          camEndPos: [...otsStart.pose.camPos] as Vec3,
          camEndLook: [...otsStart.pose.camLook] as Vec3,
          fovStart: otsStart.pose.fov,
          fovEnd: otsStart.pose.fov,
          actors,
        };
      }
      const otsEnd = solveOtsKeyframe(endP, endS, otsStart.az, Math.max(44, otsStart.pose.fov - 3));
      let finalEnd: KeyframePose;
      if (otsEnd) {
        finalEnd = otsEnd.pose;
      } else {
        finalEnd = enforceKeyframeFraming({
          camPos: [
            otsStart.pose.camPos[0] * 0.94 + endP[0] * 0.06,
            otsStart.pose.camPos[1],
            otsStart.pose.camPos[2] - 0.35,
          ],
          camLook: [endP[0], otsStart.pose.camLook[1], endP[1]],
          fov: Math.max(38, otsStart.pose.fov - 2),
          primaryPos: endP,
          secondaryPos: endS,
          actorHeight,
          secondaryHeight: secHeight,
          shotType: 'ots',
          biome,
          terrP,
          sceneObjects: shot.sceneObjects,
          aspect,
          isAerial: false,
          hasSpokenOrNarration,
          forceSolve: true,
        });
      }
      return {
        shotType: 'ots',
        focusSubjectId: updPrimary.characterId,
        camStartPos: otsStart.pose.camPos,
        camStartLook: otsStart.pose.camLook,
        camEndPos: finalEnd.camPos,
        camEndLook: finalEnd.camLook,
        fovStart: otsStart.pose.fov,
        fovEnd: finalEnd.fov,
        actors,
      };
    }
  }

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
  const endSecondaryX = updSecondary ? updSecondary.moveToX ?? updSecondary.x : undefined;
  const endSecondaryZ = updSecondary ? updSecondary.moveToZ ?? updSecondary.z : undefined;
  let endRes = enforceKeyframeFraming({
    camPos: shot.camEndPos as Vec3,
    camLook: shot.camEndLook as Vec3,
    fov: shot.fovEnd || startRes.fov,
    primaryPos: [endPrimaryX, endPrimaryZ],
    secondaryPos: endSecondaryX !== undefined && endSecondaryZ !== undefined ? [endSecondaryX, endSecondaryZ] : undefined,
    actorHeight,
    secondaryHeight: secHeightInit,
    shotType,
    biome,
    terrP,
    sceneObjects: shot.sceneObjects,
    aspect,
    isAerial,
    hasSpokenOrNarration,
    forceSolve: forceReframe,
  });

  // Guard against chord-through-actor / high-ridge mid-shot horizon dips by building/validating an arc-safe camVia
  let safeCamVia: Vec3 | undefined = !forceReframe && shot.camVia ? ([...shot.camVia] as Vec3) : undefined;
  if (!isAerial) {
    const startAz = Math.atan2(
      startRes.camPos[0] - startRes.camLook[0],
      startRes.camPos[2] - startRes.camLook[2]
    );
    const endAz = Math.atan2(
      endRes.camPos[0] - endRes.camLook[0],
      endRes.camPos[2] - endRes.camLook[2]
    );
    const dAz = Math.atan2(Math.sin(endAz - startAz), Math.cos(endAz - startAz));
    const dStart = Math.hypot(
      startRes.camPos[0] - startRes.camLook[0],
      startRes.camPos[2] - startRes.camLook[2]
    );
    const dEnd = Math.hypot(
      endRes.camPos[0] - endRes.camLook[0],
      endRes.camPos[2] - endRes.camLook[2]
    );
    const midPrimaryX = (updPrimary.x + endPrimaryX) * 0.5;
    const midPrimaryZ = (updPrimary.z + endPrimaryZ) * 0.5;
    const midLookX = (startRes.camLook[0] + endRes.camLook[0]) * 0.5;
    const midLookZ = (startRes.camLook[2] + endRes.camLook[2]) * 0.5;
    const chordMidX = (startRes.camPos[0] + endRes.camPos[0]) * 0.5;
    const chordMidZ = (startRes.camPos[2] + endRes.camPos[2]) * 0.5;
    const chordDist = Math.hypot(chordMidX - midPrimaryX, chordMidZ - midPrimaryZ);
    const targetMidDist = Math.max(2.0, (dStart + dEnd) * 0.5);

    let chordHitsObstacle: Vec3 | null = null;
    if (!safeCamVia) {
      for (const tCheck of [0.5, 0.35, 0.65, 0.25, 0.75]) {
        const px = startRes.camPos[0] + (endRes.camPos[0] - startRes.camPos[0]) * tCheck;
        const py = startRes.camPos[1] + (endRes.camPos[1] - startRes.camPos[1]) * tCheck;
        const pz = startRes.camPos[2] + (endRes.camPos[2] - startRes.camPos[2]) * tCheck;
        if (isCamInsideBiomeObstacle([px, py, pz], biome)) {
          chordHitsObstacle = clampCamToBiomeBounds([px, py, pz], biome, terrP);
          break;
        }
      }
    }

    if (Math.abs(dAz) > 0.7 || chordDist < targetMidDist * 0.78) {
      const bisectorAz = startAz + dAz * 0.5;
      const arcRawX = midLookX + Math.sin(bisectorAz) * targetMidDist;
      const arcRawZ = midLookZ + Math.cos(bisectorAz) * targetMidDist;
      const arcBaseY = (startRes.camPos[1] + endRes.camPos[1]) * 0.5;
      const clampedArc = clampCamToBiomeBounds([arcRawX, arcBaseY, arcRawZ], biome, terrP);
      const midLookY = (startRes.camLook[1] + endRes.camLook[1]) * 0.5;
      const minMidLookY = clampedArc[1] + Math.max(0.14, targetMidDist * 0.025);
      if (midLookY < minMidLookY) {
        const lift = minMidLookY - midLookY;
        startRes = {
          ...startRes,
          camLook: [startRes.camLook[0], Number((startRes.camLook[1] + lift).toFixed(2)), startRes.camLook[2]],
        };
        endRes = {
          ...endRes,
          camLook: [endRes.camLook[0], Number((endRes.camLook[1] + lift).toFixed(2)), endRes.camLook[2]],
        };
      }
      safeCamVia = clampedArc.map((v) => Number(v.toFixed(2))) as Vec3;
    } else if (safeCamVia || chordHitsObstacle) {
      const clampedVia = clampCamToBiomeBounds(safeCamVia || chordHitsObstacle!, biome, terrP);
      const midLookY = (startRes.camLook[1] + endRes.camLook[1]) * 0.5;
      const minSafeLook = clampedVia[1] + Math.max(0.14, targetMidDist * 0.025);
      if (midLookY < minSafeLook) {
        const lift = minSafeLook - midLookY;
        startRes = {
          ...startRes,
          camLook: [startRes.camLook[0], Number((startRes.camLook[1] + lift).toFixed(2)), startRes.camLook[2]],
        };
        endRes = {
          ...endRes,
          camLook: [endRes.camLook[0], Number((endRes.camLook[1] + lift).toFixed(2)), endRes.camLook[2]],
        };
      }
      safeCamVia = clampedVia.map((v) => Number(v.toFixed(2))) as Vec3;
    }
  }

  return {
    shotType,
    focusSubjectId: updPrimary.characterId,
    camStartPos: startRes.camPos,
    camStartLook: startRes.camLook,
    ...(safeCamVia ? { camVia: safeCamVia } : {}),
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
