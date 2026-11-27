/**
 * Reference style: "ink explainer" shorts — flat 2D bean-head cartoon cards acting in a rich,
 * painted 3D world, cut like a viral explainer (constant camera motion, tight close-ups,
 * macro prop inserts, one-word captions, lighting that follows the story).
 *
 * Everything here is a PURE function over the existing ShotPlan data model (no three.js, no DOM,
 * no network), so it can run inside the server planner, the renderer and unit tests.
 *
 * Provenance of the numbers in REFERENCE_STYLE.measured: taken from the supplied reference
 * clip "How One Cart Stopped an Entire Army" (1080x1920, 66.9 s) with ffmpeg:
 *   - integrated loudness -14.1 LUFS, loudness range 2.9 LU
 *   - 0 % of frames are static (mean abs frame difference ~10/255 at 90x160) -> the camera never rests
 *   - captions: one word at a time (two at most), white heavy sans with a dark outline,
 *     centred horizontally at ~70 % of frame height
 * `rhythm` values are an ESTIMATE read from a 1-frame-per-2-seconds contact sheet (almost every
 * tile is a new composition). Hard-cut detection is unreliable on this clip because the camera
 * glides continuously, so treat them as tunable targets, not measurements.
 */
import type {
  CameraShotType,
  LightPresetId,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';

export type ShotScale = 'insert' | 'close' | 'medium' | 'wide';

export interface ReferenceStyleProfile {
  id: 'ink_explainer_3d';
  measured: {
    durationSec: number;
    width: number;
    height: number;
    loudnessLufs: number;
    loudnessRangeLu: number;
    staticFramePct: number;
  };
  rhythm: {
    /** Pieces longer than this get split into beats. */
    maxShotSec: number;
    /** Never create a beat shorter than this. */
    minShotSec: number;
    /** Never allow this many shots in a row at the same scale. */
    maxSameScaleRun: number;
  };
  captions: {
    mode: 'word_pop';
    maxWordsPerChunk: number;
    maxCharsPerChunk: number;
    yFrac: number;
    fontWidthFrac: number;
  };
  /** Camera distance (metres) from the look target for each scale, plus lens + depth of field. */
  scales: Record<ShotScale, { dist: number; fov: number; minDist: number; dofStrength?: number }>;
  /** Fractional dolly-in applied across a beat so no frame is static. */
  pushIn: number;
}

export const REFERENCE_STYLE: ReferenceStyleProfile = {
  id: 'ink_explainer_3d',
  measured: {
    durationSec: 66.86,
    width: 1080,
    height: 1920,
    loudnessLufs: -14.1,
    loudnessRangeLu: 2.9,
    staticFramePct: 0,
  },
  rhythm: { maxShotSec: 3.4, minShotSec: 0.9, maxSameScaleRun: 2 },
  captions: { mode: 'word_pop', maxWordsPerChunk: 2, maxCharsPerChunk: 12, yFrac: 0.7, fontWidthFrac: 0.075 },
  scales: {
    insert: { dist: 1.7, fov: 30, minDist: 1.3, dofStrength: 10 },
    close: { dist: 3.2, fov: 34, minDist: 2.2, dofStrength: 8.5 },
    medium: { dist: 7.0, fov: 40, minDist: 4.5 },
    wide: { dist: 15, fov: 46, minDist: 10 },
  },
  pushIn: 0.07,
};

type Vec3 = [number, number, number];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const scale3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Classify how tight a shot already is from its camera-to-target distance. */
export function classifyShotScale(shot: Pick<ShotSpec, 'camStartPos' | 'camStartLook' | 'camEndPos' | 'camEndLook'>): ShotScale {
  const d0 = len3(sub3(shot.camStartPos, shot.camStartLook));
  const d1 = len3(sub3(shot.camEndPos, shot.camEndLook));
  const d = (d0 + d1) / 2;
  if (d < 2.4) return 'insert';
  if (d < 5.2) return 'close';
  if (d < 12) return 'medium';
  return 'wide';
}

const SHOT_TYPE_FOR_SCALE: Record<ShotScale, CameraShotType> = {
  insert: 'closeup',
  close: 'closeup',
  medium: 'medium',
  wide: 'establishing',
};

/** Deterministic scale rotation that opens on a close-up (the reference opens on a face + prop). */
const SCALE_CYCLE: ShotScale[] = ['close', 'wide', 'medium', 'insert', 'close', 'medium', 'wide', 'insert'];

/** Pick the next scale, never exceeding maxSameScaleRun identical scales in a row. */
export function chooseNextScale(history: ShotScale[], preferred: ShotScale, maxRun = REFERENCE_STYLE.rhythm.maxSameScaleRun): ShotScale {
  const tail = history.slice(-maxRun);
  const wouldRepeat = tail.length === maxRun && tail.every((s) => s === preferred);
  if (!wouldRepeat) return preferred;
  const alternatives = SCALE_CYCLE.filter((s) => s !== preferred);
  const last = history[history.length - 1];
  return alternatives.find((s) => s !== last) ?? alternatives[0];
}

// ---------------------------------------------------------------------------------------------
// Beat splitting
// ---------------------------------------------------------------------------------------------

interface FramedWord {
  word: string;
  f: number;
}

function narrationWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Frame position of each narration word inside [startFrame, endFrame). */
export function wordFramesForShot(
  shot: Pick<ShotSpec, 'narration' | 'startFrame' | 'endFrame'>,
  timing: TimingSummary | null | undefined
): FramedWord[] {
  const words = narrationWords(shot.narration || '');
  if (!words.length) return [];
  const total = shot.endFrame - shot.startFrame;

  const timed = (timing?.words || []).filter((w) => w.f >= shot.startFrame && w.f < shot.endFrame);
  if (timed.length === words.length) {
    return words.map((word, i) => ({ word, f: timed[i].f }));
  }
  // Fallback: spread words over the window weighted by length (a proxy for syllables).
  const weights = words.map((w) => Math.max(1, w.replace(/[^A-Za-z0-9]/g, '').length));
  const sum = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return words.map((word, i) => {
    const f = shot.startFrame + Math.round((acc / sum) * total);
    acc += weights[i];
    return { word, f };
  });
}

/**
 * Boundary frames (excluding start and end) that cut a shot into beats no longer than maxSec and
 * no shorter than minSec. Cuts land on word starts; a dynamic program picks the set of cuts whose
 * beats are closest to an even split, with a bonus for cutting right after a clause-ending word.
 * Returns [] when the shot is already short enough or no valid cut set exists.
 */
export function planBeatBoundaries(
  shot: Pick<ShotSpec, 'narration' | 'startFrame' | 'endFrame'>,
  timing: TimingSummary | null | undefined,
  fps: number,
  profile: ReferenceStyleProfile = REFERENCE_STYLE
): number[] {
  const total = shot.endFrame - shot.startFrame;
  const maxFrames = Math.round(profile.rhythm.maxShotSec * fps);
  const minFrames = Math.round(profile.rhythm.minShotSec * fps);
  if (total <= maxFrames) return [];

  const framed = wordFramesForShot(shot, timing);
  if (framed.length < 2) return [];

  // Candidate cut points: start, each word start (clause flag = previous word ends a clause), end.
  const pts: { f: number; clause: boolean }[] = [{ f: shot.startFrame, clause: false }];
  for (let i = 1; i < framed.length; i++) {
    const f = framed[i].f;
    if (f <= pts[pts.length - 1].f || f >= shot.endFrame) continue;
    pts.push({ f, clause: /[,;:.!?—]$/.test(framed[i - 1].word) });
  }
  pts.push({ f: shot.endFrame, clause: false });

  const target = total / Math.ceil(total / maxFrames);
  const best: number[] = pts.map(() => Number.POSITIVE_INFINITY);
  const from: number[] = pts.map(() => -1);
  best[0] = 0;
  for (let j = 1; j < pts.length; j++) {
    for (let i = 0; i < j; i++) {
      if (!Number.isFinite(best[i])) continue;
      const len = pts[j].f - pts[i].f;
      if (len < minFrames || len > maxFrames) continue;
      const isCut = j < pts.length - 1;
      const cost = best[i] + ((len - target) / target) ** 2 + 0.05 + (isCut && pts[j].clause ? -0.35 : 0);
      if (cost < best[j]) {
        best[j] = cost;
        from[j] = i;
      }
    }
  }
  const last = pts.length - 1;
  if (!Number.isFinite(best[last])) return [];
  const cuts: number[] = [];
  for (let j = from[last]; j > 0; j = from[j]) cuts.unshift(pts[j].f);
  return cuts;
}

function sliceNarration(framed: FramedWord[], f0: number, f1: number, isLast: boolean): string {
  return framed
    .filter((w) => w.f >= f0 && (isLast ? true : w.f < f1))
    .map((w) => w.word)
    .join(' ');
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Keep walking actors continuous across beats: each beat covers [u0,u1] of the original walk. */
function retimeActor(a: ShotActorPlacement, u0: number, u1: number, pieceStartFrame: number, pieceFrames: number): ShotActorPlacement {
  const out: ShotActorPlacement = { ...a };
  if (typeof a.moveToX === 'number' && typeof a.moveToZ === 'number') {
    const x0 = a.x + (a.moveToX - a.x) * u0;
    const z0 = a.z + (a.moveToZ - a.z) * u0;
    out.x = x0;
    out.z = z0;
    out.moveToX = a.x + (a.moveToX - a.x) * u1;
    out.moveToZ = a.z + (a.moveToZ - a.z) * u1;
  }
  if (typeof a.strikeFrame === 'number') {
    const rel = a.strikeFrame - pieceStartFrame;
    if (rel >= 0 && rel < pieceFrames) out.strikeFrame = rel;
    else delete out.strikeFrame;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Camera retargeting
// ---------------------------------------------------------------------------------------------

const ORBIT_DEG = [-18, 16, -10, 22, -14, 12];

function rotateY(v: Vec3, deg: number): Vec3 {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}

/** World-space point the camera should look at for a given scale. */
function focusPoint(shot: ShotSpec, scale: ShotScale): Vec3 {
  const parentLook = lerp3(shot.camStartLook, shot.camEndLook, 0.5);
  const prop = shot.importantObjectId
    ? shot.sceneObjects?.find((o) => o.id === shot.importantObjectId)
    : undefined;
  if (scale === 'insert' && prop) return [prop.x, (prop.y ?? 0) + 0.9 * (prop.scale ?? 1), prop.z];

  const subject =
    shot.actors.find((a) => a.characterId === shot.followActorId) ||
    shot.actors.find((a) => a.action && a.action !== 'idle') ||
    shot.actors[0];

  if (scale === 'close' && subject) return [subject.x, 1.05, subject.z];
  if (scale === 'insert') {
    if (subject) return [subject.x, 0.85, subject.z];
    if (prop) return [prop.x, 0.9, prop.z];
  }
  return parentLook;
}

/** Retarget a shot's camera to the requested scale, orbiting a little and pushing in across the beat. */
export function retargetCamera(
  shot: ShotSpec,
  scale: ShotScale,
  variant: number,
  profile: ReferenceStyleProfile = REFERENCE_STYLE
): ShotSpec {
  const spec = profile.scales[scale];
  const look = focusPoint(shot, scale);
  const parentPos = lerp3(shot.camStartPos, shot.camEndPos, 0.5);
  const parentLook = lerp3(shot.camStartLook, shot.camEndLook, 0.5);
  let dir = sub3(parentPos, parentLook);
  // Keep the established side of the action but never fall back to a degenerate direction.
  if (len3(dir) < 0.5) dir = [0, 0.25, 1];
  dir = rotateY(dir, ORBIT_DEG[variant % ORBIT_DEG.length]);
  const flat = Math.hypot(dir[0], dir[2]) || 1;
  const baseDist = scale === 'wide' ? Math.min(30, Math.max(spec.dist, len3(sub3(parentPos, parentLook)))) : spec.dist;
  const height = scale === 'wide' ? Math.max(2.2, baseDist * 0.28) : scale === 'insert' ? 0.5 : 0.18 * baseDist;
  const horiz: Vec3 = [dir[0] / flat, 0, dir[2] / flat];
  const dist = Math.max(spec.minDist, baseDist);
  const startPos = add3(look, add3(scale3(horiz, dist * (1 + profile.pushIn * 0.5)), [0, height, 0]));
  const endPos = add3(look, add3(scale3(horiz, dist * (1 - profile.pushIn * 0.5)), [0, height * 0.96, 0]));
  startPos[1] = Math.max(0.7, startPos[1]);
  endPos[1] = Math.max(0.7, endPos[1]);

  const roll = scale === 'insert' ? (variant % 2 === 0 ? 4 : -4) : undefined;
  const next: ShotSpec = {
    ...shot,
    shotType: SHOT_TYPE_FOR_SCALE[scale],
    cameraMovement: shot.followActorId ? 'tracking' : 'push_in',
    cameraAngle: `${scale} (${SHOT_TYPE_FOR_SCALE[scale]})`,
    camStartPos: startPos,
    camEndPos: endPos,
    camStartLook: look,
    camEndLook: look,
    camVia: undefined,
    fovStart: spec.fov,
    fovEnd: Math.max(24, spec.fov - 2),
    rollDeg: roll,
  };
  if (spec.dofStrength !== undefined) {
    next.dofStrength = spec.dofStrength;
    next.dofFocus = dist;
  } else {
    delete next.dofStrength;
    delete next.dofFocus;
  }
  return next;
}

/** True when the camera barely moves between the start and end of the shot. */
export function isCameraStatic(shot: ShotSpec): boolean {
  if (shot.cameraMovement === 'static') return true;
  const travel =
    len3(sub3(shot.camEndPos, shot.camStartPos)) +
    len3(sub3(shot.camEndLook, shot.camStartLook)) +
    Math.abs(shot.fovEnd - shot.fovStart) * 0.05;
  return travel < 0.15;
}

/** Guarantee motion: the reference has no static frames, so every shot gets a slow dolly-in. */
export function ensureCameraMotion(shot: ShotSpec, profile: ReferenceStyleProfile = REFERENCE_STYLE): ShotSpec {
  if (!isCameraStatic(shot)) return shot;
  const toLook = sub3(shot.camStartPos, shot.camStartLook);
  const d = Math.max(1, len3(toLook));
  const pull = Math.max(0.35, d * profile.pushIn);
  const nudged = add3(shot.camStartPos, scale3(toLook, -pull / d));
  nudged[1] = Math.max(0.7, nudged[1]);
  return {
    ...shot,
    cameraMovement: shot.followActorId ? 'tracking' : 'push_in',
    camEndPos: nudged,
    camEndLook: add3(shot.camStartLook, [0.18, 0, 0]),
    fovEnd: Math.max(24, shot.fovStart - 2),
  };
}

// ---------------------------------------------------------------------------------------------
// Lighting arc + FX cues
// ---------------------------------------------------------------------------------------------

export function inferLightingCue(narration: string): LightPresetId | null {
  const t = narration.toLowerCase();
  if (/\b(night|midnight|overnight|rain|raining|rainy|storm|stormy|dark|darkness|moonlit|candlelight)\b/.test(t)) return 'night';
  if (/\b(dawn|sunrise|daybreak|next morning|in the morning|morning)\b/.test(t)) return 'morning';
  if (/\b(sunset|dusk|twilight|evening)\b/.test(t)) return 'golden';
  if (/\b(noon|midday|afternoon|next day|that day)\b/.test(t)) return 'day';
  return null;
}

/**
 * Lighting follows the story: once a cue ("night", "morning", ...) appears it persists over the
 * following shots until the next cue. Only shots still on the default 'day' preset are rewritten,
 * so anything the director model chose deliberately (memory flashbacks, golden hour) is kept.
 */
export function applyLightingArc(shots: ShotSpec[]): ShotSpec[] {
  let arc: LightPresetId | null = null;
  const out: ShotSpec[] = [];
  for (const shot of shots) {
    const cue = inferLightingCue(shot.narration || '');
    if (cue) arc = cue;
    let next = shot;
    if (arc && arc !== 'day' && shot.lighting === 'day') next = { ...shot, lighting: arc };
    if (arc === 'day' && cue === 'day' && shot.lighting !== 'memory') next = { ...next, lighting: 'day' };
    const prev = out[out.length - 1];
    if (prev && prev.lighting !== next.lighting && next.transition !== 'whip') {
      // Time-of-day changes read as a soft cross-fade in the reference.
      next = { ...next, transition: 'dissolve' };
    }
    out.push(next);
  }
  return out;
}

export function applyFxCues(shot: ShotSpec): ShotSpec {
  const t = (shot.narration || '').toLowerCase();
  const hints = new Set(shot.fxHints || []);
  if (/\b(explod\w*|blast\w*|boom|detonat\w*|blew up|blown up)\b/.test(t)) hints.add('explosion');
  if (/\b(burst\w*|all at once|volley|fires? off|fired off)\b/.test(t)) hints.add('burst');
  if (hints.size === (shot.fxHints?.length || 0)) return shot;
  return { ...shot, fxHints: [...hints] as ShotSpec['fxHints'] };
}

// ---------------------------------------------------------------------------------------------
// Top-level entry
// ---------------------------------------------------------------------------------------------

export interface ReferenceStyleOptions {
  timing?: TimingSummary | null;
  fps?: number;
  profile?: ReferenceStyleProfile;
}

/** Split one shot into beats, keeping staging continuous. Shots with spoken dialogue are never split. */
export function splitShotIntoBeats(
  shot: ShotSpec,
  timing: TimingSummary | null | undefined,
  fps: number,
  profile: ReferenceStyleProfile = REFERENCE_STYLE
): ShotSpec[] {
  if (shot.dialogue?.trim()) return [shot];
  const cuts = planBeatBoundaries(shot, timing, fps, profile);
  if (!cuts.length) return [shot];

  const framed = wordFramesForShot(shot, timing);
  const edges = [shot.startFrame, ...cuts, shot.endFrame];
  const total = shot.endFrame - shot.startFrame;
  const pieces: ShotSpec[] = [];

  for (let i = 0; i < edges.length - 1; i++) {
    const f0 = edges[i];
    const f1 = edges[i + 1];
    const u0 = (f0 - shot.startFrame) / total;
    const u1 = (f1 - shot.startFrame) / total;
    const startSec = (f0 - shot.startFrame) / fps;
    const endSec = (f1 - shot.startFrame) / fps;
    const base = cloneJson(shot);
    const sfx = (shot.sfxCues || [])
      .filter((c) => c.offsetSec >= startSec && (i === edges.length - 2 ? true : c.offsetSec < endSec))
      .map((c) => ({ ...c, offsetSec: Math.max(0, Number((c.offsetSec - startSec).toFixed(3))) }));
    pieces.push({
      ...base,
      id: i === 0 ? shot.id : `${shot.id}_b${i + 1}`,
      startFrame: f0,
      endFrame: f1,
      narration: sliceNarration(framed, f0, f1, i === edges.length - 2),
      actors: base.actors.map((a) => retimeActor(a, u0, u1, f0 - shot.startFrame, f1 - f0)),
      sfxCues: sfx,
      flashAtStart: i === 0 ? shot.flashAtStart : false,
      isTwist: i === 0 ? shot.isTwist : false,
      transition: i === 0 ? shot.transition : 'cut',
    });
  }
  return pieces;
}

/**
 * Re-cut a ShotPlan in the reference style. Total frames, cast, crowds, props, timing and audio
 * are untouched; only shot boundaries, camera, lighting continuity and cue hints change.
 */
export function applyReferenceStyle(plan: ShotPlan, options: ReferenceStyleOptions = {}): ShotPlan {
  const fps = options.fps || plan.fps || 30;
  const profile = options.profile || REFERENCE_STYLE;

  const beats: ShotSpec[] = [];
  for (const shot of plan.shots) beats.push(...splitShotIntoBeats(shot, options.timing, fps, profile));

  const history: ShotScale[] = [];
  const recut: ShotSpec[] = beats.map((beat, i) => {
    const isBeat = beat.id.includes('_b') || (i + 1 < beats.length && beats[i + 1].id === `${beat.id}_b${2}`);
    const current = classifyShotScale(beat);
    const preferred = SCALE_CYCLE[history.length % SCALE_CYCLE.length];
    let scale: ShotScale = current;
    if (isBeat) {
      scale = chooseNextScale(history, preferred, profile.rhythm.maxSameScaleRun);
    } else if (!beat.crowds?.length && history[history.length - 1] === current) {
      // Same framing as the previous shot: vary it (crowd shots keep their carefully framed stage).
      scale = chooseNextScale(history, preferred === current ? SCALE_CYCLE[(history.length + 1) % SCALE_CYCLE.length] : preferred, profile.rhythm.maxSameScaleRun);
    }
    history.push(scale);
    let shot = scale === current && !isBeat ? beat : retargetCamera(beat, scale, i, profile);
    shot = ensureCameraMotion(shot, profile);
    return applyFxCues(shot);
  });

  const lit = applyLightingArc(recut);
  const shots = lit.map((s, i) => ({ ...s, index: i }));
  return { ...plan, shots };
}
