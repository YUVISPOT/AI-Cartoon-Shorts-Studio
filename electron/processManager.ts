import { spawn, execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  redactSensitiveText,
  type DependencyCheckReport,
} from '../server/desktopConfig';
import type { LocalBridgeHardwareInfo } from '../src/shared/types';

const execFileAsync = promisify(execFile);

export type DesktopStartupPhase =
  | 'booting'
  | 'starting_backend'
  | 'detecting_dependencies'
  | 'starting_bridge'
  | 'pairing_bridge'
  | 'ready'
  | 'degraded'
  | 'error'
  | 'stopping'
  | 'stopped';

export interface DesktopStartupState {
  phase: DesktopStartupPhase;
  statusLabel: string;
  backend: {
    running: boolean;
    port: number | null;
    url: string | null;
    pid: number | null;
    error: string | null;
  };
  bridge: {
    running: boolean;
    port: number | null;
    url: string | null;
    pid: number | null;
    paired: boolean;
    error: string | null;
    hardware: LocalBridgeHardwareInfo | null;
  };
  dependencies: DependencyCheckReport | null;
  logs: string[];
  updatedAt: string;
}

export interface DesktopServiceManagerOptions {
  dataDir: string;
  resourcesDir: string;
  staticDir: string;
  backendEntry: string;
  nodeExecutable?: string;
  useElectronRunAsNode?: boolean;
  bridgeScriptPath: string;
  preferredBackendPorts?: number[];
  preferredBridgePorts?: number[];
  settingsSecret?: string;
  extraEnv?: Record<string, string>;
  onStateChange?: (state: DesktopStartupState) => void;
}

function canBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const bound = typeof addr === 'object' && addr ? addr.port : null;
      srv.close(() => resolve(bound));
    });
  });
}

export async function findAvailablePort(
  preferredPorts: number[] = [],
  host = '127.0.0.1'
): Promise<number> {
  for (const cand of preferredPorts) {
    if (Number.isInteger(cand) && cand >= 1024 && cand <= 65535) {
      const bound = await canBindPort(cand, host);
      if (bound !== null) return bound;
    }
  }
  const ephemeral = await canBindPort(0, host);
  if (ephemeral === null) {
    throw new Error(`Unable to allocate a free TCP port on ${host}`);
  }
  return ephemeral;
}

function isPidRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function terminateTrackedPid(
  pid: number,
  child?: ChildProcess | null,
  timeoutMs = 3500
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  const waitExit = new Promise<void>((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  if (process.platform === 'win32') {
    // Only kill the exact tracked PID tree spawned by this app; never match by image name.
    await execFileAsync('taskkill', ['/PID', String(pid), '/T'], { timeout: 2500 }).catch(() => undefined);
    await waitExit;
    if (isPidRunning(pid)) {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 2500 }).catch(() => undefined);
    }
    return;
  }

  try {
    if (child && !child.killed) {
      child.kill('SIGTERM');
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    return;
  }

  await waitExit;
  if (isPidRunning(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

async function fetchJsonWithTimeout<T>(url: string, init?: RequestInit, timeoutMs = 2000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await resp.text();
    const data = (text ? JSON.parse(text) : {}) as T & { error?: string };
    if (!resp.ok) {
      throw new Error(data?.error || `HTTP ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHttpReady<T>(
  url: string,
  check: (data: T) => boolean,
  isAborted: () => boolean,
  timeoutMs = 20000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    if (isAborted()) {
      throw new Error('Startup aborted because service stopped.');
    }
    try {
      const data = await fetchJsonWithTimeout<T>(url, undefined, 1500);
      if (check(data)) return data;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Timed out waiting for ${url}`);
}

export class DesktopServiceManager {
  private readonly opts: DesktopServiceManagerOptions;
  private readonly trackedPids = new Set<number>();
  private backendChild: ChildProcess | null = null;
  private bridgeChild: ChildProcess | null = null;
  private stopping = false;
  private state: DesktopStartupState;

  constructor(opts: DesktopServiceManagerOptions) {
    this.opts = opts;
    this.state = {
      phase: 'booting',
      statusLabel: 'Initializing desktop workspace...',
      backend: { running: false, port: null, url: null, pid: null, error: null },
      bridge: { running: false, port: null, url: null, pid: null, paired: false, error: null, hardware: null },
      dependencies: null,
      logs: [],
      updatedAt: new Date().toISOString(),
    };
  }

  getState(): DesktopStartupState {
    return {
      ...this.state,
      backend: { ...this.state.backend },
      bridge: { ...this.state.bridge },
      logs: [...this.state.logs],
    };
  }

  getTrackedPids(): number[] {
    return Array.from(this.trackedPids);
  }

  private appendLog(source: string, rawLine: string): void {
    const clean = redactSensitiveText(rawLine.trim());
    if (!clean) return;
    const stamped = `[${new Date().toLocaleTimeString()}] [${source}] ${clean}`;
    this.state.logs.push(stamped);
    if (this.state.logs.length > 140) {
      this.state.logs.splice(0, this.state.logs.length - 140);
    }
  }

  private setState(patch: Partial<DesktopStartupState>): void {
    this.state = {
      ...this.state,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.opts.onStateChange?.(this.getState());
  }

  private spawnBackend(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(this.opts.backendEntry)) {
        reject(new Error(`Studio backend entry not found: ${this.opts.backendEntry}`));
        return;
      }

      const nodeBin = this.opts.nodeExecutable || process.execPath;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...(this.opts.extraEnv || {}),
        NODE_ENV: 'production',
        PORT: String(port),
        HOST: '127.0.0.1',
        STUDIO_DESKTOP_MODE: '1',
        STUDIO_DATA_DIR: this.opts.dataDir,
        STUDIO_RESOURCES_DIR: this.opts.resourcesDir,
        STUDIO_STATIC_DIR: this.opts.staticDir,
      };
      if (this.opts.useElectronRunAsNode) {
        env.ELECTRON_RUN_AS_NODE = '1';
      } else {
        delete env.ELECTRON_RUN_AS_NODE;
      }
      const unpackedNodeModules = path.join(this.opts.resourcesDir, 'app.asar.unpacked', 'node_modules');
      const localNodeModules = path.resolve(path.dirname(this.opts.backendEntry), '..', 'node_modules');
      const nodePathEntries = [
        ...(fs.existsSync(unpackedNodeModules) ? [unpackedNodeModules] : []),
        ...(fs.existsSync(localNodeModules) ? [localNodeModules] : []),
        ...(env.NODE_PATH ? [env.NODE_PATH] : []),
      ];
      if (nodePathEntries.length > 0) {
        env.NODE_PATH = nodePathEntries.join(path.delimiter);
      }
      if (this.opts.settingsSecret) {
        env.STUDIO_SETTINGS_SECRET = this.opts.settingsSecret;
      }

      const child = spawn(nodeBin, [this.opts.backendEntry], {
        cwd: this.opts.dataDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      this.backendChild = child;
      if (child.pid) {
        this.trackedPids.add(child.pid);
      }
      this.state.backend = {
        running: true,
        port,
        url: `http://127.0.0.1:${port}`,
        pid: child.pid ?? null,
        error: null,
      };

      let settled = false;
      child.stdout?.on('data', (chunk: Buffer) => {
        for (const ln of chunk.toString('utf8').split(/\r?\n/)) {
          this.appendLog('backend', ln);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        for (const ln of chunk.toString('utf8').split(/\r?\n/)) {
          this.appendLog('backend', ln);
        }
      });

      child.once('error', (err) => {
        this.appendLog('backend', `Process error: ${err.message}`);
        this.state.backend.running = false;
        this.state.backend.error = err.message;
        if (child.pid) this.trackedPids.delete(child.pid);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      child.once('exit', (code, sig) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.backend.running = false;
        this.state.backend.pid = null;
        if (!this.stopping && code !== 0) {
          const msg = `Studio backend exited unexpectedly (code=${code ?? 'null'}, signal=${sig ?? 'none'})`;
          this.appendLog('backend', msg);
          this.state.backend.error = msg;
          this.setState({
            phase: 'error',
            statusLabel: msg,
          });
        }
      });

      settled = true;
      resolve();
    });
  }

  private parsePythonSpec(spec: string): { cmd: string; prefix: string[] } | null {
    const clean = spec.trim();
    if (!clean) return null;
    if (clean.endsWith(' -3')) {
      return { cmd: clean.slice(0, -3).trim(), prefix: ['-3'] };
    }
    return { cmd: clean, prefix: [] };
  }

  private async spawnBridge(
    bridgePort: number,
    pythonSpec: string,
    ephemeralPairCode: string,
    blenderBin: string | null
  ): Promise<void> {
    const parsedPy = this.parsePythonSpec(pythonSpec);
    if (!parsedPy || !fs.existsSync(this.opts.bridgeScriptPath)) {
      throw new Error('Python 3 runtime or local_blender_bridge.py is unavailable.');
    }

    const bridgeWorkDir = path.join(this.opts.dataDir, 'bridge');
    fs.mkdirSync(bridgeWorkDir, { recursive: true });

    const args = [
      ...parsedPy.prefix,
      this.opts.bridgeScriptPath,
      '--port',
      String(bridgePort),
      '--work-dir',
      bridgeWorkDir,
    ];
    if (blenderBin) {
      args.push('--blender', blenderBin);
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      STUDIO_BRIDGE_PORT: String(bridgePort),
      STUDIO_BRIDGE_PAIR_CODE: ephemeralPairCode,
      STUDIO_BRIDGE_STATE_DIR: bridgeWorkDir,
      STUDIO_PARENT_PID: String(process.pid),
    };
    if (blenderBin) {
      env.STUDIO_BLENDER_BIN = blenderBin;
    }

    await new Promise<void>((resolve, reject) => {
      const child = spawn(parsedPy.cmd, args, {
        cwd: this.opts.dataDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.bridgeChild = child;
      if (child.pid) {
        this.trackedPids.add(child.pid);
      }
      this.state.bridge = {
        ...this.state.bridge,
        running: true,
        port: bridgePort,
        url: `http://127.0.0.1:${bridgePort}`,
        pid: child.pid ?? null,
        paired: false,
        error: null,
      };

      let settled = false;
      child.stdout?.on('data', (chunk: Buffer) => {
        for (const ln of chunk.toString('utf8').split(/\r?\n/)) {
          // Redact pairing codes from stored logs too
          const safe = ln.includes('Pairing Code') ? 'Pairing Code  : [MANAGED INTERNALLY]' : ln;
          this.appendLog('bridge', safe);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        for (const ln of chunk.toString('utf8').split(/\r?\n/)) {
          this.appendLog('bridge', ln);
        }
      });
      child.once('error', (err) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.bridge.running = false;
        this.state.bridge.error = err.message;
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.once('exit', (code) => {
        if (child.pid) this.trackedPids.delete(child.pid);
        this.state.bridge.running = false;
        this.state.bridge.pid = null;
        if (!this.stopping && code !== 0) {
          this.state.bridge.error = `Local Blender Bridge exited (code=${code ?? 'null'})`;
          this.appendLog('bridge', this.state.bridge.error);
        }
      });
      settled = true;
      resolve();
    });
  }

  async startAll(): Promise<DesktopStartupState> {
    this.stopping = false;
    fs.mkdirSync(this.opts.dataDir, { recursive: true });
    this.setState({
      phase: 'starting_backend',
      statusLabel: 'Starting Studio production server...',
    });

    const backendPort = await findAvailablePort(this.opts.preferredBackendPorts || [0], '127.0.0.1');
    await this.spawnBackend(backendPort);

    const backendUrl = `http://127.0.0.1:${backendPort}`;
    await waitForHttpReady<{ ok: boolean; ready?: boolean }>(
      `${backendUrl}/api/health`,
      (d) => Boolean(d?.ok && d?.ready !== false),
      () => this.stopping || !this.state.backend.running,
      25000
    );

    this.setState({
      phase: 'detecting_dependencies',
      statusLabel: 'Detecting Blender 5.x, Python, and FFmpeg...',
    });
    const deps = await fetchJsonWithTimeout<DependencyCheckReport>(`${backendUrl}/api/desktop/dependencies`, undefined, 15000);
    this.setState({ dependencies: deps });

    const blenderItem = deps.items.find((i) => i.id === 'blender');
    const pythonItem = deps.items.find((i) => i.id === 'python');
    const ffmpegItem = deps.items.find((i) => i.id === 'ffmpeg');
    const scriptItem = deps.items.find((i) => i.id === 'bridgeScript');

    if (!pythonItem?.found || !pythonItem.path || !scriptItem?.found) {
      const missingMsg = !pythonItem?.found
        ? 'Python 3 not found — Secondary WebGL Preview ready (install Python 3 or Blender for Primary Blender rendering).'
        : 'Bundled bridge script missing — Secondary WebGL Preview remains active.';
      this.appendLog('desktop', missingMsg);
      this.setState({
        phase: 'degraded',
        statusLabel: !ffmpegItem?.found
          ? 'FFmpeg not found. Open Settings to configure FFmpeg and Python.'
          : missingMsg,
      });
      return this.getState();
    }

    this.setState({
      phase: 'starting_bridge',
      statusLabel: blenderItem?.found
        ? `Launching Local Blender Bridge (${blenderItem.version || 'Blender'})...`
        : 'Launching Local Blender Bridge service...',
    });

    const bridgePort = await findAvailablePort(this.opts.preferredBridgePorts || [17420, 0], '127.0.0.1');
    const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
    const ephemeralCode = crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase();

    await this.spawnBridge(bridgePort, pythonItem.path, ephemeralCode, blenderItem?.path || null);
    const bridgeHealth = await waitForHttpReady<{ ok: boolean; hardware?: LocalBridgeHardwareInfo }>(
      `${bridgeUrl}/health`,
      (d) => Boolean(d?.ok),
      () => this.stopping || !this.state.bridge.running,
      25000
    );

    this.setState({
      phase: 'pairing_bridge',
      statusLabel: 'Pairing Studio with Local Blender Bridge securely...',
      bridge: {
        ...this.state.bridge,
        hardware: bridgeHealth.hardware || null,
      },
    });

    await fetchJsonWithTimeout(
      `${backendUrl}/api/blender/local-bridge/settings`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bridgeUrl,
          ...(blenderItem?.found ? { autoRenderEnabled: true } : {}),
        }),
      },
      4000
    );

    // Check if an existing persisted bridge token already matches cleanly; if not, auto-pair with ephemeralCode.
    const testRes = await fetchJsonWithTimeout<{ reachable: boolean; tokenValid: boolean; hardware: LocalBridgeHardwareInfo | null }>(
      `${backendUrl}/api/blender/local-bridge/test`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridgeUrl }),
      },
      5000
    );

    let paired = Boolean(testRes.reachable && testRes.tokenValid);
    let hardware = testRes.hardware || bridgeHealth.hardware || null;
    if (!paired) {
      const pairRes = await fetchJsonWithTimeout<{ paired: boolean; hardware: LocalBridgeHardwareInfo }>(
        `${backendUrl}/api/blender/local-bridge/pair`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: ephemeralCode, bridgeUrl }),
        },
        5000
      );
      paired = Boolean(pairRes.paired);
      hardware = pairRes.hardware || hardware;
    }

    const readyPhase: DesktopStartupPhase = !ffmpegItem?.found || !blenderItem?.found ? 'degraded' : 'ready';
    const readyLabel =
      readyPhase === 'ready'
        ? `Ready · ${hardware?.blenderVersion || 'Blender connected'} · FFmpeg verified`
        : !ffmpegItem?.found
          ? 'FFmpeg not detected. Configure FFmpeg in Settings before exporting MP4.'
          : 'Desktop ready (Blender not detected — set blender.exe in Settings for Primary Blender renders, or use Secondary WebGL Preview).';

    this.setState({
      phase: readyPhase,
      statusLabel: readyLabel,
      bridge: {
        ...this.state.bridge,
        paired,
        hardware,
      },
    });
    return this.getState();
  }

  async stopAll(): Promise<void> {
    this.stopping = true;
    this.setState({
      phase: 'stopping',
      statusLabel: 'Shutting down Studio background services...',
    });

    const bridgePid = this.bridgeChild?.pid;
    const bridgeChild = this.bridgeChild;
    this.bridgeChild = null;
    if (bridgePid) {
      await terminateTrackedPid(bridgePid, bridgeChild, 3500);
      this.trackedPids.delete(bridgePid);
    }

    const backendPid = this.backendChild?.pid;
    const backendChild = this.backendChild;
    this.backendChild = null;
    if (backendPid) {
      await terminateTrackedPid(backendPid, backendChild, 3500);
      this.trackedPids.delete(backendPid);
    }

    this.state.backend = { running: false, port: null, url: null, pid: null, error: null };
    this.state.bridge = {
      running: false,
      port: null,
      url: null,
      pid: null,
      paired: false,
      error: null,
      hardware: null,
    };
    this.setState({
      phase: 'stopped',
      statusLabel: 'All managed Studio services stopped.',
    });
  }

  async restartAll(): Promise<DesktopStartupState> {
    await this.stopAll();
    return this.startAll();
  }
}
