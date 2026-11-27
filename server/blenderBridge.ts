import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { compileShotPlanFrameState } from '../src/engine/storyCompiler';
import { groundAt } from '../src/engine/terrain';
import { resolvePresetSettings } from '../src/shared/blenderPresets';
import { buildSubtitleChunks, captionStyleForPlan, generateSrt } from '../src/shared/timing';
import type {
  BlenderEngine,
  BlenderQualityPreset,
  BlenderRenderConfig,
  BlenderResolution,
  BlenderWorkerInfo,
  EnvironmentBiome,
  LocalBlenderSettings,
  LocalBridgeHealthResponse,
  LocalBridgeJobState,
  Project,
} from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { getBlenderKitReadme, getBlenderSceneBuilderScript, getBlenderWorkerScript } from './blenderScripts';
import {
  getBlenderStatePath,
  getFfmpegExecutable,
  isDesktopMode,
  verifyFinalMp4File,
} from './desktopConfig';
import { atomicWriteFile, buildContactSheetFromFrames, runProjectFrameReview, updateRenderStatus } from './renderer';
import { ensureProjectDirs, getProject, projectPaths, saveProject } from './storage';

const execFileAsync = promisify(execFile);

const WORKER_ONLINE_WINDOW_MS = 28_000;
const DEFAULT_LOCAL_BRIDGE_URL = 'http://127.0.0.1:17420';

export const DEFAULT_LOCAL_BLENDER_SETTINGS: LocalBlenderSettings = {
  autoRenderEnabled: false,
  bridgeUrl: DEFAULT_LOCAL_BRIDGE_URL,
  engine: 'EEVEE',
  qualityPreset: 'draft',
  samples: 16,
  device: 'auto',
  resolution: '540x960',
};

export interface BlenderRenderJob {
  jobId: string;
  projectId: string;
  title: string;
  engine: BlenderEngine;
  samples: number;
  device: 'auto' | 'gpu' | 'cpu';
  resolution: BlenderResolution;
  totalFrames: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  workerId?: string;
  renderedFrames: number;
  etaSeconds: number | null;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface PersistedBridgeState {
  tokenHash: string | null;
  tokenPrefix: string | null;
  tokenCreatedAt: string | null;
  workers: Record<string, BlenderWorkerInfo>;
  jobs: Record<string, BlenderRenderJob>;
  localSettings: LocalBlenderSettings;
  localBridgeToken: string | null;
  localBridgeTokenPrefix: string | null;
}

const DEFAULT_STATE: PersistedBridgeState = {
  tokenHash: null,
  tokenPrefix: null,
  tokenCreatedAt: null,
  workers: {},
  jobs: {},
  localSettings: { ...DEFAULT_LOCAL_BLENDER_SETTINGS },
  localBridgeToken: null,
  localBridgeTokenPrefix: null,
};

let stateCache: PersistedBridgeState | null = null;
let stateWriteChain: Promise<void> = Promise.resolve();

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function timingSafeHexMatch(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) return false;
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeLocalSettings(raw?: Partial<LocalBlenderSettings> | null): LocalBlenderSettings {
  const engine: BlenderEngine = raw?.engine === 'CYCLES' ? 'CYCLES' : 'EEVEE';
  const qualityPreset: BlenderQualityPreset =
    raw?.qualityPreset === 'balanced' || raw?.qualityPreset === 'high' ? raw.qualityPreset : 'draft';
  const presetSpec = resolvePresetSettings(qualityPreset, engine);
  const validRes: BlenderResolution =
    raw?.resolution === '1080x1920' ||
    raw?.resolution === '720x1280' ||
    raw?.resolution === '1280x720' ||
    raw?.resolution === '540x960'
      ? raw.resolution
      : presetSpec.resolution;
  const device = raw?.device === 'gpu' || raw?.device === 'cpu' ? raw.device : 'auto';
  const samples = Number.isFinite(Number(raw?.samples))
    ? Math.max(8, Math.min(256, Math.round(Number(raw?.samples))))
    : presetSpec.samples;
  let bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL;
  if (typeof raw?.bridgeUrl === 'string' && raw.bridgeUrl.trim()) {
    try {
      bridgeUrl = assertLoopbackBridgeUrl(raw.bridgeUrl.trim());
    } catch {
      bridgeUrl = DEFAULT_LOCAL_BRIDGE_URL;
    }
  }
  return {
    autoRenderEnabled: Boolean(raw?.autoRenderEnabled),
    bridgeUrl,
    engine,
    qualityPreset,
    samples,
    device,
    resolution: validRes,
  };
}

async function loadState(): Promise<PersistedBridgeState> {
  if (stateCache) return stateCache;
  const statePath = getBlenderStatePath();
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedBridgeState>;
    stateCache = {
      tokenHash: typeof parsed.tokenHash === 'string' ? parsed.tokenHash : null,
      tokenPrefix: typeof parsed.tokenPrefix === 'string' ? parsed.tokenPrefix : null,
      tokenCreatedAt: typeof parsed.tokenCreatedAt === 'string' ? parsed.tokenCreatedAt : null,
      workers: parsed.workers && typeof parsed.workers === 'object' ? parsed.workers : {},
      jobs: parsed.jobs && typeof parsed.jobs === 'object' ? parsed.jobs : {},
      localSettings: sanitizeLocalSettings(parsed.localSettings),
      localBridgeToken: typeof parsed.localBridgeToken === 'string' ? parsed.localBridgeToken : null,
      localBridgeTokenPrefix:
        typeof parsed.localBridgeTokenPrefix === 'string' ? parsed.localBridgeTokenPrefix : null,
    };
  } catch {
    stateCache = {
      ...DEFAULT_STATE,
      workers: {},
      jobs: {},
      localSettings: {
        ...DEFAULT_LOCAL_BLENDER_SETTINGS,
        autoRenderEnabled: isDesktopMode(),
      },
    };
  }
  return stateCache;
}

async function persistState(): Promise<void> {
  const s = await loadState();
  const payload = JSON.stringify(s, null, 2);
  const statePath = getBlenderStatePath();
  stateWriteChain = stateWriteChain.then(async () => {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await atomicWriteFile(statePath, payload);
    await fs.chmod(statePath, 0o600).catch(() => undefined);
  });
  await stateWriteChain;
}

export async function generateBridgeToken(): Promise<{
  token: string;
  tokenPrefix: string;
  createdAt: string;
}> {
  const s = await loadState();
  const token = `blb_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenPrefix = token.slice(0, 10);
  const createdAt = new Date().toISOString();
  s.tokenHash = sha256Hex(token);
  s.tokenPrefix = tokenPrefix;
  s.tokenCreatedAt = createdAt;
  await persistState();
  return { token, tokenPrefix, createdAt };
}

export async function revokeBridgeToken(): Promise<void> {
  const s = await loadState();
  s.tokenHash = null;
  s.tokenPrefix = null;
  s.tokenCreatedAt = null;
  await persistState();
}

export async function verifyBridgeToken(headerOrToken: string | undefined): Promise<boolean> {
  if (!headerOrToken) return false;
  const trimmed = headerOrToken.trim();
  const raw = trimmed.toLowerCase().startsWith('bearer ') ? trimmed.slice(7).trim() : trimmed;
  if (!raw || raw.length < 12) return false;
  const presentedHash = sha256Hex(raw);

  const envToken = process.env.BLENDER_BRIDGE_TOKEN?.trim();
  if (envToken && timingSafeHexMatch(presentedHash, sha256Hex(envToken))) {
    return true;
  }

  const s = await loadState();
  if (!s.tokenHash) return false;
  return timingSafeHexMatch(presentedHash, s.tokenHash);
}

function cleanStr(val: unknown, maxLen = 80, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen) || fallback;
}

export async function recordWorkerHeartbeat(payload: {
  workerId?: unknown;
  workerName?: unknown;
  blenderVersion?: unknown;
  platform?: unknown;
  gpuDevices?: unknown;
}): Promise<BlenderWorkerInfo> {
  const s = await loadState();
  const rawId = cleanStr(payload.workerId, 64, 'laptop-worker').replace(/[^a-zA-Z0-9._-]/g, '_');
  const workerId = rawId || 'laptop-worker';
  const gpuDevices = Array.isArray(payload.gpuDevices)
    ? payload.gpuDevices.slice(0, 8).map((g) => cleanStr(g, 80)).filter(Boolean)
    : [];

  const info: BlenderWorkerInfo = {
    workerId,
    workerName: cleanStr(payload.workerName, 64, 'Laptop Blender'),
    blenderVersion: cleanStr(payload.blenderVersion, 64, 'Blender'),
    platform: cleanStr(payload.platform, 48, 'Desktop'),
    gpuDevices,
    lastSeenAt: new Date().toISOString(),
    online: true,
  };
  s.workers[workerId] = info;
  await persistState();
  return info;
}

export async function getBridgeStatus() {
  const s = await loadState();
  const now = Date.now();
  const workers = Object.values(s.workers)
    .map((w) => ({
      ...w,
      online: now - new Date(w.lastSeenAt).getTime() <= WORKER_ONLINE_WINDOW_MS,
    }))
    .sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime());

  const activeJob =
    Object.values(s.jobs)
      .filter((j) => j.status === 'queued' || j.status === 'running')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0] || null;

  return {
    hasToken: Boolean(s.tokenHash || process.env.BLENDER_BRIDGE_TOKEN?.trim()),
    tokenPrefix: s.tokenPrefix || (process.env.BLENDER_BRIDGE_TOKEN?.trim() ? 'env-secret' : null),
    tokenCreatedAt: s.tokenCreatedAt,
    workers,
    activeJob,
  };
}

export function roundNum(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundVec<T>(val: T): T {
  if (typeof val === 'number') return (Number.isFinite(val) ? roundNum(val) : 0) as T;
  if (Array.isArray(val)) return val.map(roundVec) as T;
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = roundVec(v);
    }
    return out as T;
  }
  return val;
}

export function buildTerrainGrid(biome: EnvironmentBiome, progress = 1) {
  const xMin = -65;
  const xMax = 65;
  const zMin = -65;
  const zMax = 175;
  const nx = 44;
  const nz = 80;
  const heights: number[] = [];
  for (let iz = 0; iz < nz; iz++) {
    const z = zMin + ((zMax - zMin) * iz) / (nz - 1);
    for (let ix = 0; ix < nx; ix++) {
      const x = xMin + ((xMax - xMin) * ix) / (nx - 1);
      heights.push(roundNum(groundAt(x, z, progress, biome)));
    }
  }
  return { xMin, xMax, zMin, zMax, nx, nz, heights };
}

export function buildBlenderSceneManifest(
  project: Project,
  config?: Partial<BlenderRenderConfig>
) {
  const plan = project.shotPlan;
  if (!plan || !plan.shots?.length) {
    throw new Error('Generate or load a Shot Plan before exporting to Blender.');
  }
  const fps = plan.fps || 30;
  const totalFrames = plan.totalFrames;
  const qualityPreset: BlenderQualityPreset =
    config?.qualityPreset === 'balanced' || config?.qualityPreset === 'high' ? config.qualityPreset : 'draft';
  const engine: BlenderEngine = config?.engine === 'CYCLES' ? 'CYCLES' : config?.engine === 'EEVEE' ? 'EEVEE' : 'CYCLES';
  const presetDefaults = resolvePresetSettings(qualityPreset, engine);
  const resolution: BlenderResolution = config?.resolution || project.render.resolution || presetDefaults.resolution;
  const samples = Math.max(8, Math.min(512, Number(config?.samples) || (engine === 'CYCLES' ? 64 : presetDefaults.samples)));
  const device = config?.device || 'auto';

  const frames = [];
  for (let f = 0; f < totalFrames; f++) {
    const fs = compileShotPlanFrameState(plan, f, project.timing);
    const terrProgress = fs.world?.progress ?? 1;
    frames.push(
      roundVec({
        f,
        shot: fs.shot,
        cam: fs.cam,
        light: {
          id: fs.light.id,
          az: fs.light.az,
          el: fs.light.el,
          sun: fs.light.sun,
          amb: fs.light.amb,
          gnd: fs.light.gnd,
          mid: fs.light.mid,
          hor: fs.light.hor,
        },
        dof: fs.dof,
        fx: (fs.fx || []).map((item) => ({
          id: item.id,
          kind: item.kind,
          pos: item.pos,
          size: item.size,
          t: item.t,
          col: item.col,
          alpha: item.alpha,
        })),
        actors: fs.actors.map((a) => ({
          id: a.id,
          pos: a.pos,
          dir: a.dir || [0, 1],
          y: a.y ?? groundAt(a.pos[0], a.pos[1], terrProgress, plan.biome),
          lift: a.lift ?? 0,
          roll: a.roll ?? 0,
          scale: a.scale ?? 1,
          visible: a.visible !== false,
          outfit: a.outfit,
          outfitKey: a.outfitKey,
          opts: a.opts,
        })),
      })
    );
  }

  const subtitles = buildSubtitleChunks(project.timing, plan.shots, fps, captionStyleForPlan(plan));

  return {
    version: 1,
    projectId: project.id,
    title: project.title,
    biome: plan.biome,
    fps,
    totalFrames,
    characters: plan.characters,
    shots: plan.shots.map((s) => ({
      id: s.id,
      index: s.index,
      title: s.title,
      startFrame: s.startFrame,
      endFrame: s.endFrame,
      environment: s.environment,
      lighting: s.lighting,
      sceneObjects: (s.sceneObjects || []).map((o) => ({
        ...o,
        groundY: roundNum(groundAt(o.x, o.z, s.terrainProgress ?? 1, plan.biome)),
      })),
    })),
    subtitles,
    artDirection: plan.artDirection || {},
    terrainGrid: buildTerrainGrid(plan.biome, 1),
    renderConfig: {
      engine,
      qualityPreset,
      samples,
      device,
      resolution,
    },
    frames,
  };
}

export async function buildOfflineBlenderKitZip(
  project: Project,
  options?: Partial<BlenderRenderConfig>
): Promise<Buffer> {
  const resolution = options?.resolution || project.render.resolution || '1080x1920';
  const manifest = buildBlenderSceneManifest(project, { ...options, resolution });
  const fps = project.shotPlan?.fps || 30;
  const srt = generateSrt(
    buildSubtitleChunks(project.timing, project.shotPlan?.shots || [], fps, captionStyleForPlan(project.shotPlan))
  );
  const paths = projectPaths(project.id);

  const zip = new JSZip();
  zip.file('scene_manifest.json', JSON.stringify(manifest));
  zip.file('build_in_blender.py', getBlenderSceneBuilderScript());
  zip.file('subtitles.srt', srt);
  zip.file('README.txt', getBlenderKitReadme(project.title, resolution));

  if (fsSync.existsSync(paths.masterWav)) {
    const wav = await fs.readFile(paths.masterWav);
    zip.file('audio/master.wav', wav);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

export async function queueBlenderJob(
  projectId: string,
  config: BlenderRenderConfig
): Promise<BlenderRenderJob> {
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');
  if (!proj.shotPlan?.shots?.length) {
    throw new Error('Generate or load a Shot Plan before sending to Blender.');
  }
  const s = await loadState();
  for (const existing of Object.values(s.jobs)) {
    if (existing.projectId === projectId && (existing.status === 'queued' || existing.status === 'running')) {
      throw new Error('A Blender render job is already queued or running for this project.');
    }
  }

  const totalFrames = proj.shotPlan.totalFrames;
  const jobId = `blj-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  const job: BlenderRenderJob = {
    jobId,
    projectId,
    title: proj.title,
    engine: config.engine === 'EEVEE' ? 'EEVEE' : 'CYCLES',
    samples: Math.max(8, Math.min(512, Number(config.samples) || 64)),
    device: config.device || 'auto',
    resolution: config.resolution || '1080x1920',
    totalFrames,
    status: 'queued',
    renderedFrames: 0,
    etaSeconds: null,
    createdAt: now,
    updatedAt: now,
  };
  s.jobs[jobId] = job;
  await persistState();

  await updateRenderStatus(projectId, {
    state: 'frames',
    stageLabel: `Waiting for Laptop Blender worker (${job.engine} @ ${job.samples} samples)...`,
    progress: 2,
    renderedFrames: 0,
    totalFrames,
    resolution: job.resolution,
    etaSeconds: null,
    error: undefined,
  });

  return job;
}

export async function claimNextBlenderJob(workerId: string): Promise<BlenderRenderJob | null> {
  const s = await loadState();
  const next = Object.values(s.jobs)
    .filter((j) => j.status === 'queued')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0];
  if (!next) return null;

  next.status = 'running';
  next.workerId = cleanStr(workerId, 64, 'laptop-worker');
  next.updatedAt = new Date().toISOString();
  await persistState();

  await updateRenderStatus(next.projectId, {
    state: 'frames',
    stageLabel: `Blender ${next.engine} rendering on laptop (0 / ${next.totalFrames})...`,
    progress: 5,
    renderedFrames: 0,
    totalFrames: next.totalFrames,
  });

  return next;
}

export async function getBlenderJob(jobId: string): Promise<BlenderRenderJob | null> {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const s = await loadState();
  return s.jobs[safeId] || null;
}

export async function updateBlenderJobProgress(
  jobId: string,
  payload: { renderedFrames?: unknown; totalFrames?: unknown; etaSeconds?: unknown; error?: unknown }
): Promise<{ cancelled: boolean; job: BlenderRenderJob }> {
  const s = await loadState();
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  const job = s.jobs[safeId];
  if (!job) throw new Error('Blender job not found.');

  if (job.status === 'cancelled') {
    return { cancelled: true, job };
  }

  if (typeof payload.error === 'string' && payload.error.trim()) {
    const errMsg = cleanStr(payload.error, 300, 'Blender render failed.');
    job.status = 'failed';
    job.error = errMsg;
    job.updatedAt = new Date().toISOString();
    await persistState();
    await updateRenderStatus(job.projectId, {
      state: 'failed',
      stageLabel: 'Laptop Blender render failed.',
      etaSeconds: null,
      error: errMsg,
    });
    return { cancelled: false, job };
  }

  const done = Math.max(0, Math.min(job.totalFrames, Math.round(Number(payload.renderedFrames) || 0)));
  const eta = payload.etaSeconds !== null && payload.etaSeconds !== undefined && Number.isFinite(Number(payload.etaSeconds))
    ? Math.max(0, Math.round(Number(payload.etaSeconds)))
    : null;
  job.renderedFrames = done;
  job.etaSeconds = eta;
  job.updatedAt = new Date().toISOString();
  await persistState();

  const pct = 5 + Math.round((done / Math.max(1, job.totalFrames)) * 83);
  await updateRenderStatus(job.projectId, {
    state: 'frames',
    stageLabel: `Blender ${job.engine} rendering on laptop (${done} / ${job.totalFrames})...`,
    progress: pct,
    renderedFrames: done,
    totalFrames: job.totalFrames,
    etaSeconds: eta,
  });

  return { cancelled: false, job };
}

export async function cancelBlenderJobsForProject(projectId: string): Promise<boolean> {
  const s = await loadState();
  let matched = false;
  for (const job of Object.values(s.jobs)) {
    if (job.projectId === projectId && (job.status === 'queued' || job.status === 'running')) {
      job.status = 'cancelled';
      job.updatedAt = new Date().toISOString();
      matched = true;
    }
  }
  if (matched) {
    await persistState();
    await updateRenderStatus(projectId, {
      state: 'cancelled',
      stageLabel: 'Blender render cancelled.',
      etaSeconds: null,
    });
  }
  return matched;
}

export function safeFrameFilename(entryName: string): { index: number; ext: 'jpg' | 'png' } | null {
  const normalized = entryName.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.')) return null;
  const base = segments[segments.length - 1];
  if (!base || base.startsWith('.')) return null;
  const match = /^(?:f)?(\d{1,6})\.(png|jpe?g)$/i.exec(base);
  if (!match) return null;
  const index = Number(match[1]);
  if (!Number.isInteger(index) || index < 0 || index > 50_000) return null;
  const ext = match[2].toLowerCase() === 'png' ? 'png' : 'jpg';
  return { index, ext };
}

function hasValidImageMagic(buf: Buffer, ext: 'jpg' | 'png'): boolean {
  if (buf.length < 16) return false;
  if (ext === 'png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function hasValidMp4Magic(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  return buf.subarray(4, 8).toString('ascii') === 'ftyp';
}

async function muxFramesAndPublish(
  projectId: string,
  totalFrames: number,
  fps: number,
  resolution: BlenderResolution,
  engineLabel: string
): Promise<Project> {
  const paths = await ensureProjectDirs(projectId);

  await updateRenderStatus(projectId, {
    state: 'muxing',
    stageLabel: `Building ${fps} fps contact sheet from ${engineLabel} frames...`,
    progress: 91,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 4,
  });

  await buildContactSheetFromFrames(paths.framesDir, totalFrames, fps, paths.contactSheet);

  await updateRenderStatus(projectId, {
    state: 'muxing',
    stageLabel: `Muxing ${engineLabel} frames with Studio mastered audio...`,
    progress: 94,
    hasContactSheet: true,
    renderEngineLabel: engineLabel,
    etaSeconds: 3,
  });

  const hasAudio = fsSync.existsSync(paths.masterWav);
  const ffmpegArgs = [
    '-y',
    '-v',
    'error',
    '-framerate',
    String(fps),
    '-i',
    path.join(paths.framesDir, 'f%04d.jpg'),
  ];
  if (hasAudio) {
    ffmpegArgs.push('-i', paths.masterWav);
  } else {
    ffmpegArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  }
  ffmpegArgs.push(
    '-frames:v',
    String(totalFrames),
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-crf',
    '15',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-shortest',
    paths.finalMp4
  );

  const ffmpegBin = await getFfmpegExecutable();
  await execFileAsync(ffmpegBin, ffmpegArgs);
  const verifiedMp4 = await verifyFinalMp4File(paths.finalMp4);

  let qaSummary = `Rendered ${totalFrames} frames @ ${fps} fps via ${engineLabel} (${resolution}).`;
  try {
    const { stderr } = await execFileAsync(ffmpegBin, [
      '-v',
      'info',
      '-i',
      paths.finalMp4,
      '-vf',
      'blackdetect=d=0.25:pix_th=0.08,freezedetect=n=-60dB:d=0.6',
      '-f',
      'null',
      '-',
    ]);
    const blackMatches = stderr.match(/black_start:/g)?.length || 0;
    const freezeMatches = stderr.match(/freeze_start:/g)?.length || 0;
    qaSummary =
      blackMatches === 0 && freezeMatches === 0
        ? `Passed QA: ${totalFrames} frames @ ${fps} fps rendered with ${engineLabel}, 0 black/frozen intervals.`
        : `${engineLabel} export ready (${blackMatches} dark, ${freezeMatches} low-motion interval(s)).`;
  } catch {
    // non-fatal QA parse fallback
  }

  const updated = await updateRenderStatus(projectId, {
    state: 'completed',
    stageLabel: `${engineLabel} MP4 export complete and ready to download.`,
    progress: 100,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 0,
    resolution,
    renderEngineLabel: engineLabel,
    hasContactSheet: true,
    hasVideo: true,
    videoSizeBytes: verifiedMp4.sizeBytes,
    qaSummary,
    error: undefined,
  });
  if (!updated) throw new Error('Project not found after publish.');
  return updated;
}

export async function ingestBlenderFramesZip(
  projectId: string,
  zipBuffer: Buffer,
  options?: {
    jobId?: string;
    engineLabel?: string;
    resolution?: BlenderResolution;
    batchIndex?: number;
    finalize?: boolean;
  }
): Promise<Project> {
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');

  const paths = await ensureProjectDirs(projectId);
  const zip = await JSZip.loadAsync(zipBuffer);

  const entries: { index: number; ext: 'jpg' | 'png'; entry: JSZip.JSZipObject }[] = [];
  for (const [name, obj] of Object.entries(zip.files)) {
    if (obj.dir) continue;
    const parsed = safeFrameFilename(name);
    if (!parsed) continue;
    entries.push({ ...parsed, entry: obj });
  }
  entries.sort((a, b) => a.index - b.index);
  if (entries.length === 0) {
    throw new Error('ZIP archive contains no valid numbered frames (expected f0000.jpg or 0000.png).');
  }

  const batchIndex = options?.batchIndex ?? 0;
  const finalize = options?.finalize !== false;
  const isBatched = options?.batchIndex !== undefined || options?.finalize !== undefined;

  // Clear previous cached frames on the initial batch (or single-shot upload)
  if (batchIndex === 0) {
    const oldFiles = await fs.readdir(paths.framesDir).catch(() => []);
    await Promise.all(oldFiles.map((f) => fs.unlink(path.join(paths.framesDir, f)).catch(() => undefined)));
  }

  const tmpRawDir = path.join(paths.dir, `.blender_tmp_${Date.now()}`);
  await fs.mkdir(tmpRawDir, { recursive: true });
  try {
    let seq = 0;
    for (const item of entries) {
      const buf = await item.entry.async('nodebuffer');
      if (!hasValidImageMagic(buf, item.ext)) {
        throw new Error(`Invalid image signature on frame ${item.entry.name}`);
      }
      const frameIndex = isBatched ? item.index : seq;
      const normalizedName = `f${String(frameIndex).padStart(4, '0')}.jpg`;
      const destPath = path.join(paths.framesDir, normalizedName);
      if (item.ext === 'jpg') {
        await atomicWriteFile(destPath, buf);
      } else {
        const ffmpegBin = await getFfmpegExecutable();
        const rawPng = path.join(tmpRawDir, `${frameIndex}.png`);
        await atomicWriteFile(rawPng, buf);
        await execFileAsync(ffmpegBin, ['-y', '-v', 'error', '-i', rawPng, '-q:v', '2', destPath]);
      }
      seq++;
    }
  } finally {
    await fs.rm(tmpRawDir, { recursive: true, force: true }).catch(() => undefined);
  }

  if (!finalize) {
    return proj;
  }

  const finalFiles = (await fs.readdir(paths.framesDir)).filter((f) => /^f\d{4}\.jpg$/.test(f)).sort();
  const fps = proj.shotPlan?.fps || 30;
  const totalFrames = finalFiles.length;
  const resolution = options?.resolution || proj.render.resolution || '1080x1920';
  const engineLabel = options?.engineLabel || 'Blender Cycles';

  const updated = await muxFramesAndPublish(projectId, totalFrames, fps, resolution, engineLabel);

  if (options?.jobId) {
    const s = await loadState();
    const job = s.jobs[options.jobId];
    if (job) {
      job.status = 'completed';
      job.renderedFrames = totalFrames;
      job.etaSeconds = 0;
      job.updatedAt = new Date().toISOString();
      await persistState();
    }
  }
  return updated;
}

export async function ingestBlenderMp4Upload(
  projectId: string,
  mp4Buffer: Buffer,
  options?: { muxStudioAudio?: boolean }
): Promise<Project> {
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');
  if (!hasValidMp4Magic(mp4Buffer)) {
    throw new Error('Uploaded file is not a valid MP4 container (missing ftyp header).');
  }

  const paths = await ensureProjectDirs(projectId);
  const rawUpload = path.join(paths.outDir, 'blender_raw_upload.mp4');
  await atomicWriteFile(rawUpload, mp4Buffer);

  try {
    const shouldMux = options?.muxStudioAudio !== false && fsSync.existsSync(paths.masterWav);
    if (shouldMux) {
      const ffmpegBin = await getFfmpegExecutable();
      await execFileAsync(ffmpegBin, [
        '-y',
        '-v',
        'error',
        '-i',
        rawUpload,
        '-i',
        paths.masterWav,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '16',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        '-shortest',
        paths.finalMp4,
      ]);
    } else {
      await fs.copyFile(rawUpload, paths.finalMp4);
    }
  } finally {
    await fs.unlink(rawUpload).catch(() => undefined);
  }

  const verifiedMp4 = await verifyFinalMp4File(paths.finalMp4);
  const totalFrames = proj.shotPlan?.totalFrames || proj.render.totalFrames || 0;
  const updated = await updateRenderStatus(projectId, {
    state: 'completed',
    stageLabel: 'Blender MP4 imported and ready to play.',
    progress: 100,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 0,
    hasVideo: true,
    videoSizeBytes: verifiedMp4.sizeBytes,
    qaSummary: `Imported local Blender render (${(verifiedMp4.sizeBytes / (1024 * 1024)).toFixed(2)} MB)${fsSync.existsSync(paths.masterWav) ? ' with Studio mastered audio.' : '.'}`,
    error: undefined,
  });
  if (!updated) throw new Error('Project not found');
  return updated;
}

export { getBlenderSceneBuilderScript, getBlenderWorkerScript };

// ---------------------------------------------------------------------------
// Automatic Local Blender Bridge (127.0.0.1) Server-Side Client & Settings
// ---------------------------------------------------------------------------

const activeLocalServerJobs = new Map<string, { bridgeUrl: string; bridgeJobId: string; cancelRequested: boolean }>();

export function assertLoopbackBridgeUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:') {
    throw new Error('Local Blender Bridge URL must use http:// on loopback.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('Local Blender Bridge URL is restricted strictly to 127.0.0.1 or localhost.');
  }
  const port = parsed.port ? Number(parsed.port) : 17420;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Local Blender Bridge port must be between 1024 and 65535.');
  }
  return `http://${host === 'localhost' ? '127.0.0.1' : host}:${port}`;
}

export async function getLocalBlenderSettings(): Promise<LocalBlenderSettings> {
  const s = await loadState();
  return { ...s.localSettings };
}

export async function updateLocalBlenderSettings(
  patch: Partial<LocalBlenderSettings>
): Promise<LocalBlenderSettings> {
  const s = await loadState();
  const nextEngine: BlenderEngine = patch.engine === 'CYCLES' || patch.engine === 'EEVEE' ? patch.engine : s.localSettings.engine;
  const nextPreset: BlenderQualityPreset =
    patch.qualityPreset === 'draft' || patch.qualityPreset === 'balanced' || patch.qualityPreset === 'high'
      ? patch.qualityPreset
      : s.localSettings.qualityPreset;
  const presetChanged = patch.qualityPreset !== undefined && patch.qualityPreset !== s.localSettings.qualityPreset;
  const engineChanged = patch.engine !== undefined && patch.engine !== s.localSettings.engine;
  const presetDefaults = resolvePresetSettings(nextPreset, nextEngine);

  s.localSettings = sanitizeLocalSettings({
    ...s.localSettings,
    ...patch,
    engine: nextEngine,
    qualityPreset: nextPreset,
    samples: patch.samples ?? (presetChanged || engineChanged ? presetDefaults.samples : s.localSettings.samples),
    resolution:
      patch.resolution ?? (presetChanged ? presetDefaults.resolution : s.localSettings.resolution),
  });
  await persistState();
  return { ...s.localSettings };
}

export async function probeLocalBridgeFromServer(
  overrideUrl?: string
): Promise<{ reachable: boolean; health: LocalBridgeHealthResponse | null; error?: string }> {
  const s = await loadState();
  const url = overrideUrl ? assertLoopbackBridgeUrl(overrideUrl) : s.localSettings.bridgeUrl;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2000);
  try {
    const resp = await fetch(`${url}/health`, { signal: ctrl.signal });
    if (!resp.ok) {
      return { reachable: false, health: null, error: `HTTP ${resp.status}` };
    }
    const data = (await resp.json()) as LocalBridgeHealthResponse;
    if (!data?.ok) {
      return { reachable: false, health: null, error: 'Bridge returned non-ok status' };
    }
    return { reachable: true, health: data };
  } catch (err) {
    return {
      reachable: false,
      health: null,
      error: err instanceof Error ? err.message : 'Local bridge unreachable',
    };
  } finally {
    clearTimeout(t);
  }
}

export async function testLocalBridgeConnection(overrideUrl?: string): Promise<{
  ok: boolean;
  reachable: boolean;
  latencyMs: number | null;
  paired: boolean;
  tokenValid: boolean;
  hardware: LocalBridgeHealthResponse['hardware'] | null;
  bridgeUrl: string;
  error?: string;
}> {
  const s = await loadState();
  const url = overrideUrl ? assertLoopbackBridgeUrl(overrideUrl) : s.localSettings.bridgeUrl;
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const resp = await fetch(`${url}/health?refresh=1`, { signal: ctrl.signal });
    const latencyMs = Date.now() - started;
    if (!resp.ok) {
      return {
        ok: false,
        reachable: false,
        latencyMs,
        paired: false,
        tokenValid: false,
        hardware: null,
        bridgeUrl: url,
        error: `Bridge responded HTTP ${resp.status}`,
      };
    }
    const health = (await resp.json()) as LocalBridgeHealthResponse;
    if (!health?.ok) {
      return {
        ok: false,
        reachable: false,
        latencyMs,
        paired: false,
        tokenValid: false,
        hardware: null,
        bridgeUrl: url,
        error: 'Bridge returned non-ok status',
      };
    }

    let tokenValid = false;
    if (s.localBridgeToken) {
      try {
        const stResp = await fetch(`${url}/status`, {
          headers: { Authorization: `Bearer ${s.localBridgeToken}` },
          signal: ctrl.signal,
        });
        tokenValid = stResp.ok;
      } catch {
        tokenValid = false;
      }
    }

    return {
      ok: true,
      reachable: true,
      latencyMs,
      paired: Boolean(health.paired),
      tokenValid,
      hardware: health.hardware || null,
      bridgeUrl: url,
    };
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      latencyMs: null,
      paired: false,
      tokenValid: false,
      hardware: null,
      bridgeUrl: url,
      error: err instanceof Error ? err.message : 'Local bridge unreachable',
    };
  } finally {
    clearTimeout(t);
  }
}

export async function getLocalBridgeServerState() {
  const s = await loadState();
  const probe = await probeLocalBridgeFromServer(s.localSettings.bridgeUrl);
  return {
    settings: { ...s.localSettings },
    serverPaired: Boolean(s.localBridgeToken),
    tokenPrefix: null,
    probe,
  };
}

export async function pairLocalBridgeFromServer(
  code: string,
  overrideUrl?: string
): Promise<{ ok: true; paired: boolean; tokenPrefix: string; hardware: LocalBridgeHealthResponse['hardware'] }> {
  const s = await loadState();
  const url = overrideUrl ? assertLoopbackBridgeUrl(overrideUrl) : s.localSettings.bridgeUrl;
  const trimmed = String(code || '').trim();
  if (!trimmed) {
    throw new Error('Enter the 6-character pairing code printed by local_blender_bridge.py.');
  }
  const resp = await fetch(`${url}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: trimmed }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    tokenPrefix?: string;
    hardware?: LocalBridgeHealthResponse['hardware'];
    error?: string;
  };
  if (!resp.ok || !data.ok || !data.token) {
    throw new Error(data.error || `Pairing failed (HTTP ${resp.status})`);
  }
  s.localBridgeToken = data.token;
  s.localBridgeTokenPrefix = data.tokenPrefix || data.token.slice(0, 10);
  if (overrideUrl) {
    s.localSettings.bridgeUrl = url;
  }
  await persistState();
  return {
    ok: true,
    paired: true,
    tokenPrefix: s.localBridgeTokenPrefix,
    hardware: data.hardware!,
  };
}

export async function unpairLocalBridgeFromServer(): Promise<void> {
  const s = await loadState();
  s.localBridgeToken = null;
  s.localBridgeTokenPrefix = null;
  await persistState();
}

export async function canDispatchToServerLocalBridge(): Promise<boolean> {
  const s = await loadState();
  if (!s.localSettings.autoRenderEnabled || !s.localBridgeToken) return false;
  const probe = await probeLocalBridgeFromServer(s.localSettings.bridgeUrl);
  return Boolean(probe.reachable && probe.health?.paired && probe.health?.hardware?.blenderDetected);
}

export async function cancelServerLocalBridgeJob(projectId: string): Promise<boolean> {
  const active = activeLocalServerJobs.get(projectId);
  if (!active) return false;
  active.cancelRequested = true;
  const s = await loadState();
  if (!s.localBridgeToken) return true;
  try {
    await fetch(`${active.bridgeUrl}/jobs/${encodeURIComponent(active.bridgeJobId)}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.localBridgeToken}` },
    });
  } catch {
    // non-fatal
  }
  return true;
}

export async function renderProjectViaServerLocalBridge(
  projectId: string,
  configOverride?: Partial<BlenderRenderConfig> & { allowInstrumental?: boolean }
): Promise<Project> {
  const s = await loadState();
  const token = s.localBridgeToken;
  const bridgeUrl = s.localSettings.bridgeUrl;
  if (!token) {
    throw new Error('Local Blender Bridge is not paired on the server. Enter your pairing code in Stage 6.');
  }

  const reviewed = await runProjectFrameReview(projectId);
  let project = reviewed.project;
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Cannot render without a Shot Plan.');
  }

  const cfg: BlenderRenderConfig = {
    engine: configOverride?.engine || s.localSettings.engine,
    qualityPreset: configOverride?.qualityPreset || s.localSettings.qualityPreset,
    samples: configOverride?.samples || s.localSettings.samples,
    device: configOverride?.device || s.localSettings.device,
    resolution: configOverride?.resolution || s.localSettings.resolution,
  };

  const paths = await ensureProjectDirs(projectId);
  if (!fsSync.existsSync(paths.masterWav)) {
    const audioRes = await buildProjectAudio(project);
    if (!audioRes.hasVoice && !configOverride?.allowInstrumental && !project.audio.hasVoiceAudio) {
      throw new Error('No voiceover audio found. Generate AI narration in Stage 3 or enable instrumental render.');
    }
    project = (await getProject(projectId)) || project;
    project.audio = {
      ...project.audio,
      hasVoiceAudio: audioRes.hasVoice,
      hasMixedAudio: true,
      voiceDurationSec: Number(audioRes.durationSec.toFixed(2)),
      mixReport: audioRes.mixReport,
    };
    await saveProject(project);
  }

  const manifest = buildBlenderSceneManifest(project, cfg);
  const engineLabel = `Local Blender ${cfg.engine} (${cfg.samples} samples)`;

  await updateRenderStatus(projectId, {
    state: 'frames',
    stageLabel: `Sending ${manifest.totalFrames}-frame scene to Local Blender (${cfg.engine} · ${cfg.resolution})...`,
    progress: 4,
    renderedFrames: 0,
    totalFrames: manifest.totalFrames,
    etaSeconds: null,
    resolution: cfg.resolution,
    renderEngineLabel: engineLabel,
    error: undefined,
  });

  const submitResp = await fetch(`${bridgeUrl}/jobs`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId,
      engine: cfg.engine,
      qualityPreset: cfg.qualityPreset || 'balanced',
      samples: cfg.samples,
      device: cfg.device,
      resolution: cfg.resolution,
      manifest,
    }),
  });
  const submitJson = (await submitResp.json().catch(() => ({}))) as LocalBridgeJobState & { error?: string };
  if (!submitResp.ok || !submitJson.jobId) {
    throw new Error(submitJson.error || `Local Blender Bridge rejected job (HTTP ${submitResp.status}).`);
  }

  const bridgeJobId = submitJson.jobId;
  const tracker = { bridgeUrl, bridgeJobId, cancelRequested: false };
  activeLocalServerJobs.set(projectId, tracker);

  try {
    await updateRenderStatus(projectId, {
      blenderJobId: bridgeJobId,
      renderEngineLabel: engineLabel,
    });

    // Poll job progress until completed, failed, or cancelled
    let finalJobState: LocalBridgeJobState | null = null;
    while (true) {
      if (tracker.cancelRequested) {
        await cancelServerLocalBridgeJob(projectId);
        throw new Error('Cancelled by user');
      }
      const pollResp = await fetch(`${bridgeUrl}/jobs/${encodeURIComponent(bridgeJobId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const jobState = (await pollResp.json().catch(() => ({}))) as LocalBridgeJobState & { error?: string };
      if (!pollResp.ok) {
        throw new Error(jobState.error || `Failed to query bridge job status (${pollResp.status})`);
      }
      if (jobState.status === 'cancelled') {
        throw new Error('Cancelled by user');
      }
      if (jobState.status === 'failed') {
        throw new Error(jobState.error || 'Local Blender render failed.');
      }

      const mappedPct = 5 + Math.round((jobState.renderedFrames / Math.max(1, jobState.totalFrames)) * 80);
      await updateRenderStatus(projectId, {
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

      if (jobState.status === 'completed') {
        finalJobState = jobState;
        break;
      }
      await new Promise((r) => setTimeout(r, 1100));
    }

    // Download frames in batches of 60 and feed into existing FFmpeg mux + contact sheet pipeline
    const batchSize = 60;
    let start = 0;
    let batchIndex = 0;
    let publishedProject = project;
    const totalFrames = finalJobState.totalFrames;

    await updateRenderStatus(projectId, {
      state: 'muxing',
      stageLabel: `Transferring ${totalFrames} rendered Blender frames to Studio...`,
      progress: 88,
      etaSeconds: null,
    });

    while (start < totalFrames) {
      if (tracker.cancelRequested) throw new Error('Cancelled by user');
      const framesResp = await fetch(
        `${bridgeUrl}/jobs/${encodeURIComponent(bridgeJobId)}/frames?format=zip&start=${start}&limit=${batchSize}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!framesResp.ok) {
        throw new Error(`Failed to fetch rendered frames batch (${framesResp.status})`);
      }
      const hasMore = framesResp.headers.get('X-Has-More') === '1';
      const batchCount = Number(framesResp.headers.get('X-Batch-Count') || '0');
      const zipBuf = Buffer.from(await framesResp.arrayBuffer());
      const finalize = !hasMore || start + batchCount >= totalFrames;

      publishedProject = await ingestBlenderFramesZip(projectId, zipBuf, {
        engineLabel: `${engineLabel}${finalJobState.hardwareUsed ? ` · ${finalJobState.hardwareUsed}` : ''}`,
        resolution: cfg.resolution,
        batchIndex,
        finalize,
      });

      start += Math.max(1, batchCount);
      batchIndex++;
    }

    return publishedProject;
  } finally {
    activeLocalServerJobs.delete(projectId);
    // Clean up temporary frame directory inside local bridge to conserve laptop disk & RAM
    await fetch(`${bridgeUrl}/jobs/${encodeURIComponent(bridgeJobId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => undefined);
  }
}

