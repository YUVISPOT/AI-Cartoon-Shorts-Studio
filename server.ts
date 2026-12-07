import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { CHARACTER_CATALOG } from './src/engine/cast';
import {
  createDefaultAgentAssignments,
  isAgentRoleId,
  mergeAgentAssignmentUpdate,
  normalizeAgentAssignments,
  resolveDefaultEnvironmentArtSpec,
  resolveDefaultTextureLightingSpec,
} from './src/shared/agents';
import { createMountainManDemoProject, createPigWarDemoProject } from './src/shared/demoProject';
import { validateBridgeTextAsset } from './src/shared/bridgeAssetValidation';
import { normalizeFrameStep } from './src/shared/renderSpeed';
import { buildSubtitleChunks, generateSrt } from './src/shared/timing';
import type {
  AgentAssignment,
  AgentRoleId,
  BlenderResolution,
  EnvironmentBiome,
  Project,
  ShotPlan,
  StoryIdea,
} from './src/shared/types';
import { orchestrateShotPlanAgents, runAgentSpecialist } from './server/agents';
import { analyzeVoiceTiming, buildProjectAudio } from './server/audioSynth';
import { regenerateCharacterBibleEntry, syncCharacterBibleWithPlan } from './server/characterModels';
import { bakeProjectCharacterSpriteSheets } from './server/characterSpriteSheet';
import {
  ELEVENLABS_VOICES,
  generateElevenLabsNarration,
  isElevenLabsConfigured,
  listElevenLabsVoices,
} from './server/elevenlabs';
import {
  formatGeminiAuthError,
  generateIdeas,
  generateScript,
  generateTtsNarration,
  isAuthError,
  isRateLimitError,
  isTransientUnavailableError,
  isZeroQuotaError,
  regenerateSingleShot,
} from './server/gemini';
import { approveLookDevBundle, approveSceneLookDev, generateLookDevBundle, resolveLookDevAssetPath } from './server/lookDev';
import {
  inspectSingleSceneQc,
  isAutonomousQcRunning,
  manuallyApproveScene,
  regenerateAndVerifySingleScene,
  runAutonomousVideoQc,
  setSceneManualLock,
  startAutonomousVideoQcBackground,
} from './server/autonomousQcLoop';
import { runProductionPipeline } from './server/pipelineOrchestrator';
import { runExtendedVisualQa } from './server/qaAgent';
import { runPreviewQaLoop, submitHumanQaFeedbackAndContinue } from './server/previewQaLoop';
import { loadQaLessons } from './server/qaLessons';
import {
  acceptGeneratedPropInProject,
  applyGeneratedPropToProject,
  generateDeclarativeProp,
} from './server/propGenerator';
import {
  applyReferenceOutfitToCharacterInProject,
  attachMediaAssetToProject,
  attachPlateToShotInProject,
  attachPropTextureToShotInProject,
  editReferencePhotoAndExtractOutfit,
  generateToonImageAsset,
  getMediaAssetFilePath,
} from './server/imageGen';
import { analyzeAndPlanProject, buildDeterministicShotPlan, runScriptResearch } from './server/research';
import { dictateFeedbackAudio, runProjectAudioQa } from './server/transcribe';
import { analyzeStyleBibleFromUpload, createDefaultStyleBible } from './server/styleBible';
import { createDefaultArtDirectionLock, deriveEnvironmentBlueprints } from './src/engine/scriptAnalysis';
import {
  harmonizeEnvironmentSpec,
  harmonizeProceduralModel,
  synthesizeProceduralModel,
} from './src/engine/procedural3d';
import {
  buildAssetManifest,
  buildMasterTimeline,
  computeElevenStageSummary,
  diffSceneCache,
  exportTimingsJson,
  parseTimingsJson,
} from './src/shared/pipeline';

function httpStatusForError(err: unknown): number {
  const explicitStatus = (err as { status?: number } | null)?.status;
  if (typeof explicitStatus === 'number' && explicitStatus >= 400 && explicitStatus < 600) {
    return explicitStatus;
  }
  if (isRateLimitError(err)) return 429;
  if (isTransientUnavailableError(err)) return 503;
  if (isAuthError(err)) return formatGeminiAuthError(err).status ?? 401;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY is not configured')) return 400;
  return 500;
}
import {
  approveProjectQcOverride,
  cancelAndWaitForJob,
  cancelRenderJob,
  clearProjectDeletionFlag,
  generateContactSheet,
  isExportAllowedByQc,
  isJobRunning,
  regenerateDirtyScenes,
  runProjectFrameReview,
  startAutoProduceJob,
  startContactSheetJob,
  startLocalBlenderRenderJob,
  startRenderJob,
  updateRenderStatus,
} from './server/renderer';
import {
  generateOrReuseSpriteAsset,
  getAssetFilePath,
  initAssetLibraryCache,
  listCachedAssets,
  regenerateSpriteAsset,
} from './server/spriteGen';

dotenv.config({ path: '.env.local' });
dotenv.config();
import {
  buildBlenderSceneManifest,
  buildOfflineBlenderKitZip,
  cancelBlenderJobsForProject,
  claimNextBlenderJob,
  generateBridgeToken,
  getBlenderJob,
  getBlenderWorkerScript,
  getBridgeStatus,
  getLocalBridgeServerState,
  ingestBlenderFramesZip,
  ingestBlenderMp4Upload,
  pairLocalBridgeFromServer,
  queueBlenderJob,
  recordWorkerHeartbeat,
  revokeBridgeToken,
  testLocalBridgeConnection,
  unpairLocalBridgeFromServer,
  updateBlenderJobProgress,
  updateLocalBlenderSettings,
  verifyBridgeToken,
} from './server/blenderBridge';
import { buildViteServerOptions, resolveServerHost, resolveServerPort } from './server/serverConfig';
import {
  detectSystemDependencies,
  getDesktopPackageStatus,
  getSafeDesktopSettings,
  initDesktopConfig,
  isDesktopMode,
  resolveDesktopArtifactPath,
  resolveResourcePath,
  updateDesktopSettings,
} from './server/desktopConfig';
import { getAiClient } from './server/gemini';
import {
  createProjectVersion,
  deleteProject,
  ensureProjectDirs,
  findRawVoiceFile,
  getProject,
  initStorage,
  listProjects,
  listProjectVersions,
  projectPaths,
  restoreProjectVersion,
  saveProject,
} from './server/storage';

const PORT = resolveServerPort();
const HOST = resolveServerHost();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

const blenderUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 250 * 1024 * 1024 },
});

async function requireBlenderWorkerAuth(req: Request, res: Response, next: express.NextFunction) {
  try {
    const auth = req.headers.authorization;
    const ok = await verifyBridgeToken(typeof auth === 'string' ? auth : undefined);
    if (!ok) {
      console.warn(`[blender-api] Unauthorized ${req.method} ${req.originalUrl}`);
      return res.status(401).json({ error: 'Invalid or missing Blender bridge Bearer token.' });
    }
    next();
  } catch (err) {
    next(err);
  }
}

function paramId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

function createBlankProject(params: {
  title?: string;
  genre?: string;
  targetDurationSec?: number;
  biome?: EnvironmentBiome;
}): Project {
  const now = new Date().toISOString();
  const id = `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dur = Math.max(15, Math.min(90, params.targetDurationSec || 40));
  const biome = params.biome || 'town_square';
  const genre = params.genre?.trim() || 'Historical & Folklore';
  const artDirectionLock = createDefaultArtDirectionLock(genre, 'day');
  const styleBible = createDefaultStyleBible('toon_short');
  return {
    id,
    title: params.title?.trim() || 'Untitled Cartoon Short',
    genre,
    targetDurationSec: dur,
    createdAt: now,
    updatedAt: now,
    stage: 1,
    selectedIdea: null,
    ideas: [],
    script: '',
    scriptApproved: false,
    visualPlanSummary: '',
    styleBible,
    artDirectionLock,
    audio: {
      mode: isElevenLabsConfigured() ? 'elevenlabs' : 'tts',
      voiceName: isElevenLabsConfigured() ? ELEVENLABS_VOICES[0].name : 'Charon',
      voiceStyle: 'Warm, expressive cartoon storyteller with crisp pacing',
      elevenlabsVoiceId: ELEVENLABS_VOICES[0].id,
      elevenlabsModelId: 'eleven_multilingual_v2',
      musicEnabled: true,
      sfxEnabled: true,
      musicMood: biome === 'mountain_village' ? 'folk_march' : biome === 'desert_dunes' ? 'desert_drum' : biome === 'lab_workshop' ? 'workshop_tick' : 'brass_parade',
      hasVoiceAudio: false,
      hasMixedAudio: false,
    },
    timing: null,
    shotPlan: {
      biome,
      fps: 30,
      totalFrames: Math.round(dur * 30),
      twistFrame: Math.round(dur * 17),
      musicMood: biome === 'mountain_village' ? 'folk_march' : 'brass_parade',
      characters: [],
      shots: [],
      artDirectionLock,
      artDirection: {
        environment: resolveDefaultEnvironmentArtSpec(biome),
        texture: resolveDefaultTextureLightingSpec('storybook_painted'),
      },
    },
    agents: createDefaultAgentAssignments(),
    render: {
      state: 'idle',
      stageLabel: 'Not yet rendered',
      progress: 0,
      renderedFrames: 0,
      totalFrames: Math.round(dur * 30),
      etaSeconds: null,
      resolution: '1080x1920',
      hasContactSheet: false,
      hasVideo: false,
      updatedAt: now,
    },
  };
}

export function createStudioApp(options?: { port?: number; portRef?: { current: number } }): express.Express {
  const portRef = options?.portRef ?? { current: options?.port ?? PORT };
  let storageReadyResolved = false;
  const storageReady = initDesktopConfig()
    .then(() => Promise.all([initStorage(), initAssetLibraryCache()]))
    .then(() => {
      storageReadyResolved = true;
    });
  storageReady.catch((err) => {
    console.error('[server] Storage initialization failed:', err);
  });

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.use('/api/blender', (req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      const durationMs = Date.now() - startedAt;
      const workerId =
        typeof req.query.workerId === 'string'
          ? req.query.workerId
          : req.body &&
              typeof req.body === 'object' &&
              !Array.isArray(req.body) &&
              typeof (req.body as Record<string, unknown>).workerId === 'string'
            ? String((req.body as Record<string, unknown>).workerId)
            : undefined;
      const meta = workerId ? ` worker=${workerId}` : '';
      console.log(`[blender-api] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)${meta}`);
    });
    next();
  });

  app.get('/api/health', async (_req, res) => {
    await initDesktopConfig().catch(() => undefined);
    res.json({
      ok: true,
      ready: storageReadyResolved,
      desktopMode: isDesktopMode(),
      port: portRef.current,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      elevenlabsConfigured: isElevenLabsConfigured(),
    });
  });

  app.use('/api', async (req, _res, next) => {
    if (req.path === '/health') return next();
    try {
      await storageReady;
      next();
    } catch (err) {
      next(err);
    }
  });

  // Desktop Settings, Encrypted Key Config & System Dependency Diagnostics
  app.get('/api/desktop/settings', async (_req, res) => {
    try {
      const settings = await getSafeDesktopSettings();
      res.json(settings);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/desktop/settings', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        geminiApiKey?: string;
        clearGeminiApiKey?: boolean;
        elevenlabsApiKey?: string;
        clearElevenlabsApiKey?: boolean;
        blenderPath?: string;
        pythonPath?: string;
        ffmpegPath?: string;
      };
      const settings = await updateDesktopSettings(body);
      res.json({ ok: true, settings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/desktop/settings/test-gemini', async (_req, res) => {
    try {
      await initDesktopConfig();
      const ai = getAiClient();
      const model = process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen';
      await ai.models.get({ model });
      res.json({ ok: true, message: `Gemini API key verified (${model}).` });
    } catch (err) {
      const formatted = isAuthError(err) ? formatGeminiAuthError(err) : err;
      const status = httpStatusForError(formatted);
      res.status(status >= 400 && status < 500 ? status : 400).json({
        ok: false,
        error: formatted instanceof Error ? formatted.message : String(formatted),
      });
    }
  });

  app.get('/api/desktop/dependencies', async (_req, res) => {
    try {
      const report = await detectSystemDependencies();
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/desktop/status', async (_req, res) => {
    try {
      const [settings, dependencies, bridge] = await Promise.all([
        getSafeDesktopSettings(),
        detectSystemDependencies(),
        getLocalBridgeServerState().catch(() => null),
      ]);
      res.json({
        ok: true,
        desktopMode: isDesktopMode(),
        port: portRef.current,
        settings,
        dependencies,
        bridge,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/desktop/package', async (_req, res) => {
    try {
      const pkg = await getDesktopPackageStatus();
      res.json(pkg);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/desktop/download/:kind/chunk', async (req, res) => {
    try {
      const rawKind = String(Array.isArray(req.params.kind) ? req.params.kind[0] : req.params.kind || '').toLowerCase();
      if (rawKind !== 'portable' && rawKind !== 'installer' && rawKind !== 'zip') {
        return res.status(400).json({ error: 'Invalid desktop artifact kind. Expected portable, installer, or zip.' });
      }
      const artifact = await resolveDesktopArtifactPath(rawKind);
      if (!artifact) {
        return res.status(404).json({ error: `Desktop ${rawKind} package has not been built yet.` });
      }
      const stat = await fs.stat(artifact.filePath);
      const totalSize = stat.size;
      const maxChunk = 16 * 1024 * 1024;
      const startRaw = Number(req.query.start ?? 0);
      const endRaw = Number(req.query.end ?? Math.min(totalSize - 1, startRaw + 6 * 1024 * 1024 - 1));
      if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw) || startRaw < 0 || startRaw >= totalSize) {
        return res.status(416).json({ error: 'Requested byte range is out of bounds.' });
      }
      const start = Math.floor(startRaw);
      const end = Math.min(totalSize - 1, Math.max(start, Math.floor(endRaw)), start + maxChunk - 1);
      const chunkLength = end - start + 1;

      res.status(200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(chunkLength));
      res.setHeader('X-Total-Size', String(totalSize));
      res.setHeader('X-Chunk-Start', String(start));
      res.setHeader('X-Chunk-End', String(end));
      res.setHeader('X-File-Name', artifact.filename);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      const stream = fsSync.createReadStream(artifact.filePath, { start, end });
      stream.on('error', (err) => {
        if (!res.headersSent) res.status(500).json({ error: err.message });
        else res.destroy(err);
      });
      stream.pipe(res);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/desktop/download/:kind', async (req, res) => {
    try {
      const rawKind = String(Array.isArray(req.params.kind) ? req.params.kind[0] : req.params.kind || '').toLowerCase();
      if (rawKind !== 'portable' && rawKind !== 'installer' && rawKind !== 'zip') {
        return res.status(400).json({ error: 'Invalid desktop artifact kind. Expected portable, installer, or zip.' });
      }
      const artifact = await resolveDesktopArtifactPath(rawKind);
      if (!artifact) {
        return res.status(404).json({ error: `Desktop ${rawKind} package has not been built yet.` });
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.download(artifact.filePath, artifact.filename);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/desktop/build-ps1', async (_req, res) => {
    try {
      const filePath = resolveResourcePath('build_windows_desktop.ps1');
      if (!fsSync.existsSync(filePath)) {
        return res.status(404).json({ error: 'build_windows_desktop.ps1 not found' });
      }
      const content = await fs.readFile(filePath, 'utf8');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="build_windows_desktop.ps1"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(content);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Reusable Sprite & Visual Asset Library
  app.get('/api/assets', async (_req, res) => {
    try {
      const assets = await listCachedAssets();
      res.json({ assets });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/assets/:id/file', (req, res) => {
    const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const filePath = getAssetFilePath(rawId);
    if (!fsSync.existsSync(filePath)) {
      return res.status(404).json({ error: `Asset file for '${rawId}' not found.` });
    }
    res.sendFile(filePath);
  });

  app.post('/api/assets/generate', async (req, res) => {
    try {
      const { name, category, description, tags, aspectRatio, forceRegenerate } = req.body || {};
      if (!name || !category || !description) {
        return res.status(400).json({ error: 'name, category, and description are required.' });
      }
      const result = await generateOrReuseSpriteAsset({
        name: String(name),
        category,
        description: String(description),
        tags: Array.isArray(tags) ? tags.map(String) : undefined,
        aspectRatio,
        forceRegenerate: Boolean(forceRegenerate),
      });
      res.json(result);
    } catch (err) {
      const formatted = isAuthError(err) ? formatGeminiAuthError(err) : err;
      const msg = formatted instanceof Error ? formatted.message : String(formatted);
      const status = httpStatusForError(formatted);
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/assets/:id/regenerate', async (req, res) => {
    try {
      const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const result = await regenerateSpriteAsset(rawId);
      res.json(result);
    } catch (err) {
      const formatted = isAuthError(err) ? formatGeminiAuthError(err) : err;
      const msg = formatted instanceof Error ? formatted.message : String(formatted);
      const status = msg.includes('not found') ? 404 : httpStatusForError(formatted);
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/elevenlabs/voices', async (_req, res) => {
    try {
      const result = await listElevenLabsVoices();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Projects CRUD
  app.get('/api/projects', async (_req, res) => {
    try {
      const projects = await listProjects();
      res.json(projects);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const proj = createBlankProject(req.body || {});
      await saveProject(proj);
      res.status(201).json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/demo-reset', async (_req, res) => {
    try {
      const demo = createMountainManDemoProject();
      await saveProject(demo);
      await saveProject(createPigWarDemoProject());
      res.json(demo);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id', async (req, res) => {
    const proj = await getProject(paramId(req));
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    res.json(proj);
  });

  app.put('/api/projects/:id', async (req, res) => {
    try {
      const existing = await getProject(paramId(req));
      if (!existing) return res.status(404).json({ error: 'Project not found' });
      const merged: Project = {
        ...existing,
        ...req.body,
        id: existing.id,
      };
      await saveProject(merged);
      res.json(merged);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    const id = paramId(req);
    try {
      await cancelAndWaitForJob(id);
      await cancelBlenderJobsForProject(id).catch(() => undefined);
      await deleteProject(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      clearProjectDeletionFlag(id);
    }
  });

  // Stage 1: Story Ideas
  app.post('/api/gemini/ideas', async (req, res) => {
    try {
      const { projectId, topic, genre, targetDurationSec } = req.body as {
        projectId?: string;
        topic?: string;
        genre?: string;
        targetDurationSec?: number;
      };
      const ideas = await generateIdeas({ topic, genre, targetDurationSec });
      if (projectId) {
        const proj = await getProject(projectId);
        if (proj) {
          proj.ideas = ideas;
          await saveProject(proj);
        }
      }
      res.json({ ideas });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 2: Script Generation
  app.post('/api/gemini/script', async (req, res) => {
    try {
      const { projectId, idea, targetDurationSec, voicePaceWps } = req.body as {
        projectId?: string;
        idea: StoryIdea;
        targetDurationSec: number;
        voicePaceWps?: number;
      };
      const result = await generateScript({ idea, targetDurationSec, voicePaceWps });
      if (projectId) {
        const proj = await getProject(projectId);
        if (proj) {
          proj.title = idea.title || proj.title;
          proj.genre = idea.genre || proj.genre;
          proj.selectedIdea = idea;
          proj.script = result.script;
          proj.scriptApproved = false;
          proj.visualPlanSummary = result.visualPlanSummary;
          if (proj.shotPlan) {
            proj.shotPlan.biome = result.recommendedBiome;
          }
          await saveProject(proj);
        }
      }
      res.json(result);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 3a: AI TTS Voiceover (ElevenLabs or Gemini TTS)
  app.post('/api/projects/:id/tts', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { script, provider = 'gemini', voiceId, modelId, voiceName, voiceStyle } = req.body as {
        script?: string;
        provider?: 'elevenlabs' | 'gemini';
        voiceId?: string;
        modelId?: string;
        voiceName?: string;
        voiceStyle?: string;
      };
      const text = (script ?? proj.script).trim();
      if (!text) {
        return res.status(400).json({ error: 'Script is empty. Enter a script first.' });
      }

      const paths = await ensureProjectDirs(proj.id);
      const existingRaw = await findRawVoiceFile(proj.id);

      if (provider === 'elevenlabs') {
        const elRes = await generateElevenLabsNarration({
          script: text,
          voiceId: voiceId || proj.audio.elevenlabsVoiceId,
          modelId: modelId || proj.audio.elevenlabsModelId,
        });
        if (existingRaw) await fs.unlink(existingRaw).catch(() => undefined);
        const rawPath = path.join(paths.audioDir, `voice_raw${elRes.ext}`);
        await fs.writeFile(rawPath, elRes.buffer);

        proj.script = text;
        proj.audio.mode = 'elevenlabs';
        proj.audio.elevenlabsVoiceId = voiceId || proj.audio.elevenlabsVoiceId || ELEVENLABS_VOICES[0].id;
        proj.audio.elevenlabsModelId = modelId || proj.audio.elevenlabsModelId || 'eleven_multilingual_v2';
        const safeVoiceName = String(elRes?.voiceName || voiceId || 'narrator');
        proj.audio.voiceName = safeVoiceName;
        proj.audio.voiceFileName = `elevenlabs-${safeVoiceName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp3`;
        proj.audio.hasVoiceAudio = true;
      } else {
        const wavBuf = await generateTtsNarration({
          script: text,
          voiceName: voiceName || proj.audio.voiceName || 'Charon',
          voiceStyle: voiceStyle ?? proj.audio.voiceStyle,
        });
        if (existingRaw) await fs.unlink(existingRaw).catch(() => undefined);
        const rawPath = path.join(paths.audioDir, 'voice_raw.wav');
        await fs.writeFile(rawPath, wavBuf);

        proj.script = text;
        proj.audio.mode = 'tts';
        proj.audio.voiceName = voiceName || proj.audio.voiceName || 'Charon';
        proj.audio.voiceStyle = voiceStyle ?? proj.audio.voiceStyle;
        proj.audio.voiceFileName = 'gemini-tts-narration.wav';
        proj.audio.hasVoiceAudio = true;
      }

      const mixResult = await buildProjectAudio(proj);
      proj.timing = mixResult.timing;
      proj.audio.voiceDurationSec = Number(mixResult.durationSec.toFixed(2));
      proj.audio.hasMixedAudio = true;
      proj.audio.mixReport = mixResult.mixReport;
      if (proj.shotPlan && !proj.shotPlan.usesMountainManDemo && mixResult.timing) {
        proj.shotPlan.totalFrames = mixResult.timing.frames;
        proj.render.totalFrames = mixResult.timing.frames;
      }
      await runProjectAudioQa(proj).catch(() => undefined);
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 3b: Upload User Voiceover
  app.post('/api/projects/:id/voice-upload', upload.single('audio'), async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!req.file) return res.status(400).json({ error: 'No audio file uploaded.' });

      const paths = await ensureProjectDirs(proj.id);
      const existingRaw = await findRawVoiceFile(proj.id);
      if (existingRaw) await fs.unlink(existingRaw).catch(() => undefined);

      const ext = path.extname(req.file.originalname || '.wav').toLowerCase() || '.wav';
      const rawPath = path.join(paths.audioDir, `voice_raw${ext}`);
      await fs.writeFile(rawPath, req.file.buffer);

      const { timing, durationSec } = await analyzeVoiceTiming(proj, rawPath);
      proj.timing = timing;
      proj.audio.mode = 'upload';
      proj.audio.voiceFileName = req.file.originalname || `voiceover${ext}`;
      proj.audio.voiceDurationSec = Number(durationSec.toFixed(2));
      proj.audio.hasVoiceAudio = true;

      const mixResult = await buildProjectAudio(proj);
      proj.audio.hasMixedAudio = true;
      proj.audio.mixReport = mixResult.mixReport;
      if (proj.shotPlan && !proj.shotPlan.usesMountainManDemo) {
        proj.shotPlan.totalFrames = timing.frames;
        proj.render.totalFrames = timing.frames;
      }
      await runProjectAudioQa(proj, { force: true }).catch(() => undefined);
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 3d: Word-by-word Audio QA against script via Gemini 3.5 Transcribe
  app.post('/api/projects/:id/audio/qa', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { force } = (req.body || {}) as { force?: boolean };
      const { audioQa } = await runProjectAudioQa(proj, { force: Boolean(force) });
      await saveProject(proj);
      res.json({ project: proj, audioQa });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 3c: Synthesize & Mix Music + SFX + Voice
  app.post('/api/projects/:id/audio-mix', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (req.body) {
        proj.audio = { ...proj.audio, ...req.body };
        if (proj.shotPlan && req.body.musicMood) {
          proj.shotPlan.musicMood = req.body.musicMood;
        }
      }
      const resAudio = await buildProjectAudio(proj);
      proj.audio.hasMixedAudio = true;
      proj.audio.hasVoiceAudio = resAudio.hasVoice;
      proj.audio.voiceDurationSec = Number(resAudio.durationSec.toFixed(2));
      proj.audio.mixReport = resAudio.mixReport;
      if (resAudio.timing) proj.timing = resAudio.timing;
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stream project audio stems (voice, music, sfx, mix, master)
  app.get('/api/projects/:id/audio/:kind', async (req, res) => {
    const id = paramId(req);
    const kind = String(req.params.kind);
    const paths = projectPaths(id);
    let filePath: string | null = null;
    if (kind === 'voice') filePath = (await findRawVoiceFile(id)) || paths.voiceWav;
    else if (kind === 'music') filePath = paths.musicWav;
    else if (kind === 'sfx') filePath = paths.sfxWav;
    else if (kind === 'mix') filePath = paths.mixWav;
    else if (kind === 'master') filePath = paths.masterWav;

    if (!filePath || !fsSync.existsSync(filePath)) {
      return res.status(404).json({ error: `Audio stem '${kind}' has not been generated yet.` });
    }
    res.sendFile(filePath);
  });

  // Production Pipeline: Script Analysis, Grounded Research, Blueprint & Art Direction Lock
  app.post('/api/projects/:id/analyze', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { script, title } = (req.body || {}) as { script?: string; title?: string };
      if (typeof script === 'string') proj.script = script;
      if (typeof title === 'string' && title.trim()) proj.title = title.trim();
      const updated = await analyzeAndPlanProject(proj, { skipRemoteResearch: true });
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/research', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { script, title, force } = (req.body || {}) as { script?: string; title?: string; force?: boolean };
      if (typeof script === 'string') proj.script = script;
      if (typeof title === 'string' && title.trim()) proj.title = title.trim();
      const { analysis, research } = await runScriptResearch({
        title: proj.title,
        script: proj.script,
        existingCharacters: proj.shotPlan?.characters || [],
        force: Boolean(force),
        project: proj,
      });
      proj.analysis = analysis;
      proj.research = research;
      proj.geminiBudgets = {
        ...(proj.geminiBudgets || {}),
        researchCalls: research.budgetUsed ?? proj.geminiBudgets?.researchCalls ?? 0,
        researchLimit: research.budgetLimit ?? proj.geminiBudgets?.researchLimit,
      };
      const updated = await analyzeAndPlanProject(proj, {
        skipRemoteResearch: true,
        forceResearch: false,
      });
      updated.analysis = analysis;
      updated.research = research;
      updated.geminiBudgets = proj.geminiBudgets;
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/blueprint', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const updated = await analyzeAndPlanProject(proj, { skipRemoteResearch: !proj.research });
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/projects/:id/art-lock', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const base =
        proj.artDirectionLock ||
        createDefaultArtDirectionLock(
          proj.analysis?.eraLabel || 'Period Storyboard',
          proj.analysis?.timeOfDay || 'day'
        );
      const nextLock = {
        ...base,
        ...(req.body || {}),
      };
      proj.artDirectionLock = nextLock;

      if (proj.propSpecs?.length) {
        proj.propSpecs = proj.propSpecs.map((p) =>
          p.modelSpec
            ? {
                ...p,
                objectKind: 'custom_3d',
                modelSpec: harmonizeProceduralModel(p.modelSpec, nextLock),
              }
            : p
        );
      }
      if (proj.environmentBlueprints?.length) {
        proj.environmentBlueprints = proj.environmentBlueprints.map((bp) =>
          bp.customEnvironment
            ? {
                ...bp,
                customEnvironment: harmonizeEnvironmentSpec(bp.customEnvironment, nextLock),
              }
            : bp
        );
      }

      if (proj.shotPlan) {
        const harmonizedMap = new Map<string, ReturnType<typeof harmonizeProceduralModel>>();
        if (proj.shotPlan.proceduralModels) {
          for (const m of proj.shotPlan.proceduralModels) {
            const hm = harmonizeProceduralModel(m, nextLock);
            harmonizedMap.set(hm.id, hm);
          }
        }
        const harmonizedShots = proj.shotPlan.shots.map((s) => ({
          ...s,
          sceneObjects: (s.sceneObjects || []).map((o) => {
            if (o.kind !== 'custom_3d' || !o.modelSpec) return o;
            const updatedSpec = harmonizeProceduralModel(o.modelSpec, nextLock);
            harmonizedMap.set(o.modelId || updatedSpec.id, updatedSpec);
            return { ...o, modelSpec: updatedSpec };
          }),
        }));
        const nextPlan: ShotPlan = {
          ...proj.shotPlan,
          artDirectionLock: nextLock,
          customEnvironment: proj.shotPlan.customEnvironment
            ? harmonizeEnvironmentSpec(proj.shotPlan.customEnvironment, nextLock)
            : proj.shotPlan.customEnvironment,
          proceduralModels:
            harmonizedMap.size > 0 ? Array.from(harmonizedMap.values()) : proj.shotPlan.proceduralModels,
          shots: harmonizedShots,
        };
        proj.shotPlan = nextPlan;
        proj.characterBible = syncCharacterBibleWithPlan(proj, nextPlan);
      }
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/character-bible/:charId/lock', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const charId = String(req.params.charId);
      const { locked } = (req.body || {}) as { locked?: boolean };
      const baseBible = proj.characterBible?.length
        ? proj.characterBible
        : proj.shotPlan
          ? syncCharacterBibleWithPlan(proj, proj.shotPlan)
          : [];
      if (!baseBible.some((b) => b.characterId === charId)) {
        return res.status(404).json({ error: `Character Bible entry '${charId}' not found.` });
      }
      proj.characterBible = baseBible.map((b) =>
        b.characterId === charId
          ? { ...b, locked: typeof locked === 'boolean' ? locked : !b.locked, updatedAt: new Date().toISOString() }
          : b
      );
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/character-bible/:charId/regenerate', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const charId = String(req.params.charId);
      const { instruction } = (req.body || {}) as { instruction?: string };
      const result = await regenerateCharacterBibleEntry(proj, charId, instruction);
      await saveProject(result.project);
      res.json(result.project);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('not found') ? 404 : httpStatusForError(err)).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/props/generate', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const {
        name,
        description,
        eraNotes,
        category,
        instruction,
        attachToShotIndex,
        forceRegenerate,
      } = (req.body || {}) as {
        name?: string;
        description?: string;
        eraNotes?: string;
        category?: 'prop' | 'furniture' | 'vehicle' | 'structure' | 'foliage';
        instruction?: string;
        attachToShotIndex?: number;
        forceRegenerate?: boolean;
      };
      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: 'Prop name is required.' });
      }
      const result = await generateDeclarativeProp({
        name: String(name).trim(),
        description: description?.trim(),
        eraNotes: eraNotes?.trim() || proj.analysis?.eraLabel,
        category,
        instruction: instruction?.trim(),
        artLock: proj.artDirectionLock || proj.shotPlan?.artDirectionLock,
        forceRegenerate: Boolean(forceRegenerate),
        variantSeed: forceRegenerate ? Date.now() : undefined,
        project: proj,
      });
      const updated = applyGeneratedPropToProject(proj, result, {
        attachToShotIndex:
          typeof attachToShotIndex === 'number' && Number.isFinite(attachToShotIndex)
            ? attachToShotIndex
            : undefined,
        instruction,
      });
      if (updated.render) updated.render.hasContactSheet = false;
      await saveProject(updated);
      res.json({
        project: updated,
        assetId: result.assetId,
        cached: result.cached,
        fallbackUsed: result.fallbackUsed,
        budgetUsed: result.budgetUsed,
        budgetLimit: result.budgetLimit,
        modelUsed: result.modelUsed,
        reason: result.reason,
      });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/props/:propId/accept', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const propId = String(req.params.propId);
      const updated = await acceptGeneratedPropInProject(proj, propId);
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/props/:propId/regenerate', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const propId = String(req.params.propId);
      const { instruction } = (req.body || {}) as { instruction?: string };
      const baseProj = proj.propSpecs?.length
        ? proj
        : await analyzeAndPlanProject(proj, { skipRemoteResearch: true });
      const existing = (baseProj.propSpecs || []).find(
        (p) => p.id === propId || p.assetId === propId || p.modelSpec?.id === propId
      );
      const modelMatch = !existing
        ? (baseProj.shotPlan?.proceduralModels || []).find((m) => m.id === propId)
        : undefined;
      if (!existing && !modelMatch) {
        return res.status(404).json({ error: `Prop specification '${propId}' not found.` });
      }
      const targetName = existing?.name || modelMatch!.name;
      const targetDesc = existing?.visualDescription || modelMatch!.description;
      const result = await generateDeclarativeProp({
        name: targetName,
        description: targetDesc,
        eraNotes: existing?.eraNotes || modelMatch?.eraNotes || baseProj.analysis?.eraLabel,
        category: modelMatch?.category,
        instruction: instruction?.trim(),
        artLock: baseProj.artDirectionLock || baseProj.shotPlan?.artDirectionLock,
        forceRegenerate: true,
        variantSeed: Date.now(),
        project: baseProj,
      });
      const updated = applyGeneratedPropToProject(baseProj, result, {
        existingPropId: existing?.id || modelMatch?.id,
        instruction,
      });
      if (updated.render) updated.render.hasContactSheet = false;
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/environments/:shotIdx/regenerate', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const shotIdx = Number(req.params.shotIdx);
      const { instruction } = (req.body || {}) as { instruction?: string };
      const analyzed = await analyzeAndPlanProject(proj, { skipRemoteResearch: true });
      const targetShot = analyzed.shotPlan?.shots?.[shotIdx];
      const scriptHint = instruction?.trim()
        ? `${analyzed.script}\n${instruction.trim()}`
        : analyzed.script;
      analyzed.environmentBlueprints = deriveEnvironmentBlueprints(
        analyzed.analysis!,
        targetShot?.crowds || analyzed.environmentBlueprints?.[0]?.crowdFormations || [],
        targetShot?.sceneObjects || [],
        scriptHint,
        analyzed.research,
        analyzed.artDirectionLock
      );
      if (analyzed.shotPlan) {
        const nextCustomEnv = analyzed.environmentBlueprints?.[0]?.customEnvironment ?? null;
        analyzed.shotPlan = {
          ...analyzed.shotPlan,
          artDirectionLock: analyzed.artDirectionLock,
          customEnvironment: nextCustomEnv,
        };
        analyzed.render.hasContactSheet = false;
      }
      await saveProject(analyzed);
      res.json(analyzed);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 4: Generate Structured Shot Plan with Pre-Production Research + Coordinated Specialist Agents
  app.post('/api/projects/:id/shot-plan', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { biome, musicMood, preserveCharacters } = (req.body || {}) as {
        biome?: EnvironmentBiome | 'auto';
        musicMood?: ShotPlan['musicMood'];
        preserveCharacters?: boolean;
      };
      const analyzedProj = await analyzeAndPlanProject(proj);
      const targetBiome: EnvironmentBiome | 'auto' =
        biome || analyzedProj.analysis?.recommendedBiome || analyzedProj.shotPlan?.biome || 'town_square';
      const targetMood = musicMood || analyzedProj.audio.musicMood || 'folk_march';

      let resultProj: Project;
      let shotPlan: ShotPlan;
      try {
        const orchestrated = await orchestrateShotPlanAgents({
          project: analyzedProj,
          biome: targetBiome,
          musicMood: targetMood,
          preserveCharacters: preserveCharacters ?? Boolean(analyzedProj.shotPlan?.characters?.length),
        });
        resultProj = orchestrated.project;
        shotPlan = orchestrated.shotPlan;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const canFallback =
          isAuthError(err) ||
          isRateLimitError(err) ||
          isZeroQuotaError(err) ||
          isTransientUnavailableError(err) ||
          rawMsg.includes('GEMINI_API_KEY');
        if (!canFallback) throw err;
        shotPlan = buildDeterministicShotPlan({
          project: analyzedProj,
          biome: targetBiome,
          musicMood: targetMood,
        });
        resultProj = {
          ...analyzedProj,
          agents: mergeAgentAssignmentUpdate(analyzedProj.agents, 'script', {
            status: 'ready',
            lastSummary: `Deterministic period staging applied (${shotPlan.shots.length} shots).`,
            updatedAt: new Date().toISOString(),
          }),
        };
      }

      resultProj.shotPlan = shotPlan;
      resultProj.characterBible = syncCharacterBibleWithPlan(resultProj, shotPlan);
      resultProj.environmentBlueprints = deriveEnvironmentBlueprints(
        resultProj.analysis!,
        shotPlan.shots.flatMap((s) => s.crowds || []),
        shotPlan.shots[0]?.sceneObjects || [],
        resultProj.script,
        resultProj.research,
        resultProj.artDirectionLock
      );
      resultProj.audio.musicMood = targetMood;
      resultProj.render.totalFrames = shotPlan.totalFrames;
      resultProj.render.hasContactSheet = false;
      resultProj.stage = Math.max(resultProj.stage, 4);
      await saveProject(resultProj);
      res.json(resultProj);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Update Specialist Agent Assignments (Focus directives & enabled toggles)
  app.put('/api/projects/:id/agents', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const incoming = req.body as Partial<Record<AgentRoleId, Partial<AgentAssignment>>> | undefined;
      if (!incoming || typeof incoming !== 'object') {
        return res.status(400).json({ error: 'Invalid agent assignment payload.' });
      }
      let nextAgents = normalizeAgentAssignments(proj.agents);
      for (const [key, patch] of Object.entries(incoming)) {
        if (!isAgentRoleId(key) || !patch || typeof patch !== 'object') continue;
        nextAgents = mergeAgentAssignmentUpdate(nextAgents, key, {
          enabled: typeof patch.enabled === 'boolean' ? patch.enabled : undefined,
          focusNote: typeof patch.focusNote === 'string' ? patch.focusNote : undefined,
        });
      }
      proj.agents = nextAgents;
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Run a Single Dedicated Specialist Agent on its focused production area
  app.post('/api/projects/:id/agents/:role/run', async (req, res) => {
    const id = paramId(req);
    const rawRole = Array.isArray(req.params.role) ? req.params.role[0] : req.params.role;
    if (!isAgentRoleId(rawRole)) {
      return res.status(400).json({ error: `Unknown specialist agent role '${rawRole}'.` });
    }
    const proj = await getProject(id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const { focusNote } = (req.body || {}) as { focusNote?: string };
    try {
      const updated = await runAgentSpecialist(proj, rawRole, focusNote);
      await saveProject(updated);
      res.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const latest = await getProject(id);
      if (latest) {
        latest.agents = mergeAgentAssignmentUpdate(latest.agents, rawRole, {
          ...(focusNote?.trim() ? { focusNote: focusNote.trim() } : {}),
          status: 'error',
          lastSummary: message,
          updatedAt: new Date().toISOString(),
        });
        await saveProject(latest).catch(() => undefined);
      }
      const isMissingPrereq =
        message.includes('Shot Plan first') ||
        message.includes('draft script') ||
        message.includes('Initialize or generate');
      const status = isMissingPrereq ? 400 : httpStatusForError(err);
      res.status(status).json({ error: message });
    }
  });

  // Stage 4b: Regenerate a Single Shot without Rebuilding the Whole Plan
  app.post('/api/projects/:id/shots/:shotIndex/regenerate', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!proj.shotPlan?.shots?.length) {
        return res.status(400).json({ error: 'Generate a Shot Plan before regenerating an individual scene.' });
      }
      const shotIndex = Number(req.params.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0 || shotIndex >= proj.shotPlan.shots.length) {
        return res.status(400).json({ error: `Invalid shot index: ${req.params.shotIndex}` });
      }
      const { instruction } = (req.body || {}) as { instruction?: string };

      const updatedPlan = await regenerateSingleShot({
        title: proj.title,
        script: proj.script,
        visualPlanSummary: proj.visualPlanSummary,
        shotPlan: proj.shotPlan,
        shotIndex,
        instruction,
      });

      if (proj.artDirectionLock) {
        const syncedMap = new Map<string, ReturnType<typeof harmonizeProceduralModel>>(
          (updatedPlan.proceduralModels || []).map((m) => [m.id, m])
        );
        updatedPlan.shots = updatedPlan.shots.map((s) => ({
          ...s,
          sceneObjects: (s.sceneObjects || []).map((o) => {
            if (o.kind !== 'custom_3d' || !o.modelSpec) return o;
            const hSpec = harmonizeProceduralModel(o.modelSpec, proj.artDirectionLock);
            syncedMap.set(o.modelId || hSpec.id, hSpec);
            return { ...o, modelSpec: hSpec };
          }),
        }));
        updatedPlan.artDirectionLock = proj.artDirectionLock;
        updatedPlan.proceduralModels = Array.from(syncedMap.values());
      }

      proj.shotPlan = updatedPlan;
      proj.render.hasContactSheet = false;
      const cacheDiff = diffSceneCache(proj, proj.sceneCache || []);
      proj.sceneCache = cacheDiff.records;
      proj.render.dirtyScenes = cacheDiff.dirtySceneIndices;
      proj.masterTimeline = buildMasterTimeline(proj);
      proj.assetManifest = buildAssetManifest(proj);

      if (proj.audio.hasMixedAudio) {
        const remixed = await buildProjectAudio(proj);
        proj.audio.mixReport = remixed.mixReport;
      }

      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Style Bible: Multimodal Reference Screenshot Analysis & Presets
  app.post('/api/projects/:id/style-bible/analyze', upload.single('image'), async (req, res) => {
    try {
      const id = paramId(req);
      const { presetKey, manualOverride } = (req.body || {}) as {
        presetKey?: string;
        manualOverride?: string;
      };
      const updated = await analyzeStyleBibleFromUpload({
        projectId: id,
        imageBuffer: req.file?.buffer,
        fileName: req.file?.originalname,
        mimeType: req.file?.mimetype,
        presetKey,
        manualOverride: manualOverride ? JSON.parse(manualOverride) : undefined,
      });
      res.json(updated);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Nano Banana 2.1: Background Plates, Sky Textures, Prop Textures, Thumbnails, and Reference Photo Editing
  app.get('/api/projects/:id/media/:assetId/file', (req, res) => {
    const id = paramId(req);
    const rawAssetId = Array.isArray(req.params.assetId) ? req.params.assetId[0] : req.params.assetId;
    const filePath = getMediaAssetFilePath(id, rawAssetId || '');
    if (!fsSync.existsSync(filePath)) {
      return res.status(404).json({ error: `Media asset '${rawAssetId}' not found.` });
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(filePath);
  });

  app.post('/api/projects/:id/media/plate', async (req, res) => {
    try {
      const id = paramId(req);
      let proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });

      const body = (req.body || {}) as {
        role?: 'background_plate' | 'sky_texture';
        shotIndex?: number;
        description?: string;
        aspectRatio?: '16:9' | '9:16' | '4:1';
        forceRegenerate?: boolean;
      };
      const role = body.role === 'sky_texture' ? 'sky_texture' : 'background_plate';
      const shotIndex =
        typeof body.shotIndex === 'number' && Number.isFinite(body.shotIndex)
          ? Math.max(0, Math.round(body.shotIndex))
          : 0;
      const shot = proj.shotPlan?.shots?.[shotIndex];
      const biome = shot?.environment || proj.shotPlan?.biome || 'town_square';
      const desc =
        body.description?.trim() ||
        shot?.sceneDescription ||
        `${biome.replace(/_/g, ' ')} scene for ${proj.title}`;

      const result = await generateToonImageAsset({
        projectId: id,
        role,
        label: role === 'sky_texture' ? `Skyline ${biome}` : `Scene ${shotIndex + 1} Backdrop`,
        description: desc,
        aspectRatio: body.aspectRatio || (role === 'sky_texture' ? '4:1' : '16:9'),
        imageSize: '1K',
        biome,
        shotIndex,
        artLock: proj.artDirectionLock,
        project: proj,
        forceRegenerate: Boolean(body.forceRegenerate),
      });

      proj = attachMediaAssetToProject(proj, result.asset, result.budgetUsed, result.budgetLimit);
      proj = attachPlateToShotInProject(proj, shotIndex, result.asset, role);
      await saveProject(proj);
      return res.json({ project: proj, asset: result.asset });
    } catch (err) {
      return res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/media/prop-texture', async (req, res) => {
    try {
      const id = paramId(req);
      let proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });

      const body = (req.body || {}) as {
        shotIndex?: number;
        objectId?: string;
        propKind?: 'newspaper' | 'document' | 'sign' | 'banner';
        suppliedText?: string;
        description?: string;
        forceRegenerate?: boolean;
      };
      const shotIndex =
        typeof body.shotIndex === 'number' && Number.isFinite(body.shotIndex)
          ? Math.max(0, Math.round(body.shotIndex))
          : 0;
      const shot = proj.shotPlan?.shots?.[shotIndex];
      const existingObj = body.objectId
        ? shot?.sceneObjects?.find((o, idx) => (o.id || `${o.kind}_${idx}`) === body.objectId)
        : undefined;
      const propKind =
        body.propKind ||
        (existingObj?.kind === 'newspaper' ||
        existingObj?.kind === 'document' ||
        existingObj?.kind === 'sign' ||
        existingObj?.kind === 'banner'
          ? existingObj.kind
          : 'sign');
      const suppliedText =
        body.suppliedText?.trim() ||
        existingObj?.label?.trim() ||
        shot?.title?.trim() ||
        proj.title;

      const result = await generateToonImageAsset({
        projectId: id,
        role: 'prop_texture',
        label: `${propKind}: ${suppliedText}`,
        description:
          body.description?.trim() ||
          `Cartoon ${propKind} face for scene "${shot?.title || proj.title}"`,
        suppliedText,
        aspectRatio: '4:3',
        imageSize: '1K',
        biome: shot?.environment || proj.shotPlan?.biome,
        shotIndex,
        artLock: proj.artDirectionLock,
        project: proj,
        forceRegenerate: Boolean(body.forceRegenerate),
      });

      proj = attachMediaAssetToProject(proj, result.asset, result.budgetUsed, result.budgetLimit);
      proj = attachPropTextureToShotInProject(proj, shotIndex, result.asset, body.objectId, propKind);
      await saveProject(proj);
      return res.json({ project: proj, asset: result.asset });
    } catch (err) {
      return res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/media/thumbnail', async (req, res) => {
    try {
      const id = paramId(req);
      let proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });

      const body = (req.body || {}) as {
        role?: 'youtube_thumbnail' | 'title_card';
        description?: string;
        suppliedText?: string;
        forceRegenerate?: boolean;
      };
      const role = body.role === 'title_card' ? 'title_card' : 'youtube_thumbnail';
      const suppliedText = body.suppliedText?.trim() || proj.title;
      const desc =
        body.description?.trim() ||
        proj.visualPlanSummary ||
        proj.shotPlan?.shots?.[0]?.sceneDescription ||
        `${proj.genre} animated cartoon short: ${proj.title}`;

      const result = await generateToonImageAsset({
        projectId: id,
        role,
        label: role === 'title_card' ? `Title Card: ${suppliedText}` : `YouTube Thumbnail: ${suppliedText}`,
        description: desc,
        suppliedText,
        aspectRatio: role === 'title_card' ? '9:16' : '16:9',
        imageSize: '1K',
        biome: proj.shotPlan?.biome,
        artLock: proj.artDirectionLock,
        project: proj,
        forceRegenerate: Boolean(body.forceRegenerate),
      });

      proj = attachMediaAssetToProject(proj, result.asset, result.budgetUsed, result.budgetLimit);
      await saveProject(proj);
      return res.json({ project: proj, asset: result.asset });
    } catch (err) {
      return res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/media/reference-edit', upload.single('image'), async (req, res) => {
    try {
      const id = paramId(req);
      let proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!req.file?.buffer?.length) {
        return res.status(400).json({ error: 'Upload an image file (person, place, or outfit).' });
      }
      const { characterId, mode, notes, forceRegenerate } = (req.body || {}) as {
        characterId?: string;
        mode?: 'person' | 'place' | 'outfit';
        notes?: string;
        forceRegenerate?: string | boolean;
      };
      const resolvedChar =
        (characterId && proj.shotPlan?.characters?.find((c) => c.id === characterId)) ||
        proj.shotPlan?.characters?.[0] ||
        null;

      const editRes = await editReferencePhotoAndExtractOutfit({
        projectId: id,
        imageBuffer: req.file.buffer,
        mimeType: req.file.mimetype || 'image/jpeg',
        mode: mode === 'person' || mode === 'place' ? mode : 'outfit',
        notes,
        character: resolvedChar,
        project: proj,
        forceRegenerate: forceRegenerate === true || forceRegenerate === 'true',
      });

      if (resolvedChar) {
        proj = applyReferenceOutfitToCharacterInProject(proj, resolvedChar.id, editRes);
      } else {
        proj = attachMediaAssetToProject(proj, editRes.asset, editRes.budgetUsed, editRes.budgetLimit);
      }
      await saveProject(proj);
      return res.json({
        project: proj,
        asset: editRes.asset,
        extractedOutfit: editRes.extractedOutfit,
        visualDescription: editRes.visualDescription,
        characterRenderMode: editRes.characterRenderMode,
      });
    } catch (err) {
      return res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Word Timing JSON & Script TXT Import/Export
  app.get('/api/projects/:id/timings.json', async (req, res) => {
    const id = paramId(req);
    const proj = await getProject(id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const tl = proj.masterTimeline || buildMasterTimeline(proj);
    const payload = exportTimingsJson(proj.timing, tl, proj.title);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${id}-timings.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  app.get('/api/projects/:id/script.txt', async (req, res) => {
    const id = paramId(req);
    const proj = await getProject(id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${id}-script.txt"`);
    res.send(proj.script || '');
  });

  app.post('/api/projects/:id/timings/import', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { timingsJson, script } = (req.body || {}) as { timingsJson?: unknown; script?: string };
      if (typeof script === 'string' && script.trim()) {
        proj.script = script.trim();
      }
      const fps = proj.shotPlan?.fps || 30;
      const imported = parseTimingsJson(timingsJson ?? req.body, proj.script, fps);
      proj.timing = imported;
      if (proj.shotPlan && !proj.shotPlan.usesMountainManDemo) {
        proj.shotPlan.totalFrames = imported.frames;
        proj.render.totalFrames = imported.frames;
      }
      proj.masterTimeline = buildMasterTimeline(proj);
      const cacheDiff = diffSceneCache(proj, proj.sceneCache || []);
      proj.sceneCache = cacheDiff.records;
      proj.render.dirtyScenes = cacheDiff.dirtySceneIndices;
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 2D Character Sprite Sheets (Strict 2D Billboard Assets)
  app.post('/api/projects/:id/sprites/bake', async (req, res) => {
    try {
      const id = paramId(req);
      const result = await bakeProjectCharacterSpriteSheets(id, portRef.current);
      res.json(result.project);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/sprites/:file', (req, res) => {
    const id = paramId(req);
    const safeFile = path.basename(String(req.params.file || ''));
    const full = path.join(projectPaths(id).spritesDir, safeFile);
    if (!fsSync.existsSync(full)) {
      return res.status(404).json({ error: 'Sprite sheet not found.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(full);
  });

  // Look-Dev Previews & Approval Gates
  app.post('/api/projects/:id/lookdev/generate', async (req, res) => {
    try {
      const id = paramId(req);
      const result = await generateLookDevBundle(id, portRef.current);
      res.json(result.project);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/lookdev/:file', (req, res) => {
    const id = paramId(req);
    const full = resolveLookDevAssetPath(id, String(req.params.file || ''));
    if (!fsSync.existsSync(full)) {
      return res.status(404).json({ error: 'Look-Dev asset not found.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(full);
  });

  app.post('/api/projects/:id/lookdev/approve', async (req, res) => {
    try {
      const id = paramId(req);
      const { action = 'approve', reason } = (req.body || {}) as {
        action?: 'approve' | 'reject';
        reason?: string;
      };
      const updated = await approveLookDevBundle(id, action, reason);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/scenes/:idx/approve', async (req, res) => {
    try {
      const id = paramId(req);
      const idx = Number(req.params.idx);
      const approved = req.body?.approved !== false;
      const updated = await approveSceneLookDev(id, idx, approved);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Selective Dirty Scene Regeneration & Changed-Scene Contact Sheet
  app.post('/api/projects/:id/scenes/:idx/regenerate-cached', async (req, res) => {
    try {
      const id = paramId(req);
      const idx = Number(req.params.idx);
      const explicit = Number.isInteger(idx) && idx >= 0 ? [idx] : undefined;
      const updated = await regenerateDirtyScenes(id, explicit);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/changed-contact-sheet', (req, res) => {
    const id = paramId(req);
    const paths = projectPaths(id);
    if (!fsSync.existsSync(paths.changedContactSheet)) {
      return res.status(404).json({ error: 'Changed-scene contact sheet not yet generated.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(paths.changedContactSheet);
  });

  // 11-Stage Automated Production Orchestrator (AUTO / REVIEW Modes)
  app.post('/api/projects/:id/pipeline/run', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { mode = proj.productionMode || 'auto', provider, biome, musicMood, resumeFromGate } = (req.body || {}) as {
        mode?: 'auto' | 'review';
        provider?: 'elevenlabs' | 'gemini';
        biome?: EnvironmentBiome | 'auto';
        musicMood?: ShotPlan['musicMood'];
        resumeFromGate?: boolean;
      };
      proj.productionMode = mode;
      proj.pipelineState = computeElevenStageSummary(proj, { mode, runningStage: 'script_analysis', pausedAtGate: null });
      await saveProject(proj);

      void runProductionPipeline(id, {
        mode,
        provider,
        biome,
        musicMood,
        resumeFromGate: Boolean(resumeFromGate),
        port: portRef.current,
      }).catch((err) => {
        console.error(`[pipeline] ${id}:`, err instanceof Error ? err.message : String(err));
      });
      res.status(202).json({ ok: true, project: proj });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Subtitles SRT Download
  app.get('/api/projects/:id/subtitles.srt', async (req, res) => {
    const id = paramId(req);
    const proj = await getProject(id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const fps = proj.shotPlan?.fps || 30;
    const chunks = buildSubtitleChunks(proj.timing, proj.shotPlan?.shots || [], fps);
    const srt = generateSrt(chunks);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${id}.srt"`);
    res.send(srt);
  });

  // Stage 5: Render-and-Review Frame QA Audit
  app.post('/api/projects/:id/review-frames', async (req, res) => {
    try {
      const result = await runProjectFrameReview(paramId(req));
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Preview QA Loop (fast 270x480 preview sampling + Layer A + Layer B + auto-fix loop)
  app.post('/api/projects/:id/preview-qa/run', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!proj.shotPlan?.shots?.length) {
        return res.status(400).json({ error: 'Generate or load a Shot Plan first before running Preview QA.' });
      }
      const { maxIterations } = (req.body || {}) as { maxIterations?: number };
      const result = await runPreviewQaLoop(id, {
        port: portRef.current,
        persistToProject: true,
        maxIterations: typeof maxIterations === 'number' ? maxIterations : 6,
      });
      const updated = await getProject(id);
      res.json({
        project: updated,
        previewQa: result.previewQa,
        tableText: result.tableText,
      });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/preview-qa/sheets/:sheetIndex', (req, res) => {
    const id = paramId(req);
    const sheetIdx = Number(req.params.sheetIndex);
    if (!Number.isInteger(sheetIdx) || sheetIdx < 0) {
      return res.status(400).json({ error: 'Invalid sheet index.' });
    }
    const sheetPath = path.join(projectPaths(id).dir, 'preview-qa', `contact_sheet_${sheetIdx}.jpg`);
    if (!fsSync.existsSync(sheetPath)) {
      return res.status(404).json({ error: 'Preview QA contact sheet not generated yet.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(sheetPath);
  });

  app.post('/api/projects/:id/preview-qa/feedback', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { note, shotIndex } = (req.body || {}) as { note?: string; shotIndex?: number };
      if (!note?.trim()) {
        return res.status(400).json({ error: 'Provide feedback describing what looks wrong.' });
      }
      const result = await submitHumanQaFeedbackAndContinue(id, {
        note: note.trim(),
        shotIndex: typeof shotIndex === 'number' && Number.isInteger(shotIndex) ? shotIndex : undefined,
        port: portRef.current,
        persistToProject: true,
      });
      const updated = await getProject(id);
      res.json({
        project: updated,
        previewQa: result.previewQa,
        noteRecord: result.noteRecord,
        fixturePath: result.fixturePath,
      });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Spoken Voice Feedback dictation for "Tell me what is wrong"
  app.post('/api/projects/:id/preview-qa/dictate', upload.single('audio'), async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });

      let audioBuffer: Buffer | null = req.file?.buffer || null;
      let mimeType = req.file?.mimetype || 'audio/webm';
      if (!audioBuffer) {
        const body = (req.body || {}) as { audioBase64?: string; mimeType?: string };
        if (typeof body.audioBase64 === 'string' && body.audioBase64.trim()) {
          const cleanB64 = body.audioBase64.replace(/^data:[^;]+;base64,/, '').trim();
          audioBuffer = Buffer.from(cleanB64, 'base64');
          if (body.mimeType) mimeType = body.mimeType;
        }
      }
      if (!audioBuffer || audioBuffer.byteLength === 0) {
        return res.status(400).json({ error: 'No recorded audio provided for voice dictation.' });
      }

      const result = await dictateFeedbackAudio({
        audioBuffer,
        mimeType,
        project: proj,
      });
      await saveProject(proj);
      res.json({ project: proj, ...result });
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/qa-lessons', async (_req, res) => {
    try {
      const lessons = await loadQaLessons();
      res.json({ lessons });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 5: Full 30fps High-Res Look-Check Contact Sheet
  app.post('/api/projects/:id/contact-sheet', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!proj.shotPlan?.shots?.length) {
        return res.status(400).json({ error: 'Generate or load a Shot Plan first before creating a contact sheet.' });
      }
      if (isJobRunning(id)) {
        return res.status(409).json({ error: 'A render or contact sheet job is already running for this project.' });
      }

      const fps = proj.shotPlan.fps || 30;
      const totalFrames = proj.shotPlan.totalFrames;
      proj.render = {
        ...proj.render,
        state: 'stills',
        stageLabel: `Starting ${totalFrames}-frame @ ${fps} fps high-res contact sheet...`,
        progress: 2,
        renderedFrames: 0,
        totalFrames,
        etaSeconds: null,
        error: undefined,
        updatedAt: new Date().toISOString(),
      };
      await saveProject(proj);

      void startContactSheetJob(id, portRef.current).catch((err) => {
        console.error(`[contact-sheet] ${id}:`, err instanceof Error ? err.message : String(err));
      });
      res.status(202).json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/contact-sheet', (req, res) => {
    const id = paramId(req);
    const paths = projectPaths(id);
    if (!fsSync.existsSync(paths.contactSheet)) {
      return res.status(404).json({ error: 'Contact sheet not yet generated.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${id}-contact-sheet-30fps.jpg"`);
    }
    res.sendFile(paths.contactSheet);
  });

  app.get('/api/projects/:id/frames', async (req, res) => {
    const id = paramId(req);
    const paths = projectPaths(id);
    const files = await fs.readdir(paths.framesDir).catch(() => [] as string[]);
    const frames = files
      .map((f) => /^f(\d{4})\.jpg$/.exec(f))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b);
    res.json({ frames, count: frames.length });
  });

  app.get('/api/projects/:id/frames/:frame', (req, res) => {
    const id = paramId(req);
    const frameIdx = Number(req.params.frame);
    if (!Number.isInteger(frameIdx) || frameIdx < 0) {
      return res.status(400).json({ error: 'Invalid frame index.' });
    }
    const paths = projectPaths(id);
    const framePath = path.join(paths.framesDir, `f${String(frameIdx).padStart(4, '0')}.jpg`);
    if (!fsSync.existsSync(framePath)) {
      return res.status(404).json({ error: 'Rendered frame not found.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(framePath);
  });

  // Version Control & Render History
  app.get('/api/projects/:id/versions', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const versions = await listProjectVersions(id);
      res.json({ versions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/versions', async (req, res) => {
    try {
      const id = paramId(req);
      const { label, note, source } = (req.body || {}) as {
        label?: string;
        note?: string;
        source?: 'manual' | 'auto_restore' | 'pre_export' | 'agent';
      };
      const result = await createProjectVersion(id, { label, note, source });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/versions/:versionId/restore', async (req, res) => {
    try {
      const id = paramId(req);
      const versionId = Array.isArray(req.params.versionId) ? req.params.versionId[0] : req.params.versionId;
      const project = await restoreProjectVersion(id, versionId);
      const versions = await listProjectVersions(id);
      res.json({ project, versions });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/render-history', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      res.json({ renderHistory: proj.renderHistory || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/renders/:file', (req, res) => {
    const id = paramId(req);
    const safeFile = path.basename(String(req.params.file || ''));
    const filePath = path.join(projectPaths(id).rendersDir, safeFile);
    if (!fsSync.existsSync(filePath)) {
      return res.status(404).json({ error: 'Render thumbnail not found.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  });

  // Automated Scene / Camera / Animation / Video Technical QC + Flicker/Drift Checks
  app.post('/api/projects/:id/validate', async (req, res) => {
    try {
      const result = await runExtendedVisualQa(paramId(req));
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/qc/approve', async (req, res) => {
    try {
      const { reason, approvedBy, issueIds } = (req.body || {}) as {
        reason?: string;
        approvedBy?: string;
        issueIds?: string[];
      };
      const project = await approveProjectQcOverride(paramId(req), { reason, approvedBy, issueIds });
      res.json({ project, allowed: isExportAllowedByQc(project) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  // Autonomous AI Video Self-Review & Repair + Scene Approval Lock endpoints
  app.post('/api/projects/:id/autonomous-qc/run', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (isAutonomousQcRunning(id) || isJobRunning(id)) {
        return res.status(409).json({ error: 'Autonomous QC or render job is already running for this project.' });
      }
      const {
        autoRepair = true,
        maxRounds = 3,
        targetSceneIndices,
        forceUnlockManual = false,
        sync = false,
      } = (req.body || {}) as {
        autoRepair?: boolean;
        maxRounds?: number;
        targetSceneIndices?: number[];
        forceUnlockManual?: boolean;
        sync?: boolean;
      };

      const opts = {
        autoRepair,
        maxRounds: Math.max(1, Math.min(3, Number(maxRounds) || 3)),
        targetSceneIndices: Array.isArray(targetSceneIndices)
          ? targetSceneIndices.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0)
          : undefined,
        forceUnlockManual: Boolean(forceUnlockManual),
        port: portRef.current,
      };

      if (sync) {
        const updated = await runAutonomousVideoQc(id, opts);
        return res.json({ ok: true, project: updated });
      }

      const started = await startAutonomousVideoQcBackground(id, opts);
      res.status(202).json({ ok: true, project: started });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/autonomous-qc/inspect-scene/:shotIndex', async (req, res) => {
    try {
      const id = paramId(req);
      const shotIndex = Number(req.params.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0) {
        return res.status(400).json({ error: 'Invalid scene index.' });
      }
      const updated = await inspectSingleSceneQc(id, shotIndex);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg === 'Project not found' ? 404 : msg.includes('already running') ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/autonomous-qc/regenerate-scene/:shotIndex', async (req, res) => {
    try {
      const id = paramId(req);
      const shotIndex = Number(req.params.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0) {
        return res.status(400).json({ error: 'Invalid scene index.' });
      }
      const { instruction, forceUnlock = false } = (req.body || {}) as {
        instruction?: string;
        forceUnlock?: boolean;
      };
      const updated = await regenerateAndVerifySingleScene(id, shotIndex, {
        instruction,
        forceUnlock: Boolean(forceUnlock),
        port: portRef.current,
      });
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        msg === 'Project not found'
          ? 404
          : msg.includes('already running') || msg.includes('manually locked')
          ? 409
          : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/scenes/:shotIndex/lock', async (req, res) => {
    try {
      const id = paramId(req);
      const shotIndex = Number(req.params.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0) {
        return res.status(400).json({ error: 'Invalid scene index.' });
      }
      const manuallyLocked = Boolean((req.body || {}).manuallyLocked);
      const updated = await setSceneManualLock(id, shotIndex, manuallyLocked);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/scenes/:shotIndex/manual-approve', async (req, res) => {
    try {
      const id = paramId(req);
      const shotIndex = Number(req.params.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0) {
        return res.status(400).json({ error: 'Invalid scene index.' });
      }
      const updated = await manuallyApproveScene(id, shotIndex);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'Project not found' ? 404 : 400).json({ error: msg });
    }
  });

  // One-step Auto-Produce from Script (Voiceover -> Alignment -> Shot Plan -> 3D Render -> MP4)
  app.post('/api/projects/:id/auto-produce', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (isJobRunning(id)) {
        return res.status(409).json({ error: 'A render or auto-produce job is already running for this project.' });
      }
      const {
        title,
        script,
        provider = 'elevenlabs',
        elevenlabsVoiceId,
        voiceName,
        voiceStyle,
        biome = 'auto',
        musicMood = proj.audio.musicMood || 'folk_march',
        musicEnabled = true,
        sfxEnabled = true,
        resolution = '1080x1920',
        agents: agentOverrides,
        deferRenderToClientBridge = false,
        renderTarget = 'auto',
      } = (req.body || {}) as {
        title?: string;
        script?: string;
        provider?: 'elevenlabs' | 'gemini';
        elevenlabsVoiceId?: string;
        voiceName?: string;
        voiceStyle?: string;
        biome?: EnvironmentBiome | 'auto';
        musicMood?: ShotPlan['musicMood'];
        musicEnabled?: boolean;
        sfxEnabled?: boolean;
        resolution?: '1080x1920' | '540x960';
        agents?: Partial<Record<AgentRoleId, Partial<AgentAssignment>>>;
        deferRenderToClientBridge?: boolean;
        renderTarget?: 'auto' | 'blender' | 'webgl_preview';
      };

      const safeRenderTarget =
        renderTarget === 'blender' || renderTarget === 'webgl_preview' ? renderTarget : 'auto';

      if (agentOverrides && typeof agentOverrides === 'object') {
        let nextAgents = normalizeAgentAssignments(proj.agents);
        for (const [key, patch] of Object.entries(agentOverrides)) {
          if (!isAgentRoleId(key) || !patch || typeof patch !== 'object') continue;
          nextAgents = mergeAgentAssignmentUpdate(nextAgents, key, {
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : undefined,
            focusNote: typeof patch.focusNote === 'string' ? patch.focusNote : undefined,
          });
        }
        proj.agents = nextAgents;
        await saveProject(proj);
      }

      const cleanScript = (script ?? proj.script).trim();
      if (!cleanScript) {
        return res.status(400).json({ error: 'Enter a narration script before auto-producing.' });
      }
      if (provider === 'elevenlabs' && !isElevenLabsConfigured()) {
        return res.status(400).json({
          error:
            'ELEVENLABS_API_KEY is not configured in Secrets (.env). Add ELEVENLABS_API_KEY or select Gemini TTS as narrator.',
        });
      }
      if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'MY_GEMINI_API_KEY') {
        return res.status(400).json({
          error:
            'GEMINI_API_KEY is not configured in Secrets (.env). Gemini is required to direct the 3D shot plan.',
        });
      }

      void startAutoProduceJob(
        id,
        {
          title,
          script: cleanScript,
          provider,
          elevenlabsVoiceId,
          voiceName,
          voiceStyle,
          biome,
          musicMood,
          musicEnabled,
          sfxEnabled,
          resolution,
          deferRenderToClientBridge,
          renderTarget: safeRenderTarget,
        },
        portRef.current
      ).catch((err) => {
        console.error(`[auto-produce] ${id}:`, err instanceof Error ? err.message : String(err));
      });

      res.status(202).json({ ok: true, message: 'Auto-production started.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 6: Render MP4 Job & Export (Blender primary; never silent Three.js fallback)
  app.post('/api/projects/:id/render', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { resolution = '1080x1920', allowInstrumental = false, renderMode = 'local_blender', resume = false } = (req.body || {}) as {
        resolution?: '1080x1920' | '540x960';
        allowInstrumental?: boolean;
        renderMode?: 'auto' | 'cloud' | 'local_blender';
        resume?: boolean;
      };

      void startRenderJob(id, resolution, allowInstrumental, portRef.current, renderMode, { resume }).catch((err) => {
        console.error(`[render] ${id}:`, err instanceof Error ? err.message : String(err));
      });
      res.status(202).json({ ok: true, message: 'Render job started.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/render/resume', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { allowInstrumental = true } = (req.body || {}) as { allowInstrumental?: boolean };
      const resTarget = proj.render.resolution === '540x960' ? '540x960' : '1080x1920';
      void startRenderJob(id, resTarget, allowInstrumental, portRef.current, 'local_blender', { resume: true }).catch(
        (err) => {
          console.error(`[render-resume] ${id}:`, err instanceof Error ? err.message : String(err));
        }
      );
      res.status(202).json({ ok: true, message: 'Resuming Blender render from checkpoint.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/render/cancel', async (req, res) => {
    const id = paramId(req);
    cancelRenderJob(id);
    await cancelBlenderJobsForProject(id).catch(() => undefined);
    res.json({ ok: true });
  });

  // Laptop Blender Bridge (Cycles / EEVEE High-Quality Offload + Offline Kit)
  app.get('/api/blender/status', async (_req, res) => {
    try {
      const status = await getBridgeStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/blender/token', async (_req, res) => {
    try {
      const issued = await generateBridgeToken();
      res.json(issued);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/blender/token', async (_req, res) => {
    try {
      await revokeBridgeToken();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/blender/worker-script', (_req, res) => {
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="blender_worker.py"');
    res.send(getBlenderWorkerScript());
  });

  // Automatic Local Blender Bridge (127.0.0.1:17420)
  app.get('/api/blender/local-bridge/status', async (_req, res) => {
    try {
      const state = await getLocalBridgeServerState();
      res.json(state);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/blender/local-bridge/settings', async (req, res) => {
    try {
      const updated = await updateLocalBlenderSettings(req.body || {});
      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/blender/local-bridge/test', async (req, res) => {
    try {
      const bridgeUrl =
        typeof req.body?.bridgeUrl === 'string' && req.body.bridgeUrl.trim()
          ? req.body.bridgeUrl.trim()
          : undefined;
      const result = await testLocalBridgeConnection(bridgeUrl);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/blender/local-bridge/pair', async (req, res) => {
    try {
      const { code, bridgeUrl } = (req.body || {}) as { code?: string; bridgeUrl?: string };
      const result = await pairLocalBridgeFromServer(String(code || ''), bridgeUrl);
      res.json({ ok: result.ok, paired: result.paired, hardware: result.hardware });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/blender/local-bridge/pair', async (_req, res) => {
    try {
      await unpairLocalBridgeFromServer();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  const serveRootTextDownload = (filename: string, mimeType: string) => async (_req: Request, res: Response) => {
    const filePath = resolveResourcePath(filename);
    if (!fsSync.existsSync(filePath)) {
      return res.status(404).json({ error: `${filename} not found in workspace or app resources.` });
    }
    try {
      const content = await fs.readFile(filePath, 'utf8');
      const check = validateBridgeTextAsset(filename, content);
      if (!check.ok) {
        return res.status(500).json({ error: check.error });
      }
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(content);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  };

  app.get('/api/blender/local-bridge/script', serveRootTextDownload('local_blender_bridge.py', 'text/x-python; charset=utf-8'));
  app.get('/api/blender/local-bridge/install-ps1', serveRootTextDownload('install_local_blender_bridge.ps1', 'text/plain; charset=utf-8'));
  app.get('/api/blender/local-bridge/start-ps1', serveRootTextDownload('start_local_blender_bridge.ps1', 'text/plain; charset=utf-8'));
  app.get('/api/blender/local-bridge/studio-ps1', serveRootTextDownload('start_local_studio.ps1', 'text/plain; charset=utf-8'));
  app.get('/api/blender/local-bridge/setup-md', serveRootTextDownload('LOCAL_BLENDER_SETUP.md', 'text/markdown; charset=utf-8'));

  app.get('/api/projects/:id/blender/manifest', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const engine = req.query.engine === 'CYCLES' ? 'CYCLES' : 'EEVEE';
      const qualityPreset =
        req.query.qualityPreset === 'balanced' || req.query.qualityPreset === 'high'
          ? req.query.qualityPreset
          : 'draft';
      const resolutionRaw = String(req.query.resolution || '540x960');
      const resolution: BlenderResolution =
        resolutionRaw === '1080x1920' ||
        resolutionRaw === '720x1280' ||
        resolutionRaw === '1280x720' ||
        resolutionRaw === '540x960'
          ? resolutionRaw
          : '540x960';
      const samples = req.query.samples ? Math.max(8, Math.min(256, Number(req.query.samples) || 16)) : undefined;
      const device = req.query.device === 'gpu' || req.query.device === 'cpu' ? req.query.device : 'auto';
      const frameStep = req.query.frameStep !== undefined ? normalizeFrameStep(req.query.frameStep, 2) : undefined;
      const manifest = buildBlenderSceneManifest(proj, {
        engine,
        qualityPreset,
        samples,
        device,
        resolution,
        ...(frameStep !== undefined ? { frameStep } : {}),
      });
      res.json(manifest);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/blender/local-render', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!proj.shotPlan?.shots?.length) {
        return res.status(400).json({ error: 'Generate or load a Shot Plan before rendering with Local Blender.' });
      }
      if (isJobRunning(id)) {
        return res.status(409).json({ error: 'A render job is already running for this project.' });
      }
      const body = (req.body || {}) as {
        engine?: 'CYCLES' | 'EEVEE';
        qualityPreset?: 'draft' | 'balanced' | 'high';
        samples?: number;
        device?: 'auto' | 'gpu' | 'cpu';
        resolution?: BlenderResolution;
        frameStep?: 1 | 2;
        allowInstrumental?: boolean;
      };
      void startLocalBlenderRenderJob(id, body).catch((err) => {
        console.error(`[local-blender-render] ${id}:`, err instanceof Error ? err.message : String(err));
      });
      res.status(202).json({ ok: true, message: 'Local Blender render started.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/blender/local-status', async (req, res) => {
    try {
      const id = paramId(req);
      const patch = (req.body || {}) as Record<string, unknown>;
      const allowed: Record<string, unknown> = {};
      const validStates = ['idle', 'frames', 'muxing', 'completed', 'failed', 'cancelled'];
      if (typeof patch.state === 'string' && validStates.includes(patch.state)) allowed.state = patch.state;
      if (typeof patch.stageLabel === 'string') allowed.stageLabel = patch.stageLabel.slice(0, 200);
      if (typeof patch.progress === 'number') allowed.progress = Math.max(0, Math.min(100, Math.round(patch.progress)));
      if (typeof patch.renderedFrames === 'number') allowed.renderedFrames = Math.max(0, Math.round(patch.renderedFrames));
      if (typeof patch.totalFrames === 'number') allowed.totalFrames = Math.max(0, Math.round(patch.totalFrames));
      allowed.etaSeconds =
        typeof patch.etaSeconds === 'number' && Number.isFinite(patch.etaSeconds)
          ? Math.max(0, Math.round(patch.etaSeconds))
          : null;
      if (typeof patch.currentShotIndex === 'number') allowed.currentShotIndex = Math.round(patch.currentShotIndex);
      if (typeof patch.currentShotTitle === 'string') allowed.currentShotTitle = patch.currentShotTitle.slice(0, 120);
      if (typeof patch.renderEngineLabel === 'string') allowed.renderEngineLabel = patch.renderEngineLabel.slice(0, 120);
      if (typeof patch.blenderJobId === 'string') allowed.blenderJobId = patch.blenderJobId.slice(0, 80);
      if (typeof patch.error === 'string') allowed.error = patch.error.slice(0, 300);
      else if (patch.error === null) allowed.error = undefined;

      const updated = await updateRenderStatus(id, allowed);
      if (!updated) return res.status(404).json({ error: 'Project not found' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    '/api/projects/:id/blender/batch-frames',
    express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '250mb' }),
    async (req, res) => {
      try {
        const id = paramId(req);
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'Empty rendered frames ZIP batch.' });
        }
        const batchIndex =
          req.query.batchIndex !== undefined ? Math.max(0, Math.floor(Number(req.query.batchIndex) || 0)) : 0;
        const finalize =
          req.query.finalize !== undefined
            ? req.query.finalize !== '0' && req.query.finalize !== 'false'
            : true;
        const resRaw = String(req.query.resolution || '720x1280');
        const resolution: BlenderResolution =
          resRaw === '1080x1920' || resRaw === '720x1280' || resRaw === '1280x720' || resRaw === '540x960'
            ? resRaw
            : '720x1280';
        const engineLabel =
          typeof req.query.engineLabel === 'string' && req.query.engineLabel.trim()
            ? req.query.engineLabel.trim().slice(0, 120)
            : 'Local Blender';

        const preserveExisting =
          req.query.preserveExisting === '1' || req.query.preserveExisting === 'true';

        const updated = await ingestBlenderFramesZip(id, req.body, {
          engineLabel,
          resolution,
          batchIndex,
          finalize,
          preserveExisting,
        });
        res.json(updated);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.post('/api/projects/:id/blender/render', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (isJobRunning(id)) {
        return res.status(409).json({ error: 'A server render job is already running for this project.' });
      }
      const { engine = 'EEVEE', samples = 32, device = 'auto', resolution = '1080x1920', frameStep = 2 } = (req.body || {}) as {
        engine?: 'CYCLES' | 'EEVEE';
        samples?: number;
        device?: 'auto' | 'gpu' | 'cpu';
        resolution?: BlenderResolution;
        frameStep?: 1 | 2;
      };
      const job = await queueBlenderJob(id, { engine, samples, device, resolution, frameStep: normalizeFrameStep(frameStep, 2) });
      res.status(202).json({ ok: true, job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/blender/kit', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const engine = req.query.engine === 'CYCLES' ? 'CYCLES' : 'EEVEE';
      const rawRes = String(req.query.resolution || '1080x1920');
      const resolution: BlenderResolution =
        rawRes === '540x960' || rawRes === '720x1280' || rawRes === '1280x720' ? rawRes : '1080x1920';
      const defaultSamples = engine === 'CYCLES' ? 48 : 32;
      const samples = Math.max(8, Math.min(512, Number(req.query.samples) || defaultSamples));
      const frameStep = normalizeFrameStep(req.query.frameStep, 2);
      const zipBuf = await buildOfflineBlenderKitZip(proj, { engine, resolution, samples, device: 'auto', frameStep });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${id}-blender-kit.zip"`);
      res.send(zipBuf);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/blender/import', blenderUpload.single('file'), async (req, res) => {
    try {
      const id = paramId(req);
      if (!req.file) {
        return res.status(400).json({ error: 'Upload a .zip of rendered frames or an .mp4 video file.' });
      }
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      if (ext === '.mp4' || req.file.mimetype === 'video/mp4') {
        const updated = await ingestBlenderMp4Upload(id, req.file.buffer, { muxStudioAudio: true });
        return res.json(updated);
      }
      const updated = await ingestBlenderFramesZip(id, req.file.buffer, { engineLabel: 'Blender Offline Import' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Authenticated Laptop Worker Bridge Endpoints
  app.post('/api/blender/worker/heartbeat', requireBlenderWorkerAuth, async (req, res) => {
    try {
      if (req.body !== undefined && (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body))) {
        return res.status(400).json({ error: 'Heartbeat payload must be a JSON object.' });
      }
      const info = await recordWorkerHeartbeat(req.body || {});
      res.json({ ok: true, worker: info });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/blender/worker/next', requireBlenderWorkerAuth, async (req, res) => {
    try {
      const workerId = typeof req.query.workerId === 'string' ? req.query.workerId : 'laptop-worker';
      const job = await claimNextBlenderJob(workerId);
      res.json({ job });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/blender/worker/jobs/:jobId/manifest', requireBlenderWorkerAuth, async (req, res) => {
    try {
      const job = await getBlenderJob(String(req.params.jobId || ''));
      if (!job) return res.status(404).json({ error: 'Blender job not found.' });
      const proj = await getProject(job.projectId);
      if (!proj) return res.status(404).json({ error: 'Project not found.' });
      const manifest = buildBlenderSceneManifest(proj, {
        engine: job.engine,
        samples: job.samples,
        device: job.device,
        resolution: job.resolution,
      });
      res.json(manifest);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/blender/worker/jobs/:jobId/progress', requireBlenderWorkerAuth, async (req, res) => {
    try {
      const result = await updateBlenderJobProgress(String(req.params.jobId || ''), req.body || {});
      res.json({ ok: true, cancelled: result.cancelled });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    '/api/blender/worker/jobs/:jobId/frames',
    requireBlenderWorkerAuth,
    express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '250mb' }),
    async (req, res) => {
      try {
        const jobId = String(req.params.jobId || '');
        const job = await getBlenderJob(jobId);
        if (!job) return res.status(404).json({ error: 'Blender job not found.' });
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'Empty rendered frames archive.' });
        }
        const batchIndex =
          req.query.batchIndex !== undefined ? Math.max(0, Math.floor(Number(req.query.batchIndex) || 0)) : undefined;
        const finalize =
          req.query.finalize !== undefined
            ? req.query.finalize !== '0' && req.query.finalize !== 'false'
            : undefined;
        const updated = await ingestBlenderFramesZip(job.projectId, req.body, {
          jobId: job.jobId,
          engineLabel: `Blender ${job.engine} (${job.samples} samples)`,
          resolution: job.resolution,
          batchIndex,
          finalize,
        });
        res.json({ ok: true, projectId: updated.id, videoSizeBytes: updated.render.videoSizeBytes, finalized: finalize !== false });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.get('/api/projects/:id/video', async (req: Request, res: Response) => {
    const id = paramId(req);
    const paths = projectPaths(id);
    if (!fsSync.existsSync(paths.finalMp4)) {
      return res.status(404).json({ error: 'Final MP4 has not been rendered yet.' });
    }
    if (req.query.download === '1') {
      const proj = await getProject(id);
      if (proj && (proj.autonomousQc || proj.qcReport) && !isExportAllowedByQc(proj)) {
        const autoReasons = proj.autonomousQc?.scoreBreakdown?.blockingReasons || [];
        return res.status(409).json({
          error: proj.autonomousQc
            ? `Final MP4 export blocked by Autonomous Quality Control: ${autoReasons.join('; ') || 'Manual Review Required'}.`
            : `Final MP4 export blocked by Automated QC (${proj.qcReport?.blockingErrorCount ?? 0} blocking error(s)). Fix the flagged issues or approve a director override in Stage 6.`,
          report: proj.qcReport,
          autonomousQc: proj.autonomousQc,
        });
      }
      res.setHeader('Content-Disposition', `attachment; filename="${id}.mp4"`);
    }

    const stat = fsSync.statSync(paths.finalMp4);
    const fileSize = stat.size;
    const range = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      let start = parseInt(parts[0], 10);
      let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (isNaN(start)) start = 0;
      if (isNaN(end)) end = fileSize - 1;
      if (start >= fileSize || end >= fileSize || start > end) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).send('Requested Range Not Satisfiable');
      }

      const chunksize = end - start + 1;
      const file = fsSync.createReadStream(paths.finalMp4, { start, end });
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Content-Length': chunksize,
        'Content-Type': 'video/mp4',
      });
      file.on('error', () => {
        try { file.destroy(); } catch {}
      });
      res.on('close', () => {
        try { file.destroy(); } catch {}
      });
      file.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4',
      });
      const file = fsSync.createReadStream(paths.finalMp4);
      file.on('error', () => {
        try { file.destroy(); } catch {}
      });
      res.on('close', () => {
        try { file.destroy(); } catch {}
      });
      file.pipe(res);
    }
  });

  // Never allow /api/* requests to fall through to Vite HTML or Express HTML error pages
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: err.message });
    }
    const errObj = err as { type?: string; status?: number; statusCode?: number; message?: string };
    if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      return res.status(413).json({ error: 'Request payload too large.' });
    }
    const status =
      typeof errObj?.status === 'number'
        ? errObj.status
        : typeof errObj?.statusCode === 'number'
          ? errObj.statusCode
          : 500;
    console.error('[api] Unhandled API error:', err);
    return res.status(status).json({ error: errObj?.message || 'Internal server error' });
  });

  return app;
}

export async function startServer(portOverride?: number, hostOverride?: string) {
  const listenPort = portOverride ?? PORT;
  const listenHost = hostOverride ?? HOST;
  const portRef = { current: listenPort };
  const app = createStudioApp({ port: listenPort, portRef });
  const httpServer = http.createServer(app);
  httpServer.on('error', (err) => {
    console.error(`[server] Failed to bind ${listenHost}:${listenPort}:`, err);
    process.exit(1);
  });

  // Vite dev middleware or static dist
  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const viteModName = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ viteModName);
    const vitePromise = createViteServer({
      server: buildViteServerOptions(listenPort, httpServer),
      plugins: [
        {
          name: 'ai-studio-hmr-ws-guard',
          enforce: 'post',
          transform(code: string, id: string) {
            const cleanId = id.split('?')[0].replace(/\\/g, '/');
            if (!cleanId.endsWith('/vite/dist/client/client.mjs')) return;
            let next = code;
            if (hmrDisabled) {
              next = next
                .replace(
                  'transport.connect(createHMRHandler(handleMessage));',
                  '/* HMR disabled: skipped transport.connect */'
                )
                .replace(
                  'send(data) {\n\t\t\twsTransport.send(data);\n\t\t}',
                  'send() {}'
                );
            } else {
              next = next
                .replace(
                  /console\.error\(`\[vite\] failed to connect to websocket \(\$\{e\}\)\. `\);\s*throw e;/,
                  'console.debug("[vite] websocket unavailable, continuing without HMR.");'
                )
                .replace(
                  /console\.error\(`\[vite\] failed to connect to websocket[\s\S]*?`\);/,
                  'console.debug("[vite] websocket unavailable, continuing without HMR.");'
                );
            }
            return next === code ? undefined : { code: next, map: null };
          },
        },
      ],
      appType: 'spa',
    });

    vitePromise.catch((err: unknown) => {
      console.error('[vite] Dev middleware initialization failed:', err);
    });

    app.use((req, res, next) => {
      vitePromise
        .then((vite: { middlewares: express.RequestHandler }) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = process.env.STUDIO_STATIC_DIR?.trim()
      ? path.resolve(process.env.STUDIO_STATIC_DIR.trim())
      : resolveResourcePath('dist');
    app.use(express.static(distDir));
    app.get('/render.html', (_req, res) => {
      res.sendFile(path.join(distDir, 'render.html'));
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(listenPort, listenHost, () => {
      const addr = httpServer.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      portRef.current = boundPort;
      console.log(`AI Cartoon Shorts Studio listening on http://${listenHost === '0.0.0.0' ? 'localhost' : listenHost}:${boundPort}`);
      console.log(`STUDIO_SERVER_LISTENING port=${boundPort}`);
      resolve();
    });
  });
  return httpServer;
}

declare const __filename: string | undefined;

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    const resolved = fsSync.realpathSync(path.resolve(process.argv[1]));
    const entryPath =
      typeof __filename === 'string' && __filename
        ? __filename
        : fileURLToPath(import.meta.url);
    const selfPath = fsSync.realpathSync(entryPath);
    return resolved === selfPath;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[server] Fatal startup error:', err);
    process.exit(1);
  });
}
