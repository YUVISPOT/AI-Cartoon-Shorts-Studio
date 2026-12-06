import type { SubtitleChunk } from '../shared/timing';

export interface CaptionAvoidBox {
  x0: number; // normalized [0..1]
  y0: number; // normalized [0..1]
  x1: number;
  y1: number;
  isPrimary?: boolean;
}

export interface CaptionSafeZonePlacement {
  placement: 'lower_safe' | 'upper_third';
  centerYFraction: number;
  topFraction: number;
  bottomFraction: number;
  overlapsActor: boolean;
}

export const LOWER_CAPTION_Y_MIN = 0.7;
export const LOWER_CAPTION_Y_MAX = 0.8;
export const UPPER_CAPTION_Y_MIN = 0.06;
export const UPPER_CAPTION_Y_MAX = 0.32;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function computeOverlapArea(
  capTop: number,
  capBot: number,
  capLeft: number,
  capRight: number,
  boxes: ReadonlyArray<CaptionAvoidBox>
): number {
  const padY = 0.012;
  let area = 0;
  for (const b of boxes) {
    if (b.isPrimary === false) continue;
    const ox = Math.max(0, Math.min(capRight, b.x1) - Math.max(capLeft, b.x0));
    const oy = Math.max(0, Math.min(capBot + padY, b.y1) - Math.max(capTop - padY, b.y0));
    area += ox * oy;
  }
  return area;
}

/**
 * Resolves a non-overlapping caption safe zone in either:
 * - lower safe zone above Shorts HUD overlays (y in [0.70, 0.80])
 * - upper third fallback (y in [0.06, 0.32])
 * Never places captions over a primary character's body when a clear safe zone exists.
 */
export function resolveCaptionSafeZone(
  actorBoxes?: ReadonlyArray<CaptionAvoidBox>,
  blockHeightFraction = 0.075,
  maxLineWidthFraction = 0.72
): CaptionSafeZonePlacement {
  const hFrac = clamp(blockHeightFraction, 0.035, 0.1);
  const wHalf = clamp(maxLineWidthFraction * 0.5, 0.15, 0.44);
  const capLeft = 0.5 - wHalf;
  const capRight = 0.5 + wHalf;

  const lowerMinC = LOWER_CAPTION_Y_MIN + hFrac * 0.5;
  const lowerMaxC = LOWER_CAPTION_Y_MAX - hFrac * 0.5;
  const lowerCenter = clamp(0.755, lowerMinC, lowerMaxC);
  const upperCenter = clamp(0.115 + hFrac * 0.5, 0.13, 0.22);

  const candidates: Array<{
    placement: 'lower_safe' | 'upper_third';
    center: number;
  }> = [
    { placement: 'lower_safe', center: lowerCenter },
    { placement: 'lower_safe', center: clamp(0.795 - hFrac * 0.5, lowerMinC, lowerMaxC) },
    { placement: 'lower_safe', center: clamp(0.705 + hFrac * 0.5, lowerMinC, lowerMaxC) },
    { placement: 'upper_third', center: upperCenter },
    { placement: 'upper_third', center: clamp(0.085 + hFrac * 0.5, 0.1, 0.16) },
    { placement: 'upper_third', center: clamp(0.28 - hFrac * 0.5, 0.2, 0.28) },
  ];

  const primaryBoxes = (actorBoxes || []).filter(
    (b) => b.isPrimary !== false && Number.isFinite(b.x0) && Number.isFinite(b.y0) && b.y1 > b.y0 && b.x1 > b.x0
  );

  if (!primaryBoxes.length) {
    return {
      placement: 'lower_safe',
      centerYFraction: lowerCenter,
      topFraction: lowerCenter - hFrac * 0.5,
      bottomFraction: lowerCenter + hFrac * 0.5,
      overlapsActor: false,
    };
  }

  let best = {
    placement: candidates[0].placement,
    center: candidates[0].center,
    overlap: Infinity,
  };

  for (const cand of candidates) {
    const top = cand.center - hFrac * 0.5;
    const bot = cand.center + hFrac * 0.5;
    const overlap = computeOverlapArea(top, bot, capLeft, capRight, primaryBoxes);
    if (overlap <= 0.0001) {
      return {
        placement: cand.placement,
        centerYFraction: cand.center,
        topFraction: top,
        bottomFraction: bot,
        overlapsActor: false,
      };
    }
    if (overlap < best.overlap) {
      best = { placement: cand.placement, center: cand.center, overlap };
    }
  }

  return {
    placement: best.placement,
    centerYFraction: best.center,
    topFraction: best.center - hFrac * 0.5,
    bottomFraction: best.center + hFrac * 0.5,
    overlapsActor: best.overlap > 0.0001,
  };
}

export function estimateChunkCaptionDimensions(chunk: SubtitleChunk): {
  blockHeightFraction: number;
  maxLineWidthFraction: number;
} {
  const lineCount = Math.max(1, Math.min(2, Math.ceil(chunk.words.length / 4)));
  const blockHeightFraction = Math.min(0.095, lineCount * 0.042);
  const approxCharsPerLine = lineCount > 1 ? Math.ceil(chunk.text.length / lineCount) : chunk.text.length;
  const maxLineWidthFraction = clamp(approxCharsPerLine * 0.036, 0.34, 0.84);
  return { blockHeightFraction, maxLineWidthFraction };
}
