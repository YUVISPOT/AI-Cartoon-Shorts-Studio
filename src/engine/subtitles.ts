import type { ActiveSubtitle } from '../shared/timing';

function wrapCaptionWords(
  ctx: CanvasRenderingContext2D,
  words: { word: string; active: boolean }[],
  maxWidth: number
): { word: string; active: boolean }[][] {
  const lines: { word: string; active: boolean }[][] = [];
  let current: { word: string; active: boolean }[] = [];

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
  lines: { word: string; active: boolean }[][];
}

export function computeSubtitleLayout(
  ctx: CanvasRenderingContext2D,
  sub: ActiveSubtitle,
  width: number,
  height: number
): SubtitleLayoutResult {
  const fontSize = Math.max(20, Math.round(width * 0.048));
  const lineHeight = Math.round(fontSize * 1.24);
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  const maxWidth = width * 0.84;
  const lines = wrapCaptionWords(ctx, sub.words, maxWidth);
  const centerY = Math.round(height * 0.77);
  return { fontSize, lineHeight, centerY, lines };
}

/**
 * Draws crisp, box-free bold ink-outlined vertical-short captions in the lower-third safe zone.
 * Used in both WebGL JPEG frame export (renderEntry.ts) and video QA consistency.
 */
export function drawSubtitleOverlay(
  ctx: CanvasRenderingContext2D,
  sub: ActiveSubtitle | null,
  width: number,
  height: number
): void {
  if (!sub || !sub.words.length) return;

  ctx.save();
  const { fontSize, lineHeight, centerY, lines } = computeSubtitleLayout(ctx, sub, width, height);
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const lineWidths = lines.map((line) => ctx.measureText(line.map((w) => w.word).join(' ')).width);
  const blockH = lines.length * lineHeight;
  const startY = centerY - blockH * 0.5;
  const spaceW = ctx.measureText(' ').width;
  const strokeW = Math.max(4, Math.round(fontSize * 0.22));
  const shadowOffsetY = Math.max(2, Math.round(fontSize * 0.08));

  lines.forEach((line, li) => {
    const totalW = lineWidths[li];
    let x = (width - totalW) / 2;
    const baseY = startY + li * lineHeight + lineHeight * 0.5;
    for (let wi = 0; wi < line.length; wi++) {
      const token = line[wi];
      const wWidth = ctx.measureText(token.word).width;
      const y = token.active ? baseY - Math.max(1, Math.round(fontSize * 0.04)) : baseY;

      // Soft drop shadow for legibility on bright clouds/grass
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = Math.max(3, Math.round(fontSize * 0.14));
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = shadowOffsetY;
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = '#0b0d12';
      ctx.strokeText(token.word, x, y);
      ctx.restore();

      // Crisp clean fill
      ctx.fillStyle = token.active ? '#fbbf24' : '#ffffff';
      ctx.fillText(token.word, x, y);
      x += wWidth + spaceW;
    }
  });

  ctx.restore();
}
