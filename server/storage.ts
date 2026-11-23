import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeAgentAssignments } from '../src/shared/agents';
import { createMountainManDemoProject, createPigWarDemoProject } from '../src/shared/demoProject';
import type { Project } from '../src/shared/types';
import { getProjectsRoot } from './desktopConfig';

export const DATA_ROOT = getProjectsRoot();

export function projectDir(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) throw new Error('Invalid project id');
  return path.join(getProjectsRoot(), safe);
}

export function projectPaths(id: string) {
  const dir = projectDir(id);
  return {
    dir,
    json: path.join(dir, 'project.json'),
    audioDir: path.join(dir, 'audio'),
    stillsDir: path.join(dir, 'stills'),
    framesDir: path.join(dir, 'frames'),
    outDir: path.join(dir, 'out'),
    musicWav: path.join(dir, 'audio', 'music.wav'),
    sfxWav: path.join(dir, 'audio', 'sfx.wav'),
    mixWav: path.join(dir, 'audio', 'mix.wav'),
    masterWav: path.join(dir, 'audio', 'master.wav'),
    voiceWav: path.join(dir, 'audio', 'voice_48k.wav'),
    contactSheet: path.join(dir, 'stills', 'sheet.jpg'),
    finalMp4: path.join(dir, 'out', 'final.mp4'),
  };
}

export async function ensureProjectDirs(id: string) {
  const p = projectPaths(id);
  await fs.mkdir(p.dir, { recursive: true });
  await fs.mkdir(p.audioDir, { recursive: true });
  await fs.mkdir(p.stillsDir, { recursive: true });
  await fs.mkdir(p.framesDir, { recursive: true });
  await fs.mkdir(p.outDir, { recursive: true });
  return p;
}

export async function initStorage(): Promise<void> {
  const projectsRoot = getProjectsRoot();
  await fs.mkdir(projectsRoot, { recursive: true });
  const demoId = 'demo-mountain-man';
  const p = projectPaths(demoId);
  try {
    await fs.access(p.json);
  } catch {
    const demo = createMountainManDemoProject();
    await saveProject(demo);
  }
  const pigWarId = 'demo-pig-war';
  const pPig = projectPaths(pigWarId);
  let needsPigWarSeed = false;
  try {
    const raw = await fs.readFile(pPig.json, 'utf8');
    const existing = JSON.parse(raw) as Project;
    const shot2 = existing.shotPlan?.shots?.find((s) => s.id === 'shot_2');
    const shot4 = existing.shotPlan?.shots?.find((s) => s.id === 'shot_4');
    const ship1 = shot4?.sceneObjects?.find((o) => o.kind === 'warship');
    const shot6 = existing.shotPlan?.shots?.find((s) => s.id === 'shot_6');
    const shot7 = existing.shotPlan?.shots?.find((s) => s.id === 'shot_7');
    // Refresh seeded demo automatically if it still carries legacy burst hint, overlapping warships, emperor glow washout, or clipped shot_7 framing
    if (
      (shot2?.fxHints || []).includes('burst') ||
      !ship1 ||
      ship1.x < -12 ||
      ship1.z > -32 ||
      Math.abs(ship1.rotY || 0) < 0.5 ||
      Math.abs(ship1.rotY || 0) > 0.95 ||
      (shot6?.fxHints || []).includes('glow') ||
      (shot7?.camStartPos?.[1] ?? 0) < 2.0
    ) {
      needsPigWarSeed = true;
    }
  } catch {
    needsPigWarSeed = true;
  }
  if (needsPigWarSeed) {
    const demoPig = createPigWarDemoProject();
    await saveProject(demoPig);
  }

  // Recover any projects left in an active render state after an unexpected server restart
  // and ensure required subdirectories & media flags match artifacts on disk.
  const activeStates = new Set(['audio', 'planning', 'stills', 'frames', 'muxing', 'qa']);
  const entries = await fs.readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const jsonPath = path.join(projectsRoot, e.name, 'project.json');
    try {
      const raw = await fs.readFile(jsonPath, 'utf8');
      const parsed = JSON.parse(raw) as Project;
      const projId = parsed?.id || e.name;
      const paths = await ensureProjectDirs(projId);
      let dirty = false;

      if (parsed?.render && activeStates.has(parsed.render.state)) {
        parsed.render = {
          ...parsed.render,
          state: 'failed',
          stageLabel: 'Interrupted by server restart — ready to retry.',
          etaSeconds: null,
          updatedAt: new Date().toISOString(),
        };
        dirty = true;
      }

      if (parsed?.render?.hasVideo) {
        const hasMp4 = await fs.access(paths.finalMp4).then(() => true, () => false);
        if (!hasMp4) {
          parsed.render.hasVideo = false;
          dirty = true;
        }
      }
      if (parsed?.render?.hasContactSheet) {
        const hasSheet = await fs.access(paths.contactSheet).then(() => true, () => false);
        if (!hasSheet) {
          parsed.render.hasContactSheet = false;
          dirty = true;
        }
      }
      if (parsed?.audio?.hasVoiceAudio) {
        const rawVoice = await findRawVoiceFile(projId);
        const hasVoiceWav = await fs.access(paths.voiceWav).then(() => true, () => false);
        if (!rawVoice && !hasVoiceWav) {
          parsed.audio.hasVoiceAudio = false;
          dirty = true;
        }
      }
      if (parsed?.audio?.hasMixedAudio) {
        const hasMaster = await fs.access(paths.masterWav).then(() => true, () => false);
        if (!hasMaster) {
          parsed.audio.hasMixedAudio = false;
          dirty = true;
        }
      }

      if (dirty) {
        await saveProject(parsed);
      }
    } catch {
      // ignore malformed project folders
    }
  }
}

export async function listProjects(): Promise<Project[]> {
  const projectsRoot = getProjectsRoot();
  await fs.mkdir(projectsRoot, { recursive: true });
  const entries = await fs.readdir(projectsRoot, { withFileTypes: true });
  const out: Project[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const raw = await fs.readFile(path.join(projectsRoot, e.name, 'project.json'), 'utf8');
      const parsed = JSON.parse(raw) as Project;
      parsed.agents = normalizeAgentAssignments(parsed.agents);
      out.push(parsed);
    } catch {
      // ignore malformed folders
    }
  }
  out.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  return out;
}

export async function getProject(id: string): Promise<Project | null> {
  try {
    const p = projectPaths(id);
    const raw = await fs.readFile(p.json, 'utf8');
    const parsed = JSON.parse(raw) as Project;
    parsed.agents = normalizeAgentAssignments(parsed.agents);
    return parsed;
  } catch {
    return null;
  }
}

export async function saveProject(project: Project): Promise<Project> {
  const p = await ensureProjectDirs(project.id);
  project.agents = normalizeAgentAssignments(project.agents);
  project.updatedAt = new Date().toISOString();
  await fs.writeFile(p.json, JSON.stringify(project, null, 2), 'utf8');
  return project;
}

export async function deleteProject(id: string): Promise<void> {
  const dir = projectDir(id);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function findRawVoiceFile(id: string): Promise<string | null> {
  const p = projectPaths(id);
  try {
    const files = await fs.readdir(p.audioDir);
    const match = files.find((f) => f.startsWith('voice_raw'));
    return match ? path.join(p.audioDir, match) : null;
  } catch {
    return null;
  }
}
