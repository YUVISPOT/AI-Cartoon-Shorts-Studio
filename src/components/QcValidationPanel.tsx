import { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clapperboard,
  Film,
  Info,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project, QcCategory, QcIssue } from '../shared/types';

interface QcValidationPanelProps {
  project: Project;
  onProjectUpdate: (updated: Project) => void;
  onJumpToShot?: (shotIndex: number, frame?: number) => void;
}

const CATEGORY_META: Record<QcCategory, { label: string; icon: typeof Camera }> = {
  scene: { label: 'Scene Geometry', icon: Wrench },
  camera: { label: 'Camera Framing', icon: Camera },
  animation: { label: 'Rig & Animation', icon: Clapperboard },
  video: { label: 'Video & Frames', icon: Film },
};

export function isQcExportUnlocked(project: Project): boolean {
  const ov = project.qcOverrides;
  if (ov && (ov.issueIds.length === 0 || ov.issueIds.includes('*'))) return true;

  const autoQc = project.autonomousQc;
  if (autoQc) {
    if (autoQc.approvedForExport) return true;
    const locks = project.sceneLocks || [];
    if (
      locks.length > 0 &&
      autoQc.technicalSummary?.passed !== false &&
      locks.every((l) => l.status === 'APPROVED & LOCKED' || l.status === 'MANUALLY APPROVED')
    ) {
      return true;
    }
    return false;
  }

  const report = project.qcReport;
  if (!report) return false;
  if (report.passed) return true;
  if (!ov) return false;
  const blocking = report.issues.filter((i) => i.severity === 'error' && !i.cartoonExaggeration);
  return blocking.every((i) => ov.issueIds.includes(i.id));
}

export function QcValidationPanel({ project, onProjectUpdate, onJumpToShot }: QcValidationPanelProps) {
  const [running, setRunning] = useState(false);
  const [approving, setApproving] = useState(false);
  const [overrideReason, setOverrideReason] = useState(
    project.qcOverrides?.reason || 'Intentional cartoon timing / visual style approved by director.'
  );
  const [activeCat, setActiveCat] = useState<QcCategory | 'all'>('all');
  const [error, setError] = useState<string | null>(null);

  const report = project.qcReport;
  const hasShots = Boolean(project.shotPlan?.shots?.length);
  const overrideActive = Boolean(project.qcOverrides);
  const unlocked = isQcExportUnlocked(project);

  const handleRunQc = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await api.validateQc(project.id);
      onProjectUpdate(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleApproveOverride = async () => {
    setApproving(true);
    setError(null);
    try {
      const res = await api.approveQcOverride(project.id, {
        reason: overrideReason,
        approvedBy: 'Studio Director',
        issueIds: ['*'],
      });
      onProjectUpdate(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApproving(false);
    }
  };

  const filteredIssues: QcIssue[] = (report?.issues || []).filter(
    (issue) => activeCat === 'all' || issue.category === activeCat
  );

  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
            {report ? (
              report.passed ? (
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
              ) : unlocked ? (
                <CheckCircle2 className="w-4 h-4 text-amber-400" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-rose-400" />
              )
            ) : (
              <ShieldCheck className="w-4 h-4 text-slate-400" />
            )}
            Automated Technical QC Gate
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Runs Scene Geometry, Camera Framing, Animation Continuity &amp; MP4 frame validators before final export.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunQc}
          disabled={running || !hasShots}
          className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {running ? 'Inspecting...' : report ? 'Re-Run Technical QC' : 'Run Technical QC'}
        </button>
      </div>

      {error ? (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
      ) : null}

      {!report ? (
        <div className="rounded border border-dashed border-white/[0.1] bg-[#0B0D12] p-4 text-xs text-slate-400">
          QC has not been executed on the current edits yet. Click <strong className="text-amber-300">Run Technical QC</strong> to verify scene placement, headroom, rig continuity, and rendered video integrity.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Status Banner */}
          <div
            className={`rounded border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
              report.passed
                ? 'border-emerald-500/35 bg-emerald-500/[0.07] text-emerald-200'
                : unlocked
                ? 'border-amber-500/35 bg-amber-500/[0.08] text-amber-200'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="font-medium">
              {report.passed
                ? `All Technical Validators Passed · ${report.warningCount} warning(s), ${report.infoCount} cartoon/info note(s)`
                : unlocked
                ? `Director Override Approved (${report.blockingErrorCount} flagged issue(s) bypassed for final export)`
                : `Export Locked: ${report.blockingErrorCount} blocking error(s), ${report.warningCount} warning(s)`}
            </div>
            <span className="font-mono text-[10px] opacity-75">
              Checked {new Date(report.generatedAt).toLocaleTimeString()}
            </span>
          </div>

          {/* 4 Validator Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {report.categories.map((cat) => {
              const meta = CATEGORY_META[cat.category];
              const Icon = meta.icon;
              const selected = activeCat === cat.category;
              return (
                <button
                  key={cat.category}
                  type="button"
                  onClick={() => setActiveCat(selected ? 'all' : cat.category)}
                  className={`rounded border p-2.5 text-left transition-colors ${
                    selected
                      ? 'border-amber-400 bg-amber-500/10'
                      : 'border-white/[0.08] bg-[#0B0D12] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-white">
                    <span className="flex items-center gap-1.5 truncate">
                      <Icon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      {meta.label}
                    </span>
                    <span
                      className={`font-mono text-[10px] ${
                        cat.errorCount > 0 ? 'text-rose-400' : cat.warningCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                      }`}
                    >
                      {cat.errorCount > 0 ? `${cat.errorCount} ERR` : cat.warningCount > 0 ? `${cat.warningCount} WARN` : 'OK'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Video Inspection Notes */}
          {report.videoInspection?.notes?.length ? (
            <div className="rounded bg-[#0B0D12] border border-white/[0.06] px-3 py-2 text-[11px] text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-mono text-amber-300">
                Frames on disk: {report.videoInspection.frameCountFound}
              </span>
              {report.videoInspection.notes.map((n, i) => (
                <span key={i}>{n}</span>
              ))}
            </div>
          ) : null}

          {/* Issue List */}
          {filteredIssues.length > 0 ? (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {filteredIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="rounded border border-white/[0.07] bg-[#0B0D12] px-3 py-2 text-xs flex flex-wrap items-start justify-between gap-2"
                >
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    {issue.severity === 'error' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    ) : issue.severity === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono tabular-nums">
                        <span className="text-slate-400">{issue.category.toUpperCase()}</span>
                        <span className="text-slate-200">{issue.code}</span>
                        {issue.timestampSec !== undefined ? (
                          <span className="text-amber-300">@ {issue.timestampSec.toFixed(2)}s</span>
                        ) : null}
                        {(issue.sceneIndex ?? issue.shotIndex) >= 0 ? (
                          <span className="text-slate-400">
                            Scene {(issue.sceneIndex ?? issue.shotIndex) + 1}
                          </span>
                        ) : null}
                        {issue.autoFixable ? (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            AUTO-FIXABLE
                          </span>
                        ) : null}
                        {issue.cartoonExaggeration ? (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-400/30">
                            CARTOON EXAGGERATION
                          </span>
                        ) : null}
                      </div>
                      <p className="text-slate-200 leading-snug">{issue.message}</p>
                    </div>
                  </div>
                  {onJumpToShot && issue.shotIndex >= 0 ? (
                    <button
                      type="button"
                      onClick={() => onJumpToShot(issue.shotIndex, issue.frame)}
                      className="px-2 py-1 rounded border border-white/[0.12] hover:bg-white/[0.06] text-[10px] font-mono text-amber-300 whitespace-nowrap shrink-0"
                    >
                      Shot {issue.shotIndex + 1}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-emerald-300 px-1">Zero issues matched in this category.</div>
          )}

          {/* Human Director Override Section */}
          {!report.passed ? (
            <div className="rounded border border-amber-500/30 bg-amber-500/[0.05] p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-amber-200">
                Director Approval Override (for Intentional Stylistic Choices)
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Reason for overriding QC gate..."
                  className="flex-1 rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleApproveOverride}
                  disabled={approving}
                  className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0"
                >
                  {approving
                    ? 'Saving...'
                    : overrideActive
                    ? 'Update Director Override'
                    : 'Approve Override & Unlock Export'}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
