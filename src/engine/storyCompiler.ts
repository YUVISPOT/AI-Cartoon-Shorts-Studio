import type {
  CharacterDef,
  CharacterOutfit,
  CharacterRenderMode,
  CrowdFormationSpec,
  EnvironmentBiome,
  LightPresetId,
  SceneObjectPlacement,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';
import {
  resolveCharacterRenderMode,
  resolveConsistentCharacterOutfit,
} from './characterAppearance';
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
import {
  classifyShotEnergy,
  computeActionReactionMods,
  computeActorTravel,
  computeShotCameraPose,
  gaitFor,
  resolveActorDialogueState,
} from './actionChoreography';
import { getBiomeStageAnchor, resolveActorCharacterId, sanitizeActorPosition } from './sceneSanitizer';
import {
  extractSceneObjectObstacles,
  getBiomeStaticObstacles,
  resolveActorInteractionState,
} from './worldModules';
import {
  compileInstancedCrowdGroup,
  type CompiledInstancedCrowdGroup,
} from './crowdSystem';
import { extractShotWordCueEvents } from '../shared/timing';
import {
  add3,
  back,
  blendLinearEase,
  blinkAt,
  camKeys,
  clamp,
  easeIn,
  easeInOut,
  easeOut,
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
import {
  getActorWorldHeight,
  projectActorScreenBox,
  resolveStoryShotType,
  type Vec3,
} from './cameraDirector';

export { gaitFor };

export interface LightPreset {
  id?: LightPresetId;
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
    id: 'day',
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
    id: 'morning',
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
    id: 'golden',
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
    id: 'night',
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
    id: 'memory',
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
  modelImageUrl?: string;
  rigMode?: '3d' | '2d';
  characterRenderMode?: CharacterRenderMode;
  pos: [number, number];
  dir?: [number, number];
  y?: number;
  lift?: number;
  roll?: number;
  scale?: number;
  visible?: boolean;
  blob?: boolean;
  carriedObjectId?: string;
  lookTargetWorld?: [number, number, number] | null;
  opts: Record<string, unknown>;
}

export interface FrameFx {
  id: string;
  kind:
    | 'burst'
    | 'puff'
    | 'chips'
    | 'shards'
    | 'pot'
    | 'bird'
    | 'smoke'
    | 'glow'
    | 'hammer'
    | 'stars'
    | 'creak'
    | 'note'
    | 'splash'
    | 'ring'
    | 'explosion'
    | 'heat';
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
  instancedCrowds?: CompiledInstancedCrowdGroup[];
  sceneObjects?: SceneObjectPlacement[];
  skyTextureUrl?: string;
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
export function mountainManFrameState(f: number, timing?: TimingSummary | null): FrameState {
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
    const A: [number, number, number] = [0.25, 0, ze + 5.8];
    A[1] = ht(A[0], A[2], p);
    const cy0 = ht(-0.25, ze + 1.4, p) + 0.72;
    const cy1 = ht(-0.18, ze + 2.35, p) + 0.72;
    cam = camKeys(
      [
        { f: 0, pos: [-0.25, cy0, ze + 1.4], look: [A[0], Math.max(cy0 + 0.14, A[1] + 1.15), A[2]], fov: 44 },
        { f: 106, pos: [-0.18, cy1, ze + 2.35], look: [A[0], Math.max(cy1 + 0.14, A[1] + 1.15), A[2]], fov: 39, ease: (t) => t },
      ],
      f
    );
    const mir = mirrorOf(cam, [0, -1]);
    const k = f < 40 ? strike(f, 35, 5, 28, 0.08) : strike(f, 81, 5, 22, 1);
    const k2 = f >= 89 ? lerp(1, 0.15, smooth(lin(89, 104, f))) : k;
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
          expr: (f >= 33 && f < 44) || (f >= 79 && f < 89) ? 'strain' : 'stubborn',
          blink: blinkAt(f, 3),
          seed: 3,
          light: lightAng(cam, L, mir),
          lean0: q(id.tilt * 0.6, 0.5),
        },
      },
    ];
    const hp = headPt(cam, A, mir, 0.82, 0.92);
    fxHit(fx, cam.pos, 'h1', f, 35, hp, 1.0, 1);
    fxHit(fx, cam.pos, 'h2', f, 81, hp, 1.25, 2);
    kicks = [
      { f: 35, a: 0.016 },
      { f: 81, a: 0.022 },
    ];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 10.5 };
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
        { f: 200, pos: [5.8, 2.4, 56.2], look: [0.4, 2.2, 45.8], fov: 41, ease: blendLinearEase(smoother, 0.45), path: [[14, 16, 96]] },
        { f: 268, pos: [4.55, 1.08, 51.8], look: [0.6, 1.45, 45.2], fov: 39, ease: blendLinearEase(smooth, 0.45) },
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
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 0 };
    shadow = { c: lerp3([2, 0, 70], A, 1 - wide), r: lerp(16, 75, wide) };
  } else if (f < 384) {
    shotId = 'climb';
    p = 0;
    const z0 = 33.5;
    const z1 = 25.2;
    const fs = 334;
    const z = lerp(z0, z1, lin(268, fs, f));
    const A: [number, number, number] = [0.5, ht(0.5, z, p), z];
    const climbT = blendLinearEase(smoother, 0.45)(lin(268, 384, f));
    const rawPos = add3(A, lerp3([4.6, 1.08, -0.35], [3.5, 0.95, -0.35], climbT));
    rawPos[1] = Math.max(rawPos[1], ht(rawPos[0], rawPos[2], p) + 0.72);
    cam = {
      pos: rawPos,
      look: [A[0], Math.max(rawPos[1] + 0.14, A[1] + 1.22), A[2]],
      fov: lerp(41, 38, climbT),
    };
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
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 0 };
    shadow = { c: A, r: 14 };
  } else if (f < 476) {
    shotId = 'village';
    p = 0.04;
    const gV = ht(4.0, 47.0, p);
    cam = camKeys(
      [
        { f: 384, pos: [5.2, 0.98, 53.8], look: [4.75, gV + 1.08, 47.4], fov: 39 },
        { f: 476, pos: [4.65, 0.95, 51.8], look: [4.75, gV + 1.08, 47.4], fov: 35.5, ease: blendLinearEase(smooth, 0.45) },
      ],
      f
    );
    const laugh = f >= 410;
    const bounce = (s: number) => (laugh ? q(4 * Math.sin((f - 410) * 1.05 + s), 1) : q(idle(f, s).tilt, 0.5));
    const bob = (s: number) => (laugh ? q(Math.abs(Math.sin((f - 410) * 0.52 + s)) * -6, 1) : 0);
    actors = [
      {
        id: 'v1',
        kind: 'front',
        outfit: VIL_1,
        pos: [4.0, 47.0],
        opts: {
          expr: laugh ? (f >= 456 ? 'mock' : 'laugh') : 'smile',
          armL: laugh ? 'belly' : 'hang',
          armR: f >= 456 ? 'temple' : laugh ? 'belly' : 'hip',
          swirl: f >= 456 ? q(((f - 456) / 14) % 1, 0.08) : -1,
          blink: blinkAt(f, 7),
          seed: 7,
          light: -2.2,
          tilt: f >= 456 ? q(bounce(1) * 0.4, 1) : bounce(1),
          bob: bob(1),
          look: 0.6,
        },
      },
      { id: 'v2', kind: 'front', outfit: VIL_2, pos: [5.9, 48.6], opts: { expr: laugh ? 'laugh' : 'squint', armR: laugh ? 'belly' : 'hang', blink: blinkAt(f, 9), seed: 9, light: -2.2, tilt: bounce(2), bob: bob(2), look: -0.5 } },
      { id: 'v3', kind: 'front', outfit: VIL_3, pos: [6.4, 46.2], opts: { expr: laugh ? 'grin' : 'neutral', armL: 'hip', armR: f >= 438 ? 'point' : 'hang', blink: blinkAt(f, 11), seed: 11, light: -2.2, tilt: bounce(3), bob: bob(3) } },
      { id: 'kid', kind: 'front', outfit: KID_BIHAR, pos: [4.7, 49.2], opts: { expr: laugh ? 'laugh' : 'smile', armL: laugh ? 'belly' : 'hang', armR: laugh ? 'point' : 'hang', blink: blinkAt(f, 13), seed: 13, light: -2.2, tilt: bounce(4), bob: bob(4) } },
    ];
    const zM = 19.6;
    const M: [number, number, number] = [0.6, ht(0.6, zM, p), zM];
    const k = hammerCycle(f, 20, 4);
    actors.push({ id: 'manjhi', kind: 'side', wide: true, outfit: MANJHI_Y, pos: [M[0], M[2]], dir: [0, -1], opts: { mode: 'hammer', k: q(k, 0.1), expr: 'stubborn', seed: 3, light: -2.2 } });
    const ph = (((f - 4) % 20) + 20) % 20;
    if (ph < 5) fx.push({ id: 'mspark', kind: 'burst', pos: headPt(cam, M, mirrorOf(cam, [0, -1]), 0.8, 0.95), size: 0.9, t: q((ph + 1) / 6, 0.17) });
    dof = { focus: dist(cam.pos, [4.7, gV + 1.5, 48.0]), cInf: 9 };
    shadow = { c: [5, 0, 46], r: 18 };
  } else if (f < 600) {
    shotId = 'timelapse';
    p = lerp(0.1, 0.7, blendLinearEase(smooth, 0.45)(lin(476, 600, f)));
    const ze = chanEnd(p);
    const A: [number, number, number] = [0.25, 0, ze + 6.0];
    A[1] = ht(A[0], A[2], p);
    const cy = ht(-0.15, ze + 1.6, p) + 0.72;
    cam = {
      pos: [-0.15, cy, ze + 1.6],
      look: [A[0], Math.max(cy + 0.16, A[1] + 1.15), A[2]],
      fov: lerp(42, 37.5, lin(476, 600, f)),
    };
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
    const age = f < 540 ? MANJHI_Y : f < 581 ? MANJHI_M : MANJHI_O;
    const mir = mirrorOf(cam, [0, -1]);
    const k = hammerCycle(f, 9, 2);
    actors = [
      {
        id: 'manjhi',
        kind: 'side',
        wide: true,
        pull: 0.9,
        outfit: age,
        outfitKey: f < 540 ? 'y' : f < 581 ? 'm' : 'o',
        pos: [A[0], A[2]],
        dir: [0, -1],
        opts: { mode: 'hammer', k: q(k, 0.1), expr: k > 0.9 ? 'strain' : 'stubborn', seed: 3, light: lightAng(cam, L, mir) },
      },
    ];
    const ph = (((f - 2) % 9) + 9) % 9;
    if (ph < 4) fx.push({ id: 'tspark', kind: 'burst', pos: pullTo(cam.pos, headPt(cam, A, mir, 0.82, 0.92)), size: 0.9, t: q((ph + 1) / 5, 0.2) });
    if (ph < 8) fx.push({ id: 'tchip', kind: 'chips', pos: pullTo(cam.pos, headPt(cam, A, mir, 0.82, 0.92)), size: 1.0, t: q((ph + 1) / 8, 0.125), seed: (f / 9) | 0 });
    const fl = (c: number) => (f >= c - 2 && f < c + 6 ? [0.5, 1, 0.85, 0.6, 0.38, 0.22, 0.1, 0.04][f - c + 2] : 0);
    flash = Math.max(fl(540), fl(581));
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 0 };
    shadow = { c: A, r: 16 };
  } else if (f < 712) {
    shotId = 'losing';
    p = 0.74;
    const A: [number, number, number] = [-0.15, 0, -3.2];
    A[1] = ht(A[0], A[2], p);
    cam = camKeys(
      [
        { f: 600, pos: [-1.0, 1.52, -11.8], look: [0.35, 2.75, -1.2], fov: 44 },
        { f: 712, pos: [-0.85, 1.56, -10.8], look: [0.35, 2.65, -1.2], fov: 40.5, ease: (t) => t },
      ],
      f
    );
    const mir = mirrorOf(cam, [-0.85, 0.5]);
    actors = [{ id: 'manjhi', kind: 'side', wide: true, outfit: MANJHI_O, outfitKey: 'o', pos: [A[0], A[2]], dir: [-0.85, 0.5], opts: { mode: 'hammer', k: q(hammerCycle(f, 16, 0), 0.1), expr: f >= 635 ? 'shock' : 'stubborn', seed: 3, light: lightAng(cam, L, mir) } }];
    const x0 = -4.2;
    const z0 = 2.0;
    const x1 = -2.2;
    const z1 = 5.5;
    const slabBaseY = Math.min(ht(x0, z0, p) + 0.8, 7.6);
    const slabLandY = ht(x1, z1, p) + 1.05;
    let sp: [number, number, number];
    let rot: [number, number, number];
    if (f < 660) {
      const j = f >= 635 ? 0.05 * Math.sin(f * 2.7) : 0;
      sp = [x0 + j, slabBaseY, z0];
      rot = [0.2, 0.4, 0.1 + j];
    } else {
      const t = lin(660, 680, f);
      const e = easeIn(Math.min(1, t * 1.05));
      const x = lerp(x0, x1, e);
      const z = lerp(z0, z1, e);
      const bounce = f > 676 ? 0.65 * Math.sin(lin(676, 686, f) * Math.PI) : 0;
      sp = [x, lerp(slabBaseY, slabLandY, e) + bounce, z];
      rot = [0.2 + e * 7.5, 0.4 + e * 1.5, 0.1 + e * 3];
    }
    if (ext(f, 635, 650)) fx.push({ id: 'crk', kind: 'chips', pos: [x0, sp[1] + 0.3, z0 - 0.6], size: 2.6, t: q((f - 634) / 15, 0.08), seed: 7 });
    for (const [fi, s, dx, dz] of [
      [676, 5.2, 0, -0.6],
      [677, 4.0, -1.4, 0.4],
      [678, 4.4, 1.4, -1.0],
      [680, 3.2, 0.4, 1.0],
    ]) {
      if (ext(f, fi, fi + 30)) fx.push({ id: `dust${fi}`, kind: 'puff', pos: [x1 + dx, ht(x1 + dx, z1 + dz, p) + 1.2, z1 + dz], size: s, t: q((f - fi) / 30, 0.034), alpha: 0.55 });
    }
    if (ext(f, 662, 678)) fx.push({ id: 'roll', kind: 'puff', pos: [sp[0], sp[1] - 0.5, sp[2]], size: 2.6, t: q((f - 662) / 16, 0.07) });
    for (let i = 0; i < 4; i++) fx.push({ id: `bird${i}`, kind: 'bird', pos: [-6 + (f - 600) * 0.25 + i * 2.5, 16 + i * 1.6 + Math.sin(f * 0.05 + i) * 0.9, 28 + i * 3], size: 1.4, t: q((f * 0.08 + i * 0.25) % 1, 0.125) });
    worldExtra = { slab: { pos: sp, rot } };
    kicks = [
      { f: 676, a: 0.022 },
      { f: 680, a: 0.01 },
    ];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.4, 0])), cInf: 0 };
    shadow = { c: [0, 0, 2], r: 28 };
  } else if (f < 815) {
    shotId = 'memory';
    p = 0;
    const z0 = 26.6;
    const fs = 747;
    const z = z0 - (1.2 * (Math.min(f, fs) - 712)) / 30;
    const A: [number, number, number] = [1.4, ht(1.4, z, p), z];
    const potLand: [number, number, number] = [1.5, 0, z - 1.75];
    potLand[1] = ht(potLand[0], potLand[2], p);
    const zEnd = z0 - (1.2 * (fs - 712)) / 30;
    const gEnd = ht(1.4, zEnd, p);
    const walkFrac = lin(712, fs, f);
    const basePos: [number, number, number] = [
      A[0] + lerp(3.75, 3.6, walkFrac),
      Math.max(ht(A[0] + 3.6, A[2] - 1.4, p) + 0.58, A[1] + 1.02),
      A[2] - lerp(1.45, 1.4, walkFrac),
    ];
    const base = { pos: basePos, look: [A[0], Math.max(basePos[1] + 0.1, A[1] + 1.15), A[2]] as [number, number, number], fov: lerp(39, 38, walkFrac) };
    const fol = blendLinearEase(smoother, 0.45)(lin(747, 760, f));
    const potStart = add3(A, [0, 2.05, 0]);
    const potAt = (g: number): [number, number, number] => {
      const t = lin(fs, 763, g);
      const pp = lerp3(potStart, add3(potLand, [0, 0.25, 0]), t);
      pp[1] += 1.1 * Math.sin(t * Math.PI);
      return pp;
    };
    const fsCamPos: [number, number, number] = [1.4 + 3.6, Math.max(ht(1.4 + 3.6, zEnd - 1.4, p) + 0.58, gEnd + 1.02), zEnd - 1.4];
    const midCamPos: [number, number, number] = [potLand[0] + 3.45, Math.max(ht(potLand[0] + 3.45, potLand[2] - 0.95, p) + 0.58, potLand[1] + 0.96), potLand[2] - 0.95];
    const endCamPos: [number, number, number] = [potLand[0] + 3.15, Math.max(ht(potLand[0] + 3.15, potLand[2] - 0.85, p) + 0.58, potLand[1] + 0.9), potLand[2] - 0.85];
    const creep = blendLinearEase(smooth, 0.45)(lin(760, 815, f));
    const cPos = lerp3(lerp3(fsCamPos, midCamPos, fol), endCamPos, creep);
    cPos[1] = Math.max(cPos[1], ht(cPos[0], cPos[2], p) + 0.56);
    const fallFocusPt: [number, number, number] = [
      lerp(1.4, potLand[0], 0.45),
      Math.max(cPos[1] + 0.06, lerp(gEnd + 0.72, potLand[1] + 0.42, 0.45)),
      lerp(zEnd, potLand[2], 0.45),
    ];
    const lkRaw = lerp3(
      [1.4, Math.max(fsCamPos[1] + 0.1, gEnd + 1.15), zEnd],
      fallFocusPt,
      fol
    );
    cam = {
      pos: cPos,
      look: lkRaw,
      fov: lerp(38, 35.5, fol) - 2.0 * creep,
    };
    if (f < fs) {
      cam.pos = base.pos;
      cam.look = base.look;
      cam.fov = base.fov;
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
        roll: -56 * fallT * mir,
        lift: -0.44 * fallT,
        visible: true,
        opts: {
          mode: falling ? 'stand' : 'walk',
          phase: walkPhase(z0 - z),
          pot: !falling,
          expr: f >= fs + 14 ? 'sad' : falling ? 'shock' : 'calm',
          blink: blinkAt(f, 5),
          seed: 5,
          light: lightAng(cam, L, mir),
        },
      },
    ];
    if (falling && f < 763) {
      const t = lin(fs, 763, f);
      fx.push({ id: 'pot', kind: 'pot', pos: potAt(f), size: 0.62, rot: -t * 4 * mir });
    }
    if (f >= 763) {
      fx.push({ id: 'shards', kind: 'shards', pos: add3(potLand, [0, 0.06, 0]), size: 1.6, flat: true, rot: 0.6 });
      fxHit(fx, cam.pos, 'brk', f, 763, add3(potLand, [0, 0.35, 0]), 1.0, 9);
    }
    kicks = [{ f: 763, a: 0.012 }];
    vign = 0.32;
    flash = f < 716 ? [0.55, 0.32, 0.15, 0.05][f - 712] : 0;
    dof = { focus: dist(cam.pos, add3(A, [0, lerp(1.45, 0.72, fallT), 0])), cInf: 9.5 };
    shadow = { c: A, r: 12 };
  } else if (f < 912) {
    shotId = 'around';
    p = 0;
    const t = blendLinearEase(smoother, 0.45)(lin(815, 898, f));
    cam = camKeys(
      [
        { f: 815, pos: [80, 548, 56], look: [92, 0, -80], fov: 50 },
        { f: 864, pos: [88, 488, 34], look: [92, 0, -80], fov: 47.5, ease: blendLinearEase(easeInOut, 0.45) },
        { f: 912, pos: [92, 428, 16], look: [92, 0, -80], fov: 45, ease: (x) => x },
      ],
      f
    );
    L = { ...LIGHT_PRESETS.memory, fog: [900, 5000] };
    const arrivedPulse = f >= 886 ? 1 + 0.45 * Math.sin(Math.min(1, (f - 886) / 16) * Math.PI) : 1;
    fx = [{ id: 'lantern', kind: 'glow', pos: [CLINIC[0] + 1, 6, CLINIC[1] + 4], size: lerp(14, 34, t) * arrivedPulse, alpha: 1 }];
    const reveal = easeInOut(lin(815, 898, f));
    vign = 0.22;
    worldExtra = { routeLong: { reveal, alpha: 1 } };
    dof = { focus: 100, cInf: 0 };
    shadow = { c: [96, 0, -80], r: 220 };
  } else if (f < 958) {
    shotId = 'loss';
    p = 0;
    const A: [number, number, number] = [1.0, 0, 23.6];
    A[1] = ht(A[0], A[2], p);
    const lT = blendLinearEase(smooth, 0.45)(lin(912, 958, f));
    const lPos0: [number, number, number] = [A[0] + 3.3, Math.max(ht(A[0] + 3.3, A[2] - 1.6, p) + 0.68, A[1] + 0.88), A[2] - 1.6];
    const lPos1: [number, number, number] = [A[0] + 2.75, Math.max(ht(A[0] + 2.75, A[2] - 1.35, p) + 0.68, A[1] + 0.85), A[2] - 1.35];
    const lPos = lerp3(lPos0, lPos1, lT);
    cam = { pos: lPos, look: [A[0], Math.max(lPos[1] + 0.12, A[1] + 0.96), A[2]], fov: lerp(37, 34, lT) };
    L = LIGHT_PRESETS.night;
    const up = smooth(lin(939, 949, f));
    actors = [
      {
        id: 'manjhi',
        kind: 'front',
        outfit: MANJHI_Y,
        pos: [A[0], A[2]],
        opts: { mode: 'sit', expr: up > 0.45 ? 'stubborn' : 'sad', headTilt: q(lerp(-9, 0, up), 1), look: q(lerp(-0.4, 0.3, up), 0.1), blink: blinkAt(f, 3), seed: 3, light: -2.4, armL: 'knee', armR: 'knee' },
      },
    ];
    fx = [{ id: 'shards', kind: 'shards', pos: add3(A, [-0.35, 0.05, 1.1]), size: 1.3, flat: true, rot: 0.6 }];
    vign = 0.34;
    dof = { focus: dist(cam.pos, add3(A, [0, 0.96, 0])), cInf: 13 };
    shadow = { c: A, r: 8 };
  } else if (f < 1048) {
    shotId = 'break';
    p = 1;
    const zP = -16.6;
    const A: [number, number, number] = [0.25, 0, zP + 2.1];
    A[1] = ht(A[0], A[2], p);
    const breakT = lin(958, 1048, f);
    cam = camKeys(
      [
        { f: 958, pos: [2.95, A[1] + 1.75, zP + 7.4], look: [-0.4, A[1] + 1.9, zP], fov: 42 },
        { f: 1018, pos: [2.75, A[1] + 1.6, zP + 6.2], look: [-0.3, A[1] + 1.8, zP], fov: 40, ease: blendLinearEase(smooth, 0.45) },
        { f: 1048, pos: [2.55, A[1] + 1.5, zP + 5.6], look: [-0.9, A[1] + 2.0, zP - 3.0], fov: 44, ease: blendLinearEase(easeOut, 0.45) },
      ],
      f
    );
    cam.roll = Number((4.5 * Math.sin(breakT * Math.PI)).toFixed(2));
    const mir = mirrorOf(cam, [0, -1]);
    const fi = 1031;
    let k: number;
    if (f < 970) k = 1;
    else if (f < 1022) k = lerp(1, 0, smoother(lin(970, 1022, f)));
    else if (f < fi - 5) k = 0.02 * Math.sin(f * 3);
    else k = strike(f, fi, 5, 0, 0);
    if (f > fi + 8) k = lerp(1, 0.6, smooth(lin(fi + 8, 1046, f)));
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
        opts: { mode: 'hammer', k: q(k, 0.04), expr: f < fi - 6 ? 'stubborn' : f < fi + 8 ? 'strain' : 'relief_open', blink: blinkAt(f, 3), seed: 3, light: lightAng(cam, L, mir) },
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
    worldExtra = { plug: { pos: [0, A[1] - 0.3, zP], t: f < fi ? 0 : (f - fi) / 17 } };
    kicks = [{ f: fi, a: 0.03 }];
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 8 };
    shadow = { c: [0, 0, zP + 1], r: 14 };
  } else if (f < 1136) {
    shotId = 'route';
    p = 1;
    const t = (f - 1048) / 30;
    cam = camKeys(
      [
        { f: 1048, pos: [86, 536, 54], look: [92, 0, -80], fov: 50 },
        { f: 1092, pos: [90, 478, 32], look: [92, 0, -80], fov: 47, ease: blendLinearEase(easeInOut, 0.45) },
        { f: 1136, pos: [92, 424, 14], look: [92, 0, -80], fov: 44, ease: (x) => x },
      ],
      f
    );
    L = { ...LIGHT_PRESETS.day, fog: [900, 5000] };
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
        opts: { mode: 'walk', phase: walkPhase(z0 - z + i * 0.3), pot: o === VIL_5, expr: o === KID_BIHAR ? (f >= 1124 ? 'laugh' : 'grin') : 'calm', seed, light: lightAng(cam, L, mir) },
      };
    });
    fx.push({ id: 'lantern', kind: 'glow', pos: [CLINIC[0] + 1, 6, CLINIC[1] + 4], size: f >= 1124 ? 39 : 28, alpha: 0.85 });
    worldExtra = {
      short: true,
      routeLong: { reveal: 1, alpha: 0.45 },
      routeShort: { reveal: blendLinearEase(easeInOut, 0.55)(lin(1050, 1124, f)), alpha: 1 },
    };
    dof = { focus: 100, cInf: 0 };
    shadow = { c: [96, 0, -80], r: 220 };
  } else {
    shotId = 'payoff';
    p = 1;
    const A: [number, number, number] = [0.2, 0, 1.5];
    A[1] = ht(A[0], A[2], p);
    cam = camKeys(
      [
        { f: 1136, pos: add3(A, [0.9, 1.30, 4.9]), look: add3(A, [0, 1.42, 0]), fov: 36 },
        { f: 1198, pos: add3(A, [0.65, 1.25, 3.9]), look: add3(A, [0, 1.38, 0]), fov: 34, ease: blendLinearEase(smooth, 0.45) },
        { f: 1246, pos: add3(A, [0.82, 1.50, 6.5]), look: add3(A, [0.05, 1.60, 0]), fov: 38.5, ease: blendLinearEase(easeInOut, 0.45), path: [add3(A, [0.75, 1.38, 5.2])] },
        { f: 1254, pos: add3(A, [0.85, 1.52, 6.8]), look: add3(A, [0.05, 1.62, 0]), fov: 39, ease: (t) => t },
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
          expr: f < 1179 ? 'calm' : 'soft',
          armR: 'shoulder',
          hammer: 'shoulder',
          blink: blinkAt(f, 3),
          seed: 3,
          light: -2.5,
          tilt: q(id.tilt * 0.6, 0.5),
          headTilt: q(id.head * 0.6 + (f >= 1179 && f < 1208 ? -4 : 0), 1),
          look: q(f >= 1179 && f < 1208 ? -0.5 : 0, 0.5),
        },
      },
    ];
    (
      [
        [VIL_1, 1.15, -6.0, 7],
        [KID_BIHAR, -0.75, -9.5, 13],
        [VIL_2, 0.9, -13.0, 9],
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
    dof = { focus: dist(cam.pos, add3(A, [0, 1.5, 0])), cInf: 0 };
    shadow = { c: lerp3(A, [0, 0, 6], pull), r: lerp(10, 40, pull) };
  }

  const [kx, ky] = kick(f, kicks, 7);
  if (kx || ky) {
    const d = dist(cam.pos, cam.look);
    const R = camRight(cam);
    const U = camUp(cam);
    cam.look = add3(cam.look, [R[0] * kx * d + U[0] * ky * d, R[1] * kx * d + U[1] * ky * d, R[2] * kx * d + U[2] * ky * d]);
  }

  if (dof.cInf > 0) {
    const hasFocusSubject = actors.some((a) => {
      if (a.visible === false || String(a.id || '').includes('crowd_')) return false;
      const gy = groundAt(a.pos[0], a.pos[1], p, 'mountain_village');
      const h = getActorWorldHeight(
        a.outfit?.species as string | undefined,
        a.opts?.mode as string | undefined,
        a.outfit?.build as string | undefined,
        a.scale ?? 1
      );
      const box = projectActorScreenBox({
        id: a.id,
        x: a.pos[0],
        groundY: a.y ?? gy,
        z: a.pos[1],
        height: h,
        camPos: cam.pos as Vec3,
        camLook: cam.look as Vec3,
        fovDeg: cam.fov,
        aspect: 9 / 16,
        rollDeg: cam.roll || 0,
      });
      return box.inFrame && box.heightFraction >= 0.08;
    });
    if (!hasFocusSubject) {
      dof = { focus: 100, cInf: 0 };
    }
  }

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

// Generic ShotPlan evaluator supporting any AI-generated or edited ShotPlan across all 6 biomes
export interface ShotTransitionInfo {
  prevIndex: number;
  nextIndex: number;
  alpha: number;
  mode?: 'dissolve' | 'whip' | 'glide';
  whipDir?: number;
}

/**
 * Resolves the active shot for frame f without ever falling back to shots[last] during inter-shot gaps.
 */
export function findActiveShotForFrame(
  shots: ShotSpec[],
  f: number
): { shot: ShotSpec; index: number } {
  for (let i = 0; i < shots.length; i++) {
    if (f >= shots[i].startFrame && f < shots[i].endFrame) {
      return { shot: shots[i], index: i };
    }
  }
  if (f < shots[0].startFrame) {
    return { shot: shots[0], index: 0 };
  }
  for (let i = 0; i < shots.length - 1; i++) {
    if (f >= shots[i].endFrame && f < shots[i + 1].startFrame) {
      return { shot: shots[i], index: i };
    }
  }
  return { shot: shots[shots.length - 1], index: shots.length - 1 };
}

export function isSharpWideShot(shot: ShotSpec, camPos?: [number, number, number]): boolean {
  const hint = `${shot.shotType || ''} ${shot.cameraAngle || ''}`.toLowerCase();
  if (
    shot.shotType === 'wide' ||
    shot.shotType === 'establishing' ||
    shot.shotType === 'high_angle' ||
    shot.cameraMovement === 'aerial_reveal' ||
    /\b(wide|establishing|aerial|bird'?s[- ]?eye|panorama)\b/.test(hint)
  ) {
    return true;
  }
  if (camPos && camPos[1] > 9.5) return true;
  return false;
}

/**
 * Allocates eye-focused lens blur across ~1/3 of screen time on close-ups, mids, and inserts
 * while keeping wide/establishing/aerial shots crisp and sharp (cInf = 0).
 */
export function resolveShotDofSchedule(plan: ShotPlan): Map<number, { enabled: boolean; strength: number }> {
  const result = new Map<number, { enabled: boolean; strength: number }>();
  const shots = plan.shots || [];
  if (!shots.length) return result;

  let totalFrames = 0;
  const candidates: { idx: number; dur: number; priority: number; strength: number }[] = [];

  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const dur = Math.max(1, s.endFrame - s.startFrame);
    totalFrames += dur;

    if (!(s.actors && s.actors.length > 0)) {
      result.set(i, { enabled: false, strength: 0 });
      continue;
    }

    if (s.dofStrength !== undefined) {
      result.set(i, { enabled: s.dofStrength > 0.01, strength: s.dofStrength });
      continue;
    }

    if (isSharpWideShot(s, s.camStartPos)) {
      result.set(i, { enabled: false, strength: 0 });
      continue;
    }

    const camDist = Math.hypot(
      s.camStartPos[0] - s.camStartLook[0],
      s.camStartPos[1] - s.camStartLook[1],
      s.camStartPos[2] - s.camStartLook[2]
    );
    const st = s.shotType || '';
    const isClose = st === 'closeup' || st === 'extreme_closeup' || st === 'reaction' || /\b(close|insert)\b/i.test(s.cameraAngle || '') || camDist < 4.8;
    const isOts = st === 'ots' || camDist < 7.2;
    const isMid = st === 'medium' || st === 'two_shot' || camDist < 13.5;

    if (!isClose && !isOts && !isMid) {
      result.set(i, { enabled: false, strength: 0 });
      continue;
    }

    const priority = isClose ? 3 : isOts ? 2 : 1;
    const strength = isClose ? 10.5 : isOts ? 8.4 : 6.8;
    candidates.push({ idx: i, dur, priority, strength });
  }

  if (!candidates.length || totalFrames <= 0) return result;

  if (shots.length === 1) {
    const only = candidates[0];
    result.set(only.idx, { enabled: true, strength: only.strength });
    return result;
  }

  const targetFrames = totalFrames / 3;
  const ordered = [...candidates].sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.dur - b.dur));
  let cum = 0;

  for (const cand of ordered) {
    const pick =
      cum === 0
        ? cand.dur <= targetFrames * 1.45 || ordered.length === 1
        : Math.abs(cum + cand.dur - targetFrames) <= Math.abs(cum - targetFrames);
    if (pick) {
      result.set(cand.idx, { enabled: true, strength: cand.strength });
      cum += cand.dur;
    } else {
      result.set(cand.idx, { enabled: false, strength: 0 });
    }
  }

  return result;
}

/**
 * Computes a stateless, non-overlapping smooth cross-dissolve, 18-40f glide, or directional whip transition across shot boundaries.
 */
export function resolveTransitionAtFrame(plan: ShotPlan, f: number): ShotTransitionInfo | null {
  if (plan.usesMountainManDemo || !plan.shots || plan.shots.length < 2) {
    return null;
  }
  const shots = plan.shots;
  const fps = plan.fps || 30;
  for (let i = 0; i < shots.length - 1; i++) {
    const prevShot = shots[i];
    const nextShot = shots[i + 1];
    if (nextShot.transition === 'cut') continue;
    const boundary = nextShot.startFrame;
    const prevStart = i === 0 ? Math.min(0, prevShot.startFrame) : prevShot.startFrame;
    const nextEnd = i + 2 < shots.length ? shots[i + 2].startFrame : Math.max(nextShot.endFrame, nextShot.startFrame + 1);
    const durA = Math.max(1, boundary - prevStart);
    const durB = Math.max(1, nextEnd - boundary);
    const isWhip = nextShot.transition === 'whip' || nextShot.cameraMovement === 'whip_dramatic';
    const isGlide = !isWhip && nextShot.transition === 'glide';
    const nextType = resolveStoryShotType(nextShot, plan.dialogue, fps);
    const isNextCloseup =
      nextType === 'closeup' ||
      nextType === 'extreme_closeup' ||
      nextType === 'reaction' ||
      /\bclose(?:-|\s)?up\b/i.test(nextShot.cameraAngle || '');

    let pre: number;
    let post: number;
    if (isWhip) {
      // Whip transitions never exceed 6 frames total, and never blur the first frame of a close-up
      if (isNextCloseup) {
        pre = Math.min(6, Math.floor(durA * 0.3));
        post = 0;
      } else {
        pre = Math.min(3, Math.floor(durA * 0.3));
        post = Math.min(6 - pre, Math.min(3, Math.floor(durB * 0.3)));
      }
    } else {
      const targetHalf = isGlide ? 14 : nextShot.flashAtStart || nextShot.isTwist ? 2 : 5;
      const spanRatio = isGlide ? 0.42 : 0.3;
      pre = Math.min(targetHalf, Math.floor(durA * spanRatio));
      post = isNextCloseup ? 0 : Math.min(targetHalf, Math.floor(durB * spanRatio));
    }

    if (pre < 1 && post < 1) continue;
    const tStart = boundary - pre;
    const tEnd = boundary + post;
    if (f >= tStart && f < tEnd && tEnd > tStart) {
      const raw = clamp((f - tStart + 0.5) / (tEnd - tStart), 0, 1);
      const alpha = raw * raw * (3 - 2 * raw);
      const mode: ShotTransitionInfo['mode'] = isWhip
        ? 'whip'
        : isGlide
        ? 'glide'
        : 'dissolve';
      return {
        prevIndex: i,
        nextIndex: i + 1,
        alpha,
        mode,
        whipDir: mode === 'whip' ? (i % 2 === 0 ? 1 : -1) : 0,
      };
    }
  }
  return null;
}

export function compileShotPlanFrameState(plan: ShotPlan, f: number, timing?: TimingSummary | null): FrameState {
  if (plan.usesMountainManDemo && plan.shots.length === 12) {
    return mountainManFrameState(f, timing);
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
              outfit: resolveConsistentCharacterOutfit(ch),
              outfitKey: ch.outfitKey,
              modelImageUrl: ch.modelImageUrl,
              rigMode: '2d',
              characterRenderMode: resolveCharacterRenderMode(
                undefined,
                ch.characterRenderMode,
                plan.characterRenderMode
              ),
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

  const { index } = findActiveShotForFrame(shots, f);
  return compileShotPlanFrameForShotIndex(plan, index, f, timing);
}

export function compileShotPlanFrameForShotIndex(
  plan: ShotPlan,
  shotIndex: number,
  f: number,
  timing?: TimingSummary | null
): FrameState {
  if (plan.usesMountainManDemo && plan.shots.length === 12) {
    return mountainManFrameState(f, timing);
  }
  const shots = plan.shots;
  if (!shots.length) {
    return compileShotPlanFrameState(plan, f, timing);
  }
  const clampedIdx = clamp(shotIndex, 0, shots.length - 1);
  const shot: ShotSpec = shots[clampedIdx];
  const a = shot.startFrame;
  const b = Math.max(a + 1, shot.endFrame);
  const progressInShot = lin(a, b, f);
  const biome = shot.environment || plan.biome || 'town_square';
  const terrP = shot.terrainProgress ?? 0;
  const fps = plan.fps || 30;

  const L = LIGHT_PRESETS[shot.lighting] || LIGHT_PRESETS.day;
  const charMap = new Map<string, CharacterDef>();
  const resolvedOutfitByCharId = new Map<string, CharacterOutfit>();
  for (const c of plan.characters) {
    charMap.set(c.id, c);
    resolvedOutfitByCharId.set(c.id, resolveConsistentCharacterOutfit(c));
  }

  const kicks: { f: number; a?: number }[] = [];
  const fx: FrameFx[] = [];
  const actors: FrameActor[] = [];
  const LOW_SPECIES = new Set(['pig', 'frog', 'duck', 'cat', 'rabbit']);

  const shotObstacles = [
    ...getBiomeStaticObstacles(biome),
    ...extractSceneObjectObstacles(shot.sceneObjects || []),
  ];

  // Pass 1: resolve ground travel trajectories and planted foot phases for every placed actor
  const resolvedPlacements = shot.actors.map((act, idx) => {
    const resolvedId = resolveActorCharacterId(act.characterId, plan.characters, idx);
    const ch = charMap.get(resolvedId) || plan.characters[idx % Math.max(1, plan.characters.length)];
    const travel = computeActorTravel(act, a, b, f, fps, biome, idx, shotObstacles);
    const inter = resolveActorInteractionState(
      act,
      shot.sceneObjects || [],
      progressInShot,
      travel.x,
      travel.z,
      travel.dirX,
      travel.dirZ
    );
    return {
      act,
      resolvedId,
      ch,
      x: inter.interactionKind === 'sit_on' ? inter.targetX ?? travel.x : travel.x,
      z: inter.interactionKind === 'sit_on' ? (inter.targetZ !== undefined ? inter.targetZ + 0.18 : travel.z) : travel.z,
      travel,
      inter,
      idx,
    };
  });

  // Track dynamic functional object states driven by actor interactions in this frame
  const doorOpenById = new Map<string, number>();
  const cartTransformById = new Map<string, { x: number; z: number; rotY: number }>();
  const carriedObjectByActor = new Map<string, string>();
  for (const item of resolvedPlacements) {
    const { inter, resolvedId } = item;
    if (inter.doorOpenProgress !== undefined && inter.objectId) {
      doorOpenById.set(inter.objectId, inter.doorOpenProgress);
    }
    if (inter.cartPos && inter.objectId) {
      cartTransformById.set(inter.objectId, inter.cartPos);
    }
    if (inter.hasCarriedObject && inter.objectId) {
      carriedObjectByActor.set(resolvedId, inter.objectId);
    }
  }

  // Pass current tracked actor target position & displacement so camera tracking honors followActorId without hijacking multi-actor authored shots
  const isTrackingMove = shot.cameraMovement === 'tracking' || shot.cameraMovement === 'track_side';
  const isAerialShot =
    shot.cameraMovement === 'aerial_reveal' ||
    shot.shotType === 'high_angle';
  const explicitFollowTarget = shot.followActorId
    ? resolvedPlacements.find((p) => p.resolvedId === shot.followActorId || p.act.characterId === shot.followActorId)
    : isTrackingMove && resolvedPlacements.length === 1
    ? resolvedPlacements.find((p) => p.travel.isMoving && p.travel.totalDist >= 0.4)
    : undefined;
  const authoredLookSpan = Math.hypot(
    shot.camEndLook[0] - shot.camStartLook[0],
    shot.camEndLook[2] - shot.camStartLook[2]
  );
  const movingPrimaryTarget =
    !explicitFollowTarget &&
    !isAerialShot &&
    shot.cameraMovement !== 'static' &&
    authoredLookSpan >= 0.35
      ? (() => {
          const focal =
            (shot.speakerId
              ? resolvedPlacements.find((p) => p.resolvedId === shot.speakerId || p.act.characterId === shot.speakerId)
              : undefined) || resolvedPlacements[0];
          return focal && focal.travel.isMoving && focal.travel.totalDist >= 0.4 ? focal : undefined;
        })()
      : undefined;
  const followTarget = explicitFollowTarget || movingPrimaryTarget;
  const followTargetXZ: [number, number] | undefined = followTarget ? [followTarget.x, followTarget.z] : undefined;
  const followDeltaXZ: [number, number] | undefined =
    explicitFollowTarget && explicitFollowTarget.travel.totalDist >= 0.4
      ? [
          explicitFollowTarget.x - explicitFollowTarget.travel.startX,
          explicitFollowTarget.z - explicitFollowTarget.travel.startZ,
        ]
      : undefined;
  const singleWalker =
    !followTarget &&
    shot.cameraMovement !== 'static' &&
    authoredLookSpan < 0.35 &&
    resolvedPlacements.length === 1 &&
    resolvedPlacements[0].travel.isMoving
      ? resolvedPlacements[0]
      : undefined;
  const followOffset: [number, number, number] | undefined = singleWalker
    ? [
        (singleWalker.x - singleWalker.travel.startX) * 0.25,
        0,
        (singleWalker.z - singleWalker.travel.startZ) * 0.25,
      ]
    : undefined;

  const energy = shot.energy || classifyShotEnergy(shot);
  const wordCues = extractShotWordCueEvents(shot, timing, fps);
  const wordCueFrames = wordCues.map((wc) => wc.cueFrame);
  const cam = computeShotCameraPose({
    shot,
    frame: f,
    fps,
    biome,
    followOffset,
    followTargetXZ,
    followDeltaXZ,
    energy,
    wordCueFrames,
  });

  // Track shooting timing & target hit states so impact & muzzle FX match the action cleanly
  const crackCue = (shot.sfxCues || []).find(
    (c) => c.kind === 'crack_sharp' || c.kind === 'rock_hit' || c.kind === 'crash_big'
  );
  const shootBaseF = shot.flashAtStart
    ? a
    : crackCue
    ? Math.max(a, Math.round(a + crackCue.offsetSec * fps))
    : a;
  const impactF = shootBaseF + 2;
  const hitByShooter = new Map<number, { hitFrame: number; knockDirX: number; knockDirZ: number }>();
  let hasShootingActor = false;

  for (const item of resolvedPlacements) {
    const { act, x, z, idx } = item;
    if (act.action === 'shoot') {
      hasShootingActor = true;
      const targetItem = act.targetCharacterId
        ? resolvedPlacements.find((p) => p.resolvedId === act.targetCharacterId || p.act.characterId === act.targetCharacterId)
        : resolvedPlacements.find((p) => p.idx !== idx);
      if (targetItem) {
        const dx = targetItem.x - x;
        const dz = targetItem.z - z;
        const dl = Math.hypot(dx, dz) || 1;
        hitByShooter.set(targetItem.idx, {
          hitFrame: impactF,
          knockDirX: dx / dl,
          knockDirZ: dz / dl,
        });
      }
    }
  }

  // Resolve explicit character-only dialogue timelines before building acting beats so listeners can react
  const seenSpeakerIds = new Set<string>();
  const dialogueStates = resolvedPlacements.map((item) =>
    resolveActorDialogueState({
      planDialogue: plan.dialogue,
      shot,
      resolvedCharId: item.resolvedId,
      rawCharId: item.act.characterId,
      frame: f,
      fps,
      seenSpeakerIds,
    })
  );
  const activeSpeakerIdx = dialogueStates.findIndex((ds) => ds.isActiveSpeaker);
  const activeSpeakerPlacement = activeSpeakerIdx >= 0 ? resolvedPlacements[activeSpeakerIdx] : undefined;

  // Pass 2: assemble FrameActor states with locomotion, gaze, reactions, props, and dialogue lip-sync
  for (let idx = 0; idx < resolvedPlacements.length; idx++) {
    const item = resolvedPlacements[idx];
    const { act, ch, travel } = item;
    const outfit: CharacterOutfit = ch
      ? resolvedOutfitByCharId.get(ch.id) || resolveConsistentCharacterOutfit(ch)
      : { jacket: '#3d6ea8', pants: '#2d3546', hat: 'hair', hair: '#2f241f' };
    const seed = ch?.seed ?? idx * 7 + 3;
    const scale = act.scale ?? 1;
    const dlgState = dialogueStates[idx];

    const hitInfo = hitByShooter.get(idx);
    let x = item.x;
    let z = item.z;
    let effectiveMode = travel.effectiveMode;
    let effectiveExpr = act.expression || 'neutral';
    let reactionEventFrame: number | undefined;
    let preHitPhase: number | undefined;

    if (hitInfo && act.mode === 'fall') {
      if (f < hitInfo.hitFrame) {
        effectiveMode = 'stroll';
        effectiveExpr = 'soft';
        preHitPhase = q((f - a) * 0.045 + idx * 0.25, 1 / 24);
      } else {
        reactionEventFrame = hitInfo.hitFrame;
        const recoil = clamp((f - hitInfo.hitFrame) / 4, 0, 1) * 0.14;
        [x, z] = sanitizeActorPosition(item.x + hitInfo.knockDirX * recoil, item.z + hitInfo.knockDirZ * recoil, biome);
      }
    } else if (hitInfo) {
      reactionEventFrame = hitInfo.hitFrame;
    }

    let dirX = travel.dirX;
    let dirZ = travel.dirZ;
    let viewKind: 'front' | 'side' = act.view || 'front';
    let aimSlope = 0;
    let targetItemForAim: (typeof resolvedPlacements)[number] | undefined;

    const explicitTargetId = act.targetCharacterId || act.lookAtTargetId;
    if (act.moveToX === undefined && act.moveToZ === undefined && (explicitTargetId || act.action === 'shoot' || act.action === 'aim')) {
      targetItemForAim = explicitTargetId
        ? resolvedPlacements.find((p) => p.resolvedId === explicitTargetId || p.act.characterId === explicitTargetId)
        : resolvedPlacements.find((p) => p.idx !== idx);
      if (targetItemForAim) {
        const dx = targetItemForAim.x - x;
        const dz = targetItemForAim.z - z;
        const dl = Math.hypot(dx, dz);
        if (dl > 0.05) {
          dirX = dx / dl;
          dirZ = dz / dl;
          if (act.action === 'shoot' || act.action === 'aim') {
            viewKind = 'side';
          }
          if (act.action === 'shoot' || act.action === 'aim') {
            const shooterGround = groundAt(x, z, terrP, biome);
            const targetGround = groundAt(targetItemForAim.x, targetItemForAim.z, terrP, biome);
            const ts = targetItemForAim.act.scale ?? 1;
            const targetSpecies = targetItemForAim.ch?.outfit?.species || 'human';
            const targetHitH = LOW_SPECIES.has(targetSpecies) ? 0.56 * ts : 1.0 * ts;
            const shoulderY = shooterGround + 0.80 * scale;
            aimSlope = clamp((shoulderY - (targetGround + targetHitH)) / Math.max(0.8, dl), -0.45, 0.55);
          }
        }
      }
    } else if (act.action === 'shoot' || act.action === 'aim') {
      viewKind = 'side';
    }

    const mir = viewKind === 'side' ? mirrorOf(cam, [dirX, dirZ]) : 1;
    const light = viewKind === 'front' ? -2.2 : lightAng(cam, L, mir);

    const lookTargetPlacement = act.lookAtTargetId
      ? resolvedPlacements.find((p) => p.resolvedId === act.lookAtTargetId || p.act.characterId === act.lookAtTargetId)
      : act.targetCharacterId
      ? resolvedPlacements.find((p) => p.resolvedId === act.targetCharacterId || p.act.characterId === act.targetCharacterId)
      : undefined;
    const targetRelativeX =
      lookTargetPlacement && lookTargetPlacement.idx !== idx ? lookTargetPlacement.x - x : null;
    const speakerRelativeX =
      activeSpeakerPlacement && activeSpeakerPlacement.idx !== idx ? activeSpeakerPlacement.x - x : null;

    const mods = computeActionReactionMods({
      act,
      effectiveMode,
      effectiveExpr,
      frame: f,
      startFrame: a,
      endFrame: b,
      seed,
      viewKind,
      speechPulse: dlgState.pulse,
      speakerRelativeX,
      targetRelativeX,
      reactionEventFrame,
      energy,
      wordCues,
    });

    const { inter } = item;
    if (inter.overrideMode) {
      effectiveMode = inter.overrideMode;
    }

    const opts: Record<string, unknown> = {
      expr: mods.expr,
      blink: mods.blink,
      seed,
      light,
      tilt: mods.tilt,
      headTilt: mods.headTilt,
    };

    if (mods.bob !== 0) opts.bob = mods.bob;
    if (mods.look !== 0) opts.look = mods.look;
    if (mods.wave !== undefined) opts.wave = mods.wave;
    if (mods.facing !== undefined) opts.facing = mods.facing;
    if (act.action) opts.action = act.action;
    if (aimSlope !== 0) opts.aimSlope = Number(aimSlope.toFixed(3));
    if (inter.interactionKind) {
      opts.interactionKind = inter.interactionKind;
      opts.interactionProgress = inter.interactionProgress;
    }
    if (inter.hasCarriedObject) opts.hasCarriedObject = true;
    if (inter.seatHeight !== undefined) opts.seatHeight = inter.seatHeight;

    if (effectiveMode === 'run' || effectiveMode === 'walk' || effectiveMode === 'march' || effectiveMode === 'stroll') {
      opts.mode = effectiveMode === 'run' ? 'run' : viewKind === 'side' ? 'walk' : effectiveMode;
      opts.phase = preHitPhase !== undefined ? preHitPhase : travel.phase;
      if (travel.gait) opts.stride = travel.gait.stride;
    } else if (effectiveMode === 'hammer') {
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
    } else if (effectiveMode === 'sit' || effectiveMode === 'fall' || effectiveMode === 'push') {
      opts.mode = effectiveMode;
      if (effectiveMode === 'push') {
        opts.pose = 0.7 + 0.3 * Math.sin((f - a) * 0.2);
        if (travel.phase !== undefined) opts.phase = travel.phase;
      }
    } else {
      opts.mode = 'stand';
    }

    if (mods.armL) opts.armL = mods.armL;
    if (mods.armR) opts.armR = mods.armR;
    if (act.prop === 'pot') opts.pot = true;
    else if (act.prop === 'hammer') opts.hammer = 'shoulder';
    else if (act.prop === 'rifle' || act.prop === 'musket' || act.prop === 'shotgun' || act.prop === 'pistol') {
      opts.rifle = true;
      opts.prop = act.prop;
    } else if (act.prop) {
      opts.prop = act.prop;
    }
    if (inter.hasCarriedObject) {
      opts.hasCarriedObject = true;
    }

    const isGunProp = Boolean(opts.rifle);
    if ((act.action === 'shoot' || (shot.flashAtStart && isGunProp)) && f >= shootBaseF && f < shootBaseF + 5) {
      opts.flash = true;
    }

    // Gun muzzle flash, projectile-to-target hit, barrel gunsmoke, and impact camera shakes
    if (act.action === 'shoot' || (shot.flashAtStart && isGunProp)) {
      const shooterGround = groundAt(x, z, terrP, biome);
      const muzzleReach = 0.62 * scale;
      const muzzlePos: [number, number, number] = [
        x + dirX * muzzleReach,
        shooterGround + (0.80 - aimSlope * muzzleReach) * scale,
        z + dirZ * muzzleReach,
      ];
      kicks.push({ f: shootBaseF, a: 0.024 }, { f: impactF, a: 0.036 });

      if (targetItemForAim) {
        const tGround = groundAt(targetItemForAim.x, targetItemForAim.z, terrP, biome);
        const ts = targetItemForAim.act.scale ?? 1;
        const targetSpecies = targetItemForAim.ch?.outfit?.species || 'human';
        const targetHitH = LOW_SPECIES.has(targetSpecies) ? 0.56 * ts : 1.0 * ts;
        const targetHitPos: [number, number, number] = [targetItemForAim.x, tGround + targetHitH, targetItemForAim.z];

        if (f >= shootBaseF && f <= impactF) {
          const tr = clamp((f - shootBaseF) / Math.max(1, impactF - shootBaseF), 0, 1);
          const shotPos = lerp3(muzzlePos, targetHitPos, tr);
          fx.push({
            id: `shot_tracer_${idx}`,
            kind: 'burst',
            pos: pullTo(cam.pos, shotPos, 0.72),
            size: 0.62,
            col: '#fde047',
            t: 0.45,
          });
        }
        if (f >= impactF && f < impactF + 10) {
          fx.push({
            id: `hit_burst_${idx}`,
            kind: 'burst',
            pos: pullTo(cam.pos, targetHitPos, 0.78),
            size: 1.05,
            col: '#f97316',
            t: q((f - impactF) / 10, 0.1),
          });
          fx.push({
            id: `hit_puff_${idx}`,
            kind: 'puff',
            pos: pullTo(cam.pos, [targetHitPos[0], targetHitPos[1] - 0.04, targetHitPos[2]], 0.65),
            size: 1.15,
            t: q((f - impactF) / 12, 0.1),
          });
        }
      }

      if (f >= shootBaseF + 1 && f < shootBaseF + 24) {
        const st = clamp((f - (shootBaseF + 1)) / 23, 0, 1);
        fx.push({
          id: `muzzle_smoke_${idx}`,
          kind: 'puff',
          pos: pullTo(
            cam.pos,
            [muzzlePos[0] + dirX * st * 0.45, muzzlePos[1] + st * 0.36, muzzlePos[2] + dirZ * st * 0.45],
            0.65
          ),
          size: 0.72 + st * 0.55,
          alpha: 0.9 * (1 - st),
          t: q(st, 0.08),
        });
      }
    }

    if (act.swirl) opts.swirl = q(((f - a) / 14) % 1, 0.08);
    if (act.faceTint) opts.faceTint = act.faceTint;
    if (act.steamEars || ((shot.fxHints || []).includes('steam_ears') && (idx === 0 || act.expression === 'stern'))) {
      opts.steamEars = true;
    }
    if (act.sweatDrop) opts.sweatDrop = true;

    const ayActor = groundAt(x, z, terrP, biome);
    if (
      mods.expr === 'dazed' ||
      opts.swirl !== undefined ||
      (effectiveMode === 'fall' && reactionEventFrame !== undefined && f >= reactionEventFrame + 6)
    ) {
      fx.push({
        id: `stars_${idx}`,
        kind: 'stars',
        pos: pullTo(cam.pos, [x, ayActor + 1.85 * scale, z], 0.4),
        size: 0.72 * scale,
        t: q(((f - a) % 24) / 24, 0.08),
      });
    }
    if ((act.expression === 'whistle' || (act.action === 'celebrate' && !hasShootingActor)) && f >= a + 4) {
      const nt = ((f - a) % 28) / 28;
      fx.push({
        id: `note_${idx}`,
        kind: 'note',
        pos: pullTo(cam.pos, [x + 0.32 * scale, ayActor + (1.68 + nt * 0.45) * scale, z], 0.45),
        size: 0.42 * scale,
        seed: idx + Math.floor((f - a) / 28),
        alpha: 1 - Math.max(0, (nt - 0.65) / 0.35),
      });
    }
    if (effectiveMode === 'push') {
      fx.push({
        id: `creak_act_${idx}`,
        kind: 'creak',
        pos: pullTo(cam.pos, [x + dirX * 0.45 * scale, ayActor + 1.15 * scale, z + dirZ * 0.45 * scale], 0.45),
        size: 0.58 * scale,
        t: q(((f - a) % 16) / 16, 0.1),
      });
    }

    // Strict dialogue-only lip-sync: narrator voiceover NEVER animates character mouths.
    if (
      dlgState.lip.speaking &&
      act.lipSync !== false &&
      effectiveMode !== 'hammer' &&
      effectiveMode !== 'fall' &&
      mods.expr !== 'strain'
    ) {
      opts.talkMouth = dlgState.lip.mouth;
    }

    const lookWorldTarget = lookTargetPlacement && lookTargetPlacement.idx !== idx
      ? [
          lookTargetPlacement.x,
          groundAt(lookTargetPlacement.x, lookTargetPlacement.z, terrP, biome) + 1.35 * (lookTargetPlacement.act.scale ?? 1),
          lookTargetPlacement.z,
        ] as [number, number, number]
      : activeSpeakerPlacement && activeSpeakerPlacement.idx !== idx
      ? [
          activeSpeakerPlacement.x,
          groundAt(activeSpeakerPlacement.x, activeSpeakerPlacement.z, terrP, biome) + 1.35 * (activeSpeakerPlacement.act.scale ?? 1),
          activeSpeakerPlacement.z,
        ] as [number, number, number]
      : null;

    actors.push({
      id: ch?.id ? `${ch.id}_${idx}` : `actor_${idx}`,
      kind: viewKind,
      wide: act.wide ?? (effectiveMode === 'hammer' || act.prop === 'hammer' || act.action === 'shoot' || Boolean(opts.flash)),
      pull: act.pull ?? 0.0,
      scale,
      outfit,
      outfitKey: ch?.outfitKey || outfit.presetId || 'custom',
      modelImageUrl: ch?.modelImageUrl,
      rigMode: '2d',
      characterRenderMode: resolveCharacterRenderMode(
        act.characterRenderMode,
        ch?.characterRenderMode,
        plan.characterRenderMode
      ),
      pos: [x, z],
      dir: [dirX, dirZ],
      carriedObjectId: inter.hasCarriedObject ? inter.objectId : undefined,
      lookTargetWorld: lookWorldTarget,
      opts,
    });
  }

  // Compile CrowdFormationSpec groups: small formations (<= 12) remain individual FrameActors,
  // while large formations / armies / sidewalk crowds compile cleanly into GPU-instanced 2D sprite atlases (no 24-unit cap!)
  const instancedCrowds: CompiledInstancedCrowdGroup[] = [];
  const CROWD_SKINS = ['#e2ad84', '#d99e74', '#ecc09c', '#c98a5f'];
  const CROWD_HAIRS = ['#3b2a1e', '#5a3e28', '#251a14', '#7a5434'];
  for (let cIdx = 0; cIdx < (shot.crowds || []).length; cIdx++) {
    const cr: CrowdFormationSpec = shot.crowds![cIdx];
    const requestedCount = Math.max(1, cr.count || 5);
    const useInstanced =
      requestedCount > 12 ||
      cr.formation === 'march_column' ||
      cr.formation === 'line_sidewalk' ||
      cr.scaleCategory === 'army' ||
      cr.scaleCategory === 'massive_gathering';

    if (useInstanced) {
      instancedCrowds.push(
        compileInstancedCrowdGroup(cr, cIdx, f, a, fps, biome, terrP)
      );
      continue;
    }

    const count = Math.min(12, requestedCount);
    const rows = Math.max(1, Math.min(4, cr.rows || 2));
    const cols = Math.ceil(count / rows);
    const sx = cr.spacingX || 1.35;
    const sz = cr.spacingZ || 1.5;
    const cDirX = cr.dirX ?? 1;
    const cDirZ = cr.dirZ ?? 0;
    const isCivilianCrowd =
      cr.role === 'civilian' ||
      cr.role === 'worker' ||
      cr.role === 'noble' ||
      cr.faction === 'neutral' ||
      !cr.faction;
    const MILITARY_HATS = new Set<string>(['shako', 'shako_tall', 'cap', 'kepi', 'pickelhaube', 'helmet']);
    const CIV_COATS = ['#4e5d52', '#7a5c3e', '#5b4b3a', '#3b526b', '#6d4c41', '#4a5568'];
    const CIV_PANTS = ['#2c2520', '#2b2d38', '#3e3229', '#1f2937'];
    const CIV_HATS: CharacterOutfit['hat'][] = ['fedora', 'straw_hat', 'tophat', 'flat_cap', 'hair', 'none'];
    const sanitizedOverride: Partial<CharacterOutfit> = isCivilianCrowd && cr.outfit
      ? {
          ...cr.outfit,
          hat: cr.outfit.hat && MILITARY_HATS.has(cr.outfit.hat) ? 'fedora' : cr.outfit.hat,
          belt: undefined,
          cap: undefined,
          rifle: false,
        }
      : cr.outfit || {};
    const baseOutfit: CharacterOutfit = isCivilianCrowd
      ? {
          jacket: '#4e5d52',
          pants: '#2c2520',
          hat: 'fedora',
          coat: true,
          rifle: false,
          ...sanitizedOverride,
        }
      : cr.faction === 'british'
      ? { jacket: '#b91c1c', pants: '#e2e8f0', hat: 'shako_tall', belt: '#f8fafc', rifle: true, ...(cr.outfit || {}) }
      : cr.faction === 'german'
      ? { jacket: '#1e3a5f', pants: '#334155', hat: 'shako', belt: '#d4af37', rifle: true, ...(cr.outfit || {}) }
      : { jacket: '#23477d', pants: '#3b4a64', hat: 'cap', cap: '#1e3a6e', belt: '#d6c3a5', rifle: true, ...(cr.outfit || {}) };
    const cView: 'front' | 'side' = cr.view || 'side';
    const cMode = cr.mode || 'stand';
    const cMir = cView === 'side' ? mirrorOf(cam, [cDirX, cDirZ]) : 1;
    const cLight = cView === 'front' ? -2.2 : lightAng(cam, L, cMir);

    for (let u = 0; u < count; u++) {
      const row = Math.floor(u / cols);
      const col = u % cols;
      const jitterX = (((u * 37 + cIdx * 13) % 9) - 4) * 0.06;
      const jitterZ = (((u * 53 + cIdx * 7) % 9) - 4) * 0.06;
      const rawCx = cr.originX + (col - (cols - 1) / 2) * sx + (row % 2 === 1 ? sx * 0.35 : 0) + jitterX;
      const rawCz = cr.originZ + (row - (rows - 1) / 2) * sz + jitterZ;
      const [px, pz] = sanitizeActorPosition(rawCx, rawCz, biome);
      const cSeed = 31 + cIdx * 40 + u * 7;
      const cId = idle(f, cSeed);
      const soldierScale = 0.91 + ((u * 19 + cIdx * 11) % 13) * 0.01;
      const memberOutfit: CharacterOutfit = isCivilianCrowd
        ? {
            ...baseOutfit,
            jacket: sanitizedOverride.jacket || CIV_COATS[(u + cIdx) % CIV_COATS.length],
            pants: sanitizedOverride.pants || CIV_PANTS[(u + cIdx) % CIV_PANTS.length],
            hat: sanitizedOverride.hat || CIV_HATS[(u + cIdx) % CIV_HATS.length],
            hair: CROWD_HAIRS[(u + cIdx) % CROWD_HAIRS.length],
            skin: CROWD_SKINS[(u + cIdx) % CROWD_SKINS.length],
            moustache: u % 3 === 0 ? CROWD_HAIRS[(u + 1) % CROWD_HAIRS.length] : undefined,
            rifle: false,
          }
        : {
            ...baseOutfit,
            skin: CROWD_SKINS[(u + cIdx) % CROWD_SKINS.length],
            moustache: u % 3 === 0 ? CROWD_HAIRS[(u + 1) % CROWD_HAIRS.length] : undefined,
          };
      const memberProp = isCivilianCrowd
        ? cr.prop && !['rifle', 'musket', 'shako'].includes(String(cr.prop))
          ? cr.prop
          : undefined
        : cr.prop || 'rifle';
      const soldierOpts: Record<string, unknown> = {
        expr: cr.expression || (isCivilianCrowd ? 'neutral' : 'stern'),
        blink: blinkAt(f, cSeed),
        seed: cSeed,
        light: cLight,
        tilt: q(cId.tilt * 0.5, 0.5),
        headTilt: q(cId.head * 0.5, 1),
        mode: cMode === 'march' || cMode === 'walk' ? (cView === 'side' ? 'walk' : cMode) : 'stand',
        phase: cMode === 'march' || cMode === 'walk' ? walkPhase((f - a) * 0.045 + u * 0.19) : 0,
        rifle: isCivilianCrowd ? false : baseOutfit.rifle !== false,
        ...(memberProp ? { prop: memberProp } : {}),
      };

      actors.push({
        id: `${cr.id || `crowd_${cIdx}`}_${u}`,
        kind: cView,
        pull: 0.0,
        scale: soldierScale,
        outfit: memberOutfit,
        outfitKey: isCivilianCrowd ? 'civilian' : cr.faction || 'soldier',
        rigMode: '2d',
        pos: [px, pz],
        dir: [cDirX, cDirZ],
        opts: soldierOpts,
      });
    }
  }

  // Trigger shot-level FX hints & SFX impact kicks
  for (const cue of shot.sfxCues || []) {
    const cf = Math.round(a + cue.offsetSec * fps);
    if (
      cue.kind === 'rock_hit' ||
      cue.kind === 'crash_big' ||
      cue.kind === 'hammer_hit' ||
      (cue.kind === 'crack_sharp' && !hasShootingActor) ||
      cue.kind === 'splash_big'
    ) {
      const amp =
        cue.kind === 'crash_big'
          ? 0.032
          : cue.kind === 'crack_sharp'
          ? 0.026
          : cue.kind === 'splash_big'
          ? 0.018
          : 0.02;
      kicks.push({ f: cf, a: amp });
      const anchor = actors[0]?.pos ?? [shot.camEndLook[0], shot.camEndLook[2]];
      if (cue.kind === 'splash_big' && f >= cf && f < cf + 26) {
        const st = clamp((f - cf) / 26, 0, 1);
        fx.push({
          id: `splash_${cf}`,
          kind: 'splash',
          pos: [anchor[0], 0.08, anchor[1]],
          size: 3.4,
          t: q(st, 0.05),
        });
        fx.push({
          id: `ring_${cf}`,
          kind: 'ring',
          pos: [anchor[0], 0.06, anchor[1]],
          size: 5.2,
          t: q(st, 0.05),
          flat: true,
        });
      } else if (f >= cf && f < cf + 12 && cue.kind !== 'crack_sharp' && cue.kind !== 'splash_big') {
        const ay = groundAt(anchor[0], anchor[1], terrP, biome);
        fxHit(fx, cam.pos, `cue_${cf}`, f, cf, [anchor[0], ay + 1.0, anchor[1]], 1.1, cf);
      }
    } else if ((cue.kind === 'tap' || cue.kind === 'clink') && f >= cf && f < cf + 10) {
      const anchor = actors[0]?.pos ?? [shot.camEndLook[0], shot.camEndLook[2]];
      const ay = groundAt(anchor[0], anchor[1], terrP, biome);
      fx.push({
        id: `creak_cue_${cf}`,
        kind: 'creak',
        pos: pullTo(cam.pos, [anchor[0], ay + 1.2, anchor[1]], 0.45),
        size: 0.65,
        t: q((f - cf) / 10, 0.1),
      });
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
  if (hints.includes('burst') && !hasShootingActor) {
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
  if (hints.includes('smoke') && !hasShootingActor) {
    fx.push({ id: 'smoke_scene', kind: 'smoke', pos: [center[0] - 5, cy + 3.5, center[1] - 6], size: 3.0, t: q((f * 0.014) % 1, 0.02), alpha: 0.75 });
  }
  if (hints.includes('glow')) {
    const glowZ = actors.length > 0 ? shot.camEndLook[2] - 2.6 : shot.camEndLook[2];
    const glowY = actors.length > 0 ? shot.camEndLook[1] + 1.8 : shot.camEndLook[1] + 1.0;
    fx.push({ id: 'glow_scene', kind: 'glow', pos: [shot.camEndLook[0], glowY, glowZ], size: actors.length > 0 ? 6.5 : 9, alpha: actors.length > 0 ? 0.3 : 0.8 });
  }
  if (hints.includes('explosion')) {
    const et = clamp((f - a) / Math.max(12, Math.min(36, b - a)), 0, 1);
    fx.push({
      id: 'explosion_scene',
      kind: 'explosion',
      pos: pullTo(cam.pos, [shot.camEndLook[0], cy + 1.6, shot.camEndLook[2]], 0.55),
      size: 5.8,
      t: q(et, 0.05),
    });
    if (f >= a && f < a + 10) {
      kicks.push({ f: a, a: 0.055 });
    }
  }
  if (hints.includes('heat')) {
    const ht = ((f - a) % 30) / 30;
    fx.push({
      id: 'heat_scene',
      kind: 'heat',
      pos: pullTo(cam.pos, [center[0], cy + 1.0, center[1]], 0.4),
      size: 2.8,
      t: q(ht, 0.05),
    });
  }
  const flickerAtFrame = (frameIdx: number, salt: number): number => {
    const raw = Math.sin(frameIdx * 1.43 + salt) * Math.cos(frameIdx * 2.71 + salt * 0.5);
    if (raw < -0.52) return 0.22; // momentary electrical brownout
    if (raw < -0.15) return 0.62;
    return 1.0;
  };

  if (shot.lighting === 'night' || shot.lighting === 'golden' || shot.lighting === 'memory') {
    for (let li = 0; li < (shot.sceneObjects || []).length; li++) {
      const lo = shot.sceneObjects![li];
      if (lo.kind === 'lantern') {
        const ly = (lo.y ?? groundAt(lo.x, lo.z, terrP, biome)) + 2.08 * (lo.scale ?? 1);
        fx.push({
          id: `lantern_glow_${li}`,
          kind: 'glow',
          pos: [lo.x, ly, lo.z],
          size: 2.8 * (lo.scale ?? 1),
          alpha: shot.lighting === 'night' ? 0.55 : 0.36,
        });
      } else if (lo.kind === 'streetlight') {
        const gain = lo.flicker ? flickerAtFrame(f, li * 17 + 3) : 1.0;
        const ly = (lo.y ?? groundAt(lo.x, lo.z, terrP, biome)) + 4.35 * (lo.scale ?? 1);
        fx.push({
          id: `streetlight_glow_${li}`,
          kind: 'glow',
          pos: [lo.x, ly, lo.z],
          size: 4.4 * (lo.scale ?? 1),
          alpha: (shot.lighting === 'night' ? 0.72 : 0.35) * gain,
        });
      }
    }
  }
  if (hints.includes('shards')) {
    fx.push({ id: 'shards_scene', kind: 'shards', pos: [center[0] - 0.5, cy + 0.05, center[1] + 0.8], size: 1.3, flat: true, rot: 0.5 });
  }

  const flash = shot.flashAtStart && !hasShootingActor && f < a + 4 ? [0.55, 0.32, 0.15, 0.05][f - a] : 0;

  // Eye-focused lens blur on ~1/3 of screen time (closeups, mids, inserts; wides stay crisp)
  const dofSchedule = resolveShotDofSchedule(plan);
  const scheduledDof = dofSchedule.get(clampedIdx);
  const focusActorIdx = activeSpeakerIdx >= 0 ? activeSpeakerIdx : 0;
  const focusPlacement = resolvedPlacements[focusActorIdx];
  let focusTarget: [number, number, number] = cam.look;
  if (focusPlacement) {
    const fGround = groundAt(focusPlacement.x, focusPlacement.z, terrP, biome);
    const fScale = focusPlacement.act.scale ?? 1;
    const fSpecies = focusPlacement.ch?.outfit?.species || 'human';
    const eyeHeight = LOW_SPECIES.has(fSpecies)
      ? 0.62 * fScale
      : focusPlacement.act.mode === 'sit'
      ? 0.96 * fScale
      : focusPlacement.act.mode === 'fall'
      ? 0.45 * fScale
      : 1.5 * fScale;
    focusTarget = [focusPlacement.x, fGround + eyeHeight, focusPlacement.z];
  }
  const hasClearFocusSubject = actors.some((a) => {
    if (a.visible === false || String(a.id || '').includes('crowd_')) return false;
    const gy = groundAt(a.pos[0], a.pos[1], terrP, biome);
    const h = getActorWorldHeight(
      a.outfit?.species as string | undefined,
      a.opts?.mode as string | undefined,
      a.outfit?.build as string | undefined,
      a.scale ?? 1
    );
    const box = projectActorScreenBox({
      id: a.id,
      x: a.pos[0],
      groundY: a.y ?? gy,
      z: a.pos[1],
      height: h,
      camPos: cam.pos as Vec3,
      camLook: cam.look as Vec3,
      fovDeg: cam.fov,
      aspect: 9 / 16,
      rollDeg: cam.roll || 0,
    });
    return box.inFrame && box.heightFraction >= 0.08;
  });
  const focus = hasClearFocusSubject ? (shot.dofFocus ?? dist(cam.pos, focusTarget)) : 100;
  const cInf = !hasClearFocusSubject
    ? 0
    : shot.dofStrength !== undefined
    ? shot.dofStrength
    : isSharpWideShot(shot, cam.pos)
    ? 0
    : scheduledDof?.enabled
    ? scheduledDof.strength
    : 0;

  const minLookY = groundAt(cam.look[0], cam.look[2], terrP, biome) + 0.35;
  if (cam.look[1] < minLookY) {
    cam.look = [cam.look[0], minLookY, cam.look[2]];
  }

  const [kx, ky] = kick(f, kicks, 7);
  if (kx || ky) {
    const d = dist(cam.pos, cam.look);
    const R = camRight(cam);
    const U = camUp(cam);
    cam.look = add3(cam.look, [R[0] * kx * d + U[0] * ky * d, R[1] * kx * d + U[1] * ky * d, R[2] * kx * d + U[2] * ky * d]);
    cam.pos = add3(cam.pos, [R[0] * kx * d * 0.25 + U[0] * ky * d * 0.25, R[1] * kx * d * 0.25 + U[1] * ky * d * 0.25, R[2] * kx * d * 0.25 + U[2] * ky * d * 0.25]);
    cam.roll = (cam.roll || 0) + kx * 28;
  }

  const shadowCenter: [number, number, number] = [center[0], cy, center[1]];

  const sceneObjects: SceneObjectPlacement[] = (shot.sceneObjects || []).map((obj, idx) => {
    const objId = obj.id || `${obj.kind}_${shot.index}_${idx}`;
    const isWaterObj = obj.kind === 'warship' || obj.kind === 'boat';
    const cartOv = cartTransformById.get(objId) || cartTransformById.get(obj.id || '');
    const nextX = cartOv ? cartOv.x : obj.x;
    const nextZ = cartOv ? cartOv.z : obj.z;
    const nextRotY = cartOv ? cartOv.rotY : obj.rotY;
    const y = obj.y ?? (isWaterObj ? 0.05 : groundAt(nextX, nextZ, terrP, biome));
    let carriedByActorId: string | undefined;
    for (const [actorId, oid] of carriedObjectByActor) {
      if (oid === objId || oid === obj.id) {
        carriedByActorId = actorId;
        break;
      }
    }
    const flickerGain = obj.kind === 'streetlight' && obj.flicker ? flickerAtFrame(f, idx * 17 + 3) : undefined;
    const openProgress = flickerGain ?? doorOpenById.get(objId) ?? doorOpenById.get(obj.id || '') ?? obj.openProgress;
    return {
      ...obj,
      id: objId,
      x: nextX,
      z: nextZ,
      rotY: nextRotY,
      y,
      openProgress,
      carriedByActorId,
    };
  });

  const adaptedLight: LightPreset =
    cam.pos[1] > 28 ? { ...L, fog: [L.fog[0], Math.max(L.fog[1], cam.pos[1] * 22)] } : L;

  return {
    shot: shot.id,
    biome,
    cam,
    light: adaptedLight,
    actors,
    instancedCrowds: instancedCrowds.length ? instancedCrowds : undefined,
    sceneObjects,
    skyTextureUrl: shot.skyTextureUrl,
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
