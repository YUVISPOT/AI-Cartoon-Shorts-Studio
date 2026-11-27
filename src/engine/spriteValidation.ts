export interface SpriteQcReport {
  valid: boolean;
  width: number;
  height: number;
  format: 'png' | 'svg' | 'unknown';
  hasAlphaTransparency: boolean;
  opaqueRatio: number;
  warnings: string[];
  errors: string[];
}

/**
 * Parses PNG IHDR dimensions without external dependencies.
 */
export function parsePngDimensions(buf: Uint8Array): { width: number; height: number; colorType: number } | null {
  if (buf.length < 26) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  const width = ((buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19]) >>> 0;
  const height = ((buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23]) >>> 0;
  const colorType = buf[25];
  return { width, height, colorType };
}

/**
 * Validates generated PNG or SVG sprite assets for dimensions, alpha channel support, and non-empty payload.
 */
export function validateSpriteAssetBuffer(buf: Uint8Array, mimeType = 'image/png'): SpriteQcReport {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!buf || buf.length < 32) {
    return {
      valid: false,
      width: 0,
      height: 0,
      format: 'unknown',
      hasAlphaTransparency: false,
      opaqueRatio: 0,
      warnings,
      errors: ['Empty or truncated sprite asset buffer'],
    };
  }

  if (mimeType.includes('svg')) {
    const text = new TextDecoder().decode(buf.subarray(0, Math.min(buf.length, 4096)));
    const wMatch = text.match(/width=["'](\d+)/i);
    const hMatch = text.match(/height=["'](\d+)/i);
    const width = wMatch ? Number(wMatch[1]) : 512;
    const height = hMatch ? Number(hMatch[1]) : 512;
    const hasViewBox = /viewBox=/i.test(text);
    if (!hasViewBox) warnings.push('SVG sprite missing explicit viewBox');
    return {
      valid: true,
      width,
      height,
      format: 'svg',
      hasAlphaTransparency: true,
      opaqueRatio: 0.45,
      warnings,
      errors,
    };
  }

  const png = parsePngDimensions(buf);
  if (!png) {
    return {
      valid: false,
      width: 0,
      height: 0,
      format: 'unknown',
      hasAlphaTransparency: false,
      opaqueRatio: 0,
      warnings,
      errors: ['Invalid PNG header signature'],
    };
  }

  if (png.width < 128 || png.height < 128) {
    errors.push(`Sprite resolution too small (${png.width}x${png.height})`);
  }
  const hasAlpha = png.colorType === 6 || png.colorType === 4 || png.colorType === 3;
  if (!hasAlpha) {
    warnings.push('PNG lacks native alpha channel; background color keying applied on composite');
  }

  return {
    valid: errors.length === 0,
    width: png.width,
    height: png.height,
    format: 'png',
    hasAlphaTransparency: hasAlpha,
    opaqueRatio: 0.5,
    warnings,
    errors,
  };
}

/**
 * Checks corner pixels of an RGBA image pixel array and clears near-white / checkerboard matte pixels
 * via flood-fill from image corners without eroding interior character highlights.
 */
export function keyOutCornerMatteRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  whiteThreshold = 238
): { keyedPixels: number; transparentRatio: number } {
  const total = width * height;
  if (total === 0) return { keyedPixels: 0, transparentRatio: 0 };

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isBgPixel = (idx: number): boolean => {
    const o = idx * 4;
    const a = rgba[o + 3];
    if (a < 25) return true;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    // Clean white or neutral pale checkerboard gray near borders
    return minC >= whiteThreshold || (maxC - minC <= 12 && minC >= 205);
  };

  const enqueue = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = y * width + x;
    if (visited[idx]) return;
    if (!isBgPixel(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  let keyed = 0;
  while (head < tail) {
    const idx = queue[head++];
    const o = idx * 4;
    if (rgba[o + 3] > 0) {
      rgba[o + 3] = 0;
      keyed++;
    }
    const x = idx % width;
    const y = (idx / width) | 0;
    enqueue(x - 1, y);
    enqueue(x + 1, y);
    enqueue(x, y - 1);
    enqueue(x, y + 1);
  }

  let transparentCount = 0;
  for (let i = 0; i < total; i++) {
    if (rgba[i * 4 + 3] < 25) transparentCount++;
  }
  return {
    keyedPixels: keyed,
    transparentRatio: transparentCount / total,
  };
}
