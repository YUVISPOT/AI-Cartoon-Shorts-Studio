import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser } from 'playwright-core';
import type { EnvironmentBiome, Project, RenderJobStatus, ShotPlan } from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { generateElevenLabsNarration } from './elevenlabs';
import { generateShotPlan, generateTtsNarration } from './gemini';
import { ensureProjectDirs, findRawVoiceFile, getProject, projectPaths, saveProject } from './storage';

const execFileAsync = promisify(execFile);

const CHROMIUM_EXECUTABLE_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter(Boolean) as string[];

async function findChromiumExecutable(): Promise<string> {
  for (const cand of CHROMIUM_EXECUTABLE_CANDIDATES) {
    try {
      await fs.access(cand);
      return cand;
    } catch {
      // try next
    }
  }
  throw new Error(
    'Headless Chromium executable not found. Expected Playwright chromium_headless_shell for WebGL frame rendering.'
  );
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
): Promise<void> {
  const shots = project.shotPlan?.shots || [];
  if (!shots.length) return;

  const oldStills = await fs.readdir(stillsDir).catch(() => [] as string[]);
  await Promise.all(oldStills.map((f) => fs.unlink(path.join(stillsDir, f)).catch(() => undefined)));

  const stillFiles: string[] = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const mid = Math.min(Math.max(0, Math.round((s.startFrame + s.endFrame) / 2)), (project.shotPlan?.totalFrames || 1) - 1);
    const dataUrl = await page.evaluate((f: number) => window.renderFrame!(f), mid);
    const b64 = dataUrl.split(',')[1];
    const file = path.join(stillsDir, `still_${String(i).padStart(3, '0')}.jpg`);
    await fs.writeFile(file, Buffer.from(b64, 'base64'));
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
}

export async function generateContactSheet(projectId: string, port = 3000): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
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

    await renderContactSheetOnPage(page, project, paths.stillsDir, paths.contactSheet);
    const updated = await updateRenderStatus(projectId, { hasContactSheet: true });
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

    // Clear stale frames on fresh render; preserve partial frames only when resuming a cancelled run at the same resolution
    if (project.render.resolution !== resolution || project.render.state !== 'cancelled') {
      const existing = await fs.readdir(paths.framesDir);
      await Promise.all(existing.map((f) => fs.unlink(path.join(paths.framesDir, f))));
    }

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
    project.stage = 6;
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

    project = (await getProject(projectId))!;
    project.shotPlan = shotPlan;
    project.targetDurationSec = Number(audioRes.durationSec.toFixed(1));
    project.render.totalFrames = shotPlan.totalFrames;
    project.render.hasContactSheet = false;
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
  const project = await getProject(projectId);
  if (!project || !project.shotPlan?.shots?.length) {
    throw new Error('Cannot render without a Shot Plan.');
  }
  const totalFrames = project.shotPlan.totalFrames;
  const paths = await ensureProjectDirs(projectId);

  // Stage 2: Launch headless Chromium + balanced SwiftShader WebGL pages (2 workers optimal on 4 vCPUs)
  const shots = project.shotPlan.shots;
  const workerCount = totalFrames >= 16 ? 2 : 1;
  await updateRenderStatus(projectId, {
    state: 'stills',
    stageLabel: `Launching ${workerCount}x WebGL render worker${workerCount > 1 ? 's' : ''} (${width}×${height}) & shot look-check...`,
    progress: 8,
    totalFrames,
  });

  const browser = await launchRenderBrowser();
  const pages: import('playwright-core').Page[] = [];
  try {
    const url = `http://127.0.0.1:${port}/render.html?projectId=${encodeURIComponent(projectId)}&w=${width}&h=${height}`;
    const launchedPages = await Promise.all(
      Array.from({ length: workerCount }, async () => {
        const p = await browser.newPage({ viewport: { width, height } });
        await p.goto(url, { waitUntil: 'networkidle' });
        await p.waitForFunction(() => window.ready === true || !!window.renderError, { timeout: 90000 });
        const renderErr = await p.evaluate(() => window.renderError);
        if (renderErr) throw new Error(`WebGL engine failed to initialize: ${renderErr}`);
        return p;
      })
    );
    pages.push(...launchedPages);

    const renderFrameToDisk = async (page: import('playwright-core').Page, f: number): Promise<boolean> => {
      const framePath = path.join(paths.framesDir, `f${String(f).padStart(4, '0')}.jpg`);
      try {
        const st = await fs.stat(framePath);
        if (st.size > 1500) return false;
      } catch {
        // file missing, render below
      }
      const dataUrl = await page.evaluate((idx: number) => window.renderFrame!(idx), f);
      const b64 = dataUrl.split(',')[1];
      await fs.writeFile(framePath, Buffer.from(b64, 'base64'));
      return true;
    };

    // Pass A: Render shot midpoint frames first, save directly into framesDir AND reuse them for contact sheet
    const oldStills = await fs.readdir(paths.stillsDir).catch(() => [] as string[]);
    await Promise.all(oldStills.map((f) => fs.unlink(path.join(paths.stillsDir, f)).catch(() => undefined)));
    const midpoints = shots.map((s, idx) => ({
      idx,
      frame: Math.min(Math.max(0, Math.round((s.startFrame + s.endFrame) / 2)), totalFrames - 1),
    }));
    let nextMid = 0;
    await Promise.all(
      pages.map(async (page) => {
        while (nextMid < midpoints.length) {
          if (activeCancellations.has(projectId)) throw new Error('Cancelled by user');
          const item = midpoints[nextMid++];
          await renderFrameToDisk(page, item.frame);
          const srcFrame = path.join(paths.framesDir, `f${String(item.frame).padStart(4, '0')}.jpg`);
          const dstStill = path.join(paths.stillsDir, `still_${String(item.idx).padStart(3, '0')}.jpg`);
          await fs.copyFile(srcFrame, dstStill);
        }
      })
    );

    if (midpoints.length > 0) {
      const cols = Math.min(4, Math.max(1, midpoints.length));
      const rows = Math.ceil(midpoints.length / cols);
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

    // Pass B: Render all remaining frames across parallel worker pages
    const startTime = Date.now();
    let renderedThisRun = 0;
    let completedCount = 0;
    let nextFrame = 0;
    let statusChain: Promise<void> = Promise.resolve();

    await Promise.all(
      pages.map(async (page) => {
        while (nextFrame < totalFrames) {
          if (activeCancellations.has(projectId)) {
            throw new Error('Cancelled by user');
          }
          const f = nextFrame++;
          const didRender = await renderFrameToDisk(page, f);
          if (didRender) renderedThisRun++;
          completedCount++;
          const done = completedCount;

          if (done % 10 === 0 || done === totalFrames) {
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
      })
    );
    await statusChain;
  } finally {
    await Promise.allSettled(pages.map((p) => p.close()));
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

    let qaSummary = 'Passed QA: 0 black frames, continuous motion verified.';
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
          ? `Passed QA: ${totalFrames} frames @ ${fps} fps, 0 black intervals, 0 frozen intervals.`
          : `QA notice: ${blackMatches} dark interval(s), ${freezeMatches} low-motion interval(s) detected.`;
    } catch {
      qaSummary = `Encoded ${totalFrames} frames @ ${fps} fps (${resolution}).`;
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
