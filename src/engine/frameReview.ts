import type { ShotPlan, ShotSpec, TimingSummary } from '../shared/types';
import { classifyShotEnergy } from './actionChoreography';
import {
  analyzeScriptSentences,
  diversifyPlanCameras,
  resolveSceneObjectsForShotFraming,
  validateShotVisualCompleteness,
} from './sceneValidation';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { groundAt } from './terrain';
import { enforceShotCameraFraming } from './cameraDirector';
import { validateCameraFraming, validateCameraMotion } from './qcValidators';

export interface FrameReviewIssue {
  shotIndex: number;
  shotId: string;
  frame: number;
  severity: 'error' | 'warning';
  code:
    | 'BAD_CAMERA_COORDS'
    | 'TERRAIN_CLIPPING'
    | 'CAMERA_TOO_CLOSE'
    | 'FROZEN_SHOT'
    | 'MISSING_VISUAL'
    | 'UNEXPECTED_LIPSYNC'
    | 'REPETITIVE_FRAMING'
    | 'SUBJECT_TOO_SMALL'
    | 'SUBJECT_NOT_IN_MIDDLE_THIRD'
    | 'HORIZON_OUT_OF_LOWER_HALF'
    | 'WALL_DOMINATES_FRAME'
    | 'CAPTION_OVERLAPS_CHARACTER'
    | 'HEAD_CUTOFF'
    | 'SUBJECT_OUT_OF_FRAME'
    | 'CAMERA_WALL_INTERSECTION'
    | 'INSUFFICIENT_CAMERA_MOTION'
    | 'CAMERA_STATIC_HOLD'
    | 'OBJECT_OCCLUDES_ACTOR'
    | 'GENERIC_NEWSPAPER_HEADLINE'
    | 'LANDMARK_BEHIND_HEAD'
    | 'TWO_SHOT_ACTOR_OUT_OF_SAFE_FRAME';
  message: string;
}

export interface FrameReviewReport {
  passed: boolean;
  totalShots: number;
  sampledFrames: number;
  issues: FrameReviewIssue[];
  summary: string;
}

export interface PixelLumaStats {
  p05: number;
  mean: number;
  p95: number;
  std: number;
  meanChroma: number;
  isDark: boolean;
  isBlown: boolean;
  isFlat: boolean;
}

/** Computes Rec.709 luminance percentiles & chroma spread from an RGBA pixel buffer (0..255). */
export function analyzePixelLumaStats(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): PixelLumaStats {
  const totalPixels = Math.max(1, width * height);
  const stride = Math.max(1, Math.floor(totalPixels / 2048));
  const lumas: number[] = [];
  let sum = 0;
  let sumSq = 0;
  let chromaSum = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p * 4;
    if (i + 2 >= rgba.length) break;
    const r = rgba[i] / 255;
    const g = rgba[i + 1] / 255;
    const b = rgba[i + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    lumas.push(y);
    sum += y;
    sumSq += y * y;
    chromaSum += chroma;
  }

  const n = Math.max(1, lumas.length);
  lumas.sort((a, b) => a - b);
  const p05 = lumas[Math.min(n - 1, Math.floor(n * 0.05))];
  const p95 = lumas[Math.min(n - 1, Math.floor(n * 0.95))];
  const mean = sum / n;
  const variance = Math.max(0, sumSq / n - mean * mean);
  const std = Math.sqrt(variance);
  const meanChroma = chromaSum / n;

  return {
    p05: Number(p05.toFixed(3)),
    mean: Number(mean.toFixed(3)),
    p95: Number(p95.toFixed(3)),
    std: Number(std.toFixed(3)),
    meanChroma: Number(meanChroma.toFixed(3)),
    isDark: p95 < 0.22 && mean < 0.14,
    isBlown: p05 > 0.85 || mean > 0.9,
    isFlat: std < 0.045,
  };
}

function hasExplicitDialogueForActor(
  plan: ShotPlan,
  shot: ShotSpec,
  rawOrResolvedId: string
): boolean {
  if (plan.dialogue && plan.dialogue.length > 0) {
    return plan.dialogue.some(
      (seg) => rawOrResolvedId === seg.speakerId || rawOrResolvedId.startsWith(`${seg.speakerId}_`)
    );
  }
  if (shot.dialogue && shot.dialogue.trim() && shot.speakerId) {
    return (
      rawOrResolvedId === shot.speakerId || rawOrResolvedId.startsWith(`${shot.speakerId}_`)
    );
  }
  return false;
}

/**
 * Evaluates sampled frame states across every shot in a ShotPlan for camera safety,
 * terrain clearance, frozen non-calm shots, script visual completeness,
 * strict dialogue-only lip-sync, and consecutive identical framing.
 */
export function reviewShotPlanFrames(
  plan: ShotPlan,
  timing?: TimingSummary | null
): FrameReviewReport {
  const issues: FrameReviewIssue[] = [];
  const shots = plan.shots || [];
  let sampledFrames = 0;

  if (!shots.length) {
    return {
      passed: false,
      totalShots: 0,
      sampledFrames: 0,
      issues: [
        {
          shotIndex: 0,
          shotId: 'empty',
          frame: 0,
          severity: 'error',
          code: 'MISSING_VISUAL',
          message: 'ShotPlan has no shots.',
        },
      ],
      summary: 'Review failed: empty shot plan.',
    };
  }

  let consecutiveSameFraming = 1;
  let prevSignature = '';
  let prevDist = -1;
  let prevAz = 0;
  let prevFov = 0;
  let prevMove = '';
  const scriptAnalyses = plan.usesMountainManDemo
    ? []
    : analyzeScriptSentences(
        shots.map((s) => s.narration || s.sceneDescription),
        plan.characters
      );

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    const startF = Math.max(0, shot.startFrame);
    const endF = Math.max(startF + 1, shot.endFrame - 1);
    const points = [
      startF,
      Math.round(startF + (endF - startF) * 0.25),
      Math.round(startF + (endF - startF) * 0.5),
      Math.round(startF + (endF - startF) * 0.75),
      endF,
    ];
    const uniquePoints = Array.from(new Set(points));
    const states = uniquePoints.map((f) => ({
      f,
      state: compileShotPlanFrameForShotIndex(plan, i, f, timing),
    }));
    sampledFrames += states.length;

    const biome = shot.environment || plan.biome || 'town_square';
    const terrP = shot.terrainProgress ?? 0;

    // 1. Camera sanity & terrain clearance across authored endpoints and sampled frames
    if (!plan.usesMountainManDemo) {
      const gStart = groundAt(shot.camStartPos[0], shot.camStartPos[2], terrP, biome);
      const gEnd = groundAt(shot.camEndPos[0], shot.camEndPos[2], terrP, biome);
      if (shot.camStartPos[1] < gStart + 0.35 || shot.camEndPos[1] < gEnd + 0.35) {
        issues.push({
          shotIndex: i,
          shotId: shot.id,
          frame: startF,
          severity: 'error',
          code: 'TERRAIN_CLIPPING',
          message: `Shot ${i + 1} camera keyframe clips terrain (startY=${shot.camStartPos[1].toFixed(2)}, endY=${shot.camEndPos[1].toFixed(2)}).`,
        });
      }
    }

    for (const { f, state } of states) {
      const { pos, look, fov } = state.cam;
      const allFinite =
        pos.every(Number.isFinite) && look.every(Number.isFinite) && Number.isFinite(fov);
      if (!allFinite) {
        issues.push({
          shotIndex: i,
          shotId: shot.id,
          frame: f,
          severity: 'error',
          code: 'BAD_CAMERA_COORDS',
          message: `Shot ${i + 1} has non-finite camera coordinates at frame ${f}.`,
        });
        break;
      }
      if (!plan.usesMountainManDemo) {
        const gCam = groundAt(pos[0], pos[2], terrP, biome);
        if (pos[1] < gCam + 0.35) {
          issues.push({
            shotIndex: i,
            shotId: shot.id,
            frame: f,
            severity: 'error',
            code: 'TERRAIN_CLIPPING',
            message: `Shot ${i + 1} camera clips terrain at frame ${f} (y=${pos[1].toFixed(2)} < ground+0.35=${(gCam + 0.35).toFixed(2)}).`,
          });
          break;
        }
      }
      const dist = Math.hypot(pos[0] - look[0], pos[1] - look[1], pos[2] - look[2]);
      if (dist < 1.25) {
        issues.push({
          shotIndex: i,
          shotId: shot.id,
          frame: f,
          severity: 'warning',
          code: 'CAMERA_TOO_CLOSE',
          message: `Shot ${i + 1} camera is too close to look target (${dist.toFixed(2)}m) at frame ${f}.`,
        });
        break;
      }
    }

    // 2. Strict dialogue-only lip-sync check
    for (const { f, state } of states) {
      for (const actor of state.actors) {
        if (actor.opts?.talkMouth) {
          const isAnimal =
            actor.outfit?.species && actor.outfit.species !== 'human';
          const allowed = hasExplicitDialogueForActor(plan, shot, actor.id);
          if (!allowed || (isAnimal && !plan.dialogue?.some((d) => actor.id.startsWith(`${d.speakerId}_`)))) {
            issues.push({
              shotIndex: i,
              shotId: shot.id,
              frame: f,
              severity: 'error',
              code: 'UNEXPECTED_LIPSYNC',
              message: `Actor ${actor.id} animated talkMouth on narrator-only/silent frame ${f}.`,
            });
            break;
          }
        }
      }
    }

    // 3. Frozen shot detection (non-calm, non-static shots with zero motion in cam & all actors)
    const energy = shot.energy || classifyShotEnergy(shot);
    if (!plan.usesMountainManDemo && shot.cameraMovement !== 'static' && states.length >= 2) {
      const first = states[0].state;
      const last = states[states.length - 1].state;
      const camDelta = Math.hypot(
        last.cam.pos[0] - first.cam.pos[0],
        last.cam.pos[1] - first.cam.pos[1],
        last.cam.pos[2] - first.cam.pos[2]
      );
      const lookDelta = Math.hypot(
        last.cam.look[0] - first.cam.look[0],
        last.cam.look[1] - first.cam.look[1],
        last.cam.look[2] - first.cam.look[2]
      );
      let actorMoved = false;
      for (let aIdx = 0; aIdx < first.actors.length; aIdx++) {
        const a0 = first.actors[aIdx];
        const a1 = last.actors[aIdx];
        if (!a1) continue;
        const pDiff = Math.hypot(a1.pos[0] - a0.pos[0], a1.pos[1] - a0.pos[1]);
        const optDiff =
          a0.opts?.phase !== a1.opts?.phase ||
          a0.opts?.tilt !== a1.opts?.tilt ||
          a0.opts?.headTilt !== a1.opts?.headTilt ||
          a0.opts?.look !== a1.opts?.look ||
          a0.opts?.blink !== a1.opts?.blink ||
          a0.opts?.talkMouth !== a1.opts?.talkMouth ||
          a0.opts?.k !== a1.opts?.k ||
          a0.opts?.flash !== a1.opts?.flash;
        if (pDiff > 0.02 || optDiff) {
          actorMoved = true;
          break;
        }
      }
      if (camDelta < 0.03 && lookDelta < 0.03 && !actorMoved && energy !== 'calm') {
        issues.push({
          shotIndex: i,
          shotId: shot.id,
          frame: startF,
          severity: 'warning',
          code: 'FROZEN_SHOT',
          message: `Shot ${i + 1} ("${shot.title}") shows near-zero camera and actor motion across ${startF}..${endF}.`,
        });
      }
    }

    // 4. Visual completeness check against script
    if (!plan.usesMountainManDemo) {
      const analysis = shot.visualAnalysis || scriptAnalyses[i];
      if (analysis) {
        const validation = validateShotVisualCompleteness(shot, analysis, plan.characters);
        if (!validation.valid && validation.missing.length > 0) {
          issues.push({
            shotIndex: i,
            shotId: shot.id,
            frame: startF,
            severity: 'warning',
            code: 'MISSING_VISUAL',
            message: `Shot ${i + 1}: ${validation.missing.join('; ')}`,
          });
        }
      }
    }

    // 5. Repetitive framing check (>= 3 consecutive identical or near-identical shot scale/angle/move)
    const sig = `${shot.cameraMovement}:${shot.camStartPos.map((v) => v.toFixed(1)).join(',')}:${shot.fovStart}`;
    const curDist = Math.hypot(
      shot.camStartPos[0] - shot.camStartLook[0],
      shot.camStartPos[1] - shot.camStartLook[1],
      shot.camStartPos[2] - shot.camStartLook[2]
    );
    const curAz = Math.atan2(
      shot.camStartPos[0] - shot.camStartLook[0],
      shot.camStartPos[2] - shot.camStartLook[2]
    );
    const nearSameScale =
      prevDist > 0 &&
      Math.abs(curDist - prevDist) < 1.0 &&
      Math.abs(curAz - prevAz) < 0.12 &&
      Math.abs((shot.fovStart || 40) - prevFov) < 2 &&
      shot.cameraMovement === prevMove;
    if (i > 0 && (sig === prevSignature || nearSameScale) && shot.cameraMovement !== 'static') {
      consecutiveSameFraming++;
      if (consecutiveSameFraming >= 3) {
        issues.push({
          shotIndex: i,
          shotId: shot.id,
          frame: startF,
          severity: 'warning',
          code: 'REPETITIVE_FRAMING',
          message: `Shot ${i + 1} repeats similar framing, shot scale, and camera move 3+ times in a row.`,
        });
      }
    } else {
      consecutiveSameFraming = 1;
    }
    prevSignature = sig;
    prevDist = curDist;
    prevAz = curAz;
    prevFov = shot.fovStart || 40;
    prevMove = shot.cameraMovement;
  }

  // 6. Camera framing, horizon placement, wall occlusion, caption safe-zone & camera motion validation
  const framingQcIssues = [
    ...validateCameraFraming(plan, 9 / 16),
    ...validateCameraMotion(plan, timing),
  ];
  for (const qi of framingQcIssues) {
    if (qi.severity === 'info') continue;
    issues.push({
      shotIndex: qi.shotIndex,
      shotId: qi.shotId,
      frame: qi.frame ?? plan.shots[qi.shotIndex]?.startFrame ?? 0,
      severity: qi.severity === 'error' ? 'error' : 'warning',
      code: qi.code as FrameReviewIssue['code'],
      message: qi.message,
    });
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warnCount = issues.filter((i) => i.severity === 'warning').length;
  const passed = errorCount === 0;
  const summary =
    issues.length === 0
      ? `Frame review passed: ${shots.length} shots (${sampledFrames} checkpoints), 0 issues.`
      : `Frame review: ${shots.length} shots (${sampledFrames} checkpoints), ${errorCount} error(s), ${warnCount} warning(s).`;

  return {
    passed,
    totalShots: shots.length,
    sampledFrames,
    issues,
    summary,
  };
}

/**
 * Safely repairs fixable camera clipping / frozen camera issues returned by reviewShotPlanFrames
 * without mutating MountainManDemo or breaking pinned action framing.
 */
export function autoRepairPlanIssues(plan: ShotPlan, report: FrameReviewReport): ShotPlan {
  if (!report.issues.length) return plan;

  const isFramingIssueCode = (code: FrameReviewIssue['code']) =>
    code === 'SUBJECT_TOO_SMALL' ||
    code === 'SUBJECT_OUT_OF_FRAME' ||
    code === 'SUBJECT_NOT_IN_MIDDLE_THIRD' ||
    code === 'HORIZON_OUT_OF_LOWER_HALF' ||
    code === 'WALL_DOMINATES_FRAME' ||
    code === 'CAPTION_OVERLAPS_CHARACTER' ||
    code === 'HEAD_CUTOFF' ||
    code === 'CAMERA_WALL_INTERSECTION' ||
    code === 'TWO_SHOT_ACTOR_OUT_OF_SAFE_FRAME';

  const applySingleRepairPass = (
    currentPlan: ShotPlan,
    currentReport: FrameReviewReport,
    allowDiversify: boolean
  ): { nextPlan: ShotPlan; passChanged: boolean } => {
    const shots = currentPlan.shots.map((s) => ({ ...s }));
    const enforcedThisPass = new Set<number>();
    let passChanged = false;

    for (const issue of currentReport.issues) {
      const shot = shots[issue.shotIndex];
      if (!shot) continue;
      const biome = shot.environment || currentPlan.biome || 'town_square';
      const terrP = shot.terrainProgress ?? 0;

      if (!currentPlan.usesMountainManDemo && issue.code === 'TERRAIN_CLIPPING') {
        const g0 = groundAt(shot.camStartPos[0], shot.camStartPos[2], terrP, biome);
        const g1 = groundAt(shot.camEndPos[0], shot.camEndPos[2], terrP, biome);
        shot.camStartPos = [
          shot.camStartPos[0],
          Math.max(shot.camStartPos[1], g0 + 1.05),
          shot.camStartPos[2],
        ];
        shot.camEndPos = [
          shot.camEndPos[0],
          Math.max(shot.camEndPos[1], g1 + 1.05),
          shot.camEndPos[2],
        ];
        passChanged = true;
      } else if (
        !currentPlan.usesMountainManDemo &&
        (issue.code === 'FROZEN_SHOT' ||
          issue.code === 'INSUFFICIENT_CAMERA_MOTION' ||
          issue.code === 'CAMERA_STATIC_HOLD')
      ) {
        const dx = shot.camStartPos[0] - shot.camStartLook[0];
        const dy = shot.camStartPos[1] - shot.camStartLook[1];
        const dz = shot.camStartPos[2] - shot.camStartLook[2];
        const pushFactor = 0.78;
        if (shot.cameraMovement === 'static' || issue.code === 'FROZEN_SHOT') {
          shot.cameraMovement = 'push_in';
        }
        shot.camEndPos = [
          shot.camStartLook[0] + dx * pushFactor,
          Math.max(
            groundAt(shot.camStartLook[0] + dx * pushFactor, shot.camStartLook[2] + dz * pushFactor, terrP, biome) + 0.65,
            shot.camStartLook[1] + dy * 0.9
          ),
          shot.camStartLook[2] + dz * pushFactor,
        ];
        shot.fovEnd = Math.min(shot.fovEnd || shot.fovStart || 40, (shot.fovStart || 40) - 3);
        passChanged = true;
      } else if (
        !currentPlan.usesMountainManDemo &&
        (issue.code === 'OBJECT_OCCLUDES_ACTOR' ||
          issue.code === 'GENERIC_NEWSPAPER_HEADLINE' ||
          issue.code === 'LANDMARK_BEHIND_HEAD')
      ) {
        const fixedShot = resolveSceneObjectsForShotFraming(shot, currentPlan.characters || [], biome);
        shots[issue.shotIndex] = fixedShot;
        passChanged = true;
      } else if (isFramingIssueCode(issue.code) && !enforcedThisPass.has(issue.shotIndex)) {
        enforcedThisPass.add(issue.shotIndex);
        const directed = enforceShotCameraFraming({
          shot,
          characters: currentPlan.characters || [],
          biome,
          terrP,
          dialogue: currentPlan.dialogue,
          fps: currentPlan.fps || 30,
        });
        if (directed.shotType !== shot.shotType) {
          shot.shotType = directed.shotType;
          if (directed.shotType === 'ots') {
            shot.cameraAngle = 'Over-the-shoulder shot';
          }
        }
        shot.camStartPos = directed.camStartPos;
        shot.camStartLook = directed.camStartLook;
        shot.camEndPos = directed.camEndPos;
        shot.camEndLook = directed.camEndLook;
        shot.fovStart = directed.fovStart;
        shot.fovEnd = directed.fovEnd;
        if (shot.camVia) {
          const midX = (directed.camStartPos[0] + directed.camEndPos[0]) * 0.5;
          const midY = (directed.camStartPos[1] + directed.camEndPos[1]) * 0.5;
          const midZ = (directed.camStartPos[2] + directed.camEndPos[2]) * 0.5;
          const midLookY = (directed.camStartLook[1] + directed.camEndLook[1]) * 0.5;
          const lateral = Math.max(-0.55, Math.min(0.55, shot.camVia[0] - midX));
          const safeX = biome === 'historic_street' ? Math.max(-5.5, Math.min(5.5, midX + lateral)) : midX + lateral;
          const gVia = groundAt(safeX, midZ, terrP, biome);
          const safeY = Math.max(gVia + 0.45, Math.min(midY, midLookY - 0.05));
          shot.camVia = [
            Number(safeX.toFixed(2)),
            Number(safeY.toFixed(2)),
            Number(midZ.toFixed(2)),
          ];
        }
        if (directed.actors) shot.actors = directed.actors;
        shots[issue.shotIndex] = resolveSceneObjectsForShotFraming(shot, currentPlan.characters || [], biome);
        passChanged = true;
      }
    }

    let fixedShots = shots;
    if (allowDiversify && !currentPlan.usesMountainManDemo && currentReport.issues.some((i) => i.code === 'REPETITIVE_FRAMING')) {
      fixedShots = diversifyPlanCameras(fixedShots, currentPlan.characters || [], currentPlan.biome, true);
      passChanged = true;
    }

    return {
      nextPlan: passChanged ? { ...currentPlan, shots: fixedShots } : currentPlan,
      passChanged,
    };
  };

  const first = applySingleRepairPass(plan, report, true);
  if (!first.passChanged || plan.usesMountainManDemo) {
    return first.nextPlan;
  }

  // Convergence pass: if diversification or compound errors leave any framing/motion errors, re-review and refine once
  const verifyReport = reviewShotPlanFrames(first.nextPlan, null);
  const remainingFixable = verifyReport.issues.some(
    (i) =>
      isFramingIssueCode(i.code) ||
      i.code === 'TERRAIN_CLIPPING' ||
      i.code === 'FROZEN_SHOT' ||
      i.code === 'INSUFFICIENT_CAMERA_MOTION' ||
      i.code === 'CAMERA_STATIC_HOLD' ||
      i.code === 'OBJECT_OCCLUDES_ACTOR' ||
      i.code === 'GENERIC_NEWSPAPER_HEADLINE' ||
      i.code === 'LANDMARK_BEHIND_HEAD'
  );
  if (!remainingFixable) {
    return first.nextPlan;
  }

  return applySingleRepairPass(first.nextPlan, verifyReport, false).nextPlan;
}

export function formatRenderedPixelQaSummary(
  frameReview: FrameReviewReport,
  pixelSamples: PixelLumaStats[]
): string {
  const darkCount = pixelSamples.filter((p) => p.isDark).length;
  const blownCount = pixelSamples.filter((p) => p.isBlown).length;
  const flatCount = pixelSamples.filter((p) => p.isFlat).length;
  const avgLuma =
    pixelSamples.length > 0
      ? pixelSamples.reduce((s, p) => s + p.mean, 0) / pixelSamples.length
      : 0;
  const pixelNote =
    pixelSamples.length > 0
      ? ` | Visual exposure mean=${avgLuma.toFixed(2)}, dark=${darkCount}, blown=${blownCount}, flat=${flatCount}`
      : '';
  return `${frameReview.summary}${pixelNote}`;
}
