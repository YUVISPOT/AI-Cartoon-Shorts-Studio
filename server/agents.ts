import { ThinkingLevel, Type } from '@google/genai';
import { CHARACTER_CATALOG, hydrateCharacterFromAi, type AiCharacterAppearance } from '../src/engine/cast';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import { resolveActorCharacterId, sanitizeShotSpec } from '../src/engine/sceneSanitizer';
import {
  harmonizeEnvironmentSpec,
  harmonizeProceduralModel,
  synthesizeCustomEnvironment,
} from '../src/engine/procedural3d';
import {
  AGENT_ROLES_META,
  clampCinematographySpec,
  clampEnvironmentArtSpec,
  clampTextureLightingSpec,
  mergeAgentAssignmentUpdate,
  normalizeAgentAssignments,
  resolveDefaultEnvironmentArtSpec,
  resolveDefaultTextureLightingSpec,
  type AgentRoleMeta,
} from '../src/shared/agents';
import type {
  AgentAssignment,
  AgentRoleId,
  ArmPoseId,
  CameraMovementType,
  CharacterDef,
  CinematographySpec,
  CrowdFormationSpec,
  EnvironmentArtSpec,
  EnvironmentBiome,
  ExpressionId,
  LightPresetId,
  Project,
  SceneObjectPlacement,
  ShotActorPlacement,
  ShotPlan,
  ShotSfxCue,
  ShotSpec,
  TextureLightingSpec,
} from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { generateCharacterModelAssets } from './characterModels';
import {
  generateScript,
  generateShotPlan,
  getAiClient,
  parseJsonFromGeminiResponse,
  withGeminiRetry,
} from './gemini';

const VALID_BIOMES: EnvironmentBiome[] = [
  'mountain_village',
  'town_square',
  'bridge_river',
  'castle_cliff',
  'desert_dunes',
  'lab_workshop',
  'island_coast',
  'supermarket',
  'highway_gas_station',
  'historic_street',
];

const VALID_LIGHTS: LightPresetId[] = ['day', 'morning', 'golden', 'night', 'memory'];

const VALID_MOODS: ShotPlan['musicMood'][] = [
  'folk_march',
  'brass_parade',
  'mystery_box',
  'desert_drum',
  'workshop_tick',
];

const VALID_MOVES: CameraMovementType[] = [
  'push_in',
  'pull_back',
  'pull_out',
  'dolly',
  'dolly_smooth',
  'pan',
  'pan_smooth',
  'pan_orbit',
  'tilt',
  'crane_down',
  'crane_up',
  'aerial_reveal',
  'track_side',
  'tracking',
  'whip_dramatic',
  'static',
];

function sanitizeVec3(v: unknown, fallback: [number, number, number]): [number, number, number] {
  if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return [Number(v[0]), Number(v[1]), Number(v[2])];
  }
  return fallback;
}

/**
 * Pure domain applier: Environment Agent updates biome, atmosphere, fog/sky/clouds,
 * and per-shot sceneObjects/crowds without touching camera, lighting, or SFX.
 */
export function applyEnvironmentSpecToPlan(
  plan: ShotPlan,
  spec: Partial<EnvironmentArtSpec>,
  perShotUpdates?: Array<{
    index: number;
    sceneObjects?: SceneObjectPlacement[];
    crowds?: CrowdFormationSpec[];
    sceneDescription?: string;
  }>
): ShotPlan {
  const nextBiome: EnvironmentBiome =
    spec.biome && VALID_BIOMES.includes(spec.biome) ? spec.biome : plan.biome || 'town_square';
  const clampedEnv = clampEnvironmentArtSpec({ ...spec, biome: nextBiome }, nextBiome);
  const byIndex = new Map((perShotUpdates || []).map((u) => [u.index, u]));

  const nextShots = plan.shots.map((shot, idx) => {
    const patch = byIndex.get(shot.index) || byIndex.get(idx);
    const updatedShot: ShotSpec = {
      ...shot,
      environment: nextBiome,
      ...(patch?.sceneDescription?.trim() ? { sceneDescription: patch.sceneDescription.trim() } : {}),
      ...(Array.isArray(patch?.sceneObjects) && patch.sceneObjects.length
        ? {
            sceneObjects: patch.sceneObjects.map((o, oIdx) => ({
              id: o.id || `${o.kind}_${shot.index}_${oIdx}`,
              kind: o.kind,
              x: typeof o.x === 'number' && Number.isFinite(o.x) ? o.x : 0,
              y: typeof o.y === 'number' && Number.isFinite(o.y) ? o.y : undefined,
              z: typeof o.z === 'number' && Number.isFinite(o.z) ? o.z : 10,
              scale: typeof o.scale === 'number' && Number.isFinite(o.scale) ? o.scale : undefined,
              rotY: typeof o.rotY === 'number' && Number.isFinite(o.rotY) ? o.rotY : undefined,
              faction: o.faction,
              label: o.label,
              assetId: o.assetId,
              imageUrl: o.imageUrl,
              ...(typeof o.flicker === 'boolean' ? { flicker: o.flicker } : {}),
            })),
          }
        : {}),
      ...(Array.isArray(patch?.crowds) && patch.crowds.length
        ? {
            crowds: patch.crowds.map((c, cIdx) => ({
              id: c.id || `crowd_${shot.index}_${cIdx}`,
              label: c.label || 'Background Crowd',
              faction: c.faction,
              role: c.role,
              formation: c.formation,
              side: c.side,
              scaleCategory: c.scaleCategory,
              presetId: c.presetId,
              outfit: c.outfit,
              count: Math.max(1, Math.min(400, Math.round(c.count || 5))),
              originX: typeof c.originX === 'number' && Number.isFinite(c.originX) ? c.originX : 0,
              originZ: typeof c.originZ === 'number' && Number.isFinite(c.originZ) ? c.originZ : 10,
              dirX: c.dirX,
              dirZ: c.dirZ,
              rows: typeof c.rows === 'number' && Number.isFinite(c.rows) ? c.rows : 2,
              spacingX: c.spacingX,
              spacingZ: c.spacingZ,
              mode: c.mode || 'stand',
              view: c.view === 'front' ? 'front' : 'side',
              prop: c.prop,
              expression: c.expression || 'calm',
            })),
          }
        : {}),
    };
    return sanitizeShotSpec(updatedShot, plan.characters, nextBiome);
  });

  const nextPlan: ShotPlan = {
    ...plan,
    biome: nextBiome,
    usesMountainManDemo: false,
    artDirection: {
      ...plan.artDirection,
      environment: clampedEnv,
    },
    shots: nextShots,
  };
  return {
    ...nextPlan,
    visualAssets: globalAssetLibrary.collectAssetsForPlan(nextPlan),
  };
}

/**
 * Pure domain applier: Texture & Lighting Agent updates surface/shader parameters
 * and per-shot tonal lighting presets without disturbing camera or staging.
 */
export function applyTextureSpecToPlan(
  plan: ShotPlan,
  spec: Partial<TextureLightingSpec>,
  perShotLighting?: Array<{ index: number; lighting: LightPresetId }>
): ShotPlan {
  const clampedTex = clampTextureLightingSpec(spec);
  const byIndex = new Map((perShotLighting || []).map((u) => [u.index, u.lighting]));
  const nextShots = plan.shots.map((shot, idx) => {
    const candidate = byIndex.get(shot.index) ?? byIndex.get(idx);
    const lighting = candidate && VALID_LIGHTS.includes(candidate) ? candidate : shot.lighting;
    return lighting === shot.lighting ? shot : { ...shot, lighting };
  });
  return {
    ...plan,
    usesMountainManDemo: false,
    artDirection: {
      ...plan.artDirection,
      texture: clampedTex,
    },
    shots: nextShots,
  };
}

/**
 * Pure domain applier: Camera & Choreography Agent updates shot framing, arcs,
 * transitions, and actor blocking/expressions while keeping narration, frames, and biome intact.
 */
export function applyCinematographySpecToPlan(
  plan: ShotPlan,
  spec: Partial<CinematographySpec>,
  perShotCamera?: Array<{
    index: number;
    cameraAngle?: string;
    cameraMovement?: CameraMovementType;
    camStartPos?: [number, number, number];
    camStartLook?: [number, number, number];
    camEndPos?: [number, number, number];
    camEndLook?: [number, number, number];
    camVia?: [number, number, number];
    fovStart?: number;
    fovEnd?: number;
    rollDeg?: number;
    transition?: ShotSpec['transition'];
    energy?: ShotSpec['energy'];
    actorBlocking?: Array<{
      characterId: string;
      expression?: ExpressionId;
      lookAtTargetId?: string;
      armL?: ArmPoseId;
      armR?: ArmPoseId;
      mode?: ShotActorPlacement['mode'];
    }>;
  }>
): ShotPlan {
  const clampedCine = clampCinematographySpec(spec);
  const byIndex = new Map((perShotCamera || []).map((u) => [u.index, u]));
  const nextShots = plan.shots.map((shot, idx) => {
    const patch = byIndex.get(shot.index) || byIndex.get(idx);
    if (!patch) return shot;

    const blockingMap = new Map(
      (patch.actorBlocking || []).map((b) => [b.characterId.trim().toLowerCase(), b])
    );
    const nextActors = shot.actors.map((actor) => {
      const b = blockingMap.get(actor.characterId.trim().toLowerCase());
      if (!b) return actor;
      return {
        ...actor,
        ...(b.expression ? { expression: b.expression } : {}),
        ...(b.lookAtTargetId
          ? { lookAtTargetId: resolveActorCharacterId(b.lookAtTargetId, plan.characters, 0) }
          : {}),
        ...(b.armL ? { armL: b.armL } : {}),
        ...(b.armR ? { armR: b.armR } : {}),
        ...(b.mode ? { mode: b.mode } : {}),
      };
    });

    const updated: ShotSpec = {
      ...shot,
      cameraAngle: patch.cameraAngle?.trim() || shot.cameraAngle,
      cameraMovement:
        patch.cameraMovement && VALID_MOVES.includes(patch.cameraMovement)
          ? patch.cameraMovement
          : shot.cameraMovement,
      camStartPos: patch.camStartPos ? sanitizeVec3(patch.camStartPos, shot.camStartPos) : shot.camStartPos,
      camStartLook: patch.camStartLook ? sanitizeVec3(patch.camStartLook, shot.camStartLook) : shot.camStartLook,
      camEndPos: patch.camEndPos ? sanitizeVec3(patch.camEndPos, shot.camEndPos) : shot.camEndPos,
      camEndLook: patch.camEndLook ? sanitizeVec3(patch.camEndLook, shot.camEndLook) : shot.camEndLook,
      camVia: patch.camVia ? sanitizeVec3(patch.camVia, shot.camStartPos) : shot.camVia,
      fovStart:
        typeof patch.fovStart === 'number' && Number.isFinite(patch.fovStart)
          ? Math.max(24, Math.min(62, patch.fovStart))
          : shot.fovStart,
      fovEnd:
        typeof patch.fovEnd === 'number' && Number.isFinite(patch.fovEnd)
          ? Math.max(24, Math.min(62, patch.fovEnd))
          : shot.fovEnd,
      rollDeg:
        typeof patch.rollDeg === 'number' && Number.isFinite(patch.rollDeg)
          ? Math.max(-14, Math.min(14, patch.rollDeg))
          : shot.rollDeg,
      transition: patch.transition || shot.transition,
      energy: patch.energy || shot.energy,
      actors: nextActors,
    };
    return sanitizeShotSpec(updated, plan.characters, shot.environment || plan.biome);
  });

  return {
    ...plan,
    usesMountainManDemo: false,
    artDirection: {
      ...plan.artDirection,
      cinematography: clampedCine,
    },
    shots: nextShots,
  };
}

/**
 * Pure domain applier: Audio & Foley Agent updates musical mood and per-shot SFX cues.
 */
export function applyAudioCuesToPlan(
  plan: ShotPlan,
  updates: {
    musicMood?: ShotPlan['musicMood'];
    perShotCues?: Array<{ index: number; sfxCues: ShotSfxCue[] }>;
  }
): ShotPlan {
  const nextMood =
    updates.musicMood && VALID_MOODS.includes(updates.musicMood) ? updates.musicMood : plan.musicMood;
  const byIndex = new Map((updates.perShotCues || []).map((u) => [u.index, u.sfxCues]));
  const nextShots = plan.shots.map((shot, idx) => {
    const cues = byIndex.get(shot.index) ?? byIndex.get(idx);
    if (!Array.isArray(cues)) return shot;
    return {
      ...shot,
      sfxCues: cues.map((c) => ({
        kind: c.kind,
        offsetSec: Math.max(0, Number(c.offsetSec || 0)),
        ...(typeof c.gain === 'number' ? { gain: c.gain } : {}),
        ...(typeof c.pan === 'number' ? { pan: c.pan } : {}),
      })),
    };
  });
  return {
    ...plan,
    musicMood: nextMood,
    shots: nextShots,
  };
}

export function formatAgentDirectivesBlock(
  agents: Record<AgentRoleId, AgentAssignment>,
  roles?: AgentRoleId[]
): string {
  const activeRoles = (roles || (AGENT_ROLES_META.map((m) => m.role) as AgentRoleId[])).filter(
    (r) => agents[r]?.enabled !== false
  );
  return activeRoles
    .map((role) => {
      const meta = AGENT_ROLES_META.find((m) => m.role === role) as AgentRoleMeta;
      return `- ${meta.title} (${role}): ${agents[role].focusNote}`;
    })
    .join('\n');
}

function summarizeShotsBrief(plan: ShotPlan): string {
  return plan.shots
    .map(
      (s) =>
        `Shot ${s.index}: "${s.title}" (${((s.endFrame - s.startFrame) / (plan.fps || 30)).toFixed(1)}s) | light=${s.lighting} | move=${s.cameraMovement} | narration="${s.narration}" | desc="${s.sceneDescription}"`
    )
    .join('\n');
}

/**
 * Generates tailored Environment, Texture/Lighting, and Cinematography specs
 * in a single coordinated Gemini call so all specialists contribute without burning RPM.
 */
async function generateCoordinatedArtDirection(params: {
  title: string;
  script: string;
  plan: ShotPlan;
  agents: Record<AgentRoleId, AgentAssignment>;
}): Promise<{
  environment?: Partial<EnvironmentArtSpec>;
  texture?: Partial<TextureLightingSpec>;
  cinematography?: Partial<CinematographySpec>;
  perShotLighting?: Array<{ index: number; lighting: LightPresetId }>;
  summary?: string;
}> {
  const ai = getAiClient();
  const envEnabled = params.agents.environment.enabled;
  const texEnabled = params.agents.texture.enabled;
  const cineEnabled = params.agents.cinematography.enabled;

  if (!envEnabled && !texEnabled && !cineEnabled) {
    return {};
  }

  return withGeminiRetry('generateCoordinatedArtDirection', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are coordinating three specialist directors working together on a vertical 9:16 3D cartoon short:
1. ${texEnabled ? `TEXTURE & LIGHTING AGENT — Focus: "${params.agents.texture.focusNote}". Design a cohesive cinematic 3D lighting & surface pipeline: qualityProfile ('performance'|'balanced'|'cinematic'), surfaceStyle, microRelief (0.6..2.0), materialContrast (0.75..1.3), inkWeight (0.65..1.4), fillLightBoost (0.7..1.4), specularBoost (0.7..1.6), warmthShift (-0.2..0.2), shadowSoftness (1.0..3.0), keyLightIntensity (0.65..1.6), ambientIntensity (0.55..1.35), rimLightIntensity (0.3..1.6), aoIntensity (0.15..1.05), bloomIntensity (0.05..0.55), exposure (0.85..1.3), envIntensity (0.15..1.15), volumetricIntensity (0.0..0.85), paletteNotes, lightingDiagnosis, and per-shot lighting preset progression.` : 'TEXTURE & LIGHTING AGENT: disabled.'}
2. ${envEnabled ? `ENVIRONMENT AGENT — Focus: "${params.agents.environment.focusNote}". Decide atmosphere ('crisp'|'misty'|'golden_haze'|'dramatic'|'nocturne'), fogDensity (0.5..1.6), skySaturation (0.7..1.35), cloudDensity (0.3..1.4), propRichness, and stagingNotes for biome "${params.plan.biome}".` : 'ENVIRONMENT AGENT: disabled.'}
3. ${cineEnabled ? `CAMERA & CHOREOGRAPHY AGENT — Focus: "${params.agents.cinematography.focusNote}". Decide pacingStyle, cameraEnergy, framingBias, and transitionNotes.` : 'CAMERA & CHOREOGRAPHY AGENT: disabled.'}

Story Title: ${params.title}
Biome: ${params.plan.biome}
Script:
"""
${params.script}
"""

Shots:
${summarizeShotsBrief(params.plan)}`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            environment: {
              type: Type.OBJECT,
              properties: {
                atmosphere: { type: Type.STRING, enum: ['crisp', 'misty', 'golden_haze', 'dramatic', 'nocturne'] },
                fogDensity: { type: Type.NUMBER },
                skySaturation: { type: Type.NUMBER },
                cloudDensity: { type: Type.NUMBER },
                propRichness: { type: Type.STRING, enum: ['minimal', 'balanced', 'dense'] },
                stagingNotes: { type: Type.STRING },
              },
            },
            texture: {
              type: Type.OBJECT,
              properties: {
                qualityProfile: {
                  type: Type.STRING,
                  enum: ['performance', 'balanced', 'cinematic'],
                },
                surfaceStyle: {
                  type: Type.STRING,
                  enum: ['storybook_painted', 'crisp_hd_toon', 'weathered_natural', 'cinematic_film'],
                },
                microRelief: { type: Type.NUMBER },
                materialContrast: { type: Type.NUMBER },
                inkWeight: { type: Type.NUMBER },
                fillLightBoost: { type: Type.NUMBER },
                specularBoost: { type: Type.NUMBER },
                warmthShift: { type: Type.NUMBER },
                shadowSoftness: { type: Type.NUMBER },
                keyLightIntensity: { type: Type.NUMBER },
                ambientIntensity: { type: Type.NUMBER },
                rimLightIntensity: { type: Type.NUMBER },
                aoIntensity: { type: Type.NUMBER },
                bloomIntensity: { type: Type.NUMBER },
                exposure: { type: Type.NUMBER },
                envIntensity: { type: Type.NUMBER },
                volumetricIntensity: { type: Type.NUMBER },
                paletteNotes: { type: Type.STRING },
                lightingDiagnosis: { type: Type.STRING },
              },
            },
            cinematography: {
              type: Type.OBJECT,
              properties: {
                pacingStyle: { type: Type.STRING, enum: ['snappy_shorts', 'steady_narrative', 'dramatic_epic'] },
                cameraEnergy: { type: Type.STRING, enum: ['calm', 'balanced', 'dynamic'] },
                framingBias: { type: Type.STRING },
                transitionNotes: { type: Type.STRING },
              },
            },
            perShotLighting: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.NUMBER },
                  lighting: { type: Type.STRING, enum: ['day', 'morning', 'golden', 'night', 'memory'] },
                },
                required: ['index', 'lighting'],
              },
            },
          },
          required: ['environment', 'texture', 'cinematography'],
        },
      },
    });

    const parsed = parseJsonFromGeminiResponse<{
      environment?: Partial<EnvironmentArtSpec>;
      texture?: Partial<TextureLightingSpec>;
      cinematography?: Partial<CinematographySpec>;
      perShotLighting?: Array<{ index: number; lighting: LightPresetId }>;
    }>(response);
    return parsed.data || {};
  });
}

/**
 * Full multi-agent orchestration for Stage 4 Shot Plan generation & Auto-Produce.
 */
export async function orchestrateShotPlanAgents(params: {
  project: Project;
  biome: EnvironmentBiome | 'auto';
  musicMood: ShotPlan['musicMood'];
  preserveCharacters?: boolean;
  onStage?: (stageLabel: string) => Promise<void>;
}): Promise<{ project: Project; shotPlan: ShotPlan }> {
  const { project } = params;
  const agents = normalizeAgentAssignments(project.agents);
  const now = new Date().toISOString();

  await params.onStage?.('Coordinating specialist agents for 3D direction & choreography...');

  const directives = formatAgentDirectivesBlock(agents, [
    'environment',
    'texture',
    'character',
    'cinematography',
    'audio',
  ]);

  let shotPlan = await generateShotPlan({
    title: project.title,
    script: project.script,
    visualPlanSummary: project.visualPlanSummary,
    characters: project.shotPlan?.characters || [],
    preserveCharacters: params.preserveCharacters ?? Boolean(project.shotPlan?.characters?.length),
    timing: project.timing,
    biome: params.biome,
    targetDurationSec: project.audio.voiceDurationSec || project.targetDurationSec,
    musicMood: params.musicMood,
    agentDirectives: directives,
  });

  // Preserve locked art direction from disabled specialists if any exist
  const prevArt = project.shotPlan?.artDirection;
  shotPlan = {
    ...shotPlan,
    artDirection: {
      environment: resolveDefaultEnvironmentArtSpec(shotPlan.biome),
      texture: resolveDefaultTextureLightingSpec('crisp_hd_toon'),
      cinematography: clampCinematographySpec(prevArt?.cinematography),
    },
  };

  if (agents.environment.enabled || agents.texture.enabled || agents.cinematography.enabled) {
    await params.onStage?.('Texture, Environment & Camera specialists tuning shaders, sky & lighting...');
    const coord = await generateCoordinatedArtDirection({
      title: project.title,
      script: project.script,
      plan: shotPlan,
      agents,
    });
    if (agents.environment.enabled && coord.environment) {
      shotPlan = applyEnvironmentSpecToPlan(shotPlan, { ...coord.environment, biome: shotPlan.biome });
    } else if (!agents.environment.enabled && prevArt?.environment) {
      shotPlan = applyEnvironmentSpecToPlan(shotPlan, prevArt.environment);
    }
    if (agents.texture.enabled && coord.texture) {
      shotPlan = applyTextureSpecToPlan(shotPlan, coord.texture, coord.perShotLighting);
    } else if (!agents.texture.enabled && prevArt?.texture) {
      shotPlan = applyTextureSpecToPlan(shotPlan, prevArt.texture);
    }
    if (agents.cinematography.enabled && coord.cinematography) {
      shotPlan = applyCinematographySpecToPlan(shotPlan, coord.cinematography);
    } else if (!agents.cinematography.enabled && prevArt?.cinematography) {
      shotPlan = applyCinematographySpecToPlan(shotPlan, prevArt.cinematography);
    }
  }

  const artLock = project.artDirectionLock || null;
  const rawCustomEnv =
    project.environmentBlueprints?.[0]?.customEnvironment ||
    synthesizeCustomEnvironment({
      title: project.title,
      script: project.script,
      biome: shotPlan.biome,
      analysis: project.analysis || undefined,
      research: project.research || undefined,
      artLock,
    });
  const customEnv = rawCustomEnv ? harmonizeEnvironmentSpec(rawCustomEnv, artLock) : null;
  const modelMap = new Map<string, ReturnType<typeof harmonizeProceduralModel>>();
  for (const p of project.propSpecs || []) {
    if (p.modelSpec) modelMap.set(p.modelSpec.id, harmonizeProceduralModel(p.modelSpec, artLock));
  }
  const harmonizedShots = shotPlan.shots.map((sh) => ({
    ...sh,
    sceneObjects: (sh.sceneObjects || []).map((so) => {
      if ((so.kind === 'custom_3d' || so.kind === 'generated_prop') && so.modelSpec) {
        const hm = harmonizeProceduralModel(so.modelSpec, artLock);
        modelMap.set(hm.id, hm);
        return { ...so, modelSpec: hm };
      }
      return so;
    }),
  }));
  if (customEnv) {
    for (const lm of customEnv.landmarks) modelMap.set(lm.modelSpec.id, lm.modelSpec);
  }
  shotPlan = {
    ...shotPlan,
    shots: harmonizedShots,
    artDirectionLock: artLock,
    proceduralModels: Array.from(modelMap.values()),
    customEnvironment: customEnv,
  };

  let charSummary = `${shotPlan.characters.length} cast character(s) staged.`;
  if (agents.character.enabled) {
    await params.onStage?.(`Character Generation Agent building ${shotPlan.characters.length} character model(s)...`);
    const charResult = await generateCharacterModelAssets(shotPlan, project.id);
    shotPlan = charResult.plan;
    charSummary =
      charResult.notice ||
      `Cast ready (${charResult.generated} generated, ${charResult.reused} cached across ${shotPlan.characters.length} characters).`;
  }

  let nextAgents = { ...agents };
  if (agents.environment.enabled) {
    const envSpec = shotPlan.artDirection?.environment;
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'environment', {
      status: 'ready',
      lastSummary: `Biome ${shotPlan.biome} · ${envSpec?.atmosphere || 'crisp'} atmosphere · fog ${envSpec?.fogDensity ?? 1}x`,
      updatedAt: now,
    });
  }
  if (agents.texture.enabled) {
    const texSpec = shotPlan.artDirection?.texture;
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'texture', {
      status: 'ready',
      lastSummary: `${texSpec?.surfaceStyle || 'crisp_hd_toon'} (${texSpec?.qualityProfile || 'cinematic'}) · key ${texSpec?.keyLightIntensity ?? 1.05}x · rim ${texSpec?.rimLightIntensity ?? 0.85}x · AO ${texSpec?.aoIntensity ?? 0.55}`,
      updatedAt: now,
    });
  }
  if (agents.character.enabled) {
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'character', {
      status: 'ready',
      lastSummary: charSummary,
      updatedAt: now,
    });
  }
  if (agents.cinematography.enabled) {
    const cineSpec = shotPlan.artDirection?.cinematography;
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'cinematography', {
      status: 'ready',
      lastSummary: `${shotPlan.shots.length} shots · ${cineSpec?.pacingStyle || 'snappy_shorts'} (${cineSpec?.cameraEnergy || 'balanced'})`,
      updatedAt: now,
    });
  }
  if (agents.audio.enabled) {
    const cueCount = shotPlan.shots.reduce((sum, s) => sum + (s.sfxCues?.length || 0), 0);
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'audio', {
      status: 'ready',
      lastSummary: `Mood ${shotPlan.musicMood} · ${cueCount} timed SFX cues`,
      updatedAt: now,
    });
  }
  if (agents.script.enabled && project.script.trim()) {
    nextAgents = mergeAgentAssignmentUpdate(nextAgents, 'script', {
      status: 'ready',
      lastSummary: `${project.script.trim().split(/\s+/).length} spoken words aligned across ${shotPlan.shots.length} shots`,
      updatedAt: now,
    });
  }

  const updatedProject: Project = {
    ...project,
    shotPlan,
    agents: nextAgents,
  };
  return { project: updatedProject, shotPlan };
}

async function runTextureSpecialist(project: Project, focusNote: string): Promise<Project> {
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Generate a Shot Plan first so the Texture & Lighting Agent can tune materials and per-shot lighting.');
  }
  const ai = getAiClient();
  const plan = project.shotPlan;

  const data = await withGeminiRetry('agent:texture', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the TEXTURE & LIGHTING SPECIALIST AGENT for a vertical 9:16 3D cartoon short.
Your sole responsibility is cinematic 3D lighting, material differentiation, surface micro-relief, ink weight, shadow softness, SSAO depth, specular/IBL sheen, volumetric atmosphere shafts, ACES exposure, and per-shot lighting presets. Do NOT alter story, cameras, or biome.

Specialist Focus Directive: "${focusNote}"
Story Title: ${project.title}
Biome: ${plan.biome}
Current Shots:
${summarizeShotsBrief(plan)}

Design an optimal TextureLightingSpec (surfaceStyle, qualityProfile, microRelief, materialContrast, inkWeight, fillLightBoost, specularBoost, warmthShift, shadowSoftness, keyLightIntensity, ambientIntensity, rimLightIntensity, aoIntensity, bloomIntensity, exposure, envIntensity, volumetricIntensity, lightingDiagnosis) and per-shot lighting preset progression (morning/day/golden/night/memory).`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            qualityProfile: {
              type: Type.STRING,
              enum: ['performance', 'balanced', 'cinematic'],
            },
            surfaceStyle: {
              type: Type.STRING,
              enum: ['storybook_painted', 'crisp_hd_toon', 'weathered_natural', 'cinematic_film'],
            },
            microRelief: { type: Type.NUMBER },
            materialContrast: { type: Type.NUMBER },
            inkWeight: { type: Type.NUMBER },
            fillLightBoost: { type: Type.NUMBER },
            specularBoost: { type: Type.NUMBER },
            warmthShift: { type: Type.NUMBER },
            shadowSoftness: { type: Type.NUMBER },
            keyLightIntensity: { type: Type.NUMBER },
            ambientIntensity: { type: Type.NUMBER },
            rimLightIntensity: { type: Type.NUMBER },
            aoIntensity: { type: Type.NUMBER },
            bloomIntensity: { type: Type.NUMBER },
            exposure: { type: Type.NUMBER },
            envIntensity: { type: Type.NUMBER },
            volumetricIntensity: { type: Type.NUMBER },
            paletteNotes: { type: Type.STRING },
            lightingDiagnosis: { type: Type.STRING },
            perShotLighting: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.NUMBER },
                  lighting: { type: Type.STRING, enum: ['day', 'morning', 'golden', 'night', 'memory'] },
                },
                required: ['index', 'lighting'],
              },
            },
            summary: { type: Type.STRING },
          },
          required: [
            'surfaceStyle',
            'qualityProfile',
            'microRelief',
            'materialContrast',
            'inkWeight',
            'fillLightBoost',
            'specularBoost',
            'warmthShift',
            'shadowSoftness',
            'keyLightIntensity',
            'ambientIntensity',
            'rimLightIntensity',
            'aoIntensity',
            'bloomIntensity',
            'exposure',
            'envIntensity',
            'volumetricIntensity',
            'perShotLighting',
            'summary',
          ],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      qualityProfile?: TextureLightingSpec['qualityProfile'];
      surfaceStyle: TextureLightingSpec['surfaceStyle'];
      microRelief: number;
      materialContrast: number;
      inkWeight: number;
      fillLightBoost: number;
      specularBoost: number;
      warmthShift: number;
      shadowSoftness: number;
      keyLightIntensity?: number;
      ambientIntensity?: number;
      rimLightIntensity?: number;
      aoIntensity?: number;
      bloomIntensity?: number;
      exposure?: number;
      envIntensity?: number;
      volumetricIntensity?: number;
      paletteNotes?: string;
      lightingDiagnosis?: string;
      perShotLighting?: Array<{ index: number; lighting: LightPresetId }>;
      summary?: string;
    }>(response);
    if (!parsed.data) throw new Error('Texture & Lighting Agent returned empty output.');
    return parsed.data;
  });

  const nextPlan = applyTextureSpecToPlan(plan, data, data.perShotLighting);
  const now = new Date().toISOString();
  const appliedTex = nextPlan.artDirection?.texture;
  return {
    ...project,
    shotPlan: nextPlan,
    render: { ...project.render, hasContactSheet: false },
    agents: mergeAgentAssignmentUpdate(project.agents, 'texture', {
      focusNote,
      status: 'ready',
      lastSummary:
        data.summary?.trim() ||
        `Applied ${appliedTex?.surfaceStyle} (${appliedTex?.qualityProfile}) · key ${appliedTex?.keyLightIntensity}x · rim ${appliedTex?.rimLightIntensity}x · AO ${appliedTex?.aoIntensity}`,
      updatedAt: now,
    }),
  };
}

async function runEnvironmentSpecialist(project: Project, focusNote: string): Promise<Project> {
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Generate a Shot Plan first so the Environment Agent can enrich the 3D world, sky, fog, and props.');
  }
  const ai = getAiClient();
  const plan = project.shotPlan;

  const data = await withGeminiRetry('agent:environment', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the ENVIRONMENT SPECIALIST AGENT for a vertical 9:16 3D cartoon short.
Your sole responsibility is the 3D biome, sky saturation, cloud cover, atmospheric fog depth, sceneObjects[] props/vehicles/structures, and background crowds[].

Specialist Focus Directive: "${focusNote}"
Story Title: ${project.title}
Current Biome: ${plan.biome}
Script: "${project.script}"
Shots:
${summarizeShotsBrief(plan)}

Select the best biome (or keep ${plan.biome} if optimal), configure atmospheric sliders, and populate/enrich sceneObjects[] on shots that benefit from foreground/midground landmarks (eiffel_tower, hotel_facade, train, tree, lantern, boulder, crate, desk, document, tent, flag, boat, warship, cannon, sign, table). Keep objects within safe stage coordinates.`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            biome: { type: Type.STRING, enum: VALID_BIOMES },
            atmosphere: { type: Type.STRING, enum: ['crisp', 'misty', 'golden_haze', 'dramatic', 'nocturne'] },
            fogDensity: { type: Type.NUMBER },
            skySaturation: { type: Type.NUMBER },
            cloudDensity: { type: Type.NUMBER },
            propRichness: { type: Type.STRING, enum: ['minimal', 'balanced', 'dense'] },
            stagingNotes: { type: Type.STRING },
            perShotUpdates: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.NUMBER },
                  sceneObjects: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        kind: {
                          type: Type.STRING,
                          enum: [
                            'warship', 'boat', 'tent', 'camp', 'potato_patch', 'crops', 'desk', 'document',
                            'flag', 'cannon', 'tree', 'crate', 'lantern', 'boulder', 'table', 'newspaper',
                            'sign', 'thermometer', 'train_track', 'shopping_cart', 'shelf', 'checkout_counter',
                            'door', 'chair', 'bench', 'pickup_item', 'gas_station', 'fuel_pump', 'car_sedan',
                            'police_car', 'streetlight', 'historic_building', 'eiffel_tower', 'train', 'hotel_facade', 'payphone', 'trash_bin',
                            'barricade', 'banner',
                          ],
                        },
                        x: { type: Type.NUMBER },
                        z: { type: Type.NUMBER },
                        scale: { type: Type.NUMBER },
                        rotY: { type: Type.NUMBER },
                        faction: { type: Type.STRING, enum: ['american', 'british', 'german', 'neutral'] },
                        label: { type: Type.STRING },
                        flicker: { type: Type.BOOLEAN },
                      },
                      required: ['kind', 'x', 'z'],
                    },
                  },
                },
                required: ['index', 'sceneObjects'],
              },
            },
            summary: { type: Type.STRING },
          },
          required: ['biome', 'atmosphere', 'fogDensity', 'skySaturation', 'cloudDensity', 'propRichness', 'summary'],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      biome: EnvironmentBiome;
      atmosphere: EnvironmentArtSpec['atmosphere'];
      fogDensity: number;
      skySaturation: number;
      cloudDensity: number;
      propRichness: EnvironmentArtSpec['propRichness'];
      stagingNotes?: string;
      perShotUpdates?: Array<{ index: number; sceneObjects?: SceneObjectPlacement[] }>;
      summary?: string;
    }>(response);
    if (!parsed.data) throw new Error('Environment Agent returned empty output.');
    return parsed.data;
  });

  const nextPlan = applyEnvironmentSpecToPlan(plan, data, data.perShotUpdates);
  const now = new Date().toISOString();
  return {
    ...project,
    shotPlan: nextPlan,
    render: { ...project.render, hasContactSheet: false },
    agents: mergeAgentAssignmentUpdate(project.agents, 'environment', {
      focusNote,
      status: 'ready',
      lastSummary:
        data.summary?.trim() ||
        `Biome ${nextPlan.biome} (${nextPlan.artDirection?.environment?.atmosphere}, fog ${nextPlan.artDirection?.environment?.fogDensity}x)`,
      updatedAt: now,
    }),
  };
}

async function runCharacterSpecialist(project: Project, focusNote: string): Promise<Project> {
  if (!project.shotPlan) {
    throw new Error('Initialize or generate a Shot Plan before running the Character Generation Agent.');
  }
  const ai = getAiClient();
  const plan = project.shotPlan;
  const catalogList = CHARACTER_CATALOG.map((t) => `${t.presetId}: ${t.label}`).join(', ');
  const existingPrompt = plan.characters.length
    ? `Existing cast IDs (KEEP these exact IDs so shot actors stay linked): ${plan.characters
        .map((c) => `${c.id} ("${c.name}", role=${c.role}, species=${c.outfit?.species || 'human'})`)
        .join('; ')}`
    : 'No existing cast yet — extract every named and key supporting character from the script.';

  const data = await withGeminiRetry('agent:character', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the CHARACTER GENERATION SPECIALIST AGENT for a vertical 9:16 3D cartoon short.
Your sole responsibility is character identity, silhouettes, wardrobe, species accuracy, and rich visualDescription notes for sprite generation.

Specialist Focus Directive: "${focusNote}"
Story Title: ${project.title}
Script: "${project.script}"
${existingPrompt}
Available Outfit Presets: ${catalogList}

Return refined character definitions with vivid visualDescription strings.`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            characters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  name: { type: Type.STRING },
                  role: { type: Type.STRING },
                  presetId: { type: Type.STRING, enum: CHARACTER_CATALOG.map((c) => c.presetId) },
                  appearance: {
                    type: Type.OBJECT,
                    properties: {
                      species: {
                        type: Type.STRING,
                        enum: ['human', 'pig', 'monkey', 'cat', 'dog', 'bear', 'rabbit', 'fox', 'frog', 'duck', 'lion', 'robot'],
                      },
                      furColor: { type: Type.STRING },
                      topColor: { type: Type.STRING },
                      pantsColor: { type: Type.STRING },
                      dressColor: { type: Type.STRING },
                      skinColor: { type: Type.STRING },
                      hairColor: { type: Type.STRING },
                      beardColor: { type: Type.STRING },
                      hat: { type: Type.STRING, enum: ['shako', 'shako_tall', 'cap', 'hair', 'long_hair', 'tophat', 'bonnet', 'crown', 'chef', 'stetson', 'fedora', 'kepi', 'pickelhaube', 'helmet', 'flat_cap', 'straw_hat', 'none'] },
                      build: { type: Type.STRING, enum: ['adult', 'stout', 'kid'] },
                      hasMoustache: { type: Type.BOOLEAN },
                    },
                  },
                  visualDescription: { type: Type.STRING },
                  aliases: { type: Type.ARRAY, items: { type: Type.STRING } },
                  identityType: { type: Type.STRING, enum: ['named', 'unnamed'] },
                },
                required: ['id', 'name', 'role', 'presetId', 'visualDescription', 'identityType'],
              },
            },
            summary: { type: Type.STRING },
          },
          required: ['characters', 'summary'],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      characters?: Array<{
        id: string;
        name: string;
        role: string;
        presetId: string;
        appearance?: AiCharacterAppearance;
        visualDescription?: string;
        aliases?: string[];
        identityType?: 'named' | 'unnamed';
      }>;
      summary?: string;
    }>(response);
    if (!parsed.data?.characters?.length) {
      throw new Error('Character Generation Agent returned no characters.');
    }
    return parsed.data;
  });

  const prevById = new Map(plan.characters.map((c) => [c.id, c]));
  const hydrated: CharacterDef[] = data.characters!.map((rc, idx) => {
    const base = hydrateCharacterFromAi(rc, idx);
    const prev = prevById.get(base.id);
    return prev ? { ...base, seed: prev.seed } : base;
  });

  const nextPlanBase: ShotPlan = {
    ...plan,
    usesMountainManDemo: false,
    characters: hydrated,
  };
  const modelRes = await generateCharacterModelAssets(nextPlanBase, project.id);
  const now = new Date().toISOString();
  return {
    ...project,
    shotPlan: {
      ...modelRes.plan,
      visualAssets: globalAssetLibrary.collectAssetsForPlan(modelRes.plan),
    },
    render: { ...project.render, hasContactSheet: false },
    agents: mergeAgentAssignmentUpdate(project.agents, 'character', {
      focusNote,
      status: 'ready',
      lastSummary:
        modelRes.notice ||
        data.summary?.trim() ||
        `Refined ${modelRes.plan.characters.length} character(s) (${modelRes.generated} generated, ${modelRes.reused} cached).`,
      updatedAt: now,
    }),
  };
}

async function runCinematographySpecialist(project: Project, focusNote: string): Promise<Project> {
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Generate a Shot Plan first so the Camera & Choreography Agent can direct framing and blocking.');
  }
  const ai = getAiClient();
  const plan = project.shotPlan;

  const data = await withGeminiRetry('agent:cinematography', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the CAMERA & CHOREOGRAPHY SPECIALIST AGENT for a vertical 9:16 3D cartoon short.
Your sole responsibility is shot-scale variety, curved camera trajectories (camVia), FOV pacing, Dutch-angle drama (rollDeg), transitions, lookAtTargetId eye-lines, and expressive actor poses. Do NOT change biome, narration, or timing.

Specialist Focus Directive: "${focusNote}"
Biome: ${plan.biome}
Cast: ${plan.characters.map((c) => `${c.id} ("${c.name}")`).join(', ')}
Shots:
${plan.shots
  .map(
    (s) =>
      `Shot ${s.index}: title="${s.title}" | angle=${s.cameraAngle} | move=${s.cameraMovement} | actors=[${s.actors
        .map((a) => `${a.characterId}@(${a.x},${a.z}) expr=${a.expression}`)
        .join(', ')}] | narration="${s.narration}"`
  )
  .join('\n')}`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            cinematography: {
              type: Type.OBJECT,
              properties: {
                pacingStyle: { type: Type.STRING, enum: ['snappy_shorts', 'steady_narrative', 'dramatic_epic'] },
                cameraEnergy: { type: Type.STRING, enum: ['calm', 'balanced', 'dynamic'] },
                framingBias: { type: Type.STRING },
                transitionNotes: { type: Type.STRING },
              },
              required: ['pacingStyle', 'cameraEnergy'],
            },
            perShotCamera: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.NUMBER },
                  cameraAngle: { type: Type.STRING },
                  cameraMovement: { type: Type.STRING, enum: VALID_MOVES },
                  camStartPos: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  camStartLook: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  camEndPos: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  camEndLook: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  camVia: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  fovStart: { type: Type.NUMBER },
                  fovEnd: { type: Type.NUMBER },
                  rollDeg: { type: Type.NUMBER },
                  transition: { type: Type.STRING, enum: ['cut', 'dissolve', 'glide', 'whip'] },
                  energy: { type: Type.STRING, enum: ['calm', 'balanced', 'dynamic'] },
                  actorBlocking: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        characterId: { type: Type.STRING },
                        expression: { type: Type.STRING },
                        lookAtTargetId: { type: Type.STRING },
                        armL: { type: Type.STRING },
                        armR: { type: Type.STRING },
                      },
                      required: ['characterId'],
                    },
                  },
                },
                required: ['index', 'cameraAngle', 'cameraMovement'],
              },
            },
            summary: { type: Type.STRING },
          },
          required: ['cinematography', 'perShotCamera', 'summary'],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      cinematography: Partial<CinematographySpec>;
      perShotCamera: Parameters<typeof applyCinematographySpecToPlan>[2];
      summary?: string;
    }>(response);
    if (!parsed.data) throw new Error('Camera & Choreography Agent returned empty output.');
    return parsed.data;
  });

  const nextPlan = applyCinematographySpecToPlan(plan, data.cinematography, data.perShotCamera);
  const now = new Date().toISOString();
  return {
    ...project,
    shotPlan: nextPlan,
    render: { ...project.render, hasContactSheet: false },
    agents: mergeAgentAssignmentUpdate(project.agents, 'cinematography', {
      focusNote,
      status: 'ready',
      lastSummary: data.summary?.trim() || `Choreographed camera arcs & blocking across ${nextPlan.shots.length} shots.`,
      updatedAt: now,
    }),
  };
}

async function runScriptSpecialist(project: Project, focusNote: string): Promise<Project> {
  if (project.selectedIdea) {
    const res = await generateScript({
      idea: project.selectedIdea,
      targetDurationSec: project.targetDurationSec,
      focusNote,
    });
    const now = new Date().toISOString();
    const wordCount = res.script.trim().split(/\s+/).length;
    return {
      ...project,
      script: res.script,
      visualPlanSummary: res.visualPlanSummary || project.visualPlanSummary,
      shotPlan: project.shotPlan ? { ...project.shotPlan, biome: res.recommendedBiome } : project.shotPlan,
      agents: mergeAgentAssignmentUpdate(project.agents, 'script', {
        focusNote,
        status: 'ready',
        lastSummary: `Refined ${wordCount}-word spoken script for ${res.recommendedBiome}.`,
        updatedAt: now,
      }),
    };
  }

  if (!project.script.trim()) {
    throw new Error('Select a story idea or enter a draft script before running the Story & Script Agent.');
  }

  const ai = getAiClient();
  const data = await withGeminiRetry('agent:script', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the STORY & SCRIPT SPECIALIST AGENT for a ${project.targetDurationSec}s vertical 9:16 cartoon short.
Tighten this narration for crisp spoken delivery, vivid physical visual beats, and high viewer retention (spoken narration ONLY — no brackets or speaker labels).

Specialist Focus Directive: "${focusNote}"
Title: ${project.title}
Current Script:
"""
${project.script}
"""`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            script: { type: Type.STRING },
            visualPlanSummary: { type: Type.STRING },
            summary: { type: Type.STRING },
          },
          required: ['script', 'visualPlanSummary', 'summary'],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      script?: string;
      visualPlanSummary?: string;
      summary?: string;
    }>(response);
    if (!parsed.data?.script?.trim()) throw new Error('Story & Script Agent returned an empty script.');
    return parsed.data;
  });

  const now = new Date().toISOString();
  const wordCount = data.script!.trim().split(/\s+/).length;
  return {
    ...project,
    script: data.script!.trim(),
    visualPlanSummary: data.visualPlanSummary?.trim() || project.visualPlanSummary,
    agents: mergeAgentAssignmentUpdate(project.agents, 'script', {
      focusNote,
      status: 'ready',
      lastSummary: data.summary?.trim() || `Polished ${wordCount}-word narration & visual beat brief.`,
      updatedAt: now,
    }),
  };
}

async function runAudioSpecialist(project: Project, focusNote: string): Promise<Project> {
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Generate a Shot Plan first so the Audio & Foley Agent can score and time SFX cues to each shot.');
  }
  const ai = getAiClient();
  const plan = project.shotPlan;

  const data = await withGeminiRetry('agent:audio', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the AUDIO & FOLEY SPECIALIST AGENT for a vertical 9:16 cartoon short.
Your sole responsibility is narrator delivery style, musical score mood, and frame-accurate SFX cues matched to physical actions in each shot.

Specialist Focus Directive: "${focusNote}"
Biome: ${plan.biome}
Current Music Mood: ${project.audio.musicMood}
Shots:
${summarizeShotsBrief(plan)}`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            voiceStyle: { type: Type.STRING },
            musicMood: { type: Type.STRING, enum: VALID_MOODS },
            perShotCues: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.NUMBER },
                  sfxCues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        kind: {
                          type: Type.STRING,
                          enum: ['rock_hit', 'whoosh', 'step_soft', 'crash_big', 'crack_sharp', 'cuckoo', 'clay_break', 'splash_big', 'bird_chirps', 'crickets', 'breeze', 'clink', 'tap', 'hurrah', 'applause', 'hammer_hit', 'ting'],
                        },
                        offsetSec: { type: Type.NUMBER },
                      },
                      required: ['kind', 'offsetSec'],
                    },
                  },
                },
                required: ['index', 'sfxCues'],
              },
            },
            summary: { type: Type.STRING },
          },
          required: ['voiceStyle', 'musicMood', 'perShotCues', 'summary'],
        },
      },
    });
    const parsed = parseJsonFromGeminiResponse<{
      voiceStyle?: string;
      musicMood?: ShotPlan['musicMood'];
      perShotCues?: Array<{ index: number; sfxCues: ShotSfxCue[] }>;
      summary?: string;
    }>(response);
    if (!parsed.data) throw new Error('Audio & Foley Agent returned empty output.');
    return parsed.data;
  });

  const nextPlan = applyAudioCuesToPlan(plan, {
    musicMood: data.musicMood,
    perShotCues: data.perShotCues,
  });

  let nextAudio = {
    ...project.audio,
    voiceStyle: data.voiceStyle?.trim() || project.audio.voiceStyle,
    musicMood: nextPlan.musicMood,
  };
  let nextTiming = project.timing;

  const updatedDraft: Project = {
    ...project,
    audio: nextAudio,
    shotPlan: nextPlan,
  };

  if (project.audio.hasMixedAudio || project.audio.hasVoiceAudio) {
    const remixed = await buildProjectAudio(updatedDraft);
    nextAudio = {
      ...nextAudio,
      hasVoiceAudio: remixed.hasVoice,
      hasMixedAudio: true,
      voiceDurationSec: Number(remixed.durationSec.toFixed(2)),
      mixReport: remixed.mixReport,
    };
    if (remixed.timing) nextTiming = remixed.timing;
  }

  const cueTotal = nextPlan.shots.reduce((sum, s) => sum + (s.sfxCues?.length || 0), 0);
  const now = new Date().toISOString();
  return {
    ...updatedDraft,
    audio: nextAudio,
    timing: nextTiming,
    agents: mergeAgentAssignmentUpdate(project.agents, 'audio', {
      focusNote,
      status: 'ready',
      lastSummary: data.summary?.trim() || `Score ${nextPlan.musicMood} · ${cueTotal} SFX cues placed across ${nextPlan.shots.length} shots.`,
      updatedAt: now,
    }),
  };
}

/**
 * Runs a single dedicated specialist agent on its own area without disturbing other specialists.
 */
export async function runAgentSpecialist(
  project: Project,
  role: AgentRoleId,
  focusNoteOverride?: string
): Promise<Project> {
  const normalized = normalizeAgentAssignments(project.agents);
  const focusNote = (focusNoteOverride?.trim() || normalized[role].focusNote).trim();
  const workingProject: Project = {
    ...project,
    agents: mergeAgentAssignmentUpdate(normalized, role, {
      focusNote,
      status: 'working',
    }),
  };

  switch (role) {
    case 'texture':
      return runTextureSpecialist(workingProject, focusNote);
    case 'environment':
      return runEnvironmentSpecialist(workingProject, focusNote);
    case 'character':
      return runCharacterSpecialist(workingProject, focusNote);
    case 'cinematography':
      return runCinematographySpecialist(workingProject, focusNote);
    case 'script':
      return runScriptSpecialist(workingProject, focusNote);
    case 'audio':
      return runAudioSpecialist(workingProject, focusNote);
  }
}
