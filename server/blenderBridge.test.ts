import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { createStudioApp } from '../server';
import { createPigWarDemoProject } from '../src/shared/demoProject';
import {
  buildBlenderSceneManifest,
  buildOfflineBlenderKitZip,
  cancelBlenderJobsForProject,
  generateBridgeToken,
  getBlenderSceneBuilderScript,
  getBlenderWorkerScript,
  queueBlenderJob,
  revokeBridgeToken,
  safeFrameFilename,
  verifyBridgeToken,
} from './blenderBridge';
import { deleteProject, initStorage, saveProject } from './storage';

const execFileAsync = promisify(execFile);
const BRIDGE_STATE_PATH = path.resolve(process.cwd(), 'data', '.blender-bridge.json');

test('safeFrameFilename accepts numbered jpg/png frames and blocks traversal', () => {
  assert.deepEqual(safeFrameFilename('f0000.jpg'), { index: 0, ext: 'jpg' });
  assert.deepEqual(safeFrameFilename('frames/0123.PNG'), { index: 123, ext: 'png' });
  assert.equal(safeFrameFilename('../f0000.jpg'), null);
  assert.equal(safeFrameFilename('frames/../../evil.jpg'), null);
  assert.equal(safeFrameFilename('/etc/passwd.jpg'), null);
  assert.equal(safeFrameFilename('.hidden.jpg'), null);
  assert.equal(safeFrameFilename('script.py'), null);
});

test('bridge token generation, verification, and revocation preserve constant-time auth', async () => {
  const prevBridge = await fs.readFile(BRIDGE_STATE_PATH, 'utf8').catch(() => null);
  try {
    const issued = await generateBridgeToken();
    assert.ok(issued.token.startsWith('blb_'));
    assert.equal(await verifyBridgeToken(`Bearer ${issued.token}`), true);
    assert.equal(await verifyBridgeToken(issued.token), true);
    assert.equal(await verifyBridgeToken('Bearer blb_wrong_token_value'), false);
    assert.equal(await verifyBridgeToken(undefined), false);

    await revokeBridgeToken();
    assert.equal(await verifyBridgeToken(`Bearer ${issued.token}`), false);
  } finally {
    if (prevBridge !== null) {
      await fs.writeFile(BRIDGE_STATE_PATH, prevBridge, 'utf8');
    } else {
      await fs.unlink(BRIDGE_STATE_PATH).catch(() => undefined);
    }
  }
});

test('buildBlenderSceneManifest compiles complete camera, lighting, actors, and terrain grid', () => {
  const demo = createPigWarDemoProject();
  const manifest = buildBlenderSceneManifest(demo, {
    engine: 'CYCLES',
    samples: 64,
    device: 'auto',
    resolution: '1080x1920',
  });

  assert.equal(manifest.fps, 30);
  assert.equal(manifest.frames.length, demo.shotPlan!.totalFrames);
  assert.equal(manifest.renderConfig.engine, 'CYCLES');
  assert.equal(manifest.renderConfig.samples, 64);
  assert.ok(manifest.terrainGrid.heights.length === manifest.terrainGrid.nx * manifest.terrainGrid.nz);
  assert.ok(manifest.frames[0].cam.pos.length === 3);
  assert.ok(manifest.frames[0].actors.length > 0);
});

test('buildOfflineBlenderKitZip produces complete runnable Blender archive', async () => {
  const demo = createPigWarDemoProject();
  const zipBuf = await buildOfflineBlenderKitZip(demo, { resolution: '1080x1920', engine: 'CYCLES', samples: 48 });
  const loaded = await JSZip.loadAsync(zipBuf);
  assert.ok(loaded.file('scene_manifest.json'));
  assert.ok(loaded.file('build_in_blender.py'));
  assert.ok(loaded.file('subtitles.srt'));
  assert.ok(loaded.file('README.txt'));
});

test('generated Blender Python scripts pass python3 py_compile syntax validation', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blender_py_test_'));
  try {
    const builderPath = path.join(tmpDir, 'build_in_blender.py');
    const workerPath = path.join(tmpDir, 'blender_worker.py');
    await fs.writeFile(builderPath, getBlenderSceneBuilderScript(), 'utf8');
    await fs.writeFile(workerPath, getBlenderWorkerScript(), 'utf8');
    await execFileAsync('python3', ['-m', 'py_compile', builderPath, workerPath]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP integration: worker heartbeat, next-job polling, auth errors, malformed JSON, and 404 all return application/json', async () => {
  const prevBridge = await fs.readFile(BRIDGE_STATE_PATH, 'utf8').catch(() => null);
  await initStorage();

  const tempProjectId = `test-blender-${Date.now().toString(36)}`;
  const demo = createPigWarDemoProject();
  demo.id = tempProjectId;
  demo.title = 'Blender Integration Test Project';
  await saveProject(demo);

  const app = createStudioApp({ port: 0 });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const { token } = await generateBridgeToken();

    // 1. Unauthenticated heartbeat & next-job -> 401 JSON
    const unauthHb = await fetch(`${baseUrl}/api/blender/worker/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workerId: 'UV-1' }),
    });
    assert.equal(unauthHb.status, 401);
    assert.match(unauthHb.headers.get('content-type') || '', /application\/json/i);
    const unauthHbJson = (await unauthHb.json()) as { error?: string };
    assert.ok(unauthHbJson.error);

    const unauthNext = await fetch(`${baseUrl}/api/blender/worker/next?workerId=UV-1`);
    assert.equal(unauthNext.status, 401);
    assert.match(unauthNext.headers.get('content-type') || '', /application\/json/i);

    // 2. Malformed JSON with valid auth -> 400 JSON (never Express HTML error page)
    const badJsonResp = await fetch(`${baseUrl}/api/blender/worker/heartbeat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: '{"workerId":',
    });
    assert.equal(badJsonResp.status, 400);
    assert.match(badJsonResp.headers.get('content-type') || '', /application\/json/i);
    const badJsonBody = (await badJsonResp.json()) as { error?: string };
    assert.match(badJsonBody.error || '', /Malformed JSON/i);

    // 3. Unknown /api/* route -> 404 JSON (never HTML)
    const notFoundResp = await fetch(`${baseUrl}/api/blender/worker/nonexistent`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(notFoundResp.status, 404);
    assert.match(notFoundResp.headers.get('content-type') || '', /application\/json/i);
    const notFoundJson = (await notFoundResp.json()) as { error?: string };
    assert.ok(notFoundJson.error);

    // 4. Authenticated heartbeat -> 200 JSON confirming worker registration
    const hbResp = await fetch(`${baseUrl}/api/blender/worker/heartbeat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workerId: 'UV-999',
        workerName: 'UV',
        blenderVersion: 'Blender 5.3.0',
        platform: 'Windows AMD64',
        gpuDevices: ['OPTIX:NVIDIA GeForce RTX 2050'],
      }),
    });
    assert.equal(hbResp.status, 200);
    assert.match(hbResp.headers.get('content-type') || '', /application\/json/i);
    const hbJson = (await hbResp.json()) as {
      ok: boolean;
      worker: { workerId: string; workerName: string; blenderVersion: string; gpuDevices: string[]; online: boolean };
    };
    assert.equal(hbJson.ok, true);
    assert.equal(hbJson.worker.workerName, 'UV');
    assert.equal(hbJson.worker.blenderVersion, 'Blender 5.3.0');
    assert.deepEqual(hbJson.worker.gpuDevices, ['OPTIX:NVIDIA GeForce RTX 2050']);
    assert.equal(hbJson.worker.online, true);

    // 5. Authenticated next-job with empty queue -> 200 JSON { job: null }
    const emptyNextResp = await fetch(`${baseUrl}/api/blender/worker/next?workerId=UV-999`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(emptyNextResp.status, 200);
    assert.match(emptyNextResp.headers.get('content-type') || '', /application\/json/i);
    assert.deepEqual(await emptyNextResp.json(), { job: null });

    // 6. Queue a job -> worker claims it via /next and fetches JSON manifest
    const queued = await queueBlenderJob(tempProjectId, {
      engine: 'CYCLES',
      samples: 64,
      device: 'auto',
      resolution: '1080x1920',
    });
    const claimResp = await fetch(`${baseUrl}/api/blender/worker/next?workerId=UV-999`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(claimResp.status, 200);
    assert.match(claimResp.headers.get('content-type') || '', /application\/json/i);
    const claimJson = (await claimResp.json()) as { job: { jobId: string; projectId: string; status: string } | null };
    assert.ok(claimJson.job);
    assert.equal(claimJson.job.jobId, queued.jobId);
    assert.equal(claimJson.job.projectId, tempProjectId);
    assert.equal(claimJson.job.status, 'running');

    const manifestResp = await fetch(`${baseUrl}/api/blender/worker/jobs/${queued.jobId}/manifest`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(manifestResp.status, 200);
    assert.match(manifestResp.headers.get('content-type') || '', /application\/json/i);
    const manifestJson = (await manifestResp.json()) as { frames: unknown[]; projectId: string };
    assert.equal(manifestJson.projectId, tempProjectId);
    assert.ok(manifestJson.frames.length > 0);
  } finally {
    await cancelBlenderJobsForProject(tempProjectId).catch(() => undefined);
    await deleteProject(tempProjectId).catch(() => undefined);
    await revokeBridgeToken().catch(() => undefined);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    if (prevBridge !== null) {
      await fs.writeFile(BRIDGE_STATE_PATH, prevBridge, 'utf8');
    } else {
      await fs.unlink(BRIDGE_STATE_PATH).catch(() => undefined);
    }
  }
});
