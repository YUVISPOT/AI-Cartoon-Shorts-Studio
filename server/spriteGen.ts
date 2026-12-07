import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildStableAssetId,
  globalAssetLibrary,
  type VisualAssetDef,
} from '../src/engine/assetLibrary';
import { validateSpriteAssetBuffer } from '../src/engine/spriteValidation';
import type { ArtDirectionLock } from '../src/shared/types';
import { getAssetsRoot } from './desktopConfig';
import { getAiClient, isRateLimitError, isZeroQuotaError, withGeminiRetry } from './gemini';

const getManifestPath = () => path.join(getAssetsRoot(), 'manifest.json');
const ZERO_QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

let quotaCooldownUntil = 0;
let quotaCooldownKeyFingerprint = '';

function currentKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY?.trim() || '';
  return key ? `${key.length}:${key.slice(-6)}` : '';
}

export function isImageQuotaCoolingDown(): boolean {
  const fp = currentKeyFingerprint();
  if (!fp || fp !== quotaCooldownKeyFingerprint) return false;
  return Date.now() < quotaCooldownUntil;
}

export function resetSpriteQuotaCooldown(): void {
  quotaCooldownUntil = 0;
  quotaCooldownKeyFingerprint = '';
}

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
  artLock?: ArtDirectionLock;
}

export interface SpriteGenResult {
  asset: VisualAssetDef;
  reused: boolean;
}

async function ensureAssetStorage(): Promise<void> {
  await fs.mkdir(getAssetsRoot(), { recursive: true });
}

async function readManifest(): Promise<Record<string, VisualAssetDef>> {
  try {
    const manifestPath = getManifestPath();
    if (!fsSync.existsSync(manifestPath)) return {};
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, VisualAssetDef>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(manifest: Record<string, VisualAssetDef>): Promise<void> {
  await ensureAssetStorage();
  await fs.writeFile(getManifestPath(), JSON.stringify(manifest, null, 2), 'utf8');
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
  const safe = String(id || 'asset').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(getAssetsRoot(), `${safe}.png`);
}

export async function listCachedAssets(): Promise<VisualAssetDef[]> {
  await initAssetLibraryCache();
  return globalAssetLibrary.listAll();
}

export async function findCachedSpriteAsset(req: {
  key?: string;
  assetId?: string;
  name: string;
  category: VisualAssetDef['category'];
}): Promise<VisualAssetDef | undefined> {
  await initAssetLibraryCache();
  const id = req.assetId || buildStableAssetId(req.category, req.key || req.name);
  const existing =
    globalAssetLibrary.getAsset(id) ||
    (!req.key && !req.assetId ? globalAssetLibrary.findMatchingAsset(req.name, req.category) : undefined);
  if (existing && existing.source === 'ai_image' && existing.localPath && fsSync.existsSync(existing.localPath)) {
    return existing;
  }
  return undefined;
}

export async function generateOrReuseSpriteAsset(req: GenerateSpriteRequest): Promise<SpriteGenResult> {
  await initAssetLibraryCache();
  const id = req.assetId || buildStableAssetId(req.category, req.key || req.name);

  if (!req.forceRegenerate) {
    const existing = await findCachedSpriteAsset(req);
    if (existing) {
      return { asset: existing, reused: true };
    }
  }

  const ai = getAiClient();
  const { getImageModelId } = await import('./imageGen');
  const model = getImageModelId();

  if (!req.forceRegenerate && isImageQuotaCoolingDown()) {
    const cooldownErr = new Error(
      `Image generation skipped: ${model} requires a paid-tier Gemini API key (free-tier quota limit: 0).`
    ) as Error & { status?: number; isQuotaZero?: boolean };
    cooldownErr.status = 429;
    cooldownErr.isQuotaZero = true;
    throw cooldownErr;
  }

  const lockLine = req.artLock?.stylePrompt?.trim()
    ? `Locked Global Art Direction: ${req.artLock.stylePrompt.trim()}`
    : '';
  const prompt = req.category === 'character'
    ? [
        `Create the canonical full-body character model sprite for ${req.name}.`,
        `Character identity and design brief: ${req.description}.`,
        lockLine,
        'Keep this one exact character recognisable and visually specific; do not substitute a generic person, redesign their identity, change their age, or modernise historically appropriate clothing.',
        'Match the existing AI Cartoon Shorts Studio art direction: 2D hand-drawn cartoon storybook character, appealing stylised proportions, expressive readable face, clean bold dark ink outlines, vibrant flat colours, restrained cel-shading, slightly dimensional painted finish.',
        'Show one complete character only, head to toe, centered, standing in a relaxed neutral reference pose, arms slightly separated from the torso, both hands and both feet visible, facing mostly toward camera in a mild three-quarter view.',
        'Use a pure solid white background (#FFFFFF) for reliable background removal. No scenery, no floor line, no shadow, no text, no labels, no watermark, no extra people, no collage, no border.',
      ].filter(Boolean).join(' ')
    : [
        `2D hand-drawn cartoon storybook illustration asset of: ${req.name}.`,
        `Category: ${req.category}. Details: ${req.description}.`,
        lockLine,
        'Clean bold ink outlines, vibrant flat cel-shading, isolated single subject centered on a pure solid white background (#FFFFFF) with no text, no labels, no watermark, and no scenery clutter.',
      ].filter(Boolean).join(' ');

  let response;
  try {
    response = await withGeminiRetry(
      `spriteGen:${req.name}`,
      async (_attempt, activeModel) =>
        ai.models.generateContent({
          model: activeModel,
          contents: {
            parts: [{ text: prompt }],
          },
          config: {
            imageConfig: {
              aspectRatio: req.aspectRatio || (req.category === 'character' ? '9:16' : '1:1'),
            },
          },
        }),
      { maxAttempts: 2, models: [model] }
    );
  } catch (err) {
    if (isZeroQuotaError(err)) {
      quotaCooldownKeyFingerprint = currentKeyFingerprint();
      quotaCooldownUntil = Date.now() + ZERO_QUOTA_COOLDOWN_MS;
      const quotaErr = new Error(
        `Gemini image model (${model}) requires a paid-tier API key (free-tier quota limit: 0). Select a billing-enabled API key in Settings > Secrets, or rely on animated procedural rigs.`
      ) as Error & { status?: number; isQuotaZero?: boolean };
      quotaErr.status = 429;
      quotaErr.isQuotaZero = true;
      throw quotaErr;
    }
    if (isRateLimitError(err)) {
      const rateErr = new Error(
        `Gemini image model (${model}) rate limit exceeded. Retaining procedural fallback.`
      ) as Error & { status?: number };
      rateErr.status = 429;
      throw rateErr;
    }
    throw err;
  }

  quotaCooldownUntil = 0;

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find((p) => p.inlineData?.data);
  if (!imagePart?.inlineData?.data) {
    throw new Error(`Image generation model (${model}) returned no image data for "${req.name}".`);
  }

  const buf = Buffer.from(imagePart.inlineData.data, 'base64');
  const qc = validateSpriteAssetBuffer(buf, imagePart.inlineData.mimeType || 'image/png');
  if (!qc.valid) {
    throw new Error(`Sprite validation failed for "${req.name}": ${qc.errors.join('; ')}`);
  }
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
