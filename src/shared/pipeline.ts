import { buildTimings, phrasesOf } from './timing';
import type {
  AssetManifest,
  CameraMovementType,
  CameraShotType,
  ExpressionId,
  MasterTimeline,
  MasterTimelineSceneBoundary,
  PipelineStageKey,
  ProductionMode,
  ProductionPipelineStageStatus,
  ProductionPipelineState,
  Project,
  SceneCacheRecord,
  SceneDependencyHashes,
  ShotSpec,
  SpriteSheetCellCoord,
  TimingSummary,
  WordTiming,
} from './types';

/** Deterministic zero-dependency FNV-1a hex hash for scene cache invalidation. */
export function stableHash(value: unknown): string {
  const json = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 255);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export const SPRITE_SHEET_COLS = 8;
export const SPRITE_SHEET_ROWS = 3;
export const SPRITE_CELL_WIDTH = 256;
export const SPRITE_CELL_HEIGHT = 384;

/**
 * Deterministic 8x3 (24-cell) 2D character sprite sheet atlas.
 * Shared identically between Canvas2D toonbase baker and Blender shader UV mapping.
 */
export const SPRITE_SHEET_CELLS: Record<string, SpriteSheetCellCoord> = {
  // Row 0: Front view states
  front_idle: { col: 0, row: 0, view: 'front', pose: 'stand', expr: 'neutral' },
  front_walk_0: { col: 1, row: 0, view: 'front', pose: 'walk', expr: 'neutral' },
  front_walk_1: { col: 2, row: 0, view: 'front', pose: 'march', expr: 'neutral' },
  front_talk: { col: 3, row: 0, view: 'front', pose: 'stand', expr: 'talk' },
  front_shock: { col: 4, row: 0, view: 'front', pose: 'stand', expr: 'shock' },
  front_stern: { col: 5, row: 0, view: 'front', pose: 'stand', expr: 'stern' },
  front_smile: { col: 6, row: 0, view: 'front', pose: 'stand', expr: 'smile' },
  front_blink: { col: 7, row: 0, view: 'front', pose: 'stand', expr: 'blink' },

  // Row 1: Side view locomotion & action states
  side_idle: { col: 0, row: 1, view: 'side', pose: 'stand', expr: 'neutral' },
  side_walk_0: { col: 1, row: 1, view: 'side', pose: 'walk_0', expr: 'neutral' },
  side_walk_1: { col: 2, row: 1, view: 'side', pose: 'walk_1', expr: 'neutral' },
  side_walk_2: { col: 3, row: 1, view: 'side', pose: 'walk_2', expr: 'neutral' },
  side_run_0: { col: 4, row: 1, view: 'side', pose: 'run_0', expr: 'strain' },
  side_run_1: { col: 5, row: 1, view: 'side', pose: 'run_1', expr: 'strain' },
  side_talk: { col: 6, row: 1, view: 'side', pose: 'stand', expr: 'talk' },
  side_point: { col: 7, row: 1, view: 'side', pose: 'point', expr: 'stern' },

  // Row 2: Expressive poses & emotions
  front_worried: { col: 0, row: 2, view: 'front', pose: 'stand', expr: 'worried' },
  front_laugh: { col: 1, row: 2, view: 'front', pose: 'stand', expr: 'laugh' },
  front_sad: { col: 2, row: 2, view: 'front', pose: 'stand', expr: 'sad' },
  front_sit: { col: 3, row: 2, view: 'front', pose: 'sit', expr: 'calm' },
  front_fall: { col: 4, row: 2, view: 'front', pose: 'fall', expr: 'shock' },
  front_wave: { col: 5, row: 2, view: 'front', pose: 'wave', expr: 'smile' },
  front_celebrate: { col: 6, row: 2, view: 'front', pose: 'up', expr: 'grin' },
  side_hammer: { col: 7, row: 2, view: 'side', pose: 'hammer', expr: 'strain' },
};

export function resolveSpriteCellKey(params: {
  view?: string;
  mode?: string;
  action?: string;
  expr?: string;
  talkMouth?: string;
  blink?: boolean | number;
  walkPhase?: number;
  armL?: string;
  armR?: string;
}): string {
  const view = params.view === 'side' ? 'side' : 'front';
  const mode = (params.mode || 'stand').toLowerCase();
  const action = (params.action || '').toLowerCase();
  const expr = (params.expr || 'neutral').toLowerCase();
  const speaking = Boolean(params.talkMouth && params.talkMouth !== 'dash');
  const blink = Boolean(params.blink);
  const phase = Number(params.walkPhase || 0);

  if (mode === 'fall' || action === 'fall') return 'front_fall';
  if (mode === 'sit' || action === 'sit' || action === 'sit_on') return 'front_sit';
  if (mode === 'hammer') return 'side_hammer';

  if (view === 'side') {
    if (mode === 'run' || action === 'run') {
      const idx = Math.floor(((phase % 1) + 1) % 1 * 2) % 2;
      return idx === 0 ? 'side_run_0' : 'side_run_1';
    }
    if (mode === 'walk' || mode === 'march' || mode === 'stroll' || mode === 'push' || action === 'walk' || action === 'march') {
      const step = Math.floor((((phase % 1) + 1) % 1) * 3) % 3;
      return `side_walk_${step}`;
    }
    if (speaking) return 'side_talk';
    if (action === 'point' || action === 'aim' || action === 'shoot' || params.armR === 'point') {
      return 'side_point';
    }
    return 'side_idle';
  }

  if (action === 'celebrate' || params.armR === 'up' || params.armL === 'up') return 'front_celebrate';
  if (action === 'wave') return 'front_wave';
  if (speaking) return 'front_talk';
  if (blink) return 'front_blink';
  if (expr === 'shock' || expr === 'dazed' || expr === 'pained') return 'front_shock';
  if (expr === 'stern' || expr === 'stubborn' || expr === 'squint' || expr === 'strain') return 'front_stern';
  if (expr === 'worried' || expr === 'nervous') return 'front_worried';
  if (expr === 'sad') return 'front_sad';
  if (expr === 'laugh') return 'front_laugh';
  if (expr === 'smile' || expr === 'grin' || expr === 'soft' || expr === 'relief' || expr === 'relief_open') {
    return 'front_smile';
  }
  if (mode === 'walk' || mode === 'march' || mode === 'stroll') {
    const step = Math.floor((((phase % 1) + 1) % 1) * 2) % 2;
    return step === 0 ? 'front_walk_0' : 'front_walk_1';
  }
  return 'front_idle';
}

export function buildAssetManifest(project: Project): AssetManifest {
  const plan = project.shotPlan;
  const spriteSheets = project.spriteSheets || {};
  const chars = (plan?.characters || []).map((ch) => {
    const sheet = spriteSheets[ch.id];
    const bible = project.characterBible?.find((b) => b.characterId === ch.id);
    return {
      characterId: ch.id,
      name: ch.name,
      species: ch.outfit?.species || 'human',
      representation: '2d_sprite_only' as const,
      hasSpriteSheet: Boolean(sheet),
      spriteSheetUrl: sheet?.sheetUrl || bible?.spriteSheetUrl,
      poses: bible?.poses || ['idle', 'walk', 'run', 'sit', 'point', 'wave'],
      expressions: bible?.expressions || ['neutral', 'smile', 'stern', 'shock', 'worried', 'sad'],
    };
  });

  const crowdMap = new Map<string, { id: string; label: string; count: number; role: string }>();
  const propMap = new Map<
    string,
    { id: string; name: string; kind: AssetManifest['props3d'][number]['kind']; representation: '3d_object' | '2d_sprite'; hasModelSpec: boolean }
  >();

  for (const ps of project.propSpecs || []) {
    propMap.set(ps.id, {
      id: ps.id,
      name: ps.name,
      kind: ps.objectKind || 'custom_3d',
      representation: ps.representation === '2d_sprite' ? '2d_sprite' : '3d_object',
      hasModelSpec: Boolean(ps.modelSpec),
    });
  }

  for (const shot of plan?.shots || []) {
    for (const cr of shot.crowds || []) {
      const cid = cr.id || cr.label;
      if (!crowdMap.has(cid)) {
        crowdMap.set(cid, {
          id: cid,
          label: cr.label,
          count: cr.count || 0,
          role: cr.role || 'civilian',
        });
      }
    }
    for (const obj of shot.sceneObjects || []) {
      const oid = obj.id || `${obj.kind}_${obj.x}_${obj.z}`;
      if (!propMap.has(oid)) {
        propMap.set(oid, {
          id: oid,
          name: obj.label || String(obj.kind || 'object').replace(/_/g, ' '),
          kind: obj.kind,
          representation: obj.kind === 'custom_sprite' ? '2d_sprite' : '3d_object',
          hasModelSpec: Boolean(obj.modelSpec),
        });
      }
    }
  }

  const envBiome = plan?.biome || project.analysis?.recommendedBiome || 'town_square';

  return {
    generatedAt: new Date().toISOString(),
    characters: chars,
    crowds: Array.from(crowdMap.values()),
    props3d: Array.from(propMap.values()),
    environments3d: [
      {
        biome: envBiome,
        title: plan?.customEnvironment?.title || project.environmentBlueprints?.[0]?.title || String(envBiome || 'stage').replace(/_/g, ' '),
        isCustomEnvironment: Boolean(plan?.customEnvironment),
      },
    ],
    audioStems: {
      hasVoice: Boolean(project.audio?.hasVoiceAudio),
      hasMixedMaster: Boolean(project.audio?.hasMixedAudio),
      alignmentEngine: project.timing?.alignmentEngine || 'rms_syllable_dp',
      lufs: project.audio?.mixReport?.masterLufs,
    },
  };
}

export function buildMasterTimeline(project: Project): MasterTimeline | null {
  const plan = project.shotPlan;
  if (!plan || !plan.shots?.length) return null;
  const fps = plan.fps || 30;
  const timing = project.timing;
  const words = timing?.words || [];
  const sentences = timing?.phrases || [];

  const scenes: MasterTimelineSceneBoundary[] = plan.shots.map((shot, idx) => {
    const startSec = Number((shot.startFrame / fps).toFixed(3));
    const endSec = Number((shot.endFrame / fps).toFixed(3));
    const activeDialogues = (plan.dialogue || []).filter(
      (d) => d.endSec >= startSec && d.startSec <= endSec
    );
    const lipSyncIds = new Set<string>();
    if (shot.speakerId && shot.dialogue?.trim()) {
      lipSyncIds.add(shot.speakerId);
    }
    for (const d of activeDialogues) {
      if (d.speakerId && d.text?.trim()) {
        lipSyncIds.add(d.speakerId);
      }
    }
    const expressions: Record<string, ExpressionId> = {};
    for (const actor of shot.actors || []) {
      expressions[actor.characterId] = actor.expression || 'neutral';
    }
    return {
      sceneIndex: idx,
      shotId: shot.id,
      title: shot.title,
      startSec,
      endSec,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      cameraMovement: shot.cameraMovement,
      shotType: (shot.shotType || 'medium') as CameraShotType,
      speakerId: shot.speakerId || activeDialogues[0]?.speakerId,
      lipSyncActorIds: Array.from(lipSyncIds),
      expressions,
      sfxCues: shot.sfxCues || [],
    };
  });

  const totalFrames = plan.totalFrames || Math.max(1, scenes[scenes.length - 1]?.endFrame || 1);
  return {
    generatedAt: new Date().toISOString(),
    fps,
    totalFrames,
    durationSec: Number((totalFrames / fps).toFixed(3)),
    alignmentEngine: timing?.alignmentEngine || 'rms_syllable_dp',
    words,
    sentences,
    scenes,
  };
}

export function computeSceneDependencyHashes(project: Project, shotIndex: number): SceneDependencyHashes {
  const plan = project.shotPlan;
  const shot: ShotSpec | undefined = plan?.shots?.[shotIndex];
  const fps = plan?.fps || 30;
  const t0 = shot ? shot.startFrame / fps : 0;
  const t1 = shot ? shot.endFrame / fps : 0;

  const actorIds = new Set((shot?.actors || []).map((a) => a.characterId));
  const usedChars = (plan?.characters || []).filter((c) => actorIds.has(c.id));
  const usedSpriteMetas = Object.values(project.spriteSheets || {}).filter((s) => actorIds.has(s.characterId));

  const characterHash = stableHash({
    actors: shot?.actors || [],
    characters: usedChars,
    sprites: usedSpriteMetas.map((s) => ({ id: s.characterId, at: s.generatedAt })),
    crowds: shot?.crowds || [],
  });
  const propHash = stableHash({
    objects: shot?.sceneObjects || [],
    models: (plan?.proceduralModels || []).filter((m) =>
      (shot?.sceneObjects || []).some((o) => o.modelId === m.id || o.modelSpec?.id === m.id)
    ),
  });
  const lightingHash = stableHash({
    lighting: shot?.lighting,
    emotion: shot?.emotion,
    biome: shot?.environment || plan?.biome,
    customEnvironment: plan?.customEnvironment?.id || null,
    artDirectionTex: plan?.artDirection?.texture || null,
  });
  const cameraHash = stableHash({
    shotType: shot?.shotType,
    cameraAngle: shot?.cameraAngle,
    cameraMovement: shot?.cameraMovement,
    camStartPos: shot?.camStartPos,
    camStartLook: shot?.camStartLook,
    camEndPos: shot?.camEndPos,
    camEndLook: shot?.camEndLook,
    camVia: shot?.camVia,
    fovStart: shot?.fovStart,
    fovEnd: shot?.fovEnd,
    dofFocus: shot?.dofFocus,
    dofStrength: shot?.dofStrength,
    rollDeg: shot?.rollDeg,
    transition: shot?.transition,
  });
  const timingHash = stableHash({
    startFrame: shot?.startFrame,
    endFrame: shot?.endFrame,
    narration: shot?.narration,
    dialogue: shot?.dialogue,
    speakerId: shot?.speakerId,
    words: (project.timing?.words || []).filter((w) => w.end >= t0 && w.start <= t1),
    dlgSegs: (plan?.dialogue || []).filter((d) => d.endSec >= t0 && d.startSec <= t1),
    sfxCues: shot?.sfxCues || [],
  });
  const styleHash = stableHash({
    artLock: project.artDirectionLock || plan?.artDirectionLock || null,
    styleBible: project.styleBible || null,
  });
  const compositeHash = stableHash({
    characterHash,
    propHash,
    lightingHash,
    cameraHash,
    timingHash,
    styleHash,
  });

  return {
    characterHash,
    propHash,
    lightingHash,
    cameraHash,
    timingHash,
    styleHash,
    compositeHash,
  };
}

export function diffSceneCache(
  project: Project,
  existingRecords: SceneCacheRecord[] = []
): {
  records: SceneCacheRecord[];
  dirtySceneIndices: number[];
  cleanSceneIndices: number[];
} {
  const shots = project.shotPlan?.shots || [];
  const prevByIdx = new Map<number, SceneCacheRecord>();
  for (const r of existingRecords) prevByIdx.set(r.shotIndex, r);

  const now = new Date().toISOString();
  const approvedSet = new Set(project.lookDev?.approvedSceneIndices || []);
  const records: SceneCacheRecord[] = [];
  const dirtySceneIndices: number[] = [];
  const cleanSceneIndices: number[] = [];

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    const hashes = computeSceneDependencyHashes(project, i);
    const prev = prevByIdx.get(i);
    const expected = Math.max(1, shot.endFrame - shot.startFrame);
    const matchesPrev =
      prev &&
      prev.hashes.compositeHash === hashes.compositeHash &&
      prev.startFrame === shot.startFrame &&
      prev.endFrame === shot.endFrame;

    const status: SceneCacheRecord['status'] = matchesPrev
      ? approvedSet.has(i)
        ? 'approved'
        : prev.status === 'rendering'
        ? 'clean'
        : prev.status
      : 'stale';

    if (status === 'clean' || status === 'approved') {
      cleanSceneIndices.push(i);
    } else {
      dirtySceneIndices.push(i);
    }

    records.push({
      shotIndex: i,
      shotId: shot.id,
      title: shot.title,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      hashes,
      status,
      renderedFramesCount: matchesPrev ? prev.renderedFramesCount : 0,
      expectedFramesCount: expected,
      renderEngine: prev?.renderEngine || 'blender',
      updatedAt: now,
    });
  }

  return { records, dirtySceneIndices, cleanSceneIndices };
}

export const ELEVEN_STAGE_DEFINITIONS: Array<{
  key: PipelineStageKey;
  order: number;
  label: string;
}> = [
  { key: 'script_analysis', order: 1, label: 'Script Analysis' },
  { key: 'voice_analysis', order: 2, label: 'Voice & Word Timing' },
  { key: 'story_research', order: 3, label: 'Story & Era Research' },
  { key: 'storyboard', order: 4, label: 'Storyboard & Shot Plan' },
  { key: 'asset_generation', order: 5, label: '2D Sprites & 3D Props' },
  { key: 'look_development', order: 6, label: 'Look Development Previews' },
  { key: 'scene_approval', order: 7, label: 'Scene Approval Gate' },
  { key: 'blender_rendering', order: 8, label: 'Blender 3D Rendering' },
  { key: 'post_production', order: 9, label: 'Post & Audio Master' },
  { key: 'quality_assurance', order: 10, label: 'Visual QA Inspection' },
  { key: 'final_export', order: 11, label: 'Final MP4 Export' },
];

export function computeElevenStageSummary(
  project: Project,
  overrides?: {
    mode?: ProductionMode;
    runningStage?: PipelineStageKey | null;
    pausedAtGate?: ProductionPipelineState['pausedAtGate'];
    lastError?: string | null;
    autoRepairAttempts?: number;
  }
): ProductionPipelineState {
  const mode: ProductionMode = overrides?.mode ?? project.productionMode ?? project.pipelineState?.mode ?? 'auto';
  const runningStage = overrides?.runningStage ?? null;
  const now = new Date().toISOString();

  const hasScriptAnalysis = Boolean(project.analysis);
  const hasVoice = Boolean(project.timing?.words?.length || project.audio?.hasVoiceAudio);
  const hasResearch = Boolean(project.research);
  const hasStoryboard = Boolean(project.shotPlan?.shots?.length);
  const hasAssets =
    Boolean(Object.keys(project.spriteSheets || {}).length > 0 || (project.characterBible?.length ?? 0) > 0) &&
    hasStoryboard;
  const hasLookDev = Boolean(project.lookDev?.items?.length);
  const lookDevApproved = project.lookDev?.status === 'approved';
  const scenesApproved =
    mode === 'auto'
      ? hasLookDev
      : Boolean(
          hasStoryboard &&
            lookDevApproved &&
            (project.lookDev?.approvedSceneIndices?.length ?? 0) >= (project.shotPlan?.shots?.length ?? 0)
        );
  const hasRenderedFrames =
    project.render.state === 'completed' || (project.render.renderedFrames > 0 && project.render.hasVideo);
  const hasPost = Boolean(project.render.hasVideo && project.audio?.hasMixedAudio);
  const hasQa = Boolean(project.qcReport?.passed);
  const hasExport = Boolean(project.render.hasVideo && project.render.state === 'completed');

  const completedFlags: Record<PipelineStageKey, boolean> = {
    script_analysis: hasScriptAnalysis,
    voice_analysis: hasVoice,
    story_research: hasResearch,
    storyboard: hasStoryboard,
    asset_generation: hasAssets,
    look_development: mode === 'review' ? hasLookDev && lookDevApproved : hasLookDev,
    scene_approval: scenesApproved,
    blender_rendering: hasRenderedFrames,
    post_production: hasPost,
    quality_assurance: hasQa,
    final_export: hasExport,
  };

  let currentStage: PipelineStageKey = runningStage || 'script_analysis';
  const stages: ProductionPipelineStageStatus[] = ELEVEN_STAGE_DEFINITIONS.map((def) => {
    let status: ProductionPipelineStageStatus['status'] = 'pending';
    if (runningStage === def.key) {
      status = 'running';
    } else if (overrides?.pausedAtGate === 'storyboard' && def.key === 'storyboard') {
      status = 'awaiting_approval';
      currentStage = def.key;
    } else if (overrides?.pausedAtGate === 'look_development' && def.key === 'look_development') {
      status = 'awaiting_approval';
      currentStage = def.key;
    } else if (overrides?.pausedAtGate === 'scene_approval' && def.key === 'scene_approval') {
      status = 'awaiting_approval';
      currentStage = def.key;
    } else if (completedFlags[def.key]) {
      status = 'completed';
    } else if (project.render.state === 'failed' && def.key === 'blender_rendering') {
      status = 'failed';
    }
    return {
      key: def.key,
      order: def.order,
      label: def.label,
      status,
      updatedAt: now,
    };
  });

  if (!runningStage && !overrides?.pausedAtGate) {
    const firstPending = stages.find((s) => s.status !== 'completed');
    currentStage = firstPending ? firstPending.key : 'final_export';
  }

  return {
    mode,
    currentStage,
    pausedAtGate: overrides?.pausedAtGate ?? null,
    stages,
    lastError: overrides?.lastError ?? project.render.error ?? null,
    autoRepairAttempts: overrides?.autoRepairAttempts ?? project.pipelineState?.autoRepairAttempts ?? 0,
    updatedAt: now,
  };
}

export function exportTimingsJson(
  timing: TimingSummary | null | undefined,
  timeline?: MasterTimeline | null,
  projectTitle?: string
) {
  return {
    version: 1,
    title: projectTitle || 'AI Cartoon Short',
    alignmentEngine: timing?.alignmentEngine || timeline?.alignmentEngine || 'rms_syllable_dp',
    duration: timing?.duration ?? timeline?.durationSec ?? 0,
    fps: timeline?.fps ?? 30,
    frames: timing?.frames ?? timeline?.totalFrames ?? 0,
    words: timing?.words || timeline?.words || [],
    phrases: timing?.phrases || timeline?.sentences || [],
    scenes: timeline?.scenes || [],
  };
}

export function parseTimingsJson(
  rawJson: unknown,
  scriptText: string,
  fps = 30
): TimingSummary {
  const obj = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  if (!obj || typeof obj !== 'object') {
    throw new Error('timings.json must be a JSON object.');
  }
  const rec = obj as Record<string, unknown>;
  const rawWords = Array.isArray(rec.words) ? rec.words : [];
  const words: WordTiming[] = [];
  for (const w of rawWords) {
    if (!w || typeof w !== 'object') continue;
    const wRec = w as Record<string, unknown>;
    const text = String(wRec.word ?? wRec.text ?? '').trim();
    const start = Number(wRec.start ?? wRec.startSec);
    const end = Number(wRec.end ?? wRec.endSec);
    if (!text || !Number.isFinite(start)) continue;
    const safeEnd = Number.isFinite(end) && end > start ? end : start + 0.18;
    words.push({
      word: text,
      start: Number(start.toFixed(3)),
      end: Number(safeEnd.toFixed(3)),
      f: Math.round(start * fps),
    });
  }

  if (!words.length) {
    throw new Error('timings.json contains no valid word timestamps (expected words: [{ word, start, end }]).');
  }

  const maxEnd = Math.max(...words.map((w) => w.end));
  const duration = Number.isFinite(Number(rec.duration)) && Number(rec.duration) > 0
    ? Number(rec.duration)
    : Number((maxEnd + 0.35).toFixed(3));

  const segments: [number, number][] = Array.isArray(rec.segments)
    ? (rec.segments as [number, number][])
    : [[words[0].start, maxEnd]];

  const parsedPhrases = phrasesOf(scriptText || words.map((w) => w.word).join(' '));
  let wordCursor = 0;
  const phrases = parsedPhrases.map((p) => {
    const take = Math.max(1, p.words.length);
    const slice = words.slice(wordCursor, wordCursor + take);
    wordCursor += take;
    const pStart = slice[0]?.start ?? (words[Math.min(wordCursor, words.length - 1)]?.start || 0);
    const pEnd = slice[slice.length - 1]?.end ?? pStart + 0.4;
    return {
      text: p.text,
      start: Number(pStart.toFixed(3)),
      end: Number(pEnd.toFixed(3)),
      f0: Math.round(pStart * fps),
      f1: Math.round(pEnd * fps),
      segments: [0, segments.length] as [number, number],
    };
  });

  if (!phrases.length) {
    const fallback = buildTimings(duration, segments, -40, scriptText || words.map((w) => w.word).join(' '), fps);
    return { ...fallback, words, alignmentEngine: 'imported_json' };
  }

  return {
    duration: Number(duration.toFixed(3)),
    frames: Math.round(duration * fps),
    segments,
    thresholdDb: Number(rec.thresholdDb ?? -40),
    rateSylPerSec: Number(rec.rateSylPerSec ?? 3.8),
    cost: 0,
    words,
    phrases,
    alignmentEngine: 'imported_json',
  };
}

export function normalizeCameraMovement(mv?: CameraMovementType | string): CameraMovementType {
  switch (mv) {
    case 'pull_out':
      return 'pull_back';
    case 'dolly':
      return 'dolly_smooth';
    case 'pan':
      return 'pan_smooth';
    case 'tilt':
      return 'crane_up';
    default:
      return (mv as CameraMovementType) || 'push_in';
  }
}
