import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSubtitleChunks, captionStyleForPlan, getSubtitleAtFrame } from './timing';
import { wordPopScale } from '../engine/subtitles';
import type { TimingSummary } from './types';

function timingFor(text: string, step = 0.3): TimingSummary {
  const words = text.split(' ');
  return {
    duration: words.length * step,
    frames: Math.round(words.length * step * 30),
    segments: [],
    thresholdDb: -40,
    rateSylPerSec: 3,
    cost: 0,
    phrases: [],
    words: words.map((word, i) => ({ word, start: i * step, end: i * step + step * 0.9, f: Math.round(i * step * 30) })),
  } as TimingSummary;
}

test('word_pop shows at most two words and at most 12 characters per caption', () => {
  const t = timingFor('So he built something nobody had seen, and fighting 82 arrows at once. All 82 fired.');
  const chunks = buildSubtitleChunks(t, [], 30, 'word_pop');
  assert.ok(chunks.length > 0);
  for (const c of chunks) {
    assert.ok(c.words.length <= 2, `"${c.text}" has ${c.words.length} words`);
    assert.ok(c.text.length <= 12 || c.words.length === 1, `"${c.text}" is too long`);
  }
  // no word is lost or reordered
  assert.equal(chunks.map((c) => c.text).join(' '), 'So he built something nobody had seen, and fighting 82 arrows at once. All 82 fired.');
});

test('word_pop pairs short lead-in words but keeps long words alone', () => {
  const chunks = buildSubtitleChunks(timingFor('So he drilling fighting'), [], 30, 'word_pop');
  assert.deepEqual(chunks.map((c) => c.text), ['So he', 'drilling', 'fighting']);
});

test('word_pop never pairs across a sentence end or clause comma', () => {
  const chunks = buildSubtitleChunks(timingFor('Go. So, it ends'), [], 30, 'word_pop');
  for (const c of chunks) assert.ok(!/[.,]\s\w/.test(c.text), `"${c.text}" spans punctuation`);
});

test('default chunk style is unchanged (up to 3 words per caption)', () => {
  const chunks = buildSubtitleChunks(timingFor('one two three four five six'), [], 30);
  assert.ok(chunks.some((c) => c.words.length === 3));
  const same = buildSubtitleChunks(timingFor('one two three four five six'), [], 30, 'chunk');
  assert.deepEqual(chunks, same);
});

test('getSubtitleAtFrame reports the age of the active caption', () => {
  const chunks = buildSubtitleChunks(timingFor('hill drilling'), [], 30, 'word_pop');
  const first = getSubtitleAtFrame(chunks, 3, 30);
  assert.ok(first && first.age !== undefined && Math.abs(first.age - 0.1) < 1e-6);
});

test('captionStyleForPlan: explicit style wins, reference look implies word_pop, default is chunk', () => {
  assert.equal(captionStyleForPlan(undefined), 'chunk');
  assert.equal(captionStyleForPlan({ artDirection: undefined }), 'chunk');
  assert.equal(captionStyleForPlan({ artDirection: { visualStyle: 'ink_explainer_3d' } }), 'word_pop');
  assert.equal(captionStyleForPlan({ artDirection: { visualStyle: 'ink_explainer_3d', captionStyle: 'chunk' } }), 'chunk');
});

test('wordPopScale starts small, settles at exactly 1 and stays finite', () => {
  assert.ok(Math.abs(wordPopScale(0) - 0.78) < 1e-9);
  assert.equal(wordPopScale(0.14), 1);
  assert.equal(wordPopScale(5), 1);
  assert.equal(wordPopScale(undefined), 1);
  for (let a = 0; a < 0.14; a += 0.01) assert.ok(Number.isFinite(wordPopScale(a)) && wordPopScale(a) > 0.7 && wordPopScale(a) < 1.1);
});
