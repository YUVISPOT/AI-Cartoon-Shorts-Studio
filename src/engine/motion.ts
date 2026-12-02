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

/** Blends any ease curve with linear t so camera motion never stalls completely at shot boundaries */
export const blendLinearEase = (fn: (t: number) => number, linearWeight = 0.35): ((t: number) => number) => {
  const lw = clamp(linearWeight, 0, 1);
  return (t: number) => {
    const ct = clamp(t, 0, 1);
    return clamp(ct * lw + fn(ct) * (1 - lw), 0, 1);
  };
};

/** Smooth 0..1 emphasis pulse window centered around cue words for ~0.6%/frame push-in bursts */
export const emphasisPulseFactor = (
  frame: number,
  cueFrames: ReadonlyArray<number> = [],
  leadFrames = 2,
  tailFrames = 5
): number => {
  if (!cueFrames.length) return 0;
  let peak = 0;
  for (const cf of cueFrames) {
    const start = cf - leadFrames;
    const end = cf + tailFrames;
    if (frame >= start && frame <= end && end > start) {
      const u = (frame - start) / (end - start);
      const val = Math.sin(u * Math.PI);
      if (val > peak) peak = val;
    }
  }
  return peak;
};

/** camera keys: [{f, pos, look, fov, roll, ease}] ; glides between consecutive keys with continuous motion */
export const camKeys = (keys: CamKey[], f: number): CamPose => {
  if (f <= keys[0].f) return keys[0];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (f <= b.f) {
      const e = (b.ease || blendLinearEase(smoother, 0.35))(lin(a.f, b.f, f));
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
      const a = (k.a ?? 0.06) * (1 - d / n) ** 1.5 * (d % 2 ? -1 : 1);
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

/** Mostly-centred idle glance offsets (-0.5 | 0 | 0.5) at seeded intervals */
export const glanceAt = (f: number, seed: number): -0.5 | 0 | 0.5 => {
  let t = 18 + Math.floor(hash(seed * 3.1) * 40);
  for (let i = 0; i < 160 && t <= f + 24; i++) {
    const dur = 12 + Math.floor(hash(seed * 11 + i * 3) * 14);
    if (f >= t && f < t + dur) {
      return hash(seed * 19 + i * 7) < 0.5 ? -0.5 : 0.5;
    }
    t += dur + 44 + Math.floor(hash(seed * 13 + i * 5) * 68);
  }
  return 0;
};

/** Combines natural seeded blinks with 4-frame half/shut/shut/half swap blinks at expression transitions */
export const swapBlinkAt = (f: number, seed: number, transitionFrames: number[] = []): number => {
  let b = blinkAt(f, seed);
  for (const tf of transitionFrames) {
    const d = f - (tf - 1);
    if (d >= 0 && d < 4) {
      const swap = d === 0 || d === 3 ? 0.5 : 1;
      if (swap > b) b = swap;
    }
  }
  return b;
};

/** 2-frame anticipation lead: shifts beat reaction ~2 frames before impact/event */
export const leadAt = (eventFrame: number, leadFrames = 2): number => eventFrame - leadFrames;

/** Slow seated acting beat (9f ease -> 20f hold -> 9f return, bounded, 0 when resting) */
export const lollAt = (f: number, seed: number, period = 110): number => {
  const off = Math.floor(hash(seed * 5.7) * period);
  const cyc = (((f - off) % period) + period) % period;
  const dir = Math.floor(((f - off) / period)) % 2 === 0 ? 1 : -1;
  if (cyc < 9) return smoother(cyc / 9) * dir;
  if (cyc < 29) return dir;
  if (cyc < 38) return (1 - smoother((cyc - 29) / 9)) * dir;
  return 0;
};

/** Strike anticipation-hold-snap curve (slow raise, fast easeIn snap, light recoil) */
export const anticipateStrike = (f: number, fi: number, down = 5, raise = 14, from = 1): number => {
  if (f >= fi) return 1 - 0.12 * Math.sin(Math.min(1, (f - fi) / 6) * Math.PI);
  if (f >= fi - down) return easeIn((f - (fi - down)) / down);
  if (f >= fi - down - raise) return lerp(from, 0, smooth((f - (fi - down - raise)) / raise));
  return from;
};

/** Subtle creeping forward push-in along look->pos axis so held shots keep breathing */
export const pushCam = (
  pos: [number, number, number],
  look: [number, number, number],
  f: number,
  f0: number,
  rate = 0.06,
  fps = 30
): [number, number, number] => {
  const dt = Math.max(0, (f - f0) / (fps || 30));
  const scale = clamp(Math.exp(-rate * dt), 0.5, 1);
  return [
    look[0] + (pos[0] - look[0]) * scale,
    look[1] + (pos[1] - look[1]) * scale,
    look[2] + (pos[2] - look[2]) * scale,
  ];
};

/** breathing / sway for a standing card */
export const idle = (f: number, seed: number) => ({
  bob: 0.012 * Math.sin(f * 0.19 + seed),
  tilt: 1.4 * Math.sin(f * 0.071 + seed * 1.3),
  head: 1.8 * Math.sin(f * 0.053 + seed * 2.1),
});

/** quantise for card keys */
export const q = (x: number, s = 0.02): number => Math.round(x / s) * s;
