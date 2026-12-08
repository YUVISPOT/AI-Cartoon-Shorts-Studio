import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { GenerateContentResponse } from '@google/genai';
import { buildMyProject } from '../scripts/my-plan';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import {
  buildDeclarativeEiffelTowerJson,
  validateGeneratedPropJson,
} from '../src/engine/generatedPropSchema';
import { runLayerADeterministicChecks } from '../src/engine/previewQaLayerA';
import type { Project, ShotPlan } from '../src/shared/types';
import {
  acceptGeneratedPropInProject,
  applyGeneratedPropToProject,
  buildDeclarativePropPrompt,
  generateDeclarativeProp,
  getPropModelId,
  type PropGeneratorAiClient,
} from './propGenerator';

const tempDirs: string[] = [];

async function makeTempCacheDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prop-gen-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeTestProject(): Project {
  const proj = JSON.parse(JSON.stringify(buildMyProject())) as Project;
  proj.id = 'proj-prop-test';
  proj.propSpecs = [];
  proj.geminiBudgets = { propGenCalls: 0, propGenLimit: 20 };
  if (proj.shotPlan?.shots[0]) {
    proj.shotPlan.shots[0].sceneObjects = [];
  }
  return proj;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Server Prop Generator (mock Gemini, disk cache, fallback, budget, immutability)', () => {
  it('uses env model ID, validates declarative JSON, caches to disk by prompt hash, and skips second API call', async () => {
    const cacheDir = await makeTempCacheDir();
    const prevModel = process.env.GEMINI_PROP_MODEL;
    process.env.GEMINI_PROP_MODEL = 'gemini-mock-prop-model';

    let callCount = 0;
    let lastRequestedModel = '';
    const mockAi: PropGeneratorAiClient = {
      models: {
        generateContent: async (params) => {
          callCount++;
          lastRequestedModel = String(params.model || '');
          return {
            text: JSON.stringify(buildDeclarativeEiffelTowerJson()),
          } as unknown as GenerateContentResponse;
        },
      },
    };

    try {
      assert.equal(getPropModelId(), 'gemini-mock-prop-model');

      const project = makeTestProject();
      const first = await generateDeclarativeProp({
        name: 'Iron Observatory Tower',
        eraNotes: '1925 Paris',
        category: 'structure',
        cacheDir,
        aiClient: mockAi,
        project,
      });

      assert.equal(callCount, 1);
      assert.equal(lastRequestedModel, 'gemini-mock-prop-model');
      assert.equal(first.cached, false);
      assert.equal(first.fallbackUsed, false);
      assert.equal(first.budgetExceeded, false);
      assert.equal(first.budgetUsed, 1);
      assert.equal(first.propSpec.objectKind, 'generated_prop');
      assert.ok(first.modelSpec);
      assert.equal(first.modelSpec!.parts.length, 24);

      const diskFile = path.join(cacheDir, `${first.promptHash}.json`);
      assert.equal(fsSync.existsSync(diskFile), true, 'Expected SHA-256 prompt cache file on disk');
      assert.ok(globalAssetLibrary.getAsset(first.assetId), 'Expected generated_prop registered in globalAssetLibrary');

      // Second identical call should hit disk cache with zero additional Gemini calls
      const projectAfterFirst = applyGeneratedPropToProject(project, first, { attachToShotIndex: 0 });
      const second = await generateDeclarativeProp({
        name: 'Iron Observatory Tower',
        eraNotes: '1925 Paris',
        category: 'structure',
        cacheDir,
        aiClient: mockAi,
        project: projectAfterFirst,
      });

      assert.equal(second.cached, true);
      assert.equal(callCount, 1);
      assert.equal(second.assetId, first.assetId);
      assert.equal(second.budgetUsed, 1);

      // Narration, script, audio, and phrase timing must NEVER be changed
      assert.equal(projectAfterFirst.script, project.script);
      assert.deepEqual(projectAfterFirst.timing, project.timing);
      assert.deepEqual(projectAfterFirst.audio, project.audio);
      assert.equal(projectAfterFirst.shotPlan?.shots[0].narration, project.shotPlan?.shots[0].narration);
      assert.equal(projectAfterFirst.shotPlan?.shots[0].startFrame, project.shotPlan?.shots[0].startFrame);
      assert.equal(projectAfterFirst.shotPlan?.shots[0].endFrame, project.shotPlan?.shots[0].endFrame);
      assert.equal(
        projectAfterFirst.shotPlan?.shots[0].sceneObjects?.some((o) => o.kind === 'generated_prop' && o.assetId === first.assetId),
        true
      );
    } finally {
      if (prevModel === undefined) delete process.env.GEMINI_PROP_MODEL;
      else process.env.GEMINI_PROP_MODEL = prevModel;
    }
  });

  it('falls back cleanly when GEMINI_API_KEY is missing or Gemini returns 429 quota error', async () => {
    const cacheDir = await makeTempCacheDir();
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    try {
      const noKeyRes = await generateDeclarativeProp({
        name: 'Victorian Printing Press',
        eraNotes: '1890 London workshop',
        cacheDir,
      });
      assert.equal(noKeyRes.fallbackUsed, true);
      assert.equal(noKeyRes.propSpec.objectKind, 'generated_prop');
      assert.ok(noKeyRes.modelSpec && noKeyRes.modelSpec.parts.length >= 3);

      const quotaFailAi: PropGeneratorAiClient = {
        models: {
          generateContent: async () => {
            throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded');
          },
        },
      };

      const quotaRes = await generateDeclarativeProp({
        name: '18th Century Guillotine',
        eraNotes: '1793 Paris square',
        cacheDir,
        aiClient: quotaFailAi,
      });
    assert.equal(quotaRes.fallbackUsed, true);
    assert.ok(quotaRes.reason?.includes('429'));
    assert.ok(quotaRes.modelSpec && quotaRes.modelSpec.parts.length >= 3);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
  });

  it('enforces per-project call budget and updates accepted state across project and disk cache', async () => {
    const cacheDir = await makeTempCacheDir();
    let callCount = 0;
    const mockAi: PropGeneratorAiClient = {
      models: {
        generateContent: async () => {
          callCount++;
          return {
            text: JSON.stringify({
              name: 'Brass Telegraph Key',
              category: 'prop',
              description: 'Vintage brass telegraph key mounted on mahogany plinth.',
              inkOutline: true,
              parts: [
                { id: 'base', role: 'primary', shape: 'rounded_box', position: [0, 0.1, 0], dims: [0.5, 0.2, 0.7], colorHex: '#6b4226', materialClass: 'wood' },
                { id: 'arm', role: 'secondary', shape: 'box', position: [0, 0.26, 0], dims: [0.1, 0.08, 0.52], colorHex: '#d4af37', materialClass: 'copper' },
                { id: 'knob', role: 'accent', shape: 'cylinder', position: [0, 0.34, 0.2], dims: [0.09, 0.08, 0.09], colorHex: '#1f2937', materialClass: 'iron' },
              ],
            }),
          } as unknown as GenerateContentResponse;
        },
      },
    };

    let project = makeTestProject();
    project.geminiBudgets = { propGenCalls: 0, propGenLimit: 1 };

    // Call 1 consumes budget 1/1
    const first = await generateDeclarativeProp({
      name: 'Brass Telegraph Key',
      cacheDir,
      aiClient: mockAi,
      project,
    });
    assert.equal(callCount, 1);
    assert.equal(first.budgetExceeded, false);
    assert.equal(first.budgetUsed, 1);
    project = applyGeneratedPropToProject(project, first, { attachToShotIndex: 0 });

    // Call 2 for a different prop hits budgetLimit=1 and uses procedural fallback without calling Gemini
    const second = await generateDeclarativeProp({
      name: 'Copper Gramophone',
      cacheDir,
      aiClient: mockAi,
      project,
    });
    assert.equal(callCount, 1, 'Expected Gemini NOT to be called once per-project budget is exhausted');
    assert.equal(second.budgetExceeded, true);
    assert.equal(second.fallbackUsed, true);
    assert.ok(second.modelSpec && second.modelSpec.parts.length >= 3);

    // Accept the generated prop and verify project + disk cache updated
    const acceptedProject = await acceptGeneratedPropInProject(project, first.assetId, cacheDir);
    assert.equal(acceptedProject.propSpecs?.[0]?.accepted, true);
    assert.equal(acceptedProject.shotPlan?.proceduralModels?.[0]?.accepted, true);
    assert.equal(acceptedProject.shotPlan?.shots[0]?.sceneObjects?.[0]?.modelSpec?.accepted, true);

    const diskJson = JSON.parse(await fs.readFile(path.join(cacheDir, `${first.promptHash}.json`), 'utf8'));
    assert.equal(diskJson.accepted, true);
  });

  it('documents shape dims, coordinate rules, and includes valid worked lighthouse & market stall JSON examples in the prompt', () => {
    const prompt = buildDeclarativePropPrompt({
      name: 'Harbor Bell',
      description: 'Cast bronze harbor bell',
      category: 'prop',
    });

    assert.ok(prompt.includes('[width, height, depth]'));
    assert.ok(prompt.includes('[topRadius, height, bottomRadius]'));
    assert.ok(prompt.includes('[radius, height, radius]'));
    assert.ok(prompt.includes('[radius, radius, radius]'));
    assert.ok(prompt.includes('[radius, tubeRadius, segments]'));
    assert.ok(/position.*centre/i.test(prompt));
    assert.ok(/y is up/i.test(prompt));
    assert.ok(/radians/i.test(prompt));
    assert.ok(/y\s*=\s*0/i.test(prompt));

    const lines = prompt.split('\n');
    const jsonLines = lines.filter((line) => line.trim().startsWith('{') && line.trim().endsWith('}'));
    assert.equal(jsonLines.length, 2, 'Expected two worked JSON examples (lighthouse and market stall)');

    for (const jsonLine of jsonLines) {
      const check = validateGeneratedPropJson(jsonLine);
      assert.equal(check.ok, true, `Worked prompt example failed validation: ${check.errors.join('; ')}`);
    }
    assert.ok(jsonLines[0].includes('Coastal Lighthouse'));
    assert.ok(jsonLines[1].includes('Canvas Market Stall'));
  });

  it('retries once by feeding validator errors back to Gemini before succeeding or falling back', async () => {
    const cacheDir = await makeTempCacheDir();
    const promptsSeen: string[] = [];
    const retryMockAi: PropGeneratorAiClient = {
      models: {
        generateContent: async (params) => {
          promptsSeen.push(String(params.contents || ''));
          if (promptsSeen.length === 1) {
            return {
              text: JSON.stringify({
                name: 'Broken Pedestal',
                category: 'prop',
                description: 'Bad first attempt',
                parts: [
                  {
                    id: 'bad_part',
                    role: 'primary',
                    shape: 'unknown_prism',
                    position: [999, 0, 0],
                    colorHex: 'invalid-color',
                    materialClass: 'stone',
                  },
                ],
              }),
            } as unknown as GenerateContentResponse;
          }
          return {
            text: JSON.stringify({
              name: 'Carved Stone Pedestal',
              category: 'prop',
              description: 'Repaired stone pedestal with bronze plaque.',
              inkOutline: true,
              parts: [
                { id: 'base', role: 'primary', shape: 'box', position: [0, 0.25, 0], dims: [0.8, 0.5, 0.8], colorHex: '#6b7280', materialClass: 'stone' },
                { id: 'column', role: 'secondary', shape: 'cylinder', position: [0, 0.75, 0], dims: [0.28, 0.5], colorHex: '#9ca3af', materialClass: 'stone' },
                { id: 'plaque', role: 'accent', shape: 'rounded_box', position: [0, 0.85, 0.28], dims: [0.35, 0.2, 0.05], colorHex: '#b45309', materialClass: 'copper' },
              ],
            }),
          } as unknown as GenerateContentResponse;
        },
      },
    };

    const res = await generateDeclarativeProp({
      name: 'Carved Stone Pedestal',
      category: 'prop',
      cacheDir,
      aiClient: retryMockAi,
    });

    assert.equal(promptsSeen.length, 2, 'Expected exactly 1 retry after first validation failure');
    assert.ok(promptsSeen[1].includes('failed validation'), 'Expected retry prompt to include validation feedback');
    assert.ok(promptsSeen[1].includes('unknown_prism') || promptsSeen[1].includes('invalid'), 'Expected retry prompt to include validator error details');
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.budgetUsed, 2);
    assert.ok(res.modelSpec);
    assert.equal(res.modelSpec!.parts.find((p) => p.id === 'column')?.dims?.length, 3);
  });

  it('uses built-in kinds (eiffel_tower, train, hotel_facade) instead of generating and attaches safely to realEiffelPlan shot 1', async () => {
    const cacheDir = await makeTempCacheDir();
    let callCount = 0;
    const guardAi: PropGeneratorAiClient = {
      models: {
        generateContent: async () => {
          callCount++;
          return {
            text: JSON.stringify({
              name: 'Harbor Lighthouse',
              category: 'structure',
              description: 'Beacon tower',
              parts: [
                { id: 'base', role: 'primary', shape: 'cylinder', position: [0, 1, 0], dims: [2, 2, 2.4], colorHex: '#7c7f85', materialClass: 'stone' },
                { id: 'shaft', role: 'primary', shape: 'cylinder', position: [0, 8, 0], dims: [1.1, 12, 1.8], colorHex: '#f8fafc', materialClass: 'plaster' },
                { id: 'roof', role: 'secondary', shape: 'cone', position: [0, 15, 0], dims: [1.3, 2], colorHex: '#b91c1c', materialClass: 'copper' },
              ],
            }),
          } as unknown as GenerateContentResponse;
        },
      },
    };

    const eiffelRes = await generateDeclarativeProp({ name: 'Eiffel Tower', cacheDir, aiClient: guardAi });
    const trainRes = await generateDeclarativeProp({ name: 'Steam Locomotive', description: 'Vintage express train', cacheDir, aiClient: guardAi });
    const hotelRes = await generateDeclarativeProp({ name: 'Grand Hotel', cacheDir, aiClient: guardAi });

    assert.equal(callCount, 0, 'Built-in kinds must not call Gemini prop generator');
    assert.equal(eiffelRes.builtinKind, 'eiffel_tower');
    assert.equal(eiffelRes.propSpec.objectKind, 'eiffel_tower');
    assert.equal(trainRes.builtinKind, 'train');
    assert.equal(trainRes.propSpec.objectKind, 'train');
    assert.equal(hotelRes.builtinKind, 'hotel_facade');
    assert.equal(hotelRes.propSpec.objectKind, 'hotel_facade');

    // Attach a generated lighthouse landmark to Shot 1 of the real Eiffel fixture and verify zero FACE_HIDDEN / WALL_DOMINATES_FRAME
    const realPlan = JSON.parse(
      fsSync.readFileSync(new URL('../src/engine/fixtures/realEiffelPlan.json', import.meta.url), 'utf8')
    ) as ShotPlan;
    const project = makeTestProject();
    project.shotPlan = realPlan;

    const lighthouseRes = await generateDeclarativeProp({
      name: 'Harbor Lighthouse',
      category: 'structure',
      cacheDir,
      aiClient: guardAi,
      project,
    });
    assert.equal(callCount, 1);
    const updated = applyGeneratedPropToProject(project, lighthouseRes, { attachToShotIndex: 0 });
    const report = runLayerADeterministicChecks(updated.shotPlan!);
    const badShot1 = report.issues.filter(
      (i) => i.shotIndex === 0 && (i.code === 'FACE_HIDDEN' || i.code === 'WALL_DOMINATES_FRAME')
    );
    assert.equal(badShot1.length, 0, `Expected no FACE_HIDDEN or WALL_DOMINATES_FRAME on shot 1: ${JSON.stringify(badShot1)}`);
  });
});
