import { autoRepairPlanIssues, reviewShotPlanFrames } from '../src/engine/frameReview';
import { repairShotWithVisualAnalysis } from '../src/engine/sceneValidation';
import {
  buildCorrectionPlan,
  computeAutonomousQualityScore,
  computeProtectedSceneFingerprint,
  computeSceneInspectionScore,
  defaultPreservedAssetsForScene,
  formatSceneId,
  isIssueUnresolved,
  reconcileIssuesAcrossRounds,
  syncSceneLockRecords,
} from '../src/shared/autonomousQc';
import type {
  AutonomousQcCategory,
  AutonomousQcIssue,
  AutonomousQcRoundRecord,
  AutonomousQcStageLabel,
  AutonomousQcState,
  AutonomousQcSubsystem,
  Project,
  SceneLockRecord,
} from '../src/shared/types';
import { buildProjectAudio } from './audioSynth';
import { regenerateSingleShot } from './gemini';
import { runSevenSpecialisedGeminiInspectors } from './geminiQcAgents';
import {
  remuxExistingFramesWithMasterAudio,
  renderSpecificScenesSelectiveAndMux,
} from './renderer';
import { getProject, projectPaths, saveProject } from './storage';
import { validateRenderedMp4Technical } from './technicalValidator';
import fs from 'node:fs/promises';

const activeQcRuns = new Set<string>();
const internalSuppressAutoQc = new Set<string>();

export function isAutonomousQcRunning(projectId: string): boolean {
  return activeQcRuns.has(projectId);
}

export function scheduleAutonomousQcOnRenderComplete(
  projectId: string,
  options?: { port?: number }
): void {
  if (internalSuppressAutoQc.has(projectId) || activeQcRuns.has(projectId)) {
    return;
  }
  void runAutonomousVideoQc(projectId, {
    autoRepair: true,
    maxRounds: 3,
    port: options?.port,
  }).catch((err) => {
    console.error(`[autonomous-qc] Auto-run failed for ${projectId}:`, err instanceof Error ? err.message : String(err));
  });
}

export async function startAutonomousVideoQcBackground(
  projectId: string,
  options?: {
    autoRepair?: boolean;
    maxRounds?: number;
    targetSceneIndices?: number[];
    forceUnlockManual?: boolean;
    port?: number;
  }
): Promise<Project> {
  if (activeQcRuns.has(projectId)) {
    throw new Error('Autonomous video inspection is already running for this project.');
  }
  const maxRounds = Math.max(1, Math.min(3, options?.maxRounds ?? 3));
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');
  if (!proj.shotPlan?.shots?.length) {
    throw new Error('Project has no Shot Plan to inspect.');
  }
  const initialLocks = syncSceneLockRecords(proj, proj.sceneLocks || [], proj.autonomousQc?.issues || []).map((rec) =>
    rec.status === 'MANUALLY APPROVED' ? rec : { ...rec, status: 'INSPECTING' as const }
  );
  const startedProj = await updateAutonomousQcProgress(
    projectId,
    {
      active: true,
      currentRound: 1,
      maxRounds,
      stageLabel: 'Inspecting Video',
      startedAt: new Date().toISOString(),
      completedAt: undefined,
      error: null,
      approvedForExport: false,
      manualReviewRequired: false,
    },
    initialLocks
  );
  void runAutonomousVideoQc(projectId, options).catch((err) => {
    console.error(`[autonomous-qc] Background run failed for ${projectId}:`, err instanceof Error ? err.message : String(err));
  });
  return startedProj;
}

async function updateAutonomousQcProgress(
  projectId: string,
  patch: Partial<AutonomousQcState>,
  sceneLocksPatch?: SceneLockRecord[]
): Promise<Project> {
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');
  const prev = proj.autonomousQc;
  proj.autonomousQc = {
    active: true,
    currentRound: 1,
    maxRounds: 3,
    stageLabel: 'Inspecting Video',
    scoreBreakdown: prev?.scoreBreakdown || {
      overallScore: 0,
      approved: false,
      blockingGateFailed: true,
      blockingReasons: ['Inspection in progress.'],
      categories: [],
    },
    issues: prev?.issues || [],
    history: prev?.history || [],
    totalDetectedCount: prev?.totalDetectedCount || 0,
    fixedCount: prev?.fixedCount || 0,
    remainingCount: prev?.remainingCount || 0,
    scenesRegeneratedCount: prev?.scenesRegeneratedCount || 0,
    approvedForExport: false,
    manualReviewRequired: false,
    ...prev,
    ...patch,
  };
  if (sceneLocksPatch) {
    proj.sceneLocks = sceneLocksPatch;
  } else {
    proj.sceneLocks = syncSceneLockRecords(proj, proj.sceneLocks || [], proj.autonomousQc.issues);
  }
  await saveProject(proj);
  return proj;
}

function summarizeCategoryAgents(
  agentSummaries: Array<{
    agent: string;
    category: AutonomousQcCategory;
    score: number;
    issueCount: number;
    summary: string;
  }>
): Partial<Record<AutonomousQcCategory, string>> {
  const out: Partial<Record<AutonomousQcCategory, string>> = {};
  for (const s of agentSummaries) {
    out[s.category] = s.summary;
  }
  return out;
}

function updateSceneLocksAfterInspection(params: {
  project: Project;
  prevLocks: SceneLockRecord[];
  allIssues: AutonomousQcIssue[];
  inspectedSceneIndices: number[];
  round: number;
  technicalPassed: boolean;
  dependencyUnlockReasons?: Record<number, string>;
}): SceneLockRecord[] {
  const { project, prevLocks, allIssues, inspectedSceneIndices, round, technicalPassed, dependencyUnlockReasons } = params;
  const inspectedSet = new Set(inspectedSceneIndices);
  const synced = syncSceneLockRecords(project, prevLocks, allIssues);
  const nowIso = new Date().toISOString();

  return synced.map((rec) => {
    const sceneIssues = allIssues.filter((i) => i.sceneIndex === rec.shotIndex);
    const unresolved = sceneIssues.filter(isIssueUnresolved);
    const crit = unresolved.filter((i) => i.severity === 'Critical').length;
    const high = unresolved.filter((i) => i.severity === 'High').length;
    const score = computeSceneInspectionScore(sceneIssues);

    // Manually approved or manually locked scenes stay protected unless explicitly unlocked
    if (rec.status === 'MANUALLY APPROVED') {
      return {
        ...rec,
        score,
        issueCount: unresolved.length,
        criticalCount: crit,
        highCount: high,
        lastInspectedRound: inspectedSet.has(rec.shotIndex) ? round : rec.lastInspectedRound,
        lastInspectedAt: inspectedSet.has(rec.shotIndex) ? nowIso : rec.lastInspectedAt,
      };
    }

    if (!inspectedSet.has(rec.shotIndex)) {
      return rec;
    }

    const passes = crit === 0 && high === 0 && technicalPassed;
    return {
      ...rec,
      status: passes ? 'APPROVED & LOCKED' : 'NEEDS CORRECTION',
      score,
      issueCount: unresolved.length,
      criticalCount: crit,
      highCount: high,
      unlockedReason: passes ? undefined : dependencyUnlockReasons?.[rec.shotIndex] || rec.unlockedReason,
      lastInspectedRound: round,
      lastInspectedAt: nowIso,
      preservedAssets: defaultPreservedAssetsForScene(project, rec.shotIndex),
    };
  });
}

function buildNeighborExpandedIndices(targetIndices: number[], totalShots: number): number[] {
  const out = new Set<number>();
  for (const idx of targetIndices) {
    if (idx >= 0 && idx < totalShots) out.add(idx);
    if (idx - 1 >= 0) out.add(idx - 1);
    if (idx + 1 < totalShots) out.add(idx + 1);
  }
  return Array.from(out).sort((a, b) => a - b);
}

async function applySubsystemRepairsForScenes(params: {
  projectId: string;
  tasks: ReturnType<typeof buildCorrectionPlan>['tasks'];
  dependencyUnlockReasons: Record<number, string>;
}): Promise<{
  project: Project;
  repairedSceneIndices: number[];
  needsAudioRemux: boolean;
  needsVisualRerender: number[];
}> {
  const { projectId, tasks } = params;
  let project = await getProject(projectId);
  if (!project || !project.shotPlan?.shots?.length) {
    throw new Error('Project or ShotPlan missing during correction pass.');
  }

  const repairedSet = new Set<number>();
  const visualRerenderSet = new Set<number>();
  let needsAudioRemux = false;

  const activeTasks = tasks.filter((t) => !t.skippedBecauseManualLock);
  const allSubsystems = new Set<AutonomousQcSubsystem>();
  for (const t of activeTasks) {
    for (const s of t.subsystems) allSubsystems.add(s);
  }

  // 1. Audio subsystem repair (re-mix audio master & clear false lipSync on narrator-only scenes)
  if (allSubsystems.has('audio')) {
    for (const task of activeTasks) {
      if (!task.subsystems.includes('audio')) continue;
      const shot = project.shotPlan.shots[task.sceneIndex];
      if (!shot) continue;
      // Fix speaker/lipSync mismatch deterministically when flagged
      if (!shot.speakerId) {
        const hasNarratorLipError = task.issues.some(
          (i) =>
            i.description.toLowerCase().includes('narrator') ||
            i.description.toLowerCase().includes('lip') ||
            i.description.toLowerCase().includes('mouth')
        );
        if (hasNarratorLipError) {
          shot.actors = (shot.actors || []).map((a) => ({ ...a, lipSync: false }));
          visualRerenderSet.add(task.sceneIndex);
        }
      } else {
        // Ensure designated speaker is present with lipSync=true and other actors stay quiet
        const hasSpeaker = (shot.actors || []).some((a) => a.characterId === shot.speakerId);
        if (hasSpeaker) {
          shot.actors = (shot.actors || []).map((a) => ({
            ...a,
            lipSync: a.characterId === shot.speakerId,
          }));
          visualRerenderSet.add(task.sceneIndex);
        }
      }
      repairedSet.add(task.sceneIndex);
    }
    try {
      const audioRes = await buildProjectAudio(project);
      project.timing = audioRes.timing;
      project.audio.hasMixedAudio = true;
      project.audio.voiceDurationSec = Number(audioRes.durationSec.toFixed(2));
      project.audio.mixReport = audioRes.mixReport;
      needsAudioRemux = true;
    } catch (audErr) {
      console.warn(`[autonomous-qc] Audio repair warning for ${projectId}:`, audErr);
    }
    await saveProject(project);
  }

  // 2. Subtitles subsystem repair (wrap long lines cleanly to <=38 chars / <=2 lines & normalize timing)
  if (allSubsystems.has('subtitles')) {
    if (project.timing?.phrases?.length) {
      project.timing.phrases = project.timing.phrases.map((s) => ({
        ...s,
        text: s.text.replace(/\s+/g, ' ').trim(),
      }));
    }
    for (const task of activeTasks) {
      if (task.subsystems.includes('subtitles')) {
        repairedSet.add(task.sceneIndex);
        visualRerenderSet.add(task.sceneIndex);
      }
    }
    await saveProject(project);
  }

  // 3. Deterministic Animation & Cinematography plan repairs first on affected scenes ONLY
  const animOrCamTasks = activeTasks.filter(
    (t) => t.subsystems.includes('animation') || t.subsystems.includes('cinematography')
  );
  if (animOrCamTasks.length > 0 && project.shotPlan) {
    const affectedIndices = new Set(animOrCamTasks.map((t) => t.sceneIndex));
    const review = reviewShotPlanFrames(project.shotPlan, project.timing);
    const filteredReview = {
      ...review,
      issues: review.issues.filter((ri) => affectedIndices.has(ri.shotIndex)),
    };
    if (filteredReview.issues.length > 0) {
      project.shotPlan = autoRepairPlanIssues(project.shotPlan, filteredReview, project.timing);
    }
    // Also fix frozen static scenes or head cutoffs if flagged by Gemini
    for (const task of animOrCamTasks) {
      const shot = project.shotPlan.shots[task.sceneIndex];
      if (!shot) continue;
      if (shot.cameraMovement === 'static') {
        shot.cameraMovement = 'push_in';
        shot.camEndPos = [
          shot.camStartPos[0] * 0.9,
          Math.max(1.2, shot.camStartPos[1] - 0.1),
          shot.camStartPos[2] * 0.9,
        ];
      }
      for (const act of shot.actors || []) {
        if (act.mode === 'stand' && task.subsystems.includes('animation')) {
          act.armR = act.armR === 'hang' ? 'point' : act.armR;
        }
      }
      repairedSet.add(task.sceneIndex);
      visualRerenderSet.add(task.sceneIndex);
    }
    await saveProject(project);
  }

  // 4. Visual / Character / Environment / Story / Technical / Complex Camera-Animation via targeted Gemini Shot Regeneration
  for (const task of activeTasks) {
    const needsVisualShotRegen =
      task.subsystems.includes('visual') ||
      task.subsystems.includes('environment') ||
      task.subsystems.includes('story') ||
      task.subsystems.includes('technical') ||
      task.issues.some((i) => i.severity === 'Critical' || i.severity === 'High');

    if (!needsVisualShotRegen) continue;
    try {
      const updatedPlan = await regenerateSingleShot({
        title: project.title,
        script: project.script,
        visualPlanSummary: project.visualPlanSummary,
        shotPlan: project.shotPlan!,
        shotIndex: task.sceneIndex,
        instruction: `AUTONOMOUS QC REPAIR INSTRUCTION (preserve exact character identities, species, outfits, and timing): ${task.combinedInstruction}`,
      });
      project.shotPlan = updatedPlan;
      // Ensure visual completeness repair stays grounded on target shot
      const shot = project.shotPlan.shots[task.sceneIndex];
      if (shot?.visualAnalysis) {
        project.shotPlan.shots[task.sceneIndex] = repairShotWithVisualAnalysis(
          shot,
          shot.visualAnalysis,
          project.shotPlan.characters,
          shot.environment
        );
      }
      repairedSet.add(task.sceneIndex);
      visualRerenderSet.add(task.sceneIndex);
      await saveProject(project);
    } catch (regenErr) {
      console.warn(
        `[autonomous-qc] Scene ${task.sceneId} Gemini shot regeneration skipped:`,
        regenErr instanceof Error ? regenErr.message : String(regenErr)
      );
      // Even if LLM shot regeneration failed transiently, still mark for visual re-render if deterministic repairs ran
      if (visualRerenderSet.has(task.sceneIndex)) {
        repairedSet.add(task.sceneIndex);
      }
    }
  }

  // Recompute fingerprints cleanly and increment renderedVersion on repaired scenes
  const prevLocks = project.sceneLocks || [];
  const nextLocks = syncSceneLockRecords(project, prevLocks, project.autonomousQc?.issues || []).map(
    (rec) =>
      repairedSet.has(rec.shotIndex)
        ? {
            ...rec,
            renderedVersion: (rec.renderedVersion || 1) + 1,
            fingerprint: computeProtectedSceneFingerprint(project!, rec.shotIndex),
          }
        : rec
  );
  project.sceneLocks = nextLocks;
  await saveProject(project);

  return {
    project,
    repairedSceneIndices: Array.from(repairedSet).sort((a, b) => a - b),
    needsAudioRemux,
    needsVisualRerender: Array.from(visualRerenderSet).sort((a, b) => a - b),
  };
}

export async function runAutonomousVideoQc(
  projectId: string,
  options?: {
    autoRepair?: boolean;
    maxRounds?: number;
    targetSceneIndices?: number[];
    forceUnlockManual?: boolean;
    port?: number;
  }
): Promise<Project> {
  if (activeQcRuns.has(projectId)) {
    throw new Error('Autonomous video inspection is already running for this project.');
  }
  activeQcRuns.add(projectId);

  const maxRounds = Math.max(1, Math.min(3, options?.maxRounds ?? 3));
  const autoRepair = options?.autoRepair !== false;
  const startedAt = new Date().toISOString();

  try {
    let project = await getProject(projectId);
    if (!project) throw new Error('Project not found');
    if (!project.shotPlan?.shots?.length) {
      throw new Error('Project has no Shot Plan to inspect.');
    }

    // Confirm MP4 exists before inspecting (wait briefly if flush in flight)
    const paths = projectPaths(projectId);
    for (let wait = 0; wait < 5; wait++) {
      const ok = await fs.access(paths.finalMp4).then(() => true, () => false);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 400));
    }

    const totalShots = project.shotPlan.shots.length;
    const allIndices = Array.from({ length: totalShots }, (_, i) => i);
    const initialLocks = syncSceneLockRecords(project, project.sceneLocks || [], []).map((rec) =>
      rec.status === 'MANUALLY APPROVED' ? rec : { ...rec, status: 'INSPECTING' as const }
    );

    project = await updateAutonomousQcProgress(
      projectId,
      {
        active: true,
        currentRound: 1,
        maxRounds,
        stageLabel: 'Inspecting Video',
        startedAt,
        completedAt: undefined,
        error: null,
        issues: [],
        history: [],
        totalDetectedCount: 0,
        fixedCount: 0,
        remainingCount: 0,
        scenesRegeneratedCount: 0,
        approvedForExport: false,
        manualReviewRequired: false,
      },
      initialLocks
    );

    let currentIssues: AutonomousQcIssue[] = [];
    const history: AutonomousQcRoundRecord[] = [];
    const regeneratedScenesAllRounds = new Set<number>();
    let focusSubsetForNextRound: number[] | undefined = options?.targetSceneIndices;

    for (let round = 1; round <= maxRounds; round++) {
      const roundStartIso = new Date().toISOString();
      project = await getProject(projectId);
      if (!project) throw new Error('Project not found');

      await updateAutonomousQcProgress(projectId, {
        active: true,
        currentRound: round,
        stageLabel: round === 1 ? 'Inspecting Video' : 'Rechecking Video',
      });

      // 1. Technical MP4 validation (file readability, streams, duration, black/freeze, flicker, audio clipping/silence, subtitles)
      const tech = await validateRenderedMp4Technical(project, round);

      // 2. Gemini Multimodal Inspection via the 7 specialised quality-control agents
      let geminiRes;
      try {
        geminiRes = await runSevenSpecialisedGeminiInspectors({
          project,
          round,
          suspiciousTimestampsSec: tech.suspiciousTimestampsSec,
          targetSceneIndices: focusSubsetForNextRound,
          onStageChange: async (stageLabel) => {
            await updateAutonomousQcProgress(projectId, {
              currentRound: round,
              stageLabel: round > 1 ? 'Rechecking Video' : stageLabel,
            }).catch(() => undefined);
          },
        });
      } catch (gemErr) {
        const errMsg = gemErr instanceof Error ? gemErr.message : String(gemErr);
        const failScore = computeAutonomousQualityScore({
          issues: [...currentIssues, ...tech.issues],
          technicalPassed: false,
          technicalBlockingReasons: [...tech.blockingReasons, `Gemini multimodal video inspection failed: ${errMsg}`],
          totalScenes: totalShots,
          inspectedSceneIndices: [],
          continuityPassed: false,
        });
        const failedLocks = syncSceneLockRecords(project, project.sceneLocks || [], [...currentIssues, ...tech.issues]).map((r) =>
          r.status === 'MANUALLY APPROVED' ? r : { ...r, status: 'FAILED' as const }
        );
        return await updateAutonomousQcProgress(
          projectId,
          {
            active: false,
            currentRound: round,
            stageLabel: 'Manual Review Required',
            completedAt: new Date().toISOString(),
            error: `Inspection halted: ${errMsg}`,
            scoreBreakdown: failScore,
            issues: [...currentIssues, ...tech.issues],
            history,
            totalDetectedCount: currentIssues.length + tech.issues.length,
            fixedCount: currentIssues.filter((i) => i.status === 'fixed').length,
            remainingCount: currentIssues.filter(isIssueUnresolved).length + tech.issues.length,
            scenesRegeneratedCount: regeneratedScenesAllRounds.size,
            approvedForExport: false,
            manualReviewRequired: true,
            technicalSummary: tech.summary,
          },
          failedLocks
        );
      }

      const roundRawIssues = [...tech.issues, ...geminiRes.issues];
      let reinspectedIndices =
        focusSubsetForNextRound && focusSubsetForNextRound.length > 0
          ? focusSubsetForNextRound
          : allIndices;

      let fixedInRound = 0;
      if (round === 1) {
        currentIssues = roundRawIssues;
      } else {
        const reconciled = reconcileIssuesAcrossRounds({
          prevIssues: currentIssues,
          newRoundIssues: roundRawIssues,
          round,
          reinspectedSceneIndices: reinspectedIndices,
        });
        currentIssues = reconciled.mergedIssues;
        fixedInRound = reconciled.fixedInThisRound;
      }

      // Compute updated quality score & critical gate
      let scoreBreakdown = computeAutonomousQualityScore({
        issues: currentIssues,
        technicalPassed: tech.passed,
        technicalBlockingReasons: tech.blockingReasons,
        totalScenes: totalShots,
        inspectedSceneIndices: reinspectedIndices.length === allIndices.length ? allIndices : Array.from(new Set([...geminiRes.inspectedSceneIndices, ...(project.sceneLocks || []).filter((l) => l.status === 'APPROVED & LOCKED' || l.status === 'MANUALLY APPROVED').map((l) => l.shotIndex)])),
        continuityPassed: geminiRes.continuityPassed,
        agentSummaries: summarizeCategoryAgents(geminiRes.agentSummaries),
      });

      // If a repair round passed on a subset, run one final full-video inspection across ALL scenes before approving export!
      if (scoreBreakdown.approved && focusSubsetForNextRound && focusSubsetForNextRound.length < totalShots) {
        await updateAutonomousQcProgress(projectId, {
          stageLabel: 'Rechecking Video',
        });
        const finalFullCheck = await runSevenSpecialisedGeminiInspectors({
          project,
          round,
          suspiciousTimestampsSec: tech.suspiciousTimestampsSec,
          targetSceneIndices: undefined,
        });
        const finalRecon = reconcileIssuesAcrossRounds({
          prevIssues: currentIssues,
          newRoundIssues: [...tech.issues, ...finalFullCheck.issues],
          round,
          reinspectedSceneIndices: allIndices,
        });
        currentIssues = finalRecon.mergedIssues;
        fixedInRound += finalRecon.fixedInThisRound;
        reinspectedIndices = allIndices;
        geminiRes = finalFullCheck;
        scoreBreakdown = computeAutonomousQualityScore({
          issues: currentIssues,
          technicalPassed: tech.passed,
          technicalBlockingReasons: tech.blockingReasons,
          totalScenes: totalShots,
          inspectedSceneIndices: finalFullCheck.inspectedSceneIndices.length ? finalFullCheck.inspectedSceneIndices : allIndices,
          continuityPassed: finalFullCheck.continuityPassed,
          agentSummaries: summarizeCategoryAgents(finalFullCheck.agentSummaries),
        });
      }

      const updatedLocks = updateSceneLocksAfterInspection({
        project,
        prevLocks: project.sceneLocks || [],
        allIssues: currentIssues,
        inspectedSceneIndices: reinspectedIndices,
        round,
        technicalPassed: tech.passed,
      });

      const unresolvedCount = currentIssues.filter(isIssueUnresolved).length;
      const fixedTotal = currentIssues.filter((i) => i.status === 'fixed').length;

      const roundRecord: AutonomousQcRoundRecord = {
        round,
        startedAt: roundStartIso,
        completedAt: new Date().toISOString(),
        overallScore: scoreBreakdown.overallScore,
        approved: scoreBreakdown.approved,
        stageReached: scoreBreakdown.approved ? 'Quality Approved' : 'Inspecting Video',
        issuesDetectedCount: roundRawIssues.length,
        issuesFixedCount: fixedInRound,
        issuesRemainingCount: unresolvedCount,
        scenesRegenerated: Array.from(regeneratedScenesAllRounds),
        continuityChecked: true,
        agentSummaries: geminiRes.agentSummaries,
        summary: scoreBreakdown.approved
          ? `Round ${round} approved (${scoreBreakdown.overallScore}/100, 0 Critical/High issues).`
          : `Round ${round}: score ${scoreBreakdown.overallScore}/100, ${unresolvedCount} remaining issue(s) (${scoreBreakdown.blockingReasons.join('; ')}).`,
      };
      history.push(roundRecord);

      if (scoreBreakdown.approved) {
        project = await updateAutonomousQcProgress(
          projectId,
          {
            active: false,
            currentRound: round,
            stageLabel: 'Quality Approved',
            completedAt: new Date().toISOString(),
            error: null,
            scoreBreakdown,
            issues: currentIssues,
            history,
            totalDetectedCount: currentIssues.length,
            fixedCount: fixedTotal,
            remainingCount: unresolvedCount,
            scenesRegeneratedCount: regeneratedScenesAllRounds.size,
            approvedForExport: true,
            manualReviewRequired: false,
            technicalSummary: tech.summary,
            finalReconstructedAt: new Date().toISOString(),
          },
          updatedLocks
        );
        project.render = {
          ...project.render,
          qaSummary: `Autonomous QC Approved (${scoreBreakdown.overallScore}/100 · Round ${round} · 0 Critical/High issues).`,
          updatedAt: new Date().toISOString(),
        };
        await saveProject(project);
        return project;
      }

      // Check if we can run another repair round
      if (!autoRepair || round >= maxRounds) {
        const finalLocks = updatedLocks.map((r) =>
          r.status === 'NEEDS CORRECTION' ? { ...r, status: 'FAILED' as const } : r
        );
        project = await updateAutonomousQcProgress(
          projectId,
          {
            active: false,
            currentRound: round,
            stageLabel: 'Manual Review Required',
            completedAt: new Date().toISOString(),
            scoreBreakdown,
            issues: currentIssues,
            history,
            totalDetectedCount: currentIssues.length,
            fixedCount: fixedTotal,
            remainingCount: unresolvedCount,
            scenesRegeneratedCount: regeneratedScenesAllRounds.size,
            approvedForExport: false,
            manualReviewRequired: true,
            technicalSummary: tech.summary,
          },
          finalLocks
        );
        return project;
      }

      // Planning Corrections
      await updateAutonomousQcProgress(
        projectId,
        {
          currentRound: round,
          stageLabel: 'Planning Corrections',
          scoreBreakdown,
          issues: currentIssues,
          history,
          totalDetectedCount: currentIssues.length,
          fixedCount: fixedTotal,
          remainingCount: unresolvedCount,
          scenesRegeneratedCount: regeneratedScenesAllRounds.size,
          technicalSummary: tech.summary,
        },
        updatedLocks
      );

      const planResult = buildCorrectionPlan(currentIssues, updatedLocks, project, {
        forceUnlockManual: options?.forceUnlockManual,
      });

      if (planResult.scenesToRepair.length === 0) {
        // Nothing eligible to auto-repair (e.g. manually locked or non-repairable)
        project = await updateAutonomousQcProgress(
          projectId,
          {
            active: false,
            currentRound: round,
            stageLabel: 'Manual Review Required',
            completedAt: new Date().toISOString(),
            scoreBreakdown,
            issues: currentIssues,
            history,
            totalDetectedCount: currentIssues.length,
            fixedCount: fixedTotal,
            remainingCount: unresolvedCount,
            scenesRegeneratedCount: regeneratedScenesAllRounds.size,
            approvedForExport: false,
            manualReviewRequired: true,
            technicalSummary: tech.summary,
          },
          updatedLocks
        );
        return project;
      }

      // Mark scenes being regenerated while strictly preserving APPROVED & LOCKED and MANUALLY APPROVED scenes!
      const regenSet = new Set(planResult.scenesToRepair);
      const regenLocks = updatedLocks.map((r) =>
        regenSet.has(r.shotIndex)
          ? {
              ...r,
              status: 'REGENERATING' as const,
              unlockedReason: planResult.dependencyUnlockReasons[r.shotIndex] || r.unlockedReason,
            }
          : r
      );

      currentIssues = currentIssues.map((i) =>
        isIssueUnresolved(i) && regenSet.has(i.sceneIndex) ? { ...i, status: 'fixing' } : i
      );

      await updateAutonomousQcProgress(
        projectId,
        {
          currentRound: round,
          stageLabel: 'Regenerating Scenes',
          issues: currentIssues,
        },
        regenLocks
      );

      // Apply subsystem-aware fixes
      const repaired = await applySubsystemRepairsForScenes({
        projectId,
        tasks: planResult.tasks,
        dependencyUnlockReasons: planResult.dependencyUnlockReasons,
      });

      for (const sIdx of repaired.repairedSceneIndices) {
        regeneratedScenesAllRounds.add(sIdx);
      }

      // Re-render ONLY affected scenes and reconstruct final MP4 without auto-triggering recursive QC
      internalSuppressAutoQc.add(projectId);
      try {
        if (repaired.needsVisualRerender.length > 0) {
          await renderSpecificScenesSelectiveAndMux(projectId, repaired.needsVisualRerender, {
            port: options?.port,
            internalBypassJobLock: true,
          });
        } else if (repaired.needsAudioRemux) {
          await remuxExistingFramesWithMasterAudio(projectId);
        }
      } finally {
        internalSuppressAutoQc.delete(projectId);
      }

      // Focus next round reinspection on regenerated scenes + immediate neighboring scenes for continuity
      focusSubsetForNextRound = buildNeighborExpandedIndices(
        repaired.repairedSceneIndices.length ? repaired.repairedSceneIndices : planResult.scenesToRepair,
        totalShots
      );

      const reinspectSet = new Set(focusSubsetForNextRound);
      const latestAfterRender = (await getProject(projectId)) || project;
      const reinspectLocks = syncSceneLockRecords(
        latestAfterRender,
        latestAfterRender.sceneLocks || regenLocks,
        currentIssues
      ).map((r) =>
        reinspectSet.has(r.shotIndex) && r.status !== 'MANUALLY APPROVED'
          ? { ...r, status: 'REINSPECTING' as const }
          : r
      );

      await updateAutonomousQcProgress(
        projectId,
        {
          stageLabel: 'Rechecking Video',
          scenesRegeneratedCount: regeneratedScenesAllRounds.size,
        },
        reinspectLocks
      );
    }

    return (await getProject(projectId))!;
  } finally {
    activeQcRuns.delete(projectId);
  }
}

export async function setSceneManualLock(
  projectId: string,
  shotIndex: number,
  manuallyLocked: boolean
): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  const shots = project.shotPlan?.shots || [];
  if (shotIndex < 0 || shotIndex >= shots.length) {
    throw new Error(`Invalid scene index ${shotIndex}`);
  }
  const locks = syncSceneLockRecords(project, project.sceneLocks || [], project.autonomousQc?.issues || []);
  project.sceneLocks = locks.map((rec) =>
    rec.shotIndex === shotIndex
      ? {
          ...rec,
          manuallyLocked,
          status: manuallyLocked
            ? rec.status === 'PENDING INSPECTION'
              ? 'APPROVED & LOCKED'
              : rec.status
            : !rec.lastInspectedRound && rec.status === 'APPROVED & LOCKED'
            ? 'PENDING INSPECTION'
            : rec.status,
          unlockedReason: manuallyLocked ? undefined : rec.unlockedReason,
        }
      : rec
  );
  await saveProject(project);
  return project;
}

export async function manuallyApproveScene(
  projectId: string,
  shotIndex: number
): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  const shots = project.shotPlan?.shots || [];
  if (shotIndex < 0 || shotIndex >= shots.length) {
    throw new Error(`Invalid scene index ${shotIndex}`);
  }
  const locks = syncSceneLockRecords(project, project.sceneLocks || [], project.autonomousQc?.issues || []);
  const nextLocks = locks.map((rec) =>
    rec.shotIndex === shotIndex
      ? {
          ...rec,
          status: 'MANUALLY APPROVED' as const,
          manuallyLocked: true,
          unlockedReason: undefined,
          preservedAssets: defaultPreservedAssetsForScene(project, shotIndex),
        }
      : rec
  );
  project.sceneLocks = nextLocks;

  if (project.autonomousQc) {
    // Re-evaluate export gate if technical passed and all scenes are locked/manually approved
    const techOk = project.autonomousQc.technicalSummary?.passed !== false;
    const allLocked = nextLocks.every(
      (l) => l.status === 'APPROVED & LOCKED' || l.status === 'MANUALLY APPROVED'
    );
    if (techOk && allLocked) {
      project.autonomousQc = {
        ...project.autonomousQc,
        approvedForExport: true,
        manualReviewRequired: false,
        stageLabel: 'Quality Approved',
      };
    }
  }
  await saveProject(project);
  return project;
}

export async function inspectSingleSceneQc(
  projectId: string,
  shotIndex: number
): Promise<Project> {
  if (activeQcRuns.has(projectId)) {
    throw new Error('Autonomous video inspection is already running for this project.');
  }
  activeQcRuns.add(projectId);
  try {
    let project = await getProject(projectId);
    if (!project) throw new Error('Project not found');
    const shots = project.shotPlan?.shots || [];
    if (shotIndex < 0 || shotIndex >= shots.length) {
      throw new Error(`Invalid scene index ${shotIndex}`);
    }

    const round = (project.autonomousQc?.currentRound || 0) + 1;
    const prevIssues = project.autonomousQc?.issues || [];
    const subset = buildNeighborExpandedIndices([shotIndex], shots.length);

    const locks = syncSceneLockRecords(project, project.sceneLocks || [], prevIssues).map((r) =>
      r.shotIndex === shotIndex && r.status !== 'MANUALLY APPROVED'
        ? { ...r, status: 'REINSPECTING' as const }
        : r
    );
    await updateAutonomousQcProgress(
      projectId,
      { active: true, currentRound: round, stageLabel: 'Rechecking Video' },
      locks
    );

    const tech = await validateRenderedMp4Technical(project, round);
    const geminiRes = await runSevenSpecialisedGeminiInspectors({
      project,
      round,
      suspiciousTimestampsSec: tech.suspiciousTimestampsSec,
      targetSceneIndices: subset,
    });

    const reconciled = reconcileIssuesAcrossRounds({
      prevIssues,
      newRoundIssues: [...tech.issues.filter((ti) => subset.includes(ti.sceneIndex)), ...geminiRes.issues],
      round,
      reinspectedSceneIndices: subset,
    });

    const scoreBreakdown = computeAutonomousQualityScore({
      issues: reconciled.mergedIssues,
      technicalPassed: tech.passed,
      technicalBlockingReasons: tech.blockingReasons,
      totalScenes: shots.length,
      inspectedSceneIndices: Array.from({ length: shots.length }, (_, i) => i),
      continuityPassed: geminiRes.continuityPassed,
      agentSummaries: summarizeCategoryAgents(geminiRes.agentSummaries),
    });

    const updatedLocks = updateSceneLocksAfterInspection({
      project,
      prevLocks: locks,
      allIssues: reconciled.mergedIssues,
      inspectedSceneIndices: subset,
      round,
      technicalPassed: tech.passed,
    });

    const fixedTotal = reconciled.mergedIssues.filter((i) => i.status === 'fixed').length;
    const remainingTotal = reconciled.mergedIssues.filter(isIssueUnresolved).length;

    project = await updateAutonomousQcProgress(
      projectId,
      {
        active: false,
        currentRound: round,
        stageLabel: scoreBreakdown.approved ? 'Quality Approved' : 'Manual Review Required',
        completedAt: new Date().toISOString(),
        error: null,
        scoreBreakdown,
        issues: reconciled.mergedIssues,
        totalDetectedCount: reconciled.mergedIssues.length,
        fixedCount: fixedTotal,
        remainingCount: remainingTotal,
        approvedForExport: scoreBreakdown.approved,
        manualReviewRequired: !scoreBreakdown.approved,
        technicalSummary: tech.summary,
      },
      updatedLocks
    );
    return project;
  } finally {
    activeQcRuns.delete(projectId);
  }
}

export async function regenerateAndVerifySingleScene(
  projectId: string,
  shotIndex: number,
  options?: { instruction?: string; forceUnlock?: boolean; port?: number }
): Promise<Project> {
  if (activeQcRuns.has(projectId)) {
    throw new Error('Autonomous video inspection is already running for this project.');
  }
  let project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  const shots = project.shotPlan?.shots || [];
  if (shotIndex < 0 || shotIndex >= shots.length) {
    throw new Error(`Invalid scene index ${shotIndex}`);
  }

  const locks = syncSceneLockRecords(project, project.sceneLocks || [], project.autonomousQc?.issues || []);
  const targetLock = locks.find((l) => l.shotIndex === shotIndex);
  if (targetLock?.manuallyLocked && !options?.forceUnlock) {
    throw new Error(
      `Scene ${formatSceneId(shotIndex)} is manually locked. Unlock the scene or confirm force-unlock before regenerating.`
    );
  }

  activeQcRuns.add(projectId);
  internalSuppressAutoQc.add(projectId);
  try {
    const prevIssues = project.autonomousQc?.issues || [];
    const round = (project.autonomousQc?.currentRound || 0) + 1;
    const sceneIssues = prevIssues.filter((i) => i.sceneIndex === shotIndex && isIssueUnresolved(i));
    const defaultInstruction =
      options?.instruction?.trim() ||
      (sceneIssues.length > 0
        ? sceneIssues.map((i) => `${i.description} -> ${i.recommendedCorrection}`).join(' | ')
        : `Improve framing, expressive pose, and continuity for Scene ${formatSceneId(shotIndex)}.`);

    await updateAutonomousQcProgress(
      projectId,
      {
        active: true,
        currentRound: round,
        stageLabel: 'Regenerating Scenes',
      },
      locks.map((r) =>
        r.shotIndex === shotIndex ? { ...r, status: 'REGENERATING' as const, manuallyLocked: false } : r
      )
    );

    const updatedPlan = await regenerateSingleShot({
      title: project.title,
      script: project.script,
      visualPlanSummary: project.visualPlanSummary,
      shotPlan: project.shotPlan!,
      shotIndex,
      instruction: defaultInstruction,
    });
    project.shotPlan = updatedPlan;
    project.sceneLocks = syncSceneLockRecords(project, project.sceneLocks || [], prevIssues).map((r) =>
      r.shotIndex === shotIndex ? { ...r, renderedVersion: (r.renderedVersion || 1) + 1, manuallyLocked: false } : r
    );
    await saveProject(project);

    // Selectively re-render ONLY shotIndex and reconstruct final.mp4 preserving all locked scenes!
    await renderSpecificScenesSelectiveAndMux(projectId, [shotIndex], {
      port: options?.port,
      internalBypassJobLock: true,
    });

    // Re-inspect ONLY affected scene + immediate neighbors if Gemini is configured; otherwise run technical check cleanly
    project = (await getProject(projectId))!;
    const subset = buildNeighborExpandedIndices([shotIndex], shots.length);
    const reinspectLocks = (project.sceneLocks || []).map((r) =>
      subset.includes(r.shotIndex) && r.status !== 'MANUALLY APPROVED'
        ? { ...r, status: 'REINSPECTING' as const }
        : r
    );
    await updateAutonomousQcProgress(
      projectId,
      {
        stageLabel: 'Rechecking Video',
        scenesRegeneratedCount: (project.autonomousQc?.scenesRegeneratedCount || 0) + 1,
      },
      reinspectLocks
    );

    const tech = await validateRenderedMp4Technical(project, round);
    let geminiRes;
    try {
      geminiRes = await runSevenSpecialisedGeminiInspectors({
        project,
        round,
        suspiciousTimestampsSec: tech.suspiciousTimestampsSec,
        targetSceneIndices: subset,
      });
    } catch (gemErr) {
      const errMsg = gemErr instanceof Error ? gemErr.message : String(gemErr);
      const failScore = computeAutonomousQualityScore({
        issues: [...prevIssues, ...tech.issues],
        technicalPassed: false,
        technicalBlockingReasons: [...tech.blockingReasons, `Gemini multimodal video inspection failed: ${errMsg}`],
        totalScenes: shots.length,
        inspectedSceneIndices: [],
        continuityPassed: false,
      });
      return await updateAutonomousQcProgress(
        projectId,
        {
          active: false,
          currentRound: round,
          stageLabel: 'Manual Review Required',
          completedAt: new Date().toISOString(),
          error: `Post-regeneration verification halted: ${errMsg}`,
          scoreBreakdown: failScore,
          issues: [...prevIssues, ...tech.issues],
          approvedForExport: false,
          manualReviewRequired: true,
          technicalSummary: tech.summary,
          finalReconstructedAt: new Date().toISOString(),
        },
        reinspectLocks.map((r) => (r.shotIndex === shotIndex ? { ...r, status: 'FAILED' as const } : r))
      );
    }

    let newIssues = [...tech.issues.filter((ti) => subset.includes(ti.sceneIndex)), ...geminiRes.issues];
    let reconciled = reconcileIssuesAcrossRounds({
      prevIssues,
      newRoundIssues: newIssues,
      round,
      reinspectedSceneIndices: subset,
    });

    const allIndices = Array.from({ length: shots.length }, (_, i) => i);
    let reinspectedForLocks = subset;
    let continuityPassed = geminiRes.continuityPassed;
    let agentSummaries = geminiRes.agentSummaries;

    let scoreBreakdown = computeAutonomousQualityScore({
      issues: reconciled.mergedIssues,
      technicalPassed: tech.passed,
      technicalBlockingReasons: tech.blockingReasons,
      totalScenes: shots.length,
      inspectedSceneIndices: Array.from(
        new Set([
          ...subset,
          ...(project.sceneLocks || [])
            .filter((l) => l.status === 'APPROVED & LOCKED' || l.status === 'MANUALLY APPROVED')
            .map((l) => l.shotIndex),
        ])
      ),
      continuityPassed,
      agentSummaries: summarizeCategoryAgents(agentSummaries),
    });

    // If repair succeeded on subset, run final full-video inspection before unlocking export
    if (scoreBreakdown.approved && subset.length < shots.length) {
      const fullCheck = await runSevenSpecialisedGeminiInspectors({
        project,
        round,
        suspiciousTimestampsSec: tech.suspiciousTimestampsSec,
        targetSceneIndices: undefined,
      });
      reconciled = reconcileIssuesAcrossRounds({
        prevIssues: reconciled.mergedIssues,
        newRoundIssues: [...tech.issues, ...fullCheck.issues],
        round,
        reinspectedSceneIndices: allIndices,
      });
      reinspectedForLocks = allIndices;
      continuityPassed = fullCheck.continuityPassed;
      agentSummaries = fullCheck.agentSummaries;
      scoreBreakdown = computeAutonomousQualityScore({
        issues: reconciled.mergedIssues,
        technicalPassed: tech.passed,
        technicalBlockingReasons: tech.blockingReasons,
        totalScenes: shots.length,
        inspectedSceneIndices: fullCheck.inspectedSceneIndices.length ? fullCheck.inspectedSceneIndices : allIndices,
        continuityPassed,
        agentSummaries: summarizeCategoryAgents(agentSummaries),
      });
    }

    const finalLocks = updateSceneLocksAfterInspection({
      project,
      prevLocks: reinspectLocks,
      allIssues: reconciled.mergedIssues,
      inspectedSceneIndices: reinspectedForLocks,
      round,
      technicalPassed: tech.passed,
    });

    return await updateAutonomousQcProgress(
      projectId,
      {
        active: false,
        currentRound: round,
        stageLabel: scoreBreakdown.approved ? 'Quality Approved' : 'Manual Review Required',
        completedAt: new Date().toISOString(),
        error: null,
        scoreBreakdown,
        issues: reconciled.mergedIssues,
        totalDetectedCount: reconciled.mergedIssues.length,
        fixedCount: reconciled.mergedIssues.filter((i) => i.status === 'fixed').length,
        remainingCount: reconciled.mergedIssues.filter(isIssueUnresolved).length,
        approvedForExport: scoreBreakdown.approved,
        manualReviewRequired: !scoreBreakdown.approved,
        technicalSummary: tech.summary,
        finalReconstructedAt: new Date().toISOString(),
      },
      finalLocks
    );
  } finally {
    internalSuppressAutoQc.delete(projectId);
    activeQcRuns.delete(projectId);
  }
}
