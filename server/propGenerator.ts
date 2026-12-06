import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import {
  buildDeclarativeEiffelTowerJson,
  MAX_GENERATED_PROP_PRIMITIVES,
  validateGeneratedPropJson,
} from '../src/engine/generatedPropSchema';
import { harmonizeProceduralModel, styleSignatureFromLock, synthesizeProceduralModel } from '../src/engine/procedural3d';
import { placeObjectCollisionFree } from '../src/engine/worldModules';
import type {
  ArtDirectionLock,
  ProceduralModelSpec,
  Project,
  PropSpec,
  SceneObjectKind,
  SceneObjectPlacement,
} from '../src/shared/types';
import { getAssetsRoot } from './desktopConfig';
import { getAiClient, parseJsonFromGeminiResponse, sanitizeApiKey } from './gemini';

export interface PropGeneratorAiClient {
  models: {
    generateContent: (params: GenerateContentParameters) => Promise<GenerateContentResponse>;
  };
}

export interface GeneratePropRequest {
  name: string;
  description?: string;
  eraNotes?: string;
  category?: ProceduralModelSpec['category'];
  instruction?: string;
  artLock?: ArtDirectionLock | null;
  forceRegenerate?: boolean;
  variantSeed?: number;
  cacheDir?: string;
  aiClient?: PropGeneratorAiClient;
  project?: Project;
  budgetLimit?: number;
}

export interface GeneratePropResult {
  assetId: string;
  propSpec: PropSpec;
  modelSpec: ProceduralModelSpec;
  promptHash: string;
  cached: boolean;
  fallbackUsed: boolean;
  budgetExceeded: boolean;
  modelUsed: string;
  budgetUsed: number;
  budgetLimit: number;
  reason?: string;
}

interface DiskPropCacheEntry {
  version: number;
  promptHash: string;
  assetId: string;
  name: string;
  prompt: string;
  modelUsed: string;
  fallbackUsed: boolean;
  createdAt: string;
  accepted?: boolean;
  modelSpec: ProceduralModelSpec;
}

const DEFAULT_PROP_PROJECT_BUDGET = 20;

export function getPropModelId(): string {
  return (
    process.env.GEMINI_PROP_MODEL?.trim() ||
    process.env.GEMINI_TEXT_MODEL?.trim() ||
    'gemini-4-hydrogen'
  );
}

export function getProjectPropBudgetLimit(project?: Project, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.floor(override);
  }
  const projectLimit = project?.geminiBudgets?.propGenLimit;
  if (typeof projectLimit === 'number' && Number.isFinite(projectLimit) && projectLimit >= 0) {
    return Math.floor(projectLimit);
  }
  const envLimit = Number(process.env.GEMINI_PROP_PROJECT_BUDGET);
  if (Number.isFinite(envLimit) && envLimit >= 0) {
    return Math.floor(envLimit);
  }
  return DEFAULT_PROP_PROJECT_BUDGET;
}

export function getPropsCacheDir(overrideDir?: string): string {
  return overrideDir?.trim() || path.join(getAssetsRoot(), 'props');
}

function slugifyName(name: string): string {
  return (
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 42) || 'prop'
  );
}

export function computePropPromptHash(params: {
  name: string;
  description?: string;
  eraNotes?: string;
  category?: string;
  styleSignature?: string;
  instruction?: string;
}): string {
  const payload = JSON.stringify({
    name: params.name.trim().toLowerCase(),
    description: (params.description || '').trim().toLowerCase(),
    eraNotes: (params.eraNotes || '').trim().toLowerCase(),
    category: (params.category || 'prop').trim().toLowerCase(),
    styleSignature: params.styleSignature || 'default',
    instruction: (params.instruction || '').trim().toLowerCase(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

export function buildDeclarativePropPrompt(params: {
  name: string;
  description?: string;
  eraNotes?: string;
  category?: string;
  instruction?: string;
  artLock?: ArtDirectionLock | null;
  variantSeed?: number;
}): string {
  const paletteHint = params.artLock?.paletteHex?.length
    ? `Palette colors to harmonize with: ${params.artLock.paletteHex.slice(0, 5).join(', ')}.`
    : '';
  const variationHint =
    params.variantSeed && params.variantSeed > 0
      ? `Variation seed #${params.variantSeed}: create a distinct silhouette proportions/detail arrangement.`
      : '';
  return [
    `Design a declarative 3D prop/landmark model in JSON for: "${params.name}".`,
    params.description ? `Description: ${params.description}.` : '',
    params.eraNotes ? `Era & setting notes: ${params.eraNotes}.` : '',
    params.category ? `Category: ${params.category}.` : '',
    params.instruction ? `User direction: ${params.instruction}.` : '',
    paletteHint,
    variationHint,
    `Rules: Return ONLY valid JSON matching the schema. Use 4 to ${MAX_GENERATED_PROP_PRIMITIVES} primitives using shapes: box, rounded_box, cylinder, cone, sphere, lathe (with latheProfile [radius, y] pairs), extrude (with extrudeShape [x, y] pairs), tube (with tubePoints [x, y, z] points), or torus.`,
    'Do not emit any code, JavaScript, formulas, or executable strings. Ground the prop cleanly near y >= 0 centered near X=0, Z=0 with bounds within [-20, 20]. Include inkOutline: true for stylized cartoon silhouette readability.',
  ]
    .filter(Boolean)
    .join('\n');
}

const DECLARATIVE_PROP_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    category: { type: Type.STRING, enum: ['prop', 'furniture', 'vehicle', 'structure', 'foliage'] },
    description: { type: Type.STRING },
    inkOutline: { type: Type.BOOLEAN },
    interaction: { type: Type.STRING, enum: ['none', 'seat', 'cart', 'door', 'pickup', 'focal'] },
    parts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          role: { type: Type.STRING, enum: ['primary', 'secondary', 'accent'] },
          shape: {
            type: Type.STRING,
            enum: ['box', 'rounded_box', 'cylinder', 'cone', 'sphere', 'lathe', 'extrude', 'tube', 'torus'],
          },
          position: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          rotation: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          scale: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          dims: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          colorHex: { type: Type.STRING },
          materialClass: {
            type: Type.STRING,
            enum: ['wood', 'stone', 'soil', 'foliage', 'fabric', 'iron', 'copper', 'plaster'],
          },
          roughness: { type: Type.NUMBER },
          metalness: { type: Type.NUMBER },
          inkOutline: { type: Type.BOOLEAN },
          latheProfile: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } } },
          extrudeShape: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } } },
          tubePoints: { type: Type.ARRAY, items: { type: Type.ARRAY, items: { type: Type.NUMBER } } },
        },
        required: ['id', 'role', 'shape', 'position', 'colorHex', 'materialClass'],
      },
    },
  },
  required: ['name', 'category', 'description', 'parts'],
};

function buildProceduralFallbackSpec(params: {
  assetId: string;
  name: string;
  description?: string;
  eraNotes?: string;
  artLock?: ArtDirectionLock | null;
  promptHash: string;
  variantSeed?: number;
}): ProceduralModelSpec {
  const isEiffel = /\beiffel\b/i.test(`${params.name} ${params.description || ''}`);
  if (isEiffel) {
    const validated = validateGeneratedPropJson(buildDeclarativeEiffelTowerJson(), {
      idHint: params.assetId,
      nameHint: params.name,
      eraNotesHint: params.eraNotes,
    });
    if (validated.ok && validated.spec) {
      const harmonized = params.artLock ? harmonizeProceduralModel(validated.spec, params.artLock) : validated.spec;
      return {
        ...harmonized,
        id: params.assetId,
        inkOutline: true,
        promptHash: params.promptHash,
        sourceModel: 'procedural-fallback',
        fallbackUsed: true,
        generatedAt: new Date().toISOString(),
        variantSeed: params.variantSeed,
      };
    }
  }

  const synth = synthesizeProceduralModel({
    id: params.assetId,
    name: params.name,
    description: params.description || params.name,
    eraNotes: params.eraNotes,
    artLock: params.artLock,
  });
  return {
    ...synth,
    id: params.assetId,
    inkOutline: true,
    promptHash: params.promptHash,
    sourceModel: 'procedural-fallback',
    fallbackUsed: true,
    generatedAt: new Date().toISOString(),
    variantSeed: params.variantSeed,
    parts: synth.parts.map((p) => ({ ...p, inkOutline: true })),
  };
}

async function readDiskCache(cacheFile: string): Promise<DiskPropCacheEntry | null> {
  try {
    if (!fsSync.existsSync(cacheFile)) return null;
    const raw = await fs.readFile(cacheFile, 'utf8');
    const entry = JSON.parse(raw) as DiskPropCacheEntry;
    if (!entry || typeof entry !== 'object' || !entry.modelSpec) return null;
    const check = validateGeneratedPropJson(entry.modelSpec, {
      idHint: entry.assetId,
      nameHint: entry.name,
    });
    if (!check.ok || !check.spec) return null;
    return {
      ...entry,
      modelSpec: {
        ...entry.modelSpec,
        ...check.spec,
        id: entry.assetId,
        promptHash: entry.promptHash,
        sourceModel: entry.modelUsed,
        fallbackUsed: entry.fallbackUsed,
        accepted: entry.accepted,
        generatedAt: entry.createdAt,
      },
    };
  } catch {
    return null;
  }
}

async function writeDiskCache(cacheDir: string, cacheFile: string, entry: DiskPropCacheEntry): Promise<void> {
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(cacheFile, JSON.stringify(entry, null, 2), 'utf8');
}

function buildPropSpecFromModel(params: {
  assetId: string;
  modelSpec: ProceduralModelSpec;
  eraNotes?: string;
  promptHash: string;
  fallbackUsed: boolean;
  modelUsed: string;
  accepted?: boolean;
}): PropSpec {
  return {
    id: params.assetId,
    name: params.modelSpec.name,
    representation: '3d_object',
    objectKind: 'generated_prop',
    eraNotes: params.eraNotes || params.modelSpec.eraNotes || 'Generated 3D Prop',
    visualDescription: params.modelSpec.description,
    assetId: params.assetId,
    modelSpec: params.modelSpec,
    accepted: params.accepted ?? params.modelSpec.accepted ?? false,
    promptHash: params.promptHash,
    fallbackUsed: params.fallbackUsed,
    sourceModel: params.modelUsed,
    generatedAt: params.modelSpec.generatedAt || new Date().toISOString(),
  };
}

export async function generateDeclarativeProp(req: GeneratePropRequest): Promise<GeneratePropResult> {
  const cleanName = String(req.name || '').trim() || 'Custom 3D Prop';
  const styleSig = styleSignatureFromLock(req.artLock);
  const promptHash = computePropPromptHash({
    name: cleanName,
    description: req.description,
    eraNotes: req.eraNotes,
    category: req.category,
    styleSignature: styleSig,
    instruction: req.instruction,
  });
  const assetId = `genprop_${slugifyName(cleanName)}_${promptHash.slice(0, 8)}`;
  const cacheDir = getPropsCacheDir(req.cacheDir);
  const cacheFile = path.join(cacheDir, `${promptHash}.json`);

  const hasApiKey = Boolean(sanitizeApiKey(process.env.GEMINI_API_KEY));
  const hasCallableClient = Boolean(req.aiClient || hasApiKey);
  const modelId = getPropModelId();
  const budgetLimit = getProjectPropBudgetLimit(req.project, req.budgetLimit);
  const currentUsed = Math.max(0, req.project?.geminiBudgets?.propGenCalls ?? 0);

  if (!req.forceRegenerate) {
    const cachedEntry = await readDiskCache(cacheFile);
    if (cachedEntry && (!cachedEntry.fallbackUsed || !hasCallableClient)) {
      globalAssetLibrary.registerGeneratedPropAsset({
        id: cachedEntry.assetId,
        name: cachedEntry.modelSpec.name,
        category: cachedEntry.modelSpec.category,
        description: cachedEntry.modelSpec.description,
        promptHash: cachedEntry.promptHash,
        localPath: cacheFile,
      });
      const propSpec = buildPropSpecFromModel({
        assetId: cachedEntry.assetId,
        modelSpec: cachedEntry.modelSpec,
        eraNotes: req.eraNotes,
        promptHash: cachedEntry.promptHash,
        fallbackUsed: cachedEntry.fallbackUsed,
        modelUsed: cachedEntry.modelUsed,
        accepted: cachedEntry.accepted,
      });
      return {
        assetId: cachedEntry.assetId,
        propSpec,
        modelSpec: cachedEntry.modelSpec,
        promptHash,
        cached: true,
        fallbackUsed: cachedEntry.fallbackUsed,
        budgetExceeded: false,
        modelUsed: cachedEntry.modelUsed,
        budgetUsed: currentUsed,
        budgetLimit,
      };
    }
  }

  // Enforce per-project Gemini call budget before invoking the model
  if (currentUsed >= budgetLimit) {
    const fallbackSpec = buildProceduralFallbackSpec({
      assetId,
      name: cleanName,
      description: req.description,
      eraNotes: req.eraNotes,
      artLock: req.artLock,
      promptHash,
      variantSeed: req.variantSeed,
    });
    const entry: DiskPropCacheEntry = {
      version: 1,
      promptHash,
      assetId,
      name: cleanName,
      prompt: buildDeclarativePropPrompt(req),
      modelUsed: 'procedural-fallback',
      fallbackUsed: true,
      createdAt: fallbackSpec.generatedAt || new Date().toISOString(),
      modelSpec: fallbackSpec,
    };
    await writeDiskCache(cacheDir, cacheFile, entry);
    globalAssetLibrary.registerGeneratedPropAsset({
      id: assetId,
      name: fallbackSpec.name,
      category: fallbackSpec.category,
      description: fallbackSpec.description,
      promptHash,
      localPath: cacheFile,
    });
    return {
      assetId,
      propSpec: buildPropSpecFromModel({
        assetId,
        modelSpec: fallbackSpec,
        eraNotes: req.eraNotes,
        promptHash,
        fallbackUsed: true,
        modelUsed: 'procedural-fallback',
      }),
      modelSpec: fallbackSpec,
      promptHash,
      cached: false,
      fallbackUsed: true,
      budgetExceeded: true,
      modelUsed: 'procedural-fallback',
      budgetUsed: currentUsed,
      budgetLimit,
      reason: `Per-project prop generation call budget exhausted (${currentUsed}/${budgetLimit}).`,
    };
  }

  const prompt = buildDeclarativePropPrompt(req);

  if (!hasCallableClient) {
    const fallbackSpec = buildProceduralFallbackSpec({
      assetId,
      name: cleanName,
      description: req.description,
      eraNotes: req.eraNotes,
      artLock: req.artLock,
      promptHash,
      variantSeed: req.variantSeed,
    });
    const entry: DiskPropCacheEntry = {
      version: 1,
      promptHash,
      assetId,
      name: cleanName,
      prompt,
      modelUsed: 'procedural-fallback',
      fallbackUsed: true,
      createdAt: fallbackSpec.generatedAt || new Date().toISOString(),
      modelSpec: fallbackSpec,
    };
    await writeDiskCache(cacheDir, cacheFile, entry);
    globalAssetLibrary.registerGeneratedPropAsset({
      id: assetId,
      name: fallbackSpec.name,
      category: fallbackSpec.category,
      description: fallbackSpec.description,
      promptHash,
      localPath: cacheFile,
    });
    return {
      assetId,
      propSpec: buildPropSpecFromModel({
        assetId,
        modelSpec: fallbackSpec,
        eraNotes: req.eraNotes,
        promptHash,
        fallbackUsed: true,
        modelUsed: 'procedural-fallback',
      }),
      modelSpec: fallbackSpec,
      promptHash,
      cached: false,
      fallbackUsed: true,
      budgetExceeded: false,
      modelUsed: 'procedural-fallback',
      budgetUsed: currentUsed,
      budgetLimit,
      reason: 'GEMINI_API_KEY not configured; using declarative procedural fallback.',
    };
  }

  const budgetUsedAfter = currentUsed + 1;

  try {
    const client: PropGeneratorAiClient = req.aiClient || getAiClient();
    const response = await client.models.generateContent({
      model: modelId,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: DECLARATIVE_PROP_SCHEMA,
      },
    });
    const parsed = parseJsonFromGeminiResponse<Record<string, unknown>>(response);
    if (!parsed.data) {
      throw new Error(`Model ${modelId} returned empty or unparseable JSON for prop "${cleanName}".`);
    }

    const validated = validateGeneratedPropJson(parsed.data, {
      idHint: assetId,
      nameHint: cleanName,
      eraNotesHint: req.eraNotes,
    });
    if (!validated.ok || !validated.spec) {
      throw new Error(`Prop JSON validation failed: ${validated.errors.join('; ')}`);
    }

    const harmonized = req.artLock
      ? harmonizeProceduralModel(validated.spec, req.artLock)
      : validated.spec;
    const nowIso = new Date().toISOString();
    const finalSpec: ProceduralModelSpec = {
      ...harmonized,
      id: assetId,
      promptHash,
      sourceModel: modelId,
      fallbackUsed: false,
      accepted: false,
      generatedAt: nowIso,
      variantSeed: req.variantSeed,
    };

    const entry: DiskPropCacheEntry = {
      version: 1,
      promptHash,
      assetId,
      name: finalSpec.name,
      prompt,
      modelUsed: modelId,
      fallbackUsed: false,
      createdAt: nowIso,
      accepted: false,
      modelSpec: finalSpec,
    };
    await writeDiskCache(cacheDir, cacheFile, entry);
    globalAssetLibrary.registerGeneratedPropAsset({
      id: assetId,
      name: finalSpec.name,
      category: finalSpec.category,
      description: finalSpec.description,
      promptHash,
      localPath: cacheFile,
    });

    return {
      assetId,
      propSpec: buildPropSpecFromModel({
        assetId,
        modelSpec: finalSpec,
        eraNotes: req.eraNotes,
        promptHash,
        fallbackUsed: false,
        modelUsed: modelId,
        accepted: false,
      }),
      modelSpec: finalSpec,
      promptHash,
      cached: false,
      fallbackUsed: false,
      budgetExceeded: false,
      modelUsed: modelId,
      budgetUsed: budgetUsedAfter,
      budgetLimit,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const fallbackSpec = buildProceduralFallbackSpec({
      assetId,
      name: cleanName,
      description: req.description,
      eraNotes: req.eraNotes,
      artLock: req.artLock,
      promptHash,
      variantSeed: req.variantSeed,
    });
    const entry: DiskPropCacheEntry = {
      version: 1,
      promptHash,
      assetId,
      name: cleanName,
      prompt,
      modelUsed: 'procedural-fallback',
      fallbackUsed: true,
      createdAt: fallbackSpec.generatedAt || new Date().toISOString(),
      modelSpec: fallbackSpec,
    };
    await writeDiskCache(cacheDir, cacheFile, entry);
    globalAssetLibrary.registerGeneratedPropAsset({
      id: assetId,
      name: fallbackSpec.name,
      category: fallbackSpec.category,
      description: fallbackSpec.description,
      promptHash,
      localPath: cacheFile,
    });

    return {
      assetId,
      propSpec: buildPropSpecFromModel({
        assetId,
        modelSpec: fallbackSpec,
        eraNotes: req.eraNotes,
        promptHash,
        fallbackUsed: true,
        modelUsed: 'procedural-fallback',
      }),
      modelSpec: fallbackSpec,
      promptHash,
      cached: false,
      fallbackUsed: true,
      budgetExceeded: false,
      modelUsed: 'procedural-fallback',
      budgetUsed: budgetUsedAfter,
      budgetLimit,
      reason,
    };
  }
}

export function applyGeneratedPropToProject(
  project: Project,
  result: GeneratePropResult,
  opts?: {
    existingPropId?: string;
    attachToShotIndex?: number;
    instruction?: string;
  }
): Project {
  const existingProps = [...(project.propSpecs || [])];
  const targetId = opts?.existingPropId || result.propSpec.id;
  const matchIdx = existingProps.findIndex(
    (p) =>
      p.id === targetId ||
      p.assetId === result.assetId ||
      p.modelSpec?.id === result.modelSpec.id ||
      p.name.toLowerCase() === result.propSpec.name.toLowerCase()
  );

  const nextPropSpec: PropSpec = {
    ...(matchIdx >= 0 ? existingProps[matchIdx] : {}),
    ...result.propSpec,
    id: matchIdx >= 0 ? existingProps[matchIdx].id : result.propSpec.id,
    objectKind: 'generated_prop',
    assetId: result.assetId,
    modelSpec: result.modelSpec,
  };
  if (opts?.instruction?.trim()) {
    nextPropSpec.visualDescription = opts.instruction.trim();
  }
  if (matchIdx >= 0) {
    existingProps[matchIdx] = nextPropSpec;
  } else {
    existingProps.push(nextPropSpec);
  }

  let nextShotPlan = project.shotPlan;
  if (nextShotPlan) {
    const modelMap = new Map<string, ProceduralModelSpec>(
      (nextShotPlan.proceduralModels || []).map((m) => [m.id, m])
    );
    modelMap.set(result.modelSpec.id, result.modelSpec);

    const nameLower = nextPropSpec.name.toLowerCase();
    const shots = nextShotPlan.shots.map((shot, sIdx) => {
      let updatedObjects = (shot.sceneObjects || []).map((o) => {
        const matches =
          o.assetId === result.assetId ||
          o.modelId === result.modelSpec.id ||
          o.modelSpec?.id === targetId ||
          o.modelId === targetId ||
          (o.label && o.label.toLowerCase() === nameLower);
        if (!matches) return o;
        return {
          ...o,
          kind: 'generated_prop' as SceneObjectKind,
          assetId: result.assetId,
          modelId: result.modelSpec.id,
          modelSpec: result.modelSpec,
          label: nextPropSpec.name,
        };
      });

      if (opts?.attachToShotIndex === sIdx) {
        const alreadyInShot = updatedObjects.some(
          (o) =>
            o.assetId === result.assetId ||
            o.modelId === result.modelSpec.id ||
            (o.label && o.label.toLowerCase() === nameLower)
        );
        if (!alreadyInShot) {
          const anchor = shot.actors[0];
          const rawCandidate: SceneObjectPlacement = {
            id: `${result.assetId}_s${shot.index}`,
            kind: 'generated_prop',
            label: nextPropSpec.name,
            assetId: result.assetId,
            modelId: result.modelSpec.id,
            modelSpec: result.modelSpec,
            x: (anchor?.x ?? shot.camStartLook[0]) + 1.8,
            z: (anchor?.z ?? shot.camStartLook[2]) - 1.2,
            scale: 1,
          };
          const actorBlockers = shot.actors.map((a, aIdx) => ({
            id: `__actor_blocker_${aIdx}`,
            kind: 'crate' as SceneObjectKind,
            x: a.x,
            z: a.z,
          }));
          const placed = placeObjectCollisionFree(
            rawCandidate,
            [...updatedObjects, ...actorBlockers],
            shot.environment,
            shot.terrainProgress ?? 0
          );
          updatedObjects = [...updatedObjects, placed];
        }
      }

      return {
        ...shot,
        sceneObjects: updatedObjects,
      };
    });

    const updatedPlan = {
      ...nextShotPlan,
      shots,
      proceduralModels: Array.from(modelMap.values()),
    };
    nextShotPlan = {
      ...updatedPlan,
      visualAssets: globalAssetLibrary.collectAssetsForPlan(updatedPlan),
    };
  }

  // Strictly preserve narration, script, audio, and phrase timing untouched
  return {
    ...project,
    propSpecs: existingProps,
    shotPlan: nextShotPlan,
    geminiBudgets: {
      propGenCalls: result.budgetUsed,
      propGenLimit: result.budgetLimit,
    },
    updatedAt: new Date().toISOString(),
  };
}

export async function acceptGeneratedPropInProject(
  project: Project,
  propId: string,
  cacheDirOverride?: string
): Promise<Project> {
  const existingProps = [...(project.propSpecs || [])];
  const idx = existingProps.findIndex(
    (p) => p.id === propId || p.assetId === propId || p.modelSpec?.id === propId
  );

  let matchedModelId = propId;
  let promptHash: string | undefined;

  if (idx >= 0) {
    const p = existingProps[idx];
    matchedModelId = p.modelSpec?.id || p.assetId || p.id;
    promptHash = p.promptHash || p.modelSpec?.promptHash;
    existingProps[idx] = {
      ...p,
      accepted: true,
      locked: true,
      modelSpec: p.modelSpec ? { ...p.modelSpec, accepted: true } : undefined,
    };
  }

  let nextShotPlan = project.shotPlan;
  if (nextShotPlan) {
    const nextModels = (nextShotPlan.proceduralModels || []).map((m) => {
      if (m.id === propId || m.id === matchedModelId) {
        promptHash = promptHash || m.promptHash;
        return { ...m, accepted: true };
      }
      return m;
    });
    const nextShots = nextShotPlan.shots.map((s) => ({
      ...s,
      sceneObjects: (s.sceneObjects || []).map((o) => {
        if (o.modelId === propId || o.assetId === propId || o.modelSpec?.id === matchedModelId) {
          return {
            ...o,
            modelSpec: o.modelSpec ? { ...o.modelSpec, accepted: true } : undefined,
          };
        }
        return o;
      }),
    }));
    nextShotPlan = {
      ...nextShotPlan,
      proceduralModels: nextModels,
      shots: nextShots,
    };
  }

  if (promptHash) {
    const cacheDir = getPropsCacheDir(cacheDirOverride);
    const cacheFile = path.join(cacheDir, `${promptHash}.json`);
    const cached = await readDiskCache(cacheFile);
    if (cached) {
      await writeDiskCache(cacheDir, cacheFile, {
        ...cached,
        accepted: true,
        modelSpec: { ...cached.modelSpec, accepted: true },
      });
    }
  }

  return {
    ...project,
    propSpecs: existingProps,
    shotPlan: nextShotPlan,
    updatedAt: new Date().toISOString(),
  };
}
