import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildMyPlan } from '../scripts/my-plan';
import {
  audioQaIssuesToPreviewIssues,
  compareScriptWithTranscript,
} from '../src/shared/audioQa';
import type { Project, ShotPlan, TimingSummary } from '../src/shared/types';
import {
  buildSyntheticPreviewSample,
  runPreviewQaLoop,
} from './previewQaLoop';
import { createMockPreviewVisionClient } from './previewQaVision';
import {
  dictateFeedbackAudio,
  encodePcm16MonoWav,
  getLiveTranscribeModelId,
  getProjectTranscribeBudgetLimit,
  getTranscribeModelId,
  mergeChunkTranscriptWords,
  runProjectAudioQa,
  splitMonoFloat32ToWavChunks,
  transcribeAudioBufferChunked,
  type MinimalTranscribeAiClient,
} from './transcribe';

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function makeTimingFromPlan(plan: ShotPlan, wordsList: string[]): TimingSummary {
  const duration = Math.max(4, (plan.totalFrames || 360) / (plan.fps || 30));
  const step = duration / Math.max(1, wordsList.length);
  const words = wordsList.map((word, idx) => {
    const start = Number((idx * step).toFixed(3));
    const end = Number(((idx + 1) * step).toFixed(3));
    return { word, start, end, f: Math.round(start * (plan.fps || 30)) };
  });
  return {
    duration,
    frames: plan.totalFrames || Math.round(duration * (plan.fps || 30)),
    segments: [[0, duration]],
    thresholdDb: -32,
    rateSylPerSec: 3.5,
    cost: 0,
    alignmentEngine: 'gemini_transcribe',
    words,
    phrases: [
      {
        text: wordsList.join(' '),
        start: 0,
        end: duration,
        f0: 0,
        f1: Math.round(duration * (plan.fps || 30)),
        segments: [0, duration],
      },
    ],
  };
}

function makeTestProject(script: string, plan?: ShotPlan): Project {
  const shotPlan = cloneJson(plan || buildMyPlan());
  const words = script.trim().split(/\s+/).filter(Boolean);
  const timing = makeTimingFromPlan(shotPlan, words);
  const now = new Date().toISOString();
  return {
    id: `proj-transcribe-${crypto.randomBytes(3).toString('hex')}`,
    title: 'Transcribe QA Test Project',
    genre: 'historical',
    targetDurationSec: timing.duration,
    createdAt: now,
    updatedAt: now,
    stage: 3,
    selectedIdea: null,
    ideas: [],
    script,
    scriptApproved: true,
    visualPlanSummary: 'Test visual plan',
    audio: {
      mode: 'tts',
      voiceName: 'Zephyr',
      voiceStyle: 'narrator',
      musicEnabled: false,
      sfxEnabled: false,
      musicMood: 'mystery_box',
      voiceDurationSec: timing.duration,
      hasVoiceAudio: true,
      hasMixedAudio: false,
    },
    timing,
    shotPlan,
    render: {
      state: 'idle',
      stageLabel: 'Idle',
      progress: 0,
      renderedFrames: 0,
      totalFrames: shotPlan.totalFrames,
      etaSeconds: null,
      resolution: '1080x1920',
      hasContactSheet: false,
      hasVideo: false,
      updatedAt: now,
    },
  };
}

describe('Feature 4 — Gemini 3.5 Transcribe Chunking, Audio QA & Voice Feedback', () => {
  let tempCacheDir = '';

  before(async () => {
    tempCacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vidgen-transcribe-test-'));
  });

  after(async () => {
    if (tempCacheDir) {
      await fs.rm(tempCacheDir, { recursive: true, force: true });
    }
  });

  it('reads model IDs and budget strictly from env with gemini-3.5-transcribe defaults', () => {
    const prevModel = process.env.GEMINI_TRANSCRIBE_MODEL;
    const prevLive = process.env.GEMINI_LIVE_TRANSCRIBE_MODEL;
    const prevBudget = process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET;

    try {
      delete process.env.GEMINI_TRANSCRIBE_MODEL;
      delete process.env.GEMINI_LIVE_TRANSCRIBE_MODEL;
      delete process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET;

      assert.equal(getTranscribeModelId(), 'gemini-3.5-transcribe');
      assert.equal(getLiveTranscribeModelId(), 'gemini-3.5-transcribe-live');
      assert.equal(getProjectTranscribeBudgetLimit(), 30);

      process.env.GEMINI_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-custom';
      process.env.GEMINI_LIVE_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-live-custom';
      process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET = '45';

      assert.equal(getTranscribeModelId(), 'gemini-3.5-transcribe-custom');
      assert.equal(getLiveTranscribeModelId(), 'gemini-3.5-transcribe-live-custom');
      assert.equal(getProjectTranscribeBudgetLimit(), 45);
    } finally {
      if (prevModel === undefined) delete process.env.GEMINI_TRANSCRIBE_MODEL;
      else process.env.GEMINI_TRANSCRIBE_MODEL = prevModel;

      if (prevLive === undefined) delete process.env.GEMINI_LIVE_TRANSCRIBE_MODEL;
      else process.env.GEMINI_LIVE_TRANSCRIBE_MODEL = prevLive;

      if (prevBudget === undefined) delete process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET;
      else process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET = prevBudget;
    }
  });

  it('chunks >12 MB audio cleanly, keeps word timings strictly monotonic across boundaries, and hits disk cache', async () => {
    // 415s @ 16kHz PCM16 mono = 13,280,044 bytes (> 12 MB ceiling removed!)
    const sampleRate = 16000;
    const durationSec = 415;
    const samples = new Float32Array(sampleRate * durationSec);
    // Tiny deterministic sine pulse so WAV is realistic PCM16 audio
    for (let i = 0; i < samples.length; i += 100) {
      samples[i] = 0.05 * Math.sin(i * 0.01);
    }
    const bigWav = encodePcm16MonoWav(samples, sampleRate);
    assert.ok(bigWav.byteLength > 12 * 1024 * 1024, `Expected >12 MB WAV, got ${bigWav.byteLength}`);

    const seenModels: string[] = [];
    const seenChunkByteSizes: number[] = [];
    let callCount = 0;

    const mockClient: MinimalTranscribeAiClient = {
      models: {
        generateContent: async (req) => {
          const idx = callCount++;
          seenModels.push(req.model);
          const part = req.contents?.[0]?.parts?.[0]?.inlineData;
          const decodedBytes = Buffer.from(part.data, 'base64').byteLength;
          seenChunkByteSizes.push(decodedBytes);

          // Simulate boundary overlap repeat: chunk > 0 repeats tail token of previous chunk near t=0.1s
          const words = [
            ...(idx > 0 ? [{ word: `chunk${idx - 1}_tail`, start: 0.08, end: 0.25 }] : []),
            { word: `chunk${idx}_open`, start: 1.0, end: 1.4 },
            { word: `chunk${idx}_mid`, start: 10.0, end: 10.5 },
            { word: `chunk${idx}_tail`, start: 89.6, end: 89.9 },
          ];
          return {
            text: JSON.stringify({
              text: words.map((w) => w.word).join(' '),
              words,
            }),
          };
        },
      },
    };

    const project = makeTestProject('Paris nineteen twenty five Victor Lustig');
    const res1 = await transcribeAudioBufferChunked({
      task: 'audio_qa',
      audioBuffer: bigWav,
      mimeType: 'audio/wav',
      project,
      cacheDir: tempCacheDir,
      aiClient: mockClient,
    });

    assert.equal(res1.fallbackUsed, false);
    assert.equal(res1.cached, false);
    assert.ok(res1.chunksProcessed >= 5, `Expected >=5 chunks for >13MB WAV, got ${res1.chunksProcessed}`);
    assert.equal(callCount, res1.chunksProcessed);
    assert.ok(seenModels.every((m) => m === getTranscribeModelId()));
    assert.ok(seenChunkByteSizes.every((b) => b <= 6 * 1024 * 1024));

    // Verify merged timeline is strictly monotonic and spans beyond 300s across chunk boundaries
    assert.ok(res1.words.length >= res1.chunksProcessed * 3);
    for (let i = 1; i < res1.words.length; i++) {
      assert.ok(
        res1.words[i].start >= res1.words[i - 1].end,
        `Non-monotonic word boundary at index ${i}: ${res1.words[i - 1].word}(${res1.words[i - 1].end}) -> ${res1.words[i].word}(${res1.words[i].start})`
      );
      assert.ok(res1.words[i].end > res1.words[i].start);
    }
    assert.ok(
      res1.words[res1.words.length - 1].end > 300,
      `Expected final word beyond 300s, got ${res1.words[res1.words.length - 1].end}`
    );

    // Repeat call must hit SHA-256 disk cache with zero new API calls
    const resCached = await transcribeAudioBufferChunked({
      task: 'audio_qa',
      audioBuffer: bigWav,
      mimeType: 'audio/wav',
      project,
      cacheDir: tempCacheDir,
      aiClient: mockClient,
    });
    assert.equal(resCached.cached, true);
    assert.equal(resCached.geminiCallsMade, 0);
    assert.equal(callCount, res1.chunksProcessed);
    assert.deepEqual(resCached.words, res1.words);
  });

  it('merges overlapping chunk boundaries monotonically and removes duplicate overlap edge words', () => {
    const chunks = splitMonoFloat32ToWavChunks(new Float32Array(16000 * 12), 16000, {
      maxChunkBytes: 120_000, // forces small ~3.7s chunks
      maxChunkDurationSec: 4,
      overlapSec: 0.5,
    });
    assert.ok(chunks.length >= 3);

    const merged = mergeChunkTranscriptWords([
      {
        startSec: 0,
        endSec: 4,
        overlapSec: 0,
        words: [
          { word: 'Victor', start: 0.5, end: 1.0 },
          { word: 'Lustig', start: 3.6, end: 3.9 },
        ],
      },
      {
        startSec: 3.5,
        endSec: 7.5,
        overlapSec: 0.5,
        words: [
          { word: 'Lustig', start: 0.1, end: 0.4 },
          { word: 'sold', start: 0.9, end: 1.3 },
          { word: 'iron', start: 3.6, end: 3.95 },
        ],
      },
      {
        startSec: 7.0,
        endSec: 11.0,
        overlapSec: 0.5,
        words: [
          { word: 'iron', start: 0.12, end: 0.45 },
          { word: 'scrap', start: 1.2, end: 1.7 },
        ],
      },
    ]);

    assert.deepEqual(
      merged.map((w) => w.word),
      ['Victor', 'Lustig', 'sold', 'iron', 'scrap']
    );
    for (let i = 1; i < merged.length; i++) {
      assert.ok(merged[i].start >= merged[i - 1].end);
      assert.ok(merged[i].end > merged[i].start);
    }
  });

  it('falls back gracefully on missing API key, quota errors, and exhausted project budget', async () => {
    const wav = encodePcm16MonoWav(new Float32Array(16000 * 2), 16000);

    // 1. Missing key
    const noKeyRes = await transcribeAudioBufferChunked({
      task: 'audio_qa',
      audioBuffer: wav,
      cacheDir: tempCacheDir,
      disableEnvKey: true,
      force: true,
    });
    assert.equal(noKeyRes.fallbackUsed, true);
    assert.equal(noKeyRes.geminiCallsMade, 0);

    // 2. 429 / Zero-quota mock error
    const quotaClient: MinimalTranscribeAiClient = {
      models: {
        generateContent: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED: free_tier quota limit is 0');
        },
      },
    };
    const quotaRes = await transcribeAudioBufferChunked({
      task: 'audio_qa',
      audioBuffer: wav,
      cacheDir: tempCacheDir,
      aiClient: quotaClient,
      force: true,
    });
    assert.equal(quotaRes.fallbackUsed, true);
    assert.match(quotaRes.fallbackReason || '', /quota|limit/i);

    // 3. Exhausted project budget
    const proj = makeTestProject('Test budget exhausted');
    proj.geminiBudgets = { transcribeCalls: 2, transcribeLimit: 2 };
    let called = false;
    const budgetClient: MinimalTranscribeAiClient = {
      models: {
        generateContent: async () => {
          called = true;
          return { text: '{"text":"hello","words":[{"word":"hello","start":0.1,"end":0.5}]}' };
        },
      },
    };
    const budgetRes = await transcribeAudioBufferChunked({
      task: 'audio_qa',
      audioBuffer: wav,
      project: proj,
      cacheDir: tempCacheDir,
      aiClient: budgetClient,
      force: true,
    });
    assert.equal(called, false);
    assert.equal(budgetRes.fallbackUsed, true);
    assert.match(budgetRes.fallbackReason || '', /budget exhausted/i);
  });

  it('flags a script with one missing word cleanly in Audio QA and Preview QA without altering narration or timing', async () => {
    const script = 'Victor Lustig sold the Eiffel Tower in Paris';
    const proj = makeTestProject(script);
    const originalScript = proj.script;
    const originalTiming = cloneJson(proj.timing);

    // Voiceover is missing the word "Eiffel"
    const spokenWords = [
      { word: 'Victor', start: 0.1, end: 0.45 },
      { word: 'Lustig', start: 0.5, end: 0.9 },
      { word: 'sold', start: 1.0, end: 1.3 },
      { word: 'the', start: 1.4, end: 1.6 },
      { word: 'Tower', start: 1.8, end: 2.2 },
      { word: 'in', start: 2.3, end: 2.5 },
      { word: 'Paris', start: 2.6, end: 3.1 },
    ];
    const wav = encodePcm16MonoWav(new Float32Array(16000 * 4), 16000);
    const wavHashBefore = crypto.createHash('sha256').update(wav).digest('hex');

    const mockClient: MinimalTranscribeAiClient = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            text: spokenWords.map((w) => w.word).join(' '),
            words: spokenWords,
          }),
        }),
      },
    };

    const { audioQa } = await runProjectAudioQa(proj, {
      audioBuffer: wav,
      mimeType: 'audio/wav',
      cacheDir: tempCacheDir,
      aiClient: mockClient,
      force: true,
    });

    // Verify missing word detected
    const missingIssues = audioQa.issues.filter((i) => i.code === 'AUDIO_MISSING_WORD');
    assert.equal(missingIssues.length, 1);
    assert.equal(missingIssues[0].expectedWord, 'Eiffel');
    assert.equal(missingIssues[0].severity, 'error');
    assert.ok(audioQa.wordAccuracyPct < 100);

    // Verify narration text, timing, and voice WAV untouched
    assert.equal(proj.script, originalScript);
    assert.deepEqual(proj.timing, originalTiming);
    assert.equal(crypto.createHash('sha256').update(wav).digest('hex'), wavHashBefore);

    // Also verify mispronounced + extra word detection
    const diffReport = compareScriptWithTranscript({
      script: 'Rustic man built tower',
      transcribedWords: [
        { word: 'Lustig', start: 0.1, end: 0.5 },
        { word: 'man', start: 0.6, end: 0.9 },
        { word: 'basically', start: 1.0, end: 1.3 },
        { word: 'built', start: 1.4, end: 1.8 },
        { word: 'tower', start: 1.9, end: 2.4 },
      ],
      modelUsed: getTranscribeModelId(),
    });
    assert.ok(diffReport.issues.some((i) => i.code === 'AUDIO_MISPRONOUNCED_WORD'));
    assert.ok(diffReport.issues.some((i) => i.code === 'AUDIO_EXTRA_WORD'));

    // Verify Preview QA surfaces Audio QA errors in openIssues & nextStepPrompt
    const qaLoopResult = await runPreviewQaLoop(proj, {
      persistToProject: false,
      quiet: true,
      maxIterations: 2,
      visionClient: createMockPreviewVisionClient(),
      sampleFn: async (p, plan) => buildSyntheticPreviewSample(p, plan),
    });

    const surfaced = qaLoopResult.previewQa.openIssues.filter((i) => i.code === 'AUDIO_MISSING_WORD');
    assert.equal(surfaced.length, 1);
    assert.equal(surfaced[0].category, 'audio');
    assert.equal(surfaced[0].source, 'audio_qa');
    assert.ok(qaLoopResult.previewQa.errorCount >= 1);
    assert.equal(qaLoopResult.previewQa.passed, false);
    assert.match(qaLoopResult.previewQa.nextStepPrompt || '', /Tell me what is wrong/i);

    const previewIssues = audioQaIssuesToPreviewIssues(audioQa);
    assert.equal(previewIssues.length, 1);
    assert.equal(previewIssues[0].code, 'AUDIO_MISSING_WORD');
  });

  it('dictates spoken Preview QA feedback via mock transcriber and tracks project budget', async () => {
    const noteAudio = encodePcm16MonoWav(new Float32Array(16000 * 2), 16000);
    const project = makeTestProject('Simple narration script');
    let calls = 0;
    const mockClient: MinimalTranscribeAiClient = {
      models: {
        generateContent: async () => {
          calls++;
          return {
            text: JSON.stringify({
              text: 'In Shot 2 move the lamp post out of center frame and zoom in on Victor.',
              words: [
                { word: 'In', start: 0.1, end: 0.2 },
                { word: 'Shot', start: 0.25, end: 0.5 },
                { word: '2', start: 0.55, end: 0.7 },
              ],
            }),
          };
        },
      },
    };

    const res = await dictateFeedbackAudio({
      audioBuffer: noteAudio,
      mimeType: 'audio/wav',
      project,
      cacheDir: tempCacheDir,
      aiClient: mockClient,
    });

    assert.equal(res.fallbackUsed, false);
    assert.equal(res.cached, false);
    assert.equal(res.text, 'In Shot 2 move the lamp post out of center frame and zoom in on Victor.');
    assert.equal(project.geminiBudgets?.transcribeCalls, 1);
    assert.equal(calls, 1);

    // Second identical audio hits disk cache
    const res2 = await dictateFeedbackAudio({
      audioBuffer: noteAudio,
      mimeType: 'audio/wav',
      project,
      cacheDir: tempCacheDir,
      aiClient: mockClient,
    });
    assert.equal(res2.cached, true);
    assert.equal(calls, 1);
  });
});
