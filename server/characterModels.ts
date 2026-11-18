import type { CharacterDef, ShotPlan } from '../src/shared/types';
import { generateOrReuseSpriteAsset } from './spriteGen';

import { buildCharacterModelAssetKey, buildCharacterModelDescription } from '../src/engine/characterModels';
export { buildCharacterModelAssetKey, buildCharacterModelDescription };

/**
 * Creates each reusable character model using the project's already-configured
 * Gemini image provider. Work is intentionally sequential to avoid bursting the
 * provider's image-generation quota. A failed image leaves the proven procedural
 * character renderer available as a fallback rather than failing the whole video.
 */
export async function generateCharacterModelAssets(
  plan: ShotPlan,
  projectId: string
): Promise<{ plan: ShotPlan; generated: number; reused: number; failed: string[] }> {
  let generated = 0;
  let reused = 0;
  const failed: string[] = [];
  const characters: CharacterDef[] = [];
  const refs = new Map((plan.visualAssets || []).map((asset) => [asset.id, asset]));

  for (const character of plan.characters || []) {
    try {
      const result = await generateOrReuseSpriteAsset({
        key: buildCharacterModelAssetKey(character, projectId),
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
      console.warn(
        `[character-models] Could not generate ${character.name}; retaining animated procedural fallback:`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  return {
    plan: { ...plan, characters, visualAssets: Array.from(refs.values()) },
    generated,
    reused,
    failed,
  };
}
