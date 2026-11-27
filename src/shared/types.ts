export type LightPresetId = 'day' | 'morning' | 'golden' | 'night' | 'memory';

export type EnvironmentBiome =
  | 'mountain_village'
  | 'town_square'
  | 'bridge_river'
  | 'castle_cliff'
  | 'desert_dunes'
  | 'lab_workshop'
  | 'island_coast'
  | 'supermarket'
  | 'highway_gas_station'
  | 'historic_street';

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
  hat?:
    | 'shako'
    | 'shako_tall'
    | 'cap'
    | 'hair'
    | 'long_hair'
    | 'tophat'
    | 'bonnet'
    | 'crown'
    | 'chef'
    | 'stetson'
    | 'fedora'
    | 'kepi'
    | 'pickelhaube'
    | 'helmet'
    | 'flat_cap'
    | 'straw_hat'
    | 'none';
  cap?: string;
  hair?: string;
  hairWhite?: string;
  hairCol?: string;
  dress?: string;
  belt?: string | null;
  buttons?: string;
  sash?: string;
  badge?: string;
  glasses?: 'round' | 'square' | 'aviator' | 'none';
  collarUp?: boolean;
  coat?: boolean;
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
  | 'fall'
  | 'pickup'
  | 'drop'
  | 'push_cart'
  | 'open_door'
  | 'sit_on'
  | 'interact';

export type RigRenderMode = '3d' | '2d';

export interface ActorInteractionTarget {
  kind: 'pickup' | 'push_cart' | 'open_door' | 'sit_on' | 'talk_to' | 'interact';
  objectId?: string;
  targetActorId?: string;
  /** Fraction within shot (0..1) when interaction begins (default 0.15). */
  startFrac?: number;
  /** Fraction within shot (0..1) when interaction completes (default 0.85). */
  endFrac?: number;
}

export interface ShotActorPlacement {
  characterId: string;
  view: 'front' | 'side';
  x: number;
  z: number;
  dirX?: number;
  dirZ?: number;
  mode: 'stand' | 'walk' | 'run' | 'march' | 'stroll' | 'hammer' | 'sit' | 'fall' | 'push';
  action?: ActorActionId;
  interaction?: ActorInteractionTarget;
  heldObjectId?: string;
  targetCharacterId?: string;
  lookAtTargetId?: string;
  scale?: number;
  expression: ExpressionId;
  armL?: ArmPoseId;
  armR?: ArmPoseId;
  prop?: 'shako' | 'icecream' | 'hammer' | 'pot' | 'rifle' | 'musket' | 'shotgun' | 'pistol' | 'sword' | 'document' | 'quill' | 'groceries' | null;
  moveToX?: number;
  moveToZ?: number;
  strikeFrame?: number;
  repeatStrikePeriod?: number;
  swirl?: boolean;
  wide?: boolean;
  pull?: number;
  lipSync?: boolean;
  rigMode?: RigRenderMode;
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
  | 'cart'
  | 'shopping_cart'
  | 'shelf'
  | 'checkout_counter'
  | 'door'
  | 'chair'
  | 'bench'
  | 'pickup_item'
  | 'gas_station'
  | 'fuel_pump'
  | 'car_sedan'
  | 'police_car'
  | 'streetlight'
  | 'historic_building'
  | 'payphone'
  | 'trash_bin'
  | 'barricade'
  | 'banner'
  | 'stone_wall'
  | 'gate_arch'
  | 'pagoda_roof'
  | 'arrow_cart'
  | 'torch'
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
  flicker?: boolean;
  /** Dynamic interactive state resolved per-frame (door open 0..1, picked-up holder id). */
  openProgress?: number;
  carriedByActorId?: string;
}

export type CrowdScaleCategory =
  | 'single'
  | 'pair'
  | 'small_group'
  | 'crowd'
  | 'army'
  | 'massive_gathering';

export interface CrowdFormationSpec {
  id?: string;
  label: string;
  faction?: 'american' | 'british' | 'german' | 'neutral';
  role?: 'soldier' | 'civilian' | 'noble' | 'worker';
  formation?: 'march_column' | 'ranks' | 'line_sidewalk' | 'scatter';
  side?: 'center' | 'left_sidewalk' | 'right_sidewalk';
  scaleCategory?: CrowdScaleCategory;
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

export type CameraShotType =
  | 'establishing'
  | 'medium'
  | 'closeup'
  | 'reaction'
  | 'ots'
  | 'tracking'
  | 'two_shot';

export type LightingEmotion =
  | 'neutral'
  | 'warm_joy'
  | 'suspense'
  | 'tension'
  | 'triumph'
  | 'mystery'
  | 'comedy'
  | 'shock';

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
  emotion?: LightingEmotion;
  cameraAngle: string;
  shotType?: CameraShotType;
  cameraMovement: CameraMovementType;
  camStartPos: [number, number, number];
  camStartLook: [number, number, number];
  camEndPos: [number, number, number];
  camEndLook: [number, number, number];
  camVia?: [number, number, number];
  followActorId?: string;
  importantObjectId?: string;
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

export type VisualStyleId = 'default' | 'ink_explainer_3d';
export type CaptionStyle = 'chunk' | 'word_pop';

export interface ProductionArtDirection {
  environment?: EnvironmentArtSpec;
  texture?: TextureLightingSpec;
  cinematography?: CinematographySpec;
  /** 'ink_explainer_3d' = the reference look: tight beats, constant camera motion, one-word captions. */
  visualStyle?: VisualStyleId;
  /** Overrides the caption style implied by visualStyle. */
  captionStyle?: CaptionStyle;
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
  rigMode?: RigRenderMode;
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

export type QcSeverity = 'info' | 'warning' | 'error';
export type QcCategory = 'scene' | 'camera' | 'animation' | 'video';

export interface QcIssue {
  id: string;
  category: QcCategory;
  severity: QcSeverity;
  shotIndex: number;
  shotId: string;
  frame?: number;
  code: string;
  message: string;
  subjectId?: string;
  cartoonExaggeration?: boolean;
}

export interface QcCategorySummary {
  category: QcCategory;
  passed: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

export interface QcApprovalOverride {
  approvedAt: string;
  approvedBy: string;
  reason: string;
  issueIds: string[]; // empty or ['*'] means approve all current warnings/errors
}

export interface QcVideoInspection {
  checked: boolean;
  hasVideo: boolean;
  frameCountFound: number;
  durationSec?: number;
  width?: number;
  height?: number;
  blackFrameSegments: number;
  freezeSegments: number;
  notes: string[];
}

export interface QcValidationReport {
  generatedAt: string;
  passed: boolean;
  blockingErrorCount: number;
  warningCount: number;
  infoCount: number;
  categories: QcCategorySummary[];
  issues: QcIssue[];
  videoInspection?: QcVideoInspection;
}

export interface ProjectVersionMeta {
  versionId: string;
  label: string;
  note?: string;
  createdAt: string;
  source: 'manual' | 'auto_restore' | 'pre_export' | 'agent';
  stage: number;
  shotCount: number;
}

export interface RenderHistoryEntry {
  renderId: string;
  renderedAt: string;
  resolution: BlenderResolution;
  engineLabel: string;
  totalFrames: number;
  durationSec?: number;
  videoSizeBytes?: number;
  thumbnailUrl?: string;
  qcPassed?: boolean;
}

export interface CrowdRequirement {
  id: string;
  label: string;
  role: 'soldier' | 'civilian' | 'noble' | 'worker';
  scaleCategory: CrowdScaleCategory;
  recommendedCount: number;
  placement: 'center_road' | 'left_sidewalk' | 'right_sidewalk' | 'courtyard';
  movement: 'march' | 'walk' | 'stand' | 'watch';
}

export interface ScriptAnalysis {
  analyzedAt: string;
  eraLabel: string;
  periodYear?: number;
  countryRegion: string;
  setting: string;
  recommendedBiome: EnvironmentBiome;
  timeOfDay: 'day' | 'morning' | 'golden' | 'night';
  weather: 'clear' | 'misty' | 'rain' | 'overcast';
  mood: string;
  characters: Array<{
    id: string;
    name: string;
    role: string;
    identityType: 'named' | 'historical_figure' | 'fictional' | 'unnamed';
    eraDetails: string;
  }>;
  crowdRequirements: CrowdRequirement[];
  keyProps: string[];
  vehicles: string[];
  buildings: string[];
  visualActionBeats: string[];
}

export interface ResearchSource {
  title: string;
  uri: string;
}

export interface CharacterReferenceSpec {
  characterId: string;
  name: string;
  identityType: 'named' | 'historical_figure' | 'fictional' | 'unnamed';
  eraAndRegion: string;
  silhouetteNotes: string;
  facialAndHairTraits: string;
  clothingAndAccessories: string;
  historicalAccuracyNotes: string;
  artisticInterpretationNotes: string;
}

export interface ResearchReport {
  researchedAt: string;
  isGrounded: boolean;
  groundingModel?: string;
  eraSummary: string;
  periodYear?: number;
  countryRegion: string;
  architectureNotes: string;
  clothingNotes: string;
  vehicleNotes: string;
  propNotes: string;
  lightingWeatherNotes: string;
  verifiedFacts: string[];
  artisticInterpretations: string[];
  groundingSources: ResearchSource[];
  characterReferences: CharacterReferenceSpec[];
}

export interface ArtDirectionLock {
  locked: boolean;
  artStyle: '2d_cartoon_storybook' | 'vintage_cel' | 'noir_ink_cartoon';
  lineStyle: string;
  outlinePx: number;
  shadingMode: 'flat_cel' | 'two_tone_painted';
  paletteHex: string[];
  lightingStyle: string;
  proportionPreset: 'storybook_3_5_head' | 'heroic_4_head' | 'classic_toon';
  stylePrompt: string;
}

export type CharacterBiblePoseKey =
  | 'idle'
  | 'walk_0'
  | 'walk_1'
  | 'walk_2'
  | 'run'
  | 'talk'
  | 'react'
  | 'sit';

export interface CharacterBibleEntry {
  characterId: string;
  name: string;
  role: string;
  locked: boolean;
  canonicalPrompt: string;
  referenceAssetId?: string;
  referenceImageUrl?: string;
  spriteSheetAssetId?: string;
  spriteSheetUrl?: string;
  views: ('front' | 'side' | 'three_quarter' | 'back')[];
  expressions: string[];
  poses: string[];
  qcStatus: 'pending' | 'passed' | 'warning' | 'failed';
  qcNotes: string[];
  updatedAt: string;
}

export interface PropSpec {
  id: string;
  name: string;
  representation: '2d_sprite' | '3d_object';
  objectKind?: SceneObjectKind;
  eraNotes: string;
  visualDescription: string;
  assetId?: string;
  imageUrl?: string;
  locked?: boolean;
}

export interface EnvironmentBlueprint {
  id: string;
  biome: EnvironmentBiome;
  title: string;
  timeOfDay: LightPresetId;
  weather: string;
  streetLayout: string;
  structures: string[];
  vehicles: string[];
  crowdFormations: CrowdFormationSpec[];
  keyObjects: SceneObjectPlacement[];
  locked?: boolean;
}

export interface ProductionBlueprint {
  generatedAt: string;
  sceneInfo: {
    title: string;
    era: string;
    location: string;
    timeOfDay: LightPresetId;
    weather: string;
    mood: string;
    recommendedBiome: EnvironmentBiome;
  };
  characterInfo: CharacterReferenceSpec[];
  environmentInfo: {
    architectureStyle: string;
    roadAndGroundType: string;
    practicalLights: string[];
    vehicles: string[];
    props: string[];
    crowdPlan: CrowdRequirement[];
  };
}

export interface Project {
  id: string;
  title: string;
  genre: string;
  targetDurationSec: number;
  createdAt: string;
  updatedAt: string;
  stage: number; // 1..6 (or extended 11-step production view)
  selectedIdea: StoryIdea | null;
  ideas: StoryIdea[];
  script: string;
  scriptApproved: boolean;
  visualPlanSummary: string;
  audio: AudioConfig;
  timing: TimingSummary | null;
  shotPlan: ShotPlan | null;
  analysis?: ScriptAnalysis | null;
  research?: ResearchReport | null;
  blueprint?: ProductionBlueprint | null;
  artDirectionLock?: ArtDirectionLock | null;
  characterBible?: CharacterBibleEntry[];
  propSpecs?: PropSpec[];
  environmentBlueprints?: EnvironmentBlueprint[];
  agents?: Partial<Record<AgentRoleId, AgentAssignment>>;
  render: RenderJobStatus;
  qcReport?: QcValidationReport | null;
  qcOverrides?: QcApprovalOverride | null;
  renderHistory?: RenderHistoryEntry[];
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
