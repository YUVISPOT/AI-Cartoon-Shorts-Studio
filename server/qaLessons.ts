import fs from 'node:fs/promises';
import path from 'node:path';
import type { PreviewQaCategory, QaLesson } from '../src/shared/previewQaTypes';
import type { Project, ShotPlan } from '../src/shared/types';
import { atomicWriteFile } from './renderer';

export const DEFAULT_QA_LESSONS_PATH = path.resolve('data', 'qa-lessons.json');
export const DEFAULT_QA_FIXTURES_DIR = path.resolve('data', 'qa-fixtures');

interface QaLessonsFile {
  version: 1;
  updatedAt: string;
  lessons: QaLesson[];
}

export async function loadQaLessons(lessonsPath = DEFAULT_QA_LESSONS_PATH): Promise<QaLesson[]> {
  try {
    const raw = await fs.readFile(lessonsPath, 'utf8');
    const parsed = JSON.parse(raw) as QaLessonsFile | QaLesson[];
    const list = Array.isArray(parsed) ? parsed : parsed?.lessons;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveQaLessons(
  lessons: QaLesson[],
  lessonsPath = DEFAULT_QA_LESSONS_PATH
): Promise<void> {
  await fs.mkdir(path.dirname(lessonsPath), { recursive: true });
  const payload: QaLessonsFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    lessons,
  };
  await atomicWriteFile(lessonsPath, JSON.stringify(payload, null, 2));
}

export async function recordHumanQaLesson(params: {
  rule: string;
  note: string;
  projectId?: string;
  shotIndex?: number;
  category?: PreviewQaCategory;
  lessonsPath?: string;
}): Promise<QaLesson> {
  const lessonsPath = params.lessonsPath || DEFAULT_QA_LESSONS_PATH;
  const lessons = await loadQaLessons(lessonsPath);
  const now = new Date().toISOString();
  const normalizedRule = params.rule.trim().replace(/\s+/g, ' ');
  const key = normalizedRule.toLowerCase();

  const existing = lessons.find((l) => l.rule.trim().toLowerCase() === key);
  if (existing) {
    existing.usesCount += 1;
    existing.updatedAt = now;
    existing.note = params.note.trim();
    if (params.projectId) existing.projectId = params.projectId;
    if (typeof params.shotIndex === 'number') existing.shotIndex = params.shotIndex;
    await saveQaLessons(lessons, lessonsPath);
    return existing;
  }

  const entry: QaLesson = {
    id: `lesson_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    rule: normalizedRule,
    note: params.note.trim(),
    projectId: params.projectId,
    shotIndex: params.shotIndex,
    category: params.category,
    createdAt: now,
    updatedAt: now,
    usesCount: 1,
  };

  const next = [entry, ...lessons].slice(0, 100);
  await saveQaLessons(next, lessonsPath);
  return entry;
}

export async function getTopQaLessons(
  limit = 8,
  lessonsPath = DEFAULT_QA_LESSONS_PATH
): Promise<QaLesson[]> {
  const lessons = await loadQaLessons(lessonsPath);
  return [...lessons]
    .sort((a, b) => {
      if (b.usesCount !== a.usesCount) return b.usesCount - a.usesCount;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    })
    .slice(0, Math.max(0, limit));
}

export function formatQaLessonsPromptBlock(lessons: ReadonlyArray<QaLesson>): string {
  if (!lessons.length) return '';
  const lines = lessons.map((l, idx) => `${idx + 1}. ${l.rule}`);
  return `\nLEARNED QA LESSONS FROM PAST REVIEWS (strictly avoid these mistakes across every shot):\n${lines.join('\n')}\n`;
}

export async function saveQaFixture(params: {
  project: Pick<Project, 'id' | 'title' | 'script'>;
  shotPlan: ShotPlan;
  note?: string;
  shotIndex?: number;
  fixturesDir?: string;
}): Promise<string> {
  const dir = params.fixturesDir || DEFAULT_QA_FIXTURES_DIR;
  await fs.mkdir(dir, { recursive: true });
  const safeId = String(params.project.id || 'project').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeId}.json`;
  const outPath = path.join(dir, fileName);
  const payload = {
    savedAt: new Date().toISOString(),
    projectId: params.project.id,
    title: params.project.title,
    script: params.project.script,
    lastHumanNote: params.note || null,
    flaggedShotIndex: typeof params.shotIndex === 'number' ? params.shotIndex : null,
    shotPlan: params.shotPlan,
  };
  await atomicWriteFile(outPath, JSON.stringify(payload, null, 2));
  return outPath;
}
