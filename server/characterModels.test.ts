import assert from 'node:assert/strict';
import test from 'node:test';
import type { CharacterDef } from '../src/shared/types.ts';
import { buildCharacterModelAssetKey, buildCharacterModelDescription } from '../src/engine/characterModels.ts';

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
