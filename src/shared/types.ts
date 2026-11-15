export type LightPresetId = 'day' | 'morning' | 'golden' | 'night' | 'memory';

export type EnvironmentBiome =
  | 'mountain_village'
  | 'town_square'
  | 'bridge_river'
  | 'castle_cliff'
  | 'desert_dunes'
  | 'lab_workshop';

export type CameraMovementType =
  | 'push_in'
  | 'pull_back'
  | 'crane_down'
  | 'crane_up'
  | 'pan_orbit'
  | 'aerial_reveal'
  | 'track_side'
  | 'whip_dramatic'
  | 'static'
  | 'pan_smooth'
  | 'dolly_smooth'
  | 'tracking';

export type ExpressionId =
  | 'neutral'
  | 'stern'
  | 'grin'
  | 'laugh'
  | 'whistle'
  | 'nervous'
  | 'shock'
  | 'relief'
  | 'relief_open'
  | 'dazed'
  | 'pained'
  | 'smile'
  | 'smile_closed'
  | 'lick'
  | 'sad'
  | 'stubborn'
  | 'strain'
  | 'soft'
  | 'squint'
  | 'mock'
  | 'worried'
  | 'calm';

export type ArmPoseId =
  | 'hang'
  | 'hip'
  | 'belly'
  | 'point'
  | 'temple'
  | 'up'
  | 'pot'
  | 'shoulder'
  | 'chin'
  | 'knee';

export type SfxCueKind =
  | 'rock_hit'
  | 'whoosh'
  | 'step_soft'
  | 'crash_big'
  | 'crack_sharp'
  | 'cuckoo'
  | 'clay_break'
  | 'splash_big'
  | 'bird_chirps'
  | 'crickets'
  | 'breeze'
  | 'clink'
  | 'tap'
  | 'hurrah'
  | 'applause'
  | 'hammer_hit'
  | 'ting';

export interface StoryIdea {
  id: string;
  title: string;
  premise: string;
  genre: string;
  targetDurationSec: number;
  hookLine: string;
  twist: string;
  visualMoments: string[];
  historicalStatus: 'Documented History' | 'Disputed Account' | 'Folklore' | 'Original Fiction';
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
  f: number;
}

export interface PhraseTiming {
  text: string;
  start: number;
  end: number;
  f0: number;
  f1: number;
  segments: [number, number];
}

export interface TimingSummary {
  duration: number;
  frames: number;
  segments: [number, number][];
  thresholdDb: number;
  rateSylPerSec: number;
  cost: number;
  words: WordTiming[];
  phrases: PhraseTiming[];
}

export type CharacterSpecies =
  | 'human'
  | 'pig'
  | 'monkey'
  | 'cat'
  | 'dog'
  | 'bear'
  | 'rabbit'
  | 'fox'
  | 'frog'
  | 'duck'
  | 'lion'
  | 'robot';

export interface CharacterOutfit {
  presetId?: string;
  species?: CharacterSpecies;
  jacket?: string;
  top?: string;
  pants?: string;
  dhoti?: string;
  shorts?: string;
  sari?: string;
  border?: string;
  pagri?: string;
  gamchha?: string;
  boots?: string;
  hat?: 'shako' | 'shako_tall' | 'cap' | 'hair' | 'long_hair' | 'tophat' | 'bonnet' | 'crown' | 'chef' | 'none';
  cap?: string;
  hair?: string;
  hairWhite?: string;
  hairCol?: string;
  dress?: string;
  belt?: string | null;
  buttons?: string;
  sash?: string;
  rifle?: boolean;
  sword?: boolean;
  skin?: string;
  belly?: string;
  muzzle?: string;
  ear?: string;
  moustache?: string;
  beard?: string;
  beardSize?: number;
  barefoot?: boolean;
  kurta?: boolean;
  short?: boolean;
  sleeve?: boolean;
  build?: 'adult' | 'stout' | 'kid';
}

export interface CharacterDef {
  id: string;
  name: string;
  role: string;
  seed: number;
  outfitKey: string;
  outfit: CharacterOutfit;
  useExtendedBody?: boolean;
}

export interface ShotActorPlacement {
  characterId: string;
  view: 'front' | 'side';
  x: number;
  z: number;
  dirX?: number;
  dirZ?: number;
  mode: 'stand' | 'walk' | 'march' | 'stroll' | 'hammer' | 'sit' | 'fall' | 'push';
  expression: ExpressionId;
  armL?: ArmPoseId;
  armR?: ArmPoseId;
  prop?: 'shako' | 'icecream' | 'hammer' | 'pot' | 'rifle' | 'musket' | 'shotgun' | 'pistol' | 'sword' | null;
  moveToX?: number;
  moveToZ?: number;
  strikeFrame?: number;
  repeatStrikePeriod?: number;
  swirl?: boolean;
  wide?: boolean;
  pull?: number;
  /**
   * @deprecated Ignored by the engine. Lip-sync is OFF for every character unless a
   * {@link DialogueSegment} names that character as `speakerId`. Older saved projects may still
   * carry this flag; it no longer has any effect (narration is never character dialogue).
   */
  lipSync?: boolean;
}

/**
 * A spoken line explicitly assigned to ONE character. This is the only thing that can make a
 * character's mouth move. Narration voiceover is never a DialogueSegment and never drives visemes.
 */
export interface DialogueSegment {
  id: string;
  /** Exact `CharacterDef.id` of the speaker. Never inferred from the scene, script or visibility. */
  speakerId: string;
  text: string;
  /** Absolute project time (seconds) when this character starts speaking. */
  startSec: number;
  /** Absolute project time (seconds) when this character stops speaking. */
  endSec: number;
  /** Optional word timings (absolute seconds) for this line only; otherwise words are spread across the window. */
  words?: { word: string; start: number; end: number }[];
}

export interface ShotSfxCue {
  kind: SfxCueKind;
  offsetSec: number;
  gain?: number;
  pan?: number;
}

export interface ShotSpec {
  id: string;
  index: number;
  title: string;
  startFrame: number;
  endFrame: number;
  narration: string;
  sceneDescription: string;
  environment: EnvironmentBiome;
  lighting: LightPresetId;
  cameraAngle: string;
  cameraMovement: CameraMovementType;
  camStartPos: [number, number, number];
  camStartLook: [number, number, number];
  camEndPos: [number, number, number];
  camEndLook: [number, number, number];
  camVia?: [number, number, number];
  fovStart: number;
  fovEnd: number;
  rollDeg?: number;
  dofFocus?: number;
  dofStrength?: number;
  terrainProgress?: number;
  flashAtStart?: boolean;
  isTwist?: boolean;
  actors: ShotActorPlacement[];
  fxHints?: ('burst' | 'chips' | 'puff' | 'smoke' | 'birds' | 'glow' | 'shards' | 'route_long' | 'route_short' | 'slab_fall' | 'wall_break')[];
  sfxCues: ShotSfxCue[];
}

export interface ShotPlan {
  biome: EnvironmentBiome;
  fps: number;
  totalFrames: number;
  twistFrame: number;
  musicMood: 'folk_march' | 'brass_parade' | 'mystery_box' | 'desert_drum' | 'workshop_tick';
  characters: CharacterDef[];
  shots: ShotSpec[];
  /** Explicit character dialogue. Absent/empty means every character stays silent (narration-only). */
  dialogue?: DialogueSegment[];
  usesMountainManDemo?: boolean;
}

export interface AudioConfig {
  mode: 'tts' | 'elevenlabs' | 'upload';
  voiceName: string;
  voiceStyle: string;
  elevenlabsVoiceId?: string;
  elevenlabsModelId?: string;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  musicMood: 'folk_march' | 'brass_parade' | 'mystery_box' | 'desert_drum' | 'workshop_tick';
  voiceFileName?: string;
  voiceDurationSec?: number;
  hasVoiceAudio: boolean;
  hasMixedAudio: boolean;
  mixReport?: MixReport;
}

export interface MixReport {
  voiceLufs: number;
  voicePeakDbfs: number;
  musicRelDb: number;
  sfxRelDb: number;
  sfxPeakRatio: number;
  mixLufs: number;
  masterLufs: number;
  masterTruePeakDbtp: number;
}

export interface RenderJobStatus {
  state: 'idle' | 'audio' | 'planning' | 'stills' | 'frames' | 'muxing' | 'qa' | 'completed' | 'failed' | 'cancelled';
  stageLabel: string;
  progress: number; // 0..100
  renderedFrames: number;
  totalFrames: number;
  etaSeconds: number | null;
  resolution: '1080x1920' | '540x960';
  hasContactSheet: boolean;
  hasVideo: boolean;
  videoSizeBytes?: number;
  qaSummary?: string;
  error?: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  title: string;
  genre: string;
  targetDurationSec: number;
  createdAt: string;
  updatedAt: string;
  stage: number; // 1..6
  selectedIdea: StoryIdea | null;
  ideas: StoryIdea[];
  script: string;
  scriptApproved: boolean;
  visualPlanSummary: string;
  audio: AudioConfig;
  timing: TimingSummary | null;
  shotPlan: ShotPlan | null;
  render: RenderJobStatus;
  isDemo?: boolean;
}
