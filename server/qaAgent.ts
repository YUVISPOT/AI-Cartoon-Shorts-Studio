import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import { promisify } from 'node:util';
import { compileShotPlanFrameState } from '../src/engine/storyCompiler';
import type { Project, QcIssue, QcValidationReport } from '../src/shared/types';
import { getFfmpegExecutable } from './desktopConfig';
import { inspectProjectRenderAndQc } from './renderer';
import { getProject, projectPaths, saveProject } from './storage';

const execFileAsync = promisify(execFile);

function resolveSceneForSec(project: Project, sec: number): number {
  const shots = project.shotPlan?.shots || [];
  const fps = project.shotPlan?.fps || 30;
  const f = Math.round(sec * fps);
  const found = shots.find((s) => f >= s.startFrame && f <= s.endFrame);
  return found ? found.index : 0;
}

async function detectLumaFlickerAndDrift(project: Project): Promise<QcIssue[]> {
  const issues: QcIssue[] = [];
  const paths = projectPaths(project.id);
  const fps = project.shotPlan?.fps || 30;

  if (fsSync.existsSync(paths.finalMp4)) {
    try {
      const ffmpegBin = await getFfmpegExecutable();
      // Sample signalstats YAVG at 10 fps across the video to detect harsh exposure pops within single scenes
      const { stderr } = await execFileAsync(ffmpegBin, [
        '-v',
        'info',
        '-i',
        paths.finalMp4,
        '-vf',
        'fps=10,signalstats,metadata=mode=print',
        '-f',
        'null',
        '-',
      ]);
      const yMatches = [...stderr.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
      const shotCuts = new Set(
        (project.shotPlan?.shots || []).map((s) => Math.round((s.startFrame / fps) * 10))
      );
      let largestPop = 0;
      let popSampleIdx = -1;
      for (let i = 1; i < yMatches.length; i++) {
        // Skip intentional hard cuts within +/- 1 sample
        if (shotCuts.has(i) || shotCuts.has(i - 1) || shotCuts.has(i + 1)) continue;
        const delta = Math.abs(yMatches[i] - yMatches[i - 1]);
        if (delta > largestPop) {
          largestPop = delta;
          popSampleIdx = i;
        }
      }
      if (largestPop > 38 && popSampleIdx >= 0) {
        const ts = Number((popSampleIdx / 10).toFixed(2));
        const scIdx = resolveSceneForSec(project, ts);
        issues.push({
          id: `video-luma-flicker-${popSampleIdx}`,
          category: 'video',
          severity: 'warning',
          shotIndex: scIdx,
          sceneIndex: scIdx,
          shotId: project.shotPlan?.shots?.[scIdx]?.id || `shot_${scIdx + 1}`,
          timestampSec: ts,
          code: 'VIDEO_LUMA_FLICKER',
          message: `Mid-scene brightness jump (ΔY=${largestPop.toFixed(1)}) detected at ${ts}s in Scene ${scIdx + 1}.`,
          autoFixable: false,
        });
      }
    } catch {
      // ignore if signalstats unavailable
    }
  }

  // Strict lip-sync validation: narrator-only shots must NEVER animate talkMouth
  const plan = project.shotPlan;
  if (plan) {
    for (const shot of plan.shots) {
      const midFrame = Math.floor((shot.startFrame + shot.endFrame) / 2);
      const isNarratorOnly = !shot.speakerId && !(plan.dialogue || []).some(
        (d) =>
          d.endSec >= shot.startFrame / fps &&
          d.startSec <= shot.endFrame / fps &&
          Boolean(d.speakerId)
      );
      if (isNarratorOnly) {
        const fs = compileShotPlanFrameState(plan, midFrame, project.timing);
        const speakingActors = fs.actors.filter(
          (a) => a.opts?.talkMouth && a.opts.talkMouth !== 'dash'
        );
        if (speakingActors.length > 0) {
          const ts = Number((midFrame / fps).toFixed(2));
          issues.push({
            id: `lipsync-narrator-${shot.index}`,
            category: 'animation',
            severity: 'error',
            shotIndex: shot.index,
            sceneIndex: shot.index,
            shotId: shot.id,
            frame: midFrame,
            timestampSec: ts,
            code: 'LIP_SYNC_NARRATOR_VIOLATION',
            message: `Narrator-only scene "${shot.title}" had speaking mouth animation on ${speakingActors.map((a) => a.id).join(', ')}.`,
            autoFixable: true,
          });
        }
      }
    }
  }

  // Subtitle drift check against audio duration
  if (project.timing && project.shotPlan) {
    const planDur = project.shotPlan.totalFrames / fps;
    const drift = Math.abs(project.timing.duration - planDur);
    if (drift > 1.25) {
      issues.push({
        id: 'subtitle-timing-drift',
        category: 'video',
        severity: 'warning',
        shotIndex: 0,
        sceneIndex: 0,
        shotId: 'timing',
        timestampSec: 0,
        code: 'SUBTITLE_TIMING_DRIFT',
        message: `Audio timing (${project.timing.duration.toFixed(2)}s) drifts ${drift.toFixed(2)}s from ShotPlan (${planDur.toFixed(2)}s).`,
        autoFixable: false,
      });
    }
  }

  return issues;
}

export async function runExtendedVisualQa(
  projectId: string
): Promise<{ report: QcValidationReport; project: Project }> {
  const base = await inspectProjectRenderAndQc(projectId);
  const project = (await getProject(projectId)) || base.project;
  const fps = project.shotPlan?.fps || 30;

  const extraIssues = await detectLumaFlickerAndDrift(project);
  const shots = project.shotPlan?.shots || [];

  const enrichedIssues: QcIssue[] = [...base.report.issues, ...extraIssues].map((issue) => {
    const shot = shots[issue.shotIndex];
    const frame = issue.frame ?? shot?.startFrame ?? 0;
    const timestampSec =
      issue.timestampSec !== undefined ? issue.timestampSec : Number((frame / fps).toFixed(2));
    const autoFixable =
      issue.autoFixable ??
      (issue.code === 'TERRAIN_CLIPPING' ||
        issue.code === 'FROZEN_SHOT' ||
        issue.code === 'REPETITIVE_FRAMING' ||
        issue.code === 'OBSTACLE_COLLISION' ||
        issue.code === 'HEAD_CUTOFF' ||
        issue.code === 'LIP_SYNC_NARRATOR_VIOLATION');
    return {
      ...issue,
      frame,
      timestampSec,
      sceneIndex: issue.sceneIndex ?? issue.shotIndex,
      autoFixable,
    };
  });

  const blockingErrorCount = enrichedIssues.filter(
    (i) => i.severity === 'error' && !i.cartoonExaggeration
  ).length;
  const warningCount = enrichedIssues.filter((i) => i.severity === 'warning').length;
  const infoCount = enrichedIssues.filter((i) => i.severity === 'info').length;

  const categories = (['scene', 'camera', 'animation', 'video'] as const).map((cat) => {
    const catIssues = enrichedIssues.filter((i) => i.category === cat);
    const errCount = catIssues.filter((i) => i.severity === 'error' && !i.cartoonExaggeration).length;
    const warnCount = catIssues.filter((i) => i.severity === 'warning').length;
    const infCount = catIssues.filter((i) => i.severity === 'info').length;
    return {
      category: cat,
      passed: errCount === 0,
      errorCount: errCount,
      warningCount: warnCount,
      infoCount: infCount,
    };
  });

  const finalReport: QcValidationReport = {
    ...base.report,
    passed: blockingErrorCount === 0,
    blockingErrorCount,
    warningCount,
    infoCount,
    categories,
    issues: enrichedIssues,
  };

  project.qcReport = finalReport;
  await saveProject(project);
  return { report: finalReport, project };
}
