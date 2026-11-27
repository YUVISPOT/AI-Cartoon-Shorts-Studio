import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createDefaultAgentAssignments } from '../src/shared/agents';
import type { Project } from '../src/shared/types';
import { approveProjectQcOverride, inspectProjectRenderAndQc, isExportAllowedByQc } from './renderer';
import {
  appendRenderHistory,
  createProjectVersion,
  deleteProject,
  listProjectVersions,
  restoreProjectVersion,
  saveProject,
} from './storage';

const TEST_PROJECT_ID = `test-vc-qc-${Date.now().toString(36)}`;

function makeSampleProject(): Project {
  const now = new Date().toISOString();
  return {
    id: TEST_PROJECT_ID,
    title: 'Version & QC Test Project',
    genre: 'Comedy',
    targetDurationSec: 6,
    createdAt: now,
    updatedAt: now,
    stage: 5,
    selectedIdea: null,
    ideas: [],
    script: 'Hero waves on stage.',
    scriptApproved: true,
    visualPlanSummary: 'Simple clean town square scene.',
    audio: {
      mode: 'tts',
      voiceName: 'Charon',
      voiceStyle: 'Crisp',
      musicEnabled: false,
      sfxEnabled: false,
      musicMood: 'brass_parade',
      hasVoiceAudio: false,
      hasMixedAudio: false,
    },
    timing: null,
    shotPlan: {
      biome: 'town_square',
      fps: 30,
      totalFrames: 90,
      twistFrame: 45,
      musicMood: 'brass_parade',
      characters: [
        { id: 'hero', name: 'Hero', role: 'Lead', seed: 1, outfitKey: 'hero', outfit: { jacket: '#2563eb' } },
        { id: 'pal', name: 'Pal', role: 'Friend', seed: 2, outfitKey: 'pal', outfit: { jacket: '#16a34a' } },
      ],
      shots: [
        {
          id: 's0',
          index: 0,
          title: 'Town Plaza',
          startFrame: 0,
          endFrame: 90,
          narration: 'Hero stands cleanly in town plaza.',
          sceneDescription: 'Town plaza wide shot.',
          environment: 'town_square',
          lighting: 'day',
          cameraAngle: 'medium',
          cameraMovement: 'static',
          camStartPos: [0, 2.2, 22],
          camStartLook: [0, 1.1, 14],
          camEndPos: [0, 2.2, 22],
          camEndLook: [0, 1.1, 14],
          fovStart: 42,
          fovEnd: 42,
          actors: [
            { characterId: 'hero', view: 'front', x: -1.1, z: 14, mode: 'stand', dirX: 0.3, action: 'wave', expression: 'smile' },
            { characterId: 'pal', view: 'front', x: 1.1, z: 14, mode: 'stand', dirX: -0.3, action: 'idle', expression: 'calm' },
          ],
          sceneObjects: [],
          sfxCues: [],
        },
      ],
    },
    agents: createDefaultAgentAssignments(),
    render: {
      state: 'idle',
      stageLabel: 'Not yet rendered',
      progress: 0,
      renderedFrames: 0,
      totalFrames: 90,
      etaSeconds: null,
      resolution: '1080x1920',
      hasContactSheet: false,
      hasVideo: false,
      updatedAt: now,
    },
  };
}

describe('Server Version Control, Render History & QC Gate', () => {
  after(async () => {
    await deleteProject(TEST_PROJECT_ID).catch(() => undefined);
  });

  it('saves, lists, and restores project version snapshots with automatic pre-restore backup', async () => {
    const initial = makeSampleProject();
    await saveProject(initial);

    const v1 = await createProjectVersion(TEST_PROJECT_ID, {
      label: 'Initial Clean Take',
      note: 'Good staging before fountain tweak',
      source: 'manual',
    });
    assert.ok(v1.meta.versionId);

    // Mutate title and overlap actors in current working project
    initial.title = 'Broken Experiment';
    initial.shotPlan!.shots[0].actors[1].x = -1.05;
    await saveProject(initial);

    const restored = await restoreProjectVersion(TEST_PROJECT_ID, v1.meta.versionId);
    assert.equal(restored.title, 'Version & QC Test Project');
    assert.equal(restored.shotPlan?.shots[0].actors[1].x, 1.1);

    const versionsAfter = await listProjectVersions(TEST_PROJECT_ID);
    assert.equal(versionsAfter.length, 2);
    assert.equal(versionsAfter[0].source, 'auto_restore');
  });

  it('records render history and gates export when QC reports blocking errors until director override', async () => {
    const proj = makeSampleProject();
    // Inject blocking overlap error
    proj.shotPlan!.shots[0].actors[1].x = -1.05;
    await saveProject(proj);

    const qcFail = await inspectProjectRenderAndQc(TEST_PROJECT_ID);
    assert.equal(qcFail.report.passed, false);
    assert.ok(qcFail.report.blockingErrorCount >= 1);
    assert.equal(isExportAllowedByQc(qcFail.project), false);

    // Approve override as human director
    const approvedProj = await approveProjectQcOverride(TEST_PROJECT_ID, {
      approvedBy: 'Director',
      reason: 'Intentional tight cartoon huddle',
      issueIds: ['*'],
    });
    assert.equal(isExportAllowedByQc(approvedProj), true);

    const withHistory = await appendRenderHistory(TEST_PROJECT_ID, {
      resolution: '540x960',
      engineLabel: 'WebGL Three.js Test',
      totalFrames: 90,
      durationSec: 3.0,
      videoSizeBytes: 123456,
      qcPassed: false,
    });
    assert.equal(withHistory.renderHistory?.length, 1);
    assert.equal(withHistory.renderHistory?.[0].resolution, '540x960');
  });
});
