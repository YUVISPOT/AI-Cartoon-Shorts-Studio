import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Film,
  Loader2,
  MapPin,
  Mic,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Subtitles,
  UserCheck,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import { AUTONOMOUS_QC_LABELS } from '../shared/autonomousQc';
import type {
  AutonomousQcCategory,
  AutonomousQcIssue,
  AutonomousQcSeverity,
  Project,
} from '../shared/types';
import { SceneApprovalTimeline } from './SceneApprovalTimeline';

interface AutonomousQcPanelProps {
  project: Project;
  onProjectUpdate: (updated: Project) => void;
  onJumpToFrame?: (shotIndex: number, frame: number) => void;
}

const CATEGORY_ICON: Record<AutonomousQcCategory, typeof Bot> = {
  story_accuracy: Sparkles,
  character_consistency: UserCheck,
  environment: MapPin,
  animation: Clapperboard,
  cinematography: Camera,
  audio_lipsync: Mic,
  subtitles: Subtitles,
  technical_video: Film,
};

const SEVERITY_BADGE: Record<AutonomousQcSeverity, string> = {
  Critical: 'border-rose-500/50 bg-rose-500/15 text-rose-200',
  High: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  Medium: 'border-sky-500/40 bg-sky-500/10 text-sky-200',
  Low: 'border-white/15 bg-white/[0.04] text-slate-300',
};

const STATUS_BADGE: Record<AutonomousQcIssue['status'], string> = {
  fixed: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  persists: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  detected: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  fixing: 'border-purple-500/40 bg-purple-500/15 text-purple-200',
  wont_fix: 'border-white/15 bg-white/[0.05] text-slate-300',
};

export function AutonomousQcPanel({
  project,
  onProjectUpdate,
  onJumpToFrame,
}: AutonomousQcPanelProps) {
  const [startingAction, setStartingAction] = useState<'inspect' | 'repair' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(true);
  const [catFilter, setCatFilter] = useState<AutonomousQcCategory | 'all'>('all');
  const [sevFilter, setSevFilter] = useState<AutonomousQcSeverity | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unresolved' | 'fixed'>('all');
  const [sceneFilter, setSceneFilter] = useState<string>('all');
  const reportSectionRef = useRef<HTMLDivElement | null>(null);

  const qc = project.autonomousQc;
  const hasShots = Boolean(project.shotPlan?.shots?.length);
  const isActive = Boolean(qc?.active) || startingAction !== null;

  const filteredIssues = useMemo(() => {
    const list = qc?.issues || [];
    return list.filter((issue) => {
      if (catFilter !== 'all' && issue.category !== catFilter) return false;
      if (sevFilter !== 'all' && issue.severity !== sevFilter) return false;
      if (statusFilter === 'unresolved' && (issue.status === 'fixed' || issue.status === 'wont_fix')) return false;
      if (statusFilter === 'fixed' && issue.status !== 'fixed') return false;
      if (sceneFilter !== 'all' && issue.sceneId !== sceneFilter) return false;
      return true;
    });
  }, [qc?.issues, catFilter, sevFilter, statusFilter, sceneFilter]);

  const handleStart = async (autoRepair: boolean) => {
    setError(null);
    setStartingAction(autoRepair ? 'repair' : 'inspect');
    try {
      const res = await api.runAutonomousQc(project.id, {
        autoRepair,
        maxRounds: autoRepair ? 3 : 1,
      });
      onProjectUpdate(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingAction(null);
    }
  };

  const handleViewSceneReport = (sceneId: string) => {
    setSceneFilter(sceneId);
    setCatFilter('all');
    setStatusFilter('all');
    setReportOpen(true);
    setTimeout(() => {
      reportSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };

  const stageColor =
    qc?.stageLabel === 'Quality Approved'
      ? 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10'
      : qc?.stageLabel === 'Manual Review Required'
      ? 'text-rose-300 border-rose-500/40 bg-rose-500/10'
      : isActive
      ? 'text-sky-200 border-sky-500/40 bg-sky-500/10'
      : 'text-slate-300 border-white/10 bg-[#0B0D12]';

  const sceneIds = Array.from(new Set((qc?.issues || []).map((i) => i.sceneId))).sort();

  return (
    <section
      aria-label="AUTONOMOUS VIDEO QUALITY CONTROL"
      className="scroll-mt-20 rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-5"
    >
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            {qc?.approvedForExport ? (
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            ) : qc?.manualReviewRequired ? (
              <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
            ) : (
              <Bot className="w-5 h-5 text-amber-400 shrink-0" />
            )}
            <h3 className="font-display text-sm font-bold tracking-wider uppercase text-white">
              AUTONOMOUS VIDEO QUALITY CONTROL
            </h3>
            {qc ? (
              <span className={`px-2 py-0.5 rounded border text-[11px] font-mono ${stageColor} flex items-center gap-1.5`}>
                {isActive ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                {qc.stageLabel}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-slate-400">
            Multimodal Gemini video &amp; frame inspection across 7 specialised QC agents + FFmpeg signal verification with selective scene auto-repair.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isActive || !hasShots}
            onClick={() => void handleStart(false)}
            className="px-3 py-2 rounded border border-white/[0.14] bg-[#0B0D12] hover:bg-white/[0.06] disabled:opacity-45 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {startingAction === 'inspect' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            )}
            Inspect Full Video
          </button>
          <button
            type="button"
            disabled={isActive || !hasShots}
            onClick={() => void handleStart(true)}
            className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {isActive && startingAction !== 'inspect' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wrench className="w-3.5 h-3.5" />
            )}
            {isActive ? `Running Round ${qc?.currentRound || 1}/${qc?.maxRounds || 3}...` : 'Run Auto-Repair Loop'}
          </button>
        </div>
      </div>

      {error || qc?.error ? (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{error || qc?.error}</span>
        </div>
      ) : null}

      {!qc ? (
        <div className="rounded border border-dashed border-white/[0.12] bg-[#0B0D12] p-4 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-3">
          <span>
            Automatic Gemini multimodal video inspection starts automatically when an MP4 render completes, or you can launch it manually above.
          </span>
        </div>
      ) : (
        <>
          {/* Summary KPI Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Quality Score</div>
              <div
                className={`text-2xl font-mono font-bold tabular-nums mt-1 ${
                  qc.approvedForExport
                    ? 'text-emerald-400'
                    : qc.scoreBreakdown.overallScore >= 75
                    ? 'text-amber-300'
                    : 'text-rose-400'
                }`}
              >
                {qc.scoreBreakdown.overallScore}
                <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Inspection Round</div>
              <div className="text-xl font-mono font-semibold text-white tabular-nums mt-1">
                {qc.currentRound} <span className="text-xs font-normal text-slate-500">/ {qc.maxRounds}</span>
              </div>
            </div>

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Issues Detected</div>
              <div className="text-xl font-mono font-semibold text-white tabular-nums mt-1">
                {qc.totalDetectedCount}
              </div>
            </div>

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Verified Fixed</div>
              <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-1">
                {qc.fixedCount}
              </div>
            </div>

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Remaining Open</div>
              <div
                className={`text-xl font-mono font-semibold tabular-nums mt-1 ${
                  qc.remainingCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                }`}
              >
                {qc.remainingCount}
              </div>
            </div>

            <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Scenes Regenerated</div>
              <div className="text-xl font-mono font-semibold text-purple-300 tabular-nums mt-1">
                {qc.scenesRegeneratedCount}
              </div>
            </div>
          </div>

          {/* Critical Gate Explanation */}
          {qc.scoreBreakdown.blockingGateFailed && qc.scoreBreakdown.blockingReasons.length > 0 ? (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 space-y-1">
              <div className="font-semibold text-rose-100 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                Critical Failure Gate Active — Export Blocked
              </div>
              <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-rose-200/90">
                {qc.scoreBreakdown.blockingReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : qc.approvedForExport ? (
            <div className="rounded border border-emerald-500/35 bg-emerald-500/[0.08] px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                All critical &amp; high-severity checks passed, technical MP4 validation succeeded, and scene continuity is verified for export.
              </span>
            </div>
          ) : null}

          {/* Weighted 8-Category Breakdown */}
          {qc.scoreBreakdown.categories.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">Specialised Agent &amp; Technical Scores</span>
                {catFilter !== 'all' ? (
                  <button
                    type="button"
                    onClick={() => setCatFilter('all')}
                    className="text-[11px] text-amber-300 hover:text-amber-200 underline"
                  >
                    Clear Category Filter
                  </button>
                ) : null}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {qc.scoreBreakdown.categories.map((cat) => {
                  const Icon = CATEGORY_ICON[cat.category] || Bot;
                  const active = catFilter === cat.category;
                  return (
                    <button
                      key={cat.category}
                      type="button"
                      onClick={() => setCatFilter(active ? 'all' : cat.category)}
                      className={`rounded border p-2.5 text-left transition-colors ${
                        active
                          ? 'border-amber-400 bg-amber-500/10'
                          : 'border-white/[0.08] bg-[#0B0D12] hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-white">
                        <span className="flex items-center gap-1.5 truncate">
                          <Icon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">{cat.label}</span>
                        </span>
                        <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                          {cat.weight}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1.5 font-mono tabular-nums">
                        <span
                          className={`text-sm font-semibold ${
                            cat.criticalCount > 0 || cat.highCount > 0
                              ? 'text-rose-400'
                              : cat.score >= 85
                              ? 'text-emerald-400'
                              : 'text-amber-300'
                          }`}
                        >
                          {cat.score}/100
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {cat.issueCount === 0 ? 'Clean' : `${cat.issueCount} issue${cat.issueCount === 1 ? '' : 's'}`}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Technical Summary Strip */}
          {qc.technicalSummary ? (
            <div className="rounded border border-white/[0.07] bg-[#0B0D12] px-3 py-2 text-[11px] font-mono text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
              <span className={qc.technicalSummary.passed ? 'text-emerald-300' : 'text-rose-300'}>
                MP4: {qc.technicalSummary.passed ? 'Technical Pass' : 'Technical Fail'}
              </span>
              {qc.technicalSummary.width && qc.technicalSummary.height ? (
                <span>{qc.technicalSummary.width}×{qc.technicalSummary.height}</span>
              ) : null}
              {qc.technicalSummary.durationSec > 0 ? (
                <span>{qc.technicalSummary.durationSec.toFixed(2)}s</span>
              ) : null}
              <span>Black: {qc.technicalSummary.blackSegments}</span>
              <span>Freeze: {qc.technicalSummary.freezeSegments}</span>
              <span>Silence: {qc.technicalSummary.silenceSegments}</span>
              {typeof qc.technicalSummary.peakAudioDb === 'number' ? (
                <span>Peak: {qc.technicalSummary.peakAudioDb.toFixed(1)} dB</span>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      {/* Scene Approval Lock & Protected Scene Timeline */}
      {hasShots ? (
        <SceneApprovalTimeline
          project={project}
          onProjectUpdate={onProjectUpdate}
          onViewSceneReport={(sceneId) => handleViewSceneReport(sceneId)}
          onJumpToFrame={onJumpToFrame}
        />
      ) : null}

      {/* Expandable Inspection History */}
      {qc && qc.history.length > 0 ? (
        <div className="rounded-lg border border-white/[0.08] bg-[#0B0D12] overflow-hidden">
          <button
            type="button"
            onClick={() => setHistoryOpen((o) => !o)}
            className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-white hover:bg-white/[0.03]"
          >
            <span className="flex items-center gap-2">
              {historyOpen ? <ChevronDown className="w-4 h-4 text-amber-400" /> : <ChevronRight className="w-4 h-4 text-amber-400" />}
              Inspection History ({qc.history.length} round{qc.history.length === 1 ? '' : 's'})
            </span>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              Last score: {qc.history[qc.history.length - 1]?.overallScore ?? qc.scoreBreakdown.overallScore}/100
            </span>
          </button>

          {historyOpen ? (
            <div className="border-t border-white/[0.08] p-4 space-y-3">
              {qc.history.map((roundRec) => (
                <div
                  key={roundRec.round}
                  className="rounded border border-white/[0.08] bg-[#13161E] p-3 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono font-semibold text-white tabular-nums">
                      Round {roundRec.round} · Score {roundRec.overallScore}/100 · {roundRec.stageReached}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>Detected: {roundRec.issuesDetectedCount}</span>
                      <span className="text-emerald-300">Fixed: {roundRec.issuesFixedCount}</span>
                      <span>Remaining: {roundRec.issuesRemainingCount}</span>
                      {roundRec.scenesRegenerated.length > 0 ? (
                        <span className="text-purple-300">
                          Regenerated: {roundRec.scenesRegenerated.map((idx) => `S${String(idx + 1).padStart(2, '0')}`).join(', ')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-300">{roundRec.summary}</div>
                  {roundRec.agentSummaries?.length ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 pt-1">
                      {roundRec.agentSummaries.map((ag) => (
                        <div
                          key={`${roundRec.round}-${ag.category}`}
                          className="rounded border border-white/[0.06] bg-[#0B0D12] px-2.5 py-1.5 text-[11px] flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-slate-200">{ag.agent}: </span>
                            <span className="text-slate-400">{ag.summary}</span>
                          </div>
                          <span className="font-mono text-amber-300 tabular-nums shrink-0">{ag.score}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Detailed Structured Inspection Report */}
      {qc ? (
        <div ref={reportSectionRef} className="scroll-mt-20 rounded-lg border border-white/[0.08] bg-[#0B0D12] overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08]">
            <button
              type="button"
              onClick={() => setReportOpen((o) => !o)}
              className="flex items-center gap-2 text-xs font-semibold text-white"
            >
              {reportOpen ? <ChevronDown className="w-4 h-4 text-amber-400" /> : <ChevronRight className="w-4 h-4 text-amber-400" />}
              Structured Inspection Report ({filteredIssues.length} of {qc.issues.length} issue{qc.issues.length === 1 ? '' : 's'})
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'unresolved' | 'fixed')}
                className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 text-[11px] text-slate-200"
                aria-label="Filter issues by status"
              >
                <option value="all">All Statuses</option>
                <option value="unresolved">Unresolved Only</option>
                <option value="fixed">Verified Fixed</option>
              </select>
              <select
                value={sevFilter}
                onChange={(e) => setSevFilter(e.target.value as AutonomousQcSeverity | 'all')}
                className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 text-[11px] text-slate-200"
                aria-label="Filter issues by severity"
              >
                <option value="all">All Severities</option>
                <option value="Critical">Critical</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
              {sceneIds.length > 0 ? (
                <select
                  value={sceneFilter}
                  onChange={(e) => setSceneFilter(e.target.value)}
                  className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 text-[11px] text-slate-200 font-mono"
                  aria-label="Filter issues by scene"
                >
                  <option value="all">All Scenes</option>
                  {sceneIds.map((sid) => (
                    <option key={sid} value={sid}>
                      Scene {sid}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          {reportOpen ? (
            <div className="p-4 space-y-2.5 max-h-[420px] overflow-y-auto">
              {filteredIssues.length === 0 ? (
                <div className="text-xs text-emerald-300 py-3 text-center">
                  No matching issues found in this view.
                </div>
              ) : (
                filteredIssues.map((issue) => (
                  <div
                    key={issue.id}
                    className="rounded border border-white/[0.08] bg-[#13161E] p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] tabular-nums">
                        <span className="px-1.5 py-0.5 rounded border border-white/15 bg-[#0B0D12] text-white font-semibold">
                          Scene {issue.sceneId}
                        </span>
                        <span className="text-amber-300">{issue.timestamp}</span>
                        <span className="text-slate-300">
                          {AUTONOMOUS_QC_LABELS[issue.category] || issue.category}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded border ${SEVERITY_BADGE[issue.severity]}`}>
                          {issue.severity}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded border uppercase ${STATUS_BADGE[issue.status]}`}>
                          {issue.status}
                        </span>
                        <span className="text-slate-400">Subsystem: {issue.subsystem}</span>
                        <span className={issue.autoRepairable ? 'text-emerald-300' : 'text-slate-400'}>
                          Auto-Repair: {issue.autoRepairable ? 'Yes' : 'No'}
                        </span>
                      </div>

                      {issue.sceneIndex >= 0 ? (
                        <button
                          type="button"
                          disabled={isActive}
                          onClick={async () => {
                            setError(null);
                            try {
                              const updated = await api.regenerateSceneQc(project.id, issue.sceneIndex, {
                                instruction: `${issue.description} -> ${issue.recommendedCorrection}`,
                              });
                              onProjectUpdate(updated);
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          className="px-2 py-1 rounded border border-white/[0.12] hover:bg-white/[0.06] disabled:opacity-45 text-[10px] font-mono text-amber-300 flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Repair Scene {issue.sceneId}
                        </button>
                      ) : null}
                    </div>

                    <div className="space-y-1 text-slate-200 leading-relaxed">
                      <div>
                        <span className="text-slate-400 font-medium">Problem: </span>
                        {issue.description}
                      </div>
                      <div className="text-[11px]">
                        <span className="text-slate-400 font-medium">Expected: </span>
                        <span className="text-slate-300">{issue.expectedResult}</span>
                      </div>
                      <div className="text-[11px]">
                        <span className="text-amber-300 font-medium">Recommended Correction: </span>
                        <span className="text-slate-200">{issue.recommendedCorrection}</span>
                      </div>
                      {issue.verificationNote ? (
                        <div className="text-[11px] font-mono text-emerald-300/90">
                          Verification: {issue.verificationNote}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
