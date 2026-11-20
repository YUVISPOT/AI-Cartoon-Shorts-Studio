import assert from 'node:assert/strict';
import test from 'node:test';
import type { CharacterDef, ShotPlan } from '../src/shared/types.ts';
import { buildCharacterModelAssetKey, buildCharacterModelDescription } from '../src/engine/characterModels.ts';
import { generateCharacterModelAssets } from './characterModels.ts';

const baseCharacter: CharacterDef = {
  id: 'ada_lovelace',
  name: 'Ada Lovelace',
  role: 'Mathematician and early computing pioneer',
  seed: 3,
  outfitKey: 'scientist',
  outfit: { jacket: '#27364b', pants: '#171f30', hat: 'bonnet', hair: '#241c1b' },
  visualDescription: '19th-century woman with dark curled hair and a period dress',
  identityType: 'named',
};

test('named character model IDs are stable across projects', () => {
  assert.equal(buildCharacterModelAssetKey(baseCharacter, 'project-a'), 'identity_ada_lovelace');
  assert.equal(buildCharacterModelAssetKey(baseCharacter, 'project-b'), 'identity_ada_lovelace');
});

test('unnamed characters are scoped to their project', () => {
  const unnamed = { ...baseCharacter, id: 'unnamed_farmer', name: 'Unnamed Farmer', identityType: 'unnamed' as const };
  assert.equal(buildCharacterModelAssetKey(unnamed, 'project-a'), 'project_project-a_unnamed_farmer');
  assert.notEqual(buildCharacterModelAssetKey(unnamed, 'project-a'), buildCharacterModelAssetKey(unnamed, 'project-b'));
});

test('character model brief retains AI identity details and appearance traits', () => {
  const brief = buildCharacterModelDescription(baseCharacter);
  assert.match(brief, /Ada Lovelace/);
  assert.match(brief, /19th-century woman/);
  assert.match(brief, /#27364b/);
  assert.match(brief, /bonnet/);
});

test('generateCharacterModelAssets short-circuits redundant quota failures while reusing cached models', async () => {
  const chars: CharacterDef[] = [
    { ...baseCharacter, id: 'juan_pujol', name: 'Juan Pujol Garcia' },
    { ...baseCharacter, id: 'british_officer', name: 'British Intelligence Officer' },
    { ...baseCharacter, id: 'german_officer', name: 'German Intelligence Officer' },
    { ...baseCharacter, id: 'cached_hero', name: 'Cached Hero' },
  ];
  const plan: ShotPlan = {
    biome: 'town_square',
    fps: 30,
    totalFrames: 90,
    twistFrame: 45,
    musicMood: 'folk_march',
    characters: chars,
    shots: [],
  };

  let generateCalls = 0;
  const res = await generateCharacterModelAssets(plan, 'proj-quota', {
    isCoolingDown: () => false,
    generateAsset: async () => {
      generateCalls++;
      throw new Error('429 RESOURCE_EXHAUSTED generate_content_free_tier_requests, limit: 0');
    },
    findCachedAsset: async (req) =>
      req.name === 'Cached Hero'
        ? {
            id: 'asset_cached_hero',
            name: 'Cached Hero',
            category: 'character',
            description: 'cached',
            source: 'ai_image',
            imageUrl: '/api/assets/asset_cached_hero/file',
            tags: ['cached'],
          }
        : undefined,
  });

  // Must halt after the very first zero-quota error instead of calling the API 4 times
  assert.equal(generateCalls, 1);
  assert.equal(res.reused, 1);
  assert.equal(res.failed.length, 3);
  assert.equal(res.plan.characters.length, 4);
  assert.equal(res.plan.characters[3].modelAssetId, 'asset_cached_hero');
  assert.match(res.notice || '', /paid-tier/i);
});
