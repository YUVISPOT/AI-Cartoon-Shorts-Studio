/**
 * server/cinematicDirector.ts
 *
 * AI Camera Director — server-side decision engine.
 * Analyses each shot's context and returns the best CameraPreset from the
 * RicksClips3000 knowledge base.
 *
 * Usage:
 *   import { chooseCameraPreset } from './cinematicDirector';
 *   const decision = chooseCameraPreset(context);
 */

import {
  CAMERA_PRESETS,
  SCALE_ALTERNATION,
  type CameraPreset,
  type DirectorContext,
  type DirectorDecision,
  type ShotScale,
} from '../src/shared/cinematicDirector';
import { getBiomeStageAnchor, sanitizeShotPlan } from '../src/engine/sceneSanitizer';
import type { ShotPlan, ShotSpec, EnvironmentBiome } from '../src/shared/types';

// ─── Narration Keyword Detectors ──────────────────────────────────────────────

function detectHasAction(narration: string): boolean {
  return /\b(fight|charge|run|rush|fire|shoot|attack|march|explode|launch|crash|fall|push|pull|throw|strike|hit)\b/i.test(narration);
}

function detectHasComedyBeat(narration: string): boolean {
  return /\b(but wait|except|unfortunately|however|problem is|backfires|oops|uh oh|turns out|actually|twist|irony|joke|absurd|funny|disaster)\b/i.test(narration);
}

function detectHasDataReveal(narration: string): boolean {
  // Numbers, percentages, specific labels, proper nouns in caps
  return /\b\d+[\s,.%]|\b(NO |FORBIDDEN|BANNED|ALERT|WARNING|INHIBIT)/i.test(narration) ||
    /\b[A-Z]{3,}\b/.test(narration);
}

function detectHasCrowd(narration: string): boolean {
  return /\b(army|armies|soldiers|troops|crowd|fleet|battalion|regiment|thousands|hundreds|masses|horde)\b/i.test(narration);
}

function detectHasExplosion(narration: string): boolean {
  return /\b(explode|explosion|blast|detonate|blow up|rocket|cannon|fireworks|bomb)\b/i.test(narration);
}

// ─── Main Director Function ───────────────────────────────────────────────────

/**
 * Choose the best camera preset for a shot given its context.
 * Enforces the RicksClips3000 shot rhythm and style rules.
 */
export function chooseCameraPreset(ctx: DirectorContext): DirectorDecision {
  const {
    shotIndex,
    totalShots,
    narration,
    isTwist,
    isFinal,
    prevScale,
    prevPrevScale,
    prevMovement,
  } = ctx;

  // Auto-detect context signals from narration
  const hasAction = ctx.hasAction ?? detectHasAction(narration);
  const hasComedyBeat = ctx.hasComedyBeat ?? detectHasComedyBeat(narration);
  const hasDataReveal = ctx.hasDataReveal ?? detectHasDataReveal(narration);
  const hasCrowd = ctx.hasCrowd ?? detectHasCrowd(narration);
  const hasExplosion = ctx.hasExplosion ?? detectHasExplosion(narration);

  // ── 1. Special: Final shot ─────────────────────────────────────────────────
  if (isFinal || shotIndex === totalShots - 1) {
    if (hasComedyBeat) {
      return makeDecision('comedy_hold_static', 'Finale comedy hold — static deadpan for punchline payoff', ctx, {
        transition: 'cut',
        needsForegroundDepth: true,
      });
    }
    return makeDecision('finale_pull_back', 'Final shot — wide pull-back to reveal full scale', ctx, {
      transition: 'cut',
      needsForegroundDepth: false,
    });
  }

  // ── 2. Special: Twist beat ────────────────────────────────────────────────
  if (isTwist) {
    return makeDecision('dutch_tilt_chaos', 'Twist beat — Dutch tilt shock reveal', ctx, {
      transition: 'whip',
      applyDutchTilt: true,
      energy: 'dynamic',
    });
  }

  // ── 3. Opening shot (first shot) ──────────────────────────────────────────
  if (shotIndex === 0) {
    if (hasCrowd) {
      return makeDecision('battle_army_pan', 'Opening — army establishing pan', ctx, {
        transition: 'cut',
        needsForegroundDepth: false,
      });
    }
    return makeDecision('opening_wide_establishing', 'Opening — crane-down establishing shot', ctx, {
      transition: 'cut',
      needsForegroundDepth: true,
    });
  }

  // ── 4. Explosion / FX beat ────────────────────────────────────────────────
  if (hasExplosion) {
    return makeDecision('low_angle_hero_cranup', 'Explosion beat — low angle hero crane up', ctx, {
      transition: 'whip',
      energy: 'dynamic',
      needsForegroundDepth: false,
    });
  }

  // ── 5. Army / crowd wide ──────────────────────────────────────────────────
  if (hasCrowd && prevScale !== 'extreme_wide') {
    return makeDecision('battle_army_pan', 'Crowd present — wide army pan', ctx, {
      transition: 'dissolve',
      energy: 'dynamic',
      needsForegroundDepth: false,
    });
  }

  // ── 6. Comedy / punchline hold ────────────────────────────────────────────
  if (hasComedyBeat) {
    return makeDecision('comedy_hold_static', 'Comedy beat — static deadpan hold', ctx, {
      transition: 'cut',
      energy: 'calm',
      needsExtremeExpression: true,
    });
  }

  // ── 7. Data / sign reveal (insert shot) ───────────────────────────────────
  if (hasDataReveal && prevScale !== 'extreme_close_up') {
    return makeDecision('extreme_closeup_insert', 'Data reveal — extreme close-up insert of sign/prop', ctx, {
      transition: 'cut',
      energy: 'dynamic',
      needsDataSignage: true,
    });
  }

  // ── 8. Action beat ────────────────────────────────────────────────────────
  if (hasAction) {
    // Track side if previous was wide or medium_wide
    if (prevScale === 'wide' || prevScale === 'extreme_wide') {
      return makeDecision('track_side_action', 'Action after wide — track side follow', ctx, {
        transition: 'cut',
        energy: 'dynamic',
        needsForegroundDepth: true,
      });
    }
    // Low angle for dramatic power
    if (prevScale === 'medium_close_up' || prevScale === 'extreme_close_up') {
      return makeDecision('low_angle_hero_cranup', 'Action after close-up — low angle hero crane', ctx, {
        transition: 'cut',
        energy: 'dynamic',
      });
    }
  }

  // ── 9. Scale alternation logic (core rhythm enforcer) ────────────────────
  const targetScale = chooseAlternatingScale(prevScale, prevPrevScale);

  // Every 3–4 shots, force a close-up insert
  const needsInsert = shotIndex % 3 === 2 && prevScale !== 'extreme_close_up';
  if (needsInsert && targetScale !== 'extreme_wide') {
    if (ctx.hasSpeaker) {
      return makeDecision('face_reaction_pushup', 'Insert beat — face reaction close-up', ctx, {
        transition: 'cut',
        energy: 'dynamic',
      });
    }
    return makeDecision('extreme_closeup_insert', 'Insert beat — prop/detail close-up', ctx, {
      transition: 'cut',
      energy: 'dynamic',
    });
  }

  // Map target scale to best preset
  switch (targetScale) {
    case 'extreme_wide':
    case 'wide':
      // Avoid wide if previous movement was also a pull_back
      if (prevMovement === 'pull_back') {
        return makeDecision('opening_wide_establishing', 'Wide establishing after non-pull-back', ctx, {
          transition: 'dissolve',
          needsForegroundDepth: true,
        });
      }
      return makeDecision('pull_back_scale_reveal', 'Wide — pull-back scale reveal', ctx, {
        transition: 'cut',
        needsForegroundDepth: true,
      });

    case 'medium_wide':
      if (hasAction) {
        return makeDecision('orbit_hero_reveal', 'Medium wide — orbit hero reveal', ctx, {
          transition: 'cut',
          energy: 'dynamic',
          needsForegroundDepth: true,
        });
      }
      return makeDecision('track_side_action', 'Medium wide — side view context', ctx, {
        transition: 'cut',
        needsForegroundDepth: true,
      });

    case 'medium_close_up':
      // Alternate between dolly and static for medium shots
      if (prevMovement === 'dolly_smooth' || prevMovement === 'static') {
        return makeDecision('medium_explanation_dolly', 'Medium close-up — dolly explanation', ctx, {
          transition: 'cut',
        });
      }
      return makeDecision('medium_static_speaker', 'Medium close-up — static speaker', ctx, {
        transition: 'cut',
        energy: 'calm',
      });

    case 'extreme_close_up':
    default:
      if (ctx.hasSpeaker) {
        return makeDecision('face_reaction_pushup', 'Extreme close-up — face reaction', ctx, {
          transition: 'cut',
        });
      }
      return makeDecision('extreme_closeup_insert', 'Extreme close-up — insert detail', ctx, {
        transition: 'cut',
        energy: 'dynamic',
      });
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function chooseAlternatingScale(
  prevScale: ShotScale | undefined,
  prevPrevScale: ShotScale | undefined
): ShotScale {
  if (!prevScale) return 'wide'; // Default opening scale
  const alternation = SCALE_ALTERNATION[prevScale];
  if (!alternation) return 'medium_close_up';
  const result = prevPrevScale ? alternation[prevPrevScale] : undefined;
  return result || 'medium_close_up';
}

function makeDecision(
  presetId: string,
  reason: string,
  ctx: DirectorContext,
  overrides: Partial<DirectorDecision> = {}
): DirectorDecision {
  const preset: CameraPreset = CAMERA_PRESETS[presetId] || CAMERA_PRESETS['medium_static_speaker'];
  return {
    presetId,
    scale: preset.scale,
    reason,
    applyDutchTilt: overrides.applyDutchTilt ?? false,
    transition: overrides.transition ?? preset.transition ?? 'cut',
    energy: overrides.energy ?? preset.energy,
    needsForegroundDepth: overrides.needsForegroundDepth ?? (preset.scale === 'wide' || preset.scale === 'medium_wide' || preset.scale === 'extreme_wide'),
    needsDataSignage: overrides.needsDataSignage ?? false,
    needsExtremeExpression: overrides.needsExtremeExpression ?? false,
  };
}

// ─── Enrich Shot Spec ─────────────────────────────────────────────────────────
//
// Apply a DirectorDecision back to a partial ShotSpec so it gets
// the preset's camera coordinates, movement, and energy.

export function applyDirectorDecisionToShot(
  shot: Record<string, unknown>,
  decision: DirectorDecision
): Record<string, unknown> {
  const preset = CAMERA_PRESETS[decision.presetId];
  if (!preset) return shot;

  return {
    ...shot,
    cameraAngle: preset.cameraAngle,
    cameraMovement: preset.cameraMovement,
    camStartPos: preset.camStartPos,
    camStartLook: preset.camStartLook,
    camEndPos: preset.camEndPos,
    camEndLook: preset.camEndLook,
    ...(preset.camVia ? { camVia: preset.camVia } : {}),
    fovStart: preset.fovStart,
    fovEnd: preset.fovEnd,
    ...(preset.rollDeg !== undefined ? { rollDeg: preset.rollDeg } : {}),
    energy: decision.energy,
    transition: decision.transition,
  };
}

// ─── Build Director Context from Shot Plan ─────────────────────────────────────
//
// Converts the existing shot plan data into a DirectorContext for the given shot.

export function buildDirectorContext(params: {
  shotIndex: number;
  totalShots: number;
  narration: string;
  isTwist?: boolean;
  hasSpeaker?: boolean;
  prevShotScale?: ShotScale;
  prevPrevShotScale?: ShotScale;
  prevMovement?: import('../src/shared/types').CameraMovementType;
}): DirectorContext {
  return {
    shotIndex: params.shotIndex,
    totalShots: params.totalShots,
    narration: params.narration,
    isTwist: params.isTwist,
    isFinal: params.shotIndex === params.totalShots - 1,
    prevScale: params.prevShotScale,
    prevPrevScale: params.prevPrevShotScale,
    prevMovement: params.prevMovement,
    hasSpeaker: params.hasSpeaker,
  };
}

/**
 * Executes a full cinematic directing pass over an entire ShotPlan,
 * adjusting camera angles, movements, FOVs, Dutch tilts, transitions,
 * and 3-plane depth framing according to RicksClips3000 rules.
 */
export function applyCinematicDirectorToPlan(plan: ShotPlan): ShotPlan {
  if (!plan.shots || plan.shots.length === 0) return plan;

  const biome: EnvironmentBiome = plan.biome || 'town_square';
  const [, anchorZ] = getBiomeStageAnchor(biome);

  let prevScale: ShotScale | undefined;
  let prevPrevScale: ShotScale | undefined;
  let prevMovement: import('../src/shared/types').CameraMovementType | undefined;

  const directedShots: ShotSpec[] = plan.shots.map((shot, shotIndex) => {
    const isTwist =
      shot.isTwist ||
      (plan.twistFrame > 0 && shot.startFrame <= plan.twistFrame && shot.endFrame >= plan.twistFrame);
    const hasSpeaker = Boolean(shot.speakerId || shot.dialogue);

    const ctx = buildDirectorContext({
      shotIndex,
      totalShots: plan.shots.length,
      narration: shot.narration || shot.sceneDescription || '',
      isTwist,
      hasSpeaker,
      prevShotScale: prevScale,
      prevPrevShotScale: prevPrevScale,
      prevMovement,
    });

    const decision = chooseCameraPreset(ctx);
    const preset = CAMERA_PRESETS[decision.presetId] || CAMERA_PRESETS['medium_static_speaker'];

    const actorZs = (shot.actors || [])
      .map((a) => a.z)
      .filter((z): z is number => typeof z === 'number' && Number.isFinite(z));
    const targetZ =
      actorZs.length > 0
        ? actorZs.reduce((sum, z) => sum + z, 0) / actorZs.length
        : anchorZ;

    const camStartPos: [number, number, number] = [
      preset.camStartPos[0],
      preset.camStartPos[1],
      targetZ + preset.camStartPos[2],
    ];
    const camStartLook: [number, number, number] = [
      preset.camStartLook[0],
      preset.camStartLook[1],
      targetZ + preset.camStartLook[2],
    ];
    const camEndPos: [number, number, number] = [
      preset.camEndPos[0],
      preset.camEndPos[1],
      targetZ + preset.camEndPos[2],
    ];
    const camEndLook: [number, number, number] = [
      preset.camEndLook[0],
      preset.camEndLook[1],
      targetZ + preset.camEndLook[2],
    ];
    const camVia: [number, number, number] | undefined = preset.camVia
      ? [preset.camVia[0], preset.camVia[1], targetZ + preset.camVia[2]]
      : undefined;

    let sceneObjects = [...(shot.sceneObjects || [])];
    if (decision.needsForegroundDepth && sceneObjects.length < 5) {
      const depthKind =
        biome === 'town_square'
          ? 'crate'
          : biome === 'desert_dunes'
          ? 'boulder'
          : 'tree';
      const hasDepth = sceneObjects.some((o) =>
        ['tree', 'boulder', 'crate', 'lantern', 'table'].includes(o.kind)
      );
      if (!hasDepth) {
        sceneObjects.push({
          kind: depthKind,
          x: shotIndex % 2 === 0 ? -1.8 : 1.8,
          z: targetZ + 1.8,
          scale: 0.85,
        });
      }
    }

    if (
      decision.needsDataSignage &&
      !sceneObjects.some((o) => o.kind === 'sign' || o.kind === 'newspaper')
    ) {
      const match = (shot.narration || '').match(/(\d+[\s,.%A-Za-z]+|[A-Z]{3,})/);
      if (match) {
        sceneObjects.push({
          kind: 'sign',
          x: 0,
          z: targetZ + 1.2,
          scale: 0.9,
          label: match[0].trim(),
        });
      }
    }

    prevPrevScale = prevScale;
    prevScale = decision.scale;
    prevMovement = preset.cameraMovement;

    return {
      ...shot,
      cameraAngle: preset.cameraAngle,
      cameraMovement: preset.cameraMovement,
      camStartPos,
      camStartLook,
      camEndPos,
      camEndLook,
      ...(camVia ? { camVia } : {}),
      fovStart: preset.fovStart,
      fovEnd: preset.fovEnd,
      rollDeg: decision.applyDutchTilt ? preset.rollDeg || 10 : shot.rollDeg || 0,
      energy: decision.energy,
      transition: decision.transition,
      sceneObjects,
    };
  });

  return sanitizeShotPlan({
    ...plan,
    shots: directedShots,
  });
}
