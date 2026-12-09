import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { hydrateCharacterFromAi } from '../src/engine/cast';
import { globalAssetLibrary } from '../src/engine/assetLibrary';
import { buildHistoricMarchCrowds } from '../src/engine/crowdSystem';
import {
  buildProceduralVisualReferencePack,
  buildVisualReferencePromptBlock,
  extractScriptFactCandidates,
  MAX_FACT_CLAIM_CHARS,
  MAX_VISUAL_NOTE_CHARS,
  sanitizeGroundedShortText,
  sanitizeGroundedUrl,
} from '../src/engine/researchGrounding';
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
  FactCheckClaim,
  FactCheckVerdict,
  FactClaimKind,
  LightPresetId,
  PhraseTiming,
  Project,
  ResearchReport,
  ResearchSource,
  ScriptAnalysis,
  ShotPlan,
  ShotSpec,
  VisualReferenceNote,
  VisualReferencePack,
} from '../src/shared/types';
import { coalescePhraseWindowsForShots } from '../src/shared/timing';
import { getAssetsRoot } from './desktopConfig';
import {
  getAiClient,
  isAuthError,
  isRateLimitError,
  isTransientUnavailableError,
  isZeroQuotaError,
  parseJsonFromGeminiResponse,
  sanitizeApiKey,
  withGeminiRetry,
} from './gemini';

export interface ResearchAiClient {
  models: {
    generateContent: (params: GenerateContentParameters) => Promise<GenerateContentResponse>;
  };
}

export interface RunScriptResearchOptions {
  title: string;
  script: string;
  existingCharacters?: CharacterDef[];
  skipRemote?: boolean;
  force?: boolean;
  cacheDir?: string;
  aiClient?: ResearchAiClient;
  project?: Project;
  budgetLimit?: number;
}

const DEFAULT_RESEARCH_PROJECT_BUDGET = 12;

export function getResearchModelId(): string {
  return (
    process.env.GEMINI_RESEARCH_MODEL?.trim() ||
    process.env.GEMINI_TEXT_MODEL?.trim() ||
    'gemini-4-hydrogen'
  );
}

export function getResearchProjectBudgetLimit(project?: Project, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.floor(override);
  }
  const projectLimit = project?.geminiBudgets?.researchLimit;
  if (typeof projectLimit === 'number' && Number.isFinite(projectLimit) && projectLimit >= 0) {
    return Math.floor(projectLimit);
  }
  const envLimit = Number(process.env.GEMINI_RESEARCH_PROJECT_BUDGET);
  if (Number.isFinite(envLimit) && envLimit >= 0) {
    return Math.floor(envLimit);
  }
  return DEFAULT_RESEARCH_PROJECT_BUDGET;
}

export function getResearchCacheDir(overrideDir?: string): string {
  return overrideDir?.trim() || path.join(getAssetsRoot(), 'research');
}

export function computeResearchPromptHash(params: {
  title: string;
  script: string;
  eraLabel: string;
  countryRegion: string;
}): string {
  const payload = JSON.stringify({
    version: 2,
    title: params.title.trim().toLowerCase(),
    script: params.script.trim(),
    eraLabel: params.eraLabel.trim().toLowerCase(),
    countryRegion: params.countryRegion.trim().toLowerCase(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

interface RawGeminiResearchPayload
  extends Omit<Partial<ResearchReport>, 'factChecks' | 'visualReferencePack'> {
  factChecks?: Array<{
    id?: string;
    kind?: string;
    subject?: string;
    claim?: string;
    verdict?: string;
    explanation?: string;
    sourceIndex?: number;
    sourceUrl?: string;
  }>;
  visualReferencePack?: {
    era?: string;
    location?: string;
    clothingNotes?: Array<{ label?: string; note?: string; sourceIndex?: number; sourceUrl?: string }>;
    vehicleNotes?: Array<{ label?: string; note?: string; sourceIndex?: number; sourceUrl?: string }>;
    landmarkNotes?: Array<{ label?: string; note?: string; sourceIndex?: number; sourceUrl?: string }>;
    propNotes?: Array<{ label?: string; note?: string; sourceIndex?: number; sourceUrl?: string }>;
  };
}

function resolveChunkSource(
  sources: ResearchSource[],
  sourceIndex?: unknown,
  rawUrl?: unknown,
  allowDefaultSource = false
): { sourceUrl?: string; sourceTitle?: string } {
  if (!sources.length) return {};
  if (typeof sourceIndex === 'number' && Number.isInteger(sourceIndex) && sources[sourceIndex]) {
    const src = sources[sourceIndex];
    return {
      sourceUrl: src.uri,
      sourceTitle: sanitizeGroundedShortText(src.title || src.uri, 90) || src.uri,
    };
  }
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    const matched = sanitizeGroundedUrl(rawUrl, sources);
    if (matched.sourceUrl) return matched;
  }
  if (allowDefaultSource && sources[0]) {
    return {
      sourceUrl: sources[0].uri,
      sourceTitle: sanitizeGroundedShortText(sources[0].title || sources[0].uri, 90) || sources[0].uri,
    };
  }
  return {};
}

function normalizeFactKind(raw: unknown): FactClaimKind {
  const k = String(raw || '').trim().toLowerCase();
  if (k === 'date' || k === 'name' || k === 'number' || k === 'claim') return k;
  return 'claim';
}

function normalizeFactVerdict(raw: unknown): FactCheckVerdict {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'supported' || v === 'unsupported' || v === 'unclear') return v;
  return 'unclear';
}

function normalizeVisualNotes(
  category: VisualReferenceNote['category'],
  rawList: Array<{ label?: string; note?: string; sourceIndex?: number; sourceUrl?: string }> | undefined,
  fallbackList: VisualReferenceNote[],
  sources: ResearchSource[]
): VisualReferenceNote[] {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return fallbackList.map((item) => ({
      ...item,
      note: sanitizeGroundedShortText(item.note, MAX_VISUAL_NOTE_CHARS),
    }));
  }
  const normalized: VisualReferenceNote[] = [];
  for (const raw of rawList.slice(0, 6)) {
    const label = sanitizeGroundedShortText(raw?.label, 48);
    const note = sanitizeGroundedShortText(raw?.note, MAX_VISUAL_NOTE_CHARS);
    if (!label && !note) continue;
    const link = resolveChunkSource(sources, raw?.sourceIndex, raw?.sourceUrl, true);
    normalized.push({
      category,
      label: label || category,
      note: note || label,
      ...link,
    });
  }
  return normalized.length ? normalized : fallbackList;
}

function normalizeFactChecks(
  rawList: RawGeminiResearchPayload['factChecks'],
  candidates: FactCheckClaim[],
  sources: ResearchSource[]
): FactCheckClaim[] {
  const out: FactCheckClaim[] = [];
  const seenKey = new Set<string>();

  if (Array.isArray(rawList)) {
    for (let i = 0; i < rawList.length && out.length < 20; i++) {
      const item = rawList[i];
      const kind = normalizeFactKind(item?.kind);
      const subject = sanitizeGroundedShortText(item?.subject, 64);
      const claim = sanitizeGroundedShortText(item?.claim, MAX_FACT_CLAIM_CHARS);
      if (!subject && !claim) continue;
      const verdict = normalizeFactVerdict(item?.verdict);
      const explanation =
        sanitizeGroundedShortText(item?.explanation, MAX_FACT_CLAIM_CHARS) ||
        (verdict === 'supported'
          ? 'Supported by Search grounding results.'
          : verdict === 'unsupported'
            ? 'Contradicted or unsupported by Search grounding results.'
            : 'Insufficient evidence returned from Search grounding.');
      const link = resolveChunkSource(
        sources,
        item?.sourceIndex,
        item?.sourceUrl,
        verdict !== 'unclear' && sources.length > 0
      );
      // Never claim supported without a real grounding source if sources exist or if ungrounded
      const resolvedVerdict: FactCheckVerdict =
        verdict === 'supported' && !link.sourceUrl && sources.length === 0 ? 'unclear' : verdict;
      const key = `${kind}:${(subject || claim).toLowerCase()}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      out.push({
        id: sanitizeGroundedShortText(item?.id, 32) || `fc_${kind}_${out.length + 1}`,
        kind,
        subject: subject || claim.slice(0, 40),
        claim: claim || subject,
        verdict: resolvedVerdict,
        explanation,
        ...link,
      });
    }
  }

  for (const cand of candidates) {
    const subjLower = cand.subject.toLowerCase();
    const alreadyCovered = out.some(
      (f) =>
        f.kind === cand.kind &&
        (f.subject.toLowerCase() === subjLower ||
          f.subject.toLowerCase().includes(subjLower) ||
          subjLower.includes(f.subject.toLowerCase()))
    );
    if (!alreadyCovered && out.length < 20) {
      out.push({
        ...cand,
        id: `fc_${cand.kind}_${out.length + 1}`,
      });
    }
  }

  return out;
}

export async function runScriptResearch(opts: RunScriptResearchOptions): Promise<{
  analysis: ScriptAnalysis;
  research: ResearchReport;
}> {
  const cleanScript = (opts.script || '').trim() || opts.title || 'Cartoon short';
  const analysis = analyzeScriptEntities(cleanScript, opts.title, opts.existingCharacters || []);
  const fallbackBase = buildProceduralResearchFallback(analysis, cleanScript, opts.existingCharacters || []);
  const candidateClaims = extractScriptFactCandidates(cleanScript);
  const promptHash = computeResearchPromptHash({
    title: opts.title || '',
    script: cleanScript,
    eraLabel: analysis.eraLabel,
    countryRegion: analysis.countryRegion,
  });
  const cacheDir = getResearchCacheDir(opts.cacheDir);
  const cachePath = path.join(cacheDir, `${promptHash}.json`);
  const budgetLimit = getResearchProjectBudgetLimit(opts.project, opts.budgetLimit);
  const currentUsed = Math.max(0, Math.floor(opts.project?.geminiBudgets?.researchCalls ?? 0));

  const configuredModel = getResearchModelId();

  // Check SHA-256 disk cache first (cache hits never consume Gemini budget)
  if (!opts.force && fsSync.existsSync(cachePath)) {
    try {
      const raw = await fs.readFile(cachePath, 'utf8');
      const cached = JSON.parse(raw) as ResearchReport;
      if (cached && Array.isArray(cached.factChecks) && cached.visualReferencePack) {
        return {
          analysis,
          research: {
            ...cached,
            promptHash,
            cached: true,
            budgetUsed: currentUsed,
            budgetLimit,
            budgetExceeded: false,
          },
        };
      }
    } catch {
      // Ignore corrupt cache and recompute cleanly
    }
  }

  const withFallbackMeta = (extra?: Partial<ResearchReport>): ResearchReport => ({
    ...fallbackBase,
    promptHash,
    cached: false,
    fallbackUsed: true,
    isGrounded: false,
    groundingModel: configuredModel,
    groundingSources: [],
    factChecks: candidateClaims,
    budgetUsed: currentUsed,
    budgetLimit,
    ...extra,
  });

  const apiKey = sanitizeApiKey(process.env.GEMINI_API_KEY);
  const hasApiKey = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
  if (opts.skipRemote || (!hasApiKey && !opts.aiClient)) {
    return {
      analysis,
      research: withFallbackMeta({ budgetExceeded: false }),
    };
  }

  if (currentUsed >= budgetLimit) {
    return {
      analysis,
      research: withFallbackMeta({ budgetExceeded: true }),
    };
  }

  const candidatePromptList = candidateClaims
    .map((c, idx) => `${idx + 1}. [${c.kind}] "${c.subject}" — "${c.claim}"`)
    .join('\n');

  const promptContents = `You are a historical & visual research director preparing pre-production fact verification and a visual reference pack for an animated short (Hybrid 2D characters in 3D environments).
Use Google Search to ground real-world period facts, dates, names, numbers, claims, clothing, vehicles, landmarks, and props BEFORE returning JSON.

COPYRIGHT & SAFETY RULES (STRICT):
- NEVER copy external images, image URLs, HTML, markdown image embeds, or long verbatim passages.
- Write concise ORIGINAL summary notes only (max 160 characters per note or explanation).
- Only cite sources returned by Google Search using 0-based "sourceIndex" matching the grounding results.

Title: ${opts.title}
Detected Era/Region: ${analysis.eraLabel} / ${analysis.countryRegion}
Script:
"""
${cleanScript}
"""

Script factual items to verify (verify EVERY item below plus any additional dates/names/numbers/claims in the script):
${candidatePromptList || '(extract all dates, names, numbers, and factual claims from the script)'}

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
  "factChecks": [
    {
      "kind": "date" | "name" | "number" | "claim",
      "subject": string,
      "claim": string,
      "verdict": "supported" | "unsupported" | "unclear",
      "explanation": string,
      "sourceIndex": number
    }
  ],
  "visualReferencePack": {
    "era": string,
    "location": string,
    "clothingNotes": [{ "label": string, "note": string, "sourceIndex": number }],
    "vehicleNotes": [{ "label": string, "note": string, "sourceIndex": number }],
    "landmarkNotes": [{ "label": string, "note": string, "sourceIndex": number }],
    "propNotes": [{ "label": string, "note": string, "sourceIndex": number }]
  },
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
}`;

  try {
    const response = opts.aiClient
      ? await opts.aiClient.models.generateContent({
          model: configuredModel,
          contents: promptContents,
          config: {
            tools: [{ googleSearch: {} }],
          },
        })
      : await withGeminiRetry(
          'runScriptResearch',
          async (_attempt, model) =>
            getAiClient().models.generateContent({
              model,
              contents: promptContents,
              config: {
                tools: [{ googleSearch: {} }],
              },
            }),
          {
            models: [configuredModel, 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
          }
        );

    const parsed = parseJsonFromGeminiResponse<RawGeminiResearchPayload>(response);
    const candidates = (
      response as {
        candidates?: Array<{
          groundingMetadata?: {
            groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          };
        }>;
      }
    ).candidates;
    const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const seenUris = new Set<string>();
    const groundingSources: ResearchSource[] = [];
    for (const ch of chunks) {
      const uri = ch?.web?.uri?.trim();
      if (!uri || !/^https?:\/\//i.test(uri)) continue;
      if (/\.(?:png|jpe?g|webp|gif|svg|bmp|avif)(?:\?|$)/i.test(uri)) continue;
      if (seenUris.has(uri)) continue;
      seenUris.add(uri);
      groundingSources.push({
        title: sanitizeGroundedShortText(ch.web?.title?.trim() || uri, 90) || uri,
        uri,
      });
    }

    const data = parsed.data || {};
    const mergedRefs: CharacterReferenceSpec[] =
      Array.isArray(data.characterReferences) && data.characterReferences.length
        ? data.characterReferences.map((cr) => ({
            ...cr,
            silhouetteNotes: sanitizeGroundedShortText(cr.silhouetteNotes, MAX_VISUAL_NOTE_CHARS),
            facialAndHairTraits: sanitizeGroundedShortText(cr.facialAndHairTraits, MAX_VISUAL_NOTE_CHARS),
            clothingAndAccessories: sanitizeGroundedShortText(cr.clothingAndAccessories, MAX_VISUAL_NOTE_CHARS),
            historicalAccuracyNotes: sanitizeGroundedShortText(cr.historicalAccuracyNotes, MAX_VISUAL_NOTE_CHARS),
            artisticInterpretationNotes: sanitizeGroundedShortText(
              cr.artisticInterpretationNotes,
              MAX_VISUAL_NOTE_CHARS
            ),
          }))
        : fallbackBase.characterReferences;

    const factChecks = normalizeFactChecks(data.factChecks, candidateClaims, groundingSources);
    const fallbackPack =
      fallbackBase.visualReferencePack || buildProceduralVisualReferencePack(analysis, fallbackBase);
    const rawPack = data.visualReferencePack;
    const visualReferencePack: VisualReferencePack = {
      era: sanitizeGroundedShortText(rawPack?.era, 120) || fallbackPack.era,
      location: sanitizeGroundedShortText(rawPack?.location, 120) || fallbackPack.location,
      clothingNotes: normalizeVisualNotes(
        'clothing',
        rawPack?.clothingNotes,
        fallbackPack.clothingNotes,
        groundingSources
      ),
      vehicleNotes: normalizeVisualNotes(
        'vehicle',
        rawPack?.vehicleNotes,
        fallbackPack.vehicleNotes,
        groundingSources
      ),
      landmarkNotes: normalizeVisualNotes(
        'landmark',
        rawPack?.landmarkNotes,
        fallbackPack.landmarkNotes,
        groundingSources
      ),
      propNotes: normalizeVisualNotes('prop', rawPack?.propNotes, fallbackPack.propNotes, groundingSources),
    };
    visualReferencePack.summaryPromptBlock = buildVisualReferencePromptBlock(visualReferencePack);

    const nextBudgetUsed = currentUsed + 1;

    const report: ResearchReport = {
      researchedAt: new Date().toISOString(),
      isGrounded: groundingSources.length > 0 || Boolean(data.factChecks?.length),
      groundingModel: configuredModel,
      promptHash,
      cached: false,
      fallbackUsed: !parsed.data,
      budgetUsed: nextBudgetUsed,
      budgetLimit,
      budgetExceeded: false,
      eraSummary: sanitizeGroundedShortText(data.eraSummary, 160) || fallbackBase.eraSummary,
      periodYear: analysis.periodYear,
      countryRegion: analysis.countryRegion,
      architectureNotes:
        sanitizeGroundedShortText(data.architectureNotes, MAX_VISUAL_NOTE_CHARS) || fallbackBase.architectureNotes,
      clothingNotes:
        sanitizeGroundedShortText(data.clothingNotes, MAX_VISUAL_NOTE_CHARS) || fallbackBase.clothingNotes,
      vehicleNotes:
        sanitizeGroundedShortText(data.vehicleNotes, MAX_VISUAL_NOTE_CHARS) || fallbackBase.vehicleNotes,
      propNotes: sanitizeGroundedShortText(data.propNotes, MAX_VISUAL_NOTE_CHARS) || fallbackBase.propNotes,
      lightingWeatherNotes:
        sanitizeGroundedShortText(data.lightingWeatherNotes, MAX_VISUAL_NOTE_CHARS) ||
        fallbackBase.lightingWeatherNotes,
      verifiedFacts:
        Array.isArray(data.verifiedFacts) && data.verifiedFacts.length
          ? data.verifiedFacts
              .map((v) => sanitizeGroundedShortText(String(v), MAX_FACT_CLAIM_CHARS))
              .filter(Boolean)
          : fallbackBase.verifiedFacts,
      artisticInterpretations:
        Array.isArray(data.artisticInterpretations) && data.artisticInterpretations.length
          ? data.artisticInterpretations
              .map((v) => sanitizeGroundedShortText(String(v), MAX_FACT_CLAIM_CHARS))
              .filter(Boolean)
          : fallbackBase.artisticInterpretations,
      groundingSources,
      characterReferences: mergedRefs,
      factChecks,
      visualReferencePack,
    };

    if (parsed.data) {
      await fs.mkdir(cacheDir, { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify(report, null, 2), 'utf8').catch(() => undefined);
    }

    return { analysis, research: report };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    const is404 =
      status === 404 ||
      msg.includes('404') ||
      msg.includes('not_found') ||
      msg.includes('no longer available');
    if (
      !isAuthError(err) &&
      !isRateLimitError(err) &&
      !isZeroQuotaError(err) &&
      !isTransientUnavailableError(err) &&
      !is404
    ) {
      console.warn(
        '[research] Grounded search fell back to procedural research:',
        err instanceof Error ? err.message : String(err)
      );
    }
    return {
      analysis,
      research: withFallbackMeta({ budgetExceeded: false }),
    };
  }
}

export async function analyzeAndPlanProject(
  project: Project,
  options: {
    skipRemoteResearch?: boolean;
    forceResearch?: boolean;
    aiClient?: ResearchAiClient;
    cacheDir?: string;
    budgetLimit?: number;
  } = {}
): Promise<Project> {
  const scriptText = (project.script || project.title || '').trim();
  const existingChars = project.shotPlan?.characters || [];
  const analysis = analyzeScriptEntities(scriptText, project.title, existingChars);
  const currentHash = computeResearchPromptHash({
    title: project.title || '',
    script: scriptText || 'Cartoon short',
    eraLabel: analysis.eraLabel,
    countryRegion: analysis.countryRegion,
  });

  let research: ResearchReport;
  const hasCompleteExistingResearch = Boolean(
    !options.forceResearch &&
      project.research &&
      project.analysis?.recommendedBiome === analysis.recommendedBiome &&
      project.research.characterReferences.length > 0 &&
      project.research.promptHash === currentHash &&
      Array.isArray(project.research.factChecks) &&
      project.research.factChecks.length > 0 &&
      project.research.visualReferencePack
  );

  if (hasCompleteExistingResearch) {
    research = project.research!;
  } else {
    const res = await runScriptResearch({
      title: project.title,
      script: scriptText,
      existingCharacters: existingChars,
      skipRemote: options.skipRemoteResearch,
      force: options.forceResearch,
      aiClient: options.aiClient,
      cacheDir: options.cacheDir,
      project,
      budgetLimit: options.budgetLimit,
    });
    research = res.research;
  }

  const nextResearchBudgetLimit =
    research.budgetLimit ?? project.geminiBudgets?.researchLimit ?? getResearchProjectBudgetLimit(project, options.budgetLimit);
  const nextResearchCalls =
    research.budgetUsed ?? project.geminiBudgets?.researchCalls ?? 0;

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

  const MILITARY_MARCH_RE =
    /\b(thousands\s+of\s+soldiers|soldiers?\s+march|marched\s+through|regiments?|battalions?|army|armies|parade|troops)\b/i;
  const isMilitaryMarch = MILITARY_MARCH_RE.test(scriptText);

  // Derive crowds for EnvironmentBlueprint
  const blueprintCrowds =
    analysis.recommendedBiome === 'historic_street' && isMilitaryMarch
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

  // Synthesize rich visual treatment & specific title when user pasted a raw script directly
  const existingSummary = (project.visualPlanSummary || '').trim();
  const inferredSummary =
    existingSummary ||
    [
      `${analysis.eraLabel} visual treatment set in ${analysis.setting} (${analysis.countryRegion}, ${analysis.timeOfDay}).`,
      analysis.visualActionBeats.length
        ? `Key visual beats: ${analysis.visualActionBeats.slice(0, 5).join(' -> ')}.`
        : '',
      research.architectureNotes ? `Environment: ${research.architectureNotes}.` : '',
      research.clothingNotes ? `Costume palette: ${research.clothingNotes}.` : '',
    ]
      .filter(Boolean)
      .join(' ');

  const rawTitle = (project.title || '').trim();
  const isGenericTitle =
    !rawTitle || /^(auto-produced short|untitled(\s+(short|video|project))?|custom script|new project)$/i.test(rawTitle);
  let inferredTitle = rawTitle || 'Untitled Short';
  if (isGenericTitle && scriptText) {
    const leadName = bibleSourceChars[0]?.name;
    if (/eiffel tower/i.test(scriptText) && leadName) {
      inferredTitle = `${leadName} & The Eiffel Tower`;
    } else if (leadName && analysis.periodYear) {
      inferredTitle = `${leadName} (${analysis.periodYear})`;
    } else if (analysis.setting && analysis.setting !== 'Dramatic narrative setting') {
      inferredTitle = analysis.setting;
    } else {
      const firstWords = scriptText.replace(/[^a-zA-Z0-9\s'-]/g, ' ').trim().split(/\s+/).slice(0, 6).join(' ');
      if (firstWords) inferredTitle = firstWords;
    }
  }

  return {
    ...project,
    title: inferredTitle,
    visualPlanSummary: inferredSummary,
    analysis,
    research,
    blueprint,
    artDirectionLock: artLock,
    propSpecs,
    environmentBlueprints,
    characterBible,
    geminiBudgets: {
      ...(project.geminiBudgets || {}),
      researchCalls: nextResearchCalls,
      researchLimit: nextResearchBudgetLimit,
    },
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
  const isPre1945 =
    ((analysis.periodYear ?? 1900) < 1945) ||
    /\b(18\d\d|19[0-3]\d|19th|early 20th|historic|victorian|belles? epoque)\b/i.test(analysis.eraLabel);

  for (let i = 0; i < analysis.characters.length; i++) {
    const c = analysis.characters[i];
    const idLower = String(c?.id || '').toLowerCase();
    const nameLower = String(c?.name || '').toLowerCase();
    const roleLower = String(c?.role || '').toLowerCase();
    const detailsLower = String(c?.eraDetails || '').toLowerCase();
    const combined = `${idLower} ${nameLower} ${roleLower} ${detailsLower}`;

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
    } else if (
      idLower.includes('stranger') ||
      nameLower.includes('mysterious') ||
      nameLower.includes('stranger') ||
      roleLower.includes('con man') ||
      idLower.includes('lustig') ||
      detailsLower.includes('fedora')
    ) {
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: c.name,
            role: c.role,
            presetId: 'mysterious_stranger',
            visualDescription: c.eraDetails,
            identityType: c.identityType === 'named' ? 'named' : 'unnamed',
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
      const periodPresets = ['townsfolk_m', 'elder_statesman', 'historic_civilian_m', 'historical_statesman'];
      const chosenPreset =
        /\b(woman|lady|girl|mother|wife|queen)\b/.test(combined)
          ? isPre1945
            ? 'townsfolk_f'
            : 'modern_woman'
          : isPre1945 || /\b(dealer|merchant|buyer|investor|banker|statesman|gentleman)\b/.test(combined)
            ? periodPresets[i % periodPresets.length]
            : 'modern_man';
      add(
        hydrateCharacterFromAi(
          {
            id: c.id,
            name: c.name,
            role: c.role,
            presetId: chosenPreset,
            visualDescription: c.eraDetails,
            identityType: c.identityType === 'named' || c.identityType === 'historical_figure' ? 'named' : 'unnamed',
          },
          i
        )
      );
    }
  }

  const hasSoldierReq = analysis.crowdRequirements.some((r) => r.role === 'soldier');
  if (analysis.recommendedBiome === 'historic_street' && chars.length === 0) {
    if (hasSoldierReq) {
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
    } else {
      add(
        hydrateCharacterFromAi(
          {
            id: 'street_gentleman',
            name: 'City Gentleman',
            role: 'Protagonist',
            presetId: isPre1945 ? 'townsfolk_m' : 'historic_civilian_m',
            visualDescription: 'Period-dressed urban gentleman on a European boulevard',
            identityType: 'unnamed',
          },
          0
        )
      );
    }
  }

  if (chars.length === 0) {
    const firstRef = research?.characterReferences?.[0];
    add(
      hydrateCharacterFromAi(
        {
          id: firstRef?.characterId || 'lead_character',
          name: firstRef?.name || 'Lead Character',
          role: 'Protagonist',
          presetId: isPre1945 ? 'townsfolk_m' : 'modern_man',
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

  // Build synchronized phrase windows (coalescing micro-comma fragments into playable shot beats)
  let windows: { index: number; text: string; startFrame: number; endFrame: number }[] = [];
  if (project.timing?.phrases?.length) {
    const raw = project.timing.phrases;
    const totalVoiceFrames = Math.max(
      raw[raw.length - 1]?.f1 || 0,
      Math.round((project.timing.duration || 0) * fps)
    );
    windows = coalescePhraseWindowsForShots(raw, totalVoiceFrames, fps);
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

  const MILITARY_MARCH_RE =
    /\b(thousands\s+of\s+soldiers|soldiers?\s+march|marched\s+through|regiments?|battalions?|army|armies|parade|troops)\b/i;
  const isMilitaryMarchStory = MILITARY_MARCH_RE.test(scriptText);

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
    } else if (chosenBiome === 'historic_street' && isMilitaryMarchStory) {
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
      const act0 = sa.actions[0];
      const isSecondCharShot =
        characters[1] &&
        (sa.minActorCount >= 2 ||
          /\b(poisson|buyer|dealer|victim|bribe|gave|hand|check|convinced|signed|bought)\b/i.test(w.text));
      if (a0) {
        actors.push({
          characterId: a0.id,
          view: act0?.action === 'walk' ? 'side' : 'front',
          x: isSecondCharShot ? -0.9 : idx % 2 === 0 ? -0.4 : 0.4,
          z: chosenBiome === 'historic_street' ? 3.5 : 6,
          mode: act0?.action === 'walk' ? 'walk' : 'stand',
          action: (act0?.action as any) || 'talk',
          expression: idx % 3 === 1 ? 'smile' : 'calm',
        });
      }
      if (isSecondCharShot && characters[1]) {
        actors.push({
          characterId: characters[1].id,
          view: 'front',
          x: 1.1,
          z: chosenBiome === 'historic_street' ? 3.7 : 6.2,
          mode: 'stand',
          expression: /\bembarrassed\b/i.test(w.text) ? 'sad' : 'worried',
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
          : chosenBiome === 'historic_street' && isMilitaryMarchStory
            ? 'Elevated wide boulevard 3/4 view'
            : idx % 2 === 1
              ? 'Reverse-angle medium shot'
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
          : chosenBiome === 'historic_street' && isMilitaryMarchStory
            ? [1.5, 4.4, 18.0 - idx * 2.0]
            : [idx % 2 === 0 ? 2.2 : -2.2, 2.0, chosenBiome === 'historic_street' ? 10.5 : 13.0],
      camStartLook:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [5.3, 1.35, -0.1]
            : isGasCarBeat
              ? [-2.4, 1.15, 0.6]
              : [0.2, 1.3, 0.4]
          : chosenBiome === 'historic_street' && isMilitaryMarchStory
            ? [0, 1.35, -5]
            : [0, 1.3, chosenBiome === 'historic_street' ? 3.5 : 6],
      camEndPos:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [3.5, 1.85, 4.9]
            : isGasCarBeat
              ? [1.8, 1.9, 7.6]
              : [2.2, 2.1, 11.4]
          : chosenBiome === 'historic_street' && isMilitaryMarchStory
            ? [-1.1, 3.5, 12.8 - idx * 1.5]
            : [idx % 2 === 0 ? 1.4 : -1.4, 1.85, chosenBiome === 'historic_street' ? 8.8 : 11.2],
      camEndLook:
        chosenBiome === 'highway_gas_station'
          ? isGasStrangerBeat
            ? [5.5, 1.35, -0.1]
            : isGasCarBeat
              ? [-2.6, 1.15, 0.5]
              : [0.2, 1.3, 0.4]
          : chosenBiome === 'historic_street' && isMilitaryMarchStory
            ? [0, 1.35, -8]
            : [0, 1.3, chosenBiome === 'historic_street' ? 3.5 : 6],
      fovStart: isGasStrangerBeat ? 36 : 42,
      fovEnd: isGasStrangerBeat ? 33 : 38,
      transition: idx === 0 ? 'cut' : 'glide',
      energy: chosenBiome === 'highway_gas_station' ? 'calm' : 'balanced',
      isTwist: idx === Math.floor(windows.length * 0.6),
      actors,
      crowds: chosenBiome === 'historic_street' && isMilitaryMarchStory ? buildHistoricMarchCrowds(idx) : undefined,
      sceneObjects: undefined,
      visualAnalysis: sa,
      sfxCues: chosenBiome === 'highway_gas_station'
        ? [{ kind: 'crickets', offsetSec: 0.1 }]
        : chosenBiome === 'historic_street'
          ? [{ kind: 'step_soft', offsetSec: 0.15 }]
          : [{ kind: 'whoosh', offsetSec: 0.1 }],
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
