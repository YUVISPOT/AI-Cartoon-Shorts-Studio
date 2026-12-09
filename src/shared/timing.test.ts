import assert from 'node:assert/strict';
import test from 'node:test';
import {
  alignPhrasesToSegments,
  buildSubtitleChunks,
  buildTimings,
  captionStyleForPlan,
  coalescePhraseWindowsForShots,
  detectSpeechSegments,
  getSubtitleAtFrame,
  phrasesOf,
  syl,
} from './timing';
import { mapWordsToTimingSummary } from '../../server/audioSynth';
import { wordPopScale } from '../engine/subtitles';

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

test('captionStyleForPlan, buildSubtitleChunks 4th arg, ActiveSubtitle.age, and wordPopScale work together cleanly', () => {
  const style = captionStyleForPlan({ artDirectionLock: { artStyle: 'toon_short' } });
  assert.equal(style.mode, 'word_pop');
  assert.equal(style.maxWordsPerChunk, 3);
  assert.ok(style.popScaleMax > 1.05);

  const shots = [{ startFrame: 0, endFrame: 90, narration: 'One man spent twenty two years carving stone.' }];
  const twoWordChunks = buildSubtitleChunks(null, shots, 30, 2);
  assert.ok(twoWordChunks.every((c) => c.words.length <= 2));

  const wideChunks = buildSubtitleChunks(null, shots, 30, { maxWords: 5, maxChars: 40 });
  assert.ok(wideChunks.length < twoWordChunks.length);

  const subStart = getSubtitleAtFrame(twoWordChunks, 1, 30);
  const subLater = getSubtitleAtFrame(twoWordChunks, 6, 30);
  assert.ok(subStart && subLater && typeof subStart.age === 'number' && typeof subLater.age === 'number');
  assert.ok(subLater.age > subStart.age);
  assert.ok(subStart.words.some((w) => w.active && typeof w.age === 'number'));

  assert.equal(wordPopScale(0.05, false), 1.0);
  assert.ok(wordPopScale(0.049, true) > 1.1);
  assert.ok(wordPopScale(0.2, true) >= 1.05 && wordPopScale(0.2, true) <= 1.1);
});

test('coalescePhraseWindowsForShots merges comma micro-fragments and 1-2 word tails into cohesive shots', () => {
  const script =
    'In 1925, a con man named Victor Lustig sold the Eiffel Tower. He did it twice. Reading a newspaper, he saw the scrap steel plan, and he acted immediately.';
  const rawList = phrasesOf(script);
  // Simulate ElevenLabs/TTS timings with micro comma & tail fragments
  let cursor = 0;
  const timedPhrases = rawList.map((p) => {
    const wc = p.text.split(/\s+/).filter(Boolean).length;
    const frames = Math.max(10, wc * 9);
    const f0 = cursor;
    const f1 = cursor + frames;
    cursor = f1 + 2;
    return {
      text: p.text,
      f0,
      f1,
      start: f0 / 30,
      end: f1 / 30,
      segments: [0, 1] as [number, number],
    };
  });
  const totalFrames = timedPhrases[timedPhrases.length - 1].f1;
  const coalesced = coalescePhraseWindowsForShots(timedPhrases, totalFrames, 30);

  assert.ok(coalesced.length < timedPhrases.length, `Expected coalesced windows (${coalesced.length}) < raw phrases (${timedPhrases.length})`);
  assert.equal(coalesced[0].startFrame, 0);
  assert.equal(coalesced[coalesced.length - 1].endFrame, totalFrames);
  // Every resulting shot is at least 18 frames (>=0.6s) and preserves complete narration text
  for (const w of coalesced) {
    assert.ok(w.endFrame - w.startFrame >= 18, `Shot "${w.text}" too short: ${w.endFrame - w.startFrame}f`);
    assert.ok(w.text.split(/\s+/).length >= 3 || coalesced.length === 1);
  }
  const rejoined = coalesced.map((w) => w.text).join(' ').replace(/\s+/g, ' ');
  assert.ok(rejoined.includes('Victor Lustig') && rejoined.includes('twice.'));
});

test('mapWordsToTimingSummary aligns numeric script tokens ("1925") to expanded Whisper tokens ("nineteen twenty five") without drift', () => {
  const script = 'In 1925 Victor Lustig sold the Eiffel Tower today.';
  const alignedWords = [
    { word: 'In', start: 0.0, end: 0.18 },
    { word: 'nineteen', start: 0.2, end: 0.55 },
    { word: 'twenty', start: 0.56, end: 0.85 },
    { word: 'five', start: 0.86, end: 1.18 },
    { word: 'Victor', start: 1.25, end: 1.6 },
    { word: 'Lustig', start: 1.62, end: 2.0 },
    { word: 'sold', start: 2.05, end: 2.35 },
    { word: 'the', start: 2.36, end: 2.5 },
    { word: 'Eiffel', start: 2.52, end: 2.9 },
    { word: 'Tower', start: 2.92, end: 3.3 },
    { word: 'today', start: 3.35, end: 4.0 },
  ];

  const timing = mapWordsToTimingSummary(alignedWords, script, 4.1, 30, 'whisper');
  assert.ok(timing);
  assert.ok(timing.phrases.length >= 1);
  const words = timing.words;
  assert.equal(words.length, 9);

  const victor = words.find((w) => w.word === 'Victor');
  const lustig = words.find((w) => w.word === 'Lustig');
  const today = words.find((w) => w.word.startsWith('today'));
  assert.ok(victor && Math.abs(victor.start - 1.25) < 0.08, `Expected Victor aligned ~1.25s, got ${victor?.start}`);
  assert.ok(lustig && Math.abs(lustig.start - 1.62) < 0.08, `Expected Lustig aligned ~1.62s, got ${lustig?.start}`);
  assert.ok(today && Math.abs(today.start - 3.35) < 0.08, `Expected today aligned ~3.35s, got ${today?.start}`);
  for (let i = 0; i < words.length; i++) {
    assert.ok(words[i].end >= words[i].start);
    if (i > 0) assert.ok(words[i].start >= words[i - 1].start);
  }
});

