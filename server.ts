import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { CHARACTER_CATALOG } from './src/engine/cast';
import { createMountainManDemoProject } from './src/shared/demoProject';
import type { EnvironmentBiome, Project, ShotPlan, StoryIdea } from './src/shared/types';
import { analyzeVoiceTiming, buildProjectAudio } from './server/audioSynth';
import {
  ELEVENLABS_VOICES,
  generateElevenLabsNarration,
  isElevenLabsConfigured,
  listElevenLabsVoices,
} from './server/elevenlabs';
import { generateIdeas, generateScript, generateShotPlan, generateTtsNarration } from './server/gemini';
import {
  cancelRenderJob,
  generateContactSheet,
  isJobRunning,
  startAutoProduceJob,
  startRenderJob,
} from './server/renderer';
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

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      elevenlabsConfigured: isElevenLabsConfigured(),
    });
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
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
        biome?: EnvironmentBiome;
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

      if (proj.timing?.words?.length) {
        const fps = shotPlan.fps || 30;
        shotPlan.shots = shotPlan.shots.map((shot) => ({
          ...shot,
          speechWordFrames: proj.timing!.words
            .filter((word) => word.end * fps > shot.startFrame && word.start * fps < shot.endFrame)
            .map((word) => [Math.max(shot.startFrame, Math.round(word.start * fps)), Math.min(shot.endFrame, Math.max(Math.round(word.start * fps) + 1, Math.round(word.end * fps)))] as [number, number]),
        }));
      }
      proj.shotPlan = shotPlan;
      proj.audio.musicMood = targetMood;
      proj.render.totalFrames = shotPlan.totalFrames;
      proj.render.hasContactSheet = false;
      proj.stage = Math.max(proj.stage, 4);
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Regenerate one selected shot while preserving every other shot and the locked cast.
  app.post('/api/projects/:id/shots/:index/regenerate', async (req, res) => {
    try {
      const proj = await getProject(paramId(req));
      if (!proj) return res.status(404).json({ error: 'Project not found' });
      if (!proj.shotPlan?.shots?.length) return res.status(400).json({ error: 'Generate a shot plan first.' });
      const index = Number(req.params.index);
      const current = proj.shotPlan.shots[index];
      if (!Number.isInteger(index) || !current) return res.status(404).json({ error: 'Shot not found.' });
      const direction = typeof req.body?.direction === 'string' ? req.body.direction.slice(0, 500) : '';
      const freshPlan = await generateShotPlan({
        title: proj.title,
        script: proj.script,
        visualPlanSummary: `${proj.visualPlanSummary || ''}\nRegenerate shot ${index + 1}: ${direction || 'Create a clearer, more cinematic alternative while preserving story continuity.'}`,
        characters: proj.shotPlan.characters,
        preserveCharacters: true,
        timing: proj.timing,
        biome: proj.shotPlan.biome,
        targetDurationSec: proj.audio.voiceDurationSec || proj.targetDurationSec,
        musicMood: proj.shotPlan.musicMood,
      });
      if (!freshPlan.shots.length) throw new Error('The shot director returned no replacement shots.');
      const candidate = freshPlan.shots[index] || freshPlan.shots.reduce((best, shot) =>
        Math.abs(shot.startFrame - current.startFrame) < Math.abs(best.startFrame - current.startFrame) ? shot : best,
      freshPlan.shots[0]);
      const replacement = {
        ...candidate,
        id: current.id,
        index: current.index,
        startFrame: current.startFrame,
        endFrame: current.endFrame,
        speechWordFrames: current.speechWordFrames,
      };
      proj.shotPlan = {
        ...proj.shotPlan,
        shots: proj.shotPlan.shots.map((shot, i) => i === index ? replacement : shot),
      };
      proj.render.hasContactSheet = false;
      proj.render.hasVideo = false;
      await saveProject(proj);
      res.json(proj);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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

  app.get('/api/projects/:id/subtitles', (req, res) => {
    const paths = projectPaths(paramId(req));
    if (!fsSync.existsSync(paths.subtitlesSrt)) return res.status(404).json({ error: 'Subtitles are created after rendering.' });
    res.download(paths.subtitlesSrt, `${paramId(req)}.srt`);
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

    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${id}.mp4"`);
    }

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunksize = end - start + 1;
      const file = fsSync.createReadStream(paths.finalMp4, { start, end });
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': 'video/mp4',
      });
      file.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4',
      });
      fsSync.createReadStream(paths.finalMp4).pipe(res);
    }
  });

  // Vite dev middleware or static dist
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Cartoon Shorts Studio listening on http://localhost:${PORT}`);
  });
}

startServer();
