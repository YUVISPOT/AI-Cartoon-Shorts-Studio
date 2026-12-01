import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  harmonizeEnvironmentSpec,
  harmonizeProceduralModel,
  hexToRgb,
  resolveArtLockTintDefaults,
  styleSignatureFromLock,
  synthesizeCustomEnvironment,
  synthesizeProceduralModel,
} from './procedural3d';
import {
  analyzeScriptEntities,
  buildProceduralResearchFallback,
  createDefaultArtDirectionLock,
  deriveEnvironmentBlueprints,
  derivePropSpecs,
} from './scriptAnalysis';
import {
  analyzeSentenceVisuals,
  repairShotWithVisualAnalysis,
  validateShotVisualCompleteness,
} from './sceneValidation';
import { extractSceneObjectObstacles } from './worldModules';
import { buildDeterministicShotPlan } from '../../server/research';
import type { ArtDirectionLock, Project, ShotSpec } from '../shared/types';

function makeLock(
  artStyle: ArtDirectionLock['artStyle'],
  paletteHex: string[]
): ArtDirectionLock {
  return {
    locked: true,
    artStyle,
    lineStyle: 'Bold comic ink outlines',
    outlinePx: artStyle === 'noir_ink_cartoon' ? 4 : 3,
    shadingMode: artStyle === 'vintage_cel' ? 'flat_cel' : 'two_tone_painted',
    paletteHex,
    lightingStyle: 'Key + rim',
    proportionPreset: 'storybook_3_5_head',
    stylePrompt: 'Storybook 2D/3D hybrid',
  };
}

describe('procedural3d story item synthesis & style lock', () => {
  it('synthesizes composite 3-12 part 3D models with primary/secondary/accent roles and roughness contrast', () => {
    const artLock = makeLock('2d_cartoon_storybook', ['#1e293b', '#f59e0b', '#e2e8f0', '#b45309']);
    const items = [
      'Blacksmith Forge Hearth',
      'Iron Anvil',
      'Brick Bakery Oven',
      'Steam Locomotive',
      'Brass Telescope',
      'Vintage Espresso Machine',
    ];

    for (const name of items) {
      const spec = synthesizeProceduralModel({
        name,
        description: `Detailed ${name} for story scene`,
        eraNotes: '1890s storybook workshop',
        artLock,
      });

      assert.ok(spec.parts.length >= 3 && spec.parts.length <= 12, `${name} part count=${spec.parts.length}`);
      assert.ok(spec.boundsHalfW > 0.15, `${name} boundsHalfW`);
      assert.ok(spec.boundsHalfD > 0.15, `${name} boundsHalfD`);
      assert.ok(spec.boundsHeight > 0.25, `${name} boundsHeight`);

      const roles = new Set(spec.parts.map((p) => p.role));
      assert.ok(roles.has('primary'), `${name} has primary role`);
      assert.ok(roles.has('secondary') || roles.has('accent'), `${name} has supporting roles`);

      const roughnessVals = spec.parts.map((p) => p.roughness ?? 0.65);
      const rSpread = Math.max(...roughnessVals) - Math.min(...roughnessVals);
      assert.ok(rSpread >= 0.25, `${name} material roughness contrast ${rSpread.toFixed(2)} >= 0.25`);
    }
  });

  it('adapts 3D model & environment palettes consistently across ArtDirectionLock presets', () => {
    const storybook = makeLock('2d_cartoon_storybook', ['#1d4ed8', '#f59e0b', '#fef3c7', '#475569']);
    const noir = makeLock('noir_ink_cartoon', ['#0f172a', '#64748b', '#cbd5e1', '#1e293b']);
    const vintage = makeLock('vintage_cel', ['#7c2d12', '#d97706', '#f5e6c8', '#3f6212']);

    const base = synthesizeProceduralModel({
      name: 'Brick Bakery Oven',
      description: 'Warm brick oven with copper chimney',
      artLock: storybook,
    });
    const noirSpec = harmonizeProceduralModel(base, noir);
    const vintageSpec = harmonizeProceduralModel(base, vintage);

    assert.notEqual(styleSignatureFromLock(storybook), styleSignatureFromLock(noir));
    assert.notEqual(noirSpec.styleSignature, storybook.stylePrompt);
    assert.equal(noirSpec.parts.length, base.parts.length);
    assert.equal(vintageSpec.parts.length, base.parts.length);

    // Noir desaturates colors toward low chroma compared to storybook
    const avgChroma = (parts: typeof base.parts) =>
      parts.reduce((acc, p) => {
        const [r, g, b] = hexToRgb(p.colorHex);
        return acc + (Math.max(r, g, b) - Math.min(r, g, b));
      }, 0) / parts.length;
    assert.ok(
      avgChroma(noirSpec.parts) < avgChroma(base.parts),
      `Expected noir chroma (${avgChroma(noirSpec.parts).toFixed(1)}) < storybook (${avgChroma(base.parts).toFixed(1)})`
    );

    const noirTint = resolveArtLockTintDefaults(noir, 'day');
    const vintageTint = resolveArtLockTintDefaults(vintage, 'day');
    assert.equal(noirTint.fogTintHex, '#475569');
    assert.ok(noirTint.outlineWeightScale > 1.0);
    assert.ok(vintageTint.terminatorCrispness <= 0.16);
  });

  it('synthesizes script-driven 3D environments and respects specialist biomes', () => {
    const lock = createDefaultArtDirectionLock('1880s Artisan Town', 'day');
    const forgeScript = 'In a stone blacksmith smithy, the smith hammered glowing iron on his anvil beside a roaring forge.';
    const forgeEnv = synthesizeCustomEnvironment({
      title: 'The Village Smithy',
      script: forgeScript,
      biome: 'town_square',
      artLock: lock,
    });
    assert.ok(forgeEnv, 'Expected CustomEnvironmentSpec for blacksmith smithy');
    assert.equal(forgeEnv.settingType, 'indoor_room');
    assert.ok(forgeEnv.landmarks.length >= 2);
    assert.ok(forgeEnv.roomBounds?.hasBackWall);
    assert.ok((forgeEnv.practicalLights?.length ?? 0) >= 1);

    const harmonizedEnv = harmonizeEnvironmentSpec(forgeEnv, makeLock('noir_ink_cartoon', ['#111827', '#94a3b8']));
    assert.equal(harmonizedEnv.landmarks.length, forgeEnv.landmarks.length);
    assert.notEqual(harmonizedEnv.groundColorHex, '');

    // Dedicated outdoor specialist biome stays native when story is outdoor gas station
    const gasEnv = synthesizeCustomEnvironment({
      title: 'Midnight Stop',
      script: 'A patrol car pulled up to the gas station pumps at night.',
      biome: 'highway_gas_station',
      artLock: lock,
    });
    assert.equal(gasEnv, null);
  });

  it('wires custom_3d props through scriptAnalysis, sceneValidation, worldModules, and deterministic ShotPlan', () => {
    const script =
      'Inside the cozy bakery, Baker Clara slid loaves into the brick bakery oven while arranging pastries on the pastry counter.';
    const analysis = analyzeScriptEntities(script, 'Cozy Bakery');
    const importantObjects = analysis.importantObjects ?? [];
    assert.ok(
      importantObjects.some((o) => /oven|counter/i.test(o)),
      `Expected oven/counter in importantObjects: ${importantObjects.join(', ')}`
    );

    const claraChar = {
      id: 'clara',
      name: 'Clara',
      role: 'Baker',
      seed: 1,
      outfitKey: 'villager_worker',
      outfit: { jacket: '#9a3412', pants: '#334155', hat: 'chef' as const },
    };
    const characters = [claraChar];
    const research = buildProceduralResearchFallback(analysis, script, characters);

    const lock = makeLock('2d_cartoon_storybook', ['#7c2d12', '#f59e0b', '#fef3c7', '#334155']);
    const propSpecs = derivePropSpecs(analysis, research, lock);
    assert.ok(propSpecs.some((p) => p.representation === '3d_object' && p.modelSpec && p.modelSpec.parts.length >= 3));

    const blueprints = deriveEnvironmentBlueprints(analysis, [], [], script, research, lock);
    assert.ok(blueprints[0]?.customEnvironment, 'Expected blueprint to include customEnvironment');

    const sentVis = analyzeSentenceVisuals(
      'Baker Clara checked the brick bakery oven and pastry counter.',
      0,
      characters
    );
    assert.ok(
      sentVis.structures.some((p) => p.startsWith('custom_3d:')),
      `Expected custom_3d requirement in structures: ${sentVis.structures.join(', ')}`
    );
    assert.ok(
      sentVis.requiredVisuals.includes('structure:Brick Bakery Oven'),
      `Expected structure:Brick Bakery Oven in requiredVisuals: ${sentVis.requiredVisuals.join(', ')}`
    );

    const emptyShot: ShotSpec = {
      id: 'shot_1',
      index: 0,
      title: 'Oven Check',
      startFrame: 0,
      endFrame: 120,
      narration: 'Clara checked the brick bakery oven.',
      dialogue: '',
      speakerId: 'narrator',
      sceneDescription: 'Inside the cozy bakery beside a brick oven.',
      environment: 'town_square',
      lighting: 'day',
      cameraAngle: 'eye_level',
      shotType: 'medium',
      cameraMovement: 'push_in',
      camStartPos: [0, 2.2, 8.5],
      camStartLook: [0, 1.3, 0],
      camEndPos: [0, 2.0, 7.2],
      camEndLook: [0, 1.3, 0],
      fovStart: 38,
      fovEnd: 36,
      sfxCues: [],
      sceneObjects: [],
      actors: [{ characterId: 'clara', view: 'front', x: -1.5, z: 0.5, mode: 'stand', expression: 'neutral', action: 'interact' }],
    };

    const repaired = repairShotWithVisualAnalysis(emptyShot, sentVis, characters, 'town_square');
    const customObjs = (repaired.sceneObjects || []).filter((o) => o.kind === 'custom_3d');
    assert.ok(customObjs.length >= 1, 'Expected repaired shot to insert custom_3d prop');
    assert.ok(customObjs[0].modelSpec && customObjs[0].modelSpec.parts.length >= 3);
    const distFromActor = Math.hypot(customObjs[0].x - -1.5, customObjs[0].z - 0.5);
    assert.ok(distFromActor < 4, `Expected custom_3d prop anchored near actor (-1.5, 0.5), got (${customObjs[0].x}, ${customObjs[0].z})`);

    const obstacles = extractSceneObjectObstacles(repaired.sceneObjects || []);
    assert.ok(obstacles.length >= 1 && obstacles[0].halfW > 0.2 && obstacles[0].height > 0.3);

    const validation = validateShotVisualCompleteness(repaired, sentVis, characters);
    assert.ok(
      !validation.missing.some((m) => /brick bakery oven/i.test(m)),
      `Unexpected missing oven prop: ${JSON.stringify(validation.missing)}`
    );

    const stubProj: Project = {
      id: 'test-bakery',
      title: 'The Cozy Bakery',
      genre: 'Storybook',
      targetDurationSec: 12,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      stage: 4,
      selectedIdea: null,
      ideas: [],
      script,
      scriptApproved: true,
      visualPlanSummary: '',
      artDirectionLock: lock,
      analysis,
      research,
      propSpecs,
      environmentBlueprints: blueprints,
      audio: {
        mode: 'tts',
        voiceName: 'Zephyr',
        voiceStyle: 'Warm storyteller',
        musicEnabled: true,
        sfxEnabled: true,
        hasVoiceAudio: false,
        hasMixedAudio: false,
        musicMood: 'workshop_tick',
      },
      timing: null,
      shotPlan: null,
      render: {
        state: 'idle',
        stageLabel: 'Idle',
        progress: 0,
        renderedFrames: 0,
        totalFrames: 360,
        etaSeconds: null,
        resolution: '1080x1920',
        hasContactSheet: false,
        hasVideo: false,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const plan = buildDeterministicShotPlan({
      project: stubProj,
      biome: 'town_square',
      musicMood: 'workshop_tick',
    });
    assert.ok(plan.customEnvironment, 'Deterministic shot plan carries customEnvironment');
    assert.ok(plan.artDirectionLock, 'Deterministic shot plan carries artDirectionLock');
    assert.ok(
      Array.isArray(plan.proceduralModels) && plan.proceduralModels.length >= 1,
      'Deterministic shot plan carries proceduralModels registry'
    );
  });

  it('safely handles undefined hex colors, names, and partial specs without throwing on .replace()', () => {
    const rgb = hexToRgb(undefined as unknown as string);
    assert.deepEqual(rgb, [140, 140, 140]);

    const partialModel = harmonizeProceduralModel(
      {
        id: 'partial_model',
        name: undefined as unknown as string,
        category: 'prop',
        description: '',
        styleSignature: 'default',
        boundsHalfW: 0.5,
        boundsHalfD: 0.5,
        boundsHeight: 1.0,
        interaction: 'none',
        parts: [
          {
            id: 'p1',
            role: 'primary',
            shape: 'box',
            position: [0, 0.5, 0],
            dims: [1, 1, 1],
            colorHex: undefined as unknown as string,
            materialClass: 'wood',
            roughness: 0.8,
          },
        ],
      },
      makeLock('2d_cartoon_storybook', ['#112233'])
    );
    assert.ok(partialModel.parts.length >= 3);
    assert.match(partialModel.parts[0].colorHex, /^#[0-9a-f]{6}$/i);

    const partialEnv = harmonizeEnvironmentSpec(
      {
        id: 'partial_env',
        title: 'Partial Room',
        settingType: 'indoor_room',
        groundStyle: 'stone',
        groundColorHex: undefined as unknown as string,
        accentColorHex: undefined as unknown as string,
        landmarks: undefined as unknown as [],
      },
      makeLock('vintage_cel', ['#7c2d12'])
    );
    assert.match(partialEnv.groundColorHex, /^#[0-9a-f]{6}$/i);
    assert.match(partialEnv.accentColorHex, /^#[0-9a-f]{6}$/i);
  });
});
