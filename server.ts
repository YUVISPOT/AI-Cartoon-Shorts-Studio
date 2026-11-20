import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { CHARACTER_CATALOG } from './src/engine/cast';
import { createMountainManDemoProject, createPigWarDemoProject } from './src/shared/demoProject';
import { buildSubtitleChunks, generateSrt } from './src/shared/timing';
import type { EnvironmentBiome, Project, ShotPlan, StoryIdea } from './src/shared/types';
import { analyzeVoiceTiming, buildProjectAudio } from './server/audioSynth';
import { generateCharacterModelAssets } from './server/characterModels';
import {
  ELEVENLABS_VOICES,
  generateElevenLabsNarration,
  isElevenLabsConfigured,
  listElevenLabsVoices,
} from './server/elevenlabs';
import {
  generateIdeas,
  generateScript,
  generateShotPlan,
  generateTtsNarration,
  isRateLimitError,
  regenerateSingleShot,
} from './server/gemini';

function httpStatusForError(err: unknown): number {
  return isRateLimitError(err) ? 429 : 500;
}
import {
  cancelRenderJob,
  generateContactSheet,
  isJobRunning,
  runProjectFrameReview,
  startAutoProduceJob,
  startRenderJob,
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
  deleteProject,
  ensureProjectDirs,
  findRawVoiceFile,
  getProject,
  initStorage,
  listProjects,
  projectPaths,
  saveProject,
} from './server/storage';

const PORT = Number(process.env.PORT) || 3000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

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
  return {
    id,
    title: params.title?.trim() || 'Untitled Cartoon Short',
    genre: params.genre?.trim() || 'Historical & Folklore',
    targetDurationSec: dur,
    createdAt: now,
    updatedAt: now,
    stage: 1,
    selectedIdea: null,
    ideas: [],
    script: '',
    scriptApproved: false,
    visualPlanSummary: '',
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
    },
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

async function startServer() {
  await initStorage();
  await initAssetLibraryCache();

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      elevenlabsConfigured: isElevenLabsConfigured(),
    });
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
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('GEMINI_API_KEY is not configured')
        ? 400
        : isRateLimitError(err)
          ? 429
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/assets/:id/regenerate', async (req, res) => {
    try {
      const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const result = await regenerateSpriteAsset(rawId);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('not found')
        ? 404
        : msg.includes('GEMINI_API_KEY is not configured')
          ? 400
          : isRateLimitError(err)
            ? 429
            : 500;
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
    try {
      await deleteProject(paramId(req));
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
        proj.audio.voiceName = elRes.voiceName;
        proj.audio.voiceFileName = `elevenlabs-${elRes.voiceName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.mp3`;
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
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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

  // Stage 4: Generate Structured Shot Plan with Gemini
  app.post('/api/projects/:id/shot-plan', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { biome, musicMood, preserveCharacters } = (req.body || {}) as {
        biome?: EnvironmentBiome | 'auto';
        musicMood?: ShotPlan['musicMood'];
        preserveCharacters?: boolean;
      };
      const targetBiome = biome || proj.shotPlan?.biome || 'town_square';
      const targetMood = musicMood || proj.audio.musicMood || 'folk_march';

      const shotPlan = await generateShotPlan({
        title: proj.title,
        script: proj.script,
        visualPlanSummary: proj.visualPlanSummary,
        characters: proj.shotPlan?.characters || [],
        preserveCharacters: preserveCharacters ?? Boolean(proj.shotPlan?.characters?.length),
        timing: proj.timing,
        biome: targetBiome,
        targetDurationSec: proj.audio.voiceDurationSec || proj.targetDurationSec,
        musicMood: targetMood,
      });

      const characterModels = await generateCharacterModelAssets(shotPlan, proj.id);
      proj.shotPlan = characterModels.plan;
      proj.audio.musicMood = targetMood;
      proj.render.totalFrames = characterModels.plan.totalFrames;
      proj.render.hasContactSheet = false;
      proj.stage = Math.max(proj.stage, 4);
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(httpStatusForError(err)).json({ error: err instanceof Error ? err.message : String(err) });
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

      proj.shotPlan = updatedPlan;
      proj.render.hasContactSheet = false;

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

  // Stage 5: Look-Check Contact Sheet
  app.post('/api/projects/:id/contact-sheet', async (req, res) => {
    try {
      const updated = await generateContactSheet(paramId(req), PORT);
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/projects/:id/contact-sheet', (req, res) => {
    const paths = projectPaths(paramId(req));
    if (!fsSync.existsSync(paths.contactSheet)) {
      return res.status(404).json({ error: 'Contact sheet not yet generated.' });
    }
    res.sendFile(paths.contactSheet);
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
      };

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
        },
        PORT
      );

      res.status(202).json({ ok: true, message: 'Auto-production started.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stage 6: Render MP4 Job & Export
  app.post('/api/projects/:id/render', async (req, res) => {
    try {
      const id = paramId(req);
      const proj = await getProject(id);
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      const { resolution = '1080x1920', allowInstrumental = false } = (req.body || {}) as {
        resolution?: '1080x1920' | '540x960';
        allowInstrumental?: boolean;
      };

      // Launch job in background
      void startRenderJob(id, resolution, allowInstrumental, PORT);
      res.status(202).json({ ok: true, message: 'Render job started.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/projects/:id/render/cancel', (req, res) => {
    cancelRenderJob(paramId(req));
    res.json({ ok: true });
  });

  app.get('/api/projects/:id/video', (req: Request, res: Response) => {
    const id = paramId(req);
    const paths = projectPaths(id);
    if (!fsSync.existsSync(paths.finalMp4)) {
      return res.status(404).json({ error: 'Final MP4 has not been rendered yet.' });
    }
    const stat = fsSync.statSync(paths.finalMp4);
    const fileSize = stat.size;
    const range = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${id}.mp4"`);
    }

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

  const httpServer = http.createServer(app);

  // Vite dev middleware or static dist
  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        port: PORT,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      plugins: [
        {
          name: 'ai-studio-hmr-ws-guard',
          enforce: 'post',
          transform(code, id) {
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
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/render.html', (_req, res) => {
      res.sendFile(path.join(distDir, 'render.html'));
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Cartoon Shorts Studio listening on http://localhost:${PORT}`);
  });
}

startServer();
