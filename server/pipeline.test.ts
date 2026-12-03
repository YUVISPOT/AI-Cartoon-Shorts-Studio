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

test('Auto-Produce renderTarget routes to built-in WebGL MP4 when Local Blender Bridge is unavailable unless forced to blender', async () => {
  const { normalizeAutoProduceRenderTarget, resolveAutoProduceRenderTarget } = await import(
    '../src/shared/renderTarget'
  );

  assert.equal(normalizeAutoProduceRenderTarget(undefined), 'auto');
  assert.equal(normalizeAutoProduceRenderTarget('unexpected'), 'auto');
  assert.equal(normalizeAutoProduceRenderTarget('webgl_preview'), 'webgl_preview');
  assert.equal(normalizeAutoProduceRenderTarget('blender'), 'blender');

  // Auto mode routes cleanly to WebGL preview when no Local Blender Bridge is running
  assert.equal(resolveAutoProduceRenderTarget(undefined, false), 'webgl_preview');
  assert.equal(resolveAutoProduceRenderTarget('auto', false), 'webgl_preview');

  // Auto mode prefers Primary Blender when bridge is connected & paired
  assert.equal(resolveAutoProduceRenderTarget(undefined, true), 'blender');
  assert.equal(resolveAutoProduceRenderTarget('auto', true), 'blender');

  // Explicit overrides are respected
  assert.equal(resolveAutoProduceRenderTarget('webgl_preview', true), 'webgl_preview');
  assert.equal(resolveAutoProduceRenderTarget('blender', false), 'blender');
});

test('runProjectFrameReview auto-repairs static camera hold / insufficient camera motion before WebGL frame render', async () => {
  const { runProjectFrameReview } = await import('./renderer');
  const { getProject } = await import('./storage');
  const tempId = `test-motion-repair-${Date.now().toString(36)}`;
  const proj = createMountainManDemoProject();
  proj.id = tempId;
  proj.shotPlan!.usesMountainManDemo = false;
  // Force first shot to have completely identical start/end camera keyframes
  const s0 = proj.shotPlan!.shots[0];
  s0.camEndPos = [...s0.camStartPos];
  s0.camEndLook = [...s0.camStartLook];
  s0.fovEnd = s0.fovStart;
  s0.cameraMovement = 'static';

  try {
    await ensureProjectDirs(tempId);
    await saveProject(proj);

    await runProjectFrameReview(tempId);
    const updated = await getProject(tempId);
    assert.ok(updated?.shotPlan);
    const repairedShot = updated.shotPlan.shots[0];
    const camMoved =
      Math.hypot(
        repairedShot.camEndPos[0] - repairedShot.camStartPos[0],
        repairedShot.camEndPos[1] - repairedShot.camStartPos[1],
        repairedShot.camEndPos[2] - repairedShot.camStartPos[2]
      ) > 0.05 ||
      Math.abs((repairedShot.fovEnd ?? 40) - (repairedShot.fovStart ?? 40)) > 0.1;
    assert.ok(camMoved, 'Expected pre-render frame review to repair static camera hold');
  } finally {
    await fs.rm(path.resolve('data', 'projects', tempId), { recursive: true, force: true }).catch(() => undefined);
  }
});

