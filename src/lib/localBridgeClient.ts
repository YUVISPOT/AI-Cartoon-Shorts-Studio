import type {
  BlenderRenderConfig,
  LocalBridgeConnectionStatus,
  LocalBridgeHardwareInfo,
  LocalBridgeHealthResponse,
  LocalBridgeJobState,
  Project,
} from '../shared/types';
import { api } from './api';

const TOKEN_STORAGE_KEY = 'studio_local_blender_bridge_token';

export const DEFAULT_LOCAL_BRIDGE_URL = 'http://127.0.0.1:17420';

export function getStoredLocalBridgeToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredLocalBridgeToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isHostedHttpsContext(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  const host = window.location.hostname.toLowerCase();
  return proto === 'https:' && host !== 'localhost' && host !== '127.0.0.1';
}

export interface BrowserBridgeProbeResult {
  reachable: boolean;
  browserBlocked: boolean;
  health: LocalBridgeHealthResponse | null;
  verifiedToken: boolean;
  status: LocalBridgeConnectionStatus;
  hardware: LocalBridgeHardwareInfo | null;
  error?: string;
}

export async function probeLocalBridgeFromBrowser(
  bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL,
  refreshHardware = false
): Promise<BrowserBridgeProbeResult> {
  const base = String(bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL).replace(/\/$/, '');
  const url = `${base}/health${refreshHardware ? '?refresh=1' : ''}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2200);
  try {
    const resp = await fetch(url, { mode: 'cors', signal: ctrl.signal });
    if (!resp.ok) {
      return {
        reachable: false,
        browserBlocked: false,
        health: null,
        verifiedToken: false,
        status: 'not_running',
        hardware: null,
        error: `Bridge responded HTTP ${resp.status}`,
      };
    }
    const health = (await resp.json()) as LocalBridgeHealthResponse;
    const token = getStoredLocalBridgeToken();
    let verifiedToken = false;
    if (token) {
      try {
        const stResp = await fetch(`${base}/status`, {
          mode: 'cors',
          headers: { Authorization: `Bearer ${token}` },
        });
        verifiedToken = stResp.ok;
        if (stResp.status === 401) {
          setStoredLocalBridgeToken(null);
        }
      } catch {
        verifiedToken = false;
      }
    }

    const hw = health.hardware || null;
    let status: LocalBridgeConnectionStatus = 'waiting_for_pairing';
    if (verifiedToken) {
      status = hw?.blenderDetected ? 'blender_detected' : 'connected';
    } else if (!health.paired) {
      status = 'waiting_for_pairing';
    } else {
      status = 'waiting_for_pairing';
    }

    return {
      reachable: true,
      browserBlocked: false,
      health,
      verifiedToken,
      status,
      hardware: hw,
    };
  } catch (err) {
    const hostedBlocked = isHostedHttpsContext();
    return {
      reachable: false,
      browserBlocked: hostedBlocked,
      health: null,
      verifiedToken: false,
      status: hostedBlocked ? 'browser_blocked' : 'not_running',
      hardware: null,
      error: err instanceof Error ? err.message : 'Local bridge unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface BrowserBridgeTestResult {
  reachable: boolean;
  browserBlocked: boolean;
  latencyMs: number | null;
  paired: boolean;
  tokenValid: boolean;
  hardware: LocalBridgeHardwareInfo | null;
  error?: string;
}

export async function testLocalBridgeFromBrowser(
  bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL
): Promise<BrowserBridgeTestResult> {
  const started = Date.now();
  const res = await probeLocalBridgeFromBrowser(bridgeUrl, true);
  return {
    reachable: res.reachable,
    browserBlocked: res.browserBlocked,
    latencyMs: res.reachable ? Math.max(1, Date.now() - started) : null,
    paired: Boolean(res.health?.paired),
    tokenValid: res.verifiedToken,
    hardware: res.hardware,
    error: res.error,
  };
}

export async function pairLocalBridgeFromBrowser(
  code: string,
  bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL
): Promise<{ ok: boolean; hardware: LocalBridgeHardwareInfo }> {
  const base = String(bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL).replace(/\/$/, '');
  const resp = await fetch(`${base}/pair`, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    hardware?: LocalBridgeHardwareInfo;
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.token) {
    throw new Error(data.error || `Pairing failed (HTTP ${resp.status})`);
  }
  setStoredLocalBridgeToken(data.token);
  return {
    ok: true,
    hardware: data.hardware!,
  };
}

export async function cancelBrowserLocalBridgeJob(
  jobId: string,
  bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL
): Promise<void> {
  const token = getStoredLocalBridgeToken();
  if (!token || !jobId) return;
  const base = String(bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL).replace(/\/$/, '');
  await fetch(`${base}/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    mode: 'cors',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => undefined);
}

export async function runBrowserMediatedLocalBlenderRender(params: {
  projectId: string;
  config: BlenderRenderConfig;
  bridgeUrl?: string;
  signal?: AbortSignal;
  onJobState?: (job: LocalBridgeJobState, phase: 'rendering' | 'uploading_frames') => void;
  onProjectUpdate?: (project: Project) => void;
}): Promise<Project> {
  const { projectId, config, signal, onJobState, onProjectUpdate } = params;
  const base = String(params.bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL).replace(/\/$/, '');
  const token = getStoredLocalBridgeToken();
  if (!token) {
    throw new Error('Local Blender Bridge is not paired in this browser. Enter the 6-character pairing code first.');
  }

  const engineLabel = `Local Blender ${config.engine} (${config.samples} samples)`;
  const manifest = await api.getProjectBlenderManifest(projectId, config);

  const p0 = await api.updateProjectLocalBlenderStatus(projectId, {
    state: 'frames',
    stageLabel: `Submitting scene to Local Blender (${config.engine} · ${config.resolution})...`,
    progress: 4,
    renderedFrames: 0,
    totalFrames: Number(manifest.totalFrames || 0),
    etaSeconds: null,
    renderEngineLabel: engineLabel,
    error: null,
  });
  onProjectUpdate?.(p0);

  const submitResp = await fetch(`${base}/jobs`, {
    method: 'POST',
    mode: 'cors',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId,
      engine: config.engine,
      qualityPreset: config.qualityPreset || 'draft',
      samples: config.samples,
      device: config.device,
      resolution: config.resolution,
      frameStep: config.frameStep ?? 2,
      manifest,
    }),
  });
  const job = (await submitResp.json().catch(() => ({}))) as LocalBridgeJobState & { error?: string };
  if (!submitResp.ok || !job.jobId) {
    const errMsg = job.error || `Local Blender Bridge rejected job (HTTP ${submitResp.status})`;
    await api.updateProjectLocalBlenderStatus(projectId, { state: 'failed', stageLabel: 'Local Blender render failed.', error: errMsg });
    throw new Error(errMsg);
  }

  const bridgeJobId = job.jobId;
  try {
    let completedJob: LocalBridgeJobState | null = null;
    while (true) {
      if (signal?.aborted) {
        await cancelBrowserLocalBridgeJob(bridgeJobId, base);
        await api.updateProjectLocalBlenderStatus(projectId, {
          state: 'cancelled',
          stageLabel: 'Local Blender render cancelled.',
          etaSeconds: null,
        });
        throw new Error('Cancelled by user');
      }

      const pollResp = await fetch(`${base}/jobs/${encodeURIComponent(bridgeJobId)}`, {
        mode: 'cors',
        headers: { Authorization: `Bearer ${token}` },
      });
      const jobState = (await pollResp.json().catch(() => ({}))) as LocalBridgeJobState & { error?: string };
      if (!pollResp.ok) {
        throw new Error(jobState.error || `Failed to query local job status (${pollResp.status})`);
      }

      onJobState?.(jobState, 'rendering');
      const mappedPct = 5 + Math.round((jobState.renderedFrames / Math.max(1, jobState.totalFrames)) * 80);
      const updated = await api.updateProjectLocalBlenderStatus(projectId, {
        state: 'frames',
        stageLabel: jobState.stageLabel,
        progress: Math.min(86, mappedPct),
        renderedFrames: jobState.renderedFrames,
        totalFrames: jobState.totalFrames,
        etaSeconds: jobState.etaSeconds,
        currentShotIndex: jobState.currentShotIndex ?? undefined,
        currentShotTitle: jobState.currentShotTitle ?? undefined,
        renderEngineLabel: engineLabel,
        blenderJobId: bridgeJobId,
      });
      onProjectUpdate?.(updated);

      if (jobState.status === 'cancelled') {
        throw new Error('Cancelled by user');
      }
      if (jobState.status === 'failed') {
        throw new Error(jobState.error || 'Local Blender render failed.');
      }
      if (jobState.status === 'completed') {
        completedJob = jobState;
        break;
      }
      await new Promise((r) => setTimeout(r, 1100));
    }

    const totalFrames = completedJob.totalFrames;
    const batchSize = 240;
    let start = 0;
    let batchIndex = 0;
    let published = p0;

    onJobState?.(completedJob, 'uploading_frames');
    await api.updateProjectLocalBlenderStatus(projectId, {
      state: 'muxing',
      stageLabel: `Uploading ${totalFrames} rendered Blender frames for FFmpeg MP4 muxing...`,
      progress: 88,
      etaSeconds: null,
    });

    while (start < totalFrames) {
      if (signal?.aborted) {
        throw new Error('Cancelled by user');
      }
      const framesResp = await fetch(
        `${base}/jobs/${encodeURIComponent(bridgeJobId)}/frames?format=zip&start=${start}&limit=${batchSize}`,
        {
          mode: 'cors',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!framesResp.ok) {
        throw new Error(`Failed to fetch rendered frames batch (${framesResp.status})`);
      }
      const hasMore = framesResp.headers.get('X-Has-More') === '1';
      const batchCount = Number(framesResp.headers.get('X-Batch-Count') || '0');
      const blob = await framesResp.blob();
      const finalize = !hasMore || start + batchCount >= totalFrames;

      published = await api.uploadProjectBlenderBatchFrames(projectId, blob, {
        batchIndex,
        finalize,
        engineLabel: `${engineLabel}${completedJob.hardwareUsed ? ` · ${completedJob.hardwareUsed}` : ''}`,
        resolution: config.resolution,
      });
      onProjectUpdate?.(published);
      start += Math.max(1, batchCount);
      batchIndex++;
    }

    return published;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== 'Cancelled by user') {
      await api
        .updateProjectLocalBlenderStatus(projectId, {
          state: 'failed',
          stageLabel: 'Local Blender render failed.',
          etaSeconds: null,
          error: msg,
        })
        .catch(() => undefined);
    }
    throw err;
  } finally {
    await fetch(`${base}/jobs/${encodeURIComponent(bridgeJobId)}`, {
      method: 'DELETE',
      mode: 'cors',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => undefined);
  }
}
