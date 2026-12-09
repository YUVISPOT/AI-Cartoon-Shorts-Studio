import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import JSZip from 'jszip';

const execFileAsync = promisify(execFile);

const tempDataDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ai-shorts-bridge-test-'));
process.env.STUDIO_DATA_DIR = tempDataDir;

test.after(async () => {
  await fs.rm(tempDataDir, { recursive: true, force: true }).catch(() => undefined);
});

test('connected Local Blender Bridge full render pipeline handles sparse Auto-Produce project and completes MP4 without undefined.replace errors', { timeout: 20000 }, async () => {
  const { pairLocalBridgeFromServer, updateLocalBlenderSettings } = await import('./blenderBridge');
  const { getFfmpegExecutable } = await import('./desktopConfig');
  const { formatRenderError, startRenderJob } = await import('./renderer');
  const { analyzeAndPlanProject, buildDeterministicShotPlan } = await import('./research');
  const { ensureProjectDirs, getProject, projectPaths, saveProject } = await import('./storage');
  const { createMountainManDemoProject } = await import('../src/shared/demoProject');
  const { syl } = await import('../src/shared/timing');

  assert.equal(syl(undefined as unknown as string), 0);
  const formattedTypeErr = formatRenderError(
    new TypeError("Cannot read properties of undefined (reading 'replace')")
  );
  assert.match(formattedTypeErr, /Cannot read properties of undefined.*\[at /);
  assert.equal(
    formatRenderError(new Error('Blender Engine Required: Bridge missing')),
    'Blender Engine Required: Bridge missing'
  );

  // Create one tiny valid JPEG frame using bundled ffmpeg (fallback to JPEG header if ffmpeg absent)
  let frameJpgBuf: Buffer;
  const tmpJpg = path.join(tempDataDir, 'sample.jpg');
  try {
    const ffmpegBin = await getFfmpegExecutable();
    await execFileAsync(ffmpegBin, [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=#3a7ca5:s=320x568:d=0.1',
      '-frames:v',
      '1',
      '-q:v',
      '5',
      tmpJpg,
    ]);
    frameJpgBuf = await fs.readFile(tmpJpg);
  } catch {
    frameJpgBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x11), Buffer.from([0xff, 0xd9])]);
  }

  const submittedHolder: { manifest: Record<string, unknown> | null } = { manifest: null };
  let totalSubmittedFrames = 3;

  const mockBridge = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (reqUrl.pathname === '/health') {
      return json(200, {
        ok: true,
        paired: true,
        bridgeVersion: '1.0.0-test',
        hardware: {
          blenderDetected: true,
          blenderVersion: '4.2.0',
          recommendedEngine: 'EEVEE',
          recommendedDevice: 'cpu',
          gpus: [],
          cpuThreads: 8,
          ramGb: 16,
        },
        activeJobId: null,
      });
    }

    if (reqUrl.pathname === '/pair' && req.method === 'POST') {
      return json(200, {
        ok: true,
        token: 'lbb_test_mock_token_123456',
        tokenPrefix: 'lbb_test_m',
        hardware: {
          blenderDetected: true,
          blenderVersion: '4.2.0',
          recommendedEngine: 'EEVEE',
          recommendedDevice: 'cpu',
          gpus: [],
          cpuThreads: 8,
          ramGb: 16,
        },
      });
    }

    if (reqUrl.pathname === '/status') {
      return json(200, { ok: true, paired: true });
    }

    if (reqUrl.pathname === '/jobs' && req.method === 'POST') {
      const body = JSON.parse(bodyText || '{}') as { manifest?: Record<string, unknown> };
      submittedHolder.manifest = body.manifest || null;
      totalSubmittedFrames = Number(submittedHolder.manifest?.totalFrames || 3);
      return json(200, {
        jobId: 'mock-job-1',
        status: 'queued',
        totalFrames: totalSubmittedFrames,
        renderedFrames: 0,
        stageLabel: 'Queued mock Blender render...',
        etaSeconds: 1,
      });
    }

    if (reqUrl.pathname === '/jobs/mock-job-1' && req.method === 'GET') {
      return json(200, {
        jobId: 'mock-job-1',
        status: 'completed',
        totalFrames: totalSubmittedFrames,
        renderedFrames: totalSubmittedFrames,
        stageLabel: 'Completed in mock Blender.',
        etaSeconds: 0,
        hardwareUsed: 'Mock CPU',
      });
    }

    if (reqUrl.pathname === '/jobs/mock-job-1/frames' && req.method === 'GET') {
      const start = Number(reqUrl.searchParams.get('start') || '0');
      const limit = Number(reqUrl.searchParams.get('limit') || '60');
      const end = Math.min(totalSubmittedFrames, start + limit);
      const batchCount = Math.max(0, end - start);
      const hasMore = end < totalSubmittedFrames;

      const zip = new JSZip();
      for (let f = start; f < end; f++) {
        zip.file(`f${String(f).padStart(4, '0')}.jpg`, frameJpgBuf);
      }
      const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'X-Has-More': hasMore ? '1' : '0',
        'X-Batch-Count': String(batchCount),
      });
      return res.end(zipBuf);
    }

    if (reqUrl.pathname === '/jobs/mock-job-1' && req.method === 'DELETE') {
      return json(200, { ok: true });
    }

    return json(404, { error: `Unhandled route: ${req.method} ${reqUrl.pathname}` });
  });

  await new Promise<void>((resolve) => mockBridge.listen(0, '127.0.0.1', resolve));
  const addr = mockBridge.address();
  assert.ok(addr && typeof addr === 'object');
  const bridgeUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await pairLocalBridgeFromServer('TEST99', bridgeUrl);
    await updateLocalBlenderSettings({
      autoRenderEnabled: true,
      bridgeUrl,
      engine: 'EEVEE',
      qualityPreset: 'draft',
      samples: 16,
      device: 'cpu',
      resolution: '540x960',
    });

    const projectId = 'test-connected-bridge-sparse';
    const proj = createMountainManDemoProject();
    proj.id = projectId;
    proj.title = 'Connected Bridge Bucket Test';
    proj.script =
      'In 1325, two Italian cities went to war over a wooden bucket.\n\nSoldiers snuck past the gates and stole it back.';
    proj.audio = {
      ...proj.audio,
      voiceName: undefined as unknown as string,
      voiceStyle: undefined as unknown as string,
      hasVoiceAudio: false,
      hasMixedAudio: false,
    };

    const analyzed = await analyzeAndPlanProject(proj, { skipRemoteResearch: true });
    const plan = buildDeterministicShotPlan({
      project: analyzed,
      biome: 'auto',
      musicMood: 'folk_march',
    });
    // Trim to 12 frames so ffmpeg mux completes in <1s while exercising full manifest + zip batching
    plan.shots = plan.shots.slice(0, 1).map((s, idx) => ({
      ...s,
      index: idx,
      startFrame: 0,
      endFrame: 12,
    }));
    plan.totalFrames = 12;
    plan.twistFrame = 6;
    if (plan.characters.length > 0) {
      plan.characters[0] = {
        ...plan.characters[0],
        id: undefined as unknown as string,
      };
    }
    analyzed.shotPlan = plan;
    analyzed.timing = null;
    analyzed.masterTimeline = null;
    analyzed.render.hasVideo = false;
    analyzed.render.state = 'idle';

    await ensureProjectDirs(projectId);
    await saveProject(analyzed);

    await startRenderJob(projectId, '540x960', true, 3000, 'local_blender');

    const updated = await getProject(projectId);
    assert.ok(updated);
    assert.equal(updated.render.error, undefined, `Expected no render error, got: ${updated.render.error}`);
    assert.equal(updated.render.state, 'completed');
    assert.equal(updated.render.hasVideo, true);
    assert.ok((updated.render.videoSizeBytes || 0) > 1000, 'Expected non-empty rendered MP4');
    assert.ok(submittedHolder.manifest, 'Expected scene manifest submitted to bridge');
    assert.equal(Number(submittedHolder.manifest.totalFrames), 12);
    assert.ok(fsSync.existsSync(projectPaths(projectId).finalMp4));
  } finally {
    await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
  }
});
