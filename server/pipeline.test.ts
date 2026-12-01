import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { getBlenderSceneBuilderScript } from './blenderScripts';
import { startRenderJob } from './renderer';
import { createMountainManDemoProject } from '../src/shared/demoProject';
import { ensureProjectDirs, saveProject } from './storage';

test('Blender scripts enforce strictly 2D character sprite billboards with zero 3D character limb meshes', () => {
  const blenderPy = getBlenderSceneBuilderScript();
  assert.match(blenderPy, /def create_2d_sprite_actor/);
  assert.match(blenderPy, /use_motion_blur/);
  assert.match(blenderPy, /--resume/);
  assert.match(blenderPy, /--sprites-dir/);

  // Forbidden 3D character mesh/rig helpers must never exist
  assert.doesNotMatch(blenderPy, /def create_actor_rig/);
  assert.doesNotMatch(blenderPy, /Pelvis/);
  assert.doesNotMatch(blenderPy, /HeadMesh/);
  assert.doesNotMatch(blenderPy, /ArmLPivot/);
  assert.doesNotMatch(blenderPy, /LegLPivot/);
});

test('local_blender_bridge.py enforces strictly 2D sprite actors and supports --resume', async () => {
  const bridgePy = await fs.readFile(path.resolve('local_blender_bridge.py'), 'utf8');
  assert.match(bridgePy, /--resume/);
  assert.match(bridgePy, /--sprites-dir/);
  assert.match(bridgePy, /def create_2d_sprite_actor/);
  assert.doesNotMatch(bridgePy, /def create_actor_rig/);
  assert.doesNotMatch(bridgePy, /ArmLPivot/);
});

test('startRenderJob does NOT silently fall back to Three.js when Local Blender Bridge is unavailable', async () => {
  const tempId = `test-no-fallback-${Date.now().toString(36)}`;
  const proj = createMountainManDemoProject();
  proj.id = tempId;
  proj.render.hasVideo = false;
  proj.render.state = 'idle';

  try {
    await ensureProjectDirs(tempId);
    await saveProject(proj);

    // Explicitly invoke default/local_blender mode while no bridge daemon is listening
    await startRenderJob(tempId, '540x960', true, 3000, 'local_blender');

    const { getProject } = await import('./storage');
    const updated = await getProject(tempId);
    assert.ok(updated);
    assert.equal(updated.render.state, 'failed');
    assert.equal(updated.render.hasVideo, false);
    assert.match(updated.render.error || '', /Blender Engine Required/i);
  } finally {
    await fs.rm(path.resolve('data', 'projects', tempId), { recursive: true, force: true }).catch(() => undefined);
  }
});

test('analyzeAndPlanProject, buildDeterministicShotPlan, and buildBlenderSceneManifest handle sparse bucket-war project without undefined.replace errors', async () => {
  const { analyzeAndPlanProject, buildDeterministicShotPlan } = await import('./research');
  const { buildBlenderSceneManifest } = await import('./blenderBridge');
  const base = createMountainManDemoProject();
  base.id = 'test-sparse-bucket';
  base.title = 'Auto-Produced Short';
  base.script =
    'In 1325, two Italian cities went to war over a wooden bucket.\n\nSoldiers from Modena snuck into Bologna and stole a bucket from the main city well.';
  base.shotPlan = {
    biome: 'town_square',
    fps: 30,
    totalFrames: 690,
    twistFrame: 391,
    musicMood: 'brass_parade',
    characters: [],
    shots: [],
    usesMountainManDemo: false,
  };
  base.audio = {
    ...base.audio,
    voiceName: undefined as unknown as string,
    voiceStyle: undefined as unknown as string,
    hasVoiceAudio: false,
    hasMixedAudio: false,
  };

  const analyzed = await analyzeAndPlanProject(base, { skipRemoteResearch: true });
  const plan = buildDeterministicShotPlan({
    project: analyzed,
    biome: 'auto',
    musicMood: 'folk_march',
  });
  analyzed.shotPlan = plan;
  assert.ok(plan.shots.length >= 1, 'Expected deterministic shot plan shots');

  const manifest = buildBlenderSceneManifest(analyzed, {
    engine: 'CYCLES',
    qualityPreset: 'balanced',
    samples: 64,
    device: 'auto',
    resolution: '1080x1920',
  });
  assert.ok(manifest.totalFrames > 0);
  assert.ok(manifest.shots.length >= 1);
});
