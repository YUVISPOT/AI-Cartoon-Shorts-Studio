import type { MixReport } from '../src/shared/types';

export const SR = 48000;

export type StereoBuffer = [Float64Array, Float64Array];

export function createStereo(length: number): StereoBuffer {
  return [new Float64Array(length), new Float64Array(length)];
}

export function copyStereo(s: StereoBuffer): StereoBuffer {
  return [new Float64Array(s[0]), new Float64Array(s[1])];
}

export function mixInPlace(dst: StereoBuffer, src: StereoBuffer, gain = 1) {
  const n = Math.min(dst[0].length, src[0].length);
  for (let i = 0; i < n; i++) {
    dst[0][i] += src[0][i] * gain;
    dst[1][i] += src[1][i] * gain;
  }
}

export function panMono(mono: Float64Array, pan = 0): StereoBuffer {
  const p = Math.max(-1, Math.min(1, pan));
  const ang = ((p + 1) * Math.PI) / 4;
  const gL = Math.cos(ang);
  const gR = Math.sin(ang);
  const L = new Float64Array(mono.length);
  const R = new Float64Array(mono.length);
  for (let i = 0; i < mono.length; i++) {
    L[i] = mono[i] * gL;
    R[i] = mono[i] * gR;
  }
  return [L, R];
}

export function placeAt(dst: StereoBuffer, src: StereoBuffer, startSample: number, gain = 1) {
  if (startSample >= dst[0].length) return;
  const srcStart = startSample < 0 ? -startSample : 0;
  const dstStart = Math.max(0, startSample);
  const len = Math.min(src[0].length - srcStart, dst[0].length - dstStart);
  for (let i = 0; i < len; i++) {
    dst[0][dstStart + i] += src[0][srcStart + i] * gain;
    dst[1][dstStart + i] += src[1][srcStart + i] * gain;
  }
}

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export function runBiquad(x: Float64Array, c: BiquadCoeffs): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    y[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return y;
}

export function biquadLowpass(fc: number, q = Math.SQRT1_2, sr = SR): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(fc, sr * 0.48)) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function biquadHighpass(fc: number, q = Math.SQRT1_2, sr = SR): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.max(5, Math.min(fc, sr * 0.48))) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function biquadBandpass(fc: number, q = 1.0, sr = SR): BiquadCoeffs {
  const w0 = (2 * Math.PI * Math.min(fc, sr * 0.48)) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function biquadPeaking(fc: number, db: number, q = 1.0, sr = SR): BiquadCoeffs {
  const A = 10 ** (db / 40);
  const w0 = (2 * Math.PI * Math.min(fc, sr * 0.48)) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cos) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

export const lp = (x: Float64Array, fc: number, sr = SR) => runBiquad(x, biquadLowpass(fc, Math.SQRT1_2, sr));
export const hp = (x: Float64Array, fc: number, sr = SR) => runBiquad(x, biquadHighpass(fc, Math.SQRT1_2, sr));
export const bp = (x: Float64Array, lo: number, hi: number, sr = SR) => hp(lp(x, hi, sr), lo, sr);
export const peq = (x: Float64Array, fc: number, db: number, q = 1.0, sr = SR) => runBiquad(x, biquadPeaking(fc, db, q, sr));

// ITU-R BS.1770-4 K-weighting pre-filter + RLB highpass at 48 kHz
const K_STAGE1: BiquadCoeffs = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};
const K_STAGE2: BiquadCoeffs = {
  b0: 1.0,
  b1: -2.0,
  b2: 1.0,
  a1: -1.99004745483398,
  a2: 0.99007225036621,
};

export function kWeight(x: Float64Array): Float64Array {
  return runBiquad(runBiquad(x, K_STAGE1), K_STAGE2);
}

export function integratedLufs(s: StereoBuffer, sr = SR): number {
  const n = s[0].length;
  if (n < 1) return -70;
  const kL = kWeight(s[0]);
  const kR = kWeight(s[1]);
  const blk = Math.floor(0.4 * sr);
  const hop = Math.floor(0.1 * sr);
  if (n < blk) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += kL[i] * kL[i] + kR[i] * kR[i];
    const mean = sum / Math.max(1, n);
    return mean > 1e-12 ? -0.691 + 10 * Math.log10(mean) : -70;
  }
  const energies: number[] = [];
  for (let start = 0; start + blk <= n; start += hop) {
    let sum = 0;
    for (let i = start; i < start + blk; i++) sum += kL[i] * kL[i] + kR[i] * kR[i];
    energies.push(sum / blk);
  }
  const absGate = 10 ** ((-70 + 0.691) / 10);
  const aboveAbs = energies.filter((e) => e >= absGate);
  if (!aboveAbs.length) return -70;
  const meanAbs = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
  const relGate = 10 ** ((-0.691 + 10 * Math.log10(meanAbs) - 10 + 0.691) / 10);
  const gated = aboveAbs.filter((e) => e >= relGate);
  if (!gated.length) return -70;
  const finalMean = gated.reduce((a, b) => a + b, 0) / gated.length;
  return -0.691 + 10 * Math.log10(Math.max(finalMean, 1e-12));
}

export function truePeakDbfs(s: StereoBuffer): number {
  let pk = 0;
  for (const ch of s) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > pk) pk = a;
    }
  }
  return pk > 1e-12 ? 20 * Math.log10(pk) : -120;
}

export function peakValue(s: StereoBuffer): number {
  let pk = 0;
  for (const ch of s) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > pk) pk = a;
    }
  }
  return pk;
}

export function gatedSpeechRms(s: StereoBuffer): number {
  const n = s[0].length;
  const blk = 4800; // 100ms
  const m = Math.floor(n / blk);
  if (m === 0) return 1e-4;
  const blockRms: number[] = [];
  for (let b = 0; b < m; b++) {
    let sum = 0;
    const base = b * blk;
    for (let i = 0; i < blk; i++) {
      const l = s[0][base + i];
      const r = s[1][base + i];
      sum += 0.5 * (l * l + r * r);
    }
    blockRms.push(Math.sqrt(sum / blk));
  }
  const active = blockRms.filter((v) => v > 0.01);
  if (!active.length) {
    let all = 0;
    for (let i = 0; i < n; i++) all += 0.5 * (s[0][i] * s[0][i] + s[1][i] * s[1][i]);
    return Math.sqrt(all / Math.max(1, n)) || 1e-4;
  }
  const sq = active.reduce((acc, v) => acc + v * v, 0) / active.length;
  return Math.sqrt(sq);
}

export function bufferRms(s: StereoBuffer): number {
  const n = s[0].length;
  if (!n) return 1e-6;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += 0.5 * (s[0][i] * s[0][i] + s[1][i] * s[1][i]);
  }
  return Math.sqrt(sum / n) || 1e-6;
}

// Lookahead peak limiter (matches finish_audio.py peak_cap)
export function peakCap(s: StereoBuffer, ceiling = 10 ** (-1.3 / 20), sr = SR): StereoBuffer {
  const n = s[0].length;
  const env = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    env[i] = Math.max(Math.abs(s[0][i]), Math.abs(s[1][i]));
  }
  const w = Math.max(1, Math.floor(0.004 * sr));
  // Sliding window max (O(n) via monotonic deque)
  const peakEnv = new Float64Array(n);
  const dq: number[] = [];
  const win = 2 * w + 1;
  for (let i = 0; i < n + w; i++) {
    if (i < n) {
      while (dq.length && env[dq[dq.length - 1]] <= env[i]) dq.pop();
      dq.push(i);
    }
    const outIdx = i - w;
    if (dq.length && dq[0] <= outIdx - win) dq.shift();
    if (outIdx >= 0 && outIdx < n) peakEnv[outIdx] = env[dq[0]];
  }
  // Smooth release over 80 ms
  const rel = Math.exp(-1 / (0.08 * sr));
  const req = new Float64Array(n);
  let cur = 1.0;
  for (let i = 0; i < n; i++) {
    const g = peakEnv[i] > ceiling ? ceiling / peakEnv[i] : 1.0;
    cur = Math.min(g, cur * rel + (1 - rel) * g);
    req[i] = cur;
  }
  const out = createStereo(n);
  for (let i = 0; i < n; i++) {
    out[0][i] = Math.max(-ceiling, Math.min(ceiling, s[0][i] * req[i]));
    out[1][i] = Math.max(-ceiling, Math.min(ceiling, s[1][i] * req[i]));
  }
  return out;
}

export function mixAndMasterStems(params: {
  voice: StereoBuffer | null;
  music: StereoBuffer | null;
  sfx: StereoBuffer | null;
  targetLength: number;
  musicRelDb?: number;
  sfxRelDb?: number;
  targetLufs?: number;
}): { mix: StereoBuffer; master: StereoBuffer; report: MixReport } {
  const {
    voice,
    music,
    sfx,
    targetLength,
    musicRelDb = -6.0,
    sfxRelDb = -6.0,
    targetLufs = -14.0,
  } = params;

  const mix = createStereo(targetLength);
  let voiceRms = 0.08;
  let voicePk = 0.7;
  let voiceLufs = -18;
  let voicePeakDbfs = -3;

  if (voice) {
    placeAt(mix, voice, 0, 1.0);
    voiceRms = gatedSpeechRms(voice);
    voicePk = peakValue(voice) || 0.7;
    voiceLufs = integratedLufs(voice);
    voicePeakDbfs = truePeakDbfs(voice);
  }

  let actualMusicDb = musicRelDb;
  if (music) {
    const mRms = bufferRms(music);
    const targetMusicRms = voiceRms * 10 ** (musicRelDb / 20);
    const mGain = targetMusicRms / Math.max(mRms, 1e-6);
    placeAt(mix, music, 0, mGain);
    actualMusicDb = 20 * Math.log10((mRms * mGain) / Math.max(voiceRms, 1e-6));
  }

  let actualSfxDb = sfxRelDb;
  let sfxPeakRatio = 0;
  if (sfx) {
    // Active SFX RMS (samples > 1e-3)
    let sumSq = 0;
    let cnt = 0;
    for (let i = 0; i < sfx[0].length; i++) {
      const l = sfx[0][i];
      const r = sfx[1][i];
      const e = 0.5 * (l * l + r * r);
      if (Math.max(Math.abs(l), Math.abs(r)) > 1e-3) {
        sumSq += e;
        cnt++;
      }
    }
    const sRms = cnt > 0 ? Math.sqrt(sumSq / cnt) : bufferRms(sfx);
    let sGain = (voiceRms * 10 ** (sfxRelDb / 20)) / Math.max(sRms, 1e-6);
    const sPk = peakValue(sfx) || 1e-6;
    if (voice && sPk * sGain > 0.7 * voicePk) {
      sGain = (0.7 * voicePk) / sPk;
    }
    placeAt(mix, sfx, 0, sGain);
    actualSfxDb = 20 * Math.log10((sRms * sGain) / Math.max(voiceRms, 1e-6));
    sfxPeakRatio = (sPk * sGain) / Math.max(voicePk, 1e-6);
  }

  const mixLufs = integratedLufs(mix);
  const gainDb = targetLufs - mixLufs;
  const gainLin = 10 ** (gainDb / 20);
  const gained = createStereo(targetLength);
  for (let i = 0; i < targetLength; i++) {
    gained[0][i] = mix[0][i] * gainLin;
    gained[1][i] = mix[1][i] * gainLin;
  }

  const master = peakCap(gained, 10 ** (-1.3 / 20), SR);
  const masterLufs = integratedLufs(master);
  const masterTruePeakDbtp = truePeakDbfs(master);

  return {
    mix,
    master,
    report: {
      voiceLufs: Number(voiceLufs.toFixed(2)),
      voicePeakDbfs: Number(voicePeakDbfs.toFixed(2)),
      musicRelDb: Number(actualMusicDb.toFixed(2)),
      sfxRelDb: Number(actualSfxDb.toFixed(2)),
      sfxPeakRatio: Number(sfxPeakRatio.toFixed(3)),
      mixLufs: Number(mixLufs.toFixed(2)),
      masterLufs: Number(masterLufs.toFixed(2)),
      masterTruePeakDbtp: Number(masterTruePeakDbtp.toFixed(2)),
    },
  };
}

export function encodeWav24(s: StereoBuffer, sr = SR): Buffer {
  const n = s[0].length;
  const dataBytes = n * 2 * 3;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2 * 3, 28);
  buf.writeUInt16LE(6, 32);
  buf.writeUInt16LE(24, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 2; ch++) {
      const clamped = Math.max(-1, Math.min(0.9999998, s[ch][i]));
      let v = Math.round(clamped * 8388607);
      if (v < 0) v += 16777216;
      buf[off++] = v & 0xff;
      buf[off++] = (v >> 8) & 0xff;
      buf[off++] = (v >> 16) & 0xff;
    }
  }
  return buf;
}
