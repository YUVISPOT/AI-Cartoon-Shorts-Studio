import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from '@google/genai';
import { CHARACTER_CATALOG, hydrateCharacterFromAi, type AiCharacterAppearance } from '../src/engine/cast';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import {
  isPlaceholderCharacterList,
  resolveActorCharacterId,
  sanitizeShotPlan,
  sanitizeShotSpec,
} from '../src/engine/sceneSanitizer';
import {
  analyzeScriptSentences,
  ensurePlanCompleteness,
  mergeVisualAnalyses,
  recommendBiomeFromScript,
  repairShotWithVisualAnalysis,
  validateShotVisualCompleteness,
} from '../src/engine/sceneValidation';
import { buildVisualReferencePromptBlock } from '../src/engine/researchGrounding';
import type {
  CharacterDef,
  CrowdFormationSpec,
  EnvironmentBiome,
  PhraseTiming,
  ResearchReport,
  SceneObjectPlacement,
  SentenceVisualAnalysis,
  ShotActorPlacement,
  ShotPlan,
  ShotSfxCue,
  ShotSpec,
  StoryIdea,
  TimingSummary,
  VisualReferencePack,
} from '../src/shared/types';
import { formatQaLessonsPromptBlock, getTopQaLessons } from './qaLessons';

export async function buildLearnedQaLessonsSection(
  limit = 8,
  lessonsPath?: string
): Promise<string> {
  const lessons = await getTopQaLessons(limit, lessonsPath);
  return formatQaLessonsPromptBlock(lessons);
}

export function sanitizeApiKey(raw?: string): string {
  if (typeof raw !== 'string') return '';
  let key = raw.replace(/[\0\r\n]/g, '').trim();
  const stripMatchingQuotes = (value: string): string => {
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      return value.slice(1, -1).trim();
    }
    return value;
  };
  key = stripMatchingQuotes(key);
  if (/^GEMINI_API_KEY\s*=/i.test(key)) {
    key = stripMatchingQuotes(key.replace(/^GEMINI_API_KEY\s*=/i, '').trim());
  }
  if (/^Bearer\s+/i.test(key)) {
    key = stripMatchingQuotes(key.replace(/^Bearer\s+/i, '').trim());
  }
  return key;
}

export function getAiClient(
  apiVersion = 'v1beta',
  options?: { timeoutMs?: number }
): GoogleGenAI {
  const apiKey = sanitizeApiKey(process.env.GEMINI_API_KEY);
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in the Settings > Secrets panel (or .env) to run AI generation.'
    ) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  const timeout = Math.max(10_000, Math.min(300_000, options?.timeoutMs ?? 22_000));
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      apiVersion,
      timeout,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface ParsedGeminiJson<T> {
  data: T | null;
  rawText: string;
  finishReason?: string;
  blockReason?: string;
}

export function extractResponseText(response: GenerateContentResponse): string {
  const direct = typeof response.text === 'string' ? response.text.trim() : '';
  if (direct) return direct;
  const parts = response.candidates?.[0]?.content?.parts || [];
  const joined = parts
    .filter((p) => !(p as { thought?: boolean }).thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();
  return joined;
}

export function parseJsonFromGeminiResponse<T>(response: GenerateContentResponse): ParsedGeminiJson<T> {
  const finishReason = response.candidates?.[0]?.finishReason;
  const blockReason = response.promptFeedback?.blockReason;
  const rawText = extractResponseText(response);
  if (!rawText) {
    return { data: null, rawText: '', finishReason, blockReason };
  }

  const stripped = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return { data: JSON.parse(stripped) as T, rawText, finishReason, blockReason };
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return {
          data: JSON.parse(stripped.slice(start, end + 1)) as T,
          rawText,
          finishReason,
          blockReason,
        };
      } catch {
        // fall through
      }
    }
    return { data: null, rawText, finishReason, blockReason };
  }
}

export function isAuthError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) return true;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  return (
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    lower.includes('api key not valid') ||
    lower.includes('api key expired') ||
    lower.includes('invalid authentication credentials')
  );
}

export function formatGeminiAuthError(err: unknown): Error & { status?: number } {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const rawStatus = (err as { status?: number } | null)?.status;

  if (
    msg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') ||
    (lower.includes('api key not valid') && msg.includes('UNAUTHENTICATED'))
  ) {
    const out = new Error(
      'Gemini API authentication failed (401 ACCESS_TOKEN_TYPE_UNSUPPORTED): generativelanguage.googleapis.com rejected the active GEMINI_API_KEY. If your key starts with "AQ.", change its Google Cloud API restriction from "Gemini API" to "Generative Language API", or replace it with a valid Gemini Developer API key in Settings > Secrets (not a Vertex-only Express key or OAuth token).'
    ) as Error & { status?: number };
    out.status = 401;
    return out;
  }

  if (
    rawStatus === 401 ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('API_KEY_INVALID') ||
    lower.includes('api key not valid') ||
    lower.includes('api key expired') ||
    lower.includes('invalid authentication credentials')
  ) {
    const out = new Error(
      'Gemini API key is invalid or unauthorized. Verify GEMINI_API_KEY in Settings > Secrets is an active Gemini Developer API key enabled for Generative Language API.'
    ) as Error & { status?: number };
    out.status = 401;
    return out;
  }

  if (rawStatus === 403 || msg.includes('PERMISSION_DENIED')) {
    const out = new Error(
      'Gemini API permission denied (403). Ensure the Generative Language API is enabled for your API key in Settings > Secrets.'
    ) as Error & { status?: number };
    out.status = 403;
    return out;
  }

  const out = new Error(msg || 'Gemini API authentication error.') as Error & { status?: number };
  out.status = rawStatus || 401;
  return out;
}

function isFatalGeminiError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    isAuthError(err) ||
    status === 404 ||
    msg.includes('GEMINI_API_KEY is not configured') ||
    msg.includes('NOT_FOUND')
  );
}

export function isTransientUnavailableError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 502 || status === 503 || status === 504 || status === 408) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('"status":"unavailable"') ||
    msg.includes('status": "unavailable"') ||
    msg.includes('currently experiencing high demand') ||
    msg.includes('service unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset')
  );
}

export function isRateLimitError(err: unknown): boolean {
  if ((err as { status?: number } | null)?.status === 429) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('resource_exhausted') ||
    msg.includes('rate exceeded') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('too many requests')
  );
}

export function isZeroQuotaError(err: unknown): boolean {
  if (!isRateLimitError(err)) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    /limit:\s*0\b/.test(msg) ||
    /"limit"\s*:\s*0\b/.test(msg) ||
    msg.includes('free_tier_requests') ||
    msg.includes('free_tier_input_token_count') ||
    msg.includes('per day limit exceeded') ||
    msg.includes('requires a paid')
  );
}

export function parseRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const match =
    msg.match(/retry\s*(?:in|after)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|s)\b/i) ||
    msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)(ms|s)"/i);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const ms = match[2].toLowerCase() === 'ms' ? val : val * 1000;
  return Math.max(1000, Math.min(15000, Math.round(ms)));
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const MIN_GEMINI_SPACING_MS = 500;
let geminiQueueTail: Promise<void> = Promise.resolve();
let geminiNextAllowedAt = 0;

function scheduleGeminiCall<T>(task: () => Promise<T>): Promise<T> {
  const run = geminiQueueTail.then(async () => {
    const waitMs = geminiNextAllowedAt - Date.now();
    if (waitMs > 0) {
      await delay(waitMs);
    }
    geminiNextAllowedAt = Date.now() + MIN_GEMINI_SPACING_MS;
    return task();
  });
  geminiQueueTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

const DEFAULT_TEXT_RETRY_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite',
];

export interface GeminiRetryOptions {
  maxAttempts?: number;
  maxNonRateLimitAttempts?: number;
  models?: string[];
  pacing?: boolean;
}

const unavailableModelUntil = new Map<string, number>();

export async function withGeminiRetry<T>(
  operationName: string,
  fn: (attempt: number, model: string) => Promise<T>,
  options: number | GeminiRetryOptions = {}
): Promise<T> {
  const opts: GeminiRetryOptions =
    typeof options === 'number' ? { maxAttempts: options, maxNonRateLimitAttempts: options } : options;
  const rawModels = opts.models?.length ? opts.models : DEFAULT_TEXT_RETRY_MODELS;
  const now = Date.now();
  const readyModels = rawModels.filter((m) => (unavailableModelUntil.get(m) ?? 0) <= now);
  const models = readyModels.length > 0 ? readyModels : Array.from(new Set(rawModels));
  const maxAttempts = Math.min(opts.maxAttempts ?? models.length, models.length);
  const maxNonRateLimitAttempts = opts.maxNonRateLimitAttempts ?? Math.min(2, maxAttempts);
  const usePacing = opts.pacing !== false;

  let lastErr: unknown;
  let nonRateLimitFailures = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const model = models[Math.min(attempt - 1, models.length - 1)];
    if (attempt > 1 && (unavailableModelUntil.get(model) ?? 0) > Date.now() && readyModels.length > 0) {
      continue;
    }
    try {
      const result = await (usePacing ? scheduleGeminiCall(() => fn(attempt, model)) : fn(attempt, model));
      unavailableModelUntil.delete(model);
      return result;
    } catch (err) {
      lastErr = err;
      if (isFatalGeminiError(err)) {
        break;
      }
      const rateLimited = isRateLimitError(err);
      const transientUnavailable = isTransientUnavailableError(err);
      if (transientUnavailable) {
        unavailableModelUntil.set(model, Date.now() + 90_000);
      }
      const hasNextDistinctModel = models.slice(attempt).some((m) => m !== model);
      if (rateLimited && isZeroQuotaError(err)) {
        if (!hasNextDistinctModel) {
          break;
        }
      }
      if (!rateLimited) {
        if (transientUnavailable && hasNextDistinctModel) {
          // Jump immediately to backup models without counting duplicate attempts against nonRateLimitFailures
        } else {
          nonRateLimitFailures++;
          if (nonRateLimitFailures >= maxNonRateLimitAttempts) {
            break;
          }
        }
      }
      if (attempt === maxAttempts) {
        break;
      }
      const hintedMs = rateLimited ? parseRetryDelayMs(err) : null;
      const backoffMs = rateLimited
        ? hintedMs ?? Math.min(12000, 2200 * Math.pow(2, attempt - 1) + Math.round(Math.random() * 450))
        : transientUnavailable
          ? 250
          : 900 * attempt;
      if (rateLimited) {
        geminiNextAllowedAt = Math.max(geminiNextAllowedAt, Date.now() + backoffMs);
      } else {
        await delay(backoffMs);
      }
    }
  }

  if (isAuthError(lastErr)) {
    throw formatGeminiAuthError(lastErr);
  }

  if (isZeroQuotaError(lastErr)) {
    const quotaErr = new Error(
      'Gemini quota unavailable on the current API key (limit: 0). Select a paid-tier API key in Settings > Secrets to enable this model.'
    ) as Error & { status?: number; isQuotaZero?: boolean };
    quotaErr.status = 429;
    quotaErr.isQuotaZero = true;
    throw quotaErr;
  }

  if (isRateLimitError(lastErr)) {
    const rateErr = new Error(
      'Gemini API rate limit / quota exceeded. Please wait a few seconds and try again.'
    ) as Error & { status?: number };
    rateErr.status = 429;
    throw rateErr;
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  const out = new Error(msg || `${operationName} failed after ${maxAttempts} attempts.`) as Error & { status?: number };
  const lastStatus = (lastErr as { status?: number } | null)?.status;
  if (typeof lastStatus === 'number' && lastStatus >= 400 && lastStatus < 600) {
    out.status = lastStatus;
  }
  throw out;
}

export async function generateIdeas(params: {
  topic?: string;
  genre?: string;
  targetDurationSec?: number;
}): Promise<StoryIdea[]> {
  const ai = getAiClient();
  const dur = Math.max(15, Math.min(90, params.targetDurationSec || 42));
  const topicHint = params.topic?.trim()
    ? `Focus on or spin off from this user theme/topic: "${params.topic.trim()}".`
    : 'Cover diverse eras and themes: unsung historical feats, folklore twists, clever animals, impossible engineering, everyday kindness, or comic rivalries.';
  const genreHint = params.genre?.trim() ? `Preferred genre tone: ${params.genre.trim()}.` : '';

  const parsed = await withGeminiRetry('generateIdeas', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are a veteran cartoon shorts director creating vertical 9:16 animated shorts (${dur}s runtime, YouTube Shorts / Reels / TikTok).
Generate 10 distinct, visually vivid cartoon short story ideas.
${topicHint}
${genreHint}

Rules for every idea:
1. Built around a physical action, clear goal, obstacle, reversal/twist, and emotional payoff that reads visually in 3D cartoon animation.
2. Target duration around ${dur} seconds (~${Math.round(dur * 3.1)} spoken words).
3. Include a punchy 1-sentence hookLine (under 18 words) that pulls viewers in during seconds 0–3.
4. Include 3-4 specific visualMoments (concrete physical props, camera reveals, or character actions).
5. Classify historicalStatus honestly ("Documented History", "Disputed Account", "Folklore", or "Original Fiction").`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            ideas: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  title: { type: Type.STRING },
                  premise: { type: Type.STRING },
                  genre: { type: Type.STRING },
                  targetDurationSec: { type: Type.NUMBER },
                  hookLine: { type: Type.STRING },
                  twist: { type: Type.STRING },
                  visualMoments: { type: Type.ARRAY, items: { type: Type.STRING } },
                  historicalStatus: {
                    type: Type.STRING,
                    enum: ['Documented History', 'Disputed Account', 'Folklore', 'Original Fiction'],
                  },
                },
                required: ['id', 'title', 'premise', 'genre', 'targetDurationSec', 'hookLine', 'twist', 'visualMoments', 'historicalStatus'],
              },
            },
          },
          required: ['ideas'],
        },
      },
    });

    const out = parseJsonFromGeminiResponse<{ ideas?: StoryIdea[] }>(response);
    if (!out.data?.ideas?.length) {
      const reason = out.blockReason || out.finishReason || 'empty response';
      throw new Error(`Gemini returned an empty idea list (${reason}). Please try again.`);
    }
    return out.data.ideas;
  });

  return parsed.slice(0, 10).map((idea, idx) => ({
    ...idea,
    id: idea.id || `idea-${Date.now()}-${idx}`,
    targetDurationSec: Math.round(idea.targetDurationSec || dur),
  }));
}

export async function generateScript(params: {
  idea: StoryIdea;
  targetDurationSec: number;
  voicePaceWps?: number;
  focusNote?: string;
}): Promise<{ script: string; visualPlanSummary: string; recommendedBiome: EnvironmentBiome }> {
  const ai = getAiClient();
  const dur = Math.max(15, Math.min(90, params.targetDurationSec || params.idea.targetDurationSec || 42));
  const wps = params.voicePaceWps || 3.1;
  const targetWords = Math.round(dur * wps);
  const scriptDirective = params.focusNote?.trim()
    ? `\n- Story & Script Specialist Focus Directive: ${params.focusNote.trim()}`
    : '';

  const parsed = await withGeminiRetry('generateScript', async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `Write a spoken narration script for a ${dur}-second vertical cartoon short based on:
Title: ${params.idea.title}
Premise: ${params.idea.premise}
Hook: ${params.idea.hookLine}
Twist/Payoff: ${params.idea.twist}
Visual moments: ${params.idea.visualMoments.join('; ')}

Requirements:
- Spoken narration ONLY (no stage directions, no "[SFX]" brackets, no speaker prefixes, no markdown). Every sentence must read aloud cleanly via TTS.
- Do NOT narrate what the viewer already sees on screen (no describing poses, expressions, actions, outfits, camera moves, or scenery that will be animated visually; let the visuals show the action while narration delivers the story, tension, irony, or inner motive).
- Target length: ~${targetWords} words (between ${Math.round(targetWords * 0.85)} and ${Math.round(targetWords * 1.15)} words) for a tight ~${dur}s delivery at ~${wps} words/sec.
- Follow the 5-beat short-form arc:
  1. Opening Hook (first sentence grabs attention visually at the climax or tension point)
  2. Setting & Character Introduction
  3. Escalation & Conflict / Mockery or Setback
  4. Pivot / Twist ("You see..." or surprising truth)
  5. Payoff & Satisfying Closing Line${scriptDirective}
- Also return a concise visualPlanSummary (2-3 sentences describing visual progression) and pick the best matching 3D environment biome from:
  mountain_village, town_square, bridge_river, castle_cliff, desert_dunes, lab_workshop, island_coast, supermarket, highway_gas_station, historic_street`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            script: { type: Type.STRING },
            visualPlanSummary: { type: Type.STRING },
            recommendedBiome: {
              type: Type.STRING,
              enum: [
                'mountain_village',
                'town_square',
                'bridge_river',
                'castle_cliff',
                'desert_dunes',
                'lab_workshop',
                'island_coast',
                'supermarket',
                'highway_gas_station',
                'historic_street',
              ],
            },
          },
          required: ['script', 'visualPlanSummary', 'recommendedBiome'],
        },
      },
    });

    const out = parseJsonFromGeminiResponse<{
      script?: string;
      visualPlanSummary?: string;
      recommendedBiome?: EnvironmentBiome;
    }>(response);
    if (!out.data?.script?.trim()) {
      const reason = out.blockReason || out.finishReason || 'empty response';
      throw new Error(`Gemini returned an empty script (${reason}).`);
    }
    return out.data;
  });

  return {
    script: parsed.script!.trim(),
    visualPlanSummary: parsed.visualPlanSummary?.trim() || '',
    recommendedBiome: parsed.recommendedBiome || 'town_square',
  };
}

export async function generateTtsNarration(params: {
  script: string;
  voiceName: string;
  voiceStyle?: string;
}): Promise<Buffer> {
  const ai = getAiClient('v1beta');
  const cleanText = params.script.trim();
  if (!cleanText) {
    throw new Error('Script is empty. Write or generate a script before creating AI voiceover.');
  }

  const runTts = async (includeSpeechMetadata: boolean) => {
    const part: Record<string, unknown> = { text: cleanText };
    if (includeSpeechMetadata && params.voiceStyle?.trim()) {
      part.speechMetadata = { style: params.voiceStyle.trim() };
    }
    return ai.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [part as { text: string }],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: params.voiceName || 'Charon',
            },
          },
        },
      },
    });
  };

  const response = await withGeminiRetry(
    'generateTtsNarration',
    async () => {
      try {
        return await runTts(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (params.voiceStyle?.trim() && msg.includes('speechMetadata')) {
          return await runTts(false);
        }
        throw err;
      }
    },
    { maxAttempts: 4, maxNonRateLimitAttempts: 2, models: ['gemini-3.8-flash-lite-tts'] }
  );

  const parts = response.candidates?.[0]?.content?.parts || [];
  const inline = parts.find((p) => p.inlineData?.data)?.inlineData;
  if (!inline?.data) {
    throw new Error('Gemini TTS did not return audio data. Check your API quota or voice parameters.');
  }

  const buf = Buffer.from(inline.data, 'base64');
  // Verify RIFF header; unary generateContent returns complete 24kHz mono 16-bit WAV
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'RIFF') {
    return buf;
  }
  // Defensive fallback if a headerless PCM buffer was returned
  const wav = Buffer.alloc(44 + buf.length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + buf.length, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24);
  wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(buf.length, 40);
  buf.copy(wav, 44);
  return wav;
}

const BIOME_ANCHORS: Record<EnvironmentBiome, string> = {
  mountain_village:
    'Village houses along z=50..100, flat village plateau z=26..75, rocky mountain ridge at z=-16..26 with carved notch along x=-2.8..2.8. Place actors ONLY at x=-2.8..2.8 (in the notch) or z=26..70, x=-18..18.',
  town_square:
    'Cobblestone plaza centered at (0, 8) with a STONE FOUNTAIN obstacle at (0, 8, radius 4.2m — NEVER place actors inside r<4.4m of (0,8)), lampposts along x=±5, townhouses at x=±11, z=-20. Safe actor stage: z=13..34 or z=-12..2, x=-7..7.',
  bridge_river:
    'River spans z=-13..13 along x, wooden bridge deck spans x=-2.4..2.4, z=-16.5..16.5 at elevation y=1.725, riverbanks at z>=18.5 or z<=-18.5. Place actors strictly on the bridge (x=-1.6..1.6, z=-15..15) OR on the banks (z>=19 or z<=-19). NEVER place actors in open river water (|x|>2.4 and |z|<17).',
  castle_cliff:
    'Stone courtyard spans x=-13..13, z=-15..42 facing the towering castle keep & gate at (0, -20). Keep actors & cameras at z>=-15.',
  desert_dunes:
    'Rolling sand dunes around (0, 0..35) with oasis palms at (±14, 15) and ancient columns around (±6..9, -6..4).',
  lab_workshop:
    'Enclosed workshop interior with back wall at z=-12, side walls at x=±16, wooden workbench obstacle at x=-3.8..3.8, z=-3.8..-1.2 (coil at (-2,-2.5), glowing orb at (2,-2.5)). Place actors in front of bench (z=-0.5..14, x=-9..9) and keep ALL cameras strictly INSIDE the room: x=-13..13, z=-10..21, y=1.2..9.0.',
  island_coast:
    'Grassy green coastal island centered at (0, 8) spanning x=-22..22, z=-14..28 surrounded by sandy beach and open sea water at z<-24 and |x|>26. Place land actors, armies, camps, tents, and potato patches compactly on dry central land (x=-5..5, z=4..12) so everything fits inside vertical 9:16 framing. Place warships and boats in open deep water (x=-9.5..9.5, z=-34..-58, staggered >=15m apart, scale ~0.95) rotated broadside (rotY ~ ±0.88).',
  supermarket:
    'Enclosed bright 3D supermarket interior with back refrigerated wall at z=-12.5, side walls at x=±14.2, stocked gondola aisle shelves along x=±6.2 (z=-2.5..8.5). Keep actors in open central aisles (x=-4.5..4.5, z=-8..16) and keep cameras strictly inside the store (x=-12..12, z=-10..20, y=1.1..5.2). Stage shopping_cart, shelf, checkout_counter, door, chair, and pickup_item props for interactive scenes.',
  highway_gas_station:
    'Isolated 1990s roadside highway gas station at night. Two-lane asphalt road along z=4..12, station building & convenience storefront around x=-3.2, z=-7.5, canopy island with fuel_pump around x=-2.2..0.4, z=-2.6, old parked car_sedan around (-4.2, 0.2), sheriff police_car near (1.6, 6.2), flickering streetlight (flicker:true) around (5.8, -0.4). Keep actors at z=-1..5 and cameras at z=5..14 looking toward the station, parked car, or streetlight.',
  historic_street:
    'Wide historic European/colonial cobblestone boulevard (road x=-4.65..4.65, raised 0.18m cut-stone sidewalks at |x|=5.0..9.2, multi-story historic_building facades at |x|>=9.0). Stage marching soldier crowds down the central road (x=-3.5..3.5, count 80..180, mode:"march") and watching civilian crowds along BOTH sidewalks (left x~-5.9, right x~+5.9). Keep ALL cameras strictly INSIDE the boulevard corridor (x=-2.8..2.8, y=3.0..5.6, z=11..19) looking down the cobblestone street toward (0, 1.4, -6).',
};

export interface RawShotPlanResponse {
  recommendedBiome?: EnvironmentBiome;
  twistFrame?: number;
  characters?: {
    id: string;
    name: string;
    role: string;
    presetId: string;
    appearance?: AiCharacterAppearance;
    visualDescription?: string;
    aliases?: string[];
    identityType?: 'named' | 'unnamed';
  }[];
  shots?: Partial<ShotSpec>[];
}

export interface PhraseWindow {
  index: number;
  text: string;
  startFrame: number;
  endFrame: number;
}

/**
 * Aligns shots returned for a batch window back to their exact global phrase indices,
 * handling both global indices and 0-based relative indices emitted by a batch call.
 */
export function normalizeBatchShots(
  batchWindows: PhraseWindow[],
  returnedShots: Partial<ShotSpec>[]
): Partial<ShotSpec>[] {
  if (!returnedShots.length || !batchWindows.length) return [];
  const validIndices = new Set(batchWindows.map((w) => w.index));
  const globalMatches = returnedShots.filter(
    (s) => typeof s.index === 'number' && validIndices.has(s.index)
  );
  if (globalMatches.length > 0) {
    return globalMatches;
  }
  return returnedShots.slice(0, batchWindows.length).map((s, i) => ({
    ...s,
    index: batchWindows[i].index,
  }));
}

function buildBaseShotPlan(params: {
  raw: RawShotPlanResponse;
  existingCharacters: CharacterDef[];
  preserveExistingCharacters: boolean;
  phraseWindows: PhraseWindow[];
  chosenBiome: EnvironmentBiome;
  musicMood: ShotPlan['musicMood'];
  fps?: number;
}): ShotPlan {
  const fps = params.fps || 30;
  const { raw, phraseWindows, chosenBiome } = params;
  const realExisting = isPlaceholderCharacterList(params.existingCharacters) ? [] : params.existingCharacters;

  const existingById = new Map(realExisting.map((c) => [String(c?.id || '').trim().toLowerCase(), c]));
  const existingByName = new Map(realExisting.map((c) => [String(c?.name || '').trim().toLowerCase(), c]));

  const characters: CharacterDef[] = (raw.characters || []).map((rc, idx) => {
    if (params.preserveExistingCharacters && realExisting.length > 0) {
      const matched =
        existingById.get((rc.id || '').trim().toLowerCase()) ||
        existingByName.get((rc.name || '').trim().toLowerCase());
      if (matched) return matched;
    }
    return hydrateCharacterFromAi(rc, idx);
  });

  if (!characters.length && realExisting.length) {
    characters.push(...realExisting);
  }

  const sanitizeVec3 = (v: unknown, fallback: [number, number, number]): [number, number, number] => {
    if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return [v[0], v[1], v[2]];
    }
    return fallback;
  };

  const rawShots = raw.shots || [];
  const totalFrames = phraseWindows[phraseWindows.length - 1]?.endFrame || 300;

  const shots: ShotSpec[] = phraseWindows.map((win, idx) => {
    const byIdx = rawShots.find((s) => typeof s.index === 'number' && s.index === idx);
    const gs = byIdx || rawShots[idx] || rawShots[rawShots.length - 1] || {};
    const defaultZ =
      chosenBiome === 'town_square'
        ? 16
        : chosenBiome === 'lab_workshop'
        ? 3
        : chosenBiome === 'supermarket'
        ? 6
        : chosenBiome === 'highway_gas_station'
        ? 4
        : chosenBiome === 'historic_street'
        ? 2
        : chosenBiome === 'mountain_village'
        ? 38
        : chosenBiome === 'island_coast'
        ? 8
        : 10;
    const actors: ShotActorPlacement[] = (gs.actors || []).map((a: ShotActorPlacement, aIdx: number) => ({
      characterId: resolveActorCharacterId(a.characterId, characters, aIdx),
      view: a.view === 'side' ? 'side' : 'front',
      x: typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : aIdx % 2 === 0 ? -1.1 : 1.1,
      z: typeof a.z === 'number' && Number.isFinite(a.z) ? a.z : defaultZ,
      dirX: typeof a.dirX === 'number' && Number.isFinite(a.dirX) ? a.dirX : undefined,
      dirZ: typeof a.dirZ === 'number' && Number.isFinite(a.dirZ) ? a.dirZ : undefined,
      moveToX: typeof a.moveToX === 'number' && Number.isFinite(a.moveToX) ? a.moveToX : undefined,
      moveToZ: typeof a.moveToZ === 'number' && Number.isFinite(a.moveToZ) ? a.moveToZ : undefined,
      mode: a.mode || 'stand',
      action: a.action,
      targetCharacterId: a.targetCharacterId ? resolveActorCharacterId(a.targetCharacterId, characters, aIdx) : undefined,
      lookAtTargetId: a.lookAtTargetId ? resolveActorCharacterId(a.lookAtTargetId, characters, aIdx) : undefined,
      scale: typeof a.scale === 'number' && Number.isFinite(a.scale) ? a.scale : undefined,
      expression: a.expression || 'neutral',
      armL: a.armL,
      armR: a.armR,
      prop: a.prop,
      swirl: a.swirl,
      ...(a.characterRenderMode ? { characterRenderMode: a.characterRenderMode } : {}),
    }));

    const crowds: CrowdFormationSpec[] | undefined = Array.isArray(gs.crowds) && gs.crowds.length
      ? gs.crowds.map((c, cIdx) => ({
          id: c.id || `crowd_${idx}_${cIdx}`,
          label: c.label || 'Soldier Formation',
          faction: c.faction,
          role: c.role,
          formation: c.formation,
          side: c.side,
          scaleCategory: c.scaleCategory,
          presetId: c.presetId,
          outfit: c.outfit,
          count: Math.max(1, Math.min(400, Math.round(c.count || 5))),
          originX: typeof c.originX === 'number' && Number.isFinite(c.originX) ? c.originX : 0,
          originZ: typeof c.originZ === 'number' && Number.isFinite(c.originZ) ? c.originZ : defaultZ,
          dirX: typeof c.dirX === 'number' && Number.isFinite(c.dirX) ? c.dirX : undefined,
          dirZ: typeof c.dirZ === 'number' && Number.isFinite(c.dirZ) ? c.dirZ : undefined,
          rows: typeof c.rows === 'number' && Number.isFinite(c.rows) ? c.rows : 2,
          spacingX: typeof c.spacingX === 'number' && Number.isFinite(c.spacingX) ? c.spacingX : 1.4,
          spacingZ: typeof c.spacingZ === 'number' && Number.isFinite(c.spacingZ) ? c.spacingZ : 1.5,
          mode: c.mode || 'stand',
          view: c.view === 'front' ? 'front' : 'side',
          prop: c.prop,
          expression: c.expression || 'stern',
        }))
      : undefined;

    const sceneObjects: SceneObjectPlacement[] | undefined =
      Array.isArray(gs.sceneObjects) && gs.sceneObjects.length
        ? gs.sceneObjects.map((o, oIdx) => ({
            id: o.id || `${o.kind}_${idx}_${oIdx}`,
            kind: o.kind,
            x: typeof o.x === 'number' && Number.isFinite(o.x) ? o.x : 0,
            y: typeof o.y === 'number' && Number.isFinite(o.y) ? o.y : undefined,
            z: typeof o.z === 'number' && Number.isFinite(o.z) ? o.z : defaultZ,
            scale: typeof o.scale === 'number' && Number.isFinite(o.scale) ? o.scale : undefined,
            rotY: typeof o.rotY === 'number' && Number.isFinite(o.rotY) ? o.rotY : undefined,
            faction: o.faction,
            label: o.label,
            assetId: o.assetId,
            imageUrl: o.imageUrl,
            ...(typeof o.flicker === 'boolean' ? { flicker: o.flicker } : {}),
          }))
        : undefined;

    return {
      id: `shot_${idx + 1}`,
      index: idx,
      title: gs.title || `Shot ${idx + 1}`,
      startFrame: win.startFrame,
      endFrame: win.endFrame,
      narration: win.text,
      dialogue: typeof gs.dialogue === 'string' && gs.dialogue.trim() ? gs.dialogue.trim() : undefined,
      speakerId: gs.speakerId ? resolveActorCharacterId(gs.speakerId, characters, 0) : undefined,
      sceneDescription: gs.sceneDescription || win.text,
      environment: chosenBiome,
      lighting: gs.lighting || 'day',
      cameraAngle: gs.cameraAngle || 'Medium shot',
      cameraMovement: gs.cameraMovement || 'push_in',
      camStartPos: sanitizeVec3(gs.camStartPos, [2.8, 2.1, defaultZ + 7.5]),
      camStartLook: sanitizeVec3(gs.camStartLook, [0, 1.3, defaultZ]),
      camEndPos: sanitizeVec3(gs.camEndPos, [2.1, 1.9, defaultZ + 5.8]),
      camEndLook: sanitizeVec3(gs.camEndLook, [0, 1.3, defaultZ]),
      camVia: Array.isArray(gs.camVia) && gs.camVia.length >= 3 ? sanitizeVec3(gs.camVia, [0, 2.5, defaultZ + 7]) : undefined,
      fovStart: typeof gs.fovStart === 'number' ? gs.fovStart : 40,
      fovEnd: typeof gs.fovEnd === 'number' ? gs.fovEnd : 37,
      followActorId: gs.followActorId ? resolveActorCharacterId(gs.followActorId, characters, 0) : undefined,
      isTwist: Boolean(gs.isTwist),
      flashAtStart: Boolean(gs.flashAtStart),
      fxHints: gs.fxHints || [],
      actors,
      crowds,
      sceneObjects,
      visualAnalysis: gs.visualAnalysis,
      sfxCues: (gs.sfxCues || []).map((c: ShotSfxCue) => ({
        kind: c.kind,
        offsetSec: Math.max(0, c.offsetSec || 0),
      })),
    };
  });

  return sanitizeShotPlan({
    biome: chosenBiome,
    fps,
    totalFrames,
    twistFrame: raw.twistFrame || shots.find((s) => s.isTwist)?.startFrame || Math.round(totalFrames * 0.56),
    musicMood: params.musicMood,
    characters,
    shots,
    characterRenderMode: 'vector',
    usesMountainManDemo: false,
  });
}

export function reconcileShotPlanResult(params: {
  raw: RawShotPlanResponse;
  existingCharacters: CharacterDef[];
  preserveExistingCharacters: boolean;
  phraseWindows: PhraseWindow[];
  chosenBiome: EnvironmentBiome;
  musicMood: ShotPlan['musicMood'];
  fps?: number;
}): ShotPlan {
  const sanitizedPlan = buildBaseShotPlan(params);
  const completedPlan = ensurePlanCompleteness(sanitizedPlan);
  return {
    ...completedPlan,
    visualAssets: globalAssetLibrary.collectAssetsForPlan(completedPlan),
  };
}

const SHOT_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    index: { type: Type.NUMBER },
    title: { type: Type.STRING },
    sceneDescription: { type: Type.STRING },
    lighting: { type: Type.STRING, enum: ['day', 'morning', 'golden', 'night', 'memory'] },
    cameraAngle: { type: Type.STRING },
    cameraMovement: {
      type: Type.STRING,
      enum: [
        'push_in',
        'pull_back',
        'crane_down',
        'crane_up',
        'pan_orbit',
        'aerial_reveal',
        'track_side',
        'whip_dramatic',
        'static',
        'pan_smooth',
        'dolly_smooth',
        'tracking',
      ],
    },
    camStartPos: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    camStartLook: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    camEndPos: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    camEndLook: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    camVia: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    fovStart: { type: Type.NUMBER },
    fovEnd: { type: Type.NUMBER },
    followActorId: { type: Type.STRING },
    transition: { type: Type.STRING, enum: ['cut', 'dissolve', 'glide', 'whip'] },
    energy: { type: Type.STRING, enum: ['calm', 'balanced', 'dynamic'] },
    dialogue: { type: Type.STRING },
    speakerId: { type: Type.STRING },
    isTwist: { type: Type.BOOLEAN },
    flashAtStart: { type: Type.BOOLEAN },
    fxHints: {
      type: Type.ARRAY,
      items: { type: Type.STRING, enum: ['burst', 'chips', 'puff', 'smoke', 'birds', 'glow', 'shards', 'steam_ears', 'explosion', 'heat'] },
    },
    actors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          characterId: { type: Type.STRING },
          view: { type: Type.STRING, enum: ['front', 'side'] },
          x: { type: Type.NUMBER },
          z: { type: Type.NUMBER },
          dirX: { type: Type.NUMBER },
          dirZ: { type: Type.NUMBER },
          moveToX: { type: Type.NUMBER },
          moveToZ: { type: Type.NUMBER },
          mode: { type: Type.STRING, enum: ['stand', 'walk', 'run', 'march', 'stroll', 'hammer', 'sit', 'fall', 'push'] },
          action: { type: Type.STRING, enum: ['idle', 'walk', 'run', 'sit', 'look', 'wave', 'point', 'react', 'laugh', 'shock', 'celebrate', 'work', 'aim', 'shoot', 'sign', 'glare', 'march', 'wander', 'fall'] },
          targetCharacterId: { type: Type.STRING },
          lookAtTargetId: { type: Type.STRING },
          scale: { type: Type.NUMBER },
          expression: {
            type: Type.STRING,
            enum: ['neutral', 'stern', 'grin', 'laugh', 'whistle', 'nervous', 'shock', 'relief', 'relief_open', 'dazed', 'pained', 'smile', 'smile_closed', 'sad', 'stubborn', 'strain', 'soft', 'squint', 'mock', 'worried', 'calm'],
          },
          armL: { type: Type.STRING, enum: ['hang', 'hip', 'belly', 'point', 'temple', 'up', 'pot', 'shoulder', 'chin', 'knee'] },
          armR: { type: Type.STRING, enum: ['hang', 'hip', 'belly', 'point', 'temple', 'up', 'pot', 'shoulder', 'chin', 'knee'] },
          prop: { type: Type.STRING, enum: ['shako', 'icecream', 'hammer', 'pot', 'rifle', 'musket', 'shotgun', 'pistol', 'sword', 'document', 'quill'] },
          faceTint: { type: Type.STRING },
          steamEars: { type: Type.BOOLEAN },
          sweatDrop: { type: Type.BOOLEAN },
        },
        required: ['characterId', 'view', 'x', 'z', 'mode', 'expression'],
      },
    },
    crowds: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          faction: { type: Type.STRING, enum: ['american', 'british', 'german', 'neutral'] },
          role: { type: Type.STRING, enum: ['soldier', 'civilian', 'noble', 'worker'] },
          formation: { type: Type.STRING, enum: ['march_column', 'ranks', 'line_sidewalk', 'scatter'] },
          side: { type: Type.STRING, enum: ['center', 'left_sidewalk', 'right_sidewalk'] },
          scaleCategory: { type: Type.STRING, enum: ['single', 'pair', 'small_group', 'crowd', 'army', 'massive_gathering'] },
          count: { type: Type.NUMBER },
          originX: { type: Type.NUMBER },
          originZ: { type: Type.NUMBER },
          dirX: { type: Type.NUMBER },
          dirZ: { type: Type.NUMBER },
          rows: { type: Type.NUMBER },
          mode: { type: Type.STRING, enum: ['stand', 'march', 'walk'] },
          view: { type: Type.STRING, enum: ['front', 'side'] },
          prop: { type: Type.STRING, enum: ['rifle', 'musket', 'sword'] },
          expression: { type: Type.STRING },
        },
        required: ['label', 'count', 'originX', 'originZ'],
      },
    },
    sceneObjects: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: {
            type: Type.STRING,
            enum: [
              'warship', 'boat', 'tent', 'camp', 'potato_patch', 'crops', 'desk', 'document',
              'flag', 'cannon', 'tree', 'crate', 'lantern', 'boulder', 'table', 'newspaper',
              'sign', 'thermometer', 'train_track', 'shopping_cart', 'shelf', 'checkout_counter',
              'door', 'chair', 'bench', 'pickup_item', 'gas_station', 'fuel_pump', 'car_sedan',
              'police_car', 'streetlight', 'historic_building', 'eiffel_tower', 'train', 'hotel_facade', 'payphone', 'trash_bin',
              'barricade', 'banner',
            ],
          },
          x: { type: Type.NUMBER },
          z: { type: Type.NUMBER },
          scale: { type: Type.NUMBER },
          rotY: { type: Type.NUMBER },
          faction: { type: Type.STRING, enum: ['american', 'british', 'german', 'neutral'] },
          label: { type: Type.STRING },
          flicker: { type: Type.BOOLEAN },
        },
        required: ['kind', 'x', 'z'],
      },
    },
    sfxCues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: {
            type: Type.STRING,
            enum: ['rock_hit', 'whoosh', 'step_soft', 'crash_big', 'crack_sharp', 'cuckoo', 'clay_break', 'splash_big', 'bird_chirps', 'crickets', 'breeze', 'clink', 'tap', 'hurrah', 'applause', 'hammer_hit', 'ting'],
          },
          offsetSec: { type: Type.NUMBER },
        },
        required: ['kind', 'offsetSec'],
      },
    },
  },
  required: [
    'index',
    'title',
    'sceneDescription',
    'lighting',
    'cameraAngle',
    'cameraMovement',
    'camStartPos',
    'camStartLook',
    'camEndPos',
    'camEndLook',
    'fovStart',
    'fovEnd',
    'actors',
    'sfxCues',
  ],
};

const CHARACTER_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    id: { type: Type.STRING },
    name: { type: Type.STRING },
    role: { type: Type.STRING },
    presetId: {
      type: Type.STRING,
      enum: CHARACTER_CATALOG.map((c) => c.presetId),
    },
    appearance: {
      type: Type.OBJECT,
      properties: {
        species: {
          type: Type.STRING,
          enum: ['human', 'pig', 'monkey', 'cat', 'dog', 'bear', 'rabbit', 'fox', 'frog', 'duck', 'lion', 'robot'],
        },
        furColor: { type: Type.STRING },
        topColor: { type: Type.STRING },
        pantsColor: { type: Type.STRING },
        dressColor: { type: Type.STRING },
        skinColor: { type: Type.STRING },
        hairColor: { type: Type.STRING },
        beardColor: { type: Type.STRING },
        hat: { type: Type.STRING, enum: ['shako', 'shako_tall', 'cap', 'hair', 'long_hair', 'tophat', 'bonnet', 'crown', 'chef', 'stetson', 'fedora', 'kepi', 'pickelhaube', 'helmet', 'flat_cap', 'straw_hat', 'none'] },
        build: { type: Type.STRING, enum: ['adult', 'stout', 'kid'] },
        glasses: { type: Type.STRING, enum: ['round', 'square', 'aviator', 'none'] },
        ageRange: { type: Type.STRING, enum: ['child', 'teen', 'adult', 'middle_aged', 'elderly'] },
        hasMoustache: { type: Type.BOOLEAN },
      },
    },
    visualDescription: { type: Type.STRING },
    aliases: { type: Type.ARRAY, items: { type: Type.STRING } },
    identityType: { type: Type.STRING, enum: ['named', 'unnamed'] },
  },
  required: ['id', 'name', 'role', 'presetId', 'visualDescription', 'identityType'],
};

export function buildShotPlanVisualReferenceSection(params: {
  visualReferencePack?: VisualReferencePack | null;
  research?: ResearchReport | null;
}): string {
  const block = buildVisualReferencePromptBlock(params.visualReferencePack, params.research);
  if (!block) return '';
  return `\nVisual Reference Pack (MUST match era costumes, vehicles, landmarks, and props from this research):\n${block}\n`;
}

export async function generateShotPlan(params: {
  title: string;
  script: string;
  visualPlanSummary?: string;
  characters: CharacterDef[];
  preserveCharacters?: boolean;
  timing: TimingSummary | null;
  biome: EnvironmentBiome | 'auto';
  targetDurationSec: number;
  musicMood: ShotPlan['musicMood'];
  agentDirectives?: string;
  visualReferencePack?: VisualReferencePack | null;
  research?: ResearchReport | null;
}): Promise<ShotPlan> {
  const ai = getAiClient();
  const fps = 30;

  let phraseWindows: PhraseWindow[] = [];
  if (params.timing?.phrases?.length) {
    const rawPhrases = params.timing.phrases;
    const totalVoiceFrames = Math.max(
      rawPhrases[rawPhrases.length - 1]?.f1 || 0,
      Math.round((params.timing.duration || 0) * fps)
    );
    const boundaries: number[] = [0];
    for (let i = 1; i < rawPhrases.length; i++) {
      const mid = Math.round((rawPhrases[i - 1].f1 + rawPhrases[i].f0) * 0.5);
      boundaries.push(Math.max(boundaries[i - 1] + 1, mid));
    }
    boundaries.push(Math.max(boundaries[rawPhrases.length - 1] + 1, totalVoiceFrames));
    phraseWindows = rawPhrases.map((p: PhraseTiming, idx: number) => ({
      index: idx,
      text: p.text,
      startFrame: boundaries[idx],
      endFrame: boundaries[idx + 1],
    }));
  } else {
    const rawSentences = (params.script || '')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const sentences = rawSentences.length ? rawSentences : [params.title?.trim() || 'Opening story scene.'];
    const totalFrames = Math.max(150, Math.round((params.targetDurationSec || 40) * fps));
    const totalChars = sentences.reduce((a, s) => a + s.length, 0) || 1;
    let cur = 0;
    phraseWindows = sentences.map((text, idx) => {
      const f0 = cur;
      const f1 =
        idx === sentences.length - 1
          ? totalFrames
          : Math.min(totalFrames, cur + Math.max(36, Math.round((text.length / totalChars) * totalFrames)));
      cur = f1;
      return { index: idx, text, startFrame: f0, endFrame: f1 };
    });
  }

  const realExisting = isPlaceholderCharacterList(params.characters) ? [] : params.characters;
  const preserveExisting = Boolean(params.preserveCharacters && realExisting.length > 0);
  const totalFrames = phraseWindows[phraseWindows.length - 1]?.endFrame || Math.round(params.targetDurationSec * fps);
  const catalogList = CHARACTER_CATALOG.map((t) => `${t.presetId}: ${t.label}`).join(', ');

  const deterministicAnalyses = analyzeScriptSentences(
    phraseWindows.map((w) => w.text),
    realExisting
  );
  const recommendedFallbackBiome = recommendBiomeFromScript(params.script);

  const initialCharGuidance = preserveExisting
    ? `Locked User Cast (MUST use these exact IDs and names): ${realExisting.map((c) => `${c.id} ("${c.name}", role: ${c.role})`).join('; ')}`
    : 'Fresh Cast Required: Read the ENTIRE script and extract every distinct person, animal, named fictional character, historical figure, modern public figure, and unnamed individual who must be individually visible or has a recurring story role. There is NO fixed cast-size limit: do not stop after a few characters and do not omit a person just because they appear briefly. Use one reusable character entry for each distinct individual; do not create a separate entry for each member of a crowd or army because those are staged through crowds[]. Give each an explicit stable slug id, exact display name (use a descriptive role name for unnamed people), story role, the closest available outfit preset, and a complete custom appearance (hex colors for topColor, pantsColor/dressColor, skinColor, hairColor, beardColor, plus hat, build, ageRange, glasses, and hasMoustache so the animated vector toon actor matches across every shot while any generated image serves as an identity reference). Mark identityType as "named" for specifically named/identifiable figures and "unnamed" for generic people. For a named real person, preserve the actual identity (never rename them to a generic archetype) and write a detailed visualDescription of recognisable physical traits, hair/facial hair, signature clothing, accessories, and historically appropriate era. For fictional figures, use their established visual traits when known. For unnamed figures, invent a plausible design grounded in the script. Add aliases for references and pronouns only when useful. Return visualDescription for EVERY character so both the vector actor and reference model sheet stay consistent. Animal species must be explicit in appearance.species; rulers/emperors should have appropriate regalia rather than being silently replaced by a generic townsfolk.';

  const formatSentenceRequirements = (windows: PhraseWindow[], analyses: SentenceVisualAnalysis[]) =>
    windows
      .map((w) => {
        const an = analyses[w.index];
        const reqSummary = an
          ? ` [MUST SHOW -> subjects: ${an.subjects.join(', ') || 'cast'}; quantity: ${an.quantity} (minActors=${an.minActorCount}, minShips=${an.minVehicleCount}, minStructures=${an.minStructureCount}); props: ${an.props.join(', ') || 'none'}; structures: ${an.structures.join(', ') || 'none'}; vehicles: ${an.vehicles.join(', ') || 'none'}; framing: ${an.cameraFraming}; reqs: ${an.requiredVisuals.join(', ') || 'story action'}]`
          : '';
        return `Shot ${w.index} [frames ${w.startFrame}..${w.endFrame}] (${((w.endFrame - w.startFrame) / fps).toFixed(2)}s): "${w.text}"${reqSummary}`;
      })
      .join('\n');

  const runBatch = async (
    batchWindows: PhraseWindow[],
    options: {
      includeCastAndMeta: boolean;
      lockedCharacters?: RawShotPlanResponse['characters'];
      lockedBiome?: EnvironmentBiome;
      repairHintsByIndex?: Map<number, string[]>;
    }
  ): Promise<RawShotPlanResponse> => {
    const activeBiomePrompt =
      options.lockedBiome
        ? `Primary Biome: ${options.lockedBiome}\nSpatial Stage Rule: ${BIOME_ANCHORS[options.lockedBiome]}`
        : params.biome === 'auto'
        ? `Primary Biome: AUTO-SELECT the single best biome from (${Object.keys(BIOME_ANCHORS).join(', ')}) matching the script setting (recommended hint: ${recommendedFallbackBiome}) and set recommendedBiome.\nSpatial Stage Rules:\n${Object.entries(BIOME_ANCHORS)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join('\n')}`
        : `Primary Biome: ${params.biome}\nSpatial Stage Rule: ${BIOME_ANCHORS[params.biome]}`;

    const lockedCastPrompt = options.lockedCharacters?.length
      ? `Locked Cast (MUST use ONLY these exact characterId values): ${options.lockedCharacters
          .map((c) => `${c.id} ("${c.name}", role: ${c.role}, species: ${c.appearance?.species || 'human'})`)
          .join('; ')}`
      : initialCharGuidance;

    const repairBlock = options.repairHintsByIndex?.size
      ? `\nREPAIR MODE — Previous pass was missing mandatory visuals. Fix EVERY listed issue on each shot:\n${batchWindows
          .map((w) => {
            const fixes = options.repairHintsByIndex?.get(w.index);
            return fixes?.length ? `- Shot ${w.index}: ${fixes.join(' | ')}` : '';
          })
          .filter(Boolean)
          .join('\n')}\n`
      : '';

    const rangeLabel = batchWindows.length
      ? `${batchWindows[0].index}..${batchWindows[batchWindows.length - 1].index}`
      : '0..0';
    const learnedLessonsBlock = await buildLearnedQaLessonsSection(8);
    const visualRefSection = buildShotPlanVisualReferenceSection({
      visualReferencePack: params.visualReferencePack,
      research: params.research,
    });

    return withGeminiRetry(
      `generateShotPlan[${rangeLabel}]`,
      async (_attempt, model) => {
        const response = await ai.models.generateContent({
          model,
          contents: `You are the 3D Cartoon Director converting a narrated story into a tightly synchronized, visually complete ShotPlan for our Three.js billboard-toon animation engine. Keep descriptions concise and crisp.

Story Title: ${params.title}
${params.visualPlanSummary ? `Visual Arc Note: ${params.visualPlanSummary}\n` : ''}Full Narration Script:
"""
${params.script}
"""

${activeBiomePrompt}
Total Frames: ${totalFrames} at ${fps} FPS.
Cast Guidance: ${lockedCastPrompt}
${visualRefSection}${params.agentDirectives?.trim() ? `\nSpecialist Agent Focus Directives:\n${params.agentDirectives.trim()}\n` : ''}${options.includeCastAndMeta ? `Available Character Outfit Presets: ${catalogList}\n` : ''}${learnedLessonsBlock}${repairBlock}
Phrase Windows & Sentence-Level Visual Requirements (produce EXACTLY 1 shot for EACH index listed below; keep each index number exact):
${formatSentenceRequirements(batchWindows, deterministicAnalyses)}

Strict Visual Completeness & Framing Rules:
1. FIDELITY TO SCRIPT: Every shot MUST visually stage every subject, animal, prop, vehicle, structure, and action required by its sentence. Never omit mentioned characters or invent unrelated idle filler. Use the complete locked cast; refer to a specific named person by that person's exact character ID, not by a generic replacement.
2. SCRIPT-DRIVEN ACTING & LOCOMOTION: Give characters authentic physical performance!
   - When narration says walking/entering/approaching/running, set moveToX/moveToZ across 2m-5m, set view:'side', mode:'walk' or 'run', and action:'walk' or 'run' (or set followActorId so the camera tracks them!).
   - Never use walk/run mode without moveToX/moveToZ travel distance.
   - Use sit, wave, point, react, shock, laugh, celebrate, glare, sign, shoot, and look (with lookAtTargetId!) so silent actors interact visually instead of staring blankly.
   - NARRATOR vs DIALOGUE: Only populate shot.dialogue and shot.speakerId when a character actually speaks quoted dialogue aloud in the story; leave them blank for third-person narrator voiceover.
3. ANIMAL & SPECIES ACCURACY: If a character is an animal (pig, rabbit, monkey, cat, dog, bear, fox, frog, duck, lion), set appearance.species and presetId to that animal. Quadrupeds walk on all fours — prefer view:'side'.
4. ACTION, AIMING & WEAPONS: When a sentence describes shooting or firearms (e.g. "he shot it"), equip the shooter with prop ('rifle', 'musket', 'shotgun', or 'pistol'), set action:'shoot', view:'side', targetCharacterId pointing to the target actor, flashAtStart:true, and sfxCue 'crack_sharp'. Place shooter & target ~2.5m-4m apart facing each other!
5. SIGNING & AUTHORITY SCENES: When a sentence describes an emperor/king/ruler signing a document or treaty, include the royal character (hat:'crown'), set prop:'document' and action:'sign', AND add a 'desk' object in sceneObjects right in front of them.
6. QUANTITIES, CROWDS & ARMIES: NEVER represent plural soldiers or armies with 1-2 actors! Use shot.crowds[] (CrowdFormationSpec with count: 5..8 per army, rows: 3, distinct faction 'american'|'british'|'german') whenever narration says soldiers, troops, or armies. For "two armies", emit TWO separate CrowdFormationSpec entries on opposite sides compactly within 9:16 bounds (originX ~ -3.1 facing +1, and originX ~ +3.1 facing -1, spacingX: 1.0) plus tents behind them (x ~ ±3.5..±4.8, z ~ 4.4..5.8) in sceneObjects!
7. SHIPS, LANDMARKS, STRUCTURES & MENTIONED OBJECTS: When narration mentions warships/boats, add >=2 'warship' or 'boat' entries in sceneObjects placed in open deep water (staggered >=15m apart around x=-9.5..9.0, z=-34..-56, scale ~0.95) with angled broadside rotation (rotY: 0.85 or -0.92) so full hulls, masts, and sails show cleanly without overlapping in vertical 9:16! When stories feature famous landmarks or transit (e.g., Eiffel Tower, trains, fancy hotels), include 'eiffel_tower' (placed far down-avenue in background at x~0, z~-44), 'train' (with 'train_track'), or 'hotel_facade' (flanking background sidewalk) in sceneObjects, plus any mentioned potato_patch, crops, flags, tents, trees, crates, lanterns, boulders, newspaper, bench, or tables.
8. CINEMATIC 9:16 CAMERA, SHOT RHYTHM & VISUAL STORYTELLING: Produce real film directing rather than repetitive static slides!
   - SHOT-SCALE ALTERNATION: Alternate shot scales rhythmically across consecutive shots — e.g. Wide Establishing -> 3/4 Medium Two-Shot -> Intimate Close-Up / Prop Insert -> Over-Shoulder / Low-Angle -> Pull-Back Reveal. Never place 3 shots in a row at the exact same camera distance and angle.
   - CAMERA ARCS & TRACKING: Mix push_in, pan_orbit, track_side, crane_down, crane_up, pull_back, dolly_smooth, and whip_dramatic. Supply camVia [x,y,z] mid-arc waypoints on curved orbits/cranes, and set followActorId whenever cameraMovement tracks a walking/running actor.
   - 3-PLANE DEPTH FRAMING: Stage foreground depth (trees, lanterns, crates, boulders, tables slightly off-center in front/side), clear midground action, and background landmarks/crowds/structures behind subjects for rich parallax.
   - EYE-LINE & REACTION BEATS: Give non-speaking actors lookAtTargetId pointing at the speaker or focal object, plus expressive reactions (shock, worried, mock, squint, grin, relief, strain) instead of deadpan neutral stares.
   - ACT LIGHTING & MOTIVATED TRANSITIONS: Progress lighting across story beats when time or mood shifts (morning -> day -> golden -> night, or memory for flashbacks). Set transition ('dissolve' for time/memory/lighting shifts, 'whip' for sharp twists/impacts, 'glide' for smooth spatial continuation, 'cut' for snappy dialogue cuts) and energy ('calm'|'balanced'|'dynamic').
   - VIRAL SHORTS VISUAL PUNCH: Use Dutch-angle rollDeg (±5..12) on dramatic/shock/climax beats, 'whip' transitions for rapid location jumps, actor faceTint ('purple'|'red') + steamEars:true for extreme anger/rage, sweatDrop:true for tension/worry, readable 'newspaper'/'sign' sceneObjects with bold label text when headlines or signs appear, and fxHints 'explosion' or 'heat' for fiery/thermal climaxes.
   - Wide fleet/army/camp scenes: elevated 3/4 crane/overlook (distance 26m..45m, camera height 9m..13.5m, fov 44..48) looking slightly down across shore troops toward separated broadside warships in open sea.
   - Medium action/shooting/confrontation scenes: 3/4 diagonal angle (cam X offset ±0.8m..±1.5m, distance 10m..14m, fov 40..42, look Y ~1.05m for humans, ~0.62m for low animals) keeping shooter + target + props framed above the bottom 15% caption band.
   - Signing/closeup beats: intimate front 3/4 push-in from the +Z front side of any desk or face (distance 3.2m..5m, fov 34..38) showing expression, crown/hat, and props clearly.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: options.includeCastAndMeta
              ? {
                  type: Type.OBJECT,
                  properties: {
                    recommendedBiome: {
                      type: Type.STRING,
                      enum: [
                        'mountain_village',
                        'town_square',
                        'bridge_river',
                        'castle_cliff',
                        'desert_dunes',
                        'lab_workshop',
                        'island_coast',
                        'supermarket',
                        'highway_gas_station',
                        'historic_street',
                      ],
                    },
                    twistFrame: { type: Type.NUMBER },
                    characters: { type: Type.ARRAY, items: CHARACTER_ITEM_SCHEMA },
                    shots: { type: Type.ARRAY, items: SHOT_ITEM_SCHEMA },
                  },
                  required: ['twistFrame', 'characters', 'shots'],
                }
              : {
                  type: Type.OBJECT,
                  properties: {
                    shots: { type: Type.ARRAY, items: SHOT_ITEM_SCHEMA },
                  },
                  required: ['shots'],
                },
          },
        });

        const parsed = parseJsonFromGeminiResponse<RawShotPlanResponse>(response);
        if (!parsed.data?.shots?.length) {
          const detail = parsed.blockReason || parsed.finishReason || 'empty JSON';
          console.warn(`[gemini] empty shot plan batch [${rangeLabel}]: ${detail}`);
          throw new Error(`Gemini returned an empty shot plan (${detail}).`);
        }
        return {
          ...parsed.data,
          shots: normalizeBatchShots(batchWindows, parsed.data.shots),
        };
      },
      {
        maxAttempts: 4,
        maxNonRateLimitAttempts: batchWindows.length > 6 ? 1 : 2,
      }
    );
  };

  const runBatchWithSplit = async (
    batchWindows: PhraseWindow[],
    options: {
      includeCastAndMeta: boolean;
      lockedCharacters?: RawShotPlanResponse['characters'];
      lockedBiome?: EnvironmentBiome;
      repairHintsByIndex?: Map<number, string[]>;
    }
  ): Promise<RawShotPlanResponse> => {
    try {
      return await runBatch(batchWindows, options);
    } catch (err) {
      // Never split on fatal, rate-limit, or upstream 503 unavailability errors
      if (
        isFatalGeminiError(err) ||
        isRateLimitError(err) ||
        isTransientUnavailableError(err) ||
        batchWindows.length <= 3
      ) {
        throw err;
      }
      const mid = Math.ceil(batchWindows.length / 2);
      const firstHalf = await runBatchWithSplit(batchWindows.slice(0, mid), options);
      const nextBiome =
        options.lockedBiome ||
        (firstHalf.recommendedBiome && firstHalf.recommendedBiome in BIOME_ANCHORS
          ? firstHalf.recommendedBiome
          : undefined);
      const nextChars = options.lockedCharacters?.length ? options.lockedCharacters : firstHalf.characters;
      const secondHalf = await runBatchWithSplit(batchWindows.slice(mid), {
        includeCastAndMeta: false,
        lockedCharacters: nextChars,
        lockedBiome: nextBiome,
        repairHintsByIndex: options.repairHintsByIndex,
      });
      return {
        recommendedBiome: firstHalf.recommendedBiome,
        twistFrame: firstHalf.twistFrame,
        characters: nextChars,
        shots: [...(firstHalf.shots || []), ...(secondHalf.shots || [])],
      };
    }
  };

  // Single-pass up to 24 phrases minimizes RPM usage; remaining chunks run sequentially (never parallel bursts)
  const MAX_BATCH = 24;
  const firstSlice = phraseWindows.slice(0, MAX_BATCH);
  const firstRes = await runBatchWithSplit(firstSlice, { includeCastAndMeta: true });

  const chosenBiome: EnvironmentBiome =
    params.biome === 'auto'
      ? firstRes.recommendedBiome && firstRes.recommendedBiome in BIOME_ANCHORS
        ? firstRes.recommendedBiome
        : recommendedFallbackBiome
      : params.biome;

  const allShots: Partial<ShotSpec>[] = [...(firstRes.shots || [])];
  const lockedCharacters = firstRes.characters;

  if (phraseWindows.length > MAX_BATCH) {
    for (let i = MAX_BATCH; i < phraseWindows.length; i += MAX_BATCH) {
      const chunk = phraseWindows.slice(i, i + MAX_BATCH);
      const r = await runBatchWithSplit(chunk, {
        includeCastAndMeta: false,
        lockedCharacters,
        lockedBiome: chosenBiome,
      });
      if (r.shots?.length) allShots.push(...r.shots);
    }
  }

  if (!allShots.length) {
    throw new Error('Gemini returned an empty shot plan.');
  }

  // Validation Gate: deterministic repair handles missing props/crowds/ships/framing without burning quota;
  // only issue an AI repair call if any shot came back completely empty (no actors, crowds, or objects).
  const basePlan = buildBaseShotPlan({
    raw: {
      recommendedBiome: chosenBiome,
      twistFrame: firstRes.twistFrame,
      characters: lockedCharacters,
      shots: allShots,
    },
    existingCharacters: params.characters,
    preserveExistingCharacters: preserveExisting,
    phraseWindows,
    chosenBiome,
    musicMood: params.musicMood,
    fps,
  });

  const baseAnalyses = analyzeScriptSentences(
    phraseWindows.map((w) => w.text),
    basePlan.characters
  );
  const repairHintsByIndex = new Map<number, string[]>();
  const emptyWindows: PhraseWindow[] = [];

  for (let i = 0; i < basePlan.shots.length; i++) {
    const s = basePlan.shots[i];
    const hasVisualContent =
      s.actors.length > 0 || (s.crowds?.length || 0) > 0 || (s.sceneObjects?.length || 0) > 0;
    if (!hasVisualContent) {
      const validation = validateShotVisualCompleteness(s, baseAnalyses[i], basePlan.characters);
      repairHintsByIndex.set(phraseWindows[i].index, validation.fixesNeeded);
      emptyWindows.push(phraseWindows[i]);
    }
  }

  if (emptyWindows.length > 0) {
    try {
      for (let i = 0; i < emptyWindows.length; i += MAX_BATCH) {
        const chunk = emptyWindows.slice(i, i + MAX_BATCH);
        const batch = await runBatchWithSplit(chunk, {
          includeCastAndMeta: false,
          lockedCharacters,
          lockedBiome: chosenBiome,
          repairHintsByIndex,
        });
        for (const rShot of batch.shots || []) {
          if (typeof rShot.index === 'number') {
            const idxInAll = allShots.findIndex((s) => s.index === rShot.index);
            if (idxInAll >= 0) allShots[idxInAll] = rShot;
            else allShots.push(rShot);
          }
        }
      }
    } catch (repairErr) {
      console.warn('[gemini] targeted repair pass failed, falling back to deterministic completion:', repairErr);
    }
  }

  return reconcileShotPlanResult({
    raw: {
      recommendedBiome: chosenBiome,
      twistFrame: firstRes.twistFrame,
      characters: lockedCharacters,
      shots: allShots,
    },
    existingCharacters: params.characters,
    preserveExistingCharacters: preserveExisting,
    phraseWindows,
    chosenBiome,
    musicMood: params.musicMood,
    fps,
  });
}

export async function regenerateSingleShot(params: {
  title: string;
  script: string;
  visualPlanSummary?: string;
  shotPlan: ShotPlan;
  shotIndex: number;
  instruction?: string;
}): Promise<ShotPlan> {
  const { shotPlan, shotIndex } = params;
  const existingShot = shotPlan.shots[shotIndex];
  if (!existingShot) {
    throw new Error(`Shot index ${shotIndex} is out of bounds.`);
  }

  const ai = getAiClient();
  const fps = shotPlan.fps || 30;
  const chosenBiome = existingShot.environment || shotPlan.biome || 'town_square';
  const prevShot = shotPlan.shots[shotIndex - 1];
  const nextShot = shotPlan.shots[shotIndex + 1];
  const castPrompt = shotPlan.characters
    .map(
      (c) =>
        `${c.id} ("${c.name}", role: ${c.role}, species: ${c.outfit?.species || 'human'}, preset: ${c.outfitKey})`
    )
    .join('; ');
  const sentenceAnalyses = analyzeScriptSentences(
    shotPlan.shots.map((s) => s.narration || s.sceneDescription),
    shotPlan.characters
  );
  const shotAnalysis = sentenceAnalyses[shotIndex];

  const regenerated = await withGeminiRetry(`regenerateSingleShot[${shotIndex}]`, async (_attempt, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: `You are the 3D Cartoon Director regenerating ONLY ONE scene in an existing vertical 9:16 cartoon short while keeping character identity, world biome, and timing locked.

Story Title: ${params.title}
${params.visualPlanSummary ? `Visual Arc Note: ${params.visualPlanSummary}\n` : ''}Biome: ${chosenBiome}
Spatial Stage Rule: ${BIOME_ANCHORS[chosenBiome]}
Locked Cast (use ONLY these exact characterId values): ${castPrompt || 'char_1'}

Target Scene to Regenerate:
- Shot Index: ${shotIndex}
- Locked Frame Range: frames ${existingShot.startFrame}..${existingShot.endFrame} (${((existingShot.endFrame - existingShot.startFrame) / fps).toFixed(2)}s @ ${fps} fps)
- Locked Narration: "${existingShot.narration}"
- Sentence Visual Requirements: subjects=${shotAnalysis?.subjects.join(', ') || 'cast'}, quantity=${shotAnalysis?.quantity || 'single'}, minActors=${shotAnalysis?.minActorCount || 1}, minShips=${shotAnalysis?.minVehicleCount || 0}, props=${shotAnalysis?.props.join(', ') || 'none'}, structures=${shotAnalysis?.structures.join(', ') || 'none'}, vehicles=${shotAnalysis?.vehicles.join(', ') || 'none'}, framing=${shotAnalysis?.cameraFraming || 'medium'}
- Previous Scene Summary: ${prevShot ? `Shot ${shotIndex} ("${prevShot.title}", angle=${prevShot.cameraAngle}, move=${prevShot.cameraMovement}, lighting=${prevShot.lighting}): ${prevShot.sceneDescription}` : 'None (this is the opening hook)'}
- Next Scene Summary: ${nextShot ? `Shot ${shotIndex + 2} ("${nextShot.title}", angle=${nextShot.cameraAngle}, move=${nextShot.cameraMovement}, lighting=${nextShot.lighting}): ${nextShot.sceneDescription}` : 'None (this is the final payoff)'}
- Current Staging (for reference): "${existingShot.title}" — ${existingShot.sceneDescription}
${params.instruction?.trim() ? `- Director's New Instruction for this Scene: "${params.instruction.trim()}"\n` : '- Make a fresh, more vivid and expressive staging/camera angle contrasting cleanly in shot scale and camera movement from its neighbors while staying 100% faithful to the narration.\n'}
Return a single JSON object containing { shot } with index=${shotIndex}. Respect the biome's safe stage coordinates, contrast scale/angle against adjacent shots (mix wide/medium/close-up, use camVia curved arcs, lookAtTargetId eye-lines, and motivated transition/energy), populate crowds[] for armies/soldiers and sceneObjects[] for ships/tents/crops/desk, and frame clearly for vertical 9:16.`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            shot: SHOT_ITEM_SCHEMA,
          },
          required: ['shot'],
        },
      },
    });

    const parsed = parseJsonFromGeminiResponse<{ shot?: Partial<ShotSpec> }>(response);
    if (!parsed.data?.shot) {
      const detail = parsed.blockReason || parsed.finishReason || 'empty JSON';
      throw new Error(`Gemini returned an empty scene regeneration (${detail}).`);
    }
    return parsed.data.shot;
  });

  const sanitizeVec3 = (v: unknown, fallback: [number, number, number]): [number, number, number] => {
    if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return [v[0], v[1], v[2]];
    }
    return fallback;
  };

  const defaultZ =
    chosenBiome === 'town_square'
      ? 16
      : chosenBiome === 'lab_workshop'
      ? 3
      : chosenBiome === 'supermarket'
      ? 6
      : chosenBiome === 'highway_gas_station'
      ? 4
      : chosenBiome === 'historic_street'
      ? 2
      : chosenBiome === 'mountain_village'
      ? 38
      : chosenBiome === 'island_coast'
      ? 8
      : 10;
  const actors: ShotActorPlacement[] = (regenerated.actors || existingShot.actors || []).map((a, aIdx) => ({
    characterId: resolveActorCharacterId(a.characterId, shotPlan.characters, aIdx),
    view: a.view === 'side' ? 'side' : 'front',
    x: typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : aIdx % 2 === 0 ? -1.1 : 1.1,
    z: typeof a.z === 'number' && Number.isFinite(a.z) ? a.z : defaultZ,
    dirX: typeof a.dirX === 'number' && Number.isFinite(a.dirX) ? a.dirX : undefined,
    dirZ: typeof a.dirZ === 'number' && Number.isFinite(a.dirZ) ? a.dirZ : undefined,
    moveToX: typeof a.moveToX === 'number' && Number.isFinite(a.moveToX) ? a.moveToX : undefined,
    moveToZ: typeof a.moveToZ === 'number' && Number.isFinite(a.moveToZ) ? a.moveToZ : undefined,
    mode: a.mode || 'stand',
    action: a.action,
    targetCharacterId: a.targetCharacterId ? resolveActorCharacterId(a.targetCharacterId, shotPlan.characters, aIdx) : undefined,
    lookAtTargetId: a.lookAtTargetId ? resolveActorCharacterId(a.lookAtTargetId, shotPlan.characters, aIdx) : undefined,
    scale: typeof a.scale === 'number' && Number.isFinite(a.scale) ? a.scale : undefined,
    expression: a.expression || 'neutral',
    armL: a.armL,
    armR: a.armR,
    prop: a.prop,
    swirl: a.swirl,
    lipSync: a.lipSync,
    ...(a.characterRenderMode ? { characterRenderMode: a.characterRenderMode } : {}),
  }));

  const mergedBase: ShotSpec = sanitizeShotSpec(
    {
      ...existingShot,
      title: regenerated.title || existingShot.title,
      sceneDescription: regenerated.sceneDescription || existingShot.sceneDescription,
      dialogue:
        typeof regenerated.dialogue === 'string' && regenerated.dialogue.trim()
          ? regenerated.dialogue.trim()
          : existingShot.dialogue,
      speakerId: regenerated.speakerId
        ? resolveActorCharacterId(regenerated.speakerId, shotPlan.characters, 0)
        : existingShot.speakerId,
      environment: chosenBiome,
      lighting: regenerated.lighting || existingShot.lighting,
      cameraAngle: regenerated.cameraAngle || existingShot.cameraAngle,
      cameraMovement: regenerated.cameraMovement || existingShot.cameraMovement,
      camStartPos: sanitizeVec3(regenerated.camStartPos, existingShot.camStartPos),
      camStartLook: sanitizeVec3(regenerated.camStartLook, existingShot.camStartLook),
      camEndPos: sanitizeVec3(regenerated.camEndPos, existingShot.camEndPos),
      camEndLook: sanitizeVec3(regenerated.camEndLook, existingShot.camEndLook),
      camVia:
        Array.isArray(regenerated.camVia) && regenerated.camVia.length >= 3
          ? sanitizeVec3(regenerated.camVia, existingShot.camVia || existingShot.camStartPos)
          : existingShot.camVia,
      fovStart: typeof regenerated.fovStart === 'number' ? regenerated.fovStart : existingShot.fovStart,
      fovEnd: typeof regenerated.fovEnd === 'number' ? regenerated.fovEnd : existingShot.fovEnd,
      followActorId: regenerated.followActorId
        ? resolveActorCharacterId(regenerated.followActorId, shotPlan.characters, 0)
        : existingShot.followActorId,
      transition: regenerated.transition || existingShot.transition,
      energy: regenerated.energy || existingShot.energy,
      isTwist: regenerated.isTwist !== undefined ? Boolean(regenerated.isTwist) : existingShot.isTwist,
      flashAtStart: regenerated.flashAtStart !== undefined ? Boolean(regenerated.flashAtStart) : existingShot.flashAtStart,
      fxHints: regenerated.fxHints || [],
      actors,
      crowds: regenerated.crowds?.length ? regenerated.crowds : existingShot.crowds,
      sceneObjects: regenerated.sceneObjects?.length ? regenerated.sceneObjects : existingShot.sceneObjects,
      sfxCues: (regenerated.sfxCues || existingShot.sfxCues || []).map((c) => ({
        kind: c.kind,
        offsetSec: Math.max(0, c.offsetSec || 0),
      })),
    },
    shotPlan.characters,
    chosenBiome
  );

  const mergedShot = shotAnalysis
    ? repairShotWithVisualAnalysis(mergedBase, mergeVisualAnalyses(shotAnalysis, existingShot.visualAnalysis), shotPlan.characters, chosenBiome)
    : mergedBase;

  const nextShots = shotPlan.shots.map((s, idx) => (idx === shotIndex ? mergedShot : s));
  const nextPlan: ShotPlan = {
    ...shotPlan,
    usesMountainManDemo: false,
    shots: nextShots,
  };
  return {
    ...nextPlan,
    visualAssets: globalAssetLibrary.collectAssetsForPlan(nextPlan),
  };
}
