import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { GenerateContentResponse } from '@google/genai';
import { buildMyProject } from '../scripts/my-plan';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import { buildDeclarativeEiffelTowerJson } from '../src/engine/generatedPropSchema';
import type { Project } from '../src/shared/types';
import {
  acceptGeneratedPropInProject,
  applyGeneratedPropToProject,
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
        name: 'Eiffel Tower',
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
      assert.equal(first.modelSpec.parts.length, 24);

      const diskFile = path.join(cacheDir, `${first.promptHash}.json`);
      assert.equal(fsSync.existsSync(diskFile), true, 'Expected SHA-256 prompt cache file on disk');
      assert.ok(globalAssetLibrary.getAsset(first.assetId), 'Expected generated_prop registered in globalAssetLibrary');

      // Second identical call should hit disk cache with zero additional Gemini calls
      const projectAfterFirst = applyGeneratedPropToProject(project, first, { attachToShotIndex: 0 });
      const second = await generateDeclarativeProp({
        name: 'Eiffel Tower',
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
      assert.ok(noKeyRes.modelSpec.parts.length >= 3);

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
      assert.ok(quotaRes.modelSpec.parts.length >= 3);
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
    assert.ok(second.modelSpec.parts.length >= 3);

    // Accept the generated prop and verify project + disk cache updated
    const acceptedProject = await acceptGeneratedPropInProject(project, first.assetId, cacheDir);
    assert.equal(acceptedProject.propSpecs?.[0]?.accepted, true);
    assert.equal(acceptedProject.shotPlan?.proceduralModels?.[0]?.accepted, true);
    assert.equal(acceptedProject.shotPlan?.shots[0]?.sceneObjects?.[0]?.modelSpec?.accepted, true);

    const diskJson = JSON.parse(await fs.readFile(path.join(cacheDir, `${first.promptHash}.json`), 'utf8'));
    assert.equal(diskJson.accepted, true);
  });
});
