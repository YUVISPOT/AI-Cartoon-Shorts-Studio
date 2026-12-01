import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import {
  SPRITE_CELL_HEIGHT,
  SPRITE_CELL_WIDTH,
  SPRITE_SHEET_CELLS,
  SPRITE_SHEET_COLS,
  SPRITE_SHEET_ROWS,
} from '../src/shared/pipeline';
import type { CharacterDef, CharacterSpriteSheetMeta, Project } from '../src/shared/types';
import { ensureProjectDirs, getProject, projectPaths, saveProject } from './storage';
import { atomicWriteFile, findChromiumExecutable } from './renderer';

function decodePngDataUrl(dataUrl: string): Buffer {
  const idx = dataUrl.indexOf(',');
  const raw = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  return Buffer.from(raw, 'base64');
}

function getEffectivePort(): number {
  const port = Number(process.env.PORT || 3000);
  return Number.isFinite(port) && port > 0 ? port : 3000;
}

export async function bakeProjectCharacterSpriteSheets(
  projectId: string,
  port = getEffectivePort()
): Promise<{
  project: Project;
  spriteSheets: Record<string, CharacterSpriteSheetMeta>;
  lookDevCardFiles: Record<string, { design: string; expressions: string; poses: string }>;
}> {
  const project = await getProject(projectId);
  if (!project) throw new Error('Project not found');
  const characters: CharacterDef[] = project.shotPlan?.characters || [];
  if (!characters.length) {
    return { project, spriteSheets: project.spriteSheets || {}, lookDevCardFiles: {} };
  }

  const paths = await ensureProjectDirs(projectId);
  const spritesDir = paths.spritesDir;
  const lookDevDir = paths.lookDevDir;
  await fs.mkdir(spritesDir, { recursive: true });
  await fs.mkdir(lookDevDir, { recursive: true });

  const outlinePx =
    project.styleBible?.outlineWeightPx ??
    project.artDirectionLock?.outlinePx ??
    3;

  const execPath = await findChromiumExecutable();
  const browser: Browser = await chromium.launch({
    headless: true,
    executablePath: execPath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const spriteSheets: Record<string, CharacterSpriteSheetMeta> = {
    ...(project.spriteSheets || {}),
  };
  const lookDevCardFiles: Record<string, { design: string; expressions: string; poses: string }> = {};

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
    await page.goto(`http://127.0.0.1:${port}/render.html?mode=sprite_sheet`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForFunction(
      () => Boolean(window.ready && window.bakeCharacterSpriteSheet && window.bakeCharacterLookDevCards),
      undefined,
      { timeout: 25000 }
    );

    const now = new Date().toISOString();
    for (let idx = 0; idx < characters.length; idx++) {
      const ch = characters[idx];
      const chId = String(ch?.id || ch?.name || `char_${idx}`).trim();
      const safeId = chId.replace(/[^a-zA-Z0-9_-]/g, '_') || `char_${idx}`;
      const sheetFile = `${safeId}_sheet.png`;
      const sheetDataUrl = await page.evaluate(
        ({ outfit, seed, outline, name }) => {
          return window.bakeCharacterSpriteSheet!(outfit, {
            seed,
            outlinePx: outline,
            characterName: name,
          });
        },
        { outfit: ch?.outfit || {}, seed: ch?.seed || 3, outline: outlinePx, name: ch?.name || chId }
      );
      await atomicWriteFile(path.join(spritesDir, sheetFile), decodePngDataUrl(sheetDataUrl));

      const cards = await page.evaluate(
        ({ outfit, seed, outline, name }) => {
          return window.bakeCharacterLookDevCards!(outfit, {
            seed,
            outlinePx: outline,
            characterName: name,
          });
        },
        { outfit: ch?.outfit || {}, seed: ch?.seed || 3, outline: outlinePx, name: ch?.name || chId }
      );

      const designFile = `char_${safeId}_design.png`;
      const exprFile = `char_${safeId}_expressions.png`;
      const poseFile = `char_${safeId}_poses.png`;
      await atomicWriteFile(path.join(lookDevDir, designFile), decodePngDataUrl(cards.design));
      await atomicWriteFile(path.join(lookDevDir, exprFile), decodePngDataUrl(cards.expressions));
      await atomicWriteFile(path.join(lookDevDir, poseFile), decodePngDataUrl(cards.poses));

      lookDevCardFiles[chId] = {
        design: `/api/projects/${encodeURIComponent(projectId)}/lookdev/${encodeURIComponent(designFile)}`,
        expressions: `/api/projects/${encodeURIComponent(projectId)}/lookdev/${encodeURIComponent(exprFile)}`,
        poses: `/api/projects/${encodeURIComponent(projectId)}/lookdev/${encodeURIComponent(poseFile)}`,
      };

      spriteSheets[chId] = {
        characterId: chId,
        characterName: ch?.name || chId,
        cols: SPRITE_SHEET_COLS,
        rows: SPRITE_SHEET_ROWS,
        cellWidth: SPRITE_CELL_WIDTH,
        cellHeight: SPRITE_CELL_HEIGHT,
        width: SPRITE_SHEET_COLS * SPRITE_CELL_WIDTH,
        height: SPRITE_SHEET_ROWS * SPRITE_CELL_HEIGHT,
        sheetUrl: `/api/projects/${encodeURIComponent(projectId)}/sprites/${encodeURIComponent(sheetFile)}`,
        localFileName: sheetFile,
        cells: SPRITE_SHEET_CELLS,
        generatedAt: now,
      };
    }
  } finally {
    await browser.close().catch(() => undefined);
  }

  const latest = (await getProject(projectId)) || project;
  latest.spriteSheets = spriteSheets;
  if (latest.characterBible?.length) {
    latest.characterBible = latest.characterBible.map((entry) => ({
      ...entry,
      spriteSheetUrl: spriteSheets[entry.characterId]?.sheetUrl || entry.spriteSheetUrl,
      spriteSheetAssetId: spriteSheets[entry.characterId]?.localFileName || entry.spriteSheetAssetId,
    }));
  }
  await saveProject(latest);
  return { project: latest, spriteSheets, lookDevCardFiles };
}

export async function loadSpriteSheetPngBase64Map(
  projectId: string,
  characters: CharacterDef[]
): Promise<Record<string, { fileName: string; pngBase64: string }>> {
  const paths = projectPaths(projectId);
  const spritesDir = paths.spritesDir;
  const out: Record<string, { fileName: string; pngBase64: string }> = {};
  for (let idx = 0; idx < (characters || []).length; idx++) {
    const ch = characters[idx];
    const chId = String(ch?.id || ch?.name || `char_${idx}`).trim();
    const safeId = chId.replace(/[^a-zA-Z0-9_-]/g, '_') || `char_${idx}`;
    const fileName = `${safeId}_sheet.png`;
    const full = path.join(spritesDir, fileName);
    if (fsSync.existsSync(full)) {
      const buf = await fs.readFile(full);
      out[chId] = { fileName, pngBase64: buf.toString('base64') };
      if (ch?.id) {
        out[ch.id] = { fileName, pngBase64: buf.toString('base64') };
      }
    }
  }
  return out;
}
