import type { ActiveSubtitle } from '../shared/timing';
import type { CaptionStyle } from '../shared/types';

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
  height: number,
  style: CaptionStyle = 'chunk'
): SubtitleLayoutResult {
  // word_pop = reference look: big one-word captions sitting at ~70 % of frame height.
  const fontSize = Math.max(24, Math.round(width * (style === 'word_pop' ? 0.075 : 0.062)));
  const lineHeight = Math.round(fontSize * 1.2);
  ctx.font = `900 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`;
  const maxWidth = width * 0.86;
  const lines = wrapCaptionWords(ctx, sub.words, maxWidth);
  const centerY = Math.round(height * (style === 'word_pop' ? 0.7 : 0.8));
  return { fontSize, lineHeight, centerY, lines };
}

/** Pop-in scale for a freshly shown word_pop caption: starts at 0.78, overshoots by ~2 % and settles at 1.0 within 0.14 s. (Animation amplitude is a design choice, not measured from the reference.) */
export function wordPopScale(ageSec: number | undefined): number {
  if (ageSec === undefined || ageSec >= 0.14) return 1;
  const u = Math.max(0, ageSec) / 0.14;
  // easeOutBack-like: starts at 0.78, overshoots, settles at 1
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const eased = 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
  return 0.78 + 0.22 * eased;
}

/**
 * Draws crisp, box-free bold ink-outlined vertical-short captions in the lower-third safe zone
 * with active-word pop scale and high-contrast outline.
 */
export function drawSubtitleOverlay(
  ctx: CanvasRenderingContext2D,
  sub: ActiveSubtitle | null,
  width: number,
  height: number,
  style: CaptionStyle = 'chunk'
): void {
  if (!sub || !sub.words.length) return;

  ctx.save();
  const { fontSize, lineHeight, centerY, lines } = computeSubtitleLayout(ctx, sub, width, height, style);
  const popScale = style === 'word_pop' ? wordPopScale(sub.age) : 1;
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
      const scale = style === 'word_pop' ? popScale : token.active ? 1.09 : 1.0;

      ctx.save();
      ctx.translate(x + wWidth * 0.5, y);
      ctx.scale(scale, scale);

      // Thick crisp ink outline + drop shadow for legibility on bright skies/explosions
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.16));
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = shadowOffsetY;
      ctx.lineWidth = strokeW;
      ctx.strokeStyle = '#07090e';
      ctx.strokeText(token.word, -wWidth * 0.5, 0);
      ctx.restore();

      // Crisp clean fill (gold-yellow highlight on active word, pure white otherwise).
      // The reference look keeps every caption pure white.
      ctx.fillStyle = style !== 'word_pop' && token.active ? '#fbbf24' : '#ffffff';
      ctx.fillText(token.word, -wWidth * 0.5, 0);
      ctx.restore();

      x += wWidth + spaceW;
    }
  });

  ctx.restore();
}
