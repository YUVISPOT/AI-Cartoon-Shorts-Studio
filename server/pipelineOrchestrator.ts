import { autoRepairPlanIssues } from '../src/engine/frameReview';
import {
  buildAssetManifest,
  buildMasterTimeline,
  computeElevenStageSummary,
  diffSceneCache,
} from '../src/shared/pipeline';
import type {
  EnvironmentBiome,
  PipelineStageKey,
  ProductionMode,
  Project,
  ShotPlan,
} from '../src/shared/types';
import { orchestrateShotPlanAgents } from './agents';
import { buildProjectAudio } from './audioSynth';
import { canDispatchToServerLocalBridge, renderProjectViaServerLocalBridge } from './blenderBridge';
import { syncCharacterBibleWithPlan } from './characterModels';
import { bakeProjectCharacterSpriteSheets } from './characterSpriteSheet';
import { generateElevenLabsNarration, isElevenLabsConfigured } from './elevenlabs';
import { generateTtsNarration } from './gemini';
import { generateLookDevBundle } from './lookDev';
import { runAutonomousVideoQc } from './autonomousQcLoop';
import { runExtendedVisualQa } from './qaAgent';
import { analyzeAndPlanProject, buildDeterministicShotPlan } from './research';
import { ensureProjectDirs, findRawVoiceFile, getProject, saveProject } from './storage';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface RunPipelineOptions {
  mode?: ProductionMode;
  provider?: 'elevenlabs' | 'gemini';
  biome?: EnvironmentBiome | 'auto';
  musicMood?: ShotPlan['musicMood'];
  resumeFromGate?: boolean;
  port?: number;
}

const activePipelineRuns = new Set<string>();

async function updatePipelineStage(
  projectId: string,
  opts: {
    mode: ProductionMode;
    runningStage?: PipelineStageKey | null;
    pausedAtGate?: 'storyboard' | 'look_development' | 'scene_approval' | null;
    lastError?: string | null;
    autoRepairAttempts?: number;
  }
): Promise<Project> {
  const proj = await getProject(projectId);
  if (!proj) throw new Error('Project not found');
  proj.productionMode = opts.mode;
  proj.pipelineState = computeElevenStageSummary(proj, opts);
  await saveProject(proj);
  return proj;
}

export async function runProductionPipeline(
  projectId: string,
  options: RunPipelineOptions = {}
): Promise<Project> {
  if (activePipelineRuns.has(projectId)) {
    throw new Error('Automated pipeline is already executing for this project.');
  }
  activePipelineRuns.add(projectId);

  let project = await getProject(projectId);
  if (!project) {
    activePipelineRuns.delete(projectId);
    throw new Error('Project not found');
  }

  const mode: ProductionMode = options.mode || project.productionMode || 'auto';
  const port = options.port || Number(process.env.PORT || 3000);
  let autoRepairAttempts = 0;

  try {
    // Stage 1: Script Analysis
    project = await updatePipelineStage(projectId, { mode, runningStage: 'script_analysis', pausedAtGate: null });
    project = await analyzeAndPlanProject(project, { skipRemoteResearch: true });
    await saveProject(project);

    // Stage 2: Voice & Word Timing
    project = await updatePipelineStage(projectId, { mode, runningStage: 'voice_analysis', pausedAtGate: null });
    const paths = await ensureProjectDirs(projectId);
    let rawVoice = await findRawVoiceFile(projectId);
    if (!rawVoice && project.script.trim()) {
      const wantElevenLabs = (options.provider || project.audio.mode) === 'elevenlabs' && isElevenLabsConfigured();
      if (wantElevenLabs) {
        const el = await generateElevenLabsNarration({
          script: project.script,
          voiceId: project.audio.elevenlabsVoiceId,
        });
        await fs.writeFile(path.join(paths.audioDir, `voice_raw${el.ext}`), el.buffer);
        project.audio.mode = 'elevenlabs';
        project.audio.voiceName = el.voiceName;
      } else if (process.env.GEMINI_API_KEY?.trim()) {
        const wav = await generateTtsNarration({
          script: project.script,
          voiceName: project.audio.voiceName || 'Charon',
          voiceStyle: project.audio.voiceStyle,
        });
        await fs.writeFile(path.join(paths.audioDir, 'voice_raw.wav'), wav);
        project.audio.mode = 'tts';
      }
      rawVoice = await findRawVoiceFile(projectId);
    }
    if (rawVoice || !project.audio.hasMixedAudio) {
      const audioRes = await buildProjectAudio(project);
      project.timing = audioRes.timing;
      project.audio.hasVoiceAudio = audioRes.hasVoice;
      project.audio.hasMixedAudio = true;
      project.audio.voiceDurationSec = Number(audioRes.durationSec.toFixed(2));
      project.audio.mixReport = audioRes.mixReport;
      await saveProject(project);
    }

    // Stage 3: Story & Historical Research
    project = await updatePipelineStage(projectId, { mode, runningStage: 'story_research', pausedAtGate: null });
    project = await analyzeAndPlanProject(project);
    await saveProject(project);

    // Stage 4: Storyboard & Shot Plan
    project = await updatePipelineStage(projectId, { mode, runningStage: 'storyboard', pausedAtGate: null });
    if (!project.shotPlan?.shots?.length || !options.resumeFromGate) {
      const targetBiome = options.biome || project.analysis?.recommendedBiome || project.shotPlan?.biome || 'town_square';
      const targetMood = options.musicMood || project.audio.musicMood || 'folk_march';
      let shotPlan: ShotPlan;
      try {
        const orch = await orchestrateShotPlanAgents({
          project,
          biome: targetBiome,
          musicMood: targetMood,
          preserveCharacters: Boolean(project.shotPlan?.characters?.length),
        });
        project = orch.project;
        shotPlan = orch.shotPlan;
      } catch {
        shotPlan = buildDeterministicShotPlan({ project, biome: targetBiome, musicMood: targetMood });
      }
      project.shotPlan = shotPlan;
      project.characterBible = syncCharacterBibleWithPlan(project, shotPlan);
      await saveProject(project);
    }

    if (mode === 'review' && !project.scriptApproved) {
      return await updatePipelineStage(projectId, { mode, pausedAtGate: 'storyboard' });
    }

    // Stage 5: 2D Sprites & 3D Props Asset Manifest
    project = await updatePipelineStage(projectId, { mode, runningStage: 'asset_generation', pausedAtGate: null });
    const baked = await bakeProjectCharacterSpriteSheets(projectId, port);
    project = baked.project;
    project.assetManifest = buildAssetManifest(project);
    project.masterTimeline = buildMasterTimeline(project);
    await saveProject(project);

    // Stage 6: Look Development (6 Deliverables)
    if (!project.lookDev?.items?.length || project.lookDev.status === 'rejected') {
      project = await updatePipelineStage(projectId, { mode, runningStage: 'look_development', pausedAtGate: null });
      const ld = await generateLookDevBundle(projectId, port);
      project = ld.project;
    }

    if (mode === 'review' && project.lookDev?.status !== 'approved') {
      return await updatePipelineStage(projectId, { mode, pausedAtGate: 'look_development' });
    }

    // Stage 7: Scene Approval Gate
    const allShotsCount = project.shotPlan?.shots?.length || 0;
    const approvedCount = project.lookDev?.approvedSceneIndices?.length || 0;
    if (mode === 'review' && approvedCount < allShotsCount) {
      return await updatePipelineStage(projectId, { mode, pausedAtGate: 'scene_approval' });
    }

    // Stage 8 & 9: Primary Blender 3D Rendering & Post-Production (zero silent Three.js fallback!)
    project = await updatePipelineStage(projectId, { mode, runningStage: 'blender_rendering', pausedAtGate: null });
    if (!(await canDispatchToServerLocalBridge())) {
      throw new Error(
        'Blender Engine Required: 2D character sprite sheets, 3D environment/props, Look-Dev previews, and audio master are complete, but Local Blender Bridge is disconnected or unpaired. Connect Local Blender to render Stage 8.'
      );
    }

    project = await renderProjectViaServerLocalBridge(projectId, { allowInstrumental: true });
    project.sceneCache = diffSceneCache(project, []).records.map((r) => ({
      ...r,
      status: 'clean',
      renderedFramesCount: r.expectedFramesCount,
    }));
    await saveProject(project);

    // Stage 9: Post & Audio Master verification
    project = await updatePipelineStage(projectId, { mode, runningStage: 'post_production', pausedAtGate: null });
    if (!project.audio.hasMixedAudio) {
      const remixed = await buildProjectAudio(project, { skipVoiceAlignment: Boolean(project.timing) });
      project.audio.hasMixedAudio = true;
      project.audio.mixReport = remixed.mixReport;
      await saveProject(project);
    }

    // Stage 10: Autonomous Video Quality Control & Self-Repair Loop (max 3 rounds)
    project = await updatePipelineStage(projectId, { mode, runningStage: 'quality_assurance', pausedAtGate: null });
    try {
      project = await runAutonomousVideoQc(projectId, {
        autoRepair: mode === 'auto',
        maxRounds: 3,
        port,
      });
      autoRepairAttempts = project.autonomousQc?.history?.length || 1;
    } catch {
      const qa = await runExtendedVisualQa(projectId);
      project = qa.project;
    }

    // Stage 11: Final Export Complete
    project = await updatePipelineStage(projectId, {
      mode,
      runningStage: null,
      pausedAtGate: null,
      autoRepairAttempts,
    });
    project.stage = 6;
    await saveProject(project);
    return project;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await updatePipelineStage(projectId, {
      mode,
      runningStage: null,
      lastError: msg,
      autoRepairAttempts,
    }).catch(() => undefined);
    throw err;
  } finally {
    activePipelineRuns.delete(projectId);
  }
}
