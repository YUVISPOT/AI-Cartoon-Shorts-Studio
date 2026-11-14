import type {
  CharacterDef,
  EnvironmentBiome,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
} from '../shared/types';
import { groundAt } from './terrain';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Returns true if the cast list only contains untouched initial blank-project defaults.
 */
export function isPlaceholderCharacterList(characters: CharacterDef[]): boolean {
  if (!characters.length) return true;
  return characters.every(
    (c) =>
      (c.id === 'hero' && c.name === 'Lead Character') ||
      (c.id === 'companion' && c.name === 'Supporting Character')
  );
}

/**
 * Biome safe stage anchors where characters are guaranteed visible and unobstructed.
 */
export function getBiomeStageAnchor(biome: EnvironmentBiome): [number, number] {
  switch (biome) {
    case 'mountain_village':
      return [0, 38];
    case 'town_square':
      return [0, 18];
    case 'bridge_river':
      return [0, 4];
    case 'castle_cliff':
      return [0, 12];
    case 'desert_dunes':
      return [0, 12];
    case 'lab_workshop':
      return [0, 4];
    default:
      return [0, 12];
  }
}

/**
 * Keeps an actor's (x, z) coordinates outside biome obstacles, walls, fountains, and river water.
 */
export function sanitizeActorPosition(x: number, z: number, biome: EnvironmentBiome): [number, number] {
  let ax = Number.isFinite(x) ? x : 0;
  let az = Number.isFinite(z) ? z : getBiomeStageAnchor(biome)[1];

  if (biome === 'town_square') {
    // Keep within cobblestone square clear of perimeter townhouses (x=±11, z=-20)
    ax = clamp(ax, -7.8, 7.8);
    az = clamp(az, -14, 38);
    // Stone fountain centered at (0, 8) with outer rim radius ~3.6m
    const dx = ax - 0;
    const dz = az - 8;
    const d = Math.hypot(dx, dz);
    if (d < 4.35) {
      if (d < 0.01) {
        ax = 0;
        az = 12.6;
      } else {
        const s = 4.35 / d;
        ax = dx * s;
        az = 8 + dz * s;
      }
    }
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'lab_workshop') {
    // Walls at x=±16, z=-12; front opens to camera z > 0. Bench spans x=[-3.5..3.5], z=[-3.7..-1.3]
    ax = clamp(ax, -11.5, 11.5);
    az = clamp(az, -9.5, 18.0);
    if (Math.abs(ax) < 4.15 && az > -4.35 && az < -0.65) {
      // Push to the front side of workbench (z=-0.45) facing camera, unless already behind it
      az = az < -2.6 ? -4.55 : -0.45;
    }
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'bridge_river') {
    // Wooden deck: x in [-2.4, 2.4], z in [-16.8, 16.8] with side rails at ±2.55.
    // Banks at |z| >= 18.2
    az = clamp(az, -40, 40);
    if (Math.abs(az) < 18.0) {
      ax = clamp(ax, -1.75, 1.75);
    } else {
      ax = clamp(ax, -14, 14);
    }
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'castle_cliff') {
    // Keep/towers occupy z <= -18. Courtyard extends from z=-16 to +44
    ax = clamp(ax, -14, 14);
    az = clamp(az, -15.5, 42);
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'mountain_village') {
    // Either inside the mountain notch (|x| <= 2.8 when z in [-24, 24]) or on the open village plateau (z >= 25)
    az = clamp(az, -24, 78);
    if (az < 24) {
      ax = clamp(ax, -2.8, 2.8);
    } else {
      ax = clamp(ax, -22, 22);
    }
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  // desert_dunes
  ax = clamp(ax, -22, 22);
  az = clamp(az, -20, 44);
  return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
}

function sampleMaxGround(x: number, z: number, terrP: number, biome: EnvironmentBiome): number {
  let gy = groundAt(x, z, terrP, biome);
  const r = 0.65;
  for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
    const h = groundAt(x + dx, z + dz, terrP, biome);
    if (h > gy) gy = h;
  }
  return gy;
}

function avoidCameraObstacles(
  cx: number,
  cy: number,
  cz: number,
  biome: EnvironmentBiome,
  terrP: number,
  targetLook?: [number, number, number]
): [number, number, number] {
  if (biome === 'town_square') {
    // Stone fountain centered at (0, 8), radius ~3.6m, height ~2.4m
    const dx = cx;
    const dz = cz - 8;
    const d = Math.hypot(dx, dz);
    if (d < 4.45 && cy < 3.4) {
      const s = d > 0.01 ? 4.45 / d : 1;
      cx = d > 0.01 ? dx * s : 0;
      cz = d > 0.01 ? 8 + dz * s : 12.6;
    }
    // Perimeter houses along x <= -8 / x >= 8 and z <= -17
    if (cy < 4.8 && cz > -23 && cz < 27 && Math.abs(cx) > 7.9) {
      cx = Math.sign(cx) * 7.9;
    }
    // Streetlamp posts along plaza outer sidewalk edges (x = ±6.8)
    if (cy < 3.8) {
      for (const [lx, lz] of [[-6.8, 16], [6.8, 16], [-6.8, 0], [6.8, 0], [-6.8, 30], [6.8, 30]] as const) {
        const pdx = cx - lx;
        const pdz = cz - lz;
        const pd = Math.hypot(pdx, pdz);
        if (pd < 1.1) {
          const ps = pd > 0.01 ? 1.1 / pd : 1;
          cx = pd > 0.01 ? lx + pdx * ps : lx + (lx < 0 ? 1.1 : -1.1);
          cz = pd > 0.01 ? lz + pdz * ps : lz;
        }
      }
    }
  } else if (biome === 'lab_workshop') {
    // Workbench at x in [-3.5..3.5], z in [-3.7..-1.3], top height ~1.2m (coil ~2.9m at (-2,-2.5))
    if (Math.abs(cx) < 4.35 && cz > -4.45 && cz < -0.55 && cy < 2.6) {
      cz = cz < -2.5 ? -4.55 : -0.45;
    }
  } else if (biome === 'bridge_river') {
    // Bridge side rails at x = ±2.55 (top y = 2.53) and piers at x = ±2.3 for |z| <= 17.5
    const lookingOnBridge = targetLook ? Math.abs(targetLook[0]) < 2.35 && Math.abs(targetLook[2]) < 17.5 : true;
    if (Math.abs(cz) < 17.5 && Math.abs(cx) > 1.9 && Math.abs(cx) < 3.2 && cy < 3.2) {
      cx = Math.sign(cx) * (Math.abs(cx) < 2.55 ? 1.85 : 3.25);
    }
    // Keep cameras outside the railing clear above the 2.53m railing & piers when looking onto the bridge
    if (lookingOnBridge && Math.abs(cz) < 19 && Math.abs(cx) >= 2.25 && cy < 3.45) {
      cy = 3.45;
    }
  }
  const minY = sampleMaxGround(cx, cz, terrP, biome) + 0.78;
  if (cy < minY) cy = minY;
  return [cx, cy, cz];
}

function clampCameraPoint(
  pos: [number, number, number],
  targetLook: [number, number, number],
  biome: EnvironmentBiome,
  terrP: number,
  fovDeg = 40,
  minPortraitDist = 2.4,
  floorMin = 2.4
): [number, number, number] {
  let [cx, cy, cz] = pos.map((n, i) => (Number.isFinite(n) ? n : i === 1 ? 2.2 : 12)) as [number, number, number];

  if (biome === 'lab_workshop') {
    cx = clamp(cx, -13.6, 13.6);
    cz = clamp(cz, -10.2, 21.5);
    cy = clamp(cy, 0.78, 9.5);
  } else if (biome === 'castle_cliff') {
    cx = clamp(cx, -45, 45);
    cz = clamp(cz, -16.2, 65);
    cy = clamp(cy, 0.78, 42);
  } else {
    cx = clamp(cx, -80, 80);
    cz = clamp(cz, -75, 110);
    cy = clamp(cy, 0.78, 48);
  }

  // Never let camera sink underground or clip into sloped terrain triangles
  [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);

  // Keep safe distance for both near-plane clearance AND 9:16 vertical portrait framing
  const dx = cx - targetLook[0];
  const dy = cy - targetLook[1];
  const dz = cz - targetLook[2];
  const dist = Math.hypot(dx, dy, dz);
  const reqMinDist = Math.max(floorMin, Math.min(biome === 'lab_workshop' ? 14.5 : 26, minPortraitDist * (40 / Math.max(22, fovDeg))));
  if (dist < reqMinDist) {
    const ux = dist > 0.01 ? dx / dist : 0;
    const uy = dist > 0.01 ? dy / dist : 0.22;
    const uz = dist > 0.01 ? dz / dist : 1;
    const safeDist = reqMinDist;
    cx = targetLook[0] + ux * safeDist;
    cy = targetLook[1] + uy * safeDist;
    cz = targetLook[2] + uz * safeDist;
    if (biome === 'lab_workshop') {
      cx = clamp(cx, -13.6, 13.6);
      cz = clamp(cz, -10.2, 21.5);
    }
    [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);
  } else if (dist > 65) {
    const s = 48 / dist;
    cx = targetLook[0] + dx * s;
    cy = targetLook[1] + dy * s;
    cz = targetLook[2] + dz * s;
    [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);
  }

  return [Number(cx.toFixed(2)), Number(cy.toFixed(2)), Number(cz.toFixed(2))];
}

function requiredPortraitDist(
  pts: [number, number][],
  camPos: [number, number, number],
  look: [number, number, number],
  fovDeg: number
): number {
  if (!pts.length) return 3.2;
  const fx = look[0] - camPos[0];
  const fz = look[2] - camPos[2];
  const fl = Math.hypot(fx, fz) || 1;
  // Right unit vector on XZ plane perpendicular to camera forward
  const rx = -fz / fl;
  const rz = fx / fl;
  let maxAbsH = 0;
  for (const [px, pz] of pts) {
    const proj = Math.abs((px - look[0]) * rx + (pz - look[2]) * rz);
    if (proj > maxAbsH) maxAbsH = proj;
  }
  const halfTanH = 0.5625 * Math.tan((Math.max(24, fovDeg) * Math.PI) / 360);
  // Leave ~0.9m margin past outermost actor center (works for off-center single actors too)
  return Math.max(3.0, (maxAbsH + 0.9) / Math.max(0.12, halfTanH));
}

function sanitizeLookPoint(
  look: [number, number, number],
  actorCentroid: [number, number, number],
  biome: EnvironmentBiome,
  maxOffsetXZ = 4.2,
  maxOffsetUp = 1.35
): [number, number, number] {
  let [lx, ly, lz] = look.map((n, i) => (Number.isFinite(n) ? n : actorCentroid[i])) as [number, number, number];
  const distToActors = Math.hypot(lx - actorCentroid[0], lz - actorCentroid[2]);
  // Pull aim back onto active cast whenever camera look drifts too far off-target in 9:16 frame
  if (distToActors > maxOffsetXZ) {
    const keep = Math.min(2.2, maxOffsetXZ * 0.55);
    lx = actorCentroid[0] + (lx - actorCentroid[0]) * (keep / distToActors);
    lz = actorCentroid[2] + (lz - actorCentroid[2]) * (keep / distToActors);
  }
  ly = clamp(ly, Math.max(0.35, actorCentroid[1] - 0.45), actorCentroid[1] + maxOffsetUp);
  if (biome === 'lab_workshop') {
    lx = clamp(lx, -12, 12);
    lz = clamp(lz, -10, 18);
  }
  return [Number(lx.toFixed(2)), Number(ly.toFixed(2)), Number(lz.toFixed(2))];
}

export function resolveActorCharacterId(
  rawId: string | undefined,
  characters: CharacterDef[],
  fallbackIdx = 0
): string {
  if (!characters.length) return rawId || 'hero';
  if (rawId) {
    const byId = characters.find((c) => c.id === rawId);
    if (byId) return byId.id;
    const norm = rawId.trim().toLowerCase();
    const byName = characters.find(
      (c) => c.name.trim().toLowerCase() === norm || c.id.trim().toLowerCase() === norm
    );
    if (byName) return byName.id;
  }
  return characters[fallbackIdx % characters.length].id;
}

export function sanitizeShotSpec(
  shot: ShotSpec,
  characters: CharacterDef[],
  defaultBiome: EnvironmentBiome
): ShotSpec {
  const biome = shot.environment || defaultBiome || 'town_square';
  const terrP = shot.terrainProgress ?? 0;
  const anchor = getBiomeStageAnchor(biome);

  let actors: ShotActorPlacement[] = (shot.actors || []).map((a, idx) => {
    const [sx, sz] = sanitizeActorPosition(a.x, a.z, biome);
    let moveToX = a.moveToX;
    let moveToZ = a.moveToZ;
    if (moveToX !== undefined || moveToZ !== undefined) {
      const [mx, mz] = sanitizeActorPosition(moveToX ?? sx, moveToZ ?? sz, biome);
      moveToX = mx;
      moveToZ = mz;
    }
    return {
      ...a,
      characterId: resolveActorCharacterId(a.characterId, characters, idx),
      x: sx,
      z: sz,
      moveToX,
      moveToZ,
    };
  });

  // Never leave a shot completely devoid of characters when cast exists
  if (!actors.length && characters.length) {
    const [ax, az] = sanitizeActorPosition(anchor[0], anchor[1], biome);
    actors = [
      {
        characterId: characters[0].id,
        view: 'front',
        x: ax,
        z: az,
        mode: 'stand',
        expression: 'calm',
      },
    ];
  }

  // Spread overlapping actors apart cleanly so two characters don't stack on top of each other
  for (let i = 1; i < actors.length; i++) {
    for (let j = 0; j < i; j++) {
      const dx = actors[i].x - actors[j].x;
      const dz = actors[i].z - actors[j].z;
      if (Math.hypot(dx, dz) < 1.1) {
        const [nx, nz] = sanitizeActorPosition(actors[i].x + (i % 2 === 0 ? 1.5 : -1.5), actors[i].z + 0.4, biome);
        actors[i].x = nx;
        actors[i].z = nz;
      }
    }
  }

  // Lower eye-level aim target when the visible cast consists strictly of short quadrupeds/animals
  const LOW_SPECIES = new Set(['pig', 'frog', 'duck']);
  const charById = new Map(characters.map((c) => [c.id, c]));
  const allLowAnimals =
    actors.length > 0 &&
    actors.every((a) => LOW_SPECIES.has(charById.get(a.characterId)?.outfit?.species || ''));
  const targetH = allLowAnimals ? 0.65 : 1.15;

  // Compute start & end actor centroids for camera look validation
  const startCentroidX = actors.reduce((s, a) => s + a.x, 0) / Math.max(1, actors.length);
  const startCentroidZ = actors.reduce((s, a) => s + a.z, 0) / Math.max(1, actors.length);
  const startCentroidY = groundAt(startCentroidX, startCentroidZ, terrP, biome) + targetH;

  const endCentroidX = actors.reduce((s, a) => s + (a.moveToX ?? a.x), 0) / Math.max(1, actors.length);
  const endCentroidZ = actors.reduce((s, a) => s + (a.moveToZ ?? a.z), 0) / Math.max(1, actors.length);
  const endCentroidY = groundAt(endCentroidX, endCentroidZ, terrP, biome) + targetH;

  const maxLookOffset = actors.length <= 1 ? 1.8 : 4.2;
  const maxLookUp = allLowAnimals ? 0.45 : 1.35;
  const camStartLook = sanitizeLookPoint(
    shot.camStartLook,
    [startCentroidX, startCentroidY, startCentroidZ],
    biome,
    maxLookOffset,
    maxLookUp
  );
  const camEndLook = sanitizeLookPoint(
    shot.camEndLook,
    [endCentroidX, endCentroidY, endCentroidZ],
    biome,
    maxLookOffset,
    maxLookUp
  );

  const fovStart = clamp(shot.fovStart || 40, 24, 62);
  const fovEnd = clamp(shot.fovEnd || 38, 24, 62);

  const angleStr = (shot.cameraAngle || '').toLowerCase();
  const isCloseUp = angleStr.includes('close') || angleStr.includes('detail');
  const isWide = angleStr.includes('wide') || angleStr.includes('establish') || angleStr.includes('aerial');
  const floorMin = isCloseUp ? 1.8 : isWide ? 4.2 : 2.4;

  // Check start, mid-path, and end positions so walking actors don't clip out of the vertical 9:16 edges mid-shot
  const midCamPos: [number, number, number] = [
    (shot.camStartPos[0] + shot.camEndPos[0]) * 0.5,
    (shot.camStartPos[1] + shot.camEndPos[1]) * 0.5,
    (shot.camStartPos[2] + shot.camEndPos[2]) * 0.5,
  ];
  const midCamLook: [number, number, number] = [
    (camStartLook[0] + camEndLook[0]) * 0.5,
    (camStartLook[1] + camEndLook[1]) * 0.5,
    (camStartLook[2] + camEndLook[2]) * 0.5,
  ];
  const midDistReq = requiredPortraitDist(
    actors.map((a) => [((a.x + (a.moveToX ?? a.x)) * 0.5), ((a.z + (a.moveToZ ?? a.z)) * 0.5)]),
    midCamPos,
    midCamLook,
    (fovStart + fovEnd) * 0.5
  );

  const minDStart = Math.max(
    requiredPortraitDist(
      actors.map((a) => [a.x, a.z]),
      shot.camStartPos,
      camStartLook,
      fovStart
    ),
    midDistReq * 0.9
  );
  const minDEnd = Math.max(
    requiredPortraitDist(
      actors.map((a) => [a.moveToX ?? a.x, a.moveToZ ?? a.z]),
      shot.camEndPos,
      camEndLook,
      fovEnd
    ),
    midDistReq * 0.9
  );

  const camStartPos = clampCameraPoint(shot.camStartPos, camStartLook, biome, terrP, fovStart, minDStart, floorMin);
  let camEndPos = clampCameraPoint(shot.camEndPos, camEndLook, biome, terrP, fovEnd, minDEnd, floorMin);
  const camVia = shot.camVia
    ? clampCameraPoint(shot.camVia, midCamLook, biome, terrP, (fovStart + fovEnd) * 0.5, Math.min(minDStart, minDEnd), floorMin)
    : undefined;

  // If the director chose a static locked-off camera, maintain stillness without forced drift
  if (shot.cameraMovement === 'static') {
    camEndPos = [...camStartPos];
  } else if (
    Math.hypot(
      camEndPos[0] - camStartPos[0],
      camEndPos[1] - camStartPos[1],
      camEndPos[2] - camStartPos[2]
    ) < 0.25
  ) {
    camEndPos = clampCameraPoint(
      [camStartPos[0] + 0.45, camStartPos[1], camStartPos[2] + 0.65],
      camEndLook,
      biome,
      terrP,
      fovEnd,
      minDEnd,
      floorMin
    );
  }

  return {
    ...shot,
    environment: biome,
    camStartLook,
    camEndLook,
    camStartPos,
    camEndPos,
    camVia,
    fovStart,
    fovEnd,
    actors,
  };
}

export function sanitizeShotPlan(plan: ShotPlan): ShotPlan {
  const biome = plan.biome || 'town_square';
  return {
    ...plan,
    biome,
    shots: (plan.shots || []).map((s) => sanitizeShotSpec(s, plan.characters || [], biome)),
  };
}
