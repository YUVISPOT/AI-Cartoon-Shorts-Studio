import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Grid,
  History,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Wand2,
} from 'lucide-react';
import { CartoonEngine } from '../engine/CartoonEngine';
import { computeSubtitleChunkSafeZones, getSubtitleChunkIndexAtFrame } from '../engine/subtitles';
import { findActiveShotForFrame } from '../engine/storyCompiler';
import { api } from '../lib/api';
import { computeContactSheetGrid } from '../shared/contactSheet';
import { buildSubtitleChunks, captionStyleForPlan, getSubtitleAtFrame } from '../shared/timing';
import type { Project, ShotSpec } from '../shared/types';
import { AutonomousQcPanel } from './AutonomousQcPanel';
import { PreviewQaPanel } from './PreviewQaPanel';
import { QcValidationPanel } from './QcValidationPanel';
import { VersionHistoryDrawer } from './VersionHistoryDrawer';

interface StagePreviewProps {
  project: Project;
  onGenerateContactSheet: () => Promise<boolean | void>;
  onRegenerateShot?: (shotIndex: number, instruction?: string) => Promise<boolean | void>;
  onProjectUpdate?: (updated: Project) => void;
  onAdvanceToExport: () => void;
}

export function StagePreview({
  project,
  onGenerateContactSheet,
  onRegenerateShot,
  onProjectUpdate,
  onAdvanceToExport,
}: StagePreviewProps) {
  const plan = project.shotPlan;
  const totalFrames = plan?.totalFrames || 1;
  const fps = plan?.fps || 30;
  const hasShots = Boolean(plan?.shots?.length);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<CartoonEngine | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastPlanRef = useRef<Project['shotPlan'] | undefined>(undefined);
  const lastTimingRef = useRef<Project['timing'] | null>(null);
  const lastRenderedFrameRef = useRef<number>(-1);
  const frameRef = useRef<number>(0);

  const [frame, setFrame] = useState(0);
  frameRef.current = frame;
  const [playing, setPlaying] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetZoomed, setSheetZoomed] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);
  const [sheetVersion, setSheetVersion] = useState(0);
  const [sheetLoadError, setSheetLoadError] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [qcExpanded, setQcExpanded] = useState(false);
  const [renderedFrames, setRenderedFrames] = useState<number[]>([]);
  const [viewMode, setViewMode] = useState<'live' | 'rendered'>('live');
  const [orbitState, setOrbitState] = useState<{ yaw: number; pitch: number; zoom: number }>({
    yaw: 0,
    pitch: 0,
    zoom: 1,
  });
  const dragRef = useRef<{ active: boolean; x: number; y: number; yaw: number; pitch: number }>({
    active: false,
    x: 0,
    y: 0,
    yaw: 0,
    pitch: 0,
  });
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  const isOrbited =
    Math.abs(orbitState.yaw) > 0.01 ||
    Math.abs(orbitState.pitch) > 0.01 ||
    Math.abs(orbitState.zoom - 1) > 0.02;

  const resetOrbit = () => {
    const next = { yaw: 0, pitch: 0, zoom: 1 };
    setOrbitState(next);
    if (engineRef.current && plan?.shots?.length) {
      engineRef.current.setOrbitOffset(0, 0, 1);
      engineRef.current.renderFrame(frameRef.current, false);
    }
  };

  const isRenderActive =
    project.render.state === 'audio' ||
    project.render.state === 'planning' ||
    project.render.state === 'stills' ||
    project.render.state === 'frames' ||
    project.render.state === 'muxing' ||
    project.render.state === 'qa';
  const isSheetBusy = sheetBusy || isRenderActive;
  const sheetGrid = useMemo(() => computeContactSheetGrid(totalFrames, fps), [totalFrames, fps]);

  useEffect(() => {
    setPlaying(false);
    setFrame(0);
    setSheetLoadError(false);
    setViewMode('live');
    setOrbitState({ yaw: 0, pitch: 0, zoom: 1 });
  }, [project.id]);

  useEffect(() => {
    let active = true;
    api
      .listRenderedFrames(project.id)
      .then((res) => {
        if (active) setRenderedFrames(res.frames || []);
      })
      .catch(() => {
        if (active) setRenderedFrames([]);
      });
    return () => {
      active = false;
    };
  }, [project.id, project.render.hasContactSheet, project.render.hasVideo, project.render.updatedAt]);

  useEffect(() => {
    setSheetLoadError(false);
  }, [sheetVersion, project.render.hasContactSheet, project.render.updatedAt]);

  useEffect(() => {
    setFrame((f) => Math.min(f, Math.max(0, totalFrames - 1)));
  }, [totalFrames]);

  // Mount Three.js CartoonEngine cleanly inside useEffect
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !plan || !plan.shots.length) return;
    let engine: CartoonEngine | null = null;
    let cancelled = false;
    try {
      setEngineError(null);
      const timing = project.timing ?? null;
      engine = new CartoonEngine(cv, plan, 360, 640, timing);
      engineRef.current = engine;
      lastPlanRef.current = plan;
      lastTimingRef.current = timing;
      const initialFrame = Math.min(frameRef.current, Math.max(0, plan.totalFrames - 1));
      engine.renderFrame(initialFrame, false);
      lastRenderedFrameRef.current = initialFrame;
      // Load the generated cast models for the live preview as well as MP4 export.
      void engine.prepareCharacterImages().then(() => {
        if (cancelled || engineRef.current !== engine) return;
        const currentFrame = Math.min(frameRef.current, Math.max(0, plan.totalFrames - 1));
        engine?.renderFrame(currentFrame, false);
        lastRenderedFrameRef.current = currentFrame;
      });
    } catch (err) {
      setEngineError(err instanceof Error ? err.message : String(err));
    }
    return () => {
      cancelled = true;
      engineRef.current = null;
      lastPlanRef.current = undefined;
      lastTimingRef.current = null;
      lastRenderedFrameRef.current = -1;
      engine?.dispose();
    };
    // Re-init only when shot presence or biome changes; updates to shots/timing call updateShotPlan/setTiming
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasShots, plan?.biome]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !hasShots) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (playingRef.current || viewModeRef.current !== 'live' || !engineRef.current) return;
      e.preventDefault();
      setOrbitState((prev) => {
        const zoom = Math.max(0.55, Math.min(1.85, prev.zoom + e.deltaY * 0.001));
        engineRef.current?.setOrbitOffset(prev.yaw, prev.pitch, zoom);
        engineRef.current?.renderFrame(frameRef.current, false);
        return { ...prev, zoom };
      });
    };
    cv.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      cv.removeEventListener('wheel', onNativeWheel);
    };
  }, [hasShots, plan?.biome]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !plan) return;
    const timing = project.timing ?? null;
    const planChanged = lastPlanRef.current !== plan;
    const timingChanged = lastTimingRef.current !== timing;
    if (!planChanged && !timingChanged) return;
    if (planChanged) {
      engine.updateShotPlan(plan);
      lastPlanRef.current = plan;
      // A regenerated cast may contain new model URLs. Load them without blocking
      // the normal preview update or replacing the procedural fallback.
      void engine.prepareCharacterImages().then(() => {
        if (engineRef.current !== engine) return;
        const currentFrame = Math.min(frameRef.current, Math.max(0, plan.totalFrames - 1));
        engine.renderFrame(currentFrame, false);
        lastRenderedFrameRef.current = currentFrame;
      });
    }
    if (timingChanged) {
      engine.setTiming(timing);
      lastTimingRef.current = timing;
    }
    const targetFrame = Math.min(frameRef.current, Math.max(0, plan.totalFrames - 1));
    engine.renderFrame(targetFrame, false);
    lastRenderedFrameRef.current = targetFrame;
  }, [plan, project.timing]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine && plan?.shots?.length && lastRenderedFrameRef.current !== frame) {
      engine.renderFrame(frame, false);
      lastRenderedFrameRef.current = frame;
    }
  }, [frame, plan?.shots?.length]);

  // Playback loop (15-30 fps preview synced to audio when available)
  useEffect(() => {
    if (!playing) {
      audioRef.current?.pause();
      return;
    }
    if (isOrbited) {
      setOrbitState({ yaw: 0, pitch: 0, zoom: 1 });
      engineRef.current?.setOrbitOffset(0, 0, 1);
    }
    let raf = 0;
    const hasAudio = project.audio.hasMixedAudio || project.audio.hasVoiceAudio;
    const aud = audioRef.current;
    const startWall = performance.now();
    const startFrame = frame;

    if (hasAudio && aud) {
      aud.currentTime = startFrame / fps;
      void aud.play().catch(() => undefined);
    }

    let lastDrawn = -1;
    const tick = (now: number) => {
      const nextF =
        hasAudio && aud && !aud.paused
          ? Math.floor(aud.currentTime * fps)
          : Math.floor(startFrame + ((now - startWall) / 1000) * fps);

      if (nextF >= totalFrames - 1) {
        const endFrame = totalFrames - 1;
        if (engineRef.current && lastRenderedFrameRef.current !== endFrame) {
          engineRef.current.renderFrame(endFrame, false);
          lastRenderedFrameRef.current = endFrame;
        }
        setFrame(endFrame);
        setPlaying(false);
        return;
      }
      if (nextF !== lastDrawn) {
        lastDrawn = nextF;
        if (engineRef.current && lastRenderedFrameRef.current !== nextF) {
          engineRef.current.renderFrame(nextF, false);
          lastRenderedFrameRef.current = nextF;
        }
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
  }, [playing, totalFrames, fps]);

  const activeShotInfo = plan?.shots.length ? findActiveShotForFrame(plan.shots, frame) : undefined;
  const activeShot: ShotSpec | undefined = activeShotInfo?.shot;
  const activeShotIndex = activeShotInfo?.index ?? 0;

  const subtitleChunks = useMemo(
    () =>
      buildSubtitleChunks(
        project.timing,
        plan?.shots || [],
        fps,
        captionStyleForPlan(plan ? { artDirection: plan.artDirection } : undefined)
      ),
    [project.timing, plan, fps]
  );
  const subtitleChunkSafeZones = useMemo(() => {
    if (!plan?.shots?.length || !subtitleChunks.length) return [];
    return computeSubtitleChunkSafeZones(plan, subtitleChunks, fps, project.timing, 9 / 16);
  }, [plan, subtitleChunks, fps, project.timing]);
  const activeSubtitle = getSubtitleAtFrame(subtitleChunks, frame, fps);
  const activeChunkIndex = getSubtitleChunkIndexAtFrame(subtitleChunks, frame, fps);
  const subtitleSafeZone =
    activeChunkIndex >= 0 ? subtitleChunkSafeZones[activeChunkIndex] ?? null : null;

  const handleSheet = async () => {
    setSheetBusy(true);
    try {
      const ok = await onGenerateContactSheet();
      if (ok !== false) setSheetVersion((v) => v + 1);
    } finally {
      setSheetBusy(false);
    }
  };

  const handleRegenerateActiveShot = async () => {
    if (!onRegenerateShot || !activeShot) return;
    setPlaying(false);
    setRegenBusy(true);
    try {
      await onRegenerateShot(activeShotIndex);
    } finally {
      setRegenBusy(false);
    }
  };

  const audioSrc = project.audio.hasMixedAudio
    ? `/api/projects/${encodeURIComponent(project.id)}/audio/master?v=${project.render.updatedAt}`
    : project.audio.hasVoiceAudio
    ? `/api/projects/${encodeURIComponent(project.id)}/audio/voice?v=${project.render.updatedAt}`
    : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3.5 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 5: Live 3D Animation Preview</h2>
          <p className="text-xs text-slate-400 mt-1">
            Interactive Three.js cinematic toon + SSAO + bloom + volumetric + ACES + depth-of-field viewport with live lip-sync and timed subtitles.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {renderedFrames.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setViewMode((m) => (m === 'live' ? 'rendered' : 'live'));
              }}
              className={`px-3 py-2 rounded border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                viewMode === 'rendered'
                  ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                  : 'border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-slate-200'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5 text-amber-400" />
              {viewMode === 'rendered' ? 'Viewing Rendered JPEG' : `Inspect Rendered (${renderedFrames.length}f)`}
            </button>
          ) : null}
          {onProjectUpdate ? (
            <>
              <button
                type="button"
                onClick={() => setQcExpanded((q) => !q)}
                className={`px-3 py-2 rounded border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                  qcExpanded
                    ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                    : 'border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-slate-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                {project.autonomousQc
                  ? project.autonomousQc.approvedForExport
                    ? `Auto QC ${project.autonomousQc.scoreBreakdown.overallScore}/100`
                    : `Auto QC (${project.autonomousQc.remainingCount} Open)`
                  : project.qcReport
                  ? project.qcReport.passed
                    ? 'QC Passed'
                    : `QC (${project.qcReport.blockingErrorCount} Err)`
                  : 'Autonomous QC'}
              </button>
              <button
                type="button"
                onClick={() => setVersionsOpen(true)}
                className="px-3 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5 text-amber-400" />
                Versions
              </button>
            </>
          ) : null}
          {subtitleChunks.length > 0 ? (
            <a
              href={`/api/projects/${encodeURIComponent(project.id)}/subtitles.srt`}
              download={`${project.id}.srt`}
              className="px-3 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5 text-amber-400" />
              .SRT
            </a>
          ) : null}
          <button
            type="button"
            onClick={handleSheet}
            disabled={isSheetBusy || !plan?.shots.length}
            className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] disabled:opacity-40 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
          >
            {isSheetBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <Grid className="w-3.5 h-3.5 text-amber-400" />}
            {isSheetBusy ? `Rendering ${totalFrames}f (${project.render.progress}%)...` : `Generate ${totalFrames}f Contact Sheet`}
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

      {qcExpanded && onProjectUpdate ? (
        <div className="space-y-5">
          <AutonomousQcPanel
            project={project}
            onProjectUpdate={onProjectUpdate}
            onJumpToFrame={(_shotIdx, targetFrame) => {
              setPlaying(false);
              setFrame(targetFrame);
            }}
          />
          <QcValidationPanel
            project={project}
            onProjectUpdate={onProjectUpdate}
            onJumpToShot={(shotIdx, targetFrame) => {
              const s = plan?.shots[shotIdx];
              setPlaying(false);
              setFrame(
                targetFrame !== undefined
                  ? targetFrame
                  : s
                  ? Math.round((s.startFrame + s.endFrame) * 0.5)
                  : 0
              );
            }}
          />
        </div>
      ) : null}

      {onProjectUpdate ? (
        <VersionHistoryDrawer
          open={versionsOpen}
          project={project}
          onClose={() => setVersionsOpen(false)}
          onProjectRestored={(restored) => {
            onProjectUpdate(restored);
            setVersionsOpen(false);
          }}
        />
      ) : null}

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
                <canvas
                  ref={canvasRef}
                  className="w-full h-full block cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => {
                    if (playing || viewMode !== 'live') return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    dragRef.current = {
                      active: true,
                      x: e.clientX,
                      y: e.clientY,
                      yaw: orbitState.yaw,
                      pitch: orbitState.pitch,
                    };
                  }}
                  onPointerMove={(e) => {
                    if (!dragRef.current.active || !engineRef.current) return;
                    const dx = (e.clientX - dragRef.current.x) * 0.008;
                    const dy = (e.clientY - dragRef.current.y) * 0.006;
                    const yaw = Math.max(-1.4, Math.min(1.4, dragRef.current.yaw - dx));
                    const pitch = Math.max(-0.45, Math.min(0.65, dragRef.current.pitch + dy));
                    setOrbitState((prev) => {
                      const next = { ...prev, yaw, pitch };
                      engineRef.current?.setOrbitOffset(next.yaw, next.pitch, next.zoom);
                      engineRef.current?.renderFrame(frameRef.current, false);
                      return next;
                    });
                  }}
                  onPointerUp={(e) => {
                    dragRef.current.active = false;
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  }}
                  onPointerCancel={() => {
                    dragRef.current.active = false;
                  }}
                />
                {viewMode === 'live' && isOrbited ? (
                  <button
                    type="button"
                    onClick={resetOrbit}
                    className="absolute top-2 right-2 z-10 px-2 py-1 rounded bg-black/75 hover:bg-black/90 border border-amber-400/50 text-[10px] font-semibold text-amber-200 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset View
                  </button>
                ) : null}
                {viewMode === 'rendered' && renderedFrames.includes(frame) ? (
                  <img
                    src={`/api/projects/${encodeURIComponent(project.id)}/frames/${frame}?v=${encodeURIComponent(project.render.updatedAt)}`}
                    alt={`Rendered frame ${frame}`}
                    className="absolute inset-0 w-full h-full object-cover bg-black"
                  />
                ) : null}
                {!(viewMode === 'rendered' && renderedFrames.includes(frame)) && activeSubtitle ? (
                  <div
                    className="pointer-events-none absolute inset-x-4 flex justify-center -translate-y-1/2"
                    style={{ top: `${Math.round((subtitleSafeZone?.centerYFraction ?? 0.755) * 1000) / 10}%` }}
                  >
                    <div
                      className="px-2 py-1 text-center text-[15px] font-black leading-tight tracking-tight"
                      style={{
                        textShadow:
                          '-1.5px -1.5px 0 #0b0d12, 1.5px -1.5px 0 #0b0d12, -1.5px 1.5px 0 #0b0d12, 1.5px 1.5px 0 #0b0d12, 0 2px 6px rgba(0,0,0,0.65)',
                      }}
                    >
                      {activeSubtitle.words.map((w, i) => (
                        <span
                          key={i}
                          className={`inline-block ${w.active ? 'text-amber-400 -translate-y-[1px]' : 'text-white'} ${
                            i < activeSubtitle.words.length - 1 ? 'mr-1.5' : ''
                          }`}
                        >
                          {w.word}
                        </span>
                      ))}
                    </div>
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
            <div className="flex items-center justify-between gap-2">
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
              <span className="text-[11px] font-mono text-slate-300 tabular-nums">
                f{frame} / {(frame / fps).toFixed(2)}s
              </span>
            </div>
          </div>
        </div>

        {/* Right: Active Shot Readout, Shot Jump List & Contact Sheet */}
        <div className="lg:col-span-7 space-y-5">
          {activeShot ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-amber-400">
                <span>
                  ACTIVE SHOT #{activeShot.index + 1} · {activeShot.lighting.toUpperCase()}
                  {activeShot.emotion && activeShot.emotion !== 'neutral' ? ` (${activeShot.emotion.toUpperCase()})` : ''} ·{' '}
                  {activeShot.shotType ? activeShot.shotType.toUpperCase() : activeShot.cameraMovement} ·{' '}
                  {plan?.usesMountainManDemo ? '2D' : 'HYBRID 2D/3D'}
                </span>
                <span className="tabular-nums">
                  {activeShot.startFrame}..{activeShot.endFrame}
                </span>
              </div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <h3 className="font-display text-base font-semibold text-white">{activeShot.title}</h3>
                  <p className="text-xs text-slate-300 leading-relaxed">{activeShot.sceneDescription}</p>
                </div>
                {onRegenerateShot ? (
                  <button
                    type="button"
                    onClick={handleRegenerateActiveShot}
                    disabled={regenBusy}
                    className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-300 font-semibold text-[11px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {regenBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                    {regenBusy ? 'Regenerating...' : 'Regenerate Scene'}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
            <h3 className="font-display text-sm font-semibold text-white">Jump to Shot Midpoint</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {(plan?.shots || []).map((s, idx) => {
                const isCurrent = activeShot?.id === s.id;
                const mid = Math.round((s.startFrame + s.endFrame) / 2);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      setFrame(mid);
                    }}
                    className={`text-left rounded p-2.5 border transition-colors ${
                      isCurrent
                        ? 'border-amber-400 bg-amber-500/10'
                        : 'border-white/[0.07] bg-[#0B0D12] hover:border-white/20'
                    }`}
                  >
                    <div className="text-[11px] font-mono text-amber-400 flex justify-between">
                      <span>Shot {idx + 1}</span>
                      <span>{(s.startFrame / fps).toFixed(1)}s</span>
                    </div>
                    <div className="text-xs font-medium text-white truncate mt-0.5">{s.title}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {isRenderActive ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-amber-300 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {project.render.stageLabel}
                </span>
                <span className="font-mono text-amber-300 tabular-nums">{project.render.progress}%</span>
              </div>
              <div className="h-2 rounded-full bg-black/50 overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-300"
                  style={{ width: `${Math.max(2, project.render.progress)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>
                  {project.render.renderedFrames} / {project.render.totalFrames || totalFrames} frames @ {fps} fps
                </span>
                {project.render.etaSeconds !== null ? <span>ETA ~{project.render.etaSeconds}s</span> : null}
              </div>
            </div>
          ) : null}

          {project.render.hasContactSheet && !sheetLoadError ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">30 FPS Full-Frame Contact Sheet</h3>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    {sheetGrid.totalFrames} frames @ {sheetGrid.fps} fps · {sheetGrid.cols}×{sheetGrid.rows} grid ({sheetGrid.cols === sheetGrid.fps ? '1s/row' : `${sheetGrid.cols}f/row`}) · {sheetGrid.sheetWidth}×{sheetGrid.sheetHeight}px
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSheetZoomed((z) => !z)}
                    className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] text-[11px] font-medium text-slate-200 flex items-center gap-1"
                  >
                    {sheetZoomed ? <Minimize2 className="w-3 h-3 text-amber-400" /> : <Maximize2 className="w-3 h-3 text-amber-400" />}
                    {sheetZoomed ? 'Fit Width' : 'Zoom 1:1'}
                  </button>
                  <a
                    href={`/api/projects/${encodeURIComponent(project.id)}/contact-sheet?download=1&v=${encodeURIComponent(project.render.updatedAt)}-${sheetVersion}`}
                    download={`${project.id}-contact-sheet-30fps.jpg`}
                    className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] text-[11px] font-medium text-slate-200 flex items-center gap-1"
                  >
                    <Download className="w-3 h-3 text-amber-400" />
                    High-Res JPG
                  </a>
                </div>
              </div>
              <div className={sheetZoomed ? 'max-h-[72vh] overflow-auto rounded border border-white/[0.08] bg-[#0B0D12]' : ''}>
                <img
                  src={`/api/projects/${encodeURIComponent(project.id)}/contact-sheet?v=${encodeURIComponent(project.render.updatedAt)}-${sheetVersion}`}
                  alt={`30fps contact sheet with ${sheetGrid.totalFrames} frames`}
                  onError={() => setSheetLoadError(true)}
                  className={sheetZoomed ? 'max-w-none block' : 'w-full rounded border border-white/[0.08]'}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {onProjectUpdate ? (
        <PreviewQaPanel
          project={project}
          onProjectUpdate={onProjectUpdate}
          onJumpToFrame={(_shotIdx, targetFrame) => {
            setPlaying(false);
            setFrame(targetFrame);
          }}
        />
      ) : null}
    </div>
  );
}
