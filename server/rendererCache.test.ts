import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  atomicWriteFile,
  computeRenderSignature,
  computeStaleFrames,
  dedupeMidpointFrames,
} from './renderer';
import type { ShotPlan } from '../src/shared/types';

function makePlan(): ShotPlan {
  return {
    biome: 'town_square',
    fps: 30,
    totalFrames: 90,
    twistFrame: 60,
    musicMood: 'brass_parade',
    characters: [
      {
        id: 'char_1',
        name: 'Oliver',
        role: 'Lead',
        seed: 7,
        outfitKey: 'pig',
        outfit: { species: 'pig', jacket: '#3d6ea8', pants: '#2d3546' },
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        title: 'Shot 1',
        startFrame: 0,
        endFrame: 30,
        narration: 'First line.',
        sceneDescription: 'Opening',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'push_in',
        camStartPos: [0, 2, 16],
        camStartLook: [0, 1, 10],
        camEndPos: [0, 2, 14],
        camEndLook: [0, 1, 10],
        fovStart: 40,
        fovEnd: 38,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 12, mode: 'stand', expression: 'calm' }],
        sfxCues: [],
      },
      {
        id: 'shot_2',
        index: 1,
        title: 'Shot 2',
        startFrame: 30,
        endFrame: 60,
        narration: 'Second line.',
        sceneDescription: 'Middle',
        environment: 'town_square',
        lighting: 'day',
        cameraAngle: 'Medium',
        cameraMovement: 'push_in',
        camStartPos: [0, 2, 16],
        camStartLook: [0, 1, 10],
        camEndPos: [0, 2, 14],
        camEndLook: [0, 1, 10],
        fovStart: 40,
        fovEnd: 38,
        actors: [{ characterId: 'char_1', view: 'side', x: 0, z: 12, mode: 'walk', expression: 'smile' }],
        sfxCues: [],
      },
      {
        id: 'shot_3',
        index: 2,
        title: 'Shot 3',
        startFrame: 60,
        endFrame: 90,
        narration: 'Third line.',
        sceneDescription: 'Ending',
        environment: 'town_square',
        lighting: 'golden',
        cameraAngle: 'Wide',
        cameraMovement: 'pull_back',
        camStartPos: [0, 2, 16],
        camStartLook: [0, 1, 10],
        camEndPos: [0, 3, 20],
        camEndLook: [0, 1, 10],
        fovStart: 40,
        fovEnd: 44,
        actors: [{ characterId: 'char_1', view: 'front', x: 0, z: 12, mode: 'stand', expression: 'grin' }],
        sfxCues: [],
      },
    ],
  };
}

test('per-shot cache only invalidates frames in a regenerated or edited scene', () => {
  const planA = makePlan();
  const metaA = computeRenderSignature(planA, null, '1080x1920');

  const planB = makePlan();
  planB.shots[1].lighting = 'night';
  planB.shots[1].actors[0].expression = 'shock';
  const metaB = computeRenderSignature(planB, null, '1080x1920');

  const stale = computeStaleFrames(metaA, metaB);
  assert.deepEqual(stale, Array.from({ length: 30 }, (_, i) => 30 + i));
  assert.ok(!stale.includes(0));
  assert.ok(!stale.includes(29));
  assert.ok(!stale.includes(60));
  assert.ok(!stale.includes(89));
});

test('per-shot cache invalidates all frames when output resolution changes', () => {
  const plan = makePlan();
  const meta1080 = computeRenderSignature(plan, null, '1080x1920');
  const meta540 = computeRenderSignature(plan, null, '540x960');
  const stale = computeStaleFrames(meta1080, meta540);
  assert.equal(stale.length, 90);
});

test('dedupeMidpointFrames groups colliding shot midpoints to prevent concurrent file write races', () => {
  const groups = dedupeMidpointFrames(
    [
      { startFrame: 0, endFrame: 46 }, // mid = 23
      { startFrame: 22, endFrame: 24 }, // mid = 23 (collides!)
      { startFrame: 46, endFrame: 95 }, // mid = 71 -> clamped to 69
    ],
    70
  );
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], { frame: 23, stillIndices: [0, 1] });
  assert.deepEqual(groups[1], { frame: 69, stillIndices: [2] });
});

test('atomicWriteFile writes target content cleanly with no lingering temp files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-cartoon-atomic-'));
  try {
    const outPath = path.join(tmpDir, 'f0023.jpg');
    await atomicWriteFile(outPath, Buffer.from('jpeg-payload-test-1'));
    await atomicWriteFile(outPath, Buffer.from('jpeg-payload-test-2'));
    const contents = await fs.readFile(outPath, 'utf-8');
    assert.equal(contents, 'jpeg-payload-test-2');
    const files = await fs.readdir(tmpDir);
    assert.deepEqual(files, ['f0023.jpg']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
