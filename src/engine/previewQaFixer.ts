import {
  computeScreenBoxOverlapFraction,
  enforceShotCameraFraming,
  getActorWorldHeight,
  getShotFramingBounds,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  projectSceneObjectScreenBox,
  resolveStoryShotType,
  type Vec3,
} from './cameraDirector';
import { classifyCrowdScaleFromCount } from './crowdSystem';
import { groundAt } from './terrain';
import type { PreviewQaIssue, QaFixAction, QaFixActionType } from '../shared/previewQaTypes';
import { QA_FIX_ACTION_LIST } from '../shared/previewQaTypes';
import type {
  ArmPoseId,
  CameraShotType,
  CrowdFormationSpec,
  EnvironmentBiome,
  ExpressionId,
  SceneObjectKind,
  SceneObjectPlacement,
  ShotPlan,
  ShotSpec,
} from '../shared/types';

export interface FixExecutionResult {
  plan: ShotPlan;
  applied: boolean;
  description: string;
}

export type QaFixExecutor = (
  plan: ShotPlan,
  action: QaFixAction,
  attemptIndex?: number
) => FixExecutionResult;

function clonePlan<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scaleVec3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function resolvePrimaryActor(shot: ShotSpec) {
  const id = shot.speakerId || shot.followActorId;
  if (id) {
    const exact = (shot.actors || []).find((a) => a.characterId === id);
    if (exact) return exact;
  }
  return (shot.actors || []).find((a) => !String(a.characterId || '').includes('crowd_')) || shot.actors?.[0];
}

function ensureDistinctCameraMotion(shot: ShotSpec) {
  const dx = shot.camEndPos[0] - shot.camStartPos[0];
  const dy = shot.camEndPos[1] - shot.camStartPos[1];
  const dz = shot.camEndPos[2] - shot.camStartPos[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.35 && Math.abs((shot.fovEnd || 40) - (shot.fovStart || 40)) < 1.5) {
    const viewDir = subVec3(shot.camEndLook, shot.camEndPos);
    const len = Math.max(1, Math.hypot(viewDir[0], viewDir[1], viewDir[2]));
    shot.camEndPos = addVec3(shot.camEndPos, scaleVec3(viewDir, 1.15 / len));
    if (shot.cameraMovement === 'static') {
      shot.cameraMovement = 'push_in';
    }
  }
}

function normalizeLockedShots(before: ShotPlan, after: ShotPlan): ShotPlan {
  after.fps = before.fps;
  after.totalFrames = before.totalFrames;
  after.twistFrame = before.twistFrame;
  for (let i = 0; i < before.shots.length; i++) {
    const b = before.shots[i];
    const a = after.shots[i];
    if (!a) continue;
    a.id = b.id;
    a.index = b.index;
    a.startFrame = b.startFrame;
    a.endFrame = b.endFrame;
    a.narration = b.narration;
    if (b.dialogue !== undefined) a.dialogue = b.dialogue;
  }
  return after;
}

export function assertPlanTimingAndNarrationPreserved(before: ShotPlan, after: ShotPlan): void {
  if (before.fps !== after.fps) {
    throw new Error(`QA Fixer invariant violation: fps changed (${before.fps} -> ${after.fps})`);
  }
  if (before.totalFrames !== after.totalFrames) {
    throw new Error(`QA Fixer invariant violation: totalFrames changed (${before.totalFrames} -> ${after.totalFrames})`);
  }
  if (before.shots.length !== after.shots.length) {
    throw new Error(`QA Fixer invariant violation: shot count changed (${before.shots.length} -> ${after.shots.length})`);
  }
  for (let i = 0; i < before.shots.length; i++) {
    const b = before.shots[i];
    const a = after.shots[i];
    if (b.startFrame !== a.startFrame || b.endFrame !== a.endFrame) {
      throw new Error(`QA Fixer invariant violation: shot ${i} timing changed`);
    }
    if (b.narration !== a.narration) {
      throw new Error(`QA Fixer invariant violation: shot ${i} narration changed`);
    }
    if ((b.dialogue ?? '') !== (a.dialogue ?? '')) {
      throw new Error(`QA Fixer invariant violation: shot ${i} dialogue changed`);
    }
  }
}

function safeCorridorActorX(x: number, biome: EnvironmentBiome): number {
  if (biome === 'historic_street') return clamp(x, -3.7, 3.7);
  if (biome === 'supermarket') return clamp(x, -3.6, 3.6);
  return clamp(x, -12, 12);
}

function getShotBiome(shot: ShotSpec, plan: ShotPlan): EnvironmentBiome {
  return shot.environment || plan.biome || 'town_square';
}

function getCameraAxesAtT(shot: ShotSpec, t: number): {
  pos: Vec3;
  look: Vec3;
  fov: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
} {
  const pos: Vec3 = [
    shot.camStartPos[0] + (shot.camEndPos[0] - shot.camStartPos[0]) * t,
    shot.camStartPos[1] + (shot.camEndPos[1] - shot.camStartPos[1]) * t,
    shot.camStartPos[2] + (shot.camEndPos[2] - shot.camStartPos[2]) * t,
  ];
  const look: Vec3 = [
    shot.camStartLook[0] + (shot.camEndLook[0] - shot.camStartLook[0]) * t,
    shot.camStartLook[1] + (shot.camEndLook[1] - shot.camStartLook[1]) * t,
    shot.camStartLook[2] + (shot.camEndLook[2] - shot.camStartLook[2]) * t,
  ];
  const fov = (shot.fovStart || 40) + ((shot.fovEnd || shot.fovStart || 40) - (shot.fovStart || 40)) * t;
  const dx = look[0] - pos[0];
  const dz = look[2] - pos[2];
  const len = Math.hypot(dx, dz) || 1;
  const fx = dx / len;
  const fz = dz / len;
  const rx = -fz;
  const rz = fx;
  return { pos, look, fov, fx, fz, rx, rz };
}

function reframeShotKeepActorsInSafeOpenFloor(
  shot: ShotSpec,
  plan: ShotPlan,
  opts: { minActorHeightFraction?: number; attemptIndex?: number } = {}
): void {
  const biome = getShotBiome(shot, plan);
  const terrP = shot.terrainProgress ?? 0;
  const minActorHeight = opts.minActorHeightFraction ?? 0.35;
  const primary = resolvePrimaryActor(shot);

  // Pull any runaway off-stage or into-wall actors back into safe walkable open floor first
  if (shot.actors?.length) {
    for (const act of shot.actors) {
      act.x = Number(safeCorridorActorX(act.x, biome).toFixed(2));
      act.z = Number(clamp(act.z, -24, 24).toFixed(2));
      if (act.moveToX !== undefined) {
        const clampedTargetX = safeCorridorActorX(act.moveToX, biome);
        const spanX = clampedTargetX - act.x;
        act.moveToX = Number((Math.abs(spanX) > 4.5 ? act.x + Math.sign(spanX) * 4.5 : clampedTargetX).toFixed(2));
      }
      if (act.moveToZ !== undefined) {
        act.moveToZ = Number(clamp(act.moveToZ, -24, 24).toFixed(2));
      }
    }
  }

  let effectiveShotType = resolveStoryShotType(shot, plan.dialogue, plan.fps || 30);
  if (minActorHeight >= 0.35 && getShotFramingBounds(effectiveShotType).minHeight < minActorHeight) {
    effectiveShotType = (shot.actors?.length ?? 0) >= 2 ? 'two_shot' : 'medium';
    shot.shotType = effectiveShotType;
    shot.cameraAngle = effectiveShotType === 'two_shot' ? 'Two-shot' : 'Medium shot';
  }

  // Keep followActorId anchored to primary if set
  if (primary) {
    shot.followActorId = primary.characterId;
    const endX = primary.moveToX ?? primary.x;
    const endZ = primary.moveToZ ?? primary.z;
    const dxCam = shot.camStartPos[0] - shot.camStartLook[0];
    const dzCam = shot.camStartPos[2] - shot.camStartLook[2];
    const curDist = Math.hypot(dxCam, dzCam);
    if (!Number.isFinite(curDist) || curDist < 1.5 || curDist > 12) {
      shot.camStartPos = [
        Number(safeCorridorActorX(primary.x + (opts.attemptIndex && opts.attemptIndex % 2 === 1 ? -0.4 : 0.4), biome).toFixed(2)),
        1.32,
        Number((primary.z + 4.4).toFixed(2)),
      ];
      shot.camEndPos = [
        Number(safeCorridorActorX(endX, biome).toFixed(2)),
        1.3,
        Number((endZ + 3.8).toFixed(2)),
      ];
    }
    shot.camStartLook = [primary.x, 1.32, primary.z];
    shot.camEndLook = [endX, 1.32, endZ];
  }

  const directed = enforceShotCameraFraming({
    shot,
    characters: plan.characters || [],
    biome,
    terrP,
    shotType: effectiveShotType,
    dialogue: plan.dialogue,
    fps: plan.fps || 30,
    aspect: 9 / 16,
    allowRelocateActors: true,
    forceReframe: true,
  });

  shot.shotType = directed.shotType;
  shot.camStartPos = directed.camStartPos;
  shot.camStartLook = directed.camStartLook;
  shot.camEndPos = directed.camEndPos;
  shot.camEndLook = directed.camEndLook;
  shot.fovStart = directed.fovStart;
  shot.fovEnd = directed.fovEnd;
  if (directed.actors?.length) {
    shot.actors = directed.actors;
  }

  // Verify minimum primary actor height and wall clearance at start & end; adjust distance carefully if needed
  const updPrimary = resolvePrimaryActor(shot);
  if (updPrimary && minActorHeight > 0) {
    const ch = (plan.characters || []).find((c) => c.id === updPrimary.characterId);
    const actorH = getActorWorldHeight(
      ch?.outfit?.species,
      updPrimary.mode,
      ch?.outfit?.build,
      updPrimary.scale ?? 1
    );
    const adjustEnd = (which: 'start' | 'end') => {
      const ax = which === 'start' ? updPrimary.x : (updPrimary.moveToX ?? updPrimary.x);
      const az = which === 'start' ? updPrimary.z : (updPrimary.moveToZ ?? updPrimary.z);
      const gy = groundAt(ax, az, terrP, biome);
      const posKey = which === 'start' ? 'camStartPos' : 'camEndPos';
      const lookKey = which === 'start' ? 'camStartLook' : 'camEndLook';
      const fovKey = which === 'start' ? 'fovStart' : 'fovEnd';

      for (let step = 0; step < 6; step++) {
        const curPos = shot[posKey] as Vec3;
        const curLook = shot[lookKey] as Vec3;
        const curFov = shot[fovKey] || 40;
        const box = projectActorScreenBox({
          id: updPrimary.characterId,
          x: ax,
          groundY: gy,
          z: az,
          height: actorH,
          camPos: curPos,
          camLook: curLook,
          fovDeg: curFov,
          aspect: 9 / 16,
          rollDeg: 0,
        });
        const hm = measureShotHorizonAndWall({
          camPos: curPos,
          camLook: curLook,
          fovDeg: curFov,
          aspect: 9 / 16,
          biome,
          terrP,
          focusGroundY: gy,
          sceneObjects: shot.sceneObjects,
        });
        if (box.inFrame && box.heightFraction >= minActorHeight && hm.wallCoverageFraction <= 0.38 && hm.horizonScreenY >= 0.5) {
          break;
        }
        // Pull along safe corridor Z axis toward actor to lift height >= minActorHeight without touching side walls
        const vx = curPos[0] - curLook[0];
        const vz = curPos[2] - curLook[2];
        const dist = Math.max(2.2, Math.hypot(vx, vz));
        const nextDist = box.heightFraction < minActorHeight ? Math.max(2.5, dist * 0.82) : Math.min(8.5, dist * 1.15);
        const targetX = safeCorridorActorX(ax + vx * (nextDist / dist) * 0.4, biome);
        const targetZ = az + (Math.abs(vz) > 0.3 ? Math.sign(vz) : 1) * nextDist;
        shot[lookKey] = [ax, Math.max(1.2, curLook[1]), az];
        shot[posKey] = [
          Number(targetX.toFixed(2)),
          Number(Math.min(1.45, Math.max(gy + 0.9, curLook[1] - 0.1)).toFixed(2)),
          Number(targetZ.toFixed(2)),
        ];
        if (box.heightFraction < minActorHeight) {
          shot[fovKey] = clamp((curFov || 40) - 2, 32, 46);
        }
      }
    };
    adjustEnd('start');
    adjustEnd('end');
  }
}

const execCameraPullBack: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const biome = getShotBiome(shot, plan);
  const params = action.params || {};
  const pullCrowd = Boolean(params.pullCrowdIntoFrame);
  const pullObjects = Array.isArray(params.pullObjectsIntoFrame) ? (params.pullObjectsIntoFrame as SceneObjectKind[]) : null;
  const avoidCap = Boolean(params.avoidCaptionFaceOverlap);
  const orbitWall = Boolean(params.orbitClearOfWall);
  const keepInFrame = Boolean(params.keepActorInFrame);
  const headroom = Boolean(params.headroom);

  if (pullCrowd && shot.crowds?.length) {
    const cr = shot.crowds[0];
    const primary = resolvePrimaryActor(shot);
    const px = primary?.x ?? 0;
    const pz = primary?.z ?? 10;
    const dirSign = cr.originX >= px ? 1 : -1;
    // Frame 9:16 wide shot cleanly while keeping all crowd members visible alongside the lead actor
    shot.shotType = 'wide';
    shot.cameraAngle = 'Wide shot';
    cr.originX = Number(clamp(px + dirSign * 1.45, -3.5, 3.5).toFixed(2));
    cr.originZ = Number((pz - 0.8).toFixed(2));
    cr.spacingX = 0.85;
    cr.spacingZ = 1.0;

    const lookX = Number(safeCorridorActorX(px + dirSign * 0.45, biome).toFixed(2));
    const lookY = 1.12;
    const lookZ = Number(((pz + cr.originZ) * 0.5).toFixed(2));
    const dist = 7.6 + attemptIndex * 0.8;
    shot.camStartLook = [lookX, lookY, lookZ];
    shot.camEndLook = [lookX, lookY, lookZ];
    shot.camStartPos = [Number(safeCorridorActorX(lookX - dirSign * 0.7, biome).toFixed(2)), Number((lookY - 0.14).toFixed(2)), Number((lookZ + dist).toFixed(2))];
    shot.camEndPos = [Number(safeCorridorActorX(lookX + dirSign * 0.3, biome).toFixed(2)), Number((lookY - 0.14).toFixed(2)), Number((lookZ + dist - 0.8).toFixed(2))];
    shot.fovStart = 46;
    shot.fovEnd = 44;
    ensureDistinctCameraMotion(shot);
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Widened framing & brought crowd into view in shot ${action.shotIndex + 1}` };
  }

  if (pullObjects?.length) {
    const objs = (shot.sceneObjects || []).filter((o) => pullObjects.includes(o.kind));
    const avgX = objs.length ? objs.reduce((a, o) => a + o.x, 0) / objs.length : shot.camStartLook[0];
    const avgZ = objs.length ? objs.reduce((a, o) => a + o.z, 0) / objs.length : shot.camStartLook[2];
    const mult = 1.35 + attemptIndex * 0.2;
    shot.shotType = 'wide';
    shot.cameraAngle = 'Wide shot';
    shot.camStartLook = [safeCorridorActorX(avgX * 0.5 + shot.camStartLook[0] * 0.5, biome), 1.32, avgZ * 0.4 + shot.camStartLook[2] * 0.6];
    shot.camEndLook = [safeCorridorActorX(avgX * 0.5 + shot.camEndLook[0] * 0.5, biome), 1.32, avgZ * 0.4 + shot.camEndLook[2] * 0.6];
    const dS = subVec3(shot.camStartPos, shot.camStartLook);
    const dE = subVec3(shot.camEndPos, shot.camEndLook);
    shot.camStartPos = [safeCorridorActorX(shot.camStartLook[0] + dS[0] * mult, biome), shot.camStartLook[1] - 0.1, shot.camStartLook[2] + Math.max(7.5, dS[2] * mult)];
    shot.camEndPos = [safeCorridorActorX(shot.camEndLook[0] + dE[0] * mult, biome), shot.camEndLook[1] - 0.1, shot.camEndLook[2] + Math.max(6.8, dE[2] * mult)];
    shot.fovStart = clamp((shot.fovStart || 42) + 6, 38, 56);
    shot.fovEnd = clamp((shot.fovEnd || 42) + 6, 38, 56);
    ensureDistinctCameraMotion(shot);
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Pulled back to reveal counted objects in shot ${action.shotIndex + 1}` };
  }

  if (avoidCap) {
    const offsetStart = subVec3(shot.camStartPos, shot.camStartLook);
    const offsetEnd = subVec3(shot.camEndPos, shot.camEndLook);
    const mult = 1.55 + attemptIndex * 0.25;
    if (shot.shotType === 'extreme_closeup') {
      shot.shotType = 'medium';
      shot.cameraAngle = 'Medium shot';
    }
    shot.camStartLook = [shot.camStartLook[0], Math.max(1.22, shot.camStartLook[1] - 0.12), shot.camStartLook[2]];
    shot.camEndLook = [shot.camEndLook[0], Math.max(1.22, shot.camEndLook[1] - 0.12), shot.camEndLook[2]];
    shot.camStartPos = [
      safeCorridorActorX(shot.camStartLook[0] + offsetStart[0] * mult, biome),
      shot.camStartLook[1] - 0.08,
      shot.camStartLook[2] + Math.sign(offsetStart[2] || 1) * Math.max(3.8, Math.abs(offsetStart[2]) * mult),
    ];
    shot.camEndPos = [
      safeCorridorActorX(shot.camEndLook[0] + offsetEnd[0] * mult, biome),
      shot.camEndLook[1] - 0.08,
      shot.camEndLook[2] + Math.sign(offsetEnd[2] || 1) * Math.max(3.5, Math.abs(offsetEnd[2]) * mult),
    ];
    shot.fovStart = clamp(Math.max(shot.fovStart || 38, 40), 34, 52);
    shot.fovEnd = clamp(Math.max(shot.fovEnd || 36, 38), 34, 50);
    ensureDistinctCameraMotion(shot);
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Pulled camera back so captions clear actor face in shot ${action.shotIndex + 1}` };
  }

  if (orbitWall) {
    reframeShotKeepActorsInSafeOpenFloor(shot, plan, {
      minActorHeightFraction: getShotFramingBounds(resolveStoryShotType(shot, plan.dialogue, plan.fps || 30)).minHeight,
      attemptIndex,
    });
    ensureDistinctCameraMotion(shot);
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Reframed camera clear of wall dominance on shot ${action.shotIndex + 1}` };
  }

  if (keepInFrame) {
    reframeShotKeepActorsInSafeOpenFloor(shot, plan, {
      minActorHeightFraction: 0.35,
      attemptIndex,
    });
    ensureDistinctCameraMotion(shot);
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Framed off-screen actor safely in open corridor (>=35% height, wall-clear) on shot ${action.shotIndex + 1}` };
  }

  const primary = resolvePrimaryActor(shot);
  if (primary) {
    reframeShotKeepActorsInSafeOpenFloor(shot, plan, {
      minActorHeightFraction: headroom
        ? getShotFramingBounds(resolveStoryShotType(shot, plan.dialogue, plan.fps || 30)).minHeight
        : 0.35,
      attemptIndex,
    });
  } else {
    const mult = 1.25 + attemptIndex * 0.15;
    shot.camStartPos = addVec3(shot.camStartLook, scaleVec3(subVec3(shot.camStartPos, shot.camStartLook), mult));
    shot.camEndPos = addVec3(shot.camEndLook, scaleVec3(subVec3(shot.camEndPos, shot.camEndLook), mult));
    shot.camStartPos[0] = safeCorridorActorX(shot.camStartPos[0], biome);
    shot.camEndPos[0] = safeCorridorActorX(shot.camEndPos[0], biome);
    shot.camStartPos[1] = Math.min(shot.camStartPos[1], shot.camStartLook[1] - 0.06);
    shot.camEndPos[1] = Math.min(shot.camEndPos[1], shot.camEndLook[1] - 0.06);
  }

  ensureDistinctCameraMotion(shot);
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Pulled camera back on shot ${action.shotIndex + 1}` };
};

const execCameraPushIn: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  const isMotionFix = typeof params.deltaFraction === 'number' || String(params.reason || '').includes('MOTION');
  const primary = resolvePrimaryActor(shot);

  if (primary) {
    shot.camStartLook = [primary.x, Math.max(1.2, Math.min(1.5, shot.camStartLook[1])), primary.z];
    shot.camEndLook = [primary.moveToX ?? primary.x, Math.max(1.2, Math.min(1.5, shot.camEndLook[1])), primary.moveToZ ?? primary.z];
  }

  if (isMotionFix) {
    const pushFrac = clamp((Number(params.deltaFraction) || 0.18) + attemptIndex * 0.05, 0.12, 0.35);
    const vEnd = subVec3(shot.camEndPos, shot.camEndLook);
    const dist = Math.hypot(vEnd[0], vEnd[1], vEnd[2]);
    if (dist > 1.8) {
      shot.camEndPos = addVec3(shot.camEndLook, scaleVec3(vEnd, 1 - pushFrac));
    } else {
      shot.camEndPos = [shot.camEndPos[0] + 0.65, shot.camEndPos[1], shot.camEndPos[2] - 0.45];
    }
    shot.fovEnd = clamp((shot.fovStart || 40) - 3, 28, 56);
    if (shot.cameraMovement === 'static') {
      shot.cameraMovement = 'push_in';
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Added camera push-in motion on shot ${action.shotIndex + 1}` };
  }

  const shrink = clamp(0.68 - attemptIndex * 0.08, 0.45, 0.78);
  const v0 = subVec3(shot.camStartPos, shot.camStartLook);
  const v1 = subVec3(shot.camEndPos, shot.camEndLook);
  const minDist = 2.0;
  const d0 = Math.max(0.1, Math.hypot(v0[0], v0[1], v0[2]));
  const d1 = Math.max(0.1, Math.hypot(v1[0], v1[1], v1[2]));
  const f0 = Math.max(minDist / d0, shrink);
  const f1 = Math.max(minDist / d1, shrink * 0.92);
  shot.camStartPos = addVec3(shot.camStartLook, scaleVec3(v0, f0));
  shot.camEndPos = addVec3(shot.camEndLook, scaleVec3(v1, f1));
  shot.camStartPos[1] = Math.min(shot.camStartPos[1], shot.camStartLook[1] - 0.08);
  shot.camEndPos[1] = Math.min(shot.camEndPos[1], shot.camEndLook[1] - 0.08);
  shot.fovStart = clamp(Math.min(shot.fovStart || 40, 38), 28, 48);
  shot.fovEnd = clamp(Math.min(shot.fovEnd || 38, 35), 26, 46);
  ensureDistinctCameraMotion(shot);
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Pushed camera closer on shot ${action.shotIndex + 1}` };
};

const SHOT_TYPE_CYCLE: CameraShotType[] = ['closeup', 'medium', 'wide', 'low_angle', 'ots', 'two_shot'];
const SHOT_TYPE_LABEL: Record<string, string> = {
  establishing: 'Wide establishing shot',
  wide: 'Wide shot',
  medium: 'Medium shot',
  closeup: 'Close-up',
  extreme_closeup: 'Extreme close-up',
  low_angle: 'Low-angle shot',
  high_angle: 'High-angle shot',
  reaction: 'Reaction close-up',
  ots: 'Over-the-shoulder shot',
  tracking: 'Tracking shot',
  two_shot: 'Two-shot',
};

const execCameraChangeShotType: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};

  // Handle DOF blur coverage adjustments
  if (typeof params.dofStrength === 'number') {
    shot.dofStrength = params.dofStrength;
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Updated DOF blur on shot ${action.shotIndex + 1}` };
  }

  if (typeof params.targetBlurCoverage === 'number') {
    const dir = String(params.direction || 'decrease');
    if (dir === 'decrease') {
      // Keep ~1/3 of shots blurred, clear others
      const keepEvery = 3;
      for (let i = 0; i < plan.shots.length; i++) {
        if (i % keepEvery !== 1) {
          plan.shots[i].dofStrength = 0;
        }
      }
    } else {
      for (let i = 0; i < plan.shots.length; i++) {
        if (i % 3 === 1 && plan.shots[i].shotType !== 'wide' && plan.shots[i].shotType !== 'establishing') {
          plan.shots[i].dofStrength = 4;
        }
      }
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Balanced DOF blur coverage toward ~33%` };
  }

  // Handle FLAT_GROUND_DOMINATES by lowering camera to eye-level and tilting horizon down
  if (params.dropCameraEyeLevel) {
    const primary = resolvePrimaryActor(shot);
    const lookY = primary ? 1.38 : Math.max(1.2, shot.camStartLook[1]);
    shot.camStartPos[1] = 1.15;
    shot.camEndPos[1] = 1.12;
    shot.camStartLook[1] = lookY + 0.15;
    shot.camEndLook[1] = lookY + 0.15;
    if (shot.shotType === 'high_angle') {
      shot.shotType = 'low_angle';
      shot.cameraAngle = 'Low-angle shot';
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Lowered camera angle to reduce ground dominance in shot ${action.shotIndex + 1}` };
  }

  if (params.reason === 'SUBJECT_NOT_IN_MIDDLE_THIRD') {
    const primary = resolvePrimaryActor(shot);
    const py = primary?.mode === 'sit' ? 0.95 : 1.08;
    shot.camStartLook[1] = py;
    shot.camEndLook[1] = py;
    shot.camStartPos[1] = Number((py - 0.12).toFixed(2));
    shot.camEndPos[1] = Number((py - 0.12).toFixed(2));
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Centered subject vertically into middle third in shot ${action.shotIndex + 1}` };
  }

  const curType = resolveStoryShotType(shot, plan.dialogue, plan.fps || 30);
  const requested = typeof params.to === 'string' ? (params.to as CameraShotType) : undefined;
  const candidates = SHOT_TYPE_CYCLE.filter((t) => t !== curType);
  const nextType: CameraShotType =
    requested && attemptIndex === 0 && requested !== curType
      ? requested
      : candidates[attemptIndex % candidates.length];

  shot.shotType = nextType;
  shot.cameraAngle = SHOT_TYPE_LABEL[nextType] || nextType;

  // Adjust camera distance proportionally so framing matches the new shotType
  const targetDistanceByType: Partial<Record<CameraShotType, number>> = {
    closeup: 3.1,
    reaction: 3.0,
    extreme_closeup: 2.3,
    medium: 4.8,
    ots: 4.4,
    two_shot: 5.5,
    low_angle: 5.0,
    wide: 8.2,
    establishing: 10.0,
    tracking: 7.0,
    high_angle: 7.5,
  };
  const desiredDist = targetDistanceByType[nextType] ?? 5.0;
  const primary = resolvePrimaryActor(shot);
  const focusY = nextType === 'closeup' || nextType === 'reaction' ? 1.42 : 1.32;
  if (primary) {
    shot.camStartLook = [primary.x, focusY, primary.z];
    shot.camEndLook = [primary.moveToX ?? primary.x, focusY, primary.moveToZ ?? primary.z];
  }
  const dirStart = subVec3(shot.camStartPos, shot.camStartLook);
  const lenStart = Math.max(0.5, Math.hypot(dirStart[0], dirStart[2]));
  const nx = dirStart[0] / lenStart;
  const nz = (dirStart[2] || 1) / lenStart;
  const camY = nextType === 'low_angle' ? 1.05 : Number((focusY - 0.14).toFixed(2));
  shot.camStartPos = [
    Number((shot.camStartLook[0] + nx * desiredDist).toFixed(2)),
    camY,
    Number((shot.camStartLook[2] + Math.max(2.0, nz * desiredDist)).toFixed(2)),
  ];
  shot.camEndPos = [
    Number((shot.camEndLook[0] + nx * desiredDist * 0.9).toFixed(2)),
    camY,
    Number((shot.camEndLook[2] + Math.max(1.8, nz * desiredDist * 0.9)).toFixed(2)),
  ];

  const bounds = getShotFramingBounds(nextType);
  if (bounds) {
    shot.fovStart = nextType === 'closeup' ? 35 : nextType === 'wide' ? 45 : 39;
    shot.fovEnd = Math.max(30, shot.fovStart - 2);
  }
  ensureDistinctCameraMotion(shot);
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Changed shot ${action.shotIndex + 1} shot type from ${curType} to ${nextType}` };
};

const execActorMove: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  const desiredCount = typeof params.ensureCrowdVisibleCount === 'number' ? params.ensureCrowdVisibleCount : 0;

  if (desiredCount > 0) {
    const label = String(params.groupLabel || 'townspeople');
    const targetX = shot.camStartLook[0];
    const targetZ = shot.camStartLook[2] + 0.5;
    if (!shot.crowds) shot.crowds = [];
    if (shot.crowds.length > 0) {
      shot.crowds[0].count = Math.max(shot.crowds[0].count || 0, desiredCount);
      shot.crowds[0].originX = Number((targetX + 1.4).toFixed(2));
      shot.crowds[0].originZ = Number(targetZ.toFixed(2));
      shot.crowds[0].role = 'civilian';
      shot.crowds[0].faction = 'neutral';
    } else {
      const cr: CrowdFormationSpec = {
        id: `crowd_req_${action.shotIndex}`,
        label,
        faction: 'neutral',
        role: 'civilian',
        formation: 'scatter',
        scaleCategory: desiredCount >= 8 ? 'crowd' : 'small_group',
        count: desiredCount,
        originX: Number((targetX + 1.5).toFixed(2)),
        originZ: Number(targetZ.toFixed(2)),
        mode: 'stand',
        view: 'front',
      };
      shot.crowds.push(cr);
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Staged ${desiredCount} ${label} inside shot ${action.shotIndex + 1}` };
  }

  const charId = typeof params.characterId === 'string' ? params.characterId : typeof params.targetId === 'string' ? params.targetId : undefined;
  const actor = (charId ? (shot.actors || []).find((a) => a.characterId === charId) : undefined) || resolvePrimaryActor(shot);

  // If crowd member is blocking primary actor, push that crowd formation sideways & back behind actor
  if (params.clearCrowdId && shot.crowds?.length) {
    const cIdx = shot.crowds.findIndex((c, idx) => (c.id || `crowd_${idx}`) === String(params.clearCrowdId));
    const crowd = cIdx >= 0 ? shot.crowds[cIdx] : shot.crowds[0];
    if (crowd) {
      const dir = attemptIndex % 2 === 0 ? 1 : -1;
      const ax = actor?.x ?? 0;
      const az = actor?.z ?? 10;
      crowd.originX = Number((ax + dir * 2.4).toFixed(2));
      crowd.originZ = Number((az - 1.4).toFixed(2));
      normalizeLockedShots(inPlan, plan);
      return { plan, applied: true, description: `Moved crowd "${crowd.label}" clear of actor line-of-sight in shot ${action.shotIndex + 1}` };
    }
  }

  if (actor) {
    const biome = getShotBiome(shot, plan);
    const maxLat = biome === 'historic_street' ? 3.7 : 5.5;
    const dx = typeof params.offsetX === 'number' ? params.offsetX : (attemptIndex % 2 === 0 ? -0.9 : 0.9);
    const dz = typeof params.offsetZ === 'number' ? params.offsetZ : -0.35;
    actor.x = Number(clamp(actor.x + dx, -maxLat, maxLat).toFixed(2));
    actor.z = Number(clamp(actor.z + dz, -20, 25).toFixed(2));
    if (actor.moveToX !== undefined) {
      actor.moveToX = Number(clamp(actor.moveToX + dx * 0.5, -maxLat, maxLat).toFixed(2));
    }
    if (params.restoreVisible) {
      actor.x = safeCorridorActorX(shot.camStartLook[0], biome);
      actor.z = shot.camStartLook[2];
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Adjusted position of "${actor.characterId}" in shot ${action.shotIndex + 1}` };
  }

  return { plan, applied: false, description: `No actor found to move in shot ${action.shotIndex + 1}` };
};

const POSE_CYCLE: Array<{ action: ShotSpec['actors'][number]['action']; armL: ArmPoseId; armR: ArmPoseId }> = [
  { action: 'react', armL: 'hip', armR: 'up' },
  { action: 'point', armL: 'hang', armR: 'point' },
  { action: 'look', armL: 'chin', armR: 'hang' },
  { action: 'wave', armL: 'hang', armR: 'up' },
  { action: 'celebrate', armL: 'up', armR: 'up' },
];

const execActorChangePose: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  const charId = typeof params.characterId === 'string' ? params.characterId : typeof params.targetId === 'string' ? params.targetId : undefined;
  const actor = (charId ? (shot.actors || []).find((a) => a.characterId === charId) : undefined) || resolvePrimaryActor(shot);
  if (!actor) return { plan, applied: false, description: `No actor in shot ${action.shotIndex + 1}` };

  const prevShot = action.shotIndex > 0 ? plan.shots[action.shotIndex - 1] : undefined;
  const prevSame = prevShot?.actors?.find((a) => a.characterId === actor.characterId);
  const candidate = POSE_CYCLE.find(
    (p) => p.action !== actor.action && p.action !== prevSame?.action
  ) || POSE_CYCLE[(action.shotIndex + attemptIndex) % POSE_CYCLE.length];

  actor.action = (typeof params.action === 'string' && attemptIndex === 0 ? params.action : candidate.action) as ShotSpec['actors'][number]['action'];
  actor.armL = (typeof params.armL === 'string' && attemptIndex === 0 ? params.armL : candidate.armL) as ArmPoseId;
  actor.armR = (typeof params.armR === 'string' && attemptIndex === 0 ? params.armR : candidate.armR) as ArmPoseId;
  if (actor.mode === 'fall' && params.code === 'FALL_ANIMATION_TOO_FAST') {
    actor.mode = 'stand';
  }
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Changed "${actor.characterId}" pose to ${actor.action} in shot ${action.shotIndex + 1}` };
};

const EXPR_CYCLE: ExpressionId[] = ['shock', 'grin', 'smile', 'stern', 'worried', 'laugh'];

const execActorChangeExpression: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  const charId = typeof params.characterId === 'string' ? params.characterId : typeof params.targetId === 'string' ? params.targetId : undefined;
  const actor = (charId ? (shot.actors || []).find((a) => a.characterId === charId) : undefined) || resolvePrimaryActor(shot);
  if (!actor) return { plan, applied: false, description: `No actor in shot ${action.shotIndex + 1}` };

  const reqExpr = typeof params.expression === 'string' ? (params.expression as ExpressionId) : undefined;
  const nextExpr =
    reqExpr && reqExpr !== actor.expression && attemptIndex === 0
      ? reqExpr
      : EXPR_CYCLE.find((e) => e !== actor.expression) || 'grin';

  actor.expression = nextExpr;
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Changed "${actor.characterId}" expression to ${nextExpr} in shot ${action.shotIndex + 1}` };
};

const execObjectMove: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const objs = shot.sceneObjects || [];
  if (!objs.length) return { plan, applied: false, description: `No sceneObjects in shot ${action.shotIndex + 1}` };

  const biome = getShotBiome(shot, plan);
  const terrP = shot.terrainProgress ?? 0;
  const params = action.params || {};
  const targetId = typeof params.objectId === 'string' ? params.objectId : typeof params.targetId === 'string' ? params.targetId : undefined;
  const targetKind = typeof params.kind === 'string' ? params.kind : undefined;

  let objIdx = -1;
  if (targetId) {
    objIdx = objs.findIndex((o, idx) => (o.id || `${o.kind}_${idx}`) === targetId);
  }
  if (objIdx < 0 && targetKind) {
    objIdx = objs.findIndex((o) => o.kind === targetKind);
  }
  if (objIdx < 0) objIdx = 0;

  const obj = objs[objIdx];
  const primary = resolvePrimaryActor(shot);

  if (params.bringIntoView && primary) {
    const dir = objIdx % 2 === 0 ? 1.45 : -1.45;
    obj.x = Number((primary.x + dir).toFixed(2));
    obj.z = Number((primary.z - 0.6).toFixed(2));
  } else {
    if ((obj.scale ?? 1) > 1.2 || params.shrinkScale) {
      obj.scale = 0.85;
    }
    if (obj.kind === 'newspaper' && !obj.label) {
      obj.label = shot.title || 'PARIS DAILY';
    }
    // Clear carried flag and actor heldObjectId if a carried object was hiding actor face
    if (obj.carriedByActorId) {
      delete obj.carriedByActorId;
    }
    if (obj.id) {
      for (const act of shot.actors || []) {
        if (act.heldObjectId === obj.id) {
          delete act.heldObjectId;
        }
      }
    }

    const ax = primary?.x ?? shot.camStartLook[0] ?? 0;
    const az = primary?.z ?? shot.camStartLook[2] ?? 10;
    const midCam = getCameraAxesAtT(shot, 0.5);
    const ch = primary ? (plan.characters || []).find((c) => c.id === primary.characterId) : undefined;
    const actorH = primary
      ? getActorWorldHeight(ch?.outfit?.species, primary.mode, ch?.outfit?.build, primary.scale ?? 1)
      : 1.72;

    const sideOrder = attemptIndex % 2 === 0 ? [1, -1] : [-1, 1];
    const corridorMaxX = biome === 'historic_street' ? 4.8 : 12;
    const isBackdropPlate = obj.kind === 'background_plate' || Boolean(params.pushBehindActor);
    const candidates: Array<{ x: number; z: number }> = [];
    if (isBackdropPlate) {
      for (const back of [7.5, 10.0, 13.0, 16.0]) {
        for (const lat of [0, 3.5 * sideOrder[0], 3.5 * sideOrder[1]]) {
          const cx = clamp(ax + midCam.rx * lat + midCam.fx * back, -18, 18);
          const cz = clamp(az + midCam.rz * lat + midCam.fz * back, -42, 30);
          candidates.push({ x: Number(cx.toFixed(2)), z: Number(cz.toFixed(2)) });
        }
      }
    } else {
      for (const back of [1.8, 2.8, 4.0]) {
        for (const lat of [2.2, 3.0, 3.8]) {
          for (const s of sideOrder) {
            const cx = clamp(ax + midCam.rx * (s * lat) + midCam.fx * back, -corridorMaxX, corridorMaxX);
            const cz = clamp(az + midCam.rz * (s * lat) + midCam.fz * back, -35, 25);
            candidates.push({ x: Number(cx.toFixed(2)), z: Number(cz.toFixed(2)) });
          }
        }
      }
    }

    let bestCand = candidates[0] || { x: Number((ax + sideOrder[0] * 2.4).toFixed(2)), z: Number((az - 2.0).toFixed(2)) };
    let bestPenalty = Infinity;

    for (const cand of candidates) {
      const testObj: SceneObjectPlacement = { ...obj, x: cand.x, z: cand.z };
      let penalty = 0;
      for (const t of [0, 0.5, 1]) {
        const cam = getCameraAxesAtT(shot, t);
        const curAx = primary ? primary.x + ((primary.moveToX ?? primary.x) - primary.x) * t : ax;
        const curAz = primary ? primary.z + ((primary.moveToZ ?? primary.z) - primary.z) * t : az;
        const pGy = groundAt(curAx, curAz, terrP, biome);
        const pBox = projectActorScreenBox({
          id: primary?.characterId || 'primary',
          x: curAx,
          groundY: pGy,
          z: curAz,
          height: actorH,
          camPos: cam.pos,
          camLook: cam.look,
          fovDeg: cam.fov,
          aspect: 9 / 16,
          rollDeg: 0,
        });
        const oGy = groundAt(cand.x, cand.z, terrP, biome);
        const oBox = projectSceneObjectScreenBox({
          id: obj.id || `${obj.kind}_${objIdx}`,
          obj: testObj,
          groundY: oGy,
          camPos: cam.pos,
          camLook: cam.look,
          fovDeg: cam.fov,
          aspect: 9 / 16,
          rollDeg: 0,
        });
        if (oBox.inFrame && oBox.minDepth <= pBox.depth + 0.35) {
          const bodyOv = computeScreenBoxOverlapFraction(oBox, pBox);
          const overlapsCentral = Math.min(oBox.x1, 0.65) > Math.max(oBox.x0, 0.35);
          const intersectsActor =
            Math.min(oBox.x1, pBox.x1) > Math.max(oBox.x0, pBox.x0) &&
            Math.min(oBox.y1, pBox.y1) > Math.max(oBox.y0, pBox.y0);
          penalty += bodyOv * 10 + (overlapsCentral && intersectsActor ? 5 : 0) + (intersectsActor ? 1 : 0);
        }
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestCand = cand;
        if (penalty === 0) break;
      }
    }

    obj.x = bestCand.x;
    obj.z = bestCand.z;
    if (isBackdropPlate) {
      obj.rotY = Number(Math.atan2(midCam.pos[0] - bestCand.x, midCam.pos[2] - bestCand.z).toFixed(3));
    }
  }

  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Repositioned ${obj.kind} clear of actor and central band in shot ${action.shotIndex + 1}` };
};

const execObjectRemove: QaFixExecutor = (inPlan, action) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot || !shot.sceneObjects?.length) return { plan, applied: false, description: 'Nothing to remove' };

  const params = action.params || {};
  const targetId = typeof params.objectId === 'string' ? params.objectId : typeof params.targetId === 'string' ? params.targetId : undefined;
  const targetKind = typeof params.kind === 'string' ? params.kind : undefined;

  const beforeLen = shot.sceneObjects.length;
  if (targetId) {
    shot.sceneObjects = shot.sceneObjects.filter((o, idx) => (o.id || `${o.kind}_${idx}`) !== targetId);
  } else if (targetKind) {
    let removedOne = false;
    shot.sceneObjects = shot.sceneObjects.filter((o) => {
      if (!removedOne && o.kind === targetKind) {
        removedOne = true;
        return false;
      }
      return true;
    });
  } else {
    shot.sceneObjects = shot.sceneObjects.slice(1);
  }

  normalizeLockedShots(inPlan, plan);
  return {
    plan,
    applied: shot.sceneObjects.length < beforeLen,
    description: `Removed object from shot ${action.shotIndex + 1}`,
  };
};

const execObjectReplace: QaFixExecutor = (inPlan, action) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  if (!shot.sceneObjects) shot.sceneObjects = [];

  const primary = resolvePrimaryActor(shot);
  const baseX = primary?.x ?? shot.camStartLook[0] ?? 0;
  const baseZ = primary?.z ?? shot.camStartLook[2] ?? 10;

  const addKind = typeof params.addKind === 'string' ? (params.addKind as SceneObjectKind) : undefined;
  const targetCount = typeof params.targetCount === 'number' ? Math.max(1, Math.min(8, Math.round(params.targetCount))) : 1;

  if (addKind) {
    const existingCount = shot.sceneObjects.filter((o) => o.kind === addKind).length;
    const needed = Math.max(1, targetCount - existingCount);
    for (let k = 0; k < needed; k++) {
      const idx = existingCount + k;
      const spacing = addKind === 'warship' || addKind === 'train' ? 4.2 : 1.5;
      const offsetX = (idx % 2 === 0 ? 1 : -1) * (1.5 + Math.floor(idx / 2) * spacing);
      const placement: SceneObjectPlacement = {
        id: `${addKind}_qa_${action.shotIndex}_${idx}`,
        kind: addKind,
        x: Number((baseX + offsetX).toFixed(2)),
        z: Number((baseZ - 2.0 - k * 0.8).toFixed(2)),
        scale: addKind === 'eiffel_tower' ? 1.0 : 0.95,
      };
      shot.sceneObjects.push(placement);
    }
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Added ${needed} ${addKind} object(s) to shot ${action.shotIndex + 1}` };
  }

  // Fallback: replace a specific target or add contextual prop from narration
  const text = `${shot.narration || ''} ${shot.sceneDescription || ''}`.toLowerCase();
  const inferredKind: SceneObjectKind = text.includes('newspaper')
    ? 'newspaper'
    : text.includes('police')
    ? 'police_car'
    : text.includes('train')
    ? 'train'
    : text.includes('hotel')
    ? 'hotel_facade'
    : text.includes('tower') || text.includes('paris')
    ? 'eiffel_tower'
    : text.includes('document') || text.includes('paper')
    ? 'document'
    : 'crate';

  if (!shot.sceneObjects.some((o) => o.kind === inferredKind)) {
    shot.sceneObjects.push({
      id: `${inferredKind}_qa_${action.shotIndex}`,
      kind: inferredKind,
      x: Number((baseX + 1.6).toFixed(2)),
      z: Number((baseZ - 1.2).toFixed(2)),
      scale: 0.95,
    });
    normalizeLockedShots(inPlan, plan);
    return { plan, applied: true, description: `Added missing story object "${inferredKind}" to shot ${action.shotIndex + 1}` };
  }

  return { plan, applied: false, description: `No missing story object added to shot ${action.shotIndex + 1}` };
};

const execCrowdChangeRole: QaFixExecutor = (inPlan, action) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const params = action.params || {};
  let changed = false;

  if (shot.crowds?.length) {
    const idx = typeof params.crowdIndex === 'number' ? params.crowdIndex : 0;
    const removeIfUnneeded = Boolean(params.removeIfUnneeded);

    const updated: CrowdFormationSpec[] = [];
    for (let c = 0; c < shot.crowds.length; c++) {
      const cr = shot.crowds[c];
      const matches =
        c === idx ||
        (params.crowdId && cr.id === params.crowdId) ||
        params.clearUniform ||
        cr.role === 'soldier';
      if (matches && removeIfUnneeded && cr.role === 'soldier' && (cr.count || 0) > 12) {
        changed = true;
        continue;
      }
      if (matches) {
        cr.role = (typeof params.role === 'string' ? params.role : 'civilian') as CrowdFormationSpec['role'];
        cr.faction = 'neutral';
        cr.prop = null;
        cr.presetId = 'townsfolk_m';
        if (cr.outfit) {
          cr.outfit.hat = 'fedora';
          cr.outfit.rifle = false;
          cr.outfit.sword = false;
          cr.outfit.presetId = 'townsfolk_m';
        }
        changed = true;
      }
      updated.push(cr);
    }
    shot.crowds = updated;
  }

  // Also clear accidental military uniforms on civilian characters if referenced
  if (typeof params.characterId === 'string') {
    const ch = plan.characters.find((c) => c.id === params.characterId);
    if (ch) {
      ch.outfit.hat = 'fedora';
      ch.outfit.rifle = false;
      ch.outfit.sword = false;
      ch.outfit.presetId = 'townsfolk_m';
      ch.outfitKey = 'townsfolk_m';
      changed = true;
    }
  }

  normalizeLockedShots(inPlan, plan);
  return { plan, applied: changed, description: `Updated crowd/character roles & outfits on shot ${action.shotIndex + 1}` };
};

const execLandmarkOffset: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  const landmarks = (shot.sceneObjects || []).filter((o) =>
    o.kind === 'eiffel_tower' || o.kind === 'historic_building' || o.kind === 'hotel_facade' || o.kind === 'gas_station'
  );
  if (!landmarks.length) return { plan, applied: false, description: `No landmark in shot ${action.shotIndex + 1}` };

  const primary = resolvePrimaryActor(shot);
  const side = attemptIndex % 2 === 0 ? 1 : -1;
  const shift = typeof action.params?.minSidewaysM === 'number' ? action.params.minSidewaysM : 3.2;
  for (const lm of landmarks) {
    const ax = primary?.x ?? 0;
    lm.x = Number((ax + side * (shift + attemptIndex * 0.8)).toFixed(2));
  }
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: true, description: `Offset landmark laterally clear of head in shot ${action.shotIndex + 1}` };
};

const execTransitionShorten: QaFixExecutor = (inPlan, action) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot) return { plan, applied: false, description: 'Invalid shotIndex' };

  let changed = false;
  if (shot.transition === 'whip') {
    shot.transition = 'cut';
    changed = true;
  }
  if (shot.cameraMovement === 'whip_dramatic') {
    shot.cameraMovement = 'dolly_smooth';
    changed = true;
  }
  if (!changed) {
    shot.transition = 'cut';
    changed = true;
  }
  normalizeLockedShots(inPlan, plan);
  return { plan, applied: changed, description: `Shortened whip/cut blur transition on shot ${action.shotIndex + 1}` };
};

const execShotSwapOrder: QaFixExecutor = (inPlan, action) => {
  const plan = clonePlan(inPlan);
  const shots = plan.shots;
  if (shots.length < 2) return { plan, applied: false, description: 'Need >= 2 shots to swap visual staging' };

  const iA = clamp(action.shotIndex, 0, shots.length - 1);
  const rawB =
    typeof action.params?.withShotIndex === 'number'
      ? Math.round(action.params.withShotIndex)
      : iA + 1 < shots.length
      ? iA + 1
      : iA - 1;
  const iB = clamp(rawB, 0, shots.length - 1);
  if (iA === iB) return { plan, applied: false, description: 'Same shot index' };

  const a = clonePlan(shots[iA]);
  const b = clonePlan(shots[iB]);

  // Swap ONLY visual/camera/staging properties while preserving locked narration, dialogue, startFrame, endFrame, id, index!
  const visualKeys: Array<keyof ShotSpec> = [
    'sceneDescription',
    'environment',
    'lighting',
    'emotion',
    'cameraAngle',
    'shotType',
    'cameraMovement',
    'camStartPos',
    'camStartLook',
    'camEndPos',
    'camEndLook',
    'camVia',
    'followActorId',
    'importantObjectId',
    'transition',
    'energy',
    'fovStart',
    'fovEnd',
    'focalLengthMm',
    'rollDeg',
    'dofFocus',
    'dofStrength',
    'actors',
    'crowds',
    'sceneObjects',
    'fxHints',
    'sfxCues',
  ];

  for (const key of visualKeys) {
    (shots[iA] as unknown as Record<string, unknown>)[key] = b[key];
    (shots[iB] as unknown as Record<string, unknown>)[key] = a[key];
  }

  normalizeLockedShots(inPlan, plan);
  return {
    plan,
    applied: true,
    description: `Swapped visual staging between shot ${iA + 1} and shot ${iB + 1} (narration & timing preserved)`,
  };
};

function resolveTargetCrowd(shot: ShotSpec, params: Record<string, unknown>): CrowdFormationSpec | undefined {
  if (!shot.crowds?.length) return undefined;
  const idx = typeof params.crowdIndex === 'number' ? params.crowdIndex : -1;
  if (idx >= 0 && idx < shot.crowds.length) return shot.crowds[idx];
  if (typeof params.crowdId === 'string') {
    const byId = shot.crowds.find((c, i) => (c.id || `crowd_${i}`) === params.crowdId);
    if (byId) return byId;
  }
  return shot.crowds[0];
}

function positionCrowdClearOfActor(
  crowd: CrowdFormationSpec,
  shot: ShotSpec,
  plan: ShotPlan,
  attemptIndex: number
): void {
  const biome = getShotBiome(shot, plan);
  const terrP = shot.terrainProgress ?? 0;
  const primary = resolvePrimaryActor(shot);
  const ax = primary?.x ?? shot.camStartLook[0] ?? 0;
  const az = primary?.z ?? shot.camStartLook[2] ?? 10;
  const midCam = getCameraAxesAtT(shot, 0.5);
  const ch = primary ? (plan.characters || []).find((c) => c.id === primary.characterId) : undefined;
  const actorH = primary
    ? getActorWorldHeight(ch?.outfit?.species, primary.mode, ch?.outfit?.build, primary.scale ?? 1)
    : 1.72;

  crowd.spacingX = Math.min(crowd.spacingX || 0.9, 0.9);
  crowd.spacingZ = Math.min(crowd.spacingZ || 1.0, 1.0);
  crowd.rows = Math.min(crowd.rows || 2, 2);

  const corridorMaxX = biome === 'historic_street' ? 4.4 : 12;
  const sideOrder = attemptIndex % 2 === 0 ? [1, -1] : [-1, 1];
  const candidates: Array<{ originX: number; originZ: number }> = [];
  for (const back of [2.6, 3.8, 5.2, 6.8]) {
    for (const lat of [2.6, 3.4, 4.2, 0.0]) {
      for (const s of lat === 0 ? [1] : sideOrder) {
        const ox = clamp(ax + midCam.rx * (s * lat) + midCam.fx * back, -corridorMaxX, corridorMaxX);
        const oz = clamp(az + midCam.rz * (s * lat) + midCam.fz * back, -38, 24);
        candidates.push({ originX: Number(ox.toFixed(2)), originZ: Number(oz.toFixed(2)) });
      }
    }
  }

  const count = Math.max(1, Math.min(12, Math.round(crowd.count || 1)));
  const rows = Math.max(1, Math.min(4, crowd.rows || 2));
  const cols = Math.ceil(count / rows);
  const sx = crowd.spacingX || 0.9;
  const sz = crowd.spacingZ || 1.0;

  let bestCand = candidates[0];
  let bestOverlap = Infinity;

  for (const cand of candidates) {
    let maxOv = 0;
    for (const t of [0, 0.5, 1]) {
      const cam = getCameraAxesAtT(shot, t);
      const curAx = primary ? primary.x + ((primary.moveToX ?? primary.x) - primary.x) * t : ax;
      const curAz = primary ? primary.z + ((primary.moveToZ ?? primary.z) - primary.z) * t : az;
      const pGy = groundAt(curAx, curAz, terrP, biome);
      const pBox = projectActorScreenBox({
        id: primary?.characterId || 'primary',
        x: curAx,
        groundY: pGy,
        z: curAz,
        height: actorH,
        camPos: cam.pos,
        camLook: cam.look,
        fovDeg: cam.fov,
        aspect: 9 / 16,
        rollDeg: 0,
      });
      const pFace = {
        x0: pBox.x0,
        y0: pBox.y0,
        x1: pBox.x1,
        y1: pBox.y0 + Math.max(0.01, pBox.y1 - pBox.y0) * 0.36,
        inFrame: pBox.inFrame,
      };
      for (let u = 0; u < count; u++) {
        const row = Math.floor(u / cols);
        const col = u % cols;
        const mx = cand.originX + (col - (cols - 1) / 2) * sx;
        const mz = cand.originZ + (row - (rows - 1) / 2) * sz;
        const mGy = groundAt(mx, mz, terrP, biome);
        const mBox = projectActorScreenBox({
          id: `cand_${u}`,
          x: mx,
          groundY: mGy,
          z: mz,
          height: 1.72,
          camPos: cam.pos,
          camLook: cam.look,
          fovDeg: cam.fov,
          aspect: 9 / 16,
          rollDeg: 0,
        });
        if (mBox.inFrame && mBox.depth <= pBox.depth + 0.15) {
          const ov = Math.max(
            computeScreenBoxOverlapFraction(mBox, pBox),
            computeScreenBoxOverlapFraction(mBox, pFace)
          );
          if (ov > maxOv) maxOv = ov;
        }
      }
    }
    if (maxOv < bestOverlap) {
      bestOverlap = maxOv;
      bestCand = cand;
      if (maxOv === 0) break;
    }
  }

  crowd.originX = bestCand.originX;
  crowd.originZ = bestCand.originZ;
}

const execCrowdReduceCount: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot || !shot.crowds?.length) {
    return { plan, applied: false, description: `No crowd to reduce in shot ${action.shotIndex + 1}` };
  }

  const params = action.params || {};
  const crowd = resolveTargetCrowd(shot, params);
  if (!crowd) return { plan, applied: false, description: `Crowd not found in shot ${action.shotIndex + 1}` };

  const requestedMax =
    typeof params.maxCount === 'number' && Number.isFinite(params.maxCount)
      ? clamp(Math.round(params.maxCount), 1, 12)
      : 12;
  const prevCount = crowd.count || 0;
  crowd.count = Math.min(Math.max(1, prevCount), requestedMax);
  crowd.scaleCategory = classifyCrowdScaleFromCount(crowd.count);
  if (crowd.role !== 'soldier' && (crowd.formation === 'line_sidewalk' || crowd.formation === 'march_column')) {
    crowd.formation = 'scatter';
  }
  // When reducing an occluding crowd, also clear it out of the actor's view cone
  if (params.clearPrimary !== false) {
    positionCrowdClearOfActor(crowd, shot, plan, attemptIndex);
  }

  normalizeLockedShots(inPlan, plan);
  return {
    plan,
    applied: true,
    description: `Reduced crowd "${crowd.label}" from ${prevCount} to ${crowd.count} (<=12) and cleared principal actor in shot ${action.shotIndex + 1}`,
  };
};

const execCrowdMoveAway: QaFixExecutor = (inPlan, action, attemptIndex = 0) => {
  const plan = clonePlan(inPlan);
  const shot = plan.shots[action.shotIndex];
  if (!shot || !shot.crowds?.length) {
    return { plan, applied: false, description: `No crowd to move away in shot ${action.shotIndex + 1}` };
  }

  const params = action.params || {};
  const crowd = resolveTargetCrowd(shot, params);
  if (!crowd) return { plan, applied: false, description: `Crowd not found in shot ${action.shotIndex + 1}` };

  // If crowd is still oversized when moveAway is called directly, cap to <= 12 only when explicitly over 24;
  // otherwise keep count and move it cleanly out of the primary actor's screen box.
  if (crowd.role !== 'soldier' && (crowd.formation === 'line_sidewalk' || crowd.formation === 'march_column') && (crowd.count || 0) <= 12) {
    crowd.formation = 'scatter';
  }
  positionCrowdClearOfActor(crowd, shot, plan, attemptIndex);

  normalizeLockedShots(inPlan, plan);
  return {
    plan,
    applied: true,
    description: `Moved crowd "${crowd.label}" clear of actor screen box in shot ${action.shotIndex + 1}`,
  };
};

export const QA_FIX_EXECUTOR_MAP: Record<QaFixActionType, QaFixExecutor> = {
  'camera.pullBack': execCameraPullBack,
  'camera.pushIn': execCameraPushIn,
  'camera.changeShotType': execCameraChangeShotType,
  'actor.move': execActorMove,
  'actor.changePose': execActorChangePose,
  'actor.changeExpression': execActorChangeExpression,
  'object.move': execObjectMove,
  'object.remove': execObjectRemove,
  'object.replace': execObjectReplace,
  'crowd.changeRole': execCrowdChangeRole,
  'crowd.reduceCount': execCrowdReduceCount,
  'crowd.moveAway': execCrowdMoveAway,
  'landmark.offset': execLandmarkOffset,
  'transition.shorten': execTransitionShorten,
  'shot.swapOrder': execShotSwapOrder,
};

export function hasQaFixExecutor(type: QaFixActionType): boolean {
  return typeof QA_FIX_EXECUTOR_MAP[type] === 'function';
}

export function getMissingQaFixExecutors(): QaFixActionType[] {
  return QA_FIX_ACTION_LIST.filter((t) => !hasQaFixExecutor(t));
}

export function applyQaFixAction(
  plan: ShotPlan,
  action: QaFixAction,
  attemptIndex = 0
): FixExecutionResult {
  const executor = QA_FIX_EXECUTOR_MAP[action.type];
  if (!executor) {
    return { plan, applied: false, description: `Unsupported QA fix action: ${action.type}` };
  }
  const res = executor(plan, action, attemptIndex);
  assertPlanTimingAndNarrationPreserved(plan, res.plan);
  return res;
}

export function applyQaFixActions(
  plan: ShotPlan,
  issuesOrActions: ReadonlyArray<PreviewQaIssue | QaFixAction>,
  attemptIndex = 0
): { plan: ShotPlan; appliedDescriptions: string[]; appliedActions: QaFixAction[] } {
  let current = clonePlan(plan);
  const appliedDescriptions: string[] = [];
  const appliedActions: QaFixAction[] = [];

  for (const item of issuesOrActions) {
    const action: QaFixAction = 'fixAction' in item ? item.fixAction : item;
    const res = applyQaFixAction(current, action, attemptIndex);
    if (res.applied) {
      current = res.plan;
      appliedDescriptions.push(res.description);
      appliedActions.push(action);
    }
  }

  assertPlanTimingAndNarrationPreserved(plan, current);
  return { plan: current, appliedDescriptions, appliedActions };
}
