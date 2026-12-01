import type {
  AutonomousQcCategory,
  AutonomousQcCategoryScore,
  AutonomousQcIssue,
  AutonomousQcScoreBreakdown,
  AutonomousQcSeverity,
  AutonomousQcSubsystem,
  Project,
  SceneApprovalStatus,
  SceneLockRecord,
  SceneProtectedFingerprint,
  ShotSpec,
} from './types';

export const AUTONOMOUS_QC_WEIGHTS: Record<AutonomousQcCategory, number> = {
  story_accuracy: 20,
  character_consistency: 20,
  environment: 15,
  animation: 15,
  cinematography: 10,
  audio_lipsync: 10,
  subtitles: 5,
  technical_video: 5,
};

export const AUTONOMOUS_QC_LABELS: Record<AutonomousQcCategory, string> = {
  story_accuracy: 'Story Accuracy',
  character_consistency: 'Character Consistency',
  environment: 'Environment Accuracy',
  animation: 'Animation Quality',
  cinematography: 'Cinematography',
  audio_lipsync: 'Audio & Lip-Sync',
  subtitles: 'Subtitles',
  technical_video: 'Technical Video',
};

export const AUTONOMOUS_QC_CATEGORIES: AutonomousQcCategory[] = [
  'story_accuracy',
  'character_consistency',
  'environment',
  'animation',
  'cinematography',
  'audio_lipsync',
  'subtitles',
  'technical_video',
];

const SEVERITY_RANK: Record<AutonomousQcSeverity, number> = {
  Critical: 4,
  High: 3,
  Medium: 2,
  Low: 1,
};

const SEVERITY_PENALTY: Record<AutonomousQcSeverity, number> = {
  Critical: 45,
  High: 25,
  Medium: 10,
  Low: 4,
};

function stableFnvHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function formatMmSs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatTimestampRange(startSec: number, endSec: number): string {
  const s = Math.max(0, startSec);
  const e = Math.max(s, endSec);
  return `${formatMmSs(s)}–${formatMmSs(e)}`;
}

export function formatSceneId(shotIndex: number): string {
  return String(shotIndex + 1).padStart(2, '0');
}

export function categoryToSubsystem(category: AutonomousQcCategory): AutonomousQcSubsystem {
  switch (category) {
    case 'character_consistency':
      return 'visual';
    case 'environment':
      return 'environment';
    case 'animation':
      return 'animation';
    case 'cinematography':
      return 'cinematography';
    case 'audio_lipsync':
      return 'audio';
    case 'subtitles':
      return 'subtitles';
    case 'story_accuracy':
      return 'story';
    case 'technical_video':
    default:
      return 'technical';
  }
}

export function isIssueUnresolved(issue: AutonomousQcIssue): boolean {
  return issue.status === 'detected' || issue.status === 'fixing' || issue.status === 'persists';
}

export function computeAutonomousQualityScore(params: {
  issues: AutonomousQcIssue[];
  technicalPassed: boolean;
  technicalBlockingReasons?: string[];
  totalScenes: number;
  inspectedSceneIndices: number[];
  continuityPassed: boolean;
  agentSummaries?: Partial<Record<AutonomousQcCategory, string>>;
}): AutonomousQcScoreBreakdown {
  const activeIssues = params.issues.filter(isIssueUnresolved);
  const categories: AutonomousQcCategoryScore[] = AUTONOMOUS_QC_CATEGORIES.map((category) => {
    const weight = AUTONOMOUS_QC_WEIGHTS[category];
    const catIssues = activeIssues.filter((i) => i.category === category);
    const penalty = catIssues.reduce((sum, i) => sum + SEVERITY_PENALTY[i.severity], 0);
    const rawScore = category === 'technical_video' && !params.technicalPassed ? Math.min(40, Math.max(0, 100 - penalty)) : Math.max(0, 100 - penalty);
    const score = Math.round(rawScore);
    const weightedScore = Number(((score * weight) / 100).toFixed(2));
    const criticalCount = catIssues.filter((i) => i.severity === 'Critical').length;
    const highCount = catIssues.filter((i) => i.severity === 'High').length;

    return {
      category,
      label: AUTONOMOUS_QC_LABELS[category],
      weight,
      score,
      weightedScore,
      issueCount: catIssues.length,
      criticalCount,
      highCount,
      passed: criticalCount === 0 && highCount === 0 && (category !== 'technical_video' || params.technicalPassed),
      summary: params.agentSummaries?.[category],
    };
  });

  const overallScore = Math.max(
    0,
    Math.min(100, Math.round(categories.reduce((sum, c) => sum + (c.score * c.weight) / 100, 0)))
  );

  const criticalIssues = activeIssues.filter((i) => i.severity === 'Critical');
  const highIssues = activeIssues.filter((i) => i.severity === 'High');

  const inspectedSet = new Set(params.inspectedSceneIndices);
  const missingScenes: number[] = [];
  for (let i = 0; i < params.totalScenes; i++) {
    if (!inspectedSet.has(i)) missingScenes.push(i + 1);
  }

  const blockingReasons: string[] = [];
  if (params.totalScenes <= 0) {
    blockingReasons.push('No scenes exist in the video timeline.');
  }
  if (!params.technicalPassed) {
    blockingReasons.push(
      ...(params.technicalBlockingReasons?.length
        ? params.technicalBlockingReasons
        : ['Technical MP4 validation failed.'])
    );
  }
  if (criticalIssues.length > 0) {
    blockingReasons.push(`${criticalIssues.length} Critical issue(s) remain unresolved.`);
  }
  if (highIssues.length > 0) {
    blockingReasons.push(`${highIssues.length} High-severity issue(s) remain unresolved.`);
  }
  if (!params.continuityPassed) {
    blockingReasons.push('Cross-scene character/visual continuity check failed.');
  }
  if (missingScenes.length > 0) {
    blockingReasons.push(`Scene(s) ${missingScenes.join(', ')} were not verified in full inspection.`);
  }

  // Critical Gate: A high numeric score (e.g., 90/100) NEVER approves when any blocking condition fails!
  const blockingGateFailed = blockingReasons.length > 0;
  const approved = !blockingGateFailed;

  return {
    overallScore,
    approved,
    blockingGateFailed,
    blockingReasons,
    categories,
  };
}

export function computeProtectedSceneFingerprint(project: Project, shotIndex: number): SceneProtectedFingerprint {
  const shot: ShotSpec | undefined = project.shotPlan?.shots?.[shotIndex];
  const characters = project.shotPlan?.characters || [];
  const fps = project.shotPlan?.fps || 30;

  if (!shot) {
    const empty = stableFnvHash(`empty:${shotIndex}`);
    return {
      scriptHash: empty,
      characterRefsHash: empty,
      environmentHash: empty,
      propsHash: empty,
      animationHash: empty,
      cameraHash: empty,
      audioSubtitleHash: empty,
      compositeHash: empty,
    };
  }

  const actorIds = new Set<string>(
    (shot.actors || []).map((a) => a.characterId).concat(shot.speakerId ? [shot.speakerId] : [])
  );
  const actorChars = characters
    .filter((c) => actorIds.has(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name,
      seed: c.seed,
      outfitKey: c.outfitKey,
      outfit: c.outfit,
      modelUrl: c.modelImageUrl || null,
      sprite: project.spriteSheets?.[c.id]?.generatedAt || null,
    }));

  const scriptHash = stableFnvHash(
    JSON.stringify({
      title: shot.title,
      narration: shot.narration,
      sceneDescription: shot.sceneDescription,
      dialogue: shot.dialogue || null,
      speakerId: shot.speakerId || null,
    })
  );

  const characterRefsHash = stableFnvHash(
    JSON.stringify({
      actorChars,
      characterPlacements: (shot.actors || []).map((a) => ({
        id: a.characterId,
        prop: a.prop || null,
        view: a.view,
        scale: a.scale || 1,
      })),
      artDirectionLock: project.artDirectionLock?.locked ? project.artDirectionLock.stylePrompt : null,
    })
  );

  const envBlueprint = (project.environmentBlueprints || []).find(
    (e) => e.biome === (shot.environment || project.shotPlan?.biome)
  );
  const environmentHash = stableFnvHash(
    JSON.stringify({
      environment: shot.environment || project.shotPlan?.biome,
      lighting: shot.lighting,
      emotion: shot.emotion || 'neutral',
      terrainProgress: shot.terrainProgress ?? 0,
      blueprint: envBlueprint ? `${envBlueprint.streetLayout}|${(envBlueprint.structures || []).join(',')}` : null,
    })
  );

  const propsHash = stableFnvHash(
    JSON.stringify({
      sceneObjects: shot.sceneObjects || [],
      crowds: shot.crowds || [],
      importantObjectId: shot.importantObjectId || null,
      propSpecsCount: project.propSpecs?.length || 0,
    })
  );

  const animationHash = stableFnvHash(
    JSON.stringify({
      actors: (shot.actors || []).map((a) => ({
        characterId: a.characterId,
        x: a.x,
        z: a.z,
        moveToX: a.moveToX ?? null,
        moveToZ: a.moveToZ ?? null,
        mode: a.mode,
        action: a.action || null,
        expression: a.expression,
        armL: a.armL || 'hang',
        armR: a.armR || 'hang',
        interaction: a.interaction || null,
        lookAtTargetId: a.lookAtTargetId || null,
        lipSync: a.lipSync ?? null,
      })),
      fxHints: shot.fxHints || [],
      energy: shot.energy || 'medium',
    })
  );

  const cameraHash = stableFnvHash(
    JSON.stringify({
      cameraAngle: shot.cameraAngle,
      cameraMovement: shot.cameraMovement,
      shotType: shot.shotType || null,
      camStartPos: shot.camStartPos,
      camStartLook: shot.camStartLook,
      camEndPos: shot.camEndPos,
      camEndLook: shot.camEndLook,
      camVia: shot.camVia || null,
      fovStart: shot.fovStart,
      fovEnd: shot.fovEnd,
      rollDeg: shot.rollDeg || 0,
      followActorId: shot.followActorId || null,
      transition: shot.transition || 'cut',
    })
  );

  const startSec = shot.startFrame / fps;
  const endSec = shot.endFrame / fps;
  const overlappingSentences = (project.timing?.phrases || []).filter(
    (s) => s.end >= startSec && s.start <= endSec
  );

  const audioSubtitleHash = stableFnvHash(
    JSON.stringify({
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      fps,
      sfxCues: shot.sfxCues || [],
      overlappingSentences,
      voiceUrl: project.audio.voiceFileName || project.audio.mode,
    })
  );

  const compositeHash = stableFnvHash(
    [
      scriptHash,
      characterRefsHash,
      environmentHash,
      propsHash,
      animationHash,
      cameraHash,
      audioSubtitleHash,
    ].join('|')
  );

  return {
    scriptHash,
    characterRefsHash,
    environmentHash,
    propsHash,
    animationHash,
    cameraHash,
    audioSubtitleHash,
    compositeHash,
  };
}

export function computeSceneInspectionScore(sceneIssues: AutonomousQcIssue[]): number {
  const active = sceneIssues.filter(isIssueUnresolved);
  const penalty = active.reduce((sum, i) => sum + SEVERITY_PENALTY[i.severity], 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}

export function defaultPreservedAssetsForScene(project: Project, shotIndex: number): string[] {
  const shot = project.shotPlan?.shots?.[shotIndex];
  if (!shot) return [];
  const assets: string[] = [
    `frames:${shot.startFrame}..${shot.endFrame}`,
    `env:${shot.environment || project.shotPlan?.biome || 'world'}`,
    `camera:${shot.cameraMovement}`,
  ];
  for (const a of shot.actors || []) {
    assets.push(`sprite:${a.characterId}`);
  }
  if ((shot.sceneObjects?.length || 0) > 0) {
    assets.push(`props:${shot.sceneObjects!.length}`);
  }
  assets.push('audio_subtitle_timing');
  return Array.from(new Set(assets));
}

export function syncSceneLockRecords(
  project: Project,
  existingLocks: SceneLockRecord[] = project.sceneLocks || [],
  issues: AutonomousQcIssue[] = project.autonomousQc?.issues || []
): SceneLockRecord[] {
  const shots = project.shotPlan?.shots || [];
  const prevByIndex = new Map(existingLocks.map((r) => [r.shotIndex, r]));

  return shots.map((shot, idx) => {
    const prev = prevByIndex.get(idx);
    const fingerprint = computeProtectedSceneFingerprint(project, idx);
    const sceneIssues = issues.filter((i) => i.sceneIndex === idx);
    const unresolved = sceneIssues.filter(isIssueUnresolved);
    const criticalCount = unresolved.filter((i) => i.severity === 'Critical').length;
    const highCount = unresolved.filter((i) => i.severity === 'High').length;
    const score = computeSceneInspectionScore(sceneIssues);

    let status: SceneApprovalStatus = prev?.status || 'PENDING INSPECTION';
    let unlockedReason = prev?.unlockedReason;
    const manuallyLocked = Boolean(prev?.manuallyLocked);

    if (prev && prev.fingerprint.compositeHash !== fingerprint.compositeHash) {
      // Only invalidate when this scene's own relevant inputs changed
      const changedAreas: string[] = [];
      if (prev.fingerprint.scriptHash !== fingerprint.scriptHash) changedAreas.push('script');
      if (prev.fingerprint.characterRefsHash !== fingerprint.characterRefsHash) changedAreas.push('character refs');
      if (prev.fingerprint.environmentHash !== fingerprint.environmentHash) changedAreas.push('environment');
      if (prev.fingerprint.propsHash !== fingerprint.propsHash) changedAreas.push('props/assets');
      if (prev.fingerprint.animationHash !== fingerprint.animationHash) changedAreas.push('animation');
      if (prev.fingerprint.cameraHash !== fingerprint.cameraHash) changedAreas.push('camera');
      if (prev.fingerprint.audioSubtitleHash !== fingerprint.audioSubtitleHash) changedAreas.push('audio/subtitle timing');

      if (!manuallyLocked && (status === 'APPROVED & LOCKED' || status === 'MANUALLY APPROVED')) {
        status = 'NEEDS CORRECTION';
        unlockedReason = `Scene inputs modified (${changedAreas.join(', ')}) — requires re-render & reinspection.`;
      }
    }

    return {
      shotIndex: idx,
      shotId: formatSceneId(idx),
      title: shot.title,
      status,
      manuallyLocked,
      score,
      issueCount: unresolved.length,
      criticalCount,
      highCount,
      fingerprint,
      unlockedReason,
      dependentSceneIndices: prev?.dependentSceneIndices,
      lastInspectedRound: prev?.lastInspectedRound,
      lastInspectedAt: prev?.lastInspectedAt,
      renderedVersion: prev?.renderedVersion ?? 1,
      preservedAssets: prev?.preservedAssets?.length
        ? prev.preservedAssets
        : defaultPreservedAssetsForScene(project, idx),
    };
  });
}

export interface DependencyResolutionResult {
  scenesToRegenerate: number[];
  dependencyUnlockReasons: Record<number, string>;
  blockedManualScenes: Array<{ shotIndex: number; reason: string }>;
}

/**
 * Dependency-Aware Unlocking:
 * Inspects whether repairing `targetSceneIndices` requires unlocking any neighboring or connected scenes
 * (e.g., shared character appearance edits, persistent props, or audio/subtitle timing boundary changes).
 * Unrelated approved scenes remain strictly locked. Manually locked scenes are NEVER auto-unlocked.
 */
export function resolveDependentScenesForRepair(
  project: Project,
  targetSceneIndices: number[],
  locks: SceneLockRecord[],
  repairSubsystems: Set<AutonomousQcSubsystem>,
  options?: { forceUnlockManual?: boolean }
): DependencyResolutionResult {
  const shots = project.shotPlan?.shots || [];
  const lockByIdx = new Map(locks.map((l) => [l.shotIndex, l]));
  const scenesSet = new Set<number>();
  const dependencyUnlockReasons: Record<number, string> = {};
  const blockedManualScenes: Array<{ shotIndex: number; reason: string }> = [];

  for (const idx of targetSceneIndices) {
    if (idx < 0 || idx >= shots.length) continue;
    const lock = lockByIdx.get(idx);
    if (lock?.manuallyLocked && !options?.forceUnlockManual) {
      blockedManualScenes.push({
        shotIndex: idx,
        reason: `Scene ${idx + 1} is manually locked by user and cannot be auto-regenerated without permission.`,
      });
      continue;
    }
    scenesSet.add(idx);
  }

  // Check genuine dependencies from unlocked target scenes to other scenes
  for (const baseIdx of Array.from(scenesSet)) {
    const baseShot = shots[baseIdx];
    if (!baseShot) continue;
    const baseActors = new Set((baseShot.actors || []).map((a) => a.characterId));
    const baseProps = new Set((baseShot.sceneObjects || []).map((o) => o.kind));

    // Only unlock directly affected dependent neighbors when an upstream/boundary subsystem runs
    const checkCandidate = (candIdx: number, reason: string) => {
      if (candIdx < 0 || candIdx >= shots.length || scenesSet.has(candIdx)) return;
      const candLock = lockByIdx.get(candIdx);
      if (candLock?.manuallyLocked && !options?.forceUnlockManual) {
        blockedManualScenes.push({
          shotIndex: candIdx,
          reason: `Dependent Scene ${candIdx + 1} (${reason}) is manually locked and stayed protected.`,
        });
        return;
      }
      // If candidate is already Approved & Locked, only unlock if genuine timing/boundary or shared persistent prop break exists
      scenesSet.add(candIdx);
      dependencyUnlockReasons[candIdx] = reason;
    };

    // 1. Audio or subtitle timing boundary shifts directly affect immediate adjacent cut boundary
    if (repairSubsystems.has('audio') || repairSubsystems.has('subtitles')) {
      const nextShot = shots[baseIdx + 1];
      if (nextShot && Math.abs(baseShot.endFrame - nextShot.startFrame) <= 2) {
        // Check if narration spans across cut or dialogue overlaps boundary
        if (nextShot.speakerId && baseShot.speakerId === nextShot.speakerId) {
          checkCandidate(
            baseIdx + 1,
            `Shares continuous speaker dialogue/audio timing boundary with Scene ${baseIdx + 1}`
          );
        }
      }
    }

    // 2. Persistent prop continuity across immediate sequential shots
    if (repairSubsystems.has('environment') && baseProps.size > 0) {
      const nextShot = shots[baseIdx + 1];
      if (nextShot && nextShot.environment === baseShot.environment) {
        const sharedImportantProp =
          baseShot.importantObjectId &&
          (nextShot.sceneObjects || []).some((o) => o.id === baseShot.importantObjectId);
        if (sharedImportantProp) {
          checkCandidate(
            baseIdx + 1,
            `Shares persistent story prop (${baseShot.importantObjectId}) in the same environment as Scene ${baseIdx + 1}`
          );
        }
      }
    }

    // 3. Story/visual rewrite that shifts character entrance into the immediately following shot
    if (repairSubsystems.has('story') && baseActors.size > 0) {
      const nextShot = shots[baseIdx + 1];
      if (nextShot && nextShot.environment === baseShot.environment) {
        const sharedActors = (nextShot.actors || []).filter((a) => baseActors.has(a.characterId));
        if (sharedActors.length > 0 && nextShot.transition !== 'cut') {
          checkCandidate(
            baseIdx + 1,
            `Continuous non-cut transition sharing character (${sharedActors[0].characterId}) from Scene ${baseIdx + 1}`
          );
        }
      }
    }
  }

  return {
    scenesToRegenerate: Array.from(scenesSet).sort((a, b) => a - b),
    dependencyUnlockReasons,
    blockedManualScenes,
  };
}

export interface SceneCorrectionTask {
  sceneIndex: number;
  sceneId: string;
  highestSeverity: AutonomousQcSeverity;
  subsystems: AutonomousQcSubsystem[];
  issues: AutonomousQcIssue[];
  combinedInstruction: string;
  skippedBecauseManualLock: boolean;
}

export function buildCorrectionPlan(
  issues: AutonomousQcIssue[],
  locks: SceneLockRecord[],
  project: Project,
  options?: { forceUnlockManual?: boolean }
): {
  tasks: SceneCorrectionTask[];
  scenesToRepair: number[];
  dependencyUnlockReasons: Record<number, string>;
  blockedManualScenes: Array<{ shotIndex: number; reason: string }>;
} {
  const active = issues.filter(isIssueUnresolved);
  const lockByIdx = new Map(locks.map((l) => [l.shotIndex, l]));
  const grouped = new Map<number, AutonomousQcIssue[]>();

  for (const issue of active) {
    // Only auto-correct Critical, High, or autoRepairable Medium issues on affected scenes
    if (!issue.autoRepairable && issue.severity !== 'Critical' && issue.severity !== 'High') continue;
    if (issue.severity === 'Low') continue;
    const list = grouped.get(issue.sceneIndex) || [];
    list.push(issue);
    grouped.set(issue.sceneIndex, list);
  }

  // Prioritize scenes having Critical or High issues first
  const priorityIndices: number[] = [];
  const repairSubsystems = new Set<AutonomousQcSubsystem>();
  for (const [idx, list] of grouped.entries()) {
    const hasCritOrHigh = list.some((i) => i.severity === 'Critical' || i.severity === 'High');
    if (hasCritOrHigh) {
      priorityIndices.push(idx);
      for (const i of list) {
        if (i.autoRepairable) repairSubsystems.add(i.subsystem);
      }
    }
  }

  const dep = resolveDependentScenesForRepair(
    project,
    priorityIndices,
    locks,
    repairSubsystems,
    { forceUnlockManual: options?.forceUnlockManual }
  );

  const tasks: SceneCorrectionTask[] = [];
  const sortedSceneIndices = Array.from(new Set([...grouped.keys(), ...dep.scenesToRegenerate])).sort(
    (a, b) => {
      const aMax = Math.max(0, ...(grouped.get(a) || []).map((i) => SEVERITY_RANK[i.severity]));
      const bMax = Math.max(0, ...(grouped.get(b) || []).map((i) => SEVERITY_RANK[i.severity]));
      return bMax - aMax || a - b;
    }
  );

  for (const idx of sortedSceneIndices) {
    const list = (grouped.get(idx) || []).slice().sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
    const hasCritOrHigh = list.some((i) => i.severity === 'Critical' || i.severity === 'High');
    const isDependent = dep.dependencyUnlockReasons[idx] !== undefined;
    if (!hasCritOrHigh && !isDependent) continue;

    const lock = lockByIdx.get(idx);
    const skipped = Boolean(lock?.manuallyLocked && !options?.forceUnlockManual);
    const subsystems = Array.from(new Set(list.map((i) => i.subsystem)));
    const instructionLines = list.map(
      (i) => `[${i.severity} · ${AUTONOMOUS_QC_LABELS[i.category]}] ${i.description} -> Fix: ${i.recommendedCorrection}`
    );
    if (isDependent) {
      instructionLines.push(`[Continuity Dependency] ${dep.dependencyUnlockReasons[idx]}`);
    }

    tasks.push({
      sceneIndex: idx,
      sceneId: formatSceneId(idx),
      highestSeverity: list[0]?.severity || 'Medium',
      subsystems: subsystems.length > 0 ? subsystems : ['visual'],
      issues: list,
      combinedInstruction: instructionLines.join(' | '),
      skippedBecauseManualLock: skipped,
    });
  }

  return {
    tasks,
    scenesToRepair: dep.scenesToRegenerate,
    dependencyUnlockReasons: dep.dependencyUnlockReasons,
    blockedManualScenes: dep.blockedManualScenes,
  };
}

function normalizeIssueSignature(issue: AutonomousQcIssue): string {
  const words = `${issue.description} ${issue.expectedResult}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 8)
    .sort()
    .join(':');
  return `${issue.sceneIndex}|${issue.category}|${words}`;
}

function issueMatches(a: AutonomousQcIssue, b: AutonomousQcIssue): boolean {
  if (a.sceneIndex !== b.sceneIndex || a.category !== b.category) return false;
  if (normalizeIssueSignature(a) === normalizeIssueSignature(b)) return true;
  // Also consider same scene + same category + overlapping tokens if description shifted slightly
  const aTokens = new Set(
    a.description
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 4)
  );
  const bTokens = b.description
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 4);
  const overlap = bTokens.filter((t) => aTokens.has(t)).length;
  return overlap >= 2;
}

/**
 * Reinspection Verification Reconciler:
 * NEVER marks an issue fixed merely because regeneration ran.
 * Compares previous round's unresolved issues against newly detected issues in the post-regeneration reinspection.
 * Only marks an issue FIXED if it is NO LONGER DETECTED in the new inspection results for that scene.
 */
export function reconcileIssuesAcrossRounds(params: {
  prevIssues: AutonomousQcIssue[];
  newRoundIssues: AutonomousQcIssue[];
  round: number;
  reinspectedSceneIndices: number[];
}): {
  mergedIssues: AutonomousQcIssue[];
  fixedInThisRound: number;
  persistingCount: number;
  newlyIntroducedCount: number;
} {
  const reinspectedSet = new Set(params.reinspectedSceneIndices);
  const merged: AutonomousQcIssue[] = [];
  const matchedNewIds = new Set<string>();
  let fixedInThisRound = 0;
  let persistingCount = 0;
  let newlyIntroducedCount = 0;

  for (const prev of params.prevIssues) {
    if (prev.status === 'fixed' || prev.status === 'wont_fix') {
      merged.push(prev);
      continue;
    }

    if (!reinspectedSet.has(prev.sceneIndex)) {
      // Scene was locked/untouched and not part of a failed check -> preserve existing status
      merged.push(prev);
      continue;
    }

    const stillDetected = params.newRoundIssues.find((n) => issueMatches(prev, n));
    if (stillDetected) {
      matchedNewIds.add(stillDetected.id);
      persistingCount++;
      merged.push({
        ...prev,
        severity: stillDetected.severity,
        description: stillDetected.description,
        recommendedCorrection: stillDetected.recommendedCorrection,
        status: 'persists',
        verificationNote: `Still detected during Round ${params.round} post-regeneration reinspection.`,
      });
    } else {
      fixedInThisRound++;
      merged.push({
        ...prev,
        status: 'fixed',
        fixedInRound: params.round,
        verificationNote: `Verified resolved in Round ${params.round} reinspection.`,
      });
    }
  }

  for (const fresh of params.newRoundIssues) {
    if (matchedNewIds.has(fresh.id)) continue;
    newlyIntroducedCount++;
    merged.push({
      ...fresh,
      status: 'detected',
      detectedInRound: params.round,
    });
  }

  return {
    mergedIssues: merged,
    fixedInThisRound,
    persistingCount,
    newlyIntroducedCount,
  };
}
