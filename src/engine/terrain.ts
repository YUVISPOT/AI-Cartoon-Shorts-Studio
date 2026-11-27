import type { EnvironmentBiome } from '../shared/types';

// The ridge and the cut, shared by the world builder and staging.
export const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const hash = (i: number, j: number): number => {
  const h = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return h - Math.floor(h);
};

const vnoise = (x: number, y: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j);
  const b = hash(i + 1, j);
  const c = hash(i, j + 1);
  const d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};

export const fbm = (x: number, y: number, oct = 4): number => {
  let s = 0;
  let a = 0.5;
  let f = 1;
  for (let k = 0; k < oct; k++) {
    s += a * vnoise(x * f, y * f);
    f *= 2.03;
    a *= 0.5;
  }
  return s / 0.9375;
};

export const W0 = 20;

export const crest = (x: number): number => {
  const ax = Math.abs(x);
  let c = 10 + 22 * sstep(9, 60, ax) + 16 * sstep(70, 180, ax) + 8 * (fbm(x * 0.012 + 3, 1.7, 3) - 0.5);
  c *= 1 - sstep(112, 165, x);
  return Math.max(0, c);
};

export const halfW = (x: number): number => 15 + 0.55 * crest(x);

export const ridgeH = (x: number, z: number): number => {
  const c = crest(x);
  const w = halfW(x);
  const t = Math.abs(z) / w;
  let h = t < 1 ? c * Math.pow(1 - Math.pow(t, 3.0), 1.25) : 0;
  const skirt = 1.4 * (1 - sstep(0.8, 1.3, t)) * Math.min(1, c / 4);
  const n = (fbm(x * 0.05, z * 0.05) - 0.5) * (2.0 + 0.1 * c) + (fbm(x * 0.22 + 7, z * 0.22) - 0.5) * 0.8;
  return h + skirt + n * Math.min(1, (h + skirt + 0.2) / 3);
};

export const CH = { half: 3.3, rim: 1.4 };

export const chanEnd = (p: number): number => W0 + 4 - p * (2 * W0 + 10);

export const floorH = (z: number): number => 0.2 + 1.0 * Math.max(0, 1 - (z / (W0 + 2)) ** 2);

export const chan = (x: number, z: number, p: number): number => {
  if (p <= 0) return 0;
  const ze = chanEnd(p);
  const ax = Math.abs(x);
  const sx = 1 - sstep(CH.half, CH.half + CH.rim, ax);
  const d = z - ze + 1.3 * (ax / CH.half) ** 2;
  return sx * sstep(-0.5, 1.1, d);
};

export const terrainH = (x: number, z: number, p: number, base?: number): number => {
  let h = (base ?? ridgeH(x, z)) - 0.35;
  const s = chan(x, z, p);
  if (s > 0) {
    const fl = floorH(z) + 0.18 * (fbm(x * 0.9 + 11, z * 0.9) - 0.5);
    if (h > fl) h += (fl - h) * s;
  }
  return h;
};

export const groundAt = (x: number, z: number, p = 0, biome: EnvironmentBiome = 'mountain_village'): number => {
  if (biome === 'mountain_village') {
    return Math.max(0, terrainH(x, z, p));
  }
  if (biome === 'desert_dunes') {
    const d = Math.sin(x * 0.045) * 2.2 + Math.cos(z * 0.035 + x * 0.02) * 1.8 + (fbm(x * 0.03, z * 0.03, 3) - 0.5) * 3.0;
    const flatCenter = 1 - sstep(6, 18, Math.hypot(x, z - 10));
    return Math.max(0, d * (1 - flatCenter * 0.85));
  }
  if (biome === 'bridge_river') {
    // Wooden plank bridge spans x in [-2.75, 2.75], z in [-17, 17] with deck top at y=1.725
    const ax = Math.abs(x);
    const az = Math.abs(z);
    if (ax <= 2.75 && az <= 17.0) {
      return 1.725;
    }
    const bank = sstep(14, 22, az) * 2.4;
    if (ax <= 2.95 && az > 17.0 && az <= 21.5) {
      const ramp = 1 - sstep(17.0, 21.5, az);
      return bank + (1.725 - bank) * ramp;
    }
    return bank;
  }
  if (biome === 'castle_cliff') {
    const cliff = z < -18 ? sstep(-18, -32, z) * 12 : 0;
    return cliff + (Math.abs(x) > 20 ? (fbm(x * 0.05, z * 0.05, 3) - 0.3) * 3.5 : 0);
  }
  if (biome === 'island_coast') {
    // Gently crowned island landmass centered around (0, 6) surrounded by sea at y=0
    const r = Math.hypot(x / 30, (z - 6) / 28);
    if (r >= 1.05) return 0;
    const beach = 1 - sstep(0.68, 1.05, r);
    const hill = (1 - sstep(0.0, 0.72, r)) * 1.15;
    const ripple = (fbm(x * 0.04, z * 0.04, 3) - 0.45) * 0.6;
    return Math.max(0, beach * 0.45 + hill + ripple * beach);
  }
  if (biome === 'highway_gas_station') {
    // Flat two-lane highway & gas apron across x in [-16, 16]; gentle sandy desert verge beyond
    const ax = Math.abs(x);
    if (ax <= 16) return 0;
    return sstep(16, 28, ax) * 0.42 + Math.max(0, (fbm(x * 0.04, z * 0.04, 3) - 0.5) * 0.5 * sstep(18, 30, ax));
  }
  if (biome === 'historic_street') {
    // Center cobblestone road |x| <= 4.65 at y=0, curbed raised stone sidewalks on left and right at y=0.18
    const ax = Math.abs(x);
    if (ax <= 4.65) return 0;
    if (ax <= 4.85) return sstep(4.65, 4.85, ax) * 0.18;
    return 0.18;
  }
  return 0;
};
