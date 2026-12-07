import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import { AutonomousQcPanel } from './AutonomousQcPanel';
import { BlenderBridgeSettings } from './BlenderBridgeSettings';
import { isQcExportUnlocked, QcValidationPanel } from './QcValidationPanel';
import { VersionHistoryDrawer } from './VersionHistoryDrawer';
import type {
  BlenderBridgeStatus,
  BlenderEngine,
  BlenderRenderConfig,
  BlenderResolution,
  Project,
} from '../shared/types';

function toWebglResolution(res?: BlenderResolution): '1080x1920' | '540x960' {
  return res === '540x960' ? '540x960' : '1080x1920';
}

interface StageExportProps {
  project: Project;
  onStartRender: (
    resolution: '1080x1920' | '540x960',
    allowInstrumental: boolean,
    renderMode?: 'local_blender' | 'cloud'
  ) => Promise<boolean | void>;
  onResumeRender: (allowInstrumental: boolean) => Promise<boolean | void>;
  onQueueBlenderRender: (config: BlenderRenderConfig) => Promise<boolean | void>;
  onImportBlenderRender: (file: File) => Promise<boolean | void>;
  onCancelRender: () => Promise<boolean | void>;
  onProjectUpdate: (updated: Project) => void;
  onGoToAudio: () => void;
  onGoToShots: () => void;
  onRetryAutoProduce: (resolution: '1080x1920' | '540x960') => Promise<boolean | void>;
}

function inferInitialRenderTarget(project: Project): 'blender' | 'cloud' {
  const label = (project.render.renderEngineLabel || '').toLowerCase();
  return label.includes('webgl') || label.includes('three.js') ? 'cloud' : 'blender';
}

export function StageExport({
  project,
  onStartRender,
  onResumeRender,
  onQueueBlenderRender,
  onImportBlenderRender,
  onCancelRender,
  onProjectUpdate,
  onGoToAudio,
  onGoToShots,
  onRetryAutoProduce,
}: StageExportProps) {
  const [resolution, setResolution] = useState<'1080x1920' | '540x960'>(toWebglResolution(project.render.resolution));
  const [allowInstrumental, setAllowInstrumental] = useState(false);
  const [renderTarget, setRenderTarget] = useState<'blender' | 'cloud'>(() => inferInitialRenderTarget(project));
  const [blenderEngine, setBlenderEngine] = useState<BlenderEngine>('EEVEE');
  const [blenderSamples, setBlenderSamples] = useState<number>(32);
  const [blenderDevice, setBlenderDevice] = useState<'auto' | 'gpu' | 'cpu'>('auto');
  const [blenderFrameStep, setBlenderFrameStep] = useState<1 | 2>(2);
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dirtyRegenBusy, setDirtyRegenBusy] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<BlenderBridgeStatus | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [thumbTitleText, setThumbTitleText] = useState(project.title);
  const [thumbBusy, setThumbBusy] = useState<'youtube_thumbnail' | 'title_card' | null>(null);
  const [thumbError, setThumbError] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [renderedFrames, setRenderedFrames] = useState<number[]>([]);
  const [inspectIdx, setInspectIdx] = useState(0);
  const [verifyingExport, setVerifyingExport] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setResolution(toWebglResolution(project.render.resolution));
  }, [project.id, project.render.resolution]);

  useEffect(() => {
    setRenderTarget(inferInitialRenderTarget(project));
  }, [project.id]);

  useEffect(() => {
    let active = true;
    api
      .listRenderedFrames(project.id)
      .then((res) => {
        if (active) {
          setRenderedFrames(res.frames || []);
          setInspectIdx(0);
        }
      })
      .catch(() => {
        if (active) setRenderedFrames([]);
      });
    return () => {
      active = false;
    };
  }, [project.id, project.render.hasVideo, project.render.hasContactSheet, project.render.updatedAt]);

  useEffect(() => {
    if (renderTarget !== 'blender') return;
    let active = true;
    const poll = async () => {
      try {
        const s = await api.blenderStatus();
        if (active) setBridgeStatus(s);
      } catch {
        // non-blocking status poll
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 4000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [renderTarget]);

  const r = project.render;
  const isRunning =
    r.state === 'audio' ||
    r.state === 'planning' ||
    r.state === 'stills' ||
    r.state === 'frames' ||
    r.state === 'muxing' ||
    r.state === 'qa';
  const hasShots = (project.shotPlan?.shots?.length || 0) > 0;
  const totalFrames = project.shotPlan?.totalFrames || r.totalFrames || 0;
  const onlineWorkers = (bridgeStatus?.workers || []).filter((w) => w.online);
  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const workerCmd = `python3 blender_worker.py --server "${originUrl}" --token "${issuedToken || '<PASTE_TOKEN>'}"`;

  const handleStartCloud = async () => {
    setStarting(true);
    try {
      await onStartRender(resolution, allowInstrumental, 'cloud');
    } finally {
      setStarting(false);
    }
  };

  const handleStartPrimaryBlender = async () => {
    setStarting(true);
    try {
      await onStartRender(resolution, allowInstrumental, 'local_blender');
    } finally {
      setStarting(false);
    }
  };

  const handleResumeBlender = async () => {
    setStarting(true);
    try {
      await onResumeRender(allowInstrumental || Boolean(project.audio.hasVoiceAudio));
    } finally {
      setStarting(false);
    }
  };

  const handleRegenerateDirty = async () => {
    setDirtyRegenBusy(true);
    try {
      const idx = project.render.dirtyScenes?.[0] ?? 0;
      const updated = await api.regenerateCachedScene(project.id, idx);
      onProjectUpdate(updated);
    } finally {
      setDirtyRegenBusy(false);
    }
  };

  const handleQueueBlender = async () => {
    setStarting(true);
    try {
      await onQueueBlenderRender({
        engine: blenderEngine,
        samples: blenderSamples,
        device: blenderDevice,
        resolution,
        frameStep: blenderFrameStep,
      });
    } finally {
      setStarting(false);
    }
  };

  const handleGenerateToken = async () => {
    setTokenBusy(true);
    try {
      const res = await api.generateBlenderToken();
      setIssuedToken(res.token);
      const s = await api.blenderStatus();
      setBridgeStatus(s);
    } finally {
      setTokenBusy(false);
    }
  };

  const handleRevokeToken = async () => {
    setTokenBusy(true);
    try {
      await api.revokeBlenderToken();
      setIssuedToken(null);
      const s = await api.blenderStatus();
      setBridgeStatus(s);
    } finally {
      setTokenBusy(false);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(workerCmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      await onImportBlenderRender(file);
    } finally {
      setImporting(false);
    }
  };

  const handleRetryAuto = async () => {
    setRetrying(true);
    try {
      await onRetryAutoProduce(resolution);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 6: Render &amp; MP4 Export</h2>
          <p className="text-xs text-slate-400 mt-1">
            Render {totalFrames} frames @ 30 fps via Primary Blender Engine (Cycles / EEVEE), inspect 2D sprite &amp; scene QA, and export MP4.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setVersionsOpen(true)}
            className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
          >
            <History className="w-3.5 h-3.5 text-amber-400" />
            Versions &amp; Renders ({(project.renderHistory || []).length})
          </button>
        </div>
      </div>

      <VersionHistoryDrawer
        open={versionsOpen}
        project={project}
        onClose={() => setVersionsOpen(false)}
        onProjectRestored={(restored) => {
          onProjectUpdate(restored);
          setVersionsOpen(false);
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Render Configuration & Progress */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <h3 className="font-display text-sm font-semibold text-white">Render Specification</h3>
              <div className="flex items-center gap-1 p-1 bg-[#0B0D12] border border-white/[0.08] rounded-md">
                <button
                  type="button"
                  onClick={() => setRenderTarget('blender')}
                  className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
                    renderTarget === 'blender' ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Laptop className="w-3.5 h-3.5" />
                  Primary Blender
                </button>
                <button
                  type="button"
                  onClick={() => setRenderTarget('cloud')}
                  className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                    renderTarget === 'cloud' ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Secondary WebGL Preview
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-300">Output Resolution (9:16 Vertical)</label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => setResolution('1080x1920')}
                  className={`rounded p-3 border text-left transition-colors ${
                    resolution === '1080x1920'
                      ? 'border-amber-400 bg-amber-500/10'
                      : 'border-white/[0.08] bg-[#0B0D12] hover:border-white/20'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold text-white">1080 × 1920</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Full Shorts / Reels HD · 4x MSAA</div>
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => setResolution('540x960')}
                  className={`rounded p-3 border text-left transition-colors ${
                    resolution === '540x960'
                      ? 'border-amber-400 bg-amber-500/10'
                      : 'border-white/[0.08] bg-[#0B0D12] hover:border-white/20'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold text-white">540 × 960</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Draft Starter · Fast Render (~3.5× faster)</div>
                </button>
              </div>
            </div>

            {!hasShots && !isRunning ? (
              <div className="rounded border border-rose-500/35 bg-rose-500/10 p-3.5 space-y-3 text-xs">
                <div className="flex items-start gap-2 text-rose-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>
                    No 3D shot plan has been generated yet for this project. Generate shots in Stage 4 or retry Auto-Produce from your script.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {project.script.trim() ? (
                    <button
                      type="button"
                      disabled={retrying}
                      onClick={handleRetryAuto}
                      className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {retrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                      {retrying ? 'Retrying Auto-Produce...' : 'Retry Auto-Produce'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onGoToShots}
                    className="px-3 py-1.5 rounded border border-white/15 hover:bg-white/[0.06] text-slate-200 font-medium text-xs whitespace-nowrap shrink-0"
                  >
                    Go to Stage 4 Cast &amp; Shots
                  </button>
                </div>
              </div>
            ) : null}

            {/* Readiness check */}
            {!project.audio.hasVoiceAudio ? (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2.5 text-xs">
                <div className="flex items-start gap-2 text-amber-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                  <span>
                    No voiceover audio has been generated or uploaded yet. Generate AI narration or upload a voiceover in Stage 3 for synchronized speech, or explicitly opt into an instrumental Music + SFX render below.
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowInstrumental}
                      onChange={(e) => setAllowInstrumental(e.target.checked)}
                      className="accent-amber-500"
                    />
                    Allow instrumental render (Music + SFX only)
                  </label>
                  <button
                    type="button"
                    onClick={onGoToAudio}
                    className="text-amber-300 hover:text-amber-200 font-medium underline whitespace-nowrap shrink-0"
                  >
                    Go to Stage 3 Audio
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Voiceover ready ({project.audio.voiceDurationSec?.toFixed(2)}s). Music &amp; SFX will be mixed at -6.0 dB and mastered to -14.0 LUFS.
              </div>
            )}

            {project.previewQa && project.previewQa.errorCount > 0 ? (
              <div
                data-testid="preview-qa-export-warning"
                className="rounded border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>
                  Preview QA Warning: {project.previewQa.errorCount} error(s) remain (
                  {Array.from(
                    new Set(
                      (project.previewQa.openIssues || [])
                        .filter((x) => x.severity === 'error')
                        .map((x) => `Shot #${x.shotIndex + 1}`)
                    )
                  ).join(', ') || `score ${project.previewQa.finalScore}/100`}
                  ). Use &ldquo;Tell me what is wrong&rdquo; in Stage 5 Preview QA before running full render.
                </span>
              </div>
            ) : null}

            {renderTarget === 'cloud' ? (
              <div className="flex items-center gap-3">
                {isRunning ? (
                  <button
                    type="button"
                    onClick={onCancelRender}
                    className="w-full py-2.5 rounded border border-rose-500/50 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold text-xs flex items-center justify-center gap-2"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    Cancel Render
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="start-mp4-render-btn"
                    disabled={starting || !hasShots || (!project.audio.hasVoiceAudio && !allowInstrumental)}
                    onClick={handleStartCloud}
                    className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    {starting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    {r.hasVideo ? `Re-Render MP4 (${resolution})` : `Start MP4 Render (${resolution})`}
                    {project.previewQa ? ` · QA ${project.previewQa.finalScore}/100` : ''}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4 border-t border-white/[0.08] pt-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">Blender Engine</label>
                    <select
                      value={blenderEngine}
                      onChange={(e) => setBlenderEngine(e.target.value === 'EEVEE' ? 'EEVEE' : 'CYCLES')}
                      className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 pr-7 py-2 text-xs text-white"
                    >
                      <option value="EEVEE">EEVEE (Fast PBR)</option>
                      <option value="CYCLES">Cycles (Path)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">Samples / Frame</label>
                    <select
                      value={blenderSamples}
                      onChange={(e) => setBlenderSamples(Number(e.target.value))}
                      className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 pr-7 py-2 text-xs text-white font-mono tabular-nums"
                    >
                      <option value={16}>16 (Turbo)</option>
                      <option value={24}>24 (Quick)</option>
                      <option value={32}>32 (Fast Default)</option>
                      <option value={48}>48 (Balanced)</option>
                      <option value={64}>64 (High)</option>
                      <option value={96}>96 (Fine)</option>
                      <option value={128}>128 (Ultra)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">Compute Device</label>
                    <select
                      value={blenderDevice}
                      onChange={(e) => setBlenderDevice(e.target.value as 'auto' | 'gpu' | 'cpu')}
                      className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 pr-7 py-2 text-xs text-white"
                    >
                      <option value="auto">Auto (GPU/CPU)</option>
                      <option value="gpu">GPU Preferred</option>
                      <option value="cpu">CPU Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">Frame Cadence</label>
                    <select
                      value={blenderFrameStep}
                      onChange={(e) => setBlenderFrameStep(e.target.value === '1' ? 1 : 2)}
                      className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 pr-7 py-2 text-xs text-white"
                    >
                      <option value={2}>On-2s (2× Faster)</option>
                      <option value={1}>30 fps (1:1 Full)</option>
                    </select>
                  </div>
                </div>

                {/* Live Laptop Worker Bridge Pairing */}
                <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-white">Live Laptop Bridge</span>
                    <span className="text-[11px] text-slate-400">
                      {onlineWorkers.length > 0
                        ? `Connected: ${onlineWorkers[0].workerName} · ${onlineWorkers[0].blenderVersion}${onlineWorkers[0].gpuDevices.length ? ` · ${onlineWorkers[0].gpuDevices[0]}` : ' · CPU'}`
                        : 'No laptop worker connected'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href="/api/blender/worker-script"
                      download="blender_worker.py"
                      className="px-3 py-1.5 rounded border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5 text-amber-400" />
                      Download blender_worker.py
                    </a>
                    <button
                      type="button"
                      disabled={tokenBusy}
                      onClick={handleGenerateToken}
                      className="px-3 py-1.5 rounded bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                      {bridgeStatus?.hasToken ? 'Rotate Access Token' : 'Generate Access Token'}
                    </button>
                    {bridgeStatus?.hasToken ? (
                      <button
                        type="button"
                        disabled={tokenBusy}
                        onClick={handleRevokeToken}
                        className="px-2.5 py-1.5 rounded border border-rose-500/35 text-rose-300 hover:bg-rose-500/10 text-xs whitespace-nowrap shrink-0"
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>

                  {issuedToken || bridgeStatus?.hasToken ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span>
                          Run in laptop terminal (Python 3 stdlib only, uses your installed Blender)
                          {bridgeStatus?.tokenPrefix ? ` · Key ${bridgeStatus.tokenPrefix}…` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyCommand}
                          className="text-amber-300 hover:text-amber-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <Copy className="w-3 h-3" />
                          {copiedCmd ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <pre className="p-2.5 rounded bg-black/50 border border-white/[0.06] text-[11px] font-mono text-slate-200 overflow-x-auto select-all">
                        {workerCmd}
                      </pre>
                      {originUrl.includes('ais-dev-') ? (
                        <p className="text-[11px] text-amber-300/90 leading-relaxed">
                          Preview URL note: <span className="font-mono">ais-dev-*</span> URLs require an AI Studio browser session cookie (CLI scripts without cookies are redirected to <span className="font-mono">/__cookie_check.html</span>). Point <span className="font-mono">--server</span> at your published Shared App / Cloud Run URL (or <span className="font-mono">http://localhost:3000</span> locally), pass <span className="font-mono">--cookie</span>, or use the Offline Scene Kit below.
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={onCancelRender}
                        className="w-full py-2.5 rounded border border-rose-500/50 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold text-xs flex items-center justify-center gap-2"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        Cancel Blender Job
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-testid="start-blender-render-btn"
                          disabled={starting || !hasShots || (!project.audio.hasVoiceAudio && !allowInstrumental)}
                          onClick={handleStartPrimaryBlender}
                          className="flex-1 min-w-[200px] py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                        >
                          {starting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                          {r.hasVideo ? `Render in Primary Blender (${resolution})` : `Start Primary Blender Render (${resolution})`}
                          {project.previewQa ? ` · QA ${project.previewQa.finalScore}/100` : ''}
                        </button>
                        <button
                          type="button"
                          disabled={starting || !hasShots}
                          onClick={handleQueueBlender}
                          className="px-3.5 py-2.5 rounded border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-45 text-slate-200 font-medium text-xs flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Laptop className="w-3.5 h-3.5 text-amber-400" />
                          {onlineWorkers.length > 0
                            ? `Queue Worker (${blenderEngine})`
                            : `Queue Worker`}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Offline Scene Kit & Upload Fallback */}
                <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 space-y-2.5 text-xs">
                  <div className="font-semibold text-white">Offline Blender Scene Kit (GUI or Manual CLI)</div>
                  <p className="text-[11px] text-slate-400">
                    Download the complete animated 3D scene (.py + 2D character sprite sheets + manifest + timings.json + audio) to render locally, then import rendered frames (.zip) or .mp4.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={`/api/projects/${encodeURIComponent(project.id)}/blender/kit?engine=${blenderEngine}&samples=${blenderSamples}&resolution=${resolution}&frameStep=${blenderFrameStep}`}
                      download={`${project.id}-blender-kit.zip`}
                      className={`px-3 py-2 rounded border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                        !hasShots ? 'pointer-events-none opacity-40' : ''
                      }`}
                    >
                      <Download className="w-3.5 h-3.5 text-amber-400" />
                      Download Scene Kit (.zip)
                    </a>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".zip,.mp4,application/zip,video/mp4"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-2 rounded border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      {importing ? 'Muxing & Importing...' : 'Import Frames (.zip) or MP4'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Progress & Checkpoint Card */}
            <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-white flex items-center gap-2">
                  {isRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : null}
                  {r.stageLabel}
                </span>
                <span className="font-mono text-amber-400 tabular-nums">{r.progress}%</span>
              </div>
              <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    r.state === 'failed'
                      ? 'bg-rose-500'
                      : r.state === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-amber-500'
                  }`}
                  style={{ width: `${Math.max(2, r.progress)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                <span>
                  Frames: {r.renderedFrames} / {r.totalFrames}
                  {r.completedFramesCount ? ` (saved ${r.completedFramesCount})` : ''}
                </span>
                <span>
                  {r.etaSeconds !== null && isRunning
                    ? `ETA ~${Math.floor(r.etaSeconds / 60)}m ${r.etaSeconds % 60}s`
                    : `State: ${r.state}`}
                </span>
              </div>
              {r.error ? (
                <div className="text-xs text-rose-300 pt-2 border-t border-rose-500/20 space-y-1">
                  <div className="font-semibold text-rose-200">
                    {r.error.includes('Blender Engine Required')
                      ? 'Blender Bridge Not Connected'
                      : renderTarget === 'blender'
                      ? 'Blender Render Error (No Silent Fallback)'
                      : 'Render Error'}
                  </div>
                  <div>{r.error}</div>
                  {r.failedShotIndex !== undefined ? (
                    <div className="text-[11px] font-mono text-rose-300/80">
                      Interrupted at Scene {r.failedShotIndex + 1} · Checkpoint preserved
                    </div>
                  ) : null}
                </div>
              ) : null}
              {r.qaSummary ? (
                <div
                  className={`text-xs pt-1 border-t ${
                    project.qcReport && !isQcExportUnlocked(project)
                      ? 'text-rose-300 border-rose-500/20'
                      : 'text-emerald-300 border-white/[0.06]'
                  }`}
                >
                  {r.qaSummary}
                </div>
              ) : null}
              {(r.dirtyScenes?.length ?? 0) > 0 && !isRunning ? (
                <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-amber-300 font-mono text-[11px]">
                    Dirty Scenes Edited: {(r.dirtyScenes || []).map((idx) => `S${idx + 1}`).join(', ')}
                  </span>
                  <button
                    type="button"
                    disabled={dirtyRegenBusy}
                    onClick={handleRegenerateDirty}
                    className="px-3 py-1.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-45 text-amber-200 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {dirtyRegenBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Regenerate Dirty Scenes
                  </button>
                </div>
              ) : null}
              {(r.state === 'failed' || r.state === 'cancelled' || r.canResume) && hasShots && !isRunning ? (
                <div className="pt-1.5 border-t border-white/[0.06] flex flex-wrap items-center justify-end gap-2">
                  {r.error?.includes('Blender Engine Required') && renderTarget === 'blender' ? (
                    <button
                      type="button"
                      disabled={starting}
                      onClick={() => {
                        setRenderTarget('cloud');
                        const needsInstrumentalFallback = !project.audio.hasVoiceAudio;
                        if (needsInstrumentalFallback && !allowInstrumental) {
                          setAllowInstrumental(true);
                        }
                        setStarting(true);
                        void onStartRender(
                          resolution,
                          allowInstrumental || needsInstrumentalFallback,
                          'cloud'
                        ).finally(() => setStarting(false));
                      }}
                      className="px-3 py-1.5 rounded border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 text-emerald-200 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Render via Built-in WebGL Preview
                    </button>
                  ) : null}
                  {r.canResume ? (
                    <button
                      type="button"
                      disabled={starting}
                      onClick={handleResumeBlender}
                      className="px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 text-emerald-200 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Resume Interrupted Render
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={starting || (!project.audio.hasVoiceAudio && !allowInstrumental && renderTarget === 'cloud')}
                    onClick={() => void (renderTarget === 'blender' ? handleStartPrimaryBlender() : handleStartCloud())}
                    className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry Render
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Right: Final MP4 Video Preview & Download */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
              <h3 className="font-display text-sm font-semibold text-white">Final MP4 Preview &amp; Export</h3>
              {r.hasVideo && r.videoSizeBytes ? (
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {(r.videoSizeBytes / (1024 * 1024)).toFixed(2)} MB
                </span>
              ) : null}
            </div>

            {r.hasVideo ? (
              <div className="space-y-4 flex flex-col items-center">
                <video
                  key={r.updatedAt}
                  controls
                  playsInline
                  src={`/api/projects/${encodeURIComponent(project.id)}/video?t=${encodeURIComponent(r.updatedAt)}`}
                  className="w-full max-w-[320px] aspect-[9/16] rounded border border-white/[0.12] bg-black"
                />
                {!project.autonomousQc && !project.qcReport ? (
                  <button
                    type="button"
                    disabled={verifyingExport || !hasShots}
                    onClick={async () => {
                      setVerifyingExport(true);
                      try {
                        const auto = await api.runAutonomousQc(project.id, {
                          autoRepair: true,
                          maxRounds: 3,
                        });
                        onProjectUpdate(auto.project);
                      } finally {
                        setVerifyingExport(false);
                      }
                    }}
                    className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    {verifyingExport ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {verifyingExport ? 'Starting Autonomous QC...' : 'Run Autonomous QC Before Downloading MP4'}
                  </button>
                ) : isQcExportUnlocked(project) ? (
                  <a
                    href={`/api/projects/${encodeURIComponent(project.id)}/video?download=1`}
                    download={`${project.id}.mp4`}
                    className="w-full py-2.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download Verified Final MP4 ({r.resolution})
                  </a>
                ) : (
                  <div className="w-full rounded border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
                    <Lock className="w-4 h-4 text-rose-400 shrink-0" />
                    {project.autonomousQc?.active
                      ? `Autonomous Video Inspection in progress (Round ${project.autonomousQc.currentRound}/${project.autonomousQc.maxRounds} — ${project.autonomousQc.stageLabel}).`
                      : project.autonomousQc
                      ? `Export blocked (${project.autonomousQc.remainingCount} open issue(s) · ${project.autonomousQc.stageLabel}). Repair or manually approve scenes below.`
                      : `Export locked by Technical QC (${project.qcReport?.blockingErrorCount ?? 0} error(s)). Fix issues or approve Director Override below.`}
                  </div>
                )}
                <a
                  href={`/api/projects/${encodeURIComponent(project.id)}/subtitles.srt`}
                  download={`${project.id}.srt`}
                  className="w-full py-2 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.05] text-slate-200 font-medium text-xs flex items-center justify-center gap-2 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-400" />
                  Download Synchronized Subtitles (.SRT)
                </a>
              </div>
            ) : (
              <div className="py-16 text-center space-y-2 border border-dashed border-white/[0.1] rounded">
                <Film className="w-8 h-8 text-slate-600 mx-auto" />
                <div className="text-xs font-medium text-slate-300">No rendered MP4 yet</div>
                <p className="text-[11px] text-slate-500 max-w-xs mx-auto">
                  Start rendering in Cloud WebGL or offload to Blender on your laptop to encode 3D animated frames and synchronized audio into a downloadable H.264 MP4.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* YouTube Thumbnail & Episode Title Card (Nano Banana 2.1) */}
      <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-amber-400" />
              YouTube Thumbnail &amp; Title Card (Nano Banana 2.1)
            </h3>
            <p className="text-[11px] text-slate-400">
              Locked to toon_short flat cel outlines; cached by prompt hash. Only supplied hook/title text is rendered.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            Image Budget: {project.geminiBudgets?.imageGenCalls ?? 0}/{project.geminiBudgets?.imageGenLimit ?? 24}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            aria-label="Thumbnail or Title Card Text"
            value={thumbTitleText}
            onChange={(e) => setThumbTitleText(e.target.value)}
            placeholder="Exact thumbnail / title card text..."
            className="flex-1 min-w-[220px] rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-1.5 text-xs text-white placeholder:text-slate-600"
          />
          <button
            type="button"
            disabled={thumbBusy !== null}
            onClick={async () => {
              setThumbBusy('youtube_thumbnail');
              setThumbError(null);
              try {
                const res = await api.generateProjectThumbnail(project.id, {
                  role: 'youtube_thumbnail',
                  suppliedText: thumbTitleText.trim() || project.title,
                });
                onProjectUpdate(res.project);
              } catch (err) {
                setThumbError(err instanceof Error ? err.message : String(err));
              } finally {
                setThumbBusy(null);
              }
            }}
            className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
          >
            {thumbBusy === 'youtube_thumbnail' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5" />}
            Generate Thumbnail (16:9)
          </button>
          <button
            type="button"
            disabled={thumbBusy !== null}
            onClick={async () => {
              setThumbBusy('title_card');
              setThumbError(null);
              try {
                const res = await api.generateProjectThumbnail(project.id, {
                  role: 'title_card',
                  suppliedText: thumbTitleText.trim() || project.title,
                });
                onProjectUpdate(res.project);
              } catch (err) {
                setThumbError(err instanceof Error ? err.message : String(err));
              } finally {
                setThumbBusy(null);
              }
            }}
            className="px-3.5 py-1.5 rounded border border-white/[0.14] bg-[#0B0D12] hover:border-amber-400/50 disabled:opacity-50 text-slate-200 font-semibold text-xs flex items-center gap-1.5"
          >
            {thumbBusy === 'title_card' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5 text-amber-400" />}
            Generate Title Card (9:16)
          </button>
        </div>

        {thumbError ? <div className="text-xs text-rose-400">{thumbError}</div> : null}

        {(project.thumbnailAsset || project.titleCardAsset) ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            {project.thumbnailAsset ? (
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-slate-200">YouTube Thumbnail (16:9)</span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {project.thumbnailAsset.cached
                      ? 'cached'
                      : project.thumbnailAsset.fallbackUsed
                      ? 'procedural fallback'
                      : project.thumbnailAsset.modelUsed}
                  </span>
                </div>
                <img
                  src={project.thumbnailAsset.imageUrl}
                  alt="YouTube thumbnail"
                  className="w-full aspect-video object-cover rounded border border-white/[0.1]"
                />
                <a
                  href={project.thumbnailAsset.imageUrl}
                  download={`${project.id}-thumbnail.png`}
                  className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 hover:text-amber-200"
                >
                  <Download className="w-3 h-3" /> Download Thumbnail PNG
                </a>
              </div>
            ) : null}
            {project.titleCardAsset ? (
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-slate-200">Episode Title Card (9:16)</span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {project.titleCardAsset.cached
                      ? 'cached'
                      : project.titleCardAsset.fallbackUsed
                      ? 'procedural fallback'
                      : project.titleCardAsset.modelUsed}
                  </span>
                </div>
                <img
                  src={project.titleCardAsset.imageUrl}
                  alt="Episode title card"
                  className="h-48 aspect-[9/16] mx-auto object-cover rounded border border-white/[0.1]"
                />
                <a
                  href={project.titleCardAsset.imageUrl}
                  download={`${project.id}-title-card.png`}
                  className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 hover:text-amber-200"
                >
                  <Download className="w-3 h-3" /> Download Title Card PNG
                </a>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Changed-Scene Verification Contact Sheet */}
      {r.hasChangedContactSheet ? (
        <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
            <h3 className="font-display text-sm font-semibold text-white">
              Changed-Scene Verification Contact Sheet
            </h3>
            <span className="text-[11px] font-mono text-emerald-300">Selective Dirty Scene Render</span>
          </div>
          <img
            src={`/api/projects/${encodeURIComponent(project.id)}/changed-contact-sheet?v=${encodeURIComponent(r.updatedAt)}`}
            alt="Changed scene contact sheet"
            className="w-full rounded border border-white/[0.1] bg-black"
          />
        </div>
      ) : null}

      {/* Autonomous AI Video Self-Review & Repair System */}
      <AutonomousQcPanel
        project={project}
        onProjectUpdate={onProjectUpdate}
      />

      {/* Automated Technical QC Gate */}
      <QcValidationPanel
        project={project}
        onProjectUpdate={onProjectUpdate}
        onJumpToShot={() => onGoToShots()}
      />

      {/* Frame-by-Frame Rendered Output Inspector */}
      {renderedFrames.length > 0 ? (
        <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">
                Rendered Frame-by-Frame Inspector ({renderedFrames.length} frames on disk)
              </h3>
              <p className="text-[11px] text-slate-400">
                Inspect exact rendered JPEG output frames from server disk before distribution.
              </p>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-xs text-amber-300">
              <button
                type="button"
                onClick={() => setInspectIdx((i) => Math.max(0, i - 1))}
                disabled={inspectIdx <= 0}
                className="p-1.5 rounded border border-white/[0.1] bg-[#0B0D12] disabled:opacity-40 text-slate-200"
                title="Previous rendered frame"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 tabular-nums">
                Frame {renderedFrames[inspectIdx] ?? 0}
              </span>
              <button
                type="button"
                onClick={() => setInspectIdx((i) => Math.min(renderedFrames.length - 1, i + 1))}
                disabled={inspectIdx >= renderedFrames.length - 1}
                className="p-1.5 rounded border border-white/[0.1] bg-[#0B0D12] disabled:opacity-40 text-slate-200"
                title="Next rendered frame"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-4">
            <img
              src={`/api/projects/${encodeURIComponent(project.id)}/frames/${renderedFrames[inspectIdx] ?? 0}?v=${encodeURIComponent(r.updatedAt)}`}
              alt={`Rendered frame ${renderedFrames[inspectIdx] ?? 0}`}
              className="w-40 aspect-[9/16] rounded border border-white/[0.12] bg-black object-cover shrink-0"
            />
            <div className="flex-1 w-full space-y-2">
              <input
                type="range"
                min={0}
                max={Math.max(0, renderedFrames.length - 1)}
                value={inspectIdx}
                onChange={(e) => setInspectIdx(Number(e.target.value))}
                className="w-full accent-amber-500"
              />
              <div className="text-[11px] font-mono text-slate-400 flex justify-between">
                <span>Start f{renderedFrames[0]}</span>
                <span>Current f{renderedFrames[inspectIdx] ?? 0}</span>
                <span>End f{renderedFrames[renderedFrames.length - 1]}</span>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Automatic Local Blender Bridge Settings (127.0.0.1:17420) */}
      <BlenderBridgeSettings
        project={project}
        allowInstrumental={allowInstrumental}
        onProjectUpdate={onProjectUpdate}
        onCancelRender={onCancelRender}
      />
    </div>
  );
}
