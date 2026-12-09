import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AssetLibraryStore,
  buildStableAssetId,
  globalAssetLibrary,
} from './assetLibrary.ts';
import {
  analyzeScriptSentences,
  analyzeSentenceVisuals,
  ensurePlanCompleteness,
  recommendBiomeFromScript,
  repairShotWithVisualAnalysis,
  validateShotVisualCompleteness,
} from './sceneValidation.ts';
import {
  compileShotPlanFrameForShotIndex,
  compileShotPlanFrameState,
  findActiveShotForFrame,
  resolveTransitionAtFrame,
} from './storyCompiler.ts';
import {
  createMountainManDemoProject,
  createPigWarDemoProject,
  PIG_WAR_SCRIPT,
} from '../shared/demoProject.ts';
import { sanitizeShotSpec } from './sceneSanitizer.ts';
import { reconcileShotPlanResult } from '../../server/gemini.ts';
import { analyzeAndPlanProject, buildDeterministicShotPlan } from '../../server/research.ts';
import { generateOrReuseSpriteAsset } from '../../server/spriteGen.ts';
import type { Project, ShotPlan } from '../shared/types.ts';

const PIG_WAR_SENTENCES = PIG_WAR_SCRIPT.split(/(?<=[.!?])\s+/)
  .map((s) => s.trim())
  .filter(Boolean);


test('scene actor matching resolves AI-provided aliases to the same character ID', () => {
  const character = {
    id: 'jensen_huang',
    name: 'Jensen Huang',
    role: 'Technology executive',
    seed: 1,
    outfitKey: 'modern_tech_executive',
    outfit: { jacket: '#111827', pants: '#1f2937', hat: 'hair' as const },
    aliases: ['NVIDIA CEO', 'Jensen'],
  };
  const analysis = analyzeSentenceVisuals('The NVIDIA CEO addressed the audience.', 0, [character]);
  assert.ok(analysis.charactersNeeded.includes('jensen_huang'));
});

test('Sentence-level visual analyzer extracts subjects, quantities, firearms, ships, camps, and pronouns', () => {
  assert.equal(recommendBiomeFromScript(PIG_WAR_SCRIPT), 'island_coast');
  assert.equal(
    recommendBiomeFromScript('A knight guarded the stone castle gate with a sword.'),
    'castle_cliff'
  );

  // Use grouped phrase windows matching the 7-beat story structure
  const phrases = [
    'In eighteen fifty-nine, America and Britain nearly went to war over a pig.',
    "It wandered into an American farmer's potato patch, and he shot it.",
    'The pig belonged to a British company. Both nations claimed the island.',
    'Soldiers arrived. Then warships. Then more soldiers.',
    'For twelve years, two armies camped on one island, glaring at each other.',
    'In the end, a German emperor settled it with a signature.',
    'And the only casualty of the whole war? The pig.',
  ];

  const analyses = analyzeScriptSentences(phrases);
  assert.equal(analyses.length, 7);

  // Beat 2: farmer shooting pig (pronoun "it" resolves to pig) in potato patch
  assert.ok(analyses[1].animals.includes('pig'));
  assert.ok(analyses[1].subjects.includes('farmer'));
  assert.ok(analyses[1].structures.includes('potato_patch'));
  assert.ok(analyses[1].props.includes('rifle'));
  assert.ok(analyses[1].actions.some((a) => a.action === 'shoot' && a.target === 'pig'));

  // Beat 4: soldiers & warships
  assert.ok(analyses[3].vehicles.includes('warship'));
  assert.ok(analyses[3].minVehicleCount >= 2);
  assert.ok(analyses[3].minActorCount >= 5);
  assert.equal(analyses[3].cameraFraming, 'wide');

  // Beat 5: two armies + camps
  assert.equal(analyses[4].quantity, 'army');
  assert.ok(analyses[4].minActorCount >= 10);
  assert.ok(analyses[4].requiredVisuals.includes('crowd:two_armies'));
  assert.ok(analyses[4].structures.includes('tent'));

  // Beat 6: German emperor + signature + desk/document
  assert.ok(analyses[5].subjects.includes('emperor'));
  assert.ok(analyses[5].props.includes('document'));
  assert.ok(analyses[5].structures.includes('desk'));
  assert.ok(analyses[5].actions.some((a) => a.action === 'sign'));

  // General-purpose quantity test: singular vs plural vs army on unrelated story
  const genAnalyses = analyzeScriptSentences([
    'A soldier guarded the wooden bridge alone.',
    'Soon, soldiers arrived along the river bank.',
  ]);
  assert.equal(genAnalyses[0].quantity, 'single');
  assert.equal(genAnalyses[1].quantity, 'crowd');
  assert.ok(genAnalyses[1].minActorCount >= 5);

  // Verify standalone pronoun resolution across consecutive individual sentences too
  const splitAnalyses = analyzeScriptSentences(PIG_WAR_SENTENCES);
  assert.ok(splitAnalyses[1].animals.includes('pig'));
  assert.ok(splitAnalyses[1].actions.some((a) => a.action === 'shoot' && a.target === 'pig'));
});

test('Completeness validation rejects incomplete shots and passes after repairShotWithVisualAnalysis / ensurePlanCompleteness', () => {
  const brokenPlan: ShotPlan = {
    biome: 'island_coast',
    fps: 30,
    totalFrames: 420,
    twistFrame: 240,
    musicMood: 'brass_parade',
    usesMountainManDemo: false,
    characters: [
      {
        id: 'farmer_joe',
        name: 'American Farmer',
        role: 'Farmer',
        seed: 4,
        outfitKey: 'detective',
        outfit: { jacket: '#9e825a', pants: '#453b31', hat: 'cap' },
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        title: 'Shooting',
        startFrame: 0,
        endFrame: 90,
        narration: "It wandered into an American farmer's potato patch, and he shot it.",
        sceneDescription: 'Farmer stands idle.',
        environment: 'island_coast',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'static',
        camStartPos: [0, 2, 14],
        camStartLook: [0, 1.2, 8],
        camEndPos: [0, 2, 14],
        camEndLook: [0, 1.2, 8],
        fovStart: 40,
        fovEnd: 40,
        // Broken: no pig, no rifle, no shoot action, no flash, no potato patch
        actors: [{ characterId: 'farmer_joe', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'neutral' }],
        sfxCues: [],
      },
      {
        id: 'shot_2',
        index: 1,
        title: 'Warships',
        startFrame: 90,
        endFrame: 180,
        narration: 'Soldiers arrived. Then warships. Then more soldiers.',
        sceneDescription: 'Two guys standing.',
        environment: 'island_coast',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'static',
        camStartPos: [0, 2, 12],
        camStartLook: [0, 1.2, 8],
        camEndPos: [0, 2, 12],
        camEndLook: [0, 1.2, 8],
        fovStart: 40,
        fovEnd: 40,
        // Broken: no warships, only 1 actor, camera too close
        actors: [{ characterId: 'farmer_joe', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'neutral' }],
        sfxCues: [],
      },
      {
        id: 'shot_3',
        index: 2,
        title: 'Two Armies',
        startFrame: 180,
        endFrame: 270,
        narration: 'For twelve years, two armies camped on one island, glaring at each other.',
        sceneDescription: 'Soldier standing.',
        environment: 'island_coast',
        lighting: 'golden',
        cameraAngle: 'Medium',
        cameraMovement: 'static',
        camStartPos: [0, 2, 14],
        camStartLook: [0, 1.2, 8],
        camEndPos: [0, 2, 14],
        camEndLook: [0, 1.2, 8],
        fovStart: 40,
        fovEnd: 40,
        actors: [{ characterId: 'farmer_joe', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'stern' }],
        sfxCues: [],
      },
      {
        id: 'shot_4',
        index: 3,
        title: 'Emperor',
        startFrame: 270,
        endFrame: 420,
        narration: 'In the end, a German emperor settled it with a signature.',
        sceneDescription: 'Random man.',
        environment: 'island_coast',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'static',
        camStartPos: [0, 2, 14],
        camStartLook: [0, 1.2, 8],
        camEndPos: [0, 2, 14],
        camEndLook: [0, 1.2, 8],
        fovStart: 40,
        fovEnd: 40,
        // Broken: no emperor, no desk, no document
        actors: [{ characterId: 'farmer_joe', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'neutral' }],
        sfxCues: [],
      },
    ],
  };

  // Validate broken shots fail cleanly with diagnostic reasons
  const preAnalyses = analyzeScriptSentences(
    brokenPlan.shots.map((s) => s.narration),
    brokenPlan.characters
  );
  // Seed pig context from a quick precursor check for standalone validation test
  const shot1Check = validateShotVisualCompleteness(brokenPlan.shots[0], preAnalyses[0], brokenPlan.characters);
  assert.equal(shot1Check.valid, false);
  assert.ok(shot1Check.missing.some((m) => /firearm/i.test(m)));

  const shot2Check = validateShotVisualCompleteness(brokenPlan.shots[1], preAnalyses[1], brokenPlan.characters);
  assert.equal(shot2Check.valid, false);
  assert.ok(shot2Check.missing.some((m) => /ship\/boat/i.test(m)));
  assert.ok(shot2Check.missing.some((m) => /army\/crowd/i.test(m)));

  const shot3Check = validateShotVisualCompleteness(brokenPlan.shots[2], preAnalyses[2], brokenPlan.characters);
  assert.equal(shot3Check.valid, false);
  assert.ok(shot3Check.missing.some((m) => /two distinct opposing army/i.test(m)));

  const shot4Check = validateShotVisualCompleteness(brokenPlan.shots[3], preAnalyses[3], brokenPlan.characters);
  assert.equal(shot4Check.valid, false);
  assert.ok(shot4Check.missing.some((m) => /royal\/emperor/i.test(m)));
  assert.ok(shot4Check.missing.some((m) => /desk/i.test(m)));

  // Repair full plan via ensurePlanCompleteness
  const repaired = ensurePlanCompleteness(brokenPlan);

  // Re-validate every shot passes!
  const postAnalyses = analyzeScriptSentences(
    repaired.shots.map((s) => s.narration),
    repaired.characters
  );
  for (let i = 0; i < repaired.shots.length; i++) {
    const res = validateShotVisualCompleteness(repaired.shots[i], postAnalyses[i], repaired.characters);
    assert.equal(res.valid, true, `Shot ${i} failed post-repair validation: ${res.missing.join('; ')}`);
  }

  // Verify Emperor was synthesized with crown
  const emp = repaired.characters.find((c) => c.outfit.hat === 'crown');
  assert.ok(emp, 'Emperor character with crown must be synthesized');

  // Verify direct single-shot repair helper works cleanly
  const singleFixed = repairShotWithVisualAnalysis(
    brokenPlan.shots[1],
    preAnalyses[1],
    brokenPlan.characters,
    'island_coast'
  );
  assert.ok((singleFixed.sceneObjects || []).filter((o) => o.kind === 'warship').length >= 2);
});

test('Asset library deterministic IDs, reuse without duplication, plan collection, and honest AI error without API key', async () => {
  const store = new AssetLibraryStore();
  const id1 = buildStableAssetId('prop', '19th Century Rifle!');
  const id2 = buildStableAssetId('prop', '19th century rifle');
  assert.equal(id1, id2);
  assert.equal(id1, 'asset_prop_19th_century_rifle');

  const first = store.registerOrReuse('cannon_field', () => ({
    name: 'Field Cannon',
    category: 'prop',
    description: 'Cast iron field cannon',
    source: 'procedural',
    tags: ['cannon_field', 'artillery'],
  }));
  assert.equal(first.reused, false);

  const second = store.registerOrReuse('cannon_field', () => ({
    name: 'Field Cannon Duplicate',
    category: 'prop',
    description: 'Should not create duplicate',
    source: 'procedural',
    tags: ['cannon_field'],
  }));
  assert.equal(second.reused, true);
  assert.equal(second.asset.id, first.asset.id);

  const pigProject = createPigWarDemoProject();
  const refs = globalAssetLibrary.collectAssetsForPlan(pigProject.shotPlan!);
  assert.ok(refs.some((r) => r.category === 'animal' && /pig/i.test(r.name)));
  assert.ok(refs.some((r) => r.id === 'asset_warship'));
  assert.ok(refs.some((r) => r.id === 'asset_potato_patch'));
  assert.ok(refs.some((r) => r.id === 'asset_military_tent'));
  assert.ok(refs.some((r) => r.id === 'asset_desk'));

  // Honest error reporting when GEMINI_API_KEY is absent
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(
      () =>
        generateOrReuseSpriteAsset({
          name: 'Vintage Wooden Crate',
          category: 'prop',
          description: 'Weathered timber cargo crate',
          forceRegenerate: true,
        }),
      /GEMINI_API_KEY is not configured/
    );
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('compileShotPlanFrameState renders aiming farmer with muzzle flash, warships, expanded two armies, and emperor desk', () => {
  const pigProject = createPigWarDemoProject();
  const plan = pigProject.shotPlan!;

  // Shot 2 (frames 180..390): farmer aiming rifle downward at pig + flash at start + tracer/impact FX + camera shake + potato_patch
  const fsShoot0 = compileShotPlanFrameState(plan, 180, pigProject.timing);
  const fsShootStart = compileShotPlanFrameState(plan, 182, pigProject.timing);
  const fsShootSettled = compileShotPlanFrameState(plan, 195, pigProject.timing);
  const farmer = fsShootStart.actors.find((a) => a.id.startsWith('farmer_joe'));
  const pigPreHit = fsShoot0.actors.find((a) => a.id.startsWith('pig_character'));
  const pigHit = fsShootStart.actors.find((a) => a.id.startsWith('pig_character'));
  assert.ok(farmer && pigPreHit && pigHit);
  assert.equal(farmer.kind, 'side');
  assert.equal(farmer.opts.action, 'shoot');
  assert.equal(farmer.opts.rifle, true);
  assert.equal(farmer.opts.flash, true);
  assert.ok(
    typeof farmer.opts.aimSlope === 'number' && farmer.opts.aimSlope > 0.05,
    `Expected positive downward aimSlope toward pig (>0.05), got ${farmer.opts.aimSlope}`
  );
  // Pig starts strolling (walk in side view) before impact (f=180), then transitions to fall/shock at impact (f=182)
  assert.equal(pigPreHit.opts.mode, 'walk');
  assert.equal(pigHit.opts.mode, 'fall');
  // Tracer/impact/muzzle FX are anchored along barrel-to-pig height above terrain ground, never floating sky burst_scene
  const shotTracer = (fsShoot0.fx || []).find((fx) => fx.id === 'shot_tracer_0');
  const hitBurst = (fsShootStart.fx || []).find((fx) => fx.id === 'hit_burst_0');
  const hitPuff = (fsShootStart.fx || []).find((fx) => fx.id === 'hit_puff_0');
  const muzzleSmoke = (fsShootStart.fx || []).find((fx) => fx.id === 'muzzle_smoke_0');
  assert.ok(shotTracer && hitBurst && hitPuff && muzzleSmoke);
  // Island ground around z=8.4 is ~1.5m; sky burst_scene used ground + 2.55 (~4.1m), whereas gun/pig FX stay <= ~2.5m
  assert.ok(hitBurst.pos[1] < 2.6 && hitPuff.pos[1] < 2.6 && shotTracer.pos[1] < 2.6 && muzzleSmoke.pos[1] < 2.6);
  assert.ok(!(fsShootStart.fx || []).some((fx) => fx.id === 'burst_scene'), 'Sky starburst should be suppressed for gunshot shots');
  // Impact camera shake shifts roll & look on impact frames compared to settled frame
  assert.ok(
    Math.abs(fsShootStart.cam.roll || 0) > 0.5 && Math.abs(fsShootSettled.cam.roll || 0) < 0.05,
    `Expected impact cam.roll shake at f=182 (got ${fsShootStart.cam.roll}) decaying by f=195 (got ${fsShootSettled.cam.roll})`
  );
  // Farmer at x=-1.55 aiming at pig at x=1.35 -> positive X direction, potato_patch behind action
  assert.ok(farmer.dir && farmer.dir[0] > 0.9, `Expected farmer dirX toward pig (>0.9), got ${farmer.dir?.[0]}`);
  const patchObj = (fsShootStart.sceneObjects || []).find((o) => o.kind === 'potato_patch');
  assert.ok(patchObj && patchObj.z < 8, `Expected potato_patch behind shooting line (z < 8), got z=${patchObj?.z}`);

  // Narrator-only shots & animals must NEVER animate talkMouth; only human actors with spoken dialogue animate mouths
  const fsNarrator1 = compileShotPlanFrameState(plan, 30, pigProject.timing);
  for (const act of fsNarrator1.actors) {
    assert.equal(act.opts.talkMouth, undefined, `Expected narrator-only actor ${act.id} to stay silent`);
  }
  const fsPigClose = compileShotPlanFrameState(plan, 1200, pigProject.timing);
  const closePig = fsPigClose.actors.find((a) => a.id.startsWith('pig_character'));
  assert.ok(closePig);
  assert.equal(closePig.opts.talkMouth, undefined, 'Expected pig never to animate speaking mouth');

  const dialoguePlan = structuredClone(plan);
  dialoguePlan.shots[0] = {
    ...dialoguePlan.shots[0],
    dialogue: '"Get out of my potato patch!"',
    speakerId: 'farmer_joe',
  };
  const fsWithDialogue = compileShotPlanFrameState(dialoguePlan, 30, pigProject.timing);
  const speakingFarmer = fsWithDialogue.actors.find((a) => a.id.startsWith('farmer_joe'));
  const silentPig = fsWithDialogue.actors.find((a) => a.id.startsWith('pig_character'));
  assert.ok(speakingFarmer?.opts.talkMouth, 'Expected human speaker with dialogue to animate talkMouth');
  assert.equal(silentPig?.opts.talkMouth, undefined, 'Expected pig to remain silent even when co-present in dialogue shot');

  // Shot 4 (frames 570..810): 3 separated warships in open sea with broadside rotY + elevated camera + expanded arriving soldiers
  const fsShips = compileShotPlanFrameState(plan, 650, pigProject.timing);
  assert.equal(fsShips.biome, 'island_coast');
  const warships = (fsShips.sceneObjects || []).filter((o) => o.kind === 'warship');
  assert.ok(warships.length >= 2);
  assert.ok(warships.every((w) => w.y === 0.05 && w.z <= -32 && Math.abs(w.x) <= 10.5 && Math.abs(w.rotY || 0) >= 0.75));
  for (let i = 0; i < warships.length; i++) {
    for (let j = i + 1; j < warships.length; j++) {
      const sep = Math.hypot(warships[i].x - warships[j].x, warships[i].z - warships[j].z);
      assert.ok(sep >= 14, `Expected warships ${i} and ${j} separated >= 14m, got ${sep.toFixed(1)}m`);
    }
  }
  assert.ok(fsShips.cam.pos[1] >= 10.5, `Expected elevated coastal warship camera y >= 10.5, got ${fsShips.cam.pos[1]}`);
  assert.ok(fsShips.actors.length >= 10, `Expected >=10 expanded soldiers+leads, got ${fsShips.actors.length}`);

  // Shot 5 (frames 810..1050): two opposing armies (American blue + British redcoat) + tents within 9:16 width
  const fsArmies = compileShotPlanFrameState(plan, 900, pigProject.timing);
  assert.ok(fsArmies.actors.length >= 12);
  const usSoldiers = fsArmies.actors.filter((a) => a.outfitKey === 'american');
  const ukSoldiers = fsArmies.actors.filter((a) => a.outfitKey === 'british');
  assert.ok(usSoldiers.length >= 5);
  assert.ok(ukSoldiers.length >= 5);
  assert.notEqual(usSoldiers[0].outfit.jacket, ukSoldiers[0].outfit.jacket);
  assert.ok(fsArmies.actors.every((a) => Math.abs(a.pos[0]) <= 5.8), 'Expected opposing armies compacted within 9:16 horizontal bounds');
  assert.ok((fsArmies.sceneObjects || []).filter((o) => o.kind === 'tent').length >= 4);

  // Shot 6 (frames 1050..1170): German emperor at desk signing document without additive glow washout
  const fsEmperor = compileShotPlanFrameState(plan, 1100, pigProject.timing);
  const emperor = fsEmperor.actors.find((a) => a.id.startsWith('german_emperor'));
  assert.ok(emperor);
  assert.equal(emperor.outfit.hat, 'crown');
  assert.equal(emperor.opts.prop, 'document');
  assert.equal(emperor.opts.action, 'sign');
  assert.ok((fsEmperor.sceneObjects || []).some((o) => o.kind === 'desk'));
  assert.equal((fsEmperor.fx || []).length, 0, 'Expected no additive glow washout on Emperor close-up');
});

test('reconcileShotPlanResult automatically repairs incomplete AI output and preserves Mountain Man demo flag', () => {
  const reconciled = reconcileShotPlanResult({
    raw: {
      recommendedBiome: 'island_coast',
      twistFrame: 270,
      characters: [
        { id: 'farmer', name: 'American Farmer', role: 'Farmer', presetId: 'detective' },
        { id: 'pig', name: 'The Pig', role: 'Animal', presetId: 'pig', appearance: { species: 'pig' } },
      ],
      shots: [
        {
          index: 0,
          title: 'Over a pig',
          sceneDescription: 'Dispute starts.',
          lighting: 'day',
          cameraAngle: 'Wide',
          cameraMovement: 'push_in',
          camStartPos: [0, 3, 20],
          camStartLook: [0, 1.3, 8],
          camEndPos: [0, 2.5, 16],
          camEndLook: [0, 1.3, 8],
          fovStart: 40,
          fovEnd: 38,
          actors: [{ characterId: 'farmer', view: 'front', x: -1, z: 8, mode: 'stand', expression: 'stern' }],
          sfxCues: [],
        },
        {
          index: 1,
          title: 'Shot it',
          sceneDescription: 'Farmer shoots pig.',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'static',
          camStartPos: [0, 2, 14],
          camStartLook: [0, 1.2, 8],
          camEndPos: [0, 2, 14],
          camEndLook: [0, 1.2, 8],
          fovStart: 40,
          fovEnd: 40,
          // Incomplete AI response: omitted rifle, omitted pig actor, omitted potato_patch
          actors: [{ characterId: 'farmer', view: 'front', x: -1, z: 8, mode: 'stand', expression: 'neutral' }],
          sfxCues: [],
        },
        {
          index: 2,
          title: 'Two armies',
          sceneDescription: 'Two armies camp.',
          lighting: 'golden',
          cameraAngle: 'Wide',
          cameraMovement: 'static',
          camStartPos: [0, 2, 14],
          camStartLook: [0, 1.2, 8],
          camEndPos: [0, 2, 14],
          camEndLook: [0, 1.2, 8],
          fovStart: 40,
          fovEnd: 40,
          // Incomplete AI response: 1 soldier instead of 2 armies + tents
          actors: [{ characterId: 'farmer', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'stern' }],
          sfxCues: [],
        },
        {
          index: 3,
          title: 'Warships',
          sceneDescription: 'Ships arrive.',
          lighting: 'day',
          cameraAngle: 'Wide',
          cameraMovement: 'static',
          camStartPos: [0, 2, 14],
          camStartLook: [0, 1.2, 8],
          camEndPos: [0, 2, 14],
          camEndLook: [0, 1.2, 8],
          fovStart: 40,
          fovEnd: 40,
          actors: [{ characterId: 'farmer', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'stern' }],
          sfxCues: [],
        },
        {
          index: 4,
          title: 'German Emperor',
          sceneDescription: 'Emperor signs.',
          lighting: 'morning',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [0, 2, 14],
          camStartLook: [0, 1.2, 8],
          camEndPos: [0, 2, 12],
          camEndLook: [0, 1.2, 8],
          fovStart: 38,
          fovEnd: 36,
          // Incomplete AI response: omitted emperor character & desk
          actors: [{ characterId: 'farmer', view: 'front', x: 0, z: 8, mode: 'stand', expression: 'neutral' }],
          sfxCues: [],
        },
      ],
    },
    existingCharacters: [],
    preserveExistingCharacters: false,
    phraseWindows: [
      { index: 0, text: 'In eighteen fifty-nine, America and Britain nearly went to war over a pig.', startFrame: 0, endFrame: 90 },
      { index: 1, text: "It wandered into an American farmer's potato patch, and he shot it.", startFrame: 90, endFrame: 180 },
      { index: 2, text: 'For twelve years, two armies camped on one island, glaring at each other.', startFrame: 180, endFrame: 270 },
      { index: 3, text: 'Soldiers arrived. Then warships. Then more soldiers.', startFrame: 270, endFrame: 360 },
      { index: 4, text: 'In the end, a German emperor settled it with a signature.', startFrame: 360, endFrame: 450 },
    ],
    chosenBiome: 'island_coast',
    musicMood: 'brass_parade',
  });

  // Shot 1 (potato patch + shooting) repaired cleanly
  assert.equal(reconciled.shots[1].flashAtStart, true);
  assert.ok(reconciled.shots[1].actors.some((a) => a.prop === 'rifle' && a.action === 'shoot' && a.view === 'side'));
  assert.ok(reconciled.shots[1].actors.some((a) => a.characterId === 'pig'));
  assert.ok((reconciled.shots[1].sceneObjects || []).some((o) => o.kind === 'potato_patch'));

  // Shot 2 (two armies) repaired cleanly
  assert.equal(reconciled.shots[2].crowds?.length, 2);
  assert.ok((reconciled.shots[2].sceneObjects || []).filter((o) => o.kind === 'tent').length >= 2);

  // Shot 3 (warships + soldiers) repaired cleanly
  assert.ok((reconciled.shots[3].sceneObjects || []).filter((o) => o.kind === 'warship').length >= 2);
  assert.ok((reconciled.shots[3].crowds || []).reduce((s, c) => s + c.count, 0) >= 5);

  // Shot 4 (German emperor + desk + document) repaired cleanly
  const empChar = reconciled.characters.find((c) => c.outfit.hat === 'crown');
  assert.ok(empChar);
  assert.ok(reconciled.shots[4].actors.some((a) => a.characterId === empChar.id && a.prop === 'document' && a.action === 'sign'));
  assert.ok((reconciled.shots[4].sceneObjects || []).some((o) => o.kind === 'desk'));

  // Visual assets collected on ShotPlan
  assert.ok((reconciled.visualAssets || []).length >= 5);

  // Mountain Man demo remains untouched and flagged
  const mmDemo = createMountainManDemoProject();
  assert.equal(mmDemo.shotPlan?.usesMountainManDemo, true);
  assert.equal(mmDemo.shotPlan?.shots.length, 12);
  const mmFrame = compileShotPlanFrameState(mmDemo.shotPlan!, 10, mmDemo.timing);
  assert.equal(mmFrame.biome, 'mountain_village');
  assert.ok(mmFrame.actors.length >= 1);
});

test('Stop-word character names ("The Pig") do not leak into unrelated sentences, gaps never flash shots[last], and transitions blend smoothly without overlap', () => {
  const pigWarChars = [
    {
      id: 'pig',
      name: 'The Pig',
      role: 'British-owned pig',
      seed: 3,
      outfitKey: 'pig',
      outfit: { species: 'pig' as const, skin: '#f7b0be', jacket: '#f4a7b9', hat: 'none' as const },
    },
    {
      id: 'american_farmer',
      name: 'American Farmer',
      role: 'Potato farmer',
      seed: 10,
      outfitKey: 'manjhi_y',
      outfit: { hat: 'hair' as const },
    },
    {
      id: 'american_officer',
      name: 'American Officer',
      role: 'American commander',
      seed: 24,
      outfitKey: 'officer',
      outfit: { hat: 'shako_tall' as const },
    },
  ];

  const analyses = analyzeScriptSentences(
    [
      'In eighteen fifty-nine,',
      "It wandered into an American farmer's potato patch,",
      'Both nations claimed the island.',
      'In the end,',
      'And the only casualty of the whole war?',
      'The pig.',
    ],
    pigWarChars
  );

  assert.equal(analyses[1].charactersNeeded.includes('american_officer'), false, 'American farmer must not match American Officer');
  assert.equal(analyses[2].charactersNeeded.includes('pig'), false, '"Both nations claimed the island." must not match "The" from "The Pig"');
  assert.equal(analyses[3].charactersNeeded.includes('pig'), false, '"In the end," must not match "The" from "The Pig"');
  assert.equal(analyses[4].charactersNeeded.includes('pig'), false, '"And the only casualty..." must not match "The" from "The Pig"');
  assert.equal(analyses[5].charactersNeeded.includes('pig'), true, '"The pig." must explicitly match "pig"');

  // Verify gapped shot plan holds previous shot across gaps instead of jumping to final "The pig." shot
  const baseDemo = createPigWarDemoProject().shotPlan!;
  const gappedPlan: ShotPlan = {
    ...baseDemo,
    shots: [
      { ...baseDemo.shots[0], id: 'shot_1', startFrame: 8, endFrame: 56 },
      { ...baseDemo.shots[1], id: 'shot_2', startFrame: 63, endFrame: 189 },
      { ...baseDemo.shots[4], id: 'shot_3', startFrame: 210, endFrame: 291 },
      { ...baseDemo.shots[6], id: 'shot_last_pig', startFrame: 320, endFrame: 350, isTwist: true },
    ],
    totalFrames: 350,
  };

  assert.equal(findActiveShotForFrame(gappedPlan.shots, 0).shot.id, 'shot_1');
  assert.equal(findActiveShotForFrame(gappedPlan.shots, 58).shot.id, 'shot_1');
  assert.equal(findActiveShotForFrame(gappedPlan.shots, 195).shot.id, 'shot_2');
  assert.equal(compileShotPlanFrameState(gappedPlan, 58).shot, 'shot_1');
  assert.equal(compileShotPlanFrameState(gappedPlan, 195).shot, 'shot_2');

  // Verify smooth transitions exist cleanly around shot boundaries and remain strictly ordered & non-overlapping
  const baseShotsNoFlash: ShotPlan = {
    ...gappedPlan,
    shots: [
      { ...baseDemo.shots[0], id: 'shot_1', startFrame: 8, endFrame: 56, flashAtStart: false, isTwist: false },
      { ...baseDemo.shots[2], id: 'shot_2', startFrame: 63, endFrame: 189, flashAtStart: false, isTwist: false },
      { ...baseDemo.shots[4], id: 'shot_3', startFrame: 210, endFrame: 291, flashAtStart: false, isTwist: false },
      { ...baseDemo.shots[6], id: 'shot_last_pig', startFrame: 320, endFrame: 350, isTwist: true },
    ],
  };

  const alphas: number[] = [];
  for (let f = 55; f <= 70; f++) {
    const tr = resolveTransitionAtFrame(baseShotsNoFlash, f);
    if (tr) {
      assert.equal(tr.prevIndex, 0);
      assert.equal(tr.nextIndex, 1);
      assert.ok(tr.alpha > 0 && tr.alpha < 1);
      alphas.push(tr.alpha);
    }
  }
  assert.ok(alphas.length >= 8, `Expected smooth multi-frame narrative transition window, got ${alphas.length} frames`);
  for (let i = 1; i < alphas.length; i++) {
    assert.ok(alphas[i] > alphas[i - 1], 'Transition alpha must strictly increase across transition frames');
  }
  assert.equal(resolveTransitionAtFrame(baseShotsNoFlash, 25), null);
  assert.notEqual(
    compileShotPlanFrameForShotIndex(baseShotsNoFlash, 0, 62).shot,
    compileShotPlanFrameForShotIndex(baseShotsNoFlash, 1, 62).shot
  );
});

test('Stages landmark scene objects (eiffel_tower, train, hotel_facade) and caps whip blur to <=6 frames without blurring close-up frame 0', () => {
  const analyses = analyzeScriptSentences([
    'In 1925, Victor Lustig stood before the Eiffel Tower in Paris.',
    'He invited six dealers to a fancy hotel.',
    'He fled by train to Vienna.',
  ]);
  assert.ok(analyses[0].structures.includes('eiffel_tower'));
  assert.ok(analyses[1].structures.includes('hotel_facade'));
  assert.ok(analyses[2].structures.includes('train'));

  const baseDemo = createPigWarDemoProject().shotPlan!;
  const whipPlan: ShotPlan = {
    ...baseDemo,
    shots: [
      { ...baseDemo.shots[0], id: 's0', index: 0, startFrame: 0, endFrame: 100, cameraMovement: 'whip_dramatic', transition: 'whip' },
      { ...baseDemo.shots[1], id: 's1', index: 1, startFrame: 100, endFrame: 200, shotType: 'closeup', cameraAngle: 'Close-up', transition: 'whip' },
    ],
    totalFrames: 200,
  };
  let whipFrames = 0;
  for (let f = 90; f <= 115; f++) {
    const tr = resolveTransitionAtFrame(whipPlan, f);
    if (tr && tr.mode === 'whip') whipFrames++;
  }
  assert.ok(whipFrames > 0 && whipFrames <= 6, `Expected 1..6 whip blur frames, got ${whipFrames}`);
  assert.equal(resolveTransitionAtFrame(whipPlan, 100), null, 'Frame 0 of close-up must never be blurred by whip transition');
});

test('Pasted civilian historic script auto-detects historic_street without fake soldiers, synthesizes title/summary, stages period props/crowds/SFX, and frames cameras at comfortable eye height', async () => {
  const EIFFEL_PASTED =
    'In 1925, a smooth con man named Victor Lustig read a Paris newspaper saying the Eiffel Tower needed expensive repairs. ' +
    'Armed with forged government papers, he invited six scrap dealers to a luxury hotel meeting. ' +
    'A greedy dealer named Andre Poisson handed over a huge cash bribe to buy the landmark. ' +
    'Lustig fled by train to Vienna before anyone alerted the police.';

  assert.equal(recommendBiomeFromScript(EIFFEL_PASTED), 'historic_street');

  const baseProj: Project = {
    id: 'pasted-eiffel-test',
    title: 'Auto-Produced Short',
    genre: 'Custom Script',
    targetDurationSec: 25,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: 2,
    selectedIdea: null,
    ideas: [],
    script: EIFFEL_PASTED,
    scriptApproved: true,
    visualPlanSummary: '',
    audio: {
      mode: 'tts',
      voiceName: 'Charon',
      voiceStyle: 'Cinematic narrator',
      musicEnabled: true,
      sfxEnabled: true,
      musicMood: 'mystery_box',
      hasVoiceAudio: false,
      hasMixedAudio: false,
    },
    timing: null,
    shotPlan: null,
    render: {
      state: 'idle',
      stageLabel: 'Idle',
      progress: 0,
      renderedFrames: 0,
      totalFrames: 0,
      etaSeconds: null,
      resolution: '1080x1920',
      hasContactSheet: false,
      hasVideo: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  };

  const analyzed = await analyzeAndPlanProject(baseProj, { skipRemoteResearch: true });
  assert.equal(analyzed.analysis?.recommendedBiome, 'historic_street');
  assert.notEqual(analyzed.title, 'Auto-Produced Short');
  assert.ok(analyzed.visualPlanSummary.trim().length > 30, 'Expected synthesized visualPlanSummary for pasted script');
  assert.ok(analyzed.analysis?.characters.some((c) => /victor lustig/i.test(c.name)));
  assert.ok(analyzed.analysis?.characters.some((c) => /andre poisson/i.test(c.name)));

  const detPlan = buildDeterministicShotPlan({ project: analyzed, biome: 'auto' });
  assert.equal(detPlan.biome, 'historic_street');
  // Non-military historic_street story must NOT inject 120 marching soldiers or lead rifles
  const hasSoldierCrowds = detPlan.shots.some((s) => (s.crowds || []).some((c) => c.role === 'soldier'));
  assert.equal(hasSoldierCrowds, false, 'Civilian Paris story must not receive marching army crowds');
  assert.equal(
    detPlan.shots.some((s) => s.actors.some((a) => a.prop === 'rifle' || a.mode === 'march')),
    false,
    'Civilian lead must not march with a rifle'
  );

  // Sparse AI plan with missing crowds/props/SFX/monochrome lighting gets repaired & diversified cleanly
  const sparseReconciled = reconcileShotPlanResult({
    raw: {
      recommendedBiome: 'historic_street',
      twistFrame: 220,
      characters: [
        { id: 'victor_lustig', name: 'Victor Lustig', role: 'Con Man', presetId: 'mysterious_stranger' },
        { id: 'andre_poisson', name: 'Andre Poisson', role: 'Scrap Dealer', presetId: 'townsfolk_m' },
      ],
      shots: [
        {
          index: 0,
          title: 'Paris Newspaper',
          sceneDescription: 'Lustig reads the Paris newspaper near the Eiffel Tower.',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [2.2, 0.85, 8],
          camStartLook: [0, 0.9, 3],
          camEndPos: [2.0, 0.85, 7],
          camEndLook: [0, 0.9, 3],
          fovStart: 42,
          fovEnd: 40,
          actors: [{ characterId: 'victor_lustig', view: 'front', x: 0, z: 3, mode: 'stand', expression: 'calm' }],
          sfxCues: [],
        },
        {
          index: 1,
          title: 'Six Scrap Dealers',
          sceneDescription: 'With forged government papers, he greets six scrap dealers at a hotel.',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [2.2, 0.85, 8],
          camStartLook: [0, 0.9, 3],
          camEndPos: [2.0, 0.85, 7],
          camEndLook: [0, 0.9, 3],
          fovStart: 42,
          fovEnd: 40,
          actors: [{ characterId: 'victor_lustig', view: 'front', x: 0, z: 3, mode: 'stand', expression: 'smile' }],
          sfxCues: [],
        },
        {
          index: 2,
          title: 'Secret Bribe',
          sceneDescription: 'Poisson pays a cash bribe.',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [2.2, 0.85, 8],
          camStartLook: [0, 0.9, 3],
          camEndPos: [2.0, 0.85, 7],
          camEndLook: [0, 0.9, 3],
          fovStart: 42,
          fovEnd: 40,
          actors: [
            { characterId: 'victor_lustig', view: 'front', x: -0.9, z: 3, mode: 'stand', expression: 'smile' },
            { characterId: 'andre_poisson', view: 'front', x: 0.9, z: 3.1, mode: 'stand', expression: 'worried' },
          ],
          sfxCues: [],
        },
        {
          index: 3,
          title: 'Train Escape',
          sceneDescription: 'He escaped by train to Vienna as police checked the papers.',
          lighting: 'day',
          cameraAngle: 'Medium',
          cameraMovement: 'push_in',
          camStartPos: [2.2, 0.85, 8],
          camStartLook: [0, 0.9, 3],
          camEndPos: [2.0, 0.85, 7],
          camEndLook: [0, 0.9, 3],
          fovStart: 42,
          fovEnd: 40,
          actors: [{ characterId: 'victor_lustig', view: 'front', x: 0, z: 3, mode: 'walk', expression: 'grin' }],
          sfxCues: [],
        },
      ],
    },
    existingCharacters: [],
    preserveExistingCharacters: false,
    phraseWindows: [
      { index: 0, text: 'In 1925, Victor Lustig read a Paris newspaper by the Eiffel Tower.', startFrame: 0, endFrame: 90 },
      { index: 1, text: 'With forged papers, he invited six scrap dealers to a luxury hotel.', startFrame: 90, endFrame: 180 },
      { index: 2, text: 'Andre Poisson paid a cash bribe to buy the tower.', startFrame: 180, endFrame: 270 },
      { index: 3, text: 'Lustig fled by train to Vienna before police arrived.', startFrame: 270, endFrame: 360 },
    ],
    chosenBiome: 'historic_street',
    musicMood: 'mystery_box',
  });

  // Props, crowds, and SFX synthesized reliably
  assert.ok(sparseReconciled.shots[0].sceneObjects?.some((o) => o.kind === 'newspaper'));
  assert.ok(sparseReconciled.shots[0].sceneObjects?.some((o) => o.kind === 'eiffel_tower'));
  assert.ok(sparseReconciled.shots[1].crowds?.some((c) => c.role === 'civilian' && c.count >= 6));
  assert.ok(sparseReconciled.shots[1].sceneObjects?.some((o) => o.kind === 'desk' || o.kind === 'hotel_facade'));
  assert.ok(sparseReconciled.shots[2].sceneObjects?.some((o) => o.kind === 'crate'));
  assert.ok(sparseReconciled.shots[3].sceneObjects?.some((o) => o.kind === 'train'));
  assert.ok(sparseReconciled.shots[3].sceneObjects?.some((o) => o.kind === 'train_track'));
  for (const sh of sparseReconciled.shots) {
    assert.ok(sh.sfxCues.length >= 1, `Expected motivated sfxCue on shot ${sh.id}`);
    const minCamY = sh.actors[0]?.mode === 'sit' ? 0.9 : 1.0;
    assert.ok(sh.camStartPos[1] >= minCamY, `Expected human eye/chest camera height >= ${minCamY}m, got ${sh.camStartPos[1]} on ${sh.id}`);
  }
  const uniqueLighting = new Set(sparseReconciled.shots.map((s) => s.lighting));
  assert.ok(uniqueLighting.size >= 2, 'Expected monochrome all-day plan to gain mood lighting variety');
});

test('sanitizeShotSpec keeps non-wide conversation actors cohesive on same plaza side clear of town_square fountain', () => {
  const chars = createPigWarDemoProject().shotPlan!.characters.slice(0, 2);
  const splitShot = sanitizeShotSpec(
    {
      id: 'plaza_chat',
      index: 0,
      title: 'Plaza Chat',
      startFrame: 0,
      endFrame: 90,
      narration: 'Two characters talk in the square.',
      sceneDescription: 'Two characters talk near the fountain.',
      environment: 'town_square',
      lighting: 'day',
      shotType: 'two_shot',
      cameraAngle: 'Two Shot',
      cameraMovement: 'push_in',
      camStartPos: [2.4, 2.0, 18],
      camStartLook: [0, 1.3, 12],
      camEndPos: [2.0, 1.9, 17],
      camEndLook: [0, 1.3, 12],
      fovStart: 40,
      fovEnd: 38,
      actors: [
        { characterId: chars[0].id, view: 'front', x: 0, z: 12.6, mode: 'stand', expression: 'calm' },
        { characterId: chars[1].id, view: 'front', x: 1.2, z: 4.5, mode: 'stand', expression: 'neutral' },
      ],
      sfxCues: [],
    },
    chars,
    'town_square'
  );
  const sep = Math.hypot(splitShot.actors[1].x - splitShot.actors[0].x, splitShot.actors[1].z - splitShot.actors[0].z);
  assert.ok(sep <= 4.5, `Expected town_square actors grouped on same plaza side (<=4.5m), got ${sep.toFixed(2)}m`);
  assert.ok(splitShot.camStartPos[1] <= 8.6, `Expected bounded camera height without catapult, got ${splitShot.camStartPos[1]}`);
});


