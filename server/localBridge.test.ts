import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { createStudioApp } from '../server';
import {
  BLENDER_QUALITY_PRESETS,
  recommendPresetForHardware,
  resolvePresetSettings,
} from '../src/shared/blenderPresets';
import {
  isHtmlSecurityInterstitial,
  validateBridgeTextAsset,
  validateLocalBridgePythonSource,
} from '../src/shared/bridgeAssetValidation';
import { createPigWarDemoProject } from '../src/shared/demoProject';
import {
  assertLoopbackBridgeUrl,
  buildBlenderSceneManifest,
  DEFAULT_LOCAL_BLENDER_SETTINGS,
  getLocalBlenderSettings,
  unpairLocalBridgeFromServer,
  updateLocalBlenderSettings,
} from './blenderBridge';
import { buildProjectAudio } from './audioSynth';
import { deleteProject, initStorage, projectPaths, saveProject } from './storage';

const execFileAsync = promisify(execFile);
const BRIDGE_STATE_PATH = path.resolve(process.cwd(), 'data', '.blender-bridge.json');

async function generateTestJpegBuffer(width = 160, height = 284, color = '#2b6cb0'): Promise<Buffer> {
  const tmpFile = path.join(os.tmpdir(), `lbb_frame_${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`);
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=${width}x${height}`,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      tmpFile,
    ]);
    return await fs.readFile(tmpFile);
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
}

async function createMockBlenderExecutable(dir: string, sampleJpegPath: string, sleepPerFrameSec = 0.02): Promise<string> {
  const binPath = path.join(dir, 'mock-blender');
  const script = `#!/usr/bin/env python3
import os, sys, time, shutil, json

argv = sys.argv[1:]
if "--version" in argv:
    print("Blender 5.3.0")
    sys.exit(0)

if "--python-expr" in argv:
    print('STUDIO_GPU:' + json.dumps(["OPTIX:NVIDIA GeForce RTX 2050"]))
    sys.exit(0)

if "--" in argv:
    args = argv[argv.index("--") + 1:]
    out_dir = "frames"
    manifest_path = "scene_manifest.json"
    i = 0
    while i < len(args):
        if args[i] == "--out" and i + 1 < len(args):
            out_dir = args[i + 1]
            i += 2
        elif args[i] == "--manifest" and i + 1 < len(args):
            manifest_path = args[i + 1]
            i += 2
        else:
            i += 1
    with open(manifest_path, "r", encoding="utf-8") as mf:
        manifest = json.load(mf)
    total = len(manifest.get("frames") or [])
    os.makedirs(out_dir, exist_ok=True)
    for fnum in range(total):
        time.sleep(${sleepPerFrameSec})
        shutil.copyfile(${JSON.stringify(sampleJpegPath)}, os.path.join(out_dir, f"f{fnum:04d}.jpg"))
        print(f"STUDIO_PROGRESS {fnum + 1}/{total} frame={fnum}", flush=True)
    print("STUDIO_RENDER_DONE", flush=True)
    sys.exit(0)
`;
  await fs.writeFile(binPath, script, 'utf8');
  await fs.chmod(binPath, 0o755);
  return binPath;
}

async function startLocalBridgeSubprocess(opts: {
  workDir: string;
  blenderBin: string;
  pairCode: string;
}): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const bridgeScript = path.resolve(process.cwd(), 'local_blender_bridge.py');
  const child = spawn(
    'python3',
    [bridgeScript, '--port', '0', '--blender', opts.blenderBin, '--work-dir', opts.workDir],
    {
      env: {
        ...process.env,
        STUDIO_BRIDGE_PAIR_CODE: opts.pairCode,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stdoutBuf = '';
  let stderrBuf = '';
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out starting local_blender_bridge.py. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, 10000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const m = stdoutBuf.match(/Listening URL\s*:\s*http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`local_blender_bridge.py exited prematurely (${code}). stderr=${stderrBuf}`));
    });
  });

  const stop = async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  };

  return { baseUrl: `http://127.0.0.1:${port}`, stop };
}

test('local_blender_bridge.py passes python3 py_compile validation', async () => {
  const scriptPath = path.resolve(process.cwd(), 'local_blender_bridge.py');
  await execFileAsync('python3', ['-m', 'py_compile', scriptPath]);
});

test('bridgeAssetValidation accepts real local_blender_bridge.py and rejects Cookie check HTML pages', async () => {
  const realPy = await fs.readFile(path.resolve(process.cwd(), 'local_blender_bridge.py'), 'utf8');
  assert.equal(realPy.startsWith('#!/usr/bin/env python3'), true);
  assert.equal(isHtmlSecurityInterstitial(realPy), false);
  assert.deepEqual(validateLocalBridgePythonSource(realPy), { ok: true });

  const cookieHtml = '<!doctype html>\n<html lang="en"><head><title>Cookie check</title></head><body>Redirecting...</body></html>';
  assert.equal(isHtmlSecurityInterstitial(cookieHtml), true);
  const badRes = validateLocalBridgePythonSource(cookieHtml);
  assert.equal(badRes.ok, false);
  if (!badRes.ok) {
    assert.match(badRes.error, /HTML page|Cookie check/i);
  }
  assert.equal(validateBridgeTextAsset('install_local_blender_bridge.ps1', cookieHtml).ok, false);
});

test('PowerShell installer & launcher fix Start-Process path-with-spaces bug and preserve integrity & duplicate-process guards', async () => {
  for (const psFile of ['install_local_blender_bridge.ps1', 'start_local_blender_bridge.ps1']) {
    const content = await fs.readFile(path.resolve(process.cwd(), psFile), 'utf8');
    assert.equal(validateBridgeTextAsset(psFile, content).ok, true);

    // Must resolve real Python executable instead of launching py.exe via array ArgumentList
    assert.ok(content.includes('$pythonExe = (& py -3 -c "import sys; print(sys.executable)").Trim()'), `${psFile} missing $pythonExe resolution`);
    assert.ok(content.includes('$argLine = \'"\' + $bridgeScript + \'" --port \' + $Port'), `${psFile} missing quoted $argLine`);
    assert.ok(content.includes('$argLine += \' --blender "\' + $resolvedBlender + \'"\''), `${psFile} missing quoted --blender append`);
    assert.ok(content.includes('Start-Process -FilePath $pythonExe -ArgumentList $argLine'), `${psFile} missing single-string Start-Process invocation`);

    // Must preserve HTML rejection, py_compile, health check, logging, and duplicate-process protection
    assert.ok(content.includes('<!doctype html') && content.includes('cookie check'), `${psFile} missing HTML/Cookie check rejection`);
    assert.ok(content.includes('-m py_compile $bridgeScript'), `${psFile} missing py_compile check`);
    assert.ok(content.includes('Win32_Process') && content.includes('bridge.pid'), `${psFile} missing duplicate-process protection`);
    assert.ok(content.includes('/health') && content.includes('bridge-stdout.log'), `${psFile} missing health check / logging`);
  }

  // Simulate exact PowerShell string construction for C:\New folder\local_blender_bridge.py
  const bridgeScript = 'C:\\New folder\\local_blender_bridge.py';
  const port = 17420;
  const resolvedBlender = 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe';
  const argLine = '"' + bridgeScript + '" --port ' + port + ' --blender "' + resolvedBlender + '"';

  // Windows CommandLineToArgvW-compatible tokenizer verification
  const tokens: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < argLine.length; i++) {
    const ch = argLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) tokens.push(cur);

  assert.deepEqual(tokens, [
    'C:\\New folder\\local_blender_bridge.py',
    '--port',
    '17420',
    '--blender',
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe',
  ]);
});

test('local_blender_bridge.py executes cleanly from a folder containing spaces (simulating C:\\New folder\\local_blender_bridge.py)', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lbb_spaced_'));
  const spacedBridgeDir = path.join(tmpRoot, 'New folder');
  const spacedBlenderDir = path.join(tmpRoot, 'Program Files (x86)', 'Blender App');
  const workDir = path.join(tmpRoot, 'bridge work state');
  await fs.mkdir(spacedBridgeDir, { recursive: true });
  await fs.mkdir(spacedBlenderDir, { recursive: true });

  const spacedBridgePath = path.join(spacedBridgeDir, 'local_blender_bridge.py');
  await fs.copyFile(path.resolve(process.cwd(), 'local_blender_bridge.py'), spacedBridgePath);
  const sampleJpg = path.join(tmpRoot, 'sample.jpg');
  const jpgBuf = await generateTestJpegBuffer(160, 284);
  await fs.writeFile(sampleJpg, jpgBuf);
  const mockBlender = await createMockBlenderExecutable(spacedBlenderDir, sampleJpg, 0.01);

  let childProc: ReturnType<typeof spawn> | null = null;
  try {
    // 1. py_compile on script path with spaces
    await execFileAsync('python3', ['-m', 'py_compile', spacedBridgePath]);

    // 2. Verify Python sys.argv receives full spaced path as one argument + /health succeeds
    childProc = spawn(
      'python3',
      [spacedBridgePath, '--port', '0', '--blender', mockBlender, '--work-dir', workDir],
      {
        env: { ...process.env, STUDIO_BRIDGE_PAIR_CODE: 'SPC123' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const listenedPort = await new Promise<number>((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => reject(new Error(`Timeout starting bridge from spaced folder: ${out} ${err}`)), 10000);
      childProc!.stdout?.on('data', (c: Buffer) => {
        out += c.toString('utf8');
        const m = out.match(/Listening URL\s*:\s*http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      childProc!.stderr?.on('data', (c: Buffer) => {
        err += c.toString('utf8');
      });
      childProc!.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Spaced bridge exited unexpectedly (${code}): ${err}`));
      });
    });

    const health = await fetch(`http://127.0.0.1:${listenedPort}/health`);
    assert.equal(health.status, 200);
    const json = (await health.json()) as {
      ok: boolean;
      hardware: { blenderDetected: boolean; blenderVersion: string; optixAvailable: boolean };
    };
    assert.equal(json.ok, true);
    assert.equal(json.hardware.blenderDetected, true);
    assert.equal(json.hardware.blenderVersion, 'Blender 5.3.0');
    assert.equal(json.hardware.optixAvailable, true);
  } finally {
    if (childProc && childProc.exitCode === null) {
      childProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1500);
        childProc!.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('blenderPresets provides laptop-friendly EEVEE Draft starter default (540x960, 16 samples)', () => {
  assert.deepEqual(resolvePresetSettings('draft', 'EEVEE'), {
    samples: 16,
    resolution: '540x960',
  });
  assert.deepEqual(resolvePresetSettings('balanced', 'EEVEE'), {
    samples: 32,
    resolution: '720x1280',
  });
  assert.deepEqual(resolvePresetSettings('balanced', 'CYCLES'), {
    samples: 48,
    resolution: '720x1280',
  });
  assert.deepEqual(resolvePresetSettings('high', 'EEVEE'), {
    samples: 64,
    resolution: '1080x1920',
  });
  assert.equal(BLENDER_QUALITY_PRESETS.draft.label, 'Draft (Recommended Start)');
  assert.equal(BLENDER_QUALITY_PRESETS.balanced.label, 'Balanced');
  assert.equal(recommendPresetForHardware(8), 'draft');
  assert.equal(recommendPresetForHardware(16), 'balanced');
  assert.deepEqual(DEFAULT_LOCAL_BLENDER_SETTINGS, {
    autoRenderEnabled: false,
    bridgeUrl: 'http://127.0.0.1:17420',
    engine: 'EEVEE',
    qualityPreset: 'draft',
    samples: 16,
    device: 'auto',
    resolution: '540x960',
  });
});

test('assertLoopbackBridgeUrl restricts URLs strictly to loopback hosts', () => {
  assert.equal(assertLoopbackBridgeUrl('http://localhost:17420/'), 'http://127.0.0.1:17420');
  assert.equal(assertLoopbackBridgeUrl('http://127.0.0.1:17420'), 'http://127.0.0.1:17420');
  assert.throws(() => assertLoopbackBridgeUrl('http://192.168.1.50:17420'), /127\.0\.0\.1 or localhost/);
  assert.throws(() => assertLoopbackBridgeUrl('https://evil.example:17420'), /must use http:\/\/ on loopback/);
});

test('buildBlenderSceneManifest emits ground y elevation, outfit, fx, qualityPreset, and BlenderResolution', () => {
  const demo = createPigWarDemoProject();
  const manifest = buildBlenderSceneManifest(demo, {
    engine: 'EEVEE',
    qualityPreset: 'balanced',
    samples: 32,
    device: 'auto',
    resolution: '720x1280',
  });

  assert.equal(manifest.renderConfig.engine, 'EEVEE');
  assert.equal(manifest.renderConfig.qualityPreset, 'balanced');
  assert.equal(manifest.renderConfig.samples, 32);
  assert.equal(manifest.renderConfig.resolution, '720x1280');
  assert.ok(manifest.frames.length > 0);
  const firstActor = manifest.frames[0].actors[0];
  assert.equal(typeof firstActor.y, 'number');
  assert.ok(Array.isArray(manifest.frames[0].fx));
});

test('local_blender_bridge.py HTTP lifecycle: pairing, origin/auth guards, job render, batched ZIP download, cancel, & cleanup', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lbb_subprocess_'));
  const workDir = path.join(tmpDir, 'bridge_state');
  const sampleJpgPath = path.join(tmpDir, 'sample.jpg');
  let bridge: { baseUrl: string; stop: () => Promise<void> } | null = null;

  try {
    const jpgBuf = await generateTestJpegBuffer(160, 284);
    await fs.writeFile(sampleJpgPath, jpgBuf);
    const mockBlender = await createMockBlenderExecutable(tmpDir, sampleJpgPath, 0.03);

    bridge = await startLocalBridgeSubprocess({
      workDir,
      blenderBin: mockBlender,
      pairCode: 'RTX205',
    });

    // 1. /health reports hardware probe + actual bound port + paired=false
    const healthResp = await fetch(`${bridge.baseUrl}/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as {
      ok: boolean;
      port: number;
      paired: boolean;
      hardware: { blenderDetected: boolean; blenderVersion: string; gpus: string[]; optixAvailable: boolean };
    };
    assert.equal(healthJson.ok, true);
    assert.ok(healthJson.port > 0);
    assert.equal(healthJson.paired, false);
    assert.equal(healthJson.hardware.blenderDetected, true);
    assert.equal(healthJson.hardware.blenderVersion, 'Blender 5.3.0');
    assert.deepEqual(healthJson.hardware.gpus, ['OPTIX:NVIDIA GeForce RTX 2050']);
    assert.equal(healthJson.hardware.optixAvailable, true);
    assert.equal('token' in healthJson, false);

    // 2. Untrusted Origin rejected -> 403; Allowed localhost Origin gets PNA + CORS headers
    const evilOriginResp = await fetch(`${bridge.baseUrl}/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilOriginResp.status, 403);

    for (const allowedOrigin of [
      'http://localhost:3000',
      'https://ais-pre-studio.run.app',
      'https://studio-preview.googleusercontent.com',
    ]) {
      const goodPreflight: Response = await fetch(`${bridge.baseUrl}/jobs`, {
        method: 'OPTIONS',
        headers: { Origin: allowedOrigin },
      });
      assert.equal(goodPreflight.status, 204);
      assert.equal(goodPreflight.headers.get('access-control-allow-origin'), allowedOrigin);
      assert.equal(goodPreflight.headers.get('access-control-allow-private-network'), 'true');
    }

    // 3. Unauthenticated /status & /jobs -> 401
    const unauthJobs = await fetch(`${bridge.baseUrl}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthJobs.status, 401);

    // 4. Pairing: wrong code -> 403, valid code -> 200 Bearer token
    const badPair = await fetch(`${bridge.baseUrl}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'WRONG1' }),
    });
    assert.equal(badPair.status, 403);

    const goodPair = await fetch(`${bridge.baseUrl}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'RTX205' }),
    });
    assert.equal(goodPair.status, 200);
    const pairJson = (await goodPair.json()) as { ok: boolean; token: string; tokenPrefix: string; paired: boolean };
    assert.equal(pairJson.ok, true);
    assert.ok(pairJson.token.startsWith('lbb_'));
    assert.equal(pairJson.paired, true);

    const statusResp = await fetch(`${bridge.baseUrl}/status`, {
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(statusResp.status, 200);
    const statusJson = (await statusResp.json()) as Record<string, unknown>;
    assert.equal(statusJson.paired, true);
    assert.equal('token' in statusJson, false);

    // 5. Submit 5-frame job -> wait for completion -> download batched ZIPs + single frame -> delete cleanup
    const miniFrames = Array.from({ length: 5 }, (_, i) => ({
      f: i,
      cam: { pos: [0, 3, 12], look: [0, 1.5, 0], fov: 45 },
      light: { az: 112, el: 45, sun: [1.2, 1.1, 0.97], amb: [0.35, 0.36, 0.45], mid: '#8fb7e6' },
      actors: [],
      fx: [],
    }));
    const submitResp = await fetch(`${bridge.baseUrl}/jobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pairJson.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        projectId: 'proj-mini',
        engine: 'EEVEE',
        qualityPreset: 'balanced',
        samples: 32,
        device: 'auto',
        resolution: '720x1280',
        manifest: {
          projectId: 'proj-mini',
          fps: 30,
          biome: 'town_square',
          shots: [
            { index: 0, title: 'Opening', startFrame: 0, endFrame: 3 },
            { index: 1, title: 'Ending', startFrame: 3, endFrame: 5 },
          ],
          characters: [],
          frames: miniFrames,
        },
      }),
    });
    assert.equal(submitResp.status, 202);
    const jobCreated = (await submitResp.json()) as { jobId: string; totalFrames: number };
    assert.equal(jobCreated.totalFrames, 5);

    let finalJob: { status: string; renderedFrames: number; progress: number; currentShotTitle?: string } | null = null;
    for (let i = 0; i < 60; i++) {
      const pollResp: Response = await fetch(`${bridge.baseUrl}/jobs/${jobCreated.jobId}`, {
        headers: { Authorization: `Bearer ${pairJson.token}` },
      });
      assert.equal(pollResp.status, 200);
      const pollJson = (await pollResp.json()) as {
        status: string;
        renderedFrames: number;
        progress: number;
        currentShotTitle?: string;
      };
      if (pollJson.status === 'completed' || pollJson.status === 'failed') {
        finalJob = pollJson;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(finalJob);
    assert.equal(finalJob.status, 'completed');
    assert.equal(finalJob.renderedFrames, 5);
    assert.equal(finalJob.progress, 100);

    // Batch 1 (start=0, limit=3)
    const batch1Resp = await fetch(`${bridge.baseUrl}/jobs/${jobCreated.jobId}/frames?format=zip&start=0&limit=3`, {
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(batch1Resp.status, 200);
    assert.equal(batch1Resp.headers.get('x-total-frames'), '5');
    assert.equal(batch1Resp.headers.get('x-batch-count'), '3');
    assert.equal(batch1Resp.headers.get('x-has-more'), '1');
    const zip1 = await JSZip.loadAsync(Buffer.from(await batch1Resp.arrayBuffer()));
    assert.deepEqual(Object.keys(zip1.files).sort(), ['f0000.jpg', 'f0001.jpg', 'f0002.jpg']);

    // Batch 2 (start=3, limit=3)
    const batch2Resp = await fetch(`${bridge.baseUrl}/jobs/${jobCreated.jobId}/frames?format=zip&start=3&limit=3`, {
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(batch2Resp.status, 200);
    assert.equal(batch2Resp.headers.get('x-batch-count'), '2');
    assert.equal(batch2Resp.headers.get('x-has-more'), '0');
    const zip2 = await JSZip.loadAsync(Buffer.from(await batch2Resp.arrayBuffer()));
    assert.deepEqual(Object.keys(zip2.files).sort(), ['f0003.jpg', 'f0004.jpg']);

    // Single JPEG preview endpoint
    const singleResp = await fetch(`${bridge.baseUrl}/jobs/${jobCreated.jobId}/frames?format=single&frame=0`, {
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(singleResp.status, 200);
    assert.match(singleResp.headers.get('content-type') || '', /image\/jpeg/i);

    // DELETE cleans up temporary bridge job folder
    const jobDirOnDisk = path.join(workDir, 'work', jobCreated.jobId);
    assert.equal(fsSync.existsSync(jobDirOnDisk), true);
    const delResp = await fetch(`${bridge.baseUrl}/jobs/${jobCreated.jobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(delResp.status, 200);
    assert.equal(fsSync.existsSync(jobDirOnDisk), false);

    // 6. Cancellation test with slow frames
    await bridge.stop();
    bridge = null;
    const slowBlender = await createMockBlenderExecutable(tmpDir, sampleJpgPath, 0.45);
    bridge = await startLocalBridgeSubprocess({
      workDir,
      blenderBin: slowBlender,
      pairCode: 'CANCEL1',
    });
    // Bridge persisted token hash in state.json -> previous token still works
    const slowSubmit = await fetch(`${bridge.baseUrl}/jobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pairJson.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        projectId: 'proj-cancel',
        engine: 'EEVEE',
        qualityPreset: 'balanced',
        manifest: {
          projectId: 'proj-cancel',
          fps: 30,
          biome: 'town_square',
          shots: [],
          characters: [],
          frames: Array.from({ length: 20 }, (_, i) => ({
            f: i,
            cam: { pos: [0, 3, 12], look: [0, 1.5, 0], fov: 45 },
            light: { az: 112, el: 45, sun: [1, 1, 1], amb: [0.3, 0.3, 0.3], mid: '#8fb7e6' },
            actors: [],
          })),
        },
      }),
    });
    assert.equal(slowSubmit.status, 202);
    const slowJob = (await slowSubmit.json()) as { jobId: string };
    await new Promise((r) => setTimeout(r, 250));
    const cancelResp = await fetch(`${bridge.baseUrl}/jobs/${slowJob.jobId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pairJson.token}` },
    });
    assert.equal(cancelResp.status, 200);
    const cancelJson = (await cancelResp.json()) as { ok: boolean; job: { status: string } };
    assert.equal(cancelJson.ok, true);
    assert.equal(cancelJson.job.status, 'cancelled');
  } finally {
    if (bridge) await bridge.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Studio server API integration: local-bridge status/settings/pair, downloads, manifest, & batched FFmpeg mux', async () => {
  const prevBridgeState = await fs.readFile(BRIDGE_STATE_PATH, 'utf8').catch(() => null);
  const prevSettings = await getLocalBlenderSettings().catch(() => null);
  await initStorage();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lbb_studio_srv_'));
  const workDir = path.join(tmpDir, 'bridge_state');
  const sampleJpgPath = path.join(tmpDir, 'sample.jpg');
  let bridge: { baseUrl: string; stop: () => Promise<void> } | null = null;

  const tempProjectId = `test-local-bridge-${Date.now().toString(36)}`;
  const demo = createPigWarDemoProject();
  demo.id = tempProjectId;
  demo.title = 'Local Bridge Mux Integration';
  // Use a short 6-frame shot plan for quick real FFmpeg muxing
  demo.shotPlan!.totalFrames = 6;
  demo.shotPlan!.shots = [
    {
      ...demo.shotPlan!.shots[0],
      startFrame: 0,
      endFrame: 6,
    },
  ];
  demo.render.totalFrames = 6;
  await saveProject(demo);
  await buildProjectAudio(demo);

  const app = createStudioApp({ port: 0 });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const studioUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const jpgBuf = await generateTestJpegBuffer(720, 1280, '#c53030');
    await fs.writeFile(sampleJpgPath, jpgBuf);
    const mockBlender = await createMockBlenderExecutable(tmpDir, sampleJpgPath, 0.01);
    bridge = await startLocalBridgeSubprocess({
      workDir,
      blenderBin: mockBlender,
      pairCode: 'STUDIO9',
    });

    // 1. Update Studio settings cleanly & point to ephemeral local bridge URL
    const putSettings = await fetch(`${studioUrl}/api/blender/local-bridge/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        autoRenderEnabled: true,
        bridgeUrl: bridge.baseUrl,
        engine: 'EEVEE',
        qualityPreset: 'balanced',
      }),
    });
    assert.equal(putSettings.status, 200);
    const settingsJson = (await putSettings.json()) as {
      ok: boolean;
      settings: { autoRenderEnabled: boolean; samples: number; resolution: string; engine: string };
    };
    assert.equal(settingsJson.ok, true);
    assert.equal(settingsJson.settings.autoRenderEnabled, true);
    assert.equal(settingsJson.settings.samples, 32);
    assert.equal(settingsJson.settings.resolution, '720x1280');

    // 2. Pair server with local bridge (no secret token / tokenPrefix leaked to UI)
    const pairResp = await fetch(`${studioUrl}/api/blender/local-bridge/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'STUDIO9', bridgeUrl: bridge.baseUrl }),
    });
    assert.equal(pairResp.status, 200);
    const pairJson = (await pairResp.json()) as Record<string, unknown>;
    assert.equal(pairJson.ok, true);
    assert.equal(pairJson.paired, true);
    assert.equal('token' in pairJson, false);
    assert.equal('tokenPrefix' in pairJson, false);

    const statusResp = await fetch(`${studioUrl}/api/blender/local-bridge/status`);
    assert.equal(statusResp.status, 200);
    const statusJson = (await statusResp.json()) as {
      serverPaired: boolean;
      tokenPrefix: string | null;
      probe: { reachable: boolean; health: { paired: boolean; hardware: { blenderDetected: boolean } } };
    };
    assert.equal(statusJson.serverPaired, true);
    assert.equal(statusJson.tokenPrefix, null);
    assert.equal(statusJson.probe.reachable, true);
    assert.equal(statusJson.probe.health.paired, true);
    assert.equal(statusJson.probe.health.hardware.blenderDetected, true);

    // 2b. Test Connection diagnostic endpoint (reachable + paired + tokenValid) and unreachable case
    const testOkResp = await fetch(`${studioUrl}/api/blender/local-bridge/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bridgeUrl: bridge.baseUrl }),
    });
    assert.equal(testOkResp.status, 200);
    const testOkJson = (await testOkResp.json()) as {
      ok: boolean;
      reachable: boolean;
      paired: boolean;
      tokenValid: boolean;
      latencyMs: number | null;
      hardware: { blenderDetected: boolean; blenderVersion: string; optixAvailable: boolean } | null;
    };
    assert.equal(testOkJson.ok, true);
    assert.equal(testOkJson.reachable, true);
    assert.equal(testOkJson.paired, true);
    assert.equal(testOkJson.tokenValid, true);
    assert.equal(typeof testOkJson.latencyMs, 'number');
    assert.equal(testOkJson.hardware?.blenderDetected, true);
    assert.equal(testOkJson.hardware?.blenderVersion, 'Blender 5.3.0');
    assert.equal(testOkJson.hardware?.optixAvailable, true);

    const testFailResp = await fetch(`${studioUrl}/api/blender/local-bridge/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bridgeUrl: 'http://127.0.0.1:17499' }),
    });
    assert.equal(testFailResp.status, 200);
    const testFailJson = (await testFailResp.json()) as { ok: boolean; reachable: boolean; tokenValid: boolean; error?: string };
    assert.equal(testFailJson.ok, false);
    assert.equal(testFailJson.reachable, false);
    assert.equal(testFailJson.tokenValid, false);
    assert.ok(testFailJson.error);

    // 3. Download endpoints return 200 with expected headers and non-HTML valid content
    for (const ep of ['script', 'install-ps1', 'start-ps1', 'studio-ps1', 'setup-md']) {
      const dlResp = await fetch(`${studioUrl}/api/blender/local-bridge/${ep}`);
      assert.equal(dlResp.status, 200, `Expected 200 from /api/blender/local-bridge/${ep}`);
      assert.equal(dlResp.headers.get('x-content-type-options'), 'nosniff');
      const text = await dlResp.text();
      assert.ok(text.length > 100);
      assert.equal(isHtmlSecurityInterstitial(text), false);
      if (ep === 'script') {
        assert.match(dlResp.headers.get('content-type') || '', /text\/x-python/i);
        assert.match(dlResp.headers.get('content-disposition') || '', /filename="local_blender_bridge\.py"/);
        assert.equal(text.startsWith('#!/usr/bin/env python3'), true);
      }
    }

    // 4. Manifest endpoint (default Draft 540x960 + explicit Balanced 720x1280)
    const defaultManifestResp = await fetch(`${studioUrl}/api/projects/${tempProjectId}/blender/manifest`);
    assert.equal(defaultManifestResp.status, 200);
    const defaultManifestJson = (await defaultManifestResp.json()) as {
      renderConfig: { qualityPreset: string; resolution: string; engine: string };
    };
    assert.equal(defaultManifestJson.renderConfig.qualityPreset, 'draft');
    assert.equal(defaultManifestJson.renderConfig.resolution, '540x960');
    assert.equal(defaultManifestJson.renderConfig.engine, 'EEVEE');

    const manifestResp = await fetch(
      `${studioUrl}/api/projects/${tempProjectId}/blender/manifest?engine=EEVEE&qualityPreset=balanced&resolution=720x1280`
    );
    assert.equal(manifestResp.status, 200);
    const manifestJson = (await manifestResp.json()) as { frames: unknown[]; renderConfig: { resolution: string } };
    assert.equal(manifestJson.frames.length, 6);
    assert.equal(manifestJson.renderConfig.resolution, '720x1280');

    // 5. Batched frame ZIP ingestion -> real FFmpeg MP4 mux + contact sheet
    const z1 = new JSZip();
    const z2 = new JSZip();
    for (let i = 0; i < 3; i++) z1.file(`f000${i}.jpg`, jpgBuf);
    for (let i = 3; i < 6; i++) z2.file(`f000${i}.jpg`, jpgBuf);
    const z1Buf = await z1.generateAsync({ type: 'nodebuffer' });
    const z2Buf = await z2.generateAsync({ type: 'nodebuffer' });

    const up1 = await fetch(
      `${studioUrl}/api/projects/${tempProjectId}/blender/batch-frames?batchIndex=0&finalize=0&resolution=720x1280&engineLabel=Local+Blender+EEVEE`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: new Uint8Array(z1Buf),
      }
    );
    assert.equal(up1.status, 200);

    const up2 = await fetch(
      `${studioUrl}/api/projects/${tempProjectId}/blender/batch-frames?batchIndex=1&finalize=1&resolution=720x1280&engineLabel=Local+Blender+EEVEE`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: new Uint8Array(z2Buf),
      }
    );
    assert.equal(up2.status, 200);
    const finalizedProj = (await up2.json()) as {
      render: { state: string; hasVideo: boolean; hasContactSheet: boolean; videoSizeBytes?: number; renderEngineLabel?: string };
    };
    assert.equal(finalizedProj.render.state, 'completed');
    assert.equal(finalizedProj.render.hasVideo, true);
    assert.equal(finalizedProj.render.hasContactSheet, true);
    assert.ok((finalizedProj.render.videoSizeBytes || 0) > 1000);
    assert.equal(finalizedProj.render.renderEngineLabel, 'Local Blender EEVEE');

    const paths = projectPaths(tempProjectId);
    assert.equal(fsSync.existsSync(paths.finalMp4), true);
    assert.equal(fsSync.existsSync(paths.contactSheet), true);
  } finally {
    if (bridge) await bridge.stop();
    await unpairLocalBridgeFromServer().catch(() => undefined);
    if (prevSettings) {
      await updateLocalBlenderSettings(prevSettings).catch(() => undefined);
    }
    await deleteProject(tempProjectId).catch(() => undefined);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
    if (prevBridgeState !== null) {
      await fs.writeFile(BRIDGE_STATE_PATH, prevBridgeState, 'utf8');
    } else {
      await fs.unlink(BRIDGE_STATE_PATH).catch(() => undefined);
    }
  }
});
