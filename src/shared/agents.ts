import type {
  AgentAssignment,
  AgentRoleId,
  CinematographySpec,
  EnvironmentArtSpec,
  EnvironmentBiome,
  ProductionArtDirection,
  RenderQualityProfile,
  ShotPlan,
  TextureLightingSpec,
} from './types';

export interface AgentRoleMeta {
  role: AgentRoleId;
  title: string;
  specialty: string;
  focusDomain: string;
  deliverable: string;
  defaultFocusNote: string;
  actionLabel: string;
}

export const AGENT_ROLES_META: AgentRoleMeta[] = [
  {
    role: 'texture',
    title: 'Texture & Lighting Agent',
    specialty: 'Cinematic Lighting, Materials & Shaders',
    focusDomain: 'Layered key/fill/rim lighting, ambient occlusion, HDR environment reflections, volumetric shafts, bloom, and HD surface relief.',
    deliverable: 'Cinematic lighting rig, shaders & per-shot presets',
    defaultFocusNote: 'Crisp high-definition material grain, warm-cool key/rim separation, subtle contact AO, and balanced highlight roll-off.',
    actionLabel: 'Refine Lighting',
  },
  {
    role: 'environment',
    title: 'Environment Agent',
    specialty: '3D World, Atmosphere & Props',
    focusDomain: 'Biome architecture, atmospheric fog depth, sky vibrance, cloud cover, structures, and crowd layout.',
    deliverable: '3D biome, atmosphere & scene assets',
    defaultFocusNote: 'Stage layered foreground/background landmarks and atmospheric depth tailored to the story world.',
    actionLabel: 'Refine Environment',
  },
  {
    role: 'character',
    title: 'Character Generation Agent',
    specialty: 'Cast Identity, Rigging & Sprites',
    focusDomain: 'Cast extraction, species silhouettes, wardrobe design, visual briefs, and canonical sprite models.',
    deliverable: 'Cast roster & character model assets',
    defaultFocusNote: 'Preserve distinct historical/species traits, readable silhouettes, and expressive facial designs.',
    actionLabel: 'Refine Cast',
  },
  {
    role: 'cinematography',
    title: 'Camera & Choreography Agent',
    specialty: 'Framing, Motion & Acting',
    focusDomain: 'Shot-scale alternation, curved camera arcs, eye-lines, actor travel paths, and transition pacing.',
    deliverable: 'Camera paths, blocking & expressions',
    defaultFocusNote: 'Alternate wide/medium/close-up scales with smooth camera arcs and motivated character eye-lines.',
    actionLabel: 'Refine Camera',
  },
  {
    role: 'script',
    title: 'Story & Script Agent',
    specialty: 'Spoken Pacing & 5-Beat Arc',
    focusDomain: 'Hook tightness, spoken rhythm for voiceover, vivid visual beats, and satisfying closing payoff.',
    deliverable: 'Narration script & visual arc brief',
    defaultFocusNote: 'Keep spoken sentences crisp, punchy for 9:16 retention, and rich in concrete physical actions.',
    actionLabel: 'Refine Script',
  },
  {
    role: 'audio',
    title: 'Audio & Foley Agent',
    specialty: 'Voice Tone, Score & SFX Timing',
    focusDomain: 'Narrator delivery style, musical mood selection, and frame-accurate sound effect cues.',
    deliverable: 'Score mood, voice notes & SFX cues',
    defaultFocusNote: 'Match musical instrumentation to the setting and place crisp SFX cues on physical action beats.',
    actionLabel: 'Refine Audio',
  },
];

export const VALID_AGENT_ROLES: AgentRoleId[] = AGENT_ROLES_META.map((m) => m.role);

export function isAgentRoleId(value: string): value is AgentRoleId {
  return (VALID_AGENT_ROLES as string[]).includes(value);
}

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Number(v.toFixed(3)))) : fallback;

export function createDefaultAgentAssignments(): Record<AgentRoleId, AgentAssignment> {
  const out = {} as Record<AgentRoleId, AgentAssignment>;
  for (const meta of AGENT_ROLES_META) {
    out[meta.role] = {
      role: meta.role,
      enabled: true,
      focusNote: meta.defaultFocusNote,
      status: 'idle',
    };
  }
  return out;
}

export function normalizeAgentAssignments(
  existing?: Partial<Record<AgentRoleId, Partial<AgentAssignment>>> | null
): Record<AgentRoleId, AgentAssignment> {
  const base = createDefaultAgentAssignments();
  if (!existing) return base;
  for (const meta of AGENT_ROLES_META) {
    const incoming = existing[meta.role];
    if (!incoming) continue;
    base[meta.role] = {
      role: meta.role,
      enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : base[meta.role].enabled,
      focusNote:
        typeof incoming.focusNote === 'string' && incoming.focusNote.trim()
          ? incoming.focusNote.trim()
          : base[meta.role].focusNote,
      status:
        incoming.status === 'working' ||
        incoming.status === 'ready' ||
        incoming.status === 'error' ||
        incoming.status === 'idle'
          ? incoming.status
          : 'idle',
      ...(typeof incoming.lastSummary === 'string' && incoming.lastSummary.trim()
        ? { lastSummary: incoming.lastSummary.trim() }
        : {}),
      ...(typeof incoming.updatedAt === 'string' ? { updatedAt: incoming.updatedAt } : {}),
    };
  }
  return base;
}

export function mergeAgentAssignmentUpdate(
  existing: Partial<Record<AgentRoleId, Partial<AgentAssignment>>> | null | undefined,
  role: AgentRoleId,
  patch: Partial<AgentAssignment>
): Record<AgentRoleId, AgentAssignment> {
  const normalized = normalizeAgentAssignments(existing);
  const current = normalized[role];
  normalized[role] = {
    ...current,
    ...patch,
    role,
    focusNote:
      typeof patch.focusNote === 'string'
        ? patch.focusNote.trim() || current.focusNote
        : current.focusNote,
  };
  return normalized;
}

export function resolveDefaultEnvironmentArtSpec(biome: EnvironmentBiome): EnvironmentArtSpec {
  switch (biome) {
    case 'island_coast':
      return {
        biome,
        atmosphere: 'crisp',
        fogDensity: 0.92,
        skySaturation: 1.08,
        cloudDensity: 1.05,
        propRichness: 'dense',
        stagingNotes: 'Clear coastal horizon, crisp sea separation, and compact central island staging.',
      };
    case 'supermarket':
      return {
        biome,
        atmosphere: 'crisp',
        fogDensity: 0.48,
        skySaturation: 0.95,
        cloudDensity: 0.0,
        propRichness: 'dense',
        stagingNotes: 'Bright interior supermarket aisles with stocked 3D gondola shelves, checkout counter, and interactive 3D props.',
      };
    case 'lab_workshop':
      return {
        biome,
        atmosphere: 'dramatic',
        fogDensity: 0.65,
        skySaturation: 0.95,
        cloudDensity: 0.5,
        propRichness: 'dense',
        stagingNotes: 'Tight interior depth with warm workbench lamp pools and mechanical backdrop props.',
      };
    case 'castle_cliff':
      return {
        biome,
        atmosphere: 'dramatic',
        fogDensity: 1.05,
        skySaturation: 1.0,
        cloudDensity: 1.15,
        propRichness: 'balanced',
        stagingNotes: 'Monumental stone courtyard framing towering keep gates and crisp sky parallax.',
      };
    case 'desert_dunes':
      return {
        biome,
        atmosphere: 'golden_haze',
        fogDensity: 1.15,
        skySaturation: 1.12,
        cloudDensity: 0.65,
        propRichness: 'balanced',
        stagingNotes: 'Sun-baked dune silhouettes, oasis palms, and warm horizon haze.',
      };
    case 'bridge_river':
      return {
        biome,
        atmosphere: 'misty',
        fogDensity: 1.12,
        skySaturation: 1.04,
        cloudDensity: 1.0,
        propRichness: 'balanced',
        stagingNotes: 'River mist, plank bridge focal axis, and lush flanking timber banks.',
      };
    case 'mountain_village':
      return {
        biome,
        atmosphere: 'crisp',
        fogDensity: 1.0,
        skySaturation: 1.05,
        cloudDensity: 1.0,
        propRichness: 'balanced',
        stagingNotes: 'Carved mountain pass, terraced village roofs, and open ridgeline sky.',
      };
    case 'highway_gas_station':
      return {
        biome,
        atmosphere: 'nocturne',
        fogDensity: 0.78,
        skySaturation: 0.88,
        cloudDensity: 0.45,
        propRichness: 'dense',
        stagingNotes: '1994 isolated roadside service station under night sky, sodium streetlight glow pools, fuel canopy, and parked sedans.',
      };
    case 'historic_street':
      return {
        biome,
        atmosphere: 'crisp',
        fogDensity: 0.9,
        skySaturation: 1.05,
        cloudDensity: 0.9,
        propRichness: 'dense',
        stagingNotes: 'Wide cobblestone avenue framed by multi-story historic facades, raised stone sidewalks, streetlamps, and banners.',
      };
    case 'town_square':
    default:
      return {
        biome: biome || 'town_square',
        atmosphere: 'crisp',
        fogDensity: 0.95,
        skySaturation: 1.04,
        cloudDensity: 0.95,
        propRichness: 'dense',
        stagingNotes: 'Cobblestone fountain plaza framed by gabled storefronts and street lanterns.',
      };
  }
}

export function resolveDefaultTextureLightingSpec(
  surfaceStyle: TextureLightingSpec['surfaceStyle'] = 'crisp_hd_toon'
): Required<Omit<TextureLightingSpec, 'lightingDiagnosis'>> & { lightingDiagnosis?: string } {
  switch (surfaceStyle) {
    case 'storybook_painted':
      return {
        surfaceStyle,
        microRelief: 0.95,
        materialContrast: 0.98,
        inkWeight: 1.12,
        fillLightBoost: 1.12,
        specularBoost: 0.92,
        warmthShift: 0.05,
        shadowSoftness: 2.3,
        qualityProfile: 'balanced',
        keyLightIntensity: 1.02,
        ambientIntensity: 1.08,
        rimLightIntensity: 0.78,
        aoIntensity: 0.72,
        bloomIntensity: 0.35,
        exposure: 1.02,
        envIntensity: 0.75,
        volumetricIntensity: 0.45,
        paletteNotes: 'Painterly storybook depth with gentle rim separation, soft bounce AO, and warm highlight roll-off.',
      };
    case 'weathered_natural':
      return {
        surfaceStyle,
        microRelief: 1.45,
        materialContrast: 1.16,
        inkWeight: 0.92,
        fillLightBoost: 0.92,
        specularBoost: 1.18,
        warmthShift: 0.02,
        shadowSoftness: 1.85,
        qualityProfile: 'balanced',
        keyLightIntensity: 1.12,
        ambientIntensity: 0.94,
        rimLightIntensity: 0.95,
        aoIntensity: 0.92,
        bloomIntensity: 0.3,
        exposure: 1.0,
        envIntensity: 0.95,
        volumetricIntensity: 0.55,
        paletteNotes: 'Tactile mineral/timber micro-relief, strong crevice AO, and crisp weathered contrast.',
      };
    case 'cinematic_film':
      return {
        surfaceStyle,
        microRelief: 1.32,
        materialContrast: 1.22,
        inkWeight: 0.86,
        fillLightBoost: 0.86,
        specularBoost: 1.32,
        warmthShift: 0.07,
        shadowSoftness: 2.45,
        qualityProfile: 'cinematic',
        keyLightIntensity: 1.18,
        ambientIntensity: 0.88,
        rimLightIntensity: 1.18,
        aoIntensity: 0.95,
        bloomIntensity: 0.52,
        exposure: 1.03,
        envIntensity: 1.12,
        volumetricIntensity: 0.72,
        paletteNotes: 'Filmic key-to-fill contrast, sculpted rim backlight, sky-shaft scattering, and metallic IBL.',
      };
    case 'crisp_hd_toon':
    default:
      return {
        surfaceStyle: 'crisp_hd_toon',
        microRelief: 1.15,
        materialContrast: 1.08,
        inkWeight: 1.0,
        fillLightBoost: 1.02,
        specularBoost: 1.12,
        warmthShift: 0,
        shadowSoftness: 2.05,
        qualityProfile: 'balanced',
        keyLightIntensity: 1.08,
        ambientIntensity: 0.98,
        rimLightIntensity: 0.9,
        aoIntensity: 0.82,
        bloomIntensity: 0.38,
        exposure: 1.02,
        envIntensity: 0.9,
        volumetricIntensity: 0.5,
        paletteNotes: 'Balanced HD micro-relief, sculpted rim light, soft grounding AO, and clean ink contours.',
      };
  }
}

export function clampEnvironmentArtSpec(
  raw: Partial<EnvironmentArtSpec> | undefined | null,
  fallbackBiome: EnvironmentBiome
): EnvironmentArtSpec {
  const base = resolveDefaultEnvironmentArtSpec(raw?.biome || fallbackBiome);
  const atmo = raw?.atmosphere;
  const atmosphere =
    atmo === 'crisp' || atmo === 'misty' || atmo === 'golden_haze' || atmo === 'dramatic' || atmo === 'nocturne'
      ? atmo
      : base.atmosphere;
  const rich = raw?.propRichness;
  const propRichness = rich === 'minimal' || rich === 'balanced' || rich === 'dense' ? rich : base.propRichness;
  return {
    biome: raw?.biome || fallbackBiome,
    atmosphere,
    fogDensity: clamp(raw?.fogDensity ?? base.fogDensity, 0.4, 1.8, base.fogDensity),
    skySaturation: clamp(raw?.skySaturation ?? base.skySaturation, 0.6, 1.4, base.skySaturation),
    cloudDensity: clamp(raw?.cloudDensity ?? base.cloudDensity, 0.2, 1.5, base.cloudDensity),
    propRichness,
    stagingNotes: typeof raw?.stagingNotes === 'string' && raw.stagingNotes.trim() ? raw.stagingNotes.trim() : base.stagingNotes,
  };
}

export function clampTextureLightingSpec(
  raw: Partial<TextureLightingSpec> | undefined | null
): Required<Omit<TextureLightingSpec, 'lightingDiagnosis'>> & { lightingDiagnosis?: string } {
  const style =
    raw?.surfaceStyle === 'storybook_painted' ||
    raw?.surfaceStyle === 'crisp_hd_toon' ||
    raw?.surfaceStyle === 'weathered_natural' ||
    raw?.surfaceStyle === 'cinematic_film'
      ? raw.surfaceStyle
      : 'crisp_hd_toon';
  const base = resolveDefaultTextureLightingSpec(style);
  const qualityProfile: RenderQualityProfile =
    raw?.qualityProfile === 'performance' || raw?.qualityProfile === 'balanced' || raw?.qualityProfile === 'cinematic'
      ? raw.qualityProfile
      : base.qualityProfile;
  return {
    surfaceStyle: style,
    microRelief: clamp(raw?.microRelief ?? base.microRelief, 0.4, 2.2, base.microRelief),
    materialContrast: clamp(raw?.materialContrast ?? base.materialContrast, 0.6, 1.4, base.materialContrast),
    inkWeight: clamp(raw?.inkWeight ?? base.inkWeight, 0.5, 1.6, base.inkWeight),
    fillLightBoost: clamp(raw?.fillLightBoost ?? base.fillLightBoost, 0.5, 1.6, base.fillLightBoost),
    specularBoost: clamp(raw?.specularBoost ?? base.specularBoost, 0.5, 1.8, base.specularBoost),
    warmthShift: clamp(raw?.warmthShift ?? base.warmthShift, -0.25, 0.25, base.warmthShift),
    shadowSoftness: clamp(raw?.shadowSoftness ?? base.shadowSoftness, 0.8, 3.2, base.shadowSoftness),
    qualityProfile,
    keyLightIntensity: clamp(raw?.keyLightIntensity ?? base.keyLightIntensity, 0.6, 1.6, base.keyLightIntensity),
    ambientIntensity: clamp(raw?.ambientIntensity ?? base.ambientIntensity, 0.5, 1.6, base.ambientIntensity),
    rimLightIntensity: clamp(raw?.rimLightIntensity ?? base.rimLightIntensity, 0.0, 1.8, base.rimLightIntensity),
    aoIntensity: clamp(raw?.aoIntensity ?? base.aoIntensity, 0.0, 1.5, base.aoIntensity),
    bloomIntensity: clamp(raw?.bloomIntensity ?? base.bloomIntensity, 0.0, 1.2, base.bloomIntensity),
    exposure: clamp(raw?.exposure ?? base.exposure, 0.7, 1.5, base.exposure),
    envIntensity: clamp(raw?.envIntensity ?? base.envIntensity, 0.0, 1.6, base.envIntensity),
    volumetricIntensity: clamp(raw?.volumetricIntensity ?? base.volumetricIntensity, 0.0, 1.4, base.volumetricIntensity),
    ...(typeof raw?.lightingDiagnosis === 'string' && raw.lightingDiagnosis.trim()
      ? { lightingDiagnosis: raw.lightingDiagnosis.trim() }
      : {}),
    paletteNotes: typeof raw?.paletteNotes === 'string' && raw.paletteNotes.trim() ? raw.paletteNotes.trim() : base.paletteNotes,
  };
}

export function clampCinematographySpec(
  raw: Partial<CinematographySpec> | undefined | null
): CinematographySpec {
  const pacingStyle =
    raw?.pacingStyle === 'snappy_shorts' ||
    raw?.pacingStyle === 'steady_narrative' ||
    raw?.pacingStyle === 'dramatic_epic'
      ? raw.pacingStyle
      : 'snappy_shorts';
  const cameraEnergy =
    raw?.cameraEnergy === 'calm' || raw?.cameraEnergy === 'balanced' || raw?.cameraEnergy === 'dynamic'
      ? raw.cameraEnergy
      : 'balanced';
  return {
    pacingStyle,
    cameraEnergy,
    framingBias:
      typeof raw?.framingBias === 'string' && raw.framingBias.trim()
        ? raw.framingBias.trim()
        : 'Alternate wide establishing, 3/4 medium two-shots, and close-up reaction beats.',
    transitionNotes:
      typeof raw?.transitionNotes === 'string' && raw.transitionNotes.trim()
        ? raw.transitionNotes.trim()
        : 'Use whip cuts on pivots, dissolves on lighting shifts, and smooth glides on spatial follow-ups.',
  };
}

export type ResolvedTextureLightingSpec = ReturnType<typeof clampTextureLightingSpec>;

export function resolvePlanArtDirection(plan: Pick<ShotPlan, 'biome' | 'artDirection'>): {
  environment: EnvironmentArtSpec;
  texture: ResolvedTextureLightingSpec;
  cinematography: CinematographySpec;
} {
  return {
    environment: clampEnvironmentArtSpec(plan.artDirection?.environment, plan.biome || 'town_square'),
    texture: clampTextureLightingSpec(plan.artDirection?.texture),
    cinematography: clampCinematographySpec(plan.artDirection?.cinematography),
  };
}
