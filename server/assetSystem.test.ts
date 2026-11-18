import assert from 'node:assert/strict';
import test from 'node:test';
import { globalAssetLibrary, type VisualAssetDef } from '../src/engine/assetLibrary.ts';
import { createPigWarDemoProject } from '../src/shared/demoProject.ts';

test('AI Sprite and Visual Asset Generation System', () => {
  const pig = globalAssetLibrary.getAsset('asset_pig');
  const rifle = globalAssetLibrary.getAsset('asset_rifle');
  const warship = globalAssetLibrary.getAsset('asset_warship');
  const tent = globalAssetLibrary.getAsset('asset_military_tent');
  const doc = globalAssetLibrary.getAsset('asset_emperor_doc');

  assert.ok(pig, 'pig asset must exist');
  assert.equal(pig?.category, 'animal');
  assert.ok(rifle, 'rifle asset must exist');
  assert.ok(rifle?.tags.includes('rifle'));
  assert.ok(warship, 'warship asset must exist');
  assert.equal(warship?.category, 'vehicle');
  assert.ok(tent, 'tent asset must exist');
  assert.ok(doc, 'doc asset must exist');
});

test('Asset registration and reuse', () => {
  const customAsset: VisualAssetDef = {
    id: 'asset_custom_canon',
    name: 'Historical Cannon',
    category: 'prop',
    description: 'Bronze field cannon with iron wheels',
    tags: ['cannon', 'artillery', 'prop'],
  };
  globalAssetLibrary.registerAsset(customAsset);

  const retrieved = globalAssetLibrary.getAsset('asset_custom_canon');
  assert.ok(retrieved);
  assert.equal(retrieved?.name, 'Historical Cannon');

  const searchResults = globalAssetLibrary.findAssetsByTag('artillery');
  assert.ok(searchResults.length > 0);
  assert.equal(searchResults[0].id, 'asset_custom_canon');
});

test('Pig War acceptance test staging contains required visual elements', () => {
  const project = createPigWarDemoProject();
  assert.equal(project.title, 'The Pig War of 1859');
  assert.equal(project.shotPlan?.shots.length, 7);

  const shots = project.shotPlan!.shots;

  // Shot 2: farmer with rifle shooting pig in potato patch
  const shot2 = shots[1];
  assert.equal(shot2.flashAtStart, true);
  assert.ok(shot2.actors.some((a) => a.prop === 'rifle'));
  assert.ok(shot2.actors.some((a) => a.characterId === 'pig_character'));

  // Shot 4: warships & soldiers
  const shot4 = shots[3];
  assert.ok(shot4.sceneDescription.toLowerCase().includes('warships'));

  // Shot 5: two armies camped on one island
  const shot5 = shots[4];
  assert.ok(shot5.sceneDescription.toLowerCase().includes('military camps'));

  // Shot 6: german emperor with signature document
  const shot6 = shots[5];
  assert.ok(shot6.actors.some((a) => a.prop === 'document'));
});
