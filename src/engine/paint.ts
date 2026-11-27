// Painted canvas textures (storybook look). All deterministic (seeded) and zero-Three-dependency.
export const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
};

const cv = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

const hex = (c: string): [number, number, number] => {
  const clean = c.startsWith('#') ? c.slice(1) : c;
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  const n = parseInt(full, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const toHex = (r: number, g: number, b: number): string => {
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${f(r)}${f(g)}${f(b)}`;
};

export const tint = (c: string, k: number): string => {
  const [r, g, b] = hex(c);
  return toHex(r * k, g * k, b * k);
};

export const mixc = (a: string, b: string, t: number): string => {
  const A = hex(a);
  const B = hex(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
};

const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
};

const hue2rgb = (p: number, q: number, t: number) => {
  let u = t;
  if (u < 0) u += 1;
  if (u > 1) u -= 1;
  if (u < 1 / 6) return p + (q - p) * 6 * u;
  if (u < 1 / 2) return q;
  if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
  return p;
};

const hslToRgb = (h: number, s: number, l: number): [number, number, number] => {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3) * 255, hue2rgb(p, q, h) * 255, hue2rgb(p, q, h - 1 / 3) * 255];
};

/** Per-tile colour jitter in HSL: lightness x(1 +- dv), hue +- dh degrees, saturation x(1 +- ds) */
const jit = (r: () => number, hexCol: string, dv = 0.1, dh = 5, ds = 0.15): string => {
  const [R, G, B] = hex(hexCol);
  const [h, s, l] = rgbToHsl(R, G, B);
  const k = (a: number) => 1 + (r() * 2 - 1) * a;
  const nh = (h + ((r() * 2 - 1) * dh) / 360 + 1) % 1;
  const ns = Math.min(1, Math.max(0, s * k(ds)));
  const nl = Math.min(0.97, Math.max(0.03, l * k(dv)));
  const [rr, gg, bb] = hslToRgb(nh, ns, nl);
  return toHex(rr, gg, bb);
};

const dim = (hexCol: string, k: number): string => {
  const [R, G, B] = hex(hexCol);
  const [h, s, l] = rgbToHsl(R, G, B);
  const [rr, gg, bb] = hslToRgb(h, s, Math.min(0.92, Math.max(0.04, l * k)));
  return toHex(rr, gg, bb);
};

const offsetHslHex = (hexCol: string, dh: number, ds: number, dl: number): string => {
  const [R, G, B] = hex(hexCol);
  const [h, s, l] = rgbToHsl(R, G, B);
  const [rr, gg, bb] = hslToRgb((h + dh + 1) % 1, Math.min(1, Math.max(0, s + ds)), Math.min(0.98, Math.max(0.02, l + dl)));
  return toHex(rr, gg, bb);
};

const pick = <T,>(r: () => number, a: T[]): T => a[Math.floor(r() * a.length) % a.length];
const U = (r: () => number, a: number, b: number) => a + (b - a) * r();
const TAU = Math.PI * 2;

const wrapDraw = (g: CanvasRenderingContext2D, W: number, H: number, fn: () => void) => {
  for (const dx of [-W, 0, W]) {
    for (const dy of [-H, 0, H]) {
      g.save();
      g.translate(dx, dy);
      fn();
      g.restore();
    }
  }
};

const wrapX = (W: number, x: number, w: number, fn: (x: number) => void) => {
  fn(x);
  if (x + w > W) fn(x - W);
  if (x < 0) fn(x + W);
};

const wrap2 = (W: number, H: number, x: number, y: number, rad: number, fn: (x: number, y: number) => void) => {
  for (const ox of [0, -W, W]) {
    for (const oy of [0, -H, H]) {
      const X = x + ox;
      const Y = y + oy;
      if (X + rad > 0 && X - rad < W && Y + rad > 0 && Y - rad < H) fn(X, Y);
    }
  }
};

const rr = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, k: number) => {
  const r = Math.max(0, Math.min(k, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
};

const blotch = (g: CanvasRenderingContext2D, x: number, y: number, rad: number, sx: number, rgb: string, a: number) => {
  g.save();
  g.translate(x, y);
  g.scale(sx, 1);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, rad);
  gr.addColorStop(0, `rgba(${rgb},${a})`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.fillRect(-rad, -rad, rad * 2, rad * 2);
  g.restore();
};

const grain = (
  g: CanvasRenderingContext2D,
  r: () => number,
  W: number,
  x: number,
  y: number,
  len: number,
  amp: number,
  lw: number,
  col: string
) => {
  const n = Math.max(2, Math.round(len / 180));
  const dy = Array.from({ length: n + 1 }, () => (r() - 0.5) * 2 * amp);
  wrapX(W, x, len, (xx) => {
    g.strokeStyle = col;
    g.lineWidth = lw;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(xx, y + dy[0]);
    for (let i = 1; i <= n; i++) {
      const x1 = xx + (len * i) / n;
      g.quadraticCurveTo(x1 - len / n / 2, y + (dy[i - 1] + dy[i]) / 2 + (i % 2 ? 0.3 : -0.3) * amp, x1, y + dy[i]);
    }
    g.stroke();
  });
};

const nail = (g: CanvasRenderingContext2D, x: number, y: number, rad: number, col = '#3a2212') => {
  g.fillStyle = col;
  g.beginPath();
  g.arc(x, y, rad, 0, TAU);
  g.fill();
  g.fillStyle = 'rgba(255,240,215,0.55)';
  g.beginPath();
  g.arc(x - rad * 0.32, y - rad * 0.32, rad * 0.36, 0, TAU);
  g.fill();
};

const makeBlobPts = (x: number, y: number, r: number, rnd: () => number, n = 9, sq = 1): [number, number][] => {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rrVal = r * (0.7 + 0.5 * rnd());
    pts.push([x + Math.cos(a) * rrVal, y + Math.sin(a) * rrVal * sq]);
  }
  return pts;
};

const drawPts = (g: CanvasRenderingContext2D, pts: [number, number][]) => {
  g.beginPath();
  pts.forEach(([px, py], idx) => (idx ? g.lineTo(px, py) : g.moveTo(px, py)));
  g.closePath();
};

export const rockTex = (seed = 1, S = 1024): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  const tones = ['#a58c72', '#97806a', '#b39a7c', '#8b7462', '#a9917a', '#9c8670'];
  g.fillStyle = '#a28a71';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 85; i++) {
    const pts = makeBlobPts(r() * S, r() * S, (40 + r() * 140) * sc, r, 10, 0.52);
    const col = tones[(r() * tones.length) | 0];
    wrapDraw(g, S, S, () => {
      drawPts(g, pts);
      g.fillStyle = col;
      g.fill();
    });
  }
  // Fine sedimentary strata & highlight rims for realistic rock bump relief
  g.globalAlpha = 0.44;
  for (let i = 0; i < 36; i++) {
    const y = r() * S;
    const x0 = r() * S;
    const len = (120 + r() * 340) * sc;
    const pts: [number, number][] = [[x0, y]];
    for (let t = 1; t <= 10; t++) pts.push([x0 + (len * t) / 10, y + (r() - 0.5) * 18 * sc]);
    const lw = (2.2 + r() * 3.0) * sc;
    wrapDraw(g, S, S, () => {
      g.beginPath();
      pts.forEach(([px, py], k) => (k ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.strokeStyle = '#5e4c40';
      g.lineWidth = lw;
      g.lineCap = 'round';
      g.stroke();
      g.beginPath();
      pts.forEach(([px, py], k) => (k ? g.lineTo(px, py - lw * 0.7) : g.moveTo(px, py - lw * 0.7)));
      g.strokeStyle = 'rgba(236, 218, 195, 0.45)';
      g.lineWidth = Math.max(1, lw * 0.45);
      g.stroke();
    });
  }
  g.globalAlpha = 0.74;
  for (let i = 0; i < 38; i++) {
    let x = r() * S;
    let y = r() * S;
    let a = r() * Math.PI * 2;
    const pts: [number, number][] = [[x, y]];
    for (let t = 0; t < 7; t++) {
      a += (r() - 0.5) * 1.1;
      x += Math.cos(a) * (10 + r() * 22) * sc;
      y += Math.sin(a) * (10 + r() * 22) * sc;
      pts.push([x, y]);
    }
    const lw = (1.5 + r() * 1.8) * sc;
    wrapDraw(g, S, S, () => {
      g.beginPath();
      pts.forEach(([px, py], k) => (k ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.strokeStyle = '#4a3a31';
      g.lineWidth = lw;
      g.lineJoin = 'round';
      g.stroke();
    });
  }
  // High-frequency mineral flecks & chisel highlights
  g.globalAlpha = 0.6;
  for (let i = 0; i < 420; i++) {
    const x = r() * S;
    const y = r() * S;
    const rad = (1.1 + r() * 3.4) * sc;
    const col = r() < 0.55 ? '#c6b092' : r() < 0.75 ? '#7a6554' : '#57463a';
    wrapDraw(g, S, S, () => {
      g.fillStyle = col;
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    });
  }
  g.globalAlpha = 1;
  return c;
};

export const dirtTex = (seed = 2, S = 1024, base = '#c79c6a'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 100; i++) {
    const pts = makeBlobPts(r() * S, r() * S, (30 + r() * 120) * sc, r, 9, 0.7);
    const col = r() < 0.5 ? tint(base, 0.92 + r() * 0.05) : tint(base, 1.04 + r() * 0.05);
    wrapDraw(g, S, S, () => {
      drawPts(g, pts);
      g.fillStyle = col;
      g.fill();
    });
  }
  for (let i = 0; i < 780; i++) {
    const x = r() * S;
    const y = r() * S;
    const rad = (1.1 + r() * 3.6) * sc;
    const ang = r() * 3;
    const col = r() < 0.5 ? tint(base, 0.72) : tint(base, 1.16);
    wrapDraw(g, S, S, () => {
      g.fillStyle = col;
      g.beginPath();
      g.ellipse(x, y, rad, rad * 0.7, ang, 0, Math.PI * 2);
      g.fill();
    });
  }
  g.globalAlpha = 0.45;
  for (let i = 0; i < 48; i++) {
    const x = r() * S;
    const y = r() * S;
    const a = r() * Math.PI;
    const len = (24 + r() * 28) * sc;
    g.strokeStyle = tint(base, 0.78);
    g.lineWidth = Math.max(1.2, 2 * sc);
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  g.globalAlpha = 1;
  return c;
};

/** Grass & field painter: broad soft radial patches + directional tufts + sparse flowers on meadow green */
export const grassTex = (seed = 3, S = 1024, base = '#73b23d'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const isMeadow = base === '#73b23d' || base === '#a7a75a';
  const fillCol = base === '#a7a75a' ? '#73b23d' : base;
  g.fillStyle = fillCol;
  g.fillRect(0, 0, S, S);

  const [lr, lg, lb] = hex(tint(fillCol, 1.15));
  const [dr, dg, db] = hex(tint(fillCol, 0.82));
  const lightRgb = `${lr},${lg},${lb}`;
  const darkRgb = `${dr},${dg},${db}`;
  const sc = S / 1024;

  for (let i = 0; i < 16; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const rad = U(r, 120, 320) * sc;
    const isLight = r() > 0.5;
    wrap2(S, S, x, y, rad * 1.4, (xx, yy) =>
      blotch(g, xx, yy, rad, 1.4, isMeadow ? (isLight ? '140,198,80' : '92,154,48') : isLight ? lightRgb : darkRgb, 0.34)
    );
  }

  g.lineWidth = Math.max(1.2, 2 * sc);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const tuftCount = Math.round(2200 * (S / 1024));
  const lightStroke = isMeadow ? 'rgba(165,218,98,0.38)' : `rgba(${lr},${lg},${lb},0.40)`;
  const darkStroke = isMeadow ? 'rgba(78,138,38,0.48)' : `rgba(${dr},${dg},${db},0.48)`;

  for (let i = 0; i < tuftCount; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const h = U(r, 7, 16) * sc;
    const lean = U(r, -3, 3) * sc;
    const isLight = r() < 0.4;
    wrap2(S, S, x, y, 20 * sc, (xx, yy) => {
      g.strokeStyle = isLight ? lightStroke : darkStroke;
      g.beginPath();
      g.moveTo(xx - 3 * sc + lean, yy - h);
      g.lineTo(xx, yy);
      g.lineTo(xx + 3 * sc + lean, yy - h * 0.8);
      g.stroke();
    });
  }

  if (isMeadow) {
    for (let i = 0; i < 16; i++) {
      const x = U(r, 0, S);
      const y = U(r, 0, S);
      const col = pick(r, ['#f7f3e8', '#f4d24a', '#f3a9bb', '#f7f3e8']);
      wrap2(S, S, x, y, 8 * sc, (xx, yy) => {
        g.fillStyle = col;
        g.beginPath();
        g.arc(xx, yy, Math.max(1.8, 3.5 * sc), 0, TAU);
        g.fill();
        g.fillStyle = 'rgba(240,190,60,0.9)';
        g.beginPath();
        g.arc(xx, yy, Math.max(0.8, 1.3 * sc), 0, TAU);
        g.fill();
      });
    }
  }
  return c;
};

export const mudTex = (seed = 4, S = 1024, base = '#c98f5a'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 512;
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 48; i++) {
    const pts = makeBlobPts(r() * S, r() * S, (20 + r() * 80) * sc, r, 9, 0.8);
    const col = r() < 0.5 ? tint(base, 0.94) : tint(base, 1.05);
    wrapDraw(g, S, S, () => {
      drawPts(g, pts);
      g.fillStyle = col;
      g.fill();
    });
  }
  for (let i = 0; i < 18; i++) {
    let x = r() * S;
    let y = r() * S;
    const pts: [number, number][] = [[x, y]];
    for (let t = 0; t < 4; t++) {
      x += (r() - 0.5) * 30 * sc;
      y += (8 + r() * 18) * sc;
      pts.push([x, y]);
    }
    wrapDraw(g, S, S, () => {
      g.beginPath();
      pts.forEach(([px, py], idx) => (idx ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.strokeStyle = tint(base, 0.62);
      g.lineWidth = Math.max(1.5, 2 * sc);
      g.stroke();
    });
  }
  return c;
};

/** Hand-painted roof courses (terracotta or slate): rounded pan gradient + lower-lip highlight + course shadow */
export const tileTex = (seed = 5, S = 1024, slate = false, col?: string): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  const C = 64 * sc;
  const TW = (slate ? 52 : 77) * sc;
  g.fillStyle = col || (slate ? '#848e9e' : '#b85f44');
  g.fillRect(0, 0, S, S);

  const rows = Math.round(S / C);
  for (let row = 0; row < rows; row++) {
    const y = row * C;
    const off = (row % 2) * (TW / 2) + U(r, -6, 6) * sc;
    const n = Math.ceil(S / TW) + 1;
    for (let i = 0; i < n; i++) {
      const x = i * TW - off;
      const tone = U(r, -1, 1);
      const fill = tone > 0 ? `rgba(255,240,225,${(0.1 * tone).toFixed(3)})` : `rgba(60,25,20,${(-0.1 * tone).toFixed(3)})`;
      wrapX(S, x, TW, (xx) => {
        g.fillStyle = fill;
        g.fillRect(xx, y, TW, C);
        const gr = g.createLinearGradient(xx, 0, xx + TW, 0);
        gr.addColorStop(0, 'rgba(255,240,225,0.12)');
        gr.addColorStop(0.55, 'rgba(255,240,225,0)');
        gr.addColorStop(1, slate ? 'rgba(20,25,35,0.10)' : 'rgba(60,25,20,0.12)');
        g.fillStyle = gr;
        g.fillRect(xx, y, TW, C);
        g.fillStyle = slate ? 'rgba(20,25,35,0.25)' : 'rgba(60,25,20,0.22)';
        g.fillRect(xx, y, Math.max(1, 2 * sc), C);
      });
    }
    g.fillStyle = slate ? 'rgba(220,230,245,0.18)' : 'rgba(255,235,220,0.22)';
    g.fillRect(0, y + C - 9 * sc, S, Math.max(1.5, 3 * sc));
    g.fillStyle = slate ? 'rgba(15,20,30,0.32)' : 'rgba(55,22,18,0.32)';
    g.fillRect(0, y + C - 5 * sc, S, Math.max(2, 5 * sc));
  }
  for (let i = 0; i < 18; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const rad = U(r, 40, 120) * sc;
    wrap2(S, S, x, y, rad * 1.5, (xx, yy) => blotch(g, xx, yy, rad, 1.5, '70,60,40', 0.08));
  }
  return c;
};

export const thatchTex = (seed = 6, S = 1024): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 512;
  g.fillStyle = '#c9a35a';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 3600; i++) {
    const x = r() * S;
    const y = r() * S;
    const l = (16 + r() * 30) * sc;
    g.strokeStyle = ['#d8b56c', '#b48d48', '#e3c27c', '#9f7a3c'][(r() * 4) | 0];
    g.lineWidth = (1.6 + r() * 1.4) * sc;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * 6 * sc, y + l);
    g.stroke();
  }
  for (let j = 0; j < 6; j++) {
    g.fillStyle = 'rgba(90,60,30,0.25)';
    g.fillRect(0, j * (S / 6) + S / 12, S, 6 * sc);
  }
  return c;
};

/** Hand-painted ochre/tan planks with seamless grain, knots, bevels, butt joints, and nail glints */
export const woodTex = (seed = 7, S = 1024, base = '#c69466'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  const n = 8;
  const B = S / n;
  const GAP = Math.max(2, 6 * sc);
  const isDefault = base === '#c69466' || base === '#9a6a40';
  const fills = isDefault ? ['#c99669', '#c18e64', '#d19f6e', '#bb8961', '#c69466', '#c79b6f'] : [base];

  for (let i = 0; i < n; i++) {
    const y = i * B;
    g.save();
    g.beginPath();
    g.rect(0, y, S, B);
    g.clip();

    g.fillStyle = jit(r, pick(r, fills), 0.06, 3, 0.08);
    g.fillRect(0, y, S, B);

    for (let k = 0; k < 5; k++) {
      const x = U(r, 0, S);
      const rad = U(r, 60, 140) * sc;
      const light = r() > 0.5;
      wrapX(S, x - rad * 3, rad * 6, (xx) =>
        blotch(g, xx + rad * 3, y + B / 2, rad, 3, light ? '255,236,200' : '110,60,25', light ? 0.12 : 0.1)
      );
    }

    for (let k = 0; k < 14; k++) {
      const light = r() < 0.25;
      grain(
        g,
        r,
        S,
        U(r, 0, S),
        y + U(r, 8 * sc, B - 8 * sc),
        U(r, 250, 800) * sc,
        U(r, 1.5, 5) * sc,
        Math.max(1, U(r, 1.2, 2.4) * sc),
        light ? 'rgba(255,232,195,0.22)' : 'rgba(95,48,18,0.28)'
      );
    }

    for (let k = 0; k < 3; k++) {
      grain(
        g,
        r,
        S,
        U(r, 0, S),
        y + U(r, 15 * sc, B - 15 * sc),
        U(r, 450, 950) * sc,
        U(r, 2, 6) * sc,
        Math.max(1.2, 2.2 * sc),
        'rgba(70,32,10,0.36)'
      );
    }

    if (r() < 0.35) {
      const kx = U(r, 60 * sc, S - 60 * sc);
      const ky = y + U(r, 35 * sc, B - 35 * sc);
      const rx = U(r, 8, 14) * sc;
      const ry = rx * U(r, 0.45, 0.6);
      g.strokeStyle = 'rgba(140,82,36,0.22)';
      g.lineWidth = Math.max(1, 1.5 * sc);
      g.beginPath();
      g.ellipse(kx, ky, rx * 2.2, ry * 1.9, 0, 0, TAU);
      g.stroke();
      g.fillStyle = 'rgba(150,88,38,0.32)';
      g.beginPath();
      g.ellipse(kx, ky, rx, ry, 0, 0, TAU);
      g.fill();
      g.strokeStyle = 'rgba(105,55,22,0.55)';
      g.stroke();
    }

    // Sunlit top lip & shaded bottom lip
    g.fillStyle = 'rgba(255,238,200,0.35)';
    g.fillRect(0, y + GAP / 2 + 1, S, Math.max(1, 2 * sc));
    const sh = g.createLinearGradient(0, y + B - GAP / 2 - 12 * sc, 0, y + B - GAP / 2);
    sh.addColorStop(0, 'rgba(80,35,10,0)');
    sh.addColorStop(1, 'rgba(80,35,10,0.24)');
    g.fillStyle = sh;
    g.fillRect(0, y + B - GAP / 2 - 12 * sc, S, 12 * sc);

    // Butt joint + nails
    const jx = U(r, 50 * sc, S - 50 * sc);
    g.fillStyle = '#24110a';
    g.fillRect(jx - 2 * sc, y, Math.max(2, 4 * sc), B);
    g.fillStyle = 'rgba(255,238,200,0.30)';
    g.fillRect(jx + 2 * sc, y, Math.max(1, 1.5 * sc), B);
    for (const nx of [jx - 14 * sc, jx + 14 * sc]) {
      for (const f of [0.28, 0.72]) nail(g, nx, y + B * f, Math.max(1.8, 3.2 * sc), '#22140c');
    }
    for (const nx of [S * 0.25, S * 0.75]) {
      for (const f of [0.3, 0.7]) nail(g, nx + U(r, -2, 2) * sc, y + B * f, Math.max(1.8, 3.2 * sc), '#22140c');
    }
    g.restore();
  }

  for (let i = 0; i <= n; i++) {
    g.fillStyle = 'rgba(40,18,8,0.6)';
    g.fillRect(0, i * B - GAP / 2 - 2 * sc, S, GAP + 4 * sc);
    g.fillStyle = '#1c0c05';
    g.fillRect(0, i * B - GAP / 2, S, GAP);
  }
  return c;
};

export const leafTex = (seed = 8, S = 1024, base = '#5f8a3a'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 512;
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 200; i++) {
    const pts = makeBlobPts(r() * S, r() * S, (16 + r() * 40) * sc, r, 8, 0.8);
    const col = [tint(base, 0.82), tint(base, 1.12), tint(base, 0.95), tint(base, 1.25)][(r() * 4) | 0];
    const strokeCol = tint(base, 0.6);
    wrapDraw(g, S, S, () => {
      drawPts(g, pts);
      g.fillStyle = col;
      g.fill();
      g.strokeStyle = strokeCol;
      g.lineWidth = Math.max(1.5, 2 * sc);
      g.stroke();
    });
  }
  return c;
};

/** Pole-to-pole canopy gradient + delicate leaf-clump arcs for smooth sphere tree lobes */
export const leafCanopyTex = (seed = 8, base = '#5aa83c'): HTMLCanvasElement => {
  const W = 512;
  const H = 256;
  const c = cv(W, H);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const top = offsetHslHex(base, 0.012, 0.03, 0.08);
  const bot = offsetHslHex(base, -0.015, 0.0, -0.08);
  const gr = g.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0, top);
  gr.addColorStop(0.42, base);
  gr.addColorStop(1, bot);
  g.fillStyle = gr;
  g.fillRect(0, 0, W, H);
  for (let k = 0; k < 84; k++) {
    const x = r() * W;
    const y = 16 + r() * (H - 32);
    const rad = 8 + r() * 16;
    const light = y < H * 0.5 ? r() < 0.7 : r() < 0.25;
    for (const ox of [-W, 0, W]) {
      g.strokeStyle = light ? 'rgba(225,255,170,0.24)' : 'rgba(20,70,30,0.22)';
      g.lineWidth = 3.5;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(x + ox, y + rad * 0.6, rad, Math.PI * 1.15, Math.PI * 1.85);
      g.stroke();
    }
  }
  return c;
};

/** Warm sandstone ashlar courses (avoids neutral grey turning lavender under blue-violet toon shadows) */
export const stoneTex = (seed = 15, S = 1024, base = '#d6c4a8', mortar = '#a08e76'): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  const isDefault = base === '#d6c4a8' || base === '#a6a9b2';
  const cols = isDefault ? ['#d6c4a8', '#cbb89c', '#decfb5', '#c2ae91', '#d0bea2'] : [base];
  const RH = 128 * sc;
  const J = Math.max(2.5, 7 * sc);

  g.fillStyle = isDefault ? mortar : tint(base, 0.74);
  g.fillRect(0, 0, S, S);

  const rows = Math.round(S / RH);
  for (let row = 0; row < rows; row++) {
    const y = row * RH;
    const ws: number[] = [];
    let sum = 0;
    while (sum < S) {
      const w = U(r, 200, 360) * sc;
      ws.push(w);
      sum += w;
    }
    const k = S / sum;
    let x = (row % 2) * 140 * sc + U(r, 0, 60 * sc);
    for (const w0 of ws) {
      const w = w0 * k;
      const col = jit(r, pick(r, cols), 0.1, 5, 0.18);
      const dl = U(r, -1, 1);
      const sp = Array.from({ length: 14 }, () => [r(), r(), U(r, 1, 2.2) * sc, r() < 0.6 ? 1 : 0]);
      const crack = r() < 0.18 ? Array.from({ length: 4 }, () => [r(), r()]) : null;
      wrapX(S, x % S, w, (xx) => {
        const X = xx + J / 2;
        const Y = y + J / 2;
        const BW = w - J;
        const BH = RH - J;
        rr(g, X, Y, BW, BH, 5 * sc);
        g.fillStyle = col;
        g.fill();
        g.fillStyle = dl > 0 ? `rgba(255,252,245,${(0.07 * dl).toFixed(3)})` : `rgba(70,55,45,${(-0.06 * dl).toFixed(3)})`;
        g.fill();
        g.fillStyle = 'rgba(255,252,245,0.22)';
        g.fillRect(X + 3 * sc, Y, BW - 6 * sc, Math.max(1.5, 6 * sc));
        g.fillStyle = 'rgba(255,252,245,0.10)';
        g.fillRect(X, Y + 4 * sc, Math.max(1, 4 * sc), BH - 8 * sc);
        g.fillStyle = 'rgba(70,55,45,0.14)';
        g.fillRect(X + 3 * sc, Y + BH - 5 * sc, BW - 6 * sc, Math.max(1.5, 5 * sc));
        for (const [u, v, s, dark] of sp) {
          g.fillStyle = dark ? 'rgba(95,82,72,0.38)' : 'rgba(255,255,255,0.35)';
          g.beginPath();
          g.arc(X + 6 * sc + u * (BW - 12 * sc), Y + 8 * sc + v * (BH - 16 * sc), Math.max(0.8, s), 0, TAU);
          g.fill();
        }
        if (crack) {
          g.strokeStyle = 'rgba(110,90,70,0.45)';
          g.lineWidth = Math.max(0.8, 1.2 * sc);
          g.beginPath();
          crack.forEach(([u, v], idx) => {
            const px = X + 10 * sc + u * (BW - 20 * sc);
            const py = Y + 10 * sc + v * (BH - 20 * sc);
            if (idx) g.lineTo(px, py);
            else g.moveTo(px, py);
          });
          g.stroke();
        }
      });
      x += w;
    }
  }

  for (let i = 0; i < 12; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const rad = U(r, 50, 170) * sc;
    const dark = r() < 0.75;
    wrap2(S, S, x, y, rad * 1.4, (xx, yy) =>
      blotch(g, xx, yy, rad, 1.4, dark ? '105,82,55' : '255,246,225', dark ? U(r, 0.07, 0.13) : 0.09)
    );
  }
  for (let i = 0; i < 7; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S * 0.8);
    const w = U(r, 8, 26) * sc;
    const h = U(r, 90, 300) * sc;
    const gr = g.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, 'rgba(95,75,52,0.14)');
    gr.addColorStop(1, 'rgba(95,75,52,0)');
    wrapX(S, x, w, (xx) => {
      g.fillStyle = gr;
      g.fillRect(xx, y, w, h);
    });
  }
  return c;
};

/** Granite cobble setts in staggered courses with warm sand joints and subtle grit/pebbles */
export const cobbleTex = (seed = 21, S = 2048): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 2048;
  const N = 48;
  const CH = S / N;
  const J = Math.max(1.5, 5 * sc);
  g.fillStyle = '#867967';
  g.fillRect(0, 0, S, S);
  const cols = ['#c4b6a0', '#b8aa93', '#cdc1ab', '#af9f88', '#c7baa3', '#bdb19b', '#b8ad9c'];

  for (let row = 0; row < N; row++) {
    const y = row * CH;
    const ws: number[] = [];
    let sum = 0;
    while (sum < S) {
      const w = U(r, 48, 72) * sc;
      ws.push(w);
      sum += w;
    }
    const k = S / sum;
    let x = U(r, 0, 60 * sc);
    for (const w0 of ws) {
      const w = w0 * k;
      const col = jit(r, pick(r, cols), 0.1, 6, 0.2);
      const dy = U(r, -1.5, 1.5) * sc;
      const rad = U(r, 7, 12) * sc;
      const sp = Array.from({ length: 3 }, () => [r(), r(), r() < 0.5 ? 1 : 0]);
      wrapX(S, x % S, w, (xx) => {
        const X = xx + J / 2;
        const Y = y + J / 2 + dy;
        const W = w - J;
        const H = CH - J;
        rr(g, X, Y, W, H, rad);
        g.fillStyle = col;
        g.fill();
        g.save();
        rr(g, X, Y, W, H, rad);
        g.clip();
        const gr = g.createLinearGradient(X, Y, X + W * 0.6, Y + H);
        gr.addColorStop(0, 'rgba(255,250,240,0.24)');
        gr.addColorStop(0.5, 'rgba(255,250,240,0)');
        gr.addColorStop(1, 'rgba(70,58,45,0.20)');
        g.fillStyle = gr;
        g.fillRect(X, Y, W, H);
        g.restore();
        for (const [u, v, d] of sp) {
          g.fillStyle = d ? 'rgba(90,80,68,0.38)' : 'rgba(255,255,255,0.34)';
          g.beginPath();
          g.arc(X + 3 * sc + u * (W - 6 * sc), Y + 3 * sc + v * (H - 6 * sc), Math.max(0.7, 1.5 * sc), 0, TAU);
          g.fill();
        }
      });
      x += w;
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const rad = U(r, 60, 200) * sc;
    const d = r() < 0.7;
    wrap2(S, S, x, y, rad * 1.3, (xx, yy) =>
      blotch(g, xx, yy, rad, 1.3, d ? '90,70,48' : '255,244,220', d ? U(r, 0.06, 0.12) : 0.1)
    );
  }
  for (let i = 0; i < 240; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const rx = Math.max(1, U(r, 2, 5) * sc);
    const d = r() < 0.4;
    wrap2(S, S, x, y, 8 * sc, (xx, yy) => {
      g.fillStyle = d ? 'rgba(95,78,58,0.55)' : pick(r, ['rgba(245,232,205,0.8)', 'rgba(230,214,185,0.8)']);
      g.beginPath();
      g.ellipse(xx, yy, rx, rx * 0.75, 0, 0, TAU);
      g.fill();
    });
  }
  return c;
};

const brickCol = (r: () => number) => {
  const c = jit(r, pick(r, ['#c0583a', '#b44f35', '#c8643f', '#a94a33', '#cf6e45', '#b9603f']), 0.24, 6, 0.15);
  const u = r();
  return u < 0.12 ? dim(c, 0.68) : u > 0.9 ? dim(c, 1.22) : c;
};

/** Running-bond hand-laid brick with clinker & bleached variation */
export const brickTex = (seed = 9, S = 1024): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 512;
  const rows = 16;
  const cols = 8;
  const bw = S / cols;
  const bh = S / rows;
  g.fillStyle = '#e6d3b3';
  g.fillRect(0, 0, S, S);
  for (let row = 0; row < rows; row++) {
    for (let i = 0; i < cols; i++) {
      const col = brickCol(r);
      const x = i * bw + (row % 2) * (bw / 2) + 2 * sc;
      const y = row * bh + 2 * sc;
      for (const ox of [0, -S]) {
        g.fillStyle = col;
        g.fillRect(x + ox, y, bw - 4 * sc, bh - 4 * sc);
        g.fillStyle = 'rgba(255,235,210,0.18)';
        g.fillRect(x + ox + 2 * sc, y, bw - 8 * sc, Math.max(1, 3 * sc));
        g.fillStyle = 'rgba(70,30,20,0.16)';
        g.fillRect(x + ox + 2 * sc, y + bh - 7 * sc, bw - 8 * sc, Math.max(1, 3 * sc));
      }
    }
  }
  for (let i = 0; i < 12; i++) {
    const x = r() * S;
    const y = r() * S;
    const rad = (30 + r() * 70) * sc;
    wrap2(S, S, x, y, rad * 1.3, (xx, yy) => blotch(g, xx, yy, rad, 1.3, '70,45,35', 0.12));
  }
  return c;
};

export interface FacadeOptions {
  wall: string;
  shutter: string;
  door?: boolean;
  timber?: boolean;
  brick?: boolean;
  rustic?: boolean;
  seed?: number;
}

/** Painted plaster / timber / brick facade with shutters, blue-violet glass glints, curtains, and arched door */
export const facadeTex = (wm: number, hm: number, o: FacadeOptions, maxPxPerM = 128): HTMLCanvasElement => {
  const PX = Math.min(maxPxPerM, 1536 / Math.max(wm, hm));
  const W = Math.max(128, Math.round(wm * PX));
  const H = Math.max(128, Math.round(hm * PX));
  const c = cv(W, H);
  const g = c.getContext('2d')!;
  const r = rng((o.seed ?? 31) + Math.round(wm * 17 + hm * 53));
  const m = (v: number) => v * PX;

  if (o.brick) {
    g.fillStyle = '#e9d3b4';
    g.fillRect(0, 0, W, H);
    const bw = m(0.25);
    const bh = m(0.085);
    for (let y = 0, row = 0; y < H; y += bh, row++) {
      for (let x = -((row % 2) * bw) / 2; x < W; x += bw) {
        g.fillStyle = brickCol(r);
        g.fillRect(x + 1, y + 1, Math.max(1, bw - 2), Math.max(1, bh - 2));
      }
    }
    const n = Math.round((wm * hm) / 12) + 3;
    for (let i = 0; i < n; i++) blotch(g, U(r, 0, W), U(r, 0, H), m(U(r, 0.4, 1.4)), 1.4, '70,40,30', U(r, 0.06, 0.12));
  } else {
    g.fillStyle = o.wall;
    g.fillRect(0, 0, W, H);
    const n = Math.round((wm * hm) / 3) + 6;
    for (let i = 0; i < n; i++) {
      const light = r() > 0.5;
      blotch(g, U(r, 0, W), U(r, 0, H), m(U(r, 0.4, 1.5)), 1.5, light ? '255,255,255' : '120,90,60', light ? 0.07 : 0.05);
    }
    for (let i = 0; i < 4; i++) {
      let x = U(r, 0, W);
      let y = U(r, 0, H * 0.8);
      g.strokeStyle = 'rgba(120,100,80,0.35)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 4; k++) {
        x += m(U(r, -0.08, 0.08));
        y += m(U(r, 0.04, 0.12));
        g.lineTo(x, y);
      }
      g.stroke();
    }
  }

  const floors = o.rustic ? 1 : Math.max(1, Math.floor(hm / 2.8));
  const nWin = o.rustic ? Math.max(1, Math.min(2, Math.floor(wm / 2.4))) : Math.max(1, Math.floor(wm / 2.2));
  g.fillStyle = 'rgba(70,55,45,0.28)';
  g.fillRect(0, H - m(0.45), W, m(0.45));
  g.fillStyle = 'rgba(70,55,45,0.35)';
  g.fillRect(0, H - m(0.45), W, 2);

  const timberBeam = (x: number, y: number, w: number, h: number) => {
    g.fillStyle = '#6e4a30';
    g.fillRect(x, y, w, h);
    g.strokeStyle = 'rgba(40,25,15,0.5)';
    g.lineWidth = 1.5;
    g.strokeRect(x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2));
    g.fillStyle = 'rgba(255,230,200,0.22)';
    g.fillRect(x + 2, y + 2, Math.max(1, w - 4), 2);
  };
  if (o.timber) {
    const t = m(0.18);
    timberBeam(0, 0, t, H);
    timberBeam(W - t, 0, t, H);
    timberBeam(0, 0, W, t);
    for (let fl = 1; fl < floors; fl++) timberBeam(0, H - m(fl * 2.8) - t / 2, W, t);
    for (let i = 1; i < nWin; i++) timberBeam((i * W) / nWin - t / 2, 0, t, Math.max(0, H - m(2.8)));
  }

  const drawDoor = (cx: number) => {
    const dw = m(o.rustic ? 0.95 : 1.1);
    const dh = m(o.rustic ? 1.85 : 2.1);
    const path = (k: number) => {
      g.beginPath();
      g.moveTo(cx - dw / 2 - k, H);
      g.lineTo(cx - dw / 2 - k, H - dh + dw / 2);
      g.arc(cx, H - dh + dw / 2, dw / 2 + k, Math.PI, 0);
      g.lineTo(cx + dw / 2 + k, H);
      g.closePath();
    };
    path(m(0.1));
    g.fillStyle = o.rustic ? '#cbb696' : '#e9e2d4';
    g.fill();
    g.strokeStyle = 'rgba(60,45,40,0.6)';
    g.lineWidth = 1.5;
    g.stroke();
    path(0);
    g.fillStyle = '#7a4a2c';
    g.fill();
    g.save();
    path(0);
    g.clip();
    for (let x = cx - dw / 2 + m(0.14); x < cx + dw / 2; x += m(0.14)) {
      g.fillStyle = 'rgba(40,20,10,0.45)';
      g.fillRect(x - 1, H - dh, 2, dh);
      g.fillStyle = 'rgba(255,225,190,0.15)';
      g.fillRect(x + 1, H - dh, 2, dh);
    }
    g.restore();
    path(0);
    g.strokeStyle = 'rgba(40,25,15,0.7)';
    g.lineWidth = 2;
    g.stroke();
    nail(g, cx + dw / 3, H - dh / 2, Math.max(1.5, m(0.035)), '#d9b04a');
  };

  for (let fl = 0; fl < floors; fl++) {
    for (let i = 0; i < nWin; i++) {
      const cx = ((i + 0.5) * W) / nWin;
      const by = H - m(fl * 2.8 + (o.rustic ? 0.95 : 0.9));
      if (o.door && fl === 0 && i === (o.rustic ? nWin - 1 : Math.floor(nWin / 2))) {
        drawDoor(cx);
        continue;
      }
      const ww = m(o.rustic ? 0.68 : 0.85);
      const wh = m(o.rustic ? 0.78 : 1.25);
      const x0 = cx - ww / 2;
      const y0 = by - wh;
      const tr = m(0.08);
      const sw = m(o.rustic ? 0.34 : 0.45);

      for (const sx of [x0 - tr - sw - m(0.02), x0 + ww + tr + m(0.02)]) {
        g.fillStyle = o.shutter;
        g.fillRect(sx, y0, sw, wh);
        const lw = Math.max(1.2, m(0.012));
        for (let ly = y0 + m(0.06); ly < y0 + wh - m(0.04); ly += m(0.06)) {
          g.fillStyle = 'rgba(0,0,0,0.22)';
          g.fillRect(sx + m(0.04), ly, sw - m(0.08), lw);
          g.fillStyle = 'rgba(255,255,255,0.14)';
          g.fillRect(sx + m(0.04), ly + lw, sw - m(0.08), 1);
        }
        g.strokeStyle = 'rgba(40,30,40,0.55)';
        g.lineWidth = 1.5;
        g.strokeRect(sx, y0, sw, wh);
      }

      g.fillStyle = o.rustic ? '#d9c6a4' : '#f7f2e8';
      g.fillRect(x0 - tr, y0 - tr, ww + 2 * tr, wh + 2 * tr);

      if (o.rustic) {
        g.fillStyle = '#3b2e2a';
        g.fillRect(x0, y0, ww, wh);
      } else {
        const gl = g.createLinearGradient(0, y0, 0, y0 + wh);
        gl.addColorStop(0, '#8d9cdb');
        gl.addColorStop(1, '#5761a8');
        g.fillStyle = gl;
        g.fillRect(x0, y0, ww, wh);

        if (r() < 0.35) {
          g.fillStyle = pick(r, ['#f5c4c8', '#f3e3c6', '#d7e6cf']);
          g.beginPath();
          g.moveTo(x0, y0);
          g.lineTo(x0 + ww * 0.42, y0);
          g.lineTo(x0, y0 + wh * 0.75);
          g.fill();
          g.beginPath();
          g.moveTo(x0 + ww, y0);
          g.lineTo(x0 + ww * 0.58, y0);
          g.lineTo(x0 + ww, y0 + wh * 0.75);
          g.fill();
        }
        g.save();
        g.beginPath();
        g.rect(x0, y0, ww, wh);
        g.clip();
        g.fillStyle = 'rgba(255,255,255,0.5)';
        for (const [a, bw] of [
          [0.3, m(0.07)],
          [0.58, m(0.035)],
        ]) {
          g.save();
          g.translate(x0 + ww * a, y0 + wh * 0.5);
          g.rotate(Math.PI / 4);
          g.fillRect(-bw / 2, -wh, bw, wh * 2);
          g.restore();
        }
        g.restore();
      }

      g.fillStyle = o.rustic ? '#7a5436' : '#f7f2e8';
      g.fillRect(cx - m(0.02), y0, m(0.04), wh);
      g.fillRect(x0, y0 + wh * 0.45 - m(0.02), ww, m(0.04));
      g.strokeStyle = 'rgba(60,45,40,0.6)';
      g.lineWidth = 1.5;
      g.strokeRect(x0 - tr, y0 - tr, ww + 2 * tr, wh + 2 * tr);
      g.fillStyle = o.rustic ? '#ccb898' : '#ebe3d4';
      g.fillRect(x0 - tr - m(0.06), by + tr, ww + 2 * tr + m(0.12), m(0.07));
      g.fillStyle = 'rgba(60,45,40,0.35)';
      g.fillRect(x0 - tr - m(0.06), by + tr + m(0.07), ww + 2 * tr + m(0.12), m(0.03));
    }
  }
  return c;
};

export interface CloudPal {
  lit: string;
  mid: string;
  shade: string;
}
export const CLOUD_DAY: CloudPal = { lit: '#fbf8f1', mid: '#e1e5f3', shade: '#c3cbe9' };
export const CLOUD_GOLD: CloudPal = { lit: '#ffd2a8', mid: '#f2a08f', shade: '#a98fc4' };

/** Blurred 3-tone cumulus cloud sprite with soft flat underside mask */
export const cloudCanvas = (seed = 1, pal: CloudPal = CLOUD_DAY): HTMLCanvasElement => {
  const W = 600;
  const H = 300;
  const base = 235;
  const c = cv(W, H);
  const g = c.getContext('2d')!;
  const r = rng(seed * 7919 + 17);
  const n = 6 + Math.floor(r() * 4);
  const lobes: { x: number; y: number; r: number }[] = [];

  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const rad = (35 + 65 * Math.sin(Math.PI * t) ** 0.8) * U(r, 0.75, 1.15);
    lobes.push({ x: 90 + t * 420 + U(r, -18, 18), y: base - rad * U(r, 0.35, 0.65), r: rad });
  }
  for (let i = 0; i < Math.floor(n / 2); i++) {
    const t = U(r, 0.25, 0.75);
    const rad = U(r, 36, 66);
    lobes.push({ x: 90 + t * 420, y: base - 88 - rad * U(r, 0.3, 0.7), r: rad });
  }

  const layer = (dx: number, dy: number, k: number, col: string, blur: number) => {
    g.save();
    if ('filter' in g) g.filter = `blur(${blur}px)`;
    g.fillStyle = col;
    g.beginPath();
    for (const l of lobes) {
      const x = l.x + dx * l.r;
      const y = l.y + dy * l.r;
      g.moveTo(x + l.r * k, y);
      g.arc(x, y, l.r * k, 0, TAU);
    }
    g.fill();
    if ('filter' in g) g.filter = 'none';
    g.restore();
  };

  layer(0, 0, 1.0, pal.shade, 4);
  layer(-0.04, -0.12, 0.9, pal.mid, 5);
  layer(-0.1, -0.26, 0.72, pal.lit, 6);

  g.globalCompositeOperation = 'destination-in';
  const m = g.createLinearGradient(0, base - 12, 0, base + 4);
  m.addColorStop(0, 'rgba(0,0,0,1)');
  m.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = m;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  return c;
};

/** Generates seamless isotropic tiled wave map: R = crest highlight, G = trough shadow, B = sun glint dash. */
const buildWaterTex = (seed: number, S: number, nCrest: number, nGlint: number): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  g.fillStyle = '#000';
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round';

  for (let i = 0; i < nCrest; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const w = U(r, 18, 44) * sc;
    const sag = w * U(r, 0.3, 0.45);
    const lw = Math.max(1.2, U(r, 3, 5) * sc);
    const a = U(r, 0, Math.PI);
    wrap2(S, S, x, y, w, (xx, yy) => {
      g.save();
      g.translate(xx, yy);
      g.rotate(a);
      const arc = (dy: number, col: string, k: number) => {
        g.strokeStyle = col;
        g.lineWidth = lw * k;
        g.beginPath();
        g.moveTo(-w / 2, dy);
        g.quadraticCurveTo(0, dy - sag * 2, w / 2, dy);
        g.stroke();
      };
      arc(0, 'rgb(255,0,0)', 1);
      arc(lw * 1.5, 'rgb(0,255,0)', 0.9);
      g.restore();
    });
  }

  for (let i = 0; i < nGlint; i++) {
    const x = U(r, 0, S);
    const y = U(r, 0, S);
    const len = U(r, 40, 140) * sc;
    const lw = Math.max(1, U(r, 1.2, 2.4) * sc);
    const a = U(r, 0, Math.PI);
    wrap2(S, S, x, y, len, (xx, yy) => {
      g.save();
      g.translate(xx, yy);
      g.rotate(a);
      g.strokeStyle = 'rgb(0,0,255)';
      g.lineWidth = lw;
      g.beginPath();
      g.moveTo(-len / 2, 0);
      g.lineTo(len / 2, 0);
      g.stroke();
      g.restore();
    });
  }
  g.globalCompositeOperation = 'source-over';
  return c;
};

export const waterNearTex = (seed = 51, S = 512): HTMLCanvasElement => buildWaterTex(seed, S, 42, 10);

export const waterFarTex = (seed = 67, S = 512): HTMLCanvasElement => buildWaterTex(seed, S, 220, 36);

/** Crisp glowing sun disc with soft rim (NOINK sprite) */
export const discTex = (): HTMLCanvasElement => {
  const c = cv(128, 128);
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 54, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return c;
};

/** Dual-Gaussian atmospheric sun halo for golden-hour & morning additive sprites */
export const haloTex = (): HTMLCanvasElement => {
  const S = 256;
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const im = g.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = Math.hypot(x - (S / 2 - 0.5), y - (S / 2 - 0.5)) / (S / 2);
      const a =
        (0.55 * Math.exp(-((u / 0.25) ** 2)) + 0.35 * Math.exp(-((u / 0.6) ** 2))) *
        (1 - Math.min(1, Math.max(0, (u - 0.8) / 0.2)));
      const i = (y * S + x) * 4;
      im.data[i] = im.data[i + 1] = im.data[i + 2] = 255;
      im.data[i + 3] = Math.round(255 * Math.min(1, a));
    }
  }
  g.putImageData(im, 0, 0);
  return c;
};

/** Clean polished supermarket terrazzo/ceramic floor tiles with subtle grout lines and flecks */
export const supermarketTileTex = (seed = 81, S = 1024): HTMLCanvasElement => {
  const c = cv(S, S);
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const sc = S / 1024;
  const n = 8;
  const ts = S / n;
  g.fillStyle = '#e7e4dc';
  g.fillRect(0, 0, S, S);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const checker = (row + col) % 2 === 0;
      const base = checker ? '#f1efe8' : '#dedbd2';
      g.fillStyle = jit(r, base, 0.03, 2, 0.05);
      g.fillRect(col * ts + 2 * sc, row * ts + 2 * sc, ts - 4 * sc, ts - 4 * sc);
      // Subtle top-left sheen highlight
      g.fillStyle = 'rgba(255,255,255,0.22)';
      g.fillRect(col * ts + 3 * sc, row * ts + 3 * sc, ts - 6 * sc, 4 * sc);
    }
  }
  // Terrazzo flecks
  const flecks = ['#c8c3b8', '#b7b2a8', '#ffffff', '#d8cfbe'];
  for (let i = 0; i < 650; i++) {
    g.fillStyle = flecks[(r() * flecks.length) | 0];
    const fx = r() * S;
    const fy = r() * S;
    const rad = (1.2 + r() * 2.4) * sc;
    g.fillRect(fx, fy, rad, rad);
  }
  // Clean grout grid
  g.fillStyle = 'rgba(135,132,126,0.52)';
  for (let i = 0; i <= n; i++) {
    g.fillRect(0, i * ts - 1.5 * sc, S, 3 * sc);
    g.fillRect(i * ts - 1.5 * sc, 0, 3 * sc, S);
  }
  return c;
};

