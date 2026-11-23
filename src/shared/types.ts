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

export type AgentRoleId =
  | 'script'
  | 'character'
  | 'environment'
  | 'texture'
  | 'cinematography'
  | 'audio';

export interface AgentAssignment {
  role: AgentRoleId;
  enabled: boolean;
  focusNote: string;
  status: 'idle' | 'working' | 'ready' | 'error';
  lastSummary?: string;
  updatedAt?: string;
}

export interface EnvironmentArtSpec {
  biome: EnvironmentBiome;
  atmosphere: 'crisp' | 'misty' | 'golden_haze' | 'dramatic' | 'nocturne';
  fogDensity: number; // 0.4 .. 1.8 (1.0 = default)
  skySaturation: number; // 0.6 .. 1.4
  cloudDensity: number; // 0.2 .. 1.5
  propRichness: 'minimal' | 'balanced' | 'dense';
  stagingNotes?: string;
}

export type RenderQualityProfile = 'performance' | 'balanced' | 'cinematic';

export interface TextureLightingSpec {
  surfaceStyle: 'storybook_painted' | 'crisp_hd_toon' | 'weathered_natural' | 'cinematic_film';
  microRelief: number; // 0.4 .. 2.2 (1.0 = default)
  materialContrast: number; // 0.6 .. 1.4
  inkWeight: number; // 0.5 .. 1.6
  fillLightBoost: number; // 0.5 .. 1.6
  specularBoost: number; // 0.5 .. 1.8
  warmthShift: number; // -0.25 .. 0.25
  shadowSoftness: number; // 0.8 .. 3.2
  qualityProfile?: RenderQualityProfile;
  keyLightIntensity?: number; // 0.6 .. 1.6
  ambientIntensity?: number; // 0.5 .. 1.6
  rimLightIntensity?: number; // 0.0 .. 1.8
  aoIntensity?: number; // 0.0 .. 1.5
  bloomIntensity?: number; // 0.0 .. 1.2
  exposure?: number; // 0.7 .. 1.5
  envIntensity?: number; // 0.0 .. 1.6
  volumetricIntensity?: number; // 0.0 .. 1.4
  lightingDiagnosis?: string;
  paletteNotes?: string;
}

export interface CinematographySpec {
  pacingStyle: 'snappy_shorts' | 'steady_narrative' | 'dramatic_epic';
  cameraEnergy: 'calm' | 'balanced' | 'dynamic';
  framingBias?: string;
  transitionNotes?: string;
}

export interface ProductionArtDirection {
  environment?: EnvironmentArtSpec;
  texture?: TextureLightingSpec;
  cinematography?: CinematographySpec;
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
  artDirection?: ProductionArtDirection;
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

export type BlenderResolution = '1080x1920' | '720x1280' | '1280x720' | '540x960';

export interface RenderJobStatus {
  state: 'idle' | 'audio' | 'planning' | 'stills' | 'frames' | 'muxing' | 'qa' | 'completed' | 'failed' | 'cancelled';
  stageLabel: string;
  progress: number; // 0..100
  renderedFrames: number;
  totalFrames: number;
  etaSeconds: number | null;
  resolution: BlenderResolution;
  hasContactSheet: boolean;
  hasVideo: boolean;
  videoSizeBytes?: number;
  qaSummary?: string;
  error?: string;
  updatedAt: string;
  renderEngineLabel?: string;
  blenderJobId?: string;
  currentShotIndex?: number;
  currentShotTitle?: string;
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
  agents?: Partial<Record<AgentRoleId, AgentAssignment>>;
  render: RenderJobStatus;
  isDemo?: boolean;
}

export type BlenderEngine = 'CYCLES' | 'EEVEE';
export type BlenderQualityPreset = 'draft' | 'balanced' | 'high';

export type LocalBridgeConnectionStatus =
  | 'not_installed'
  | 'not_running'
  | 'waiting_for_pairing'
  | 'connected'
  | 'blender_detected'
  | 'rendering'
  | 'uploading_frames'
  | 'completed'
  | 'failed'
  | 'browser_blocked';

export interface LocalBlenderSettings {
  autoRenderEnabled: boolean;
  bridgeUrl: string;
  engine: BlenderEngine;
  qualityPreset: BlenderQualityPreset;
  samples: number;
  device: 'auto' | 'gpu' | 'cpu';
  resolution: BlenderResolution;
}

export interface LocalBridgeHardwareInfo {
  blenderDetected: boolean;
  blenderVersion: string | null;
  blenderExecutableLabel?: string | null;
  gpuDetected: boolean;
  gpus: string[];
  optixAvailable: boolean;
  cudaAvailable: boolean;
  cpuModel?: string | null;
  cpuCores?: number | null;
  ramGb: number | null;
  osPlatform?: string | null;
  recommendedEngine: BlenderEngine;
  recommendedPreset: BlenderQualityPreset;
}

export interface LocalBridgeJobState {
  jobId: string;
  projectId: string;
  status: 'queued' | 'preparing' | 'rendering' | 'completed' | 'failed' | 'cancelled';
  stageLabel: string;
  engine: BlenderEngine;
  qualityPreset: BlenderQualityPreset;
  samples: number;
  device: 'auto' | 'gpu' | 'cpu';
  resolution: BlenderResolution;
  renderedFrames: number;
  totalFrames: number;
  progress: number;
  currentShotIndex?: number | null;
  currentShotTitle?: string | null;
  etaSeconds: number | null;
  error?: string | null;
  hardwareUsed?: string | null;
}

export interface LocalBridgeHealthResponse {
  ok: boolean;
  bridgeVersion: string;
  host: string;
  port: number;
  paired: boolean;
  requiresPairingCode: boolean;
  hardware: LocalBridgeHardwareInfo;
  activeJobId?: string | null;
}

export interface BlenderRenderConfig {
  engine: BlenderEngine;
  samples: number;
  device: 'auto' | 'gpu' | 'cpu';
  resolution: BlenderResolution;
  qualityPreset?: BlenderQualityPreset;
}

export interface BlenderWorkerInfo {
  workerId: string;
  workerName: string;
  blenderVersion: string;
  platform: string;
  gpuDevices: string[];
  lastSeenAt: string;
  online: boolean;
}

export interface BlenderBridgeStatus {
  hasToken: boolean;
  tokenPrefix: string | null;
  tokenCreatedAt: string | null;
  workers: BlenderWorkerInfo[];
  activeJob: {
    jobId: string;
    projectId: string;
    title: string;
    engine: BlenderEngine;
    samples: number;
    status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
    renderedFrames: number;
    totalFrames: number;
    etaSeconds: number | null;
  } | null;
}
