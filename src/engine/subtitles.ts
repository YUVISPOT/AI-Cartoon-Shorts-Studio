import type { ActiveSubtitle, SubtitleChunk } from '../shared/timing';
import type { ShotPlan, TimingSummary } from '../shared/types';
import { getActorWorldHeight, projectActorScreenBox, type Vec3 } from './cameraDirector';
import {
  LOWER_CAPTION_Y_MAX,
  LOWER_CAPTION_Y_MIN,
  UPPER_CAPTION_Y_MAX,
  UPPER_CAPTION_Y_MIN,
  estimateChunkCaptionDimensions,
  resolveCaptionSafeZone,
  type CaptionAvoidBox,
  type CaptionSafeZonePlacement,
} from './captionSafeZone';
import { compileShotPlanFrameState } from './storyCompiler';
import { groundAt } from './terrain';

export {
  LOWER_CAPTION_Y_MAX,
  LOWER_CAPTION_Y_MIN,
  UPPER_CAPTION_Y_MAX,
  UPPER_CAPTION_Y_MIN,
  estimateChunkCaptionDimensions,
  resolveCaptionSafeZone,
  type CaptionAvoidBox,
  type CaptionSafeZonePlacement,
};

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function getSubtitleChunkIndexAtFrame(
  chunks: ReadonlyArray<SubtitleChunk>,
  frame: number,
  fps = 30
): number {
  if (!chunks.length) return -1;
  const t = Math.max(0, frame) / (fps || 30);
  return chunks.findIndex((c) => t >= c.start && t <= c.end);
}

/**
 * Chooses caption placement ONCE per subtitle chunk by sampling actor screen boxes at the
 * chunk's start, middle, and end frames and selecting the band with zero overlap across all 3.
 */
export function resolveSubtitleChunkSafeZone(
  plan: ShotPlan,
  chunk: SubtitleChunk,
  fps = 30,
  timing?: TimingSummary | null,
  aspect = 9 / 16
): CaptionSafeZonePlacement {
  const safeFps = fps || 30;
  const maxFrame = Math.max(0, (plan.totalFrames || 1) - 1);
  const startF = clamp(Math.round(chunk.start * safeFps), 0, maxFrame);
  const endF = clamp(Math.max(startF, Math.round(chunk.end * safeFps) - 1), 0, maxFrame);
  const midF = Math.round((startF + endF) * 0.5);
  const sampleFrames = Array.from(new Set([startF, midF, endF]));

  const midState = compileShotPlanFrameState(plan, midF, timing);
  if (midState.world.routeLong || midState.world.routeShort) {
    const { blockHeightFraction, maxLineWidthFraction } = estimateChunkCaptionDimensions(chunk);
    return resolveCaptionSafeZone(
      [{ x0: 0.04, y0: 0.07, x1: 0.96, y1: 0.67, isPrimary: true }],
      blockHeightFraction,
      maxLineWidthFraction
    );
  }

  const combinedBoxes: CaptionAvoidBox[] = [];
  for (const f of sampleFrames) {
    const state = f === midF ? midState : compileShotPlanFrameState(plan, f, timing);
    if (state.world.routeLong || state.world.routeShort) continue;
    for (const a of state.actors) {
      if (a.visible === false || String(a.id || '').includes('crowd_')) continue;
      const gy = groundAt(a.pos[0], a.pos[1], state.world.progress, state.biome);
      const h = getActorWorldHeight(
        a.outfit?.species as string | undefined,
        a.opts?.mode as string | undefined,
        a.outfit?.build as string | undefined,
        a.scale ?? 1
      );
      const box = projectActorScreenBox({
        id: a.id,
        x: a.pos[0],
        groundY: a.y ?? gy,
        z: a.pos[1],
        height: h,
        camPos: state.cam.pos as Vec3,
        camLook: state.cam.look as Vec3,
        fovDeg: state.cam.fov,
        aspect,
        rollDeg: state.cam.roll || 0,
        isPrimary: true,
        isFocal: true,
      });
      if (box.inFrame) {
        combinedBoxes.push(box);
      }
    }
  }

  const { blockHeightFraction, maxLineWidthFraction } = estimateChunkCaptionDimensions(chunk);
  return resolveCaptionSafeZone(combinedBoxes, blockHeightFraction, maxLineWidthFraction);
}

export function computeSubtitleChunkSafeZones(
  plan: ShotPlan,
  chunks: ReadonlyArray<SubtitleChunk>,
  fps = 30,
  timing?: TimingSummary | null,
  aspect = 9 / 16
): CaptionSafeZonePlacement[] {
  return chunks.map((chunk) => resolveSubtitleChunkSafeZone(plan, chunk, fps, timing, aspect));
}

export function wordPopScale(
  ageSec?: number,
  active?: boolean,
  maxScale = 1.14,
  durationSec = 0.14
): number {
  if (active === undefined) {
    if (ageSec === undefined || !Number.isFinite(ageSec) || ageSec < 0 || ageSec >= durationSec) {
      return 1;
    }
    const t = clamp(ageSec / Math.max(0.02, durationSec), 0, 1);
    return 0.78 + 0.22 * t + 0.06 * Math.sin(Math.PI * t);
  }
  if (!active || ageSec === undefined || !Number.isFinite(ageSec) || ageSec < 0) return 1.0;
  const safeMax = Math.max(1.0, maxScale);
  const settle = Math.min(safeMax, 1.07);
  const t = clamp(ageSec / Math.max(0.02, durationSec), 0, 1);
  if (t < 0.35) {
    return 1.0 + (safeMax - 1.0) * Math.sin((t / 0.35) * Math.PI * 0.5);
  }
  const settleT = (t - 0.35) / 0.65;
  return safeMax - (safeMax - settle) * (1 - Math.pow(1 - settleT, 2));
}

function wrapCaptionWords(
  ctx: CanvasRenderingContext2D,
  words: { word: string; active: boolean; age?: number }[],
  maxWidth: number
): { word: string; active: boolean; age?: number }[][] {
  const lines: { word: string; active: boolean; age?: number }[][] = [];
  let current: { word: string; active: boolean; age?: number }[] = [];

  for (const w of words) {
    const candidate = [...current, w].map((x) => x.word).join(' ');
    if (current.length > 0 && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = [w];
    } else {
      current.push(w);
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

export interface SubtitleLayoutResult {
  fontSize: number;
  lineHeight: number;
  centerY: number;
  lines: { word: string; active: boolean; age?: number }[][];
  placement: 'lower_safe' | 'upper_third';
  overlapsActor: boolean;
}

export function computeSubtitleLayout(
  ctx: CanvasRenderingContext2D,
  sub: ActiveSubtitle,
  width: number,
  height: number,
  actorBoxes?: ReadonlyArray<CaptionAvoidBox>,
  fixedSafeZone?: CaptionSafeZonePlacement
): SubtitleLayoutResult {
  const fontSize = Math.max(24, Math.round(width * 0.062));
  const lineHeight = Math.round(fontSize * 1.2);
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  const maxWidth = width * 0.86;
  const lines = wrapCaptionWords(ctx, sub.words, maxWidth);
  const blockH = Math.max(lineHeight, lines.length * lineHeight);
  const maxLineW = lines.reduce(
    (mx, line) => Math.max(mx, ctx.measureText(line.map((w) => w.word).join(' ')).width),
    width * 0.4
  );

  const safeZone =
    fixedSafeZone ??
    resolveCaptionSafeZone(
      actorBoxes,
      blockH / Math.max(1, height),
      maxLineW / Math.max(1, width)
    );
  const centerY = Math.round(height * safeZone.centerYFraction);
  return {
    fontSize,
    lineHeight,
    centerY,
    lines,
    placement: safeZone.placement,
    overlapsActor: safeZone.overlapsActor,
  };
}

/**
 * Draws crisp, box-free bold ink-outlined vertical-short captions in the non-overlapping
 * safe zone (lower y 0.70-0.80 or upper third) with active-word pop scale and high-contrast outline.
 */
export function drawSubtitleOverlay(
  ctx: CanvasRenderingContext2D,
  sub: ActiveSubtitle | null,
  width: number,
  height: number,
  actorBoxes?: ReadonlyArray<CaptionAvoidBox>,
  fixedSafeZone?: CaptionSafeZonePlacement
): void {
  if (!sub || !sub.words.length) return;

  ctx.save();
  const { fontSize, lineHeight, centerY, lines } = computeSubtitleLayout(
    ctx,
    sub,
    width,
    height,
    actorBoxes,
    fixedSafeZone
  );
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const lineWidths = lines.map((line) => ctx.measureText(line.map((w) => w.word).join(' ')).width);
  const blockH = lines.length * lineHeight;
  const startY = centerY - blockH * 0.5;
  const spaceW = ctx.measureText(' ').width;
  const strokeW = Math.max(5, Math.round(fontSize * 0.24));
  const shadowOffsetY = Math.max(3, Math.round(fontSize * 0.09));

  lines.forEach((line, li) => {
    const totalW = lineWidths[li];
    let x = (width - totalW) / 2;
    const baseY = startY + li * lineHeight + lineHeight * 0.5;
    for (let wi = 0; wi < line.length; wi++) {
      const token = line[wi];
      const wWidth = ctx.measureText(token.word).width;
      const y = token.active ? baseY - Math.max(2, Math.round(fontSize * 0.05)) : baseY;
      const scale = wordPopScale(token.age ?? (token.active ? (sub.age ?? 0.14) : 0), token.active);

      ctx.save();
      ctx.translate(x + wWidth * 0.5, y);
      ctx.scale(scale, scale);

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.16));
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = shadowOffsetY;
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = '#07090e';
      ctx.strokeText(token.word, -wWidth * 0.5, 0);
      ctx.restore();

      ctx.fillStyle = token.active ? '#fbbf24' : '#ffffff';
      ctx.fillText(token.word, -wWidth * 0.5, 0);
      ctx.restore();

      x += wWidth + spaceW;
    }
  });

  ctx.restore();
}
