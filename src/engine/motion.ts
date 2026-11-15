// Motion helpers: easing, camera key interpolation, idle life, blinks, kicks. Pure functions of the frame.
export const clamp = (x: number, a = 0, b = 1): number => Math.min(b, Math.max(a, x));
export const lin = (a: number, b: number, x: number): number => (b === a ? 1 : clamp((x - a) / (b - a)));
export const smooth = (t: number): number => t * t * (3 - 2 * t);
export const smoother = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
export const easeOut = (t: number): number => 1 - (1 - t) ** 3;
export const easeIn = (t: number): number => t * t * t;
export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const back = (t: number, s = 1.70158): number => {
  const u = t - 1;
  return 1 + u * u * ((s + 1) * u + s);
};
export const spring = (t: number, k = 9, z = 0.32): number => 1 - Math.exp(-z * k * t) * Math.cos(k * t);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerp3 = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
export const add3 = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];

/** Catmull-Rom through pts at t in 0..1 (uniform) */
export const catmull = (pts: [number, number, number][], t: number): [number, number, number] => {
  const n = pts.length - 1;
  if (n <= 0) return pts[0] ?? [0, 0, 0];
  const x = clamp(t) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const u = x - i;
  const p0 = pts[Math.max(0, i - 1)];
  const p1 = pts[i];
  const p2 = pts[i + 1];
  const p3 = pts[Math.min(n, i + 2)];
  return [0, 1, 2].map(
    (k) =>
      0.5 *
      (2 * p1[k] +
        (-p0[k] + p2[k]) * u +
        (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u * u +
        (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u * u * u)
  ) as [number, number, number];
};

export interface CamKey {
  f: number;
  pos: [number, number, number];
  look: [number, number, number];
  fov: number;
  roll?: number;
  ease?: (t: number) => number;
  path?: [number, number, number][];
}

export interface CamPose {
  pos: [number, number, number];
  look: [number, number, number];
  fov: number;
  roll?: number;
}

/** camera keys: [{f, pos, look, fov, roll, ease}] ; glides between consecutive keys with the key's ease */
export const camKeys = (keys: CamKey[], f: number): CamPose => {
  if (f <= keys[0].f) return keys[0];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (f <= b.f) {
      const e = (b.ease || smoother)(lin(a.f, b.f, f));
      return {
        pos: b.path ? catmull([a.pos, ...b.path, b.pos], e) : lerp3(a.pos, b.pos, e),
        look: lerp3(a.look, b.look, e),
        fov: lerp(a.fov, b.fov, e),
        roll: lerp(a.roll || 0, b.roll || 0, e),
      };
    }
  }
  return keys[keys.length - 1];
};

/** impact flip-shake: sign flips every frame, decays over n frames */
export const kick = (f: number, list: { f: number; a?: number }[], n = 7): [number, number] => {
  let x = 0;
  let y = 0;
  for (const k of list) {
    const d = f - k.f;
    if (d >= 0 && d < n) {
      const a = (k.a ?? 0.06) * (1 - d / n) * (d % 2 ? -1 : 1);
      x += a;
      y += a * 0.6;
    }
  }
  return [x, y];
};

const hash = (k: number): number => {
  const x = Math.sin(k * 91.7 + 13.1) * 43758.5453;
  return x - Math.floor(x);
};

/** blink 0..1 (4 frames) at seeded intervals of 15-70 frames */
export const blinkAt = (f: number, seed: number): number => {
  let t = Math.floor(hash(seed) * 30);
  for (let i = 0; i < 200 && t <= f + 4; i++) {
    const d = f - t;
    if (d >= 0 && d < 4) return d === 0 || d === 3 ? 0.5 : 1;
    t += 15 + Math.floor(hash(seed * 7 + i) * 55);
  }
  return 0;
};

/**
 * Occasional idle glance: the eyes hold centre most of the time and shift to a side for 1-2 s now and then.
 * Deterministic per (frame, seed); values are in {-0.5, 0, 0.5} so card redraws stay rare.
 */
export const glanceAt = (f: number, seed: number): number => {
  const slot = Math.floor((f + Math.floor(hash(seed * 3.3) * 120)) / 54);
  const r = hash(slot * 5.7 + seed * 11);
  if (r < 0.62) return 0;
  return r < 0.81 ? -0.5 : 0.5;
};

/** breathing / sway for a standing card */
export const idle = (f: number, seed: number) => ({
  bob: 0.012 * Math.sin(f * 0.19 + seed),
  tilt: 1.4 * Math.sin(f * 0.071 + seed * 1.3),
  head: 1.8 * Math.sin(f * 0.053 + seed * 2.1),
});

/** quantise for card keys */
export const q = (x: number, s = 0.02): number => Math.round(x / s) * s;
