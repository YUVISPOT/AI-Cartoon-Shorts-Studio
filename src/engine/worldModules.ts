import type {
  EnvironmentBiome,
  SceneObjectKind,
  SceneObjectPlacement,
  ShotActorPlacement,
} from '../shared/types';
import { sanitizeActorPosition } from './sceneSanitizer';
import { groundAt } from './terrain';

export interface WorldObstacle {
  id: string;
  kind: SceneObjectKind | 'biome_structure' | 'biome_wall' | 'biome_tree';
  x: number;
  z: number;
  radius: number;
  halfW: number;
  halfD: number;
  height: number;
  interactive?: 'cart' | 'door' | 'seat' | 'pickup';
  seatY?: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Returns deterministic obstacle volumes for static architectural & natural elements in each biome.
 */
export function getBiomeStaticObstacles(biome: EnvironmentBiome): WorldObstacle[] {
  if (biome === 'town_square') {
    const out: WorldObstacle[] = [
      { id: 'fountain_center', kind: 'biome_structure', x: 0, z: 8, radius: 3.7, halfW: 3.7, halfD: 3.7, height: 2.5 },
    ];
    for (const [lx, lz] of [[-6.8, 16], [6.8, 16], [-6.8, 0], [6.8, 0], [-6.8, 30], [6.8, 30]] as const) {
      out.push({ id: `lamp_${lx}_${lz}`, kind: 'biome_structure', x: lx, z: lz, radius: 0.45, halfW: 0.4, halfD: 0.4, height: 3.2 });
    }
    return out;
  }
  if (biome === 'lab_workshop') {
    return [
      { id: 'workshop_bench', kind: 'biome_structure', x: 0, z: -2.5, radius: 3.6, halfW: 3.55, halfD: 1.25, height: 1.2 },
    ];
  }
  if (biome === 'island_coast') {
    return [
      [-17, 16], [17, 15], [-19, 2], [19, 3], [-14, -7], [15, -6], [-8, 22], [9, 22],
    ].map(([tx, tz], i) => ({
      id: `coast_tree_${i}`,
      kind: 'biome_tree' as const,
      x: tx,
      z: tz,
      radius: 1.3,
      halfW: 1.2,
      halfD: 1.2,
      height: 5.5,
    }));
  }
  if (biome === 'castle_cliff') {
    return [
      { id: 'castle_keep', kind: 'biome_wall', x: 0, z: -22, radius: 9.0, halfW: 12.0, halfD: 4.5, height: 14.0 },
    ];
  }
  if (biome === 'supermarket') {
    return [
      { id: 'supermarket_aisle_left', kind: 'biome_wall', x: -6.2, z: 3.0, radius: 3.6, halfW: 0.72, halfD: 5.5, height: 2.35 },
      { id: 'supermarket_aisle_right', kind: 'biome_wall', x: 6.2, z: 3.0, radius: 3.6, halfW: 0.72, halfD: 5.5, height: 2.35 },
    ];
  }
  if (biome === 'highway_gas_station') {
    return [
      { id: 'station_canopy_pillar_l', kind: 'biome_structure', x: -2.6, z: -3.2, radius: 0.5, halfW: 0.4, halfD: 0.4, height: 3.8 },
      { id: 'station_canopy_pillar_r', kind: 'biome_structure', x: 2.6, z: -3.2, radius: 0.5, halfW: 0.4, halfD: 0.4, height: 3.8 },
    ];
  }
  if (biome === 'historic_street') {
    return [
      { id: 'street_facades_left', kind: 'biome_wall', x: -12.5, z: -12, radius: 3.0, halfW: 2.5, halfD: 55, height: 12.0 },
      { id: 'street_facades_right', kind: 'biome_wall', x: 12.5, z: -12, radius: 3.0, halfW: 2.5, halfD: 55, height: 12.0 },
    ];
  }
  return [];
}

/**
 * Extracts spatial & interactive footprints from placed SceneObjects.
 */
export function extractSceneObjectObstacles(
  sceneObjects: ReadonlyArray<SceneObjectPlacement> = []
): WorldObstacle[] {
  const out: WorldObstacle[] = [];
  for (let i = 0; i < sceneObjects.length; i++) {
    const o = sceneObjects[i];
    if (o.carriedByActorId) continue; // Carried object is in hand, not a ground obstacle
    const s = o.scale ?? 1;
    let halfW = 0.65 * s;
    let halfD = 0.65 * s;
    let height = 1.2 * s;
    let interactive: WorldObstacle['interactive'];
    let seatY: number | undefined;

    switch (o.kind) {
      case 'desk':
      case 'table':
        halfW = 1.15 * s;
        halfD = 0.65 * s;
        height = 1.0 * s;
        break;
      case 'tent':
      case 'camp':
        halfW = 1.55 * s;
        halfD = 1.65 * s;
        height = 2.3 * s;
        break;
      case 'tree':
      case 'boulder':
        halfW = 1.05 * s;
        halfD = 1.05 * s;
        height = 2.8 * s;
        break;
      case 'crate':
        halfW = 0.55 * s;
        halfD = 0.55 * s;
        height = 1.0 * s;
        break;
      case 'cart':
      case 'shopping_cart':
        halfW = 0.55 * s;
        halfD = 0.78 * s;
        height = 1.05 * s;
        interactive = 'cart';
        break;
      case 'shelf':
        halfW = 2.15 * s;
        halfD = 0.58 * s;
        height = 2.25 * s;
        break;
      case 'checkout_counter':
        halfW = 1.65 * s;
        halfD = 0.65 * s;
        height = 1.05 * s;
        break;
      case 'door':
        halfW = 0.85 * s;
        halfD = 0.25 * s;
        height = 2.45 * s;
        interactive = 'door';
        break;
      case 'chair':
        halfW = 0.38 * s;
        halfD = 0.38 * s;
        height = 0.95 * s;
        interactive = 'seat';
        seatY = 0.48 * s;
        break;
      case 'bench':
        halfW = 1.05 * s;
        halfD = 0.42 * s;
        height = 0.95 * s;
        interactive = 'seat';
        seatY = 0.46 * s;
        break;
      case 'pickup_item':
        halfW = 0.25 * s;
        halfD = 0.25 * s;
        height = 0.35 * s;
        interactive = 'pickup';
        break;
      case 'cannon':
        halfW = 0.75 * s;
        halfD = 1.0 * s;
        height = 1.0 * s;
        break;
      case 'warship':
      case 'boat':
        halfW = (o.kind === 'warship' ? 2.2 : 1.0) * s;
        halfD = (o.kind === 'warship' ? 6.2 : 2.2) * s;
        height = (o.kind === 'warship' ? 7.5 : 3.2) * s;
        break;
      case 'gas_station':
        halfW = 3.8 * s;
        halfD = 2.6 * s;
        height = 4.2 * s;
        break;
      case 'fuel_pump':
        halfW = 0.6 * s;
        halfD = 0.45 * s;
        height = 1.9 * s;
        break;
      case 'car_sedan':
      case 'police_car':
        halfW = 1.05 * s;
        halfD = 2.25 * s;
        height = 1.55 * s;
        break;
      case 'streetlight':
        halfW = 0.35 * s;
        halfD = 0.35 * s;
        height = 4.6 * s;
        break;
      case 'historic_building':
        halfW = 3.5 * s;
        halfD = 3.2 * s;
        height = 10.5 * s;
        break;
      case 'eiffel_tower':
        halfW = 3.2 * s;
        halfD = 3.2 * s;
        height = 22.5 * s;
        break;
      case 'train':
        halfW = 1.15 * s;
        halfD = 3.2 * s;
        height = 2.6 * s;
        break;
      case 'hotel_facade':
        halfW = 3.2 * s;
        halfD = 1.6 * s;
        height = 6.2 * s;
        break;
      case 'payphone':
      case 'trash_bin':
        halfW = 0.42 * s;
        halfD = 0.42 * s;
        height = 1.7 * s;
        break;
      case 'barricade':
        halfW = 1.15 * s;
        halfD = 0.4 * s;
        height = 1.1 * s;
        break;
      case 'banner':
        halfW = 0.35 * s;
        halfD = 0.35 * s;
        height = 3.8 * s;
        break;
      case 'custom_3d':
      case 'generated_prop':
        if (o.modelSpec) {
          halfW = Math.max(0.28, o.modelSpec.boundsHalfW || 0.7) * s;
          halfD = Math.max(0.28, o.modelSpec.boundsHalfD || 0.7) * s;
          height = Math.max(0.4, o.modelSpec.boundsHeight || 1.2) * s;
          if (o.modelSpec.interaction && o.modelSpec.interaction !== 'none' && o.modelSpec.interaction !== 'focal') {
            interactive = o.modelSpec.interaction;
          }
          if (o.modelSpec.seatY !== undefined) {
            seatY = o.modelSpec.seatY * s;
          }
        }
        break;
      default:
        break;
    }

    const rotatedQuarter = Math.abs(Math.sin(o.rotY || 0)) > 0.7;
    const effHalfW = rotatedQuarter ? halfD : halfW;
    const effHalfD = rotatedQuarter ? halfW : halfD;

    out.push({
      id: o.id || `${o.kind}_${i}`,
      kind: o.kind,
      x: o.x,
      z: o.z,
      radius: Math.max(effHalfW, effHalfD),
      halfW: effHalfW,
      halfD: effHalfD,
      height,
      interactive,
      seatY,
    });
  }
  return out;
}

/**
 * Finds a collision-free placement position for a new scene object near candidate (x, z).
 */
export function placeObjectCollisionFree(
  candidate: SceneObjectPlacement,
  existingObjects: ReadonlyArray<SceneObjectPlacement>,
  biome: EnvironmentBiome,
  terrP = 0
): SceneObjectPlacement {
  const isWater = candidate.kind === 'warship' || candidate.kind === 'boat';
  if (isWater || candidate.kind === 'eiffel_tower') {
    return { ...candidate, y: candidate.y ?? (isWater ? 0.05 : Number(groundAt(candidate.x, candidate.z, terrP, biome).toFixed(3))) };
  }
  const obstacles = [...getBiomeStaticObstacles(biome), ...extractSceneObjectObstacles(existingObjects)];
  const rad =
    candidate.kind === 'bench' || candidate.kind === 'cart' || candidate.kind === 'shopping_cart'
      ? 1.0
      : candidate.kind === 'shelf' || candidate.kind === 'checkout_counter'
      ? 1.6
      : 0.75;

  let bestX = candidate.x;
  let bestZ = candidate.z;
  const collides = (tx: number, tz: number) =>
    obstacles.some((ob) => {
      if (ob.id === candidate.id) return false;
      if (candidate.kind === 'train' && ob.kind === 'train_track') return false;
      if (candidate.kind === 'train_track' && (ob.kind === 'train' || ob.kind === 'train_track')) return false;
      return Math.hypot(tx - ob.x, tz - ob.z) < ob.radius + rad * 0.75;
    });

  if (collides(bestX, bestZ)) {
    for (let ring = 1; ring <= 6; ring++) {
      let placed = false;
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const [cx, cz] = sanitizeActorPosition(
          candidate.x + Math.cos(ang) * ring * 1.15,
          candidate.z + Math.sin(ang) * ring * 1.15,
          biome
        );
        if (!collides(cx, cz)) {
          bestX = cx;
          bestZ = cz;
          placed = true;
          break;
        }
      }
      if (placed) break;
    }
  } else {
    [bestX, bestZ] = sanitizeActorPosition(bestX, bestZ, biome);
  }

  return {
    ...candidate,
    x: Number(bestX.toFixed(2)),
    z: Number(bestZ.toFixed(2)),
    y: candidate.y ?? Number(groundAt(bestX, bestZ, terrP, biome).toFixed(3)),
  };
}

/**
 * Obstacle-avoidance path steering on the XZ plane. Returns 2-4 waypoints bypassing blocking obstacles.
 */
export function steerAroundObstacles(
  startX: number,
  startZ: number,
  endX: number,
  endZ: number,
  obstacles: ReadonlyArray<WorldObstacle>,
  actorRadius = 0.45,
  ignoreObstacleIds?: Set<string>
): [number, number][] {
  const dx = endX - startX;
  const dz = endZ - startZ;
  const segLen = Math.hypot(dx, dz);
  if (segLen < 0.25 || obstacles.length === 0) {
    return [[startX, startZ], [endX, endZ]];
  }

  const ux = dx / segLen;
  const uz = dz / segLen;
  const perpX = -uz;
  const perpZ = ux;

  let blocking: { ob: WorldObstacle; proj: number; signedLat: number; clearance: number } | null = null;
  for (const ob of obstacles) {
    if (ignoreObstacleIds?.has(ob.id)) continue;
    // Skip interactive seat/pickup/cart if the path intentionally ends right next to it
    if (ob.interactive && Math.hypot(endX - ob.x, endZ - ob.z) < ob.radius + 0.9) continue;

    const ox = ob.x - startX;
    const oz = ob.z - startZ;
    const proj = ox * ux + oz * uz;
    if (proj <= 0.15 || proj >= segLen - 0.15) continue;
    const signedLat = ox * perpX + oz * perpZ;
    const clearance = ob.radius + actorRadius + 0.35;
    if (Math.abs(signedLat) < clearance) {
      if (!blocking || proj < blocking.proj) {
        blocking = { ob, proj, signedLat, clearance };
      }
    }
  }

  if (!blocking) {
    return [[startX, startZ], [endX, endZ]];
  }

  // Pick left/right tangent detour away from obstacle center
  const side = blocking.signedLat >= 0 ? -1 : 1;
  const midX = blocking.ob.x + perpX * side * blocking.clearance;
  const midZ = blocking.ob.z + perpZ * side * blocking.clearance;

  return [
    [startX, startZ],
    [midX, midZ],
    [endX, endZ],
  ];
}

/** Evaluates a piecewise-smoothed 2D waypoint polyline at u in [0, 1]. */
export function sampleSteeredPath(waypoints: [number, number][], u: number): {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  totalDist: number;
} {
  if (waypoints.length <= 1) {
    const p = waypoints[0] || [0, 0];
    return { x: p[0], z: p[1], dirX: 0, dirZ: -1, totalDist: 0 };
  }
  const cum: number[] = [0];
  for (let i = 1; i < waypoints.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(waypoints[i][0] - waypoints[i - 1][0], waypoints[i][1] - waypoints[i - 1][1]));
  }
  const totalDist = cum[cum.length - 1];
  if (totalDist < 1e-4) {
    return { x: waypoints[0][0], z: waypoints[0][1], dirX: 0, dirZ: -1, totalDist: 0 };
  }

  if (waypoints.length === 3) {
    // Quadratic Bezier smoothing around detour waypoint so actor steers cleanly outside obstacle clearance
    const t = clamp(u, 0, 1);
    const omt = 1 - t;
    const p0 = waypoints[0];
    const p1 = waypoints[1];
    const p2 = waypoints[2];
    const cdx = p2[0] - p0[0];
    const cdz = p2[1] - p0[1];
    const cLen = Math.hypot(cdx, cdz) || 1;
    const cux = cdx / cLen;
    const cuz = cdz / cLen;
    const proj = clamp(((p1[0] - p0[0]) * cux + (p1[1] - p0[1]) * cuz) / cLen, 0.2, 0.8);
    const weightAtApex = Math.max(0.32, 2 * proj * (1 - proj));
    const chordAtProjX = p0[0] + cdx * proj;
    const chordAtProjZ = p0[1] + cdz * proj;
    const latX = p1[0] - chordAtProjX;
    const latZ = p1[1] - chordAtProjZ;
    const ctrlX = chordAtProjX + latX / weightAtApex;
    const ctrlZ = chordAtProjZ + latZ / weightAtApex;
    const x = omt * omt * p0[0] + 2 * omt * t * ctrlX + t * t * p2[0];
    const z = omt * omt * p0[1] + 2 * omt * t * ctrlZ + t * t * p2[1];
    const tx = 2 * omt * (ctrlX - p0[0]) + 2 * t * (p2[0] - ctrlX);
    const tz = 2 * omt * (ctrlZ - p0[1]) + 2 * t * (p2[1] - ctrlZ);
    const tl = Math.hypot(tx, tz) || 1;
    return { x, z, dirX: tx / tl, dirZ: tz / tl, totalDist };
  }

  const targetD = clamp(u, 0, 1) * totalDist;
  for (let i = 1; i < waypoints.length; i++) {
    if (targetD <= cum[i] || i === waypoints.length - 1) {
      const segStart = cum[i - 1];
      const segD = Math.max(1e-4, cum[i] - segStart);
      const localT = clamp((targetD - segStart) / segD, 0, 1);
      const ax = waypoints[i - 1][0];
      const az = waypoints[i - 1][1];
      const bx = waypoints[i][0];
      const bz = waypoints[i][1];
      const dl = Math.hypot(bx - ax, bz - az) || 1;
      return {
        x: ax + (bx - ax) * localT,
        z: az + (bz - az) * localT,
        dirX: (bx - ax) / dl,
        dirZ: (bz - az) / dl,
        totalDist,
      };
    }
  }
  return { x: waypoints[0][0], z: waypoints[0][1], dirX: 0, dirZ: -1, totalDist };
}

export interface ActorInteractionResolution {
  targetX?: number;
  targetZ?: number;
  interactionProgress: number;
  interactionKind?: 'pickup' | 'push_cart' | 'open_door' | 'sit_on' | 'talk_to' | 'interact';
  objectId?: string;
  hasCarriedObject: boolean;
  seatHeight?: number;
  overrideMode?: ShotActorPlacement['mode'];
  doorOpenProgress?: number;
  cartPos?: { x: number; z: number; rotY: number };
}

/**
 * Resolves scripted object interaction state at normalized shot progress u in [0, 1].
 */
export function resolveActorInteractionState(
  act: ShotActorPlacement,
  sceneObjects: ReadonlyArray<SceneObjectPlacement>,
  u: number,
  actorCurX: number,
  actorCurZ: number,
  actorDirX: number,
  actorDirZ: number
): ActorInteractionResolution {
  const inter = act.interaction;
  const kind =
    inter?.kind ||
    (act.action === 'pickup'
      ? 'pickup'
      : act.action === 'push_cart'
      ? 'push_cart'
      : act.action === 'open_door'
      ? 'open_door'
      : act.action === 'sit_on'
      ? 'sit_on'
      : undefined);

  if (!kind && !act.heldObjectId) {
    return {
      interactionProgress: 0,
      hasCarriedObject: false,
    };
  }

  const startFrac = inter?.startFrac ?? 0.15;
  const endFrac = inter?.endFrac ?? 0.85;
  const localP = clamp((u - startFrac) / Math.max(0.05, endFrac - startFrac), 0, 1);

  const matchObj = (preferredKinds: SceneObjectKind[]) => {
    if (inter?.objectId) {
      return sceneObjects.find((o, i) => (o.id || `${o.kind}_${i}`) === inter.objectId);
    }
    return sceneObjects.find((o) => preferredKinds.includes(o.kind));
  };

  if (kind === 'pickup' || act.heldObjectId) {
    const obj = matchObj(['pickup_item', 'crate', 'document']);
    const objId = inter?.objectId || act.heldObjectId || obj?.id;
    const carried = Boolean(act.heldObjectId) || localP >= 0.3;
    return {
      targetX: obj?.x,
      targetZ: obj?.z,
      interactionProgress: localP,
      interactionKind: kind || 'pickup',
      objectId: objId,
      hasCarriedObject: carried,
    };
  }

  if (kind === 'push_cart') {
    const obj = matchObj(['shopping_cart', 'cart']);
    const objId = inter?.objectId || obj?.id;
    return {
      interactionProgress: localP,
      interactionKind: 'push_cart',
      objectId: objId,
      hasCarriedObject: false,
      overrideMode: 'push',
      cartPos: {
        x: actorCurX + actorDirX * 0.88,
        z: actorCurZ + actorDirZ * 0.88,
        rotY: Math.atan2(actorDirX, actorDirZ),
      },
    };
  }

  if (kind === 'open_door') {
    const obj = matchObj(['door']);
    const objId = inter?.objectId || obj?.id;
    const openProgress = clamp((localP - 0.18) / 0.55, 0, 1);
    return {
      interactionProgress: localP,
      interactionKind: 'open_door',
      objectId: objId,
      hasCarriedObject: false,
      doorOpenProgress: openProgress,
    };
  }

  if (kind === 'sit_on') {
    const obj = matchObj(['chair', 'bench']);
    const objId = inter?.objectId || obj?.id;
    return {
      targetX: obj?.x,
      targetZ: obj?.z,
      interactionProgress: localP,
      interactionKind: 'sit_on',
      objectId: objId,
      hasCarriedObject: false,
      seatHeight: obj?.kind === 'chair' ? 0.48 : 0.46,
      overrideMode: 'sit',
    };
  }

  return {
    interactionProgress: localP,
    interactionKind: kind,
    hasCarriedObject: Boolean(act.heldObjectId),
  };
}
