import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Type } from '@google/genai';
import type {
  ArtDirectionLock,
  CharacterDef,
  CharacterOutfit,
  EnvironmentBiome,
  GeneratedImageAssetMeta,
  GeneratedImageRole,
  Project,
  SceneObjectKind,
  SceneObjectPlacement,
} from '../src/shared/types';
import { getAiClient, isRateLimitError, isZeroQuotaError } from './gemini';
import { atomicWriteFile } from './renderer';
import { STYLE_PRESETS } from './styleBible';

const DEFAULT_IMAGE_CACHE_DIR = path.resolve(process.cwd(), 'data', 'assets', 'images');

export function getImageModelId(): string {
  return process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-nano-banana-2.1';
}

export function getOutfitExtractTextModelId(): string {
  return process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen';
}

export function getProjectImageBudgetLimit(project?: Project | null, overrideLimit?: number): number {
  if (typeof overrideLimit === 'number' && Number.isFinite(overrideLimit) && overrideLimit >= 0) {
    return Math.round(overrideLimit);
  }
  if (typeof project?.geminiBudgets?.imageGenLimit === 'number' && project.geminiBudgets.imageGenLimit >= 0) {
    return Math.round(project.geminiBudgets.imageGenLimit);
  }
  const fromEnv = Number(process.env.GEMINI_IMAGE_PROJECT_BUDGET || 24);
  return Number.isFinite(fromEnv) && fromEnv >= 0 ? Math.round(fromEnv) : 24;
}

export function getProjectImageBudgetUsed(project?: Project | null): number {
  const n = project?.geminiBudgets?.imageGenCalls;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

export interface MinimalImageAiClient {
  models: {
    generateContent: (req: any) => Promise<any>;
  };
}

export function buildLockedToonShortStyleBlock(artLock?: ArtDirectionLock | null, suppliedText?: string): string {
  const preset = STYLE_PRESETS.toon_short;
  const palette = (artLock?.paletteHex?.length ? artLock.paletteHex : preset.paletteHex).join(', ');
  const trimmedText = suppliedText?.trim();
  return [
    `LOCKED STYLE PRESET (toon_short): ${preset.summary}`,
    `Visual rules: clean 2D flat colors, thick dark ink outlines (#241726 and #030303 silhouette strokes, ~${artLock?.outlinePx ?? preset.outlineWeightPx}px), restrained flat cel-shading, strictly NO photorealistic textures, NO 3D photo grain, NO gradients that look like photography.`,
    `Palette anchors: ${palette}.`,
    trimmedText
      ? `Text rule: render ONLY this exact supplied text cleanly, centered and legible inside the art: "${trimmedText}". Do NOT invent any other words, dates, subtitles, captions, or watermarks.`
      : 'Text rule: strictly NO text, NO words, NO letters, NO numbers, NO signage typography, NO watermarks anywhere in the image.',
  ].join(' ');
}

export interface GenerateToonImageRequest {
  projectId: string;
  role: GeneratedImageRole;
  label: string;
  description: string;
  aspectRatio?: '16:9' | '9:16' | '4:3' | '1:1' | '4:1';
  imageSize?: '512px' | '1K' | '2K';
  suppliedText?: string;
  biome?: EnvironmentBiome;
  shotIndex?: number;
  characterId?: string;
  artLock?: ArtDirectionLock | null;
  forceRegenerate?: boolean;
  project?: Project | null;
  budgetLimit?: number;
  cacheDir?: string;
  aiClient?: MinimalImageAiClient | null;
  disableEnvKey?: boolean;
}

export interface GenerateToonImageResult {
  asset: GeneratedImageAssetMeta;
  budgetUsed: number;
  budgetLimit: number;
  geminiCalled: boolean;
}

export function computeImagePromptHash(input: {
  role: GeneratedImageRole;
  description: string;
  suppliedText?: string;
  aspectRatio: string;
  imageSize: string;
  biome?: string;
  editMode?: string;
  inputImageSha256?: string;
}): string {
  const payload = JSON.stringify({
    preset: 'toon_short',
    role: input.role,
    description: input.description.trim(),
    suppliedText: (input.suppliedText || '').trim(),
    aspectRatio: input.aspectRatio,
    imageSize: input.imageSize,
    biome: input.biome || '',
    editMode: input.editMode || '',
    inputImageSha256: input.inputImageSha256 || '',
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

// ── Pure-Node Minimal PNG Encoder for Deterministic Toon Fallbacks ──────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function renderProceduralToonPngBuffer(opts: {
  role: GeneratedImageRole;
  aspectRatio: '16:9' | '9:16' | '4:3' | '1:1' | '4:1';
  paletteHex?: string[];
  seedText?: string;
}): Buffer {
  const dimsByAspect: Record<string, [number, number]> = {
    '16:9': [320, 180],
    '9:16': [180, 320],
    '4:3': [240, 180],
    '1:1': [220, 220],
    '4:1': [400, 100],
  };
  const [width, height] = dimsByAspect[opts.aspectRatio] || [256, 144];
  const ink: [number, number, number] = [36, 23, 38]; // #241726
  const cSky = parseHexRgb(opts.paletteHex?.[2] || '#6ba4d9', [107, 164, 217]);
  const cWarm = parseHexRgb(opts.paletteHex?.[3] || '#d97706', [217, 119, 6]);
  const cParchment = parseHexRgb(opts.paletteHex?.[4] || '#e7d7b8', [231, 215, 184]);
  const cNavy: [number, number, number] = [44, 62, 92];
  const cHill: [number, number, number] = [74, 118, 86];
  const cCloud: [number, number, number] = [248, 244, 232];

  const seedHash = crypto
    .createHash('sha256')
    .update(`${opts.role}:${opts.seedText || ''}`)
    .digest();
  const h0 = seedHash[0] / 255;

  const raw = Buffer.allocUnsafe((1 + width * 4) * height);
  const border = 4;

  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 4);
    raw[rowOff] = 0; // filter None
    const v = y / height;
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const px = rowOff + 1 + x * 4;
      let col: [number, number, number] = cParchment;

      if (x < border || x >= width - border || y < border || y >= height - border) {
        col = ink;
      } else if (opts.role === 'sky_texture' || opts.role === 'background_plate') {
        const horizonY = opts.role === 'sky_texture' ? 0.78 : 0.68;
        const hillY = horizonY - 0.08 * Math.sin(u * Math.PI * 3 + h0 * 4);
        const skyLineY = horizonY - 0.14 * (Math.floor((u * 9 + h0 * 3) % 3 === 0 ? 1 : 0.45));
        if (Math.abs(v - hillY) < 0.014 || Math.abs(v - skyLineY) < 0.01) {
          col = ink;
        } else if (v < skyLineY && v < hillY) {
          // Flat cel sky band + toon clouds
          const cloudA = Math.hypot((u - 0.28) * 1.4, (v - 0.24) * 3.0) < 0.14;
          const cloudB = Math.hypot((u - 0.72) * 1.2, (v - 0.30) * 3.2) < 0.12;
          col = cloudA || cloudB ? cCloud : v < 0.34 ? cSky : cParchment;
        } else if (v < hillY) {
          col = cNavy; // stylized skyline silhouette
        } else {
          col = opts.role === 'sky_texture' ? cWarm : cHill;
        }
      } else if (opts.role === 'prop_texture') {
        // Stylized document/newspaper/sign layout with bold ink header rule
        const inBanner = v >= 0.14 && v <= 0.26 && u >= 0.1 && u <= 0.9;
        const inRule = Math.abs(v - 0.31) < 0.016 && u >= 0.1 && u <= 0.9;
        const inCols = v >= 0.38 && v <= 0.86 && ((u >= 0.12 && u <= 0.46) || (u >= 0.54 && u <= 0.88));
        if (inRule) col = ink;
        else if (inBanner) col = cWarm;
        else if (inCols && Math.floor(v * 28) % 2 === 0) col = cNavy;
        else col = cParchment;
      } else if (opts.role === 'cartoon_reference') {
        // Bean-head + torso reference swatch diagram
        const headDist = Math.hypot((u - 0.5) * (width / height), v - 0.28);
        const inTorso = v >= 0.44 && v <= 0.82 && Math.abs(u - 0.5) <= 0.17;
        const torsoBorder =
          v >= 0.42 && v <= 0.84 && Math.abs(u - 0.5) <= 0.19 && !inTorso;
        if (headDist >= 0.12 && headDist < 0.145) col = ink;
        else if (headDist < 0.12) col = [242, 200, 168];
        else if (torsoBorder) col = ink;
        else if (inTorso) col = cWarm;
        else col = cSky;
      } else {
        // youtube_thumbnail / title_card graphic poster bands
        const diag = u * 0.45 + v * 0.55;
        if (Math.abs(diag - 0.52) < 0.018) col = ink;
        else if (diag < 0.52) col = cNavy;
        else col = cWarm;
        const badgeDist = Math.hypot((u - 0.5) * (width / height), v - 0.48);
        if (badgeDist >= 0.18 && badgeDist < 0.21) col = ink;
        else if (badgeDist < 0.18) col = cParchment;
      }

      raw[px] = col[0];
      raw[px + 1] = col[1];
      raw[px + 2] = col[2];
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildRolePrompt(req: GenerateToonImageRequest): string {
  const locked = buildLockedToonShortStyleBlock(req.artLock, req.suppliedText);
  const desc = req.description.trim();
  const biomeNote = req.biome ? `Setting biome: ${req.biome.replace(/_/g, ' ')}.` : '';

  switch (req.role) {
    case 'background_plate':
      return [
        `Create a flat 2D cartoon scene background plate of: ${desc}.`,
        biomeNote,
        'Stage composition with clear open space for foreground cartoon characters; NO characters, NO people, NO crowds in the foreground.',
        'Treat buildings, architecture, trees, and horizon lines with crisp dark ink outlines (#030303) and flat painted cel fills.',
        locked,
      ]
        .filter(Boolean)
        .join(' ');
    case 'sky_texture':
      return [
        `Create a wide panoramic cartoon sky and distant skyline backdrop texture: ${desc}.`,
        biomeNote,
        'Flat layered toon clouds, atmospheric horizon silhouette, clean crisp dark ink contours, NO foreground characters.',
        locked,
      ]
        .filter(Boolean)
        .join(' ');
    case 'prop_texture':
      return [
        `Create a clean flat front-facing 2D cartoon surface texture for a "${req.label}" prop: ${desc}.`,
        'Crisp flat paper/board illustration with bold #241726 ink border and clean readable layout suitable for mapping onto a 3D prop face.',
        locked,
      ]
        .filter(Boolean)
        .join(' ');
    case 'youtube_thumbnail':
      return [
        `Create a bold high-contrast 16:9 cartoon video thumbnail poster illustration for: ${desc}.`,
        biomeNote,
        'Dramatic foreground visual hook, saturated flat toon blocks, heavy #241726 ink outlines, clean silhouette clarity at small sizes.',
        locked,
      ]
        .filter(Boolean)
        .join(' ');
    case 'title_card':
      return [
        `Create a vertical 9:16 cartoon episode title card poster illustration for: ${desc}.`,
        biomeNote,
        'Editorial storybook poster framing, clean central focal composition, bold dark ink borders.',
        locked,
      ]
        .filter(Boolean)
        .join(' ');
    case 'cartoon_reference':
    default:
      return [
        `Create a 2D cartoon style reference sheet matching toon_short for: ${desc}.`,
        locked,
      ]
        .filter(Boolean)
        .join(' ');
  }
}

function defaultAspectForRole(role: GeneratedImageRole): '16:9' | '9:16' | '4:3' | '1:1' | '4:1' {
  switch (role) {
    case 'background_plate':
    case 'youtube_thumbnail':
      return '16:9';
    case 'sky_texture':
      return '4:1';
    case 'prop_texture':
      return '4:3';
    case 'title_card':
      return '9:16';
    case 'cartoon_reference':
    default:
      return '1:1';
  }
}

function toGeminiApiAspectRatio(ar: '16:9' | '9:16' | '4:3' | '1:1' | '4:1'): '16:9' | '9:16' | '4:3' | '1:1' {
  if (ar === '4:1') return '16:9';
  return ar;
}

function extractInlineImageFromResponse(response: any): { buffer: Buffer; mimeType: string } | null {
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  for (const part of parts) {
    const b64 = part?.inlineData?.data;
    if (typeof b64 === 'string' && b64.length > 0) {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 0) {
        return { buffer: buf, mimeType: part?.inlineData?.mimeType || 'image/png' };
      }
    }
  }
  return null;
}

export function getMediaAssetFilePath(projectId: string, assetId: string, cacheDir = DEFAULT_IMAGE_CACHE_DIR): string {
  const safeAssetId = assetId.replace(/[^a-zA-Z0-9_-]/g, '');
  const byDirect = path.join(cacheDir, `${safeAssetId}.png`);
  if (fsSync.existsSync(byDirect)) return byDirect;
  const safeProj = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(cacheDir, 'projects', safeProj, `${safeAssetId}.png`);
}

export async function generateToonImageAsset(req: GenerateToonImageRequest): Promise<GenerateToonImageResult> {
  const cacheDir = req.cacheDir || DEFAULT_IMAGE_CACHE_DIR;
  await fs.mkdir(cacheDir, { recursive: true });

  const aspectRatio = req.aspectRatio || defaultAspectForRole(req.role);
  const imageSize = req.imageSize || '1K';
  const model = getImageModelId();
  const budgetLimit = getProjectImageBudgetLimit(req.project, req.budgetLimit);
  let budgetUsed = getProjectImageBudgetUsed(req.project);

  const promptHash = computeImagePromptHash({
    role: req.role,
    description: req.description,
    suppliedText: req.suppliedText,
    aspectRatio,
    imageSize,
    biome: req.biome,
  });

  const metaPath = path.join(cacheDir, `${promptHash}.json`);
  const pngPath = path.join(cacheDir, `${promptHash}.png`);
  const assetId = `img_${req.role}_${promptHash}`;
  const imageUrl = `/api/projects/${encodeURIComponent(req.projectId)}/media/${encodeURIComponent(assetId)}/file`;

  // 1. Disk cache hit check (0 Gemini calls, preserves budget)
  if (!req.forceRegenerate && fsSync.existsSync(metaPath) && fsSync.existsSync(pngPath)) {
    try {
      const rawMeta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as GeneratedImageAssetMeta;
      const buf = await fs.readFile(pngPath);
      if (buf.length > 0) {
        const directFile = path.join(cacheDir, `${assetId}.png`);
        if (!fsSync.existsSync(directFile)) {
          await atomicWriteFile(directFile, buf);
        }
        return {
          asset: {
            ...rawMeta,
            id: assetId,
            cached: true,
            fallbackUsed: false,
            imageUrl,
            localPath: directFile,
          },
          budgetUsed,
          budgetLimit,
          geminiCalled: false,
        };
      }
    } catch {
      // Cache corrupt; fall through to regenerate/fallback
    }
  }

  const writeFallback = async (reason: string): Promise<GenerateToonImageResult> => {
    const fallbackBuf = renderProceduralToonPngBuffer({
      role: req.role,
      aspectRatio,
      paletteHex: req.artLock?.paletteHex,
      seedText: `${req.label}:${req.suppliedText || req.description}`,
    });
    const fallbackFile = path.join(cacheDir, `${assetId}.png`);
    await atomicWriteFile(fallbackFile, fallbackBuf);
    const meta: GeneratedImageAssetMeta = {
      id: assetId,
      role: req.role,
      label: req.label,
      promptHash,
      modelUsed: `${model} (procedural fallback)`,
      aspectRatio,
      imageSize,
      cached: false,
      fallbackUsed: true,
      fallbackReason: reason,
      imageUrl,
      localPath: fallbackFile,
      suppliedText: req.suppliedText,
      shotIndex: req.shotIndex,
      characterId: req.characterId,
      createdAt: new Date().toISOString(),
    };
    return { asset: meta, budgetUsed, budgetLimit, geminiCalled: false };
  };

  // 2. Budget guard
  if (budgetUsed >= budgetLimit) {
    return writeFallback(`Project image generation budget reached (${budgetUsed}/${budgetLimit}).`);
  }

  // 3. Key / client resolution
  let ai: MinimalImageAiClient | null = req.aiClient ?? null;
  if (!ai) {
    if (req.disableEnvKey || !process.env.GEMINI_API_KEY?.trim()) {
      return writeFallback('GEMINI_API_KEY is not configured; using procedural toon look.');
    }
    try {
      ai = getAiClient();
    } catch (err) {
      return writeFallback(err instanceof Error ? err.message : String(err));
    }
  }

  // 4. Live/mock Nano Banana 2.1 generation (NO responseMimeType/responseSchema!)
  const prompt = buildRolePrompt(req);
  try {
    const response = await ai.models.generateContent({
      model,
      contents: {
        parts: [{ text: prompt }],
      },
      config: {
        imageConfig: {
          aspectRatio: toGeminiApiAspectRatio(aspectRatio),
          imageSize,
        },
      },
    });
    const extracted = extractInlineImageFromResponse(response);
    if (!extracted) {
      return writeFallback(`Model ${model} returned no image bytes; using procedural toon look.`);
    }

    budgetUsed += 1;
    const directFile = path.join(cacheDir, `${assetId}.png`);
    await atomicWriteFile(pngPath, extracted.buffer);
    if (directFile !== pngPath) {
      await atomicWriteFile(directFile, extracted.buffer);
    }

    const meta: GeneratedImageAssetMeta = {
      id: assetId,
      role: req.role,
      label: req.label,
      promptHash,
      modelUsed: model,
      aspectRatio,
      imageSize,
      cached: false,
      fallbackUsed: false,
      imageUrl,
      localPath: directFile,
      suppliedText: req.suppliedText,
      shotIndex: req.shotIndex,
      characterId: req.characterId,
      createdAt: new Date().toISOString(),
    };
    await atomicWriteFile(metaPath, JSON.stringify(meta, null, 2));
    return { asset: meta, budgetUsed, budgetLimit, geminiCalled: true };
  } catch (err) {
    const reason = isZeroQuotaError(err)
      ? `Free-tier quota exhausted (limit: 0) for ${model}; using procedural toon look.`
      : isRateLimitError(err)
      ? `Rate limit reached for ${model}; using procedural toon look.`
      : err instanceof Error
      ? err.message
      : String(err);
    const res = await writeFallback(reason);
    return { ...res, geminiCalled: true };
  }
}

// ── Feature 3(d): Reference Photo Image Editing + Character Outfit Extraction ────

export type ReferenceEditMode = 'person' | 'place' | 'outfit';

export interface EditReferencePhotoRequest {
  projectId: string;
  imageBuffer: Buffer;
  mimeType: string;
  mode?: ReferenceEditMode;
  notes?: string;
  character?: CharacterDef | null;
  project?: Project | null;
  budgetLimit?: number;
  cacheDir?: string;
  aiClient?: MinimalImageAiClient | null;
  disableEnvKey?: boolean;
  forceRegenerate?: boolean;
}

export interface EditReferencePhotoResult {
  asset: GeneratedImageAssetMeta;
  extractedOutfit: Partial<CharacterOutfit>;
  visualDescription: string;
  characterRenderMode: 'vector';
  budgetUsed: number;
  budgetLimit: number;
}

const VALID_HATS = new Set<NonNullable<CharacterOutfit['hat']>>([
  'none',
  'shako',
  'shako_tall',
  'kepi',
  'pickelhaube',
  'crown',
  'tophat',
  'cap',
  'fedora',
  'helmet',
  'bonnet',
  'flat_cap',
  'straw_hat',
  'stetson',
  'chef',
  'hair',
  'long_hair',
]);

function normalizeHat(raw: unknown): CharacterOutfit['hat'] | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (s === 'top_hat') return 'tophat';
  if (s === 'beret') return 'flat_cap';
  return VALID_HATS.has(s as NonNullable<CharacterOutfit['hat']>) ? (s as CharacterOutfit['hat']) : undefined;
}

function normalizeHex(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return (
      '#' +
      s[1] +
      s[1] +
      s[2] +
      s[2] +
      s[3] +
      s[3]
    ).toLowerCase();
  }
  return undefined;
}

function deterministicOutfitFallback(imageBuffer: Buffer, notes?: string, existing?: CharacterOutfit): {
  outfit: Partial<CharacterOutfit>;
  visualDescription: string;
} {
  const digest = crypto.createHash('sha256').update(imageBuffer).digest();
  const toHex = (r: number, g: number, b: number) =>
    '#' + [r, g, b].map((v) => Math.max(24, Math.min(235, v)).toString(16).padStart(2, '0')).join('');

  const text = (notes || '').toLowerCase();
  const hat: CharacterOutfit['hat'] = text.includes('fedora')
    ? 'fedora'
    : text.includes('beret') || text.includes('flat cap')
    ? 'flat_cap'
    : text.includes('top hat') || text.includes('tophat')
    ? 'tophat'
    : text.includes('cap')
    ? 'cap'
    : text.includes('bonnet')
    ? 'bonnet'
    : text.includes('helmet')
    ? 'helmet'
    : existing?.hat || 'none';

  const jacket = text.includes('red')
    ? '#b91c1c'
    : text.includes('blue') || text.includes('navy')
    ? '#1e3a8a'
    : text.includes('green')
    ? '#166534'
    : text.includes('black')
    ? '#1f2937'
    : toHex(digest[0], digest[1], digest[2]);
  const pants = toHex(
    Math.round(digest[3] * 0.55),
    Math.round(digest[4] * 0.55),
    Math.round(digest[5] * 0.65)
  );
  const hair = text.includes('blonde')
    ? '#d9a441'
    : text.includes('white') || text.includes('grey') || text.includes('gray')
    ? '#d1d5db'
    : text.includes('red hair') || text.includes('ginger')
    ? '#9a3412'
    : '#2c1e16';
  const skin = existing?.skin || '#f3c6a5';

  const outfit: Partial<CharacterOutfit> = {
    jacket,
    top: jacket,
    pants,
    hair,
    skin,
    hat,
    glasses: text.includes('glasses') ? 'round' : existing?.glasses,
    moustache: text.includes('moustache') || text.includes('mustache') ? hair : existing?.moustache,
    beard: text.includes('beard') ? hair : existing?.beard,
  };

  return {
    outfit,
    visualDescription: notes?.trim()
      ? `Toon-adapted reference (${notes.trim()}) with jacket ${jacket}, pants ${pants}, hair ${hair}`
      : `Cartoon reference extracted palette (jacket ${jacket}, pants ${pants}, hair ${hair})`,
  };
}

export async function editReferencePhotoAndExtractOutfit(
  req: EditReferencePhotoRequest
): Promise<EditReferencePhotoResult> {
  const cacheDir = req.cacheDir || DEFAULT_IMAGE_CACHE_DIR;
  await fs.mkdir(cacheDir, { recursive: true });

  const mode: ReferenceEditMode = req.mode || 'outfit';
  const model = getImageModelId();
  const textModel = getOutfitExtractTextModelId();
  const budgetLimit = getProjectImageBudgetLimit(req.project, req.budgetLimit);
  let budgetUsed = getProjectImageBudgetUsed(req.project);
  const inputSha = crypto.createHash('sha256').update(req.imageBuffer).digest('hex').slice(0, 24);
  const description = [
    req.character?.name ? `Character: ${req.character.name}` : '',
    req.notes || '',
    `mode=${mode}`,
  ]
    .filter(Boolean)
    .join(' | ') || 'Reference photo toon conversion';

  const promptHash = computeImagePromptHash({
    role: 'cartoon_reference',
    description,
    aspectRatio: '1:1',
    imageSize: '1K',
    editMode: mode,
    inputImageSha256: inputSha,
  });

  const assetId = `img_ref_${promptHash}`;
  const metaPath = path.join(cacheDir, `${promptHash}.json`);
  const pngPath = path.join(cacheDir, `${promptHash}.png`);
  const outfitPath = path.join(cacheDir, `${promptHash}.outfit.json`);
  const imageUrl = `/api/projects/${encodeURIComponent(req.projectId)}/media/${encodeURIComponent(assetId)}/file`;

  // 1. Check disk cache for BOTH edited image and extracted outfit
  if (!req.forceRegenerate && fsSync.existsSync(metaPath) && fsSync.existsSync(pngPath) && fsSync.existsSync(outfitPath)) {
    try {
      const rawMeta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as GeneratedImageAssetMeta;
      const outfitData = JSON.parse(await fs.readFile(outfitPath, 'utf8')) as {
        extractedOutfit: Partial<CharacterOutfit>;
        visualDescription: string;
      };
      const buf = await fs.readFile(pngPath);
      if (buf.length > 0) {
        const directFile = path.join(cacheDir, `${assetId}.png`);
        if (!fsSync.existsSync(directFile)) {
          await atomicWriteFile(directFile, buf);
        }
        return {
          asset: { ...rawMeta, id: assetId, cached: true, fallbackUsed: false, imageUrl, localPath: directFile },
          extractedOutfit: outfitData.extractedOutfit,
          visualDescription: outfitData.visualDescription,
          characterRenderMode: 'vector',
          budgetUsed,
          budgetLimit,
        };
      }
    } catch {
      // Fall through if cache unreadable
    }
  }

  let ai: MinimalImageAiClient | null = req.aiClient ?? null;
  if (!ai && !req.disableEnvKey && process.env.GEMINI_API_KEY?.trim()) {
    try {
      ai = getAiClient();
    } catch {
      ai = null;
    }
  }

  let imageBufferOut: Buffer | null = null;
  let fallbackUsed = false;
  let fallbackReason: string | undefined;

  if (!ai) {
    fallbackUsed = true;
    fallbackReason = 'GEMINI_API_KEY is not configured; generated procedural toon reference.';
  } else if (budgetUsed >= budgetLimit) {
    fallbackUsed = true;
    fallbackReason = `Project image generation budget reached (${budgetUsed}/${budgetLimit}).`;
  } else {
    const locked = buildLockedToonShortStyleBlock(req.project?.artDirectionLock, undefined);
    const editPrompt = [
      `Edit and restyle this uploaded ${mode} reference photo into the exact 2D cartoon look.`,
      req.notes ? `Focus details: ${req.notes}.` : '',
      'Preserve silhouette, garment colors, headwear, hairstyle, and props, converted into flat colors with bold #241726 ink outlines and clean cel shading.',
      locked,
    ]
      .filter(Boolean)
      .join(' ');
    try {
      const editResp = await ai.models.generateContent({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                data: req.imageBuffer.toString('base64'),
                mimeType: req.mimeType || 'image/jpeg',
              },
            },
            { text: editPrompt },
          ],
        },
        config: {
          imageConfig: {
            aspectRatio: '1:1',
            imageSize: '1K',
          },
        },
      });
      const extracted = extractInlineImageFromResponse(editResp);
      if (extracted) {
        imageBufferOut = extracted.buffer;
        budgetUsed += 1;
      } else {
        fallbackUsed = true;
        fallbackReason = `${model} did not return image bytes; using procedural toon reference.`;
      }
    } catch (err) {
      fallbackUsed = true;
      fallbackReason = isZeroQuotaError(err)
        ? `Free-tier quota exhausted (limit: 0) for ${model}; using procedural toon reference.`
        : isRateLimitError(err)
        ? `Rate limit reached for ${model}; using procedural toon reference.`
        : err instanceof Error
        ? err.message
        : String(err);
    }
  }

  // Extract structured CharacterOutfit fields via text model (or deterministic fallback)
  let extractedOutfit: Partial<CharacterOutfit>;
  let visualDescription: string;
  const fallbackOutfit = deterministicOutfitFallback(req.imageBuffer, req.notes, req.character?.outfit);
  extractedOutfit = fallbackOutfit.outfit;
  visualDescription = fallbackOutfit.visualDescription;

  if (ai && !fallbackUsed) {
    try {
      const outfitResp = await ai.models.generateContent({
        model: textModel,
        contents: {
          parts: [
            {
              inlineData: {
                data: req.imageBuffer.toString('base64'),
                mimeType: req.mimeType || 'image/jpeg',
              },
            },
            {
              text: [
                'Inspect this reference photo and extract structured 2D vector toon character outfit colors & accessories.',
                req.notes ? `Additional user notes: ${req.notes}` : '',
                'Return hex colors (#rrggbb) for jacket, top, pants, dress, hair, skin, and exact hat/glasses/facial hair flags.',
              ]
                .filter(Boolean)
                .join(' '),
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              jacket: { type: Type.STRING },
              top: { type: Type.STRING },
              pants: { type: Type.STRING },
              dress: { type: Type.STRING },
              hair: { type: Type.STRING },
              skin: { type: Type.STRING },
              hat: { type: Type.STRING },
              glasses: { type: Type.STRING },
              moustache: { type: Type.BOOLEAN },
              beard: { type: Type.BOOLEAN },
              visualDescription: { type: Type.STRING },
            },
            required: ['hair', 'skin', 'visualDescription'],
          },
        },
      });
      const rawText = typeof outfitResp?.text === 'string' ? outfitResp.text : '';
      if (rawText.trim()) {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        const hatStr = normalizeHat(parsed.hat);
        const glassesVal =
          parsed.glasses === 'round' ||
          parsed.glasses === 'square' ||
          parsed.glasses === 'aviator' ||
          parsed.glasses === 'none'
            ? parsed.glasses
            : undefined;
        const resolvedHair = normalizeHex(parsed.hair) || fallbackOutfit.outfit.hair || '#2c1e16';
        const resolvedMoustache =
          normalizeHex(parsed.moustache) || (parsed.moustache === true ? resolvedHair : undefined);
        const resolvedBeard =
          normalizeHex(parsed.beard) || (parsed.beard === true ? resolvedHair : undefined);
        extractedOutfit = {
          ...(normalizeHex(parsed.jacket) ? { jacket: normalizeHex(parsed.jacket) } : {}),
          ...(normalizeHex(parsed.top) ? { top: normalizeHex(parsed.top) } : {}),
          ...(normalizeHex(parsed.pants) ? { pants: normalizeHex(parsed.pants) } : {}),
          ...(normalizeHex(parsed.dress) ? { dress: normalizeHex(parsed.dress) } : {}),
          hair: resolvedHair,
          ...(normalizeHex(parsed.skin) ? { skin: normalizeHex(parsed.skin) } : { skin: fallbackOutfit.outfit.skin }),
          ...(hatStr ? { hat: hatStr } : {}),
          ...(glassesVal ? { glasses: glassesVal } : {}),
          ...(resolvedMoustache ? { moustache: resolvedMoustache } : {}),
          ...(resolvedBeard ? { beard: resolvedBeard } : {}),
        };
        if (typeof parsed.visualDescription === 'string' && parsed.visualDescription.trim()) {
          visualDescription = parsed.visualDescription.trim();
        }
      }
    } catch {
      // Keep deterministic outfit fallback cleanly
    }
  }

  const finalBuf =
    imageBufferOut ||
    renderProceduralToonPngBuffer({
      role: 'cartoon_reference',
      aspectRatio: '1:1',
      paletteHex: [
        '#241726',
        '#030303',
        extractedOutfit.pants || '#385f8c',
        extractedOutfit.jacket || extractedOutfit.top || '#d97706',
        '#e7d7b8',
      ],
      seedText: `${req.character?.name || 'ref'}:${inputSha}`,
    });

  const directFile = path.join(cacheDir, `${assetId}.png`);
  await atomicWriteFile(directFile, finalBuf);

  const meta: GeneratedImageAssetMeta = {
    id: assetId,
    role: 'cartoon_reference',
    label: req.character ? `${req.character.name} Cartoon Reference` : 'Cartoon Reference',
    promptHash,
    modelUsed: fallbackUsed ? `${model} (procedural fallback)` : model,
    aspectRatio: '1:1',
    imageSize: '1K',
    cached: false,
    fallbackUsed,
    fallbackReason,
    imageUrl,
    localPath: directFile,
    characterId: req.character?.id,
    createdAt: new Date().toISOString(),
  };

  if (!fallbackUsed && imageBufferOut) {
    await atomicWriteFile(pngPath, imageBufferOut);
    await atomicWriteFile(metaPath, JSON.stringify(meta, null, 2));
    await atomicWriteFile(outfitPath, JSON.stringify({ extractedOutfit, visualDescription }, null, 2));
  }

  return {
    asset: meta,
    extractedOutfit,
    visualDescription,
    characterRenderMode: 'vector',
    budgetUsed,
    budgetLimit,
  };
}

// ── Project Mutation Helpers (Never Touch Narration, Timing, or Voiceover) ─────

export function recordImageGenerationBudget(
  project: Project,
  budgetUsed: number,
  budgetLimit: number
): Project['geminiBudgets'] {
  return {
    ...(project.geminiBudgets || {}),
    imageGenCalls: budgetUsed,
    imageGenLimit: budgetLimit,
  };
}

export function attachMediaAssetToProject(
  project: Project,
  asset: GeneratedImageAssetMeta,
  budgetUsed: number,
  budgetLimit: number
): Project {
  const existing = (project.generatedMedia || []).filter((m) => m.id !== asset.id);
  return {
    ...project,
    geminiBudgets: recordImageGenerationBudget(project, budgetUsed, budgetLimit),
    generatedMedia: [asset, ...existing].slice(0, 60),
    ...(asset.role === 'youtube_thumbnail' ? { thumbnailAsset: asset } : {}),
    ...(asset.role === 'title_card' ? { titleCardAsset: asset } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function attachPlateToShotInProject(
  project: Project,
  shotIndex: number,
  asset: GeneratedImageAssetMeta,
  role: 'background_plate' | 'sky_texture'
): Project {
  if (!project.shotPlan?.shots?.length) return project;
  const shots = project.shotPlan.shots.map((shot, idx) => {
    if (idx !== shotIndex) return shot;
    if (role === 'sky_texture') {
      return {
        ...shot,
        skyTextureUrl: asset.imageUrl,
      };
    }

    // Position background_plate safely behind the primary actor relative to the camera
    const primary = shot.actors[0];
    const ax = primary?.x ?? shot.camStartLook[0] ?? 0;
    const az = primary?.z ?? shot.camStartLook[2] ?? 0;
    const dx = ax - shot.camStartPos[0];
    const dz = az - shot.camStartPos[2];
    const len = Math.max(0.01, Math.hypot(dx, dz));
    const nx = dx / len;
    const nz = dz / len;
    const plateX = Number((ax + nx * 8.5).toFixed(2));
    const plateZ = Number((az + nz * 8.5).toFixed(2));
    const rotY = Number(Math.atan2(shot.camStartPos[0] - plateX, shot.camStartPos[2] - plateZ).toFixed(3));

    const existingObjects = (shot.sceneObjects || []).filter(
      (o) => !(o.kind === 'background_plate' && o.id?.startsWith(`plate_s${idx}`))
    );
    const plateObj: SceneObjectPlacement = {
      id: `plate_s${idx}_${asset.promptHash.slice(0, 8)}`,
      kind: 'background_plate',
      label: asset.label,
      assetId: asset.id,
      imageUrl: asset.imageUrl,
      plateAspect: asset.aspectRatio === '9:16' || asset.aspectRatio === '4:1' ? asset.aspectRatio : '16:9',
      x: plateX,
      y: 0,
      z: plateZ,
      rotY,
      scale: 1.0,
    };

    return {
      ...shot,
      backgroundPlateUrl: asset.imageUrl,
      sceneObjects: [...existingObjects, plateObj],
    };
  });

  return {
    ...project,
    shotPlan: {
      ...project.shotPlan,
      shots,
    },
    updatedAt: new Date().toISOString(),
  };
}

export const TEXTURED_PROP_KINDS = new Set<SceneObjectKind>(['newspaper', 'document', 'sign', 'banner']);

export function attachPropTextureToShotInProject(
  project: Project,
  shotIndex: number,
  asset: GeneratedImageAssetMeta,
  targetObjectId?: string,
  propKind: SceneObjectKind = 'sign'
): Project {
  if (!project.shotPlan?.shots?.length) return project;
  const safeKind: SceneObjectKind = TEXTURED_PROP_KINDS.has(propKind) ? propKind : 'sign';

  const shots = project.shotPlan.shots.map((shot, idx) => {
    if (idx !== shotIndex) return shot;
    const objs = [...(shot.sceneObjects || [])];
    let matchedIdx = targetObjectId
      ? objs.findIndex((o, i) => (o.id || `${o.kind}_${i}`) === targetObjectId)
      : objs.findIndex((o) => TEXTURED_PROP_KINDS.has(o.kind));

    if (matchedIdx >= 0) {
      objs[matchedIdx] = {
        ...objs[matchedIdx],
        imageUrl: asset.imageUrl,
        assetId: asset.id,
        label: asset.suppliedText || objs[matchedIdx].label || asset.label,
      };
    } else {
      const primary = shot.actors[0];
      const ax = primary?.x ?? shot.camStartLook[0] ?? 0;
      const az = primary?.z ?? shot.camStartLook[2] ?? 0;
      objs.push({
        id: `${safeKind}_tex_s${idx}_${asset.promptHash.slice(0, 6)}`,
        kind: safeKind,
        label: asset.suppliedText || asset.label,
        assetId: asset.id,
        imageUrl: asset.imageUrl,
        x: Number((ax + 1.8).toFixed(2)),
        z: Number((az - 0.6).toFixed(2)),
        scale: 1,
      });
    }

    return {
      ...shot,
      sceneObjects: objs,
    };
  });

  return {
    ...project,
    shotPlan: {
      ...project.shotPlan,
      shots,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function applyReferenceOutfitToCharacterInProject(
  project: Project,
  characterId: string,
  editRes: EditReferencePhotoResult
): Project {
  if (!project.shotPlan) return project;
  const characters = project.shotPlan.characters.map((ch) => {
    if (ch.id !== characterId) return ch;
    return {
      ...ch,
      outfit: {
        ...ch.outfit,
        ...editRes.extractedOutfit,
      },
      visualDescription: editRes.visualDescription || ch.visualDescription,
      cartoonReferenceUrl: editRes.asset.imageUrl,
      cartoonReferenceAssetId: editRes.asset.id,
      // Keep the animated vector toon actor as the renderer (never sprite)
      characterRenderMode: 'vector' as const,
    };
  });

  const withMedia = attachMediaAssetToProject(project, editRes.asset, editRes.budgetUsed, editRes.budgetLimit);
  return {
    ...withMedia,
    shotPlan: {
      ...project.shotPlan,
      characterRenderMode: 'vector',
      characters,
    },
    updatedAt: new Date().toISOString(),
  };
}
