/**
 * src/shared/cinematicDirector.ts
 *
 * Shared types and constants for the AI Camera Director system.
 * Derived from frame-by-frame analysis of RicksClips3000's animated shorts.
 */

import type { CameraMovementType, ShotSpec } from './types';

// ─── Shot Scale ───────────────────────────────────────────────────────────────

export type ShotScale =
  | 'extreme_close_up' // face/prop fills frame; FOV 28–34°
  | 'medium_close_up' // torso + head; FOV 36–42°
  | 'medium_wide' // full body + action; FOV 42–46°
  | 'wide' // environment context; FOV 46–50°
  | 'extreme_wide'; // full battle/army; FOV 50–55°

// ─── Camera Preset ────────────────────────────────────────────────────────────

export interface CameraPreset {
  id: string;
  label: string;
  scale: ShotScale;
  cameraAngle: string;
  cameraMovement: CameraMovementType;
  /** Camera start position [x, y, z] */
  camStartPos: [number, number, number];
  /** Camera start look-at [x, y, z] */
  camStartLook: [number, number, number];
  /** Camera end position [x, y, z] */
  camEndPos: [number, number, number];
  /** Camera end look-at [x, y, z] */
  camEndLook: [number, number, number];
  /** Optional arc midpoint [x, y, z] for pan_orbit / crane moves */
  camVia?: [number, number, number];
  fovStart: number;
  fovEnd: number;
  rollDeg?: number;
  energy: 'calm' | 'balanced' | 'dynamic';
  transition?: ShotSpec['transition'];
  /** If true, followActorId should be set on this shot */
  trackActor?: boolean;
}

// ─── Director Context ─────────────────────────────────────────────────────────

export interface DirectorContext {
  /** 0-based shot index in the full plan */
  shotIndex: number;
  totalShots: number;
  /** Narration text for this shot */
  narration: string;
  /** Story genre hint */
  genre?: string;
  /** Whether this is the punchline / twist beat */
  isTwist?: boolean;
  /** Whether this shot is the final payoff shot */
  isFinal?: boolean;
  /** Scale of the previous shot (for alternation) */
  prevScale?: ShotScale;
  /** Scale of the shot before previous (to avoid 3-in-a-row) */
  prevPrevScale?: ShotScale;
  /** Camera movement used in the previous shot */
  prevMovement?: CameraMovementType;
  /** Whether the narration contains an action cue */
  hasAction?: boolean;
  /** Whether the narration contains a comedy/absurdist beat */
  hasComedyBeat?: boolean;
  /** Whether the narration reveals a key fact, number, or sign */
  hasDataReveal?: boolean;
  /** Whether multiple armies/crowds appear in this shot */
  hasCrowd?: boolean;
  /** Whether an explosion or FX event is in this shot */
  hasExplosion?: boolean;
  /** Whether a character speaks dialogue (not narration) */
  hasSpeaker?: boolean;
}

// ─── Director Decision ────────────────────────────────────────────────────────

export interface DirectorDecision {
  /** Recommended camera preset ID */
  presetId: string;
  /** Shot scale the director chose */
  scale: ShotScale;
  /** Human-readable explanation for why this preset was chosen */
  reason: string;
  /** Additional camera roll for drama (applied on top of preset) */
  applyDutchTilt?: boolean;
  /** Recommended transition to next shot */
  transition: ShotSpec['transition'];
  /** Energy level */
  energy: 'calm' | 'balanced' | 'dynamic';
  /** Whether a foreground prop should be staged (tree, boulder, crate, etc.) */
  needsForegroundDepth: boolean;
  /** Whether a sign/newspaper sceneObject should be added for a data reveal */
  needsDataSignage: boolean;
  /** Whether actor expressions should be extreme (shock, steamEars, faceTint) */
  needsExtremeExpression: boolean;
}

// ─── Camera Presets Library ───────────────────────────────────────────────────
//
// All presets derived from observed RicksClips3000 footage patterns.
// Z-distances are biome-agnostic relative references; server adjusts for biome.

export const CAMERA_PRESETS: Record<string, CameraPreset> = {
  // ── Wide establishing ──────────────────────────────────────────────────────
  opening_wide_establishing: {
    id: 'opening_wide_establishing',
    label: 'Opening Wide — Crane Down',
    scale: 'wide',
    cameraAngle: 'crane_overhead_tilt',
    cameraMovement: 'crane_down',
    camStartPos: [0, 8.5, 18],
    camStartLook: [0, 1.2, 0],
    camEndPos: [0, 4.5, 11],
    camEndLook: [0, 1.2, 0],
    fovStart: 48,
    fovEnd: 46,
    energy: 'calm',
    transition: 'cut',
  },

  // ── Battle / Army wide ─────────────────────────────────────────────────────
  battle_army_pan: {
    id: 'battle_army_pan',
    label: 'Battle Wide — Pan Army',
    scale: 'extreme_wide',
    cameraAngle: 'high_crane_overlook',
    cameraMovement: 'pan_smooth',
    camStartPos: [-5, 9, 20],
    camStartLook: [0, 1.2, 0],
    camEndPos: [5, 9, 20],
    camEndLook: [0, 1.2, 0],
    fovStart: 50,
    fovEnd: 50,
    energy: 'dynamic',
    transition: 'cut',
  },

  // ── Medium close-up — explanation ─────────────────────────────────────────
  medium_explanation_dolly: {
    id: 'medium_explanation_dolly',
    label: 'Medium — Dolly Explanation',
    scale: 'medium_close_up',
    cameraAngle: 'eye_level_slight_low',
    cameraMovement: 'dolly_smooth',
    camStartPos: [0.6, 1.1, 5.5],
    camStartLook: [0, 1.1, 0],
    camEndPos: [0.3, 1.1, 4.0],
    camEndLook: [0, 1.1, 0],
    fovStart: 42,
    fovEnd: 40,
    energy: 'balanced',
    transition: 'cut',
  },

  // ── Medium close-up — static (explanation hold) ───────────────────────────
  medium_static_speaker: {
    id: 'medium_static_speaker',
    label: 'Medium — Static Speaker',
    scale: 'medium_close_up',
    cameraAngle: 'eye_level_front',
    cameraMovement: 'static',
    camStartPos: [0, 1.1, 5.0],
    camStartLook: [0, 1.1, 0],
    camEndPos: [0, 1.1, 5.0],
    camEndLook: [0, 1.1, 0],
    fovStart: 42,
    fovEnd: 42,
    energy: 'calm',
    transition: 'cut',
  },

  // ── Extreme close-up insert ────────────────────────────────────────────────
  extreme_closeup_insert: {
    id: 'extreme_closeup_insert',
    label: 'Extreme Close-Up — Prop Insert',
    scale: 'extreme_close_up',
    cameraAngle: 'insert_closeup',
    cameraMovement: 'push_in',
    camStartPos: [0, 0.9, 2.8],
    camStartLook: [0, 0.8, 0],
    camEndPos: [0, 0.9, 1.6],
    camEndLook: [0, 0.8, 0],
    fovStart: 36,
    fovEnd: 30,
    energy: 'dynamic',
    transition: 'cut',
  },

  // ── Face close-up reaction ─────────────────────────────────────────────────
  face_reaction_pushup: {
    id: 'face_reaction_pushup',
    label: 'Face Close-Up — Reaction',
    scale: 'extreme_close_up',
    cameraAngle: 'face_closeup_slight_low',
    cameraMovement: 'push_in',
    camStartPos: [0.4, 1.3, 3.2],
    camStartLook: [0, 1.4, 0],
    camEndPos: [0.2, 1.3, 2.2],
    camEndLook: [0, 1.4, 0],
    fovStart: 38,
    fovEnd: 32,
    energy: 'dynamic',
    transition: 'cut',
  },

  // ── Low angle drama / hero ─────────────────────────────────────────────────
  low_angle_hero_cranup: {
    id: 'low_angle_hero_cranup',
    label: 'Low Angle — Hero Crane Up',
    scale: 'medium_wide',
    cameraAngle: 'low_angle_hero',
    cameraMovement: 'crane_up',
    camStartPos: [0, 0.3, 4.0],
    camStartLook: [0, 1.5, 0],
    camEndPos: [0, 0.9, 3.5],
    camEndLook: [0, 1.3, 0],
    fovStart: 32,
    fovEnd: 36,
    energy: 'dynamic',
    transition: 'cut',
  },

  // ── Low angle — object looms (train approaching, rocket, cart) ────────────
  extreme_low_angle_object: {
    id: 'extreme_low_angle_object',
    label: 'Extreme Low — Object Looms',
    scale: 'medium_close_up',
    cameraAngle: 'extreme_low_angle',
    cameraMovement: 'static',
    camStartPos: [0, 0.1, 3.5],
    camStartLook: [0, 0.8, 0],
    camEndPos: [0, 0.1, 3.5],
    camEndLook: [0, 0.8, 0],
    fovStart: 28,
    fovEnd: 28,
    energy: 'dynamic',
    transition: 'whip',
  },

  // ── Comedy hold — static deadpan ──────────────────────────────────────────
  comedy_hold_static: {
    id: 'comedy_hold_static',
    label: 'Comedy Hold — Static Deadpan',
    scale: 'medium_wide',
    cameraAngle: 'eye_level_deadpan',
    cameraMovement: 'static',
    camStartPos: [0, 1.1, 6.0],
    camStartLook: [0, 1.1, 0],
    camEndPos: [0, 1.1, 6.0],
    camEndLook: [0, 1.1, 0],
    fovStart: 44,
    fovEnd: 44,
    energy: 'calm',
    transition: 'cut',
  },

  // ── Dutch tilt — chaos / impact ───────────────────────────────────────────
  dutch_tilt_chaos: {
    id: 'dutch_tilt_chaos',
    label: 'Dutch Tilt — Chaos Impact',
    scale: 'medium_close_up',
    cameraAngle: 'dutch_tilt_low',
    cameraMovement: 'static',
    rollDeg: 10,
    camStartPos: [-0.8, 0.6, 4.0],
    camStartLook: [0, 1.0, 0],
    camEndPos: [-0.8, 0.6, 4.0],
    camEndLook: [0, 1.0, 0],
    fovStart: 38,
    fovEnd: 38,
    energy: 'dynamic',
    transition: 'whip',
  },

  // ── Orbit reveal ──────────────────────────────────────────────────────────
  orbit_hero_reveal: {
    id: 'orbit_hero_reveal',
    label: 'Orbit — Hero Reveal',
    scale: 'medium_wide',
    cameraAngle: 'orbit_reveal',
    cameraMovement: 'pan_orbit',
    camStartPos: [-3, 1.3, 5],
    camVia: [4, 1.5, 4],
    camEndPos: [2, 1.3, 5.5],
    camStartLook: [0, 1.2, 0],
    camEndLook: [0, 1.2, 0],
    fovStart: 40,
    fovEnd: 38,
    energy: 'dynamic',
    transition: 'cut',
  },

  // ── Side tracking ─────────────────────────────────────────────────────────
  track_side_action: {
    id: 'track_side_action',
    label: 'Track Side — Follow Action',
    scale: 'medium_wide',
    cameraAngle: 'side_tracking',
    cameraMovement: 'track_side',
    camStartPos: [-5, 1.1, 2.0],
    camStartLook: [0, 1.1, 0],
    camEndPos: [5, 1.1, 2.0],
    camEndLook: [0, 1.1, 0],
    fovStart: 44,
    fovEnd: 44,
    energy: 'balanced',
    transition: 'cut',
    trackActor: true,
  },

  // ── Pull back reveal ──────────────────────────────────────────────────────
  pull_back_scale_reveal: {
    id: 'pull_back_scale_reveal',
    label: 'Pull Back — Scale Reveal',
    scale: 'wide',
    cameraAngle: 'pull_back_overhead',
    cameraMovement: 'pull_back',
    camStartPos: [0, 2.0, 5.0],
    camStartLook: [0, 1.2, 0],
    camEndPos: [0, 5.0, 14],
    camEndLook: [0, 1.2, 0],
    fovStart: 38,
    fovEnd: 50,
    energy: 'balanced',
    transition: 'cut',
  },

  // ── Finale ending wide ────────────────────────────────────────────────────
  finale_pull_back: {
    id: 'finale_pull_back',
    label: 'Finale — Wide Pull Back',
    scale: 'extreme_wide',
    cameraAngle: 'finale_aerial',
    cameraMovement: 'pull_back',
    camStartPos: [0, 3.0, 8.0],
    camStartLook: [0, 1.2, 0],
    camEndPos: [0, 10, 22],
    camEndLook: [0, 1.2, 0],
    fovStart: 42,
    fovEnd: 52,
    energy: 'calm',
    transition: 'cut',
  },
};

// ─── Shot Scale Alternation Table ─────────────────────────────────────────────
//
// Given the previous two shot scales, pick a scale that breaks the pattern.
// Priority: highest contrast from the most recent shot.

export const SCALE_ALTERNATION: Partial<
  Record<ShotScale, Partial<Record<ShotScale, ShotScale>>>
> = {
  extreme_wide: {
    extreme_wide: 'medium_close_up',
    wide: 'medium_close_up',
    medium_wide: 'extreme_close_up',
    medium_close_up: 'wide',
    extreme_close_up: 'medium_wide',
  },
  wide: {
    extreme_wide: 'medium_close_up',
    wide: 'medium_close_up',
    medium_wide: 'extreme_close_up',
    medium_close_up: 'wide',
    extreme_close_up: 'medium_wide',
  },
  medium_wide: {
    medium_wide: 'extreme_close_up',
    wide: 'medium_close_up',
    extreme_wide: 'medium_close_up',
    medium_close_up: 'wide',
    extreme_close_up: 'medium_wide',
  },
  medium_close_up: {
    medium_close_up: 'wide',
    medium_wide: 'extreme_close_up',
    wide: 'medium_close_up',
    extreme_wide: 'medium_wide',
    extreme_close_up: 'medium_wide',
  },
  extreme_close_up: {
    extreme_close_up: 'medium_wide',
    medium_close_up: 'wide',
    medium_wide: 'medium_close_up',
    wide: 'medium_close_up',
    extreme_wide: 'medium_close_up',
  },
};

// ─── RicksClips Style Prompt Injection ───────────────────────────────────────
//
// Injected into the Gemini system prompt for shot plan generation.

export const RICKY_CLIPS_STYLE_RULES = `
RICKY'S CLIPS CINEMATIC STYLE (apply every shot — derived from frame analysis):
A. SHOT RHYTHM: Strictly alternate Wide → Medium → Close-Up → Medium → Wide. Never 3 consecutive shots at the same FOV range.
B. CAMERA MOTION: 70% of shots must move (dolly_smooth, push_in, pan_orbit, crane_down, crane_up, track_side). Only 30% may be static.
C. INSERT SHOTS: Every 3–4 shots, use an extreme close-up insert of the key prop, label, sign, mechanism, or character face (FOV 28–36°, push_in movement).
D. COMEDY HOLD: When a punchline or absurdist beat lands, freeze camera (cameraMovement:'static') for the full shot duration before cutting. No camera motion on punchline beats.
E. LOW ANGLE POWER: Use crane_up or low-angle hero (camY 0.3–0.5m, fov 30–36°) for villain arrivals, army charges, trains approaching, rockets launching, and objects looming.
F. DUTCH TILT: Apply rollDeg ±8–12° only on impact/shock/chaos beats. Max 2 dutch tilts per video.
G. FOREGROUND STAGING: Every wide or medium shot needs at least one foreground depth prop (tree, boulder, crate, lantern, train_track, table) offset ±0.5–1.5m from center, z ~0.5–2.0m in front of subject.
H. CHARACTER EXPRESSION: Non-speaking characters MUST have lookAtTargetId pointing at the speaker or key object, plus an expressive action — never neutral stare.
I. SIGN/DATA INSERTS: Whenever narration references a specific number, name, label, or key fact ("NO FLUSHING TONIGHT", "82 kg"), add a 'sign' or 'newspaper' sceneObject with that text as label, framed in the next close-up shot.
J. TRANSITION LOGIC: cut=default rapid edit, dissolve=time shift/memory/location change, whip=impact/jump scare/rapid jump, glide=continuous following movement.
K. FINALE: Last shot must be either a wide pull-back reveal OR a static comedy hold. Never end on a close-up insert.`.trim();
