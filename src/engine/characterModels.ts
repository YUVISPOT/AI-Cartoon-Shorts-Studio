import type { CharacterDef } from '../shared/types';

/**
 * Named and fictional identities can reuse one canonical model across projects.
 * Unnamed people are scoped to their project so unrelated workers or farmers
 * never inherit each other's generated face and costume.
 */
export function buildCharacterModelAssetKey(character: CharacterDef, projectId: string): string {
  const identity = String(character?.id || character?.name || 'character').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'character';
  return character.identityType === 'unnamed'
    ? `project_${projectId}_${identity}`
    : `identity_${identity}`;
}

/** Build a detailed prompt from AI-extracted identity and appearance data. */
export function buildCharacterModelDescription(character: CharacterDef): string {
  const outfit = Object.fromEntries(
    Object.entries(character.outfit || {}).filter(([, value]) => value !== undefined && value !== null && value !== false)
  );
  return [
    `Name / identity: ${character.name}.`,
    `Story role: ${character.role}.`,
    character.visualDescription ? `Identity-specific visual description: ${character.visualDescription}.` : '',
    `Keep these detected outfit and appearance traits: ${JSON.stringify(outfit)}.`,
  ].filter(Boolean).join(' ');
}
