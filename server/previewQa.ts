import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import {
  computeShotSamplePoints,
  PREVIEW_SAMPLE_LABELS,
  runLayerADeterministicChecks,
} from '../src/engine/previewQaLayerA';
import type {
  LayerADeterministicReport,
  PreviewContactSheet,
  PreviewSampleResult,
  SampledFrameInfo,
  SampledShotPreview,
  ShotStartEndPixelDiff,
} from '../src/shared/previewQaTypes';
import type { Project, ShotPlan } from '../src/shared/types';
import { getFfmpegExecutable } from './desktopConfig';
import { atomicWriteFile, findChromiumExecutable } from './renderer';
import { getProject, projectPaths } from './storage';

const execFileAsync = promisify(execFile);

export const PREVIEW_WIDTH = 270;
export const PREVIEW_HEIGHT = 480;
export const SHOTS_PER_CONTACT_SHEET = 6;
export const FRAMES_PER_SHOT = 5;

export interface SampleProjectPreviewOptions {
  port?: number;
  width?: number;
  height?: number;
  workerCount?: number;
  outDir?: string;
  saveToDisk?: boolean;
  includeFrameBuffers?: boolean;
  includeContactSheetBase64?: boolean;
  shotPlanOverride?: ShotPlan;
  quiet?: boolean;
}

export interface PreviewQaRunResult {
  sample: PreviewSampleResult;
  layerA: LayerADeterministicReport;
}

/**
 * Decodes two JPEG buffers to raw RGB24 via ffmpeg and computes normalized pixel diff metrics.
 */
export async function computeJpegPixelDiff(
  jpegA: Buffer,
  jpegB: Buffer,
  frame0 = 0,
  frame4 = 0,
  width = PREVIEW_WIDTH,
  height = PREVIEW_HEIGHT
): Promise<ShotStartEndPixelDiff> {
  if (jpegA.equals(jpegB)) {
    return { frame0, frame4, meanAbsDiff: 0, changedFraction: 0, maxChannelDiff: 0 };
  }
  const ffmpegBin = await getFfmpegExecutable();
  const decodeRawRgb = async (buf: Buffer): Promise<Buffer> => {
    const tmpFile = path.join(
      os.tmpdir(),
      `preview-qa-diff-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`
    );
    await fs.writeFile(tmpFile, buf);
    try {
      const { stdout } = await execFileAsync(
        ffmpegBin,
        [
          '-v',
          'error',
          '-i',
          tmpFile,
          '-vf',
          `scale=${width}:${height}`,
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: width * height * 4 + 65536 }
      );
      return stdout;
    } finally {
      await fs.unlink(tmpFile).catch(() => undefined);
    }
  };

  const [rawA, rawB] = await Promise.all([decodeRawRgb(jpegA), decodeRawRgb(jpegB)]);
  const len = Math.min(rawA.length, rawB.length);
  const pixelCount = Math.max(1, Math.floor(len / 3));
  let sumAbs = 0;
  let changedPixels = 0;
  let maxDiff = 0;

  for (let p = 0; p < pixelCount; p++) {
    const idx = p * 3;
    const dr = Math.abs(rawA[idx] - rawB[idx]);
    const dg = Math.abs(rawA[idx + 1] - rawB[idx + 1]);
    const db = Math.abs(rawA[idx + 2] - rawB[idx + 2]);
    sumAbs += dr + dg + db;
    const m = Math.max(dr, dg, db);
    if (m > maxDiff) maxDiff = m;
    if (m > 14) changedPixels++;
  }

  return {
    frame0,
    frame4,
    meanAbsDiff: Number((sumAbs / (pixelCount * 3 * 255)).toFixed(6)),
    changedFraction: Number((changedPixels / pixelCount).toFixed(6)),
    maxChannelDiff: Number((maxDiff / 255).toFixed(6)),
  };
}

async function computePixelDiffInPage(
  page: Page,
  dataUrlA: string,
  dataUrlB: string,
  frame0: number,
  frame4: number
): Promise<ShotStartEndPixelDiff> {
  if (dataUrlA === dataUrlB) {
    return { frame0, frame4, meanAbsDiff: 0, changedFraction: 0, maxChannelDiff: 0 };
  }
  return page.evaluate(
    async ({ aUrl, bUrl, f0, f4 }) => {
      const [imgA, imgB] = await Promise.all(
        [aUrl, bUrl].map(
          (src) =>
            new Promise<HTMLImageElement>((resolve, reject) => {
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = () => reject(new Error('Failed to decode preview frame image for pixel diff'));
              img.src = src;
            })
        )
      );
      // Downsample to 90x160 for sub-millisecond pixel-diff measurement across frame 0 vs frame 4
      const w = 90;
      const h = 160;

      const cA = document.createElement('canvas');
      cA.width = w;
      cA.height = h;
      const ctxA = cA.getContext('2d', { willReadFrequently: true })!;
      ctxA.drawImage(imgA, 0, 0, w, h);

      const cB = document.createElement('canvas');
      cB.width = w;
      cB.height = h;
      const ctxB = cB.getContext('2d', { willReadFrequently: true })!;
      ctxB.drawImage(imgB, 0, 0, w, h);

      const dA = ctxA.getImageData(0, 0, w, h).data;
      const dB = ctxB.getImageData(0, 0, w, h).data;
      const pixels = Math.max(1, w * h);
      let sumAbs = 0;
      let changed = 0;
      let maxDiff = 0;

      for (let i = 0; i < pixels * 4; i += 4) {
        const dr = Math.abs(dA[i] - dB[i]);
        const dg = Math.abs(dA[i + 1] - dB[i + 1]);
        const db = Math.abs(dA[i + 2] - dB[i + 2]);
        sumAbs += dr + dg + db;
        const m = Math.max(dr, dg, db);
        if (m > maxDiff) maxDiff = m;
        if (m > 14) changed++;
      }

      return {
        frame0: f0,
        frame4: f4,
        meanAbsDiff: Number((sumAbs / (pixels * 3 * 255)).toFixed(6)),
        changedFraction: Number((changed / pixels).toFixed(6)),
        maxChannelDiff: Number((maxDiff / 255).toFixed(6)),
      };
    },
    { aUrl: dataUrlA, bUrl: dataUrlB, f0: frame0, f4: frame4 }
  );
}

interface ContactSheetRowPayload {
  shotNumber: number;
  title: string;
  narration: string;
  frameRangeLabel: string;
  frames: Array<{ dataUrl: string; label: string; frameNumber: number }>;
}

async function renderContactSheetInPage(
  page: Page,
  rows: ContactSheetRowPayload[],
  sheetIndex: number,
  totalSheets: number,
  tileWidth: number,
  tileHeight: number
): Promise<{ width: number; height: number; dataUrl: string }> {
  return page.evaluate(
    async ({ rowsPayload, sIdx, tSheets, tileW, tileH }) => {
      const cols = 5;
      const pad = 12;
      const headerH = 44;
      const labelBandH = 62;
      const rowH = tileH + labelBandH;
      const width = pad + cols * (tileW + pad);
      const height = headerH + rowsPayload.length * (rowH + pad) + pad;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('2D canvas unavailable for contact sheet');

      ctx.fillStyle = '#090b10';
      ctx.fillRect(0, 0, width, height);

      const firstShot = rowsPayload[0]?.shotNumber ?? 1;
      const lastShot = rowsPayload[rowsPayload.length - 1]?.shotNumber ?? firstShot;
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 17px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        `Preview QA Contact Sheet ${sIdx + 1}/${tSheets} · Shots #${firstShot}–#${lastShot} (${tileW}×${tileH})`,
        pad,
        28
      );

      for (let r = 0; r < rowsPayload.length; r++) {
        const row = rowsPayload[r];
        const rowY = headerH + pad + r * (rowH + pad);

        ctx.fillStyle = '#111622';
        ctx.fillRect(pad - 2, rowY - 2, width - pad * 2 + 4, rowH + 2);

        const decoded = await Promise.all(
          row.frames.map(
            (f) =>
              new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error('Failed to decode contact sheet tile'));
                img.src = f.dataUrl;
              })
          )
        );
        for (let c = 0; c < decoded.length; c++) {
          const cellX = pad + c * (tileW + pad);
          ctx.drawImage(decoded[c], cellX, rowY, tileW, tileH);

          // Top-left compact badge with frame index inside tile corner
          ctx.fillStyle = 'rgba(8, 10, 15, 0.72)';
          ctx.fillRect(cellX + 4, rowY + 4, 78, 18);
          ctx.fillStyle = '#f8fafc';
          ctx.font = '600 11px monospace';
          ctx.fillText(`${row.frames[c].label} f${row.frames[c].frameNumber}`, cellX + 8, rowY + 17);
        }

        // Caption/narration strip directly underneath the 5 frames of this shot row
        const textTop = rowY + tileH + 18;
        ctx.fillStyle = '#fbbf24';
        ctx.font = 'bold 14px system-ui, -apple-system, sans-serif';
        const heading = `Shot #${row.shotNumber} · ${row.title} (${row.frameRangeLabel})`;
        ctx.fillText(heading, pad + 6, textTop);

        ctx.fillStyle = '#e2e8f0';
        ctx.font = '13px system-ui, -apple-system, sans-serif';
        const maxTextW = width - pad * 2 - 12;
        const words = (row.narration || '(no narration)').split(/\s+/).filter(Boolean);
        let line = '';
        let lineNum = 0;
        for (const w of words) {
          const test = line ? `${line} ${w}` : w;
          if (ctx.measureText(test).width > maxTextW && line) {
            if (lineNum === 0) {
              ctx.fillText(line, pad + 6, textTop + 19);
              line = w;
              lineNum = 1;
            } else {
              let clipped = line;
              while (ctx.measureText(`${clipped}...`).width > maxTextW && clipped.length > 4) {
                clipped = clipped.slice(0, -1);
              }
              ctx.fillText(`${clipped}...`, pad + 6, textTop + 36);
              line = '';
              lineNum = 2;
              break;
            }
          } else {
            line = test;
          }
        }
        if (line && lineNum < 2) {
          ctx.fillText(line, pad + 6, textTop + (lineNum === 0 ? 19 : 36));
        }
      }

      return {
        width,
        height,
        dataUrl: canvas.toDataURL('image/jpeg', 0.9),
      };
    },
    {
      rowsPayload: rows,
      sIdx: sheetIndex,
      tSheets: totalSheets,
      tileW: tileWidth,
      tileH: tileHeight,
    }
  );
}

async function launchPreviewBrowser(): Promise<Browser> {
  const executablePath = await findChromiumExecutable();
  return chromium.launch({
    headless: true,
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  });
}

async function resolveTargetProject(
  projectOrId: string | Project,
  shotPlanOverride?: ShotPlan
): Promise<Project> {
  const base =
    typeof projectOrId === 'string'
      ? await getProject(projectOrId)
      : projectOrId;
  if (!base) {
    throw new Error(`Project '${String(projectOrId)}' not found`);
  }
  const shotPlan = shotPlanOverride || base.shotPlan;
  if (!shotPlan?.shots?.length) {
    throw new Error(`Project '${base.id}' has no shotPlan to sample.`);
  }
  return {
    ...base,
    shotPlan,
  };
}

/**
 * Step 1: Preview Sampler.
 * Renders 5 frames per shot (start, 25%, 50%, 75%, end) at 270x480 via headless render.html,
 * measures frame 0 vs frame 4 pixel difference, and builds 1 contact sheet per 6 shots.
 */
export async function sampleProjectPreview(
  projectOrId: string | Project,
  options: SampleProjectPreviewOptions = {}
): Promise<PreviewSampleResult> {
  const tStart = Date.now();
  const width = options.width ?? PREVIEW_WIDTH;
  const height = options.height ?? PREVIEW_HEIGHT;
  const project = await resolveTargetProject(projectOrId, options.shotPlanOverride);
  const shots = project.shotPlan!.shots;
  // Single SwiftShader WebGL page avoids multi-context CPU/shader contention (~44s vs 64-75s for 12 shots)
  const workerCount = Math.max(
    1,
    Math.min(options.workerCount ?? 1, shots.length)
  );
  const saveToDisk = options.saveToDisk ?? true;
  const includeFrameBuffers = options.includeFrameBuffers ?? false;
  const includeContactSheetBase64 = options.includeContactSheetBase64 ?? true;
  const outDir =
    options.outDir ||
    path.join(projectPaths(project.id).dir, 'preview-qa');

  let activeProject = project;
  let ownServer: http.Server | null = null;
  let ownVite: ViteDevServer | null = null;
  let basePort = options.port;

  // Use an ephemeral local Vite+Express host whenever no running port is provided OR we have an in-memory project override
  if (!basePort || typeof projectOrId !== 'string' || options.shotPlanOverride) {
    const app = express();
    app.get('/api/projects/:id', (req, res) => {
      if (req.params.id === activeProject.id) {
        res.json(activeProject);
        return;
      }
      res.status(404).json({ error: 'Project not found' });
    });
    ownVite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
    });
    app.use(ownVite.middlewares);
    app.use(async (req, res, next) => {
      const reqPath = (req.originalUrl || '/').split('?')[0];
      if (reqPath === '/render.html') {
        const htmlRaw = await fs.readFile(path.resolve('render.html'), 'utf-8');
        const transformed = await ownVite!.transformIndexHtml(req.originalUrl, htmlRaw);
        res.status(200).setHeader('Content-Type', 'text/html').end(transformed);
        return;
      }
      next();
    });
    ownServer = http.createServer(app);
    await new Promise<void>((resolve) => ownServer!.listen(0, '127.0.0.1', resolve));
    basePort = (ownServer.address() as { port: number }).port;
  }

  const browser = await launchPreviewBrowser();
  const renderUrl = `http://127.0.0.1:${basePort}/render.html?projectId=${encodeURIComponent(
    activeProject.id
  )}&w=${width}&h=${height}`;

  const workers: Page[] = [];
  const openWorkerPage = async (): Promise<Page> => {
    const p = await browser.newPage({ viewport: { width, height } });
    await p.goto(renderUrl, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => window.ready === true || !!window.renderError, { timeout: 60000 });
    const renderErr = await p.evaluate(() => window.renderError);
    if (renderErr) {
      await p.close().catch(() => undefined);
      throw new Error(`Preview WebGL engine failed to initialize: ${renderErr}`);
    }
    return p;
  };

  try {
    const launched = await Promise.all(Array.from({ length: workerCount }, () => openWorkerPage()));
    workers.push(...launched);

    if (saveToDisk) {
      await fs.mkdir(outDir, { recursive: true });
    }

    const shotResults: SampledShotPreview[] = new Array(shots.length);
    const shotDataUrls: string[][] = new Array(shots.length);
    const frameBuffers = includeFrameBuffers ? new Map<string, Buffer>() : undefined;
    const pendingDiskWrites: Array<Promise<void>> = [];

    let nextShotCursor = 0;
    await Promise.all(
      workers.map(async (_page, workerIdx) => {
        while (nextShotCursor < shots.length) {
          const sIdx = nextShotCursor++;
          const shot = shots[sIdx];
          const points = computeShotSamplePoints(shot);
          const urls: string[] = [];
          const frameInfos: SampledFrameInfo[] = [];

          for (const pt of points) {
            let dataUrl = '';
            let lastErr: unknown;
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                dataUrl = await workers[workerIdx].evaluate(
                  (fr: number) => window.renderFrame!(fr),
                  pt.frame
                );
                if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/jpeg;base64,')) {
                  break;
                }
                throw new Error(`Invalid JPEG returned for shot ${sIdx} frame ${pt.frame}`);
              } catch (err) {
                lastErr = err;
                const dead = workers[workerIdx];
                await dead.close().catch(() => undefined);
                workers[workerIdx] = await openWorkerPage();
              }
            }
            if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,')) {
              throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
            }
            urls.push(dataUrl);
            const buf = Buffer.from(dataUrl.slice('data:image/jpeg;base64,'.length), 'base64');
            let filePath: string | undefined;
            if (saveToDisk) {
              filePath = path.join(outDir, `shot_${String(sIdx).padStart(2, '0')}_f${pt.sampleIndex}.jpg`);
              pendingDiskWrites.push(atomicWriteFile(filePath, buf));
            }
            if (frameBuffers) {
              frameBuffers.set(`${sIdx}:${pt.sampleIndex}`, buf);
            }
            frameInfos.push({
              sampleIndex: pt.sampleIndex,
              label: PREVIEW_SAMPLE_LABELS[pt.sampleIndex],
              frame: pt.frame,
              width,
              height,
              filePath,
              byteLength: buf.length,
            });
          }

          const startEndPixelDiff = await computePixelDiffInPage(
            workers[workerIdx],
            urls[0],
            urls[urls.length - 1],
            points[0].frame,
            points[points.length - 1].frame
          );

          shotDataUrls[sIdx] = urls;
          shotResults[sIdx] = {
            shotIndex: sIdx,
            shotId: shot.id,
            title: shot.title,
            narration: shot.narration || shot.sceneDescription || '',
            frames: frameInfos,
            startEndPixelDiff,
          };
        }
      })
    );
    if (pendingDiskWrites.length) {
      await Promise.all(pendingDiskWrites);
    }

    // Build one contact sheet per 6 shots (rows = shots, cols = 5 frames)
    const sheetCount = Math.ceil(shots.length / SHOTS_PER_CONTACT_SHEET);
    const contactSheets: PreviewContactSheet[] = [];
    const helperPage = workers[0];

    for (let sheetIdx = 0; sheetIdx < sheetCount; sheetIdx++) {
      const startShot = sheetIdx * SHOTS_PER_CONTACT_SHEET;
      const endShot = Math.min(shots.length - 1, startShot + SHOTS_PER_CONTACT_SHEET - 1);
      const rowsPayload: ContactSheetRowPayload[] = [];

      for (let sIdx = startShot; sIdx <= endShot; sIdx++) {
        const sr = shotResults[sIdx];
        const urls = shotDataUrls[sIdx];
        rowsPayload.push({
          shotNumber: sIdx + 1,
          title: sr.title,
          narration: sr.narration,
          frameRangeLabel: `${shots[sIdx].startFrame}–${shots[sIdx].endFrame}f`,
          frames: sr.frames.map((fi, c) => ({
            dataUrl: urls[c],
            label: fi.label,
            frameNumber: fi.frame,
          })),
        });
      }

      const renderedSheet = await renderContactSheetInPage(
        helperPage,
        rowsPayload,
        sheetIdx,
        sheetCount,
        width,
        height
      );
      const jpegBase64 = renderedSheet.dataUrl.slice('data:image/jpeg;base64,'.length);
      const sheetBuf = Buffer.from(jpegBase64, 'base64');

      let sheetPath: string | undefined;
      if (saveToDisk) {
        sheetPath = path.join(outDir, `contact_sheet_${sheetIdx}.jpg`);
        await atomicWriteFile(sheetPath, sheetBuf);
      }

      contactSheets.push({
        sheetIndex: sheetIdx,
        shotRange: [startShot, endShot],
        width: renderedSheet.width,
        height: renderedSheet.height,
        cols: FRAMES_PER_SHOT,
        rows: rowsPayload.length,
        filePath: sheetPath,
        jpegBase64: includeContactSheetBase64 ? jpegBase64 : undefined,
      });
    }

    const elapsedMs = Date.now() - tStart;
    if (!options.quiet) {
      console.log(
        `[preview-qa] Sampled ${shots.length} shots (${shots.length * FRAMES_PER_SHOT} frames @ ${width}x${height}) + ${contactSheets.length} contact sheet(s) in ${(elapsedMs / 1000).toFixed(2)}s`
      );
    }

    return {
      projectId: project.id,
      width,
      height,
      elapsedMs,
      shots: shotResults,
      contactSheets,
      frameBuffers,
    };
  } finally {
    await Promise.allSettled(workers.map((p) => p.close()));
    await browser.close().catch(() => undefined);
    if (ownServer) {
      await new Promise<void>((resolve) => ownServer!.close(() => resolve()));
    }
    if (ownVite) {
      await ownVite.close().catch(() => undefined);
    }
  }
}

/**
 * Convenience runner combining Step 1 (Preview Sampler) and Step 2 (Layer A Deterministic Checks).
 */
export async function runPreviewSampleAndLayerA(
  projectOrId: string | Project,
  options: SampleProjectPreviewOptions = {}
): Promise<PreviewQaRunResult> {
  const project = await resolveTargetProject(projectOrId, options.shotPlanOverride);
  const sample = await sampleProjectPreview(project, options);
  const pixelDiffsByShot = new Map<number, ShotStartEndPixelDiff>();
  for (const s of sample.shots) {
    if (s.startEndPixelDiff) {
      pixelDiffsByShot.set(s.shotIndex, s.startEndPixelDiff);
    }
  }
  const layerA = runLayerADeterministicChecks(project.shotPlan!, {
    timing: project.timing ?? null,
    aspect: sample.width / sample.height,
    pixelDiffsByShot,
  });
  return { sample, layerA };
}

export { runLayerADeterministicChecks };
