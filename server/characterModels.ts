import type { CharacterDef, ShotPlan } from '../src/shared/types';
import { isAuthError, isRateLimitError, isTransientUnavailableError, isZeroQuotaError } from './gemini';
import {
  findCachedSpriteAsset,
  generateOrReuseSpriteAsset,
  isImageQuotaCoolingDown,
  type GenerateSpriteRequest,
  type SpriteGenResult,
} from './spriteGen';

import { buildCharacterModelAssetKey, buildCharacterModelDescription } from '../src/engine/characterModels';
export { buildCharacterModelAssetKey, buildCharacterModelDescription };

export interface CharacterModelDeps {
  generateAsset?: (req: GenerateSpriteRequest) => Promise<SpriteGenResult>;
  findCachedAsset?: typeof findCachedSpriteAsset;
  isCoolingDown?: () => boolean;
}

/**
 * Creates each reusable character model using the project's already-configured
 * Gemini image provider. Work is intentionally sequential to avoid bursting the
 * provider's image-generation quota. If quota is exhausted or unavailable on
 * the active key, remaining un-cached characters immediately retain the
 * animated procedural character renderer without hammering the API.
 */
export async function generateCharacterModelAssets(
  plan: ShotPlan,
  projectId: string,
  deps: CharacterModelDeps = {}
): Promise<{ plan: ShotPlan; generated: number; reused: number; failed: string[]; notice?: string }> {
  const generateAsset = deps.generateAsset ?? generateOrReuseSpriteAsset;
  const findCached = deps.findCachedAsset ?? findCachedSpriteAsset;
  const isCoolingDown = deps.isCoolingDown ?? isImageQuotaCoolingDown;

  let generated = 0;
  let reused = 0;
  const failed: string[] = [];
  const characters: CharacterDef[] = [];
  const refs = new Map((plan.visualAssets || []).map((asset) => [asset.id, asset]));
  let batchHaltedReason: string | null = isCoolingDown()
    ? 'Gemini image generation unavailable on current free-tier quota (limit: 0); retaining animated procedural characters.'
    : null;

  for (const character of plan.characters || []) {
    const key = buildCharacterModelAssetKey(character, projectId);

    if (batchHaltedReason) {
      try {
        const cached = await findCached({ key, name: character.name, category: 'character' });
        if (cached) {
          characters.push({
            ...character,
            modelAssetId: cached.id,
            modelImageUrl: cached.imageUrl || `/api/assets/${encodeURIComponent(cached.id)}/file`,
          });
          refs.set(cached.id, {
            id: cached.id,
            name: cached.name,
            category: 'character',
            source: 'ai_image',
            localPath: cached.localPath,
            imageUrl: cached.imageUrl,
          });
          reused++;
          continue;
        }
      } catch {
        // Cache check failed; fall through to procedural fallback cleanly.
      }
      failed.push(character.name);
      characters.push(character);
      continue;
    }

    try {
      const result = await generateAsset({
        key,
        name: character.name,
        category: 'character',
        description: buildCharacterModelDescription(character),
        tags: [character.id, character.role, ...(character.aliases || [])],
        aspectRatio: '9:16',
      });
      const modelCharacter: CharacterDef = {
        ...character,
        modelAssetId: result.asset.id,
        modelImageUrl: result.asset.imageUrl || `/api/assets/${encodeURIComponent(result.asset.id)}/file`,
      };
      characters.push(modelCharacter);
      refs.set(result.asset.id, {
        id: result.asset.id,
        name: result.asset.name,
        category: 'character',
        source: 'ai_image',
        localPath: result.asset.localPath,
        imageUrl: result.asset.imageUrl,
      });
      if (result.reused) reused++;
      else generated++;
    } catch (error) {
      failed.push(character.name);
      characters.push(character);
      const rawMsg = error instanceof Error ? error.message : String(error);
      const isMissingKey = rawMsg.includes('GEMINI_API_KEY is not configured');
      if (isAuthError(error)) {
        batchHaltedReason =
          'Gemini API authentication failed; retaining animated procedural characters.';
      } else if (isZeroQuotaError(error)) {
        batchHaltedReason =
          'Gemini image model requires a paid-tier API key (free-tier quota limit: 0); retaining animated procedural characters.';
      } else if (isRateLimitError(error)) {
        batchHaltedReason =
          'Gemini image generation rate limit reached; retaining animated procedural characters.';
      } else if (isTransientUnavailableError(error)) {
        batchHaltedReason =
          'Gemini image generation model is temporarily busy; retaining animated procedural characters.';
      } else if (isMissingKey) {
        batchHaltedReason =
          'GEMINI_API_KEY is not configured; retaining animated procedural characters.';
      } else {
        console.info(`[character-models] Procedural fallback active for ${character.name}: ${rawMsg.slice(0, 180)}`);
      }
    }
  }

  if (batchHaltedReason && failed.length > 0) {
    console.info(`[character-models] ${batchHaltedReason} (${failed.length} character${failed.length === 1 ? '' : 's'})`);
  }

  return {
    plan: { ...plan, characters, visualAssets: Array.from(refs.values()) },
    generated,
    reused,
    failed,
    ...(batchHaltedReason ? { notice: batchHaltedReason } : {}),
  };
}

import type { CharacterBibleEntry, Project } from '../src/shared/types';
import { createDefaultArtDirectionLock, synthesizeInitialCharacterBible } from '../src/engine/scriptAnalysis';

export function syncCharacterBibleWithPlan(project: Project, plan: ShotPlan): CharacterBibleEntry[] {
  const lock = project.artDirectionLock || createDefaultArtDirectionLock(project.analysis?.eraLabel || 'Period Storyboard', project.analysis?.timeOfDay || 'day');
  const fresh = synthesizeInitialCharacterBible(plan.characters || [], lock, project.research);
  const prevById = new Map((project.characterBible || []).map((b) => [b.characterId, b]));
  return fresh.map((entry) => {
    const prev = prevById.get(entry.characterId);
    if (!prev) return entry;
    if (prev.locked) return prev;
    return {
      ...entry,
      referenceAssetId: entry.referenceAssetId || prev.referenceAssetId,
      referenceImageUrl: entry.referenceImageUrl || prev.referenceImageUrl,
      spriteSheetAssetId: entry.spriteSheetAssetId || prev.spriteSheetAssetId,
      spriteSheetUrl: entry.spriteSheetUrl || prev.spriteSheetUrl,
      qcStatus: entry.referenceImageUrl ? 'passed' : prev.qcStatus,
      qcNotes: entry.referenceImageUrl ? ['2D sprite attached & synced'] : prev.qcNotes,
    };
  });
}

export async function regenerateCharacterBibleEntry(
  project: Project,
  charId: string,
  instruction?: string
): Promise<{ project: Project; entry: CharacterBibleEntry; notice?: string }> {
  const plan = project.shotPlan;
  if (!plan?.characters?.length) {
    throw new Error('Generate a Shot Plan or Character Bible before regenerating a character.');
  }
  const chIdx = plan.characters.findIndex((c) => c.id === charId);
  if (chIdx < 0) {
    throw new Error(`Character '${charId}' not found.`);
  }
  const targetChar = plan.characters[chIdx];
  const lock = project.artDirectionLock || createDefaultArtDirectionLock(project.analysis?.eraLabel || 'Period Storyboard', project.analysis?.timeOfDay || 'day');
  const existingBible = project.characterBible?.length ? project.characterBible : syncCharacterBibleWithPlan(project, plan);
  const existingEntry = existingBible.find((b) => b.characterId === charId);
  const nextVisualDescription = instruction?.trim()
    ? `${targetChar.visualDescription || targetChar.role}. Refinement: ${instruction.trim()}`
    : targetChar.visualDescription;

  const updatedChar: CharacterDef = {
    ...targetChar,
    seed: (targetChar.seed || 3) + 11,
    ...(nextVisualDescription ? { visualDescription: nextVisualDescription } : {}),
  };

  let assetId = updatedChar.modelAssetId;
  let imageUrl = updatedChar.modelImageUrl;
  let notice: string | undefined;

  try {
    const res = await generateOrReuseSpriteAsset({
      key: buildCharacterModelAssetKey(updatedChar, project.id),
      assetId: updatedChar.modelAssetId,
      name: updatedChar.name,
      category: 'character',
      description: buildCharacterModelDescription(updatedChar),
      tags: [updatedChar.id, updatedChar.role, ...(updatedChar.aliases || [])],
      aspectRatio: '9:16',
      forceRegenerate: true,
      artLock: lock,
    });
    assetId = res.asset.id;
    imageUrl = res.asset.imageUrl || `/api/assets/${encodeURIComponent(res.asset.id)}/file`;
    updatedChar.modelAssetId = assetId;
    updatedChar.modelImageUrl = imageUrl;
  } catch (err) {
    notice = err instanceof Error ? err.message : String(err);
  }

  const nextCharacters = plan.characters.map((c, i) => (i === chIdx ? updatedChar : c));
  const nextPlan: ShotPlan = { ...plan, characters: nextCharacters };
  const now = new Date().toISOString();

  const updatedEntry: CharacterBibleEntry = {
    characterId: updatedChar.id,
    name: updatedChar.name,
    role: updatedChar.role,
    locked: existingEntry?.locked ?? false,
    canonicalPrompt: `${lock.stylePrompt} Character: ${updatedChar.name} (${updatedChar.role}). ${updatedChar.visualDescription || updatedChar.outfitKey}`,
    referenceAssetId: assetId,
    referenceImageUrl: imageUrl,
    spriteSheetAssetId: assetId ? `${assetId}_sheet` : existingEntry?.spriteSheetAssetId,
    spriteSheetUrl: imageUrl,
    views: existingEntry?.views || ['front', 'side', 'three_quarter', 'back'],
    expressions: existingEntry?.expressions || ['neutral', 'stern', 'shock', 'smile'],
    poses: existingEntry?.poses || ['idle', 'walk_0', 'walk_1', 'walk_2', 'talk', 'react'],
    qcStatus: imageUrl ? 'passed' : 'warning',
    qcNotes: imageUrl
      ? ['2D character asset regenerated under Art Direction Lock']
      : [`Procedural 2D variation seed updated (${updatedChar.seed})${notice ? ` — ${notice.slice(0, 120)}` : ''}`],
    updatedAt: now,
  };

  const nextBible = existingBible.some((b) => b.characterId === charId)
    ? existingBible.map((b) => (b.characterId === charId ? updatedEntry : b))
    : [...existingBible, updatedEntry];

  return {
    project: {
      ...project,
      shotPlan: nextPlan,
      characterBible: nextBible,
      updatedAt: now,
    },
    entry: updatedEntry,
    ...(notice ? { notice } : {}),
  };
}

