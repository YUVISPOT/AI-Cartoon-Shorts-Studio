import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright-core';
import { computeContactSheetGrid, type ContactSheetGrid } from '../src/shared/contactSheet';
import { buildSubtitleChunks, captionStyleForPlan } from '../src/shared/timing';
import type {
  BlenderRenderConfig,
  EnvironmentBiome,
  Project,
  QcIssue,
  QcValidationReport,
  QcVideoInspection,
  RenderJobStatus,
  ShotPlan,
  TimingSummary,
} from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { orchestrateShotPlanAgents } from './agents';
import {
  canDispatchToServerLocalBridge,
  cancelServerLocalBridgeJob,
  getLocalBlenderSettings,
  renderProjectViaServerLocalBridge,
} from './blenderBridge';
import { syncCharacterBibleWithPlan } from './characterModels';
import { generateElevenLabsNarration } from './elevenlabs';
import {
  generateTtsNarration,
  isAuthError,
  isRateLimitError,
  isTransientUnavailableError,
  isZeroQuotaError,
} from './gemini';
import { analyzeAndPlanProject, buildDeterministicShotPlan } from './research';
import {
  autoRepairPlanIssues,
  formatRenderedPixelQaSummary,
  reviewShotPlanFrames,
  type FrameReviewReport,
  type PixelLumaStats,
} from '../src/engine/frameReview';
import { validateShotPlanQuality } from '../src/engine/qcValidators';
import { appendRenderHistory, ensureProjectDirs, findRawVoiceFile, getProject, projectPaths, saveProject } from './storage';
import { getFfmpegExecutable, getFfprobeExecutable, verifyFinalMp4File } from './desktopConfig';

const execFileAsync = promisify(execFile);

const CHROMIUM_EXECUTABLE_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  ...(process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : []),
].filter(Boolean) as string[];

export async function findChromiumExecutable(): Promise<string> {
  const candidates = [...CHROMIUM_EXECUTABLE_CANDIDATES];
  try {
    const pwDefault = chromium.executablePath();
    if (pwDefault) candidates.push(pwDefault);
  } catch {
    // ignore if Playwright default lookup throws
  }
  try {
    const entries = await fs.readdir('/ms-playwright', { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      candidates.push(
        path.join('/ms-playwright', ent.name, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join('/ms-playwright', ent.name, 'chrome-linux', 'chrome'),
        path.join('/ms-playwright', ent.name, 'chrome-linux64', 'chrome')
      );
    }
  } catch {
    // /ms-playwright doesn't exist in standard local setups
  }

  for (const cand of candidates) {
    try {
      await fs.access(cand);
      return cand;
    } catch {
      // try next
    }
  }
  throw new Error(
    'Browser WebGL renderer (Chromium/Chrome/Edge) not found. Configure Local Blender or install Chrome/Edge.'
  );
}

export interface RenderCacheMeta {
  version: number;
  resolution: string;
  totalFrames: number;
  shotHashes: string[];
  shotRanges: [number, number][];
}

export const RENDER_CACHE_VERSION = 5;

export { computeContactSheetGrid, type ContactSheetGrid };

let tmpWriteSeq = 0;

export async function atomicWriteFile(targetPath: string, data: Buffer | string): Promise<void> {
  const dir = path.dirname(targetPath);
  for (let attempt = 0; attempt < 2; attempt++) {
    const tmpPath = `${targetPath}.tmp.${process.pid}.${++tmpWriteSeq}`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(tmpPath, data);
      await fs.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined);
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (attempt === 0 && code === 'ENOENT') {
        continue;
      }
      throw err;
    }
  }
}

export interface MidpointRenderGroup {
  frame: number;
  stillIndices: number[];
}

export function dedupeMidpointFrames(
  shots: ReadonlyArray<{ startFrame: number; endFrame: number }>,
  totalFrames: number
): MidpointRenderGroup[] {
  const maxFrame = Math.max(0, totalFrames - 1);
  const byFrame = new Map<number, number[]>();
  for (let idx = 0; idx < shots.length; idx++) {
    const s = shots[idx];
    const f = Math.min(Math.max(0, Math.round((s.startFrame + s.endFrame) / 2)), maxFrame);
    const list = byFrame.get(f);
    if (list) list.push(idx);
    else byFrame.set(f, [idx]);
  }
  return Array.from(byFrame.entries()).map(([frame, stillIndices]) => ({ frame, stillIndices }));
}

export function computeRenderSignature(
  shotPlan: ShotPlan,
  timing: TimingSummary | null | undefined,
  resolution: string
): RenderCacheMeta {
  const fps = shotPlan.fps || 30;
  const captionStyle = captionStyleForPlan(shotPlan);
  const chunks = buildSubtitleChunks(timing, shotPlan.shots, fps, captionStyle);
  const words = timing?.words || [];
  const segments = timing?.segments || [];

  const shotHashes = shotPlan.shots.map((shot) => {
    const t0 = shot.startFrame / fps;
    const t1 = shot.endFrame / fps;
    const shotSubs = chunks.filter((c) => c.end >= t0 && c.start <= t1);
    const shotWords = words.filter((w) => w.end >= t0 && w.start <= t1);
    const shotSegs = segments.filter(([a, b]) => b >= t0 && a <= t1);
    const payload = {
      shot,
      biome: shotPlan.biome,
      artDirection: shotPlan.artDirection ?? null,
      usesMountainManDemo: Boolean(shotPlan.usesMountainManDemo),
      characters: shotPlan.characters,
      shotSubs,
      shotWords,
      shotSegs,
    };
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
  });

  return {
    version: RENDER_CACHE_VERSION,
    resolution,
    totalFrames: shotPlan.totalFrames,
    shotHashes,
    shotRanges: shotPlan.shots.map((s) => [s.startFrame, s.endFrame]),
  };
}

export function computeStaleFrames(prevMeta: RenderCacheMeta | null, nextMeta: RenderCacheMeta): number[] {
  const stale = new Set<number>();
  if (
    !prevMeta ||
    prevMeta.version !== RENDER_CACHE_VERSION ||
    prevMeta.resolution !== nextMeta.resolution ||
    prevMeta.shotHashes.length !== nextMeta.shotHashes.length
  ) {
    const maxF = Math.max(prevMeta?.totalFrames || 0, nextMeta.totalFrames);
    for (let f = 0; f < maxF; f++) stale.add(f);
    return Array.from(stale);
  }

  for (let i = 0; i < nextMeta.shotHashes.length; i++) {
    const prevRange = prevMeta.shotRanges[i] || [0, 0];
    const nextRange = nextMeta.shotRanges[i] || [0, 0];
    if (
      prevMeta.shotHashes[i] !== nextMeta.shotHashes[i] ||
      prevRange[0] !== nextRange[0] ||
      prevRange[1] !== nextRange[1]
    ) {
      const a = Math.min(prevRange[0], nextRange[0]);
      const b = Math.max(prevRange[1], nextRange[1]);
      for (let f = Math.max(0, a); f < b; f++) stale.add(f);
    }
  }
  for (let f = nextMeta.totalFrames; f < prevMeta.totalFrames; f++) {
    stale.add(f);
  }
  return Array.from(stale);
}

const activeCancellations = new Set<string>();
const activeJobs = new Set<string>();
const activeJobPromises = new Map<string, Promise<void>>();
const activeDeletions = new Set<string>();

export function isJobRunning(projectId: string): boolean {
  return activeJobs.has(projectId);
}

export function cancelRenderJob(projectId: string): void {
  if (activeJobs.has(projectId)) {
    activeCancellations.add(projectId);
  }
  void cancelServerLocalBridgeJob(projectId).catch(() => undefined);
}

export async function cancelAndWaitForJob(projectId: string, timeoutMs = 5000): Promise<void> {
  activeDeletions.add(projectId);
  cancelRenderJob(projectId);
  const running = activeJobPromises.get(projectId);
  if (running) {
    await Promise.race([
      running.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
}

export function clearProjectDeletionFlag(projectId: string): void {
  activeDeletions.delete(projectId);
}

function trackProjectJob(projectId: string, fn: () => Promise<void>): Promise<void> {
  const promise = fn().finally(() => {
    if (activeJobPromises.get(projectId) === promise) {
      activeJobPromises.delete(projectId);
    }
  });
  activeJobPromises.set(projectId, promise);
  return promise;
}

async function launchRenderBrowser(): Promise<Browser> {
  const executablePath = await findChromiumExecutable();
  return chromium.launch({
    headless: true,
    executablePath,
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--disable-dev-shm-usage',
      '--no-sandbox',
    ],
  });
}

export async function updateRenderStatus(projectId: string, patch: Partial<RenderJobStatus>): Promise<Project | null> {
  if (activeDeletions.has(projectId)) return null;
  const proj = await getProject(projectId);
  if (!proj) return null;
  proj.render = {
    ...proj.render,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await saveProject(proj);
  return proj;
}

export async function buildContactSheetFromFrames(
  framesDir: string,
  totalFrames: number,
  fps: number,
  outSheetPath: string
): Promise<ContactSheetGrid> {
  await fs.mkdir(path.dirname(outSheetPath), { recursive: true });
  const grid = computeContactSheetGrid(totalFrames, fps);
  const tmpSheetPath = `${outSheetPath}.tmp.${process.pid}.${++tmpWriteSeq}.jpg`;
  const ffmpegBin = await getFfmpegExecutable();
  try {
    await execFileAsync(ffmpegBin, [
      '-y',
      '-v',
      'error',
      '-framerate',
      String(grid.fps),
      '-start_number',
      '0',
      '-i',
      path.join(framesDir, 'f%04d.jpg'),
      '-vf',
      `trim=start_frame=0:end_frame=${grid.totalFrames},setpts=PTS-STARTPTS,scale=${grid.tileWidth}:${grid.tileHeight}:flags=lanczos,tile=${grid.cols}x${grid.rows}:padding=${grid.padding}:margin=${grid.padding}:color=#0B0D12`,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      tmpSheetPath,
    ]);
    await fs.rename(tmpSheetPath, outSheetPath);
  } catch (err) {
    await fs.unlink(tmpSheetPath).catch(() => undefined);
    throw err;
  }
  return grid;
}

async function prepareFrameCache(
  project: Project,
  resolution: '1080x1920' | '540x960',
  paths: ReturnType<typeof projectPaths>
): Promise<void> {
  if (!project.shotPlan) return;
  const totalFrames = project.shotPlan.totalFrames;
  const nextMeta = computeRenderSignature(project.shotPlan, project.timing, resolution);
  const metaPath = path.join(paths.framesDir, '.render_meta.json');
  let prevMeta: RenderCacheMeta | null = null;
  try {
    prevMeta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as RenderCacheMeta;
  } catch {
    prevMeta = null;
  }

  const staleFrames = computeStaleFrames(prevMeta, nextMeta);
  if (!prevMeta || staleFrames.length >= totalFrames) {
    const existing = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
    await Promise.all(existing.map((f) => fs.unlink(path.join(paths.framesDir, f)).catch(() => undefined)));
  } else if (staleFrames.length > 0) {
    await Promise.all(
      staleFrames.map((f) => fs.unlink(path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`)).catch(() => undefined))
    );
  }
  await atomicWriteFile(metaPath, JSON.stringify(nextMeta));
}

async function renderAllProjectFrames(params: {
  projectId: string;
  project: Project;
  paths: ReturnType<typeof projectPaths>;
  resolution: '1080x1920' | '540x960';
  port: number;
  collectMidpointStats?: boolean;
  progressBase: number;
  progressSpan: number;
}): Promise<{ newlyRenderedFrames: number; pixelStats: PixelLumaStats[] }> {
  const { projectId, project, paths, resolution, port, collectMidpointStats, progressBase, progressSpan } = params;
  const [width, height] = resolution === '1080x1920' ? [1080, 1920] : [540, 960];
  const shots = project.shotPlan?.shots || [];
  const totalFrames = project.shotPlan?.totalFrames || 1;
  const cpuCount = os.cpus().length || 2;
  const workerCount = totalFrames >= 60 && cpuCount >= 6 ? 3 : totalFrames >= 16 ? 2 : 1;

  await updateRenderStatus(projectId, {
    state: 'stills',
    stageLabel: `Launching ${workerCount}x WebGL render worker${workerCount > 1 ? 's' : ''} (${width}×${height})...`,
    progress: Math.max(1, progressBase - 2),
    totalFrames,
    resolution,
  });

  const browser = await launchRenderBrowser();
  const url = `http://127.0.0.1:${port}/render.html?projectId=${encodeURIComponent(projectId)}&w=${width}&h=${height}`;
  const openWorkerPage = async (): Promise<Page> => {
    const p = await browser.newPage({ viewport: { width, height } });
    await p.goto(url, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => window.ready === true || !!window.renderError, { timeout: 60000 });
    const renderErr = await p.evaluate(() => window.renderError);
    if (renderErr) {
      await p.close().catch(() => undefined);
      throw new Error(`WebGL engine failed to initialize: ${renderErr}`);
    }
    return p;
  };

  const workers: Page[] = [];
  let newlyRenderedFrames = 0;
  const pixelStats: PixelLumaStats[] = [];

  try {
    const launchedPages = await Promise.all(Array.from({ length: workerCount }, () => openWorkerPage()));
    workers.push(...launchedPages);

    const renderFrameToBuffer = async (
      workerIdx: number,
      f: number,
      forceRender = false,
      withStats = false
    ): Promise<{ buf: Buffer | null; stats: PixelLumaStats | null }> => {
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      if (!forceRender) {
        try {
          const st = await fs.stat(framePath);
          if (st.size > 2000) return { buf: null, stats: null };
        } catch {
          // file missing, render below
        }
      }
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const page = workers[workerIdx];
          const res = await page.evaluate(
            ({ idx, sampleStats }: { idx: number; sampleStats: boolean }) => {
              const dataUrl = window.renderFrame!(idx);
              const stats = sampleStats && window.sampleFrameStats ? window.sampleFrameStats() : null;
              return { dataUrl, stats };
            },
            { idx: f, sampleStats: withStats }
          );
          if (typeof res.dataUrl !== 'string' || !res.dataUrl.startsWith('data:image/jpeg;base64,')) {
            throw new Error(`Invalid JPEG frame payload at frame ${f}`);
          }
          const b64 = res.dataUrl.slice('data:image/jpeg;base64,'.length);
          const buf = Buffer.from(b64, 'base64');
          if (buf.length <= 2000) {
            throw new Error(`Rendered frame ${f} was blank or truncated (${buf.length} bytes)`);
          }
          return { buf, stats: res.stats };
        } catch (err) {
          lastErr = err;
          const dead = workers[workerIdx];
          await dead.close().catch(() => undefined);
          workers[workerIdx] = await openWorkerPage();
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    // Pass A: Shot midpoints first (populate stillsDir + optionally collect PixelLumaStats QA)
    await fs.mkdir(paths.framesDir, { recursive: true });
    await fs.mkdir(paths.stillsDir, { recursive: true });
    const oldStills = await fs.readdir(paths.stillsDir).catch(() => [] as string[]);
    await Promise.all(oldStills.map((f) => fs.unlink(path.join(paths.stillsDir, f)).catch(() => undefined)));
    const midpointGroups = dedupeMidpointFrames(shots, totalFrames);
    let nextMid = 0;
    await Promise.all(
      workers.map(async (_page, workerIdx) => {
        let pendingWrite: Promise<void> = Promise.resolve();
        let writeError: unknown = null;
        try {
          while (nextMid < midpointGroups.length) {
            if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
              throw new Error('Cancelled by user');
            }
            const group = midpointGroups[nextMid++];
            const srcFrame = path.join(paths.framesDir, `f${String(group.frame).padStart(4, '0')}.jpg`);
            const rendered = await renderFrameToBuffer(
              workerIdx,
              group.frame,
              Boolean(collectMidpointStats),
              Boolean(collectMidpointStats)
            );
            if (rendered.stats) pixelStats.push(rendered.stats);
            let buf = rendered.buf;
            if (!buf) {
              try {
                const cached = await fs.readFile(srcFrame);
                if (cached.length > 2000) {
                  buf = cached;
                } else {
                  buf = (await renderFrameToBuffer(workerIdx, group.frame, true, Boolean(collectMidpointStats))).buf;
                }
              } catch {
                buf = (await renderFrameToBuffer(workerIdx, group.frame, true, Boolean(collectMidpointStats))).buf;
              }
            }
            await pendingWrite;
            if (writeError) throw writeError;
            if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
              throw new Error('Cancelled by user');
            }
            if (buf) {
              if (rendered.buf) newlyRenderedFrames++;
              const frameBuf = buf;
              pendingWrite = Promise.all([
                atomicWriteFile(srcFrame, frameBuf),
                ...group.stillIndices.map((idx) =>
                  atomicWriteFile(path.join(paths.stillsDir, `still_${String(idx).padStart(3, '0')}.jpg`), frameBuf)
                ),
              ])
                .then(() => undefined)
                .catch((err) => {
                  if (!writeError) writeError = err;
                });
            } else {
              pendingWrite = Promise.resolve();
            }
          }
          await pendingWrite;
          if (writeError) throw writeError;
        } finally {
          await pendingWrite.catch(() => undefined);
        }
      })
    );

    // Pass B: Contiguous frame chunks per worker page at full 30 fps
    const startTime = Date.now();
    let renderedThisRun = 0;
    let completedCount = 0;
    let statusChain: Promise<void> = Promise.resolve();
    const framesPerWorker = Math.ceil(totalFrames / workerCount);

    await Promise.all(
      workers.map(async (_page, workerIdx) => {
        const startF = workerIdx * framesPerWorker;
        const endF = Math.min(totalFrames, (workerIdx + 1) * framesPerWorker);
        let pendingWrite: Promise<void> = Promise.resolve();
        let writeError: unknown = null;
        try {
          for (let f = startF; f < endF; f++) {
            if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
              throw new Error('Cancelled by user');
            }
            const { buf } = await renderFrameToBuffer(workerIdx, f, false, false);
            await pendingWrite;
            if (writeError) throw writeError;
            if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
              throw new Error('Cancelled by user');
            }
            if (buf) {
              const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
              pendingWrite = atomicWriteFile(framePath, buf).catch((err) => {
                if (!writeError) writeError = err;
              });
              renderedThisRun++;
              newlyRenderedFrames++;
            } else {
              pendingWrite = Promise.resolve();
            }
            completedCount++;
            const done = completedCount;

            if (done % 20 === 0 || done === totalFrames) {
              const elapsedSec = (Date.now() - startTime) / 1000;
              const remainingFrames = totalFrames - done;
              const secPerFrame = renderedThisRun > 0 ? elapsedSec / renderedThisRun : 0.12;
              const eta = Math.max(1, Math.round(remainingFrames * secPerFrame));
              const progress = progressBase + Math.round((done / totalFrames) * progressSpan);
              statusChain = statusChain
                .then(() =>
                  updateRenderStatus(projectId, {
                    state: 'frames',
                    stageLabel: `Rendering 3D cartoon frames (${done} / ${totalFrames})...`,
                    progress,
                    renderedFrames: done,
                    totalFrames,
                    etaSeconds: eta,
                  })
                )
                .then(() => undefined)
                .catch(() => undefined);
            }
          }
          await pendingWrite;
          if (writeError) throw writeError;
        } finally {
          await pendingWrite.catch(() => undefined);
        }
      })
    );
    await statusChain;

    // Verify every frame 0..totalFrames-1 is present & valid on disk
    for (let f = 0; f < totalFrames; f++) {
      if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
        throw new Error('Cancelled by user');
      }
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      let ok = false;
      try {
        const st = await fs.stat(framePath);
        ok = st.size > 2000;
      } catch {
        ok = false;
      }
      if (!ok) {
        const { buf } = await renderFrameToBuffer(0, f, true, false);
        if (buf) {
          await atomicWriteFile(framePath, buf);
          newlyRenderedFrames++;
        }
      }
      const verified = await fs.stat(framePath).catch(() => null);
      if (!verified || verified.size <= 2000) {
        throw new Error(`Missing or corrupt rendered frame f${String(f).padStart(4, '0')}.jpg`);
      }
    }
  } finally {
    await Promise.allSettled(workers.map((p) => p.close()));
    await browser.close();
  }

  return { newlyRenderedFrames, pixelStats };
}

export async function runProjectFrameReview(projectId: string): Promise<{
  report: FrameReviewReport;
  project: Project;
}> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Project has no shotPlan to review.');
  }
  let report = reviewShotPlanFrames(project.shotPlan, project.timing);
  if (
    !project.shotPlan.usesMountainManDemo &&
    report.issues.some(
      (i) => i.code === 'TERRAIN_CLIPPING' || i.code === 'FROZEN_SHOT' || i.code === 'REPETITIVE_FRAMING'
    )
  ) {
    project.shotPlan = autoRepairPlanIssues(project.shotPlan, report);
    report = reviewShotPlanFrames(project.shotPlan, project.timing);
  }
  project.render = {
    ...project.render,
    qaSummary: report.summary,
    updatedAt: new Date().toISOString(),
  };
  await saveProject(project);
  return { report, project };
}

export async function startContactSheetJob(projectId: string, port = 3000): Promise<void> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render or contact sheet job is already running for this project.');
  }
  activeJobs.add(projectId);
  activeCancellations.delete(projectId);
  activeDeletions.delete(projectId);

  return trackProjectJob(projectId, async () => {
    let prevHasVideo = false;
    let prevVideoSize: number | undefined;
    try {
      const initialProj = await getProject(projectId);
      if (!initialProj) throw new Error('Project not found');
      prevHasVideo = initialProj.render.hasVideo;
      prevVideoSize = initialProj.render.videoSizeBytes;

      const reviewed = await runProjectFrameReview(projectId);
      const project = reviewed.project;
      if (!project.shotPlan?.shots?.length) {
        throw new Error('Generate or load a Shot Plan first before creating a contact sheet.');
      }

      const resolution: '1080x1920' | '540x960' =
        project.render.resolution === '540x960' ? '540x960' : '1080x1920';
      const totalFrames = project.shotPlan.totalFrames;
      const fps = project.shotPlan.fps || 30;
      const paths = await ensureProjectDirs(projectId);

      await updateRenderStatus(projectId, {
        state: 'stills',
        stageLabel: `Preparing ${totalFrames}-frame @ ${fps} fps high-res contact sheet...`,
        progress: 4,
        renderedFrames: 0,
        totalFrames,
        etaSeconds: null,
        resolution,
        error: undefined,
      });

      await prepareFrameCache(project, resolution, paths);
      const { pixelStats } = await renderAllProjectFrames({
        projectId,
        project,
        paths,
        resolution,
        port,
        collectMidpointStats: true,
        progressBase: 6,
        progressSpan: 84,
      });

      if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) throw new Error('Cancelled by user');

      const grid = computeContactSheetGrid(totalFrames, fps);
      await updateRenderStatus(projectId, {
        state: 'muxing',
        stageLabel: `Tiling ${totalFrames} frames (${grid.cols}×${grid.rows}, ${grid.sheetWidth}×${grid.sheetHeight}px)...`,
        progress: 94,
        renderedFrames: totalFrames,
        totalFrames,
        etaSeconds: 2,
      });

      await buildContactSheetFromFrames(paths.framesDir, totalFrames, fps, paths.contactSheet);
      const qaSummary = formatRenderedPixelQaSummary(reviewed.report, pixelStats);

      await updateRenderStatus(projectId, {
        state: prevHasVideo ? 'completed' : 'idle',
        stageLabel: `${fps} fps full-frame contact sheet ready (${totalFrames} frames).`,
        progress: 100,
        renderedFrames: totalFrames,
        totalFrames,
        etaSeconds: 0,
        hasContactSheet: true,
        hasVideo: prevHasVideo,
        videoSizeBytes: prevVideoSize,
        qaSummary,
        error: undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cancelled = message === 'Cancelled by user';
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Contact sheet cancelled.' : 'Contact sheet failed.',
        etaSeconds: null,
        hasVideo: prevHasVideo,
        videoSizeBytes: prevVideoSize,
        error: cancelled ? undefined : message,
      }).catch(() => undefined);
      throw err;
    } finally {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  });
}

export async function generateContactSheet(projectId: string, port = 3000): Promise<Project> {
  await startContactSheetJob(projectId, port);
  const updated = await getProject(projectId);
  if (!updated) throw new Error('Project not found');
  return updated;
}

export async function startLocalBlenderRenderJob(
  projectId: string,
  configOverride?: Partial<BlenderRenderConfig> & { allowInstrumental?: boolean }
): Promise<void> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render job is already running for this project.');
  }
  activeJobs.add(projectId);
  activeCancellations.delete(projectId);
  activeDeletions.delete(projectId);
  return trackProjectJob(projectId, async () => {
    try {
      await renderProjectViaServerLocalBridge(projectId, configOverride);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cancelled = message === 'Cancelled by user';
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Local Blender render cancelled.' : 'Local Blender render failed.',
        etaSeconds: null,
        error: cancelled ? undefined : message,
      }).catch(() => undefined);
    } finally {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  });
}

export async function startRenderJob(
  projectId: string,
  resolution: '1080x1920' | '540x960',
  allowInstrumental: boolean,
  port = 3000,
  renderMode: 'auto' | 'cloud' | 'local_blender' = 'auto'
): Promise<void> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render job is already running for this project.');
  }

  activeJobs.add(projectId);
  activeCancellations.delete(projectId);
  activeDeletions.delete(projectId);

  return trackProjectJob(projectId, async () => {
    try {
      let project = await getProject(projectId);
      if (!project) throw new Error('Project not found');
      if (!project.shotPlan?.shots?.length) {
        throw new Error('Cannot render without a Shot Plan. Generate shots in Stage 4 first.');
      }

      const totalFrames = project.shotPlan.totalFrames;
      const paths = await ensureProjectDirs(projectId);

      const useLocalBlender =
        renderMode === 'local_blender' ||
        (renderMode === 'auto' && (await canDispatchToServerLocalBridge()));

      if (useLocalBlender) {
        const localCfg = await getLocalBlenderSettings();
        await updateRenderStatus(projectId, {
          state: 'audio',
          stageLabel: 'Synthesizing music, SFX & mastering audio (-14 LUFS) for Local Blender...',
          progress: 3,
          renderedFrames: 0,
          totalFrames,
          etaSeconds: null,
          resolution: localCfg.resolution,
          renderEngineLabel: `Local Blender ${localCfg.engine} (${localCfg.samples} samples)`,
          error: undefined,
        });

        const audioRes = await buildProjectAudio(project);
        if (!audioRes.hasVoice && !allowInstrumental) {
          throw new Error(
            'No voiceover audio found. Generate AI narration or upload a voiceover in Stage 3 (Audio), or enable instrumental-only render.'
          );
        }
        const fresh = await getProject(projectId);
        if (!fresh || activeDeletions.has(projectId)) throw new Error('Cancelled by user');
        project = fresh;
        project.audio = {
          ...project.audio,
          hasVoiceAudio: audioRes.hasVoice,
          hasMixedAudio: true,
          voiceDurationSec: Number(audioRes.durationSec.toFixed(2)),
          mixReport: audioRes.mixReport,
        };
        await saveProject(project);

        if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) throw new Error('Cancelled by user');
        await renderProjectViaServerLocalBridge(projectId, { allowInstrumental });
        return;
      }

      // Per-shot incremental frame cache invalidation: only delete frames for edited/regenerated scenes or resolution changes
      await prepareFrameCache(project, resolution, paths);

      // Stage 1: Audio mix & mastering
      await updateRenderStatus(projectId, {
        state: 'audio',
        stageLabel: 'Synthesizing music, SFX & mastering audio (-14 LUFS)...',
        progress: 3,
        renderedFrames: 0,
        totalFrames,
        etaSeconds: null,
        resolution,
        error: undefined,
      });

      const audioRes = await buildProjectAudio(project);
      if (!audioRes.hasVoice && !allowInstrumental) {
        throw new Error(
          'No voiceover audio found. Generate AI narration or upload a voiceover in Stage 3 (Audio), or enable instrumental-only render.'
        );
      }

      const fresh = await getProject(projectId);
      if (!fresh || activeDeletions.has(projectId)) throw new Error('Cancelled by user');
      project = fresh;
      project.audio = {
        ...project.audio,
        hasVoiceAudio: audioRes.hasVoice,
        hasMixedAudio: true,
        voiceDurationSec: Number(audioRes.durationSec.toFixed(2)),
        mixReport: audioRes.mixReport,
      };
      await saveProject(project);

      if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) throw new Error('Cancelled by user');

      await renderFramesAndMux(projectId, resolution, port);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cancelled = message === 'Cancelled by user';
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Render cancelled.' : 'Render failed.',
        etaSeconds: null,
        error: cancelled ? undefined : message,
      }).catch(() => undefined);
    } finally {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  });
}

export interface AutoProduceOptions {
  title?: string;
  script: string;
  provider: 'elevenlabs' | 'gemini';
  elevenlabsVoiceId?: string;
  voiceName?: string;
  voiceStyle?: string;
  biome: EnvironmentBiome | 'auto';
  musicMood: ShotPlan['musicMood'];
  musicEnabled: boolean;
  sfxEnabled: boolean;
  resolution: '1080x1920' | '540x960';
  deferRenderToClientBridge?: boolean;
}

export async function startAutoProduceJob(
  projectId: string,
  opts: AutoProduceOptions,
  port = 3000
): Promise<void> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render or auto-produce job is already running for this project.');
  }

  activeJobs.add(projectId);
  activeCancellations.delete(projectId);
  activeDeletions.delete(projectId);

  return trackProjectJob(projectId, async () => {
    try {
      let project = await getProject(projectId);
      if (!project) throw new Error('Project not found');
      const cleanScript = opts.script.trim();
      if (!cleanScript) {
        throw new Error('Script cannot be empty.');
      }

      const paths = await ensureProjectDirs(projectId);
      const existingFrames = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
      await Promise.all(existingFrames.map((f) => fs.unlink(path.join(paths.framesDir, f)).catch(() => undefined)));

      const requireActiveProject = async (): Promise<Project> => {
        if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
          throw new Error('Cancelled by user');
        }
        const current = await getProject(projectId);
        if (!current || activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
          throw new Error('Cancelled by user');
        }
        return current;
      };

      // Save script and audio preferences
      if (opts.title?.trim()) project.title = opts.title.trim();
      project.script = cleanScript;
      project.scriptApproved = true;
      project.audio.mode = opts.provider === 'elevenlabs' ? 'elevenlabs' : 'tts';
      if (opts.elevenlabsVoiceId) project.audio.elevenlabsVoiceId = opts.elevenlabsVoiceId;
      if (opts.voiceName) project.audio.voiceName = opts.voiceName;
      if (opts.voiceStyle !== undefined) project.audio.voiceStyle = opts.voiceStyle;
      project.audio.musicMood = opts.musicMood;
      project.audio.musicEnabled = opts.musicEnabled;
      project.audio.sfxEnabled = opts.sfxEnabled;
      project.stage = Math.max(project.stage || 1, 3);
      await saveProject(project);

      // Step 1: Narrator TTS + Speech Alignment + Audio Master
      await updateRenderStatus(projectId, {
        state: 'audio',
        stageLabel:
          opts.provider === 'elevenlabs'
            ? 'Generating ElevenLabs narrator voiceover & aligning syllables...'
            : 'Generating Gemini narrator voiceover & aligning syllables...',
        progress: 2,
        renderedFrames: 0,
        etaSeconds: null,
        resolution: opts.resolution,
        error: undefined,
      });

      const existingRaw = await findRawVoiceFile(projectId);
      if (existingRaw) await fs.unlink(existingRaw).catch(() => undefined);

      if (opts.provider === 'elevenlabs') {
        const elRes = await generateElevenLabsNarration({
          script: cleanScript,
          voiceId: opts.elevenlabsVoiceId || project.audio.elevenlabsVoiceId,
        });
        project = await requireActiveProject();
        await fs.mkdir(paths.audioDir, { recursive: true });
        await fs.writeFile(path.join(paths.audioDir, `voice_raw${elRes.ext}`), elRes.buffer);
        project.audio.mode = 'elevenlabs';
        project.audio.voiceName = elRes.voiceName;
        project.audio.voiceFileName = `elevenlabs-${elRes.voiceName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp3`;
        project.audio.hasVoiceAudio = true;
      } else {
        const wavBuf = await generateTtsNarration({
          script: cleanScript,
          voiceName: opts.voiceName || project.audio.voiceName || 'Charon',
          voiceStyle: opts.voiceStyle ?? project.audio.voiceStyle,
        });
        project = await requireActiveProject();
        await fs.mkdir(paths.audioDir, { recursive: true });
        await fs.writeFile(path.join(paths.audioDir, 'voice_raw.wav'), wavBuf);
        project.audio.mode = 'tts';
        project.audio.voiceFileName = 'gemini-tts-narration.wav';
        project.audio.hasVoiceAudio = true;
      }
      await saveProject(project);

      await requireActiveProject();

      await updateRenderStatus(projectId, {
        state: 'audio',
        stageLabel: 'Aligning phrases & mastering voice + score + SFX (-14 LUFS)...',
        progress: 4,
      });

      const audioRes = await buildProjectAudio(project);
      project = await requireActiveProject();
      project.timing = audioRes.timing;
      project.audio.hasVoiceAudio = audioRes.hasVoice;
      project.audio.hasMixedAudio = true;
      project.audio.voiceDurationSec = Number(audioRes.durationSec.toFixed(2));
      project.audio.mixReport = audioRes.mixReport;
      await saveProject(project);

      await requireActiveProject();

      // Step 2: Script Research, Blueprint & Coordinated Specialist Agents
      await updateRenderStatus(projectId, {
        state: 'planning',
        stageLabel: 'Analyzing script, researching period assets & coordinating 3D specialists...',
        progress: 6,
      });

      project = await requireActiveProject();
      project = await analyzeAndPlanProject(project);
      await saveProject(project);

      let shotPlan: ShotPlan;
      let nextAgents = project.agents;
      try {
        const orchestrated = await orchestrateShotPlanAgents({
          project,
          biome: opts.biome,
          musicMood: opts.musicMood,
          preserveCharacters: false,
          onStage: async (stageLabel) => {
            await updateRenderStatus(projectId, {
              state: 'planning',
              stageLabel,
              progress: 7,
            });
          },
        });
        shotPlan = orchestrated.shotPlan;
        nextAgents = orchestrated.project.agents;
      } catch (planErr) {
        const rawMsg = planErr instanceof Error ? planErr.message : String(planErr);
        const canFallback =
          isAuthError(planErr) ||
          isRateLimitError(planErr) ||
          isZeroQuotaError(planErr) ||
          isTransientUnavailableError(planErr) ||
          rawMsg.includes('GEMINI_API_KEY');
        if (!canFallback) throw planErr;
        shotPlan = buildDeterministicShotPlan({
          project,
          biome: opts.biome,
          musicMood: opts.musicMood,
        });
      }

      project = await requireActiveProject();
      project.shotPlan = shotPlan;
      project.agents = nextAgents;
      project.characterBible = syncCharacterBibleWithPlan(project, shotPlan);
      project.targetDurationSec = Number(audioRes.durationSec.toFixed(1));
      project.render.totalFrames = shotPlan.totalFrames;
      project.render.hasContactSheet = false;
      project.stage = 6;
      await saveProject(project);

      // Re-mix SFX stem cleanly now that shotPlan.shots has exact Gemini SFX cues
      const remixed = await buildProjectAudio(project);
      project = await requireActiveProject();
      project.audio.mixReport = remixed.mixReport;
      await saveProject(project);
      await updateRenderStatus(projectId, { totalFrames: shotPlan.totalFrames });

      await requireActiveProject();

      // Step 3: Dispatch automatically to Local Blender Bridge (if enabled & reachable) or WebGL renderer
      if (opts.deferRenderToClientBridge) {
        await updateRenderStatus(projectId, {
          state: 'idle',
          stageLabel: 'Scene & audio prepared — ready for Local Blender Bridge.',
          progress: 8,
          renderedFrames: 0,
          totalFrames: shotPlan.totalFrames,
          etaSeconds: null,
        });
        return;
      }

    if (await canDispatchToServerLocalBridge()) {
      await renderProjectViaServerLocalBridge(projectId);
      return;
    }

      // Fallback to existing built-in WebGL renderer & FFmpeg MP4 mux
      await renderFramesAndMux(projectId, opts.resolution, port);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cancelled = message === 'Cancelled by user';
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Auto-production cancelled.' : 'Auto-production failed.',
        etaSeconds: null,
        error: cancelled ? undefined : message,
      }).catch(() => undefined);
    } finally {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  });
}

async function renderFramesAndMux(
  projectId: string,
  resolution: '1080x1920' | '540x960',
  port: number
): Promise<void> {
  const reviewed = await runProjectFrameReview(projectId);
  const project = reviewed.project;
  if (!project || !project.shotPlan?.shots?.length) {
    throw new Error('Cannot render without a Shot Plan.');
  }
  const totalFrames = project.shotPlan.totalFrames;
  const fps = project.shotPlan.fps || 30;
  const paths = await ensureProjectDirs(projectId);

  await prepareFrameCache(project, resolution, paths);
  const { newlyRenderedFrames } = await renderAllProjectFrames({
    projectId,
    project,
    paths,
    resolution,
    port,
    collectMidpointStats: false,
    progressBase: 10,
    progressSpan: 78,
  });

  if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

  // Stage 3b: Build full 30fps contact sheet across all rendered frames
  await updateRenderStatus(projectId, {
    state: 'muxing',
    stageLabel: `Building full ${totalFrames}-frame @ ${fps} fps contact sheet & encoding MP4...`,
    progress: 90,
    etaSeconds: 5,
  });
  await buildContactSheetFromFrames(paths.framesDir, totalFrames, fps, paths.contactSheet);
  await updateRenderStatus(projectId, { hasContactSheet: true });

  // Stage 4: FFmpeg H.264 + AAC muxing
  await updateRenderStatus(projectId, {
    state: 'muxing',
    stageLabel: 'Encoding H.264 MP4 & muxing mastered AAC audio...',
    progress: 93,
    etaSeconds: 4,
  });

  const ffmpegBin = await getFfmpegExecutable();
  await execFileAsync(ffmpegBin, [
    '-y',
    '-v',
    'error',
    '-framerate',
    String(fps),
    '-i',
    path.join(paths.framesDir, 'f%04d.jpg'),
    '-i',
    paths.masterWav,
    '-frames:v',
    String(totalFrames),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '17',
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

  const verifiedMp4 = await verifyFinalMp4File(paths.finalMp4);

  // Stage 5: FFmpeg blackdetect / freezedetect QA
  await updateRenderStatus(projectId, {
    state: 'qa',
    stageLabel: 'Running FFmpeg freeze & black-frame QA check...',
    progress: 97,
    etaSeconds: 1,
  });

  const reusedCount = Math.max(0, totalFrames - newlyRenderedFrames);
  const cacheNote = reusedCount > 0 ? ` (reused ${reusedCount} cached frame${reusedCount === 1 ? '' : 's'})` : '';
  let qaSummary = `Passed QA: 0 black frames, continuous motion verified${cacheNote}. ${reviewed.report.summary}`;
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
        ? `Passed QA: ${totalFrames} frames @ ${fps} fps, 0 black intervals, 0 frozen intervals${cacheNote}. ${reviewed.report.summary}`
        : `QA notice: ${blackMatches} dark interval(s), ${freezeMatches} low-motion interval(s) detected${cacheNote}. ${reviewed.report.summary}`;
  } catch {
    qaSummary = `Encoded ${totalFrames} frames @ ${fps} fps (${resolution})${cacheNote}. ${reviewed.report.summary}`;
  }

  await updateRenderStatus(projectId, {
    state: 'completed',
    stageLabel: 'MP4 export complete and ready to download.',
    progress: 100,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 0,
    hasContactSheet: true,
    hasVideo: true,
    videoSizeBytes: verifiedMp4.sizeBytes,
    qaSummary,
    error: undefined,
  });

  // Run automated Scene / Camera / Animation / Video QC and log Render History
  let qcPassed: boolean | undefined;
  try {
    const qcRes = await inspectProjectRenderAndQc(projectId);
    qcPassed = qcRes.report.passed;
  } catch {
    qcPassed = undefined;
  }
  await appendRenderHistory(projectId, {
    resolution,
    engineLabel: project.render.renderEngineLabel || 'WebGL Three.js Toon Engine',
    totalFrames,
    durationSec: Number((totalFrames / Math.max(1, fps)).toFixed(2)),
    videoSizeBytes: verifiedMp4.sizeBytes,
    qcPassed,
  }).catch(() => undefined);
}

export function isExportAllowedByQc(project: Project): boolean {
  const report = project.qcReport;
  if (!report) return true; // Legacy renders without an attached QC report stay exportable
  if (report.passed) return true;
  const override = project.qcOverrides;
  if (!override) return false;
  if (override.issueIds.length === 0 || override.issueIds.includes('*')) return true;
  const blocking = report.issues.filter((i) => i.severity === 'error' && !i.cartoonExaggeration);
  return blocking.every((i) => override.issueIds.includes(i.id));
}

export async function inspectProjectRenderAndQc(projectId: string): Promise<{
  report: QcValidationReport;
  project: Project;
}> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Project has no shotPlan to validate.');
  }
  const paths = await ensureProjectDirs(projectId);
  const frameFiles = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
  const frameCountFound = frameFiles.filter((f) => /^f\d{4}\.jpg$/.test(f)).length;
  const hasVideo = await fs.access(paths.finalMp4).then(() => true, () => false);

  let width: number | undefined;
  let height: number | undefined;
  let durationSec: number | undefined;
  let blackFrameSegments = 0;
  let freezeSegments = 0;
  const notes: string[] = [];
  const videoIssues: QcIssue[] = [];

  if (hasVideo) {
    try {
      const ffprobeBin = await getFfprobeExecutable();
      const { stdout } = await execFileAsync(ffprobeBin, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,duration:format=duration',
        '-of',
        'json',
        paths.finalMp4,
      ]);
      const parsed = JSON.parse(stdout) as {
        streams?: { width?: number; height?: number; duration?: string }[];
        format?: { duration?: string };
      };
      const st = parsed.streams?.[0];
      if (st?.width) width = st.width;
      if (st?.height) height = st.height;
      const d = Number(st?.duration || parsed.format?.duration);
      if (Number.isFinite(d) && d > 0) durationSec = Number(d.toFixed(2));
      notes.push(`MP4 stream verified${width && height ? ` (${width}x${height})` : ''}${durationSec ? `, ${durationSec}s` : ''}.`);
    } catch {
      notes.push('MP4 container present (ffprobe unavailable).');
    }

    try {
      const ffmpegBin = await getFfmpegExecutable();
      const { stderr } = await execFileAsync(ffmpegBin, [
        '-v',
        'info',
        '-i',
        paths.finalMp4,
        '-vf',
        'blackdetect=d=0.25:pix_th=0.08,freezedetect=n=-60dB:d=0.8',
        '-f',
        'null',
        '-',
      ]);
      blackFrameSegments = stderr.match(/black_start:/g)?.length || 0;
      freezeSegments = stderr.match(/freeze_start:/g)?.length || 0;
      if (blackFrameSegments > 0) {
        videoIssues.push({
          id: `video-black-${blackFrameSegments}`,
          category: 'video',
          severity: 'error',
          shotIndex: 0,
          shotId: 'final_mp4',
          code: 'VIDEO_BLACK_FRAMES',
          message: `Detected ${blackFrameSegments} black interval(s) in final rendered MP4.`,
        });
      }
      if (freezeSegments > 0) {
        videoIssues.push({
          id: `video-freeze-${freezeSegments}`,
          category: 'video',
          severity: 'warning',
          shotIndex: 0,
          shotId: 'final_mp4',
          code: 'VIDEO_FREEZE_FRAMES',
          message: `Detected ${freezeSegments} static/low-motion interval(s) in final rendered MP4.`,
        });
      }
      if (blackFrameSegments === 0 && freezeSegments === 0) {
        notes.push('FFmpeg scan: 0 black intervals and 0 frozen segments.');
      }
    } catch {
      notes.push('FFmpeg signal scan skipped.');
    }
  } else {
    notes.push('No rendered final.mp4 yet; plan & geometry validators ran directly on ShotPlan.');
  }

  if (frameCountFound > 0 && frameCountFound < (project.shotPlan.totalFrames || 0) * 0.8) {
    videoIssues.push({
      id: `video-incomplete-frames-${frameCountFound}`,
      category: 'video',
      severity: 'warning',
      shotIndex: 0,
      shotId: 'frames_dir',
      code: 'INCOMPLETE_FRAME_SEQUENCE',
      message: `Found ${frameCountFound} rendered JPEG frames on disk out of ${project.shotPlan.totalFrames} expected frames.`,
    });
  }

  const videoInspection: QcVideoInspection = {
    checked: true,
    hasVideo,
    frameCountFound,
    durationSec,
    width,
    height,
    blackFrameSegments,
    freezeSegments,
    notes,
  };

  const report = validateShotPlanQuality(project.shotPlan, {
    videoInspection,
    videoIssues,
  });

  project.qcReport = report;
  if (hasVideo || frameCountFound > 0) {
    const summaryText = report.passed
      ? `QC Passed (${report.warningCount} warning${report.warningCount === 1 ? '' : 's'}).`
      : `QC Flagged ${report.blockingErrorCount} blocking error(s), ${report.warningCount} warning(s).`;
    project.render = {
      ...project.render,
      qaSummary: `${summaryText} ${notes[0] || ''}`.trim(),
      updatedAt: new Date().toISOString(),
    };
  }
  await saveProject(project);
  return { report, project };
}

export async function approveProjectQcOverride(
  projectId: string,
  options: { reason?: string; approvedBy?: string; issueIds?: string[] }
): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  project.qcOverrides = {
    approvedAt: new Date().toISOString(),
    approvedBy: options.approvedBy?.trim() || 'Studio Director',
    reason: options.reason?.trim() || 'Intentional stylistic / cartoon choice approved by director.',
    issueIds: options.issueIds && options.issueIds.length > 0 ? options.issueIds : ['*'],
  };
  await saveProject(project);
  return project;
}

