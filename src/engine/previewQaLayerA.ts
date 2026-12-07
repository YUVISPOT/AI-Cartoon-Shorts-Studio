import type {
  CharacterDef,
  CrowdFormationSpec,
  EnvironmentBiome,
  SceneObjectKind,
  SentenceVisualAnalysis,
  ShotPlan,
  ShotSpec,
  TimingSummary,
} from '../shared/types';
import {
  buildSubtitleChunks,
  captionStyleForPlan,
  type SubtitleChunk,
} from '../shared/timing';
import type {
  LayerADeterministicReport,
  PreviewQaIssue,
  PreviewSampleLabel,
  QaFixAction,
  ShotStartEndPixelDiff,
} from '../shared/previewQaTypes';
import {
  computeScreenBoxOverlapFraction,
  getActorWorldHeight,
  getShotFramingBounds,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  projectPointToNdc,
  projectSceneObjectScreenBox,
  resolveStoryShotType,
  type ActorScreenBox,
  type Vec3,
} from './cameraDirector';
import { reviewShotPlanFrames, type FrameReviewIssue } from './frameReview';
import {
  isExplicitMapOrAerialShot,
  validateAnimationContinuity,
  validateSceneGeometry,
} from './qcValidators';
import { analyzeScriptSentences, validateShotVisualCompleteness } from './sceneValidation';
import {
  compileShotPlanFrameForShotIndex,
  isSharpWideShot,
  resolveShotDofSchedule,
  resolveTransitionAtFrame,
} from './storyCompiler';
import {
  computeSubtitleChunkSafeZones,
  estimateChunkCaptionDimensions,
  getSubtitleChunkIndexAtFrame,
  resolveCaptionSafeZone,
  type CaptionAvoidBox,
} from './subtitles';
import { groundAt } from './terrain';

export const PREVIEW_SAMPLE_LABELS: readonly PreviewSampleLabel[] = [
  'start',
  '25%',
  '50%',
  '75%',
  'end',
];

export interface ShotSamplePoint {
  sampleIndex: number;
  label: PreviewSampleLabel;
  frame: number;
}

export function computeShotSamplePoints(shot: Pick<ShotSpec, 'startFrame' | 'endFrame'>): ShotSamplePoint[] {
  const startF = Math.max(0, Math.round(shot.startFrame));
  const endF = Math.max(startF, Math.round(shot.endFrame - 1));
  const span = Math.max(0, endF - startF);
  return [0, 0.25, 0.5, 0.75, 1].map((t, sampleIndex) => ({
    sampleIndex,
    label: PREVIEW_SAMPLE_LABELS[sampleIndex],
    frame: Math.round(startF + span * t),
  }));
}

const LOW_SPECIES = new Set(['pig', 'frog', 'duck', 'cat', 'rabbit']);

const UNIFORM_HATS = new Set([
  'shako',
  'shako_tall',
  'kepi',
  'pickelhaube',
  'helmet',
]);

const MILITARY_PRESET_RE = /\b(soldier|us_soldier|british_soldier|german_soldier|prussian|trooper|infantry|redcoat|marine)\b/i;
const MILITARY_NARRATION_RE = /\b(soldiers?|army|armies|troops?|troopers?|regiments?|battalions?|infantry|marines?|military|marching\s+column|parade\s+of\s+troops|war|battle|redcoats?|guardsmen)\b/i;
const NON_MILITARY_ROLE_RE = /\b(civilian|dealer|scrap|citizen|onlooker|spectator|villager|shopper|customer|clerk|cashier|worker|merchant|farmer|noble|crowd)\b/i;

const NON_OCCLUDING_KINDS = new Set<SceneObjectKind>([
  'train_track',
  'potato_patch',
  'crops',
  'eiffel_tower',
  'historic_building',
  'hotel_facade',
  'warship',
  'boat',
  'gas_station',
]);

const SHOT_SIZE_ALTERNATIVES: Record<string, string[]> = {
  establishing: ['wide', 'medium'],
  wide: ['medium', 'low_angle'],
  medium: ['closeup', 'two_shot', 'wide'],
  closeup: ['medium', 'ots', 'wide'],
  extreme_closeup: ['medium', 'closeup'],
  reaction: ['medium', 'wide'],
  two_shot: ['ots', 'closeup', 'medium'],
  ots: ['closeup', 'two_shot', 'medium'],
  tracking: ['wide', 'medium'],
  low_angle: ['medium', 'closeup'],
  high_angle: ['wide', 'medium'],
};

const POSE_ALTERNATIVES: Array<{ action: string; armL: string; armR: string }> = [
  { action: 'react', armL: 'hip', armR: 'up' },
  { action: 'point', armL: 'hang', armR: 'point' },
  { action: 'look', armL: 'chin', armR: 'hang' },
  { action: 'wave', armL: 'hang', armR: 'up' },
];

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  twenty: 20,
};

interface StatedCountRequirement {
  count: number;
  noun: string;
  targetType: 'people' | 'object';
  objectKinds?: SceneObjectKind[];
}

const COUNT_PEOPLE_NOUN_RE =
  /^(?:dealers?|scrap\s+dealers?|men|women|people|persons?|villagers?|workers?|customers?|guests?|friends?|boys?|girls?|kids?|children|soldiers?|troops?|troopers?|officers?|guards?|policemen|citizens?|onlookers?|spectators?|buyers?|travelers?|armies)$/i;

const COUNT_OBJECT_NOUN_MAP: Array<{ re: RegExp; kinds: SceneObjectKind[] }> = [
  { re: /^(?:warships?|battleships?|frigates?|ships?)$/i, kinds: ['warship'] },
  { re: /^boats?$/i, kinds: ['boat'] },
  { re: /^(?:police\s+cars?|cars?|cruisers?|sedans?)$/i, kinds: ['police_car', 'car_sedan'] },
  { re: /^trains?$/i, kinds: ['train'] },
  { re: /^(?:crates?|suitcases?|briefcases?|chests?)$/i, kinds: ['crate', 'pickup_item'] },
  { re: /^(?:desks?|tables?)$/i, kinds: ['desk'] },
  { re: /^benches?$/i, kinds: ['bench'] },
  { re: /^tents?$/i, kinds: ['tent'] },
  { re: /^(?:flags?|banners?)$/i, kinds: ['flag'] },
  { re: /^trees?$/i, kinds: ['tree'] },
  { re: /^(?:houses?|buildings?)$/i, kinds: ['historic_building', 'hotel_facade'] },
];

function extractStatedCountRequirements(narration: string): StatedCountRequirement[] {
  const text = String(narration || '').trim();
  if (!text) return [];
  const results: StatedCountRequirement[] = [];
  const seen = new Set<string>();

  const re =
    /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|twenty|[2-9]|[1-4]\d|50)\s+(?:(?:[a-z'-]+\s+){0,2}?)(scrap\s+dealers?|police\s+cars?|dealers?|men|women|people|persons?|villagers?|workers?|customers?|guests?|friends?|boys?|girls?|kids?|children|soldiers?|troops?|troopers?|officers?|guards?|policemen|citizens?|onlookers?|spectators?|buyers?|travelers?|armies|warships?|battleships?|frigates?|ships?|boats?|cars?|cruisers?|sedans?|trains?|crates?|suitcases?|briefcases?|chests?|desks?|tables?|benches?|tents?|flags?|banners?|trees?|houses?|buildings?)\b/gi;

  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const rawNum = m[1].toLowerCase();
    const count = NUMBER_WORDS[rawNum] ?? Number.parseInt(rawNum, 10);
    if (!Number.isFinite(count) || count < 2) continue;
    const noun = m[2].trim();
    const key = `${count}:${noun.toLowerCase()}`;
    if (seen.has(key)) continue;

    if (COUNT_PEOPLE_NOUN_RE.test(noun)) {
      seen.add(key);
      results.push({ count, noun, targetType: 'people' });
      continue;
    }
    const matchedObj = COUNT_OBJECT_NOUN_MAP.find((entry) => entry.re.test(noun));
    if (matchedObj) {
      seen.add(key);
      results.push({ count, noun, targetType: 'object', objectKinds: matchedObj.kinds });
    }
  }
  return results;
}

const EXTRA_STORY_OBJECTS: Array<{
  re: RegExp;
  kinds: SceneObjectKind[];
  label: string;
  landmark?: boolean;
}> = [
  { re: /\bnewspapers?\b|\bheadline\b/i, kinds: ['newspaper'], label: 'newspaper' },
  { re: /\beiffel\s+tower\b|\brusting\s+tower\b|\bin\s+paris\b/i, kinds: ['eiffel_tower'], label: 'eiffel_tower', landmark: true },
  { re: /\btrain\b|\blocomo/i, kinds: ['train'], label: 'train' },
  { re: /\bhotel\b/i, kinds: ['hotel_facade'], label: 'hotel_facade', landmark: true },
  { re: /\bpolice\s+car\b|\bpolice\s+cruiser\b|\bcalled\s+the\s+police\b|\bsheriff\b/i, kinds: ['police_car'], label: 'police_car' },
  { re: /\bsuitcase\b|\bbriefcase\b|\bcase\s+of\s+cash\b/i, kinds: ['crate', 'pickup_item'], label: 'suitcase/crate' },
  { re: /\bforged\b.*\bpapers?\b|\bsign(ed|ing)?\b|\btreaty\b|\bcontract\b|\bdocument\b/i, kinds: ['document', 'desk'], label: 'document' },
];

function buildFaceBox(box: ActorScreenBox): {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  inFrame: boolean;
} {
  const h = Math.max(0.01, box.y1 - box.y0);
  return {
    x0: box.x0,
    y0: box.y0,
    x1: box.x1,
    y1: box.y0 + h * 0.36,
    inFrame: box.inFrame,
  };
}

function isCrowdActorId(actorId: string | undefined, crowdIds: Set<string>): boolean {
  if (!actorId) return false;
  const str = String(actorId);
  return str.includes('crowd_') || crowdIds.has(str.replace(/_\d+$/, ''));
}

function mapLegacyIssueFixAction(issue: FrameReviewIssue): QaFixAction {
  switch (issue.code) {
    case 'TERRAIN_CLIPPING':
    case 'CAMERA_WALL_INTERSECTION':
    case 'HEAD_CUTOFF':
    case 'SUBJECT_OUT_OF_FRAME':
    case 'TWO_SHOT_ACTOR_OUT_OF_SAFE_FRAME':
      return { type: 'camera.pullBack', shotIndex: issue.shotIndex, params: { reason: issue.code } };
    case 'SUBJECT_TOO_SMALL':
    case 'FROZEN_SHOT':
    case 'INSUFFICIENT_CAMERA_MOTION':
    case 'CAMERA_STATIC_HOLD':
      return { type: 'camera.pushIn', shotIndex: issue.shotIndex, params: { reason: issue.code } };
    case 'HORIZON_OUT_OF_LOWER_HALF':
    case 'WALL_DOMINATES_FRAME':
    case 'SUBJECT_NOT_IN_MIDDLE_THIRD':
    case 'REPETITIVE_FRAMING':
    case 'CAMERA_TOO_CLOSE':
      return { type: 'camera.changeShotType', shotIndex: issue.shotIndex, params: { reason: issue.code } };
    case 'LANDMARK_BEHIND_HEAD':
      return { type: 'landmark.offset', shotIndex: issue.shotIndex, params: { minSidewaysM: 2.8 } };
    case 'OBJECT_OCCLUDES_ACTOR':
    case 'GENERIC_NEWSPAPER_HEADLINE':
    case 'CAPTION_OVERLAPS_CHARACTER':
      return { type: 'object.move', shotIndex: issue.shotIndex, params: { reason: issue.code } };
    case 'MISSING_VISUAL':
      return { type: 'object.replace', shotIndex: issue.shotIndex, params: { addMissing: true } };
    default:
      return { type: 'camera.pullBack', shotIndex: issue.shotIndex };
  }
}

function isUniformCrowd(cr: CrowdFormationSpec): boolean {
  const hat = cr.outfit?.hat;
  if (hat && UNIFORM_HATS.has(hat)) return true;
  if (cr.outfit?.rifle || cr.outfit?.sword) return true;
  if (cr.prop === 'rifle' || cr.prop === 'musket' || cr.prop === 'sword') return true;
  if (cr.presetId && MILITARY_PRESET_RE.test(cr.presetId)) return true;
  return false;
}

function isUniformCharacter(ch: CharacterDef | undefined): boolean {
  if (!ch) return false;
  const hat = ch.outfit?.hat;
  if (hat && UNIFORM_HATS.has(hat)) return true;
  if (ch.outfit?.rifle || ch.outfit?.sword) return true;
  if (ch.outfitKey && MILITARY_PRESET_RE.test(ch.outfitKey)) return true;
  if (ch.outfit?.presetId && MILITARY_PRESET_RE.test(ch.outfit.presetId)) return true;
  return false;
}

export interface RunLayerAOptions {
  timing?: TimingSummary | null;
  aspect?: number;
  pixelDiffsByShot?: ReadonlyMap<number, ShotStartEndPixelDiff>;
}

const SUPERSEDED_LEGACY_CODES = new Set([
  'SUBJECT_OUT_OF_FRAME',
  'SUBJECT_TOO_SMALL',
  'OBJECT_OCCLUDES_ACTOR',
  'CAPTION_OVERLAPS_CHARACTER',
  'FROZEN_SHOT',
  'INSUFFICIENT_CAMERA_MOTION',
  'CAMERA_STATIC_HOLD',
  'HORIZON_OUT_OF_LOWER_HALF',
  'WALL_DOMINATES_FRAME',
  'REPETITIVE_FRAMING',
  'MISSING_VISUAL',
  'HEAD_CUTOFF',
]);

export function scoreLayerAIssues(issues: ReadonlyArray<PreviewQaIssue>): number {
  let penalty = 0;
  for (const issue of issues) {
    penalty += issue.severity === 'error' ? 12 : 4;
  }
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

/**
 * Layer A: Fast deterministic checks combining existing frameReview / qcValidators /
 * sceneValidation validators with the full Preview QA deterministic rule set.
 */
export function runLayerADeterministicChecks(
  plan: ShotPlan,
  options: RunLayerAOptions = {}
): LayerADeterministicReport {
  const timing = options.timing ?? null;
  const aspect = options.aspect ?? 9 / 16;
  const pixelDiffs = options.pixelDiffsByShot;
  const shots = plan.shots || [];
  const fps = Math.max(1, plan.fps || 30);
  const charById = new Map((plan.characters || []).map((c) => [c.id, c]));

  const checksRun = [
    'existing.frameReview',
    'existing.sceneGeometry',
    'existing.animationContinuity',
    'layerA.primaryActorPresence',
    'layerA.actorSizeAndOcclusion',
    'layerA.captionFaceOverlap',
    'layerA.cameraMotionPixelDiff',
    'layerA.blurAndCutTransitions',
    'layerA.consecutivePoseAndSize',
    'layerA.crowdOutfitsAndRoles',
    'layerA.statedCountVisible',
    'layerA.storyCriticalObjects',
    'layerA.groundAndWallComposition',
  ];

  const issues: PreviewQaIssue[] = [];
  const dedupeKeys = new Set<string>();
  const pushIssue = (issue: PreviewQaIssue) => {
    const key = `${issue.shotIndex}:${issue.code}`;
    if (dedupeKeys.has(key)) return;
    dedupeKeys.add(key);
    issues.push({
      ...issue,
      source: 'layer_a',
      shotId: issue.shotId ?? shots[issue.shotIndex]?.id,
    });
  };

  if (!shots.length) {
    pushIssue({
      shotIndex: 0,
      frame: 0,
      severity: 'error',
      code: 'EMPTY_SHOT_PLAN',
      evidence: 'ShotPlan contains zero shots.',
      category: 'story',
      fixAction: { type: 'object.replace', shotIndex: 0 },
    });
    return {
      passed: false,
      errorCount: 1,
      warningCount: 0,
      score: 0,
      issues,
      checksRun,
      blurCoverageFraction: 0,
      summary: 'Layer A failed: empty shot plan.',
    };
  }

  // Build subtitle chunks + chunk safe zones once for all shots
  const captionStyle = captionStyleForPlan({ artDirection: plan.artDirection });
  let subtitleChunks: SubtitleChunk[] = buildSubtitleChunks(timing, shots, fps, captionStyle);
  if (!subtitleChunks.length) {
    const fallbackShots = shots.filter((s) => Boolean(s.narration?.trim()));
    if (fallbackShots.length > 0) {
      subtitleChunks = buildSubtitleChunks(null, fallbackShots, fps, captionStyle);
    }
  }
  const chunkSafeZones = subtitleChunks.length
    ? computeSubtitleChunkSafeZones(plan, subtitleChunks, fps, timing, aspect)
    : [];

  const scriptAnalyses: SentenceVisualAnalysis[] = plan.usesMountainManDemo
    ? []
    : analyzeScriptSentences(
        shots.map((s) => s.narration || s.sceneDescription || ''),
        plan.characters || []
      );

  const dofSchedule = resolveShotDofSchedule(plan);
  let blurredShotCount = 0;

  let prevShotType = '';
  let prevPrimaryPoseSig = '';

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    const biome: EnvironmentBiome = shot.environment || plan.biome || 'town_square';
    const shotType = resolveStoryShotType(shot, plan.dialogue, fps);
    const framingBounds = getShotFramingBounds(shotType);
    const isAerialOverview = isExplicitMapOrAerialShot(shot, shotType);
    const samplePoints = computeShotSamplePoints(shot);

    const crowdIds = new Set((shot.crowds || []).map((c, idx) => c.id || `crowd_${idx}`));
    const intendedPrimaryId =
      shot.speakerId ||
      shot.followActorId ||
      (shot.actors || []).find((a) => !isCrowdActorId(a.characterId, crowdIds))?.characterId;

    const compiledSamples = samplePoints.map((sp) => ({
      ...sp,
      state: compileShotPlanFrameForShotIndex(plan, i, sp.frame, timing),
    }));

    // Track DOF blur across shots
    const midSample = compiledSamples[2] ?? compiledSamples[0];
    const schedDof = dofSchedule.get(i);
    const isShotBlurred =
      (midSample?.state.dof.cInf ?? 0) > 0.4 ||
      Boolean(schedDof?.enabled) ||
      (shot.dofStrength ?? 0) > 0.4;
    if (isShotBlurred) blurredShotCount++;

    if (!plan.usesMountainManDemo && isSharpWideShot(shot, shot.camStartPos) && (midSample?.state.dof.cInf ?? 0) > 0.4) {
      pushIssue({
        shotIndex: i,
        frame: midSample.frame,
        severity: 'error',
        code: 'WIDE_SHOT_BLURRED',
        evidence: `Wide/establishing shot "${shot.title}" has active DOF blur (cInf=${midSample.state.dof.cInf.toFixed(1)}).`,
        category: 'blur',
        fixAction: { type: 'camera.changeShotType', shotIndex: i, params: { dofStrength: 0 } },
      });
    }

    // Track which story objects and counted entities appeared cleanly across the 5 sampled frames
    const visibleKindsInAnySample = new Set<SceneObjectKind>();
    const visibleActorProps = new Set<string>();
    const maxVisibleKindCounts = new Map<SceneObjectKind, number>();
    let maxVisibleCrowdCount = 0;
    let maxVisibleTotalPeopleCount = 0;

    // Per-sampled-frame deterministic geometry & composition checks (checks 1, 2, 3, 8, 9)
    for (const sample of compiledSamples) {
      const { frame: f, label, state } = sample;
      const terrP = state.world.progress;
      const stBiome = state.biome || biome;

      for (const a of state.actors) {
        if (a.visible !== false && a.opts?.prop) {
          visibleActorProps.add(String(a.opts.prop));
        }
      }
      for (const sa of shot.actors || []) {
        if (sa.prop) visibleActorProps.add(String(sa.prop));
      }

      const sampleKindCounts = new Map<SceneObjectKind, number>();
      // Check scene objects visible inside camera frustum at this sample
      for (let oIdx = 0; oIdx < (state.sceneObjects || []).length; oIdx++) {
        const obj = state.sceneObjects![oIdx];
        const ogy = groundAt(obj.x, obj.z, terrP, stBiome);
        const carrierActor = obj.carriedByActorId
          ? state.actors.find(
              (a) =>
                a.id === obj.carriedByActorId ||
                a.id.replace(/_\d+$/, '') === String(obj.carriedByActorId).replace(/_\d+$/, '')
            )
          : undefined;
        const carrierGy = carrierActor
          ? groundAt(carrierActor.pos[0], carrierActor.pos[1], terrP, stBiome)
          : ogy;
        const objBox = projectSceneObjectScreenBox({
          id: obj.id || `${obj.kind}_${oIdx}`,
          obj,
          groundY: ogy,
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          rollDeg: state.cam.roll || 0,
          carrier: carrierActor
            ? {
                x: carrierActor.pos[0],
                y: carrierActor.y ?? carrierGy,
                z: carrierActor.pos[1],
                scale: carrierActor.scale ?? 1,
                kind: carrierActor.kind,
                dir: (carrierActor.dir || [1, 0]) as [number, number],
              }
            : undefined,
        });
        const markStoryObjectVisible = () => {
          visibleKindsInAnySample.add(obj.kind);
          if (obj.kind === 'generated_prop' || obj.kind === 'custom_3d') {
            const descText = [obj.label, obj.modelSpec?.name, obj.modelId, obj.assetId]
              .filter(Boolean)
              .join(' ');
            for (const rule of EXTRA_STORY_OBJECTS) {
              if (rule.re.test(descText)) {
                for (const rk of rule.kinds) {
                  visibleKindsInAnySample.add(rk);
                  sampleKindCounts.set(rk, (sampleKindCounts.get(rk) ?? 0) + 1);
                }
              }
            }
          }
        };
        const isTallGeneratedLandmark =
          (obj.kind === 'generated_prop' || obj.kind === 'custom_3d') &&
          (obj.modelSpec?.boundsHeight ?? 0) >= 6;
        if (objBox.inFrame && objBox.minDepth > 0.2) {
          markStoryObjectVisible();
          const ox0 = Math.max(0, objBox.x0);
          const ox1 = Math.min(1, objBox.x1);
          const oy0 = Math.max(0, objBox.y0);
          const oy1 = Math.min(1, objBox.y1);
          if (ox1 - ox0 >= 0.025 && oy1 - oy0 >= 0.025 && objBox.x1 > 0.02 && objBox.x0 < 0.98) {
            sampleKindCounts.set(obj.kind, (sampleKindCounts.get(obj.kind) ?? 0) + 1);
          }
        } else if (LANDMARK_KIND_SET.has(obj.kind) || isTallGeneratedLandmark) {
          // Landmark top point check (tall landmarks like eiffel_tower or tall generated_prop)
          const topH =
            obj.kind === 'eiffel_tower'
              ? 14
              : isTallGeneratedLandmark
                ? Math.min(16, Math.max(4, (obj.modelSpec?.boundsHeight ?? 8) * 0.7))
                : 4;
          const topProj = projectPointToNdc(
            [obj.x, ogy + topH, obj.z],
            state.cam.pos as Vec3,
            state.cam.look as Vec3,
            state.cam.fov,
            aspect,
            state.cam.roll || 0
          );
          if (topProj.depth > 0.25 && Math.abs(topProj.x) <= 1.0 && Math.abs(topProj.y) <= 1.0) {
            markStoryObjectVisible();
            sampleKindCounts.set(obj.kind, (sampleKindCounts.get(obj.kind) ?? 0) + 1);
          }
        }
      }
      for (const [k, cnt] of sampleKindCounts.entries()) {
        if (cnt > (maxVisibleKindCounts.get(k) ?? 0)) {
          maxVisibleKindCounts.set(k, cnt);
        }
      }

      // Count visible & recognizable people / crowd members in this sampled frame
      let sampleCrowdVisible = 0;
      let sampleLeadVisible = 0;
      const visibleCenters: Array<{ cx: number; cy: number }> = [];
      const isRecognizablePerson = (box: ActorScreenBox): boolean => {
        if (!box.inFrame || box.depth <= 0.25) return false;
        if (box.x1 <= 0.03 || box.x0 >= 0.97 || box.y1 <= 0.03 || box.y0 >= 0.97) return false;
        if (box.heightFraction < 0.045) return false;
        const cx = (Math.max(0, box.x0) + Math.min(1, box.x1)) * 0.5;
        const cy = (Math.max(0, box.y0) + Math.min(1, box.y1)) * 0.5;
        // Skip members completely stacked onto the same screen spot (<1.5% apart)
        if (visibleCenters.some((pt) => Math.hypot(pt.cx - cx, pt.cy - cy) < 0.015)) {
          return false;
        }
        visibleCenters.push({ cx, cy });
        return true;
      };

      for (const a of state.actors) {
        if (a.visible === false) continue;
        const aCh = charById.get(a.id);
        const aSp = (a.outfit?.species as string | undefined) || aCh?.outfit?.species || 'human';
        const aGy = groundAt(a.pos[0], a.pos[1], terrP, stBiome);
        const aH = getActorWorldHeight(aSp, a.opts?.mode as string | undefined, aCh?.outfit?.build, a.scale ?? 1);
        const aBox = projectActorScreenBox({
          id: a.id,
          x: a.pos[0],
          groundY: a.y ?? aGy,
          z: a.pos[1],
          height: aH,
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          rollDeg: state.cam.roll || 0,
        });
        if (isRecognizablePerson(aBox)) {
          if (isCrowdActorId(a.id, crowdIds)) sampleCrowdVisible++;
          else sampleLeadVisible++;
        }
      }
      for (const cGroup of state.instancedCrowds || []) {
        for (let mIdx = 0; mIdx < cGroup.members.length; mIdx++) {
          const member = cGroup.members[mIdx];
          const mBox = projectActorScreenBox({
            id: `${cGroup.id}_${mIdx}`,
            x: member.x,
            groundY: member.y,
            z: member.z,
            height: 1.72 * (member.scale || 1),
            camPos: state.cam.pos as Vec3,
            camLook: state.cam.look as Vec3,
            fovDeg: state.cam.fov,
            aspect,
            rollDeg: state.cam.roll || 0,
          });
          if (isRecognizablePerson(mBox)) {
            sampleCrowdVisible++;
          }
        }
      }
      if (sampleCrowdVisible > maxVisibleCrowdCount) maxVisibleCrowdCount = sampleCrowdVisible;
      const totalPeopleInSample = sampleCrowdVisible + sampleLeadVisible;
      if (totalPeopleInSample > maxVisibleTotalPeopleCount) {
        maxVisibleTotalPeopleCount = totalPeopleInSample;
      }

      const primary =
        state.actors.find((x) => {
          const base = String(x.id || '').replace(/_\d+$/, '');
          return (
            base === intendedPrimaryId ||
            x.id === intendedPrimaryId ||
            base === shot.speakerId ||
            x.id === shot.speakerId ||
            base === shot.followActorId ||
            x.id === shot.followActorId
          );
        }) || state.actors.find((x) => !isCrowdActorId(x.id, crowdIds));

      // Check 1: Primary actor missing / out of frame in ANY sampled frame (unless empty aerial overview)
      const expectsActorInShot = !isAerialOverview || (shot.actors || []).length > 0;
      if (expectsActorInShot && !isAerialOverview) {
        if (!primary || primary.visible === false) {
          pushIssue({
            shotIndex: i,
            frame: f,
            severity: 'error',
            code: 'PRIMARY_ACTOR_OUT_OF_FRAME',
            evidence: `Primary actor "${intendedPrimaryId || 'lead'}" is ${!primary ? 'missing' : 'hidden'} at sampled frame ${f} (${label}).`,
            category: 'framing',
            fixAction: {
              type: 'actor.move',
              shotIndex: i,
              params: { characterId: intendedPrimaryId || shot.actors?.[0]?.characterId, restoreVisible: true, frame: f },
            },
          });
        } else {
          const ch = charById.get(primary.id) || charById.get(intendedPrimaryId || '');
          const species = (primary.outfit?.species as string | undefined) || ch?.outfit?.species || 'human';
          const isLow = LOW_SPECIES.has(species);
          const isSit = primary.opts?.mode === 'sit';
          const sc = primary.scale ?? 1;
          const gy = groundAt(primary.pos[0], primary.pos[1], terrP, stBiome);
          const actorHeight = getActorWorldHeight(species, primary.opts?.mode as string | undefined, ch?.outfit?.build, sc);
          const chestY = (primary.y ?? gy) + (isLow ? 0.42 : isSit ? 0.65 : 1.05) * sc;
          const headY = (primary.y ?? gy) + (isLow ? 0.78 : isSit ? 1.08 : 1.72) * sc;

          const chestProj = projectPointToNdc(
            [primary.pos[0], chestY, primary.pos[1]],
            state.cam.pos as Vec3,
            state.cam.look as Vec3,
            state.cam.fov,
            aspect,
            state.cam.roll || 0
          );
          const headProj = projectPointToNdc(
            [primary.pos[0], headY, primary.pos[1]],
            state.cam.pos as Vec3,
            state.cam.look as Vec3,
            state.cam.fov,
            aspect,
            state.cam.roll || 0
          );
          const primaryBox = projectActorScreenBox({
            id: primary.id,
            x: primary.pos[0],
            groundY: primary.y ?? gy,
            z: primary.pos[1],
            height: actorHeight,
            camPos: state.cam.pos as Vec3,
            camLook: state.cam.look as Vec3,
            fovDeg: state.cam.fov,
            aspect,
            rollDeg: state.cam.roll || 0,
            isPrimary: true,
            isFocal: true,
          });

          const chestInFrame =
            chestProj.depth > 0.25 &&
            Math.abs(chestProj.x) <= 0.98 &&
            Math.abs(chestProj.y) <= 1.02;
          const headInFrame =
            headProj.depth > 0.25 &&
            Math.abs(headProj.x) <= 0.98 &&
            Math.abs(headProj.y) <= 1.02;

          const actorInSampledFrame =
            (chestInFrame || headInFrame) &&
            primaryBox.inFrame &&
            primaryBox.x1 > 0.02 &&
            primaryBox.x0 < 0.98 &&
            primaryBox.y1 > 0.02 &&
            primaryBox.y0 < 0.98;

          if (!actorInSampledFrame) {
            pushIssue({
              shotIndex: i,
              frame: f,
              severity: 'error',
              code: 'PRIMARY_ACTOR_OUT_OF_FRAME',
              evidence: `Primary actor "${primary.id}" out of frame at "${label}" (frame ${f}: pos=[${primary.pos[0].toFixed(1)}, ${primary.pos[1].toFixed(1)}], ndcX=${chestProj.x.toFixed(2)}, depth=${chestProj.depth.toFixed(2)}m).`,
              category: 'framing',
              fixAction: {
                type: 'camera.pullBack',
                shotIndex: i,
                params: { keepActorInFrame: primary.id, frame: f },
              },
            });
          } else {
            // Head cutoff check
            if (headProj.depth > 0.25 && headProj.y > 0.96 && shotType !== 'extreme_closeup') {
              pushIssue({
                shotIndex: i,
                frame: f,
                severity: 'error',
                code: 'HEAD_CUTOFF',
                evidence: `Primary actor "${primary.id}" head cut off at top edge (headNdcY=${headProj.y.toFixed(2)}) at "${label}" (frame ${f}).`,
                category: 'framing',
                fixAction: { type: 'camera.pullBack', shotIndex: i, params: { headroom: true } },
              });
            }

            // Check 2a: Actor too small for the shot type
            const effectiveMinHeight = Math.max(0.08, framingBounds.minHeight - 0.005);
            if (primaryBox.heightFraction < effectiveMinHeight) {
              pushIssue({
                shotIndex: i,
                frame: f,
                severity: 'error',
                code: 'SUBJECT_TOO_SMALL',
                evidence: `Actor "${primary.id}" occupies ${(primaryBox.heightFraction * 100).toFixed(1)}% of frame height for "${shotType}" (min ${Math.round(framingBounds.minHeight * 100)}%) at "${label}" (frame ${f}).`,
                category: 'framing',
                fixAction: {
                  type: 'camera.pushIn',
                  shotIndex: i,
                  params: { targetHeight: framingBounds.targetHeight },
                },
              });
            }

            // Check 2b: Face / actor hidden (>15% box/face covered, OR any scene object overlapping central 30% [0.35..0.65] + actor box)
            const faceBox = buildFaceBox(primaryBox);
            for (let oIdx = 0; oIdx < (state.sceneObjects || []).length; oIdx++) {
              const obj = state.sceneObjects![oIdx];
              if (NON_OCCLUDING_KINDS.has(obj.kind)) continue;
              const ogy = groundAt(obj.x, obj.z, terrP, stBiome);
              const objBox = projectSceneObjectScreenBox({
                id: obj.id || `${obj.kind}_${oIdx}`,
                obj,
                groundY: ogy,
                camPos: state.cam.pos as Vec3,
                camLook: state.cam.look as Vec3,
                fovDeg: state.cam.fov,
                aspect,
                rollDeg: state.cam.roll || 0,
                carrier: obj.carriedByActorId
                  ? {
                      x: primary.pos[0],
                      y: primary.y ?? gy,
                      z: primary.pos[1],
                      scale: sc,
                      kind: primary.kind,
                      dir: (primary.dir || [1, 0]) as [number, number],
                    }
                  : undefined,
              });
              if (
                (obj.kind === 'bench' || obj.kind === 'chair') &&
                primary.opts?.mode === 'sit' &&
                objBox.minDepth >= primaryBox.depth - 0.05
              ) {
                continue;
              }
              if (objBox.inFrame && objBox.minDepth <= primaryBox.depth + 0.35) {
                const bodyOverlap = computeScreenBoxOverlapFraction(objBox, primaryBox);
                const faceOverlap = computeScreenBoxOverlapFraction(objBox, faceBox);
                const overlapsCentralBand =
                  Math.min(objBox.x1, 0.65) > Math.max(objBox.x0, 0.35);
                const boxesIntersect =
                  Math.min(objBox.x1, primaryBox.x1) > Math.max(objBox.x0, primaryBox.x0) &&
                  Math.min(objBox.y1, primaryBox.y1) > Math.max(objBox.y0, primaryBox.y0);
                const faceIntersects =
                  Math.min(objBox.x1, faceBox.x1) > Math.max(objBox.x0, faceBox.x0) &&
                  Math.min(objBox.y1, faceBox.y1) > Math.max(objBox.y0, faceBox.y0);
                const centralBandOcclusion = overlapsCentralBand && boxesIntersect;

                // Seated characters at a waist-high desk/document remain readable as long as face & chest stay clear
                const sitDeskExempt =
                  primary.opts?.mode === 'sit' &&
                  (obj.kind === 'desk' || obj.kind === 'document' || obj.kind === 'table') &&
                  faceOverlap <= 0.05 &&
                  !faceIntersects &&
                  bodyOverlap <= 0.42;
                if (sitDeskExempt) continue;

                const carrierObjActor = obj.carriedByActorId
                  ? state.actors.find(
                      (a) =>
                        a.id === obj.carriedByActorId ||
                        a.id.replace(/_\d+$/, '') === String(obj.carriedByActorId).replace(/_\d+$/, '')
                    )
                  : undefined;
                const carrierObjGy = carrierObjActor
                  ? groundAt(carrierObjActor.pos[0], carrierObjActor.pos[1], terrP, stBiome)
                  : ogy;
                const carrierBase = obj.carriedByActorId ? String(obj.carriedByActorId).replace(/_\d+$/, '') : '';
                const primaryBase = String(primary.id || '').replace(/_\d+$/, '');
                const carriedHandPropExempt =
                  Boolean(obj.carriedByActorId) &&
                  (obj.carriedByActorId === primary.id || carrierBase === primaryBase) &&
                  (obj.scale ?? 1) <= 1.2 &&
                  !faceIntersects &&
                  faceOverlap <= 0.05 &&
                  bodyOverlap <= 0.15;
                if (carriedHandPropExempt && carrierObjActor && carrierObjGy >= -100) continue;
                if (carriedHandPropExempt) continue;

                if (bodyOverlap > 0.15 || faceOverlap > 0.15 || centralBandOcclusion) {
                  const isPlate = obj.kind === 'background_plate' || obj.kind === 'custom_sprite';
                  const isFaceHidden = faceOverlap > 0.15 || (centralBandOcclusion && faceIntersects);
                  pushIssue({
                    shotIndex: i,
                    frame: f,
                    severity: 'error',
                    code: isPlate ? 'PLATE_COVERS_ACTOR' : isFaceHidden ? 'FACE_HIDDEN' : 'OBJECT_OCCLUDES_ACTOR',
                    evidence: `${isPlate ? 'Plate' : 'Object'} "${objBox.id}" (${obj.kind}) overlaps ${Math.round(bodyOverlap * 100)}% of "${primary.id}" (${Math.round(faceOverlap * 100)}% of face${centralBandOcclusion ? ', central 30% band' : ''}) at "${label}" (frame ${f}).`,
                    category: 'framing',
                    fixAction: {
                      type: 'object.move',
                      shotIndex: i,
                      params: {
                        objectId: objBox.id,
                        kind: obj.kind,
                        moveClearOfActor: primary.id,
                        ...(isPlate ? { pushBehindActor: true } : {}),
                      },
                    },
                  });
                }
              }
            }

            // Crowd member occlusion check (>15% of primary actor box or >15% of face)
            // Covers both instanced large crowds AND small (<=12) crowd actors compiled into state.actors
            let crowdOccluded = false;
            const resolveCrowdMatch = (rawCrowdActorOrGroupId: string): { crowdIndex: number; count: number; crowdId: string } => {
              const crowdsList = shot.crowds || [];
              const normalized = String(rawCrowdActorOrGroupId || '').replace(/_\d+$/, '');
              let matchedIdx = crowdsList.findIndex((c, idx) => (c.id || `crowd_${idx}`) === normalized);
              if (matchedIdx < 0) {
                matchedIdx = crowdsList.findIndex((c, idx) => (c.id || `crowd_${idx}`) === rawCrowdActorOrGroupId);
              }
              if (matchedIdx < 0) matchedIdx = 0;
              const cr = crowdsList[matchedIdx];
              return {
                crowdIndex: matchedIdx,
                count: cr?.count ?? 0,
                crowdId: cr?.id || normalized || `crowd_${matchedIdx}`,
              };
            };

            for (const ca of state.actors) {
              if (crowdOccluded) break;
              if (ca.visible === false || !isCrowdActorId(ca.id, crowdIds)) continue;
              const cgy = groundAt(ca.pos[0], ca.pos[1], terrP, stBiome);
              const cBox = projectActorScreenBox({
                id: ca.id,
                x: ca.pos[0],
                groundY: ca.y ?? cgy,
                z: ca.pos[1],
                height: 1.72 * (ca.scale || 1),
                camPos: state.cam.pos as Vec3,
                camLook: state.cam.look as Vec3,
                fovDeg: state.cam.fov,
                aspect,
                rollDeg: state.cam.roll || 0,
                isPrimary: false,
                isFocal: false,
              });
              if (cBox.inFrame && cBox.depth <= primaryBox.depth + 0.1) {
                const bodyOverlap = computeScreenBoxOverlapFraction(cBox, primaryBox);
                const faceOverlap = computeScreenBoxOverlapFraction(cBox, faceBox);
                if (bodyOverlap > 0.15 || faceOverlap > 0.15) {
                  const match = resolveCrowdMatch(ca.id);
                  const needsReduce = match.count > 12;
                  pushIssue({
                    shotIndex: i,
                    frame: f,
                    severity: 'error',
                    code: 'CROWD_OCCLUDES_ACTOR',
                    evidence: `Crowd actor "${ca.id}" covers ${Math.round(bodyOverlap * 100)}% of "${primary.id}" (${Math.round(faceOverlap * 100)}% of face) at "${label}" (frame ${f}).`,
                    category: 'crowd',
                    fixAction: needsReduce
                      ? {
                          type: 'crowd.reduceCount',
                          shotIndex: i,
                          params: { crowdId: match.crowdId, crowdIndex: match.crowdIndex, maxCount: 12, clearPrimary: true },
                        }
                      : {
                          type: 'crowd.moveAway',
                          shotIndex: i,
                          params: { crowdId: match.crowdId, crowdIndex: match.crowdIndex, clearActorId: primary.id },
                        },
                  });
                  crowdOccluded = true;
                }
              }
            }
            for (const cGroup of state.instancedCrowds || []) {
              if (crowdOccluded) break;
              for (let mIdx = 0; mIdx < cGroup.members.length; mIdx++) {
                const member = cGroup.members[mIdx];
                const mBox = projectActorScreenBox({
                  id: `${cGroup.id}_${mIdx}`,
                  x: member.x,
                  groundY: member.y,
                  z: member.z,
                  height: 1.72 * (member.scale || 1),
                  camPos: state.cam.pos as Vec3,
                  camLook: state.cam.look as Vec3,
                  fovDeg: state.cam.fov,
                  aspect,
                  rollDeg: state.cam.roll || 0,
                  isPrimary: false,
                  isFocal: false,
                });
                if (mBox.inFrame && mBox.depth <= primaryBox.depth + 0.1) {
                  const bodyOverlap = computeScreenBoxOverlapFraction(mBox, primaryBox);
                  const faceOverlap = computeScreenBoxOverlapFraction(mBox, faceBox);
                  if (bodyOverlap > 0.15 || faceOverlap > 0.15) {
                    const match = resolveCrowdMatch(cGroup.id);
                    const groupCount = Math.max(match.count, cGroup.members.length);
                    const needsReduce = groupCount > 12;
                    pushIssue({
                      shotIndex: i,
                      frame: f,
                      severity: 'error',
                      code: 'CROWD_OCCLUDES_ACTOR',
                      evidence: `Crowd member from "${cGroup.label}" (${groupCount} members) covers ${Math.round(bodyOverlap * 100)}% of "${primary.id}" (${Math.round(faceOverlap * 100)}% of face) at "${label}" (frame ${f}).`,
                      category: 'crowd',
                      fixAction: needsReduce
                        ? {
                            type: 'crowd.reduceCount',
                            shotIndex: i,
                            params: { crowdId: match.crowdId, crowdIndex: match.crowdIndex, maxCount: 12, clearPrimary: true },
                          }
                        : {
                            type: 'crowd.moveAway',
                            shotIndex: i,
                            params: { crowdId: match.crowdId, crowdIndex: match.crowdIndex, clearActorId: primary.id },
                          },
                    });
                    crowdOccluded = true;
                    break;
                  }
                }
              }
            }

            // Check 3: Caption overlapping the primary actor's face (and general safe zone)
            const activeChunkIdx = getSubtitleChunkIndexAtFrame(subtitleChunks, f, fps);
            if (activeChunkIdx >= 0 && chunkSafeZones[activeChunkIdx]) {
              const sz = chunkSafeZones[activeChunkIdx];
              const chunk = subtitleChunks[activeChunkIdx];
              const dims = estimateChunkCaptionDimensions(chunk);
              const capRect = {
                x0: 0.5 - dims.maxLineWidthFraction * 0.5,
                x1: 0.5 + dims.maxLineWidthFraction * 0.5,
                y0: sz.topFraction,
                y1: sz.bottomFraction,
                inFrame: true,
              };
              const faceOverlapCap = computeScreenBoxOverlapFraction(capRect, faceBox);
              const capOnFace = computeScreenBoxOverlapFraction(faceBox, capRect);
              if (faceOverlapCap > 0.06 || capOnFace > 0.25) {
                pushIssue({
                  shotIndex: i,
                  frame: f,
                  severity: 'error',
                  code: 'CAPTION_OVERLAPS_FACE',
                  evidence: `Caption "${chunk.text}" (${sz.placement} y=[${sz.topFraction.toFixed(2)}..${sz.bottomFraction.toFixed(2)}]) overlaps "${primary.id}"'s face (${Math.round(faceOverlapCap * 100)}% of face, ${Math.round(capOnFace * 100)}% of caption) at "${label}" (frame ${f}).`,
                  category: 'caption',
                  fixAction: {
                    type: 'camera.pullBack',
                    shotIndex: i,
                    params: { avoidCaptionFaceOverlap: true },
                  },
                });
              }
            } else if ((shot.narration || shot.dialogue || '').trim()) {
              const allPrimaryBoxes: CaptionAvoidBox[] = state.actors
                .filter((a) => a.visible !== false && !isCrowdActorId(a.id, crowdIds))
                .map((a) => {
                  const aCh = charById.get(a.id);
                  const aSp = (a.outfit?.species as string | undefined) || aCh?.outfit?.species || 'human';
                  const aGy = groundAt(a.pos[0], a.pos[1], terrP, stBiome);
                  const aH = getActorWorldHeight(aSp, a.opts?.mode as string | undefined, aCh?.outfit?.build, a.scale ?? 1);
                  return projectActorScreenBox({
                    id: a.id,
                    x: a.pos[0],
                    groundY: a.y ?? aGy,
                    z: a.pos[1],
                    height: aH,
                    camPos: state.cam.pos as Vec3,
                    camLook: state.cam.look as Vec3,
                    fovDeg: state.cam.fov,
                    aspect,
                    rollDeg: state.cam.roll || 0,
                    isPrimary: true,
                    isFocal: a.id === primary.id,
                  });
                });
              const sz = resolveCaptionSafeZone(allPrimaryBoxes, 0.085);
              if (sz.overlapsActor) {
                const capRect = { x0: 0.14, x1: 0.86, y0: sz.topFraction, y1: sz.bottomFraction, inFrame: true };
                const faceOverlapCap = computeScreenBoxOverlapFraction(capRect, faceBox);
                const capOnFace = computeScreenBoxOverlapFraction(faceBox, capRect);
                if (faceOverlapCap > 0.06 || capOnFace > 0.25) {
                  pushIssue({
                    shotIndex: i,
                    frame: f,
                    severity: 'error',
                    code: 'CAPTION_OVERLAPS_FACE',
                    evidence: `Shot caption safe zone (${sz.placement}) overlaps "${primary.id}"'s face at frame ${f}.`,
                    category: 'caption',
                    fixAction: { type: 'camera.pullBack', shotIndex: i, params: { avoidCaptionFaceOverlap: true } },
                  });
                }
              }
            }
          }
        }
      }

      // Check 9: Flat ground filling > 50% of the frame OR wall/cliff dominating (> 40%)
      if (!isAerialOverview) {
        const focusGroundY =
          primary && primary.visible !== false
            ? groundAt(primary.pos[0], primary.pos[1], terrP, stBiome)
            : groundAt(state.cam.look[0], state.cam.look[2], terrP, stBiome);
        const horizonWall = measureShotHorizonAndWall({
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          biome: stBiome,
          terrP,
          focusGroundY,
          sceneObjects: state.sceneObjects || shot.sceneObjects,
        });
        if (horizonWall.horizonScreenY < 0.49) {
          const groundPct = Math.round((1 - horizonWall.horizonScreenY) * 100);
          pushIssue({
            shotIndex: i,
            frame: f,
            severity: 'error',
            code: 'FLAT_GROUND_DOMINATES',
            evidence: `Flat ground fills ${groundPct}% (> 50%) of frame (horizonScreenY=${horizonWall.horizonScreenY.toFixed(2)}) at "${label}" (frame ${f}).`,
            category: 'composition',
            fixAction: { type: 'camera.changeShotType', shotIndex: i, params: { dropCameraEyeLevel: true } },
          });
        }
        if (horizonWall.wallCoverageFraction > 0.4) {
          pushIssue({
            shotIndex: i,
            frame: f,
            severity: 'error',
            code: 'WALL_DOMINATES_FRAME',
            evidence: `Wall/cliff dominates ${Math.round(horizonWall.wallCoverageFraction * 100)}% (> 40%) of frame at "${label}" (frame ${f}).`,
            category: 'composition',
            fixAction: { type: 'camera.pullBack', shotIndex: i, params: { orbitClearOfWall: true } },
          });
        }
      }
    }

    // Check 4: No camera motion across a shot (pixel difference frame 0 vs frame 4 + compiled camera delta)
    if (compiledSamples.length >= 2) {
      const c0 = compiledSamples[0].state.cam;
      const c4 = compiledSamples[compiledSamples.length - 1].state.cam;
      const camPosDelta = Math.hypot(c4.pos[0] - c0.pos[0], c4.pos[1] - c0.pos[1], c4.pos[2] - c0.pos[2]);
      const camLookDelta = Math.hypot(c4.look[0] - c0.look[0], c4.look[1] - c0.look[1], c4.look[2] - c0.look[2]);
      const fovDelta = Math.abs((c4.fov || 40) - (c0.fov || 40));
      const focusDist = Math.max(1.5, Math.hypot(c0.pos[0] - c0.look[0], c0.pos[1] - c0.look[1], c0.pos[2] - c0.look[2]));
      const normCamDelta = Math.max(camPosDelta / focusDist, (camLookDelta / focusDist) * 0.5, fovDelta / 40);

      const pxDiff = pixelDiffs?.get(i);
      const pixelStatic = pxDiff ? pxDiff.changedFraction < 0.015 && pxDiff.meanAbsDiff < 0.008 : false;
      const camStatic = normCamDelta < 0.012 && !plan.usesMountainManDemo;

      if (pixelStatic || camStatic) {
        const evidence = pxDiff
          ? `Pixel diff f0(${pxDiff.frame0})->f4(${pxDiff.frame4}) changed=${(pxDiff.changedFraction * 100).toFixed(2)}% meanAbs=${pxDiff.meanAbsDiff.toFixed(4)}, camera delta=${camPosDelta.toFixed(2)}m, fovDelta=${fovDelta.toFixed(1)}°.`
          : `Camera transform delta across shot is minimal (posDelta=${camPosDelta.toFixed(2)}m, lookDelta=${camLookDelta.toFixed(2)}m, fovDelta=${fovDelta.toFixed(1)}°).`;
        pushIssue({
          shotIndex: i,
          frame: compiledSamples[0].frame,
          severity: 'error',
          code: 'NO_CAMERA_MOTION',
          evidence,
          category: 'motion',
          fixAction: {
            type: 'camera.pushIn',
            shotIndex: i,
            params: { deltaFraction: 0.18 },
          },
        });
      }
    }

    // Check 6: Consecutive shots with identical pose OR identical shot size
    const primaryActorPlacement =
      (shot.actors || []).find(
        (a) => a.characterId === intendedPrimaryId || a.characterId === shot.speakerId || a.characterId === shot.followActorId
      ) || shot.actors?.[0];
    const curPoseSig = primaryActorPlacement
      ? `${primaryActorPlacement.characterId}|${primaryActorPlacement.view}|${primaryActorPlacement.mode}|${primaryActorPlacement.action || 'idle'}|${primaryActorPlacement.armL || 'hang'}|${primaryActorPlacement.armR || 'hang'}`
      : '';

    if (i > 0) {
      if (shotType === prevShotType) {
        const alts = SHOT_SIZE_ALTERNATIVES[shotType] || ['medium', 'closeup'];
        pushIssue({
          shotIndex: i,
          frame: shot.startFrame,
          severity: 'warning',
          code: 'CONSECUTIVE_IDENTICAL_SHOT_SIZE',
          evidence: `Shot ${i + 1} has the same shot size ("${shotType}") as Shot ${i}.`,
          category: 'continuity',
          fixAction: {
            type: 'camera.changeShotType',
            shotIndex: i,
            params: { from: shotType, to: alts[0] },
          },
        });
      }
      if (curPoseSig && curPoseSig === prevPrimaryPoseSig) {
        const alt = POSE_ALTERNATIVES[i % POSE_ALTERNATIVES.length];
        pushIssue({
          shotIndex: i,
          frame: shot.startFrame,
          severity: 'warning',
          code: 'CONSECUTIVE_IDENTICAL_POSE',
          evidence: `Shot ${i + 1} repeats the identical actor pose (${curPoseSig}) from Shot ${i}.`,
          category: 'continuity',
          fixAction: {
            type: 'actor.changePose',
            shotIndex: i,
            params: {
              characterId: primaryActorPlacement?.characterId,
              action: alt.action,
              armL: alt.armL,
              armR: alt.armR,
            },
          },
        });
      }
    }
    prevShotType = shotType;
    prevPrimaryPoseSig = curPoseSig;

    // Check 7: Crowd members whose outfits do not match their role (civilians in uniforms, or unexpected soldiers)
    const shotText = `${shot.narration || ''} ${shot.sceneDescription || ''}`.trim();
    const mentionsMilitary = MILITARY_NARRATION_RE.test(shotText);
    for (let cIdx = 0; cIdx < (shot.crowds || []).length; cIdx++) {
      const cr = shot.crowds![cIdx];
      const crRole = cr.role || (cr.faction && cr.faction !== 'neutral' ? 'soldier' : 'civilian');
      const uniform = isUniformCrowd(cr);
      const labelLooksCivilian = Boolean(cr.label && NON_MILITARY_ROLE_RE.test(cr.label));

      if ((crRole !== 'soldier' || cr.faction === 'neutral' || labelLooksCivilian) && uniform) {
        pushIssue({
          shotIndex: i,
          frame: shot.startFrame,
          severity: 'error',
          code: 'CROWD_OUTFIT_ROLE_MISMATCH',
          evidence: `Crowd "${cr.label}" (role=${crRole}, faction=${cr.faction || 'neutral'}) has military uniform/weapons (hat=${cr.outfit?.hat || 'none'}, prop=${cr.prop || 'none'}).`,
          category: 'crowd',
          fixAction: {
            type: 'crowd.changeRole',
            shotIndex: i,
            params: { crowdIndex: cIdx, crowdId: cr.id, role: 'civilian', faction: 'neutral', clearUniform: true },
          },
        });
      } else if (crRole === 'soldier' && !mentionsMilitary && (cr.count || 0) > 4) {
        pushIssue({
          shotIndex: i,
          frame: shot.startFrame,
          severity: 'error',
          code: 'CROWD_OUTFIT_ROLE_MISMATCH',
          evidence: `Shot ${i + 1} spawns ${cr.count} soldiers ("${cr.label}") even though narration mentions no soldiers, army, or military.`,
          category: 'crowd',
          fixAction: {
            type: 'crowd.changeRole',
            shotIndex: i,
            params: { crowdIndex: cIdx, crowdId: cr.id, role: 'civilian', faction: 'neutral', removeIfUnneeded: true },
          },
        });
      }
    }

    // Also check principal actors whose character role is civilian but wearing a military uniform
    for (const pa of shot.actors || []) {
      const ch = charById.get(pa.characterId);
      if (ch && NON_MILITARY_ROLE_RE.test(ch.role || '') && isUniformCharacter(ch)) {
        pushIssue({
          shotIndex: i,
          frame: shot.startFrame,
          severity: 'error',
          code: 'CROWD_OUTFIT_ROLE_MISMATCH',
          evidence: `Character "${ch.name}" (role="${ch.role}") is dressed in military uniform/weapon.`,
          category: 'crowd',
          fixAction: {
            type: 'crowd.changeRole',
            shotIndex: i,
            params: { characterId: ch.id, role: 'civilian' },
          },
        });
      }
    }

    // Check 8: Story-critical objects from narration missing from shot OR never visible in any sampled frame
    if (!plan.usesMountainManDemo) {
      const analysis = shot.visualAnalysis || scriptAnalyses[i];
      if (analysis) {
        const validation = validateShotVisualCompleteness(shot, analysis, plan.characters || []);
        if (!validation.valid && validation.missing.length > 0) {
          pushIssue({
            shotIndex: i,
            frame: shot.startFrame,
            severity: 'warning',
            code: 'MISSING_STORY_OBJECT',
            evidence: validation.missing.join('; '),
            category: 'story',
            fixAction: {
              type: 'object.replace',
              shotIndex: i,
              params: { missing: validation.missing, fixes: validation.fixesNeeded },
            },
          });
        }
      }

      const narrationOnly = shot.narration || '';
      const presentKinds = new Set((shot.sceneObjects || []).map((o) => o.kind));
      const presentGeneratedLabels = (shot.sceneObjects || [])
        .filter((o) => o.kind === 'generated_prop' || o.kind === 'custom_3d')
        .map((o) => [o.label, o.modelSpec?.name, o.modelId, o.assetId].filter(Boolean).join(' '));
      for (const rule of EXTRA_STORY_OBJECTS) {
        if (!rule.re.test(narrationOnly)) continue;
        const hasKind =
          rule.kinds.some((k) => presentKinds.has(k) || visibleActorProps.has(k)) ||
          presentGeneratedLabels.some((lbl) => rule.re.test(lbl));
        if (!hasKind) {
          pushIssue({
            shotIndex: i,
            frame: shot.startFrame,
            severity: 'error',
            code: 'MISSING_STORY_OBJECT',
            evidence: `Narration references "${rule.label}" ("${narrationOnly.slice(0, 72)}"), which is missing from shot objects/props.`,
            category: 'story',
            fixAction: {
              type: 'object.replace',
              shotIndex: i,
              params: { addKind: rule.kinds[0] },
            },
          });
        } else if (!rule.kinds.some((k) => visibleKindsInAnySample.has(k) || visibleActorProps.has(k))) {
          pushIssue({
            shotIndex: i,
            frame: compiledSamples[0]?.frame ?? shot.startFrame,
            severity: 'warning',
            code: 'STORY_OBJECT_OUT_OF_FRAME',
            evidence: `Narration object "${rule.label}" exists in sceneObjects but is outside camera view in all 5 sampled frames.`,
            category: 'story',
            fixAction: rule.landmark
              ? { type: 'landmark.offset', shotIndex: i, params: { kind: rule.kinds[0] } }
              : { type: 'object.move', shotIndex: i, params: { kind: rule.kinds[0], bringIntoView: true } },
          });
        }
      }

      // Check 8b: Stated numeric counts in narration ("six dealers", "three warships", etc.)
      // At least half of the stated people or objects must be visible & recognizable in some sampled frame.
      const countReqs = extractStatedCountRequirements(narrationOnly);
      for (const req of countReqs) {
        const minRequired = Math.ceil(req.count / 2);
        if (req.targetType === 'people') {
          const authoredCrowdCount = (shot.crowds || []).reduce((acc, c) => acc + Math.max(0, c.count || 0), 0);
          const visibleCount = authoredCrowdCount > 0 ? maxVisibleCrowdCount : maxVisibleTotalPeopleCount;
          if (visibleCount < minRequired) {
            const hasEnoughAuthored = authoredCrowdCount >= minRequired;
            pushIssue({
              shotIndex: i,
              frame: compiledSamples[0]?.frame ?? shot.startFrame,
              severity: 'error',
              code: 'CROWD_COUNT_NOT_VISIBLE',
              evidence: `Narration states ${req.count} ${req.noun}, but only ${visibleCount} visible/recognizable in sampled frames (need at least ${minRequired}).`,
              category: 'crowd',
              fixAction: hasEnoughAuthored
                ? {
                    type: 'camera.pullBack',
                    shotIndex: i,
                    params: {
                      pullCrowdIntoFrame: true,
                      expectedCount: req.count,
                      minVisible: minRequired,
                    },
                  }
                : {
                    type: 'actor.move',
                    shotIndex: i,
                    params: {
                      ensureCrowdVisibleCount: req.count,
                      groupLabel: req.noun,
                    },
                  },
            });
          }
        } else if (req.objectKinds?.length) {
          let visibleObjCount = 0;
          let authoredObjCount = 0;
          for (const k of req.objectKinds) {
            visibleObjCount += maxVisibleKindCounts.get(k) ?? 0;
            authoredObjCount += (shot.sceneObjects || []).filter((o) => o.kind === k).length;
          }
          if (visibleObjCount < minRequired) {
            pushIssue({
              shotIndex: i,
              frame: compiledSamples[0]?.frame ?? shot.startFrame,
              severity: 'error',
              code: 'CROWD_COUNT_NOT_VISIBLE',
              evidence: `Narration states ${req.count} ${req.noun}, but only ${visibleObjCount} visible/recognizable in sampled frames (need at least ${minRequired}).`,
              category: 'crowd',
              fixAction:
                authoredObjCount >= minRequired
                  ? {
                      type: 'camera.pullBack',
                      shotIndex: i,
                      params: {
                        pullObjectsIntoFrame: req.objectKinds,
                        expectedCount: req.count,
                        minVisible: minRequired,
                      },
                    }
                  : {
                      type: 'object.replace',
                      shotIndex: i,
                      params: {
                        addKind: req.objectKinds[0],
                        targetCount: req.count,
                      },
                    },
            });
          }
        }
      }
    }
  }

  // Check 5a: Blur coverage (~1/3 of shots)
  const blurCoverageFraction = blurredShotCount / Math.max(1, shots.length);
  if (shots.length >= 3 && (blurCoverageFraction < 0.16 || blurCoverageFraction > 0.55)) {
    const candidateIdx =
      shots.findIndex((s) => !isSharpWideShot(s, s.camStartPos)) >= 0
        ? shots.findIndex((s) => !isSharpWideShot(s, s.camStartPos))
        : 0;
    pushIssue({
      shotIndex: candidateIdx,
      frame: shots[candidateIdx].startFrame,
      severity: 'warning',
      code: 'BLUR_COVERAGE_OUT_OF_RANGE',
      evidence: `DOF blur is active on ${blurredShotCount}/${shots.length} shots (${Math.round(blurCoverageFraction * 100)}%, target ~33%).`,
      category: 'blur',
      fixAction: {
        type: 'camera.changeShotType',
        shotIndex: candidateIdx,
        params: {
          targetBlurCoverage: 0.33,
          direction: blurCoverageFraction < 0.16 ? 'increase' : 'decrease',
        },
      },
    });
  }

  // Check 5b: More than 6 fully blurred frames around a cut
  for (let i = 0; i < shots.length - 1; i++) {
    const nextShot = shots[i + 1];
    const boundary = nextShot.startFrame;
    const fMin = Math.max(0, boundary - 15);
    const fMax = Math.min(Math.max(0, (plan.totalFrames || nextShot.endFrame) - 1), boundary + 15);
    let cutBlurFrames = 0;
    let maxWhipRun = 0;
    for (let f = fMin; f <= fMax; f++) {
      const tr = resolveTransitionAtFrame(plan, f);
      if (tr && tr.nextIndex === i + 1) {
        if (tr.mode === 'whip') {
          cutBlurFrames++;
          maxWhipRun++;
        } else if (tr.mode === 'dissolve' && tr.alpha >= 0.15 && tr.alpha <= 0.85) {
          // Only full-frame blur transitions count toward cut blur; whip transitions are tracked directly
        }
      }
    }
    const nextType = resolveStoryShotType(nextShot, plan.dialogue, fps);
    const blursNextCloseupFrame0 =
      (nextType === 'closeup' || nextType === 'extreme_closeup' || nextType === 'reaction') &&
      (() => {
        const tr = resolveTransitionAtFrame(plan, boundary);
        return Boolean(tr && tr.mode === 'whip');
      })();

    if (cutBlurFrames > 6 || maxWhipRun > 6 || blursNextCloseupFrame0) {
      pushIssue({
        shotIndex: i + 1,
        frame: boundary,
        severity: 'error',
        code: 'EXCESSIVE_CUT_BLUR',
        evidence: blursNextCloseupFrame0
          ? `Whip blur hits frame 0 of close-up Shot ${i + 2} around cut frame ${boundary}.`
          : `Cut between Shot ${i + 1} and Shot ${i + 2} (frame ${boundary}) has ${cutBlurFrames} blurred frames (> 6 frame limit).`,
        category: 'blur',
        fixAction: {
          type: 'transition.shorten',
          shotIndex: i + 1,
          params: { maxBlurFrames: 4 },
        },
      });
    }
  }

  // Merge non-superseded findings from existing frameReview, validateSceneGeometry, validateAnimationContinuity
  const legacyFrameReport = reviewShotPlanFrames(plan, timing);
  for (const li of legacyFrameReport.issues) {
    if (SUPERSEDED_LEGACY_CODES.has(li.code)) continue;
    pushIssue({
      shotIndex: li.shotIndex,
      frame: li.frame,
      severity: li.severity,
      code: li.code,
      evidence: li.message,
      category: li.code === 'LANDMARK_BEHIND_HEAD' ? 'composition' : 'geometry',
      fixAction: mapLegacyIssueFixAction(li),
      shotId: li.shotId,
    });
  }

  const sceneGeomIssues = validateSceneGeometry(plan);
  for (const gi of sceneGeomIssues) {
    if (gi.severity === 'info') continue;
    pushIssue({
      shotIndex: gi.shotIndex,
      frame: gi.frame ?? shots[gi.shotIndex]?.startFrame ?? 0,
      severity: gi.severity === 'error' ? 'error' : 'warning',
      code: gi.code,
      evidence: gi.message,
      category: 'geometry',
      fixAction:
        gi.code === 'ACTOR_OVERLAP' || gi.code === 'ACTOR_IN_WATER' || gi.code === 'ACTOR_OBSTACLE_COLLISION'
          ? { type: 'actor.move', shotIndex: gi.shotIndex, params: { subjectId: gi.subjectId } }
          : { type: 'object.move', shotIndex: gi.shotIndex, params: { objectId: gi.subjectId } },
      shotId: gi.shotId,
    });
  }

  const animIssues = validateAnimationContinuity(plan);
  for (const ai of animIssues) {
    if (ai.severity === 'info') continue;
    pushIssue({
      shotIndex: ai.shotIndex,
      frame: ai.frame ?? shots[ai.shotIndex]?.startFrame ?? 0,
      severity: ai.severity === 'error' ? 'error' : 'warning',
      code: ai.code,
      evidence: ai.message,
      category: 'motion',
      fixAction: {
        type: 'actor.changePose',
        shotIndex: ai.shotIndex,
        params: { characterId: ai.subjectId, code: ai.code },
      },
      shotId: ai.shotId,
    });
  }

  const errorCount = issues.filter((x) => x.severity === 'error').length;
  const warningCount = issues.filter((x) => x.severity === 'warning').length;
  const score = scoreLayerAIssues(issues);
  const summary = `Layer A checked ${shots.length} shots (${shots.length * 5} sample points): score=${score}/100, ${errorCount} error(s), ${warningCount} warning(s).`;

  return {
    passed: errorCount === 0,
    errorCount,
    warningCount,
    score,
    issues,
    checksRun,
    blurCoverageFraction: Number(blurCoverageFraction.toFixed(3)),
    summary,
  };
}

const LANDMARK_KIND_SET = new Set<SceneObjectKind>([
  'eiffel_tower',
  'historic_building',
  'hotel_facade',
  'gas_station',
]);
