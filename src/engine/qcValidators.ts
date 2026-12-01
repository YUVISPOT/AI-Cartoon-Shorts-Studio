import type {
  QcCategory,
  QcCategorySummary,
  QcIssue,
  QcValidationReport,
  QcVideoInspection,
  ShotPlan,
} from '../shared/types';
import { projectPointToNdc, type Vec3 } from './cameraDirector';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { groundAt } from './terrain';
import { extractSceneObjectObstacles, getBiomeStaticObstacles } from './worldModules';

const LOW_SPECIES = new Set(['pig', 'frog', 'duck', 'cat', 'rabbit']);

function isWaterPosition(x: number, z: number, biome: ShotPlan['biome'], gy: number): boolean {
  if (biome === 'bridge_river') {
    const onBridgeX = Math.abs(x) <= 2.35 && Math.abs(z) <= 6.2;
    return !onBridgeX && gy < 0.15;
  }
  if (biome === 'island_coast') {
    return z < -17.5 || gy < 0.08;
  }
  return false;
}

function hasCartoonExaggerationCue(plan: ShotPlan, shotIdx: number, actorId?: string): boolean {
  const shot = plan.shots[shotIdx];
  if (!shot) return false;
  if (shot.transition === 'whip' || Math.abs(shot.rollDeg || 0) > 2.5) return true;
  if (shot.emotion === 'comedy' || shot.emotion === 'shock') return true;
  const act = actorId
    ? (shot.actors || []).find((a) => a.characterId === actorId)
    : (shot.actors || [])[0];
  if (!act) return false;
  return Boolean(
    act.steamEars ||
      act.faceTint ||
      act.swirl ||
      act.action === 'laugh' ||
      act.action === 'shock' ||
      act.action === 'fall'
  );
}

/**
 * Validator 1: Scene Geometry & Placement Validator.
 * Checks actor-actor overlap, obstacle collisions, floating props, invalid water placement,
 * and broken physical hand-object interaction distances.
 */
export function validateSceneGeometry(plan: ShotPlan): QcIssue[] {
  const issues: QcIssue[] = [];
  if (!plan.shots?.length) {
    issues.push({
      id: 'scene-empty-plan',
      category: 'scene',
      severity: 'error',
      shotIndex: 0,
      shotId: 'none',
      code: 'EMPTY_SHOT_PLAN',
      message: 'Shot plan has zero shots.',
    });
    return issues;
  }

  for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
    const shot = plan.shots[sIdx];
    const biome = shot.environment || plan.biome || 'town_square';
    const terrP = shot.terrainProgress ?? 0;
    const midF = Math.round((shot.startFrame + shot.endFrame) * 0.5);
    const frameState = compileShotPlanFrameForShotIndex(plan, sIdx, midF);
    const staticObs = getBiomeStaticObstacles(biome);
    const dynamicObs = extractSceneObjectObstacles(frameState.sceneObjects || shot.sceneObjects || []);

    const crowdIds = new Set(
      (shot.crowds || []).map((c, cIdx) => c.id || `crowd_${cIdx}`)
    );
    const isCrowdActor = (actorId?: string) => {
      if (!actorId) return false;
      const str = String(actorId);
      return str.includes('crowd_') || crowdIds.has(str.replace(/_\d+$/, ''));
    };

    // 1. Actor-to-actor minimum distance (skip crowd/regiment formations)
    const primaryActors = frameState.actors.filter((a) => !isCrowdActor(a.id));
    for (let i = 0; i < primaryActors.length; i++) {
      for (let j = i + 1; j < primaryActors.length; j++) {
        const A = primaryActors[i];
        const B = primaryActors[j];
        if (A.visible === false || B.visible === false) continue;
        const d = Math.hypot(A.pos[0] - B.pos[0], A.pos[1] - B.pos[1]);
        const bothSitting = A.opts?.mode === 'sit' && B.opts?.mode === 'sit';
        const minSep = bothSitting ? 0.42 : 0.54;
        if (d < minSep) {
          issues.push({
            id: `scene-overlap-${shot.id}-${A.id}-${B.id}`,
            category: 'scene',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: midF,
            code: 'ACTOR_OVERLAP',
            subjectId: A.id,
            message: `Shot "${shot.title}" actors "${A.id}" and "${B.id}" overlap (${d.toFixed(2)}m apart, min ${minSep}m).`,
          });
        }
      }
    }

    // 2. Actor inside static biome obstacle or invalid water placement
    for (const act of primaryActors) {
      if (act.visible === false) continue;
      const ax = act.pos[0];
      const az = act.pos[1];
      const gy = groundAt(ax, az, terrP, biome);

      if (!plan.usesMountainManDemo && isWaterPosition(ax, az, biome, gy)) {
        issues.push({
          id: `scene-water-actor-${shot.id}-${act.id}`,
          category: 'scene',
          severity: 'error',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: midF,
          code: 'ACTOR_IN_WATER',
          subjectId: act.id,
          message: `Shot "${shot.title}" actor "${act.id}" is placed in water at (${ax.toFixed(1)}, ${az.toFixed(1)}).`,
        });
      }

      for (const ob of staticObs) {
        if (ob.kind === 'biome_wall') {
          if (
            Math.abs(ax - ob.x) < ob.halfW + 0.15 &&
            Math.abs(az - ob.z) < ob.halfD + 0.15
          ) {
            issues.push({
              id: `scene-wall-actor-${shot.id}-${act.id}-${ob.id}`,
              category: 'scene',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: midF,
              code: 'ACTOR_OBSTACLE_COLLISION',
              subjectId: act.id,
              message: `Shot "${shot.title}" actor "${act.id}" penetrates structure "${ob.id}".`,
            });
          }
        } else {
          const d = Math.hypot(ax - ob.x, az - ob.z);
          if (d < ob.radius * 0.78) {
            issues.push({
              id: `scene-ob-actor-${shot.id}-${act.id}-${ob.id}`,
              category: 'scene',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: midF,
              code: 'ACTOR_OBSTACLE_COLLISION',
              subjectId: act.id,
              message: `Shot "${shot.title}" actor "${act.id}" collides with "${ob.id}" (dist ${d.toFixed(2)}m < ${ob.radius.toFixed(2)}m).`,
            });
          }
        }
      }
    }

    // 3. Scene object grounding / water / obstacle penetration checks
    const objs = frameState.sceneObjects || shot.sceneObjects || [];
    for (let oIdx = 0; oIdx < objs.length; oIdx++) {
      const obj = objs[oIdx];
      const objId = obj.id || `${obj.kind}_${oIdx}`;
      const isWaterCraft = obj.kind === 'warship' || obj.kind === 'boat';
      if (isWaterCraft || obj.carriedByActorId) continue;

      const gy = groundAt(obj.x, obj.z, terrP, biome);
      if (obj.y !== undefined && Math.abs(obj.y - gy) > 0.45) {
        issues.push({
          id: `scene-floating-obj-${shot.id}-${objId}`,
          category: 'scene',
          severity: 'error',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: midF,
          code: obj.y > gy ? 'FLOATING_OBJECT' : 'UNDERGROUND_OBJECT',
          subjectId: objId,
          message: `Shot "${shot.title}" object "${objId}" (${obj.kind}) has Y=${obj.y.toFixed(2)} vs ground Y=${gy.toFixed(2)}.`,
        });
      }

      if (!plan.usesMountainManDemo && obj.kind !== 'flag' && isWaterPosition(obj.x, obj.z, biome, gy)) {
        issues.push({
          id: `scene-water-obj-${shot.id}-${objId}`,
          category: 'scene',
          severity: 'warning',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: midF,
          code: 'PROP_IN_WATER',
          subjectId: objId,
          message: `Shot "${shot.title}" prop "${objId}" sits inside water at (${obj.x.toFixed(1)}, ${obj.z.toFixed(1)}).`,
        });
      }

      for (const ob of staticObs) {
        if (ob.kind === 'biome_wall' && obj.kind === 'door') continue; // doors sit on walls
        const d = Math.hypot(obj.x - ob.x, obj.z - ob.z);
        if (d < ob.radius * 0.72) {
          issues.push({
            id: `scene-ob-obj-${shot.id}-${objId}-${ob.id}`,
            category: 'scene',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: midF,
            code: 'OBJECT_OBSTACLE_COLLISION',
            subjectId: objId,
            message: `Shot "${shot.title}" object "${objId}" overlaps biome obstacle "${ob.id}".`,
          });
        }
      }
    }

    // 4. Hand-object / interaction reach sanity check
    for (let aIdx = 0; aIdx < (shot.actors || []).length; aIdx++) {
      const placed = shot.actors[aIdx];
      const interKind =
        placed.interaction?.kind ||
        (placed.action === 'push_cart'
          ? 'push_cart'
          : placed.action === 'open_door'
          ? 'open_door'
          : placed.action === 'pickup'
          ? 'pickup'
          : placed.action === 'sit_on'
          ? 'sit_on'
          : undefined);
      if (!interKind || interKind === 'talk_to') continue;

      const targetObj = dynamicObs.find((o) =>
        placed.interaction?.objectId
          ? o.id === placed.interaction.objectId
          : interKind === 'push_cart'
          ? o.kind === 'shopping_cart' || o.kind === 'cart'
          : interKind === 'open_door'
          ? o.kind === 'door'
          : interKind === 'sit_on'
          ? o.kind === 'chair' || o.kind === 'bench'
          : o.kind === 'pickup_item' || o.kind === 'crate' || o.kind === 'document'
      );
      if (!targetObj) {
        issues.push({
          id: `scene-missing-target-${shot.id}-${placed.characterId}`,
          category: 'scene',
          severity: 'warning',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: midF,
          code: 'MISSING_INTERACTION_TARGET',
          subjectId: placed.characterId,
          message: `Shot "${shot.title}" actor "${placed.characterId}" uses "${interKind}" without a matching scene object.`,
        });
      }
    }
  }

  return issues;
}

/**
 * Validator 2: Camera Framing & Visibility Validator.
 * Detects cut-off heads, out-of-frame main speakers/important objects, and camera wall/obstacle intersections.
 */
export function validateCameraFraming(plan: ShotPlan, aspect = 9 / 16): QcIssue[] {
  const issues: QcIssue[] = [];
  if (!plan.shots?.length) return issues;

  const charById = new Map(plan.characters.map((c) => [c.id, c]));

  for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
    const shot = plan.shots[sIdx];
    const a = shot.startFrame;
    const b = Math.max(a + 1, shot.endFrame);
    const sampleFrames = Array.from(new Set([a, Math.round((a + b) * 0.5), Math.max(a, b - 1)]));

    let reportedHeadCutoff = false;
    let reportedOutOfFrame = false;
    let reportedWallHit = false;
    let reportedImpMissing = false;

    for (const f of sampleFrames) {
      const state = compileShotPlanFrameForShotIndex(plan, sIdx, f);
      const biome = state.biome;
      const terrP = state.world.progress;
      const staticObs = getBiomeStaticObstacles(biome);

      // Camera underground check
      const camGround = groundAt(state.cam.pos[0], state.cam.pos[2], terrP, biome);
      if (state.cam.pos[1] < camGround + 0.15) {
        issues.push({
          id: `cam-underground-${shot.id}-${f}`,
          category: 'camera',
          severity: 'error',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: f,
          code: 'CAMERA_UNDERGROUND',
          message: `Shot "${shot.title}" camera dips below terrain at frame ${f} (Y=${state.cam.pos[1].toFixed(2)} vs ground ${camGround.toFixed(2)}).`,
        });
        break;
      }

      // Camera inside static biome wall / fountain / large prop
      if (!reportedWallHit && !plan.usesMountainManDemo) {
        for (const ob of staticObs) {
          const hit =
            ob.kind === 'biome_wall'
              ? Math.abs(state.cam.pos[0] - ob.x) < ob.halfW + 0.25 &&
                Math.abs(state.cam.pos[2] - ob.z) < ob.halfD + 0.25 &&
                state.cam.pos[1] < ob.height + 0.2
              : Math.hypot(state.cam.pos[0] - ob.x, state.cam.pos[2] - ob.z) < ob.radius + 0.2 &&
                state.cam.pos[1] < ob.height + 0.2;
          if (hit) {
            reportedWallHit = true;
            issues.push({
              id: `cam-obstacle-${shot.id}-${ob.id}`,
              category: 'camera',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'CAMERA_WALL_INTERSECTION',
              subjectId: ob.id,
              message: `Shot "${shot.title}" camera intersects "${ob.id}" at frame ${f}.`,
            });
            break;
          }
        }
      }

      const crowdIds = new Set(
        (shot.crowds || []).map((c, cIdx) => c.id || `crowd_${cIdx}`)
      );
      const isCrowdActor = (actorId?: string) => {
        if (!actorId) return false;
        const str = String(actorId);
        return str.includes('crowd_') || crowdIds.has(str.replace(/_\d+$/, ''));
      };

      // Determine focal actor (active speaker -> followActorId -> first actor)
      const primary =
        state.actors.find((x) => {
          const base = String(x?.id || '').replace(/_\d+$/, '');
          return (
            base === shot.speakerId ||
            x?.id === shot.speakerId ||
            base === shot.followActorId ||
            x?.id === shot.followActorId
          );
        }) || state.actors.find((x) => !isCrowdActor(x.id));

      const isAerialOverview =
        state.cam.pos[1] > 40 ||
        (shot.cameraAngle || '').toLowerCase().includes('aerial') ||
        (shot.cameraAngle || '').toLowerCase().includes('overhead') ||
        (plan.usesMountainManDemo && shot.id === 'route');

      if (primary && primary.visible !== false && !isAerialOverview) {
        const ch = charById.get(primary.id);
        const species = (primary.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
        const isLow = LOW_SPECIES.has(species);
        const isSit = primary.opts?.mode === 'sit';
        const sc = primary.scale ?? 1;
        const gy = groundAt(primary.pos[0], primary.pos[1], terrP, biome);
        const headY = gy + (isLow ? 0.78 : isSit ? 1.08 : 1.72) * sc;
        const chestY = gy + (isLow ? 0.42 : isSit ? 0.65 : 1.05) * sc;

        const headProj = projectPointToNdc(
          [primary.pos[0], headY, primary.pos[1]],
          state.cam.pos as Vec3,
          state.cam.look as Vec3,
          state.cam.fov,
          aspect,
          state.cam.roll || 0
        );
        const bodyProj = projectPointToNdc(
          [primary.pos[0], chestY, primary.pos[1]],
          state.cam.pos as Vec3,
          state.cam.look as Vec3,
          state.cam.fov,
          aspect,
          state.cam.roll || 0
        );

        const isWildWhip = hasCartoonExaggerationCue(plan, sIdx, primary.id) && shot.transition === 'whip';

        if (!reportedOutOfFrame && (bodyProj.depth <= 0.2 || Math.abs(bodyProj.x) > 1.08)) {
          reportedOutOfFrame = true;
          issues.push({
            id: `cam-oof-${shot.id}-${primary.id}`,
            category: 'camera',
            severity: isWildWhip ? 'info' : 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'SUBJECT_OUT_OF_FRAME',
            subjectId: primary.id,
            cartoonExaggeration: isWildWhip,
            message: `Shot "${shot.title}" primary subject "${primary.id}" leaves frame (ndcX=${bodyProj.x.toFixed(2)}, depth=${bodyProj.depth.toFixed(2)}m) at frame ${f}.`,
          });
        }

        if (!reportedHeadCutoff && headProj.depth > 0.25 && headProj.y > 0.96 && shot.shotType !== 'closeup') {
          reportedHeadCutoff = true;
          issues.push({
            id: `cam-head-cut-${shot.id}-${primary.id}`,
            category: 'camera',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'HEAD_CUTOFF',
            subjectId: primary.id,
            message: `Shot "${shot.title}" cuts off "${primary.id}"'s head near top edge (ndcY=${headProj.y.toFixed(2)}) at frame ${f}.`,
          });
        }
      }

      // Check important story object stays visible when designated
      if (!reportedImpMissing && shot.importantObjectId) {
        const imp = (state.sceneObjects || []).find(
          (o, idx) => o.id === shot.importantObjectId || `${o.kind}_${idx}` === shot.importantObjectId
        );
        if (imp) {
          const objY = imp.y ?? groundAt(imp.x, imp.z, terrP, biome);
          const objProj = projectPointToNdc(
            [imp.x, objY + 0.5, imp.z],
            state.cam.pos as Vec3,
            state.cam.look as Vec3,
            state.cam.fov,
            aspect,
            state.cam.roll || 0
          );
          if (objProj.depth <= 0.2 || Math.abs(objProj.x) > 1.08 || Math.abs(objProj.y) > 1.08) {
            reportedImpMissing = true;
            issues.push({
              id: `cam-imp-missing-${shot.id}-${shot.importantObjectId}`,
              category: 'camera',
              severity: 'warning',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'IMPORTANT_OBJECT_OUT_OF_FRAME',
              subjectId: shot.importantObjectId,
              message: `Shot "${shot.title}" important story object "${shot.importantObjectId}" is outside camera frustum at frame ${f}.`,
            });
          }
        }
      }
    }
  }

  return issues;
}

/**
 * Validator 3: Animation & Rig Continuity Validator.
 * Detects intra-shot teleportation, foot-skate/treadmill mismatches, rig joint NaNs,
 * while preserving intentional cartoon exaggeration (steam ears, whip pans, shock squash).
 */
export function validateAnimationContinuity(plan: ShotPlan): QcIssue[] {
  const issues: QcIssue[] = [];
  if (!plan.shots?.length) return issues;

  const fps = Math.max(1, plan.fps || 30);

  for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
    const shot = plan.shots[sIdx];
    const a = shot.startFrame;
    const b = Math.max(a + 2, shot.endFrame);
    const durSec = (b - a) / fps;
    const step = Math.max(1, Math.floor((b - a) / 6));
    const sampleFrames: number[] = [];
    for (let f = a; f < b; f += step) sampleFrames.push(f);
    if (sampleFrames[sampleFrames.length - 1] !== b - 1) sampleFrames.push(b - 1);

    const prevPos = new Map<string, { f: number; x: number; z: number }>();
    const startPos = new Map<string, { x: number; z: number }>();
    const endPos = new Map<string, { x: number; z: number }>();
    const walkCount = new Map<string, number>();
    const standCount = new Map<string, number>();
    const fallOrCarry = new Set<string>();

    let shotNaNReported = false;
    let shotTeleportReported = false;

    const crowdIds = new Set(
      (shot.crowds || []).map((c, cIdx) => c.id || `crowd_${cIdx}`)
    );
    const isCrowdActor = (actorId?: string) => {
      if (!actorId) return false;
      const str = String(actorId);
      return str.includes('crowd_') || crowdIds.has(str.replace(/_\d+$/, ''));
    };

    for (const f of sampleFrames) {
      const state = compileShotPlanFrameForShotIndex(plan, sIdx, f);
      for (const act of state.actors) {
        if (isCrowdActor(act.id) || act.visible === false) continue;
        const [x, z] = act.pos;
        if (!Number.isFinite(x) || !Number.isFinite(z)) {
          if (!shotNaNReported) {
            shotNaNReported = true;
            issues.push({
              id: `anim-nan-${shot.id}-${act.id}`,
              category: 'animation',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'ACTOR_NAN_POSITION',
              subjectId: act.id,
              message: `Shot "${shot.title}" actor "${act.id}" produced non-finite position at frame ${f}.`,
            });
          }
          continue;
        }

        if (!startPos.has(act.id)) startPos.set(act.id, { x, z });
        endPos.set(act.id, { x, z });

        const mode = String(act.opts?.mode || 'stand');
        if (mode === 'walk' || mode === 'run' || mode === 'march' || mode === 'push') {
          walkCount.set(act.id, (walkCount.get(act.id) || 0) + 1);
        } else {
          standCount.set(act.id, (standCount.get(act.id) || 0) + 1);
        }
        if (mode === 'fall' || act.opts?.talking || act.carriedObjectId) {
          fallOrCarry.add(act.id);
        }

        const prev = prevPos.get(act.id);
        if (prev && f > prev.f && !shotTeleportReported) {
          const dt = (f - prev.f) / fps;
          const distMoved = Math.hypot(x - prev.x, z - prev.z);
          const speed = distMoved / Math.max(1 / fps, dt);
          const cartoonSlip = hasCartoonExaggerationCue(plan, sIdx, act.id);
          if (speed > 11.5) {
            shotTeleportReported = true;
            issues.push({
              id: `anim-teleport-${shot.id}-${act.id}`,
              category: 'animation',
              severity: cartoonSlip ? 'warning' : 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'TELEPORT_JUMP',
              subjectId: act.id,
              cartoonExaggeration: cartoonSlip,
              message: `Shot "${shot.title}" actor "${act.id}" moved ${distMoved.toFixed(2)}m in ${dt.toFixed(2)}s (${speed.toFixed(1)} m/s) around frame ${f}.`,
            });
          }
        }
        prevPos.set(act.id, { f, x, z });

        // Verify 2D character sprite transform parameters contain finite values
        if (f === sampleFrames[Math.floor(sampleFrames.length / 2)] && !plan.usesMountainManDemo) {
          const scaleVal = act.scale ?? 1;
          const tiltVal = Number(act.opts?.tilt || 0);
          if (!Number.isFinite(scaleVal) || scaleVal <= 0 || !Number.isFinite(tiltVal)) {
            issues.push({
              id: `anim-rig-nan-${shot.id}-${act.id}`,
              category: 'animation',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'RIG_POSE_NAN',
              subjectId: act.id,
              message: `Shot "${shot.title}" 2D sprite transform produced invalid parameters for "${act.id}".`,
            });
          }
        }
      }
    }

    // Treadmill / sliding check across shot duration (skip Mountain Man demo & comic exaggeration)
    if (!plan.usesMountainManDemo && durSec >= 0.7) {
      for (const [id, st] of startPos) {
        const en = endPos.get(id);
        if (!en) continue;
        const disp = Math.hypot(en.x - st.x, en.z - st.z);
        const w = walkCount.get(id) || 0;
        const s = standCount.get(id) || 0;
        const baseId = String(id || '').replace(/_\d+$/, '');
        const placed = (shot.actors || []).find(
          (pa) => pa.characterId === id || pa.characterId === baseId
        );
        const isIntentionalMarch = placed?.mode === 'march';
        const cartoon = hasCartoonExaggerationCue(plan, sIdx, baseId);

        if ((w >= 3 || placed?.mode === 'walk' || placed?.mode === 'run') && s === 0 && disp < 0.08 && !isIntentionalMarch) {
          issues.push({
            id: `anim-treadmill-${shot.id}-${id}`,
            category: 'animation',
            severity: cartoon ? 'info' : 'warning',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: a,
            code: 'TREADMILL_WALK',
            subjectId: id,
            cartoonExaggeration: cartoon,
            message: `Shot "${shot.title}" actor "${id}" plays walk/run gait across ${durSec.toFixed(1)}s with ${disp.toFixed(2)}m travel.`,
          });
        } else if ((placed?.mode === 'walk' || placed?.mode === 'run') && disp < 0.08 && !isIntentionalMarch) {
          issues.push({
            id: `anim-treadmill-${shot.id}-${id}`,
            category: 'animation',
            severity: cartoon ? 'info' : 'warning',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: a,
            code: 'TREADMILL_WALK',
            subjectId: id,
            cartoonExaggeration: cartoon,
            message: `Shot "${shot.title}" actor "${id}" is authored as "${placed.mode}" without destination travel (${disp.toFixed(2)}m).`,
          });
        } else if (s >= 3 && w === 0 && disp > 2.2 && !fallOrCarry.has(id)) {
          issues.push({
            id: `anim-slide-${shot.id}-${id}`,
            category: 'animation',
            severity: cartoon ? 'info' : 'warning',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: a,
            code: 'SLIDING_STAND',
            subjectId: id,
            cartoonExaggeration: cartoon,
            message: `Shot "${shot.title}" actor "${id}" translates ${disp.toFixed(2)}m while in standing pose (possible foot skate).`,
          });
        }
      }
    }

    // Notice intentional cartoon exaggeration positively as non-blocking info
    if (hasCartoonExaggerationCue(plan, sIdx)) {
      issues.push({
        id: `anim-cartoon-cue-${shot.id}`,
        category: 'animation',
        severity: 'info',
        shotIndex: sIdx,
        shotId: shot.id,
        frame: a,
        code: 'CARTOON_EXAGGERATION_ALLOWED',
        cartoonExaggeration: true,
        message: `Shot "${shot.title}" uses intentional cartoon exaggeration (preserved without blocking QC).`,
      });
    }
  }

  return issues;
}

function summarizeCategory(category: QcCategory, issues: QcIssue[]): QcCategorySummary {
  const catIssues = issues.filter((i) => i.category === category);
  const errorCount = catIssues.filter((i) => i.severity === 'error').length;
  const warningCount = catIssues.filter((i) => i.severity === 'warning').length;
  const infoCount = catIssues.filter((i) => i.severity === 'info').length;
  return {
    category,
    passed: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
  };
}

/**
 * Combines all 3 independent ShotPlan validators plus optional server MP4/frame inspection into a QcValidationReport.
 */
export function validateShotPlanQuality(
  plan: ShotPlan,
  options?: {
    aspect?: number;
    videoInspection?: QcVideoInspection;
    videoIssues?: QcIssue[];
  }
): QcValidationReport {
  const sceneIssues = validateSceneGeometry(plan);
  const cameraIssues = validateCameraFraming(plan, options?.aspect ?? 9 / 16);
  const animIssues = validateAnimationContinuity(plan);
  const videoIssues = options?.videoIssues || [];

  const issues = [...sceneIssues, ...cameraIssues, ...animIssues, ...videoIssues];
  const categories: QcCategorySummary[] = [
    summarizeCategory('scene', issues),
    summarizeCategory('camera', issues),
    summarizeCategory('animation', issues),
    ...(options?.videoInspection ? [summarizeCategory('video', issues)] : []),
  ];

  const blockingErrorCount = issues.filter((i) => i.severity === 'error' && !i.cartoonExaggeration).length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  return {
    generatedAt: new Date().toISOString(),
    passed: blockingErrorCount === 0,
    blockingErrorCount,
    warningCount,
    infoCount,
    categories,
    issues,
    videoInspection: options?.videoInspection,
  };
}
