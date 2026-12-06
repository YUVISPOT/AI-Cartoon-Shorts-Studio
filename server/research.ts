import { hydrateCharacterFromAi } from '../src/engine/cast';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import { buildHistoricMarchCrowds } from '../src/engine/crowdSystem';
import {
  analyzeScriptEntities,
  buildProceduralResearchFallback,
  buildProductionBlueprint,
  createDefaultArtDirectionLock,
  deriveEnvironmentBlueprints,
  derivePropSpecs,
  synthesizeInitialCharacterBible,
} from '../src/engine/scriptAnalysis';
import { sanitizeShotPlan } from '../src/engine/sceneSanitizer';
import {
  analyzeScriptSentences,
  ensurePlanCompleteness,
  recommendBiomeFromScript,
} from '../src/engine/sceneValidation';
import {
  harmonizeEnvironmentSpec,
  harmonizeProceduralModel,
  synthesizeCustomEnvironment,
} from '../src/engine/procedural3d';
import type {
  ArtDirectionLock,
  CharacterBibleEntry,
  CharacterDef,
  CharacterReferenceSpec,
  EnvironmentBiome,
  LightPresetId,
  PhraseTiming,
  Project,
  ResearchReport,
  ResearchSource,
  ScriptAnalysis,
  ShotPlan,
  ShotSpec,
} from '../src/shared/types';
import {
  getAiClient,
  isAuthError,
  isRateLimitError,
  isTransientUnavailableError,
  isZeroQuotaError,
  parseJsonFromGeminiResponse,
  withGeminiRetry,
} from './gemini';

export interface RunScriptResearchOptions {
  title: string;
  script: string;
  existingCharacters?: CharacterDef[];
  skipRemote?: boolean;
}

export async function runScriptResearch(opts: RunScriptResearchOptions): Promise<{
  analysis: ScriptAnalysis;
  research: ResearchReport;
}> {
  const cleanScript = (opts.script || '').trim() || opts.title || 'Cartoon short';
  const analysis = analyzeScriptEntities(cleanScript, opts.title, opts.existingCharacters || []);
  const fallback = buildProceduralResearchFallback(analysis, cleanScript, opts.existingCharacters || []);

  const hasApiKey = Boolean(
    process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );
  if (opts.skipRemote || !hasApiKey) {
    return { analysis, research: fallback };
  }

  try {
    const ai = getAiClient();
    const configuredModel = process.env.GEMINI_RESEARCH_MODEL?.trim() || process.env.GEMINI_TEXT_MODEL?.trim();
    const response = await withGeminiRetry(
      'runScriptResearch',
      async (_attempt, model) =>
        ai.models.generateContent({
          model,
          contents: `You are a historical & visual research director preparing pre-production facts for an animated short (Hybrid 2D characters in 3D environments).
Use Google Search to ground real-world period details (era clothing, architecture, vehicles, props, lighting) before returning a clean JSON object.

Title: ${opts.title}
Detected Era/Region: ${analysis.eraLabel} / ${analysis.countryRegion}
Script:
"""
${cleanScript}
"""

Return ONLY raw JSON (no markdown fences) with keys:
{
  "eraSummary": string,
  "architectureNotes": string,
  "clothingNotes": string,
  "vehicleNotes": string,
  "propNotes": string,
  "lightingWeatherNotes": string,
  "verifiedFacts": string[],
  "artisticInterpretations": string[],
  "characterReferences": [
    {
      "characterId": string,
      "name": string,
      "identityType": "named" | "historical_figure" | "fictional" | "unnamed",
      "eraAndRegion": string,
      "silhouetteNotes": string,
      "facialAndHairTraits": string,
      "clothingAndAccessories": string,
      "historicalAccuracyNotes": string,
      "artisticInterpretationNotes": string
    }
  ]
}`,
          config: {
            tools: [{ googleSearch: {} }],
          },
        }),
      {
        models: configuredModel ? [configuredModel, 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'] : undefined,
      }
    );

    const parsed = parseJsonFromGeminiResponse<Partial<ResearchReport>>(response);
    const candidates = (response as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> }).candidates;
    const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const seenUris = new Set<string>();
    const groundingSources: ResearchSource[] = [];
    for (const ch of chunks) {
      const uri = ch?.web?.uri?.trim();
      if (!uri || seenUris.has(uri)) continue;
      seenUris.add(uri);
      groundingSources.push({
        title: ch.web?.title?.trim() || uri,
        uri,
      });
    }

    const data = parsed.data || {};
    const mergedRefs: CharacterReferenceSpec[] =
      Array.isArray(data.characterReferences) && data.characterReferences.length
        ? data.characterReferences
        : fallback.characterReferences;

    const report: ResearchReport = {
      researchedAt: new Date().toISOString(),
      isGrounded: groundingSources.length > 0 || Boolean(data.verifiedFacts?.length),
      groundingModel: configuredModel || 'gemini-4-hydrogen',
      eraSummary: data.eraSummary?.trim() || fallback.eraSummary,
      periodYear: analysis.periodYear,
      countryRegion: analysis.countryRegion,
      architectureNotes: data.architectureNotes?.trim() || fallback.architectureNotes,
      clothingNotes: data.clothingNotes?.trim() || fallback.clothingNotes,
      vehicleNotes: data.vehicleNotes?.trim() || fallback.vehicleNotes,
      propNotes: data.propNotes?.trim() || fallback.propNotes,
      lightingWeatherNotes: data.lightingWeatherNotes?.trim() || fallback.lightingWeatherNotes,
      verifiedFacts:
        Array.isArray(data.verifiedFacts) && data.verifiedFacts.length
          ? data.verifiedFacts.map(String)
          : fallback.verifiedFacts,
      artisticInterpretations:
        Array.isArray(data.artisticInterpretations) && data.artisticInterpretations.length
          ? data.artisticInterpretations.map(String)
          : fallback.artisticInterpretations,
      groundingSources,
      characterReferences: mergedRefs,
    };

    return { analysis, research: report };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    const is404 = status === 404 || msg.includes('404') || msg.includes('not_found') || msg.includes('no longer available');
    if (!isAuthError(err) && !isRateLimitError(err) && !isZeroQuotaError(err) && !isTransientUnavailableError(err) && !is404) {
      console.warn('[research] Grounded search fell back to procedural research:', err instanceof Error ? err.message : String(err));
    }
    return { analysis, research: fallback };
  }
}

export async function analyzeAndPlanProject(
  project: Project,
  options: { skipRemoteResearch?: boolean; forceResearch?: boolean } = {}
): Promise<Project> {
  const scriptText = (project.script || project.title || '').trim();
  const existingChars = project.shotPlan?.characters || [];
  const analysis = analyzeScriptEntities(scriptText, project.title, existingChars);

  let research: ResearchReport;
  if (
    !options.forceResearch &&
    project.research &&
    project.analysis?.recommendedBiome === analysis.recommendedBiome &&
    project.research.characterReferences.length > 0
  ) {
    research = project.research;
  } else {
    const res = await runScriptResearch({
      title: project.title,
      script: scriptText,
      existingCharacters: existingChars,
      skipRemote: options.skipRemoteResearch,
    });
    research = res.research;
  }

  const artLock: ArtDirectionLock = project.artDirectionLock?.locked
    ? project.artDirectionLock
    : createDefaultArtDirectionLock(analysis.eraLabel, analysis.timeOfDay);

  const blueprint = buildProductionBlueprint(project.title, analysis, research);

  // Merge PropSpecs while preserving locked props
  const derivedProps = derivePropSpecs(analysis, research, artLock);
  const existingPropById = new Map((project.propSpecs || []).map((p) => [p.id, p]));
  const propSpecs = derivedProps.map((dp) => {
    const prev = existingPropById.get(dp.id);
    if (prev?.locked) return prev;
    return prev
      ? {
          ...dp,
          assetId: prev.assetId,
          imageUrl: prev.imageUrl,
          locked: prev.locked,
          modelSpec: dp.modelSpec || (prev.modelSpec ? harmonizeProceduralModel(prev.modelSpec, artLock) : undefined),
        }
      : dp;
  });

  // Derive crowds for EnvironmentBlueprint
  const blueprintCrowds =
    analysis.recommendedBiome === 'historic_street'
      ? buildHistoricMarchCrowds(0)
      : analysis.crowdRequirements.map((req, idx) => ({
          id: `${req.id}_${idx}`,
          label: req.label,
          faction: 'neutral' as const,
          role: req.role,
          formation: req.placement === 'center_road' ? ('march_column' as const) : ('line_sidewalk' as const),
          side: req.placement === 'left_sidewalk' ? ('left_sidewalk' as const) : req.placement === 'right_sidewalk' ? ('right_sidewalk' as const) : ('center' as const),
          scaleCategory: req.scaleCategory,
          count: req.recommendedCount,
          originX: req.placement === 'left_sidewalk' ? -5.8 : req.placement === 'right_sidewalk' ? 5.8 : 0,
          originZ: -6,
          dirX: req.placement === 'left_sidewalk' ? 1 : req.placement === 'right_sidewalk' ? -1 : 0,
          dirZ: req.placement === 'center_road' ? 1 : 0,
          mode: req.movement === 'march' ? ('march' as const) : req.movement === 'walk' ? ('walk' as const) : ('stand' as const),
          view: 'side' as const,
        }));

  const keyObjects = project.shotPlan?.shots?.[0]?.sceneObjects || [];
  const environmentBlueprints = deriveEnvironmentBlueprints(
    analysis,
    blueprintCrowds,
    keyObjects,
    scriptText,
    research,
    artLock
  );

  // Build or preserve locked Character Bible entries
  const bibleSourceChars: CharacterDef[] =
    existingChars.length > 0
      ? existingChars
      : buildCastFromAnalysis(analysis, research);
  const synthesizedBible = synthesizeInitialCharacterBible(bibleSourceChars, artLock, research);
  const existingBibleById = new Map((project.characterBible || []).map((b) => [b.characterId, b]));
  const characterBible: CharacterBibleEntry[] = synthesizedBible.map((entry) => {
    const prev = existingBibleById.get(entry.characterId);
    if (!prev) return entry;
    if (prev.locked) return prev;
    return {
      ...entry,
      referenceAssetId: prev.referenceAssetId || entry.referenceAssetId,
      referenceImageUrl: prev.referenceImageUrl || entry.referenceImageUrl,
      spriteSheetAssetId: prev.spriteSheetAssetId || entry.spriteSheetAssetId,
      spriteSheetUrl: prev.spriteSheetUrl || entry.spriteSheetUrl,
      qcStatus: prev.qcStatus !== 'pending' ? prev.qcStatus : entry.qcStatus,
      qcNotes: prev.qcNotes.length ? prev.qcNotes : entry.qcNotes,
    };
  });

  return {
    ...project,
    analysis,
    research,
    blueprint,
    artDirectionLock: artLock,
    propSpecs,
    environmentBlueprints,
    characterBible,
    updatedAt: new Date().toISOString(),
  };
}

function buildCastFromAnalysis(analysis: ScriptAnalysis, research?: ResearchReport | null): CharacterDef[] {
  const chars: CharacterDef[] = [];
  const seen = new Set<string>();
  const add = (ch: CharacterDef) => {
    if (seen.has(ch.id)) return;
    seen.add(ch.id);
    chars.push(ch);
  };

  for (let i = 0; i < analysis.characters.length; i++) {
    const c = analysis.characters[i];
    const idLower = String(c?.id || '').toLowerCase();
    const nameLower = String(c?.name || '').toLowerCase();
    if (idLower.includes('sheriff') || nameLower.includes('sheriff')) {
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: c.name,
            role: c.role,
            presetId: 'sheriff_1994',
            visualDescription: c.eraDetails,
            identityType: 'unnamed',
          },
          i
        )
      );
    } else if (idLower.includes('stranger') || nameLower.includes('mysterious') || nameLower.includes('stranger')) {
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: c.name,
            role: c.role,
            presetId: 'mysterious_stranger',
            visualDescription: c.eraDetails,
            identityType: 'unnamed',
          },
          i
        )
      );
    } else if (idLower.includes('gandhi') || nameLower.includes('gandhi')) {
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: 'Mahatma Gandhi',
            role: 'Historical Leader',
            presetId: 'vil_1',
            appearance: {
              topColor: '#f4f0e4',
              pantsColor: '#f6f2e9',
              skinColor: '#b77b51',
              hat: 'none',
            },
            visualDescription: c.eraDetails,
            identityType: 'named',
          },
          i
        )
      );
    } else {
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: c.name,
            role: c.role,
            presetId: 'modern_man',
            visualDescription: c.eraDetails,
            identityType: c.identityType === 'named' || c.identityType === 'historical_figure' ? 'named' : 'unnamed',
          },
          i
        )
      );
    }
  }

  if (analysis.recommendedBiome === 'historic_street' && chars.length === 0) {
    add(
      hydrateCharacterFromAi(
        {
          id: 'regiment_officer',
          name: 'Marching Officer',
          role: 'Lead Column Commander',
          presetId: 'soldier_march',
          visualDescription: 'Historic uniformed infantry officer marching at the head of the column',
          identityType: 'unnamed',
        },
        0
      )
    );
    add(
      hydrateCharacterFromAi(
        {
          id: 'sidewalk_spectator',
          name: 'City Resident',
          role: 'Sidewalk Onlooker',
          presetId: 'historic_civilian_m',
          visualDescription: 'Period-dressed civilian watching from the raised stone sidewalk',
          identityType: 'unnamed',
        },
        1
      )
    );
  }

  if (chars.length === 0) {
    const firstRef = research?.characterReferences?.[0];
    add(
      hydrateCharacterFromAi(
        {
          id: firstRef?.characterId || 'lead_character',
          name: firstRef?.name || 'Lead Character',
          role: 'Protagonist',
          presetId: 'modern_man',
          visualDescription: firstRef?.clothingAndAccessories || 'Expressive 2D cartoon protagonist',
          identityType: 'unnamed',
        },
        0
      )
    );
  }

  return chars;
}

export function buildDeterministicShotPlan(params: {
  project: Project;
  biome?: EnvironmentBiome | 'auto';
  musicMood?: ShotPlan['musicMood'];
  analysis?: ScriptAnalysis;
  research?: ResearchReport;
}): ShotPlan {
  const { project } = params;
  const fps = 30;
  const scriptText = (project.script || project.title || 'A dramatic story unfolds.').trim();
  const analysis =
    params.analysis ||
    project.analysis ||
    analyzeScriptEntities(scriptText, project.title, project.shotPlan?.characters || []);
  const research =
    params.research ||
    project.research ||
    buildProceduralResearchFallback(analysis, scriptText, project.shotPlan?.characters || []);

  const chosenBiome: EnvironmentBiome =
    params.biome && params.biome !== 'auto'
      ? params.biome
      : analysis.recommendedBiome || recommendBiomeFromScript(scriptText);

  const existingChars = project.shotPlan?.characters || [];
  const useExisting =
    existingChars.length > 0 &&
    !existingChars.every((c) => c.id === 'hero' || c.id === 'companion');
  const characters = useExisting ? existingChars : buildCastFromAnalysis(analysis, research);

  // Build synchronized phrase windows
  let windows: { index: number; text: string; startFrame: number; endFrame: number }[] = [];
  if (project.timing?.phrases?.length) {
    const raw = project.timing.phrases;
    const totalVoiceFrames = Math.max(
      raw[raw.length - 1]?.f1 || 0,
      Math.round((project.timing.duration || 0) * fps)
    );
    const bounds: number[] = [0];
    for (let i = 1; i < raw.length; i++) {
      bounds.push(Math.max(bounds[i - 1] + 1, Math.round((raw[i - 1].f1 + raw[i].f0) * 0.5)));
    }
    bounds.push(Math.max(raw[raw.length - 1].f1, totalVoiceFrames));
    windows = raw.map((p: PhraseTiming, idx: number) => ({
      index: idx,
      text: p.text,
      startFrame: bounds[idx],
      endFrame: bounds[idx + 1],
    }));
  } else {
    const sentences = scriptText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const list = sentences.length ? sentences : [scriptText];
    const totalFrames = Math.max(180, Math.round((project.audio.voiceDurationSec || project.targetDurationSec || 18) * fps));
    const totalChars = list.reduce((a, s) => a + s.length, 0) || 1;
    let cur = 0;
    windows = list.map((text, idx) => {
      const f0 = cur;
      const f1 =
        idx === list.length - 1
          ? totalFrames
          : Math.min(totalFrames, cur + Math.max(45, Math.round((text.length / totalChars) * totalFrames)));
      cur = f1;
      return { index: idx, text, startFrame: f0, endFrame: f1 };
    });
  }

  const sentenceAnalyses = analyzeScriptSentences(
    windows.map((w) => w.text),
    characters
  );
  const defaultLighting: LightPresetId = analysis.timeOfDay || (chosenBiome === 'highway_gas_station' ? 'night' : 'day');
  const movements: ShotSpec['cameraMovement'][] = ['push_in', 'track_side', 'pan_orbit', 'crane_down', 'dolly_smooth'];

  const shots: ShotSpec[] = windows.map((w, idx) => {
    const sa = sentenceAnalyses[idx];
    const sheriff = characters.find((c) => /sheriff/i.test(c.id) || /sheriff/i.test(c.name));
    const stranger = characters.find((c) => /stranger|mysterious/i.test(c.id) || /stranger|mysterious/i.test(c.name));

    const actors: ShotSpec['actors'] = [];
    if (chosenBiome === 'highway_gas_station') {
      const mentionsCar = /\b(old car|car|parked|entrance)\b/i.test(w.text);
      const mentionsStranger = /\b(mysterious|person|stranger|flickering|streetlight)\b/i.test(w.text);
      if (sheriff) {
        actors.push({
          characterId: sheriff.id,
          view: idx === 0 ? 'side' : 'front',
          x: idx === 0 ? 1.2 : mentionsCar ? -1.2 : 0.4,
          z: idx === 0 ? 4.4 : mentionsCar ? 2.1 : 2.6,
          moveToX: idx === 0 ? 0.2 : undefined,
          moveToZ: idx === 0 ? 2.4 : undefined,
          dirX: mentionsCar ? -1 : 1,
          dirZ: -0.5,
          mode: idx === 0 ? 'walk' : 'stand',
          action: idx === 0 ? 'walk' : 'look',
          lookAtTargetId: mentionsStranger ? stranger?.id : undefined,
          expression: mentionsStranger ? 'worried' : 'stern',
          armL: 'hang',
          armR: mentionsCar ? 'point' : 'hip',
        });
      }
      if (stranger && (idx > 0 || windows.length === 1 || mentionsStranger)) {
        actors.push({
          characterId: stranger.id,
          view: 'front',
          x: 5.3,
          z: 0.25,
          dirX: -1,
          dirZ: 0.4,
          mode: 'stand',
          action: 'look',
          lookAtTargetId: sheriff?.id,
          expression: 'squint',
          armL: 'hang',
          armR: stranger.outfit?.coat ? 'hip' : 'hang',
        });
      }
    } else if (chosenBiome === 'historic_street') {
      const lead = characters[0];
      if (lead) {
        actors.push({
          characterId: lead.id,
          view: 'side',
          x: -0.6,
          z: 1.5,
          moveToX: -0.6,
          moveToZ: 4.5,
          dirX: 0,
          dirZ: 1,
          mode: 'march',
          action: 'march',
          expression: 'stern',
          prop: 'rifle',
        });
      }
    } else {
      const a0 = characters[0];
      if (a0) {
        actors.push({
          characterId: a0.id,
          view: 'front',
          x: -0.8,
          z: 6,
          mode: sa.actions[0]?.action === 'walk' ? 'walk' : 'stand',
          expression: 'calm',
        });
      }
      if (characters[1]) {
        actors.push({
          characterId: characters[1].id,
          view: 'front',
          x: 1.2,
          z: 6.2,
          mode: 'stand',
          expression: 'neutral',
          lookAtTargetId: a0?.id,
        });
      }
    }

    const isGasCarBeat = chosenBiome === 'highway_gas_station' && /\b(old car|car|parked|entrance)\b/i.test(w.text);
    const isGasStrangerBeat =
      chosenBiome === 'highway_gas_station' && /\b(mysterious|person|stranger|flickering|streetlight)\b/i.test(w.text);

    const baseShot: ShotSpec = {
      id: `shot_${idx + 1}`,
      index: idx,
      title: `Scene ${idx + 1}`,
      startFrame: w.startFrame,
      endFrame: w.endFrame,
      narration: w.text,
      sceneDescription: w.text,
      environment: chosenBiome,
      lighting: defaultLighting,
      emotion: chosenBiome === 'highway_gas_station' ? 'mystery' : chosenBiome === 'historic_street' ? 'triumph' : 'neutral',
      cameraAngle: isGasStrangerBeat
        ? 'Tight mystery close-up under streetlight'
        : isGasCarBeat
          ? 'Medium 3/4 view toward parked car'
          : chosenBiome === 'historic_street'
            ? 'Elevated wide boulevard 3/4 view'
            : '3/4 medium atmospheric shot',
      shotType: idx === 0 ? 'establishing' : isGasStrangerBeat ? 'closeup' : isGasCarBeat ? 'two_shot' : 'medium',
      cameraMovement: movements[idx % movements.length],
      camStartPos:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [2.2, 2.0, 7.2]
            : isGasCarBeat
              ? [3.2, 2.05, 9.4]
              : [3.6, 2.3, 13.5]
          : chosenBiome === 'historic_street'
            ? [1.5, 4.4, 18.0 - idx * 2.0]
            : [2.4, 2.1, 14],
      camStartLook:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [5.3, 1.35, -0.1]
            : isGasCarBeat
              ? [-2.4, 1.15, 0.6]
              : [0.2, 1.3, 0.4]
          : chosenBiome === 'historic_street'
            ? [0, 1.35, -5]
            : [0, 1.2, 6],
      camEndPos:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [3.5, 1.85, 4.9]
            : isGasCarBeat
              ? [1.8, 1.9, 7.6]
              : [2.2, 2.1, 11.4]
          : chosenBiome === 'historic_street'
            ? [-1.1, 3.5, 12.8 - idx * 1.5]
            : [1.6, 1.9, 11.8],
      camEndLook:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [5.5, 1.35, -0.1]
            : isGasCarBeat
              ? [-2.6, 1.15, 0.5]
              : [0.2, 1.3, 0.4]
          : chosenBiome === 'historic_street'
            ? [0, 1.35, -8]
            : [0, 1.2, 6],
      fovStart: isGasStrangerBeat ? 36 : 42,
      fovEnd: isGasStrangerBeat ? 33 : 38,
      transition: idx === 0 ? 'cut' : 'glide',
      energy: chosenBiome === 'highway_gas_station' ? 'calm' : 'balanced',
      isTwist: idx === Math.floor(windows.length * 0.6),
      actors,
      crowds: chosenBiome === 'historic_street' ? buildHistoricMarchCrowds(idx) : undefined,
      sceneObjects: undefined,
      visualAnalysis: sa,
      sfxCues: chosenBiome === 'highway_gas_station'
        ? [{ kind: 'crickets', offsetSec: 0.1 }]
        : chosenBiome === 'historic_street'
          ? [{ kind: 'step_soft', offsetSec: 0.15 }]
          : [],
    };
    return baseShot;
  });

  const artLock: ArtDirectionLock =
    project.artDirectionLock ||
    createDefaultArtDirectionLock(analysis.eraLabel, analysis.timeOfDay);

  const customEnv =
    project.environmentBlueprints?.[0]?.customEnvironment
      ? harmonizeEnvironmentSpec(project.environmentBlueprints[0].customEnvironment, artLock)
      : synthesizeCustomEnvironment({
          title: project.title,
          script: scriptText,
          biome: chosenBiome,
          analysis,
          research,
          artLock,
        });

  const totalFrames = windows[windows.length - 1]?.endFrame || 300;
  const rawPlan = sanitizeShotPlan({
    biome: chosenBiome,
    fps,
    totalFrames,
    twistFrame: Math.round(totalFrames * 0.56),
    musicMood:
      params.musicMood ||
      project.audio.musicMood ||
      (chosenBiome === 'highway_gas_station' ? 'mystery_box' : 'brass_parade'),
    characters,
    shots,
    rigMode: '2d',
    usesMountainManDemo: false,
  });

  const completed = ensurePlanCompleteness(rawPlan);
  const harmonizedShots = completed.shots.map((sh) => ({
    ...sh,
    sceneObjects: (sh.sceneObjects || []).map((so) =>
      (so.kind === 'custom_3d' || so.kind === 'generated_prop') && so.modelSpec
        ? { ...so, modelSpec: harmonizeProceduralModel(so.modelSpec, artLock) }
        : so
    ),
  }));

  const modelMap = new Map<string, ReturnType<typeof harmonizeProceduralModel>>();
  for (const p of project.propSpecs || []) {
    if (p.modelSpec) modelMap.set(p.modelSpec.id, harmonizeProceduralModel(p.modelSpec, artLock));
  }
  for (const sh of harmonizedShots) {
    for (const so of sh.sceneObjects || []) {
      if ((so.kind === 'custom_3d' || so.kind === 'generated_prop') && so.modelSpec) {
        modelMap.set(so.modelSpec.id, so.modelSpec);
      }
    }
  }
  if (customEnv) {
    for (const lm of customEnv.landmarks) {
      modelMap.set(lm.modelSpec.id, lm.modelSpec);
    }
  }

  const finalPlan: ShotPlan = {
    ...completed,
    shots: harmonizedShots,
    artDirectionLock: artLock,
    proceduralModels: Array.from(modelMap.values()),
    customEnvironment: customEnv || null,
  };
  return {
    ...finalPlan,
    visualAssets: globalAssetLibrary.collectAssetsForPlan(finalPlan),
  };
}
