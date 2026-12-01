import type {
  ActorActionId,
  BlenderResolution,
  CameraShotType,
  CharacterSpecies,
  EnvironmentBiome,
  LightingEmotion,
  RenderQualityProfile,
} from '../../shared/types';

export interface CharacterRigTemplate {
  id: string;
  species: CharacterSpecies;
  build: 'adult' | 'stout' | 'kid';
  pelvisHeight: number;
  torsoLen: number;
  headRadius: number;
  upperArmLen: number;
  forearmLen: number;
  thighLen: number;
  shinLen: number;
  shoulderHalfWidth: number;
  hipHalfWidth: number;
  quadruped: boolean;
}

export interface AnimationClipMetadata {
  id: ActorActionId;
  label: string;
  looping: boolean;
  defaultDurationFrames: number;
  supportsIKFeet: boolean;
  supportsIKHands: boolean;
  usesPropSocket: boolean;
}

export interface CameraShotPreset {
  type: CameraShotType;
  label: string;
  fov: number;
  distanceMult: number;
  heightOffset: number;
  ruleOfThirdsBiasX: number;
  headroomFraction: number;
}

export interface LightingEmotionPreset {
  emotion: LightingEmotion;
  label: string;
  warmthOffset: number;
  keyMult: number;
  fillMult: number;
  rimMult: number;
  bloomMult: number;
  vignetteOffset: number;
  contrastOffset: number;
}

export interface MaterialProfileSpec {
  id: 'plaster' | 'stone' | 'wood' | 'foliage' | 'soil' | 'fabric' | 'iron' | 'copper' | 'skin' | 'matte_toon';
  label: string;
  specularity: number;
  shininess: number;
  rimScale: number;
}

export interface WorldBiomeModuleSpec {
  biome: EnvironmentBiome;
  label: string;
  defaultAnchor: [number, number];
  hasWater: boolean;
  interior: boolean;
  recommendedProps: string[];
}

export const CHARACTER_RIG_TEMPLATES: Record<string, CharacterRigTemplate> = {
  human_adult: {
    id: 'human_adult',
    species: 'human',
    build: 'adult',
    pelvisHeight: 0.78,
    torsoLen: 0.56,
    headRadius: 0.23,
    upperArmLen: 0.28,
    forearmLen: 0.26,
    thighLen: 0.36,
    shinLen: 0.36,
    shoulderHalfWidth: 0.24,
    hipHalfWidth: 0.13,
    quadruped: false,
  },
  human_stout: {
    id: 'human_stout',
    species: 'human',
    build: 'stout',
    pelvisHeight: 0.74,
    torsoLen: 0.56,
    headRadius: 0.25,
    upperArmLen: 0.27,
    forearmLen: 0.25,
    thighLen: 0.34,
    shinLen: 0.34,
    shoulderHalfWidth: 0.29,
    hipHalfWidth: 0.16,
    quadruped: false,
  },
  human_kid: {
    id: 'human_kid',
    species: 'human',
    build: 'kid',
    pelvisHeight: 0.58,
    torsoLen: 0.42,
    headRadius: 0.22,
    upperArmLen: 0.22,
    forearmLen: 0.20,
    thighLen: 0.27,
    shinLen: 0.27,
    shoulderHalfWidth: 0.18,
    hipHalfWidth: 0.10,
    quadruped: false,
  },
  quadruped_pig: {
    id: 'quadruped_pig',
    species: 'pig',
    build: 'stout',
    pelvisHeight: 0.42,
    torsoLen: 0.52,
    headRadius: 0.22,
    upperArmLen: 0.19,
    forearmLen: 0.18,
    thighLen: 0.20,
    shinLen: 0.19,
    shoulderHalfWidth: 0.16,
    hipHalfWidth: 0.15,
    quadruped: true,
  },
  quadruped_canine: {
    id: 'quadruped_canine',
    species: 'dog',
    build: 'adult',
    pelvisHeight: 0.46,
    torsoLen: 0.54,
    headRadius: 0.21,
    upperArmLen: 0.21,
    forearmLen: 0.20,
    thighLen: 0.22,
    shinLen: 0.21,
    shoulderHalfWidth: 0.15,
    hipHalfWidth: 0.14,
    quadruped: true,
  },
  robot_articulated: {
    id: 'robot_articulated',
    species: 'robot',
    build: 'adult',
    pelvisHeight: 0.80,
    torsoLen: 0.58,
    headRadius: 0.23,
    upperArmLen: 0.30,
    forearmLen: 0.28,
    thighLen: 0.37,
    shinLen: 0.37,
    shoulderHalfWidth: 0.28,
    hipHalfWidth: 0.15,
    quadruped: false,
  },
};

export function resolveRigTemplate(species?: CharacterSpecies, build?: 'adult' | 'stout' | 'kid'): CharacterRigTemplate {
  if (species === 'pig') return CHARACTER_RIG_TEMPLATES.quadruped_pig;
  if (species === 'dog' || species === 'cat' || species === 'bear' || species === 'fox' || species === 'lion' || species === 'rabbit') {
    return { ...CHARACTER_RIG_TEMPLATES.quadruped_canine, species };
  }
  if (species === 'robot') return CHARACTER_RIG_TEMPLATES.robot_articulated;
  if (build === 'stout') return { ...CHARACTER_RIG_TEMPLATES.human_stout, species: species || 'human' };
  if (build === 'kid' || species === 'frog' || species === 'duck') {
    return { ...CHARACTER_RIG_TEMPLATES.human_kid, species: species || 'human' };
  }
  return { ...CHARACTER_RIG_TEMPLATES.human_adult, species: species || 'human' };
}

export const WORLD_BIOME_MODULES: Record<EnvironmentBiome, WorldBiomeModuleSpec> = {
  mountain_village: {
    biome: 'mountain_village',
    label: 'Mountain Valley & Stone Pass',
    defaultAnchor: [0, 38],
    hasWater: false,
    interior: false,
    recommendedProps: ['cart', 'crate', 'boulder', 'tree', 'lantern', 'sign'],
  },
  town_square: {
    biome: 'town_square',
    label: 'Cobblestone Town Square',
    defaultAnchor: [0, 18],
    hasWater: false,
    interior: false,
    recommendedProps: ['cart', 'bench', 'chair', 'table', 'door', 'lantern', 'crate', 'sign'],
  },
  bridge_river: {
    biome: 'bridge_river',
    label: 'Timber Bridge & River',
    defaultAnchor: [0, 4],
    hasWater: true,
    interior: false,
    recommendedProps: ['cart', 'boat', 'crate', 'lantern', 'sign'],
  },
  castle_cliff: {
    biome: 'castle_cliff',
    label: 'Castle Courtyard & Cliff',
    defaultAnchor: [0, 12],
    hasWater: false,
    interior: false,
    recommendedProps: ['door', 'cannon', 'flag', 'tent', 'crate', 'torch', 'lantern'],
  },
  desert_dunes: {
    biome: 'desert_dunes',
    label: 'Sun-Baked Desert Dunes',
    defaultAnchor: [0, 12],
    hasWater: false,
    interior: false,
    recommendedProps: ['tent', 'crate', 'boulder', 'cart', 'flag'],
  },
  lab_workshop: {
    biome: 'lab_workshop',
    label: 'Inventor Lab Workshop',
    defaultAnchor: [0, 4],
    hasWater: false,
    interior: true,
    recommendedProps: ['desk', 'chair', 'door', 'document', 'pickup_item', 'crate', 'lantern'],
  },
  island_coast: {
    biome: 'island_coast',
    label: 'Island Meadow & Harbor',
    defaultAnchor: [0, 8],
    hasWater: true,
    interior: false,
    recommendedProps: ['potato_patch', 'tent', 'warship', 'boat', 'crate', 'cart', 'flag'],
  },
  supermarket: {
    biome: 'supermarket',
    label: '3D Supermarket Interior',
    defaultAnchor: [0, 6],
    hasWater: false,
    interior: true,
    recommendedProps: ['shopping_cart', 'shelf', 'checkout_counter', 'pickup_item', 'door', 'chair', 'sign'],
  },
  highway_gas_station: {
    biome: 'highway_gas_station',
    label: '1994 Roadside Highway Gas Station',
    defaultAnchor: [0.4, 2.5],
    hasWater: false,
    interior: false,
    recommendedProps: ['gas_station', 'fuel_pump', 'car_sedan', 'police_car', 'streetlight', 'payphone', 'trash_bin', 'sign'],
  },
  historic_street: {
    biome: 'historic_street',
    label: 'Historic City Boulevard & Sidewalks',
    defaultAnchor: [0, 2],
    hasWater: false,
    interior: false,
    recommendedProps: ['historic_building', 'banner', 'barricade', 'streetlight', 'flag'],
  },
};

export const ANIMATION_CLIP_LIBRARY: Record<ActorActionId, AnimationClipMetadata> = {
  idle: { id: 'idle', label: 'Idle Breathing & Weight Shift', looping: true, defaultDurationFrames: 60, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  walk: { id: 'walk', label: 'Natural Bipedal / Quadruped Walk', looping: true, defaultDurationFrames: 36, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: true },
  run: { id: 'run', label: 'Dynamic Lean Run', looping: true, defaultDurationFrames: 22, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: true },
  sit: { id: 'sit', label: 'Seated Conversational', looping: true, defaultDurationFrames: 60, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  sit_on: { id: 'sit_on', label: 'Sit On Bench / Chair Anchor', looping: true, defaultDurationFrames: 60, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  look: { id: 'look', label: 'Attentive Gaze & Head Turn', looping: true, defaultDurationFrames: 45, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  wave: { id: 'wave', label: 'Expressive Hand Wave', looping: true, defaultDurationFrames: 30, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: false },
  point: { id: 'point', label: 'Directional Arm Point', looping: false, defaultDurationFrames: 28, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: false },
  react: { id: 'react', label: 'Beat Reaction / Double-Take', looping: false, defaultDurationFrames: 24, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  laugh: { id: 'laugh', label: 'Belly Laugh Bounce', looping: true, defaultDurationFrames: 24, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  shock: { id: 'shock', label: 'Comedic Shock Recoil', looping: false, defaultDurationFrames: 28, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  celebrate: { id: 'celebrate', label: 'Triumphant Hop & Raised Arms', looping: true, defaultDurationFrames: 32, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: false },
  work: { id: 'work', label: 'Manual Tool Work / Hammer', looping: true, defaultDurationFrames: 20, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  aim: { id: 'aim', label: 'Level Aim Toward Target', looping: false, defaultDurationFrames: 30, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  shoot: { id: 'shoot', label: 'Aim & Fire Recoil', looping: false, defaultDurationFrames: 26, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  sign: { id: 'sign', label: 'Quill Desk Signing', looping: false, defaultDurationFrames: 42, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  glare: { id: 'glare', label: 'Stern Forward Glare', looping: false, defaultDurationFrames: 36, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  march: { id: 'march', label: 'Crisp Synchronized March', looping: true, defaultDurationFrames: 28, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: true },
  wander: { id: 'wander', label: 'Casual Stroll', looping: true, defaultDurationFrames: 48, supportsIKFeet: true, supportsIKHands: false, usesPropSocket: false },
  fall: { id: 'fall', label: 'Knockback Fall', looping: false, defaultDurationFrames: 30, supportsIKFeet: false, supportsIKHands: false, usesPropSocket: false },
  pickup: { id: 'pickup', label: 'Reach, Grasp & Carry Object', looping: false, defaultDurationFrames: 45, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  drop: { id: 'drop', label: 'Place Carried Object', looping: false, defaultDurationFrames: 30, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
  push_cart: { id: 'push_cart', label: 'Dual-Hand IK Push Cart', looping: true, defaultDurationFrames: 36, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: false },
  open_door: { id: 'open_door', label: 'Reach Knob & Swing Door Open', looping: false, defaultDurationFrames: 45, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: false },
  interact: { id: 'interact', label: 'Contextual Prop Interaction', looping: false, defaultDurationFrames: 40, supportsIKFeet: true, supportsIKHands: true, usesPropSocket: true },
};

export const CAMERA_SHOT_PRESETS: Record<CameraShotType, CameraShotPreset> = {
  establishing: {
    type: 'establishing',
    label: 'Wide Establishing',
    fov: 44,
    distanceMult: 2.25,
    heightOffset: 2.4,
    ruleOfThirdsBiasX: 0,
    headroomFraction: 0.24,
  },
  wide: {
    type: 'wide',
    label: 'Cinematic Wide',
    fov: 45,
    distanceMult: 1.9,
    heightOffset: 1.65,
    ruleOfThirdsBiasX: 0,
    headroomFraction: 0.2,
  },
  medium: {
    type: 'medium',
    label: 'Medium Story Shot',
    fov: 38,
    distanceMult: 1.0,
    heightOffset: 0.28,
    ruleOfThirdsBiasX: 0.08,
    headroomFraction: 0.14,
  },
  closeup: {
    type: 'closeup',
    label: 'Expressive Close-Up',
    fov: 33,
    distanceMult: 0.56,
    heightOffset: 0.42,
    ruleOfThirdsBiasX: 0.05,
    headroomFraction: 0.11,
  },
  extreme_closeup: {
    type: 'extreme_closeup',
    label: 'Extreme Close-Up',
    fov: 28,
    distanceMult: 0.42,
    heightOffset: 0.48,
    ruleOfThirdsBiasX: 0,
    headroomFraction: 0.08,
  },
  low_angle: {
    type: 'low_angle',
    label: 'Heroic Low Angle',
    fov: 40,
    distanceMult: 0.92,
    heightOffset: -0.62,
    ruleOfThirdsBiasX: 0.04,
    headroomFraction: 0.15,
  },
  high_angle: {
    type: 'high_angle',
    label: 'Overhead High Angle',
    fov: 42,
    distanceMult: 1.35,
    heightOffset: 2.85,
    ruleOfThirdsBiasX: 0,
    headroomFraction: 0.18,
  },
  reaction: {
    type: 'reaction',
    label: 'Listener Reaction Cut',
    fov: 34,
    distanceMult: 0.62,
    heightOffset: 0.36,
    ruleOfThirdsBiasX: -0.1,
    headroomFraction: 0.12,
  },
  ots: {
    type: 'ots',
    label: 'Over-the-Shoulder',
    fov: 36,
    distanceMult: 0.84,
    heightOffset: 0.38,
    ruleOfThirdsBiasX: 0.14,
    headroomFraction: 0.13,
  },
  tracking: {
    type: 'tracking',
    label: 'Follow / Side Tracking',
    fov: 40,
    distanceMult: 1.15,
    heightOffset: 0.55,
    ruleOfThirdsBiasX: 0.12,
    headroomFraction: 0.16,
  },
  two_shot: {
    type: 'two_shot',
    label: 'Two-Character Framing',
    fov: 39,
    distanceMult: 1.28,
    heightOffset: 0.34,
    ruleOfThirdsBiasX: 0,
    headroomFraction: 0.16,
  },
};

export const LIGHTING_EMOTION_PRESETS: Record<LightingEmotion, LightingEmotionPreset> = {
  neutral: {
    emotion: 'neutral',
    label: 'Balanced Story Neutral',
    warmthOffset: 0,
    keyMult: 1.0,
    fillMult: 1.0,
    rimMult: 1.0,
    bloomMult: 1.0,
    vignetteOffset: 0,
    contrastOffset: 0,
  },
  warm_joy: {
    emotion: 'warm_joy',
    label: 'Warm Joy & Nostalgia',
    warmthOffset: 0.1,
    keyMult: 1.08,
    fillMult: 1.12,
    rimMult: 1.14,
    bloomMult: 1.18,
    vignetteOffset: -0.02,
    contrastOffset: -0.02,
  },
  suspense: {
    emotion: 'suspense',
    label: 'Cool Suspense',
    warmthOffset: -0.1,
    keyMult: 0.92,
    fillMult: 0.72,
    rimMult: 1.24,
    bloomMult: 0.95,
    vignetteOffset: 0.06,
    contrastOffset: 0.05,
  },
  tension: {
    emotion: 'tension',
    label: 'High Dramatic Tension',
    warmthOffset: -0.05,
    keyMult: 1.12,
    fillMult: 0.66,
    rimMult: 1.32,
    bloomMult: 1.05,
    vignetteOffset: 0.08,
    contrastOffset: 0.08,
  },
  triumph: {
    emotion: 'triumph',
    label: 'Heroic Climax Triumph',
    warmthOffset: 0.12,
    keyMult: 1.16,
    fillMult: 1.02,
    rimMult: 1.38,
    bloomMult: 1.3,
    vignetteOffset: 0.02,
    contrastOffset: 0.04,
  },
  mystery: {
    emotion: 'mystery',
    label: 'Moonlit / Fog Mystery',
    warmthOffset: -0.14,
    keyMult: 0.84,
    fillMult: 0.78,
    rimMult: 1.28,
    bloomMult: 1.15,
    vignetteOffset: 0.07,
    contrastOffset: 0.04,
  },
  comedy: {
    emotion: 'comedy',
    label: 'Bright Expressive Comedy',
    warmthOffset: 0.05,
    keyMult: 1.06,
    fillMult: 1.18,
    rimMult: 1.04,
    bloomMult: 0.9,
    vignetteOffset: -0.03,
    contrastOffset: -0.02,
  },
  shock: {
    emotion: 'shock',
    label: 'Sudden Shock Highlight',
    warmthOffset: -0.08,
    keyMult: 1.18,
    fillMult: 0.6,
    rimMult: 1.4,
    bloomMult: 1.2,
    vignetteOffset: 0.09,
    contrastOffset: 0.1,
  },
};

export const MATERIAL_CLASS_SPECS: Record<MaterialProfileSpec['id'], MaterialProfileSpec> = {
  plaster: { id: 'plaster', label: 'Painted Plaster', specularity: 0.1, shininess: 12, rimScale: 0.8 },
  stone: { id: 'stone', label: 'Carved Stone / Brick', specularity: 0.14, shininess: 18, rimScale: 0.75 },
  wood: { id: 'wood', label: 'Warm Timber', specularity: 0.18, shininess: 22, rimScale: 0.85 },
  foliage: { id: 'foliage', label: 'Organic Foliage', specularity: 0.08, shininess: 10, rimScale: 0.9 },
  soil: { id: 'soil', label: 'Ground / Sand / Dirt', specularity: 0.05, shininess: 8, rimScale: 0.45 },
  fabric: { id: 'fabric', label: 'Cloth & Garment', specularity: 0.12, shininess: 14, rimScale: 1.0 },
  iron: { id: 'iron', label: 'Brushed Iron & Steel', specularity: 0.65, shininess: 48, rimScale: 1.25 },
  copper: { id: 'copper', label: 'Warm Brass & Gold', specularity: 0.8, shininess: 68, rimScale: 1.35 },
  skin: { id: 'skin', label: 'Stylized Character Skin', specularity: 0.14, shininess: 16, rimScale: 1.05 },
  matte_toon: { id: 'matte_toon', label: 'Matte Storybook Ink', specularity: 0.04, shininess: 6, rimScale: 0.85 },
};

export const RENDER_PRESET_CONFIG: {
  defaultFps: number;
  defaultQuality: RenderQualityProfile;
  resolutions: BlenderResolution[];
} = {
  defaultFps: 30,
  defaultQuality: 'balanced',
  resolutions: ['1080x1920', '720x1280', '1280x720', '540x960'],
};

export function getMasterEngineCatalog() {
  return {
    rigs: Object.values(CHARACTER_RIG_TEMPLATES),
    biomes: Object.values(WORLD_BIOME_MODULES),
    animations: Object.values(ANIMATION_CLIP_LIBRARY),
    cameras: Object.values(CAMERA_SHOT_PRESETS),
    lightingEmotions: Object.values(LIGHTING_EMOTION_PRESETS),
    materials: Object.values(MATERIAL_CLASS_SPECS),
    renderConfig: RENDER_PRESET_CONFIG,
  };
}
