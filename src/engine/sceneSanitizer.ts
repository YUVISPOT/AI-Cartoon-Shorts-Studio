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
    case 'island_coast':
      return [0, 8];
    case 'supermarket':
      return [0, 6];
    case 'highway_gas_station':
      return [0, 4];
    case 'historic_street':
      return [0, 2];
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

  if (biome === 'supermarket') {
    // Interior walls at x=±14, z=-12..20; flanking aisle shelves at x=±6.2, z in [-2.5, 8.5]
    ax = clamp(ax, -11.8, 11.8);
    az = clamp(az, -10.0, 18.0);
    for (const sx of [-6.2, 6.2]) {
      if (Math.abs(ax - sx) < 1.12 && az > -3.1 && az < 9.1) {
        ax = ax < sx ? sx - 1.15 : sx + 1.15;
      }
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

  if (biome === 'island_coast') {
    // Keep land actors inside the island shoreline (radius ~25m around (0, 6))
    ax = clamp(ax, -22, 22);
    az = clamp(az, -14, 28);
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'highway_gas_station') {
    ax = clamp(ax, -14.5, 14.5);
    az = clamp(az, -12, 22);
    return [Number(ax.toFixed(2)), Number(az.toFixed(2))];
  }

  if (biome === 'historic_street') {
    // Boulevard road & raised sidewalks inside outer facade corridor |x| <= 9.2, z in [-55..32]
    ax = clamp(ax, -9.2, 9.2);
    az = clamp(az, -55, 32);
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

function ensureClearSightline(
  cx: number,
  cy: number,
  cz: number,
  look: [number, number, number],
  biome: EnvironmentBiome,
  terrP: number
): [number, number, number] {
  const [lx, ly, lz] = look;
  let nextX = cx;
  let nextY = cy;
  let nextZ = cz;

  for (const t of [0.22, 0.38, 0.52, 0.68, 0.84]) {
    const px = nextX + (lx - nextX) * t;
    const py = nextY + (ly - nextY) * t;
    const pz = nextZ + (lz - nextZ) * t;

    // 1. Town square stone fountain at (0, 8), rim radius ~3.6m, center column ~2.5m
    if (biome === 'town_square') {
      const fd = Math.hypot(px, pz - 8);
      if (fd < 3.85 && py < 2.75) {
        const directCamY = (2.85 - ly * t) / Math.max(0.28, 1 - t);
        nextY = Math.min(8.5, Math.max(nextY, directCamY));
      }
    }

    // 2. Lab workshop workbench at x in [-3.5..3.5], z in [-3.7..-1.3], top y ~1.2 (coil 2.9)
    if (biome === 'lab_workshop') {
      if (Math.abs(px) < 3.8 && pz > -4.0 && pz < -1.0 && py < 1.35) {
        const liftNeeded = (1.45 - py) / Math.max(0.25, 1 - t);
        nextY = Math.min(9.0, Math.max(nextY, nextY + liftNeeded));
      }
    }

    // 3. Mountain village ridge & island_coast hills / bridge rails: never clip ray through terrain
    const g = groundAt(px, pz, terrP, biome);
    if (py < g + 0.42) {
      const liftNeeded = (g + 0.5 - py) / Math.max(0.25, 1 - t);
      nextY = Math.min(46, Math.max(nextY, nextY + liftNeeded));
    }
  }

  return [nextX, nextY, nextZ];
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
  } else if (biome === 'supermarket') {
    // Flanking supermarket gondola aisle shelves at x = ±6.2, halfW = 0.72, z in [-2.5..8.5]
    for (const sx of [-6.2, 6.2]) {
      if (Math.abs(cx - sx) < 1.15 && cz > -3.1 && cz < 9.1 && cy < 2.7) {
        cx = cx < sx ? sx - 1.18 : sx + 1.18;
      }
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
  } else if (biome === 'island_coast') {
    // Keep cameras clear of perimeter coastal trees & shoreline boulders
    if (cy < 5.2) {
      for (const [tx, tz] of [[-17, 16], [17, 15], [-19, 2], [19, 3], [-14, -7], [15, -6], [-8, 22], [9, 22]] as const) {
        const tdx = cx - tx;
        const tdz = cz - tz;
        const td = Math.hypot(tdx, tdz);
        if (td < 2.6) {
          const ts = td > 0.01 ? 2.6 / td : 1;
          cx = td > 0.01 ? tx + tdx * ts : tx - Math.sign(tx || 1) * 2.6;
          cz = td > 0.01 ? tz + tdz * ts : tz + 2.6;
        }
      }
    }
  } else if (biome === 'historic_street') {
    // Keep camera inside the open boulevard & sidewalk corridor (|x| <= 5.8, facades begin at |x| = 10)
    if (Math.abs(cx) > 5.8) {
      cx = Math.sign(cx) * 5.8;
    }
    cz = clamp(cz, -48, 30);
  }
  const minY = sampleMaxGround(cx, cz, terrP, biome) + 0.78;
  if (cy < minY) cy = minY;
  if (targetLook) {
    [cx, cy, cz] = ensureClearSightline(cx, cy, cz, targetLook, biome, terrP);
  }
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

  if (biome === 'lab_workshop' || biome === 'supermarket') {
    const maxX = biome === 'supermarket' ? 12.6 : 13.6;
    const maxY = biome === 'supermarket' ? 5.4 : 9.5;
    cx = clamp(cx, -maxX, maxX);
    cz = clamp(cz, -10.5, 20.5);
    cy = clamp(cy, 0.78, maxY);
  } else if (biome === 'historic_street') {
    cx = clamp(cx, -5.8, 5.8);
    cz = clamp(cz, -48, 30);
    cy = clamp(cy, 0.85, 9.5);
  } else if (biome === 'castle_cliff') {
    cx = clamp(cx, -45, 45);
    cz = clamp(cz, -16.2, 65);
    cy = clamp(cy, 0.78, 42);
  } else {
    cx = clamp(cx, -80, 80);
    cz = clamp(cz, -75, 110);
    cy = clamp(cy, 0.78, 48);
  }

  // Never let camera sink underground or clip into sloped terrain triangles / obstacles
  [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);

  // Keep safe distance for both near-plane clearance AND 9:16 vertical portrait framing
  const dx = cx - targetLook[0];
  const dy = cy - targetLook[1];
  const dz = cz - targetLook[2];
  const dist = Math.hypot(dx, dy, dz);
  const isIndoorBiome = biome === 'lab_workshop' || biome === 'supermarket';
  const isCorridorBiome = biome === 'historic_street';
  const reqMinDist = Math.max(
    floorMin,
    Math.min(isIndoorBiome ? 14.5 : isCorridorBiome ? 20 : 54, minPortraitDist * (40 / Math.max(22, fovDeg)))
  );
  if (dist < reqMinDist) {
    const ux = dist > 0.01 ? dx / dist : 0;
    const rawUy = dist > 0.01 ? dy / dist : 0.22;
    const uy = isCorridorBiome ? Math.min(rawUy, 0.22) : rawUy;
    const uz = dist > 0.01 ? dz / dist : 1;
    const safeDist = reqMinDist;
    cx = targetLook[0] + ux * safeDist;
    cy = targetLook[1] + uy * safeDist;
    cz = targetLook[2] + uz * safeDist;
    if (isIndoorBiome) {
      const maxX = biome === 'supermarket' ? 12.6 : 13.6;
      cx = clamp(cx, -maxX, maxX);
      cz = clamp(cz, -10.5, 20.5);
    } else if (isCorridorBiome) {
      cx = clamp(cx, -5.8, 5.8);
      cy = clamp(cy, 0.9, 9.0);
      cz = clamp(cz, -42, 24);
    }
    [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);
  } else if (dist > 72) {
    const s = 54 / dist;
    cx = targetLook[0] + dx * s;
    cy = targetLook[1] + dy * s;
    cz = targetLook[2] + dz * s;
    [cx, cy, cz] = avoidCameraObstacles(cx, cy, cz, biome, terrP, targetLook);
  }

  if (isCorridorBiome) {
    cx = clamp(cx, -5.8, 5.8);
    cy = clamp(cy, 0.9, 9.0);
    cz = clamp(cz, -42, 24);
  }

  return [Number(cx.toFixed(2)), Number(cy.toFixed(2)), Number(cz.toFixed(2))];
}

function requiredPortraitDist(
  pts: [number, number][],
  camPos: [number, number, number],
  look: [number, number, number],
  fovDeg: number,
  subjectHeight = 2.0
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
  const halfTanV = Math.tan((Math.max(24, fovDeg) * Math.PI) / 360);
  const halfTanH = 0.5625 * halfTanV;
  // Leave ~0.85m horizontal margin + vertical headroom/subtitle clearance
  const horizReq = (maxAbsH + 0.85) / Math.max(0.12, halfTanH);
  const vertReq = (subjectHeight * 0.52 + 0.45) / Math.max(0.14, halfTanV);
  return Math.max(2.6, horizReq, vertReq);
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
  if (biome === 'lab_workshop' || biome === 'supermarket') {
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
  const safeRaw = typeof rawId === 'string' ? rawId.trim() : '';
  if (!characters.length) return safeRaw || 'hero';
  if (safeRaw) {
    const byId = characters.find((c) => c?.id === safeRaw || c?.id === rawId);
    if (byId?.id) return byId.id;
    const norm = safeRaw.toLowerCase();
    const byName = characters.find(
      (c) =>
        String(c?.name || '').trim().toLowerCase() === norm ||
        String(c?.id || '').trim().toLowerCase() === norm
    );
    if (byName) return byName.id || byName.name || 'hero';
  }
  const fb = characters[fallbackIdx % characters.length];
  return fb?.id || fb?.name || 'hero';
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
        characterId: characters[0]?.id || characters[0]?.name || 'hero',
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

  const angleStr = (shot.cameraAngle || '').toLowerCase();
  const crowdTotal = (shot.crowds || []).reduce((sum, c) => sum + Math.max(0, c.count || 0), 0);
  const isCloseUp = angleStr.includes('close') || angleStr.includes('detail');
  const isMedium = /\bmcu\b/.test(angleStr) || angleStr.includes('medium') || angleStr.includes('two-shot') || angleStr.includes('two shot');
  const isWide =
    !isCloseUp &&
    !isMedium &&
    (angleStr.includes('wide') ||
      angleStr.includes('establish') ||
      angleStr.includes('aerial') ||
      angleStr.includes('panorama') ||
      crowdTotal >= 20 ||
      (shot.sceneObjects || []).some((o) => o.kind === 'warship'));

  // Keep conversational / intimate multi-actor pairs cohesive on the same open plaza side
  // so obstacle pushout (like the town_square fountain at (0, 8)) doesn't split them across 8m+
  if (actors.length >= 2 && !isWide && crowdTotal < 20) {
    const a0 = actors[0];
    for (let i = 1; i < actors.length; i++) {
      const ai = actors[i];
      if (ai.moveToX !== undefined || ai.moveToZ !== undefined) continue;
      const pairDist = Math.hypot(ai.x - a0.x, ai.z - a0.z);
      let crossesFountain = false;
      if (biome === 'town_square') {
        for (const t of [0.25, 0.5, 0.75]) {
          const sx = a0.x + (ai.x - a0.x) * t;
          const sz = a0.z + (ai.z - a0.z) * t;
          if (Math.hypot(sx, sz - 8) < 3.95) {
            crossesFountain = true;
            break;
          }
        }
      }
      if (crossesFountain || pairDist > 6.5) {
        const offsetDir = a0.x >= 0 ? -1 : 1;
        const [cx, cz] = sanitizeActorPosition(a0.x + offsetDir * 1.9 * i, a0.z + 0.15, biome);
        ai.x = cx;
        ai.z = cz;
      }
    }
  }

  // Lower eye-level aim target for short quadrupeds; lift slightly for human close-ups and subtitle safe zone
  const LOW_SPECIES = new Set(['pig', 'frog', 'duck']);
  const charById = new Map(characters.map((c) => [c.id, c]));
  const allLowAnimals =
    actors.length > 0 &&
    actors.every((a) => LOW_SPECIES.has(charById.get(a.characterId)?.outfit?.species || ''));
  const targetH = allLowAnimals ? 0.62 : isCloseUp ? 1.32 : 1.18;
  const subjectHeight = allLowAnimals ? 1.0 : isCloseUp ? 1.1 : 2.15;

  // Compute start & end actor centroids for camera look validation
  const startCentroidX = actors.reduce((s, a) => s + a.x, 0) / Math.max(1, actors.length);
  const startCentroidZ = actors.reduce((s, a) => s + a.z, 0) / Math.max(1, actors.length);
  const startCentroidY = groundAt(startCentroidX, startCentroidZ, terrP, biome) + targetH;

  const endCentroidX = actors.reduce((s, a) => s + (a.moveToX ?? a.x), 0) / Math.max(1, actors.length);
  const endCentroidZ = actors.reduce((s, a) => s + (a.moveToZ ?? a.z), 0) / Math.max(1, actors.length);
  const endCentroidY = groundAt(endCentroidX, endCentroidZ, terrP, biome) + targetH;

  const hasWarships = (shot.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat');
  const isEstablishingShot =
    shot.shotType === 'establishing' ||
    (isWide && shot.shotType !== 'closeup' && shot.shotType !== 'medium' && shot.shotType !== 'two_shot' && shot.shotType !== 'ots' && shot.shotType !== 'reaction');
  const maxLookOffset = hasWarships
    ? 24
    : biome === 'highway_gas_station'
      ? 6.5
      : actors.length <= 1 && !shot.crowds?.length
        ? 1.8
        : 4.6;
  const maxLookUp = allLowAnimals ? 0.42 : 1.35;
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

  let fovStart = clamp(shot.fovStart || 40, 26, 56);
  let fovEnd = clamp(shot.fovEnd || 38, 26, 56);
  const floorMin = isCloseUp || shot.shotType === 'closeup' ? 1.8 : isWide ? 4.2 : 2.4;

  // Ensure signing scenes view from the +Z front side of the desk so signer's face + treaty stay visible
  let rawStartPos: [number, number, number] = [...shot.camStartPos];
  let rawEndPos: [number, number, number] = [...shot.camEndPos];
  const deskObj = (shot.sceneObjects || []).find((o) => o.kind === 'desk');
  const hasSign = actors.some((a) => a.action === 'sign' || a.prop === 'document');
  if (deskObj && hasSign) {
    const minFrontZ = deskObj.z + 2.4;
    if (rawStartPos[2] < minFrontZ) {
      rawStartPos = [deskObj.x + 0.6, Math.max(rawStartPos[1], startCentroidY + 0.9), deskObj.z + 4.4];
    }
    if (rawEndPos[2] < minFrontZ) {
      rawEndPos = [deskObj.x + 0.25, Math.max(rawEndPos[1], endCentroidY + 0.65), deskObj.z + 3.2];
    }
  }

  // Check start, mid-path, and end positions so walking actors, crowds & focused props fit cleanly inside 9:16
  const midCamPos: [number, number, number] = [
    (rawStartPos[0] + rawEndPos[0]) * 0.5,
    (rawStartPos[1] + rawEndPos[1]) * 0.5,
    (rawStartPos[2] + rawEndPos[2]) * 0.5,
  ];
  const midCamLook: [number, number, number] = [
    (camStartLook[0] + camEndLook[0]) * 0.5,
    (camStartLook[1] + camEndLook[1]) * 0.5,
    (camStartLook[2] + camEndLook[2]) * 0.5,
  ];
  const extraPts: [number, number][] = [];
  for (const cr of shot.crowds || []) {
    const isSidewalkLine =
      cr.formation === 'line_sidewalk' || cr.side === 'left_sidewalk' || cr.side === 'right_sidewalk';
    if (isSidewalkLine) {
      const halfSpanX = Math.max(0.5, ((cr.rows || 2) - 1) * (cr.spacingX || 1.0) * 0.5 + 0.5);
      extraPts.push([clamp(cr.originX - halfSpanX, -6.6, 6.6), cr.originZ], [clamp(cr.originX + halfSpanX, -6.6, 6.6), cr.originZ]);
    } else {
      const cols = Math.max(1, Math.ceil((cr.count || 1) / Math.max(1, cr.rows || 2)));
      const halfSpan = Math.min(4.2, ((cols - 1) * (cr.spacingX || 1.35)) * 0.5 + 0.55);
      extraPts.push([cr.originX - halfSpan, cr.originZ], [cr.originX + halfSpan, cr.originZ]);
    }
  }
  for (const obj of shot.sceneObjects || []) {
    const nearFocus = Math.hypot(obj.x - midCamLook[0], obj.z - midCamLook[2]) < 4.5;
    if (!isEstablishingShot && !nearFocus) continue;
    const s = obj.scale || 1;
    if (obj.kind === 'tent' || obj.kind === 'camp') {
      extraPts.push([obj.x - 1.5 * s, obj.z], [obj.x + 1.5 * s, obj.z]);
    } else if (obj.kind === 'potato_patch' || obj.kind === 'crops') {
      extraPts.push([obj.x - 2.3 * s, obj.z], [obj.x + 2.3 * s, obj.z]);
    } else if (obj.kind === 'flag') {
      extraPts.push([obj.x - 1.0, obj.z], [obj.x + 1.0, obj.z]);
    } else if (obj.kind === 'desk' || obj.kind === 'cannon' || obj.kind === 'table' || obj.kind === 'crate') {
      extraPts.push([obj.x - 1.1 * s, obj.z], [obj.x + 1.1 * s, obj.z]);
    } else if (obj.kind === 'shopping_cart' || obj.kind === 'cart') {
      extraPts.push([obj.x - 0.8 * s, obj.z], [obj.x + 0.8 * s, obj.z]);
    } else if (obj.kind === 'shelf') {
      extraPts.push([obj.x - 2.15 * s, obj.z], [obj.x + 2.15 * s, obj.z]);
    } else if (obj.kind === 'checkout_counter') {
      extraPts.push([obj.x - 1.65 * s, obj.z], [obj.x + 1.65 * s, obj.z]);
    } else if (obj.kind === 'chair' || obj.kind === 'door' || obj.kind === 'pickup_item') {
      extraPts.push([obj.x - 0.7 * s, obj.z], [obj.x + 0.7 * s, obj.z]);
    } else if (obj.kind === 'tree' || obj.kind === 'boulder') {
      extraPts.push([obj.x - 1.4 * s, obj.z], [obj.x + 1.4 * s, obj.z]);
    } else if (obj.kind === 'lantern') {
      extraPts.push([obj.x - 0.5 * s, obj.z], [obj.x + 0.5 * s, obj.z]);
    } else if (obj.kind === 'warship' || obj.kind === 'boat') {
      const hullHalf = (obj.kind === 'warship' ? 5.0 : 1.5) * s;
      extraPts.push([obj.x - hullHalf, obj.z], [obj.x + hullHalf, obj.z]);
    } else if (obj.kind === 'gas_station' && isEstablishingShot) {
      extraPts.push([obj.x - 3.6 * s, obj.z], [obj.x + 3.6 * s, obj.z]);
    } else if (obj.kind === 'car_sedan' || obj.kind === 'police_car') {
      extraPts.push([obj.x - 1.4 * s, obj.z], [obj.x + 1.4 * s, obj.z]);
    } else if (obj.kind === 'fuel_pump' || obj.kind === 'streetlight') {
      extraPts.push([obj.x - 0.6 * s, obj.z], [obj.x + 0.6 * s, obj.z]);
    } else if ((obj.kind === 'custom_3d' || obj.kind === 'generated_prop') && obj.modelSpec) {
      const hw = Math.max(0.45, obj.modelSpec.boundsHalfW || 0.8) * s;
      extraPts.push([obj.x - hw, obj.z], [obj.x + hw, obj.z]);
    }
  }

  const focusedActorsStart =
    isEstablishingShot || actors.length <= 1
      ? actors
      : actors.filter((a) => Math.hypot(a.x - camStartLook[0], a.z - camStartLook[2]) < 4.8);
  const frameActorsStart = (focusedActorsStart.length ? focusedActorsStart : actors).map(
    (a): [number, number] => [a.x, a.z]
  );
  const focusedActorsEnd =
    isEstablishingShot || actors.length <= 1
      ? actors
      : actors.filter((a) => Math.hypot((a.moveToX ?? a.x) - camEndLook[0], (a.moveToZ ?? a.z) - camEndLook[2]) < 4.8);
  const frameActorsEnd = (focusedActorsEnd.length ? focusedActorsEnd : actors).map(
    (a): [number, number] => [a.moveToX ?? a.x, a.moveToZ ?? a.z]
  );
  const midActors = frameActorsStart.map((pt, i): [number, number] => [
    (pt[0] + (frameActorsEnd[i]?.[0] ?? pt[0])) * 0.5,
    (pt[1] + (frameActorsEnd[i]?.[1] ?? pt[1])) * 0.5,
  ]);

  const midDistReq = requiredPortraitDist(
    [...midActors, ...extraPts],
    midCamPos,
    midCamLook,
    (fovStart + fovEnd) * 0.5,
    subjectHeight
  );

  const minDStart = Math.max(
    requiredPortraitDist([...frameActorsStart, ...extraPts], rawStartPos, camStartLook, fovStart, subjectHeight),
    midDistReq * 0.9
  );
  const minDEnd = Math.max(
    requiredPortraitDist([...frameActorsEnd, ...extraPts], rawEndPos, camEndLook, fovEnd, subjectHeight),
    midDistReq * 0.9
  );

  // Elevate coastal cameras when ships are in water behind the island crest so hulls aren't occluded
  if (hasWarships && biome === 'island_coast') {
    if (rawStartPos[1] < 9.5) rawStartPos[1] = 10.5;
    if (rawEndPos[1] < 8.0) rawEndPos[1] = 8.8;
    fovStart = clamp(Math.max(fovStart, 44), 26, 56);
    fovEnd = clamp(Math.max(fovEnd, shot.cameraMovement === 'pull_back' ? fovStart : 42), 26, 56);
  }

  const camStartPos = clampCameraPoint(rawStartPos, camStartLook, biome, terrP, fovStart, minDStart, floorMin);
  let camEndPos = clampCameraPoint(rawEndPos, camEndLook, biome, terrP, fovEnd, minDEnd, floorMin);
  const camVia = shot.camVia
    ? clampCameraPoint(shot.camVia, midCamLook, biome, terrP, (fovStart + fovEnd) * 0.5, Math.min(minDStart, minDEnd), floorMin)
    : undefined;

  // Preserve static locked-off cameras; for moving shots with near-zero travel, apply movement-semantic motion
  if (shot.cameraMovement === 'static') {
    camEndPos = [...camStartPos];
  } else if (
    Math.hypot(
      camEndPos[0] - camStartPos[0],
      camEndPos[1] - camStartPos[1],
      camEndPos[2] - camStartPos[2]
    ) < 0.25
  ) {
    const vx = camStartPos[0] - camEndLook[0];
    const vy = camStartPos[1] - camEndLook[1];
    const vz = camStartPos[2] - camEndLook[2];
    const mv = shot.cameraMovement;
    let candidateEnd: [number, number, number];
    if (mv === 'pull_back') {
      candidateEnd = [camEndLook[0] + vx * 1.22, camStartPos[1] + 0.65, camEndLook[2] + vz * 1.22];
      fovEnd = clamp(fovStart + 2, 26, 56);
    } else if (mv === 'crane_up' || mv === 'aerial_reveal') {
      candidateEnd = [camEndLook[0] + vx * 1.12, camStartPos[1] + 1.85, camEndLook[2] + vz * 1.12];
    } else if (mv === 'crane_down') {
      candidateEnd = [camEndLook[0] + vx * 0.92, Math.max(1.3, camStartPos[1] - 1.25), camEndLook[2] + vz * 0.92];
    } else if (mv === 'pan_orbit' || mv === 'pan_smooth' || mv === 'track_side' || mv === 'tracking') {
      const ang = 0.16;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      candidateEnd = [camEndLook[0] + vx * ca - vz * sa, camEndLook[1] + vy, camEndLook[2] + vx * sa + vz * ca];
    } else {
      // push_in / dolly_smooth / whip_dramatic
      candidateEnd = [camEndLook[0] + vx * 0.86, Math.max(1.1, camStartPos[1] - 0.12), camEndLook[2] + vz * 0.86];
      fovEnd = clamp(fovStart - 2, 26, 56);
    }
    camEndPos = clampCameraPoint(candidateEnd, camEndLook, biome, terrP, fovEnd, minDEnd, floorMin);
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
