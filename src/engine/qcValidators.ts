import type {
  CameraShotType,
  QcCategory,
  QcCategorySummary,
  QcIssue,
  QcValidationReport,
  QcVideoInspection,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';
import {
  LANDMARK_OBJECT_KINDS,
  computeLandmarkHeadLineOffset,
  computeScreenBoxOverlapFraction,
  getActorWorldHeight,
  getShotFramingBounds,
  isBoxWithinMargin,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  projectPointToNdc,
  projectSceneObjectScreenBox,
  resolveStoryShotType,
  type ActorScreenBox,
  type Vec3,
} from './cameraDirector';
import { resolveCaptionSafeZone, type CaptionAvoidBox } from './subtitles';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { groundAt } from './terrain';
import { extractSceneObjectObstacles, getBiomeStaticObstacles } from './worldModules';

const LOW_SPECIES = new Set(['pig', 'frog', 'duck', 'cat', 'rabbit']);
export const MAX_ABSENT_SUBJECT_CONSECUTIVE_FRAMES = 6;
export const MIN_QC_SAMPLES_PER_SHOT = 8;
export const MIN_UNMARKED_SUBJECT_HEIGHT_FRACTION = 0.08;

/**
 * Returns at least `minSamples` evenly distributed frame indices across [startFrame, endFrame),
 * capped only by total frame count when a shot is shorter than `minSamples` frames.
 */
export function sampleShotFrames(
  startFrame: number,
  endFrame: number,
  minSamples = MIN_QC_SAMPLES_PER_SHOT
): number[] {
  const a = Math.round(startFrame);
  const b = Math.max(a + 1, Math.round(endFrame));
  const frameCount = b - a;
  if (frameCount <= 1) return [a];
  const targetCount = Math.min(frameCount, Math.max(MIN_QC_SAMPLES_PER_SHOT, minSamples));
  const out: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const f = Math.min(b - 1, Math.round(a + (i / (targetCount - 1)) * (b - 1 - a)));
    if (out.length === 0 || out[out.length - 1] !== f) out.push(f);
  }
  return out;
}

/**
 * Height exemptions only apply when a shot is explicitly authored as aerial/map/high-angle in shot metadata,
 * never solely from camera altitude.
 */
export function isExplicitMapOrAerialShot(shot: ShotSpec, _shotType?: CameraShotType): boolean {
  if (shot.cameraMovement === 'aerial_reveal') return true;
  if (shot.shotType === 'high_angle') return true;
  if (shot.fxHints?.some((h) => h === 'route_long' || h === 'route_short')) return true;
  const angleLower = (shot.cameraAngle || '').toLowerCase();
  return /\b(aerial|overhead|map|high[- ]?angle|bird'?s[- ]?eye|drone)\b/.test(angleLower);
}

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

      if (obj.kind === 'newspaper' && (!obj.label || /breaking\s*news/i.test(obj.label))) {
        issues.push({
          id: `scene-newspaper-headline-${shot.id}-${objId}`,
          category: 'scene',
          severity: 'warning',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: midF,
          code: 'GENERIC_NEWSPAPER_HEADLINE',
          subjectId: objId,
          autoFixable: true,
          message: `Shot "${shot.title}" newspaper "${objId}" lacks a shot-specific headline label.`,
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
    const sampleFrames = sampleShotFrames(a, b, MIN_QC_SAMPLES_PER_SHOT);

    const shotType = resolveStoryShotType(shot, plan.dialogue, plan.fps || 30);
    const framingBounds = getShotFramingBounds(shotType);
    const isAerialOverview = isExplicitMapOrAerialShot(shot, shotType);

    let reportedHeadCutoff = false;
    let reportedOutOfFrame = false;
    let reportedWallHit = false;
    let reportedImpMissing = false;
    let reportedTooSmall = false;
    let reportedMiddleThird = false;
    let reportedHorizon = false;
    let reportedWallDominates = false;
    let reportedCaptionOverlap = false;
    let reportedObjectOcclusion = false;
    let reportedLandmarkHead = false;
    let reportedTwoShotMargin = false;

    const crowdIds = new Set(
      (shot.crowds || []).map((c, cIdx) => c.id || `crowd_${cIdx}`)
    );
    const isCrowdActor = (actorId?: string) => {
      if (!actorId) return false;
      const str = String(actorId);
      return str.includes('crowd_') || crowdIds.has(str.replace(/_\d+$/, ''));
    };

    const resolvePrimary = (state: ReturnType<typeof compileShotPlanFrameForShotIndex>) =>
      state.actors.find((x) => {
        const base = String(x?.id || '').replace(/_\d+$/, '');
        return (
          base === shot.speakerId ||
          x?.id === shot.speakerId ||
          base === shot.followActorId ||
          x?.id === shot.followActorId
        );
      }) || state.actors.find((x) => !isCrowdActor(x.id));

    const compiledCache = new Map<number, ReturnType<typeof compileShotPlanFrameForShotIndex>>();
    const getStateAt = (frame: number) => {
      let cached = compiledCache.get(frame);
      if (!cached) {
        cached = compileShotPlanFrameForShotIndex(plan, sIdx, frame);
        compiledCache.set(frame, cached);
      }
      return cached;
    };

    // Check every frame in non-map shots for consecutive primary-actor absence (> 6 frames)
    if (!isAerialOverview) {
      let absentRun = 0;
      let runStartFrame = a;
      let maxAbsentRun = 0;
      let maxAbsentStartFrame = a;
      let absentSubjectId: string =
        shot.speakerId || shot.followActorId || shot.actors?.[0]?.characterId || 'primary';
      let lastReason = 'absent';

      for (let f = a; f < b; f++) {
        const st = getStateAt(f);
        const prim = resolvePrimary(st);
        let present = false;
        if (prim && prim.visible !== false) {
          absentSubjectId = prim.id;
          const ch = charById.get(prim.id);
          const species = (prim.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
          const isLow = LOW_SPECIES.has(species);
          const isSit = prim.opts?.mode === 'sit';
          const sc = prim.scale ?? 1;
          const gy = groundAt(prim.pos[0], prim.pos[1], st.world.progress, st.biome);
          const chestY = (prim.y ?? gy) + (isLow ? 0.42 : isSit ? 0.65 : 1.05) * sc;
          const bodyProj = projectPointToNdc(
            [prim.pos[0], chestY, prim.pos[1]],
            st.cam.pos as Vec3,
            st.cam.look as Vec3,
            st.cam.fov,
            aspect,
            st.cam.roll || 0
          );
          const actorH = getActorWorldHeight(species, prim.opts?.mode as string | undefined, ch?.outfit?.build, sc);
          const pBox = projectActorScreenBox({
            id: prim.id,
            x: prim.pos[0],
            groundY: prim.y ?? gy,
            z: prim.pos[1],
            height: actorH,
            camPos: st.cam.pos as Vec3,
            camLook: st.cam.look as Vec3,
            fovDeg: st.cam.fov,
            aspect,
            rollDeg: st.cam.roll || 0,
            isPrimary: true,
            isFocal: true,
          });
          present =
            bodyProj.depth > 0.2 &&
            Math.abs(bodyProj.x) <= 1.08 &&
            Math.abs(bodyProj.y) <= 1.12 &&
            pBox.inFrame;
          if (!present) {
            lastReason = `ndcX=${bodyProj.x.toFixed(2)}, depth=${bodyProj.depth.toFixed(2)}m`;
          }
        } else {
          lastReason = prim ? 'hidden' : 'missing';
        }

        if (!present) {
          if (absentRun === 0) runStartFrame = f;
          absentRun++;
          if (absentRun > maxAbsentRun) {
            maxAbsentRun = absentRun;
            maxAbsentStartFrame = runStartFrame;
          }
        } else {
          absentRun = 0;
        }
      }

      if (maxAbsentRun > MAX_ABSENT_SUBJECT_CONSECUTIVE_FRAMES) {
        reportedOutOfFrame = true;
        const isWildWhip = hasCartoonExaggerationCue(plan, sIdx, absentSubjectId) && shot.transition === 'whip';
        issues.push({
          id: `cam-oof-${shot.id}-${absentSubjectId}`,
          category: 'camera',
          severity: isWildWhip ? 'info' : 'error',
          shotIndex: sIdx,
          shotId: shot.id,
          frame: maxAbsentStartFrame,
          code: 'SUBJECT_OUT_OF_FRAME',
          subjectId: absentSubjectId,
          cartoonExaggeration: isWildWhip,
          message: `Shot "${shot.title}" primary subject "${absentSubjectId}" is absent/out-of-frame (${lastReason}) for ${maxAbsentRun} consecutive frames starting at frame ${maxAbsentStartFrame} (max allowed ${MAX_ABSENT_SUBJECT_CONSECUTIVE_FRAMES}).`,
        });
      }
    }

    for (const f of sampleFrames) {
      const state = getStateAt(f);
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

      const primary = resolvePrimary(state);

      if (primary && primary.visible !== false && !isAerialOverview) {
        const ch = charById.get(primary.id);
        const species = (primary.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
        const isLow = LOW_SPECIES.has(species);
        const isSit = primary.opts?.mode === 'sit';
        const sc = primary.scale ?? 1;
        const gy = groundAt(primary.pos[0], primary.pos[1], terrP, biome);
        const headY = gy + (isLow ? 0.78 : isSit ? 1.08 : 1.72) * sc;
        const actorHeight = getActorWorldHeight(species, primary.opts?.mode as string | undefined, ch?.outfit?.build, sc);

        const primaryBox = projectActorScreenBox({
          id: primary.id,
          x: primary.pos[0],
          groundY: primary.y ?? gy,
          z: primary.pos[1],
          height: actorHeight,
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          rollDeg: state.cam.roll || 0,
          isPrimary: true,
          isFocal: true,
        });

        const headProj = projectPointToNdc(
          [primary.pos[0], headY, primary.pos[1]],
          state.cam.pos as Vec3,
          state.cam.look as Vec3,
          state.cam.fov,
          aspect,
          state.cam.roll || 0
        );

        if (!reportedHeadCutoff && headProj.depth > 0.25 && headProj.y > 0.96 && shot.shotType !== 'closeup' && shot.shotType !== 'extreme_closeup') {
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

        const effectiveMinHeight = Math.max(
          MIN_UNMARKED_SUBJECT_HEIGHT_FRACTION,
          framingBounds.minHeight - 0.005
        );
        if (
          !reportedTooSmall &&
          primaryBox.inFrame &&
          primaryBox.heightFraction < effectiveMinHeight
        ) {
          reportedTooSmall = true;
          issues.push({
            id: `cam-small-${shot.id}-${primary.id}`,
            category: 'camera',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'SUBJECT_TOO_SMALL',
            subjectId: primary.id,
            autoFixable: true,
            message: `Shot "${shot.title}" (${shotType}) frames "${primary.id}" at ${(primaryBox.heightFraction * 100).toFixed(1)}% height (min ${Math.round(framingBounds.minHeight * 100)}%) at frame ${f}.`,
          });
        }

        if (
          !reportedMiddleThird &&
          framingBounds.requireMiddleThird &&
          primaryBox.inFrame &&
          (primaryBox.centerScreenY < 1 / 3 - 0.015 || primaryBox.centerScreenY > 2 / 3 + 0.015)
        ) {
          reportedMiddleThird = true;
          issues.push({
            id: `cam-middle-third-${shot.id}-${primary.id}`,
            category: 'camera',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'SUBJECT_NOT_IN_MIDDLE_THIRD',
            subjectId: primary.id,
            autoFixable: true,
            message: `Shot "${shot.title}" (${shotType}) places "${primary.id}" at screenY=${primaryBox.centerScreenY.toFixed(2)} outside middle third [0.33, 0.67] at frame ${f}.`,
          });
        }
      }

      if (!isAerialOverview) {
        const focusGroundY =
          primary && primary.visible !== false
            ? groundAt(primary.pos[0], primary.pos[1], terrP, biome)
            : groundAt(state.cam.look[0], state.cam.look[2], terrP, biome);

        const horizonWall = measureShotHorizonAndWall({
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          biome,
          terrP,
          focusGroundY,
          sceneObjects: state.sceneObjects || shot.sceneObjects,
        });

        if (!reportedHorizon && horizonWall.horizonScreenY < 0.48) {
          reportedHorizon = true;
          issues.push({
            id: `cam-horizon-${shot.id}`,
            category: 'camera',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'HORIZON_OUT_OF_LOWER_HALF',
            autoFixable: true,
            message: `Shot "${shot.title}" horizon sits in upper half (screenY=${horizonWall.horizonScreenY.toFixed(2)} < 0.50) at frame ${f}.`,
          });
        }

        if (!reportedWallDominates && horizonWall.wallCoverageFraction > 0.4) {
          reportedWallDominates = true;
          issues.push({
            id: `cam-wall-dom-${shot.id}`,
            category: 'camera',
            severity: 'error',
            shotIndex: sIdx,
            shotId: shot.id,
            frame: f,
            code: 'WALL_DOMINATES_FRAME',
            autoFixable: true,
            message: `Shot "${shot.title}" wall/cliff dominates ${Math.round(horizonWall.wallCoverageFraction * 100)}% of frame (> 40% limit) at frame ${f}.`,
          });
        }

        const hasSpokenOrNarration =
          Boolean(shot.narration && shot.narration.trim()) ||
          Boolean(shot.dialogue && shot.dialogue.trim());
        if (!reportedCaptionOverlap && hasSpokenOrNarration && state.actors.length > 0) {
          const primaryBoxes: ActorScreenBox[] = state.actors
            .filter((a) => a.visible !== false && !isCrowdActor(a.id))
            .map((a) => {
              const ch = charById.get(a.id);
              const sp = (a.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
              const gy = groundAt(a.pos[0], a.pos[1], terrP, biome);
              const h = getActorWorldHeight(sp, a.opts?.mode as string | undefined, ch?.outfit?.build, a.scale ?? 1);
              return projectActorScreenBox({
                id: a.id,
                x: a.pos[0],
                groundY: a.y ?? gy,
                z: a.pos[1],
                height: h,
                camPos: state.cam.pos as Vec3,
                camLook: state.cam.look as Vec3,
                fovDeg: state.cam.fov,
                aspect,
                rollDeg: state.cam.roll || 0,
                isPrimary: true,
                isFocal: a.id === primary?.id,
              });
            });
          const captionSafe = resolveCaptionSafeZone(primaryBoxes, 0.085);
          if (captionSafe.overlapsActor) {
            reportedCaptionOverlap = true;
            issues.push({
              id: `cam-caption-overlap-${shot.id}`,
              category: 'camera',
              severity: 'error',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'CAPTION_OVERLAPS_CHARACTER',
              autoFixable: true,
              message: `Shot "${shot.title}" captions overlap primary character body in both lower and upper safe zones at frame ${f}.`,
            });
          }
        }
      }

      // Check foreground scene object occlusion (>15%) in closeups and mediums
      const isCloseupOrMedium =
        shotType === 'closeup' ||
        shotType === 'extreme_closeup' ||
        shotType === 'reaction' ||
        shotType === 'medium' ||
        shotType === 'two_shot' ||
        shotType === 'ots';
      if (!reportedObjectOcclusion && isCloseupOrMedium && !isAerialOverview && primary && primary.visible !== false) {
        const ch = charById.get(primary.id);
        const species = (primary.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
        const sc = primary.scale ?? 1;
        const gy = groundAt(primary.pos[0], primary.pos[1], terrP, biome);
        const actorHeight = getActorWorldHeight(species, primary.opts?.mode as string | undefined, ch?.outfit?.build, sc);
        const primaryBox = projectActorScreenBox({
          id: primary.id,
          x: primary.pos[0],
          groundY: primary.y ?? gy,
          z: primary.pos[1],
          height: actorHeight,
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          rollDeg: state.cam.roll || 0,
        });
        const nonOccluding = new Set([
          'train_track',
          'potato_patch',
          'crops',
          'eiffel_tower',
          'historic_building',
          'hotel_facade',
          'warship',
          'boat',
          'gas_station',
          'streetlight',
        ]);
        for (let oIdx = 0; oIdx < (state.sceneObjects || []).length; oIdx++) {
          const obj = state.sceneObjects![oIdx];
          if (nonOccluding.has(obj.kind)) continue;
          if (
            (obj.kind === 'bench' || obj.kind === 'chair') &&
            primary.opts?.mode === 'sit' &&
            obj.z <= primary.pos[1] - 0.14
          ) {
            continue;
          }
          const ogy = groundAt(obj.x, obj.z, terrP, biome);
          const objBox = projectSceneObjectScreenBox({
            id: obj.id || `${obj.kind}_${oIdx}`,
            obj,
            groundY: ogy,
            camPos: state.cam.pos as Vec3,
            camLook: state.cam.look as Vec3,
            fovDeg: state.cam.fov,
            aspect,
            rollDeg: state.cam.roll || 0,
            carrier: obj.carriedByActorId
              ? {
                  x: primary.pos[0],
                  y: primary.y ?? gy,
                  z: primary.pos[1],
                  scale: sc,
                  kind: primary.kind,
                  dir: (primary.dir || [1, 0]) as [number, number],
                }
              : undefined,
          });
          if (objBox.inFrame && objBox.minDepth <= primaryBox.depth + 0.25) {
            const ov = computeScreenBoxOverlapFraction(objBox, primaryBox);
            if (ov > 0.15) {
              reportedObjectOcclusion = true;
              issues.push({
                id: `cam-obj-occlude-${shot.id}-${objBox.id}`,
                category: 'camera',
                severity: 'warning',
                shotIndex: sIdx,
                shotId: shot.id,
                frame: f,
                code: 'OBJECT_OCCLUDES_ACTOR',
                subjectId: objBox.id,
                autoFixable: true,
                message: `Shot "${shot.title}" (${shotType}) object "${objBox.id}" (${obj.kind}) covers ${Math.round(ov * 100)}% of primary actor "${primary.id}" (> 15% limit) at frame ${f}.`,
              });
              break;
            }
          }
        }
      }

      // Check landmark head-line sideways clearance (>= 2.5m) when landmark sits behind primary actor
      if (!reportedLandmarkHead && !isAerialOverview && primary && primary.visible !== false) {
        for (let oIdx = 0; oIdx < (state.sceneObjects || []).length; oIdx++) {
          const obj = state.sceneObjects![oIdx];
          if (!LANDMARK_OBJECT_KINDS.has(obj.kind)) continue;
          const off = computeLandmarkHeadLineOffset(
            [obj.x, obj.z],
            primary.pos,
            [state.cam.pos[0], state.cam.pos[2]]
          );
          if (off.along > 0 && Math.abs(off.sideways) < 2.5) {
            reportedLandmarkHead = true;
            issues.push({
              id: `cam-landmark-head-${shot.id}-${obj.id || obj.kind}`,
              category: 'camera',
              severity: 'warning',
              shotIndex: sIdx,
              shotId: shot.id,
              frame: f,
              code: 'LANDMARK_BEHIND_HEAD',
              subjectId: obj.id || obj.kind,
              autoFixable: true,
              message: `Shot "${shot.title}" landmark "${obj.kind}" is only ${Math.abs(off.sideways).toFixed(2)}m sideways from "${primary.id}"'s head line (< 2.5m minimum) at frame ${f}.`,
            });
            break;
          }
        }
      }

      // Check two-shot 5% margin for both principal actors
      if (!reportedTwoShotMargin && shotType === 'two_shot' && !isAerialOverview) {
        const principals = state.actors.filter((a) => a.visible !== false && !isCrowdActor(a.id));
        if (principals.length >= 2) {
          for (const act of principals.slice(0, 2)) {
            const ch = charById.get(act.id);
            const sp = (act.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
            const gy = groundAt(act.pos[0], act.pos[1], terrP, biome);
            const h = getActorWorldHeight(sp, act.opts?.mode as string | undefined, ch?.outfit?.build, act.scale ?? 1);
            const aBox = projectActorScreenBox({
              id: act.id,
              x: act.pos[0],
              groundY: act.y ?? gy,
              z: act.pos[1],
              height: h,
              camPos: state.cam.pos as Vec3,
              camLook: state.cam.look as Vec3,
              fovDeg: state.cam.fov,
              aspect,
              rollDeg: state.cam.roll || 0,
            });
            if (!isBoxWithinMargin(aBox, 0.05)) {
              reportedTwoShotMargin = true;
              issues.push({
                id: `cam-twoshot-margin-${shot.id}-${act.id}`,
                category: 'camera',
                severity: 'warning',
                shotIndex: sIdx,
                shotId: shot.id,
                frame: f,
                code: 'TWO_SHOT_ACTOR_OUT_OF_SAFE_FRAME',
                subjectId: act.id,
                autoFixable: true,
                message: `Shot "${shot.title}" (two_shot) places principal "${act.id}" outside 5% safe margin at frame ${f}.`,
              });
              break;
            }
          }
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

export function validateCaptionPlacementOverActors(
  actorBoxes: ReadonlyArray<CaptionAvoidBox>,
  captionRect: { x0: number; y0: number; x1: number; y1: number }
): boolean {
  for (const b of actorBoxes) {
    if (b.isPrimary === false) continue;
    const ox = Math.max(0, Math.min(captionRect.x1, b.x1) - Math.max(captionRect.x0, b.x0));
    const oy = Math.max(0, Math.min(captionRect.y1, b.y1) - Math.max(captionRect.y0, b.y0));
    if (ox > 0.005 && oy > 0.005) return false;
  }
  return true;
}

export interface ShotCameraMotionStats {
  shotIndex: number;
  shotId: string;
  frameCount: number;
  sampledFrames: number;
  avgMovePctPerFrame: number;
  maxStaticHoldFrames: number;
  maxStaticRunStartFrame: number;
}

export const MIN_CAMERA_MOVE_PCT_PER_FRAME = 0.0015; // 0.15% per frame average minimum
export const MAX_STATIC_HOLD_FRAMES = 4; // Fail on 4+ consecutive static frames

/**
 * Measures normalized frame-to-frame camera change across compiled frames for a shot,
 * guaranteeing >= 8 sampled frames whenever the shot has at least 8 frames.
 */
export function measureShotCameraMotion(
  plan: ShotPlan,
  shotIndex: number,
  timing?: TimingSummary | null
): ShotCameraMotionStats {
  const shot = plan.shots[shotIndex];
  if (!shot) {
    return {
      shotIndex,
      shotId: `shot_${shotIndex}`,
      frameCount: 0,
      sampledFrames: 0,
      avgMovePctPerFrame: 0,
      maxStaticHoldFrames: 0,
      maxStaticRunStartFrame: 0,
    };
  }
  const a = shot.startFrame;
  const b = Math.max(a + 1, shot.endFrame);
  const frameCount = b - a;
  if (frameCount < 2) {
    return {
      shotIndex,
      shotId: shot.id,
      frameCount,
      sampledFrames: frameCount,
      avgMovePctPerFrame: MIN_CAMERA_MOVE_PCT_PER_FRAME,
      maxStaticHoldFrames: frameCount,
      maxStaticRunStartFrame: a,
    };
  }
  const anchorSamples = sampleShotFrames(a, b, MIN_QC_SAMPLES_PER_SHOT);

  let sumDelta = 0;
  let steps = 0;
  let curHoldRun = 1;
  let maxHold = 1;
  let curRunStart = a;
  let maxRunStart = a;

  let prevCam = compileShotPlanFrameForShotIndex(plan, shotIndex, a, timing).cam;
  for (let f = a + 1; f < b; f++) {
    const cam = compileShotPlanFrameForShotIndex(plan, shotIndex, f, timing).cam;
    const focusDist = Math.max(
      1.5,
      Math.hypot(
        prevCam.pos[0] - prevCam.look[0],
        prevCam.pos[1] - prevCam.look[1],
        prevCam.pos[2] - prevCam.look[2]
      )
    );
    const posDelta =
      Math.hypot(
        cam.pos[0] - prevCam.pos[0],
        cam.pos[1] - prevCam.pos[1],
        cam.pos[2] - prevCam.pos[2]
      ) / focusDist;
    const lookDelta =
      Math.hypot(
        cam.look[0] - prevCam.look[0],
        cam.look[1] - prevCam.look[1],
        cam.look[2] - prevCam.look[2]
      ) / focusDist;
    const fovDelta =
      Math.abs((cam.fov || 40) - (prevCam.fov || 40)) / Math.max(20, prevCam.fov || 40);
    const rollDelta =
      Math.abs((cam.roll || 0) - (prevCam.roll || 0)) * (Math.PI / 180) * 0.25;
    const delta = Math.max(posDelta, Math.hypot(posDelta, lookDelta * 0.5, fovDelta, rollDelta));

    sumDelta += delta;
    steps++;

    if (delta < 0.0005) {
      if (curHoldRun === 1) curRunStart = f - 1;
      curHoldRun++;
      if (curHoldRun > maxHold) {
        maxHold = curHoldRun;
        maxRunStart = curRunStart;
      }
    } else {
      curHoldRun = 1;
    }

    prevCam = cam;
  }

  return {
    shotIndex,
    shotId: shot.id,
    frameCount,
    sampledFrames: Math.max(anchorSamples.length, frameCount),
    avgMovePctPerFrame: steps > 0 ? sumDelta / steps : 0,
    maxStaticHoldFrames: maxHold,
    maxStaticRunStartFrame: maxRunStart,
  };
}

/**
 * Task C Validator:
 * Measures actual compiled camera path motion per shot and FAILS when average camera motion
 * is below 0.15% per frame or when the camera holds static for 4+ consecutive frames.
 */
export function validateCameraMotion(plan: ShotPlan, timing?: TimingSummary | null): QcIssue[] {
  const issues: QcIssue[] = [];
  if (!plan.shots?.length) return issues;

  for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
    const shot = plan.shots[sIdx];
    const stats = measureShotCameraMotion(plan, sIdx, timing);
    if (stats.frameCount < 4) continue;

    if (stats.avgMovePctPerFrame < MIN_CAMERA_MOVE_PCT_PER_FRAME) {
      issues.push({
        id: `cam-motion-slow-${shot.id}`,
        category: 'camera',
        severity: 'error',
        shotIndex: sIdx,
        shotId: shot.id,
        frame: shot.startFrame,
        code: 'INSUFFICIENT_CAMERA_MOTION',
        autoFixable: !plan.usesMountainManDemo,
        message: `Shot "${shot.title}" average camera motion is ${(stats.avgMovePctPerFrame * 100).toFixed(3)}%/frame (minimum ${(MIN_CAMERA_MOVE_PCT_PER_FRAME * 100).toFixed(2)}%/frame).`,
      });
    }

    if (stats.maxStaticHoldFrames >= MAX_STATIC_HOLD_FRAMES) {
      issues.push({
        id: `cam-motion-static-hold-${shot.id}`,
        category: 'camera',
        severity: 'error',
        shotIndex: sIdx,
        shotId: shot.id,
        frame: stats.maxStaticRunStartFrame,
        code: 'CAMERA_STATIC_HOLD',
        autoFixable: !plan.usesMountainManDemo,
        message: `Shot "${shot.title}" holds camera static for ${stats.maxStaticHoldFrames} consecutive frames at frame ${stats.maxStaticRunStartFrame} (max allowed ${MAX_STATIC_HOLD_FRAMES - 1}).`,
      });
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
    timing?: TimingSummary | null;
    videoInspection?: QcVideoInspection;
    videoIssues?: QcIssue[];
  }
): QcValidationReport {
  const sceneIssues = validateSceneGeometry(plan);
  const cameraIssues = [
    ...validateCameraFraming(plan, options?.aspect ?? 9 / 16),
    ...validateCameraMotion(plan, options?.timing),
  ];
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
