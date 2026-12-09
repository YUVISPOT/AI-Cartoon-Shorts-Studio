import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright-core';
import { computeContactSheetGrid, type ContactSheetGrid } from '../src/shared/contactSheet';
import { diffSceneCache } from '../src/shared/pipeline';
import { planFrameRenderIndices, type RenderFrameStep } from '../src/shared/renderSpeed';
import { resolveAutoProduceRenderTarget, type AutoProduceRenderTarget } from '../src/shared/renderTarget';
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
import { runPreviewQaLoop } from './previewQaLoop';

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

export function formatRenderError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof SyntaxError
  ) {
    const stackLines = (err.stack || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('at ') && !l.includes('formatRenderError'));
    const topFrame = stackLines[0];
    if (topFrame) {
      return `${message} [${topFrame}]`;
    }
  }
  return message;
}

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
  const chunks = buildSubtitleChunks(
    timing,
    shotPlan.shots,
    fps,
    captionStyleForPlan({ artDirection: shotPlan.artDirection })
  );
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
      `trim=start_frame=0:end_frame=${grid.totalFrames},setpts=PTS-STARTPTS,scale=${grid.tileWidth}:${grid.tileHeight}:flags=bilinear,tile=${grid.cols}x${grid.rows}:padding=${grid.padding}:margin=${grid.padding}:color=#0B0D12`,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      '-threads',
      '0',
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
  frameStep?: RenderFrameStep;
  progressBase: number;
  progressSpan: number;
}): Promise<{ newlyRenderedFrames: number; pixelStats: PixelLumaStats[] }> {
  const { projectId, project, paths, resolution, port, collectMidpointStats, frameStep = 2, progressBase, progressSpan } = params;
  const [width, height] = resolution === '1080x1920' ? [1080, 1920] : [540, 960];
  const shots = project.shotPlan?.shots || [];
  const totalFrames = project.shotPlan?.totalFrames || 1;
  const cpuCount = os.cpus().length || 4;
  const workerCount = Math.min(4, Math.max(2, cpuCount));
  const framePlan = planFrameRenderIndices(totalFrames, shots, frameStep);

  await updateRenderStatus(projectId, {
    state: 'stills',
    stageLabel: `Launching ${workerCount}x parallel WebGL render workers (${width}×${height} · ${framePlan.frameStep === 2 ? 'On-2s' : '1:1'})...`,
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

    // Pass B: Render planned unique frames across worker pages (On-2s by default, shot starts preserved)
    const startTime = Date.now();
    let renderedThisRun = 0;
    let completedUniqueCount = 0;
    let statusChain: Promise<void> = Promise.resolve();
    const uniqueTargets = framePlan.renderFrames;
    const totalUnique = Math.max(1, uniqueTargets.length);
    const framesPerWorker = Math.ceil(uniqueTargets.length / workerCount);

    await Promise.all(
      workers.map(async (_page, workerIdx) => {
        const startIdx = workerIdx * framesPerWorker;
        const endIdx = Math.min(uniqueTargets.length, (workerIdx + 1) * framesPerWorker);
        let pendingWrite: Promise<void> = Promise.resolve();
        let writeError: unknown = null;
        try {
          for (let i = startIdx; i < endIdx; i++) {
            const f = uniqueTargets[i];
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
            completedUniqueCount++;
            const doneUnique = completedUniqueCount;

            if (doneUnique % 15 === 0 || doneUnique === uniqueTargets.length) {
              const elapsedSec = (Date.now() - startTime) / 1000;
              const remainingUnique = uniqueTargets.length - doneUnique;
              const secPerFrame = renderedThisRun > 0 ? elapsedSec / renderedThisRun : 0.12;
              const eta = Math.max(1, Math.round(remainingUnique * secPerFrame));
              const approxTotalDone = Math.min(
                totalFrames,
                Math.round((doneUnique / totalUnique) * totalFrames)
              );
              const progress = progressBase + Math.round((doneUnique / totalUnique) * progressSpan);
              statusChain = statusChain
                .then(() =>
                  updateRenderStatus(projectId, {
                    state: 'frames',
                    stageLabel: `Rendering 3D cartoon frames (${approxTotalDone} / ${totalFrames})...`,
                    progress,
                    renderedFrames: approxTotalDone,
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

    // Duplicate On-2s intermediate frames from predecessor keyframes (shot starts never copied)
    if (framePlan.copyPairs.length > 0) {
      const COPY_BATCH = 32;
      for (let i = 0; i < framePlan.copyPairs.length; i += COPY_BATCH) {
        if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
          throw new Error('Cancelled by user');
        }
        const batch = framePlan.copyPairs.slice(i, i + COPY_BATCH);
        await Promise.all(
          batch.map(async ({ src: srcIdx, dst: dstIdx }) => {
            const dstPath = path.join(paths.framesDir, `f${String(dstIdx).padStart(4, '0')}.jpg`);
            const existingDst = await fs.stat(dstPath).catch(() => null);
            if (existingDst && existingDst.size > 2000) return;
            const srcPath = path.join(paths.framesDir, `f${String(srcIdx).padStart(4, '0')}.jpg`);
            await fs.copyFile(srcPath, dstPath);
          })
        );
      }
    }

    // Verify every frame 0..totalFrames-1 is present & valid on disk in chunked batches
    const VERIFY_BATCH = 64;
    for (let base = 0; base < totalFrames; base += VERIFY_BATCH) {
      if (activeCancellations.has(projectId) || activeDeletions.has(projectId)) {
        throw new Error('Cancelled by user');
      }
      const end = Math.min(totalFrames, base + VERIFY_BATCH);
      const missing: number[] = [];
      await Promise.all(
        Array.from({ length: end - base }, async (_, offset) => {
          const f = base + offset;
          const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
          const st = await fs.stat(framePath).catch(() => null);
          if (!st || st.size <= 2000) {
            missing.push(f);
          }
        })
      );
      for (const f of missing) {
        const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
        const { buf } = await renderFrameToBuffer(0, f, true, false);
        if (buf) {
          await atomicWriteFile(framePath, buf);
          newlyRenderedFrames++;
        }
        const verified = await fs.stat(framePath).catch(() => null);
        if (!verified || verified.size <= 2000) {
          throw new Error(`Missing or corrupt rendered frame f${String(f).padStart(4, '0')}.jpg`);
        }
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
    report.issues.some(
      (i) =>
        i.code === 'TERRAIN_CLIPPING' ||
        i.code === 'FROZEN_SHOT' ||
        i.code === 'REPETITIVE_FRAMING' ||
        i.code === 'SUBJECT_TOO_SMALL' ||
        i.code === 'SUBJECT_OUT_OF_FRAME' ||
        i.code === 'SUBJECT_NOT_IN_MIDDLE_THIRD' ||
        i.code === 'HORIZON_OUT_OF_LOWER_HALF' ||
        i.code === 'WALL_DOMINATES_FRAME' ||
        i.code === 'CAPTION_OVERLAPS_CHARACTER' ||
        i.code === 'HEAD_CUTOFF' ||
        i.code === 'CAMERA_WALL_INTERSECTION' ||
        i.code === 'INSUFFICIENT_CAMERA_MOTION' ||
        i.code === 'CAMERA_STATIC_HOLD'
    )
  ) {
    project.shotPlan = autoRepairPlanIssues(project.shotPlan, report, project.timing);
    report = reviewShotPlanFrames(project.shotPlan, project.timing);
  }
  const remainingErrors = report.issues.filter((i) => i.severity === 'error');
  if (remainingErrors.length > 0) {
    console.warn(
      `[renderer:frame-review] ${projectId}: ${remainingErrors.length} error(s) remain after auto-repair: ${remainingErrors
        .map((i) => `shot ${i.shotIndex}:${i.code}`)
        .join(', ')}`
    );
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
      const remainingErrors = reviewed.report.issues.filter((i) => i.severity === 'error');
      if (remainingErrors.length > 0) {
        throw new Error(
          `Cannot start contact sheet: ${remainingErrors.length} unresolved frame review error(s) remain after auto-repair (${remainingErrors
            .map((i) => `shot ${i.shotIndex}:${i.code}`)
            .join(', ')}).`
        );
      }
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
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cancelled = rawMessage === 'Cancelled by user';
      const message = cancelled ? rawMessage : formatRenderError(err);
      if (!cancelled) {
        console.error(`[renderer:contact-sheet] ${projectId}:`, err instanceof Error ? err.stack || err.message : String(err));
      }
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
  configOverride?: Partial<BlenderRenderConfig> & { allowInstrumental?: boolean; resume?: boolean }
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
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cancelled = rawMessage === 'Cancelled by user';
      const message = cancelled ? rawMessage : formatRenderError(err);
      if (!cancelled) {
        console.error(`[renderer:local-blender] ${projectId}:`, err instanceof Error ? err.stack || err.message : String(err));
      }
      const paths = projectPaths(projectId);
      const existingFrames = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
      const validFramesCount = existingFrames.filter((f) => /^f\d{4}\.jpg$/.test(f)).length;
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Local Blender render cancelled.' : 'Local Blender render failed.',
        etaSeconds: null,
        canResume: validFramesCount > 0 || Boolean(configOverride?.resume),
        completedFramesCount: validFramesCount,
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
  renderMode: 'auto' | 'cloud' | 'local_blender' = 'local_blender',
  options?: { resume?: boolean }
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

      // Strict Blender-first architecture: NEVER silently fall back to Three.js WebGL
      // unless the caller explicitly asked for 'cloud' (secondary WebGL preview).
      if (renderMode !== 'cloud') {
        const bridgeReady = await canDispatchToServerLocalBridge();
        if (!bridgeReady) {
          const existing = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
          const validCount = existing.filter((f) => /^f\d{4}\.jpg$/.test(f)).length;
          await updateRenderStatus(projectId, {
            canResume: validCount > 0,
            completedFramesCount: validCount,
          }).catch(() => undefined);
          throw new Error(
            'Blender Engine Required: Local Blender Bridge is not running or paired. Start local_blender_bridge.py and pair in Stage 6, or explicitly select Secondary WebGL Preview.'
          );
        }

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
        const published = await renderProjectViaServerLocalBridge(projectId, {
          allowInstrumental,
          resume: Boolean(options?.resume),
        });
        if (published.shotPlan) {
          published.sceneCache = diffSceneCache(published, []).records.map((r) => ({
            ...r,
            status: 'clean',
            renderedFramesCount: r.expectedFramesCount,
          }));
          published.render.dirtyScenes = [];
          await saveProject(published);
        }
        return;
      }

      // Explicit Secondary WebGL Preview Mode
      await prepareFrameCache(project, resolution, paths);

      await updateRenderStatus(projectId, {
        state: 'audio',
        stageLabel: 'Synthesizing music, SFX & mastering audio (-14 LUFS)...',
        progress: 3,
        renderedFrames: 0,
        totalFrames,
        etaSeconds: null,
        resolution,
        renderEngineLabel: 'Secondary WebGL Preview (Three.js)',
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
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cancelled = rawMessage === 'Cancelled by user';
      const message = cancelled ? rawMessage : formatRenderError(err);
      if (!cancelled) {
        console.error(`[renderer:render-job] ${projectId}:`, err instanceof Error ? err.stack || err.message : String(err));
      }
      const paths = projectPaths(projectId);
      const existingFrames = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
      const validCount = existingFrames.filter((f) => /^f\d{4}\.jpg$/.test(f)).length;
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled ? 'Render cancelled.' : 'Render failed.',
        etaSeconds: null,
        canResume: validCount > 0,
        completedFramesCount: validCount,
        error: cancelled ? undefined : message,
      }).catch(() => undefined);
    } finally {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  });
}

export async function regenerateDirtyScenes(
  projectId: string,
  explicitSceneIndices?: number[]
): Promise<Project> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render job is already running for this project.');
  }
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Project has no Shot Plan to selectively regenerate.');
  }

  const cacheDiff = diffSceneCache(project, project.sceneCache || []);
  const targetIndices = Array.from(
    new Set(
      explicitSceneIndices && explicitSceneIndices.length > 0
        ? explicitSceneIndices.filter((i) => i >= 0 && i < project.shotPlan!.shots.length)
        : cacheDiff.dirtySceneIndices
    )
  ).sort((a, b) => a - b);

  if (targetIndices.length === 0) {
    return project;
  }

  const bridgeReady = await canDispatchToServerLocalBridge();
  if (!bridgeReady) {
    throw new Error(
      'Blender Engine Required: Local Blender Bridge must be connected and paired to selectively re-render edited scenes.'
    );
  }

  activeJobs.add(projectId);
  activeCancellations.delete(projectId);
  activeDeletions.delete(projectId);

  try {
    const paths = await ensureProjectDirs(projectId);
    const fps = project.shotPlan.fps || 30;
    const totalFrames = project.shotPlan.totalFrames;
    const localCfg = await getLocalBlenderSettings();

    // Render each dirty scene range preserving clean cached frames
    for (const sceneIdx of targetIndices) {
      const shot = project.shotPlan.shots[sceneIdx];
      if (!shot) continue;
      await renderProjectViaServerLocalBridge(projectId, {
        allowInstrumental: true,
        frameStart: shot.startFrame,
        frameEnd: shot.endFrame,
        preserveExisting: true,
        skipMux: true,
      });
    }

    // Build changed-scene contact sheet from subset frames
    const changedFramesDir = path.join(paths.dir, '.changed_frames_tmp');
    await fs.rm(changedFramesDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(changedFramesDir, { recursive: true });
    let changedSeq = 0;
    for (const sceneIdx of targetIndices) {
      const shot = project.shotPlan.shots[sceneIdx];
      if (!shot) continue;
      for (let f = shot.startFrame; f <= shot.endFrame; f++) {
        const src = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
        const dst = path.join(changedFramesDir, `f${String(changedSeq).padStart(4, '0')}.jpg`);
        await fs.copyFile(src, dst).catch(() => undefined);
        changedSeq++;
      }
    }
    if (changedSeq > 0) {
      await buildContactSheetFromFrames(changedFramesDir, changedSeq, fps, paths.changedContactSheet);
    }
    await fs.rm(changedFramesDir, { recursive: true, force: true }).catch(() => undefined);

    // Build full contact sheet and mux final MP4 from full updated framesDir
    await buildContactSheetFromFrames(paths.framesDir, totalFrames, fps, paths.contactSheet);
    const ffmpegBin = await getFfmpegExecutable();
    const hasAudio = await fs.access(paths.masterWav).then(() => true, () => false);
    const ffmpegArgs = [
      '-y',
      '-v',
      'error',
      '-framerate',
      String(fps),
      '-i',
      path.join(paths.framesDir, 'f%04d.jpg'),
      ...(hasAudio ? ['-i', paths.masterWav] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']),
      '-frames:v',
      String(totalFrames),
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '16',
      '-threads',
      '0',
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
    ];
    await execFileAsync(ffmpegBin, ffmpegArgs);
    const verifiedMp4 = await verifyFinalMp4File(paths.finalMp4);

    const updated = await getProject(projectId);
    if (!updated) throw new Error('Project not found after selective re-render.');
    updated.sceneCache = cacheDiff.records.map((r) => ({
      ...r,
      status: targetIndices.includes(r.shotIndex) ? 'clean' : r.status,
      renderedFramesCount: r.expectedFramesCount,
    }));
    updated.render = {
      ...updated.render,
      state: 'completed',
      stageLabel: `Selectively re-rendered scene(s) ${targetIndices.map((i) => i + 1).join(', ')} in Blender (${localCfg.engine}).`,
      progress: 100,
      renderedFrames: totalFrames,
      totalFrames,
      etaSeconds: 0,
      dirtyScenes: [],
      hasChangedContactSheet: changedSeq > 0,
      hasContactSheet: true,
      hasVideo: true,
      videoSizeBytes: verifiedMp4.sizeBytes,
      canResume: false,
      error: undefined,
      updatedAt: new Date().toISOString(),
    };
    await saveProject(updated);
    return updated;
  } finally {
    activeJobs.delete(projectId);
    activeCancellations.delete(projectId);
  }
}

export async function remuxExistingFramesWithMasterAudio(projectId: string): Promise<{
  project: Project;
  videoSizeBytes: number;
}> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.shotPlan?.shots?.length) throw new Error('Project has no Shot Plan');
  const paths = await ensureProjectDirs(projectId);
  const fps = project.shotPlan.fps || 30;
  const totalFrames = project.shotPlan.totalFrames;

  await buildContactSheetFromFrames(paths.framesDir, totalFrames, fps, paths.contactSheet).catch(() => undefined);

  const ffmpegBin = await getFfmpegExecutable();
  const hasAudio = await fs.access(paths.masterWav).then(() => true, () => false);
  const ffmpegArgs = [
    '-y',
    '-v',
    'error',
    '-framerate',
    String(fps),
    '-i',
    path.join(paths.framesDir, 'f%04d.jpg'),
    ...(hasAudio ? ['-i', paths.masterWav] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']),
    '-frames:v',
    String(totalFrames),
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
  ];
  await execFileAsync(ffmpegBin, ffmpegArgs);
  const verifiedMp4 = await verifyFinalMp4File(paths.finalMp4);

  const updated = (await getProject(projectId)) || project;
  updated.render = {
    ...updated.render,
    state: 'completed',
    progress: 100,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 0,
    hasContactSheet: true,
    hasVideo: true,
    videoSizeBytes: verifiedMp4.sizeBytes,
    error: undefined,
    updatedAt: new Date().toISOString(),
  };
  await saveProject(updated);
  return { project: updated, videoSizeBytes: verifiedMp4.sizeBytes };
}

/**
 * Re-renders ONLY the specified scene indices (via Local Blender Bridge if connected, or WebGL frame cache otherwise),
 * preserving all approved/locked scenes' rendered frames on disk, then reconstructs final.mp4 in exact story order.
 */
export async function renderSpecificScenesSelectiveAndMux(
  projectId: string,
  targetSceneIndices: number[],
  options?: {
    resolution?: '1080x1920' | '540x960';
    port?: number;
    internalBypassJobLock?: boolean;
  }
): Promise<Project> {
  if (!options?.internalBypassJobLock && activeJobs.has(projectId)) {
    throw new Error('A render job is already running for this project.');
  }
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Project has no Shot Plan to selectively render.');
  }

  const uniqueIndices = Array.from(
    new Set(targetSceneIndices.filter((i) => i >= 0 && i < project.shotPlan!.shots.length))
  ).sort((a, b) => a - b);

  if (uniqueIndices.length === 0) {
    return (await remuxExistingFramesWithMasterAudio(projectId)).project;
  }

  if (!options?.internalBypassJobLock) {
    activeJobs.add(projectId);
    activeCancellations.delete(projectId);
    activeDeletions.delete(projectId);
  }

  try {
    const paths = await ensureProjectDirs(projectId);
    const fps = project.shotPlan.fps || 30;
    const totalFrames = project.shotPlan.totalFrames;
    const resolution: '1080x1920' | '540x960' =
      options?.resolution ||
      (project.render.resolution === '540x960' ? '540x960' : '1080x1920');
    const port = options?.port || Number(process.env.PORT || 3000);
    const bridgeReady = await canDispatchToServerLocalBridge().catch(() => false);

    if (bridgeReady) {
      for (const sceneIdx of uniqueIndices) {
        const shot = project.shotPlan.shots[sceneIdx];
        if (!shot) continue;
        const endInclusive = Math.max(shot.startFrame, Math.min(totalFrames - 1, shot.endFrame - 1));
        await renderProjectViaServerLocalBridge(projectId, {
          allowInstrumental: true,
          frameStart: shot.startFrame,
          frameEnd: endInclusive,
          preserveExisting: true,
          skipMux: true,
        });
      }
    } else {
      // Secondary WebGL selective render: unlink ONLY target scenes' frame JPEGs so approved scenes' cached frames remain untouched!
      await fs.mkdir(paths.framesDir, { recursive: true });
      for (const sceneIdx of uniqueIndices) {
        const shot = project.shotPlan.shots[sceneIdx];
        if (!shot) continue;
        const endInclusive = Math.max(shot.startFrame, Math.min(totalFrames - 1, shot.endFrame - 1));
        for (let f = shot.startFrame; f <= endInclusive; f++) {
          await fs
            .unlink(path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`))
            .catch(() => undefined);
        }
      }
      await renderAllProjectFrames({
        projectId,
        project,
        paths,
        resolution,
        port,
        collectMidpointStats: false,
        progressBase: 20,
        progressSpan: 65,
      });
      await atomicWriteFile(
        path.join(paths.framesDir, '.render_meta.json'),
        JSON.stringify(computeRenderSignature(project.shotPlan, project.timing, resolution))
      ).catch(() => undefined);
    }

    // Build changed-scene contact sheet from subset frames
    const changedFramesDir = path.join(paths.dir, '.changed_frames_tmp');
    await fs.rm(changedFramesDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(changedFramesDir, { recursive: true });
    let changedSeq = 0;
    for (const sceneIdx of uniqueIndices) {
      const shot = project.shotPlan.shots[sceneIdx];
      if (!shot) continue;
      const endInclusive = Math.max(shot.startFrame, Math.min(totalFrames - 1, shot.endFrame - 1));
      for (let f = shot.startFrame; f <= endInclusive; f++) {
        const src = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
        const dst = path.join(changedFramesDir, `f${String(changedSeq).padStart(4, '0')}.jpg`);
        await fs.copyFile(src, dst).catch(() => undefined);
        changedSeq++;
      }
    }
    if (changedSeq > 0) {
      await buildContactSheetFromFrames(changedFramesDir, changedSeq, fps, paths.changedContactSheet).catch(() => undefined);
    }
    await fs.rm(changedFramesDir, { recursive: true, force: true }).catch(() => undefined);

    const remuxed = await remuxExistingFramesWithMasterAudio(projectId);
    const updated = remuxed.project;
    const cacheDiff = diffSceneCache(updated, updated.sceneCache || []);
    updated.sceneCache = cacheDiff.records.map((r) => ({
      ...r,
      status: uniqueIndices.includes(r.shotIndex) ? 'clean' : r.status,
      renderedFramesCount: r.expectedFramesCount,
    }));
    updated.render = {
      ...updated.render,
      stageLabel: `Reconstructed MP4 preserving ${Math.max(0, updated.shotPlan!.shots.length - uniqueIndices.length)} approved scene(s); regenerated Scene(s) ${uniqueIndices.map((i) => i + 1).join(', ')}.`,
      dirtyScenes: [],
      hasChangedContactSheet: changedSeq > 0,
      hasContactSheet: true,
      hasVideo: true,
      videoSizeBytes: remuxed.videoSizeBytes,
      updatedAt: new Date().toISOString(),
    };
    await saveProject(updated);
    return updated;
  } finally {
    if (!options?.internalBypassJobLock) {
      activeJobs.delete(projectId);
      activeCancellations.delete(projectId);
    }
  }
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
  renderTarget?: AutoProduceRenderTarget;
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
        const safeVoiceName = String(elRes?.voiceName || opts.elevenlabsVoiceId || 'narrator');
        project.audio.voiceName = safeVoiceName;
        project.audio.voiceFileName = `elevenlabs-${safeVoiceName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp3`;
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

      await updateRenderStatus(projectId, { totalFrames: shotPlan.totalFrames });

      await requireActiveProject();

      // Step 2b: Preview QA Loop (fast 270x480 preview check + auto-repair BEFORE slow full render)
      await updateRenderStatus(projectId, {
        state: 'qa',
        stageLabel: 'Running Preview QA Loop (sampling preview frames & checking shots)...',
        progress: 6,
      });
      try {
        const qaRes = await runPreviewQaLoop(projectId, {
          port,
          persistToProject: true,
          onProgress: ({ iteration, score }) => {
            void updateRenderStatus(projectId, {
              state: 'qa',
              stageLabel: `Preview QA pass ${iteration + 1} (score ${score}/100)...`,
              progress: Math.min(9, 6 + iteration),
            });
          },
        });
        shotPlan = qaRes.shotPlan;
        const shotNums = Array.from(
          new Set(qaRes.previewQa.openIssues.filter((x) => x.severity === 'error').map((x) => `Shot #${x.shotIndex + 1}`))
        );
        await updateRenderStatus(projectId, {
          qaSummary:
            qaRes.previewQa.errorCount > 0
              ? `Preview QA ${qaRes.previewQa.finalScore}/100 (${qaRes.previewQa.errorCount} error(s) remain on ${shotNums.join(', ')}) — use "Tell me what is wrong" in Preview QA panel.`
              : `Preview QA ${qaRes.previewQa.finalScore}/100 (${qaRes.previewQa.fixedIssues.length} fixed, 0 errors remaining)`,
        });
      } catch (qaErr) {
        console.warn(
          `[renderer:preview-qa] Non-blocking Preview QA failure on ${projectId}:`,
          qaErr instanceof Error ? qaErr.message : String(qaErr)
        );
      }

      project = await requireActiveProject();
      // Re-mix SFX stem cleanly after both Shot Planning and Preview QA repairs finalize shot cues
      const remixed = await buildProjectAudio(project, { skipVoiceAlignment: true });
      project = await requireActiveProject();
      project.audio.mixReport = remixed.mixReport;
      await saveProject(project);

      // Step 3: Dispatch to Primary Blender Bridge when available/requested, or Built-in WebGL MP4 Engine in Auto mode
      const serverBridgeReady = await canDispatchToServerLocalBridge();
      const effectiveTarget = resolveAutoProduceRenderTarget(opts.renderTarget, serverBridgeReady);

      if (opts.deferRenderToClientBridge && effectiveTarget === 'blender') {
        await updateRenderStatus(projectId, {
          state: 'idle',
          stageLabel: 'Scene, 2D sprites & audio prepared — ready for Local Blender Bridge.',
          progress: 8,
          renderedFrames: 0,
          totalFrames: shotPlan.totalFrames,
          etaSeconds: null,
        });
        return;
      }

      if (effectiveTarget === 'webgl_preview') {
        await updateRenderStatus(projectId, {
          resolution: opts.resolution,
          renderEngineLabel: 'Built-in WebGL Toon Engine (Three.js)',
        });
        await renderFramesAndMux(projectId, opts.resolution, port);
        return;
      }

      if (!serverBridgeReady) {
        throw new Error(
          'Blender Engine Required: Script, voiceover, 3D scene & 2D sprites are prepared, but Local Blender Bridge is not running or paired. Start local_blender_bridge.py and pair in Stage 6 to render in Blender, or switch to Built-in WebGL Preview.'
        );
      }

      const published = await renderProjectViaServerLocalBridge(projectId);
      if (published.shotPlan) {
        published.sceneCache = diffSceneCache(published, []).records.map((r) => ({
          ...r,
          status: 'clean',
          renderedFramesCount: r.expectedFramesCount,
        }));
        published.render.dirtyScenes = [];
        await saveProject(published);
      }
      return;
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cancelled = rawMessage === 'Cancelled by user';
      const bridgePause = rawMessage.includes('Blender Engine Required');
      const message = cancelled ? rawMessage : formatRenderError(err);
      if (!cancelled) {
        if (bridgePause) {
          console.warn(`[renderer:auto-produce] ${projectId}: ${message}`);
        } else {
          console.error(`[renderer:auto-produce] ${projectId}:`, err instanceof Error ? err.stack || err.message : String(err));
        }
      }
      await updateRenderStatus(projectId, {
        state: cancelled ? 'cancelled' : 'failed',
        stageLabel: cancelled
          ? 'Auto-production cancelled.'
          : bridgePause
          ? 'Auto-production paused / Blender required.'
          : 'Auto-production failed.',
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
  port: number,
  options?: { skipAutonomousQc?: boolean }
): Promise<void> {
  const reviewed = await runProjectFrameReview(projectId);
  const remainingErrors = reviewed.report.issues.filter((i) => i.severity === 'error');
  if (remainingErrors.length > 0) {
    throw new Error(
      `Cannot start render: ${remainingErrors.length} unresolved frame review error(s) remain after auto-repair (${remainingErrors
        .map((i) => `shot ${i.shotIndex}:${i.code}`)
        .join(', ')}).`
    );
  }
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
    '-threads',
    '0',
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

  if (!options?.skipAutonomousQc) {
    try {
      const { scheduleAutonomousQcOnRenderComplete } = await import('./autonomousQcLoop');
      scheduleAutonomousQcOnRenderComplete(projectId, { port });
    } catch (qcErr) {
      console.warn('[renderer] Auto-QC trigger failed:', qcErr);
    }
  }
}

export function isExportAllowedByQc(project: Project): boolean {
  const autoQc = project.autonomousQc;
  const override = project.qcOverrides;
  if (override && (override.issueIds.length === 0 || override.issueIds.includes('*'))) {
    return true;
  }

  if (autoQc) {
    if (autoQc.approvedForExport) return true;
    // Allow export if technical MP4 passed and every scene is either APPROVED & LOCKED or MANUALLY APPROVED
    const locks = project.sceneLocks || [];
    if (
      locks.length > 0 &&
      autoQc.technicalSummary?.passed !== false &&
      locks.every((l) => l.status === 'APPROVED & LOCKED' || l.status === 'MANUALLY APPROVED')
    ) {
      return true;
    }
    return false;
  }

  const report = project.qcReport;
  if (!report) return true; // Legacy renders without an attached QC report stay exportable
  if (report.passed) return true;
  if (!override) return false;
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

