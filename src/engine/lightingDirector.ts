import type {
  EnvironmentArtSpec,
  EnvironmentBiome,
  LightingEmotion,
  LightPresetId,
  RenderQualityProfile,
  SceneObjectPlacement,
  ShotSpec,
  TextureLightingSpec,
} from '../shared/types';
import { LIGHTING_EMOTION_PRESETS } from './master';
import type { FrameActor, FrameFx, LightPreset } from './storyCompiler';

export type LightingMoodTag =
  | 'sunlit_key'
  | 'morning_crisp'
  | 'golden_cinematic'
  | 'nocturne_moon_rim'
  | 'indoor_practical'
  | 'misty_shafts'
  | 'dramatic_contrast';

export interface PracticalPointLight {
  pos: [number, number, number];
  color: [number, number, number]; // linear RGB
  intensity: number;
  radius: number;
  source: 'lantern' | 'workshop_globe' | 'workshop_lamp' | 'explosion' | 'glow';
}

export interface DirectedLightingRig {
  moodTag: LightingMoodTag;
  qualityProfile: RenderQualityProfile;
  keyColor: [number, number, number];
  keyIntensity: number;
  skyColor: [number, number, number];
  groundBounceColor: [number, number, number];
  hemiIntensity: number;
  fillColor: [number, number, number];
  fillIntensity: number;
  fillDir: [number, number, number];
  rimColor: [number, number, number];
  rimIntensity: number;
  rimDir: [number, number, number];
  pointLights: PracticalPointLight[];
  envIntensity: number;
  aoStrength: number;
  aoRadius: number;
  bloomStrength: number;
  bloomThreshold: number;
  volumetricStrength: number;
  volumetricColor: [number, number, number];
  volumetricSourcePos: [number, number, number];
  exposure: number;
  contrastBoost: number;
  vignetteAmount: number;
  shadowMapSize: number;
  shadowBlurRadius: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowCenter: [number, number, number];
  shadowRadiusWorld: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const norm3 = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

const BIOME_GROUND_BOUNCE: Record<EnvironmentBiome, [number, number, number]> = {
  mountain_village: [0.34, 0.3, 0.21],
  town_square: [0.36, 0.34, 0.3],
  bridge_river: [0.27, 0.33, 0.24],
  castle_cliff: [0.3, 0.3, 0.32],
  desert_dunes: [0.46, 0.36, 0.22],
  lab_workshop: [0.36, 0.27, 0.19],
  island_coast: [0.34, 0.35, 0.24],
  supermarket: [0.42, 0.44, 0.48],
  highway_gas_station: [0.16, 0.16, 0.2],
  historic_street: [0.38, 0.36, 0.32],
};

function hasKeyword(text: string, words: string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((w) => lower.includes(w));
}

export function resolveEffectiveQualityProfile(
  requested: RenderQualityProfile | undefined,
  options: { width: number; isSoftwareGl?: boolean }
): RenderQualityProfile {
  const profile: RenderQualityProfile = requested || 'balanced';
  // Keep explicit performance as-is; allow balanced & cinematic everywhere while scaling shader taps internally
  if (options.isSoftwareGl && profile === 'cinematic' && options.width <= 360) {
    return 'balanced';
  }
  return profile;
}

export function directShotLighting(params: {
  biome: EnvironmentBiome;
  presetId: LightPresetId;
  light: LightPreset;
  sunDir: [number, number, number];
  camPos: [number, number, number];
  camLook: [number, number, number];
  actors: ReadonlyArray<Pick<FrameActor, 'pos' | 'y' | 'visible'>>;
  sceneObjects?: ReadonlyArray<SceneObjectPlacement>;
  fx?: ReadonlyArray<Pick<FrameFx, 'kind' | 'pos' | 'alpha'>>;
  shot?: Partial<Pick<ShotSpec, 'title' | 'sceneDescription' | 'narration' | 'isTwist' | 'energy' | 'emotion' | 'index'>>;
  shotCount?: number;
  shadow: { c: [number, number, number]; r: number };
  texArt: TextureLightingSpec;
  envArt: EnvironmentArtSpec;
  viewportWidth: number;
  isSoftwareGl?: boolean;
  maxTextureSize?: number;
  baseVignette?: number;
}): DirectedLightingRig {
  const {
    biome,
    presetId,
    light,
    sunDir,
    camPos,
    camLook,
    actors,
    sceneObjects = [],
    fx = [],
    shot,
    shotCount = 8,
    shadow,
    texArt,
    envArt,
    viewportWidth,
    isSoftwareGl = false,
    maxTextureSize = 4096,
    baseVignette = 0.18,
  } = params;

  const profile = resolveEffectiveQualityProfile(texArt.qualityProfile, {
    width: viewportWidth,
    isSoftwareGl,
  });

  const isSupermarket = biome === 'supermarket';
  const isIndoor = biome === 'lab_workshop' || isSupermarket;
  const isNight = presetId === 'night' || envArt.atmosphere === 'nocturne';
  const isGolden = presetId === 'golden' || envArt.atmosphere === 'golden_haze';
  const isMisty = envArt.atmosphere === 'misty';
  const isDramatic = envArt.atmosphere === 'dramatic' || Boolean(shot?.isTwist);

  const shotText = `${shot?.title || ''} ${shot?.sceneDescription || ''} ${shot?.narration || ''}`;
  const hasFireOrExplosionCue =
    fx.some((e) => e.kind === 'explosion' || e.kind === 'glow') ||
    hasKeyword(shotText, ['fire', 'explosion', 'cannon', 'lantern', 'torch', 'flame', 'candle']);

  // Story-aware emotion inference from shot emotion field or narrative arc cues
  let resolvedEmotion: LightingEmotion = shot?.emotion || 'neutral';
  if (resolvedEmotion === 'neutral') {
    if (shot?.isTwist || hasKeyword(shotText, ['shock', 'gasp', 'sudden', 'explosion'])) resolvedEmotion = 'shock';
    else if (hasKeyword(shotText, ['battle', 'war', 'danger', 'angry', 'conflict', 'crisis'])) resolvedEmotion = 'tension';
    else if (hasKeyword(shotText, ['victory', 'triumph', 'celebrat', 'won', 'breakthrough'])) resolvedEmotion = 'triumph';
    else if (hasKeyword(shotText, ['secret', 'strange', 'mystery', 'shadow', 'quiet night'])) resolvedEmotion = 'mystery';
    else if (hasKeyword(shotText, ['laugh', 'funny', 'joke', 'silly', 'pig', 'comedy'])) resolvedEmotion = 'comedy';
    else if (presetId === 'golden' || presetId === 'memory') resolvedEmotion = 'warm_joy';
  }
  const emo = LIGHTING_EMOTION_PRESETS[resolvedEmotion] || LIGHTING_EMOTION_PRESETS.neutral;
  const arcRatio = shot?.index !== undefined && shotCount > 1 ? clamp(shot.index / (shotCount - 1), 0, 1) : 0.5;
  const climaxLift = Math.sin(arcRatio * Math.PI) * 0.06;

  let moodTag: LightingMoodTag = 'sunlit_key';
  if (isIndoor) moodTag = 'indoor_practical';
  else if (isNight || resolvedEmotion === 'mystery') moodTag = 'nocturne_moon_rim';
  else if (isGolden || resolvedEmotion === 'warm_joy' || resolvedEmotion === 'triumph') moodTag = 'golden_cinematic';
  else if (isMisty) moodTag = 'misty_shafts';
  else if (isDramatic || resolvedEmotion === 'tension' || resolvedEmotion === 'shock') moodTag = 'dramatic_contrast';
  else if (presetId === 'morning') moodTag = 'morning_crisp';

  const warmth = clamp((texArt.warmthShift ?? 0) + emo.warmthOffset, -0.3, 0.3);
  const userKey = texArt.keyLightIntensity ?? 1.08;
  const userAmb = texArt.ambientIntensity ?? 0.98;
  const userRim = texArt.rimLightIntensity ?? 0.9;
  const userAo = texArt.aoIntensity ?? 0.82;
  const userBloom = texArt.bloomIntensity ?? 0.38;
  const userExpo = texArt.exposure ?? 1.02;
  const userEnv = texArt.envIntensity ?? 0.9;
  const userVol = texArt.volumetricIntensity ?? 0.5;

  // 1. Key Directional Color & Intensity (story-emotion & beat modulated while preserving warm/cool polarity)
  const moodKeyMult = (isNight ? 0.72 : isIndoor ? 0.92 : isGolden ? 1.14 : isDramatic ? 1.12 : 1.04) * emo.keyMult + climaxLift;
  const keyIntensity = clamp(userKey * moodKeyMult, 0.35, 1.9);
  const keyColor: [number, number, number] = [
    clamp(light.sun[0] * (1 + warmth * 0.45), 0.15, 2.0),
    clamp(light.sun[1] * (1 + warmth * 0.12), 0.15, 2.0),
    clamp(light.sun[2] * (1 - warmth * 0.55), 0.15, 2.0),
  ];

  // 2. Hemisphere Sky + Biome Ground Bounce (GI approximation)
  const biomeGnd = BIOME_GROUND_BOUNCE[biome] || BIOME_GROUND_BOUNCE.town_square;
  const gndBlend = isNight ? 0.25 : isIndoor ? 0.65 : 0.48;
  const groundBounceColor: [number, number, number] = [
    clamp(light.gnd[0] * (1 - gndBlend) + biomeGnd[0] * gndBlend, 0.04, 0.9),
    clamp(light.gnd[1] * (1 - gndBlend) + biomeGnd[1] * gndBlend, 0.04, 0.9),
    clamp(light.gnd[2] * (1 - gndBlend) + biomeGnd[2] * gndBlend, 0.05, 0.9),
  ];
  const skyColor: [number, number, number] = [
    clamp(light.amb[0] * (isNight ? 1.05 : 1.0), 0.06, 1.0),
    clamp(light.amb[1] * (isNight ? 1.08 : 1.0), 0.08, 1.0),
    clamp(light.amb[2] * (isNight ? 1.18 : 1.05), 0.1, 1.1),
  ];
  const hemiBase = isNight ? 0.68 : isDramatic ? 0.78 : isIndoor ? 0.82 : 0.94;
  const hemiIntensity = clamp(hemiBase * userAmb, 0.25, 1.6);

  // 3. Cool / Atmospheric Fill Bounce (opposite key, tinted by sky/ground bounce & emotion contrast)
  const fillDir = norm3(-sunDir[0] * 0.75, Math.max(0.36, 0.72 - sunDir[1] * 0.25), -sunDir[2] * 0.75);
  const baseFill = (isNight ? 0.45 : isGolden ? 0.75 : isDramatic ? 0.68 : 0.92) * emo.fillMult;
  const fillIntensity = clamp(baseFill * texArt.fillLightBoost * (0.7 + 0.3 * userAmb), 0.2, 1.8);
  const fillColor: [number, number, number] = isGolden
    ? [0.48, 0.56, 0.88]
    : isNight
      ? [0.35, 0.5, 0.86]
      : isIndoor
        ? [0.55, 0.68, 0.9]
        : [0.62, 0.78, 1.0];

  // 4. Dedicated Camera-Aware Rim Light (separates foreground actors & structures from backgrounds)
  const fwd = norm3(camLook[0] - camPos[0], 0, camLook[2] - camPos[2]);
  const rightX = -fwd[2];
  const rightZ = fwd[0];
  const keyRightDot = sunDir[0] * rightX + sunDir[2] * rightZ;
  const sideFlip = keyRightDot >= 0 ? -0.58 : 0.58;
  const rimDir = norm3(
    fwd[0] * 0.82 + rightX * sideFlip,
    isNight ? 0.44 : isGolden ? 0.34 : 0.52,
    fwd[2] * 0.82 + rightZ * sideFlip
  );
  const rimMoodBoost = (isNight ? 1.38 : isGolden ? 1.25 : isDramatic ? 1.18 : isIndoor ? 1.12 : 0.95) * emo.rimMult;
  const rimIntensity = clamp(userRim * rimMoodBoost, 0.0, 2.2);
  const rimColor: [number, number, number] = isGolden
    ? [1.35, 0.82, 0.38]
    : isNight
      ? [0.62, 0.82, 1.32]
      : isIndoor
        ? [1.22, 0.92, 0.52]
        : presetId === 'memory'
          ? [1.1, 0.82, 0.96]
          : [1.14, 1.06, 0.9];

  // 5. Practical Local Point Lights (max 3 active per frame; no shader recompiles)
  const pointLights: PracticalPointLight[] = [];

  for (const obj of sceneObjects) {
    if (pointLights.length >= 3) break;
    if (obj.kind === 'lantern') {
      const s = obj.scale ?? 1;
      const ly = (obj.y ?? 0) + 2.08 * s;
      pointLights.push({
        pos: [obj.x, ly, obj.z],
        color: [1.35, 0.84, 0.32],
        intensity: isNight ? 2.4 : isGolden ? 1.55 : 0.95,
        radius: 14 * s,
        source: 'lantern',
      });
    } else if (obj.kind === 'streetlight') {
      const s = obj.scale ?? 1;
      const ly = (obj.y ?? 0) + 4.35 * s;
      // Optional runtime flicker gain attached via openProgress in (0..1] when flicker is active
      const flickerGain = obj.flicker ? clamp(obj.openProgress ?? 1, 0.18, 1.15) : 1.0;
      pointLights.push({
        pos: [obj.x, ly, obj.z],
        color: [1.52, 0.96, 0.38],
        intensity: (isNight ? 3.2 : isGolden ? 1.6 : 0.45) * flickerGain,
        radius: 19 * s,
        source: 'lantern',
      });
    } else if (obj.kind === 'gas_station' && isNight) {
      const s = obj.scale ?? 1;
      pointLights.push({
        pos: [obj.x, (obj.y ?? 0) + 3.4 * s, obj.z + 2.2 * s],
        color: [1.28, 1.32, 1.15],
        intensity: 2.15,
        radius: 18 * s,
        source: 'workshop_lamp',
      });
    }
  }

  if (isSupermarket && pointLights.length < 3) {
    // Crisp supermarket overhead fluorescent ceiling light fixtures along central aisle
    pointLights.push({
      pos: [0, 5.2, 6.0],
      color: [1.18, 1.2, 1.24],
      intensity: 1.45,
      radius: 22,
      source: 'workshop_lamp',
    });
    if (pointLights.length < 3) {
      pointLights.push({
        pos: [camLook[0], 4.8, camLook[2] + 2.5],
        color: [1.12, 1.08, 1.0],
        intensity: 1.15,
        radius: 18,
        source: 'workshop_lamp',
      });
    }
  } else if (isIndoor && pointLights.length < 3) {
    // Workbench globe practical warm tungsten light in lab_workshop
    pointLights.push({
      pos: [2.0, 2.35, -2.5],
      color: [1.32, 0.9, 0.42],
      intensity: 1.85,
      radius: 16,
      source: 'workshop_globe',
    });
    if (pointLights.length < 3) {
      // Secondary warm desk/overhead key spill so characters seated at the desk pop cleanly
      pointLights.push({
        pos: [camLook[0] - 1.2, Math.max(2.6, camLook[1] + 1.4), camLook[2] + 2.2],
        color: [1.12, 0.86, 0.54],
        intensity: 1.15,
        radius: 14,
        source: 'workshop_lamp',
      });
    }
  }

  for (const e of fx) {
    if (pointLights.length >= 3) break;
    if (e.kind === 'explosion' || (e.kind === 'glow' && hasFireOrExplosionCue)) {
      pointLights.push({
        pos: [e.pos[0], e.pos[1] + 0.5, e.pos[2]],
        color: e.kind === 'explosion' ? [1.65, 0.86, 0.3] : [1.25, 0.88, 0.45],
        intensity: (e.kind === 'explosion' ? 2.6 : 1.25) * (e.alpha ?? 1),
        radius: e.kind === 'explosion' ? 18 : 13,
        source: e.kind === 'explosion' ? 'explosion' : 'glow',
      });
    }
  }

  // 6. Tight Distance-Aware Shadow Frustum & Adaptive Resolution
  const visibleActors = actors.filter((a) => a.visible !== false);
  let focusX = shadow.c[0];
  let focusY = shadow.c[1];
  let focusZ = shadow.c[2];
  let actorSpread = 0;

  if (visibleActors.length > 0 && visibleActors.length <= 16) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const a of visibleActors) {
      if (a.pos[0] < minX) minX = a.pos[0];
      if (a.pos[0] > maxX) maxX = a.pos[0];
      if (a.pos[1] < minZ) minZ = a.pos[1];
      if (a.pos[1] > maxZ) maxZ = a.pos[1];
    }
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    actorSpread = Math.hypot(maxX - minX, maxZ - minZ) * 0.5;
    // Blend actor bounding center gently with compiler anchor so shadows lock tightly around characters
    focusX = shadow.c[0] * 0.35 + cx * 0.65;
    focusZ = shadow.c[2] * 0.35 + cz * 0.65;
  }

  const camDist = Math.hypot(camPos[0] - camLook[0], camPos[1] - camLook[1], camPos[2] - camLook[2]);
  const baseR = isGolden ? Math.max(shadow.r, 26) : shadow.r;
  const distScale = camDist < 8 ? 0.62 : camDist < 16 ? 0.8 : 1.0;
  const shadowRadiusWorld = clamp(
    Math.max(actorSpread + 7.5, baseR * distScale),
    9.5,
    Math.max(baseR, 36)
  );

  const desiredShadowRes =
    profile === 'cinematic'
      ? isSoftwareGl
        ? 768
        : 4096
      : profile === 'balanced'
        ? isSoftwareGl
          ? 512
          : 2048
        : isSoftwareGl
          ? 512
          : 1536;
  const shadowMapSize = Math.min(desiredShadowRes, maxTextureSize);
  const shadowBlurRadius = clamp(
    texArt.shadowSoftness * (profile === 'cinematic' ? 1.15 : profile === 'performance' ? 0.82 : 1.0),
    0.7,
    3.6
  );
  const shadowBias = -0.00032;
  const shadowNormalBias = 0.026 * (shadowRadiusWorld / 16);

  // 7. Condition-Dependent Volumetric Light Shafts
  const camToSunDot =
    sunDir[0] * fwd[0] +
    sunDir[2] * fwd[2]; // positive when looking toward the sun azimuth
  const weatherFactor = isGolden ? 1.25 : isMisty ? 1.15 : isDramatic ? 0.95 : presetId === 'morning' ? 0.9 : isNight ? 0.35 : 0.62;
  const indoorBeam = isIndoor ? 0.68 : 0.0;
  const viewAlign = clamp(0.42 + 0.58 * Math.max(-0.15, camToSunDot), 0.15, 1.0);
  const fogFactor = clamp(envArt.fogDensity * 0.9, 0.35, 1.6);

  const volumetricStrength =
    profile === 'performance' || isSoftwareGl
      ? 0
      : clamp(
          userVol * (isIndoor ? indoorBeam : weatherFactor * viewAlign) * (0.65 + 0.35 * fogFactor) * (profile === 'cinematic' ? 1.15 : 0.88),
          0,
          0.95
        );

  const volumetricColor: [number, number, number] = isGolden
    ? [1.15, 0.72, 0.34]
    : isNight
      ? [0.42, 0.56, 0.92]
      : isIndoor
        ? [1.1, 0.86, 0.52]
        : [1.02, 0.94, 0.76];

  const volumetricSourcePos: [number, number, number] = isIndoor
    ? [2.0, 4.8, -4.5]
    : [camPos[0] + sunDir[0] * 600, camPos[1] + Math.max(0.08, sunDir[1]) * 600, camPos[2] + sunDir[2] * 600];

  // 8. SSAO, Bloom, Environment IBL, Exposure, Vignette
  const aoStrength =
    profile === 'performance' || isSoftwareGl
      ? 0
      : clamp(userAo * (isIndoor ? 1.12 : isNight ? 0.92 : 1.0) * (profile === 'cinematic' ? 1.12 : 0.92), 0, 1.25);
  const aoRadius = isIndoor ? 0.95 : camDist < 9 ? 0.75 : 1.25;

  const bloomStrength =
    profile === 'performance'
      ? 0
      : isSoftwareGl
        ? clamp(userBloom * 0.4 * emo.bloomMult, 0, 0.3)
        : clamp(
            userBloom * (isGolden ? 1.18 : isNight ? 1.15 : isIndoor ? 1.08 : 0.82) * emo.bloomMult * (profile === 'cinematic' ? 1.12 : 0.9),
            0,
            0.95
          );
  const bloomThreshold = isNight ? 0.94 : isGolden ? 1.04 : 1.16;

  const envIntensity = clamp(
    userEnv * (isNight ? 0.52 : isIndoor ? 0.78 : 1.0) * (profile === 'performance' ? 0.7 : 1.0),
    0,
    1.5
  );

  const exposure = clamp((light.expo ?? 1) * userExpo * (isNight ? 1.05 : isIndoor ? 0.98 : 0.96), 0.7, 1.5);
  const contrastBoost = clamp(1.0 + (texArt.materialContrast - 1.0) * 0.22 + (isDramatic ? 0.05 : 0) + emo.contrastOffset, 0.85, 1.32);
  const vignetteAmount = clamp(
    baseVignette + (isDramatic ? 0.06 : 0) + (isIndoor ? 0.05 : 0) + (profile === 'cinematic' ? 0.03 : 0) + emo.vignetteOffset,
    0.1,
    0.48
  );

  return {
    moodTag,
    qualityProfile: profile,
    keyColor,
    keyIntensity,
    skyColor,
    groundBounceColor,
    hemiIntensity,
    fillColor,
    fillIntensity,
    fillDir,
    rimColor,
    rimIntensity,
    rimDir,
    pointLights,
    envIntensity,
    aoStrength,
    aoRadius,
    bloomStrength,
    bloomThreshold,
    volumetricStrength,
    volumetricColor,
    volumetricSourcePos,
    exposure,
    contrastBoost,
    vignetteAmount,
    shadowMapSize,
    shadowBlurRadius,
    shadowBias,
    shadowNormalBias,
    shadowCenter: [focusX, focusY, focusZ],
    shadowRadiusWorld,
  };
}
