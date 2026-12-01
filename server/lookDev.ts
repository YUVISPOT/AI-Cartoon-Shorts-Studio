import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import type { LookDevBundle, LookDevDeliverable, Project } from '../src/shared/types';
import { canDispatchToServerLocalBridge, renderProjectViaServerLocalBridge } from './blenderBridge';
import { bakeProjectCharacterSpriteSheets } from './characterSpriteSheet';
import { atomicWriteFile, findChromiumExecutable } from './renderer';
import { ensureProjectDirs, getProject, projectPaths, saveProject } from './storage';

interface WebglLookDevSession {
  captureFrame: (frameIdx: number) => Promise<Buffer>;
  close: () => Promise<void>;
}

async function openWebglLookDevSession(
  projectId: string,
  port: number,
  width = 540,
  height = 960
): Promise<WebglLookDevSession> {
  const execPath = await findChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    executablePath: execPath,
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--disable-dev-shm-usage',
      '--no-sandbox',
    ],
  });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(
      `http://127.0.0.1:${port}/render.html?projectId=${encodeURIComponent(projectId)}&w=${width}&h=${height}`,
      { waitUntil: 'domcontentloaded', timeout: 30000 }
    );
    await page.waitForFunction(() => window.ready === true || !!window.renderError, undefined, { timeout: 30000 });
    const renderErr = await page.evaluate(() => window.renderError);
    if (renderErr) throw new Error(renderErr);

    return {
      captureFrame: async (frameIdx: number) => {
        const dataUrl = await page.evaluate((idx) => window.renderFrame!(idx), frameIdx);
        const commaIdx = dataUrl.indexOf(',');
        return Buffer.from(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl, 'base64');
      },
      close: async () => {
        await page.close().catch(() => undefined);
        await browser.close().catch(() => undefined);
      },
    };
  } catch (err) {
    await browser.close().catch(() => undefined);
    throw err;
  }
}

export async function generateLookDevBundle(
  projectId: string,
  port = 3000
): Promise<{ project: Project; bundle: LookDevBundle }> {
  let project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  const initialPlan = project.shotPlan;
  if (!initialPlan?.shots?.length) {
    throw new Error('Generate a Shot Plan before building Look-Dev deliverables.');
  }

  const paths = await ensureProjectDirs(projectId);
  const now = new Date().toISOString();
  const items: LookDevDeliverable[] = [];

  // Deliverables 1, 2, 3: 2D Character Design, Expression, and Pose sheets
  const baked = await bakeProjectCharacterSpriteSheets(projectId, port);
  project = baked.project;
  const plan = project.shotPlan || initialPlan;

  for (const ch of plan.characters) {
    const cardUrls = baked.lookDevCardFiles[ch.id];
    if (!cardUrls) continue;
    items.push(
      {
        id: `ld-char-design-${ch.id}`,
        category: 'character_design',
        title: `${ch.name} — Design Sheet`,
        subtitle: `2D Cartoon turnaround (${ch.outfit?.species || 'human'})`,
        subjectId: ch.id,
        imageUrl: cardUrls.design,
        rendererLabel: 'toon_2d_sheet',
        generatedAt: now,
      },
      {
        id: `ld-char-expr-${ch.id}`,
        category: 'character_expression',
        title: `${ch.name} — Expression Sheet`,
        subtitle: 'Neutral, Smile, Stern, Shock, Talk, Blink',
        subjectId: ch.id,
        imageUrl: cardUrls.expressions,
        rendererLabel: 'toon_2d_sheet',
        generatedAt: now,
      },
      {
        id: `ld-char-pose-${ch.id}`,
        category: 'character_pose',
        title: `${ch.name} — Action & Pose Sheet`,
        subtitle: 'Idle, Walk cycle, Run, Sit, Point, Wave',
        subjectId: ch.id,
        imageUrl: cardUrls.poses,
        rendererLabel: 'toon_2d_sheet',
        generatedAt: now,
      }
    );
  }

  const useBlender = await canDispatchToServerLocalBridge();
  const shots = plan.shots;
  let webglSession: WebglLookDevSession | null = null;
  const getWebglSession = async (): Promise<WebglLookDevSession> => {
    if (!webglSession) {
      webglSession = await openWebglLookDevSession(projectId, port, 540, 960);
    }
    return webglSession;
  };

  // Helpers to render any single frame from the shot plan cleanly via Blender when connected
  // or honestly labeled compositor_preview when Blender is offline.
  const renderLookDevFrame = async (
    frameIdx: number,
    outFileName: string
  ): Promise<{ imageUrl: string; rendererLabel: 'blender' | 'compositor_preview' }> => {
    const destPath = path.join(paths.lookDevDir, outFileName);
    if (useBlender) {
      await renderProjectViaServerLocalBridge(projectId, {
        allowInstrumental: true,
        frameStart: frameIdx,
        frameEnd: frameIdx,
        preserveExisting: true,
        skipMux: true,
        qualityPreset: 'draft',
        resolution: '540x960',
      });
      const renderedFramePath = path.join(paths.framesDir, `f${String(frameIdx).padStart(4, '0')}.jpg`);
      if (fsSync.existsSync(renderedFramePath)) {
        const buf = await fs.readFile(renderedFramePath);
        await atomicWriteFile(destPath, buf);
        return {
          imageUrl: `/api/projects/${encodeURIComponent(projectId)}/lookdev/${encodeURIComponent(outFileName)}`,
          rendererLabel: 'blender',
        };
      }
    }
    const session = await getWebglSession();
    const jpgBuf = await session.captureFrame(frameIdx);
    await atomicWriteFile(destPath, jpgBuf);
    return {
      imageUrl: `/api/projects/${encodeURIComponent(projectId)}/lookdev/${encodeURIComponent(outFileName)}`,
      rendererLabel: 'compositor_preview',
    };
  };

  try {
    // Deliverable 4: Important Prop Previews (match shots that feature key 3D props / vehicles)
    const seenProps = new Set<string>();
    const propList = project.propSpecs?.slice(0, 4) || [];
    for (let i = 0; i < propList.length; i++) {
      const prop = propList[i];
      if (seenProps.has(prop.name.toLowerCase())) continue;
      seenProps.add(prop.name.toLowerCase());
      const matchingShot =
        shots.find((s) =>
          (s.sceneObjects || []).some(
            (o) =>
              o.modelId === prop.modelSpec?.id ||
              (o.label && o.label.toLowerCase().includes(prop.name.toLowerCase()))
          )
        ) || shots[Math.min(i, shots.length - 1)];
      const safePropId = String(prop.id || `prop_${i}`);
      const midFrame = Math.floor((matchingShot.startFrame + matchingShot.endFrame) / 2);
      const rendered = await renderLookDevFrame(midFrame, `prop_${i}_${safePropId.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`);
      items.push({
        id: `ld-prop-${safePropId}`,
        category: 'prop_preview',
        title: `${prop.name || 'Prop'} — 3D Prop Look-Dev`,
        subtitle: `${prop.eraNotes || ''} (${matchingShot.title || 'Shot'})`,
        subjectId: safePropId,
        sceneIndex: matchingShot.index,
        imageUrl: rendered.imageUrl,
        rendererLabel: rendered.rendererLabel,
        generatedAt: now,
      });
    }

    // Deliverable 5: Environment Preview (Establishing Shot lighting & architecture)
    const estShot = shots.find((s) => s.shotType === 'establishing' || s.shotType === 'wide') || shots[0];
    const estFrame = Math.min(estShot.endFrame, estShot.startFrame + Math.floor((estShot.endFrame - estShot.startFrame) * 0.35));
    const envRender = await renderLookDevFrame(estFrame, 'env_establishing.jpg');
    const safeBiome = String(plan?.biome || 'town_square');
    items.push({
      id: `ld-env-${safeBiome}`,
      category: 'environment_preview',
      title: `${plan?.customEnvironment?.title || safeBiome.replace(/_/g, ' ')} — Environment Look-Dev`,
      subtitle: `${estShot.lighting || 'Cinematic'} lighting · 3D architectural stage`,
      sceneIndex: estShot.index,
      imageUrl: envRender.imageUrl,
      rendererLabel: envRender.rendererLabel,
      generatedAt: now,
    });

    // Deliverable 6: One Look-Dev render for EVERY scene using planned camera, lighting, 3D env & 2D sprites
    for (let idx = 0; idx < shots.length; idx++) {
      const shot = shots[idx];
      const midFrame = Math.floor((shot.startFrame + shot.endFrame) / 2);
      const rendered = await renderLookDevFrame(midFrame, `scene_${String(idx).padStart(3, '0')}.jpg`);
      items.push({
        id: `ld-scene-${idx}`,
        category: 'scene_lookdev',
        title: `Scene ${idx + 1}: ${shot.title}`,
        subtitle: `${shot.shotType || 'medium'} · ${shot.cameraMovement} · ${shot.lighting}`,
        sceneIndex: idx,
        imageUrl: rendered.imageUrl,
        rendererLabel: rendered.rendererLabel,
        generatedAt: now,
      });
    }
  } finally {
    if (webglSession) {
      await (webglSession as WebglLookDevSession).close();
    }
  }

  const existingBundle = project.lookDev;
  const bundle: LookDevBundle = {
    generatedAt: now,
    status: existingBundle?.status === 'approved' ? 'pending' : 'pending',
    approvedSceneIndices: [],
    items,
  };

  project = (await getProject(projectId)) || project;
  project.lookDev = bundle;
  project.stage = Math.max(project.stage || 1, 5);
  await saveProject(project);
  return { project, bundle };
}

export async function approveLookDevBundle(
  projectId: string,
  action: 'approve' | 'reject',
  reason?: string
): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.lookDev) {
    throw new Error('Generate Look-Dev previews before approving.');
  }
  const allSceneIndices = (project.shotPlan?.shots || []).map((_, idx) => idx);
  project.lookDev = {
    ...project.lookDev,
    status: action === 'approve' ? 'approved' : 'rejected',
    approvedAt: action === 'approve' ? new Date().toISOString() : undefined,
    rejectedReason: action === 'reject' ? reason?.trim() || 'Requested style or framing revisions.' : undefined,
    approvedSceneIndices: action === 'approve' ? allSceneIndices : [],
  };
  await saveProject(project);
  return project;
}

export async function approveSceneLookDev(
  projectId: string,
  sceneIndex: number,
  approved = true
): Promise<Project> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  if (!project.lookDev) {
    project.lookDev = {
      generatedAt: new Date().toISOString(),
      status: 'pending',
      approvedSceneIndices: [],
      items: [],
    };
  }
  const set = new Set(project.lookDev.approvedSceneIndices || []);
  if (approved) set.add(sceneIndex);
  else set.delete(sceneIndex);
  project.lookDev = {
    ...project.lookDev,
    approvedSceneIndices: Array.from(set).sort((a, b) => a - b),
  };
  await saveProject(project);
  return project;
}

export function resolveLookDevAssetPath(projectId: string, fileName: string): string {
  const safe = path.basename(fileName);
  return path.join(projectPaths(projectId).lookDevDir, safe);
}
