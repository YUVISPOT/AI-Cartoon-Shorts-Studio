import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileSearch,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatSceneId, syncSceneLockRecords } from '../shared/autonomousQc';
import type { AutonomousQcIssue, Project, SceneApprovalStatus, SceneLockRecord } from '../shared/types';

interface SceneApprovalTimelineProps {
  project: Project;
  onProjectUpdate: (updated: Project) => void;
  onViewSceneReport?: (sceneId: string, shotIndex: number) => void;
  onJumpToFrame?: (shotIndex: number, frame: number) => void;
}

const STATUS_STYLE: Record<
  SceneApprovalStatus,
  { border: string; bg: string; text: string; bar: string }
> = {
  'APPROVED & LOCKED': {
    border: 'border-emerald-500/35',
    bg: 'bg-emerald-500/10',
    text: 'text-emerald-300',
    bar: 'bg-emerald-500',
  },
  'MANUALLY APPROVED': {
    border: 'border-emerald-400/50',
    bg: 'bg-emerald-500/15',
    text: 'text-emerald-200',
    bar: 'bg-emerald-400',
  },
  'NEEDS CORRECTION': {
    border: 'border-amber-500/40',
    bg: 'bg-amber-500/10',
    text: 'text-amber-300',
    bar: 'bg-amber-500',
  },
  INSPECTING: {
    border: 'border-sky-500/40',
    bg: 'bg-sky-500/10',
    text: 'text-sky-300',
    bar: 'bg-sky-500',
  },
  REINSPECTING: {
    border: 'border-sky-400/45',
    bg: 'bg-sky-500/15',
    text: 'text-sky-200',
    bar: 'bg-sky-400',
  },
  REGENERATING: {
    border: 'border-purple-500/45',
    bg: 'bg-purple-500/15',
    text: 'text-purple-200',
    bar: 'bg-purple-500',
  },
  FAILED: {
    border: 'border-rose-500/45',
    bg: 'bg-rose-500/10',
    text: 'text-rose-300',
    bar: 'bg-rose-500',
  },
  'PENDING INSPECTION': {
    border: 'border-white/[0.1]',
    bg: 'bg-white/[0.04]',
    text: 'text-slate-300',
    bar: 'bg-slate-600',
  },
};

function formatRange(startSec: number, endSec: number): string {
  const fmt = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  };
  return `${fmt(startSec)}–${fmt(endSec)}`;
}

export function SceneApprovalTimeline({
  project,
  onProjectUpdate,
  onViewSceneReport,
  onJumpToFrame,
}: SceneApprovalTimelineProps) {
  const [busyMap, setBusyMap] = useState<Record<number, string>>({});
  const [confirmRegenIdx, setConfirmRegenIdx] = useState<number | null>(null);
  const [previewRec, setPreviewRec] = useState<SceneLockRecord | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedSceneIdx, setSelectedSceneIdx] = useState<number | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const issues: AutonomousQcIssue[] = project.autonomousQc?.issues || [];
  const records = useMemo(
    () => syncSceneLockRecords(project, project.sceneLocks || [], issues),
    [project, issues]
  );

  const shots = project.shotPlan?.shots || [];
  const fps = project.shotPlan?.fps || 30;
  const globalQcActive = Boolean(project.autonomousQc?.active);

  const getSceneWindow = (shotIndex: number) => {
    const shot = shots[shotIndex];
    if (!shot) return { startSec: 0, endSec: 3 };
    return {
      startSec: Number((shot.startFrame / fps).toFixed(2)),
      endSec: Number((shot.endFrame / fps).toFixed(2)),
    };
  };

  // Seek and bound preview modal video playback to scene time window
  useEffect(() => {
    const vid = previewVideoRef.current;
    if (!vid || !previewRec) return;
    const win = getSceneWindow(previewRec.shotIndex);
    const start = Math.max(0, win.startSec);
    const end = Math.max(start + 0.5, win.endSec);

    const onLoaded = () => {
      try {
        vid.currentTime = start;
      } catch {
        // ignore seek before ready
      }
    };
    const onTimeUpdate = () => {
      if (vid.currentTime >= end) {
        vid.pause();
        vid.currentTime = start;
      }
    };
    vid.addEventListener('loadedmetadata', onLoaded);
    vid.addEventListener('timeupdate', onTimeUpdate);
    if (vid.readyState >= 1) {
      onLoaded();
    }
    return () => {
      vid.removeEventListener('loadedmetadata', onLoaded);
      vid.removeEventListener('timeupdate', onTimeUpdate);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewRec]);

  if (!shots.length) {
    return null;
  }

  const runAction = async (shotIndex: number, label: string, fn: () => Promise<Project>) => {
    setActionError(null);
    setBusyMap((m) => ({ ...m, [shotIndex]: label }));
    try {
      const updated = await fn();
      onProjectUpdate(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((m) => {
        const next = { ...m };
        delete next[shotIndex];
        return next;
      });
    }
  };

  const approvedCount = records.filter(
    (r) => r.status === 'APPROVED & LOCKED' || r.status === 'MANUALLY APPROVED'
  ).length;
  const lockedCount = records.filter(
    (r) => r.manuallyLocked || r.status === 'APPROVED & LOCKED' || r.status === 'MANUALLY APPROVED'
  ).length;
  const needsRepairCount = records.filter(
    (r) => r.status === 'NEEDS CORRECTION' || r.status === 'FAILED'
  ).length;

  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#0B0D12] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
        <div>
          <h4 className="font-display text-sm font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Scene Approval Lock &amp; Continuity Timeline
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Approved scenes remain locked and preserve cached frames/sprites; repairs selectively regenerate only flagged or dependent scenes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
          <span className="text-emerald-300">{approvedCount}/{records.length} Approved</span>
          <span className="text-slate-300">{lockedCount} Protected</span>
          {needsRepairCount > 0 ? <span className="text-amber-300">{needsRepairCount} Needs Repair</span> : null}
        </div>
      </div>

      {/* Visual Timeline Strip */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5">
          {records.map((rec) => {
            const st = STATUS_STYLE[rec.status] || STATUS_STYLE['PENDING INSPECTION'];
            const sceneId = formatSceneId(rec.shotIndex);
            const isSelected = selectedSceneIdx === rec.shotIndex;
            return (
              <button
                key={rec.shotId}
                type="button"
                onClick={() => setSelectedSceneIdx(isSelected ? null : rec.shotIndex)}
                title={`Scene ${sceneId}: ${rec.status} (${rec.score}/100)`}
                className={`group flex-1 min-w-[74px] text-left rounded border p-1.5 transition-colors ${
                  isSelected
                    ? 'border-amber-400 bg-amber-500/15'
                    : `${st.border} bg-[#13161E] hover:border-white/25`
                }`}
              >
                <div className={`h-1.5 w-full rounded-sm ${st.bar} mb-1.5`} />
                <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
                  <span className="text-white font-semibold">S{sceneId}</span>
                  {rec.manuallyLocked ||
                  rec.status === 'APPROVED & LOCKED' ||
                  rec.status === 'MANUALLY APPROVED' ? (
                    <Lock className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                  ) : null}
                </div>
                <div className={`text-[10px] font-mono tabular-nums whitespace-nowrap ${st.text}`}>
                  {rec.score}/100
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {actionError ? (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-300 hover:text-white"
            aria-label="Dismiss scene lock error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : null}

      {/* Per-Scene Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        {records
          .filter((rec) => selectedSceneIdx === null || rec.shotIndex === selectedSceneIdx)
          .map((rec) => {
            const st = STATUS_STYLE[rec.status] || STATUS_STYLE['PENDING INSPECTION'];
            const sceneId = formatSceneId(rec.shotIndex);
            const shot = shots[rec.shotIndex];
            const win = getSceneWindow(rec.shotIndex);
            const busyLabel = busyMap[rec.shotIndex];
            const isBusy = Boolean(busyLabel) || globalQcActive;
            const isProtected =
              rec.manuallyLocked ||
              rec.status === 'APPROVED & LOCKED' ||
              rec.status === 'MANUALLY APPROVED';
            const sceneUnresolved = issues.filter(
              (i) => i.sceneIndex === rec.shotIndex && i.status !== 'fixed' && i.status !== 'wont_fix'
            );
            const isConfirmingRegen = confirmRegenIdx === rec.shotIndex;

            return (
              <div
                key={rec.shotId}
                data-testid={`scene-lock-card-${sceneId}`}
                className={`rounded-lg border p-3.5 bg-[#13161E] space-y-3 ${st.border}`}
              >
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-white tabular-nums">
                        Scene {sceneId}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${st.border} ${st.bg} ${st.text}`}
                      >
                        {rec.status}
                      </span>
                      {rec.manuallyLocked ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-300">
                          <Lock className="w-3 h-3" />
                          Manual Lock
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs font-medium text-slate-200 truncate">
                      {shot?.title || rec.title || `Scene ${sceneId}`}
                    </div>
                  </div>

                  <div className="text-right shrink-0 font-mono tabular-nums">
                    <div className="text-sm font-semibold text-white">{rec.score}/100</div>
                    <div className="text-[10px] text-slate-400">
                      {formatRange(win.startSec, win.endSec)} · v{rec.renderedVersion}
                    </div>
                  </div>
                </div>

                {/* Metrics & Continuity Info */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-slate-400 tabular-nums">
                  <span className={sceneUnresolved.length > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                    Issues: {sceneUnresolved.length} open
                  </span>
                  <span>
                    {isProtected ? 'Protected from auto-regen' : 'Eligible for selective repair'}
                  </span>
                  {rec.preservedAssets?.length ? (
                    <span className="text-slate-400 truncate max-w-full">
                      Cache: {rec.preservedAssets.join(' · ')}
                    </span>
                  ) : null}
                </div>

                {rec.unlockedReason ? (
                  <div className="rounded border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px] text-amber-200 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                    <span>{rec.unlockedReason}</span>
                  </div>
                ) : null}

                {/* Inline confirmation if manually locked */}
                {isConfirmingRegen ? (
                  <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2 text-xs">
                    <div className="text-amber-200 font-medium">
                      Scene {sceneId} is manually locked. Unlock and regenerate only this scene while preserving all other locked scenes?
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmRegenIdx(null);
                          void runAction(rec.shotIndex, 'Regenerating...', () =>
                            api.regenerateSceneQc(project.id, rec.shotIndex, { forceUnlock: true })
                          );
                        }}
                        className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] whitespace-nowrap shrink-0"
                      >
                        Unlock &amp; Regenerate Scene
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRegenIdx(null)}
                        className="px-2.5 py-1 rounded border border-white/15 hover:bg-white/[0.06] text-slate-300 text-[11px] whitespace-nowrap shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* 6 Per-Scene Controls */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[0.06]">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(rec.shotIndex, rec.manuallyLocked ? 'Unlocking...' : 'Locking...', () =>
                        api.lockScene(project.id, rec.shotIndex, !rec.manuallyLocked)
                      )
                    }
                    className="px-2 py-1 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] disabled:opacity-45 text-[11px] text-slate-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {rec.manuallyLocked ? (
                      <>
                        <Unlock className="w-3 h-3 text-amber-400" />
                        Unlock Scene
                      </>
                    ) : (
                      <>
                        <Lock className="w-3 h-3 text-emerald-400" />
                        Lock Scene
                      </>
                    )}
                  </button>

                  {rec.status !== 'MANUALLY APPROVED' ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction(rec.shotIndex, 'Approving...', () =>
                          api.manualApproveScene(project.id, rec.shotIndex)
                        )
                      }
                      className="px-2 py-1 rounded border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-45 text-[11px] text-emerald-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      Approve Scene
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      if (rec.manuallyLocked) {
                        setConfirmRegenIdx(rec.shotIndex);
                      } else {
                        void runAction(rec.shotIndex, 'Regenerating...', () =>
                          api.regenerateSceneQc(project.id, rec.shotIndex, { forceUnlock: false })
                        );
                      }
                    }}
                    className="px-2 py-1 rounded border border-purple-500/35 bg-purple-500/10 hover:bg-purple-500/20 disabled:opacity-45 text-[11px] text-purple-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {busyLabel === 'Regenerating...' ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    {busyLabel === 'Regenerating...' ? 'Regenerating...' : 'Regenerate Scene'}
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(rec.shotIndex, 'Inspecting...', () =>
                        api.inspectSceneQc(project.id, rec.shotIndex)
                      )
                    }
                    className="px-2 py-1 rounded border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 disabled:opacity-45 text-[11px] text-sky-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {busyLabel === 'Inspecting...' ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <FileSearch className="w-3 h-3" />
                    )}
                    {busyLabel === 'Inspecting...' ? 'Inspecting...' : 'Inspect Again'}
                  </button>

                  {onViewSceneReport ? (
                    <button
                      type="button"
                      onClick={() => onViewSceneReport(sceneId, rec.shotIndex)}
                      className="px-2 py-1 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] text-[11px] text-slate-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Eye className="w-3 h-3 text-amber-400" />
                      View Inspection Report
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => setPreviewRec(rec)}
                    className="px-2 py-1 rounded border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3 h-3" />
                    Preview Scene
                  </button>
                </div>
              </div>
            );
          })}
      </div>

      {/* Inline Scene Preview Modal */}
      {previewRec ? (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview Scene ${formatSceneId(previewRec.shotIndex)}`}
        >
          <div className="w-full max-w-lg rounded-lg border border-white/[0.14] bg-[#13161E] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <div>
                <h5 className="font-display text-sm font-semibold text-white">
                  Scene {formatSceneId(previewRec.shotIndex)}: {shots[previewRec.shotIndex]?.title || previewRec.title}
                </h5>
                <div className="text-[11px] font-mono text-slate-400 tabular-nums mt-0.5">
                  {formatRange(
                    getSceneWindow(previewRec.shotIndex).startSec,
                    getSceneWindow(previewRec.shotIndex).endSec
                  )}{' '}
                  · Status: {previewRec.status} · Score {previewRec.score}/100
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewRec(null)}
                className="p-1.5 rounded border border-white/[0.1] hover:bg-white/[0.08] text-slate-300"
                aria-label="Close scene preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {project.render.hasVideo ? (
              <div className="flex flex-col items-center gap-2">
                <video
                  ref={previewVideoRef}
                  controls
                  playsInline
                  src={`/api/projects/${encodeURIComponent(project.id)}/video?t=${encodeURIComponent(project.render.updatedAt)}`}
                  className="w-full max-w-[260px] aspect-[9/16] rounded border border-white/[0.12] bg-black"
                />
                <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                  Clip Window: {getSceneWindow(previewRec.shotIndex).startSec.toFixed(2)}s –{' '}
                  {getSceneWindow(previewRec.shotIndex).endSec.toFixed(2)}s
                </div>
              </div>
            ) : shots[previewRec.shotIndex] ? (
              <div className="flex flex-col items-center gap-2">
                <img
                  src={`/api/projects/${encodeURIComponent(project.id)}/frames/${Math.round(
                    (shots[previewRec.shotIndex].startFrame + shots[previewRec.shotIndex].endFrame) / 2
                  )}?v=${encodeURIComponent(project.render.updatedAt)}`}
                  alt={`Scene ${formatSceneId(previewRec.shotIndex)} midpoint frame`}
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = 'none';
                  }}
                  className="w-full max-w-[240px] aspect-[9/16] rounded border border-white/[0.12] bg-black object-cover"
                />
              </div>
            ) : null}

            {shots[previewRec.shotIndex] ? (
              <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3 space-y-1.5 text-xs">
                <div className="text-slate-200">{shots[previewRec.shotIndex].sceneDescription}</div>
                <div className="text-[11px] font-mono text-amber-300">
                  Camera: {shots[previewRec.shotIndex].shotType || shots[previewRec.shotIndex].cameraMovement} · Lighting:{' '}
                  {shots[previewRec.shotIndex].lighting}
                </div>
                {shots[previewRec.shotIndex].dialogue ? (
                  <div className="text-[11px] text-slate-400">
                    Narration: &ldquo;{shots[previewRec.shotIndex].dialogue}&rdquo;
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              {onJumpToFrame && shots[previewRec.shotIndex] ? (
                <button
                  type="button"
                  onClick={() => {
                    const s = shots[previewRec.shotIndex];
                    onJumpToFrame(
                      previewRec.shotIndex,
                      Math.round((s.startFrame + s.endFrame) / 2)
                    );
                    setPreviewRec(null);
                  }}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0"
                >
                  Jump 3D Viewport to Scene
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setPreviewRec(null)}
                className="px-3 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.06] text-xs text-slate-200 whitespace-nowrap shrink-0"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
