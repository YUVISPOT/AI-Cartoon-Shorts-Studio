import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildStableAssetId,
  globalAssetLibrary,
  type VisualAssetDef,
} from '../src/engine/assetLibrary';
import { getAiClient } from './gemini';

const ASSETS_DIR = path.resolve(process.cwd(), 'data', 'assets');
const MANIFEST_PATH = path.join(ASSETS_DIR, 'manifest.json');

export interface GenerateSpriteRequest {
  /** Optional stable identity key; useful when two assets share the same display name. */
  key?: string;
  /** Preserve an existing asset ID when regenerating a previously keyed asset. */
  assetId?: string;
  name: string;
  category: VisualAssetDef['category'];
  description: string;
  tags?: string[];
  aspectRatio?: '1:1' | '3:4' | '4:3' | '9:16' | '16:9';
  forceRegenerate?: boolean;
}

export interface SpriteGenResult {
  asset: VisualAssetDef;
  reused: boolean;
}

async function ensureAssetStorage(): Promise<void> {
  await fs.mkdir(ASSETS_DIR, { recursive: true });
}

async function readManifest(): Promise<Record<string, VisualAssetDef>> {
  try {
    if (!fsSync.existsSync(MANIFEST_PATH)) return {};
    const raw = await fs.readFile(MANIFEST_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, VisualAssetDef>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(manifest: Record<string, VisualAssetDef>): Promise<void> {
  await ensureAssetStorage();
  await fs.writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
}

export async function initAssetLibraryCache(): Promise<VisualAssetDef[]> {
  await ensureAssetStorage();
  const manifest = await readManifest();
  for (const def of Object.values(manifest)) {
    globalAssetLibrary.registerAsset(def);
  }
  return globalAssetLibrary.listAll();
}

export function getAssetFilePath(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(ASSETS_DIR, `${safe}.png`);
}

export async function listCachedAssets(): Promise<VisualAssetDef[]> {
  await initAssetLibraryCache();
  return globalAssetLibrary.listAll();
}

export async function generateOrReuseSpriteAsset(req: GenerateSpriteRequest): Promise<SpriteGenResult> {
  await initAssetLibraryCache();
  const id = req.assetId || buildStableAssetId(req.category, req.key || req.name);

  if (!req.forceRegenerate) {
    const existing =
      globalAssetLibrary.getAsset(id) ||
      (!req.key && !req.assetId ? globalAssetLibrary.findMatchingAsset(req.name, req.category) : undefined);
    if (existing && existing.source === 'ai_image' && existing.localPath && fsSync.existsSync(existing.localPath)) {
      return { asset: existing, reused: true };
    }
  }

  const ai = getAiClient();
  const model = process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-3.1-flash-lite-image';
  const prompt = req.category === 'character'
    ? [
        `Create the canonical full-body character model sprite for ${req.name}.`,
        `Character identity and design brief: ${req.description}.`,
        'Keep this one exact character recognisable and visually specific; do not substitute a generic person, redesign their identity, change their age, or modernise historically appropriate clothing.',
        'Match the existing AI Cartoon Shorts Studio art direction: 2D hand-drawn cartoon storybook character, appealing stylised proportions, expressive readable face, clean bold dark ink outlines, vibrant flat colours, restrained cel-shading, slightly dimensional painted finish.',
        'Show one complete character only, head to toe, centered, standing in a relaxed neutral reference pose, arms slightly separated from the torso, both hands and both feet visible, facing mostly toward camera in a mild three-quarter view.',
        'Use a pure solid white background (#FFFFFF) for reliable background removal. No scenery, no floor line, no shadow, no text, no labels, no watermark, no extra people, no collage, no border.',
      ].join(' ')
    : [
        `2D hand-drawn cartoon storybook illustration asset of: ${req.name}.`,
        `Category: ${req.category}. Details: ${req.description}.`,
        'Clean bold ink outlines, vibrant flat cel-shading, isolated single subject centered on a pure solid white background (#FFFFFF) with no text, no labels, no watermark, and no scenery clutter.',
      ].join(' ');

  const response = await ai.models.generateContent({
    model,
    contents: {
      parts: [{ text: prompt }],
    },
    config: {
      imageConfig: {
        aspectRatio: req.aspectRatio || (req.category === 'character' ? '9:16' : '1:1'),
      },
    },
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find((p) => p.inlineData?.data);
  if (!imagePart?.inlineData?.data) {
    throw new Error(`Image generation model (${model}) returned no image data for "${req.name}".`);
  }

  const buf = Buffer.from(imagePart.inlineData.data, 'base64');
  const filePath = getAssetFilePath(id);
  await ensureAssetStorage();
  await fs.writeFile(filePath, buf);

  const asset: VisualAssetDef = globalAssetLibrary.registerAsset({
    id,
    name: req.name,
    category: req.category,
    description: req.description,
    source: 'ai_image',
    localPath: filePath,
    imageUrl: `/api/assets/${encodeURIComponent(id)}/file`,
    tags: Array.from(new Set([req.name.toLowerCase(), req.category, ...(req.tags || [])])),
    prompt,
    status: 'ready',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const manifest = await readManifest();
  manifest[id] = asset;
  await writeManifest(manifest);

  return { asset, reused: false };
}

export async function regenerateSpriteAsset(id: string): Promise<SpriteGenResult> {
  await initAssetLibraryCache();
  const existing = globalAssetLibrary.getAsset(id);
  if (!existing) {
    throw new Error(`Asset "${id}" not found in asset library.`);
  }
  return generateOrReuseSpriteAsset({
    assetId: existing.id,
    name: existing.name,
    category: existing.category,
    description: existing.description,
    tags: existing.tags,
    forceRegenerate: true,
  });
}
