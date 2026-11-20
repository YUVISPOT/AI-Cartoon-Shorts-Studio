export type LightPresetId = 'day' | 'morning' | 'golden' | 'night' | 'memory';

export type EnvironmentBiome =
  | 'mountain_village'
  | 'town_square'
  | 'bridge_river'
  | 'castle_cliff'
  | 'desert_dunes'
  | 'lab_workshop'
  | 'island_coast';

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
  /** AI-written identity and visual notes used to generate a reusable character model. */
  visualDescription?: string;
  aliases?: string[];
  identityType?: 'named' | 'unnamed';
  /** Persistent image asset generated once and reused by every shot containing this character. */
  modelAssetId?: string;
  modelImageUrl?: string;
}

export type ActorActionId =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sit'
  | 'look'
  | 'wave'
  | 'point'
  | 'react'
  | 'laugh'
  | 'shock'
  | 'celebrate'
  | 'work'
  | 'aim'
  | 'shoot'
  | 'sign'
  | 'glare'
  | 'march'
  | 'wander'
  | 'fall';

export interface ShotActorPlacement {
  characterId: string;
  view: 'front' | 'side';
  x: number;
  z: number;
  dirX?: number;
  dirZ?: number;
  mode: 'stand' | 'walk' | 'run' | 'march' | 'stroll' | 'hammer' | 'sit' | 'fall' | 'push';
  action?: ActorActionId;
  targetCharacterId?: string;
  lookAtTargetId?: string;
  scale?: number;
  expression: ExpressionId;
  armL?: ArmPoseId;
  armR?: ArmPoseId;
  prop?: 'shako' | 'icecream' | 'hammer' | 'pot' | 'rifle' | 'musket' | 'shotgun' | 'pistol' | 'sword' | 'document' | 'quill' | null;
  moveToX?: number;
  moveToZ?: number;
  strikeFrame?: number;
  repeatStrikePeriod?: number;
  swirl?: boolean;
  wide?: boolean;
  pull?: number;
  lipSync?: boolean;
  /** Optional face color tint for exaggerated emotion (e.g. 'purple', 'red', 'blue', or hex). */
  faceTint?: string;
  /** Emit animated cartoon steam puffs from ears (rage/overwhelm). */
  steamEars?: boolean;
  /** Show an animated cartoon sweat drop on forehead/temple. */
  sweatDrop?: boolean;
}

export interface ShotSfxCue {
  kind: SfxCueKind;
  offsetSec: number;
  gain?: number;
  pan?: number;
}

export type QuantityScale = 'single' | 'pair' | 'group' | 'crowd' | 'army' | 'fleet';

export interface SentenceVisualAction {
  actor: string;
  action: string;
  target?: string;
  prop?: string;
}

export interface SentenceVisualAnalysis {
  sentenceIndex: number;
  narration: string;
  subjects: string[];
  charactersNeeded: string[];
  animals: string[];
  props: string[];
  vehicles: string[];
  structures: string[];
  quantity: QuantityScale;
  minActorCount: number;
  minVehicleCount: number;
  minStructureCount: number;
  factions: string[];
  actions: SentenceVisualAction[];
  environmentHint: EnvironmentBiome | null;
  cameraFraming: 'wide' | 'medium' | 'closeup';
  requiredVisuals: string[];
}

export type SceneObjectKind =
  | 'warship'
  | 'boat'
  | 'tent'
  | 'camp'
  | 'potato_patch'
  | 'crops'
  | 'desk'
  | 'document'
  | 'flag'
  | 'cannon'
  | 'tree'
  | 'crate'
  | 'lantern'
  | 'boulder'
  | 'table'
  | 'newspaper'
  | 'sign'
  | 'thermometer'
  | 'train_track'
  | 'custom_sprite';

export interface SceneObjectPlacement {
  id?: string;
  kind: SceneObjectKind;
  x: number;
  y?: number;
  z: number;
  scale?: number;
  rotY?: number;
  faction?: 'american' | 'british' | 'german' | 'neutral';
  label?: string;
  assetId?: string;
  imageUrl?: string;
}

export interface CrowdFormationSpec {
  id?: string;
  label: string;
  faction?: 'american' | 'british' | 'german' | 'neutral';
  presetId?: string;
  outfit?: Partial<CharacterOutfit>;
  count: number;
  originX: number;
  originZ: number;
  dirX?: number;
  dirZ?: number;
  rows?: number;
  spacingX?: number;
  spacingZ?: number;
  mode?: 'stand' | 'march' | 'walk';
  view?: 'front' | 'side';
  prop?: 'rifle' | 'musket' | 'sword' | null;
  expression?: ExpressionId;
}

export interface VisualAssetRef {
  id: string;
  name: string;
  category: 'character' | 'animal' | 'prop' | 'vehicle' | 'building' | 'crowd' | 'environment';
  source: 'catalog' | 'procedural' | 'ai_image';
  localPath?: string;
  imageUrl?: string;
}

export interface DialogueSegment {
  id: string;
  speakerId: string;
  text: string;
  startSec: number;
  endSec: number;
  words?: { word: string; start: number; end: number }[];
}

export interface ShotSpec {
  id: string;
  index: number;
  title: string;
  startFrame: number;
  endFrame: number;
  narration: string;
  dialogue?: string;
  speakerId?: string;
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
  followActorId?: string;
  transition?: 'cut' | 'dissolve' | 'glide' | 'whip';
  energy?: 'calm' | 'balanced' | 'dynamic';
  fovStart: number;
  fovEnd: number;
  rollDeg?: number;
  dofFocus?: number;
  dofStrength?: number;
  terrainProgress?: number;
  flashAtStart?: boolean;
  isTwist?: boolean;
  actors: ShotActorPlacement[];
  crowds?: CrowdFormationSpec[];
  sceneObjects?: SceneObjectPlacement[];
  visualAnalysis?: SentenceVisualAnalysis;
  fxHints?: ('burst' | 'chips' | 'puff' | 'smoke' | 'birds' | 'glow' | 'shards' | 'route_long' | 'route_short' | 'slab_fall' | 'wall_break' | 'steam_ears' | 'explosion' | 'heat')[];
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
  dialogue?: DialogueSegment[];
  visualAssets?: VisualAssetRef[];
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
