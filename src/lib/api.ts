import type { EnvironmentBiome, Project, ShotPlan, StoryIdea } from '../shared/types';

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(text || `Request failed (${res.status})`);
  }
  if (!res.ok) {
    const errMsg = (data as { error?: string })?.error || `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export interface ElevenLabsVoiceOption {
  id: string;
  name: string;
  description: string;
}

export interface AutoProducePayload {
  title?: string;
  script: string;
  provider: 'elevenlabs' | 'gemini';
  elevenlabsVoiceId?: string;
  voiceName?: string;
  voiceStyle?: string;
  biome: EnvironmentBiome | 'auto';
  musicMood: ShotPlan['musicMood'];
  musicEnabled: boolean;
  sfxEnabled: boolean;
  resolution: '1080x1920' | '540x960';
}

export const api = {
  health: () => reqJson<{ ok: boolean; geminiConfigured: boolean; elevenlabsConfigured: boolean }>('/api/health'),
  elevenlabsVoices: () => reqJson<{ configured: boolean; voices: ElevenLabsVoiceOption[] }>('/api/elevenlabs/voices'),
  listProjects: () => reqJson<Project[]>('/api/projects'),
  getProject: (id: string) => reqJson<Project>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (body: { title?: string; genre?: string; targetDurationSec?: number; biome?: EnvironmentBiome }) =>
    reqJson<Project>('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateProject: (id: string, patch: Partial<Project>) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  deleteProject: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  resetDemo: () => reqJson<Project>('/api/projects/demo-reset', { method: 'POST' }),

  generateIdeas: (body: { projectId?: string; topic?: string; genre?: string; targetDurationSec?: number }) =>
    reqJson<{ ideas: StoryIdea[] }>('/api/gemini/ideas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  generateScript: (body: { projectId: string; idea: StoryIdea; targetDurationSec: number; voicePaceWps?: number }) =>
    reqJson<{ script: string; visualPlanSummary: string; recommendedBiome: EnvironmentBiome }>('/api/gemini/script', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  generateTts: (
    id: string,
    body: {
      script: string;
      provider?: 'elevenlabs' | 'gemini';
      voiceId?: string;
      modelId?: string;
      voiceName?: string;
      voiceStyle?: string;
    }
  ) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  uploadVoice: async (id: string, file: File): Promise<Project> => {
    const fd = new FormData();
    fd.append('audio', file);
    return reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/voice-upload`, {
      method: 'POST',
      body: fd,
    });
  },

  mixAudio: (id: string, body: { musicEnabled: boolean; sfxEnabled: boolean; musicMood: ShotPlan['musicMood'] }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/audio-mix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  generateShotPlan: (id: string, body: { biome: EnvironmentBiome; musicMood: ShotPlan['musicMood'] }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/shot-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  regenerateShot: (id: string, shotIndex: number, instruction?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/shots/${shotIndex}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction }),
    }),

  generateContactSheet: (id: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/contact-sheet`, { method: 'POST' }),

  autoProduce: (id: string, body: AutoProducePayload) =>
    reqJson<{ ok: boolean; message: string }>(`/api/projects/${encodeURIComponent(id)}/auto-produce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  startRender: (id: string, body: { resolution: '1080x1920' | '540x960'; allowInstrumental: boolean }) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  cancelRender: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/render/cancel`, { method: 'POST' }),
};
