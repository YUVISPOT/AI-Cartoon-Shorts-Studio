import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runLayerADeterministicChecks } from '../src/engine/previewQaLayerA.ts';
import { applyQaFixActions } from '../src/engine/previewQaFixer.ts';
import { createMountainManDemoProject } from '../src/shared/demoProject.ts';
import type { Project, ShotPlan } from '../src/shared/types.ts';
import {
  applyReferenceOutfitToCharacterInProject,
  attachMediaAssetToProject,
  attachPlateToShotInProject,
  attachPropTextureToShotInProject,
  editReferencePhotoAndExtractOutfit,
  generateToonImageAsset,
  getImageModelId,
  renderProceduralToonPngBuffer,
} from './imageGen.ts';

function pngInlineResponse(roleSeed: 'background_plate' | 'prop_texture' | 'cartoon_reference' = 'background_plate') {
  const png = renderProceduralToonPngBuffer({
    role: roleSeed,
    aspectRatio: roleSeed === 'cartoon_reference' ? '1:1' : '16:9',
    seedText: 'mock-nano-banana',
  });
  return {
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: {
                mimeType: 'image/png',
                data: png.toString('base64'),
              },
            },
          ],
        },
      },
    ],
  };
}

function makeTempProject(): Project {
  const p = createMountainManDemoProject();
  p.id = 'proj-image-test';
  p.audio = {
    ...p.audio,
    mode: 'tts',
    hasVoiceAudio: true,
  };
  return p;
}

test('getImageModelId reads GEMINI_IMAGE_MODEL from env with gemini-nano-banana-2.1 default', () => {
  const prev = process.env.GEMINI_IMAGE_MODEL;
  try {
    delete process.env.GEMINI_IMAGE_MODEL;
    assert.equal(getImageModelId(), 'gemini-nano-banana-2.1');
    process.env.GEMINI_IMAGE_MODEL = 'gemini-nano-banana-custom';
    assert.equal(getImageModelId(), 'gemini-nano-banana-custom');
  } finally {
    if (prev === undefined) delete process.env.GEMINI_IMAGE_MODEL;
    else process.env.GEMINI_IMAGE_MODEL = prev;
  }
});

test('Nano Banana 2.1 enforces locked toon_short style prompt, omits responseMimeType, injects shot prop text, and hits disk cache on repeat call', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'img-cache-test-'));
  try {
    const capturedRequests: any[] = [];
    const mockAi = {
      models: {
        generateContent: async (req: any) => {
          capturedRequests.push(req);
          return pngInlineResponse('prop_texture');
        },
      },
    };

    const project = makeTempProject();
    const first = await generateToonImageAsset({
      projectId: project.id,
      role: 'prop_texture',
      label: 'Newspaper Headline',
      description: '1925 Paris street kiosk broadsheet newspaper front page',
      suppliedText: 'EIFFEL TOWER SOLD FOR SCRAP!',
      aspectRatio: '4:3',
      imageSize: '1K',
      shotIndex: 0,
      project,
      cacheDir,
      aiClient: mockAi,
    });

    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].model, getImageModelId());
    assert.equal(capturedRequests[0].config?.imageConfig?.aspectRatio, '4:3');
    assert.equal(capturedRequests[0].config?.imageConfig?.imageSize, '1K');
    assert.equal(capturedRequests[0].config?.responseMimeType, undefined);
    assert.equal(capturedRequests[0].config?.responseSchema, undefined);

    const promptText = String(capturedRequests[0].contents?.parts?.[0]?.text || '');
    assert.match(promptText, /toon_short/i);
    assert.match(promptText, /#241726/);
    assert.match(promptText, /NO photorealistic textures/i);
    assert.match(promptText, /EIFFEL TOWER SOLD FOR SCRAP!/);

    assert.equal(first.asset.cached, false);
    assert.equal(first.asset.fallbackUsed, false);
    assert.equal(first.geminiCalled, true);
    assert.equal(first.budgetUsed, 1);

    // Repeat identical call -> must hit disk cache and avoid a 2nd Gemini call
    const projectAfterFirst = attachMediaAssetToProject(project, first.asset, first.budgetUsed, first.budgetLimit);
    const second = await generateToonImageAsset({
      projectId: project.id,
      role: 'prop_texture',
      label: 'Newspaper Headline',
      description: '1925 Paris street kiosk broadsheet newspaper front page',
      suppliedText: 'EIFFEL TOWER SOLD FOR SCRAP!',
      aspectRatio: '4:3',
      imageSize: '1K',
      shotIndex: 0,
      project: projectAfterFirst,
      cacheDir,
      aiClient: mockAi,
    });

    assert.equal(capturedRequests.length, 1, 'Expected disk cache hit to avoid 2nd Gemini call');
    assert.equal(second.asset.cached, true);
    assert.equal(second.geminiCalled, false);
    assert.equal(second.budgetUsed, 1);

    // Verify background plate prompt prohibits invented text
    await generateToonImageAsset({
      projectId: project.id,
      role: 'background_plate',
      label: 'Paris Boulevard',
      description: 'Historic 1925 Paris cobblestone street facade',
      aspectRatio: '16:9',
      project,
      cacheDir,
      aiClient: mockAi,
    });
    const bgPrompt = String(capturedRequests[1].contents?.parts?.[0]?.text || '');
    assert.match(bgPrompt, /NO people|NO characters/i);
    assert.match(bgPrompt, /strictly NO text/i);
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('Free-tier 429 zero-quota error, missing API key, and exhausted budget all fall back cleanly to valid procedural PNGs', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'img-fallback-test-'));
  try {
    const project = makeTempProject();

    // 1. 429 RESOURCE_EXHAUSTED limit: 0
    const quotaErrorAi = {
      models: {
        generateContent: async () => {
          const err: any = new Error('429 RESOURCE_EXHAUSTED generate_content_free_tier_requests, limit: 0');
          err.status = 429;
          throw err;
        },
      },
    };
    const res429 = await generateToonImageAsset({
      projectId: project.id,
      role: 'youtube_thumbnail',
      label: 'Thumb',
      description: 'Paris heist thumbnail',
      suppliedText: 'THE MAN WHO SOLD THE EIFFEL TOWER',
      project,
      cacheDir,
      aiClient: quotaErrorAi,
    });
    assert.equal(res429.asset.fallbackUsed, true);
    assert.match(res429.asset.fallbackReason || '', /Free-tier quota exhausted/i);
    const buf429 = await fs.readFile(res429.asset.localPath);
    assert.equal(buf429.slice(0, 4).toString('hex'), '89504e47'); // valid PNG magic bytes

    // 2. Missing key / offline fallback
    const resNoKey = await generateToonImageAsset({
      projectId: project.id,
      role: 'title_card',
      label: 'Title Card',
      description: 'Vertical poster',
      suppliedText: 'ACT I',
      project,
      cacheDir,
      disableEnvKey: true,
    });
    assert.equal(resNoKey.asset.fallbackUsed, true);
    assert.equal(resNoKey.geminiCalled, false);
    const bufNoKey = await fs.readFile(resNoKey.asset.localPath);
    assert.equal(bufNoKey.slice(0, 4).toString('hex'), '89504e47');

    // 3. Per-project budget exhaustion stops Gemini calls cleanly
    let calledOnBudget = 0;
    const budgetAi = {
      models: {
        generateContent: async () => {
          calledOnBudget++;
          return pngInlineResponse('background_plate');
        },
      },
    };
    const maxedProject: Project = {
      ...project,
      geminiBudgets: { imageGenCalls: 2, imageGenLimit: 2 },
    };
    const resBudget = await generateToonImageAsset({
      projectId: project.id,
      role: 'sky_texture',
      label: 'Sky',
      description: 'Golden dusk skyline',
      project: maxedProject,
      cacheDir,
      aiClient: budgetAi,
    });
    assert.equal(calledOnBudget, 0);
    assert.equal(resBudget.asset.fallbackUsed, true);
    assert.match(resBudget.asset.fallbackReason || '', /budget reached/i);
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('Reference photo upload edits to cartoon_reference, extracts CharacterOutfit fields, keeps vector actor renderer, and leaves narration/timing untouched', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'img-refedit-test-'));
  try {
    const project = makeTempProject();
    const targetChar = project.shotPlan!.characters[0];
    const beforeNarration = project.shotPlan!.shots.map((s) => s.narration);
    const beforeTiming = project.shotPlan!.shots.map((s) => [s.startFrame, s.endFrame]);
    const beforeAudio = JSON.stringify(project.audio);

    const mockPhoto = renderProceduralToonPngBuffer({
      role: 'cartoon_reference',
      aspectRatio: '1:1',
      seedText: 'uploaded-photo',
    });

    const seenModels: string[] = [];
    const mockAi = {
      models: {
        generateContent: async (req: any) => {
          seenModels.push(req.model);
          if (req.config?.imageConfig) {
            return pngInlineResponse('cartoon_reference');
          }
          return {
            text: JSON.stringify({
              jacket: '#1e3a5f',
              top: '#f8fafc',
              pants: '#334155',
              hair: '#2a1b12',
              skin: '#f1c29d',
              hat: 'fedora',
              glasses: 'round',
              moustache: true,
              beard: false,
              visualDescription: '1925 Paris con man in navy double-breasted suit, gray fedora, and round spectacles',
            }),
          };
        },
      },
    };

    const editRes = await editReferencePhotoAndExtractOutfit({
      projectId: project.id,
      imageBuffer: mockPhoto,
      mimeType: 'image/png',
      mode: 'outfit',
      notes: '1925 navy coat with fedora and glasses',
      character: targetChar,
      project,
      cacheDir,
      aiClient: mockAi,
    });

    assert.equal(editRes.characterRenderMode, 'vector');
    assert.equal(editRes.extractedOutfit.jacket, '#1e3a5f');
    assert.equal(editRes.extractedOutfit.hat, 'fedora');
    assert.equal(editRes.extractedOutfit.glasses, 'round');
    assert.equal(editRes.extractedOutfit.moustache, '#2a1b12');
    assert.equal(editRes.asset.fallbackUsed, false);

    let updated = applyReferenceOutfitToCharacterInProject(project, targetChar.id, editRes);
    const updatedChar = updated.shotPlan!.characters.find((c) => c.id === targetChar.id)!;
    assert.equal(updatedChar.characterRenderMode, 'vector', 'Vector toon actor must remain the renderer');
    assert.equal(updated.shotPlan!.characterRenderMode, 'vector');
    assert.equal(updatedChar.outfit.jacket, '#1e3a5f');
    assert.equal(updatedChar.outfit.hat, 'fedora');
    assert.ok(updatedChar.cartoonReferenceUrl);

    // Attaching plate & prop texture must preserve narration, timing, and audio
    const plate = await generateToonImageAsset({
      projectId: project.id,
      role: 'background_plate',
      label: 'Shot 1 Plate',
      description: '1925 Paris avenue backdrop',
      project: updated,
      cacheDir,
      disableEnvKey: true,
    });
    updated = attachPlateToShotInProject(updated, 0, plate.asset, 'background_plate');
    updated = attachPropTextureToShotInProject(updated, 0, plate.asset, undefined, 'newspaper');

    assert.deepEqual(
      updated.shotPlan!.shots.map((s) => s.narration),
      beforeNarration
    );
    assert.deepEqual(
      updated.shotPlan!.shots.map((s) => [s.startFrame, s.endFrame]),
      beforeTiming
    );
    assert.equal(JSON.stringify(updated.audio), beforeAudio);
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('Preview QA Layer A flags a background_plate that covers the primary actor and Preview QA Fixer moves it clear behind the actor', () => {
  const project = makeTempProject();
  const basePlan: ShotPlan = structuredClone(project.shotPlan!);
  basePlan.usesMountainManDemo = false;
  const shot0 = basePlan.shots[0];
  const actor = shot0.actors[0];
  const plateX = Number((actor.x * 0.7 + shot0.camStartPos[0] * 0.3).toFixed(2));
  const plateZ = Number((actor.z * 0.7 + shot0.camStartPos[2] * 0.3).toFixed(2));
  const rotY = Number(Math.atan2(shot0.camStartPos[0] - plateX, shot0.camStartPos[2] - plateZ).toFixed(3));

  // Put a background_plate directly IN FRONT OF the primary actor so it covers actor & face
  shot0.sceneObjects = [
    ...(shot0.sceneObjects || []),
    {
      id: 'occluding_plate_0',
      kind: 'background_plate',
      label: 'Occluding Backdrop',
      imageUrl: '/api/projects/demo/media/plate/file',
      plateAspect: '16:9',
      x: plateX,
      z: plateZ, // directly between camera and actor!
      rotY,
      scale: 1,
    },
  ];

  const reportBefore = runLayerADeterministicChecks(basePlan, { timing: project.timing });
  const plateIssue = reportBefore.issues.find(
    (iss) => iss.shotIndex === 0 && iss.code === 'PLATE_COVERS_ACTOR'
  );
  assert.ok(plateIssue, `Expected Layer A to flag PLATE_COVERS_ACTOR when plate covers actor, got: ${JSON.stringify(reportBefore.issues.map((i) => i.code))}`);
  assert.equal(plateIssue.fixAction.type, 'object.move');

  const fixed = applyQaFixActions(basePlan, [plateIssue.fixAction]);
  assert.equal(fixed.appliedActions.length, 1);

  const reportAfter = runLayerADeterministicChecks(fixed.plan, { timing: project.timing });
  const remainingPlateIssues = reportAfter.issues.filter(
    (iss) => iss.shotIndex === 0 && iss.code === 'PLATE_COVERS_ACTOR'
  );
  assert.equal(
    remainingPlateIssues.length,
    0,
    `Expected PLATE_COVERS_ACTOR to be resolved after object.move behind actor, remaining: ${JSON.stringify(remainingPlateIssues)}`
  );
});
