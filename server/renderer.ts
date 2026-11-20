import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright-core';
import { buildSubtitleChunks } from '../src/shared/timing';
import type { EnvironmentBiome, Project, RenderJobStatus, ShotPlan, TimingSummary } from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { generateCharacterModelAssets } from './characterModels';
import { generateElevenLabsNarration } from './elevenlabs';
import { generateShotPlan, generateTtsNarration } from './gemini';
import {
  autoRepairPlanIssues,
  formatRenderedPixelQaSummary,
  reviewShotPlanFrames,
  type FrameReviewReport,
  type PixelLumaStats,
} from '../src/engine/frameReview';
import { ensureProjectDirs, findRawVoiceFile, getProject, projectPaths, saveProject } from './storage';

const execFileAsync = promisify(execFile);

const CHROMIUM_EXECUTABLE_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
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
    'Headless Chromium executable not found. Run "npx playwright install chromium" or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.'
  );
}

export interface RenderCacheMeta {
  version: number;
  resolution: string;
  totalFrames: number;
  shotHashes: string[];
  shotRanges: [number, number][];
}

export const RENDER_CACHE_VERSION = 3;

let tmpWriteSeq = 0;

export async function atomicWriteFile(targetPath: string, data: Buffer | string): Promise<void> {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${++tmpWriteSeq}`;
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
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
  const chunks = buildSubtitleChunks(timing, shotPlan.shots, fps);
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

export function isJobRunning(projectId: string): boolean {
  return activeJobs.has(projectId);
}

export function cancelRenderJob(projectId: string): void {
  if (activeJobs.has(projectId)) {
    activeCancellations.add(projectId);
  }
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

async function updateRenderStatus(projectId: string, patch: Partial<RenderJobStatus>): Promise<Project | null> {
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

async function renderContactSheetOnPage(
  page: import('playwright-core').Page,
  project: Project,
  stillsDir: string,
  outSheetPath: string
): Promise<PixelLumaStats[]> {
  const shots = project.shotPlan?.shots || [];
  if (!shots.length) return [];

  const oldStills = await fs.readdir(stillsDir).catch(() => [] as string[]);
  await Promise.all(oldStills.map((f) => fs.unlink(path.join(stillsDir, f)).catch(() => undefined)));

  const stillFiles: string[] = [];
  const pixelStats: PixelLumaStats[] = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const mid = Math.min(Math.max(0, Math.round((s.startFrame + s.endFrame) / 2)), (project.shotPlan?.totalFrames || 1) - 1);
    const { dataUrl, stats } = await page.evaluate((f: number) => {
      const url = window.renderFrame!(f);
      const st = window.sampleFrameStats ? window.sampleFrameStats() : null;
      return { dataUrl: url, stats: st };
    }, mid);
    if (stats) pixelStats.push(stats);
    const b64 = dataUrl.split(',')[1];
    const file = path.join(stillsDir, `still_${String(i).padStart(3, '0')}.jpg`);
    await atomicWriteFile(file, Buffer.from(b64, 'base64'));
    stillFiles.push(file);
  }

  const cols = Math.min(4, Math.max(1, stillFiles.length));
  const rows = Math.ceil(stillFiles.length / cols);
  await execFileAsync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    path.join(stillsDir, 'still_%03d.jpg'),
    '-vf',
    `scale=270:480,tile=${cols}x${rows}:padding=8:color=#0B0D12`,
    '-q:v',
    '3',
    outSheetPath,
  ]);
  return pixelStats;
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

export async function generateContactSheet(projectId: string, port = 3000): Promise<Project> {
  const reviewed = await runProjectFrameReview(projectId);
  const project = reviewed.project;
  if (!project.shotPlan?.shots?.length) {
    throw new Error('Generate or load a Shot Plan first before creating a contact sheet.');
  }
  const paths = await ensureProjectDirs(projectId);
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    const url = `http://127.0.0.1:${port}/render.html?projectId=${encodeURIComponent(projectId)}&w=540&h=960`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.ready === true || !!window.renderError, { timeout: 60000 });
    const renderErr = await page.evaluate(() => window.renderError);
    if (renderErr) throw new Error(`WebGL engine failed to initialize: ${renderErr}`);

    const pixelStats = await renderContactSheetOnPage(page, project, paths.stillsDir, paths.contactSheet);
    const qaSummary = formatRenderedPixelQaSummary(reviewed.report, pixelStats);
    const updated = await updateRenderStatus(projectId, { hasContactSheet: true, qaSummary });
    return updated || project;
  } finally {
    await browser.close();
  }
}

export async function startRenderJob(
  projectId: string,
  resolution: '1080x1920' | '540x960',
  allowInstrumental: boolean,
  port = 3000
): Promise<void> {
  if (activeJobs.has(projectId)) {
    throw new Error('A render job is already running for this project.');
  }

  activeJobs.add(projectId);
  activeCancellations.delete(projectId);

  try {
    let project = await getProject(projectId);
    if (!project) throw new Error('Project not found');
    if (!project.shotPlan?.shots?.length) {
      throw new Error('Cannot render without a Shot Plan. Generate shots in Stage 4 first.');
    }

    const totalFrames = project.shotPlan.totalFrames;
    const paths = await ensureProjectDirs(projectId);

    // Per-shot incremental frame cache invalidation: only delete frames for edited/regenerated scenes or resolution changes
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
      const existing = await fs.readdir(paths.framesDir);
      await Promise.all(existing.map((f) => fs.unlink(path.join(paths.framesDir, f)).catch(() => undefined)));
    } else if (staleFrames.length > 0) {
      await Promise.all(
        staleFrames.map((f) => fs.unlink(path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`)).catch(() => undefined))
      );
    }
    await atomicWriteFile(metaPath, JSON.stringify(nextMeta));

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

    project = (await getProject(projectId))!;
    project.audio = {
      ...project.audio,
      hasVoiceAudio: audioRes.hasVoice,
      hasMixedAudio: true,
      voiceDurationSec: Number(audioRes.durationSec.toFixed(2)),
      mixReport: audioRes.mixReport,
    };
    await saveProject(project);

    if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

    await renderFramesAndMux(projectId, resolution, port);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const cancelled = message === 'Cancelled by user';
    await updateRenderStatus(projectId, {
      state: cancelled ? 'cancelled' : 'failed',
      stageLabel: cancelled ? 'Render cancelled.' : 'Render failed.',
      etaSeconds: null,
      error: cancelled ? undefined : message,
    });
  } finally {
    activeJobs.delete(projectId);
    activeCancellations.delete(projectId);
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

  try {
    let project = await getProject(projectId);
    if (!project) throw new Error('Project not found');
    const cleanScript = opts.script.trim();
    if (!cleanScript) {
      throw new Error('Script cannot be empty.');
    }

    const paths = await ensureProjectDirs(projectId);
    const existingFrames = await fs.readdir(paths.framesDir);
    await Promise.all(existingFrames.map((f) => fs.unlink(path.join(paths.framesDir, f))));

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
      await fs.writeFile(path.join(paths.audioDir, `voice_raw${elRes.ext}`), elRes.buffer);
      project = (await getProject(projectId))!;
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
      await fs.writeFile(path.join(paths.audioDir, 'voice_raw.wav'), wavBuf);
      project = (await getProject(projectId))!;
      project.audio.mode = 'tts';
      project.audio.voiceFileName = 'gemini-tts-narration.wav';
      project.audio.hasVoiceAudio = true;
    }
    await saveProject(project);

    if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

    await updateRenderStatus(projectId, {
      state: 'audio',
      stageLabel: 'Aligning phrases & mastering voice + score + SFX (-14 LUFS)...',
      progress: 4,
    });

    const audioRes = await buildProjectAudio(project);
    project = (await getProject(projectId))!;
    project.timing = audioRes.timing;
    project.audio.hasVoiceAudio = audioRes.hasVoice;
    project.audio.hasMixedAudio = true;
    project.audio.voiceDurationSec = Number(audioRes.durationSec.toFixed(2));
    project.audio.mixReport = audioRes.mixReport;
    await saveProject(project);

    if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

    // Step 2: Gemini 3D Shot Plan aligned to exact speech timing
    await updateRenderStatus(projectId, {
      state: 'planning',
      stageLabel: 'Directing 3D shots, characters & camera choreography with Gemini...',
      progress: 6,
    });

    const shotPlan = await generateShotPlan({
      title: project.title,
      script: cleanScript,
      characters: [],
      timing: project.timing,
      biome: opts.biome,
      targetDurationSec: audioRes.durationSec,
      musicMood: opts.musicMood,
      visualPlanSummary: project.visualPlanSummary,
      preserveCharacters: false,
    });

    await updateRenderStatus(projectId, {
      state: 'planning',
      stageLabel: `Generating ${shotPlan.characters.length} reusable character model${shotPlan.characters.length === 1 ? '' : 's'}...`,
      progress: 7,
    });
    const characterModels = await generateCharacterModelAssets(shotPlan, projectId);

    project = (await getProject(projectId))!;
    project.shotPlan = characterModels.plan;
    project.targetDurationSec = Number(audioRes.durationSec.toFixed(1));
    project.render.totalFrames = characterModels.plan.totalFrames;
    project.render.hasContactSheet = false;
    project.stage = 6;
    await saveProject(project);

    // Re-mix SFX stem cleanly now that shotPlan.shots has exact Gemini SFX cues
    const remixed = await buildProjectAudio(project);
    project = (await getProject(projectId))!;
    project.audio.mixReport = remixed.mixReport;
    await saveProject(project);
    await updateRenderStatus(projectId, { totalFrames: shotPlan.totalFrames });

    if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

    // Step 3: Render WebGL frames & encode final MP4
    await renderFramesAndMux(projectId, opts.resolution, port);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const cancelled = message === 'Cancelled by user';
    await updateRenderStatus(projectId, {
      state: cancelled ? 'cancelled' : 'failed',
      stageLabel: cancelled ? 'Auto-production cancelled.' : 'Auto-production failed.',
      etaSeconds: null,
      error: cancelled ? undefined : message,
    });
  } finally {
    activeJobs.delete(projectId);
    activeCancellations.delete(projectId);
  }
}

async function renderFramesAndMux(
  projectId: string,
  resolution: '1080x1920' | '540x960',
  port: number
): Promise<void> {
  const [width, height] = resolution === '1080x1920' ? [1080, 1920] : [540, 960];
  const reviewed = await runProjectFrameReview(projectId);
  const project = reviewed.project;
  if (!project || !project.shotPlan?.shots?.length) {
    throw new Error('Cannot render without a Shot Plan.');
  }
  const totalFrames = project.shotPlan.totalFrames;
  const paths = await ensureProjectDirs(projectId);

  // Stage 2: Launch headless Chromium + balanced SwiftShader WebGL pages (2 workers optimal on 4 vCPUs; 3 on 6+ vCPUs)
  const shots = project.shotPlan.shots;
  const cpuCount = os.cpus().length || 2;
  const workerCount = totalFrames >= 60 && cpuCount >= 6 ? 3 : totalFrames >= 16 ? 2 : 1;
  await updateRenderStatus(projectId, {
    state: 'stills',
    stageLabel: `Launching ${workerCount}x WebGL render worker${workerCount > 1 ? 's' : ''} (${width}×${height}) & shot look-check...`,
    progress: 8,
    totalFrames,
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
  try {
    const launchedPages = await Promise.all(Array.from({ length: workerCount }, () => openWorkerPage()));
    workers.push(...launchedPages);

    const renderFrameToBuffer = async (workerIdx: number, f: number, forceRender = false): Promise<Buffer | null> => {
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      if (!forceRender) {
        try {
          const st = await fs.stat(framePath);
          if (st.size > 2000) return null;
        } catch {
          // file missing, render below
        }
      }
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const page = workers[workerIdx];
          const dataUrl = await page.evaluate((idx: number) => window.renderFrame!(idx), f);
          if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
            throw new Error(`Invalid JPEG frame payload at frame ${f}`);
          }
          const b64 = dataUrl.slice('data:image/jpeg;base64,'.length);
          const buf = Buffer.from(b64, 'base64');
          if (buf.length <= 2000) {
            throw new Error(`Rendered frame ${f} was blank or truncated (${buf.length} bytes)`);
          }
          return buf;
        } catch (err) {
          lastErr = err;
          // Recover crashed or WebGL-context-lost worker page before retrying
          const dead = workers[workerIdx];
          await dead.close().catch(() => undefined);
          workers[workerIdx] = await openWorkerPage();
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    const renderFrameToDisk = async (workerIdx: number, f: number, forceRender = false): Promise<boolean> => {
      const buf = await renderFrameToBuffer(workerIdx, f, forceRender);
      if (!buf) return false;
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      await atomicWriteFile(framePath, buf);
      return true;
    };

    // Pass A: Render deduplicated shot midpoint frames first, saving atomically into framesDir & stillsDir
    const oldStills = await fs.readdir(paths.stillsDir).catch(() => [] as string[]);
    await Promise.all(oldStills.map((f) => fs.unlink(path.join(paths.stillsDir, f)).catch(() => undefined)));
    const midpointGroups = dedupeMidpointFrames(shots, totalFrames);
    let nextMid = 0;
    await Promise.all(
      workers.map(async (_page, workerIdx) => {
        let pendingWrite: Promise<void> = Promise.resolve();
        try {
          while (nextMid < midpointGroups.length) {
            if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');
            const group = midpointGroups[nextMid++];
            const srcFrame = path.join(paths.framesDir, `f${String(group.frame).padStart(4, '0')}.jpg`);
            let buf = await renderFrameToBuffer(workerIdx, group.frame);
            if (!buf) {
              try {
                const cached = await fs.readFile(srcFrame);
                if (cached.length > 2000) {
                  buf = cached;
                } else {
                  buf = await renderFrameToBuffer(workerIdx, group.frame, true);
                }
              } catch {
                buf = await renderFrameToBuffer(workerIdx, group.frame, true);
              }
            }
            await pendingWrite;
            if (buf) {
              newlyRenderedFrames++;
              const frameBuf = buf;
              pendingWrite = Promise.all([
                atomicWriteFile(srcFrame, frameBuf),
                ...group.stillIndices.map((idx) =>
                  atomicWriteFile(path.join(paths.stillsDir, `still_${String(idx).padStart(3, '0')}.jpg`), frameBuf)
                ),
              ]).then(() => undefined);
            } else {
              pendingWrite = Promise.resolve();
            }
          }
        } finally {
          await pendingWrite;
        }
      })
    );

    if (shots.length > 0) {
      const cols = Math.min(4, Math.max(1, shots.length));
      const rows = Math.ceil(shots.length / cols);
      await execFileAsync('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-i',
        path.join(paths.stillsDir, 'still_%03d.jpg'),
        '-vf',
        `scale=270:480,tile=${cols}x${rows}:padding=8:color=#0B0D12`,
        '-q:v',
        '3',
        paths.contactSheet,
      ]);
      await updateRenderStatus(projectId, { hasContactSheet: true });
    }

    // Pass B: Render contiguous frame chunks per worker page to maximize shadow map & billboard cache warmth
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
        try {
          for (let f = startF; f < endF; f++) {
            if (activeCancellations.has(projectId)) {
              throw new Error('Cancelled by user');
            }
            const buf = await renderFrameToBuffer(workerIdx, f);
            await pendingWrite;
            if (buf) {
              const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
              pendingWrite = atomicWriteFile(framePath, buf);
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
              const progress = 10 + Math.round((done / totalFrames) * 80);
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
                .then(() => undefined);
            }
          }
        } finally {
          await pendingWrite;
        }
      })
    );
    await statusChain;

    // Verify all frames exist cleanly on disk before closing Chromium; repair any missing/corrupt frame
    for (let f = 0; f < totalFrames; f++) {
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      let ok = false;
      try {
        const st = await fs.stat(framePath);
        ok = st.size > 2000;
      } catch {
        ok = false;
      }
      if (!ok) {
        const didRender = await renderFrameToDisk(0, f, true);
        if (didRender) newlyRenderedFrames++;
      }
      const verified = await fs.stat(framePath).catch(() => null);
      if (!verified || verified.size <= 2000) {
        throw new Error(`Missing or corrupt rendered frame f${String(f).padStart(4, '0')}.jpg before MP4 muxing`);
      }
    }
  } finally {
    await Promise.allSettled(workers.map((p) => p.close()));
    await browser.close();
  }

  if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');

  // Stage 4: FFmpeg H.264 + AAC muxing
  await updateRenderStatus(projectId, {
    state: 'muxing',
    stageLabel: 'Encoding H.264 MP4 & muxing mastered AAC audio...',
    progress: 93,
    etaSeconds: 4,
  });

  const fps = project.shotPlan?.fps || 30;
  await execFileAsync('ffmpeg', [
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
    const { stderr } = await execFileAsync('ffmpeg', [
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

  const stat = await fs.stat(paths.finalMp4);
  await updateRenderStatus(projectId, {
    state: 'completed',
    stageLabel: 'MP4 export complete and ready to download.',
    progress: 100,
    renderedFrames: totalFrames,
    totalFrames,
    etaSeconds: 0,
    hasContactSheet: true,
    hasVideo: true,
    videoSizeBytes: stat.size,
    qaSummary,
    error: undefined,
  });
}
