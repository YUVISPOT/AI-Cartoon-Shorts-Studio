import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createPigWarDemoProject } from '../src/shared/demoProject';
import {
  normalizeFrameStep,
  planFrameRenderIndices,
  resolveBlenderEngineOptimization,
} from '../src/shared/renderSpeed';
import { buildBlenderSceneManifest } from './blenderBridge';
import { getBlenderSceneBuilderScript, getBlenderWorkerScript } from './blenderScripts';

const execFileAsync = promisify(execFile);

test('normalizeFrameStep restricts values strictly to 1 or 2 with fallback', () => {
  assert.equal(normalizeFrameStep(undefined, 2), 2);
  assert.equal(normalizeFrameStep(1, 2), 1);
  assert.equal(normalizeFrameStep('1', 2), 1);
  assert.equal(normalizeFrameStep(2, 1), 2);
  assert.equal(normalizeFrameStep('2', 1), 2);
  assert.equal(normalizeFrameStep(99, 2), 2);
});

test('planFrameRenderIndices cuts unique frames ~50% On-2s while preserving shot boundaries', () => {
  const shots = [
    { startFrame: 0, endFrame: 300 },
    { startFrame: 300, endFrame: 601 }, // odd start after odd length
    { startFrame: 601, endFrame: 1200 },
    { startFrame: 1200, endFrame: 1800 },
    { startFrame: 1800, endFrame: 2400 },
  ];

  const plan = planFrameRenderIndices(2400, shots, 2);
  assert.equal(plan.frameStep, 2);
  assert.equal(plan.totalCount, 2400);
  assert.ok(plan.uniqueCount <= 1205, `Expected ~50% rendered frames, got ${plan.uniqueCount}`);
  assert.equal(plan.renderFrames.length + plan.copyPairs.length, 2400);

  const renderedSet = new Set(plan.renderFrames);
  // Every shot boundary startFrame must be rendered fresh
  for (const s of shots) {
    assert.ok(renderedSet.has(s.startFrame), `Shot startFrame ${s.startFrame} must be rendered fresh`);
  }

  // Every copied frame must immediately follow a rendered frame (never >1 copied frame in a row)
  const copyMap = new Map(plan.copyPairs.map((p) => [p.dst, p.src]));
  assert.equal(copyMap.size, plan.copyPairs.length);
  for (const [dst, src] of copyMap.entries()) {
    assert.ok(!renderedSet.has(dst), `Copied frame ${dst} should not also be in renderFrames`);
    assert.ok(renderedSet.has(src), `Copy source ${src} for ${dst} must be an actively rendered frame`);
    assert.equal(dst - src, 1, `Copied frame ${dst} must come from immediate predecessor ${src}`);
  }

  // Every index 0..2399 must be accounted for exactly once
  for (let f = 0; f < 2400; f++) {
    assert.ok(renderedSet.has(f) !== copyMap.has(f), `Frame ${f} coverage mismatch`);
  }
});

test('planFrameRenderIndices handles single-frame Look-Dev ranges and 1:1 cadence', () => {
  const shots = [
    { startFrame: 0, endFrame: 100 },
    { startFrame: 100, endFrame: 200 },
  ];

  const single = planFrameRenderIndices(200, shots, 2, 55, 55);
  assert.deepEqual(single.renderFrames, [55]);
  assert.deepEqual(single.copyPairs, []);

  const full = planFrameRenderIndices(200, shots, 1);
  assert.equal(full.frameStep, 1);
  assert.equal(full.uniqueCount, 200);
  assert.equal(full.copyPairs.length, 0);
});

test('resolveBlenderEngineOptimization enables persistent BVH, bounds bounces, and disables motion blur by default', () => {
  const draftEevee = resolveBlenderEngineOptimization({
    engine: 'EEVEE',
    qualityPreset: 'draft',
    samples: 16,
  });
  assert.equal(draftEevee.usePersistentData, true);
  assert.equal(draftEevee.motionBlurEnabled, false);
  assert.equal(draftEevee.eeveeUseRaytracing, false);
  assert.equal(draftEevee.eeveeUseGtao, false);
  assert.equal(draftEevee.eeveeShadowRayCount, 1);
  assert.ok(draftEevee.terrainNoiseDetail <= 3);

  const balancedCycles = resolveBlenderEngineOptimization({
    engine: 'CYCLES',
    qualityPreset: 'balanced',
    samples: 48,
  });
  assert.equal(balancedCycles.usePersistentData, true);
  assert.equal(balancedCycles.cyclesMaxBounces, 2);
  assert.equal(balancedCycles.cyclesDiffuseBounces, 1);
  assert.equal(balancedCycles.cyclesVolumeBounces, 0);
  assert.equal(balancedCycles.cyclesCaustics, false);
  assert.equal(balancedCycles.cyclesPreferOptixDenoiser, true);
});

test('Blender manifests default to fast EEVEE On-2s without motion blur unless overridden', () => {
  const demo = createPigWarDemoProject();
  const fastManifest = buildBlenderSceneManifest(demo);
  assert.equal(fastManifest.renderConfig.engine, 'EEVEE');
  assert.equal(fastManifest.renderConfig.frameStep, 2);
  assert.equal(fastManifest.motionBlur.enabled, false);

  const fullCycles = buildBlenderSceneManifest(demo, {
    engine: 'CYCLES',
    samples: 48,
    frameStep: 1,
    motionBlur: true,
  });
  assert.equal(fullCycles.renderConfig.engine, 'CYCLES');
  assert.equal(fullCycles.renderConfig.frameStep, 1);
  assert.equal(fullCycles.motionBlur.enabled, true);
});

test('local_blender_bridge.py and blenderScripts include persistent data, handler cleanup, and --frame-step', async () => {
  const bridgePy = await fs.readFile(path.resolve('local_blender_bridge.py'), 'utf8');
  const scenePy = getBlenderSceneBuilderScript();
  const workerPy = getBlenderWorkerScript();

  for (const src of [bridgePy, scenePy]) {
    assert.match(src, /use_persistent_data\s*=\s*True/);
    assert.match(src, /bpy\.app\.handlers\.frame_change_pre\.clear\(\)/);
    assert.match(src, /--frame-step/);
    assert.match(src, /Detail"\]\.default_value\s*=\s*2\.5/);
  }
  assert.match(workerPy, /--frame-step/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge_compile_'));
  try {
    const pyCheckPath = path.join(tmpDir, 'bridge_check.py');
    await fs.writeFile(pyCheckPath, bridgePy, 'utf8');
    await execFileAsync('python3', ['-m', 'py_compile', pyCheckPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
