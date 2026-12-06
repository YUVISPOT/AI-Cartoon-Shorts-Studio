import { Type } from '@google/genai';
import { QA_FIX_ACTION_LIST, QA_FIX_ACTION_TYPES } from '../src/shared/previewQaTypes';
import type {
  LayerADeterministicReport,
  LayerBDisagreement,
  LayerBReviewResult,
  PreviewContactSheet,
  PreviewQaCategory,
  PreviewQaIssue,
  QaFixAction,
  QaFixActionType,
  SampledShotPreview,
} from '../src/shared/previewQaTypes';
import type { ShotPlan } from '../src/shared/types';
import { getAiClient, parseJsonFromGeminiResponse, withGeminiRetry } from './gemini';

export const LAYER_B_VISION_RUBRIC =
  "Does each shot show what the narration says? Is the main character's face visible and large enough? Are props recognizable? Is there variety in shot size and pose? Is there a hook in the first 2 seconds, escalation and a clear final beat? Any wrong costumes, floating or overlapping objects, or empty boring frames?";

const GEOMETRY_DETERMINISTIC_CATEGORIES = new Set<PreviewQaCategory>([
  'geometry',
  'framing',
  'caption',
  'motion',
  'composition',
  'blur',
]);

const VALID_CATEGORIES = new Set<PreviewQaCategory>([
  'geometry',
  'framing',
  'caption',
  'motion',
  'blur',
  'continuity',
  'crowd',
  'story',
  'composition',
]);

const GEOMETRY_CLAIM_RE =
  /\b(missing\s+from\s+frame|out\s+of\s+frame|cut\s*off|too\s+small|face\s+(is\s+)?hidden|occlud|covers?\s+the\s+face|caption\s+overlap|no\s+camera\s+motion|static\s+camera|flat\s+ground\s+fills|wall\s+dominates|terrain\s+clip|floating|overlapping\s+objects?)\b/i;

export interface PreviewVisionReviewInput {
  plan: ShotPlan;
  shots: SampledShotPreview[];
  contactSheets: PreviewContactSheet[];
  layerAReport: LayerADeterministicReport;
}

export interface HumanFeedbackParseResult {
  actions: QaFixAction[];
  lessonRule: string;
  usedMock: boolean;
  rawResponseText: string;
}

export interface PreviewVisionClient {
  readonly isMock: boolean;
  reviewContactSheets(input: PreviewVisionReviewInput): Promise<LayerBReviewResult>;
  parseHumanFeedback(params: {
    note: string;
    shotIndex?: number;
    plan: ShotPlan;
  }): Promise<HumanFeedbackParseResult>;
}

interface RawGeminiFixAction {
  type?: string;
  shotIndex?: number;
  targetId?: string;
  direction?: string;
  toShotType?: string;
  role?: string;
  poseAction?: string;
  expression?: string;
  kind?: string;
  swapWithShotIndex?: number;
  reason?: string;
  params?: Record<string, unknown>;
}

interface RawGeminiIssue {
  shotIndex?: number;
  severity?: string;
  category?: string;
  evidence?: string;
  fixAction?: RawGeminiFixAction;
}

interface RawGeminiVisionResponse {
  issues?: RawGeminiIssue[];
}

const VISION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    issues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          shotIndex: { type: Type.INTEGER },
          severity: { type: Type.STRING, enum: ['error', 'warning'] },
          category: {
            type: Type.STRING,
            enum: ['geometry', 'framing', 'caption', 'motion', 'blur', 'continuity', 'crowd', 'story', 'composition'],
          },
          evidence: { type: Type.STRING },
          fixAction: {
            type: Type.OBJECT,
            properties: {
              type: { type: Type.STRING, enum: [...QA_FIX_ACTION_LIST] },
              shotIndex: { type: Type.INTEGER },
              targetId: { type: Type.STRING },
              direction: { type: Type.STRING },
              toShotType: { type: Type.STRING },
              role: { type: Type.STRING },
              poseAction: { type: Type.STRING },
              expression: { type: Type.STRING },
              kind: { type: Type.STRING },
              swapWithShotIndex: { type: Type.INTEGER },
              reason: { type: Type.STRING },
            },
            required: ['type', 'shotIndex'],
          },
        },
        required: ['shotIndex', 'severity', 'category', 'evidence', 'fixAction'],
      },
    },
  },
  required: ['issues'],
};

const FEEDBACK_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lessonRule: { type: Type.STRING },
    actions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING, enum: [...QA_FIX_ACTION_LIST] },
          shotIndex: { type: Type.INTEGER },
          targetId: { type: Type.STRING },
          direction: { type: Type.STRING },
          toShotType: { type: Type.STRING },
          role: { type: Type.STRING },
          poseAction: { type: Type.STRING },
          expression: { type: Type.STRING },
          kind: { type: Type.STRING },
          swapWithShotIndex: { type: Type.INTEGER },
          reason: { type: Type.STRING },
        },
        required: ['type', 'shotIndex'],
      },
    },
  },
  required: ['lessonRule', 'actions'],
};

function normalizeCategory(raw: unknown): PreviewQaCategory {
  const s = String(raw || '').toLowerCase().trim() as PreviewQaCategory;
  return VALID_CATEGORIES.has(s) ? s : 'story';
}

function normalizeFixAction(raw: RawGeminiFixAction | undefined, fallbackShotIdx: number, maxShotIdx: number): QaFixAction | null {
  if (!raw || typeof raw.type !== 'string') return null;
  const type = raw.type.trim() as QaFixActionType;
  if (!QA_FIX_ACTION_TYPES.has(type)) return null;

  const sIdxRaw = typeof raw.shotIndex === 'number' && Number.isFinite(raw.shotIndex) ? Math.round(raw.shotIndex) : fallbackShotIdx;
  const shotIndex = Math.max(0, Math.min(maxShotIdx, sIdxRaw));

  const params: Record<string, unknown> = { ...(raw.params || {}) };
  if (raw.targetId) params.targetId = raw.targetId;
  if (raw.direction) params.direction = raw.direction;
  if (raw.toShotType) params.to = raw.toShotType;
  if (raw.role) params.role = raw.role;
  if (raw.poseAction) params.action = raw.poseAction;
  if (raw.expression) params.expression = raw.expression;
  if (raw.kind) params.addKind = raw.kind;
  if (typeof raw.swapWithShotIndex === 'number' && Number.isFinite(raw.swapWithShotIndex)) {
    params.withShotIndex = Math.max(0, Math.min(maxShotIdx, Math.round(raw.swapWithShotIndex)));
  }

  return {
    type,
    shotIndex,
    ...(Object.keys(params).length ? { params } : {}),
    ...(raw.reason ? { reason: String(raw.reason).slice(0, 200) } : {}),
  };
}

/**
 * Parses Gemini JSON and enforces:
 * 1) Strict fixAction allowlist (QA_FIX_ACTION_TYPES)
 * 2) Deterministic geometry guard: Gemini's findings NEVER override a passing deterministic geometry check.
 */
export function parseAndFilterLayerBResponse(params: {
  rawJsonText: string;
  plan: ShotPlan;
  layerAReport: LayerADeterministicReport;
}): { issues: PreviewQaIssue[]; disagreements: LayerBDisagreement[] } {
  const shots = params.plan.shots || [];
  const maxShotIdx = Math.max(0, shots.length - 1);

  let parsed: RawGeminiVisionResponse | null = null;
  const stripped = (params.rawJsonText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (stripped) {
    try {
      parsed = JSON.parse(stripped) as RawGeminiVisionResponse;
    } catch {
      const start = stripped.indexOf('{');
      const end = stripped.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          parsed = JSON.parse(stripped.slice(start, end + 1)) as RawGeminiVisionResponse;
        } catch {
          parsed = null;
        }
      }
    }
  }

  const rawIssues = Array.isArray(parsed?.issues) ? parsed!.issues! : [];
  const layerAChecked = new Set(params.layerAReport.checksRun || []);
  const layerAFailedByShotCat = new Map<string, PreviewQaIssue[]>();
  for (const issue of params.layerAReport.issues) {
    const cat = issue.category || 'geometry';
    const key = `${issue.shotIndex}:${cat}`;
    const arr = layerAFailedByShotCat.get(key) || [];
    arr.push(issue);
    layerAFailedByShotCat.set(key, arr);
  }

  const accepted: PreviewQaIssue[] = [];
  const disagreements: LayerBDisagreement[] = [];

  for (let idx = 0; idx < rawIssues.length; idx++) {
    const ri = rawIssues[idx];
    if (!ri || typeof ri !== 'object') continue;
    const shotIndex =
      typeof ri.shotIndex === 'number' && Number.isFinite(ri.shotIndex)
        ? Math.max(0, Math.min(maxShotIdx, Math.round(ri.shotIndex)))
        : 0;
    const category = normalizeCategory(ri.category);
    const evidence = String(ri.evidence || '').trim();
    if (!evidence) continue;

    const fixAction = normalizeFixAction(ri.fixAction, shotIndex, maxShotIdx);
    if (!fixAction) {
      // Strictly reject unsupported fixAction types
      continue;
    }

    const severity: 'error' | 'warning' = ri.severity === 'error' ? 'error' : 'warning';

    // Geometry / deterministic check guard:
    // If Layer B makes a geometry/framing/caption/motion/composition/blur claim (or uses geometry language),
    // and Layer A ran those deterministic checks for this shot cleanly (zero matching Layer A issues),
    // Layer A's deterministic geometry result wins and the disagreement is logged.
    const isGeometryCategory = GEOMETRY_DETERMINISTIC_CATEGORIES.has(category);
    const isGeometryEvidenceClaim = GEOMETRY_CLAIM_RE.test(evidence);
    const deterministicHasChecks = layerAChecked.size > 0;

    if (deterministicHasChecks && (isGeometryCategory || isGeometryEvidenceClaim)) {
      const sameCategoryIssues = layerAFailedByShotCat.get(`${shotIndex}:${category}`) || [];
      const anyGeometryLayerAIssue = ['geometry', 'framing', 'caption', 'motion', 'composition', 'blur'].some(
        (c) => (layerAFailedByShotCat.get(`${shotIndex}:${c}`)?.length ?? 0) > 0
      );

      const deterministicPassedThisDomain = isGeometryCategory
        ? sameCategoryIssues.length === 0
        : !anyGeometryLayerAIssue;

      if (deterministicPassedThisDomain) {
        disagreements.push({
          shotIndex,
          category,
          evidence,
          layerAReason: `Layer A deterministic ${isGeometryCategory ? category : 'geometry/framing'} check passed cleanly on Shot ${shotIndex + 1}; kept deterministic result.`,
        });
        continue;
      }
      // If Layer A already caught and emitted an issue in this exact (shotIndex, category), do not double-penalize.
      if (sameCategoryIssues.length > 0) {
        continue;
      }
    }

    const shot = shots[shotIndex];
    accepted.push({
      shotIndex,
      frame: shot?.startFrame ?? 0,
      severity,
      code: `VISION_${category.toUpperCase()}`,
      evidence,
      category,
      source: 'layer_b',
      shotId: shot?.id,
      fixAction,
    });
  }

  return { issues: accepted, disagreements };
}

function buildVisionPromptText(shots: SampledShotPreview[]): string {
  const narrationLines = shots
    .map(
      (s) =>
        `Shot ${s.shotIndex} (displayed #${s.shotIndex + 1} "${s.title}"): "${s.narration || '(no narration)'}"`
    )
    .join('\n');

  return `You are a meticulous animation director reviewing preview contact sheets (each row is 1 shot sampled at start, 25%, 50%, 75%, end frames, with Shot # and narration underneath).

EVALUATION RUBRIC:
${LAYER_B_VISION_RUBRIC}

SHOT NARRATION LIST (0-based shotIndex):
${narrationLines}

SUPPORTED FIX ACTIONS ONLY (fixAction.type MUST be one of):
${QA_FIX_ACTION_LIST.join(', ')}

INSTRUCTIONS:
- Return JSON ONLY matching the schema: { "issues": [...] }.
- Only report genuine visual/narrative issues visible in the contact sheets or clear mismatches with the shot narration.
- If a shot looks clear, readable, varied, and matches its narration, do not invent issues for it.
- Keep "evidence" concise and grounded in what is visible in the contact sheet.`;
}

/**
 * Live Gemini Vision client (1 multimodal call per iteration using contact sheets + narration + rubric).
 */
export function createGeminiPreviewVisionClient(): PreviewVisionClient {
  return {
    isMock: false,
    async reviewContactSheets(input: PreviewVisionReviewInput): Promise<LayerBReviewResult> {
      const tStart = Date.now();
      const ai = getAiClient('v1beta', { timeoutMs: 45_000 });
      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [
        { text: buildVisionPromptText(input.shots) },
      ];
      for (const sheet of input.contactSheets) {
        if (!sheet.jpegBase64) continue;
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: sheet.jpegBase64,
          },
        });
      }

      const parsed = await withGeminiRetry('previewQaVision.reviewContactSheets', async (_attempt, model) => {
        const response = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: {
            responseMimeType: 'application/json',
            responseSchema: VISION_RESPONSE_SCHEMA,
          },
        });
        return parseJsonFromGeminiResponse<RawGeminiVisionResponse>(response);
      });

      const rawResponseText = parsed.rawText || JSON.stringify(parsed.data || { issues: [] });
      const filtered = parseAndFilterLayerBResponse({
        rawJsonText: rawResponseText,
        plan: input.plan,
        layerAReport: input.layerAReport,
      });

      return {
        issues: filtered.issues,
        disagreements: filtered.disagreements,
        rawResponseText,
        usedMock: false,
        elapsedMs: Date.now() - tStart,
      };
    },

    async parseHumanFeedback({ note, shotIndex, plan }): Promise<HumanFeedbackParseResult> {
      const ai = getAiClient('v1beta', { timeoutMs: 30_000 });
      const shots = plan.shots || [];
      const shotSummary = shots
        .map(
          (s, idx) =>
            `shotIndex=${idx} (#${idx + 1}): title="${s.title}", narration="${s.narration}", actors=[${(s.actors || []).map((a) => `${a.characterId}:${a.action || 'idle'}/${a.expression}`).join(',')}], objects=[${(s.sceneObjects || []).map((o) => `${o.id || o.kind}:${o.kind}@(${o.x.toFixed(1)},${o.z.toFixed(1)})`).join(',')}], crowds=[${(s.crowds || []).map((c) => `${c.id || c.label}:${c.role}x${c.count}`).join(',')}]`
        )
        .join('\n');

      const prompt = `Convert the user's review note into concrete fix actions ONLY from the supported list and extract a reusable 1-sentence prevention lesson for future videos.

USER NOTE: "${note}"
${typeof shotIndex === 'number' ? `FLAGGED SHOT INDEX: ${shotIndex} (Shot #${shotIndex + 1})` : 'APPLIES TO: relevant shot(s) below'}

SUPPORTED ACTIONS ONLY:
${QA_FIX_ACTION_LIST.join(', ')}

SHOTS:
${shotSummary}

Return JSON only: { "lessonRule": "<short general rule under 18 words>", "actions": [...] }.
Never change narration text, timing, voiceover, or shot duration.`;

      const parsed = await withGeminiRetry('previewQaVision.parseHumanFeedback', async (_attempt, model) => {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: FEEDBACK_RESPONSE_SCHEMA,
          },
        });
        return parseJsonFromGeminiResponse<{
          lessonRule?: string;
          actions?: RawGeminiFixAction[];
        }>(response);
      });

      const maxIdx = Math.max(0, shots.length - 1);
      const actions = (parsed.data?.actions || [])
        .map((a) => normalizeFixAction(a, typeof shotIndex === 'number' ? shotIndex : 0, maxIdx))
        .filter((a): a is QaFixAction => a !== null);

      const fallback = deterministicFeedbackToActions(note, shotIndex, plan);
      return {
        actions: actions.length > 0 ? actions : fallback.actions,
        lessonRule: (parsed.data?.lessonRule || fallback.lessonRule).trim(),
        usedMock: false,
        rawResponseText: parsed.rawText,
      };
    },
  };
}

export interface MockPreviewVisionOptions {
  /** Optional synthetic raw response override per call (0-based call index) for testing disagreement/parsing behavior. */
  customJsonResponses?: Array<RawGeminiVisionResponse | string>;
  /** Optional custom issues injected by tests. */
  extraIssues?: RawGeminiIssue[];
}

/**
 * Deterministic feedback parser used by the Mock Gemini Vision Client (and as offline/fallback parser).
 */
export function deterministicFeedbackToActions(
  note: string,
  explicitShotIndex: number | undefined,
  plan: ShotPlan
): { actions: QaFixAction[]; lessonRule: string } {
  const lower = note.toLowerCase();
  const shots = plan.shots || [];
  const maxIdx = Math.max(0, shots.length - 1);

  let targetShotIndex =
    typeof explicitShotIndex === 'number' && Number.isFinite(explicitShotIndex)
      ? Math.max(0, Math.min(maxIdx, Math.round(explicitShotIndex)))
      : 0;

  if (typeof explicitShotIndex !== 'number') {
    const shotNumMatch = lower.match(/\bshot\s*#?\s*(\d+)\b/);
    if (shotNumMatch) {
      const parsedOneBased = Number.parseInt(shotNumMatch[1], 10);
      if (Number.isFinite(parsedOneBased) && parsedOneBased >= 1) {
        targetShotIndex = Math.max(0, Math.min(maxIdx, parsedOneBased - 1));
      }
    } else {
      // Match by object or narration keyword
      for (let i = 0; i < shots.length; i++) {
        const s = shots[i];
        const hay = `${s.title} ${s.narration} ${(s.sceneObjects || []).map((o) => o.kind).join(' ')}`.toLowerCase();
        const words = lower.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
        if (words.some((w) => hay.includes(w))) {
          targetShotIndex = i;
          break;
        }
      }
    }
  }

  const actions: QaFixAction[] = [];
  const primaryCharId = shots[targetShotIndex]?.actors?.[0]?.characterId;

  if (/\b(soldier|uniform|army|rifle|military)\b/.test(lower)) {
    actions.push({
      type: 'crowd.changeRole',
      shotIndex: targetShotIndex,
      params: { role: 'civilian', faction: 'neutral', clearUniform: true, removeIfUnneeded: true },
      reason: note,
    });
  } else if (/\b(crowd|civilians|dealers|onlookers)\b/.test(lower) && /\b(too\s+many|shrink|reduce|60|\d{2,}|smaller)\b/.test(lower)) {
    actions.push({
      type: 'crowd.reduceCount',
      shotIndex: targetShotIndex,
      params: { maxCount: 12, clearPrimary: true },
      reason: note,
    });
  } else if (/\b(crowd|civilians|dealers|onlookers)\b/.test(lower) && /\b(block|cover|hide|in\s+front|move\s+away|clear)\b/.test(lower)) {
    actions.push({
      type: 'crowd.moveAway',
      shotIndex: targetShotIndex,
      params: { clearActorId: primaryCharId },
      reason: note,
    });
  } else if (/\b(newspaper|sign|crate|desk|object|prop|cover|block|overlap|in\s+front|pole|lamp|streetlight|tree|bench)\b/.test(lower)) {
    const matchedKind = lower.includes('newspaper')
      ? 'newspaper'
      : lower.includes('desk')
      ? 'desk'
      : lower.includes('crate')
      ? 'crate'
      : lower.includes('streetlight') || lower.includes('pole') || lower.includes('lamp')
      ? 'streetlight'
      : lower.includes('bench')
      ? 'bench'
      : lower.includes('tree')
      ? 'tree'
      : lower.includes('sign')
      ? 'sign'
      : undefined;
    if (/\b(remove|delete|get\s+rid)\b/.test(lower)) {
      actions.push({
        type: 'object.remove',
        shotIndex: targetShotIndex,
        params: { ...(matchedKind ? { kind: matchedKind } : {}) },
        reason: note,
      });
    } else if (/\b(missing|add|show|put)\b/.test(lower) && matchedKind) {
      actions.push({
        type: 'object.replace',
        shotIndex: targetShotIndex,
        params: { addKind: matchedKind },
        reason: note,
      });
    } else {
      actions.push({
        type: 'object.move',
        shotIndex: targetShotIndex,
        params: { ...(matchedKind ? { kind: matchedKind } : {}), moveClearOfActor: primaryCharId || true, shrinkScale: true },
        reason: note,
      });
    }
  } else if (/\b(landmark|eiffel|tower|hotel|building)\b/.test(lower)) {
    actions.push({
      type: 'landmark.offset',
      shotIndex: targetShotIndex,
      params: { minSidewaysM: 3.0 },
      reason: note,
    });
  } else if (/\b(blur|whip|transition|cut)\b/.test(lower)) {
    actions.push({
      type: 'transition.shorten',
      shotIndex: targetShotIndex,
      params: { maxBlurFrames: 4 },
      reason: note,
    });
  } else if (/\b(swap|order|reorder|before|after)\b/.test(lower)) {
    actions.push({
      type: 'shot.swapOrder',
      shotIndex: targetShotIndex,
      params: { withShotIndex: targetShotIndex + 1 <= maxIdx ? targetShotIndex + 1 : Math.max(0, targetShotIndex - 1) },
      reason: note,
    });
  } else if (/\b(close|closer|bigger|zoom\s+in|push\s+in|tiny|small)\b/.test(lower)) {
    actions.push({
      type: 'camera.pushIn',
      shotIndex: targetShotIndex,
      params: { deltaFraction: 0.2 },
      reason: note,
    });
  } else if (/\b(far|wide|wider|pull\s+back|cut\s*off|crop|out\s+of\s+frame|zoom\s+out)\b/.test(lower)) {
    actions.push({
      type: 'camera.pullBack',
      shotIndex: targetShotIndex,
      params: { keepActorInFrame: primaryCharId || true, headroom: true },
      reason: note,
    });
  } else if (/\b(face|expression|smile|frown|shock|angry|sad|grin)\b/.test(lower)) {
    const expr = lower.includes('smile')
      ? 'smile'
      : lower.includes('shock')
      ? 'shock'
      : lower.includes('sad')
      ? 'sad'
      : lower.includes('stern')
      ? 'stern'
      : 'grin';
    actions.push({
      type: 'actor.changeExpression',
      shotIndex: targetShotIndex,
      params: { characterId: primaryCharId, expression: expr },
      reason: note,
    });
  } else if (/\b(pose|wave|point|react|arm|idle|stiff|boring)\b/.test(lower)) {
    actions.push({
      type: 'actor.changePose',
      shotIndex: targetShotIndex,
      params: { characterId: primaryCharId, action: 'react', armL: 'hip', armR: 'up' },
      reason: note,
    });
  } else if (/\b(move\s+character|move\s+actor|step|left|right|center)\b/.test(lower)) {
    actions.push({
      type: 'actor.move',
      shotIndex: targetShotIndex,
      params: { characterId: primaryCharId, offsetX: lower.includes('left') ? -1.0 : 1.0 },
      reason: note,
    });
  } else {
    actions.push({
      type: 'camera.changeShotType',
      shotIndex: targetShotIndex,
      params: { to: 'medium' },
      reason: note,
    });
  }

  const cleaned = note.trim().replace(/\s+/g, ' ');
  const lessonRule =
    cleaned.length <= 95
      ? cleaned
      : `${cleaned.slice(0, 92).replace(/\s+\S*$/, '')}...`;

  return { actions, lessonRule };
}

/**
 * Deterministic Mock Gemini Vision client used across all unit/integration tests.
 */
export function createMockPreviewVisionClient(options: MockPreviewVisionOptions = {}): PreviewVisionClient {
  let callCounter = 0;

  return {
    isMock: true,
    async reviewContactSheets(input: PreviewVisionReviewInput): Promise<LayerBReviewResult> {
      const tStart = Date.now();
      const idx = callCounter++;
      const shots = input.plan.shots || [];

      if (options.customJsonResponses && idx < options.customJsonResponses.length) {
        const entry = options.customJsonResponses[idx];
        const rawJsonText = typeof entry === 'string' ? entry : JSON.stringify(entry);
        const filtered = parseAndFilterLayerBResponse({
          rawJsonText,
          plan: input.plan,
          layerAReport: input.layerAReport,
        });
        return {
          issues: filtered.issues,
          disagreements: filtered.disagreements,
          rawResponseText: rawJsonText,
          usedMock: true,
          elapsedMs: Date.now() - tStart,
        };
      }

      const mockIssues: RawGeminiIssue[] = [];

      // Rubric check 1: Hook in first 2 seconds (Shot 0 should have an expressive pose/hook rather than passive neutral idle)
      const s0 = shots[0];
      const a0 = s0?.actors?.[0];
      if (s0 && a0 && (!a0.action || a0.action === 'idle') && a0.expression === 'neutral') {
        mockIssues.push({
          shotIndex: 0,
          severity: 'warning',
          category: 'story',
          evidence: 'Opening 2-second hook feels subdued with neutral expression and idle pose.',
          fixAction: {
            type: 'actor.changePose',
            shotIndex: 0,
            targetId: a0.characterId,
            poseAction: 'react',
            reason: 'Strengthen opening visual hook',
          },
        });
      }

      // Rubric check 2: Escalation / final beat expression match
      const lastIdx = shots.length - 1;
      const lastShot = shots[lastIdx];
      const lastActor = lastShot?.actors?.[0];
      if (
        lastShot &&
        lastActor &&
        /\b(twice|triumph|famous|twist|grin|laugh)\b/i.test(`${lastShot.narration} ${lastShot.sceneDescription}`) &&
        lastActor.expression === 'neutral'
      ) {
        mockIssues.push({
          shotIndex: lastIdx,
          severity: 'warning',
          category: 'story',
          evidence: `Final beat Shot ${lastIdx + 1} calls for an expressive payoff reaction.`,
          fixAction: {
            type: 'actor.changeExpression',
            shotIndex: lastIdx,
            targetId: lastActor.characterId,
            expression: 'grin',
            reason: 'Clarify final story beat',
          },
        });
      }

      if (options.extraIssues?.length) {
        mockIssues.push(...options.extraIssues);
      }

      const rawJsonText = JSON.stringify({ issues: mockIssues });
      const filtered = parseAndFilterLayerBResponse({
        rawJsonText,
        plan: input.plan,
        layerAReport: input.layerAReport,
      });

      return {
        issues: filtered.issues,
        disagreements: filtered.disagreements,
        rawResponseText: rawJsonText,
        usedMock: true,
        elapsedMs: Date.now() - tStart,
      };
    },

    async parseHumanFeedback({ note, shotIndex, plan }): Promise<HumanFeedbackParseResult> {
      const parsed = deterministicFeedbackToActions(note, shotIndex, plan);
      return {
        actions: parsed.actions,
        lessonRule: parsed.lessonRule,
        usedMock: true,
        rawResponseText: JSON.stringify(parsed),
      };
    },
  };
}
