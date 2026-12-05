import { CartoonEngine } from './engine/CartoonEngine';
import {
  computeSubtitleChunkSafeZones,
  drawSubtitleOverlay,
  getSubtitleChunkIndexAtFrame,
} from './engine/subtitles';
import { bodyFront, bodySide, Pen } from './engine/toonbase';
import {
  SPRITE_CELL_HEIGHT,
  SPRITE_CELL_WIDTH,
  SPRITE_SHEET_CELLS,
  SPRITE_SHEET_COLS,
  SPRITE_SHEET_ROWS,
} from './shared/pipeline';
import { buildSubtitleChunks, captionStyleForPlan, getSubtitleAtFrame } from './shared/timing';
import type { CharacterOutfit, Project, SpriteSheetCellCoord } from './shared/types';

export interface SpriteBakeOptions {
  seed?: number;
  outlinePx?: number;
  characterName?: string;
}

declare global {
  interface Window {
    ready?: boolean;
    TOTAL?: number;
    renderFrame?: (f: number) => string;
    sampleFrameStats?: () => import('./engine/frameReview').PixelLumaStats;
    renderError?: string;
    bakeCharacterSpriteSheet?: (outfit: CharacterOutfit, opts?: SpriteBakeOptions) => string;
    bakeCharacterLookDevCards?: (
      outfit: CharacterOutfit,
      opts?: SpriteBakeOptions
    ) => { design: string; expressions: string; poses: string };
  }
}

function drawCellCharacter(
  ctx: CanvasRenderingContext2D,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  outfit: CharacterOutfit,
  coord: SpriteSheetCellCoord,
  seed: number,
  outlinePx = 3
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(cellX, cellY, cellW, cellH);
  ctx.clip();

  const scale = Math.min(cellW / 600, cellH / 1000);
  const offsetX = cellX + (cellW - 600 * scale) * 0.5;
  const offsetY = cellY + (cellH - 1000 * scale) * 0.5;
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  const pen = new Pen(ctx);
  pen.ol = Math.max(6, Math.min(18, Math.round(12 * (outlinePx / 3))));

  const { view, pose, expr } = coord;
  const isTalk = expr === 'talk';
  const isBlink = expr === 'blink';

  if (view === 'side') {
    let mode: 'stand' | 'walk' | 'run' | 'march' | 'hammer' = 'stand';
    let phase = 0;
    let k = 0;
    let armR: 'point' | undefined;
    if (pose === 'walk_0') {
      mode = 'walk';
      phase = 0.08;
    } else if (pose === 'walk_1') {
      mode = 'walk';
      phase = 0.42;
    } else if (pose === 'walk_2') {
      mode = 'walk';
      phase = 0.76;
    } else if (pose === 'run_0') {
      mode = 'run';
      phase = 0.15;
    } else if (pose === 'run_1') {
      mode = 'run';
      phase = 0.65;
    } else if (pose === 'point') {
      armR = 'point';
    } else if (pose === 'hammer') {
      mode = 'hammer';
      k = 0.35;
    }
    bodySide(pen, outfit, {
      mode,
      phase,
      k,
      armR,
      expr: isTalk ? 'neutral' : isBlink ? 'neutral' : expr,
      talkMouth: isTalk ? 'O' : undefined,
      blink: isBlink,
      seed,
      light: -2.2,
    });
  } else {
    let mode: 'stand' | 'walk' | 'march' | 'sit' | 'fall' = 'stand';
    let phase = 0;
    let armL: 'up' | 'hip' | undefined;
    let armR: 'up' | undefined;
    let wave: number | undefined;
    if (pose === 'walk') {
      mode = 'walk';
      phase = 0.2;
    } else if (pose === 'march') {
      mode = 'march';
      phase = 0.65;
    } else if (pose === 'sit') {
      mode = 'sit';
    } else if (pose === 'fall') {
      mode = 'fall';
    } else if (pose === 'wave') {
      wave = 0.7;
    } else if (pose === 'up') {
      armL = 'up';
      armR = 'up';
    }
    bodyFront(pen, outfit, {
      mode,
      phase,
      armL,
      armR,
      wave,
      expr: isTalk ? 'neutral' : isBlink ? 'neutral' : expr,
      talkMouth: isTalk ? 'O' : undefined,
      blink: isBlink,
      seed,
      light: -2.2,
    });
  }
  ctx.restore();
}

function bakeSpriteSheetDataUrl(outfit: CharacterOutfit, opts: SpriteBakeOptions = {}): string {
  const seed = opts.seed ?? 3;
  const outlinePx = opts.outlinePx ?? 3;
  const w = SPRITE_SHEET_COLS * SPRITE_CELL_WIDTH;
  const h = SPRITE_SHEET_ROWS * SPRITE_CELL_HEIGHT;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) throw new Error('Could not acquire 2D canvas context for sprite sheet');
  ctx.clearRect(0, 0, w, h);

  for (const coord of Object.values(SPRITE_SHEET_CELLS)) {
    drawCellCharacter(
      ctx,
      coord.col * SPRITE_CELL_WIDTH,
      coord.row * SPRITE_CELL_HEIGHT,
      SPRITE_CELL_WIDTH,
      SPRITE_CELL_HEIGHT,
      outfit,
      coord,
      seed,
      outlinePx
    );
  }
  return canvas.toDataURL('image/png');
}

function drawTitledCardGrid(
  title: string,
  subtitle: string,
  cells: Array<{ label: string; coord: SpriteSheetCellCoord }>,
  cols: number,
  outfit: CharacterOutfit,
  seed: number,
  outlinePx: number
): string {
  const cellW = 280;
  const cellH = 380;
  const pad = 20;
  const headerH = 64;
  const rows = Math.ceil(cells.length / cols);
  const w = cols * cellW + pad * 2;
  const h = headerH + rows * cellH + pad;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('2D context unavailable');

  ctx.fillStyle = '#0f131c';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText(title, pad, 30);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '13px monospace';
  ctx.fillText(subtitle, pad, 50);

  cells.forEach((cell, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * cellW;
    const y = headerH + row * cellH;
    ctx.fillStyle = '#171c28';
    ctx.fillRect(x + 6, y + 6, cellW - 12, cellH - 12);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 6, y + 6, cellW - 12, cellH - 12);
    drawCellCharacter(ctx, x + 12, y + 12, cellW - 24, cellH - 48, outfit, cell.coord, seed, outlinePx);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 12px monospace';
    ctx.fillText(cell.label, x + 16, y + cellH - 16);
  });

  return canvas.toDataURL('image/png');
}

function bakeLookDevCardsDataUrls(outfit: CharacterOutfit, opts: SpriteBakeOptions = {}) {
  const seed = opts.seed ?? 3;
  const outlinePx = opts.outlinePx ?? 3;
  const charName = opts.characterName || 'Character';

  const design = drawTitledCardGrid(
    `${charName} — Character Design Sheet`,
    '2D Sprite Proportions & Turnaround Reference',
    [
      { label: 'FRONT IDLE', coord: SPRITE_SHEET_CELLS.front_idle },
      { label: 'SIDE PROFILE', coord: SPRITE_SHEET_CELLS.side_idle },
      { label: 'ACTION WALK', coord: SPRITE_SHEET_CELLS.side_walk_1 },
    ],
    3,
    outfit,
    seed,
    outlinePx
  );

  const expressions = drawTitledCardGrid(
    `${charName} — Expression Sheet`,
    '2D Facial Variations & Lip-Sync Mouth States',
    [
      { label: 'NEUTRAL', coord: SPRITE_SHEET_CELLS.front_idle },
      { label: 'SMILE', coord: SPRITE_SHEET_CELLS.front_smile },
      { label: 'STERN', coord: SPRITE_SHEET_CELLS.front_stern },
      { label: 'SHOCK', coord: SPRITE_SHEET_CELLS.front_shock },
      { label: 'WORRIED', coord: SPRITE_SHEET_CELLS.front_worried },
      { label: 'TALK / LIP-SYNC', coord: SPRITE_SHEET_CELLS.front_talk },
    ],
    3,
    outfit,
    seed,
    outlinePx
  );

  const poses = drawTitledCardGrid(
    `${charName} — Pose & Locomotion Sheet`,
    '2D Walk, Run, Sit, Point & Gesture Poses',
    [
      { label: 'WALK STEP A', coord: SPRITE_SHEET_CELLS.side_walk_0 },
      { label: 'WALK STEP B', coord: SPRITE_SHEET_CELLS.side_walk_2 },
      { label: 'RUN LEAN', coord: SPRITE_SHEET_CELLS.side_run_0 },
      { label: 'POINT / AIM', coord: SPRITE_SHEET_CELLS.side_point },
      { label: 'SEATED', coord: SPRITE_SHEET_CELLS.front_sit },
      { label: 'CELEBRATE', coord: SPRITE_SHEET_CELLS.front_celebrate },
    ],
    3,
    outfit,
    seed,
    outlinePx
  );

  return { design, expressions, poses };
}

async function boot() {
  try {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    if (mode === 'sprite_sheet') {
      window.bakeCharacterSpriteSheet = bakeSpriteSheetDataUrl;
      window.bakeCharacterLookDevCards = bakeLookDevCardsDataUrls;
      window.ready = true;
      return;
    }

    const projectId = params.get('projectId');
    const w = Math.max(270, Number(params.get('w')) || 1080);
    const h = Math.max(480, Number(params.get('h')) || 1920);
    const disableSubtitles = params.get('subtitles') === '0';
    const asPng = params.get('format') === 'png';

    if (!projectId) {
      throw new Error('Missing projectId query parameter');
    }

    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch project ${projectId}: ${res.status}`);
    }
    const project: Project = await res.json();
    if (!project.shotPlan) {
      throw new Error('Project has no shotPlan to render');
    }

    const webglCanvas = document.createElement('canvas');
    const compCanvas = document.createElement('canvas');
    compCanvas.width = w;
    compCanvas.height = h;
    document.body.appendChild(compCanvas);
    const compCtx = compCanvas.getContext('2d', { alpha: false });
    if (!compCtx) {
      throw new Error('Failed to create 2D composite canvas context');
    }

    const fps = project.shotPlan.fps || 30;
    const chunks = buildSubtitleChunks(
      project.timing,
      project.shotPlan.shots,
      fps,
      captionStyleForPlan({ artDirection: project.shotPlan.artDirection })
    );
    const chunkSafeZones =
      !disableSubtitles && chunks.length
        ? computeSubtitleChunkSafeZones(project.shotPlan, chunks, fps, project.timing, w / h)
        : [];
    const engine = new CartoonEngine(webglCanvas, project.shotPlan, w, h, project.timing ?? null);
    await engine.prepareCharacterImages();

    window.TOTAL = project.shotPlan.totalFrames;
    window.renderFrame = (f: number) => {
      const sub = disableSubtitles ? null : getSubtitleAtFrame(chunks, f, fps);
      if (!sub && !asPng) {
        return engine.renderFrame(f, true);
      }
      engine.renderFrame(f, false);
      compCtx.drawImage(webglCanvas, 0, 0);
      if (sub) {
        const chunkIdx = getSubtitleChunkIndexAtFrame(chunks, f, fps);
        const fixedZone = chunkIdx >= 0 ? chunkSafeZones[chunkIdx] : undefined;
        drawSubtitleOverlay(compCtx, sub, w, h, engine.getActorScreenBoxes(), fixedZone);
      }
      return asPng ? compCanvas.toDataURL('image/png') : compCanvas.toDataURL('image/jpeg', 0.85);
    };
    window.sampleFrameStats = () => engine.sampleCanvasLumaStats();
    window.ready = true;
  } catch (err) {
    window.renderError = err instanceof Error ? err.message : String(err);
    window.ready = false;
  }
}

boot();
