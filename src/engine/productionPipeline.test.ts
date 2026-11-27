import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeScriptEntities,
  buildProceduralResearchFallback,
  buildProductionBlueprint,
  createDefaultArtDirectionLock,
  deriveEnvironmentBlueprints,
  derivePropSpecs,
  synthesizeInitialCharacterBible,
} from './scriptAnalysis';
import {
  buildHistoricMarchCrowds,
  classifyCrowdScaleFromCount,
  compileInstancedCrowdGroup,
} from './crowdSystem';
import { keyOutCornerMatteRgba, validateSpriteAssetBuffer } from './spriteValidation';
import { compileShotPlanFrameState } from './storyCompiler';
import { buildDeterministicShotPlan } from '../../server/research';
import { syncCharacterBibleWithPlan } from '../../server/characterModels';
import type { Project } from '../shared/types';

const TEST_A_SCRIPT =
  'During a quiet night in 1994, a sheriff arrives at an isolated gas station in a small American town. He notices an old car parked near the entrance. A mysterious person is standing under a flickering streetlight.';

const TEST_B_SCRIPT =
  'Thousands of soldiers marched through the streets of a historic city while civilians watched from both sides of the road.';

function makeStubProject(id: string, title: string, script: string): Project {
  return {
    id,
    title,
    genre: 'Drama',
    targetDurationSec: 18,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: 2,
    selectedIdea: null,
    ideas: [],
    script,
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
}

describe('Script Analysis, Grounded Research Fallback & Blueprint Engine', () => {
  it('detects 1994 night gas station setting, vehicles, props, and cast for Test A', () => {
    const analysis = analyzeScriptEntities(TEST_A_SCRIPT, '1994 Highway Encounter');
    assert.equal(analysis.periodYear, 1994);
    assert.equal(analysis.timeOfDay, 'night');
    assert.equal(analysis.recommendedBiome, 'highway_gas_station');
    assert.ok(analysis.vehicles.includes('car_sedan'));
    assert.ok(analysis.vehicles.includes('police_car'));
    assert.ok(analysis.buildings.includes('gas_station'));
    assert.ok(analysis.keyProps.includes('streetlight'));
    assert.ok(analysis.characters.some((c) => c.id === 'sheriff_lead'));
    assert.ok(analysis.characters.some((c) => c.id === 'mysterious_stranger'));

    const research = buildProceduralResearchFallback(analysis, TEST_A_SCRIPT);
    assert.equal(research.isGrounded, false);
    assert.deepEqual(research.groundingSources, []);
    assert.ok(research.verifiedFacts.length >= 2);
    assert.ok(research.artisticInterpretations.length >= 1);

    const blueprint = buildProductionBlueprint('1994 Highway Encounter', analysis, research);
    assert.equal(blueprint.sceneInfo.recommendedBiome, 'highway_gas_station');
    assert.equal(blueprint.sceneInfo.timeOfDay, 'night');

    const props = derivePropSpecs(analysis, research);
    assert.ok(props.some((p) => p.objectKind === 'car_sedan' && p.representation === '3d_object'));
    assert.ok(props.some((p) => p.objectKind === 'gas_station' && p.representation === '3d_object'));

    const envBlueprints = deriveEnvironmentBlueprints(analysis);
    assert.equal(envBlueprints[0]?.biome, 'highway_gas_station');
  });

  it('detects historic street marching army and dual sidewalk crowds for Test B without <=24 cap', () => {
    const analysis = analyzeScriptEntities(TEST_B_SCRIPT, 'Historic Parade');
    assert.equal(analysis.recommendedBiome, 'historic_street');
    assert.ok(analysis.buildings.includes('historic_building'));
    assert.equal(analysis.crowdRequirements.length, 3);
    const totalReq = analysis.crowdRequirements.reduce((s, r) => s + r.recommendedCount, 0);
    assert.ok(totalReq > 150, `Expected >150 total crowd units, got ${totalReq}`);
  });
});

describe('Scalable GPU-Instanced 2D Crowd System', () => {
  it('classifies scales accurately and compiles 120 soldiers + 80 civilians uncapped', () => {
    assert.equal(classifyCrowdScaleFromCount(1), 'single');
    assert.equal(classifyCrowdScaleFromCount(2), 'pair');
    assert.equal(classifyCrowdScaleFromCount(8), 'small_group');
    assert.equal(classifyCrowdScaleFromCount(36), 'crowd');
    assert.equal(classifyCrowdScaleFromCount(120), 'army');
    assert.equal(classifyCrowdScaleFromCount(300), 'massive_gathering');

    const crowds = buildHistoricMarchCrowds(0);
    const total = crowds.reduce((sum, c) => sum + c.count, 0);
    assert.equal(total, 200);

    const compiledSoldiers = compileInstancedCrowdGroup(crowds[0], 0, 45, 0, 30, 'historic_street', 0);
    assert.equal(compiledSoldiers.members.length, 120);
    assert.ok(compiledSoldiers.members.every((m) => Math.abs(m.x) <= 4.65), 'Soldiers stay inside carriageway bounds');

    const compiledLeft = compileInstancedCrowdGroup(crowds[1], 1, 45, 0, 30, 'historic_street', 0);
    const compiledRight = compileInstancedCrowdGroup(crowds[2], 2, 45, 0, 30, 'historic_street', 0);
    assert.equal(compiledLeft.members.length, 40);
    assert.equal(compiledRight.members.length, 40);
    assert.ok(compiledLeft.members.every((m) => m.x < -4.65 && m.mirror === 1), 'Left sidewalk faces center road');
    assert.ok(compiledRight.members.every((m) => m.x > 4.65 && m.mirror === -1), 'Right sidewalk faces center road');
  });
});

describe('Sprite Alpha QC & Corner Matte Keying', () => {
  it('validates minimal PNG header dimensions and alpha flags', () => {
    const fakePng = new Uint8Array(64);
    fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    // width=512 (0x200), height=512 (0x200), colorType=6 (RGBA)
    fakePng[18] = 0x02;
    fakePng[22] = 0x02;
    fakePng[25] = 6;
    const qc = validateSpriteAssetBuffer(fakePng, 'image/png');
    assert.equal(qc.valid, true);
    assert.equal(qc.width, 512);
    assert.equal(qc.height, 512);
    assert.equal(qc.hasAlphaTransparency, true);
  });

  it('flood-fills corner white/checkerboard matte pixels without erasing dark inner character core', () => {
    const w = 6;
    const h = 6;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 250;
      rgba[i * 4 + 1] = 250;
      rgba[i * 4 + 2] = 250;
      rgba[i * 4 + 3] = 255;
    }
    // Center 2x2 dark sprite core
    for (const [x, y] of [[2, 2], [3, 2], [2, 3], [3, 3]]) {
      const o = (y * w + x) * 4;
      rgba[o] = 30;
      rgba[o + 1] = 40;
      rgba[o + 2] = 55;
      rgba[o + 3] = 255;
    }
    const res = keyOutCornerMatteRgba(rgba, w, h);
    assert.equal(res.keyedPixels, 32);
    assert.equal(rgba[(2 * w + 2) * 4 + 3], 255);
    assert.equal(rgba[3], 0);
  });
});

describe('Deterministic Shot Plan & Frame Compilation for Test A and Test B', () => {
  it('compiles Test A with gas station, cars, flickering streetlight pulse, and 2D Sheriff + Stranger', () => {
    const proj = makeStubProject('proj-test-a', '1994 Highway Encounter', TEST_A_SCRIPT);
    const plan = buildDeterministicShotPlan({ project: proj });
    assert.equal(plan.biome, 'highway_gas_station');
    assert.equal(plan.rigMode, '2d');

    const artLock = createDefaultArtDirectionLock('1994', 'night');
    const bible = synthesizeInitialCharacterBible(plan.characters, artLock);
    assert.ok(bible.some((b) => /sheriff/i.test(b.name)));
    const synced = syncCharacterBibleWithPlan({ ...proj, characterBible: bible }, plan);
    assert.equal(synced.length, bible.length);

    const frameA = compileShotPlanFrameState(plan, 10, null);
    const frameB = compileShotPlanFrameState(plan, 22, null);
    const kinds = new Set((frameA.sceneObjects ?? []).map((o) => o.kind));
    assert.ok(kinds.has('gas_station'));
    assert.ok(kinds.has('fuel_pump'));
    assert.ok(kinds.has('car_sedan'));
    assert.ok(kinds.has('police_car'));
    assert.ok(kinds.has('streetlight'));

    const lampA = (frameA.sceneObjects ?? []).find((o) => o.kind === 'streetlight');
    const lampB = (frameB.sceneObjects ?? []).find((o) => o.kind === 'streetlight');
    assert.ok(lampA?.flicker);
    assert.notEqual(lampA?.openProgress, lampB?.openProgress);
  });

  it('compiles Test B with GPU instanced marching soldiers and sidewalk civilians', () => {
    const proj = makeStubProject('proj-test-b', 'Historic Parade', TEST_B_SCRIPT);
    const plan = buildDeterministicShotPlan({ project: proj });
    assert.equal(plan.biome, 'historic_street');

    const frame = compileShotPlanFrameState(plan, 40, null);
    assert.ok(frame.instancedCrowds && frame.instancedCrowds.length === 3);
    const totalMembers = frame.instancedCrowds!.reduce((s, g) => s + g.members.length, 0);
    assert.equal(totalMembers, 200);
    assert.ok((frame.sceneObjects ?? []).some((o) => o.kind === 'streetlight'));
  });
});
