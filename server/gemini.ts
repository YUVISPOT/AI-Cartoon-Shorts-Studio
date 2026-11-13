import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { CHARACTER_CATALOG, hydrateCharacterFromAi, type AiCharacterAppearance } from '../src/engine/cast';
import {
  isPlaceholderCharacterList,
  resolveActorCharacterId,
  sanitizeShotPlan,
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

  const parsed = JSON.parse(response.text || '{}') as { ideas?: StoryIdea[] };
  if (!parsed.ideas?.length) {
    throw new Error('Gemini returned an empty idea list. Please try again.');
  }
  return parsed.ideas.slice(0, 10).map((idea, idx) => ({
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

  const parsed = JSON.parse(response.text || '{}') as {
    script?: string;
    visualPlanSummary?: string;
    recommendedBiome?: EnvironmentBiome;
  };
  if (!parsed.script?.trim()) {
    throw new Error('Gemini returned an empty script.');
  }
  return {
    script: parsed.script.trim(),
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

export function reconcileShotPlanResult(params: {
  raw: RawShotPlanResponse;
  existingCharacters: CharacterDef[];
  preserveExistingCharacters: boolean;
  phraseWindows: { index: number; text: string; startFrame: number; endFrame: number }[];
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

  let phraseWindows: { index: number; text: string; startFrame: number; endFrame: number }[] = [];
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

  const charSummary = preserveExisting
    ? `Locked User Cast (MUST use these exact IDs and names): ${realExisting.map((c) => `${c.id} ("${c.name}", role: ${c.role})`).join('; ')}`
    : 'Fresh Cast Required: Extract EVERY named or key character directly from the script (2 to 4 characters). Give each an explicit slug id (e.g. "oliver_pig", "fluffy_rabbit"), exact script name, story role, exact matching presetId (pig, rabbit, monkey, cat, dog, bear, fox, frog, duck, lion, robot), AND custom appearance (species, furColor, topColor, pantsColor, dressColor, build) so they unmistakably match the story. If a character is an animal or creature, you MUST select that animal presetId and set appearance.species to the matching animal.';
  const catalogList = CHARACTER_CATALOG.map((t) => `${t.presetId}: ${t.label}`).join(', ');

  const biomePrompt =
    params.biome === 'auto'
      ? `Primary Biome: AUTO-SELECT the single best biome from (${Object.keys(BIOME_ANCHORS).join(', ')}) matching the script setting and set recommendedBiome.\nSpatial Stage Rules:\n${Object.entries(BIOME_ANCHORS)
          .map(([k, v]) => `- ${k}: ${v}`)
          .join('\n')}`
      : `Primary Biome: ${params.biome}\nSpatial Stage Rule: ${BIOME_ANCHORS[params.biome]}`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `You are the 3D Cartoon Director converting a narrated story into a tightly synchronized, faithful ShotPlan for our Three.js billboard-toon animation engine.

Story Title: ${params.title}
${params.visualPlanSummary ? `Visual Arc Note: ${params.visualPlanSummary}\n` : ''}Full Narration Script:
"""
${params.script}
"""

${biomePrompt}
Total Frames: ${totalFrames} at ${fps} FPS.
Cast Guidance: ${charSummary}
Available Character Outfit Presets: ${catalogList}

Phrase Windows (produce EXACTLY 1 shot per index 0..${phraseWindows.length - 1}; preserve the index numbers strictly):
${phraseWindows.map((w) => `Shot ${w.index} [frames ${w.startFrame}..${w.endFrame}] (${((w.endFrame - w.startFrame) / fps).toFixed(2)}s): "${w.text}"`).join('\n')}

Strict Faithfulness & Framing Rules:
1. FIDELITY TO SCRIPT: Every shot MUST visually stage what its specific spoken phrase describes (e.g. if a character walks, runs, hammers, discovers a friend, argues, celebrates, drops something, or looks worried/shocked, place THAT character in frame with that exact action, facing/view, arm pose, expression, and FX/prop!). Never put unrelated random characters or filler idle scenes.
2. ANIMAL & SPECIES ACCURACY (MANDATORY): If a character in the story is an animal (pig, rabbit, monkey, cat, dog, bear, fox, frog, duck, lion) or robot, you MUST set appearance.species to that exact animal AND choose the matching presetId ('pig', 'rabbit', etc.). NEVER use human presets like modern_man or modern_woman to represent a pig, rabbit, or other animal! Maintain each character's species and appearance consistently across every single shot.
3. SPATIAL PLACEMENT: Respect the biome's Spatial Stage Rule strictly! Keep characters within valid ground zones, spread multiple characters ~1.4m–3.0m apart so they don't overlap, and NEVER place them inside obstacles, walls, fountains, or water.
4. CINEMATIC CAMERA CHOREOGRAPHY: Frame the shot's active actors intentionally for vertical 9:16 video!
   - Support establishing wide shots, medium shots, close-ups, extreme close-ups, over-the-shoulder, low angles, high angles, tracking shots, smooth pans, smooth dollys, and static shots.
   - Use 'static' camera movement when a locked-off, steady shot is most cinematic for dialogue or key emotional beats.
   - Aim camStartLook and camEndLook at the active actors' chest/eye height (~1.0m–1.4m above local ground).
   - Distance: 1.8m–3.0m for close-ups, 3.5m–8m for medium action, 10m–30m for wide establishes.
5. EXPRESSIONS & POSES: Vary views ('front' for reactions/dialogue, 'side' for walking/running/hammering), modes ('stand','walk','march','stroll','hammer','sit','fall','push'), armL/armR poses ('hang','hip','belly','point','temple','up','pot','shoulder','chin','knee'), fxHints, and SFX cues aligned inside each shot.`,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          recommendedBiome: {
            type: Type.STRING,
            enum: ['mountain_village', 'town_square', 'bridge_river', 'castle_cliff', 'desert_dunes', 'lab_workshop'],
          },
          twistFrame: { type: Type.NUMBER },
          characters: {
            type: Type.ARRAY,
            items: {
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
            },
          },
          shots: {
            type: Type.ARRAY,
            items: {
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
                      prop: { type: Type.STRING, enum: ['shako', 'icecream', 'hammer', 'pot'] },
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
            },
          },
        },
        required: ['twistFrame', 'characters', 'shots'],
      },
    },
  });

  const raw = JSON.parse(response.text || '{}') as RawShotPlanResponse;
  if (!raw.shots?.length) {
    throw new Error('Gemini returned an empty shot plan.');
  }

  const chosenBiome: EnvironmentBiome =
    params.biome === 'auto'
      ? (raw.recommendedBiome && raw.recommendedBiome in BIOME_ANCHORS ? raw.recommendedBiome : 'town_square')
      : params.biome;

  return reconcileShotPlanResult({
    raw,
    existingCharacters: params.characters,
    preserveExistingCharacters: preserveExisting,
    phraseWindows,
    chosenBiome,
    musicMood: params.musicMood,
    fps,
  });
}
