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

/**
 * Draws crisp, word-highlighted vertical-short captions in the lower-third safe zone.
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
  const fontSize = Math.max(18, Math.round(width * 0.044));
  const lineHeight = Math.round(fontSize * 1.32);
  ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const maxWidth = width * 0.84;
  const lines = wrapCaptionWords(ctx, sub.words, maxWidth);
  const padX = Math.round(fontSize * 0.65);
  const padY = Math.round(fontSize * 0.42);

  const lineWidths = lines.map((line) => ctx.measureText(line.map((w) => w.word).join(' ')).width);
  const boxW = Math.min(width * 0.92, Math.max(...lineWidths) + padX * 2);
  const boxH = lines.length * lineHeight + padY * 2;
  const boxX = (width - boxW) / 2;
  const boxY = height * 0.82 - boxH / 2;
  const radius = Math.round(fontSize * 0.36);

  // Subtle dark frosted backing plate for contrast against any sky/ground tone
  ctx.fillStyle = 'rgba(11, 13, 18, 0.78)';
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, radius);
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, Math.round(width * 0.0025));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();

  const spaceW = ctx.measureText(' ').width;
  lines.forEach((line, li) => {
    const totalW = lineWidths[li];
    let x = (width - totalW) / 2;
    const y = boxY + padY + li * lineHeight + lineHeight * 0.5;
    for (let wi = 0; wi < line.length; wi++) {
      const token = line[wi];
      const wWidth = ctx.measureText(token.word).width;
      ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.16));
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0b0d12';
      ctx.strokeText(token.word, x, y);
      ctx.fillStyle = token.active ? '#fbbf24' : '#ffffff';
      ctx.fillText(token.word, x, y);
      x += wWidth + spaceW;
    }
  });

  ctx.restore();
}
