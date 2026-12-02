import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';
import { findChromiumExecutable } from '../server/renderer';
import {
  getActorWorldHeight,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  resolveStoryShotType,
  type Vec3,
} from '../src/engine/cameraDirector';
import { validateCameraFraming } from '../src/engine/qcValidators';
import { compileShotPlanFrameForShotIndex } from '../src/engine/storyCompiler';
import { groundAt } from '../src/engine/terrain';
import { createMountainManDemoProject } from '../src/shared/demoProject';

async function main() {
  const outDir = path.resolve(process.cwd(), 'data', 'check-mountain-man');
  await fs.mkdir(outDir, { recursive: true });

  const project = createMountainManDemoProject();
  const plan = project.shotPlan!;
  const fps = plan.fps || 30;
  const aspect = 270 / 480;

  const app = express();
  app.get('/api/projects/demo-mountain-man', (_req, res) => {
    res.json(project);
  });

  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
  });
  app.use(vite.middlewares);
  app.use(async (req, res, next) => {
    const cleanUrl = (req.originalUrl || '/').split('?')[0];
    if (cleanUrl === '/render.html' || cleanUrl === '/render') {
      try {
        const htmlPath = path.resolve(process.cwd(), 'render.html');
        const raw = await fs.readFile(htmlPath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, raw);
        res.status(200).setHeader('Content-Type', 'text/html').end(transformed);
        return;
      } catch (err) {
        next(err);
        return;
      }
    }
    next();
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const renderUrl = `http://127.0.0.1:${port}/render.html?projectId=demo-mountain-man&w=270&h=480&format=png`;

  const executablePath = await findChromiumExecutable();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  });

  try {
    const page = await browser.newPage({ viewport: { width: 270, height: 480 } });
    await page.goto(renderUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => Boolean(window.ready || window.renderError), undefined, {
      timeout: 30000,
    });
    const renderErr = await page.evaluate(() => window.renderError);
    if (renderErr) {
      throw new Error(`render.html failed to boot: ${renderErr}`);
    }

    const camIssues = validateCameraFraming(plan, aspect);
    console.log(`Rendering ${plan.shots.length} Mountain Man first frames (270x480 PNG) -> ${outDir}\n`);
    console.log(
      'Shot | ID         | Frame | Type         | ActorH% | HorizonY | WallCov% | Validator | PNG'
    );
    console.log(
      '-----+------------+-------+--------------+---------+----------+----------+-----------+----------------------------------------'
    );

    for (let i = 0; i < plan.shots.length; i++) {
      const shot = plan.shots[i];
      const f = shot.startFrame;
      const shotType = resolveStoryShotType(shot, plan.dialogue, fps);
      const state = compileShotPlanFrameForShotIndex(plan, i, f, project.timing);
      const biome = state.biome;
      const terrP = state.world.progress;

      const primary =
        state.actors.find((x) => {
          const base = String(x?.id || '').replace(/_\d+$/, '');
          return (
            base === shot.speakerId ||
            x?.id === shot.speakerId ||
            base === shot.followActorId ||
            x?.id === shot.followActorId
          );
        }) || state.actors.find((x) => x.visible !== false && !String(x.id || '').includes('crowd_'));

      let actorHeightPct = '  N/A  ';
      let focusGroundY = groundAt(state.cam.look[0], state.cam.look[2], terrP, biome);

      if (primary && primary.visible !== false) {
        const gy = groundAt(primary.pos[0], primary.pos[1], terrP, biome);
        focusGroundY = gy;
        const h = getActorWorldHeight(
          primary.outfit?.species as string | undefined,
          primary.opts?.mode as string | undefined,
          primary.outfit?.build as string | undefined,
          primary.scale ?? 1
        );
        const box = projectActorScreenBox({
          id: primary.id,
          x: primary.pos[0],
          groundY: primary.y ?? gy,
          z: primary.pos[1],
          height: h,
          camPos: state.cam.pos as Vec3,
          camLook: state.cam.look as Vec3,
          fovDeg: state.cam.fov,
          aspect,
          rollDeg: state.cam.roll || 0,
          isPrimary: true,
          isFocal: true,
        });
        actorHeightPct = `${(box.heightFraction * 100).toFixed(1)}%`.padStart(7);
      }

      const metrics = measureShotHorizonAndWall({
        camPos: state.cam.pos as Vec3,
        camLook: state.cam.look as Vec3,
        fovDeg: state.cam.fov,
        aspect,
        biome,
        terrP,
        focusGroundY,
        sceneObjects: state.sceneObjects || shot.sceneObjects,
      });

      const dataUrl = await page.evaluate((frameIdx: number) => window.renderFrame!(frameIdx), f);
      const base64 = dataUrl.split(',')[1] || '';
      const pngName = `shot_${String(i).padStart(2, '0')}_${shot.id}_f${String(f).padStart(4, '0')}.png`;
      const pngPath = path.join(outDir, pngName);
      await fs.writeFile(pngPath, Buffer.from(base64, 'base64'));

      const shotErrs = camIssues
        .filter((iss) => iss.shotIndex === i && iss.severity === 'error')
        .map((iss) => iss.code);
      const valLabel = shotErrs.length ? shotErrs.join(',') : 'PASS';

      console.log(
        `${String(i).padStart(4)} | ${shot.id.padEnd(10)} | ${String(f).padStart(5)} | ${shotType.padEnd(12)} | ${actorHeightPct} | ${metrics.horizonScreenY.toFixed(2).padStart(8)} | ${(metrics.wallCoverageFraction * 100).toFixed(1).padStart(7)}% | ${valLabel.padEnd(9)} | ${path.relative(process.cwd(), pngPath)}`
      );
    }
  } finally {
    await browser.close();
    await vite.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
