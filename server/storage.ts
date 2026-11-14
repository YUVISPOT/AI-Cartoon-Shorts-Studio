import fs from 'node:fs/promises';
import path from 'node:path';
import { createMountainManDemoProject } from '../src/shared/demoProject';
import type { Project } from '../src/shared/types';

export const DATA_ROOT = path.resolve(process.cwd(), 'data', 'projects');

export function projectDir(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) throw new Error('Invalid project id');
  return path.join(DATA_ROOT, safe);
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
    subtitlesSrt: path.join(dir, 'out', 'subtitles.srt'),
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
  await fs.mkdir(DATA_ROOT, { recursive: true });
  const demoId = 'demo-mountain-man';
  const p = projectPaths(demoId);
  try {
    await fs.access(p.json);
  } catch {
    const demo = createMountainManDemoProject();
    await saveProject(demo);
  }
}

export async function listProjects(): Promise<Project[]> {
  await fs.mkdir(DATA_ROOT, { recursive: true });
  const entries = await fs.readdir(DATA_ROOT, { withFileTypes: true });
  const out: Project[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const raw = await fs.readFile(path.join(DATA_ROOT, e.name, 'project.json'), 'utf8');
      out.push(JSON.parse(raw) as Project);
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
    return JSON.parse(raw) as Project;
  } catch {
    return null;
  }
}

export async function saveProject(project: Project): Promise<Project> {
  const p = await ensureProjectDirs(project.id);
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
