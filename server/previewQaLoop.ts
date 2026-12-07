import { applyQaFixActions, assertPlanTimingAndNarrationPreserved } from '../src/engine/previewQaFixer';
import {
  computeShotSamplePoints,
  PREVIEW_SAMPLE_LABELS,
  runLayerADeterministicChecks,
  scoreLayerAIssues,
} from '../src/engine/previewQaLayerA';
import type {
  LayerADeterministicReport,
  LayerBReviewResult,
  PreviewQaContactSheetMeta,
  PreviewQaIssue,
  PreviewQaState,
  PreviewQaStopReason,
  PreviewSampleResult,
  QaFixAction,
  QaFixedIssueRecord,
  QaHumanNoteRecord,
  QaIterationRecord,
  ShotStartEndPixelDiff,
} from '../src/shared/previewQaTypes';
import { audioQaIssuesToPreviewIssues } from '../src/shared/audioQa';
import type { Project, ShotPlan } from '../src/shared/types';
import { sampleProjectPreview } from './previewQa';
import {
  createGeminiPreviewVisionClient,
  createMockPreviewVisionClient,
  type PreviewVisionClient,
} from './previewQaVision';
import {
  DEFAULT_QA_FIXTURES_DIR,
  DEFAULT_QA_LESSONS_PATH,
  recordHumanQaLesson,
  saveQaFixture,
} from './qaLessons';
import {
  createProjectVersion,
  getProject,
  restoreProjectVersion,
  saveProject,
} from './storage';

export interface PreviewQaVersionAdapter {
  snapshot(label: string, note?: string, planSnapshot?: ShotPlan): Promise<string>;
  restore(versionId: string): Promise<ShotPlan>;
  setCurrentPlan?(plan: ShotPlan): void;
}

export interface MemoryVersionAdapter extends PreviewQaVersionAdapter {
  setCurrentPlan(plan: ShotPlan): void;
  getStoredPlan(versionId: string): ShotPlan | undefined;
  listVersionIds(): string[];
}

export type PreviewSampleFn = (
  project: Project,
  shotPlan: ShotPlan,
  iteration: number
) => Promise<PreviewSampleResult>;

export interface RunPreviewQaLoopOptions {
  port?: number;
  maxIterations?: number;
  scoreThreshold?: number;
  visionClient?: PreviewVisionClient;
  sampleFn?: PreviewSampleFn;
  versionAdapter?: PreviewQaVersionAdapter;
  persistToProject?: boolean;
  protectedHumanActions?: QaFixAction[];
  existingHumanNotes?: QaHumanNoteRecord[];
  workerCount?: number;
  quiet?: boolean;
  onProgress?: (info: { iteration: number; score: number; statusText: string }) => void;
}

export interface PreviewQaLoopResult {
  shotPlan: ShotPlan;
  previewQa: PreviewQaState;
  latestSample: PreviewSampleResult;
  layerA: LayerADeterministicReport;
  layerB: LayerBReviewResult;
  tableText: string;
  openIssuesSummary: string[];
  nextStepPrompt?: string;
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function computeCombinedQaScore(issues: ReadonlyArray<PreviewQaIssue>): number {
  return scoreLayerAIssues(issues);
}

export function formatIterationTable(rows: ReadonlyArray<QaIterationRecord>): string {
  const header = 'iteration | score | issues found | issues fixed | seconds spent';
  const divider = '----------|-------|--------------|--------------|--------------';
  const lines = rows.map((r) => {
    const it = String(r.iteration).padEnd(9);
    const sc = String(r.score).padEnd(5);
    const found = String(r.issuesFound).padEnd(12);
    const fixed = String(r.issuesFixed).padEnd(12);
    const sec = `${r.secondsSpent.toFixed(2)}s`;
    const tag = r.reverted ? ' (reverted)' : '';
    return `${it} | ${sc} | ${found} | ${fixed} | ${sec}${tag}`;
  });
  return [header, divider, ...lines].join('\n');
}

function createDiskVersionAdapter(projectId: string): PreviewQaVersionAdapter {
  return {
    async snapshot(label: string, note?: string): Promise<string> {
      const { meta } = await createProjectVersion(projectId, {
        label,
        note,
        source: 'agent',
      });
      return meta.versionId;
    },
    async restore(versionId: string): Promise<ShotPlan> {
      const restored = await restoreProjectVersion(projectId, versionId);
      if (!restored.shotPlan) {
        throw new Error(`Restored version '${versionId}' had no shotPlan.`);
      }
      return restored.shotPlan;
    },
  };
}

export function formatOpenIssuesSummary(
  issues: ReadonlyArray<PreviewQaIssue>,
  plan?: ShotPlan | null
): string[] {
  return issues.map((issue) => {
    const shotTitle = plan?.shots?.[issue.shotIndex]?.title;
    const shotLabel = shotTitle
      ? `Shot #${issue.shotIndex + 1} ("${shotTitle}")`
      : `Shot #${issue.shotIndex + 1}`;
    return `${shotLabel} [${issue.severity.toUpperCase()} · ${issue.code}]: ${issue.evidence}`;
  });
}

function createMemoryVersionAdapter(
  initialPlanOrGetter: ShotPlan | (() => ShotPlan)
): MemoryVersionAdapter {
  const store = new Map<string, ShotPlan>();
  let seq = 0;
  const readInitial = () =>
    typeof initialPlanOrGetter === 'function' ? initialPlanOrGetter() : initialPlanOrGetter;
  let explicitPlan: ShotPlan | null = null;
  let hasExplicitPlan = false;
  store.set('mem-0', cloneJson(readInitial()));

  return {
    setCurrentPlan(plan: ShotPlan): void {
      explicitPlan = cloneJson(plan);
      hasExplicitPlan = true;
    },
    getStoredPlan(versionId: string): ShotPlan | undefined {
      const found = store.get(versionId);
      return found ? cloneJson(found) : undefined;
    },
    listVersionIds(): string[] {
      return Array.from(store.keys());
    },
    async snapshot(_label: string, _note?: string, planSnapshot?: ShotPlan): Promise<string> {
      const id = `mem-${++seq}`;
      const source = planSnapshot
        ? planSnapshot
        : typeof initialPlanOrGetter === 'function'
        ? initialPlanOrGetter()
        : hasExplicitPlan && explicitPlan
        ? explicitPlan
        : initialPlanOrGetter;
      const cloned = cloneJson(source);
      store.set(id, cloned);
      return id;
    },
    async restore(versionId: string): Promise<ShotPlan> {
      const found = store.get(versionId);
      if (!found) throw new Error(`Memory version '${versionId}' not found`);
      const cloned = cloneJson(found);
      if (hasExplicitPlan) {
        explicitPlan = cloneJson(cloned);
      }
      return cloned;
    },
  };
}

/**
 * Fast lightweight sample synthesis used only if caller explicitly passes a custom sampleFn;
 * by default Step 1 (`sampleProjectPreview`) renders real 270x480 frames via headless render.html.
 */
export function buildSyntheticPreviewSample(project: Project, plan: ShotPlan): PreviewSampleResult {
  return {
    projectId: project.id,
    width: 270,
    height: 480,
    elapsedMs: 1,
    shots: (plan.shots || []).map((s, idx) => {
      const pts = computeShotSamplePoints(s);
      return {
        shotIndex: idx,
        shotId: s.id,
        title: s.title,
        narration: s.narration || '',
        frames: pts.map((p) => ({
          sampleIndex: p.sampleIndex,
          label: PREVIEW_SAMPLE_LABELS[p.sampleIndex],
          frame: p.frame,
          width: 270,
          height: 480,
          byteLength: 0,
        })),
      };
    }),
    contactSheets: Array.from(
      { length: Math.max(1, Math.ceil((plan.shots?.length || 0) / 6)) },
      (_, sheetIndex) => {
        const startShot = sheetIndex * 6;
        const endShot = Math.min(Math.max(0, (plan.shots?.length || 1) - 1), startShot + 5);
        return {
          sheetIndex,
          shotRange: [startShot, endShot] as [number, number],
          width: 1422,
          height: 1200,
          cols: 5,
          rows: Math.max(1, endShot - startShot + 1),
          jpegBase64: '',
        };
      }
    ),
  };
}

/**
 * Step 5: Preview QA Loop.
 * Iteration 0: snapshot initial plan via /versions API.
 * Each iteration: sample preview -> Layer A -> Layer B -> compute score ->
 * keep best version (revert & try alternate fix if score dropped) -> apply fixes -> re-sample.
 * Stop when score >= 90 with no errors, or after 6 iterations, or 2 non-improving iterations in a row.
 */
export async function runPreviewQaLoop(
  projectOrId: string | Project,
  options: RunPreviewQaLoopOptions = {}
): Promise<PreviewQaLoopResult> {
  const loopStartMs = Date.now();
  const maxIterations = Math.max(1, Math.min(6, options.maxIterations ?? 6));
  const scoreThreshold = options.scoreThreshold ?? 90;
  const persistToProject = options.persistToProject ?? typeof projectOrId === 'string';

  let project =
    typeof projectOrId === 'string'
      ? await getProject(projectOrId)
      : cloneJson(projectOrId);
  if (!project) {
    throw new Error(`Project '${String(projectOrId)}' not found.`);
  }
  if (!project.shotPlan?.shots?.length) {
    throw new Error(`Project '${project.id}' has no shotPlan for Preview QA.`);
  }

  const originalPlanSnapshot = cloneJson(project.shotPlan);
  let workingPlan = cloneJson(project.shotPlan);

  const visionClient: PreviewVisionClient =
    options.visionClient ||
    (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ? createGeminiPreviewVisionClient()
      : createMockPreviewVisionClient());

  const protectedHumanActions: QaFixAction[] = cloneJson(options.protectedHumanActions || []);

  // Re-apply any protected human feedback actions first (highest priority, never auto-reverted)
  if (protectedHumanActions.length > 0) {
    const appliedHuman = applyQaFixActions(workingPlan, protectedHumanActions, 0);
    workingPlan = appliedHuman.plan;
  }

  // Version store: use disk /versions API when project is persisted on disk, or clean in-memory snapshot map for isolated tests
  const memSnapshots = new Map<string, ShotPlan>();
  const versionAdapter: PreviewQaVersionAdapter = options.versionAdapter
    ? options.versionAdapter
    : persistToProject
    ? createDiskVersionAdapter(project.id)
    : createMemoryVersionAdapter(() => workingPlan);

  const sampleFn: PreviewSampleFn =
    options.sampleFn ||
    (async (proj, plan) =>
      sampleProjectPreview(
        { ...proj, shotPlan: plan },
        {
          port: options.port,
          workerCount: options.workerCount ?? 1,
          shotPlanOverride: plan,
          saveToDisk: persistToProject,
          includeContactSheetBase64: true,
          quiet: options.quiet ?? true,
        }
      ));

  const persistCurrentPlan = async (plan: ShotPlan) => {
    project!.shotPlan = cloneJson(plan);
    versionAdapter.setCurrentPlan?.(plan);
    if (persistToProject) {
      await saveProject(project!);
    }
  };

  await persistCurrentPlan(workingPlan);

  // Iteration 0: snapshot the initial plan cleanly via versions API
  const iter0VersionId = await versionAdapter.snapshot(
    'Preview QA Iter 0 (Baseline)',
    'Initial shotPlan before Preview QA repairs',
    workingPlan
  );
  memSnapshots.set(iter0VersionId, cloneJson(workingPlan));

  const iterationTable: QaIterationRecord[] = [];
  const fixedIssues: QaFixedIssueRecord[] = [];
  const fixedKeySet = new Set<string>();
  const disagreementStrings: string[] = [];
  const issueAttemptCounts = new Map<string, number>();

  let bestScore = -1;
  let bestErrorCount = Number.POSITIVE_INFINITY;
  let bestPlan = cloneJson(workingPlan);
  let bestVersionId = iter0VersionId;
  let bestSample: PreviewSampleResult | null = null;
  let bestLayerA: LayerADeterministicReport | null = null;
  let bestLayerB: LayerBReviewResult | null = null;
  let bestIssues: PreviewQaIssue[] = [];

  let currentVersionId = iter0VersionId;
  let prevIssues: PreviewQaIssue[] = [];
  let pendingAppliedActions: Array<{ issue: PreviewQaIssue; action: QaFixAction; desc: string }> = [];
  let nonImprovingStreak = 0;
  let stoppedReason: PreviewQaStopReason = 'max_iterations';

  for (let iteration = 0; iteration <= maxIterations; iteration++) {
    const iterStart = Date.now();
    options.onProgress?.({
      iteration,
      score: bestScore >= 0 ? bestScore : 0,
      statusText: `Preview QA iteration ${iteration}...`,
    });

    const sample = await sampleFn(project, workingPlan, iteration);
    const pixelDiffsByShot = new Map<number, ShotStartEndPixelDiff>();
    for (const s of sample.shots) {
      if (s.startEndPixelDiff) {
        pixelDiffsByShot.set(s.shotIndex, s.startEndPixelDiff);
      }
    }

    // Layer A deterministic checks (always run first)
    const layerA = runLayerADeterministicChecks(workingPlan, {
      timing: project.timing ?? null,
      aspect: sample.width / Math.max(1, sample.height),
      pixelDiffsByShot,
    });

    // Layer B Gemini Vision review (one call per iteration)
    const layerB = await visionClient.reviewContactSheets({
      plan: workingPlan,
      shots: sample.shots,
      contactSheets: sample.contactSheets,
      layerAReport: layerA,
    });

    for (const d of layerB.disagreements) {
      const msg = `Shot ${d.shotIndex + 1} (${d.category}): Gemini claimed "${d.evidence}" — ${d.layerAReason}`;
      if (!disagreementStrings.includes(msg)) {
        disagreementStrings.push(msg);
      }
      if (!options.quiet) {
        console.warn(`[preview-qa] Disagreement logged (deterministic wins): ${msg}`);
      }
    }

    const combinedIssues: PreviewQaIssue[] = [...layerA.issues, ...layerB.issues];
    const score = computeCombinedQaScore(combinedIssues);
    const errorCount = combinedIssues.filter((x) => x.severity === 'error').length;
    const warningCount = combinedIssues.filter((x) => x.severity === 'warning').length;

    // Record issues from previous iteration that are now resolved
    let issuesFixedThisIter = 0;
    if (iteration > 0 && pendingAppliedActions.length > 0) {
      const remainingKeys = new Set(combinedIssues.map((x) => `${x.shotIndex}:${x.code}`));
      for (const applied of pendingAppliedActions) {
        const key = `${applied.issue.shotIndex}:${applied.issue.code}`;
        if (!remainingKeys.has(key)) {
          issuesFixedThisIter++;
          if (!fixedKeySet.has(key)) {
            fixedKeySet.add(key);
            fixedIssues.push({
              ...applied.issue,
              fixedAtIteration: iteration,
              appliedAction: applied.action,
              description: applied.desc,
            });
          }
        }
      }
    }

    let reverted = false;
    const improvedOverBest =
      bestScore < 0 ||
      score > bestScore ||
      (score === bestScore && errorCount < bestErrorCount);

    if (improvedOverBest) {
      bestScore = score;
      bestErrorCount = errorCount;
      bestPlan = cloneJson(workingPlan);
      bestVersionId = currentVersionId;
      bestSample = sample;
      bestLayerA = layerA;
      bestLayerB = layerB;
      bestIssues = combinedIssues;
      if (iteration > 0) {
        nonImprovingStreak = 0;
      }
    } else {
      // Score dropped or failed to improve best -> revert to bestVersionId if score strictly dropped
      nonImprovingStreak++;
      if (score < bestScore) {
        reverted = true;
        workingPlan = await versionAdapter.restore(bestVersionId);
        // CRITICAL: Never auto-revert human notes — re-apply protected human actions immediately after restore
        if (protectedHumanActions.length > 0) {
          workingPlan = applyQaFixActions(workingPlan, protectedHumanActions, 0).plan;
        }
        await persistCurrentPlan(workingPlan);
        // Undo unverified fixes from the reverted candidate
        if (issuesFixedThisIter > 0) {
          for (const applied of pendingAppliedActions) {
            const key = `${applied.issue.shotIndex}:${applied.issue.code}`;
            const idx = fixedIssues.findIndex((f) => `${f.shotIndex}:${f.code}` === key && f.fixedAtIteration === iteration);
            if (idx >= 0) {
              fixedIssues.splice(idx, 1);
              fixedKeySet.delete(key);
            }
          }
          issuesFixedThisIter = 0;
        }
      }
    }

    const secondsSpent = Number(((Date.now() - iterStart) / 1000).toFixed(2));
    iterationTable.push({
      iteration,
      score,
      errorCount,
      warningCount,
      issuesFound: combinedIssues.length,
      issuesFixed: issuesFixedThisIter,
      secondsSpent,
      reverted,
      snapshotVersionId: currentVersionId,
      summary: `score=${score} (${errorCount} err, ${warningCount} warn)${reverted ? ' [reverted to best]' : ''}`,
    });

    // Check stop conditions
    if (bestScore >= scoreThreshold && bestErrorCount === 0 && !reverted) {
      stoppedReason = 'score_threshold';
      break;
    }
    if (iteration >= maxIterations) {
      stoppedReason = 'max_iterations';
      break;
    }
    if (nonImprovingStreak >= 2) {
      stoppedReason = 'no_improvement';
      break;
    }

    // Decide issues to fix next (if we reverted, use bestIssues with incremented attemptIndex to try a different fix!)
    const sourceIssues = reverted ? bestIssues : combinedIssues;
    if (sourceIssues.length === 0) {
      stoppedReason = 'score_threshold';
      break;
    }

    const appliedBatch: Array<{ issue: PreviewQaIssue; action: QaFixAction; desc: string }> = [];
    let nextPlan = cloneJson(workingPlan);

    // Deduplicate fixes targeting the same shot/code in one pass
    for (const issue of sourceIssues) {
      const issueKey = `${issue.shotIndex}:${issue.code}`;
      const attempt = issueAttemptCounts.get(issueKey) ?? 0;
      issueAttemptCounts.set(issueKey, attempt + 1);
      const res = applyQaFixActions(nextPlan, [issue.fixAction], attempt);
      if (res.appliedActions.length > 0) {
        nextPlan = res.plan;
        appliedBatch.push({
          issue,
          action: issue.fixAction,
          desc: res.appliedDescriptions[0] || issue.fixAction.type,
        });
      }
    }

    // Always re-assert protected human feedback actions on top so no automated step overwrites human notes
    if (protectedHumanActions.length > 0) {
      nextPlan = applyQaFixActions(nextPlan, protectedHumanActions, 0).plan;
    }

    assertPlanTimingAndNarrationPreserved(originalPlanSnapshot, nextPlan);

    if (appliedBatch.length === 0) {
      stoppedReason = 'no_improvement';
      break;
    }

    workingPlan = nextPlan;
    pendingAppliedActions = appliedBatch;
    prevIssues = sourceIssues;
    await persistCurrentPlan(workingPlan);
    currentVersionId = await versionAdapter.snapshot(
      `Preview QA Iter ${iteration + 1}`,
      `Applied ${appliedBatch.length} fix action(s)`,
      workingPlan
    );
    memSnapshots.set(currentVersionId, cloneJson(workingPlan));
  }

  // Ensure final active plan is the best-scoring plan (plus protected human actions)
  let finalPlan = cloneJson(bestPlan);
  if (protectedHumanActions.length > 0) {
    finalPlan = applyQaFixActions(finalPlan, protectedHumanActions, 0).plan;
  }
  assertPlanTimingAndNarrationPreserved(originalPlanSnapshot, finalPlan);

  // If the final best sample belonged to an earlier iteration whose contact sheets are on disk, re-persist final plan cleanly
  await persistCurrentPlan(finalPlan);

  const tableText = formatIterationTable(iterationTable);
  if (!options.quiet) {
    console.log(`\n[preview-qa] Iteration Summary (${project.id}, stop=${stoppedReason}):\n${tableText}\n`);
  }

  const finalSample = bestSample || buildSyntheticPreviewSample(project, finalPlan);
  const finalLayerA = bestLayerA || runLayerADeterministicChecks(finalPlan, { timing: project.timing ?? null });
  const finalLayerB = bestLayerB || {
    issues: [],
    disagreements: [],
    rawResponseText: '{"issues":[]}',
    usedMock: visionClient.isMock,
    elapsedMs: 0,
  };

  const contactSheetsMeta: PreviewQaContactSheetMeta[] = finalSample.contactSheets.map((cs) => ({
    sheetIndex: cs.sheetIndex,
    shotRange: cs.shotRange,
    width: cs.width,
    height: cs.height,
    url: `/api/projects/${encodeURIComponent(project!.id)}/preview-qa/sheets/${cs.sheetIndex}?t=${Date.now()}`,
  }));

  const audioQaIssues = audioQaIssuesToPreviewIssues(project.audioQa);
  const finalOpenIssues = [...bestIssues, ...audioQaIssues];
  const openErrors = finalOpenIssues.filter((x) => x.severity === 'error');
  const openIssuesSummary = formatOpenIssuesSummary(finalOpenIssues, finalPlan);
  const affectedShotNumbers = Array.from(new Set(openErrors.map((x) => x.shotIndex + 1))).sort((a, b) => a - b);
  const nextStepPrompt =
    openErrors.length > 0
      ? `Tell me what is wrong — ${openErrors.length} error(s) remain on Shot(s) ${affectedShotNumbers.map((n) => `#${n}`).join(', ')}. Use "Tell me what is wrong" or flag a shot to guide fixes.`
      : undefined;

  if (openErrors.length > 0 && !options.quiet) {
    console.warn(
      `[preview-qa] ${openErrors.length} open error(s) remain after Preview QA loop (${affectedShotNumbers.map((n) => `Shot #${n}`).join(', ')}).\n${openIssuesSummary.map((line) => `  - ${line}`).join('\n')}\n  Next step: ${nextStepPrompt}`
    );
  }

  const previewQa: PreviewQaState = {
    runAt: new Date().toISOString(),
    finalScore: bestScore,
    errorCount: openErrors.length,
    warningCount: finalOpenIssues.filter((x) => x.severity === 'warning').length,
    passed: bestScore >= scoreThreshold && openErrors.length === 0,
    iterationsRun: iterationTable.length,
    stoppedReason,
    bestVersionId,
    contactSheets: contactSheetsMeta,
    iterationTable,
    fixedIssues,
    openIssues: finalOpenIssues,
    ...(openIssuesSummary.length > 0 ? { openIssuesSummary } : {}),
    ...(nextStepPrompt ? { nextStepPrompt } : {}),
    humanNotes: cloneJson(options.existingHumanNotes || project.previewQa?.humanNotes || []),
    disagreements: disagreementStrings,
    elapsedMs: Date.now() - loopStartMs,
  };

  project.previewQa = previewQa;
  project.shotPlan = finalPlan;
  if (persistToProject) {
    await saveProject(project);
  }

  // Silence unused variable lint for prevIssues if no extra check needed
  void prevIssues;

  return {
    shotPlan: finalPlan,
    previewQa,
    latestSample: finalSample,
    layerA: finalLayerA,
    layerB: finalLayerB,
    tableText,
    openIssuesSummary,
    ...(nextStepPrompt ? { nextStepPrompt } : {}),
  };
}

export interface SubmitHumanQaFeedbackOptions {
  note: string;
  shotIndex?: number;
  visionClient?: PreviewVisionClient;
  sampleFn?: PreviewSampleFn;
  versionAdapter?: PreviewQaVersionAdapter;
  persistToProject?: boolean;
  lessonsPath?: string;
  fixturesDir?: string;
  port?: number;
  quiet?: boolean;
}

/**
 * Step 6: Converts free-text human note (+ optional per-shot flag) into fix actions via Gemini/mock,
 * saves global lesson to data/qa-lessons.json and fixture to data/qa-fixtures/, applies with highest priority
 * (protected against auto-revert), and continues the Preview QA loop.
 */
export async function submitHumanQaFeedbackAndContinue(
  projectOrId: string | Project,
  options: SubmitHumanQaFeedbackOptions
): Promise<
  PreviewQaLoopResult & {
    noteRecord: QaHumanNoteRecord;
    fixturePath: string;
  }
> {
  const persistToProject = options.persistToProject ?? typeof projectOrId === 'string';
  const project =
    typeof projectOrId === 'string'
      ? await getProject(projectOrId)
      : cloneJson(projectOrId);
  if (!project) throw new Error(`Project '${String(projectOrId)}' not found.`);
  if (!project.shotPlan?.shots?.length) throw new Error(`Project '${project.id}' has no shotPlan.`);

  const cleanNote = String(options.note || '').trim();
  if (!cleanNote) throw new Error('Feedback note cannot be empty.');

  const visionClient: PreviewVisionClient =
    options.visionClient ||
    (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ? createGeminiPreviewVisionClient()
      : createMockPreviewVisionClient());

  // Turn free-text note into typed fix actions + general lesson rule
  const parsed = await visionClient.parseHumanFeedback({
    note: cleanNote,
    shotIndex: options.shotIndex,
    plan: project.shotPlan,
  });

  // Save global lesson to data/qa-lessons.json
  const lesson = await recordHumanQaLesson({
    rule: parsed.lessonRule || cleanNote,
    note: cleanNote,
    projectId: project.id,
    shotIndex: options.shotIndex,
    lessonsPath: options.lessonsPath || DEFAULT_QA_LESSONS_PATH,
  });

  // Save project plan fixture to data/qa-fixtures/
  const fixturePath = await saveQaFixture({
    project,
    shotPlan: project.shotPlan,
    note: cleanNote,
    shotIndex: options.shotIndex,
    fixturesDir: options.fixturesDir || DEFAULT_QA_FIXTURES_DIR,
  });

  // Apply human note actions cleanly with highest priority
  const appliedHuman = applyQaFixActions(project.shotPlan, parsed.actions, 0);
  project.shotPlan = appliedHuman.plan;

  const existingNotes: QaHumanNoteRecord[] = cloneJson(project.previewQa?.humanNotes || []);
  const noteRecord: QaHumanNoteRecord = {
    id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    text: cleanNote,
    shotIndex: options.shotIndex,
    createdAt: new Date().toISOString(),
    actions: parsed.actions,
    lessonRule: lesson.rule,
    lessonId: lesson.id,
  };
  const nextNotes = [noteRecord, ...existingNotes];

  // Collect ALL protected human actions so previous human notes are never undone either
  const allProtectedActions = nextNotes.flatMap((n) => n.actions || []);

  if (persistToProject) {
    await saveProject(project);
  }

  const loopResult = await runPreviewQaLoop(project, {
    port: options.port,
    visionClient,
    sampleFn: options.sampleFn,
    versionAdapter: options.versionAdapter,
    persistToProject,
    protectedHumanActions: allProtectedActions,
    existingHumanNotes: nextNotes,
    quiet: options.quiet,
  });

  return {
    ...loopResult,
    noteRecord,
    fixturePath,
  };
}

// Keep unused export reachable for reference
export { createMemoryVersionAdapter };
