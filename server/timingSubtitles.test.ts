import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSubtitleChunks,
  generateSrt,
  getLipSyncAtFrame,
  getSubtitleAtFrame,
} from '../src/shared/timing';
import type { TimingSummary } from '../src/shared/types';

const sampleTiming: TimingSummary = {
  duration: 4.0,
  frames: 120,
  segments: [
    [0.2, 1.8],
    [2.1, 3.8],
  ],
  thresholdDb: -32,
  rateSylPerSec: 3.5,
  cost: 0.1,
  words: [
    { word: 'One', start: 0.2, end: 0.45, f: 6 },
    { word: 'man', start: 0.45, end: 0.8, f: 14 },
    { word: 'carved', start: 0.8, end: 1.25, f: 24 },
    { word: 'a', start: 1.25, end: 1.4, f: 38 },
    { word: 'road.', start: 1.4, end: 1.8, f: 42 },
    { word: 'Twenty', start: 2.1, end: 2.6, f: 63 },
    { word: 'years', start: 2.6, end: 3.1, f: 78 },
    { word: 'passed!', start: 3.1, end: 3.8, f: 93 },
  ],
  phrases: [
    { text: 'One man carved a road.', start: 0.2, end: 1.8, f0: 6, f1: 54, segments: [0, 1] },
    { text: 'Twenty years passed!', start: 2.1, end: 3.8, f0: 63, f1: 114, segments: [1, 2] },
  ],
};

test('splits words into crisp vertical chunks and highlights active word', () => {
  const chunks = buildSubtitleChunks(sampleTiming, [], 30);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.map((c) => c.text).join(' '), 'One man carved a road. Twenty years passed!');

  // Frame 16 is ~0.533s -> "man"
  const sub = getSubtitleAtFrame(chunks, 16, 30);
  assert.notEqual(sub, null);
  const active = sub?.words.find((w) => w.active);
  assert.equal(active?.word, 'man');

  // Frame 1 is before speech -> null
  assert.equal(getSubtitleAtFrame(chunks, 1, 30), null);
});

test('falls back cleanly to shot narration windows when audio timing is null', () => {
  const chunks = buildSubtitleChunks(
    null,
    [
      { startFrame: 0, endFrame: 60, narration: 'Hello village! Look at this bridge.' },
      { startFrame: 60, endFrame: 120, narration: 'We built it together.' },
    ],
    30
  );
  assert.ok(chunks.length >= 3);
  const active = getSubtitleAtFrame(chunks, 70, 30);
  assert.ok(active?.text.includes('We built it'));
});

test('generates valid SRT timestamps and indices', () => {
  const chunks = buildSubtitleChunks(sampleTiming, [], 30);
  const srt = generateSrt(chunks);
  assert.ok(srt.includes('1\n00:00:00,200 --> '));
  assert.ok(srt.includes('Twenty years passed!'));
});

test('computes syllable-driven lip-sync visemes only during active speech', () => {
  const silent = getLipSyncAtFrame(sampleTiming, [], 1, 30);
  assert.equal(silent.speaking, false);
  assert.equal(silent.mouth, 'dash');

  const vowelOpen = getLipSyncAtFrame(sampleTiming, [], 28, 30); // ~0.93s inside "carved"
  assert.equal(vowelOpen.speaking, true);
  assert.ok(['o', 'O', 'grin', 'smile'].includes(vowelOpen.mouth));
  assert.ok(vowelOpen.openness > 0);
});
