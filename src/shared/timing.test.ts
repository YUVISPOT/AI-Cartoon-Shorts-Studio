import assert from 'node:assert/strict';
import test from 'node:test';
import { alignPhrasesToSegments, buildTimings, detectSpeechSegments, phrasesOf, syl } from './timing';

test('syllable counter handles single and multi-syllable words', () => {
  assert.equal(syl('mountain'), 2);
  assert.equal(syl('Bihar'), 2);
  assert.equal(syl('twenty-two'), 3);
  assert.equal(syl('the'), 1);
  assert.equal(syl('shattered'), 2);
});

test('phrasesOf splits sentences cleanly and preserves pause groups', () => {
  const script = 'One man spent twenty-two years hammering stone. Every morning he climbed! Wait, why did he stay?';
  const phrases = phrasesOf(script);
  assert.equal(phrases.length, 4);
  assert.ok(phrases[0].text.startsWith('One man'));
  assert.equal(phrases[2].text, 'Wait,');
});

test('detectSpeechSegments finds active speech intervals separated by silence', () => {
  const sr = 16000;
  const pcm = new Float32Array(sr * 3.0);
  // Segment 1: 0.2s .. 1.0s
  for (let i = Math.floor(0.2 * sr); i < Math.floor(1.0 * sr); i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr);
  }
  // Segment 2: 1.5s .. 2.6s
  for (let i = Math.floor(1.5 * sr); i < Math.floor(2.6 * sr); i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 240 * i) / sr);
  }

  const { segments: segs, thresholdDb } = detectSpeechSegments(pcm);
  assert.equal(segs.length, 2);
  assert.ok(segs[0][0] >= 0.1 && segs[0][1] <= 1.2);
  assert.ok(segs[1][0] >= 1.35 && segs[1][1] <= 2.8);

  const timings = buildTimings(3.0, segs, thresholdDb, 'He climbed the slope. Then he struck the stone.', 30);
  assert.equal(timings.phrases.length, 2);
  assert.equal(timings.frames, 90);
  assert.ok(timings.phrases[0].f0 >= 0 && timings.phrases[0].f0 < timings.phrases[0].f1);
  assert.ok(timings.phrases[0].f1 <= timings.phrases[1].f0);
});

test('alignPhrasesToSegments and buildTimings assign monotonic frame boundaries', () => {
  const phrases = phrasesOf('First beat here. Second beat there. Final beat.');
  const segs: [number, number][] = [
    [0.1, 1.1],
    [1.3, 2.5],
    [2.7, 3.8],
  ];
  const { groups } = alignPhrasesToSegments(phrases, segs);
  assert.equal(groups.length, 3);

  const res = buildTimings(4.0, segs, -30, 'First beat here. Second beat there. Final beat.', 30);
  assert.equal(res.phrases.length, 3);
  for (let i = 0; i < res.phrases.length; i++) {
    assert.ok(res.phrases[i].f0 < res.phrases[i].f1);
    if (i > 0) assert.ok(res.phrases[i].f0 >= res.phrases[i - 1].f1);
  }
});
