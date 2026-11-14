import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Grid, Loader2, Pause, Play, RotateCcw, RefreshCw, Captions } from 'lucide-react';
import { CartoonEngine } from '../engine/CartoonEngine';
import type { Project, ShotSpec } from '../shared/types';

interface StagePreviewProps {
  project: Project;
  onGenerateContactSheet: () => Promise<void>;
  onRegenerateShot: (shotIndex: number, direction: string) => Promise<void>;
  onAdvanceToExport: () => void;
}

export function StagePreview({
  project,
  onGenerateContactSheet,
  onRegenerateShot,
  onAdvanceToExport,
}: StagePreviewProps) {
  const plan = project.shotPlan;
  const totalFrames = plan?.totalFrames || 1;
  const fps = plan?.fps || 30;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<CartoonEngine | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetVersion, setSheetVersion] = useState(0);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [regenDirection, setRegenDirection] = useState('');

  // Mount Three.js CartoonEngine cleanly inside useEffect
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !plan || !plan.shots.length) return;
    let engine: CartoonEngine | null = null;
    try {
      setEngineError(null);
      engine = new CartoonEngine(cv, plan, 360, 640);
      engineRef.current = engine;
      engine.renderFrame(frame, false);
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
    }
    return () => {
      engineRef.current = null;
      engine?.dispose();
    };
    // Re-init only if biome changes; updates to shots call updateShotPlan
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.biome]);

  useEffect(() => {
    if (engineRef.current && plan) {
      engineRef.current.updateShotPlan(plan);
      engineRef.current.renderFrame(frame, false);
    }
  }, [plan, frame]);

  // Playback loop (15-30 fps preview synced to audio when available)
  useEffect(() => {
    if (!playing) {
      audioRef.current?.pause();
      return;
    }
    let raf = 0;
    const hasAudio = project.audio.hasMixedAudio || project.audio.hasVoiceAudio;
    const aud = audioRef.current;
    const startWall = performance.now();
    const startFrame = frame;

    if (hasAudio && aud) {
      aud.currentTime = startFrame / fps;
      aud.playbackRate = playbackSpeed;
      void aud.play().catch(() => undefined);
    }

    let lastDrawn = -1;
    const tick = (now: number) => {
      const nextF =
        hasAudio && aud && !aud.paused
          ? Math.floor(aud.currentTime * fps)
          : Math.floor(startFrame + ((now - startWall) / 1000) * fps * playbackSpeed);

      if (nextF >= totalFrames - 1) {
        setFrame(totalFrames - 1);
        setPlaying(false);
        return;
      }
      if (nextF !== lastDrawn) {
        lastDrawn = nextF;
        setFrame(nextF);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      aud?.pause();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, totalFrames, fps, playbackSpeed]);

  const activeShot: ShotSpec | undefined =
    plan?.shots.find((s) => frame >= s.startFrame && frame < s.endFrame) || plan?.shots[0];

  const handleSheet = async () => {
    setSheetBusy(true);
    try {
      await onGenerateContactSheet();
      setSheetVersion((v) => v + 1);
    } finally {
      setSheetBusy(false);
    }
  };

  const audioSrc = project.audio.hasMixedAudio
    ? `/api/projects/${encodeURIComponent(project.id)}/audio/master`
    : project.audio.hasVoiceAudio
    ? `/api/projects/${encodeURIComponent(project.id)}/audio/voice`
    : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 5: Live 3D Animation Preview</h2>
          <p className="text-xs text-slate-400 mt-1">
            Interactive Three.js 4-pass toon + ink + depth-of-field viewport running the actual render engine.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSheet}
            disabled={sheetBusy || !plan?.shots.length}
            className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] disabled:opacity-40 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
          >
            {sheetBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <Grid className="w-3.5 h-3.5 text-amber-400" />}
            {sheetBusy ? 'Rendering Stills...' : 'Generate Contact Sheet'}
          </button>
          <button
            type="button"
            onClick={onAdvanceToExport}
            className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            Render & Export MP4
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {audioSrc ? <audio ref={audioRef} src={audioSrc} preload="auto" /> : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: 9:16 Viewport + Transport */}
        <div className="lg:col-span-5 flex flex-col items-center space-y-4">
          <div className="w-full max-w-[340px] aspect-[9/16] rounded-lg border border-white/[0.12] bg-black overflow-hidden relative shadow-2xl">
            {engineError ? (
              <div className="p-6 text-xs text-rose-300 text-center flex items-center justify-center h-full">
                WebGL preview error: {engineError}
              </div>
            ) : !plan?.shots.length ? (
              <div className="p-6 text-xs text-slate-400 text-center flex items-center justify-center h-full">
                Generate a Shot Plan in Stage 4 to preview 3D animation.
              </div>
            ) : (
              <>
                <canvas ref={canvasRef} className="w-full h-full block" />
                {showSubtitles && activeShot?.narration ? (
                  <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded bg-black/75 px-3 py-2 text-center text-[11px] leading-snug font-semibold text-white shadow-lg">
                    {activeShot.narration}
                  </div>
                ) : null}
              </>
            )}
          </div>

          {/* Scrubber & Controls */}
          <div className="w-full max-w-[340px] rounded-lg border border-white/[0.08] bg-[#13161E] p-3.5 space-y-3">
            <input
              type="range"
              min={0}
              max={Math.max(0, totalFrames - 1)}
              value={frame}
              onChange={(e) => {
                setPlaying(false);
                setFrame(Number(e.target.value));
              }}
              className="w-full accent-amber-500"
            />
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setFrame(0);
                  }}
                  className="p-1.5 rounded border border-white/[0.1] hover:bg-white/[0.06] text-slate-300"
                  title="Jump to start"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setFrame((f) => Math.max(0, f - 1));
                  }}
                  className="p-1.5 rounded border border-white/[0.1] hover:bg-white/[0.06] text-slate-300"
                  title="Previous frame"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  disabled={!plan?.shots.length}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1"
                >
                  {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {playing ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setFrame((f) => Math.min(totalFrames - 1, f + 1));
                  }}
                  className="p-1.5 rounded border border-white/[0.1] hover:bg-white/[0.06] text-slate-300"
                  title="Next frame"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[10px] text-slate-500" htmlFor="preview-speed">Speed</label>
                <select id="preview-speed" value={playbackSpeed} onChange={(e) => setPlaybackSpeed(Number(e.target.value))} className="rounded border border-white/10 bg-[#0B0D12] px-2 py-1 text-[10px] text-slate-200">
                  <option value={0.5}>0.5×</option><option value={1}>1×</option><option value={1.5}>1.5×</option><option value={2}>2×</option>
                </select>
                <span className="text-[11px] font-mono text-slate-300 tabular-nums">{(frame / fps).toFixed(2)}s / {(totalFrames / fps).toFixed(1)}s</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Active Shot Readout, Shot Jump List & Contact Sheet */}
        <div className="lg:col-span-7 space-y-5">
          {activeShot ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono text-amber-400">
                <span>
                  ACTIVE SHOT #{activeShot.index + 1} · {activeShot.lighting.toUpperCase()} · {activeShot.cameraMovement}
                </span>
                <span className="tabular-nums">
                  {activeShot.startFrame}..{activeShot.endFrame}
                </span>
              </div>
              <h3 className="font-display text-base font-semibold text-white">{activeShot.title}</h3>
              <p className="text-xs text-slate-300 leading-relaxed">{activeShot.sceneDescription}</p>
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <input value={regenDirection} onChange={(e) => setRegenDirection(e.target.value)} placeholder="Optional direction: closer shot, more expressive, wider scene..." className="min-w-0 flex-1 rounded border border-white/10 bg-[#0B0D12] px-3 py-2 text-xs text-white placeholder:text-slate-600" />
                <button type="button" disabled={regenerating} onClick={async () => { const idx = plan?.shots.findIndex((s) => s.id === activeShot.id) ?? -1; if (idx < 0) return; setRegenerating(true); try { await onRegenerateShot(idx, regenDirection); setRegenDirection(''); } finally { setRegenerating(false); } }} className="rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 disabled:opacity-50 flex items-center justify-center gap-2">
                  {regenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Regenerate this shot
                </button>
              </div>
            </div>
          ) : null}

          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-white">Story timeline</h3>
              <button type="button" onClick={() => setShowSubtitles((v) => !v)} className={`text-[10px] rounded border px-2 py-1 flex items-center gap-1 ${showSubtitles ? 'border-amber-400/30 text-amber-300' : 'border-white/10 text-slate-400'}`}><Captions className="w-3 h-3" /> {showSubtitles ? 'Subtitles on' : 'Subtitles off'}</button>
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {(plan?.shots || []).map((s, idx) => {
                const isCurrent = activeShot?.id === s.id;
                const mid = Math.round((s.startFrame + s.endFrame) / 2);
                const duration = Math.max(1, s.endFrame - s.startFrame);
                return (
                  <button
                    key={s.id}
                    type="button"
                    title={`${s.title} · ${(duration / fps).toFixed(1)} seconds`}
                    onClick={() => { setPlaying(false); setFrame(mid); }}
                    className={`min-w-[112px] flex-1 text-left rounded-md p-2.5 border transition-colors ${isCurrent ? 'border-amber-400 bg-amber-500/10' : 'border-white/[0.07] bg-[#0B0D12] hover:border-white/20'}`}
                  >
                    <div className="h-1 rounded-full bg-white/10 mb-2 overflow-hidden"><div className={`h-full ${isCurrent ? 'bg-amber-400' : 'bg-slate-600'}`} style={{ width: `${Math.min(100, duration / Math.max(1, totalFrames) * 100)}%` }} /></div>
                    <div className="text-[10px] font-mono text-amber-400">SHOT {idx + 1} · {(s.startFrame / fps).toFixed(1)}s</div>
                    <div className="text-xs font-medium text-white truncate mt-1">{s.title}</div>
                    <div className="text-[10px] text-slate-500 mt-1">{(duration / fps).toFixed(1)} sec</div>
                  </button>
                );
              })}
            </div>
          </div>

          {project.render.hasContactSheet ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-white">Look-Check Contact Sheet</h3>
                <span className="text-[11px] font-mono text-slate-400">All shot midpoints</span>
              </div>
              <img
                src={`/api/projects/${encodeURIComponent(project.id)}/contact-sheet?v=${sheetVersion}`}
                alt="Shot contact sheet"
                className="w-full rounded border border-white/[0.08]"
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
