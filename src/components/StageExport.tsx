import { useState } from 'react';
import { CheckCircle2, Download, Film, Loader2, Play, RotateCcw, Square, AlertTriangle } from 'lucide-react';
import type { Project } from '../shared/types';

interface StageExportProps {
  project: Project;
  onStartRender: (resolution: '1080x1920' | '540x960', allowInstrumental: boolean) => Promise<void>;
  onCancelRender: () => Promise<void>;
  onGoToAudio: () => void;
  onGoToShots: () => void;
  onRetryAutoProduce: (resolution: '1080x1920' | '540x960') => Promise<void>;
}

export function StageExport({
  project,
  onStartRender,
  onCancelRender,
  onGoToAudio,
  onGoToShots,
  onRetryAutoProduce,
}: StageExportProps) {
  const [resolution, setResolution] = useState<'1080x1920' | '540x960'>(project.render.resolution || '1080x1920');
  const [allowInstrumental, setAllowInstrumental] = useState(false);
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);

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

  const handleStart = async () => {
    setStarting(true);
    try {
      await onStartRender(resolution, allowInstrumental);
    } finally {
      setStarting(false);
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
          <h2 className="font-display text-xl font-semibold text-white">Stage 6: Render & MP4 Export</h2>
          <p className="text-xs text-slate-400 mt-1">
            Server-side Playwright SwiftShader WebGL rendering ({totalFrames} frames @ 30 fps) + FFmpeg H.264 CRF 17 & -14 LUFS AAC muxing.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Render Configuration & Progress */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-white">Render setup</h3>
                <p className="text-[11px] text-slate-500 mt-1">A safer two-pass workflow helps catch visual issues before the full-quality export.</p>
              </div>
              <span className="text-[10px] rounded-full border border-amber-400/30 bg-amber-500/10 text-amber-300 px-2 py-1 whitespace-nowrap">Recommended</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3"><div className="text-[10px] uppercase tracking-wide text-slate-500">1 · Check</div><div className="text-xs text-white font-medium mt-1">Review timeline</div><p className="text-[10px] text-slate-500 mt-1">Check every shot and the audio sync in Preview.</p></div>
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3"><div className="text-[10px] uppercase tracking-wide text-slate-500">2 · Draft</div><div className="text-xs text-white font-medium mt-1">540 × 960</div><p className="text-[10px] text-slate-500 mt-1">Fast review export to catch framing or timing problems.</p></div>
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3"><div className="text-[10px] uppercase tracking-wide text-slate-500">3 · Final</div><div className="text-xs text-white font-medium mt-1">1080 × 1920</div><p className="text-[10px] text-slate-500 mt-1">Create the final HD video after the draft looks right.</p></div>
            </div>
            <h3 className="font-display text-sm font-semibold text-white">Output specification</h3>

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
                  <div className="text-[11px] text-slate-400 mt-0.5">Fast Draft Render (~3.5× faster)</div>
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
                      className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
                    >
                      {retrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                      {retrying ? 'Retrying Auto-Produce...' : 'Retry Auto-Produce'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onGoToShots}
                    className="px-3 py-1.5 rounded border border-white/15 hover:bg-white/[0.06] text-slate-200 font-medium text-xs"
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
                    className="text-amber-300 hover:text-amber-200 font-medium underline"
                  >
                    Go to Stage 3 Audio
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Voiceover ready ({project.audio.voiceDurationSec?.toFixed(2)}s). Music & SFX will be mixed at -6.0 dB and mastered to -14.0 LUFS.
              </div>
            )}

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3 space-y-2">
              <div className="text-[10px] uppercase tracking-wide text-slate-500 font-semibold">Export pre-flight</div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px]">
                <div className="flex items-center gap-2"><span className={hasShots ? 'text-emerald-400' : 'text-rose-400'}>{hasShots ? '✓' : '!'}</span><span className="text-slate-300">3D shot plan</span></div>
                <div className="flex items-center gap-2"><span className={project.audio.hasVoiceAudio || allowInstrumental ? 'text-emerald-400' : 'text-amber-400'}>{project.audio.hasVoiceAudio || allowInstrumental ? '✓' : '!'}</span><span className="text-slate-300">Audio choice</span></div>
                <div className="flex items-center gap-2"><span className={project.script.trim() ? 'text-emerald-400' : 'text-amber-400'}>{project.script.trim() ? '✓' : '!'}</span><span className="text-slate-300">Story script</span></div>
                <div className="flex items-center gap-2"><span className={project.render.hasVideo ? 'text-emerald-400' : 'text-slate-500'}>{project.render.hasVideo ? '✓' : '○'}</span><span className="text-slate-300">Previous export</span></div>
              </div>
            </div>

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
                  disabled={starting || !hasShots || (!project.audio.hasVoiceAudio && !allowInstrumental)}
                  onClick={handleStart}
                  className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
                >
                  {starting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  {r.hasVideo ? `Re-Render MP4 (${resolution})` : `Start MP4 Render (${resolution})`}
                </button>
              )}
            </div>

            {/* Progress Card */}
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
                </span>
                <span>
                  {r.etaSeconds !== null && isRunning
                    ? `ETA ~${Math.floor(r.etaSeconds / 60)}m ${r.etaSeconds % 60}s`
                    : `State: ${r.state}`}
                </span>
              </div>
              {r.error ? (
                <div className="text-xs text-rose-300 pt-1 border-t border-rose-500/20">{r.error}</div>
              ) : null}
              {r.qaSummary ? (
                <div className="text-xs text-emerald-300 pt-1 border-t border-white/[0.06]">{r.qaSummary}</div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Right: Final MP4 Video Preview & Download */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
              <h3 className="font-display text-sm font-semibold text-white">Final MP4 Preview & Export</h3>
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
                <a
                  href={`/api/projects/${encodeURIComponent(project.id)}/video?download=1`}
                  download={`${project.id}.mp4`}
                  className="w-full py-2.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Download Final MP4 ({r.resolution})
                </a>
                <a
                  href={`/api/projects/${encodeURIComponent(project.id)}/subtitles`}
                  download={`${project.id}.srt`}
                  className="w-full py-2 rounded border border-white/10 bg-[#0B0D12] hover:bg-white/[0.05] text-slate-200 text-xs flex items-center justify-center gap-2"
                >
                  <Download className="w-3.5 h-3.5" /> Download subtitles (.SRT)
                </a>
                <p className="text-[10px] text-slate-500 text-center">Subtitles are also embedded as a selectable track in the MP4.</p>
              </div>
            ) : (
              <div className="py-16 text-center space-y-2 border border-dashed border-white/[0.1] rounded">
                <Film className="w-8 h-8 text-slate-600 mx-auto" />
                <div className="text-xs font-medium text-slate-300">No rendered MP4 yet</div>
                <p className="text-[11px] text-slate-500 max-w-xs mx-auto">
                  Start rendering on the left to encode real 3D animated frames and synchronized audio into a downloadable H.264 MP4.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
