import type {
  AgentAssignment,
  AgentRoleId,
  ArtDirectionLock,
  AudioQaReport,
  BlenderBridgeStatus,
  BlenderRenderConfig,
  BlenderResolution,
  CharacterOutfit,
  EnvironmentBiome,
  GeneratedImageAssetMeta,
  LocalBlenderSettings,
  LocalBridgeHardwareInfo,
  LocalBridgeHealthResponse,
  Project,
  ProjectVersionMeta,
  QcValidationReport,
  RenderHistoryEntry,
  SceneObjectKind,
  ShotPlan,
  StoryIdea,
} from '../shared/types';
import type { PreviewQaState, QaHumanNoteRecord, QaLesson } from '../shared/previewQaTypes';

export interface LocalBridgeServerStateResponse {
  settings: LocalBlenderSettings;
  serverPaired: boolean;
  tokenPrefix?: string | null;
  probe: {
    reachable: boolean;
    health: LocalBridgeHealthResponse | null;
    error?: string;
  };
}

export interface LocalBridgeTestResponse {
  ok: boolean;
  reachable: boolean;
  latencyMs: number | null;
  paired: boolean;
  tokenValid: boolean;
  hardware: LocalBridgeHardwareInfo | null;
  bridgeUrl: string;
  error?: string;
}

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
  agents?: Partial<Record<AgentRoleId, Partial<AgentAssignment>>>;
  deferRenderToClientBridge?: boolean;
  renderTarget?: 'auto' | 'blender' | 'webgl_preview';
}

export interface DesktopSettingsView {
  desktopMode: boolean;
  dataDir: string;
  resourcesDir: string;
  hasGeminiKey: boolean;
  geminiKeySource: 'settings' | 'env' | 'none';
  geminiKeyMask: string | null;
  hasElevenlabsKey: boolean;
  elevenlabsKeySource: 'settings' | 'env' | 'none';
  elevenlabsKeyMask: string | null;
  blenderPath: string;
  pythonPath: string;
  ffmpegPath: string;
  updatedAt: string | null;
}

export interface DependencyCheckItem {
  id: 'blender' | 'python' | 'ffmpeg' | 'ffprobe' | 'bridgeScript';
  label: string;
  found: boolean;
  required: boolean;
  path: string | null;
  version: string | null;
  details?: string;
  helpHint: string;
}

export interface DependencyCheckReport {
  checkedAt: string;
  platform: string;
  allRequiredReady: boolean;
  items: DependencyCheckItem[];
}

export interface DesktopStatusResponse {
  ok: boolean;
  desktopMode: boolean;
  port: number;
  settings: DesktopSettingsView;
  dependencies: DependencyCheckReport;
  bridge: LocalBridgeServerStateResponse | null;
}

export interface DesktopArtifactInfo {
  kind: 'portable' | 'installer' | 'zip';
  filename: string;
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

export interface DesktopPackageStatus {
  electronCompiled: boolean;
  installer: DesktopArtifactInfo | null;
  portable: DesktopArtifactInfo | null;
  zip: DesktopArtifactInfo | null;
  buildScriptAvailable: boolean;
}

export const api = {
  health: () =>
    reqJson<{
      ok: boolean;
      ready?: boolean;
      desktopMode?: boolean;
      port?: number;
      geminiConfigured: boolean;
      elevenlabsConfigured: boolean;
    }>('/api/health'),
  getDesktopSettings: () => reqJson<DesktopSettingsView>('/api/desktop/settings'),
  updateDesktopSettings: (body: {
    geminiApiKey?: string;
    clearGeminiApiKey?: boolean;
    elevenlabsApiKey?: string;
    clearElevenlabsApiKey?: boolean;
    blenderPath?: string;
    pythonPath?: string;
    ffmpegPath?: string;
  }) =>
    reqJson<{ ok: boolean; settings: DesktopSettingsView }>('/api/desktop/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  testGeminiKey: () => reqJson<{ ok: boolean; message?: string; error?: string }>('/api/desktop/settings/test-gemini', {
    method: 'POST',
  }),
  getDesktopDependencies: () => reqJson<DependencyCheckReport>('/api/desktop/dependencies'),
  getDesktopStatus: () => reqJson<DesktopStatusResponse>('/api/desktop/status'),
  getDesktopPackage: () => reqJson<DesktopPackageStatus>('/api/desktop/package'),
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

  analyzeScript: (id: string, body?: { script?: string; title?: string }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }),

  runResearch: (id: string, body?: { script?: string; title?: string; force?: boolean }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/research`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }),

  buildBlueprint: (id: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/blueprint`, {
      method: 'POST',
    }),

  updateArtLock: (id: string, patch: Partial<ArtDirectionLock>) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/art-lock`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  toggleCharacterLock: (id: string, charId: string, locked: boolean) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/character-bible/${encodeURIComponent(charId)}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked }),
    }),

  regenerateCharacterBible: (id: string, charId: string, instruction?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/character-bible/${encodeURIComponent(charId)}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(instruction ? { instruction } : {}),
    }),

  generatePropModel: (
    id: string,
    body: {
      name: string;
      description?: string;
      eraNotes?: string;
      category?: 'prop' | 'furniture' | 'vehicle' | 'structure' | 'foliage';
      instruction?: string;
      attachToShotIndex?: number;
      forceRegenerate?: boolean;
    }
  ) =>
    reqJson<{
      project: Project;
      assetId: string;
      cached: boolean;
      fallbackUsed: boolean;
      budgetUsed: number;
      budgetLimit: number;
      modelUsed: string;
    }>(`/api/projects/${encodeURIComponent(id)}/props/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  acceptPropModel: (id: string, propId: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/props/${encodeURIComponent(propId)}/accept`, {
      method: 'POST',
    }),

  regeneratePropModel: (id: string, propId: string, instruction?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/props/${encodeURIComponent(propId)}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(instruction ? { instruction } : {}),
    }),

  regenerateEnvironmentBlueprint: (id: string, shotIdx = 0, instruction?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/environments/${shotIdx}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(instruction ? { instruction } : {}),
    }),

  generateShotPlan: (id: string, body: { biome: EnvironmentBiome; musicMood: ShotPlan['musicMood'] }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/shot-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  updateAgents: (id: string, agents: Partial<Record<AgentRoleId, Partial<AgentAssignment>>>) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/agents`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agents),
    }),

  runAgent: (id: string, role: AgentRoleId, focusNote?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/agents/${encodeURIComponent(role)}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(focusNote ? { focusNote } : {}),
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

  startRender: (
    id: string,
    body: { resolution: '1080x1920' | '540x960'; allowInstrumental: boolean; renderMode?: 'auto' | 'cloud' | 'local_blender' }
  ) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  cancelRender: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/render/cancel`, { method: 'POST' }),

  blenderStatus: () => reqJson<BlenderBridgeStatus>('/api/blender/status'),

  generateBlenderToken: () =>
    reqJson<{ token: string; tokenPrefix: string; createdAt: string }>('/api/blender/token', {
      method: 'POST',
    }),

  revokeBlenderToken: () =>
    reqJson<{ ok: boolean }>('/api/blender/token', {
      method: 'DELETE',
    }),

  queueBlenderRender: (id: string, body: BlenderRenderConfig) =>
    reqJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/blender/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  importBlenderRender: async (id: string, file: File): Promise<Project> => {
    const fd = new FormData();
    fd.append('file', file);
    return reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/blender/import`, {
      method: 'POST',
      body: fd,
    });
  },

  // Automatic Local Blender Bridge (127.0.0.1:17420)
  localBridgeStatus: () => reqJson<LocalBridgeServerStateResponse>('/api/blender/local-bridge/status'),

  testLocalBridge: (bridgeUrl?: string) =>
    reqJson<LocalBridgeTestResponse>('/api/blender/local-bridge/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bridgeUrl ? { bridgeUrl } : {}),
    }),

  updateLocalBridgeSettings: (patch: Partial<LocalBlenderSettings>) =>
    reqJson<{ ok: boolean; settings: LocalBlenderSettings }>('/api/blender/local-bridge/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  pairLocalBridgeOnServer: (code: string, bridgeUrl?: string) =>
    reqJson<{ ok: boolean; paired: boolean; hardware: LocalBridgeHardwareInfo }>(
      '/api/blender/local-bridge/pair',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, bridgeUrl }),
      }
    ),

  unpairLocalBridgeOnServer: () =>
    reqJson<{ ok: boolean }>('/api/blender/local-bridge/pair', {
      method: 'DELETE',
    }),

  getProjectBlenderManifest: (id: string, cfg: BlenderRenderConfig) => {
    const qs = new URLSearchParams({
      engine: cfg.engine,
      qualityPreset: cfg.qualityPreset || 'draft',
      samples: String(cfg.samples),
      device: cfg.device,
      resolution: cfg.resolution,
    });
    if (cfg.frameStep) qs.set('frameStep', String(cfg.frameStep));
    return reqJson<Record<string, unknown>>(`/api/projects/${encodeURIComponent(id)}/blender/manifest?${qs.toString()}`);
  },

  startServerLocalBlenderRender: (
    id: string,
    body: Partial<BlenderRenderConfig> & { allowInstrumental?: boolean }
  ) =>
    reqJson<{ ok: boolean; message: string }>(`/api/projects/${encodeURIComponent(id)}/blender/local-render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  updateProjectLocalBlenderStatus: (id: string, patch: Record<string, unknown>) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/blender/local-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  uploadProjectBlenderBatchFrames: async (
    id: string,
    zipBytes: Blob,
    params: { batchIndex: number; finalize: boolean; engineLabel: string; resolution: BlenderResolution }
  ): Promise<Project> => {
    const qs = new URLSearchParams({
      batchIndex: String(params.batchIndex),
      finalize: params.finalize ? '1' : '0',
      engineLabel: params.engineLabel,
      resolution: params.resolution,
    });
    return reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/blender/batch-frames?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip' },
      body: zipBytes,
    });
  },

  // Version Control, Render History, Frame Listing & Automated QC
  listVersions: (id: string) =>
    reqJson<{ versions: ProjectVersionMeta[] }>(`/api/projects/${encodeURIComponent(id)}/versions`),

  saveVersion: (
    id: string,
    body: { label?: string; note?: string; source?: 'manual' | 'auto_restore' | 'pre_export' | 'agent' }
  ) =>
    reqJson<{ meta: ProjectVersionMeta; versions: ProjectVersionMeta[] }>(
      `/api/projects/${encodeURIComponent(id)}/versions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),

  restoreVersion: (id: string, versionId: string) =>
    reqJson<{ project: Project; versions: ProjectVersionMeta[] }>(
      `/api/projects/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST' }
    ),

  getRenderHistory: (id: string) =>
    reqJson<{ renderHistory: RenderHistoryEntry[] }>(
      `/api/projects/${encodeURIComponent(id)}/render-history`
    ),

  listRenderedFrames: (id: string) =>
    reqJson<{ frames: number[]; count: number }>(`/api/projects/${encodeURIComponent(id)}/frames`),

  validateQc: (id: string) =>
    reqJson<{ report: QcValidationReport; project: Project }>(
      `/api/projects/${encodeURIComponent(id)}/validate`,
      { method: 'POST' }
    ),

  approveQcOverride: (
    id: string,
    body: { reason?: string; approvedBy?: string; issueIds?: string[] }
  ) =>
    reqJson<{ project: Project; allowed: boolean }>(
      `/api/projects/${encodeURIComponent(id)}/qc/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),

  runAutonomousQc: (
    id: string,
    body?: {
      autoRepair?: boolean;
      maxRounds?: number;
      targetSceneIndices?: number[];
      forceUnlockManual?: boolean;
      sync?: boolean;
    }
  ) =>
    reqJson<{ ok: boolean; project: Project }>(
      `/api/projects/${encodeURIComponent(id)}/autonomous-qc/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      }
    ),

  inspectSceneQc: (id: string, shotIndex: number) =>
    reqJson<Project>(
      `/api/projects/${encodeURIComponent(id)}/autonomous-qc/inspect-scene/${shotIndex}`,
      { method: 'POST' }
    ),

  regenerateSceneQc: (
    id: string,
    shotIndex: number,
    body?: { instruction?: string; forceUnlock?: boolean }
  ) =>
    reqJson<Project>(
      `/api/projects/${encodeURIComponent(id)}/autonomous-qc/regenerate-scene/${shotIndex}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      }
    ),

  lockScene: (id: string, shotIndex: number, manuallyLocked: boolean) =>
    reqJson<Project>(
      `/api/projects/${encodeURIComponent(id)}/scenes/${shotIndex}/lock`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manuallyLocked }),
      }
    ),

  manualApproveScene: (id: string, shotIndex: number) =>
    reqJson<Project>(
      `/api/projects/${encodeURIComponent(id)}/scenes/${shotIndex}/manual-approve`,
      { method: 'POST' }
    ),

  analyzeStyleBible: async (
    id: string,
    opts: { file?: File; presetKey?: string; manualOverride?: Record<string, unknown> }
  ): Promise<Project> => {
    if (opts.file) {
      const fd = new FormData();
      fd.append('image', opts.file);
      if (opts.presetKey) fd.append('presetKey', opts.presetKey);
      if (opts.manualOverride) fd.append('manualOverride', JSON.stringify(opts.manualOverride));
      return reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/style-bible/analyze`, {
        method: 'POST',
        body: fd,
      });
    }
    return reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/style-bible/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetKey: opts.presetKey,
        manualOverride: opts.manualOverride ? JSON.stringify(opts.manualOverride) : undefined,
      }),
    });
  },

  importTimings: (id: string, body: { timingsJson: unknown; script?: string }) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/timings/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  bakeSprites: (id: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/sprites/bake`, { method: 'POST' }),

  generateLookDev: (id: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/lookdev/generate`, { method: 'POST' }),

  approveLookDev: (id: string, action: 'approve' | 'reject', reason?: string) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/lookdev/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, reason }),
    }),

  approveScene: (id: string, sceneIdx: number, approved: boolean) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/scenes/${sceneIdx}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved }),
    }),

  regenerateCachedScene: (id: string, sceneIdx = 0) =>
    reqJson<Project>(`/api/projects/${encodeURIComponent(id)}/scenes/${sceneIdx}/regenerate-cached`, {
      method: 'POST',
    }),

  runPipeline: (
    id: string,
    body: {
      mode?: 'auto' | 'review';
      provider?: 'elevenlabs' | 'gemini';
      biome?: EnvironmentBiome | 'auto';
      musicMood?: ShotPlan['musicMood'];
      resumeFromGate?: boolean;
    }
  ) =>
    reqJson<{ ok: boolean; project: Project }>(`/api/projects/${encodeURIComponent(id)}/pipeline/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  resumeRender: (id: string, allowInstrumental = true) =>
    reqJson<{ ok: boolean; message: string }>(`/api/projects/${encodeURIComponent(id)}/render/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowInstrumental }),
    }),

  runPreviewQa: (id: string, maxIterations = 6) =>
    reqJson<{ project: Project; previewQa: PreviewQaState; tableText: string }>(
      `/api/projects/${encodeURIComponent(id)}/preview-qa/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxIterations }),
      }
    ),

  submitPreviewQaFeedback: (id: string, body: { note: string; shotIndex?: number }) =>
    reqJson<{
      project: Project;
      previewQa: PreviewQaState;
      noteRecord: QaHumanNoteRecord;
      fixturePath: string;
    }>(`/api/projects/${encodeURIComponent(id)}/preview-qa/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  listQaLessons: () => reqJson<{ lessons: QaLesson[] }>('/api/qa-lessons'),

  generateScenePlate: (
    id: string,
    body: {
      role?: 'background_plate' | 'sky_texture';
      shotIndex?: number;
      description?: string;
      aspectRatio?: '16:9' | '9:16' | '4:1';
      forceRegenerate?: boolean;
    }
  ) =>
    reqJson<{ project: Project; asset: GeneratedImageAssetMeta }>(
      `/api/projects/${encodeURIComponent(id)}/media/plate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),

  generatePropTexture: (
    id: string,
    body: {
      shotIndex: number;
      objectId?: string;
      propKind?: Extract<SceneObjectKind, 'newspaper' | 'document' | 'sign' | 'banner'>;
      suppliedText?: string;
      description?: string;
      forceRegenerate?: boolean;
    }
  ) =>
    reqJson<{ project: Project; asset: GeneratedImageAssetMeta }>(
      `/api/projects/${encodeURIComponent(id)}/media/prop-texture`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),

  generateProjectThumbnail: (
    id: string,
    body: {
      role?: 'youtube_thumbnail' | 'title_card';
      description?: string;
      suppliedText?: string;
      forceRegenerate?: boolean;
    }
  ) =>
    reqJson<{ project: Project; asset: GeneratedImageAssetMeta }>(
      `/api/projects/${encodeURIComponent(id)}/media/thumbnail`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    ),

  editCharacterReferencePhoto: async (
    id: string,
    file: File,
    opts: { characterId?: string; mode?: 'person' | 'place' | 'outfit'; notes?: string; forceRegenerate?: boolean }
  ) => {
    const fd = new FormData();
    fd.append('image', file);
    if (opts.characterId) fd.append('characterId', opts.characterId);
    if (opts.mode) fd.append('mode', opts.mode);
    if (opts.notes) fd.append('notes', opts.notes);
    if (opts.forceRegenerate) fd.append('forceRegenerate', 'true');
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}/media/reference-edit`, {
      method: 'POST',
      body: fd,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }
    if (!res.ok) {
      throw new Error(String(parsed.error || res.statusText || 'Reference image edit failed'));
    }
    return parsed as unknown as {
      project: Project;
      asset: GeneratedImageAssetMeta;
      extractedOutfit: Partial<CharacterOutfit>;
      visualDescription: string;
      characterRenderMode: 'vector';
    };
  },

  runAudioQa: (id: string, force = false) =>
    reqJson<{ project: Project; audioQa: AudioQaReport }>(
      `/api/projects/${encodeURIComponent(id)}/audio/qa`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      }
    ),

  dictatePreviewQaFeedback: async (id: string, audio: Blob | File) => {
    const fd = new FormData();
    const fileName = audio instanceof File ? audio.name : 'feedback.webm';
    fd.append('audio', audio, fileName);
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}/preview-qa/dictate`, {
      method: 'POST',
      body: fd,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }
    if (!res.ok) {
      throw new Error(String(parsed.error || res.statusText || 'Voice feedback transcription failed'));
    }
    return parsed as unknown as {
      project: Project;
      text: string;
      modelUsed: string;
      cached: boolean;
      fallbackUsed: boolean;
      fallbackReason?: string;
      budgetUsed: number;
      budgetLimit: number;
    };
  },
};


