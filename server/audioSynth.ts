import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { buildTimings, detectSpeechSegments } from '../src/shared/timing';
import type { MixReport, Project, SfxCueKind, ShotPlan, TimingSummary } from '../src/shared/types';
import {
  SR,
  bp,
  createStereo,
  encodeWav24,
  hp,
  lp,
  mixAndMasterStems,
  panMono,
  peq,
  placeAt,
  type StereoBuffer,
} from './audioMath';
import { getFfmpegExecutable } from './desktopConfig';
import { ensureProjectDirs, findRawVoiceFile, projectPaths } from './storage';

const execFileAsync = promisify(execFile);

class Rng {
  private s: number;
  constructor(seed = 1) {
    this.s = (seed >>> 0) || 1;
  }
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }
  uniform(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  normal(): number {
    const u1 = Math.max(1e-7, this.next());
    const u2 = this.next();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
}

function makeNoise(n: number, seed: number): Float64Array {
  const r = new Rng(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = r.normal();
  return out;
}

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

// ---------- Instruments (ported from instruments.py) ----------
function instPluck(freq: number, dur = 0.65, seed = 1, damp = 0.996): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const P = Math.max(4, Math.round(SR / Math.max(40, freq)));
  const buf = lp(makeNoise(P, seed), Math.min(8000, freq * 6));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = buf[i % P];
    const b = buf[(i + 1) % P];
    const v = damp * 0.5 * (a + b);
    buf[i % P] = v;
    out[i] = v;
  }
  const rel = Math.max(1, Math.floor(0.05 * SR));
  for (let i = 0; i < rel && i < n; i++) {
    out[n - rel + i] *= 1 - i / rel;
  }
  return out;
}

function instPad(freq: number, dur: number, atk = 0.25, rel = 0.4): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const out = new Float64Array(n);
  const aS = Math.max(1, Math.floor(atk * SR));
  const rS = Math.max(1, Math.floor(rel * SR));
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const s =
      0.5 * Math.sin(2 * Math.PI * freq * t) +
      0.25 * Math.sin(2 * Math.PI * freq * 1.003 * t) +
      0.2 * Math.sin(2 * Math.PI * freq * 2 * t) +
      0.1 * Math.sin(2 * Math.PI * freq * 0.997 * t);
    let env = 1;
    if (i < aS) env = i / aS;
    else if (i >= n - rS) env = Math.max(0, (n - i) / rS);
    out[i] = s * env * 0.45;
  }
  return lp(out, Math.min(6000, freq * 4));
}

function instFife(freq: number, dur: number, seed = 1): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const breath = lp(bp(makeNoise(n, seed), 400, 3200), 2200);
  const out = new Float64Array(n);
  const atk = Math.max(1, Math.floor(0.03 * SR));
  const rel = Math.max(1, Math.floor(0.06 * SR));
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const vib = 1 + 0.006 * Math.sin(2 * Math.PI * 5.2 * t);
    const f = freq * vib;
    const tone = Math.sin(2 * Math.PI * f * t) + 0.16 * Math.sin(4 * Math.PI * f * t) + 0.06 * Math.sin(6 * Math.PI * f * t);
    let env = 1;
    if (i < atk) env = i / atk;
    else if (i >= n - rel) env = Math.max(0, (n - i) / rel);
    out[i] = (tone + 0.18 * breath[i]) * env * 0.55;
  }
  return out;
}

function instMusicBox(freq: number, dur = 0.7): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = (1 - Math.exp(-t / 0.002)) * Math.exp(-t / (dur * 0.42));
    out[i] = (Math.sin(2 * Math.PI * freq * t) + 0.28 * Math.sin(2 * Math.PI * freq * 2.002 * t) * Math.exp(-t / 0.12)) * env * 0.65;
  }
  return out;
}

function instDholak(pitch = 95, dur = 0.25, slap = false, seed = 1): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const nz = bp(makeNoise(n, seed), 900, 3500);
  const out = new Float64Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = slap ? pitch * 1.9 + 180 * Math.exp(-t / 0.015) : pitch * (1 + 0.9 * Math.exp(-t / 0.025));
    ph += (2 * Math.PI * f) / SR;
    const env = Math.exp(-t / (slap ? 0.065 : 0.12));
    out[i] = Math.sin(ph) * env * 0.75 + nz[i] * Math.exp(-t / 0.018) * (slap ? 0.45 : 0.12);
  }
  return out;
}

function instSnare(dur = 0.14, seed = 1): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const nz = bp(makeNoise(n, seed), 1200, 7500);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const body = Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t / 0.028) * 0.45;
    out[i] = (body + nz[i] * Math.exp(-t / 0.055) * 0.55) * 0.85;
  }
  return out;
}

// ---------- SFX Generators (ported from sfx_gen.py) ----------
function sfxRockHit(seed = 1): Float64Array {
  const dur = 0.34;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 700, 4200);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const thud = Math.sin(2 * Math.PI * (85 + 160 * Math.exp(-t / 0.012)) * t) * Math.exp(-t / 0.045) * 0.7;
    const ring =
      (Math.sin(2 * Math.PI * 1480 * t) + 0.6 * Math.sin(2 * Math.PI * 2340 * t) + 0.4 * Math.sin(2 * Math.PI * 3650 * t)) *
      Math.exp(-t / 0.075) *
      0.32;
    const grit = nz[i] * Math.exp(-t / 0.04) * 0.55;
    out[i] = Math.tanh((thud + ring + grit) * 1.4) * 0.85;
  }
  return out;
}

function sfxWhoosh(dur = 0.22, f0 = 320, f1 = 1500, seed = 2): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const base = makeNoise(n, seed);
  const lo = lp(base, f0 * 1.4);
  const hi = bp(base, Math.max(200, f0), Math.min(8000, f1 * 2));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const env = Math.sin(Math.PI * u) ** 1.3;
    out[i] = (lo[i] * (1 - u) + hi[i] * u) * env * 0.65;
  }
  return out;
}

function sfxStepSoft(seed = 3): Float64Array {
  const dur = 0.11;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 180, 1200);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(2 * Math.PI * 75 * t) * Math.exp(-t / 0.025) * 0.45 + nz[i] * Math.exp(-t / 0.03) * 0.5) * 0.7;
  }
  return out;
}

function sfxCrackSharp(seed = 4): Float64Array {
  const dur = 0.28;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 1200, 6800);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const pop = Math.sin(2 * Math.PI * 420 * t) * Math.exp(-t / 0.015) * 0.6;
    const crk = nz[i] * (Math.exp(-t / 0.012) + 0.5 * Math.exp(-Math.max(0, t - 0.04) / 0.03)) * 0.75;
    out[i] = Math.tanh((pop + crk) * 1.6) * 0.85;
  }
  return out;
}

function sfxCrashBig(seed = 5): Float64Array {
  const dur = 1.15;
  const n = Math.floor(dur * SR);
  const low = lp(makeNoise(n, seed), 240);
  const mid = bp(makeNoise(n, seed + 17), 300, 2600);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const boom = Math.sin(2 * Math.PI * (48 + 70 * Math.exp(-t / 0.08)) * t) * Math.exp(-t / 0.24) * 0.75;
    const rum = low[i] * Math.exp(-t / 0.42) * 0.85 + mid[i] * Math.exp(-t / 0.25) * 0.55;
    out[i] = Math.tanh((boom + rum) * 1.2) * 0.85;
  }
  return out;
}

function sfxCuckoo(): Float64Array {
  const dur = 0.48;
  const n = Math.floor(dur * SR);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    if (t < 0.14) {
      const e = Math.sin((Math.PI * t) / 0.14);
      v = Math.sin(2 * Math.PI * 988 * t) * e;
    } else if (t >= 0.2 && t < 0.44) {
      const u = t - 0.2;
      const e = Math.sin((Math.PI * u) / 0.24);
      v = Math.sin(2 * Math.PI * 784 * u) * e;
    }
    out[i] = v * 0.55;
  }
  return out;
}

function sfxClayBreak(seed = 6): Float64Array {
  const dur = 0.36;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 1400, 6200);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const sh =
      (Math.sin(2 * Math.PI * 2200 * t) + 0.7 * Math.sin(2 * Math.PI * 3400 * t) + 0.5 * Math.sin(2 * Math.PI * 4850 * t)) *
      Math.exp(-t / 0.04) *
      0.35;
    const sp = nz[i] * Math.exp(-t / 0.07) * 0.7;
    out[i] = Math.tanh((sh + sp) * 1.4) * 0.8;
  }
  return out;
}

function sfxSplashBig(seed = 7): Float64Array {
  const dur = 0.85;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 350, 4800);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const plop = Math.sin(2 * Math.PI * (90 + 200 * (1 - Math.exp(-t / 0.06))) * t) * Math.exp(-t / 0.12) * 0.45;
    const spray = nz[i] * (1 - Math.exp(-t / 0.015)) * Math.exp(-t / 0.28) * 0.65;
    out[i] = (plop + spray) * 0.8;
  }
  return out;
}

function sfxBirdChirps(dur = 1.6, seed = 8): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const out = new Float64Array(n);
  const r = new Rng(seed);
  const hits = Math.max(2, Math.floor(dur * 2.5));
  for (let k = 0; k < hits; k++) {
    const t0 = Math.floor(r.uniform(0.05, Math.max(0.1, dur - 0.18)) * SR);
    const f0 = r.uniform(2200, 3400);
    const len = Math.floor(0.09 * SR);
    for (let i = 0; i < len && t0 + i < n; i++) {
      const u = i / len;
      const f = f0 * (1 + 0.35 * Math.sin(u * Math.PI * 2));
      out[t0 + i] += Math.sin(2 * Math.PI * f * (i / SR)) * Math.sin(u * Math.PI) * 0.25;
    }
  }
  return out;
}

function sfxCrickets(dur = 2.0, seed = 9): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const out = new Float64Array(n);
  const pulse = 0.035;
  const gap = 0.025;
  const r = new Rng(seed);
  let t = 0.05;
  while (t < dur - 0.2) {
    const reps = 3;
    for (let k = 0; k < reps; k++) {
      const s0 = Math.floor((t + k * (pulse + gap)) * SR);
      const len = Math.floor(pulse * SR);
      for (let i = 0; i < len && s0 + i < n; i++) {
        out[s0 + i] += Math.sin(2 * Math.PI * 4320 * (i / SR)) * Math.sin((Math.PI * i) / len) * 0.18;
      }
    }
    t += r.uniform(0.35, 0.7);
  }
  return out;
}

function sfxBreeze(dur = 1.5, seed = 10): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const nz = bp(makeNoise(n, seed), 220, 1100);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const swell = Math.sin(Math.PI * u) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 0.8 * (i / SR)));
    out[i] = nz[i] * swell * 0.25;
  }
  return out;
}

function sfxTing(freq = 1568): Float64Array {
  const dur = 0.55;
  const n = Math.floor(dur * SR);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(2 * Math.PI * freq * t) + 0.35 * Math.sin(2 * Math.PI * freq * 2.01 * t)) * Math.exp(-t / 0.16) * 0.5;
  }
  return out;
}

function sfxTap(seed = 11): Float64Array {
  const n = Math.floor(0.08 * SR);
  const nz = bp(makeNoise(n, seed), 500, 2600);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(2 * Math.PI * 240 * t) * Math.exp(-t / 0.014) * 0.6 + nz[i] * Math.exp(-t / 0.015) * 0.4) * 0.7;
  }
  return out;
}

function sfxClink(seed = 12): Float64Array {
  const n = Math.floor(0.28 * SR);
  const out = new Float64Array(n);
  void seed;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(2 * Math.PI * 2850 * t) + 0.6 * Math.sin(2 * Math.PI * 4420 * t)) * Math.exp(-t / 0.08) * 0.5;
  }
  return out;
}

function sfxHurrah(seed = 13): Float64Array {
  const dur = 0.9;
  const n = Math.floor(dur * SR);
  const nz = bp(makeNoise(n, seed), 450, 2400);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const t = i / SR;
    const ch = Math.sin(2 * Math.PI * (220 + 80 * u) * t) + 0.7 * Math.sin(2 * Math.PI * (277 + 90 * u) * t);
    out[i] = (nz[i] * 0.35 + ch * 0.15) * Math.sin(Math.PI * u) * 0.55;
  }
  return out;
}

function sfxApplause(dur = 1.4, seed = 14): Float64Array {
  const n = Math.max(1, Math.floor(dur * SR));
  const nz = bp(makeNoise(n, seed), 800, 5200);
  const out = new Float64Array(n);
  const r = new Rng(seed + 3);
  for (let k = 0; k < Math.floor(dur * 24); k++) {
    const t0 = Math.floor(r.uniform(0.02, Math.max(0.05, dur - 0.05)) * SR);
    const len = Math.floor(0.03 * SR);
    for (let i = 0; i < len && t0 + i < n; i++) {
      out[t0 + i] += nz[t0 + i] * Math.exp((-i / SR) / 0.008) * 0.4;
    }
  }
  for (let i = 0; i < n; i++) {
    out[i] *= Math.sin((Math.PI * i) / n);
  }
  return out;
}

function makeSfxCue(kind: SfxCueKind, seed = 1): Float64Array {
  switch (kind) {
    case 'rock_hit':
    case 'hammer_hit':
      return sfxRockHit(seed);
    case 'whoosh':
      return sfxWhoosh(0.24, 340, 1600, seed);
    case 'step_soft':
      return sfxStepSoft(seed);
    case 'crash_big':
      return sfxCrashBig(seed);
    case 'crack_sharp':
      return sfxCrackSharp(seed);
    case 'cuckoo':
      return sfxCuckoo();
    case 'clay_break':
      return sfxClayBreak(seed);
    case 'splash_big':
      return sfxSplashBig(seed);
    case 'bird_chirps':
      return sfxBirdChirps(1.6, seed);
    case 'crickets':
      return sfxCrickets(2.0, seed);
    case 'breeze':
      return sfxBreeze(1.5, seed);
    case 'clink':
      return sfxClink(seed);
    case 'tap':
      return sfxTap(seed);
    case 'hurrah':
      return sfxHurrah(seed);
    case 'applause':
      return sfxApplause(1.3, seed);
    case 'ting':
      return sfxTing(1568);
    default:
      return sfxTap(seed);
  }
}

export function synthMusicStem(plan: ShotPlan, totalSamples: number): StereoBuffer {
  const buf = createStereo(totalSamples);
  const fps = plan.fps || 30;
  const dur = totalSamples / SR;
  const twistTime = (plan.twistFrame || Math.floor(plan.totalFrames * 0.56)) / fps;
  const mood = plan.musicMood || 'folk_march';

  // Root progression tuned by mood
  const scaleMap: Record<ShotPlan['musicMood'], number[]> = {
    folk_march: [62, 64, 67, 69, 71, 74], // D major pentatonic + warm 6th
    brass_parade: [60, 62, 64, 67, 69, 72],
    mystery_box: [57, 60, 64, 65, 69, 72], // A minor
    desert_drum: [58, 61, 64, 65, 70, 73], // Phrygian dominant feel
    workshop_tick: [60, 62, 63, 67, 70, 72], // C minor crisp clockwork
  };
  const scale = scaleMap[mood] || scaleMap.folk_march;

  const beatSec = mood === 'brass_parade' ? 0.5 : mood === 'workshop_tick' ? 0.45 : 0.56;
  let step = 0;
  for (let t = 0.05; t < dur - 0.15; t += beatSec) {
    const sample = Math.floor(t * SR);
    const inMemory = t >= twistTime - 0.2 && t <= twistTime + 6.5;

    // Pad every 4 beats
    if (step % 4 === 0) {
      const root = scale[(step / 4) % scale.length] - 12;
      const pad = instPad(midiToHz(root), beatSec * 4.2, 0.3, 0.5);
      placeAt(buf, panMono(pad, 0), sample, inMemory ? 0.35 : 0.25);
    }

    if (inMemory) {
      // Sparse emotional musicbox / fife over twist
      if (step % 2 === 0) {
        const note = scale[(step + 2) % scale.length] + 12;
        const mb = instMusicBox(midiToHz(note), 0.75);
        placeAt(buf, panMono(mb, step % 4 === 0 ? -0.25 : 0.25), sample, 0.48);
      }
    } else {
      // Rhythm + melody pluck/fife
      const note = scale[(step * 3 + (step % 5)) % scale.length];
      const plk = instPluck(midiToHz(note), 0.55, step + 1, 0.996);
      placeAt(buf, panMono(plk, -0.2), sample, 0.55);

      if (mood === 'folk_march' || mood === 'desert_drum') {
        const drum = instDholak(step % 2 === 0 ? 92 : 120, 0.22, step % 2 === 1, step + 7);
        placeAt(buf, panMono(drum, 0.1), sample, step % 2 === 0 ? 0.45 : 0.3);
      } else if (mood === 'brass_parade' || mood === 'workshop_tick') {
        if (step % 2 === 1) {
          const sn = instSnare(0.12, step + 11);
          placeAt(buf, panMono(sn, 0.15), sample, 0.32);
        }
      }

      // Lyrical fife countermelody in the final triumph section
      if (t > twistTime + 6.5 && step % 2 === 0) {
        const fife = instFife(midiToHz(scale[(step + 1) % scale.length] + 12), beatSec * 1.7, step + 3);
        placeAt(buf, panMono(fife, 0.18), sample, 0.4);
      }
    }
    step++;
  }

  // Gentle presence carve at 1.4 kHz for narration intelligibility (matches audio.py / mix.py)
  buf[0] = peq(hp(buf[0], 55), 1400, -2.5, 1.0);
  buf[1] = peq(hp(buf[1], 55), 1400, -2.5, 1.0);
  return buf;
}

export function synthSfxStem(plan: ShotPlan, totalSamples: number): StereoBuffer {
  const buf = createStereo(totalSamples);
  const fps = plan.fps || 30;
  let idx = 1;

  for (const shot of plan.shots) {
    const shotStartSec = shot.startFrame / fps;
    for (const cue of shot.sfxCues || []) {
      const tSec = shotStartSec + (cue.offsetSec || 0);
      if (tSec < 0 || tSec * SR >= totalSamples) continue;
      const mono = makeSfxCue(cue.kind, idx * 13 + 5);
      const stereo = panMono(mono, cue.pan ?? (idx % 2 === 0 ? -0.15 : 0.15));
      placeAt(buf, stereo, Math.floor(tSec * SR), cue.gain ?? 0.9);
      idx++;
    }
  }

  return buf;
}

export async function decodeAudioWithFfmpeg(filePath: string): Promise<{ stereo48k: StereoBuffer; mono16k: Float32Array; durationSec: number }> {
  const ffmpegBin = await getFfmpegExecutable();
  // Decode 48kHz stereo f32le
  const { stdout: raw48 } = await execFileAsync(
    ffmpegBin,
    ['-v', 'error', '-i', filePath, '-ac', '2', '-ar', String(SR), '-f', 'f32le', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 }
  );
  const samples48 = Math.floor(raw48.byteLength / 8);
  const L = new Float64Array(samples48);
  const R = new Float64Array(samples48);
  for (let i = 0; i < samples48; i++) {
    L[i] = raw48.readFloatLE(i * 8);
    R[i] = raw48.readFloatLE(i * 8 + 4);
  }

  // Decode 16kHz mono f32le for timing.ts alignment
  const { stdout: raw16 } = await execFileAsync(
    ffmpegBin,
    ['-v', 'error', '-i', filePath, '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }
  );
  const samples16 = Math.floor(raw16.byteLength / 4);
  const mono16k = new Float32Array(samples16);
  for (let i = 0; i < samples16; i++) {
    mono16k[i] = raw16.readFloatLE(i * 4);
  }

  return {
    stereo48k: [L, R],
    mono16k,
    durationSec: samples48 / SR,
  };
}

function normalizeAlignToken(t: string): string {
  return String(t || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function mapWordsToTimingSummary(
  alignedWords: { word: string; start: number; end: number }[],
  scriptText: string,
  durationSec: number,
  fps: number,
  engine: 'whisper' | 'gemini_transcribe'
): TimingSummary | null {
  if (!alignedWords.length) return null;
  const scriptTokens = scriptText
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!scriptTokens.length) return null;

  const n = scriptTokens.length;
  const m = alignedWords.length;
  const sNorm = scriptTokens.map(normalizeAlignToken);
  const aNorm = alignedWords.map((w) => normalizeAlignToken(w.word));

  const scorePair = (i: number, j: number): number => {
    const a = sNorm[i];
    const b = aNorm[j];
    if (!a || !b) return -0.8;
    if (a === b) return 4.0;
    if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return 2.2;
    return -1.5;
  };

  // Needleman-Wunsch sequence alignment between exact script tokens and Whisper/Gemini words
  const W = m + 1;
  const dp = new Float64Array((n + 1) * W);
  const move = new Uint8Array((n + 1) * W); // 1=match, 2=skip script, 3=skip aligned
  for (let i = 1; i <= n; i++) {
    dp[i * W] = dp[(i - 1) * W] - 0.6;
    move[i * W] = 2;
  }
  for (let j = 1; j <= m; j++) {
    dp[j] = dp[j - 1] - 0.5;
    move[j] = 3;
  }
  for (let i = 1; i <= n; i++) {
    const hasDigit = /\d/.test(scriptTokens[i - 1]);
    const skipAlignedPen = hasDigit ? 0.15 : 0.55;
    for (let j = 1; j <= m; j++) {
      const sDiag = dp[(i - 1) * W + (j - 1)] + scorePair(i - 1, j - 1);
      const sUp = dp[(i - 1) * W + j] - 0.6;
      const sLeft = dp[i * W + (j - 1)] - skipAlignedPen;
      const idx = i * W + j;
      if (sDiag >= sUp && sDiag >= sLeft) {
        dp[idx] = sDiag;
        move[idx] = 1;
      } else if (sUp >= sLeft) {
        dp[idx] = sUp;
        move[idx] = 2;
      } else {
        dp[idx] = sLeft;
        move[idx] = 3;
      }
    }
  }

  const matchedIdx = new Int32Array(n).fill(-1);
  let bi = n;
  let bj = m;
  while (bi > 0 || bj > 0) {
    const step = move[bi * W + bj];
    if (step === 1 && bi > 0 && bj > 0) {
      if (scorePair(bi - 1, bj - 1) > 0) {
        matchedIdx[bi - 1] = bj - 1;
      }
      bi--;
      bj--;
    } else if (step === 2 && bi > 0) {
      bi--;
    } else if (bj > 0) {
      bj--;
    } else {
      break;
    }
  }

  const lastAlignedEnd = Math.max(0.2, Number(alignedWords[m - 1]?.end) || durationSec);
  const safeMaxDur = Math.max(durationSec, lastAlignedEnd);
  const rawStarts = new Array<number>(n);
  const rawEnds = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const j = matchedIdx[i];
    if (j >= 0) {
      const ref = alignedWords[j];
      const st = Math.max(0, Number(ref.start) || 0);
      const en = Math.max(st + 0.06, Number(ref.end) || st + 0.22);
      rawStarts[i] = st;
      rawEnds[i] = en;
    }
  }

  // Smoothly interpolate any unaligned gaps (e.g., numeric strings like "1925" or elided contractions)
  let iCursor = 0;
  while (iCursor < n) {
    if (matchedIdx[iCursor] >= 0) {
      iCursor++;
      continue;
    }
    const gapStart = iCursor;
    while (iCursor < n && matchedIdx[iCursor] < 0) iCursor++;
    const gapEnd = iCursor; // exclusive

    const prevEnd =
      gapStart > 0
        ? rawEnds[gapStart - 1]
        : Math.max(0, Math.min(safeMaxDur * 0.02, Number(alignedWords[0]?.start) || 0));
    const nextStart =
      gapEnd < n
        ? Math.max(prevEnd + 0.06 * (gapEnd - gapStart), rawStarts[gapEnd])
        : Math.max(prevEnd + 0.06 * (gapEnd - gapStart), safeMaxDur);

    const gapWeights = scriptTokens
      .slice(gapStart, gapEnd)
      .map((tok) => Math.max(1, tok.replace(/[^aeiouy0-9]/gi, '').length));
    const totW = gapWeights.reduce((a, b) => a + b, 0) || 1;
    const span = Math.max(0.06 * (gapEnd - gapStart), nextStart - prevEnd);
    let t = prevEnd;
    for (let k = gapStart; k < gapEnd; k++) {
      const wDur = (gapWeights[k - gapStart] / totW) * span;
      rawStarts[k] = t;
      rawEnds[k] = k === gapEnd - 1 ? prevEnd + span : t + wDur;
      t = rawEnds[k];
    }
  }

  const words: TimingSummary['words'] = [];
  let totalSyl = 0;
  let prevStart = 0;
  for (let i = 0; i < n; i++) {
    const start = Math.max(prevStart, Number(rawStarts[i]) || 0);
    const end = Math.max(start + 0.06, Number(rawEnds[i]) || start + 0.22);
    prevStart = start;
    const wordText = String(scriptTokens[i] || '');
    totalSyl += Math.max(1, wordText.replace(/[^aeiouy]/gi, '').length);
    words.push({
      word: wordText,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      f: Math.max(0, Math.round(start * fps)),
    });
  }

  // Group words into phrases based on punctuation boundaries
  const phrases: TimingSummary['phrases'] = [];
  let phraseStartIdx = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const endsSentence = /[.!?]$/.test(w.word);
    const endsClause = /[,;:—]$/.test(w.word);
    if (endsSentence || endsClause || i === words.length - 1) {
      const slice = words.slice(phraseStartIdx, i + 1);
      const start = slice[0].start;
      const end = slice[slice.length - 1].end;
      phrases.push({
        text: slice.map((s) => s.word).join(' '),
        start,
        end,
        f0: Math.max(0, Math.round(start * fps)),
        f1: Math.max(1, Math.round(end * fps)),
        segments: [phraseStartIdx, i + 1],
      });
      phraseStartIdx = i + 1;
    }
  }

  const lastEnd = words.length ? words[words.length - 1].end : durationSec;
  const effectiveDur = Math.max(durationSec, lastEnd);

  return {
    duration: Number(effectiveDur.toFixed(3)),
    frames: Math.max(1, Math.round(effectiveDur * fps)),
    segments: phrases.map((p) => [p.start, p.end]),
    thresholdDb: -42,
    rateSylPerSec: Number((totalSyl / Math.max(0.2, effectiveDur)).toFixed(2)),
    cost: 0,
    phrases,
    words,
    alignmentEngine: engine,
  };
}

async function tryWhisperWordAlignment(
  voicePath: string,
  scriptText: string,
  durationSec: number,
  fps: number
): Promise<TimingSummary | null> {
  if (process.env.DISABLE_LOCAL_WHISPER === '1') return null;
  const pyScript = [
    'import json, sys',
    'audio_path = sys.argv[1]',
    'out_words = []',
    'try:',
    '    from faster_whisper import WhisperModel',
    '    m = WhisperModel("tiny", device="cpu", compute_type="int8")',
    '    segs, _ = m.transcribe(audio_path, word_timestamps=True)',
    '    for seg in segs:',
    '        for w in (seg.words or []):',
    '            out_words.append({"word": w.word.strip(), "start": float(w.start), "end": float(w.end)})',
    'except Exception:',
    '    import whisper',
    '    m = whisper.load_model("tiny")',
    '    res = m.transcribe(audio_path, word_timestamps=True)',
    '    for seg in res.get("segments", []):',
    '        for w in seg.get("words", []):',
    '            out_words.append({"word": w.get("word", "").strip(), "start": float(w["start"]), "end": float(w["end"])})',
    'print(json.dumps(out_words))',
  ].join('\n');

  for (const pyBin of ['python3', 'python']) {
    try {
      const { stdout } = await execFileAsync(pyBin, ['-c', pyScript, voicePath], {
        timeout: 25_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout.trim()) as { word: string; start: number; end: number }[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return mapWordsToTimingSummary(parsed, scriptText, durationSec, fps, 'whisper');
      }
    } catch {
      // whisper or faster-whisper not installed in this python environment
    }
  }
  return null;
}

async function tryGeminiTranscribeAlignment(
  voicePath: string,
  scriptText: string,
  durationSec: number,
  fps: number,
  mono16k?: Float32Array
): Promise<TimingSummary | null> {
  try {
    const { transcribeAudioBufferChunked } = await import('./transcribe');
    const audioBuf = await fs.readFile(voicePath);
    const ext = voicePath.toLowerCase().endsWith('.mp3') ? 'audio/mp3' : 'audio/wav';
    const res = await transcribeAudioBufferChunked({
      task: 'align',
      audioBuffer: audioBuf,
      mimeType: ext,
      mono16kHint: mono16k,
      durationSecHint: durationSec,
      scriptHint: scriptText,
    });
    if (!res.fallbackUsed && res.words.length > 0) {
      return mapWordsToTimingSummary(res.words, scriptText, durationSec, fps, 'gemini_transcribe');
    }
  } catch {
    // Fall back silently to deterministic RMS+DP aligner
  }
  return null;
}

export async function alignVoiceWithBestEngine(params: {
  voicePath: string;
  mono16k: Float32Array;
  durationSec: number;
  script: string;
  fps: number;
}): Promise<TimingSummary> {
  const { voicePath, mono16k, durationSec, script, fps } = params;
  const safeScript = String(script || '').trim();
  if (safeScript) {
    const whisperTiming = await tryWhisperWordAlignment(voicePath, safeScript, durationSec, fps);
    if (whisperTiming) return whisperTiming;

    const geminiTiming = await tryGeminiTranscribeAlignment(voicePath, script, durationSec, fps, mono16k);
    if (geminiTiming) return geminiTiming;
  }
  const { segments, thresholdDb } = detectSpeechSegments(mono16k);
  const dpTiming = buildTimings(durationSec, segments, thresholdDb, script, fps);
  return { ...dpTiming, alignmentEngine: 'rms_syllable_dp' };
}

export async function analyzeVoiceTiming(project: Project, voicePath: string): Promise<{ timing: TimingSummary; durationSec: number }> {
  const { mono16k, durationSec } = await decodeAudioWithFfmpeg(voicePath);
  const fps = project.shotPlan?.fps || 30;
  const timing = await alignVoiceWithBestEngine({
    voicePath,
    mono16k,
    durationSec,
    script: project.script,
    fps,
  });
  return { timing, durationSec };
}

export async function buildProjectAudio(
  project: Project,
  options?: { skipVoiceAlignment?: boolean }
): Promise<{
  timing: TimingSummary | null;
  mixReport: MixReport;
  durationSec: number;
  hasVoice: boolean;
}> {
  const paths = await ensureProjectDirs(project.id);
  const rawVoice = await findRawVoiceFile(project.id);

  let voiceStereo: StereoBuffer | null = null;
  let timing: TimingSummary | null = project.timing;
  let durationSec = project.shotPlan ? project.shotPlan.totalFrames / (project.shotPlan.fps || 30) : project.targetDurationSec || 40;

  if (rawVoice) {
    const decoded = await decodeAudioWithFfmpeg(rawVoice);
    voiceStereo = decoded.stereo48k;
    durationSec = decoded.durationSec;
    const preserveImported = project.timing?.alignmentEngine === 'imported_json';
    const skipAlignment = Boolean(options?.skipVoiceAlignment && project.timing);
    if (String(project.script || '').trim() && !preserveImported && !skipAlignment) {
      timing = await alignVoiceWithBestEngine({
        voicePath: rawVoice,
        mono16k: decoded.mono16k,
        durationSec,
        script: project.script,
        fps: project.shotPlan?.fps || 30,
      });
    }
    await fs.writeFile(paths.voiceWav, encodeWav24(voiceStereo, SR));
  }

  const totalSamples = Math.max(SR, Math.round(durationSec * SR));
  const plan: ShotPlan = project.shotPlan || {
    biome: 'mountain_village',
    fps: 30,
    totalFrames: Math.round(durationSec * 30),
    twistFrame: Math.round(durationSec * 17),
    musicMood: project.audio.musicMood,
    characters: [],
    shots: [],
  };

  let musicStereo: StereoBuffer | null = null;
  if (project.audio.musicEnabled) {
    musicStereo = synthMusicStem(plan, totalSamples);
    await fs.writeFile(paths.musicWav, encodeWav24(musicStereo, SR));
  }

  let sfxStereo: StereoBuffer | null = null;
  if (project.audio.sfxEnabled) {
    sfxStereo = synthSfxStem(plan, totalSamples);
    await fs.writeFile(paths.sfxWav, encodeWav24(sfxStereo, SR));
  }

  const { mix, master, report } = mixAndMasterStems({
    voice: voiceStereo,
    music: musicStereo,
    sfx: sfxStereo,
    targetLength: totalSamples,
    musicRelDb: -6.0,
    sfxRelDb: -6.0,
    targetLufs: -14.0,
  });

  await fs.writeFile(paths.mixWav, encodeWav24(mix, SR));
  await fs.writeFile(paths.masterWav, encodeWav24(master, SR));

  return {
    timing,
    mixReport: report,
    durationSec,
    hasVoice: !!voiceStereo,
  };
}
