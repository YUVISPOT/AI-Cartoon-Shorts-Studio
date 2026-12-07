import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { compareScriptWithTranscript } from '../src/shared/audioQa';
import type { AudioQaReport, Project } from '../src/shared/types';
import { isRateLimitError, isZeroQuotaError } from './gemini';
import { atomicWriteFile } from './renderer';
import { findRawVoiceFile, projectPaths } from './storage';

const DEFAULT_TRANSCRIBE_CACHE_DIR = path.resolve(process.cwd(), 'data', 'assets', 'transcriptions');
export const DEFAULT_MAX_CHUNK_BYTES = 6 * 1024 * 1024; // 6 MB per chunk (no 12 MB total limit)
export const DEFAULT_CHUNK_DURATION_SEC = 90;
export const DEFAULT_CHUNK_OVERLAP_SEC = 0.5;
export const DEFAULT_TRANSCRIBE_TIMEOUT_MS = 90_000;

export function getTranscribeModelId(): string {
  return process.env.GEMINI_TRANSCRIBE_MODEL?.trim() || 'gemini-3.5-transcribe';
}

export function getLiveTranscribeModelId(): string {
  return process.env.GEMINI_LIVE_TRANSCRIBE_MODEL?.trim() || 'gemini-3.5-transcribe-live';
}

export function getProjectTranscribeBudgetLimit(project?: Project | null, overrideLimit?: number): number {
  if (typeof overrideLimit === 'number' && Number.isFinite(overrideLimit) && overrideLimit >= 0) {
    return Math.round(overrideLimit);
  }
  if (typeof project?.geminiBudgets?.transcribeLimit === 'number' && project.geminiBudgets.transcribeLimit >= 0) {
    return Math.round(project.geminiBudgets.transcribeLimit);
  }
  const fromEnv = Number(process.env.GEMINI_TRANSCRIBE_PROJECT_BUDGET || 30);
  return Number.isFinite(fromEnv) && fromEnv >= 0 ? Math.round(fromEnv) : 30;
}

export function getProjectTranscribeBudgetUsed(project?: Project | null): number {
  const n = project?.geminiBudgets?.transcribeCalls;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

export interface MinimalTranscribeAiClient {
  models: {
    generateContent: (req: any) => Promise<any>;
  };
}

export interface TranscribedWord {
  word: string;
  start: number;
  end: number;
}

export interface AudioChunkSlice {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  overlapSec: number;
  sampleRate: number;
  wavBuffer: Buffer;
  mimeType: string;
}

function getTranscribeAiClient(apiKey: string, timeoutMs = DEFAULT_TRANSCRIBE_TIMEOUT_MS): MinimalTranscribeAiClient {
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      apiVersion: 'v1beta',
      timeout: timeoutMs,
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

/**
 * Encodes mono Float32Array samples into a standard 44-byte RIFF PCM 16-bit WAV buffer.
 */
export function encodePcm16MonoWav(samples: Float32Array, sampleRate = 16000): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM header size
  buf.writeUInt16LE(1, 20); // PCM integer format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] || 0));
    const s = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buf.writeInt16LE(s, 44 + i * 2);
  }
  return buf;
}

/**
 * Fast pure-JS WAV parser for uncompressed PCM16 / Float32 WAV buffers.
 * Returns mono Float32Array samples without requiring a subprocess.
 */
export function parseWavBufferToMono(buf: Buffer): { samples: Float32Array; sampleRate: number } | null {
  if (buf.byteLength < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (bodyStart + chunkSize > buf.byteLength) {
      if (chunkId === 'data') {
        dataOffset = bodyStart;
        dataSize = Math.max(0, buf.byteLength - bodyStart);
      }
      break;
    }
    if (chunkId === 'fmt ' && chunkSize >= 16) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = Math.max(1, buf.readUInt16LE(bodyStart + 2));
      sampleRate = Math.max(8000, buf.readUInt32LE(bodyStart + 4));
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) return null;
  if (audioFormat !== 1 && audioFormat !== 3) return null;
  if (bitsPerSample !== 16 && bitsPerSample !== 32) return null;

  const bytesPerSample = bitsPerSample / 8;
  const frameStride = bytesPerSample * channels;
  const totalFrames = Math.floor(dataSize / frameStride);
  if (totalFrames <= 0) return null;

  const mono = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    const frameBase = dataOffset + i * frameStride;
    for (let ch = 0; ch < channels; ch++) {
      const pos = frameBase + ch * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sum += buf.readFloatLE(pos);
      } else if (bitsPerSample === 16) {
        sum += buf.readInt16LE(pos) / 32768;
      } else {
        sum += buf.readInt32LE(pos) / 2147483648;
      }
    }
    mono[i] = sum / channels;
  }

  return { samples: mono, sampleRate };
}

/**
 * Downsamples or copies mono Float32Array to 16kHz when sampleRate > 16000 so chunks stay compact.
 */
export function resampleMonoTo16k(samples: Float32Array, sampleRate: number): { samples16k: Float32Array; sampleRate: number } {
  if (sampleRate === 16000 || samples.length === 0) {
    return { samples16k: samples, sampleRate };
  }
  const targetRate = 16000;
  const outLen = Math.max(1, Math.round((samples.length * targetRate) / sampleRate));
  const out = new Float32Array(outLen);
  const ratio = samples.length / outLen;
  for (let i = 0; i < outLen; i++) {
    const srcPos = i * ratio;
    const i0 = Math.min(samples.length - 1, Math.floor(srcPos));
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcPos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return { samples16k: out, sampleRate: targetRate };
}

/**
 * Splits mono PCM samples into WAV chunks strictly under maxChunkBytes, with optional overlap
 * so words spanning a cut point can be recovered cleanly.
 */
export function splitMonoFloat32ToWavChunks(
  samples: Float32Array,
  sampleRate = 16000,
  opts?: {
    maxChunkBytes?: number;
    maxChunkDurationSec?: number;
    overlapSec?: number;
  }
): AudioChunkSlice[] {
  const maxChunkBytes = Math.max(32 * 1024, Math.floor(opts?.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES));
  const maxSamplesByBytes = Math.max(1600, Math.floor((maxChunkBytes - 44) / 2));
  const maxSamplesByDuration = Math.max(
    1600,
    Math.floor((opts?.maxChunkDurationSec ?? DEFAULT_CHUNK_DURATION_SEC) * sampleRate)
  );
  const chunkWindowSamples = Math.max(1600, Math.min(maxSamplesByBytes, maxSamplesByDuration));
  const overlapSamplesRaw = Math.max(0, Math.round((opts?.overlapSec ?? DEFAULT_CHUNK_OVERLAP_SEC) * sampleRate));
  const overlapSamples = Math.min(overlapSamplesRaw, Math.floor(chunkWindowSamples * 0.25));

  if (samples.length === 0) {
    return [
      {
        chunkIndex: 0,
        startSec: 0,
        endSec: 0,
        overlapSec: 0,
        sampleRate,
        wavBuffer: encodePcm16MonoWav(new Float32Array(0), sampleRate),
        mimeType: 'audio/wav',
      },
    ];
  }

  const chunks: AudioChunkSlice[] = [];
  let startSample = 0;
  let chunkIndex = 0;
  const stepSamples = Math.max(800, chunkWindowSamples - overlapSamples);

  while (startSample < samples.length) {
    const endSample = Math.min(samples.length, startSample + chunkWindowSamples);
    const slice = samples.subarray(startSample, endSample);
    const wavBuffer = encodePcm16MonoWav(slice, sampleRate);
    chunks.push({
      chunkIndex,
      startSec: Number((startSample / sampleRate).toFixed(4)),
      endSec: Number((endSample / sampleRate).toFixed(4)),
      overlapSec: chunkIndex > 0 ? Number((overlapSamples / sampleRate).toFixed(4)) : 0,
      sampleRate,
      wavBuffer,
      mimeType: 'audio/wav',
    });
    if (endSample >= samples.length) break;
    startSample += stepSamples;
    chunkIndex++;
  }

  return chunks;
}

/**
 * Merges per-chunk word lists into a single continuous, strictly monotonic timeline,
 * shifting chunk-relative timestamps to global stream seconds and deduplicating overlap edges.
 */
export function mergeChunkTranscriptWords(
  chunkResults: Array<{
    startSec: number;
    endSec: number;
    overlapSec?: number;
    words: TranscribedWord[];
  }>
): TranscribedWord[] {
  const merged: TranscribedWord[] = [];
  let cursorSec = 0;

  for (let cIdx = 0; cIdx < chunkResults.length; cIdx++) {
    const chunk = chunkResults[cIdx];
    const chunkSpan = Math.max(0.05, chunk.endSec - chunk.startSec);
    const overlapEdgeSec = chunk.startSec + Math.max(0, chunk.overlapSec || 0) + 0.15;

    for (const raw of chunk.words || []) {
      const wordText = String(raw.word || '').trim();
      if (!wordText) continue;

      // Normalize word timings: if chunk returned relative 0..span, offset by chunk.startSec;
      // if mock returned already-global timestamp well above chunkSpan and near chunk.startSec, honor it cleanly.
      const rStart = Number.isFinite(raw.start) ? Number(raw.start) : 0;
      const rEnd = Number.isFinite(raw.end) ? Number(raw.end) : rStart + 0.25;
      const looksAlreadyGlobal = cIdx > 0 && rStart >= chunk.startSec - 0.25 && rStart > chunkSpan + 0.25;

      const absStartRaw = looksAlreadyGlobal ? rStart : chunk.startSec + Math.max(0, rStart);
      const absEndRaw = looksAlreadyGlobal ? rEnd : chunk.startSec + Math.max(0, rEnd);

      // Deduplicate boundary overlap repeat if normalized token matches tail of previous chunk
      if (merged.length > 0 && absStartRaw <= overlapEdgeSec) {
        const last = merged[merged.length - 1];
        const normPrev = last.word.toLowerCase().replace(/[^a-z0-9]/g, '');
        const normCur = wordText.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (normPrev && normPrev === normCur && absStartRaw <= last.end + 0.35) {
          continue;
        }
      }

      const start = Number(Math.max(cursorSec, absStartRaw).toFixed(3));
      const end = Number(Math.max(start + 0.02, absEndRaw).toFixed(3));
      cursorSec = end;
      merged.push({ word: wordText, start, end });
    }
  }

  return merged;
}

export type TranscribeTaskKind = 'align' | 'audio_qa' | 'dictate';

export interface TranscribeAudioBufferOptions {
  task: TranscribeTaskKind;
  audioBuffer: Buffer;
  mimeType?: string;
  mono16kHint?: Float32Array;
  durationSecHint?: number;
  scriptHint?: string;
  project?: Project | null;
  projectId?: string;
  budgetLimit?: number;
  maxChunkBytes?: number;
  maxChunkDurationSec?: number;
  overlapSec?: number;
  timeoutMs?: number;
  cacheDir?: string;
  force?: boolean;
  aiClient?: MinimalTranscribeAiClient | null;
  disableEnvKey?: boolean;
}

export interface TranscribeAudioResult {
  text: string;
  words: TranscribedWord[];
  chunksProcessed: number;
  audioByteLength: number;
  modelUsed: string;
  cached: boolean;
  fallbackUsed: boolean;
  fallbackReason?: string;
  geminiCallsMade: number;
  budgetUsed: number;
  budgetLimit: number;
}

function computeTranscribeCacheHash(params: {
  task: TranscribeTaskKind;
  modelUsed: string;
  audioBuffer: Buffer;
  scriptHint?: string;
  maxChunkBytes: number;
  maxChunkDurationSec: number;
}): string {
  const audioSha = crypto.createHash('sha256').update(params.audioBuffer).digest('hex');
  const scriptSha =
    params.task === 'align' && params.scriptHint
      ? crypto.createHash('sha256').update(params.scriptHint.trim()).digest('hex').slice(0, 16)
      : '';
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        task: params.task,
        model: params.modelUsed,
        audioSha,
        scriptSha,
        maxChunkBytes: params.maxChunkBytes,
        maxChunkDurationSec: params.maxChunkDurationSec,
      })
    )
    .digest('hex')
    .slice(0, 24);
}

interface CachedTranscribeRecord {
  hash: string;
  task: TranscribeTaskKind;
  modelUsed: string;
  text: string;
  words: TranscribedWord[];
  chunksProcessed: number;
  audioByteLength: number;
  createdAt: string;
}

function buildTranscriptionPrompt(params: {
  task: TranscribeTaskKind;
  chunkIndex: number;
  totalChunks: number;
  chunkDurationSec: number;
  scriptHint?: string;
}): string {
  if (params.task === 'audio_qa') {
    return [
      `Verbatim speech-to-text transcription for Audio QA (chunk ${params.chunkIndex + 1} of ${params.totalChunks}, duration ${params.chunkDurationSec.toFixed(2)}s).`,
      'Transcribe EVERY spoken word and audible filler exactly as spoken.',
      'Do NOT autocorrect mispronounced words, do NOT insert missing words from memory, and do NOT omit extra spoken words.',
      'Return strict JSON matching { "text": string, "words": [{ "word": string, "start": number, "end": number }] } with timestamps in seconds relative to the start of THIS chunk.',
    ].join(' ');
  }
  if (params.task === 'dictate') {
    return [
      `Transcribe this spoken QA feedback note accurately (duration ${params.chunkDurationSec.toFixed(2)}s).`,
      'Preserve specific shot numbers, character names, props, and camera terms clearly with natural punctuation.',
      'Return strict JSON matching { "text": string, "words": [{ "word": string, "start": number, "end": number }] }.',
    ].join(' ');
  }
  return [
    `Align spoken narration in chunk ${params.chunkIndex + 1}/${params.totalChunks} (chunk duration ${params.chunkDurationSec.toFixed(2)}s).`,
    'Return JSON { "text": string, "words": [{ "word": string, "start": number, "end": number }] } with word timestamps in seconds relative to THIS chunk start.',
    params.scriptHint ? `\nREFERENCE SCRIPT:\n${params.scriptHint}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function parseGeminiTranscriptResponse(rawText: string, chunkDurationSec: number): { text: string; words: TranscribedWord[] } {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  if (!cleaned) return { text: '', words: [] };
  try {
    const parsed = JSON.parse(cleaned) as {
      text?: string;
      words?: Array<{ word?: string; start?: number; end?: number }>;
    };
    const words: TranscribedWord[] = Array.isArray(parsed.words)
      ? parsed.words
          .filter((w) => typeof w?.word === 'string' && w.word.trim().length > 0)
          .map((w, idx, arr) => {
            const fallbackStep = chunkDurationSec / Math.max(1, arr.length);
            const s = typeof w.start === 'number' && Number.isFinite(w.start) ? Math.max(0, w.start) : idx * fallbackStep;
            const e =
              typeof w.end === 'number' && Number.isFinite(w.end)
                ? Math.max(s + 0.02, w.end)
                : Math.max(s + 0.02, (idx + 1) * fallbackStep);
            return { word: String(w.word).trim(), start: s, end: e };
          })
      : [];
    const text =
      (typeof parsed.text === 'string' && parsed.text.trim()) || words.map((w) => w.word).join(' ');
    if (words.length === 0 && text) {
      const tokens = text.split(/\s+/).filter(Boolean);
      const step = chunkDurationSec / Math.max(1, tokens.length);
      return {
        text,
        words: tokens.map((word, idx) => ({
          word,
          start: Number((idx * step).toFixed(3)),
          end: Number(((idx + 1) * step).toFixed(3)),
        })),
      };
    }
    return { text, words };
  } catch {
    // Plain text fallback if model responded without JSON wrapper
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    const step = chunkDurationSec / Math.max(1, tokens.length);
    return {
      text: cleaned,
      words: tokens.map((word, idx) => ({
        word,
        start: Number((idx * step).toFixed(3)),
        end: Number(((idx + 1) * step).toFixed(3)),
      })),
    };
  }
}

/**
 * Transcribes arbitrary-length audio by chunking into <= maxChunkBytes WAV segments
 * (no 12 MB ceiling), reading GEMINI_TRANSCRIBE_MODEL from env, caching by SHA-256 hash,
 * and falling back safely on missing keys, free-tier limits, or exhausted budgets.
 */
export async function transcribeAudioBufferChunked(
  opts: TranscribeAudioBufferOptions
): Promise<TranscribeAudioResult> {
  const modelUsed = getTranscribeModelId();
  const maxChunkBytes = Math.max(32 * 1024, Math.floor(opts.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES));
  const maxChunkDurationSec = opts.maxChunkDurationSec ?? DEFAULT_CHUNK_DURATION_SEC;
  const overlapSec = opts.overlapSec ?? DEFAULT_CHUNK_OVERLAP_SEC;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TRANSCRIBE_TIMEOUT_MS;
  const cacheDir = opts.cacheDir || DEFAULT_TRANSCRIBE_CACHE_DIR;

  const budgetLimit = getProjectTranscribeBudgetLimit(opts.project, opts.budgetLimit);
  let budgetUsed = getProjectTranscribeBudgetUsed(opts.project);

  const cacheHash = computeTranscribeCacheHash({
    task: opts.task,
    modelUsed,
    audioBuffer: opts.audioBuffer,
    scriptHint: opts.scriptHint,
    maxChunkBytes,
    maxChunkDurationSec,
  });
  const cachePath = path.join(cacheDir, `${cacheHash}.json`);

  if (!opts.force) {
    try {
      const raw = await fs.readFile(cachePath, 'utf8');
      const cached = JSON.parse(raw) as CachedTranscribeRecord;
      if (cached && Array.isArray(cached.words)) {
        return {
          text: cached.text || cached.words.map((w) => w.word).join(' '),
          words: cached.words,
          chunksProcessed: cached.chunksProcessed || 1,
          audioByteLength: opts.audioBuffer.byteLength,
          modelUsed: cached.modelUsed || modelUsed,
          cached: true,
          fallbackUsed: false,
          geminiCallsMade: 0,
          budgetUsed,
          budgetLimit,
        };
      }
    } catch {
      // Cache miss
    }
  }

  // Prepare audio chunks so total file size is never capped at 12 MB
  let chunks: Array<{
    chunkIndex: number;
    startSec: number;
    endSec: number;
    overlapSec: number;
    dataBuffer: Buffer;
    mimeType: string;
  }> = [];

  if (opts.mono16kHint && opts.mono16kHint.length > 0) {
    chunks = splitMonoFloat32ToWavChunks(opts.mono16kHint, 16000, {
      maxChunkBytes,
      maxChunkDurationSec,
      overlapSec,
    }).map((c) => ({
      chunkIndex: c.chunkIndex,
      startSec: c.startSec,
      endSec: c.endSec,
      overlapSec: c.overlapSec,
      dataBuffer: c.wavBuffer,
      mimeType: c.mimeType,
    }));
  } else {
    const parsedWav = parseWavBufferToMono(opts.audioBuffer);
    if (parsedWav) {
      const { samples16k, sampleRate } = resampleMonoTo16k(parsedWav.samples, parsedWav.sampleRate);
      chunks = splitMonoFloat32ToWavChunks(samples16k, sampleRate, {
        maxChunkBytes,
        maxChunkDurationSec,
        overlapSec,
      }).map((c) => ({
        chunkIndex: c.chunkIndex,
        startSec: c.startSec,
        endSec: c.endSec,
        overlapSec: c.overlapSec,
        dataBuffer: c.wavBuffer,
        mimeType: c.mimeType,
      }));
    } else if (opts.audioBuffer.byteLength <= maxChunkBytes) {
      const dur = Math.max(0.5, opts.durationSecHint ?? 10);
      chunks = [
        {
          chunkIndex: 0,
          startSec: 0,
          endSec: dur,
          overlapSec: 0,
          dataBuffer: opts.audioBuffer,
          mimeType: opts.mimeType || 'audio/wav',
        },
      ];
    } else {
      // Compressed or raw non-WAV audio larger than maxChunkBytes: split into fixed byte windows only if needed
      const approxTotalDur = Math.max(10, opts.durationSecHint ?? Math.round(opts.audioBuffer.byteLength / 16000));
      const sliceSize = maxChunkBytes;
      const totalSlices = Math.ceil(opts.audioBuffer.byteLength / sliceSize);
      const secPerSlice = approxTotalDur / totalSlices;
      for (let i = 0; i < totalSlices; i++) {
        const bufSlice = opts.audioBuffer.subarray(i * sliceSize, (i + 1) * sliceSize);
        chunks.push({
          chunkIndex: i,
          startSec: Number((i * secPerSlice).toFixed(4)),
          endSec: Number(((i + 1) * secPerSlice).toFixed(4)),
          overlapSec: 0,
          dataBuffer: bufSlice,
          mimeType: opts.mimeType || 'audio/mp3',
        });
      }
    }
  }

  const apiKey = opts.disableEnvKey ? '' : process.env.GEMINI_API_KEY?.trim() || '';
  const hasRealOrMockClient = Boolean(opts.aiClient) || (Boolean(apiKey) && apiKey !== 'MY_GEMINI_API_KEY');

  if (!hasRealOrMockClient) {
    return {
      text: '',
      words: [],
      chunksProcessed: chunks.length,
      audioByteLength: opts.audioBuffer.byteLength,
      modelUsed,
      cached: false,
      fallbackUsed: true,
      fallbackReason: 'GEMINI_API_KEY is not configured; using local fallback.',
      geminiCallsMade: 0,
      budgetUsed,
      budgetLimit,
    };
  }

  if (budgetUsed + chunks.length > budgetLimit) {
    return {
      text: '',
      words: [],
      chunksProcessed: chunks.length,
      audioByteLength: opts.audioBuffer.byteLength,
      modelUsed,
      cached: false,
      fallbackUsed: true,
      fallbackReason: `Transcription budget exhausted (${budgetUsed}/${budgetLimit} calls used).`,
      geminiCallsMade: 0,
      budgetUsed,
      budgetLimit,
    };
  }

  const client = opts.aiClient || getTranscribeAiClient(apiKey, timeoutMs);
  const perChunkResults: Array<{
    startSec: number;
    endSec: number;
    overlapSec?: number;
    words: TranscribedWord[];
  }> = [];
  const textParts: string[] = [];
  let callsMade = 0;

  try {
    for (const chunk of chunks) {
      const chunkDur = Math.max(0.1, chunk.endSec - chunk.startSec);
      const prompt = buildTranscriptionPrompt({
        task: opts.task,
        chunkIndex: chunk.chunkIndex,
        totalChunks: chunks.length,
        chunkDurationSec: chunkDur,
        scriptHint: opts.scriptHint,
      });

      callsMade++;
      const resp = await client.models.generateContent({
        model: modelUsed,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: chunk.mimeType,
                  data: chunk.dataBuffer.toString('base64'),
                },
              },
              { text: prompt },
            ],
          },
        ],
      });

      const parsed = parseGeminiTranscriptResponse(resp?.text || '', chunkDur);
      if (parsed.text) textParts.push(parsed.text);
      perChunkResults.push({
        startSec: chunk.startSec,
        endSec: chunk.endSec,
        overlapSec: chunk.overlapSec,
        words: parsed.words,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const reason = isZeroQuotaError(err)
      ? 'Gemini transcription free-tier quota limit is 0; using local fallback.'
      : isRateLimitError(err)
        ? `Gemini transcription rate limit reached: ${msg}`
        : `Gemini transcription error: ${msg}`;
    return {
      text: '',
      words: [],
      chunksProcessed: chunks.length,
      audioByteLength: opts.audioBuffer.byteLength,
      modelUsed,
      cached: false,
      fallbackUsed: true,
      fallbackReason: reason,
      geminiCallsMade: 0,
      budgetUsed,
      budgetLimit,
    };
  }

  budgetUsed += callsMade;
  if (opts.project) {
    opts.project.geminiBudgets = {
      ...(opts.project.geminiBudgets || {}),
      transcribeCalls: budgetUsed,
      transcribeLimit: budgetLimit,
    };
  }

  const mergedWords = mergeChunkTranscriptWords(perChunkResults);
  const finalText = textParts.join(' ').replace(/\s+/g, ' ').trim() || mergedWords.map((w) => w.word).join(' ');

  const cacheRecord: CachedTranscribeRecord = {
    hash: cacheHash,
    task: opts.task,
    modelUsed,
    text: finalText,
    words: mergedWords,
    chunksProcessed: chunks.length,
    audioByteLength: opts.audioBuffer.byteLength,
    createdAt: new Date().toISOString(),
  };
  await fs.mkdir(cacheDir, { recursive: true });
  await atomicWriteFile(cachePath, JSON.stringify(cacheRecord, null, 2));

  return {
    text: finalText,
    words: mergedWords,
    chunksProcessed: chunks.length,
    audioByteLength: opts.audioBuffer.byteLength,
    modelUsed,
    cached: false,
    fallbackUsed: false,
    geminiCallsMade: callsMade,
    budgetUsed,
    budgetLimit,
  };
}

/**
 * Runs Audio QA on a project's voiceover (or provided audio buffer) without altering
 * narration text, word/phrase timing, or voiceover files.
 */
export async function runProjectAudioQa(
  project: Project,
  opts?: {
    audioBuffer?: Buffer;
    mimeType?: string;
    mono16kHint?: Float32Array;
    force?: boolean;
    budgetLimit?: number;
    maxChunkBytes?: number;
    maxChunkDurationSec?: number;
    cacheDir?: string;
    aiClient?: MinimalTranscribeAiClient | null;
    disableEnvKey?: boolean;
  }
): Promise<{ project: Project; audioQa: AudioQaReport }> {
  let audioBuf = opts?.audioBuffer || null;
  let mimeType = opts?.mimeType || 'audio/wav';

  let mono16kHint = opts?.mono16kHint;
  if (!audioBuf) {
    const rawVoice = await findRawVoiceFile(project.id);
    const paths = projectPaths(project.id);
    const candidate = rawVoice || paths.voiceWav;
    try {
      audioBuf = await fs.readFile(candidate);
      if (candidate.toLowerCase().endsWith('.mp3')) mimeType = 'audio/mp3';
      else if (candidate.toLowerCase().endsWith('.m4a')) mimeType = 'audio/mp4';
      else if (candidate.toLowerCase().endsWith('.webm')) mimeType = 'audio/webm';
      if (!mono16kHint && !parseWavBufferToMono(audioBuf)) {
        try {
          const { decodeAudioWithFfmpeg } = await import('./audioSynth');
          const decoded = await decodeAudioWithFfmpeg(candidate);
          mono16kHint = decoded.mono16k;
        } catch {
          // Proceed with raw byte splitting fallback if ffmpeg is unavailable
        }
      }
    } catch {
      audioBuf = null;
    }
  }

  if (!audioBuf || audioBuf.byteLength === 0) {
    const emptyReport: AudioQaReport = {
      checkedAt: new Date().toISOString(),
      modelUsed: getTranscribeModelId(),
      cached: false,
      fallbackUsed: true,
      fallbackReason: 'No recorded or synthesized voiceover audio available yet for Audio QA.',
      chunksProcessed: 0,
      audioByteLength: 0,
      transcriptText: '',
      transcribedWords: [],
      expectedWordCount: (project.script || '').trim().split(/\s+/).filter(Boolean).length,
      transcribedWordCount: 0,
      wordAccuracyPct: 0,
      diffs: [],
      issues: [],
    };
    project.audioQa = emptyReport;
    return { project, audioQa: emptyReport };
  }

  const tr = await transcribeAudioBufferChunked({
    task: 'audio_qa',
    audioBuffer: audioBuf,
    mimeType,
    mono16kHint,
    durationSecHint: project.audio?.voiceDurationSec || project.timing?.duration,
    project,
    projectId: project.id,
    budgetLimit: opts?.budgetLimit,
    maxChunkBytes: opts?.maxChunkBytes,
    maxChunkDurationSec: opts?.maxChunkDurationSec,
    force: opts?.force,
    cacheDir: opts?.cacheDir,
    aiClient: opts?.aiClient,
    disableEnvKey: opts?.disableEnvKey,
  });

  if (tr.fallbackUsed) {
    // Graceful non-destructive fallback when key/quota/budget is unavailable
    const timedWords = (project.timing?.words || []).map((w) => ({
      word: w.word,
      start: w.start,
      end: w.end,
    }));
    const report = compareScriptWithTranscript({
      script: project.script || '',
      transcribedWords: timedWords,
      transcriptText: timedWords.map((w) => w.word).join(' '),
      timing: project.timing,
      shotPlan: project.shotPlan,
      modelUsed: tr.modelUsed,
      cached: false,
      fallbackUsed: true,
      fallbackReason: tr.fallbackReason,
      chunksProcessed: tr.chunksProcessed,
      audioByteLength: tr.audioByteLength,
    });
    project.audioQa = report;
    return { project, audioQa: report };
  }

  const report = compareScriptWithTranscript({
    script: project.script || '',
    transcribedWords: tr.words,
    transcriptText: tr.text,
    timing: project.timing,
    shotPlan: project.shotPlan,
    modelUsed: tr.modelUsed,
    cached: tr.cached,
    fallbackUsed: false,
    chunksProcessed: tr.chunksProcessed,
    audioByteLength: tr.audioByteLength,
  });
  project.audioQa = report;
  return { project, audioQa: report };
}

/**
 * Transcribes a spoken Preview QA voice feedback note for "Tell me what is wrong".
 */
export async function dictateFeedbackAudio(opts: {
  audioBuffer: Buffer;
  mimeType?: string;
  project?: Project | null;
  budgetLimit?: number;
  cacheDir?: string;
  aiClient?: MinimalTranscribeAiClient | null;
  disableEnvKey?: boolean;
}): Promise<{
  text: string;
  modelUsed: string;
  cached: boolean;
  fallbackUsed: boolean;
  fallbackReason?: string;
  budgetUsed: number;
  budgetLimit: number;
}> {
  const res = await transcribeAudioBufferChunked({
    task: 'dictate',
    audioBuffer: opts.audioBuffer,
    mimeType: opts.mimeType || 'audio/webm',
    project: opts.project,
    budgetLimit: opts.budgetLimit,
    cacheDir: opts.cacheDir,
    aiClient: opts.aiClient,
    disableEnvKey: opts.disableEnvKey,
  });

  return {
    text: res.text.trim(),
    modelUsed: res.modelUsed,
    cached: res.cached,
    fallbackUsed: res.fallbackUsed,
    ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}),
    budgetUsed: res.budgetUsed,
    budgetLimit: res.budgetLimit,
  };
}
