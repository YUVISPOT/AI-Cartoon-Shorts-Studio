import type { CharacterOutfit, CharacterSpecies, ExpressionId } from '../shared/types';

// Flat 2D cartoon cast + 2D effects drawn on a 600x1000 canvas (soles at y = 975).
export const INK = '#241726';
export const WORLD_INK = '#030303';
export const SKIN = '#ffe2c2';
export const WHITE = '#ffffff';
export const MOUTH = '#5a1e28';
export const TONGUE = '#e86e78';

export const TOON_SHORT_SPEC = {
  presetId: 'toon_short' as const,
  headHeightRatio: 0.94,
  adultHeadHeights: 3.5,
  limbWidthRatio: 0.055,
  handDotRatio: 0.055,
  characterOutlineHex: INK,
  worldInkHex: WORLD_INK,
  noBlush: true,
  noEyeHighlights: true,
  faceBrightness: 0.93,
};

export const SH_SKIN: [number, number, number] = [0.96, 0.86, 0.84];
export const SH_CLOTH: [number, number, number] = [0.64, 0.66, 0.74];
export const SH_FELT: [number, number, number] = [0.62, 0.62, 0.7];

export type Pt = [number, number];

export const rad = (d: number): number => (d * Math.PI) / 180;
export const clamp = (x: number, a: number, b: number): number => Math.max(a, Math.min(b, x));

function parseHexRgbInt(c: unknown, fallback = 0xffffff): number {
  if (typeof c !== 'string') return fallback;
  const cleaned = c.trim().replace(/^#/, '');
  const n = parseInt(cleaned, 16);
  return Number.isFinite(n) ? n : fallback;
}

export const mul = (c: string, m: [number, number, number]): string => {
  const n = parseHexRgbInt(c);
  const ch = (v: number, k: number) => Math.min(255, Math.round(v * k)).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255, m[0])}${ch((n >> 8) & 255, m[1])}${ch(n & 255, m[2])}`;
};

export const shade = (c: string, k: number): string => mul(c, [k, k, k]);

export const mix = (a: string, b: string, t: number): string => {
  const A = parseHexRgbInt(a);
  const B = parseHexRgbInt(b);
  const ch = (s: number) => Math.round(((A >> s) & 255) * (1 - t) + ((B >> s) & 255) * t).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
};

export const rnd = (seed: number, k: number): number => {
  const x = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

export const rotPts = (pts: Pt[], a: number, cx: number, cy: number): Pt[] =>
  pts.map(([x, y]) => [
    cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a),
    cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a),
  ]);

export const rotAbout = (q: Pt, a: number, c: Pt): Pt => rotPts([q], a, c[0], c[1])[0];

export const lerp2 = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export const curve = (a: Pt, k: Pt, b: Pt, n = 10): Pt[] => {
  const c: Pt = [2 * k[0] - (a[0] + b[0]) / 2, 2 * k[1] - (a[1] + b[1]) / 2];
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s = 1 - t;
    out.push([s * s * a[0] + 2 * s * t * c[0] + t * t * b[0], s * s * a[1] + 2 * s * t * c[1] + t * t * b[1]]);
  }
  return out;
};

export const RIFLEMAN: CharacterOutfit = {
  jacket: '#357650',
  pants: '#3d4440',
  boots: INK,
  hat: 'shako',
  belt: '#f1efe6',
  buttons: '#d9dde0',
  rifle: true,
};

export const OFFICER: CharacterOutfit = {
  ...RIFLEMAN,
  hat: 'shako_tall',
  buttons: '#e8c45a',
  sash: '#c0353a',
  sword: true,
  moustache: '#4a3020',
  rifle: false,
  belt: null,
  build: 'stout',
};

export const KID: CharacterOutfit = {
  jacket: '#f08a2c',
  pants: '#3b5b9a',
  boots: '#f4f1ea',
  hat: 'cap',
  cap: '#e2453c',
  build: 'kid',
};

export const PARENT: CharacterOutfit = {
  jacket: '#7b5ac9',
  pants: '#3b3f52',
  boots: '#5a3b2a',
  hat: 'hair',
  hair: '#5a3b2a',
};

export const SKINS = [SKIN, '#f5c9a0', '#ecd0b6', '#c99067'];

export const soldier = (v = 0, extra: Partial<CharacterOutfit> = {}): CharacterOutfit => {
  const o: CharacterOutfit = { ...RIFLEMAN, skin: SKINS[v % 4] };
  if (v % 4 === 1) o.moustache = '#4a3426';
  if (v % 4 === 3) o.moustache = '#2a201a';
  return { ...o, ...extra };
};

export const townsfolk = (v = 0): CharacterOutfit => {
  const coats = ['#3f6fb5', '#8c3b4a', '#5d7a3a', '#b5653f', '#2f5f6a', '#7b5ac9'];
  const o: CharacterOutfit = { jacket: coats[v % 6], pants: '#3b3f52', boots: '#4a3426', skin: SKINS[v % 4] };
  return v % 2 ? { ...o, hat: 'bonnet', dress: ['#d9a441', '#c25a7a', '#5a8fc2'][v % 3] } : { ...o, hat: 'tophat' };
};

export class Pen {
  g: CanvasRenderingContext2D;
  ol = 12;
  rot: number[] | null = null;

  constructor(g: CanvasRenderingContext2D) {
    this.g = g;
  }

  P(x: number, y: number): Pt {
    if (!this.rot) return [x, y];
    const r = this.rot;
    const a = r[0];
    const cx = r[1];
    const cy = r[2];
    const dx = r.length > 3 ? r[3] : 0;
    const dy = r.length > 4 ? r[4] : 0;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [cx + (x - cx) * c - (y - cy) * s + dx, cy + (x - cx) * s + (y - cy) * c + dy];
  }

  path(pts: Pt[], close: boolean) {
    const g = this.g;
    g.beginPath();
    pts.forEach((p, i) => {
      const [x, y] = this.P(p[0], p[1]);
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    });
    if (close) g.closePath();
  }

  poly(pts: Pt[], fill: string | null, ol?: number) {
    const g = this.g;
    const w = ol ?? this.ol;
    this.path(pts, true);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (w) {
      g.lineWidth = w;
      g.strokeStyle = INK;
      g.lineJoin = 'round';
      g.stroke();
    }
  }

  ell(cx: number, cy: number, rx: number, ry: number, fill: string | null, ol?: number, a0 = 0, a1 = 360, rot = 0) {
    this.poly(ellPts(cx, cy, rx, ry, a0, a1, rot), fill, ol);
  }

  line(pts: Pt[], fill: string, w: number, ink = true) {
    const g = this.g;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (ink) {
      this.path(pts, false);
      g.strokeStyle = INK;
      g.lineWidth = w + 2 * this.ol * 0.9;
      g.stroke();
    }
    this.path(pts, false);
    g.strokeStyle = fill;
    g.lineWidth = w;
    g.stroke();
  }

  stroke(pts: Pt[], w: number, fill = INK) {
    const g = this.g;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    this.path(pts, false);
    g.strokeStyle = fill;
    g.lineWidth = w;
    g.stroke();
  }

  arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, w: number, fill = INK) {
    const pts: Pt[] = [];
    for (let i = 0; i <= 24; i++) {
      pts.push([cx + rx * Math.cos(rad(a0 + ((a1 - a0) * i) / 24)), cy + ry * Math.sin(rad(a0 + ((a1 - a0) * i) / 24))]);
    }
    this.stroke(pts, w, fill);
  }

  dot(cx: number, cy: number, r: number, fill = INK) {
    const [x, y] = this.P(cx, cy);
    this.g.beginPath();
    this.g.arc(x, y, r, 0, Math.PI * 2);
    this.g.fillStyle = fill;
    this.g.fill();
  }

  clip(pts: Pt[], fn: () => void) {
    const g = this.g;
    g.save();
    this.path(pts, true);
    g.clip();
    fn();
    g.restore();
  }

  shadedFill(pts: Pt[], base: string, shadow: string, light: number, R: number, shift = 0.45, r0 = 1.05, r1 = 1.25) {
    const g = this.g;
    const n = pts.length;
    let cx = 0;
    let cy = 0;
    for (const [x, y] of pts) {
      cx += x / n;
      cy += y / n;
    }
    const [gx, gy] = this.P(cx + Math.cos(light) * shift * R, cy + Math.sin(light) * shift * R);
    const gr = g.createRadialGradient(gx, gy, 0, gx, gy, r1 * R);
    gr.addColorStop(0, base);
    gr.addColorStop(r0 / r1, base);
    gr.addColorStop(1, shadow);
    this.path(pts, true);
    g.fillStyle = gr;
    g.fill();
  }

  gradFill(pts: Pt[], base: string, shadow: string, light: number, flat = 0.22) {
    const g = this.g;
    const dx = Math.cos(light);
    const dy = Math.sin(light);
    const n = pts.length;
    let cx = 0;
    let cy = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const [x, y] of pts) {
      cx += x / n;
      cy += y / n;
      const d = x * dx + y * dy;
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    const dc = cx * dx + cy * dy;
    const [ax, ay] = this.P(cx + dx * (hi - dc), cy + dy * (hi - dc));
    const [bx, by] = this.P(cx + dx * (lo - dc), cy + dy * (lo - dc));
    const gr = g.createLinearGradient(ax, ay, bx, by);
    gr.addColorStop(0, base);
    gr.addColorStop(flat, base);
    gr.addColorStop(1, shadow);
    this.path(pts, true);
    g.fillStyle = gr;
    g.fill();
  }

  inkRing(pts: Pt[], w0: number, thick: number, k = 0.45, col = INK) {
    const n = pts.length;
    let cx = 0;
    let cy = 0;
    for (const [x, y] of pts) {
      cx += x / n;
      cy += y / n;
    }
    const out: Pt[] = [];
    const inn: Pt[] = [];
    pts.forEach((q, i) => {
      const a = pts[(i + n - 1) % n];
      const b = pts[(i + 1) % n];
      let nx = b[1] - a[1];
      let ny = a[0] - b[0];
      const l = Math.hypot(nx, ny) || 1;
      nx /= l;
      ny /= l;
      const h = 0.5 * w0 * (1 + k * Math.cos(Math.atan2(q[1] - cy, q[0] - cx) - thick));
      out.push([q[0] + nx * h, q[1] + ny * h]);
      inn.push([q[0] - nx * h, q[1] - ny * h]);
    });
    const g = this.g;
    const trace = (r: Pt[]) => {
      r.forEach(([x0, y0], i) => {
        const [x, y] = this.P(x0, y0);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      });
      g.closePath();
    };
    g.beginPath();
    trace(out);
    trace(inn.reverse());
    g.fillStyle = col;
    g.fill('evenodd');
  }

  band(pts: Pt[], fill: string, w: number, rim: number, cap: CanvasLineCap = 'butt') {
    const g = this.g;
    g.lineCap = cap;
    g.lineJoin = 'round';
    this.path(pts, false);
    g.strokeStyle = INK;
    g.lineWidth = w + 2 * rim;
    g.stroke();
    this.path(pts, false);
    g.strokeStyle = fill;
    g.lineWidth = w;
    g.stroke();
    g.lineCap = 'round';
  }
}

export const ellPts = (cx: number, cy: number, rx: number, ry: number, a0 = 0, a1 = 360, rot = 0, n = 48): Pt[] => {
  const r = rad(rot);
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = rad(a0 + ((a1 - a0) * i) / n);
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    pts.push([cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)]);
  }
  return pts;
};

export const rrect = (x0: number, y0: number, x1: number, y1: number, r: number, n = 8): Pt[] => {
  const pts: Pt[] = [];
  for (const [cx, cy, a] of [
    [x1 - r, y0 + r, -90],
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, 90],
    [x0 + r, y0 + r, 180],
  ]) {
    for (let i = 0; i <= n; i++) {
      pts.push([cx + r * Math.cos(rad(a + (90 * i) / n)), cy + r * Math.sin(rad(a + (90 * i) / n))]);
    }
  }
  return pts;
};

const taper = (p: Pen, a: Pt, b: Pt, wa: number, wb: number, col = INK) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l;
  const ny = dx / l;
  p.poly(
    [
      [a[0] + (nx * wa) / 2, a[1] + (ny * wa) / 2],
      [b[0] + (nx * wb) / 2, b[1] + (ny * wb) / 2],
      [b[0] - (nx * wb) / 2, b[1] - (ny * wb) / 2],
      [a[0] - (nx * wa) / 2, a[1] - (ny * wa) / 2],
    ],
    col,
    0
  );
  p.dot(a[0], a[1], wa / 2, col);
  p.dot(b[0], b[1], wb / 2, col);
};

export interface BlobSpec {
  a: number;
  b: number;
  nTop: number;
  nBot: number;
  egg: number;
  asym: number;
  rot: number;
  noise: number;
  seed: number;
}

export const blobPts = (cx: number, cy: number, B: BlobSpec, n = 72): Pt[] => {
  const ph = [rnd(B.seed, 11), rnd(B.seed, 12), rnd(B.seed, 13)].map((v) => v * Math.PI * 2);
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const e = 2 / (s < 0 ? B.nTop : B.nBot);
    let X = Math.sign(c) * Math.abs(c) ** e;
    const Y = Math.sign(s) * Math.abs(s) ** e;
    X *= (1 + B.egg * Y) * (1 + B.asym * Math.sign(X));
    const r = 1 + B.noise * (Math.cos(2 * t + ph[0]) + 0.7 * Math.cos(3 * t + ph[1]) + 0.5 * Math.cos(4 * t + ph[2]));
    const x = B.a * X * r;
    const y = B.b * Y * r;
    pts.push([cx + x * Math.cos(B.rot) - y * Math.sin(B.rot), cy + x * Math.sin(B.rot) + y * Math.cos(B.rot)]);
  }
  return pts;
};

export const headBlob = (seed: number, a = 118, facing = 0, lockedBeanRatio = true): BlobSpec => ({
  a,
  b: a * (lockedBeanRatio ? TOON_SHORT_SPEC.headHeightRatio : 0.94 + 0.08 * (rnd(seed, 1) - 0.5)),
  nTop: 1.75 + 0.3 * (rnd(seed, 2) - 0.5),
  nBot: 2.3 + 0.3 * (rnd(seed, 3) - 0.5),
  egg: -0.12 + 0.06 * (rnd(seed, 4) - 0.5),
  asym: (0.06 + 0.04 * rnd(seed, 5)) * (facing || (rnd(seed, 6) < 0.5 ? -1 : 1)),
  rot: rad(8 * (rnd(seed, 7) - 0.5)),
  noise: 0.008,
  seed,
});

export const thickAngle = (light: number): number => Math.atan2(-Math.sin(light) + 0.8, -Math.cos(light));
export const DEF_LIGHT = rad(-120);

export interface FaceSpec {
  eye: [string, string];
  brow: [number, number];
  mouth: string;
}

export const FACE: Record<string, FaceSpec> = {
  neutral: { eye: ['lid', 'lid'], brow: [0, -1], mouth: 'dash' },
  stern: { eye: ['lid', 'lid'], brow: [3, -2], mouth: 'frown' },
  grin: { eye: ['happy', 'happy'], brow: [-3, -3], mouth: 'grin' },
  laugh: { eye: ['squeeze', 'squeeze'], brow: [-4, -4], mouth: 'laugh' },
  whistle: { eye: ['dash', 'dash'], brow: [-2, -4], mouth: 'o' },
  nervous: { eye: ['small', 'small'], brow: [-3, 2], mouth: 'wave' },
  shock: { eye: ['shock', 'shock'], brow: [-7, -6], mouth: 'O' },
  relief: { eye: ['happy', 'happy'], brow: [-2, 1], mouth: 'smileWide' },
  relief_open: { eye: ['happy', 'happy'], brow: [-2, 1], mouth: 'grin' },
  dazed: { eye: ['spiral', 'spiral'], brow: [-3, 2], mouth: 'wave' },
  pained: { eye: ['squeeze', 'lid'], brow: [-3, 2], mouth: 'teeth' },
  smile: { eye: ['dot', 'dot'], brow: [0, -1], mouth: 'smirk' },
  smile_closed: { eye: ['happy', 'happy'], brow: [0, -1], mouth: 'smile' },
  happy: { eye: ['happy', 'happy'], brow: [-2, -2], mouth: 'smile' },
  joyful: { eye: ['happy', 'happy'], brow: [-3, -3], mouth: 'grin' },
  cheer: { eye: ['happy', 'happy'], brow: [-3, -2], mouth: 'smileWide' },
  excited: { eye: ['dot', 'dot'], brow: [-4, -4], mouth: 'grin' },
  warm: { eye: ['happy', 'happy'], brow: [-2, 1], mouth: 'smile' },
  curious: { eye: ['dot', 'dot'], brow: [-4, 2], mouth: 'o' },
  thinking: { eye: ['lid', 'dot'], brow: [2, -3], mouth: 'dash' },
  determined: { eye: ['dot', 'dot'], brow: [4, -3], mouth: 'dash' },
  proud: { eye: ['happy', 'happy'], brow: [-2, -2], mouth: 'smirk' },
  angry: { eye: ['lid', 'lid'], brow: [6, -3], mouth: 'frown' },
  furious: { eye: ['slit', 'slit'], brow: [7, -4], mouth: 'teeth' },
  scared: { eye: ['shock', 'shock'], brow: [-6, 3], mouth: 'O' },
  afraid: { eye: ['small', 'small'], brow: [-5, 3], mouth: 'wave' },
  surprised: { eye: ['shock', 'shock'], brow: [-6, -5], mouth: 'O' },
  amazed: { eye: ['shock', 'shock'], brow: [-6, -6], mouth: 'grin' },
  calm: { eye: ['dot', 'dot'], brow: [-1, -1], mouth: 'dash' },
  soft: { eye: ['dot', 'dot'], brow: [-2, 0], mouth: 'smile' },
  sad: { eye: ['small', 'small'], brow: [-4, 3], mouth: 'frown' },
  worried: { eye: ['small', 'small'], brow: [-4, 3], mouth: 'wave' },
  strain: { eye: ['squeeze', 'squeeze'], brow: [5, -3], mouth: 'teeth' },
  stubborn: { eye: ['lid', 'lid'], brow: [4, -2], mouth: 'frown' },
  squint: { eye: ['slit', 'slit'], brow: [2, -1], mouth: 'dash' },
  mock: { eye: ['lid', 'dot'], brow: [-3, 3], mouth: 'smirk' },
  lick: { eye: ['dot', 'dot'], brow: [0, -1], mouth: 'lick' },
};

const halfLid = (k: string): string => (k === 'dot' || k === 'small' ? 'lid' : k === 'lid' ? 'slit' : k === 'shock' ? 'shockHalf' : k);
const eyeKind = (k: string, lid: number): string => (lid >= 1 && k !== 'happy' && k !== 'squeeze' && k !== 'spiral' ? 'dash' : lid > 0 ? halfLid(k) : k);
export const lidOf = (b?: boolean | number): number => (b === true ? 1 : Number(b) || 0);

const eye = (p: Pen, kind: string, x: number, ey: number, u: number, side: number, look: number, skin: string) => {
  const lx = x + look * 3 * u;
  const lw = 3.8 * u;
  switch (kind) {
    case 'dot':
      p.ell(lx, ey, 3.8 * u, 5.5 * u, INK, 0);
      break;
    case 'small':
      p.ell(lx, ey, 3 * u, 4.4 * u, INK, 0);
      break;
    case 'lid':
      p.ell(lx, ey - u, 7 * u, 6 * u, INK, 0, 0, 180);
      p.stroke([[x - 9 * u, ey - u], [x + 9 * u, ey - u]], lw);
      break;
    case 'slit':
      p.ell(lx, ey, 7 * u, 2.6 * u, INK, 0, 0, 180);
      p.stroke([[x - 9 * u, ey], [x + 9 * u, ey]], lw);
      break;
    case 'happy':
      p.arc(x, ey + 3 * u, 8 * u, 6 * u, 200, 340, lw);
      break;
    case 'dash':
      p.stroke([[x - 8.5 * u, ey], [x + 8.5 * u, ey]], lw);
      break;
    case 'squeeze':
      p.stroke([[x + 6 * u * side, ey - 5 * u], [x - 6 * u * side, ey], [x + 6 * u * side, ey + 5 * u]], lw);
      break;
    case 'shock':
    case 'shockHalf':
      p.ell(x, ey, 11 * u, 11 * u, WHITE, 2.6 * u);
      p.dot(lx - side * 1.5 * u, ey + 1.5 * u, 3 * u);
      if (kind === 'shockHalf') {
        p.ell(x, ey, 11 * u, 11 * u, skin, 0, 180, 360);
        p.stroke([[x - 11 * u, ey], [x + 11 * u, ey]], 2.6 * u);
      }
      break;
    default: {
      const s: Pt[] = [];
      for (let t = 1; t < 15; t++) s.push([x + Math.cos(t * 0.9) * t * 0.55 * u, ey + Math.sin(t * 0.9) * t * 0.55 * u]);
      p.stroke(s, 2.4 * u);
    }
  }
};

const dmouth = (p: Pen, mx: number, y: number, rx: number, ry: number, u: number, tongue = false) => {
  p.ell(mx, y, rx, ry, MOUTH, 0, 0, 180);
  p.clip([[mx - rx, y], [mx + rx, y], [mx + rx, y + 3 * u], [mx - rx, y + 3 * u]], () => p.ell(mx, y, rx, ry, WHITE, 0, 0, 180));
  if (tongue) p.ell(mx + 2 * u, y + 0.62 * ry, 0.4 * rx, 0.28 * ry, TONGUE, 0);
  p.ell(mx, y, rx, ry, null, 3 * u, 0, 180);
};

const mouth = (p: Pen, kind: string, mx: number, my: number, u: number, k = 1) => {
  const mw = 4 * u;
  switch (kind) {
    case 'dash':
      p.stroke([[mx - 5.5 * u * k, my], [mx + 5.5 * u * k, my - 0.8 * u]], mw);
      break;
    case 'frown':
      p.arc(mx, my + 3 * u, 6.5 * u * k, 3.5 * u, 200, 340, mw);
      break;
    case 'smirk':
      p.arc(mx + u, my - 3 * u, 7 * u * k, 4 * u, 10, 150, mw);
      break;
    case 'smile':
      p.arc(mx, my - 3 * u, 8 * u * k, 4.5 * u, 20, 160, mw);
      break;
    case 'smileWide':
      p.arc(mx, my - 4 * u, 11 * u * k, 6 * u, 15, 165, mw);
      break;
    case 'grin':
      dmouth(p, mx, my - u, 12 * u * k, 8 * u, u);
      break;
    case 'laugh':
      dmouth(p, mx, my, 16 * u * k, 11 * u, u, true);
      break;
    case 'o':
      p.ell(mx + 4 * u, my, 3.5 * u, 4 * u, MOUTH, 2.8 * u);
      break;
    case 'O':
      p.ell(mx, my + 2 * u, 9 * u * k, 11 * u, MOUTH, 3.2 * u);
      break;
    case 'wave': {
      const s: Pt[] = [];
      for (let i = 0; i <= 12; i++) s.push([mx - 9 * u * k + i * 1.5 * u * k, my + 1.5 * u * Math.sin(i * 1.3)]);
      p.stroke(s, 3 * u);
      break;
    }
    case 'teeth':
      p.poly([[mx - 12 * u * k, my - 4 * u], [mx + 12 * u * k, my - 4 * u], [mx + 11 * u * k, my + 4 * u], [mx - 11 * u * k, my + 4 * u]], WHITE, 3 * u);
      for (const j of [-1, 0, 1]) p.stroke([[mx + j * 6 * u * k, my - 4 * u], [mx + j * 6 * u * k, my + 4 * u]], 1.5 * u);
      break;
    case 'lick':
      p.arc(mx, my - 3 * u, 8 * u * k, 4.5 * u, 20, 160, mw);
      p.ell(mx + 6 * u * k, my + 3 * u, 3.6 * u, 4.6 * u, TONGUE, 2.4 * u);
      break;
  }
};

const animalFaceMask = (
  p: Pen,
  species: CharacterSpecies | undefined,
  hx: number,
  hy: number,
  u: number,
  facing: number,
  side: boolean,
  o?: CharacterOutfit
) => {
  if (!species || species === 'human') return;
  const muz = o?.muzzle || '#f0d8be';
  if (species === 'monkey') {
    if (side) {
      p.ell(hx + 24 * u, hy + 8 * u, 25 * u, 28 * u, muz, 0);
      p.ell(hx + 27 * u, hy - 2 * u, 16 * u, 15 * u, muz, 0);
    } else {
      const fx = hx + 7 * u * facing;
      p.ell(fx - 12 * u, hy - 3 * u, 18 * u, 17 * u, muz, 0);
      p.ell(fx + 12 * u, hy - 3 * u, 18 * u, 17 * u, muz, 0);
      p.ell(fx, hy + 15 * u, 29 * u, 20 * u, muz, 0);
    }
  } else if (species === 'dog' || species === 'bear' || species === 'lion' || species === 'fox') {
    if (side) p.ell(hx + 34 * u, hy + 15 * u, 19 * u, 15 * u, muz, 0);
    else p.ell(hx + 8 * u * facing, hy + 15 * u, 23 * u, 16 * u, muz, 0);
  } else if (species === 'robot') {
    if (side) p.poly([[hx + 14 * u, hy - 14 * u], [hx + 45 * u, hy - 14 * u], [hx + 45 * u, hy + 10 * u], [hx + 14 * u, hy + 10 * u]], muz, 2.5 * u);
    else p.poly([[hx - 27 * u, hy - 14 * u], [hx + 27 * u, hy - 14 * u], [hx + 27 * u, hy + 10 * u], [hx - 27 * u, hy + 10 * u]], muz, 2.5 * u);
  }
};

const animalSnout = (
  p: Pen,
  species: CharacterSpecies | undefined,
  hx: number,
  hy: number,
  u: number,
  facing: number,
  side: boolean,
  o?: CharacterOutfit,
  talkMouth?: string
) => {
  if (!species || species === 'human') return;
  const muz = o?.muzzle || '#f27d96';
  const fx = side ? hx + 44 * u : hx + 8 * u * facing;
  const billOpen = talkMouth === 'O' || talkMouth === 'grin' || talkMouth === 'laugh' ? 6 * u : talkMouth === 'o' ? 3.5 * u : 0;
  if (species === 'pig') {
    const sx = side ? hx + 49 * u : fx;
    const sy = hy + 9 * u;
    p.ell(sx, sy, side ? 13 * u : 16 * u, side ? 10 * u : 11 * u, muz, 3.2 * u);
    if (side) {
      p.ell(sx + 5 * u, sy - 1 * u, 2.3 * u, 4.2 * u, '#4a1d28', 0);
    } else {
      p.ell(sx - 5.5 * u, sy - 0.5 * u, 2.4 * u, 4.2 * u, '#4a1d28', 0);
      p.ell(sx + 5.5 * u, sy - 0.5 * u, 2.4 * u, 4.2 * u, '#4a1d28', 0);
    }
  } else if (species === 'monkey') {
    const ny = hy + 9 * u;
    if (side) {
      p.dot(hx + 41 * u, ny, 2.4 * u, INK);
    } else {
      p.dot(fx - 3.6 * u, ny, 2.2 * u, INK);
      p.dot(fx + 3.6 * u, ny, 2.2 * u, INK);
    }
  } else if (species === 'duck') {
    const billCol = o?.muzzle || '#f97316';
    if (side) {
      p.poly(
        [[hx + 38 * u, hy + 8 * u], [hx + 74 * u, hy + 12 * u], [hx + 72 * u, hy + 20 * u + billOpen], [hx + 38 * u, hy + 22 * u + billOpen * 0.5]],
        billCol,
        3.5 * u
      );
      if (billOpen > 0) {
        p.poly([[hx + 41 * u, hy + 15 * u], [hx + 71 * u, hy + 16 * u], [hx + 69 * u, hy + 18 * u + billOpen * 0.7], [hx + 41 * u, hy + 18 * u + billOpen * 0.5]], MOUTH, 0);
      }
      p.stroke([[hx + 40 * u, hy + 15 * u], [hx + 69 * u, hy + 16 * u]], 2.2 * u, INK);
    } else {
      p.ell(fx, hy + 15 * u + billOpen * 0.25, 19 * u, 10 * u + billOpen * 0.45, billCol, 3.4 * u);
      if (billOpen > 0) {
        p.ell(fx, hy + 16 * u + billOpen * 0.2, 13 * u, billOpen * 0.65, MOUTH, 2.0 * u);
      } else {
        p.stroke([[fx - 16 * u, hy + 15 * u], [fx + 16 * u, hy + 15 * u]], 2.4 * u, INK);
      }
    }
  } else if (species === 'cat' || species === 'rabbit') {
    const nx = side ? hx + 46 * u : fx;
    const ny = hy + 9 * u;
    p.poly([[nx - 4.5 * u, ny - 3 * u], [nx + 4.5 * u, ny - 3 * u], [nx, ny + 3.5 * u]], '#f472b6', 2.2 * u);
    if (side) {
      for (const wy of [-3, 1, 5]) p.stroke([[nx - 8 * u, ny + wy * u], [nx - 24 * u, ny + (wy * 2 - 2) * u]], 1.8 * u, INK);
    } else {
      for (const s of [-1, 1]) {
        for (const wy of [-3, 1, 5]) p.stroke([[nx + s * 14 * u, ny + wy * u], [nx + s * 30 * u, ny + (wy * 1.8 - 1) * u]], 1.8 * u, INK);
      }
    }
  } else if (species === 'dog' || species === 'bear' || species === 'fox' || species === 'lion') {
    const nx = side ? hx + 48 * u : fx;
    const ny = hy + 7 * u;
    p.ell(nx, ny, side ? 7.5 * u : 8.5 * u, 5.8 * u, '#241726', 0);
    p.dot(nx - 2.5 * u, ny - 2 * u, 2 * u, '#ffffff');
    p.stroke([[nx, ny + 5 * u], [nx, ny + 10 * u]], 2.4 * u, INK);
  } else if (species === 'frog') {
    if (side) {
      p.dot(hx + 43 * u, hy + 5 * u, 2 * u, '#1e4d1b');
    } else {
      p.dot(fx - 4.5 * u, hy + 5 * u, 2 * u, '#1e4d1b');
      p.dot(fx + 4.5 * u, hy + 5 * u, 2 * u, '#1e4d1b');
    }
  }
};

const FACE_TINT_MAP: Record<string, string> = {
  purple: '#9333ea',
  red: '#ef4444',
  crimson: '#dc2626',
  blue: '#60a5fa',
  green: '#4ade80',
  orange: '#fb923c',
};

export const resolveFaceSkin = (
  baseSkin: string,
  faceTint?: string,
  faceBrightness = 1.0
): string => {
  let col = baseSkin;
  if (faceTint && faceTint.trim()) {
    const key = faceTint.trim().toLowerCase();
    const target = FACE_TINT_MAP[key] || (key.startsWith('#') && /^#[0-9a-f]{6}$/i.test(key) ? key : '');
    if (target) {
      col = mix(baseSkin, target, 0.72);
    }
  }
  const brightness = clamp(Number.isFinite(faceBrightness) ? faceBrightness : TOON_SHORT_SPEC.faceBrightness, 0.7, 1.05);
  return Math.abs(brightness - 1) < 0.002 ? col : shade(col, brightness);
};

const drawSteamEars = (p: Pen, cx: number, cy: number, W: number, phase: number) => {
  const u = W / 100;
  const cycle = ((phase * 2.2) % 1 + 1) % 1;
  for (const dir of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      const t = (cycle + k * 0.48) % 1;
      const sx = cx + dir * (56 + t * 44) * u;
      const sy = cy - (2 + t * 28 + Math.sin(t * Math.PI) * 6) * u;
      const r = (9 + t * 14) * u;
      p.g.save();
      p.g.globalAlpha = Math.max(0.12, 1 - t * 0.88);
      p.ell(sx, sy, r * 1.15, r * 0.9, '#f8fafc', 2.4 * u);
      p.ell(sx + dir * r * 0.35, sy - r * 0.3, r * 0.72, r * 0.65, '#f1f5f9', 2.0 * u);
      p.g.restore();
    }
  }
};

const drawSweatDrop = (p: Pen, x: number, y: number, u: number, phase: number) => {
  const dropOffset = (((phase * 1.5) % 1) * 7) * u;
  const dy = y + dropOffset;
  p.poly(
    [
      [x, dy - 7 * u],
      [x + 4.5 * u, dy + 2 * u],
      [x, dy + 6.5 * u],
      [x - 4.5 * u, dy + 2 * u],
    ],
    '#7dd3fc',
    2.2 * u
  );
  p.dot(x - 1.3 * u, dy + 1.5 * u, 1.3 * u, '#ffffff');
};

export const faceFront = (
  p: Pen,
  cx: number,
  cy: number,
  W: number,
  expr: string,
  facing: number,
  look: number,
  lid: number,
  brim: boolean,
  skin: string,
  moustache?: string,
  stout = false,
  o?: CharacterOutfit,
  talkMouth?: string
) => {
  const u = W / 100;
  const F = FACE[expr] || FACE.neutral;
  const fx = cx + 7 * u * facing;
  const ex = (F.eye[0] === 'shock' ? 12 : 13) * u;
  const sp = o?.species;
  const ey = sp === 'frog' ? cy - 22 * u : sp === 'pig' ? cy - 5 * u : cy;
  animalFaceMask(p, sp, cx, cy, u, facing, false, o);
  for (const side of [-1, 1]) {
    const x = fx + side * ex;
    const kind = eyeKind(F.eye[(facing ? side === facing : side > 0) ? 1 : 0], lid);
    eye(p, kind, x, ey, u, side, look, sp === 'robot' ? '#38bdf8' : skin);
    const [dI, dO] = F.brow;
    const by = ey - (brim ? 17 : 20) * u;
    if (sp !== 'frog' && sp !== 'robot') {
      if (kind === 'shock' || kind === 'shockHalf') p.arc(x, by - 6 * u, 9 * u, 3 * u, 200, 340, 4 * u);
      else taper(p, [x - side * 8.5 * u, by + dI * u], [x + side * 8.5 * u, by + dO * u], 5 * u, 2.5 * u);
    }
  }
  const mx = cx + 8 * u * facing;
  const my = sp === 'pig' ? cy + 25 * u : cy + 21 * u;
  if (sp !== 'duck') {
    mouth(p, talkMouth || F.mouth, mx, my, u, sp === 'frog' ? 1.35 : 1);
  }
  animalSnout(p, sp, cx, cy, u, facing, false, o, talkMouth);
  if (moustache && (!sp || sp === 'human')) {
    for (const s of [-1, 1]) {
      taper(p, [mx + s * 1.5 * u, cy + 12.5 * u], [mx + s * (stout ? 19 : 15) * u, cy + (stout ? 10.5 : 15) * u], stout ? 5.5 * u : 4.5 * u, 1.6 * u, moustache);
    }
  }
  if (expr === 'nervous' || expr === 'worried' || expr === 'strain' || expr === 'afraid' || expr === 'scared') {
    p.ell(cx + 40 * u * (facing || 1), cy - 22 * u, 3.4 * u, 5.4 * u, '#9fd4ff', 2 * u);
  }
  if (o?.glasses && o.glasses !== 'none' && (!sp || sp === 'human')) {
    const col = '#1e2430';
    if (o.glasses === 'round') {
      for (const s of [-1, 1]) {
        p.ell(fx + s * ex, ey, 11.5 * u, 11.5 * u, null, 2.2 * u);
      }
      p.stroke([[fx - ex + 11 * u, ey], [fx + ex - 11 * u, ey]], 2 * u, col);
    } else if (o.glasses === 'aviator' || o.glasses === 'square') {
      for (const s of [-1, 1]) {
        const gx = fx + s * ex;
        p.poly(
          [[gx - 12 * u, ey - 8 * u], [gx + 12 * u, ey - 8 * u], [gx + 10 * u, ey + 9 * u], [gx - 10 * u, ey + 9 * u]],
          o.glasses === 'aviator' ? 'rgba(20, 28, 42, 0.72)' : null,
          2.2 * u
        );
      }
      p.stroke([[fx - ex + 12 * u, ey - 5 * u], [fx + ex - 12 * u, ey - 5 * u]], 2 * u, col);
    }
  }
};

export const faceSide = (
  p: Pen,
  hx: number,
  hy: number,
  W: number,
  expr: string,
  lid: number,
  brim: boolean,
  skin: string,
  moustache?: string,
  stout = false,
  o?: CharacterOutfit,
  talkMouth?: string
) => {
  const u = W / 100;
  const F = FACE[expr] || FACE.neutral;
  const sp = o?.species;
  const ex = hx + 27 * u;
  const ey = sp === 'frog' ? hy - 22 * u : sp === 'pig' ? hy - 4 * u : hy;
  animalFaceMask(p, sp, hx, hy, u, 1, true, o);
  const kind = eyeKind(F.eye[1], lid);
  eye(p, kind, ex, ey, u, 1, 0.6, sp === 'robot' ? '#38bdf8' : skin);
  const by = ey - (brim ? 17 : 20) * u;
  const [dI, dO] = F.brow;
  if (sp !== 'frog' && sp !== 'robot') {
    if (kind === 'shock' || kind === 'shockHalf') p.arc(ex, by - 6 * u, 9 * u, 3 * u, 200, 340, 4 * u);
    else taper(p, [ex + 8 * u, by + dI * u], [ex - 7 * u, by - u + dO * u], 5 * u, 2.5 * u);
  }
  if (!sp || sp === 'human') {
    p.stroke([[hx + 42.5 * u, hy + 1 * u], [hx + 47.5 * u, hy + 8 * u], [hx + 42.5 * u, hy + 10.5 * u]], 2.8 * u);
  }
  if (sp !== 'duck') {
    mouth(p, talkMouth || F.mouth, hx + 33 * u, sp === 'pig' ? hy + 25 * u : hy + 21 * u, u, 0.62);
  }
  animalSnout(p, sp, hx, hy, u, 1, true, o, talkMouth);
  if (moustache && (!sp || sp === 'human')) {
    taper(p, [hx + 41 * u, hy + 13.5 * u], [hx + 25 * u, hy + (stout ? 11.5 : 16) * u], stout ? 5.5 * u : 4.5 * u, 1.6 * u, moustache);
  }
  if (expr === 'nervous' || expr === 'worried' || expr === 'strain' || expr === 'afraid' || expr === 'scared') {
    p.ell(hx - 30 * u, hy - 24 * u, 3.4 * u, 5.4 * u, '#9fd4ff', 2 * u);
  }
  if (o?.glasses && o.glasses !== 'none' && (!sp || sp === 'human')) {
    p.ell(ex, ey, 10 * u, 10 * u, o.glasses === 'aviator' ? 'rgba(20, 28, 42, 0.72)' : null, 2.2 * u);
    p.stroke([[ex - 10 * u, ey], [hx - 8 * u, ey - 1 * u]], 2 * u, INK);
  }
};

const animalTail = (
  p: Pen,
  o: CharacterOutfit,
  hipY: number,
  tcx: number,
  T: BlobSpec,
  u: number,
  HH: number,
  side: boolean,
  phase: number
) => {
  const sp = o.species;
  if (!sp || sp === 'human' || sp === 'frog' || sp === 'robot') return;
  const wag = Math.sin(phase * Math.PI * 4);
  const bx = side ? tcx - 0.85 * T.a : tcx - 0.9 * T.a;
  const by = hipY - 0.04 * HH;
  const fur = o.skin || o.jacket || '#8b5a34';

  if (sp === 'pig') {
    const sx = side ? bx - 4 * u : tcx - 0.95 * T.a;
    const curl: Pt[] = [
      [sx + 4 * u, by],
      [sx - 10 * u, by - 4 * u],
      [sx - 15 * u, by - 16 * u],
      [sx - 6 * u, by - 22 * u],
      [sx + 2 * u, by - 14 * u],
      [sx - 8 * u, by - 9 * u],
      [sx - 22 * u, by - 22 * u],
    ];
    p.stroke(curl, 4.2 * u, INK);
    p.stroke(curl, 2.5 * u, o.ear || '#f28ca2');
  } else if (sp === 'monkey') {
    const pts: Pt[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const x = bx - t * (side ? 56 : 48) * u - Math.sin(t * Math.PI * 1.4) * (10 + 4 * wag) * u;
      const y = by - t * 0.55 * HH - Math.sin(t * Math.PI * 1.6) * 14 * u;
      pts.push([x, y]);
    }
    p.line(pts, fur, 5.2 * u, true);
  } else if (sp === 'cat' || sp === 'dog') {
    const pts: Pt[] = [
      [bx, by],
      [bx - 20 * u, by - (sp === 'cat' ? 18 : 10) * u + wag * 4 * u],
      [bx - 36 * u, by - (sp === 'cat' ? 46 : 30) * u + wag * 7 * u],
      [bx - 32 * u, by - (sp === 'cat' ? 62 : 40) * u + wag * 8 * u],
    ];
    p.line(pts, fur, sp === 'cat' ? 6.5 * u : 7.5 * u, true);
  } else if (sp === 'fox') {
    const pts: Pt[] = [
      [bx + 4 * u, by + 2 * u],
      [bx - 38 * u, by - 14 * u],
      [bx - 48 * u, by - 34 * u],
      [bx - 24 * u, by - 36 * u],
    ];
    p.poly(pts, fur, 4.5 * u);
    p.ell(bx - 42 * u, by - 28 * u, 9 * u, 7 * u, '#ffffff', 3 * u);
  } else if (sp === 'lion') {
    const pts: Pt[] = [[bx, by], [bx - 26 * u, by + 6 * u], [bx - 44 * u, by - 16 * u + wag * 5 * u]];
    p.line(pts, fur, 4.5 * u, true);
    p.ell(bx - 46 * u, by - 20 * u + wag * 5 * u, 8 * u, 6.5 * u, o.ear || '#92400e', 3 * u);
  } else if (sp === 'rabbit' || sp === 'bear') {
    p.ell(bx - 5 * u, by - 2 * u, 11 * u, 10 * u, sp === 'rabbit' ? '#ffffff' : fur, 3.8 * u);
  } else if (sp === 'duck') {
    p.poly([[bx + 4 * u, by], [bx - 20 * u, by - 14 * u], [bx - 12 * u, by + 6 * u]], fur, 3.8 * u);
  }
};

const animalHeadBehind = (
  p: Pen,
  o: CharacterOutfit,
  H: BlobSpec,
  cx: number,
  hc: number,
  light: number,
  thick: number,
  ow: number,
  side: boolean
) => {
  const sp = o.species;
  if (!sp || sp === 'human') return;
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const crown = hc - H.b;
  const earCol = o.ear || o.skin || '#f28ca2';
  const innerCol = o.muzzle || '#fbc7d2';

  if (sp === 'lion') {
    const maneCol = '#b45309';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      p.ell(cx + Math.cos(a) * H.a * 0.92, hc + Math.sin(a) * H.b * 0.95, H.a * 0.36, H.b * 0.36, maneCol, ow * 0.8);
    }
    p.ell(cx, hc, H.a * 1.15, H.b * 1.15, maneCol, 0);
  } else if (sp === 'monkey') {
    const sides = side ? [-1] : [-1, 1];
    for (const s of sides) {
      const ex = side ? cx - H.a * 0.65 : cx + s * (H.a + 8 * u);
      const ey = hc + 2 * u;
      p.ell(ex, ey, 18 * u, 20 * u, earCol, ow * 0.9);
      p.ell(ex + s * 2 * u, ey, 10 * u, 12 * u, innerCol, 0);
    }
  } else if (sp === 'bear') {
    const sides = side ? [-1, 0.35] : [-1, 1];
    for (const s of sides) {
      const ex = cx + s * H.a * 0.72;
      const ey = crown + 10 * u;
      p.ell(ex, ey, 15 * u, 15 * u, earCol, ow * 0.9);
      p.ell(ex, ey + 2 * u, 8 * u, 8 * u, innerCol, 0);
    }
  } else if (sp === 'pig') {
    const sides = side ? [-1] : [-1, 1];
    for (const s of sides) {
      const ex = side ? cx - H.a * 0.55 : cx + s * H.a * 0.65;
      const ey = crown + 12 * u;
      p.poly(
        [[ex - s * 10 * u, ey + 6 * u], [ex + s * 18 * u, ey - 18 * u], [ex + s * 14 * u, ey + 14 * u]],
        earCol,
        ow * 0.85
      );
      p.poly(
        [[ex - s * 4 * u, ey + 5 * u], [ex + s * 13 * u, ey - 10 * u], [ex + s * 10 * u, ey + 9 * u]],
        '#d96b85',
        0
      );
    }
  } else if (sp === 'cat' || sp === 'fox') {
    const sides = side ? [-0.55, 0.3] : [-1, 1];
    for (const s of sides) {
      const bx = cx + s * H.a * 0.55;
      const tipX = cx + s * H.a * 0.85;
      const by = crown + 16 * u;
      p.poly([[bx - 13 * u, by], [tipX, crown - 22 * u], [bx + 13 * u, by]], earCol, ow * 0.9);
      p.poly([[bx - 7 * u, by - 2 * u], [tipX, crown - 14 * u], [bx + 7 * u, by - 2 * u]], sp === 'fox' ? '#fff7ed' : '#f9a8d4', 0);
    }
  } else if (sp === 'rabbit') {
    const sides = side ? [-0.35, 0.25] : [-1, 1];
    for (const s of sides) {
      const ex = cx + s * H.a * 0.42;
      const ey = crown - 24 * u;
      p.ell(ex, ey, 11 * u, 36 * u, earCol, ow * 0.9, 0, 360, s * 10);
      p.ell(ex, ey, 5.5 * u, 24 * u, '#f9a8d4', 0, 0, 360, s * 10);
    }
  } else if (sp === 'dog') {
    const sides = side ? [-1] : [-1, 1];
    for (const s of sides) {
      const ex = side ? cx - H.a * 0.45 : cx + s * (H.a + 2 * u);
      const ey = hc + 12 * u;
      p.ell(ex, ey, 12 * u, 26 * u, earCol, ow * 0.9, 0, 360, s * 12);
    }
  } else if (sp === 'frog') {
    const sides = side ? [0.42] : [-1, 1];
    for (const s of sides) {
      const ex = side ? cx + 24 * u : cx + s * 16 * u;
      const ey = crown + 4 * u;
      p.ell(ex, ey, 15 * u, 15 * u, earCol, ow * 0.9);
    }
  } else if (sp === 'robot') {
    p.stroke([[cx, crown + 4 * u], [cx, crown - 26 * u]], 4 * u, INK);
    p.ell(cx, crown - 28 * u, 7 * u, 7 * u, '#f43f5e', ow * 0.7);
  }
  void light;
  void thick;
};

const BONNET = '#e9cf8f';
const BONNET_BRIM = '#d6b46a';

const hatBehind = (p: Pen, o: CharacterOutfit, H: BlobSpec, cx: number, hc: number, light: number, thick: number, ow: number, side: boolean) => {
  if (o.hat === 'bonnet') {
    const bb = blobPts(cx - (side ? 12 : 0) * (H.a / 50), hc - 0.07 * 2 * H.b, { ...H, a: H.a * 1.17, b: H.b * 1.13, asym: 0, egg: 0.04, seed: H.seed + 3 });
    p.shadedFill(bb, BONNET, mul(BONNET, SH_CLOTH), light, H.a * 1.17);
    p.inkRing(bb, ow * 0.85, thick);
  } else if (o.hat === 'long_hair') {
    const col = o.hair || o.hairCol || '#33221c';
    const W = 2 * H.a;
    const u = W / 100;
    if (side) {
      const bb = blobPts(cx - 24 * u, hc + 0.55 * H.b, { ...H, a: H.a * 0.65, b: H.b * 1.28, asym: -0.1, egg: -0.15, seed: H.seed + 5 });
      p.shadedFill(bb, col, mul(col, SH_FELT), light, H.a * 0.65);
      p.inkRing(bb, ow * 0.85, thick);
    } else {
      // Smooth left & right hair curtains draping past cheeks/ears toward shoulders without covering the chin
      for (const s of [-1, 1]) {
        const lock: Pt[] = [
          [cx + s * 0.42 * H.a, hc - 0.72 * H.b],
          [cx + s * 1.12 * H.a, hc - 0.25 * H.b],
          [cx + s * 1.24 * H.a, hc + 1.05 * H.b],
          [cx + s * 1.14 * H.a, hc + 1.68 * H.b],
          [cx + s * 0.62 * H.a, hc + 1.62 * H.b],
          [cx + s * 0.58 * H.a, hc + 0.55 * H.b],
        ];
        p.shadedFill(lock, col, mul(col, SH_FELT), light, H.a * 0.55);
        p.inkRing(lock, ow * 0.85, thick);
      }
    }
  }
};

const hatOn = (p: Pen, o: CharacterOutfit, hp: Pt[], H: BlobSpec, cx: number, hc: number, light: number, seed: number, facing: number, side: boolean) => {
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const crown = hc - H.b;
  const ow = 0.85 * 5 * u;
  const a = H.rot + rad(4 * (rnd(seed, 20) - 0.5));
  const R = (pts: Pt[]) => rotPts(pts, a, cx, hc);
  const sag = (yb: number, wb: number): Pt[] => {
    const base: Pt[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      base.push([cx + wb * (2 * t - 1), yb + 3 * u * (1 - (2 * t - 1) ** 2)]);
    }
    return base;
  };
  if (o.hat === 'shako' || o.hat === 'shako_tall') {
    const tall = o.hat === 'shako_tall';
    const yb = crown + 0.25 * HH;
    const ht = (tall ? 0.66 : 0.56) * HH;
    const wb = 46 * u;
    const wt = 52 * u;
    const body = R([...sag(yb, wb).reverse(), [cx - wt, yb - ht], [cx + wt, yb - ht]]);
    p.shadedFill(body, '#3a3d47', '#24262d', light, wt, 0.4);
    if (tall) p.clip(body, () => p.band(R([[cx - wt - 5 * u, yb - ht + 0.07 * HH], [cx + wt + 5 * u, yb - ht + 0.07 * HH]]), '#e8c45a', 0.06 * HH, 1.5 * u));
    p.poly(body, null, ow);
    const deg = (a * 180) / Math.PI;
    if (side) {
      p.poly(R([[cx + 36 * u, yb - 1 * u], [cx + 60 * u, yb + 8 * u], [cx + 34 * u, yb + 6 * u]]), '#16171b', 2.5 * u);
      const [tx, ty] = R([[cx + 24 * u, yb - ht - 6 * u]])[0];
      p.ell(tx, ty, 7 * u, 7 * u, '#2b7a4b', 2.5 * u);
    } else {
      const [px, py] = R([[cx + 3 * u * facing, yb + 3 * u]])[0];
      p.ell(px, py, 34 * u, 0.045 * HH, '#16171b', 2.5 * u, 0, 180, deg);
      const [bx, by] = R([[cx, yb - 0.45 * ht]])[0];
      p.ell(bx, by, 7 * u, 6 * u, tall ? '#e8c45a' : '#c9ccd2', 2 * u, 0, 360, deg);
      p.arc(bx, by, 3.5 * u, 2.8 * u, 200, 500, 1.6 * u);
      const [tx, ty] = R([[cx, yb - ht - 6 * u]])[0];
      p.ell(tx, ty, 7 * u, 7 * u, '#2b7a4b', 2.5 * u);
    }
  } else if (o.hat === 'cap' || o.hat === 'hair' || o.hat === 'long_hair') {
    const isHair = o.hat === 'hair' || o.hat === 'long_hair';
    const cut = crown + (o.hat === 'cap' ? 0.3 : 0.31) * HH;
    const keep = (x: number, y: number) => y < cut || (side && isHair && x < cx - 6 * u && y < hc + 0.42 * H.b);
    const n = hp.length;
    const startIdx = Math.max(0, hp.findIndex(([x, y], i) => keep(x, y) && !keep(hp[(i + n - 1) % n][0], hp[(i + n - 1) % n][1])));
    const arc = [...hp.slice(startIdx), ...hp.slice(0, startIdx)]
      .filter(([x, y]) => keep(x, y))
      .map(([x, y]): Pt => [cx + (x - cx) * 1.03, hc + (y - hc) * 1.03]);
    if (arc.length < 3) return;
    if (isHair) {
      const [x0, y0] = arc[arc.length - 1];
      const [x1, y1] = arc[0];
      for (let i = 1; i < 6; i++) arc.push([x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * i) / 6 + (i % 2 ? 2 * u : 0)]);
    }
    const col = (o.hat === 'cap' ? o.cap : o.hair || o.hairCol) || '#33221c';
    p.shadedFill(arc, col, mul(col, SH_FELT), light, H.a, 0.35);
    p.poly(arc, null, ow);
    if (isHair) {
      const s = side ? -1 : facing || 1;
      p.stroke([[cx + s * 10 * u, cut - 30 * u], [cx + s * 2 * u, cut - 12 * u]], 1.2 * u);
    }
    if (o.hat === 'cap') {
      const deg = (a * 180) / Math.PI;
      if (side) p.poly(R([[cx + 40 * u, cut - 2 * u], [cx + 74 * u, cut + 4 * u], [cx + 40 * u, cut + 6 * u]]), shade(col, 0.8), ow);
      else {
        const s = facing || (rnd(seed, 21) < 0.5 ? -1 : 1);
        const [px, py] = R([[cx + s * 4 * u, cut + 1.5 * u]])[0];
        p.ell(px, py, 32 * u, 0.06 * HH, shade(col, 0.8), ow, 0, 180, deg);
      }
    }
  } else if (o.hat === 'tophat') {
    const yb = crown + 0.22 * HH;
    const ht = 0.8 * HH;
    const wb = 0.31 * W;
    const wt = 0.33 * W;
    const col = '#2e2a36';
    const body = R([...sag(yb, wb).reverse(), [cx - wt, yb - ht], [cx + wt, yb - ht]]);
    p.shadedFill(body, col, mul(col, SH_FELT), light, wt, 0.4);
    p.clip(body, () => p.band(R([[cx - wt - 4 * u, yb - 0.13 * HH], [cx + wt + 4 * u, yb - 0.13 * HH]]), shade(o.jacket || '#3f6fb5', 0.9), 0.14 * HH, 0.8 * u));
    p.poly(body, null, ow);
    const [bx, by] = R([[cx, yb + 1 * u]])[0];
    p.ell(bx, by, 0.45 * W, 0.05 * HH, '#1d1b22', ow, 0, 360, (a * 180) / Math.PI);
  } else if (o.hat === 'crown') {
    const yb = crown + 0.18 * HH;
    const wb = 0.36 * W;
    const ht = 0.36 * HH;
    const body = R([
      ...sag(yb, wb),
      [cx + wb * 0.95, yb - ht],
      [cx + wb * 0.5, yb - ht * 0.45],
      [cx, yb - ht * 1.12],
      [cx - wb * 0.5, yb - ht * 0.45],
      [cx - wb * 0.95, yb - ht],
    ]);
    p.shadedFill(body, '#f2c138', '#c68c1a', light, wb, 0.4);
    p.poly(body, null, ow);
    for (const [gx, col] of [[-wb * 0.5, '#d63e4a'], [0, '#3a88d8'], [wb * 0.5, '#3cb56a']] as [number, string][]) {
      const [px, py] = R([[cx + gx, yb - ht * 0.28]])[0];
      p.dot(px, py, 3.6 * u, col);
    }
  } else if (o.hat === 'chef') {
    const yb = crown + 0.2 * HH;
    const wb = 0.34 * W;
    const ht = 0.44 * HH;
    const puff = R([
      [cx - wb * 1.15, yb - ht * 0.65],
      [cx - wb * 0.65, yb - ht * 1.35],
      [cx, yb - ht * 1.48],
      [cx + wb * 0.65, yb - ht * 1.35],
      [cx + wb * 1.15, yb - ht * 0.65],
      [cx + wb, yb - ht * 0.3],
      [cx - wb, yb - ht * 0.3],
    ]);
    p.shadedFill(puff, '#f7f5f0', '#dcd7cc', light, wb * 1.1, 0.3);
    p.poly(puff, null, ow);
    const band = R([...sag(yb, wb).reverse(), [cx - wb, yb - ht * 0.36], [cx + wb, yb - ht * 0.36]]);
    p.shadedFill(band, '#ffffff', '#e4dfd4', light, wb, 0.3);
    p.poly(band, null, ow);
  } else if (o.hat === 'bonnet') {
    const [bx, by] = R([[cx + (side ? 6 * u : 0), crown + 0.16 * HH]])[0];
    p.arc(bx, by, 0.5 * W, 0.2 * HH, 200, 340, 7 * u, BONNET_BRIM);
    p.arc(bx, by, 0.5 * W + 3.5 * u, 0.2 * HH + 3.5 * u, 200, 340, 1.2 * u);
    const cy = hc + H.b * 0.98;
    p.stroke([[cx - 14 * u, cy - 4 * u], [cx, cy + 2 * u], [cx + 14 * u, cy - 4 * u]], 2 * u, BONNET_BRIM);
  } else if (o.hat === 'stetson' || o.hat === 'fedora' || o.hat === 'straw_hat') {
    const yb = crown + 0.24 * HH;
    const ht = o.hat === 'stetson' ? 0.54 * HH : 0.42 * HH;
    const wb = 0.44 * W;
    const wt = o.hat === 'stetson' ? 0.31 * W : 0.34 * W;
    const col = o.cap || (o.hat === 'stetson' ? '#7c6244' : o.hat === 'straw_hat' ? '#e6cb7a' : '#262936');
    const brimW = o.hat === 'stetson' ? 0.72 * W : o.hat === 'straw_hat' ? 0.68 * W : 0.56 * W;
    const hatBody = R([
      ...sag(yb, wb).reverse(),
      [cx - wt, yb - ht * 0.88],
      [cx - wt * 0.42, yb - ht * 1.04],
      [cx, yb - ht * 0.86],
      [cx + wt * 0.42, yb - ht * 1.04],
      [cx + wt, yb - ht * 0.88],
    ]);
    p.shadedFill(hatBody, col, mul(col, SH_FELT), light, wb, 0.35);
    p.clip(hatBody, () => p.band(R([[cx - wb - 5 * u, yb - 5 * u], [cx + wb + 5 * u, yb - 5 * u]]), shade(col, 0.55), 8 * u, 1.2 * u));
    p.poly(hatBody, null, ow);
    const [bx, by] = R([[cx + (side ? 6 * u : 0), yb + 2 * u]])[0];
    p.ell(bx, by, brimW, 0.085 * HH, shade(col, 0.84), ow, 0, 360, (a * 180) / Math.PI);
  } else if (o.hat === 'kepi' || o.hat === 'flat_cap') {
    const yb = crown + 0.28 * HH;
    const ht = 0.32 * HH;
    const wb = 0.48 * W;
    const wt = 0.42 * W;
    const col = o.cap || (o.hat === 'kepi' ? '#253c6b' : '#57534e');
    const hatBody = R([...sag(yb, wb).reverse(), [cx - wt, yb - ht], [cx + wt, yb - ht * 0.92]]);
    p.shadedFill(hatBody, col, mul(col, SH_FELT), light, wb, 0.35);
    p.poly(hatBody, null, ow);
    const deg = (a * 180) / Math.PI;
    if (side) {
      p.poly(R([[cx + 38 * u, yb - 1 * u], [cx + 72 * u, yb + 5 * u], [cx + 36 * u, yb + 6 * u]]), '#16171b', ow * 0.8);
    } else {
      const [px, py] = R([[cx + 3 * u * facing, yb + 2 * u]])[0];
      p.ell(px, py, 34 * u, 0.055 * HH, '#16171b', ow * 0.8, 0, 180, deg);
    }
  } else if (o.hat === 'helmet' || o.hat === 'pickelhaube') {
    const cut = crown + 0.32 * HH;
    const n = hp.length;
    const keep = (_x: number, y: number) => y < cut;
    const startIdx = Math.max(0, hp.findIndex(([x, y], i) => keep(x, y) && !keep(hp[(i + n - 1) % n][0], hp[(i + n - 1) % n][1])));
    const arc = [...hp.slice(startIdx), ...hp.slice(0, startIdx)]
      .filter(([x, y]) => keep(x, y))
      .map(([x, y]): Pt => [cx + (x - cx) * 1.12, hc + (y - hc) * 1.12 - 3 * u]);
    if (arc.length > 2) {
      const col = o.hat === 'pickelhaube' ? '#27272a' : o.cap || '#4b5563';
      p.shadedFill(arc, col, mul(col, SH_FELT), light, H.a * 1.1, 0.4);
      p.poly(arc, null, ow);
      if (o.hat === 'pickelhaube') {
        const sx = cx + (side ? -2 * u : 0);
        const sy = crown - 6 * u;
        p.poly([[sx - 10 * u, sy + 6 * u], [sx, sy - 30 * u], [sx + 10 * u, sy + 6 * u]], '#eab308', 2.4 * u);
      }
    }
  }
};

export const BUILD = {
  adult: { a: 118, torso: 1.1, legs: 1.4, tw: 0.8 },
  stout: { a: 118, torso: 1.15, legs: 1.32, tw: 0.92 },
  kid: { a: 112, torso: 0.85, legs: 1.0, tw: 0.72 },
};

const footStroke = (p: Pen, a: Pt, b: Pt, w: number, col: string) => {
  if (col !== INK) p.stroke([a, b], w + 3, INK);
  p.stroke([a, b], w, col);
};

export interface BodyFrontOpts {
  phase?: number;
  expr?: ExpressionId | string;
  mode?: string;
  look?: number;
  blink?: boolean | number;
  lift?: number;
  stride?: number;
  bob?: number;
  prop?: string | [string, number] | null;
  tilt?: number;
  headTilt?: number;
  wave?: number;
  light?: number;
  facing?: number;
  seed?: number;
  armL?: string;
  armR?: string;
  swirl?: number;
  hammer?: string | null;
  pot?: boolean;
  flash?: boolean;
  action?: string;
  aimSlope?: number;
  talkMouth?: string;
  faceTint?: string;
  faceBrightness?: number;
  steamEars?: boolean;
  sweatDrop?: boolean;
  hasCarriedObject?: boolean;
}

const drawPigLeg = (
  p: Pen,
  hip: Pt,
  ank: Pt,
  knee: Pt,
  topW: number,
  botW: number,
  legCol: string,
  hoofCol: string,
  pitch = 0,
  u = 1.9
) => {
  const seg = (a: Pt, b: Pt, wa: number, wb: number): Pt[] => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    const nx = -dy / l;
    const ny = dx / l;
    return [
      [a[0] + (nx * wa) / 2, a[1] + (ny * wa) / 2],
      [b[0] + (nx * wb) / 2, b[1] + (ny * wb) / 2],
      [b[0] - (nx * wb) / 2, b[1] - (ny * wb) / 2],
      [a[0] - (nx * wa) / 2, a[1] - (ny * wa) / 2],
    ];
  };
  const midW = topW * 0.72 + botW * 0.28;
  const upper = seg(hip, knee, topW, midW);
  const lower = seg(knee, ank, midW * 0.96, botW);
  const legPoly: Pt[] = [upper[0], knee, lower[1], lower[2], lower[3], upper[2], upper[3]];
  p.poly(
    [
      [hip[0] + (upper[0][0] - hip[0]), hip[1] + (upper[0][1] - hip[1])],
      [knee[0] + (upper[1][0] - knee[0]), knee[1] + (upper[1][1] - knee[1])],
      lower[1],
      lower[2],
      [knee[0] + (lower[3][0] - knee[0]), knee[1] + (lower[3][1] - knee[1])],
      upper[3],
    ],
    legCol,
    3.6 * u
  );
  void legPoly;
  p.dot(hip[0], hip[1], topW * 0.44, legCol);
  // Cloven pig hoof
  const hw = botW * 0.62;
  const hh = 8.5 * u;
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  const hp = (dx: number, dy: number): Pt => [ank[0] + dx * c - dy * s, ank[1] + dx * s + dy * c];
  p.poly([hp(-hw * 0.85, -2), hp(hw * 0.85, -2), hp(hw * 1.1, hh), hp(0.8 * u, hh), hp(0, hh - 3 * u), hp(-0.8 * u, hh), hp(-hw, hh)], hoofCol, 3.0 * u);
};

const drawPigFront = (p: Pen, o: CharacterOutfit, opts: BodyFrontOpts = {}) => {
  const {
    phase = 0,
    expr = 'neutral',
    mode = 'march',
    look = 0,
    blink = false,
    lift = 42,
    tilt = 0,
    headTilt = 0,
    light = DEF_LIGHT,
    facing = 0,
    seed = 1,
    talkMouth,
  } = opts;
  const skin = o.skin ?? '#f7b0be';
  const bodyCol = o.jacket && o.jacket !== skin ? o.jacket : skin;
  const bellyCol = o.belly || '#fad4dc';
  const farCol = shade(skin, 0.76);
  const hoofCol = o.boots || '#8b4558';
  const farHoofCol = shade(hoofCol, 0.78);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H: BlobSpec = { ...headBlob(seed, 98, facing), rot: 0 };
  const W = 2 * H.a;
  const u = W / 100;
  const thick = thickAngle(light);
  const ow = 4.6 * u;
  const sole = 975;
  const isRun = mode === 'run';
  const isWalky = mode === 'march' || mode === 'walk' || mode === 'stroll' || isRun;
  const stepLift = isWalky ? (isRun ? lift * 1.35 : mode === 'march' ? lift * 1.05 : mode === 'stroll' ? lift * 0.55 : lift * 0.78) : 0;
  const bob = isWalky ? -(isRun ? 14 : 8) * Math.abs(Math.sin(two * 2 * phase)) : 0;
  const sway = isWalky ? (isRun ? 3.4 : 2.2) * Math.sin(two * phase) : 0;
  const A = tilt + sway;

  const legLift = (ph: number, k = 1) => (isWalky ? Math.max(0, Math.sin(two * (phase + ph))) * stepLift * k : 0);

  p.rot = null;
  // 1. Rear pair of legs behind barrel torso (wider stance & slightly higher horizon)
  const rearAnkBase = sole - 26;
  const bodyY = mode === 'sit' ? 792 : mode === 'fall' ? 718 : 744 + bob;
  for (const [side, ph] of [[-1, 0.58], [1, 0.08]] as [number, number][]) {
    const up = mode === 'fall' ? 28 : legLift(ph, 0.8);
    const hx = 300 + side * 66;
    const hy = bodyY + 12;
    const fx = 300 + side * 78;
    const fy = (mode === 'sit' ? sole - 20 : rearAnkBase) - up;
    const kx = (hx + fx) / 2 + side * (6 + up * 0.15);
    const ky = (hy + fy) / 2 - up * 0.12;
    drawPigLeg(p, [hx, hy], [fx, fy], [kx, ky], 30, 19, farCol, farHoofCol, 0, u);
  }

  // 2. Tail peeking gently above left hip in front view
  if (mode !== 'sit') {
    const wag = Math.sin(phase * Math.PI * 4) * 3;
    const tx = 300 - 98;
    const ty = bodyY - 22 + wag;
    const curl: Pt[] = [[tx + 8, ty + 8], [tx - 10, ty + 2], [tx - 16, ty - 10], [tx - 6, ty - 16], [tx + 2, ty - 9], [tx - 14, ty - 18]];
    p.stroke(curl, 7.5, INK);
    p.stroke(curl, 4.2, o.ear || '#f28ca2');
  }

  // 3. Plump rounded quadruped torso
  p.rot = A ? [rad(A), 300, bodyY] : null;
  const T: BlobSpec = { a: 112, b: 86, nTop: 2.0, nBot: 2.4, egg: 0.14, asym: 0.03 * facing, rot: 0, noise: 0.006, seed: seed + 7 };
  const tcx = 300 + 3 * facing;
  const tp = blobPts(tcx, bodyY, T);
  p.gradFill(tp, bodyCol, mul(bodyCol, SH_CLOTH), light);
  p.clip(tp, () => {
    p.ell(tcx + 4 * facing, bodyY + 26, T.a * 0.66, T.b * 0.66, bellyCol, 0);
  });
  p.inkRing(tp, ow, thick);

  // 4. Front pair of legs anchored to chest in foreground, hooves touching sole = 975
  const frontAnkBase = sole - 16;
  for (const [side, ph] of [[-1, 0], [1, 0.5]] as [number, number][]) {
    const up = mode === 'fall' ? 38 : legLift(ph, 1);
    const hx = tcx + side * 42;
    const hy = bodyY + 42;
    const fx = 300 + side * (mode === 'fall' ? 58 : 44);
    const fy = (mode === 'sit' ? sole - 16 : frontAnkBase) - up;
    const kx = (hx + fx) / 2 + side * (2 + up * 0.12);
    const ky = (hy + fy) / 2 - up * 0.1;
    drawPigLeg(p, [hx, hy], [fx, fy], [kx, ky], 32, 20, skin, hoofCol, 0, u);
  }

  // 5. Pig head centered forward/low on chest (no human neck gap)
  const hc = mode === 'sit' ? 635 : mode === 'fall' ? 600 : 614 + bob;
  const [cpx, cpy] = rotAbout([300, hc + H.b * 0.7], rad(A), [300, bodyY]);
  const Ah = A + headTilt;
  p.rot = Ah ? [rad(Ah), 300, hc + H.b * 0.7, cpx - 300, cpy - (hc + H.b * 0.7)] : null;
  animalHeadBehind(p, o, H, 300, hc, light, thick, ow, false);
  const hp = blobPts(300, hc, H);
  p.shadedFill(hp, skin, mul(skin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  hatOn(p, o, hp, H, 300, hc, light, seed, facing, false);
  const brim = !!o.hat && o.hat !== 'none' && o.hat !== 'hair' && o.hat !== 'long_hair' && o.hat !== 'bonnet' && o.hat !== 'cap';
  faceFront(p, 300, hc, W, expr, facing, look, lid, brim, skin, o.moustache, false, o, talkMouth);
  p.rot = null;
};

const drawPigSide = (p: Pen, o: CharacterOutfit, opts: BodySideOpts = {}) => {
  const { phase = 0, expr = 'neutral', mode = 'walk', blink = false, stride = 1, light = DEF_LIGHT, seed = 1, talkMouth } = opts;
  const skin = o.skin ?? '#f7b0be';
  const bodyCol = o.jacket && o.jacket !== skin ? o.jacket : skin;
  const bellyCol = o.belly || '#fad4dc';
  const farCol = shade(skin, 0.76);
  const hoofCol = o.boots || '#8b4558';
  const farHoofCol = shade(hoofCol, 0.78);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H: BlobSpec = { ...headBlob(seed, 94, 1), asym: 0.1, rot: rad(2) };
  const W = 2 * H.a;
  const u = W / 100;
  const thick = thickAngle(light);
  const ow = 4.6 * u;
  const sole = 975;
  const ankY = sole - 16;

  if (mode === 'sit') {
    // Haunches down at sole, torso angled up, front legs braced forward
    drawPigLeg(p, [202, 855], [272, ankY], [250, 916], 34, 20, farCol, farHoofCol, 0, u);
    drawPigLeg(p, [310, 816], [336, ankY], [326, 892], 32, 20, farCol, farHoofCol, 0, u);

    const wag = Math.sin(phase * Math.PI * 4) * 3;
    const curl: Pt[] = [[164, 835], [142, 824 + wag], [136, 808 + wag], [148, 800 + wag], [156, 812 + wag], [134, 796 + wag]];
    p.stroke(curl, 7.5, INK);
    p.stroke(curl, 4.2, o.ear || '#f28ca2');

    const T: BlobSpec = { a: 120, b: 78, nTop: 2.0, nBot: 2.2, egg: -0.06, asym: 0.05, rot: rad(-28), noise: 0.006, seed: seed + 7 };
    const tp = blobPts(268, 792, T);
    p.gradFill(tp, bodyCol, mul(bodyCol, SH_CLOTH), light);
    p.clip(tp, () => p.ell(286, 818, 88, 48, bellyCol, 0, 0, 360, -28));
    p.inkRing(tp, ow, thick);

    drawPigLeg(p, [214, 868], [292, ankY], [268, 922], 36, 20, skin, hoofCol, 0, u);
    drawPigLeg(p, [328, 804], [358, ankY], [344, 886], 34, 20, skin, hoofCol, 0, u);

    const hx = 360;
    const hy = 612;
    animalHeadBehind(p, o, H, hx, hy, light, thick, ow, true);
    const hp = blobPts(hx, hy, H);
    p.shadedFill(hp, skin, mul(skin, SH_SKIN), light, H.a);
    p.inkRing(hp, ow, thick);
    hatOn(p, o, hp, H, hx, hy, light, seed, 1, true);
    faceSide(p, hx, hy, W, expr, lid, false, skin, o.moustache, false, o, talkMouth);
    p.rot = null;
    return;
  }

  const isRun = mode === 'run';
  const isWalky = mode === 'march' || mode === 'walk' || mode === 'stroll' || isRun;
  const S = isWalky ? (isRun ? 148 : mode === 'march' ? 128 : mode === 'stroll' ? 92 : 112) * stride : 0;
  const liftH = isWalky ? (isRun ? 44 : mode === 'march' ? 38 : mode === 'stroll' ? 22 : 30) : 0;
  const st = (ph: number, baseX: number) => {
    if (!isWalky) return { x: baseX, y: ankY, pitch: 0, lift: 0 };
    const c = (((phase + ph) % 1) + 1) % 1;
    const stanceFrac = isRun ? 0.44 : 0.56;
    if (c < stanceFrac) {
      const s = c / stanceFrac;
      return { x: baseX + S / 2 - S * s, y: ankY, pitch: 0, lift: 0 };
    }
    const s = (c - stanceFrac) / (1 - stanceFrac);
    const xOff = -S / 2 + S * s - (S / Math.PI) * Math.sin(2 * Math.PI * s) * 0.25;
    const h = liftH * Math.sin(Math.PI * s);
    return { x: baseX + xOff, y: ankY - h, pitch: rad((isRun ? 30 : 20) * Math.sin(Math.PI * s)), lift: h };
  };

  const bob = mode === 'fall' ? -56 : isRun ? -15 * Math.abs(Math.sin(two * phase)) : isWalky ? -8 * Math.abs(Math.sin(two * 2 * phase)) : 0;
  const bodyY = 716 + bob;
  const tcx = 264;
  const bodyTilt = mode === 'fall' ? 18 : isRun ? 5.5 * Math.cos(two * phase) - 2 : isWalky ? 2.5 * Math.cos(two * phase) : 0;

  // 4-leg quadruped gait: diagonal pairs (near-front + far-hind, far-front + near-hind)
  const farHind = st(0.08, isWalky ? 192 : 178);
  const farFront = st(0.5, isWalky ? 338 : 326);
  const nearHind = st(0.58, isWalky ? 196 : 210);
  const nearFront = st(0.0, isWalky ? 344 : 356);

  const fallY = mode === 'fall' ? -38 : 0;
  // 1. Far legs (behind barrel)
  drawPigLeg(
    p,
    [188, bodyY + 42],
    [farHind.x - (mode === 'fall' ? 28 : 0), farHind.y + fallY],
    [(188 + farHind.x) / 2 + 12, (bodyY + 42 + farHind.y + fallY) / 2],
    34,
    20,
    farCol,
    farHoofCol,
    farHind.pitch,
    u
  );
  drawPigLeg(
    p,
    [336, bodyY + 42],
    [farFront.x + (mode === 'fall' ? 22 : 0), farFront.y + fallY],
    [(336 + farFront.x) / 2 - (4 + farFront.lift * 0.25), (bodyY + 42 + farFront.y + fallY) / 2],
    32,
    19,
    farCol,
    farHoofCol,
    farFront.pitch,
    u
  );

  // 2. Curly tail at rear of torso
  p.rot = bodyTilt ? [rad(bodyTilt), tcx, bodyY] : null;
  const wag = Math.sin(phase * Math.PI * 4) * 5;
  const tx = tcx - 118;
  const ty = bodyY - 12 + wag;
  const curl: Pt[] = [
    [tx + 8, ty + 4],
    [tx - 12, ty - 2],
    [tx - 20, ty - 16],
    [tx - 8, ty - 24],
    [tx + 2, ty - 14],
    [tx - 10, ty - 8],
    [tx - 28, ty - 22],
  ];
  p.stroke(curl, 8, INK);
  p.stroke(curl, 4.5, o.ear || '#f28ca2');

  // 3. Plump horizontal quadruped pig torso
  const T: BlobSpec = { a: 128, b: 78, nTop: 2.0, nBot: 2.2, egg: -0.05, asym: 0.05, rot: 0, noise: 0.006, seed: seed + 7 };
  const tp = blobPts(tcx, bodyY, T);
  p.gradFill(tp, bodyCol, mul(bodyCol, SH_CLOTH), light);
  p.clip(tp, () => {
    p.ell(tcx + 10, bodyY + 34, T.a * 0.72, T.b * 0.56, bellyCol, 0);
  });
  p.inkRing(tp, ow, thick);

  // 4. Near legs (in foreground shoulder & thigh)
  p.rot = null;
  drawPigLeg(
    p,
    [200, bodyY + 40],
    [nearHind.x - (mode === 'fall' ? 18 : 0), nearHind.y + fallY],
    [(200 + nearHind.x) / 2 + 12, (bodyY + 40 + nearHind.y + fallY) / 2],
    36,
    20,
    skin,
    hoofCol,
    nearHind.pitch,
    u
  );
  drawPigLeg(
    p,
    [346, bodyY + 40],
    [nearFront.x + (mode === 'fall' ? 30 : 0), nearFront.y + fallY],
    [(346 + nearFront.x) / 2 - (4 + nearFront.lift * 0.25), (bodyY + 40 + nearFront.y + fallY) / 2],
    34,
    20,
    skin,
    hoofCol,
    nearFront.pitch,
    u
  );

  // 5. Pig head tucked forward at chest/shoulder
  const hx = 382;
  const hy = 618 + bob * 1.1;
  const headRot = bodyTilt * 0.6 + (isWalky ? 2.5 * Math.sin(two * 2 * phase) : 0);
  p.rot = headRot ? [rad(headRot), 350, 675 + bob] : null;
  animalHeadBehind(p, o, H, hx, hy, light, thick, ow, true);
  const hp = blobPts(hx, hy, H);
  p.shadedFill(hp, skin, mul(skin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  hatOn(p, o, hp, H, hx, hy, light, seed, 1, true);
  const brim = !!o.hat && o.hat !== 'none' && o.hat !== 'hair' && o.hat !== 'long_hair' && o.hat !== 'bonnet' && o.hat !== 'cap';
  faceSide(p, hx, hy, W, expr, lid, brim, skin, o.moustache, false, o, talkMouth);
  p.rot = null;
};

export const bodyFront = (p: Pen, o: CharacterOutfit, opts: BodyFrontOpts = {}) => {
  if (o.species === 'pig') {
    drawPigFront(p, o, opts);
    return;
  }
  const {
    phase = 0,
    expr = 'neutral',
    mode = 'march',
    look = 0,
    blink = false,
    lift = 60,
    prop = null,
    tilt = 0,
    headTilt = 0,
    bob: extraBob = 0,
    wave,
    light = DEF_LIGHT,
    facing = 0,
    seed = 1,
    armL,
    armR,
    swirl = -1,
    hammer = null,
    pot = false,
    action,
    aimSlope = 0,
    talkMouth,
    faceTint,
    faceBrightness = TOON_SHORT_SPEC.faceBrightness,
    steamEars = false,
    sweatDrop = false,
  } = opts;
  const Bd = BUILD[o.build ?? 'adult'];
  const skin = o.skin ?? SKIN;
  const headSkin = resolveFaceSkin(skin, faceTint, faceBrightness);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H = headBlob(seed, Bd.a, facing);
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const tall = (1 + Bd.torso + Bd.legs) * HH;
  const sole = 975;
  const isRun = mode === 'run';
  const isWalky = mode === 'march' || mode === 'walk' || mode === 'stroll' || isRun;
  const bob =
    (isRun
      ? -0.03 * tall * Math.abs(Math.sin(two * phase))
      : mode === 'march'
      ? 0.024 * tall * Math.cos(2 * two * phase)
      : isWalky
      ? 0.02 * tall * Math.cos(2 * two * phase)
      : 0) + extraBob;
  const torsoBot = mode === 'sit' ? sole - 0.92 * HH + extraBob * 0.4 : sole - Bd.legs * HH + bob;
  const chin = torsoBot - Bd.torso * HH;
  const hc = chin - H.b;
  const crown = hc - H.b;
  const hipY = torsoBot - 0.12 * HH;
  const thick = thickAngle(light);
  const ow = 5 * u;
  const jacket = o.jacket || o.top || '#4f6d9a';
  const pants = o.pants || o.dhoti || '#3b3f52';
  const boots = o.boots || INK;
  const legCol = mix(pants, INK, 0.55);
  const armCol = mix(jacket, INK, 0.5);
  const footCol = boots;
  const legW = 5.5 * u;
  const footW = 7.5 * u;

  p.rot = null;
  if (mode === 'sit') {
    for (const side of [-1, 1]) {
      const h: Pt = [300 + side * 14 * u, hipY];
      const k: Pt = [300 + side * 28 * u, hipY + 0.18 * HH];
      const f: Pt = [300 + side * 32 * u, sole - 8 * u];
      p.stroke(curve(h, k, f), legW, legCol);
      footStroke(p, [f[0] - side * 2 * u, f[1]], [f[0] + side * 12 * u, f[1] - 3 * u], footW, footCol);
    }
  } else if (mode === 'fall') {
    const legs: [Pt, Pt, Pt][] = [
      [[300 - 15 * u, hipY], [300 - 46 * u, hipY + 0.5 * HH], [300 - 70 * u, hipY + 0.72 * HH]],
      [[300 + 15 * u, hipY], [300 + 50 * u, hipY + 0.45 * HH], [300 + 76 * u, hipY + 0.22 * HH]],
    ];
    legs.forEach(([h, k, f], i) => {
      p.stroke(curve(h, k, f), legW, legCol);
      footStroke(p, f, [f[0] + (i ? 14 : -14) * u, f[1] + (i ? -6 : 4) * u], footW, footCol);
    });
  } else if (o.dress) {
    for (const side of [-1, 1]) {
      const fx = 300 + side * 12 * u;
      const fy = sole - 4 * u;
      p.stroke([[fx, sole - 0.4 * HH], [fx + side * u, fy]], legW, legCol);
      footStroke(p, [fx - side * 3 * u, fy], [fx + side * 12 * u, fy + u], footW, footCol);
    }
  } else {
    const L = isRun ? lift * 1.48 : mode === 'march' ? lift * 1.25 : mode === 'walk' || mode === 'stroll' ? lift * 0.65 : 0;
    for (const [side, ph] of [
      [-1, 0],
      [1, 0.5],
    ]) {
      const up = Math.max(0, Math.sin(two * (phase + ph))) * L;
      const hx = 300 + side * 15 * u;
      const fx = 300 + side * (isRun ? 24 : 22) * u;
      const fy = sole - 4 * u - up;
      const k: Pt = [(hx + fx) / 2 + side * (1.5 * u + up * 0.16), (hipY + fy) / 2 - up * 0.08];
      p.stroke(curve([hx, hipY], k, [fx, fy]), legW, legCol);
      footStroke(p, [fx - side * 3 * u, fy], [fx + side * 13 * u, fy + 0.5 * u], footW, footCol);
    }
  }

  const sway = isRun ? 2.8 * Math.sin(two * phase) : mode === 'march' ? 1.6 * Math.sin(two * phase) : isWalky ? 1.0 * Math.sin(two * phase) : 0;
  const A = tilt + sway;
  p.rot = A ? [rad(A), 300, hipY] : null;
  const dress = !!o.dress && mode !== 'sit' && mode !== 'fall';
  const T: BlobSpec = {
    a: ((Bd.tw / 2) * W) / 1.06,
    b: 0.5 * (torsoBot - (chin - 0.25 * HH)),
    nTop: 2.2,
    nBot: 2.6,
    egg: o.build === 'stout' ? 0.17 : 0.12,
    asym: 0.04 * facing,
    rot: 0,
    noise: 0.006,
    seed: seed + 7,
  };
  const tcx = 300 + 3 * u * facing;
  const tcy = torsoBot - T.b;
  const tp = blobPts(tcx, tcy, T);
  const sh = (side: number): Pt => [tcx + side * 0.85 * T.a, chin + 0.12 * HH];
  const hang = (side: number, fwd: number): [Pt, Pt, Pt] => {
    const S = sh(side);
    const ex = tcx + side * (1.12 * T.a + (isRun ? 8 : 4) * u);
    const hx = ex + side * 3 * u - side * 6 * u * Math.max(0, fwd) + side * 4 * u * Math.max(0, -fwd);
    return [S, [ex, S[1] + (isRun ? 0.36 : 0.48) * HH], [hx, chin + (isRun ? 0.78 : 1.04) * HH - Math.abs(fwd) * (isRun ? 14 : 9) * u]];
  };
  const sw = isRun ? Math.sin(two * phase) * 1.45 : isWalky ? Math.sin(two * phase) : 0;
  const weaponProp = prop === 'rifle' || prop === 'musket' || prop === 'shotgun' || prop === 'pistol';
  const rifle = (!!o.rifle || weaponProp) && (mode === 'march' || mode === 'stand' || mode === 'stroll' || isRun);
  const isAiming = rifle && (action === 'shoot' || action === 'aim' || !!opts.flash);
  const clampedSlope = clamp(Number(aimSlope || 0), -0.5, 0.65);
  const r0x = isAiming ? tcx + 8 * u : 300 + 47 * u;
  const r0y = isAiming ? chin + 0.34 * HH : torsoBot + 0.12 * HH;
  const R0: Pt = [r0x, r0y];
  const r1x = isAiming ? tcx + 88 * u : 300 + 64 * u;
  const R1: Pt = isAiming
    ? [r1x, r0y + clampedSlope * (r1x - r0x)]
    : [r1x, crown - 0.32 * HH];
  const isSigning = prop === 'document' || prop === 'quill' || action === 'sign';
  const arms: { pts: [Pt, Pt, Pt]; front: boolean; finger?: boolean }[] = [];
  const poseArm = (name: string, side: number): { pts: [Pt, Pt, Pt]; front: boolean; finger?: boolean } => {
    const S = sh(side);
    const X = (k: number) => tcx + side * k;
    switch (name) {
      case 'hip': return { pts: [S, [X(1.25 * T.a + 12 * u), S[1] + 0.34 * HH], [X(0.92 * T.a), torsoBot - 0.28 * HH]], front: true };
      case 'belly': return { pts: [S, [X(1.12 * T.a + 6 * u), S[1] + 0.42 * HH], [X(0.22 * T.a), torsoBot - 0.36 * HH]], front: true };
      case 'point': return { pts: [S, [X(1.15 * T.a + 24 * u), S[1] - 0.04 * HH], [X(1.15 * T.a + 56 * u), S[1] - 0.16 * HH]], front: false, finger: true };
      case 'temple': return { pts: [S, [X(1.3 * T.a + 16 * u), S[1] + 0.02 * HH], [300 + side * (H.a + 2 * u), hc - 0.08 * HH]], front: true, finger: true };
      case 'up': return { pts: [S, [X(1.1 * T.a + 12 * u), S[1] - 0.3 * HH], [X(1.02 * T.a + 18 * u), S[1] - 0.76 * HH]], front: false };
      case 'pot': return { pts: [S, [X(1.3 * T.a + 18 * u), S[1] - 0.3 * HH], [300 + side * 0.34 * HH, crown - 0.3 * HH]], front: true };
      case 'shoulder': return { pts: [S, [X(1.22 * T.a + 12 * u), S[1] + 0.34 * HH], [X(0.8 * T.a), S[1] + 0.02 * HH]], front: true };
      case 'chin': return { pts: [S, [X(1.15 * T.a + 6 * u), S[1] + 0.36 * HH], [300 + side * 0.35 * H.a, chin + 0.02 * HH]], front: true };
      case 'knee': return { pts: [S, [X(1.1 * T.a + 8 * u), S[1] + 0.34 * HH], [X(1.3 * T.a + 10 * u), torsoBot + 0.02 * HH]], front: false };
      case 'reach': return { pts: [S, [X(1.18 * T.a + 14 * u), S[1] + 0.22 * HH], [X(1.05 * T.a + 28 * u), S[1] + 0.24 * HH]], front: true };
      default: return { pts: hang(side, side < 0 ? -sw : sw), front: false };
    }
  };
  if (mode === 'sit') {
    for (const side of [-1, 1]) {
      arms.push({
        pts: [sh(side), [tcx + side * (1.1 * T.a + 6 * u), sh(side)[1] + 0.4 * HH], [tcx + side * (1.2 * T.a + 10 * u), torsoBot + 0.04 * HH]],
        front: false,
      });
    }
  } else if (mode === 'push') {
    for (const side of [-1, 1]) {
      const S = sh(side);
      arms.push({
        pts: [S, [tcx + side * (1.06 * T.a + 10 * u), S[1] + 0.32 * HH], [tcx + side * (0.78 * T.a), S[1] + 0.48 * HH]],
        front: true,
      });
    }
  } else if (opts.hasCarriedObject) {
    arms.push({ pts: hang(-1, -sw), front: false });
    arms.push(poseArm('reach', 1));
  } else if (mode === 'fall') {
    for (const side of [-1, 1]) {
      arms.push({
        pts: [sh(side), [tcx + side * (1.15 * T.a + 12 * u), sh(side)[1] - 0.25 * HH], [tcx + side * (1.3 * T.a + 24 * u), sh(side)[1] - 0.68 * HH]],
        front: false,
      });
    }
  } else if (isAiming) {
    arms.push({ pts: [sh(-1), [tcx + 0.2 * T.a, sh(-1)[1] + 0.28 * HH], lerp2(R0, R1, 0.56)], front: true });
    arms.push({ pts: [sh(1), [tcx + 0.9 * T.a, sh(1)[1] + 0.28 * HH], lerp2(R0, R1, 0.24)], front: true });
  } else if (isSigning) {
    arms.push({ pts: [sh(-1), [tcx - 0.9 * T.a, sh(-1)[1] + 0.36 * HH], [tcx - 0.28 * T.a, chin + 0.52 * HH]], front: true });
    arms.push({ pts: [sh(1), [tcx + 0.95 * T.a, sh(1)[1] + 0.32 * HH], [tcx + 0.22 * T.a, chin + 0.48 * HH]], front: true });
  } else if ((armL && armL !== 'hang') || (armR && armR !== 'hang')) {
    arms.push(poseArm(armL || 'hang', -1));
    arms.push(poseArm(armR || 'hang', 1));
  } else {
    arms.push({ pts: prop === 'shako' ? hang(-1, 0) : hang(-1, -sw), front: false });
    if (rifle) {
      const G = lerp2(R0, R1, 0.1);
      arms.push({ pts: [sh(1), [tcx + 1.12 * T.a + 5 * u, sh(1)[1] + 0.45 * HH], G], front: false });
    } else if (wave !== undefined) {
      const S = sh(1);
      arms.push({ pts: [S, [tcx + 1.1 * T.a + 10 * u + 3 * u * wave, S[1] - 0.22 * HH], [tcx + 1.18 * T.a + 16 * u + 12 * u * wave, S[1] - 0.6 * HH]], front: false });
    } else if (prop === 'icecream' || prop === 'groceries') {
      const S = sh(1);
      arms.push({ pts: [S, [tcx + 1.05 * T.a + 4 * u, S[1] + 0.45 * HH], [tcx + 0.5 * T.a, S[1] + 0.4 * HH]], front: true });
    } else if (Array.isArray(prop)) {
      const S = sh(1);
      const k = clamp(prop[1], 0, 1);
      const E = lerp2([tcx + 1.1 * T.a + 10 * u, S[1] - 0.15 * HH], [tcx + 1.2 * T.a + 10 * u, S[1] + 0.3 * HH], k);
      const Hd = lerp2([tcx + 1.15 * T.a + 14 * u, S[1] - 0.55 * HH], [tcx + 1.45 * T.a + 22 * u, S[1] + 0.35 * HH], k);
      arms.push({ pts: [S, E, Hd], front: true });
    } else {
      arms.push({ pts: hang(1, sw), front: false });
    }
  }

  const drawArm = (a: { pts: [Pt, Pt, Pt]; finger?: boolean }) => {
    p.stroke(curve(a.pts[0], a.pts[1], a.pts[2]), 5.5 * u, armCol);
    p.dot(a.pts[2][0], a.pts[2][1], 5.5 * u);
    p.dot(a.pts[2][0], a.pts[2][1], 3.6 * u, skin);
    if (a.finger) {
      const [hx, hy] = a.pts[2];
      const [ex, ey] = a.pts[1];
      const d = Math.hypot(hx - ex, hy - ey) || 1;
      p.stroke([[hx, hy], [hx + ((hx - ex) / d) * 13 * u, hy + ((hy - ey) / d) * 13 * u]], 3 * u, INK);
    }
  };

  if (rifle && !isAiming) {
    p.band([R0, R1], '#7a4b2a', 5 * u, 1.5 * u, 'round');
    p.band([lerp2(R0, R1, 0.6), R1], '#8d949c', 2.4 * u, 1.2 * u, 'round');
    if (opts.flash) {
      drawMuzzleFlash(p, R0, R1, u);
    }
  }
  if (o.sword && mode !== 'sit') {
    const s0: Pt = [tcx - 0.75 * T.a, torsoBot - 0.2 * HH];
    p.band([s0, [s0[0] - Math.sin(rad(25)) * 0.8 * HH, s0[1] + Math.cos(rad(25)) * 0.8 * HH]], '#c9ccd2', 3 * u, 1.2 * u, 'round');
  }
  for (const a of arms) if (!a.front) drawArm(a);

  animalTail(p, o, hipY, tcx, T, u, HH, false, phase);
  if (dress && o.dress) {
    const D: BlobSpec = {
      a: 0.5 * W * 0.98,
      b: 0.5 * (sole - 0.35 * HH - (chin - 0.2 * HH)),
      nTop: 2.0,
      nBot: 3.0,
      egg: 0.35,
      asym: 0.03 * facing,
      rot: 0,
      noise: 0.006,
      seed: seed + 9,
    };
    const dp = blobPts(300, sole - 0.35 * HH - D.b, D);
    p.gradFill(dp, o.dress, mul(o.dress, SH_CLOTH), light);
    p.inkRing(dp, ow, thick);
    const Sw: BlobSpec = { a: 0.37 * W, b: 0.3 * HH, nTop: 2.2, nBot: 2.4, egg: 0.1, asym: 0, rot: 0, noise: 0.006, seed: seed + 8 };
    const sp = blobPts(300, chin + 0.12 * HH, Sw);
    p.gradFill(sp, jacket, mul(jacket, SH_CLOTH), light);
    p.inkRing(sp, ow * 0.9, thick);
  } else {
    p.gradFill(tp, jacket, mul(jacket, SH_CLOTH), light);
    if (o.coat) {
      // Trenchcoat / overcoat tails extending past hip toward knees
      const coatBottom = hipY + (sole - hipY) * 0.54;
      const coatPoly: Pt[] = [
        [tcx - 0.88 * T.a, torsoBot - 0.15 * HH],
        [tcx + 0.88 * T.a, torsoBot - 0.15 * HH],
        [tcx + 1.08 * T.a, coatBottom],
        [tcx - 1.08 * T.a, coatBottom],
      ];
      p.gradFill(coatPoly, jacket, mul(jacket, SH_CLOTH), light);
      p.poly(coatPoly, null, ow * 0.9);
      p.stroke([[tcx + 4 * u * facing, torsoBot - 0.12 * HH], [tcx + 4 * u * facing, coatBottom]], 2.2 * u, INK);
    }
    p.clip(tp, () => {
      if (o.species && o.species !== 'human' && !o.belt && !o.sash && !o.buttons) {
        if (o.species === 'robot') {
          p.poly([[tcx - 20 * u, tcy - 18 * u], [tcx + 20 * u, tcy - 18 * u], [tcx + 20 * u, tcy + 14 * u], [tcx - 20 * u, tcy + 14 * u]], '#1e293b', 2.4 * u);
          p.stroke([[tcx - 14 * u, tcy - 2 * u], [tcx - 5 * u, tcy - 2 * u], [tcx, tcy - 11 * u], [tcx + 5 * u, tcy + 6 * u], [tcx + 14 * u, tcy - 2 * u]], 2.4 * u, '#38bdf8');
        } else {
          p.ell(tcx + 4 * u * facing, tcy + 4 * u, T.a * 0.62, T.b * 0.72, o.belly || o.muzzle || shade(jacket, 1.32), 0);
        }
      } else {
        if (o.belt) {
          for (const s of [-1, 1]) p.band([[tcx - s * 0.75 * T.a, chin - 0.05 * HH], [tcx + s * 0.8 * T.a, torsoBot - 0.1 * HH]], o.belt, 5.5 * u, 1.8 * u);
          const xc = tcx + 0.025 * T.a;
          const yc = chin - 0.05 * HH + (torsoBot - 0.1 * HH - (chin - 0.05 * HH)) * (0.75 / 1.55);
          p.poly([[xc - 3.5 * u, yc - 3.5 * u], [xc + 3.5 * u, yc - 3.5 * u], [xc + 3.5 * u, yc + 3.5 * u], [xc - 3.5 * u, yc + 3.5 * u]], '#d9dde0', 1.5 * u);
        }
        if (o.sash) p.band([[tcx - 1.3 * T.a, torsoBot - 0.32 * HH], [tcx + 1.3 * T.a, torsoBot - 0.32 * HH]], o.sash, 0.13 * HH, 1.8 * u);
        if (!o.species || o.species === 'human' || o.buttons) {
          for (let i = 0; i < 4; i++) {
            const y = chin + 0.12 * HH + i * 0.2 * HH;
            if (o.sash && Math.abs(y - (torsoBot - 0.32 * HH)) < 0.08 * HH) continue;
            p.dot(tcx + 2 * u * facing, y, 2.2 * u + 0.8 * u, INK);
            p.dot(tcx + 2 * u * facing, y, 2.2 * u, o.buttons ?? shade(jacket, 0.7));
          }
        }
      }
    });
    if (o.sash) {
      const s = facing || 1;
      p.poly([[tcx + s * 0.55 * T.a, torsoBot - 0.3 * HH], [tcx + s * 0.75 * T.a, torsoBot + 0.05 * HH], [tcx + s * 0.45 * T.a, torsoBot + 0.02 * HH]], o.sash, 1.6 * u);
    }
    p.inkRing(tp, ow, thick);
    if (o.collarUp) {
      for (const s of [-1, 1]) {
        p.poly(
          [[tcx + s * 0.14 * T.a, chin + 0.1 * HH], [tcx + s * 0.62 * T.a, chin - 0.14 * HH], [tcx + s * 0.72 * T.a, chin + 0.16 * HH]],
          shade(jacket, 0.85),
          2.4 * u
        );
      }
    }
    if (o.badge) {
      const bx = tcx - 0.42 * T.a + facing * 3 * u;
      const by = chin + 0.36 * HH;
      const starPts: Pt[] = [];
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2;
        const r = (i % 2 === 0 ? 7.5 : 3.8) * u;
        starPts.push([bx + Math.cos(ang) * r, by + Math.sin(ang) * r]);
      }
      p.poly(starPts, o.badge, 1.8 * u);
    }
  }

  for (const a of arms) {
    if (a.front) {
      drawArm(a);
      const [hx, hy] = a.pts[2];
      if (prop === 'icecream') {
        p.poly([[hx - 8 * u, hy - 12 * u], [hx + 8 * u, hy - 12 * u], [hx, hy + 7 * u]], '#e0a35a', 1.8 * u);
        p.ell(hx, hy - 19 * u, 11 * u, 10 * u, '#f7c6d9', 2.2 * u);
        p.dot(hx, hy, 5.5 * u);
      } else if (Array.isArray(prop)) {
        const ang = rad(-70 + 105 * clamp(prop[1], 0, 1));
        const Rh = (pts: Pt[]) => rotPts(pts, ang, hx, hy);
        p.band(Rh([[hx, hy + 12 * u], [hx, hy - 44 * u]]), '#8a5a34', 5 * u, 1.5 * u, 'round');
        p.poly(Rh([[hx - 12 * u, hy - 58 * u], [hx + 20 * u, hy - 58 * u], [hx + 20 * u, hy - 42 * u], [hx - 12 * u, hy - 42 * u]]), '#7d848c', 2.2 * u);
        p.dot(hx, hy, 5.5 * u);
      }
    }
  }
  if (prop === 'hammer' || hammer === 'shoulder') {
    const [hx, hy] = (arms[1] || arms[0]).pts[2];
    p.band([[hx, hy + 14 * u], [hx, hy - 0.85 * HH]], '#8a5a34', 5 * u, 1.5 * u, 'round');
    p.poly([[hx - 16 * u, hy - 0.95 * HH], [hx + 16 * u, hy - 0.95 * HH], [hx + 15 * u, hy - 0.78 * HH], [hx - 15 * u, hy - 0.78 * HH]], '#6f767e', 2.4 * u);
    p.dot(hx, hy, 5.5 * u, INK);
    p.dot(hx, hy, 3.6 * u, skin);
  }
  if (isAiming) {
    p.band([R0, R1], '#7a4b2a', 5.4 * u, 1.6 * u, 'round');
    p.band([lerp2(R0, R1, 0.45), R1], '#64748b', 2.8 * u, 1.2 * u, 'round');
    if (opts.flash) {
      drawMuzzleFlash(p, R0, R1, u);
    }
  }
  if (isSigning) {
    const px = tcx - 2 * u;
    const py = chin + 0.52 * HH;
    p.poly(
      [[px - 26 * u, py - 16 * u], [px + 26 * u, py - 16 * u], [px + 24 * u, py + 20 * u], [px - 24 * u, py + 20 * u]],
      '#f8efd4',
      2.4 * u
    );
    p.stroke([[px - 14 * u, py - 6 * u], [px + 14 * u, py - 6 * u]], 1.8 * u, '#78716c');
    p.stroke([[px - 14 * u, py + 2 * u], [px + 10 * u, py + 2 * u]], 1.8 * u, '#78716c');
    p.dot(px + 10 * u, py + 11 * u, 4.5 * u, '#dc2626');
    // Feather quill held in right hand
    const qx = tcx + 0.22 * T.a;
    const qy = chin + 0.48 * HH;
    p.stroke([[qx, qy], [qx + 18 * u, qy - 26 * u]], 2.6 * u, '#f8fafc');
    p.stroke([[qx, qy], [qx + 18 * u, qy - 26 * u]], 1.1 * u, INK);
  }
  if (prop === 'shako') {
    const [hx, hy] = arms[0].pts[2];
    p.poly([[hx - 14 * u, hy + 3 * u], [hx + 14 * u, hy + 3 * u], [hx + 16 * u, hy + 30 * u], [hx - 16 * u, hy + 30 * u]], '#3a3d47', 2.2 * u);
    p.ell(hx, hy + 31 * u, 3.5 * u, 3.5 * u, '#2b7a4b', 1.5 * u);
    p.dot(hx, hy, 5.5 * u);
  }

  const Ah = A + headTilt;
  const [cpx, cpy] = rotAbout([300, chin], rad(A), [300, hipY]);
  p.rot = Ah ? [rad(Ah), 300, chin, cpx - 300, cpy - chin] : null;
  hatBehind(p, o, H, 300, hc, light, thick, ow, false);
  animalHeadBehind(p, o, H, 300, hc, light, thick, ow, false);
  const hp = blobPts(300, hc, H);
  p.shadedFill(hp, headSkin, mul(headSkin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  if (o.beard) {
    const k = o.beardSize ?? 1;
    p.clip(hp, () => {
      p.ell(300 + 5 * u * facing, hc + (0.95 - 0.05 * k) * H.b, 0.9 * H.a, (0.4 + 0.1 * k) * H.b, o.beard!, 0);
      for (const s of [-1, 1]) p.ell(300 + s * 0.86 * H.a, hc + 0.3 * H.b, 0.16 * H.a, 0.4 * H.b, o.beard!, 0);
    });
    if (k > 1.1) {
      p.ell(300 + 5 * u * facing, hc + H.b * 0.9, 0.56 * H.a, 24 * u * (k - 0.8), o.beard, 2.4 * u, 0, 180);
    }
  }
  hatOn(p, o, hp, H, 300, hc, light, seed, facing, false);
  if (pot) {
    p.ell(306, crown + 0.06 * HH - 0.36 * HH, 0.36 * HH, 0.33 * HH, '#b4532f', 0.05 * HH);
  }
  const brim = !!o.hat && o.hat !== 'hair' && o.hat !== 'long_hair' && o.hat !== 'bonnet' && o.hat !== 'cap' && o.hat !== 'none';
  faceFront(p, 300, hc, W, expr, facing, look, lid, brim, headSkin, o.moustache, o.build === 'stout', o, talkMouth);
  if (steamEars) drawSteamEars(p, 300, hc, W, phase);
  if (sweatDrop) drawSweatDrop(p, 300 + 42 * u * (facing || 1), hc - 22 * u, u, phase);
  if (swirl >= 0 && armR === 'temple' && arms[1]) {
    const [hx, hy] = arms[1].pts[2];
    const s: Pt[] = [];
    for (let t = 0; t < 26; t++) {
      const sa = t * 0.55 + swirl * Math.PI * 2;
      const r = (4 + t * 0.9) * u;
      s.push([hx + 22 * u + Math.cos(sa) * r, hy - 30 * u + Math.sin(sa) * r * 0.8]);
    }
    p.stroke(s, 2.6 * u, INK);
  }
  p.rot = null;
};

export const ik = (hip: Pt, ank: Pt, l1: number, l2: number): Pt => {
  const dx = ank[0] - hip[0];
  const dy = ank[1] - hip[1];
  const d = clamp(Math.hypot(dx, dy), 1, l1 + l2 - 0.01);
  const A = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const k = Math.atan2(dy, dx) - A;
  return [hip[0] + l1 * Math.cos(k), hip[1] + l1 * Math.sin(k)];
};

const SWING_HIP = 733;

export interface BodySideOpts {
  phase?: number;
  expr?: ExpressionId | string;
  mode?: string;
  blink?: boolean | number;
  stomp?: number;
  pose?: number;
  stride?: number;
  light?: number;
  seed?: number;
  hand?: Pt;
  k?: number;
  armL?: string;
  armR?: string;
  pot?: boolean;
  prop?: string | [string, number] | null;
  flash?: boolean;
  action?: string;
  aimSlope?: number;
  talkMouth?: string;
  headTilt?: number;
  tilt?: number;
  wave?: number;
  bob?: number;
  faceTint?: string;
  faceBrightness?: number;
  steamEars?: boolean;
  sweatDrop?: boolean;
  hasCarriedObject?: boolean;
}

const drawMuzzleFlash = (p: Pen, B0: Pt, B1: Pt, u: number) => {
  const dx = B1[0] - B0[0];
  const dy = B1[1] - B0[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const tip: Pt = [B1[0] + ux * 2 * u, B1[1] + uy * 2 * u];
  p.poly(
    [
      [tip[0] + px * 9 * u, tip[1] + py * 9 * u],
      [tip[0] + ux * 24 * u + px * 30 * u, tip[1] + uy * 24 * u + py * 30 * u],
      [tip[0] + ux * 22 * u + px * 11 * u, tip[1] + uy * 22 * u + py * 11 * u],
      [tip[0] + ux * 74 * u, tip[1] + uy * 74 * u],
      [tip[0] + ux * 22 * u - px * 11 * u, tip[1] + uy * 22 * u - py * 11 * u],
      [tip[0] + ux * 24 * u - px * 30 * u, tip[1] + uy * 24 * u - py * 30 * u],
      [tip[0] - px * 9 * u, tip[1] - py * 9 * u],
    ],
    '#f97316',
    2.6 * u
  );
  p.poly(
    [
      [tip[0] + px * 5 * u, tip[1] + py * 5 * u],
      [tip[0] + ux * 16 * u + px * 16 * u, tip[1] + uy * 16 * u + py * 16 * u],
      [tip[0] + ux * 46 * u, tip[1] + uy * 46 * u],
      [tip[0] + ux * 16 * u - px * 16 * u, tip[1] + uy * 16 * u - py * 16 * u],
      [tip[0] - px * 5 * u, tip[1] - py * 5 * u],
    ],
    '#fde047',
    0
  );
  p.ell(tip[0] + ux * 8 * u, tip[1] + uy * 8 * u, 8 * u, 6 * u, '#ffffff', 0);
};

export const bodySide = (p: Pen, o: CharacterOutfit, opts: BodySideOpts = {}) => {
  if (o.species === 'pig') {
    drawPigSide(p, o, opts);
    return;
  }
  const {
    phase = 0,
    expr = 'neutral',
    mode = 'march',
    blink = false,
    stomp = 1,
    pose = 0,
    stride = 1,
    light = DEF_LIGHT,
    seed = 1,
    k = 0,
    armR,
    pot = false,
    prop = null,
    action,
    aimSlope = 0,
    talkMouth,
    headTilt = 0,
    tilt = 0,
    wave,
    bob: extraBob = 0,
    faceTint,
    faceBrightness = TOON_SHORT_SPEC.faceBrightness,
    steamEars = false,
    sweatDrop = false,
  } = opts;
  const Bd = BUILD[o.build ?? 'adult'];
  const skin = o.skin ?? SKIN;
  const headSkin = resolveFaceSkin(skin, faceTint, faceBrightness);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H: BlobSpec = { ...headBlob(seed, Bd.a, 1), asym: 0.12, rot: rad(3 + 3 * (rnd(seed, 7) - 0.5) + headTilt) };
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const sole = 975;
  const ankY = sole - 4 * u;
  const thick = thickAngle(light);
  const ow = 5 * u;
  const legLen = (Bd.legs + 0.12) * HH - 4 * u;
  const l1 = legLen / 2;
  const l2 = legLen / 2;
  const jacket = o.jacket || o.top || '#4f6d9a';
  const pants = o.pants || o.dhoti || '#3b3f52';
  const boots = o.boots || INK;
  const nearCol = mix(pants, INK, 0.55);
  const farCol = mix(pants, INK, 0.75);
  const footCol = boots;

  const legs: { ank: Pt; pitch: number; near: boolean }[] = [];
  let hipY = ankY - legLen * 0.995 + extraBob * 0.5;
  let lean = tilt * 0.45;
  let nearFwd = 0;
  const isRun = mode === 'run';
  if (mode === 'march' || mode === 'walk' || mode === 'stroll' || isRun) {
    const isMarch = mode === 'march';
    const S = (isRun ? 415 : 370 * (isMarch ? 1 : 0.85)) * stride;
    const liftH = isRun ? 42 : isMarch ? Math.max(22, 40 + 70 * (stomp - 1)) : mode === 'stroll' ? 18 : 26;
    const st = (ph: number) => {
      const c = (((phase + ph) % 1) + 1) % 1;
      const stanceFrac = isRun ? 0.42 : 0.5;
      if (c < stanceFrac) {
        const s = c / stanceFrac;
        return { x: S / 2 - S * s, h: 0, stance: true, s };
      }
      const s = (c - stanceFrac) / (1 - stanceFrac);
      return { x: -S / 2 + S * s - (S / Math.PI) * Math.sin(2 * Math.PI * s), h: liftH * Math.sin(Math.PI * s), stance: false, s };
    };
    const nL = st(0);
    const fL = st(0.5);
    const stance = nL.stance ? nL : fL;
    const Leff = legLen * (1 - (isRun ? 0.06 : 0.035) * Math.sin(Math.PI * stance.s));
    const bounceY = isRun ? -16 * Math.abs(Math.sin(two * phase)) : mode === 'walk' || mode === 'stroll' ? -6 * Math.abs(Math.sin(two * phase)) : 0;
    hipY = ankY - Math.sqrt(Math.max(1, Leff * Leff - stance.x * stance.x)) + bounceY;
    for (const [L, near] of [
      [fL, false],
      [nL, true],
    ] as const) {
      legs.push({ ank: [300 + L.x, ankY - L.h], pitch: L.stance ? 0 : rad((isRun ? 42 : isMarch ? 35 : 26) * Math.sin(Math.PI * L.s) * (1 - 1.6 * L.s)), near });
    }
    lean += (isRun ? 11 : isMarch ? 4.5 : 3.2) + (isRun ? 3.5 : isMarch ? 3 : 2.2) * Math.cos(2 * two * phase);
    nearFwd = nL.x / (S / 2);
  } else if (mode === 'sit') {
    hipY = ankY - 0.56 * legLen + extraBob * 0.4;
    legs.push({ ank: [300 + 38 * u, ankY], pitch: 0, near: false }, { ank: [300 + 46 * u, ankY], pitch: 0, near: true });
    lean += -2;
  } else if (mode === 'push') {
    if (opts.phase !== undefined) {
      const S = 0.72 * legLen;
      const step = (ph: number) => {
        const c = (((ph % 1) + 1) % 1);
        const stanceFrac = 0.5;
        if (c < stanceFrac) {
          const s = c / stanceFrac;
          return { x: S / 2 - S * s, h: 0, stance: true, s };
        }
        const s = (c - stanceFrac) / (1 - stanceFrac);
        return { x: -S / 2 + S * s - (S / Math.PI) * Math.sin(2 * Math.PI * s), h: 20 * Math.sin(Math.PI * s), stance: false, s };
      };
      const nL = step(phase);
      const fL = step(phase + 0.5);
      const stance = nL.stance ? nL : fL;
      const Leff = 0.94 * legLen;
      hipY = ankY - Math.sqrt(Math.max(1, Leff * Leff - stance.x * stance.x)) + (2.5 * u * Math.sin(4 * Math.PI * phase));
      for (const [L, near] of [
        [fL, false],
        [nL, true],
      ] as const) {
        legs.push({ ank: [300 + L.x * 0.92, ankY - L.h * 0.88], pitch: L.stance ? 0 : rad(20 * Math.sin(Math.PI * L.s)), near });
      }
      lean += 11 * pose;
      nearFwd = nL.x / (S / 2);
    } else {
      hipY = ankY - 0.87 * legLen;
      legs.push({ ank: [300 - 0.5 * legLen, ankY], pitch: rad(-8), near: false }, { ank: [300 + 0.32 * legLen, ankY], pitch: 0, near: true });
      lean += 14 * pose;
    }
  } else if (mode === 'swing') {
    hipY = SWING_HIP;
    const a = rad(60 * pose);
    for (const [dx, near] of [
      [-6, false],
      [0, true],
    ] as const) {
      const knee: Pt = [300 + l1 * 0.98 + dx * u, hipY + 6 * u];
      legs.push({ ank: [knee[0] + l2 * Math.sin(a), knee[1] + l2 * Math.cos(a)], pitch: -a * 0.5, near });
    }
  } else {
    legs.push({ ank: [300 - 4 * u, ankY], pitch: 0, near: false }, { ank: [300 + 4 * u, ankY], pitch: 0, near: true });
  }

  const torsoBot = hipY + 0.12 * HH;
  const chin = torsoBot - Bd.torso * HH;
  const hc = chin - H.b;
  const crown = hc - H.b;
  const hip: Pt = [300, hipY];
  p.rot = null;

  for (const L of legs) {
    const knee: Pt =
      mode === 'swing'
        ? [300 + l1 * 0.98 + (L.near ? 0 : -6 * u), hipY + 6 * u]
        : mode === 'sit'
        ? [300 + l1 * 0.9 + (L.near ? 4 : -4) * u, hipY + 8 * u]
        : ik(hip, L.ank, l1, l2);
    const hp0: Pt = [300 + (L.near ? 0 : -5 * u), hipY];
    p.stroke([hp0, knee, L.ank], 5.5 * u, L.near ? nearCol : farCol);
    const c = Math.cos(L.pitch);
    const s = Math.sin(L.pitch);
    footStroke(
      p,
      [L.ank[0] - 3 * u * c, L.ank[1] - 3 * u * s],
      [L.ank[0] + 13 * u * c, L.ank[1] + 13 * u * s + 0.5 * u],
      7.5 * u,
      L.near ? footCol : footCol === INK ? INK : shade(footCol, 0.82)
    );
  }

  p.rot = lean ? [rad(lean), 300, hipY] : null;
  const T: BlobSpec = {
    a: (o.build === 'stout' ? 0.36 : 0.31) * W,
    b: 0.5 * (torsoBot - (chin - 0.25 * HH)),
    nTop: 2.2,
    nBot: 2.5,
    egg: 0.1,
    asym: 0.06,
    rot: 0,
    noise: 0.006,
    seed: seed + 7,
  };
  const tcx = 300 + 2 * u;
  const tcy = torsoBot - T.b;
  const tp = blobPts(tcx, tcy, T);
  const armCol = mix(jacket, INK, 0.5);
  const farArm = mix(jacket, INK, 0.68);
  const S: Pt = [tcx + 0.05 * T.a, chin + 0.14 * HH];
  const aLen = 0.95 * HH;
  const swingArm = (ang: number): [Pt, Pt, Pt] => {
    const e: Pt = [S[0] + Math.sin(ang) * aLen * 0.5, S[1] + Math.cos(ang) * aLen * 0.5];
    const a2 = ang + rad(isRun ? 42 : 16) * Math.sign(ang || 1);
    return [S, e, [e[0] + Math.sin(a2) * aLen * 0.5, e[1] + Math.cos(a2) * aLen * 0.5]];
  };
  const weaponProp = prop === 'rifle' || prop === 'musket' || prop === 'shotgun' || prop === 'pistol';
  const rifle = (!!o.rifle || weaponProp) && (mode === 'march' || mode === 'stand' || mode === 'stroll' || isRun);
  const isAiming = rifle && (action === 'shoot' || action === 'aim' || !!opts.flash);
  const isSigning = prop === 'document' || prop === 'quill' || action === 'sign';
  const clampedSlope = clamp(Number(aimSlope || 0), -0.5, 0.65);
  const b0x = isAiming ? tcx + 0.08 * T.a : tcx + 0.72 * T.a;
  const b0y = isAiming ? chin + 0.34 * HH : chin + 0.58 * HH;
  const B0: Pt = [b0x, b0y];
  const b1x = isAiming ? tcx + 1.05 * T.a + 82 * u : tcx - 0.95 * T.a - 22 * u;
  const B1: Pt = isAiming
    ? [b1x, b0y + clampedSlope * (b1x - b0x)]
    : [b1x, crown - 0.4 * HH];
  let near: [Pt, Pt, Pt];
  let far: [Pt, Pt, Pt] | null;
  if (mode === 'swing') {
    near = [S, [S[0] + 12 * u, S[1] - 0.16 * HH], [300 + 6 * u, chin - 0.3 * HH]];
    far = [S, [S[0] + 8 * u, S[1] - 0.18 * HH], [300 + 2 * u, chin - 0.36 * HH]];
  } else if (mode === 'push') {
    const reach = 0.55 * HH + 0.45 * HH * pose;
    let hN: Pt = [S[0] + reach, S[1] + 0.06 * HH];
    if (opts.hand) {
      const th = -rad(lean);
      const dx = opts.hand[0] - 300;
      const dy = opts.hand[1] - hipY;
      const tg: Pt = [300 + dx * Math.cos(th) - dy * Math.sin(th), hipY + dx * Math.sin(th) + dy * Math.cos(th)];
      hN = [hN[0] + (tg[0] - hN[0]) * pose, hN[1] + (tg[1] - hN[1]) * pose];
    }
    near = [S, [(S[0] + hN[0]) / 2, (S[1] + hN[1]) / 2 + 0.06 * HH], hN];
    far = [S, [(S[0] + hN[0]) / 2 - 4 * u, (S[1] + hN[1]) / 2 - 0.02 * HH], [hN[0] - 6 * u, hN[1] - 0.08 * HH]];
  } else if (mode === 'hammer') {
    const kk = clamp(k, 0, 1);
    const ga = rad(-120 + 148 * kk);
    const R0 = 0.62 * HH;
    const grip: Pt = [S[0] + 0.12 * HH + Math.cos(ga) * R0, S[1] - 0.05 * HH + Math.sin(ga) * R0];
    near = [S, [(S[0] + grip[0]) / 2 + 10 * u, (S[1] + grip[1]) / 2 + 14 * u], grip];
    far = [S, [(S[0] + grip[0]) / 2 - 10 * u, (S[1] + grip[1]) / 2 + 12 * u], [grip[0] - 4 * u, grip[1] + 5 * u]];
  } else if (isAiming) {
    near = [S, [S[0] + 10 * u, S[1] + 0.28 * HH], lerp2(B0, B1, 0.22)];
    far = [S, [S[0] + 24 * u, S[1] + 0.24 * HH], lerp2(B0, B1, 0.56)];
  } else if (isSigning) {
    near = [S, [S[0] + 18 * u, S[1] + 0.34 * HH], [tcx + 1.3 * T.a + 26 * u, chin + 0.44 * HH]];
    far = [S, [S[0] + 14 * u, S[1] + 0.28 * HH], [tcx + 1.15 * T.a + 18 * u, chin + 0.48 * HH]];
  } else if (wave !== undefined) {
    near = [S, [S[0] + 0.22 * HH + 3 * u * wave, S[1] - 0.24 * HH], [S[0] + 0.34 * HH + 10 * u * wave, S[1] - 0.62 * HH]];
    far = null;
  } else if (armR === 'point') {
    near = [S, [S[0] + 0.42 * HH, S[1] - 0.04 * HH], [S[0] + 0.88 * HH, S[1] - 0.12 * HH]];
    far = null;
  } else if (armR === 'up') {
    near = [S, [S[0] + 0.25 * HH, S[1] - 0.35 * HH], [S[0] + 0.35 * HH, S[1] - 0.78 * HH]];
    far = null;
  } else if (armR === 'belly') {
    near = [S, [S[0] - 8 * u, S[1] + 0.42 * HH], [tcx + 0.85 * T.a, torsoBot - 0.36 * HH]];
    far = null;
  } else if (armR === 'hip') {
    near = [S, [S[0] - 12 * u, S[1] + 0.34 * HH], [tcx + 0.35 * T.a, torsoBot - 0.28 * HH]];
    far = null;
  } else if (armR === 'chin') {
    near = [S, [S[0] + 14 * u, S[1] + 0.36 * HH], [tcx + 1.15 * T.a, chin + 0.06 * HH]];
    far = null;
  } else if (armR === 'temple') {
    near = [S, [S[0] + 16 * u, S[1] + 0.02 * HH], [tcx + 0.9 * T.a, hc - 0.06 * HH]];
    far = null;
  } else if (opts.hasCarriedObject || armR === 'reach') {
    near = [S, [S[0] + 0.28 * HH, S[1] + 0.22 * HH], [S[0] + 0.58 * HH, S[1] + 0.26 * HH]];
    far = null;
  } else if (mode === 'sit') {
    near = [S, [S[0] + 14 * u, S[1] + 0.38 * HH], [S[0] + 34 * u, torsoBot + 0.02 * HH]];
    far = [S, [S[0] + 10 * u, S[1] + 0.34 * HH], [S[0] + 28 * u, torsoBot + 0.04 * HH]];
  } else if (rifle) {
    near = [S, [S[0] - 4 * u, S[1] + 0.42 * HH], B0];
    far = mode === 'march' || isRun ? swingArm(rad(30) * nearFwd) : swingArm(0);
  } else if (pot) {
    far = [S, [S[0] - 22 * u, S[1] - 0.32 * HH], [300 - 30 * u, crown - 0.08 * HH]];
    near = swingArm(rad(-25) * nearFwd);
  } else {
    const isMoving = mode === 'march' || mode === 'walk' || mode === 'stroll' || isRun;
    const armAng = isRun ? -44 : -30;
    near = swingArm(rad(armAng) * nearFwd);
    far = isMoving ? swingArm(rad(-armAng) * nearFwd) : null;
  }
  if (far) {
    p.stroke(curve(far[0], far[1], far[2]), 5.5 * u, farArm);
    p.dot(far[2][0], far[2][1], 5.5 * u);
  }
  animalTail(p, o, hipY, tcx, T, u, HH, true, phase);
  p.gradFill(tp, jacket, mul(jacket, SH_CLOTH), light);
  if (o.coat) {
    const coatBottom = hipY + (sole - hipY) * 0.54;
    const coatPoly: Pt[] = [
      [tcx - 0.75 * T.a, torsoBot - 0.14 * HH],
      [tcx + 0.8 * T.a, torsoBot - 0.14 * HH],
      [tcx + 0.95 * T.a, coatBottom],
      [tcx - 0.95 * T.a, coatBottom],
    ];
    p.gradFill(coatPoly, jacket, mul(jacket, SH_CLOTH), light);
    p.poly(coatPoly, null, ow * 0.9);
  }
  p.clip(tp, () => {
    if (o.species && o.species !== 'human' && !o.belt && !o.sash && !o.buttons) {
      if (o.species === 'robot') {
        p.poly([[tcx + 2 * u, tcy - 18 * u], [tcx + 24 * u, tcy - 18 * u], [tcx + 24 * u, tcy + 14 * u], [tcx + 2 * u, tcy + 14 * u]], '#1e293b', 2.4 * u);
      } else {
        p.ell(tcx + 14 * u, tcy + 4 * u, T.a * 0.58, T.b * 0.7, o.belly || o.muzzle || shade(jacket, 1.32), 0);
      }
    } else {
      if (o.belt) p.band([[tcx - 0.65 * T.a, chin - 0.05 * HH], [tcx + 0.75 * T.a, torsoBot - 0.1 * HH]], o.belt, 5.5 * u, 1.8 * u);
      if (o.sash) p.band([[tcx - 1.3 * T.a, torsoBot - 0.32 * HH], [tcx + 1.3 * T.a, torsoBot - 0.32 * HH]], o.sash, 0.13 * HH, 1.8 * u);
      if (!o.dress && (!o.species || o.species === 'human' || o.buttons)) {
        for (let i = 0; i < 3; i++) {
          const y = chin + 0.16 * HH + i * 0.24 * HH;
          p.dot(tcx + 0.8 * T.a, y, 3 * u, INK);
          p.dot(tcx + 0.8 * T.a, y, 2.2 * u, o.buttons ?? shade(jacket, 0.7));
        }
      }
    }
  });
  p.inkRing(tp, ow, thick);
  if (o.collarUp) {
    p.poly([[tcx - 0.1 * T.a, chin + 0.08 * HH], [tcx + 0.35 * T.a, chin - 0.16 * HH], [tcx + 0.55 * T.a, chin + 0.12 * HH]], shade(jacket, 0.85), 2.2 * u);
  }
  if (o.badge) {
    p.ell(tcx + 0.58 * T.a, chin + 0.34 * HH, 6.2 * u, 6.2 * u, o.badge, 1.8 * u);
  }
  if (rifle) {
    p.band([B0, B1], '#7a4b2a', isAiming ? 5.6 * u : 5 * u, 1.5 * u, 'round');
    p.band([lerp2(B0, B1, isAiming ? 0.45 : 0.6), B1], '#64748b', isAiming ? 2.9 * u : 2.4 * u, 1.2 * u, 'round');
    if (opts.flash) {
      drawMuzzleFlash(p, B0, B1, u);
    }
  }
  if (isSigning) {
    const px = tcx + 1.35 * T.a + 26 * u;
    const py = chin + 0.45 * HH;
    p.poly(
      [[px - 18 * u, py - 12 * u], [px + 18 * u, py - 12 * u], [px + 16 * u, py + 16 * u], [px - 16 * u, py + 16 * u]],
      '#f8efd4',
      2.2 * u
    );
    p.dot(px + 6 * u, py + 8 * u, 4 * u, '#dc2626');
    p.stroke([[px - 2 * u, py], [px + 14 * u, py - 24 * u]], 2.4 * u, '#f8fafc');
    p.stroke([[px - 2 * u, py], [px + 14 * u, py - 24 * u]], 1.0 * u, INK);
  }
  p.stroke(curve(near[0], near[1], near[2]), 5.2 * u, armCol);
  p.dot(near[2][0], near[2][1], 5.5 * u);

  const hx = 300 + 4 * u;
  hatBehind(p, o, H, hx, hc, light, thick, ow, true);
  animalHeadBehind(p, o, H, hx, hc, light, thick, ow, true);
  const hp = blobPts(hx, hc, H);
  p.shadedFill(hp, headSkin, mul(headSkin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  if (o.beard) {
    const bk = o.beardSize ?? 1;
    p.clip(hp, () => {
      p.ell(hx + 0.18 * H.a, hc + (0.92 - 0.06 * bk) * H.b, 0.86 * H.a, (0.38 + 0.08 * bk) * H.b, o.beard!, 0);
      p.ell(hx - 0.42 * H.a, hc + 0.3 * H.b, 0.16 * H.a, 0.34 * H.b, o.beard!, 0);
    });
  }
  hatOn(p, o, hp, H, hx, hc, light, seed, 1, true);
  const brim = !!o.hat && o.hat !== 'hair' && o.hat !== 'long_hair' && o.hat !== 'bonnet' && o.hat !== 'cap' && o.hat !== 'none';
  faceSide(p, hx, hc, W, expr, lid, brim, headSkin, o.moustache, o.build === 'stout', o, talkMouth);
  if (steamEars) drawSteamEars(p, hx, hc, W, phase);
  if (sweatDrop) drawSweatDrop(p, hx - 30 * u, hc - 24 * u, u, phase);
  if (pot) {
    const px = hx + 4 * u;
    const py = crown + 0.05 * HH;
    const pr = 0.32 * HH;
    p.ell(px, py, pr, pr * 0.9, '#b4532f', 7 * u);
    p.ell(px, py - pr * 0.78, pr * 0.48, pr * 0.22, shade('#b4532f', 0.8), 6 * u);
    if (far) p.dot(far[2][0], far[2][1], 5.5 * u, skin);
  }
  p.rot = null;
};

export const fxBurst = (p: Pen, t: number, col = '#fff3b0', rays = 10, r0 = 40, r1 = 230) => {
  const c = 250;
  const e = 1 - (1 - t) ** 3;
  for (let i = 0; i < rays; i++) {
    const a = rad((i * 360) / rays + 7 * (i % 2));
    const ra = r0 + (r1 - r0) * e * (0.75 + 0.25 * (i % 2));
    p.poly(
      [
        [c + r0 * 0.5 * Math.cos(a + 0.18), c + r0 * 0.5 * Math.sin(a + 0.18)],
        [c + ra * Math.cos(a), c + ra * Math.sin(a)],
        [c + r0 * 0.5 * Math.cos(a - 0.18), c + r0 * 0.5 * Math.sin(a - 0.18)],
      ],
      col,
      Math.max(3, 8 * (1 - t))
    );
  }
  if (t < 0.5) p.ell(c, c, r0 * (1.4 - t), r0 * (1.4 - t), WHITE, 8);
};

export const fxPuff = (p: Pen, t: number) => {
  for (let i = 0; i < 5; i++) {
    const a = rad(160 + i * 55);
    const d = 40 + 70 * t;
    const r = (34 + 20 * (i % 2)) * (1 - 0.6 * t);
    p.ell(150 + d * Math.cos(a), 180 + d * 0.45 * Math.sin(a), r, r * 0.8, `rgba(238,225,205,${(1 - t).toFixed(3)})`, 0);
  }
};

export const fxBlob = (p: Pen, col: string) => {
  const g = p.g;
  g.fillStyle = WHITE;
  g.fillRect(0, 0, 128, 128);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [r, k] of [
    [0, 0],
    [0.5, 0.04],
    [0.64, 0.18],
    [0.76, 0.42],
    [0.87, 0.72],
    [0.95, 0.92],
    [1, 1],
  ]) {
    gr.addColorStop(r, mix(col, WHITE, k));
  }
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
};

export const fxSplash = (p: Pen, t: number) => {
  const c = 400;
  const size = 800;
  const rise = Math.sin(Math.min(1, t * 1.3) * Math.PI);
  const blue = '#bfe8ff';
  const deep = '#6cc0f0';
  if (rise > 0.02) {
    const pts: Pt[] = [];
    for (let i = 0; i < 19; i++) {
      const h = (i % 2 ? 260 : 130) * rise * (0.7 + 0.3 * Math.sin(i * 1.7));
      pts.push([c - 330 + (660 * i) / 18, size - 120 - h]);
    }
    p.poly([...pts, [c + 330, size - 90], [c - 330, size - 90]], blue, 10);
    p.ell(c, size - 100, 360, 46, deep, 10);
  }
  for (let i = 0; i < 8; i++) {
    const a = rad(200 + i * 18);
    const d = 120 + 380 * t;
    const y = size - 160 + d * Math.sin(a) + 520 * t * t;
    const r = 26 * (1 - t) + 6;
    if (t > 0.08 && y < size - 40) p.ell(c + d * Math.cos(a), y, r, r * 1.25, blue, 7);
  }
};

export const fxNote = (p: Pen, kind = 0, col = '#1f2a44') => {
  p.ell(70, 200, 46, 34, col, 8, 0, 360, -20);
  p.stroke([[110, 190], [110, 40]], 14);
  if (kind % 2 === 0) {
    p.poly([[110, 40], [170, 70], [170, 110], [110, 82]], col, 8);
  } else {
    p.ell(150, 170, 40, 30, col, 8, 0, 360, -20);
    p.stroke([[186, 160], [186, 20]], 14);
    p.poly([[110, 40], [186, 20], [186, 50], [110, 70]], col, 8);
  }
};

export const fxStars = (p: Pen, t: number) => {
  for (let i = 0; i < 4; i++) {
    const a = t * Math.PI * 2 + (i * Math.PI) / 2;
    const x = 210 + 150 * Math.cos(a);
    const y = 110 + 40 * Math.sin(a);
    const pts: Pt[] = [];
    for (let k = 0; k < 10; k++) {
      const r = k % 2 ? 14 : 34;
      const b = rad(k * 36 - 90);
      pts.push([x + r * Math.cos(b), y + r * Math.sin(b)]);
    }
    p.poly(pts, '#ffd84a', 6);
  }
};

export const fxCreak = (p: Pen, t: number) => {
  const j = 6 * Math.sin(t * 40);
  for (const a of [-30, 0, 30]) {
    const b = rad(a - 90);
    p.stroke(
      [
        [150 + 70 * Math.cos(b) + j, 230 + 70 * Math.sin(b)],
        [150 + 100 * Math.cos(b) + 10 + j, 230 + 100 * Math.sin(b)],
        [150 + 130 * Math.cos(b) + j, 230 + 130 * Math.sin(b)],
      ],
      10
    );
  }
};

export const fxRing = (p: Pen, t: number) => {
  const g = p.g;
  for (let k = 0; k < 3; k++) {
    const u = t - k * 0.22;
    if (u <= 0 || u >= 1) continue;
    g.beginPath();
    g.ellipse(300, 300, 60 + 230 * u, 60 + 230 * u, 0, 0, Math.PI * 2);
    g.strokeStyle = k === 0 ? '#f6fcff' : '#cfe8fa';
    g.lineWidth = 9 * (1 - u) + 3;
    g.stroke();
  }
};

export const fxExplosion = (p: Pen, t: number) => {
  const u = clamp(t, 0, 1);
  const g = p.g;
  const rOuter = 70 + 200 * Math.sin(Math.min(1, u * 1.2) * Math.PI * 0.5);
  const alpha = u < 0.75 ? 1 : Math.max(0, 1 - (u - 0.75) / 0.25);
  g.save();
  g.globalAlpha = alpha;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + u * 0.8;
    const dist = rOuter * 0.58;
    p.ell(250 + Math.cos(a) * dist, 250 + Math.sin(a) * dist, rOuter * 0.42, rOuter * 0.38, '#ea580c', 6);
  }
  p.ell(250, 250, rOuter * 0.78, rOuter * 0.74, '#f97316', 7);
  p.ell(250, 250, rOuter * 0.48, rOuter * 0.45, '#fef08a', 0);
  p.ell(250, 250, rOuter * 0.24, rOuter * 0.22, '#ffffff', 0);
  g.restore();
};

export const fxHeat = (p: Pen, t: number) => {
  const g = p.g;
  g.save();
  for (let i = 0; i < 4; i++) {
    const x0 = 90 + i * 75;
    const phase = (t + i * 0.23) % 1;
    const yBot = 360 - phase * 110;
    const pts: Pt[] = [];
    for (let s = 0; s <= 10; s++) {
      const k = s / 10;
      pts.push([x0 + Math.sin(k * Math.PI * 3 + phase * Math.PI * 4) * 14, yBot - k * 140]);
    }
    g.globalAlpha = Math.sin(phase * Math.PI) * 0.72;
    p.stroke(pts, 7, i % 2 === 0 ? '#fb923c' : '#fef08a');
  }
  g.restore();
};
