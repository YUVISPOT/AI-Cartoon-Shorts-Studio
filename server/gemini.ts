import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from '@google/genai';
import { CHARACTER_CATALOG, hydrateCharacterFromAi, type AiCharacterAppearance } from '../src/engine/cast';
import {
  isPlaceholderCharacterList,
  resolveActorCharacterId,
  sanitizeShotPlan,
  sanitizeShotSpec,
} from '../src/engine/sceneSanitizer';
import type {
  CharacterDef,
  EnvironmentBiome,
  PhraseTiming,
  ShotActorPlacement,
  ShotPlan,
  ShotSfxCue,
  ShotSpec,
  StoryIdea,
  TimingSummary,
} from '../src/shared/types';

export function getAiClient(apiVersion = 'v1beta'): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in the Settings > Secrets panel (or .env) to run AI generation.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      apiVersion,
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

function isFatalGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('GEMINI_API_KEY is not configured') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('NOT_FOUND')
  );
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withGeminiRetry<T>(
  operationName: string,
  fn: (attempt: number) => Promise<T>,
  maxAttempts = 5
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (isFatalGeminiError(err) || attempt === maxAttempts) {
        break;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimit =
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('Rate exceeded') ||
        msg.includes('429') ||
        msg.includes('quota') ||
        msg.includes('too many requests');
      const waitMs = isRateLimit
        ? 2000 * Math.pow(2, attempt - 1) + Math.random() * 500
        : 1000 * attempt;
      await delay(waitMs);
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  const userMsg =
    msg.includes('Rate exceeded') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('429') ||
    msg.includes('quota')
      ? 'Gemini API rate limit / quota exceeded. Please wait a few seconds and try again.'
      : msg;
  throw new Error(userMsg || `${operationName} failed after ${maxAttempts} attempts.`);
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

  const parsed = await withGeminiRetry('generateIdeas', async () => {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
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
}): Promise<{ script: string; visualPlanSummary: string; recommendedBiome: EnvironmentBiome }> {
  const ai = getAiClient();
  const dur = Math.max(15, Math.min(90, params.targetDurationSec || params.idea.targetDurationSec || 42));
  const wps = params.voicePaceWps || 3.1;
  const targetWords = Math.round(dur * wps);

  const parsed = await withGeminiRetry('generateScript', async () => {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Write a spoken narration script for a ${dur}-second vertical cartoon short based on:
Title: ${params.idea.title}
Premise: ${params.idea.premise}
Hook: ${params.idea.hookLine}
Twist/Payoff: ${params.idea.twist}
Visual moments: ${params.idea.visualMoments.join('; ')}

Requirements:
- Spoken narration ONLY (no stage directions, no "[SFX]" brackets, no speaker prefixes, no markdown). Every sentence must read aloud cleanly via TTS.
- Target length: ~${targetWords} words (between ${Math.round(targetWords * 0.85)} and ${Math.round(targetWords * 1.15)} words) for a tight ~${dur}s delivery at ~${wps} words/sec.
- Follow the 5-beat short-form arc:
  1. Opening Hook (first sentence grabs attention visually at the climax or tension point)
  2. Setting & Character Introduction
  3. Escalation & Conflict / Mockery or Setback
  4. Pivot / Twist ("You see..." or surprising truth)
  5. Payoff & Satisfying Closing Line
- Also return a concise visualPlanSummary (2-3 sentences describing visual progression) and pick the best matching 3D environment biome from:
  mountain_village, town_square, bridge_river, castle_cliff, desert_dunes, lab_workshop`,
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
              enum: ['mountain_village', 'town_square', 'bridge_river', 'castle_cliff', 'desert_dunes', 'lab_workshop'],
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

  let response;
  try {
    response = await runTts(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (params.voiceStyle?.trim() && msg.includes('speechMetadata')) {
      response = await runTts(false);
    } else {
      throw err;
    }
  }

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

export function reconcileShotPlanResult(params: {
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

  const existingById = new Map(realExisting.map((c) => [c.id.trim().toLowerCase(), c]));
  const existingByName = new Map(realExisting.map((c) => [c.name.trim().toLowerCase(), c]));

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
    const defaultZ = chosenBiome === 'town_square' ? 16 : chosenBiome === 'lab_workshop' ? 3 : chosenBiome === 'mountain_village' ? 38 : 10;
    const actors: ShotActorPlacement[] = (gs.actors || []).map((a: ShotActorPlacement, aIdx: number) => ({
      characterId: resolveActorCharacterId(a.characterId, characters, aIdx),
      view: a.view === 'side' ? 'side' : 'front',
      x: typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : (aIdx % 2 === 0 ? -1.1 : 1.1),
      z: typeof a.z === 'number' && Number.isFinite(a.z) ? a.z : defaultZ,
      moveToX: typeof a.moveToX === 'number' && Number.isFinite(a.moveToX) ? a.moveToX : undefined,
      moveToZ: typeof a.moveToZ === 'number' && Number.isFinite(a.moveToZ) ? a.moveToZ : undefined,
      mode: a.mode || 'stand',
      expression: a.expression || 'neutral',
      armL: a.armL,
      armR: a.armR,
      prop: a.prop,
      swirl: a.swirl,
    }));

    return {
      id: `shot_${idx + 1}`,
      index: idx,
      title: gs.title || `Shot ${idx + 1}`,
      startFrame: win.startFrame,
      endFrame: win.endFrame,
      narration: win.text,
      sceneDescription: gs.sceneDescription || win.text,
      environment: chosenBiome,
      lighting: gs.lighting || 'day',
      cameraAngle: gs.cameraAngle || 'Medium shot',
      cameraMovement: gs.cameraMovement || 'push_in',
      camStartPos: sanitizeVec3(gs.camStartPos, [2.8, 2.1, defaultZ + 7.5]),
      camStartLook: sanitizeVec3(gs.camStartLook, [0, 1.3, defaultZ]),
      camEndPos: sanitizeVec3(gs.camEndPos, [2.1, 1.9, defaultZ + 5.8]),
      camEndLook: sanitizeVec3(gs.camEndLook, [0, 1.3, defaultZ]),
      fovStart: typeof gs.fovStart === 'number' ? gs.fovStart : 40,
      fovEnd: typeof gs.fovEnd === 'number' ? gs.fovEnd : 37,
      isTwist: Boolean(gs.isTwist),
      flashAtStart: Boolean(gs.flashAtStart),
      fxHints: gs.fxHints || [],
      actors,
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
    usesMountainManDemo: false,
  });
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
    fovStart: { type: Type.NUMBER },
    fovEnd: { type: Type.NUMBER },
    isTwist: { type: Type.BOOLEAN },
    flashAtStart: { type: Type.BOOLEAN },
    fxHints: {
      type: Type.ARRAY,
      items: { type: Type.STRING, enum: ['burst', 'chips', 'puff', 'smoke', 'birds', 'glow', 'shards'] },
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
          moveToX: { type: Type.NUMBER },
          moveToZ: { type: Type.NUMBER },
          mode: { type: Type.STRING, enum: ['stand', 'walk', 'march', 'stroll', 'hammer', 'sit', 'fall', 'push'] },
          expression: {
            type: Type.STRING,
            enum: ['neutral', 'stern', 'grin', 'laugh', 'whistle', 'nervous', 'shock', 'relief', 'relief_open', 'dazed', 'pained', 'smile', 'smile_closed', 'sad', 'stubborn', 'strain', 'soft', 'squint', 'mock', 'worried', 'calm'],
          },
          armL: { type: Type.STRING, enum: ['hang', 'hip', 'belly', 'point', 'temple', 'up', 'pot', 'shoulder', 'chin', 'knee'] },
          armR: { type: Type.STRING, enum: ['hang', 'hip', 'belly', 'point', 'temple', 'up', 'pot', 'shoulder', 'chin', 'knee'] },
          prop: { type: Type.STRING, enum: ['shako', 'icecream', 'hammer', 'pot', 'rifle', 'musket', 'shotgun', 'pistol', 'sword'] },
        },
        required: ['characterId', 'view', 'x', 'z', 'mode', 'expression'],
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
        hat: { type: Type.STRING, enum: ['shako', 'shako_tall', 'cap', 'hair', 'long_hair', 'tophat', 'bonnet', 'crown', 'chef', 'none'] },
        build: { type: Type.STRING, enum: ['adult', 'stout', 'kid'] },
        hasMoustache: { type: Type.BOOLEAN },
      },
    },
  },
  required: ['id', 'name', 'role', 'presetId'],
};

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
}): Promise<ShotPlan> {
  const ai = getAiClient();
  const fps = 30;

  let phraseWindows: PhraseWindow[] = [];
  if (params.timing?.phrases?.length) {
    phraseWindows = params.timing.phrases.map((p: PhraseTiming, idx: number) => ({
      index: idx,
      text: p.text,
      startFrame: p.f0,
      endFrame: p.f1,
    }));
  } else {
    const sentences = params.script
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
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

  const initialCharGuidance = preserveExisting
    ? `Locked User Cast (MUST use these exact IDs and names): ${realExisting.map((c) => `${c.id} ("${c.name}", role: ${c.role})`).join('; ')}`
    : 'Fresh Cast Required: Extract EVERY named or key character directly from the script (2 to 4 characters). Give each an explicit slug id (e.g. "oliver_pig", "farmer_joe"), exact script name, story role, exact matching presetId (pig, rabbit, monkey, cat, dog, bear, fox, frog, duck, lion, robot, soldier, officer, townsfolk_m, etc.), AND custom appearance (species, furColor, topColor, pantsColor, dressColor, build) so they unmistakably match the story. If a character is an animal or creature, you MUST select that animal presetId and set appearance.species to the matching animal.';

  const runBatch = async (
    batchWindows: PhraseWindow[],
    options: {
      includeCastAndMeta: boolean;
      lockedCharacters?: RawShotPlanResponse['characters'];
      lockedBiome?: EnvironmentBiome;
    }
  ): Promise<RawShotPlanResponse> => {
    const activeBiomePrompt =
      options.lockedBiome
        ? `Primary Biome: ${options.lockedBiome}\nSpatial Stage Rule: ${BIOME_ANCHORS[options.lockedBiome]}`
        : params.biome === 'auto'
        ? `Primary Biome: AUTO-SELECT the single best biome from (${Object.keys(BIOME_ANCHORS).join(', ')}) matching the script setting and set recommendedBiome.\nSpatial Stage Rules:\n${Object.entries(BIOME_ANCHORS)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join('\n')}`
        : `Primary Biome: ${params.biome}\nSpatial Stage Rule: ${BIOME_ANCHORS[params.biome]}`;

    const lockedCastPrompt = options.lockedCharacters?.length
      ? `Locked Cast (MUST use ONLY these exact characterId values): ${options.lockedCharacters
          .map((c) => `${c.id} ("${c.name}", role: ${c.role}, species: ${c.appearance?.species || 'human'})`)
          .join('; ')}`
      : initialCharGuidance;

    const rangeLabel = `${batchWindows[0].index}..${batchWindows[batchWindows.length - 1].index}`;

    return withGeminiRetry(
      `generateShotPlan[${rangeLabel}]`,
      async () => {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `You are the 3D Cartoon Director converting a narrated story into a tightly synchronized, faithful ShotPlan for our Three.js billboard-toon animation engine. Keep descriptions concise and crisp.

Story Title: ${params.title}
${params.visualPlanSummary ? `Visual Arc Note: ${params.visualPlanSummary}\n` : ''}Full Narration Script:
"""
${params.script}
"""

${activeBiomePrompt}
Total Frames: ${totalFrames} at ${fps} FPS.
Cast Guidance: ${lockedCastPrompt}
${options.includeCastAndMeta ? `Available Character Outfit Presets: ${catalogList}\n` : ''}
Phrase Windows to generate NOW (produce EXACTLY 1 shot for EACH index listed below; keep each index number exact):
${batchWindows.map((w) => `Shot ${w.index} [frames ${w.startFrame}..${w.endFrame}] (${((w.endFrame - w.startFrame) / fps).toFixed(2)}s): "${w.text}"`).join('\n')}

Strict Faithfulness & Framing Rules:
1. FIDELITY TO SCRIPT: Every shot MUST visually stage what its specific spoken phrase describes (exact action, facing/view, arm pose, expression, prop, FX). Never invent unrelated idle filler.
2. ANIMAL & SPECIES ACCURACY (MANDATORY): If a character is an animal (pig, rabbit, monkey, cat, dog, bear, fox, frog, duck, lion) or robot, set appearance.species to that exact animal AND choose the matching presetId ('pig', 'rabbit', etc.). Quadruped animals such as pigs walk on all fours — prefer view:'side' whenever they walk, stroll, or trot so their 4-legged stride reads clearly.
3. SPATIAL PLACEMENT: Respect the biome's Spatial Stage Rule strictly! Spread multiple characters ~1.4m–3.0m apart and NEVER place them inside obstacles, walls, fountains, or water.
4. CINEMATIC 9:16 CAMERA: Aim camStartLook at actors' START position and camEndLook at actors' END position (~0.65m height for quadrupeds/small animals, ~1.0m–1.4m for humans). Keep cameras ~2.5m–16m away so characters frame cleanly inside vertical 9:16.
5. EXPRESSIONS & POSES: Vary views ('front' or 'side'), modes, armL/armR poses, fxHints, and sfxCues inside each shot.
6. WEAPONS & SHOOTING FIDELITY: When the script describes shooting, firearms, guns, muskets, rifles, or hunters/farmers shooting (e.g. "the farmer shot the pig"), ALWAYS assign a weapon prop ('rifle', 'musket', 'shotgun', or 'pistol') to the shooter actor, set flashAtStart: true, and include a sfxCue with kind: 'crack_sharp' or 'rock_hit'.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: options.includeCastAndMeta
              ? {
                  type: Type.OBJECT,
                  properties: {
                    recommendedBiome: {
                      type: Type.STRING,
                      enum: ['mountain_village', 'town_square', 'bridge_river', 'castle_cliff', 'desert_dunes', 'lab_workshop'],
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
      batchWindows.length > 6 ? 1 : 2
    );
  };

  const runBatchWithSplit = async (
    batchWindows: PhraseWindow[],
    options: {
      includeCastAndMeta: boolean;
      lockedCharacters?: RawShotPlanResponse['characters'];
      lockedBiome?: EnvironmentBiome;
    }
  ): Promise<RawShotPlanResponse> => {
    try {
      return await runBatch(batchWindows, options);
    } catch (err) {
      if (isFatalGeminiError(err) || batchWindows.length <= 3) {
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
      });
      return {
        recommendedBiome: firstHalf.recommendedBiome,
        twistFrame: firstHalf.twistFrame,
        characters: nextChars,
        shots: [...(firstHalf.shots || []), ...(secondHalf.shots || [])],
      };
    }
  };

  // Use single pass up to 16 phrases for minimal latency; subdivide automatically on >16 or empty/truncated batch
  const MAX_BATCH = 16;
  const firstSlice = phraseWindows.slice(0, MAX_BATCH);
  const firstRes = await runBatchWithSplit(firstSlice, { includeCastAndMeta: true });

  const chosenBiome: EnvironmentBiome =
    params.biome === 'auto'
      ? (firstRes.recommendedBiome && firstRes.recommendedBiome in BIOME_ANCHORS ? firstRes.recommendedBiome : 'town_square')
      : params.biome;

  const allShots: Partial<ShotSpec>[] = [...(firstRes.shots || [])];
  const lockedCharacters = firstRes.characters;

  if (phraseWindows.length > MAX_BATCH) {
    const remainingChunks: PhraseWindow[][] = [];
    for (let i = MAX_BATCH; i < phraseWindows.length; i += MAX_BATCH) {
      remainingChunks.push(phraseWindows.slice(i, i + MAX_BATCH));
    }
    const restResults = await Promise.all(
      remainingChunks.map((chunk) =>
        runBatchWithSplit(chunk, {
          includeCastAndMeta: false,
          lockedCharacters,
          lockedBiome: chosenBiome,
        })
      )
    );
    for (const r of restResults) {
      if (r.shots?.length) allShots.push(...r.shots);
    }
  }

  if (!allShots.length) {
    throw new Error('Gemini returned an empty shot plan.');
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

  const regenerated = await withGeminiRetry(`regenerateSingleShot[${shotIndex}]`, async () => {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `You are the 3D Cartoon Director regenerating ONLY ONE scene in an existing vertical 9:16 cartoon short while keeping character identity, world biome, and timing locked.

Story Title: ${params.title}
${params.visualPlanSummary ? `Visual Arc Note: ${params.visualPlanSummary}\n` : ''}Biome: ${chosenBiome}
Spatial Stage Rule: ${BIOME_ANCHORS[chosenBiome]}
Locked Cast (use ONLY these exact characterId values): ${castPrompt || 'char_1'}

Target Scene to Regenerate:
- Shot Index: ${shotIndex}
- Locked Frame Range: frames ${existingShot.startFrame}..${existingShot.endFrame} (${((existingShot.endFrame - existingShot.startFrame) / fps).toFixed(2)}s @ ${fps} fps)
- Locked Narration: "${existingShot.narration}"
- Previous Scene Summary: ${prevShot ? `Shot ${shotIndex} ("${prevShot.title}"): ${prevShot.sceneDescription}` : 'None (this is the opening hook)'}
- Next Scene Summary: ${nextShot ? `Shot ${shotIndex + 2} ("${nextShot.title}"): ${nextShot.sceneDescription}` : 'None (this is the final payoff)'}
- Current Staging (for reference): "${existingShot.title}" — ${existingShot.sceneDescription}
${params.instruction?.trim() ? `- Director's New Instruction for this Scene: "${params.instruction.trim()}"\n` : '- Make a fresh, more vivid and expressive staging/camera angle than the previous attempt while staying 100% faithful to the narration.\n'}
Return a single JSON object containing { shot } with index=${shotIndex}. Respect the biome's safe stage coordinates and frame actors clearly for vertical 9:16.`,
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

  const defaultZ = chosenBiome === 'town_square' ? 16 : chosenBiome === 'lab_workshop' ? 3 : chosenBiome === 'mountain_village' ? 38 : 10;
  const actors: ShotActorPlacement[] = (regenerated.actors || existingShot.actors || []).map((a, aIdx) => ({
    characterId: resolveActorCharacterId(a.characterId, shotPlan.characters, aIdx),
    view: a.view === 'side' ? 'side' : 'front',
    x: typeof a.x === 'number' && Number.isFinite(a.x) ? a.x : aIdx % 2 === 0 ? -1.1 : 1.1,
    z: typeof a.z === 'number' && Number.isFinite(a.z) ? a.z : defaultZ,
    moveToX: typeof a.moveToX === 'number' && Number.isFinite(a.moveToX) ? a.moveToX : undefined,
    moveToZ: typeof a.moveToZ === 'number' && Number.isFinite(a.moveToZ) ? a.moveToZ : undefined,
    mode: a.mode || 'stand',
    expression: a.expression || 'neutral',
    armL: a.armL,
    armR: a.armR,
    prop: a.prop,
    swirl: a.swirl,
  }));

  const mergedShot: ShotSpec = sanitizeShotSpec(
    {
      ...existingShot,
      title: regenerated.title || existingShot.title,
      sceneDescription: regenerated.sceneDescription || existingShot.sceneDescription,
      environment: chosenBiome,
      lighting: regenerated.lighting || existingShot.lighting,
      cameraAngle: regenerated.cameraAngle || existingShot.cameraAngle,
      cameraMovement: regenerated.cameraMovement || existingShot.cameraMovement,
      camStartPos: sanitizeVec3(regenerated.camStartPos, existingShot.camStartPos),
      camStartLook: sanitizeVec3(regenerated.camStartLook, existingShot.camStartLook),
      camEndPos: sanitizeVec3(regenerated.camEndPos, existingShot.camEndPos),
      camEndLook: sanitizeVec3(regenerated.camEndLook, existingShot.camEndLook),
      fovStart: typeof regenerated.fovStart === 'number' ? regenerated.fovStart : existingShot.fovStart,
      fovEnd: typeof regenerated.fovEnd === 'number' ? regenerated.fovEnd : existingShot.fovEnd,
      isTwist: regenerated.isTwist !== undefined ? Boolean(regenerated.isTwist) : existingShot.isTwist,
      flashAtStart: regenerated.flashAtStart !== undefined ? Boolean(regenerated.flashAtStart) : existingShot.flashAtStart,
      fxHints: regenerated.fxHints || [],
      actors,
      sfxCues: (regenerated.sfxCues || existingShot.sfxCues || []).map((c) => ({
        kind: c.kind,
        offsetSec: Math.max(0, c.offsetSec || 0),
      })),
    },
    shotPlan.characters,
    chosenBiome
  );

  const nextShots = shotPlan.shots.map((s, idx) => (idx === shotIndex ? mergedShot : s));
  return {
    ...shotPlan,
    usesMountainManDemo: false,
    shots: nextShots,
  };
}
