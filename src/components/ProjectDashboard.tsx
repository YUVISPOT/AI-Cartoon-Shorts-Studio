import { useEffect, useState } from 'react';
import { AlertTriangle, Clapperboard, Download, FolderOpen, Loader2, Plus, RotateCcw, Trash2, Wand2 } from 'lucide-react';
import { api, type AutoProducePayload, type DesktopArtifactInfo, type DesktopPackageStatus, type ElevenLabsVoiceOption } from '../lib/api';
import { downloadDesktopArtifact, type DesktopDownloadProgress } from '../lib/desktopDownload';
import { AGENT_ROLES_META, createDefaultAgentAssignments } from '../shared/agents';
import type { AgentAssignment, AgentRoleId, EnvironmentBiome, Project, ShotPlan } from '../shared/types';
import { STAGES } from './TopBar';

interface ProjectDashboardProps {
  projects: Project[];
  geminiConfigured: boolean;
  elevenlabsConfigured: boolean;
  elevenlabsVoices: ElevenLabsVoiceOption[];
  onOpenProject: (project: Project, stage?: number) => void;
  onCreateProject: (data: { title: string; genre: string; targetDurationSec: number; biome: EnvironmentBiome }) => Promise<boolean | void>;
  onAutoProduceNew: (data: AutoProducePayload) => Promise<boolean | void>;
  onDeleteProject: (id: string) => Promise<boolean | void>;
  onResetDemo: () => Promise<boolean | void>;
}

const BIOMES: { id: EnvironmentBiome; label: string; desc: string }[] = [
  { id: 'mountain_village', label: 'Mountain Village & Ridge', desc: 'Rocky ridge pass, mud-brick village, palms & trails' },
  { id: 'town_square', label: 'Cobblestone Town Square', desc: 'Fountain plaza, lampposts, gabled storefronts' },
  { id: 'bridge_river', label: 'Wooden River Bridge', desc: 'Plank bridge over river channel with wooded banks' },
  { id: 'castle_cliff', label: 'Castle Courtyard', desc: 'Stone battlements, twin towers & courtyard' },
  { id: 'desert_dunes', label: 'Desert Dunes & Oasis', desc: 'Rolling dunes, sandstone pillars & date palms' },
  { id: 'lab_workshop', label: 'Inventor Workshop', desc: 'Timber bench, copper coils, wall gears & warm lamp' },
  { id: 'island_coast', label: 'Island Coastline & Sea', desc: 'Coastal grass island, sandy beach, open sea & ships' },
  { id: 'supermarket', label: '3D Supermarket Interior', desc: 'Tiled aisles, stocked grocery shelves, carts & checkout counter' },
  { id: 'highway_gas_station', label: '1994 Roadside Gas Station', desc: 'Night highway station canopy, fuel pumps, parked sedan & flickering streetlight' },
  { id: 'historic_street', label: 'Historic City Boulevard', desc: 'Wide cobblestone road, raised stone sidewalks, period facades & marching crowds' },
];

const GEMINI_VOICES = [
  { id: 'Charon', label: 'Charon (Deep Documentary)' },
  { id: 'Kore', label: 'Kore (Crisp Storyteller)' },
  { id: 'Puck', label: 'Puck (Lively & Playful)' },
  { id: 'Fenrir', label: 'Fenrir (Bold & Dramatic)' },
  { id: 'Zephyr', label: 'Zephyr (Warm & Gentle)' },
];

const MOODS: { id: ShotPlan['musicMood']; label: string }[] = [
  { id: 'folk_march', label: 'Folk March (Pluck, Bansuri & Dholak)' },
  { id: 'brass_parade', label: 'Town Parade (Crisp Snare & Pluck)' },
  { id: 'mystery_box', label: 'Music Box & Pad (Reflective)' },
  { id: 'desert_drum', label: 'Desert Caravan Drum' },
  { id: 'workshop_tick', label: 'Inventor Clockwork' },
];

export function ProjectDashboard({
  projects,
  geminiConfigured,
  elevenlabsConfigured,
  elevenlabsVoices,
  onOpenProject,
  onCreateProject,
  onAutoProduceNew,
  onDeleteProject,
  onResetDemo,
}: ProjectDashboardProps) {
  const [showCreate, setShowCreate] = useState(false);
  const [showAutoScript, setShowAutoScript] = useState(false);

  // Blank project state
  const [title, setTitle] = useState('');
  const [genre, setGenre] = useState('Historical Triumph');
  const [duration, setDuration] = useState(40);
  const [biome, setBiome] = useState<EnvironmentBiome>('town_square');
  const [creating, setCreating] = useState(false);

  // Script -> Auto-Video state
  const [autoTitle, setAutoTitle] = useState('');
  const [autoScript, setAutoScript] = useState('');
  const [autoProvider, setAutoProvider] = useState<'elevenlabs' | 'gemini'>('elevenlabs');
  const [elVoiceId, setElVoiceId] = useState(elevenlabsVoices[0]?.id || 'JBFqnCBsd6RMkjVDRZzb');
  const [geminiVoice, setGeminiVoice] = useState('Charon');
  const [autoBiome, setAutoBiome] = useState<EnvironmentBiome | 'auto'>('auto');
  const [autoMood, setAutoMood] = useState<ShotPlan['musicMood']>('folk_march');
  const [autoMusic, setAutoMusic] = useState(true);
  const [autoSfx, setAutoSfx] = useState(true);
  const [autoRes, setAutoRes] = useState<'1080x1920' | '540x960'>('1080x1920');
  const [autoRenderTarget, setAutoRenderTarget] = useState<'auto' | 'webgl_preview' | 'blender'>('auto');
  const [autoAgents, setAutoAgents] = useState<Record<AgentRoleId, AgentAssignment>>(() =>
    createDefaultAgentAssignments()
  );
  const [autoStarting, setAutoStarting] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [desktopPkg, setDesktopPkg] = useState<DesktopPackageStatus | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DesktopDownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const isElectron = typeof window !== 'undefined' && Boolean(window.desktopStudio?.isDesktop);

  useEffect(() => {
    if (isElectron) return;
    void api.getDesktopPackage().then(setDesktopPkg).catch(() => undefined);
  }, [isElectron]);

  const primaryDesktopArtifact = desktopPkg?.installer || desktopPkg?.portable || desktopPkg?.zip || null;

  const handleDownloadDesktop = async (artifact: DesktopArtifactInfo) => {
    if (downloadProgress) return;
    setDownloadError(null);
    setDownloadProgress({ loadedBytes: 0, totalBytes: artifact.sizeBytes, percent: 0 });
    try {
      await downloadDesktopArtifact(artifact, (p) => setDownloadProgress(p));
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadProgress(null);
    }
  };

  const scriptWords = autoScript.trim() ? autoScript.trim().split(/\s+/).length : 0;
  const estRuntime = scriptWords / 3.15;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const ok = await onCreateProject({
        title: title.trim() || 'Untitled Cartoon Short',
        genre,
        targetDurationSec: duration,
        biome,
      });
      if (ok !== false) {
        setShowCreate(false);
        setTitle('');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleAutoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!autoScript.trim()) return;
    setAutoStarting(true);
    try {
      await onAutoProduceNew({
        title: autoTitle.trim() || undefined,
        script: autoScript.trim(),
        provider: autoProvider,
        elevenlabsVoiceId: elVoiceId,
        voiceName: geminiVoice,
        voiceStyle: 'Warm, expressive cartoon storyteller',
        biome: autoBiome,
        musicMood: autoMood,
        musicEnabled: autoMusic,
        sfxEnabled: autoSfx,
        resolution: autoRes,
        agents: autoAgents,
        renderTarget: autoRenderTarget,
      });
    } finally {
      setAutoStarting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 lg:px-6 py-8 space-y-8">
      {/* Studio Overview Header */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-white/[0.08] pb-6">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-mono uppercase tracking-wider text-amber-400">
            Production Workspace
          </p>
          <h1 className="font-display text-2xl lg:text-3xl font-semibold tracking-tight text-white">
            Automated 3D Cartoon Shorts Pipeline
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            Paste a script to auto-produce a complete 3D cartoon video with ElevenLabs narration, or develop step-by-step from Gemini story ideas to 1080×1920 H.264 MP4 export.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {!isElectron && primaryDesktopArtifact ? (
            <button
              type="button"
              disabled={Boolean(downloadProgress)}
              onClick={() => void handleDownloadDesktop(primaryDesktopArtifact)}
              className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:border-amber-400/50 hover:bg-[#1A1E28] disabled:opacity-75 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              title={
                downloadError
                  ? downloadError
                  : 'Download standalone Windows Desktop App (auto-connects local Blender with no PowerShell setup)'
              }
            >
              {downloadProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />
                  {`Downloading ${downloadProgress.percent}% (${Math.round(downloadProgress.loadedBytes / (1024 * 1024))}/${Math.max(1, Math.round(downloadProgress.totalBytes / (1024 * 1024)))} MB)`}
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  Desktop App ({primaryDesktopArtifact.kind === 'zip' ? '.zip' : '.exe'})
                </>
              )}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onResetDemo}
            className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            Restore Demo Project
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAutoScript((v) => !v);
              setShowCreate(false);
            }}
            className="px-4 py-2 rounded border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Script → Auto-Video
          </button>
          <button
            type="button"
            onClick={() => {
              setShowCreate((v) => !v);
              setShowAutoScript(false);
            }}
            className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New Short Project
          </button>
        </div>
      </section>

      {(!geminiConfigured || !elevenlabsConfigured) ? (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 space-y-1">
          {!geminiConfigured ? (
            <div>
              <strong className="font-semibold">GEMINI_API_KEY is not set.</strong> Configure <code className="font-mono">GEMINI_API_KEY</code> in Settings &gt; Secrets to enable AI Story Ideas, Scripts, Gemini TTS, and AI 3D Shot Planning.
            </div>
          ) : null}
          {!elevenlabsConfigured ? (
            <div>
              <strong className="font-semibold">ELEVENLABS_API_KEY is not set.</strong> Configure <code className="font-mono">ELEVENLABS_API_KEY</code> in Settings &gt; Secrets to generate ElevenLabs narrator voiceovers (or use Gemini TTS / audio upload).
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Script -> Auto-Video Panel */}
      {showAutoScript ? (
        <form
          onSubmit={handleAutoSubmit}
          className="rounded-lg border border-amber-500/40 bg-[#13161E] p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Script → Auto-Produce Full 3D Cartoon Video
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Paste your narration script and pick an ElevenLabs narrator voice. The studio automatically aligns syllables, directs 3D shots, mixes music/SFX, and renders your MP4.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAutoScript(false)}
              className="text-xs text-slate-400 hover:text-white shrink-0"
            >
              Cancel
            </button>
          </div>

          {autoProvider === 'elevenlabs' && !elevenlabsConfigured ? (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                ElevenLabs requires <code className="font-mono">ELEVENLABS_API_KEY</code> in Settings &gt; Secrets. Add the secret key or choose Gemini TTS below.
              </span>
            </div>
          ) : null}

          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2 space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Video Title (Optional)</label>
                <input
                  type="text"
                  value={autoTitle}
                  onChange={(e) => setAutoTitle(e.target.value)}
                  placeholder="e.g. The Clockmaker's Impossible Gear"
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Output Resolution</label>
                <select
                  value={autoRes}
                  onChange={(e) => setAutoRes(e.target.value as '1080x1920' | '540x960')}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-400"
                >
                  <option value="1080x1920">1080 × 1920 (Full HD 9:16)</option>
                  <option value="540x960">540 × 960 (Fast Draft 9:16)</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="font-medium text-slate-300">Narration Script</label>
                <span className="font-mono text-slate-400 tabular-nums">
                  {scriptWords} words · ~{estRuntime.toFixed(1)}s est.
                </span>
              </div>
              <textarea
                rows={7}
                required
                value={autoScript}
                onChange={(e) => setAutoScript(e.target.value)}
                placeholder="Paste your story narration here. Keep sentences crisp and vivid—every sentence becomes a directed 3D cartoon shot synchronized to the narrator's voice."
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] p-3.5 text-sm leading-relaxed text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Narrator Engine</label>
                <select
                  value={autoProvider}
                  onChange={(e) => setAutoProvider(e.target.value as 'elevenlabs' | 'gemini')}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                >
                  <option value="elevenlabs">ElevenLabs Voice</option>
                  <option value="gemini">Gemini TTS Voice</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Narrator Voice</label>
                {autoProvider === 'elevenlabs' ? (
                  <select
                    value={elVoiceId}
                    onChange={(e) => setElVoiceId(e.target.value)}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                  >
                    {elevenlabsVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} — {v.description}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    value={geminiVoice}
                    onChange={(e) => setGeminiVoice(e.target.value)}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                  >
                    {GEMINI_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">3D World Environment</label>
                <select
                  value={autoBiome}
                  onChange={(e) => setAutoBiome(e.target.value as EnvironmentBiome | 'auto')}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                >
                  <option value="auto">Auto-detect from Script</option>
                  {BIOMES.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Score Mood</label>
                <select
                  value={autoMood}
                  onChange={(e) => setAutoMood(e.target.value as ShotPlan['musicMood'])}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                >
                  {MOODS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">Specialist Agent Assignments (6 Focused Roles)</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {AGENT_ROLES_META.filter((m) => autoAgents[m.role].enabled).length} / 6 active
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {AGENT_ROLES_META.map((meta) => {
                  const cfg = autoAgents[meta.role];
                  return (
                    <div
                      key={meta.role}
                      className="rounded border border-white/[0.08] bg-[#0B0D12] p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-white truncate">{meta.title}</span>
                        <label className="flex items-center gap-1 text-[10px] text-slate-400 cursor-pointer shrink-0">
                          <input
                            type="checkbox"
                            checked={cfg.enabled}
                            onChange={(e) =>
                              setAutoAgents((prev) => ({
                                ...prev,
                                [meta.role]: { ...prev[meta.role], enabled: e.target.checked },
                              }))
                            }
                            className="accent-amber-500"
                          />
                          Active
                        </label>
                      </div>
                      <input
                        type="text"
                        value={cfg.focusNote}
                        onChange={(e) =>
                          setAutoAgents((prev) => ({
                            ...prev,
                            [meta.role]: { ...prev[meta.role], focusNote: e.target.value },
                          }))
                        }
                        aria-label={`${meta.title} focus directive`}
                        className="w-full rounded bg-[#13161E] border border-white/[0.08] px-2 py-1 text-[11px] text-slate-300 focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <span className="text-slate-400">Render Engine</span>
                  <select
                    aria-label="Auto-Produce Render Engine"
                    value={autoRenderTarget}
                    onChange={(e) =>
                      setAutoRenderTarget(e.target.value as 'auto' | 'webgl_preview' | 'blender')
                    }
                    className="rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="auto">Auto (Blender or WebGL MP4)</option>
                    <option value="webgl_preview">Built-in WebGL MP4</option>
                    <option value="blender">Primary Blender Only</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoMusic}
                    onChange={(e) => setAutoMusic(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Background Score (-6 dB)
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSfx}
                    onChange={(e) => setAutoSfx(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Procedural Foley & SFX (-6 dB)
                </label>
              </div>

              <div className="flex items-center gap-3 ml-auto">
                <button
                  type="button"
                  onClick={() => setShowAutoScript(false)}
                  className="px-4 py-2 rounded border border-white/[0.12] text-xs font-medium text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={autoStarting || !autoScript.trim()}
                  className="px-5 py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center gap-2"
                >
                  {autoStarting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                  {autoStarting ? 'Launching Auto-Production...' : 'Generate Voice, Shots & Render MP4'}
                </button>
              </div>
            </div>
          </div>
        </form>
      ) : null}

      {/* New Project Form Panel */}
      {showCreate ? (
        <form
          onSubmit={handleSubmit}
          className="rounded-lg border border-amber-500/35 bg-[#13161E] p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
            <h2 className="font-display text-base font-semibold text-white">Create New Cartoon Short</h2>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Working Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. The Clockmaker of Old Prague"
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Genre / Tone</label>
              <select
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-400"
              >
                <option value="Historical Triumph">Historical Triumph</option>
                <option value="Folklore Twist">Folklore Twist</option>
                <option value="Comic Rivalry">Comic Rivalry</option>
                <option value="Clever Animal Fable">Clever Animal Fable</option>
                <option value="Impossible Invention">Impossible Invention</option>
                <option value="Heartwarming Slice of Life">Heartwarming Slice of Life</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Target Runtime (<span className="font-mono text-amber-300">{duration}s</span>)
              </label>
              <input
                type="range"
                min={20}
                max={65}
                step={2}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className="w-full accent-amber-500 mt-2"
              />
              <div className="flex justify-between text-[11px] font-mono text-slate-500">
                <span>20s (~60w)</span>
                <span>42s (~130w)</span>
                <span>65s (~200w)</span>
              </div>
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">3D World Environment</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {BIOMES.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setBiome(b.id)}
                    className={`text-left rounded p-2.5 border transition-colors ${
                      biome === b.id
                        ? 'border-amber-400 bg-amber-500/10'
                        : 'border-white/[0.08] bg-[#0B0D12] hover:border-white/20'
                    }`}
                  >
                    <div className="text-xs font-medium text-white">{b.label}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">{b.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 rounded border border-white/[0.12] text-xs font-medium text-slate-300 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-5 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs"
            >
              {creating ? 'Creating...' : 'Create & Open Stage 1'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Project History Grid */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-slate-400">
            Project History ({projects.length})
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((p) => {
            const shotCount = p.shotPlan?.shots.length ?? 0;
            const dur = p.audio.voiceDurationSec || (p.shotPlan ? p.shotPlan.totalFrames / (p.shotPlan.fps || 30) : p.targetDurationSec);
            const stageName = STAGES.find((s) => s.id === p.stage)?.label || 'Ideas';
            return (
              <div
                key={p.id}
                className="rounded-lg border border-white/[0.08] bg-[#13161E] hover:border-white/[0.18] transition-colors p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-amber-400">
                        {p.isDemo ? 'REFERENCE PRODUCTION' : 'STUDIO PROJECT'} · {p.genre}
                      </div>
                      <h3 className="font-display text-lg font-semibold text-white truncate mt-0.5">
                        {p.title}
                      </h3>
                    </div>
                    {confirmDeleteId === p.id ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteProject(p.id);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 rounded border border-white/15 text-slate-400 text-[11px]"
                        >
                          Keep
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(p.id)}
                        title="Delete project"
                        className="p-1.5 rounded text-slate-500 hover:text-rose-400 hover:bg-white/[0.04] transition-colors shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                    {p.selectedIdea?.premise || p.visualPlanSummary || p.script || 'New blank cartoon production ready for Stage 1 story ideation.'}
                  </p>

                  <div className="pt-1 text-xs font-mono text-slate-400 tabular-nums flex flex-wrap gap-x-3 gap-y-1">
                    <span>{dur.toFixed(1)}s</span>
                    <span className="text-slate-600">·</span>
                    <span>{shotCount} shots</span>
                    <span className="text-slate-600">·</span>
                    <span>Stage {p.stage}: {stageName}</span>
                    {p.render.hasVideo ? (
                      <>
                        <span className="text-slate-600">·</span>
                        <span className="text-emerald-400">MP4 Ready</span>
                      </>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                  <span className="text-[11px] font-mono text-slate-500">
                    Updated {new Date(p.updatedAt).toLocaleDateString()}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {shotCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => onOpenProject(p, 5)}
                        className="px-3 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Clapperboard className="w-3.5 h-3.5 text-amber-400" />
                        3D Preview
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onOpenProject(p)}
                      className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Open Studio
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
