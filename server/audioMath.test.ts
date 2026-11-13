import assert from 'node:assert/strict';
import test from 'node:test';
import { SR, createStereo, encodeWav24, integratedLufs, mixAndMasterStems, peakCap, truePeakDbfs } from './audioMath';

function makeSineStereo(durSec: number, freq: number, amp: number) {
  const n = Math.floor(durSec * SR);
  const s = createStereo(n);
  for (let i = 0; i < n; i++) {
    const v = amp * Math.sin((2 * Math.PI * freq * i) / SR);
    s[0][i] = v;
    s[1][i] = v;
  }
  return s;
}

test('integratedLufs measures calibrated sine wave within expected BS.1770 range', () => {
  // Full-scale 1kHz stereo sine is ~ -0.691 + 0 = -0.69 to -3 dB depending on K-weighting
  const s = makeSineStereo(2.0, 1000, 0.25);
  const lufs = integratedLufs(s);
  assert.ok(lufs > -16 && lufs < -8, `Unexpected LUFS ${lufs}`);
});

test('peakCap enforces -1.3 dBFS ceiling strictly', () => {
  const s = makeSineStereo(1.0, 440, 1.8);
  const capped = peakCap(s, 10 ** (-1.3 / 20), SR);
  const tp = truePeakDbfs(capped);
  assert.ok(tp <= -1.29, `True peak ${tp} exceeded ceiling`);
});

test('mixAndMasterStems balances music/SFX at -6 dB relative to voice and masters to -14 LUFS', () => {
  const voice = makeSineStereo(3.0, 220, 0.3);
  const music = makeSineStereo(3.0, 440, 0.4);
  const sfx = makeSineStereo(3.0, 880, 0.9);
  const { report } = mixAndMasterStems({
    voice,
    music,
    sfx,
    targetLength: 3 * SR,
    musicRelDb: -6.0,
    sfxRelDb: -6.0,
    targetLufs: -14.0,
  });

  assert.ok(Math.abs(report.musicRelDb - -6.0) < 0.3, `musicRelDb was ${report.musicRelDb}`);
  assert.ok(report.sfxPeakRatio <= 0.701, `sfxPeakRatio was ${report.sfxPeakRatio}`);
  assert.ok(Math.abs(report.masterLufs - -14.0) < 0.6, `masterLufs was ${report.masterLufs}`);
  assert.ok(report.masterTruePeakDbtp <= -1.29, `truePeak was ${report.masterTruePeakDbtp}`);
});

test('encodeWav24 writes valid RIFF WAVE header and exact byte length', () => {
  const s = makeSineStereo(0.5, 440, 0.2);
  const wav = encodeWav24(s, SR);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.byteLength, 44 + s[0].length * 2 * 3);
});
