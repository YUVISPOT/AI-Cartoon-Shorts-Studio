import { CartoonEngine } from './engine/CartoonEngine';
import { drawSubtitleOverlay } from './engine/subtitles';
import { buildSubtitleChunks, captionStyleForPlan, getSubtitleAtFrame } from './shared/timing';
import type { Project } from './shared/types';

declare global {
  interface Window {
    ready?: boolean;
    TOTAL?: number;
    renderFrame?: (f: number) => string;
    sampleFrameStats?: () => import('./engine/frameReview').PixelLumaStats;
    renderError?: string;
  }
}

async function boot() {
  try {
    const params = new URLSearchParams(window.location.search);
    const projectId = params.get('projectId');
    const w = Math.max(270, Number(params.get('w')) || 1080);
    const h = Math.max(480, Number(params.get('h')) || 1920);
    const disableSubtitles = params.get('subtitles') === '0';

    if (!projectId) {
      throw new Error('Missing projectId query parameter');
    }

    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch project ${projectId}: ${res.status}`);
    }
    const project: Project = await res.json();
    if (!project.shotPlan) {
      throw new Error('Project has no shotPlan to render');
    }

    const webglCanvas = document.createElement('canvas');
    const compCanvas = document.createElement('canvas');
    compCanvas.width = w;
    compCanvas.height = h;
    document.body.appendChild(compCanvas);
    const compCtx = compCanvas.getContext('2d', { alpha: false });
    if (!compCtx) {
      throw new Error('Failed to create 2D composite canvas context');
    }

    const fps = project.shotPlan.fps || 30;
    const captionStyle = captionStyleForPlan(project.shotPlan);
    const chunks = buildSubtitleChunks(project.timing, project.shotPlan.shots, fps, captionStyle);
    const engine = new CartoonEngine(webglCanvas, project.shotPlan, w, h, project.timing ?? null);
    await engine.prepareCharacterImages();

    window.TOTAL = project.shotPlan.totalFrames;
    window.renderFrame = (f: number) => {
      const sub = disableSubtitles ? null : getSubtitleAtFrame(chunks, f, fps);
      if (!sub) {
        return engine.renderFrame(f, true);
      }
      engine.renderFrame(f, false);
      compCtx.drawImage(webglCanvas, 0, 0);
      drawSubtitleOverlay(compCtx, sub, w, h, captionStyle);
      return compCanvas.toDataURL('image/jpeg', 0.93);
    };
    window.sampleFrameStats = () => engine.sampleCanvasLumaStats();
    window.ready = true;
  } catch (err) {
    window.renderError = err instanceof Error ? err.message : String(err);
    window.ready = false;
  }
}

boot();
