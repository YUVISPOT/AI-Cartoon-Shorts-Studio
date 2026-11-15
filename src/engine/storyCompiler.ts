import type {
  CharacterDef,
  CharacterOutfit,
  EnvironmentBiome,
  LightPresetId,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';
import { getDialogueLipSync, getSpeechPulse } from '../shared/dialogue';
import {
  FALGUNI,
  KID_BIHAR,
  MANJHI_M,
  MANJHI_O,
  MANJHI_Y,
  VIL_1,
  VIL_2,
  VIL_3,
  VIL_4,
  VIL_5,
} from './cast';
import { getBiomeStageAnchor, resolveActorCharacterId, sanitizeActorPosition } from './sceneSanitizer';
import {
  add3,
  back,
  blinkAt,
  camKeys,
  clamp,
  easeIn,
  easeInOut,
  easeOut,
  glanceAt,
  idle,
  kick,
  lerp,
  lerp3,
  lin,
  q,
  smooth,
  smoother,
} from './motion';
import { chanEnd, groundAt } from './terrain';

export interface LightPreset {
  az: number;
  el: number;
  sun: [number, number, number];
  amb: [number, number, number];
  gnd: [number, number, number];
  top: string;
  mid: string;
  hor: string;
  fog: [number, number];
  sat: number;
  lift: [number, number, number];
  gain: [number, number, number];
  card: [number, number, number];
  cloud: [number, number, number];
  disc: number;
  expo?: number;
}

export const LIGHT_PRESETS: Record<LightPresetId, LightPreset> = {
  day: {
    az: 112,
    el: 50,
    sun: [1.2, 1.12, 0.97],
    amb: [0.36, 0.37, 0.46],
    gnd: [0.32, 0.27, 0.2],
    top: '#3f80d4',
    mid: '#8fb7e6',
    hor: '#c4d8ee',
    fog: [120, 1300],
    sat: 1.1,
    lift: [0.02, 0.025, 0.05],
    gain: [1, 1, 1],
    card: [1, 1, 1],
    cloud: [1, 1, 1],
    disc: 0,
  },
  morning: {
    az: 28,
    el: 20,
    sun: [1.38, 1.04, 0.74],
    amb: [0.34, 0.34, 0.47],
    gnd: [0.3, 0.24, 0.19],
    top: '#4f8ad8',
    mid: '#a6c3e4',
    hor: '#f0dcbc',
    fog: [110, 1200],
    sat: 1.12,
    lift: [0.025, 0.02, 0.05],
    gain: [1.02, 1, 0.97],
    card: [1.03, 0.98, 0.93],
    cloud: [1, 0.93, 0.86],
    disc: 0.003,
  },
  golden: {
    az: 168,
    el: 10,
    sun: [1.62, 0.98, 0.52],
    amb: [0.31, 0.28, 0.48],
    gnd: [0.27, 0.21, 0.19],
    top: '#6d7cc4',
    mid: '#e6a98e',
    hor: '#ffcf8e',
    fog: [90, 1100],
    sat: 1.14,
    lift: [0.03, 0.02, 0.06],
    gain: [1.04, 0.99, 0.94],
    card: [1.06, 0.94, 0.82],
    cloud: [1, 0.84, 0.72],
    disc: 0.004,
  },
  night: {
    az: 135,
    el: 42,
    sun: [0.34, 0.44, 0.72],
    amb: [0.15, 0.19, 0.34],
    gnd: [0.08, 0.09, 0.15],
    top: '#0d1838',
    mid: '#1f3058',
    hor: '#34496f',
    fog: [80, 900],
    sat: 0.82,
    lift: [0.01, 0.02, 0.05],
    gain: [0.95, 1, 1.08],
    card: [0.56, 0.63, 0.88],
    cloud: [0.32, 0.4, 0.58],
    disc: 0,
  },
  memory: {
    az: 160,
    el: 13,
    sun: [1.0, 0.66, 0.58],
    amb: [0.23, 0.25, 0.43],
    gnd: [0.15, 0.14, 0.21],
    top: '#2a3a72',
    mid: '#7c6f96',
    hor: '#d29a84',
    fog: [80, 900],
    sat: 0.7,
    lift: [0.03, 0.03, 0.07],
    gain: [1, 0.97, 1.02],
    card: [0.85, 0.79, 0.88],
    cloud: [0.72, 0.6, 0.7],
    disc: 0.003,
  },
};

// Mountain-village layout constants (identical to story_9ab8e4a7.js)
const demoHouses: [number, number, number, number, number, number, number, boolean][] = [];
{
  let s = 5;
  const r = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const rowL: [number, number, number][] = [
    [-11, 54, 1],
    [-12.5, 63, 0],
    [-11.5, 72, 2],
    [-13, 82, 1],
    [-12, 92, 0],
    [-14, 103, 2],
    [-12, 114, 1],
    [-25, 60, 0],
    [-27, 76, 2],
    [-26, 95, 1],
  ];
  const rowR: [number, number, number][] = [
    [11, 58, 0],
    [12.5, 68, 2],
    [11.5, 79, 1],
    [13, 89, 0],
    [12, 100, 2],
    [14, 111, 1],
    [25, 66, 1],
    [27, 84, 0],
    [26, 104, 2],
  ];
  for (const [x, z, k] of rowL) demoHouses.push([x, z, 5 + r() * 2.5, 4.2 + r() * 1.5, 2.9 + r() * 0.6, Math.PI / 2, k, r() < 0.45]);
  for (const [x, z, k] of rowR) demoHouses.push([x, z, 5 + r() * 2.5, 4.2 + r() * 1.5, 2.9 + r() * 0.6, -Math.PI / 2, k, r() < 0.45]);
}

export const VILLAGE = {
  houses: demoHouses,
  palms: [
    [-19, 50, 10],
    [19, 52, 9],
    [-6, 120, 11],
    [33, 72, 9.5],
    [-35, 88, 10.5],
    [36, 98, 8.5],
    [-31, 66, 9],
    [7, 133, 10],
    [44, 60, 10],
    [-46, 74, 9],
  ] as [number, number, number][],
  trees: [
    [-6.5, 47, 2.6, 2.4],
    [17, 75, 3, 2.8],
    [-19, 108, 2.8, 2.6],
    [40, 118, 3.2, 3],
    [-42, 120, 3, 2.8],
    [55, 40, 2.6, 2.4],
    [-60, 45, 2.8, 2.6],
    [70, -40, 3, 2.8],
    [-50, -48, 2.8, 2.6],
  ] as [number, number, number, number][],
  hay: [
    [-20, 58, 1],
    [19.5, 63, 0.9],
    [-21, 86, 1.1],
    [33, 79, 1],
    [-33, 104, 0.9],
  ] as [number, number, number][],
  fields: [
    [85, 85, 70, 55, 1, 0.05],
    [-90, 90, 75, 60, 0, -0.04],
    [80, 150, 60, 45, 0, 0.1],
    [-85, 160, 70, 50, 1, 0],
    [40, -95, 80, 55, 1, 0.08],
    [-70, -100, 90, 60, 0, -0.05],
    [170, -40, 60, 70, 0, 0.1],
  ] as [number, number, number, number, number, number][],
};

export const LANE: [number, number][] = [
  [0.5, 150],
  [0.3, 110],
  [0.2, 70],
  [0.4, 40],
  [0.5, 27],
];
export const CLINIC: [number, number, number] = [92, -246, 0.3];
export const ROAD: [number, number][] = [
  [2, 82],
  [40, 87],
  [90, 82],
  [138, 68],
  [174, 44],
  [190, 12],
  [192, -22],
  [180, -58],
  [158, -98],
  [132, -142],
  [110, -186],
  [96, -228],
];
export const MAPCAM = { pos: [92, 520, 44] as [number, number, number], look: [92, 0, -80] as [number, number, number], fov: 50 };
export const SHORT: [number, number][] = [
  [0.4, -22],
  [6, -70],
  [26, -130],
  [56, -190],
  [86, -236],
];

const hexMix = (a: string, b: string, t: number): string => {
  const A = parseInt(a.slice(1), 16);
  const B = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((A >> s) & 255) * (1 - t) + ((B >> s) & 255) * t).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
};

const blendL = (a: LightPreset, b: LightPreset, t: number): LightPreset => {
  let d = b.az - a.az;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return {
    az: a.az + d * t,
    el: lerp(a.el, b.el, t),
    sun: lerp3(a.sun, b.sun, t),
    amb: lerp3(a.amb, b.amb, t),
    gnd: lerp3(a.gnd, b.gnd, t),
    top: hexMix(a.top, b.top, t),
    mid: hexMix(a.mid, b.mid, t),
    hor: hexMix(a.hor, b.hor, t),
    fog: [lerp(a.fog[0], b.fog[0], t), lerp(a.fog[1], b.fog[1], t)],
    sat: lerp(a.sat, b.sat, t),
    lift: lerp3(a.lift, b.lift, t),
    gain: lerp3(a.gain, b.gain, t),
    card: lerp3(a.card, b.card, t),
    cloud: lerp3(a.cloud, b.cloud, t),
    disc: lerp(a.disc, b.disc, t),
  };
};

const lightSeq = (seq: [number, LightPresetId][], f: number): LightPreset => {
  if (f <= seq[0][0]) return LIGHT_PRESETS[seq[0][1]];
  for (let i = 0; i < seq.length - 1; i++) {
    if (f <= seq[i + 1][0]) return blendL(LIGHT_PRESETS[seq[i][1]], LIGHT_PRESETS[seq[i + 1][1]], smooth(lin(seq[i][0], seq[i + 1][0], f)));
  }
  return LIGHT_PRESETS[seq[seq.length - 1][1]];
};

const sub = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dist = (a: [number, number, number], b: [number, number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const camRight = (c: { pos: [number, number, number]; look: [number, number, number] }) => norm(cross(sub(c.look, c.pos), [0, 1, 0]));
const camUp = (c: { pos: [number, number, number]; look: [number, number, number] }) => norm(cross(camRight(c), sub(c.look, c.pos)));

const lightAng = (c: { pos: [number, number, number]; look: [number, number, number] }, L: LightPreset, mirror = 1) => {
  const el = (L.el * Math.PI) / 180;
  const az = (L.az * Math.PI) / 180;
  const d: [number, number, number] = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
  const r = camRight(c);
  const u = camUp(c);
  const sx = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) * mirror;
  const sy = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
  return q(Math.atan2(-Math.max(0.25, sy), sx), 0.35);
};

const mirrorOf = (c: { pos: [number, number, number]; look: [number, number, number] }, dir: [number, number]) => {
  const r = camRight(c);
  return dir[0] * r[0] + dir[1] * r[2] < 0 ? -1 : 1;
};

const hammerCycle = (f: number, period: number, off = 0) => {
  const t = ((((f - off) % period) + period) % period) / period;
  if (t < 0.12) return 1;
  if (t < 0.72) return 1 - smooth((t - 0.12) / 0.6);
  return easeIn((t - 0.72) / 0.28);
};

const strike = (f: number, fi: number, down = 5, raise = 14, from = 1) => {
  if (f >= fi) return 1 - 0.12 * Math.sin(Math.min(1, (f - fi) / 6) * Math.PI);
  if (f >= fi - down) return easeIn((f - (fi - down)) / down);
  if (f >= fi - down - raise) return lerp(from, 0, smooth((f - (fi - down - raise)) / raise));
  return from;
};

const ext = (f: number, a: number, b: number) => f >= a && f < b;
const walkPhase = (d: number) => q(d / 1.25, 1 / 24);

/** Below this ground speed (world units / second) a character is considered stationary. */
const LOCO_MIN_SPEED = 0.2;
/** Ground speed one full walk cycle is calibrated for (1 cycle per 1.25 units at stride 1). */
const LOCO_BASE_SPEED = 1.35;

/**
 * Picks gait + stride for a ground speed so cadence and stride length stay consistent with how fast the
 * character really travels (no foot sliding). Slow travel strolls with short steps; fast travel takes
 * longer, quicker steps. `requested` keeps an explicit 'march'/'stroll' choice.
 */
export function gaitFor(
  speed: number,
  requested: 'walk' | 'march' | 'stroll' | undefined
): { mode: 'walk' | 'march' | 'stroll'; stride: number } {
  const mode = requested === 'march' ? 'march' : requested === 'stroll' || speed < 0.8 ? 'stroll' : 'walk';
  const stride = clamp(Math.sqrt(speed / LOCO_BASE_SPEED), 0.75, 1.5);
  return { mode, stride };
}
const headPt = (c: { pos: [number, number, number]; look: [number, number, number] }, pos: [number, number, number], mirror: number, fwd = 0.8, up = 0.95): [number, number, number] => {
  const r = camRight(c);
  return [pos[0] + r[0] * fwd * mirror, pos[1] + up, pos[2] + r[2] * fwd * mirror];
};

const pullTo = (camPos: [number, number, number], p: [number, number, number], d = 0.9): [number, number, number] => {
  const v = sub(camPos, p);
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return add3(p, v.map((x) => (x * Math.min(d, l * 0.5)) / l) as [number, number, number]);
};

export interface FrameActor {
  id: string;
  kind: 'front' | 'side';
  wide?: boolean;
  pull?: number;
  outfit: CharacterOutfit;
  outfitKey?: string;
  pos: [number, number];
  dir?: [number, number];
  y?: number;
  lift?: number;
  roll?: number;
  scale?: number;
  visible?: boolean;
  blob?: boolean;
  opts: Record<string, unknown>;
}

export interface FrameFx {
  id: string;
  kind: 'burst' | 'puff' | 'chips' | 'shards' | 'pot' | 'bird' | 'smoke' | 'glow' | 'hammer';
  pos: [number, number, number];
  size: number;
  t?: number;
  seed?: number;
  col?: string;
  alpha?: number;
  flat?: boolean;
  rot?: number;
  mirror?: boolean;
}

export interface FrameState {
  shot: string;
  biome: EnvironmentBiome;
  cam: { pos: [number, number, number]; look: [number, number, number]; fov: number; roll?: number };
  light: LightPreset;
  actors: FrameActor[];
  fx: FrameFx[];
  world: {
    progress: number;
    slab: { pos: [number, number, number]; rot: [number, number, number] } | null;
    plug: { pos: [number, number, number]; t: number } | null;
    short: boolean;
    routeLong?: { reveal: number; alpha: number };
    routeShort?: { reveal: number; alpha: number };
  };
  flash: number;
  vign: number;
  dof: { focus: number; cInf: number };
  shadow: { c: [number, number, number]; r: number };
}

const fxHit = (
  out: FrameFx[],
  camPos: [number, number, number],
  id: string,
  f: number,
  fi: number,
  p0: [number, number, number],
  size = 1.1,
  seed = 1
) => {
  const p = pullTo(camPos, p0);
  if (f >= fi && f < fi + 9) out.push({ id: `${id}b`, kind: 'burst', pos: p, size, t: q((f - fi + 1) / 9, 0.11) });
  if (f >= fi && f < fi + 14) out.push({ id: `${id}c`, kind: 'chips', pos: p, size: size * 1.3, t: q((f - fi + 1) / 14, 0.07), seed });
  if (f >= fi + 1 && f < fi + 22)
    out.push({ id: `${id}p`, kind: 'puff', pos: [p0[0], p0[1] - 0.55, p0[2]], size: size * 1.0, t: q((f - fi) / 22, 0.05), alpha: 0.75 });
};

// Verbatim Mountain Man 12-shot procedural evaluator
export function mountainManFrameState(f: number): FrameState {
  const ht = (x: number, z: number, p: number) => groundAt(x, z, p, 'mountain_village');
  let cam: { pos: [number, number, number]; look: [number, number, number]; fov: number; roll?: number };
  let L: LightPreset = LIGHT_PRESETS.day;
  let actors: FrameActor[] = [];
  let fx: FrameFx[] = [];
  let p = 0;
  let kicks: { f: number; a?: number }[] = [];
  let dof = { focus: 10, cInf: 0 };
  let shadow: { c: [number, number, number]; r: number } = { c: [0, 0, 0], r: 16 };
  let flash = 0;
  let vign = 0.18;
  let worldExtra: Partial<FrameState['world']> = {};
  let shotId = 'hook';

  if (f < 106) {
    shotId = 'hook';
    p = 0.16;
    const ze = chanEnd(p);
    const A: [number, number, number] = [0.25, 0, ze + 1.05];
    A[1] = ht(A[0], A[2], p);
    cam = camKeys(
      [
        { f: 0, pos: add3(A, [2.5, 2.2, 9.2]), look: add3(A, [-0.35, 3.6, -3.0]), fov: 44 },
        { f: 106, pos: add3(A, [2.3, 2.0, 8.2]), look: add3(A, [-0.3, 3.5, -2.8]), fov: 43, ease: (t) => t },
      ],
      f
    );
    const mir = mirrorOf(cam, [0, -1]);
    const k = f < 40 ? strike(f, 35, 5, 28, 0.08) : strike(f, 72, 5, 22, 1);
    const k2 = f >= 80 ? lerp(1, 0.15, smooth(lin(80, 104, f))) : k;
    const id = idle(f, 3);
    actors = [
      {
        id: 'manjhi',
        kind: 'side',
        wide: true,
        pull: 0.9,
        outfit: MANJHI_Y,
        pos: [A[0], A[2]],
        dir: [0, -1],
        opts: {
          mode: 'hammer',
          k: q(k2, 0.04),
          expr: (f >= 33 && f < 44) || (f >= 70 && f < 80) ? 'strain' : 'stubborn',
          blink: blinkAt(f, 3),
          seed: 3,
          light: lightAng(cam, L, mir),
          lean0: q(id.tilt * 0.6, 0.5),
        },
      },
    ];
    const hp = headPt(cam, A, mir, 0.82, 0.92);
    fxHit(fx, cam.pos, 'h1', f, 35, hp, 1.0, 1);
    fxHit(fx, cam.pos, 'h2', f, 72, hp, 1.25, 2);
    kicks = [
      { f: 35, a: 0.016 },
      { f: 72, a: 0.022 },
    ];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.4, 0])), cInf: 12 };
    shadow = { c: A, r: 12 };
  } else if (f < 268) {
    shotId = 'setting';
    p = 0;
    const z0 = 53;
    const z1 = 45.2;
    const fs = 236;
    const z = lerp(z0, z1, lin(106, fs, f));
    const A: [number, number, number] = [0.6, ht(0.6, z, p), z];
    cam = camKeys(
      [
        { f: 106, pos: [30, 42, 150], look: [1, 6, 24], fov: 44 },
        { f: 200, pos: [5.8, 2.4, 56.2], look: [0.4, 2.2, 45.8], fov: 41, ease: smoother, path: [[14, 16, 96]] },
        { f: 268, pos: [4.8, 1.2, 50.8], look: [0.25, 2.0, 44.0], fov: 40, ease: (t) => smooth(t) },
      ],
      f
    );
    L = LIGHT_PRESETS.morning;
    const mir = mirrorOf(cam, [0, -1]);
    let opts: Record<string, unknown>;
    if (f < fs) {
      opts = { mode: 'walk', phase: walkPhase(z0 - z), expr: 'stubborn', blink: blinkAt(f, 3), seed: 3, light: lightAng(cam, L, mir) };
    } else {
      const k = f < 248 ? lerp(1, 0, smooth(lin(fs, 248, f))) : lerp(0, 0.5, back(clamp((f - 248) / 7)));
      opts = {
        mode: 'hammer',
        k: q(k, 0.04),
        expr: 'stubborn',
        blink: blinkAt(f, 3),
        seed: 3,
        light: lightAng(cam, L, mir),
        lean0: f >= 248 ? q(-6 * Math.sin(Math.min(1, (f - 248) / 10) * Math.PI), 0.5) : 0,
      };
    }
    actors = [
      { id: 'manjhi', kind: 'side', wide: true, outfit: MANJHI_Y, pos: [A[0], A[2]], dir: [0, -1], opts },
      {
        id: 'v2',
        kind: 'front',
        outfit: VIL_2,
        pos: [-7.2, 58.5],
        opts: { expr: 'neutral', armR: 'pot', pot: true, blink: blinkAt(f, 9), seed: 9, light: -2.1, tilt: q(idle(f, 9).tilt, 0.5) },
      },
    ];
    VILLAGE.houses
      .filter((h) => h[7])
      .slice(0, 4)
      .forEach((h, i) => {
        fx.push({ id: `smoke${i}`, kind: 'smoke', pos: [h[0], h[4] + 3.5, h[1]], size: 3.2, t: q((f * 0.012 + i * 0.27) % 1, 0.02), alpha: 0.9 });
      });
    for (let i = 0; i < 3; i++) {
      const t = (f - 106) / 160;
      fx.push({ id: `bird${i}`, kind: 'bird', pos: [-40 + t * 80 + i * 4, 30 + i * 2.5 + Math.sin(t * 6 + i) * 1.5, 70 - i * 3], size: 1.6, t: q((f * 0.09 + i * 0.33) % 1, 0.125) });
    }
    const wide = 1 - smooth(lin(150, 200, f));
    kicks = [{ f: 255, a: 0.01 }];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.4, 0])), cInf: 8 * (1 - wide) };
    shadow = { c: lerp3([2, 0, 70], A, 1 - wide), r: lerp(16, 75, wide) };
  } else if (f < 384) {
    shotId = 'climb';
    p = 0;
    const z0 = 29.5;
    const z1 = 20.2;
    const fs = 334;
    const z = lerp(z0, z1, lin(268, fs, f));
    const A: [number, number, number] = [0.5, ht(0.5, z, p), z];
    cam = {
      pos: add3(A, lerp3([6.4, 1.6, 3.4], [4.0, 0.9, 2.2], smoother(lin(268, 360, f)))),
      look: add3(A, lerp3([-0.3, 1.3, -0.9], [-0.15, 1.35, -0.4], smoother(lin(268, 360, f)))),
      fov: 40,
    };
    cam.pos[1] = Math.max(cam.pos[1], ht(cam.pos[0], cam.pos[2], p) + 1.2);
    const mir = mirrorOf(cam, [0, -1]);
    let opts: Record<string, unknown>;
    if (f < fs) {
      opts = { mode: 'walk', phase: walkPhase(z0 - z), expr: 'stubborn', blink: blinkAt(f, 3), seed: 3, light: lightAng(cam, L, mir), lean0: 6 };
    } else {
      const k = f < 362 ? strike(f, 357, 5, 16, 0.6) : strike(f, 372, 4, 6, 1);
      opts = { mode: 'hammer', k: q(k, 0.04), expr: f >= 355 ? 'strain' : 'stubborn', blink: blinkAt(f, 3), seed: 3, light: lightAng(cam, L, mir) };
    }
    actors = [{ id: 'manjhi', kind: 'side', wide: true, pull: 0.9, outfit: MANJHI_Y, pos: [A[0], A[2]], dir: [0, -1], opts }];
    const hp = headPt(cam, A, mir, 0.82, 0.92);
    fxHit(fx, cam.pos, 'c1', f, 357, hp, 1.1, 3);
    fxHit(fx, cam.pos, 'c2', f, 372, hp, 0.8, 4);
    kicks = [
      { f: 357, a: 0.018 },
      { f: 372, a: 0.01 },
    ];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.3, 0])), cInf: 6 };
    shadow = { c: A, r: 14 };
  } else if (f < 476) {
    shotId = 'village';
    p = 0.04;
    cam = camKeys(
      [
        { f: 384, pos: [5.6, 1.72, 56.0], look: [5.0, 1.5, 46.0], fov: 38 },
        { f: 476, pos: [4.8, 1.62, 55.2], look: [4.8, 1.48, 46.0], fov: 36, ease: (t) => smooth(t) },
      ],
      f
    );
    const laugh = f >= 411;
    const bounce = (s: number) => (laugh ? q(4 * Math.sin((f - 411) * 1.05 + s), 1) : q(idle(f, s).tilt, 0.5));
    const bob = (s: number) => (laugh ? q(Math.abs(Math.sin((f - 411) * 0.52 + s)) * -6, 1) : 0);
    actors = [
      {
        id: 'v1',
        kind: 'front',
        outfit: VIL_1,
        pos: [4.0, 47.0],
        opts: {
          expr: laugh ? (f >= 450 ? 'mock' : 'laugh') : 'smile',
          armL: laugh ? 'belly' : 'hang',
          armR: f >= 451 ? 'temple' : laugh ? 'belly' : 'hip',
          swirl: f >= 451 ? q(((f - 451) / 14) % 1, 0.08) : -1,
          blink: blinkAt(f, 7),
          seed: 7,
          light: -2.2,
          tilt: f >= 451 ? q(bounce(1) * 0.4, 1) : bounce(1),
          bob: bob(1),
          look: 0.6,
        },
      },
      { id: 'v2', kind: 'front', outfit: VIL_2, pos: [5.9, 49.2], opts: { expr: laugh ? 'laugh' : 'squint', armR: laugh ? 'belly' : 'hang', blink: blinkAt(f, 9), seed: 9, light: -2.2, tilt: bounce(2), bob: bob(2), look: -0.5 } },
      { id: 'v3', kind: 'front', outfit: VIL_3, pos: [6.6, 45.4], opts: { expr: laugh ? 'grin' : 'neutral', armL: 'hip', armR: f >= 438 ? 'point' : 'hang', blink: blinkAt(f, 11), seed: 11, light: -2.2, tilt: bounce(3), bob: bob(3) } },
      { id: 'kid', kind: 'front', outfit: KID_BIHAR, pos: [4.6, 51.0], opts: { expr: laugh ? 'laugh' : 'smile', armL: laugh ? 'belly' : 'hang', armR: laugh ? 'point' : 'hang', blink: blinkAt(f, 13), seed: 13, light: -2.2, tilt: bounce(4), bob: bob(4) } },
    ];
    const zM = 19.6;
    const M: [number, number, number] = [0.6, ht(0.6, zM, p), zM];
    const k = hammerCycle(f, 20, 4);
    actors.push({ id: 'manjhi', kind: 'side', wide: true, outfit: MANJHI_Y, pos: [M[0], M[2]], dir: [0, -1], opts: { mode: 'hammer', k: q(k, 0.1), expr: 'stubborn', seed: 3, light: -2.2 } });
    const ph = (((f - 4) % 20) + 20) % 20;
    if (ph < 5) fx.push({ id: 'mspark', kind: 'burst', pos: headPt(cam, M, mirrorOf(cam, [0, -1]), 0.8, 0.95), size: 0.9, t: q((ph + 1) / 6, 0.17) });
    dof = { focus: dist(cam.pos, [5.2, 1.5, 48.6]), cInf: 9 };
    shadow = { c: [5, 0, 46], r: 18 };
  } else if (f < 600) {
    shotId = 'timelapse';
    p = lerp(0.1, 0.7, smooth(lin(476, 600, f)));
    const ze = chanEnd(p);
    const A: [number, number, number] = [0.3, 0, ze + 1.05];
    A[1] = ht(A[0], A[2], p);
    cam = { pos: [-2.75, A[1] + 1.85, ze + 6.4], look: [0.6, A[1] + 1.9, ze - 0.7], fov: lerp(43, 40, lin(476, 600, f)) };
    L = lightSeq(
      [
        [476, 'day'],
        [492, 'golden'],
        [503, 'night'],
        [514, 'morning'],
        [524, 'day'],
        [538, 'golden'],
        [550, 'night'],
        [562, 'morning'],
        [574, 'day'],
        [600, 'day'],
      ],
      f
    );
    const age = f < 526 ? MANJHI_Y : f < 575 ? MANJHI_M : MANJHI_O;
    const mir = mirrorOf(cam, [0, -1]);
    const k = hammerCycle(f, 9, 2);
    actors = [
      {
        id: 'manjhi',
        kind: 'side',
        wide: true,
        pull: 0.9,
        outfit: age,
        outfitKey: f < 526 ? 'y' : f < 575 ? 'm' : 'o',
        pos: [A[0], A[2]],
        dir: [0, -1],
        opts: { mode: 'hammer', k: q(k, 0.1), expr: k > 0.9 ? 'strain' : 'stubborn', seed: 3, light: lightAng(cam, L, mir) },
      },
    ];
    const ph = (((f - 2) % 9) + 9) % 9;
    if (ph < 4) fx.push({ id: 'tspark', kind: 'burst', pos: pullTo(cam.pos, headPt(cam, A, mir, 0.82, 0.92)), size: 0.9, t: q((ph + 1) / 5, 0.2) });
    if (ph < 8) fx.push({ id: 'tchip', kind: 'chips', pos: pullTo(cam.pos, headPt(cam, A, mir, 0.82, 0.92)), size: 1.0, t: q((ph + 1) / 8, 0.125), seed: (f / 9) | 0 });
    const fl = (c: number) => (f >= c - 2 && f < c + 6 ? [0.5, 1, 0.85, 0.6, 0.38, 0.22, 0.1, 0.04][f - c + 2] : 0);
    flash = Math.max(fl(526), fl(575));
    dof = { focus: dist(cam.pos, add3(A, [0, 1.2, 0])), cInf: 5 };
    shadow = { c: A, r: 16 };
  } else if (f < 712) {
    shotId = 'losing';
    p = 0.74;
    const ze = chanEnd(p);
    cam = camKeys(
      [
        { f: 600, pos: [44, 15, 66], look: [2, 6.5, 6], fov: 34 },
        { f: 712, pos: [36, 19, 66], look: [3, 6, 7], fov: 33, ease: (t) => t },
      ],
      f
    );
    const A: [number, number, number] = [0.3, 0, ze + 1.05];
    A[1] = ht(A[0], A[2], p);
    actors = [{ id: 'manjhi', kind: 'side', wide: true, outfit: MANJHI_O, outfitKey: 'o', pos: [A[0], A[2]], dir: [0, -1], opts: { mode: 'hammer', k: q(hammerCycle(f, 16, 0), 0.1), expr: 'stubborn', seed: 3, light: -2.4 } }];
    const x0 = 6.8;
    const z0 = 1.5;
    const x1 = 10.5;
    const z1 = 27;
    let sp: [number, number, number];
    let rot: [number, number, number];
    if (f < 684) {
      const j = f >= 676 ? 0.04 * Math.sin(f * 2.7) : 0;
      sp = [x0 + j, ht(x0, z0, p) + 1.2, z0];
      rot = [0.2, 0.4, 0.1 + j];
    } else {
      const t = lin(684, 704, f);
      const e = easeIn(Math.min(1, t * 1.05));
      const x = lerp(x0, x1, e);
      const z = lerp(z0, z1, e);
      const bounce = f > 700 ? 0.8 * Math.sin(lin(700, 708, f) * Math.PI) : 0;
      sp = [x, ht(x, z, p) + 1.2 + bounce, z];
      rot = [0.2 + e * 7.5, 0.4 + e * 1.5, 0.1 + e * 3];
    }
    if (ext(f, 680, 692)) fx.push({ id: 'crk', kind: 'chips', pos: [x0, sp[1] + 0.5, z0 + 1], size: 3, t: q((f - 679) / 12, 0.08), seed: 7 });
    for (const [fi, s, dx, dz] of [
      [700, 6, 0, -1],
      [701, 4.5, -2.5, 0.5],
      [702, 5, 2.4, -2],
      [704, 3.5, 0.5, 1.5],
    ]) {
      if (ext(f, fi, fi + 30)) fx.push({ id: `dust${fi}`, kind: 'puff', pos: [x1 + dx, ht(x1 + dx, z1 + dz, p) + 1.4, z1 + dz], size: s, t: q((f - fi) / 30, 0.034), alpha: 0.55 });
    }
    if (ext(f, 690, 704)) fx.push({ id: 'roll', kind: 'puff', pos: [sp[0], sp[1] - 0.6, sp[2]], size: 3, t: q((f - 690) / 14, 0.07) });
    for (let i = 0; i < 4; i++) fx.push({ id: `bird${i}`, kind: 'bird', pos: [-30 + (f - 600) * 0.45 + i * 3, 26 + i * 2 + Math.sin(f * 0.05 + i) * 1.2, 20 - i * 4], size: 1.4, t: q((f * 0.08 + i * 0.25) % 1, 0.125) });
    worldExtra = { slab: { pos: sp, rot } };
    kicks = [
      { f: 700, a: 0.022 },
      { f: 704, a: 0.01 },
    ];
    dof = { focus: 60, cInf: 0 };
    shadow = { c: [6, 0, 12], r: 34 };
  } else if (f < 815) {
    shotId = 'memory';
    p = 0;
    const z0 = 26.6;
    const fs = 776;
    const z = z0 - (1.2 * (Math.min(f, fs) - 712)) / 30;
    const A: [number, number, number] = [1.4, ht(1.4, z, p), z];
    const potLand: [number, number, number] = [1.5, 0, z - 1.75];
    potLand[1] = ht(potLand[0], potLand[2], p);
    const base = { pos: add3(A, [4.0, 1.3, 1.6]), look: add3(A, [-0.3, 1.4, -0.7]), fov: 38 };
    const fol = smoother(lin(776, 789, f));
    const potStart = add3(A, [0, 2.05, 0]);
    const potAt = (g: number): [number, number, number] => {
      const t = lin(fs, 792, g);
      const pp = lerp3(potStart, add3(potLand, [0, 0.25, 0]), t);
      pp[1] += 1.1 * Math.sin(t * Math.PI);
      return pp;
    };
    const lk = lerp3(base.look, f < 792 ? potAt(f) : add3(potLand, [0, 0.4, 0]), fol);
    const creep = smooth(lin(789, 815, f));
    cam = {
      pos: lerp3(lerp3(add3([1.4, 0, z0 - (1.2 * (fs - 712)) / 30], [4.0, 1.3 + ht(1.4, z0 - 2.56, p), 1.6]), add3(potLand, [3.0, 1.6, 2.2]), fol), add3(potLand, [2.3, 1.25, 1.7]), creep),
      look: lk,
      fov: lerp(38, 34, fol) - 2 * creep,
    };
    if (f < fs) {
      cam.pos = base.pos;
      cam.look = base.look;
    }
    L = LIGHT_PRESETS.memory;
    const mir = mirrorOf(cam, [0, -1]);
    const falling = f >= fs;
    const fallT = easeIn(lin(fs, fs + 11, f));
    actors = [
      {
        id: 'falguni',
        kind: 'side',
        outfit: FALGUNI,
        pos: [A[0], A[2]],
        dir: [0, -1],
        roll: -40 * fallT * mir,
        lift: -0.15 * fallT,
        visible: f < fs + 7,
        opts: { mode: falling ? 'stand' : 'walk', phase: walkPhase(z0 - z), pot: !falling, expr: falling ? 'shock' : 'calm', blink: blinkAt(f, 5), seed: 5, light: lightAng(cam, L, mir) },
      },
    ];
    if (falling && f < 792) {
      const t = lin(fs, 792, f);
      fx.push({ id: 'pot', kind: 'pot', pos: potAt(f), size: 0.62, rot: -t * 4 * mir });
    }
    if (f >= 792) {
      fx.push({ id: 'shards', kind: 'shards', pos: add3(potLand, [0, 0.06, 0]), size: 1.6, flat: true, rot: 0.6 });
      fxHit(fx, cam.pos, 'brk', f, 792, add3(potLand, [0, 0.35, 0]), 1.0, 9);
    }
    kicks = [{ f: 792, a: 0.012 }];
    vign = 0.32;
    flash = f < 716 ? [0.55, 0.32, 0.15, 0.05][f - 712] : 0;
    dof = { focus: dist(cam.pos, fol > 0.5 ? potLand : add3(A, [0, 1.4, 0])), cInf: 9 };
    shadow = { c: A, r: 12 };
  } else if (f < 912) {
    shotId = 'around';
    p = 0;
    const t = smoother(lin(815, 852, f));
    cam = camKeys(
      [
        { f: 815, pos: [16, 30, 60], look: [3, 0, 18], fov: 46 },
        { f: 852, pos: MAPCAM.pos, look: MAPCAM.look, fov: MAPCAM.fov, ease: easeInOut, path: [[40, 160, 80]] },
        { f: 912, pos: add3(MAPCAM.pos, [0, -14, -4]), look: MAPCAM.look, fov: MAPCAM.fov, ease: (x) => x },
      ],
      f
    );
    L = { ...LIGHT_PRESETS.memory, fog: [lerp(80, 900, t), lerp(900, 5000, t)] };
    fx = [{ id: 'lantern', kind: 'glow', pos: [CLINIC[0] + 1, 6, CLINIC[1] + 4], size: lerp(12, 34, t), alpha: 1 }];
    const reveal = easeInOut(lin(851, 903, f));
    vign = 0.3;
    worldExtra = { routeLong: { reveal, alpha: 1 } };
    dof = { focus: 100, cInf: 0 };
    shadow = { c: lerp3([4, 0, 16], [96, 0, -80], t), r: lerp(40, 260, t) };
  } else if (f < 958) {
    shotId = 'loss';
    p = 0;
    const A: [number, number, number] = [1.0, 0, 23.6];
    A[1] = ht(A[0], A[2], p);
    cam = { pos: lerp3(add3(A, [0.7, 1.05, 2.7]), add3(A, [0.55, 1.0, 2.25]), smooth(lin(912, 958, f))), look: add3(A, [0, 1.0, 0]), fov: 34 };
    L = LIGHT_PRESETS.night;
    const up = smoother(lin(942, 954, f));
    actors = [
      {
        id: 'manjhi',
        kind: 'front',
        outfit: MANJHI_Y,
        pos: [A[0], A[2]],
        opts: { mode: 'sit', expr: up > 0.5 ? 'stubborn' : 'sad', headTilt: q(lerp(-9, 0, up), 1), look: q(lerp(-0.4, 0.3, up), 0.1), blink: blinkAt(f, 3), seed: 3, light: -2.4, armL: 'knee', armR: 'knee' },
      },
    ];
    fx = [{ id: 'shards', kind: 'shards', pos: add3(A, [-0.35, 0.05, 1.1]), size: 1.3, flat: true, rot: 0.6 }];
    vign = 0.34;
    dof = { focus: dist(cam.pos, add3(A, [0, 1.0, 0])), cInf: 14 };
    shadow = { c: A, r: 8 };
  } else if (f < 1048) {
    shotId = 'break';
    p = 1;
    const zP = -16.6;
    const A: [number, number, number] = [0.25, 0, zP + 2.1];
    A[1] = ht(A[0], A[2], p);
    cam = camKeys(
      [
        { f: 958, pos: [2.95, A[1] + 1.75, zP + 7.4], look: [-0.4, A[1] + 1.9, zP], fov: 42 },
        { f: 1018, pos: [2.75, A[1] + 1.6, zP + 6.2], look: [-0.3, A[1] + 1.8, zP], fov: 40, ease: (t) => smooth(t) },
        { f: 1048, pos: [2.55, A[1] + 1.5, zP + 5.6], look: [-0.9, A[1] + 2.0, zP - 3.0], fov: 44, ease: easeOut },
      ],
      f
    );
    const mir = mirrorOf(cam, [0, -1]);
    const fi = 1021;
    let k: number;
    if (f < 970) k = 1;
    else if (f < 1012) k = lerp(1, 0, smoother(lin(970, 1012, f)));
    else if (f < fi - 5) k = 0.02 * Math.sin(f * 3);
    else k = strike(f, fi, 5, 0, 0);
    if (f > fi + 10) k = lerp(1, 0.6, smooth(lin(fi + 10, 1040, f)));
    actors = [
      {
        id: 'manjhi',
        kind: 'side',
        wide: true,
        pull: 0.9,
        outfit: MANJHI_O,
        outfitKey: 'o',
        pos: [A[0], A[2]],
        dir: [0, -1],
        opts: { mode: 'hammer', k: q(k, 0.04), expr: f < fi - 6 ? 'stubborn' : f < fi + 12 ? 'strain' : 'relief_open', blink: blinkAt(f, 3), seed: 3, light: lightAng(cam, L, mir) },
      },
    ];
    const hp = headPt(cam, A, mir, 0.8, 0.95);
    if (f >= fi) {
      if (f < fi + 12) fx.push({ id: 'bb', kind: 'burst', pos: pullTo(cam.pos, add3(hp, [0, 0.3, -0.6])), size: 2.6, t: q((f - fi + 1) / 12, 0.08), col: '#fff7d0' });
      for (const [i, o] of [
        [0, [-1.8, 0.6, -1.2]],
        [1, [1.6, 1.4, -1.6]],
        [2, [0, 2.6, -1.4]],
      ] as [number, [number, number, number]][]) {
        if (f >= fi + i * 2 && f < fi + 30) fx.push({ id: `bd${i}`, kind: 'puff', pos: add3([0, A[1], zP], o), size: 4.5, t: q((f - fi - i * 2) / 28, 0.04) });
      }
    }
    flash = f >= fi && f < fi + 7 ? [0.9, 0.85, 0.7, 0.5, 0.3, 0.15, 0.05][f - fi] : f < 962 ? [0.5, 0.3, 0.15, 0.05][f - 958] : 0;
    worldExtra = { plug: { pos: [0, A[1] - 0.3, zP], t: f < fi ? 0 : (f - fi) / 30 } };
    kicks = [{ f: fi, a: 0.03 }];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.6, 0])), cInf: 7 };
    shadow = { c: [0, 0, zP + 1], r: 14 };
  } else if (f < 1136) {
    shotId = 'route';
    p = 1;
    const t = (f - 1048) / 30;
    cam = camKeys(
      [
        { f: 1048, pos: [3.4, 3.2, -31], look: [0, 2.6, 2], fov: 46 },
        { f: 1078, pos: [3.0, 3.6, -29], look: [0, 2.8, 2], fov: 46, ease: (x) => x },
        { f: 1108, pos: MAPCAM.pos, look: MAPCAM.look, fov: MAPCAM.fov, ease: easeInOut, path: [[20, 60, -40]] },
        { f: 1136, pos: add3(MAPCAM.pos, [0, -12, -3]), look: MAPCAM.look, fov: MAPCAM.fov, ease: (x) => x },
      ],
      f
    );
    const up = smooth(lin(1078, 1108, f));
    L = { ...LIGHT_PRESETS.day, fog: [lerp(120, 900, up), lerp(1300, 5000, up)] };
    const walkers: [CharacterOutfit, number, number, number, number][] = [
      [VIL_1, -14, 1.25, 7, 0.9],
      [VIL_5, -6, 1.15, 21, -0.8],
      [KID_BIHAR, -11, 2.1, 13, 0.4],
      [VIL_4, 2, 1.3, 15, -0.3],
      [VIL_2, 9, 1.2, 9, 0.8],
      [VIL_3, 16, 1.1, 11, -0.6],
    ];
    actors = walkers.map(([o, z0, v, seed, x], i) => {
      const z = z0 - v * t;
      const mir = mirrorOf(cam, [0, -1]);
      return {
        id: `w${i}`,
        kind: 'side',
        outfit: o,
        pos: [x, z],
        dir: [0, -1],
        opts: { mode: 'walk', phase: walkPhase(z0 - z + i * 0.3), pot: o === VIL_5, expr: o === KID_BIHAR ? 'grin' : 'calm', seed, light: lightAng(cam, L, mir) },
      };
    });
    for (let i = 0; i < 5; i++) fx.push({ id: `bird${i}`, kind: 'bird', pos: [-20 + (f - 1048) * 0.5 + i * 2.5, 18 + i * 1.6 + Math.sin(f * 0.06 + i) * 0.8, -20 - i * 3], size: 1.3, t: q((f * 0.09 + i * 0.2) % 1, 0.125) });
    fx.push({ id: 'lantern', kind: 'glow', pos: [CLINIC[0] + 1, 6, CLINIC[1] + 4], size: 26 * up, alpha: 0.8 });
    worldExtra = { short: true, routeLong: { reveal: 1, alpha: 0.7 * up }, routeShort: { reveal: easeInOut(lin(1094, 1118, f)), alpha: 1 } };
    dof = { focus: 20, cInf: 0 };
    shadow = { c: lerp3([0, 0, -10], [96, 0, -80], up), r: lerp(32, 260, up) };
  } else {
    shotId = 'payoff';
    p = 1;
    const A: [number, number, number] = [0.2, 0, 1.5];
    A[1] = ht(A[0], A[2], p);
    cam = camKeys(
      [
        { f: 1136, pos: add3(A, [0.9, 1.6, 5.4]), look: add3(A, [0, 1.5, 0]), fov: 36 },
        { f: 1198, pos: add3(A, [0.65, 1.55, 3.9]), look: add3(A, [0, 1.5, 0]), fov: 35, ease: (t) => smooth(t) },
        { f: 1246, pos: [0.9, 9.0, 64], look: [0.3, 6.6, 0], fov: 40, ease: easeInOut, path: [add3(A, [1.2, 2.6, 14]), [1.1, 6.5, 38]] },
        { f: 1254, pos: [0.92, 9.1, 65.2], look: [0.3, 6.6, 0], fov: 40, ease: (t) => t },
      ],
      f
    );
    L = LIGHT_PRESETS.golden;
    const id = idle(f, 3);
    actors = [
      {
        id: 'manjhi',
        kind: 'front',
        outfit: MANJHI_O,
        outfitKey: 'o',
        pos: [A[0], A[2]],
        opts: {
          expr: f < 1170 ? 'calm' : 'soft',
          armR: 'shoulder',
          hammer: 'shoulder',
          blink: blinkAt(f, 3),
          seed: 3,
          light: -2.5,
          tilt: q(id.tilt * 0.6, 0.5),
          headTilt: q(id.head * 0.6 + (f > 1165 && f < 1195 ? -4 : 0), 1),
          look: q(f > 1160 && f < 1196 ? -0.5 : 0, 0.5),
        },
      },
    ];
    (
      [
        [VIL_1, 1.0, 14, 7],
        [KID_BIHAR, -0.6, 19, 13],
        [VIL_2, 0.8, 24, 9],
      ] as [CharacterOutfit, number, number, number][]
    ).forEach(([o, x, z0, seed], i) => {
      const z = z0 + (1.2 * (f - 1136)) / 30;
      actors.push({ id: `pw${i}`, kind: 'side', outfit: o, pos: [x, z], dir: [0, 1], opts: { mode: 'walk', phase: walkPhase(z - z0 + i * 0.4), expr: 'calm', seed, light: -2.4 } });
    });
    for (let i = 0; i < 7; i++) {
      const s = lin(1214 + i * 2, 1254, f);
      if (s > 0) fx.push({ id: `fb${i}`, kind: 'bird', pos: [(i - 3) * 2.2 + Math.sin(i * 1.7) * 2, 8 + s * 22 + (i % 3) * 1.5, -6 + s * 60], size: 1.5, t: q((f * 0.1 + i * 0.17) % 1, 0.125) });
    }
    const pull = smoother(lin(1198, 1240, f));
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 12 * (1 - pull) };
    shadow = { c: lerp3(A, [0, 0, 6], pull), r: lerp(10, 80, pull) };
  }

  const [kx, ky] = kick(f, kicks);
  if (kx || ky) {
    const d = dist(cam.pos, cam.look);
    const R = camRight(cam);
    const U = camUp(cam);
    cam.look = add3(cam.look, [R[0] * kx * d + U[0] * ky * d, R[1] * kx * d + U[1] * ky * d, R[2] * kx * d + U[2] * ky * d]);
  }

  // NOTE: no lip-sync here. The built-in demo is narration-only, and narration is never character dialogue:
  // every actor keeps its expression mouth + idle blink/breath while the narrator speaks.

  return {
    shot: shotId,
    biome: 'mountain_village',
    cam,
    light: L,
    actors,
    fx,
    world: { progress: p, slab: null, plug: null, short: false, ...worldExtra },
    flash,
    vign,
    dof,
    shadow,
  };
}

// Generic ShotPlan evaluator supporting any AI-generated or edited ShotPlan across all 6 biomes.
// `timing` is the NARRATOR's voice timing. It is accepted for API compatibility but is deliberately never
// used to move a character's mouth: only `plan.dialogue` (explicit per-character lines) can do that.
export function compileShotPlanFrameState(plan: ShotPlan, f: number, _timing?: TimingSummary | null): FrameState {
  if (plan.usesMountainManDemo && plan.shots.length === 12) {
    return mountainManFrameState(f);
  }
  const shots = plan.shots;
  if (!shots.length) {
    const emptyBiome = plan.biome || 'town_square';
    const [ax, az] = getBiomeStageAnchor(emptyBiome);
    const ay = groundAt(ax, az, 0, emptyBiome);
    const ch = plan.characters[0];
    return {
      shot: 'empty',
      biome: emptyBiome,
      cam: { pos: [ax + 2.8, ay + 2.0, az + 6.5], look: [ax, ay + 1.15, az], fov: 40, roll: 0 },
      light: LIGHT_PRESETS.day,
      actors: ch
        ? [
            {
              id: `${ch.id}_0`,
              kind: 'front',
              outfit: ch.outfit,
              outfitKey: ch.outfitKey,
              pos: [ax, az],
              opts: { mode: 'stand', expr: 'calm', seed: ch.seed, light: -2.2 },
            },
          ]
        : [],
      fx: [],
      world: { progress: 0, slab: null, plug: null, short: false },
      flash: 0,
      vign: 0.18,
      dof: { focus: 7, cInf: 4.5 },
      shadow: { c: [ax, ay, az], r: 18 },
    };
  }

  const shot: ShotSpec = shots.find((s) => f >= s.startFrame && f < s.endFrame) || shots[shots.length - 1];
  const a = shot.startFrame;
  const b = Math.max(a + 1, shot.endFrame);
  const progressInShot = lin(a, b, f);
  const biome = shot.environment || plan.biome || 'town_square';

  const keys = shot.camVia
    ? [
        { f: a, pos: shot.camStartPos, look: shot.camStartLook, fov: shot.fovStart, roll: 0 },
        {
          f: b,
          pos: shot.camEndPos,
          look: shot.camEndLook,
          fov: shot.fovEnd,
          roll: shot.rollDeg || 0,
          path: [shot.camVia],
          ease: shot.cameraMovement === 'whip_dramatic' ? easeOut : smoother,
        },
      ]
    : [
        { f: a, pos: shot.camStartPos, look: shot.camStartLook, fov: shot.fovStart, roll: 0 },
        {
          f: b,
          pos: shot.camEndPos,
          look: shot.camEndLook,
          fov: shot.fovEnd,
          roll: shot.rollDeg || 0,
          ease: shot.cameraMovement === 'whip_dramatic' ? easeOut : smooth,
        },
      ];
  const cam = camKeys(keys, f);
  const terrP = shot.terrainProgress ?? 0;
  // Subtle vertical breathing for moving shots (avoid lateral X oscillation which can flip Z-aligned side billboards)
  const breathY = shot.cameraMovement === 'static' ? 0 : 0.025 * Math.sin((f - a) * 0.04);
  let camGround = groundAt(cam.pos[0], cam.pos[2], terrP, biome);
  for (const [dx, dz] of [[0.65, 0], [-0.65, 0], [0, 0.65], [0, -0.65]] as const) {
    const h = groundAt(cam.pos[0] + dx, cam.pos[2] + dz, terrP, biome);
    if (h > camGround) camGround = h;
  }
  cam.pos = [cam.pos[0], Math.max(cam.pos[1] + breathY, camGround + 0.72), cam.pos[2]];

  const L = LIGHT_PRESETS[shot.lighting] || LIGHT_PRESETS.day;

  const charMap = new Map<string, CharacterDef>();
  for (const c of plan.characters) charMap.set(c.id, c);

  const kicks: { f: number; a?: number }[] = [];
  const fx: FrameFx[] = [];
  const actors: FrameActor[] = [];
  const fps = plan.fps || 30;
  // Characters that already took their turn as "the speaker" this frame. A character id appearing on
  // several placements (crowd of clones) only lets its FIRST placement speak - never every copy.
  const speakerClaimed = new Set<string>();
  const shotFrames = Math.max(1, b - a);

  for (let idx = 0; idx < shot.actors.length; idx++) {
    const act = shot.actors[idx];
    const resolvedId = resolveActorCharacterId(act.characterId, plan.characters, idx);
    const ch = charMap.get(resolvedId) || plan.characters[idx % Math.max(1, plan.characters.length)];
    const outfit: CharacterOutfit = ch?.outfit || { jacket: '#3d6ea8', pants: '#2d3546', hat: 'hair', hair: '#2f241f' };
    const seed = ch?.seed ?? idx * 7 + 3;

    const rawX = act.moveToX !== undefined ? lerp(act.x, act.moveToX, progressInShot) : act.x;
    const rawZ = act.moveToZ !== undefined ? lerp(act.z, act.moveToZ, progressInShot) : act.z;
    const [x, z] = sanitizeActorPosition(rawX, rawZ, biome);
    const dWalk = Math.hypot(x - act.x, z - act.z);

    let dirX = act.dirX ?? 0;
    let dirZ = act.dirZ ?? -1;
    if (act.moveToX !== undefined || act.moveToZ !== undefined) {
      const dx = (act.moveToX ?? act.x) - act.x;
      const dz = (act.moveToZ ?? act.z) - act.z;
      const dl = Math.hypot(dx, dz);
      if (dl > 0.01) {
        dirX = dx / dl;
        dirZ = dz / dl;
      }
    }
    const mir = act.view === 'side' ? mirrorOf(cam, [dirX, dirZ]) : 1;
    const light = act.view === 'front' ? -2.2 : lightAng(cam, L, mir);
    const id = idle(f, seed);

    const opts: Record<string, unknown> = {
      expr: act.expression || 'neutral',
      blink: blinkAt(f, seed),
      seed,
      light,
      tilt: q(id.tilt * 0.7, 0.5),
      headTilt: q(id.head * 0.7, 1),
    };

    // Locomotion is driven by REAL ground travel (so feet never slide):
    //  - a walker that does not actually travel stands (idle) instead of treadmilling in place;
    //  - a character that travels never glides in a standing pose, it walks (or runs if it is fast);
    //  - foot phase advances with distance travelled, and stride length grows with speed.
    const travel = Math.hypot((act.moveToX ?? act.x) - act.x, (act.moveToZ ?? act.z) - act.z);
    const speed = (travel / shotFrames) * fps; // world units / second (constant across the shot)
    const isLocoMode = act.mode === 'walk' || act.mode === 'march' || act.mode === 'stroll';
    const canLoco = isLocoMode || act.mode === 'stand' || act.mode === undefined;
    const moving = travel > 0.05 && speed > LOCO_MIN_SPEED;
    if (canLoco && moving) {
      const gait = gaitFor(speed, isLocoMode ? (act.mode as 'walk' | 'march' | 'stroll') : undefined);
      // Side cards historically always use the 'walk' cycle; front cards keep march/stroll.
      opts.mode = act.view === 'side' ? 'walk' : gait.mode;
      // Only side cards can draw a longer stride, so only they stretch the cycle length with it.
      const cycleScale = act.view === 'side' ? gait.stride : 1;
      if (act.view === 'side') opts.stride = q(gait.stride, 0.05);
      opts.phase = walkPhase((dWalk + idx * 0.25) / cycleScale);
    } else if (act.mode === 'hammer') {
      const period = act.repeatStrikePeriod || 18;
      const k = act.strikeFrame !== undefined ? strike(f, act.strikeFrame, 5, 16, 0.4) : hammerCycle(f, period, idx * 3);
      opts.mode = 'hammer';
      opts.k = q(k, 0.04);
      const A: [number, number, number] = [x, groundAt(x, z, terrP, biome), z];
      const hp = headPt(cam, A, mir, 0.82, 0.92);
      const ph = (((f - idx * 3) % period) + period) % period;
      if (ph < 5) {
        fx.push({ id: `sp_${idx}`, kind: 'burst', pos: pullTo(cam.pos, hp), size: 1.0, t: q((ph + 1) / 5, 0.2) });
        fx.push({ id: `ch_${idx}`, kind: 'chips', pos: pullTo(cam.pos, hp), size: 1.1, t: q((ph + 1) / 8, 0.125), seed: (f / period) | 0 });
      }
    } else if (act.mode === 'sit' || act.mode === 'fall' || act.mode === 'push') {
      opts.mode = act.mode;
      if (act.mode === 'push') opts.pose = 0.7 + 0.3 * Math.sin((f - a) * 0.2);
    } else {
      opts.mode = 'stand';
    }

    if (act.armL) opts.armL = act.armL;
    if (act.armR) opts.armR = act.armR;
    if (act.prop === 'pot') opts.pot = true;
    else if (act.prop === 'hammer') opts.hammer = 'shoulder';
    else if (act.prop === 'rifle' || act.prop === 'musket' || act.prop === 'shotgun' || act.prop === 'pistol') {
      opts.rifle = true;
      opts.prop = act.prop;
    }
    else if (act.prop) opts.prop = act.prop;
    if (shot.flashAtStart && f < a + 4) opts.flash = true;
    if (act.swirl) opts.swirl = q(((f - a) / 14) % 1, 0.08);
    // --- Speech: ONLY an actor explicitly placed as the speaker of an active DialogueSegment talks. ---
    // The speaker is the actor whose own `characterId` EXACTLY equals the segment's `speakerId`.
    // Never from narration, the script, scene content, visibility, actor order, or the legacy `lipSync` flag.
    const speakerId = act.characterId && charMap.has(act.characterId) && !speakerClaimed.has(act.characterId) ? act.characterId : undefined;
    if (speakerId) {
      speakerClaimed.add(speakerId);
      const canTalk = act.mode !== 'hammer' && act.mode !== 'fall' && act.expression !== 'strain';
      const lip = getDialogueLipSync(plan.dialogue, speakerId, f, fps);
      if (lip.speaking && canTalk) {
        opts.talkMouth = lip.mouth;
      }
      // Gentle speaking posture: a small head lift as the line begins/ends and a soft nod on word onsets.
      const pulse = getSpeechPulse(plan.dialogue, speakerId, f, fps);
      if (pulse.blend > 0 && canTalk) {
        opts.headTilt = q((opts.headTilt as number) + pulse.blend * -0.8 - pulse.onset * 1.2, 0.5);
      }
    }
    // Idle life for everyone who is not talking: eyes drift now and then (blink/sway/head are set above).
    if (opts.talkMouth === undefined && (act.mode === 'stand' || act.mode === undefined || !moving)) {
      const g = glanceAt(f, seed);
      if (g !== 0) opts.look = g;
    }

    actors.push({
      id: ch?.id ? `${ch.id}_${idx}` : `actor_${idx}`,
      kind: act.view || 'front',
      wide: act.wide ?? (act.mode === 'hammer' || act.prop === 'hammer'),
      pull: act.pull ?? 0.35,
      outfit,
      outfitKey: ch?.outfitKey || outfit.presetId || 'custom',
      pos: [x, z],
      dir: [dirX, dirZ],
      opts,
    });
  }

  // Trigger shot-level FX hints & SFX impact kicks
  for (const cue of shot.sfxCues || []) {
    const cf = Math.round(a + cue.offsetSec * (plan.fps || 30));
    if (cue.kind === 'rock_hit' || cue.kind === 'crash_big' || cue.kind === 'hammer_hit') {
      kicks.push({ f: cf, a: cue.kind === 'crash_big' ? 0.025 : 0.015 });
      if (f >= cf && f < cf + 12) {
        const anchor = actors[0]?.pos ?? [shot.camEndLook[0], shot.camEndLook[2]];
        const ay = groundAt(anchor[0], anchor[1], terrP, biome);
        fxHit(fx, cam.pos, `cue_${cf}`, f, cf, [anchor[0], ay + 1.0, anchor[1]], 1.1, cf);
      }
    }
  }

  const hints = shot.fxHints || [];
  const center = actors[0]?.pos ?? [shot.camEndLook[0], shot.camEndLook[2]];
  const cy = groundAt(center[0], center[1], terrP, biome);
  if (hints.includes('birds')) {
    for (let i = 0; i < 4; i++) {
      fx.push({
        id: `bird_${i}`,
        kind: 'bird',
        pos: [center[0] - 12 + progressInShot * 24 + i * 2.8, cy + 12 + i * 1.4 + Math.sin(f * 0.07 + i), center[1] - 10 - i * 3],
        size: 1.4,
        t: q((f * 0.09 + i * 0.25) % 1, 0.125),
      });
    }
  }
  if (hints.includes('puff') && f - a < 14) {
    fx.push({
      id: 'puff_scene',
      kind: 'puff',
      pos: pullTo(cam.pos, [center[0], cy + 0.35, center[1]], 0.5),
      size: 1.5,
      t: q(clamp((f - a) / 14, 0, 1), 0.1),
    });
  }
  if (hints.includes('burst')) {
    const bt = ((f - a) % 24) / 24;
    fx.push({
      id: 'burst_scene',
      kind: 'burst',
      pos: pullTo(cam.pos, [shot.camEndLook[0], cy + 2.55, shot.camEndLook[2]], 0.5),
      size: 0.9,
      col: '#ffe47a',
      t: q(bt, 0.12),
    });
  }
  if (hints.includes('chips')) {
    const ct = ((f - a) % 18) / 18;
    fx.push({
      id: 'chips_scene',
      kind: 'chips',
      pos: pullTo(cam.pos, [center[0], cy + 1.1, center[1]], 0.7),
      size: 1.2,
      t: q(ct, 0.125),
      seed: Math.floor((f - a) / 18) + 1,
    });
  }
  if (hints.includes('smoke')) {
    fx.push({ id: 'smoke_scene', kind: 'smoke', pos: [center[0] - 5, cy + 3.5, center[1] - 6], size: 3.0, t: q((f * 0.014) % 1, 0.02), alpha: 0.75 });
  }
  if (hints.includes('glow')) {
    fx.push({ id: 'glow_scene', kind: 'glow', pos: [shot.camEndLook[0], shot.camEndLook[1] + 1, shot.camEndLook[2]], size: 9, alpha: 0.8 });
  }
  if (hints.includes('shards')) {
    fx.push({ id: 'shards_scene', kind: 'shards', pos: [center[0] - 0.5, cy + 0.05, center[1] + 0.8], size: 1.3, flat: true, rot: 0.5 });
  }

  const flash = shot.flashAtStart && f < a + 4 ? [0.55, 0.32, 0.15, 0.05][f - a] : 0;
  const focus = shot.dofFocus ?? dist(cam.pos, cam.look);
  const cInf = shot.dofStrength ?? 4.8;

  const [kx, ky] = kick(f, kicks);
  if (kx || ky) {
    const d = dist(cam.pos, cam.look);
    const R = camRight(cam);
    const U = camUp(cam);
    cam.look = add3(cam.look, [R[0] * kx * d + U[0] * ky * d, R[1] * kx * d + U[1] * ky * d, R[2] * kx * d + U[2] * ky * d]);
  }

  const shadowCenter: [number, number, number] = [center[0], cy, center[1]];

  return {
    shot: shot.id,
    biome,
    cam,
    light: L,
    actors,
    fx,
    world: {
      progress: terrP,
      slab: null,
      plug: null,
      short: terrP >= 0.99,
      routeLong: hints.includes('route_long') ? { reveal: easeInOut(progressInShot), alpha: 0.9 } : undefined,
      routeShort: hints.includes('route_short') ? { reveal: easeInOut(progressInShot), alpha: 1 } : undefined,
    },
    flash,
    vign: shot.lighting === 'night' || shot.lighting === 'memory' ? 0.3 : 0.18,
    dof: { focus, cInf },
    shadow: { c: shadowCenter, r: 22 },
  };
}
