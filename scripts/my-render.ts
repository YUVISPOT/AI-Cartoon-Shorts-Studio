import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';
import { findChromiumExecutable } from '../server/renderer';
import { buildMyProject } from './my-plan';
import { reviewShotPlanFrames, autoRepairPlanIssues } from '../src/engine/frameReview';

async function main() {
  const out = '/tmp/strip3';
  const project: any = buildMyProject();
  project.shotPlan = autoRepairPlanIssues(project.shotPlan, reviewShotPlanFrames(project.shotPlan, null));
  const plan = project.shotPlan;
  const app = express();
  app.get('/api/projects/my-eiffel', (_q, r) => r.json(project));
  const vite = await createViteServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  app.use(vite.middlewares);
  app.use(async (req, res, next) => {
    if ((req.originalUrl || '/').split('?')[0] === '/render.html') {
      const raw = await fs.readFile(path.resolve('render.html'), 'utf-8');
      res.status(200).setHeader('Content-Type', 'text/html').end(await vite.transformIndexHtml(req.originalUrl, raw));
      return;
    }
    next();
  });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  const W = 270, H = 480;
  const browser = await chromium.launch({ executablePath: await findChromiumExecutable(), headless: true,
    args: ['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-webgl','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE_ERR', m.text().slice(0, 200)); });
    await page.goto(`http://127.0.0.1:${port}/render.html?projectId=my-eiffel&w=${W}&h=${H}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean((window as any).ready || (window as any).renderError), undefined, { timeout: 90000 });
    const err = await page.evaluate(() => (window as any).renderError);
    if (err) throw new Error('boot failed: ' + err);
    const t0 = Date.now();
    for (let i = 0; i < plan.shots.length; i++) {
      const s = plan.shots[i]; const span = s.endFrame - 1 - s.startFrame;
      for (let k = 0; k < 4; k++) {
        const f = Math.round(s.startFrame + (span * k) / 3);
        const data: string = await page.evaluate((fr) => (window as any).renderFrame(fr), f);
        await fs.writeFile(`${out}/s${String(i).padStart(2, '0')}_${k}.jpg`, Buffer.from(data.split(',')[1], 'base64'));
      }
      process.stdout.write(`shot ${i} ok (${((Date.now() - t0) / 1000).toFixed(0)}s)\n`);
    }
  } finally { await browser.close(); server.close(); await vite.close(); }
}
main().catch((e) => { console.error('FAILED', e); process.exit(1); });
