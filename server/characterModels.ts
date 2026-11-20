import type { CharacterDef, ShotPlan } from '../src/shared/types';
import { isRateLimitError, isZeroQuotaError } from './gemini';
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
      if (isZeroQuotaError(error)) {
        batchHaltedReason =
          'Gemini image model requires a paid-tier API key (free-tier quota limit: 0); retaining animated procedural characters.';
      } else if (isRateLimitError(error)) {
        batchHaltedReason =
          'Gemini image generation rate limit reached; retaining animated procedural characters.';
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
