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
  type BuiltinPreferredKind,
  MAX_GENERATED_PROP_PRIMITIVES,
  normalizeGeneratedPropDimensions,
  resolveBuiltinSceneObjectKind,
  validateGeneratedPropJson,
} from '../src/engine/generatedPropSchema';
import { harmonizeProceduralModel, styleSignatureFromLock, synthesizeProceduralModel } from '../src/engine/procedural3d';
import { placePropInShotSafely } from '../src/engine/sceneValidation';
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
  modelSpec?: ProceduralModelSpec;
  builtinKind?: BuiltinPreferredKind;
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

  const lighthouseExample = JSON.stringify({
    name: 'Coastal Lighthouse',
    category: 'structure',
    description: 'Tapered stone lighthouse tower with red gallery deck, glass lantern room, glowing beacon, and copper cupola.',
    inkOutline: true,
    interaction: 'focal',
    parts: [
      { id: 'plinth', role: 'primary', shape: 'cylinder', position: [0, 0.7, 0], dims: [2.6, 1.4, 3.0], colorHex: '#7c7f85', materialClass: 'stone' },
      { id: 'tower_shaft', role: 'primary', shape: 'cylinder', position: [0, 7.2, 0], dims: [1.45, 11.6, 2.2], colorHex: '#f1f5f9', materialClass: 'plaster' },
      { id: 'doorway', role: 'secondary', shape: 'rounded_box', position: [0, 1.05, 2.45], dims: [1.0, 2.1, 0.6], colorHex: '#5c3a21', materialClass: 'wood' },
      { id: 'gallery_deck', role: 'secondary', shape: 'cylinder', position: [0, 13.22, 0], dims: [1.95, 0.44, 1.85], colorHex: '#b91c1c', materialClass: 'iron' },
      { id: 'gallery_rail', role: 'accent', shape: 'torus', position: [0, 13.85, 0], rotation: [1.5708, 0, 0], dims: [1.85, 0.08, 16], colorHex: '#1f2937', materialClass: 'iron' },
      { id: 'lantern_glass', role: 'secondary', shape: 'cylinder', position: [0, 14.24, 0], dims: [1.15, 1.6, 1.15], colorHex: '#bae6fd', materialClass: 'plaster' },
      { id: 'beacon', role: 'accent', shape: 'sphere', position: [0, 14.24, 0], dims: [0.62, 0.62, 0.62], colorHex: '#fde047', materialClass: 'copper' },
      { id: 'cupola_roof', role: 'secondary', shape: 'cone', position: [0, 15.94, 0], dims: [1.45, 1.8, 1.45], colorHex: '#b91c1c', materialClass: 'copper' },
    ],
  });

  const marketStallExample = JSON.stringify({
    name: 'Canvas Market Stall',
    category: 'structure',
    description: 'Wooden street market stall with counter, corner posts, sloped canvas awning, and produce crates.',
    inkOutline: true,
    interaction: 'none',
    parts: [
      { id: 'counter_base', role: 'primary', shape: 'rounded_box', position: [0, 0.45, 0], dims: [2.6, 0.9, 1.1], colorHex: '#7c5032', materialClass: 'wood' },
      { id: 'counter_top', role: 'secondary', shape: 'box', position: [0, 0.95, 0], dims: [2.8, 0.1, 1.25], colorHex: '#9a6b48', materialClass: 'wood' },
      { id: 'post_fl', role: 'secondary', shape: 'cylinder', position: [-1.25, 1.15, 0.48], dims: [0.06, 2.3, 0.06], colorHex: '#5c3a21', materialClass: 'wood' },
      { id: 'post_fr', role: 'secondary', shape: 'cylinder', position: [1.25, 1.15, 0.48], dims: [0.06, 2.3, 0.06], colorHex: '#5c3a21', materialClass: 'wood' },
      { id: 'post_bl', role: 'secondary', shape: 'cylinder', position: [-1.25, 1.15, -0.48], dims: [0.06, 2.3, 0.06], colorHex: '#5c3a21', materialClass: 'wood' },
      { id: 'post_br', role: 'secondary', shape: 'cylinder', position: [1.25, 1.15, -0.48], dims: [0.06, 2.3, 0.06], colorHex: '#5c3a21', materialClass: 'wood' },
      { id: 'awning', role: 'primary', shape: 'box', position: [0, 2.28, 0.08], rotation: [0.22, 0, 0], dims: [2.95, 0.08, 1.6], colorHex: '#c2410c', materialClass: 'fabric' },
      { id: 'crate_left', role: 'accent', shape: 'rounded_box', position: [-0.65, 1.14, 0.1], dims: [0.55, 0.28, 0.45], colorHex: '#a16207', materialClass: 'wood' },
      { id: 'produce_apples', role: 'accent', shape: 'sphere', position: [-0.65, 1.31, 0.1], dims: [0.16, 0.16, 0.16], colorHex: '#dc2626', materialClass: 'foliage' },
    ],
  });

  return [
    `Design a declarative 3D prop/landmark model in JSON for: "${params.name}".`,
    params.description ? `Description: ${params.description}.` : '',
    params.eraNotes ? `Era & setting notes: ${params.eraNotes}.` : '',
    params.category ? `Category: ${params.category}.` : '',
    params.instruction ? `User direction: ${params.instruction}.` : '',
    paletteHint,
    variationHint,
    'Coordinate system and placement rules:',
    '- position: [x, y, z] is the centre of the primitive (for example, a box with height H resting on the ground has position[1] = H / 2).',
    '- y is up (+Y vertical axis).',
    '- rotation: [rx, ry, rz] is in radians.',
    '- The ground is y = 0. Ground the prop cleanly so its lowest point rests at y = 0 and it is centered near X = 0, Z = 0 within [-20, 20].',
    '- Include inkOutline: true for stylized cartoon silhouette readability.',
    'Shape dims specification (all dims arrays have 3 numbers):',
    '- box / rounded_box: [width, height, depth]',
    '- cylinder: [topRadius, height, bottomRadius]',
    '- cone: [radius, height, radius]',
    '- sphere: [radius, radius, radius]',
    '- torus: [radius, tubeRadius, segments] (segments is an integer count such as 16)',
    '- lathe: latheProfile of [radius, y] pairs; extrude: extrudeShape of [x, y] pairs with dims [depth, bevel, 1]; tube: tubePoints of [x, y, z] points with dims [radius, radialSegments, 0].',
    `Rules: Return ONLY valid JSON matching the schema. Use 4 to ${MAX_GENERATED_PROP_PRIMITIVES} primitives.`,
    'Do not emit any code, JavaScript, formulas, or executable strings.',
    'Worked example 1 (landmark lighthouse):',
    lighthouseExample,
    'Worked example 2 (market stall):',
    marketStallExample,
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
      const normalized = normalizeGeneratedPropDimensions(harmonized, {
        maxParts: harmonized.parts.length > 12 ? 60 : 12,
        minParts: 1,
      });
      return {
        ...normalized,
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
  const normalized = normalizeGeneratedPropDimensions(
    {
      ...synth,
      id: params.assetId,
      inkOutline: true,
      parts: synth.parts.map((p) => ({ ...p, inkOutline: true })),
    },
    { maxParts: synth.parts.length > 12 ? 60 : 12, minParts: 1 }
  );
  return {
    ...normalized,
    id: params.assetId,
    inkOutline: true,
    promptHash: params.promptHash,
    sourceModel: 'procedural-fallback',
    fallbackUsed: true,
    generatedAt: new Date().toISOString(),
    variantSeed: params.variantSeed,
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

  const budgetLimit = getProjectPropBudgetLimit(req.project, req.budgetLimit);
  const currentUsed = Math.max(0, req.project?.geminiBudgets?.propGenCalls ?? 0);

  // Item 2: Always prefer built-in scene object kinds (eiffel_tower, train, hotel_facade) before generating
  const builtinKind = resolveBuiltinSceneObjectKind(cleanName, req.description);
  if (builtinKind) {
    const builtinAssetId = `builtin_${builtinKind}`;
    const nowIso = new Date().toISOString();
    const builtinPropSpec: PropSpec = {
      id: builtinAssetId,
      name: cleanName,
      representation: '3d_object',
      objectKind: builtinKind,
      eraNotes: req.eraNotes || 'Built-in procedural 3D asset',
      visualDescription: req.description || cleanName,
      assetId: builtinAssetId,
      accepted: true,
      promptHash,
      fallbackUsed: false,
      sourceModel: 'builtin',
      generatedAt: nowIso,
    };
    return {
      assetId: builtinAssetId,
      propSpec: builtinPropSpec,
      builtinKind,
      promptHash,
      cached: false,
      fallbackUsed: false,
      budgetExceeded: false,
      modelUsed: 'builtin',
      budgetUsed: currentUsed,
      budgetLimit,
      reason: `Resolved to built-in 3D asset kind '${builtinKind}'.`,
    };
  }

  const assetId = `genprop_${slugifyName(cleanName)}_${promptHash.slice(0, 8)}`;
  const cacheDir = getPropsCacheDir(req.cacheDir);
  const cacheFile = path.join(cacheDir, `${promptHash}.json`);

  const hasApiKey = Boolean(sanitizeApiKey(process.env.GEMINI_API_KEY));
  const hasCallableClient = Boolean(req.aiClient || hasApiKey);
  const modelId = getPropModelId();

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

  let callsMade = 0;

  try {
    const client: PropGeneratorAiClient = req.aiClient || getAiClient();
    let validatedSpec: ProceduralModelSpec | null = null;
    let lastValidationErrors: string[] = [];

    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptPrompt =
        attempt === 0
          ? prompt
          : [
              prompt,
              '',
              'Your previous JSON attempt failed validation with these errors:',
              ...lastValidationErrors.map((e) => `- ${e}`),
              'Fix every validation error listed above and return ONLY valid JSON matching the schema.',
            ].join('\n');

      callsMade++;
      const response = await client.models.generateContent({
        model: modelId,
        contents: attemptPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: DECLARATIVE_PROP_SCHEMA,
        },
      });
      const parsed = parseJsonFromGeminiResponse<Record<string, unknown>>(response);
      if (!parsed.data) {
        lastValidationErrors = [
          `Model ${modelId} returned empty or unparseable JSON for prop "${cleanName}".`,
        ];
        continue;
      }

      const validated = validateGeneratedPropJson(parsed.data, {
        idHint: assetId,
        nameHint: cleanName,
        eraNotesHint: req.eraNotes,
      });
      if (!validated.ok || !validated.spec) {
        lastValidationErrors = validated.errors.length
          ? validated.errors
          : ['Unknown prop schema validation failure'];
        continue;
      }

      validatedSpec = validated.spec;
      break;
    }

    if (!validatedSpec) {
      throw new Error(`Prop JSON validation failed: ${lastValidationErrors.join('; ')}`);
    }

    const harmonized = req.artLock
      ? harmonizeProceduralModel(validatedSpec, req.artLock)
      : validatedSpec;
    const normalized = normalizeGeneratedPropDimensions(harmonized, {
      maxParts: harmonized.parts.length > 12 ? 60 : 12,
      minParts: 1,
    });
    const nowIso = new Date().toISOString();
    const finalSpec: ProceduralModelSpec = {
      ...normalized,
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
      budgetUsed: currentUsed + callsMade,
      budgetLimit,
    };
  } catch (err) {
    const budgetUsedAfter = currentUsed + Math.max(1, callsMade);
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
  const resolvedKind: SceneObjectKind = result.builtinKind || result.propSpec.objectKind || 'generated_prop';
  const normalizedModelSpec = result.modelSpec
    ? normalizeGeneratedPropDimensions(result.modelSpec, {
        maxParts: result.modelSpec.parts.length > 12 ? 60 : 12,
        minParts: 1,
      })
    : undefined;

  const targetId = opts?.existingPropId || result.propSpec.id;
  const matchIdx = existingProps.findIndex(
    (p) =>
      p.id === targetId ||
      p.assetId === result.assetId ||
      (normalizedModelSpec && p.modelSpec?.id === normalizedModelSpec.id) ||
      p.name.toLowerCase() === result.propSpec.name.toLowerCase()
  );

  const nextPropSpec: PropSpec = {
    ...(matchIdx >= 0 ? existingProps[matchIdx] : {}),
    ...result.propSpec,
    id: matchIdx >= 0 ? existingProps[matchIdx].id : result.propSpec.id,
    objectKind: resolvedKind,
    assetId: result.assetId,
    ...(normalizedModelSpec ? { modelSpec: normalizedModelSpec } : {}),
  };
  if (result.builtinKind) {
    delete nextPropSpec.modelSpec;
  }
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
    if (normalizedModelSpec && resolvedKind === 'generated_prop') {
      modelMap.set(normalizedModelSpec.id, normalizedModelSpec);
    }

    const nameLower = nextPropSpec.name.toLowerCase();
    const shots = nextShotPlan.shots.map((shot, sIdx) => {
      let updatedObjects = (shot.sceneObjects || []).map((o) => {
        const matches =
          o.assetId === result.assetId ||
          (normalizedModelSpec && o.modelId === normalizedModelSpec.id) ||
          o.modelSpec?.id === targetId ||
          o.modelId === targetId ||
          (result.builtinKind && o.kind === result.builtinKind) ||
          (o.label && o.label.toLowerCase() === nameLower);
        if (!matches) return o;
        if (result.builtinKind) {
          const { modelId: _mId, modelSpec: _mSpec, ...rest } = o;
          return {
            ...rest,
            kind: result.builtinKind as SceneObjectKind,
            assetId: result.assetId,
            label: nextPropSpec.name,
          };
        }
        return {
          ...o,
          kind: resolvedKind,
          assetId: result.assetId,
          modelId: normalizedModelSpec?.id,
          modelSpec: normalizedModelSpec,
          label: nextPropSpec.name,
        };
      });

      if (opts?.attachToShotIndex === sIdx) {
        const alreadyInShot = updatedObjects.some(
          (o) =>
            o.assetId === result.assetId ||
            (normalizedModelSpec && o.modelId === normalizedModelSpec.id) ||
            (result.builtinKind && o.kind === result.builtinKind) ||
            (o.label && o.label.toLowerCase() === nameLower)
        );
        if (!alreadyInShot) {
          const anchor = shot.actors[0];
          const rawCandidate: SceneObjectPlacement = result.builtinKind
            ? {
                id: `${result.assetId}_s${shot.index}`,
                kind: result.builtinKind,
                label: nextPropSpec.name,
                assetId: result.assetId,
                x: (anchor?.x ?? shot.camStartLook[0]) + 3.5,
                z: (anchor?.z ?? shot.camStartLook[2]) - 14,
                scale: 1,
              }
            : {
                id: `${result.assetId}_s${shot.index}`,
                kind: resolvedKind,
                label: nextPropSpec.name,
                assetId: result.assetId,
                modelId: normalizedModelSpec?.id,
                modelSpec: normalizedModelSpec,
                x: (anchor?.x ?? shot.camStartLook[0]) + 1.8,
                z: (anchor?.z ?? shot.camStartLook[2]) - 1.2,
                scale: 1,
              };
          const placed = placePropInShotSafely(
            rawCandidate,
            shot,
            updatedObjects,
            nextShotPlan!.biome,
            nextShotPlan!.characters || []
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
