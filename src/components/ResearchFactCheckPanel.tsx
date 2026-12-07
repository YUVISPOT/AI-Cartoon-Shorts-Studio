import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { FactCheckVerdict, Project, VisualReferenceNote } from '../shared/types';

interface ResearchFactCheckPanelProps {
  project: Project;
  scriptOverride?: string;
  compact?: boolean;
  busy?: boolean;
  onRunFactCheck?: (force?: boolean) => Promise<boolean | void> | void;
}

const VERDICT_STYLE: Record<
  FactCheckVerdict,
  { label: string; badgeClass: string; Icon: typeof CheckCircle2 }
> = {
  supported: {
    label: 'Supported',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Icon: CheckCircle2,
  },
  unsupported: {
    label: 'Unsupported',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    Icon: AlertTriangle,
  },
  unclear: {
    label: 'Unclear',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: HelpCircle,
  },
};

function renderNoteGroup(title: string, items: VisualReferenceNote[]) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#0B0D12] p-3 space-y-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</div>
      {items.length === 0 ? (
        <div className="text-xs text-slate-500">No notes yet.</div>
      ) : (
        <ul className="space-y-2 text-xs">
          {items.map((item, idx) => (
            <li key={`${item.category}_${idx}`} className="space-y-0.5">
              <div className="font-medium text-white">{item.label}</div>
              <div className="text-slate-300 leading-relaxed">{item.note}</div>
              {item.sourceUrl ? (
                <a
                  href={item.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200 underline"
                >
                  <span className="truncate max-w-[220px]">{item.sourceTitle || item.sourceUrl}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ResearchFactCheckPanel({
  project,
  scriptOverride,
  compact = false,
  busy = false,
  onRunFactCheck,
}: ResearchFactCheckPanelProps) {
  const [localBusy, setLocalBusy] = useState(false);
  const [verdictFilter, setVerdictFilter] = useState<FactCheckVerdict | 'all'>('all');
  const [expanded, setExpanded] = useState(!compact);

  const research = project.research;
  const factChecks = research?.factChecks || [];
  const pack = research?.visualReferencePack;
  const isBusy = busy || localBusy;

  const budgetUsed = project.geminiBudgets?.researchCalls ?? research?.budgetUsed ?? 0;
  const budgetLimit = project.geminiBudgets?.researchLimit ?? research?.budgetLimit ?? 12;

  const supportedCount = factChecks.filter((f) => f.verdict === 'supported').length;
  const unsupportedCount = factChecks.filter((f) => f.verdict === 'unsupported').length;
  const unclearCount = factChecks.filter((f) => f.verdict === 'unclear').length;

  const filteredClaims =
    verdictFilter === 'all' ? factChecks : factChecks.filter((f) => f.verdict === verdictFilter);

  const scriptLen = (scriptOverride ?? project.script ?? '').trim().length;

  const triggerRun = async (force = false) => {
    if (!onRunFactCheck || isBusy) return;
    setLocalBusy(true);
    try {
      await onRunFactCheck(force);
      setExpanded(true);
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <section
      data-testid="research-fact-check-panel"
      aria-label="Script Fact Check and Visual Reference Pack"
      className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-semibold text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-sky-400" />
              Script Fact Check &amp; Visual Reference Pack
            </h3>
            {research ? (
              research.isGrounded ? (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300">
                  Google Search Grounded
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-medium text-amber-300">
                  Procedural Fallback (Ungrounded)
                </span>
              )
            ) : null}
            {research?.cached ? (
              <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] font-mono text-sky-300">
                Cached
              </span>
            ) : null}
            {research?.budgetExceeded ? (
              <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-[10px] font-medium text-rose-300">
                Research Budget Reached
              </span>
            ) : null}
          </div>
          <p className="text-xs text-slate-400">
            Verifies dates, names, numbers, and claims before shot planning and feeds era costumes, vehicles, and landmarks into the director prompt.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-mono text-slate-400">
            Calls: {budgetUsed}/{budgetLimit}
          </span>
          {compact && research ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="px-2.5 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs text-slate-300"
            >
              {expanded ? 'Hide Details' : `Review (${factChecks.length} checks)`}
            </button>
          ) : null}
          {onRunFactCheck ? (
            <button
              type="button"
              disabled={isBusy || scriptLen === 0}
              onClick={() => void triggerRun(Boolean(research))}
              className="px-3 py-1.5 rounded bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : research ? (
                <RefreshCw className="w-3.5 h-3.5" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              {isBusy
                ? 'Checking Sources...'
                : research
                  ? 'Refresh Fact-Check'
                  : 'Run Fact-Check & Visual Pack'}
            </button>
          ) : null}
        </div>
      </div>

      {!research ? (
        <div className="rounded-lg border border-dashed border-white/[0.12] bg-[#0B0D12] p-4 text-xs text-slate-400">
          No fact check or visual reference pack generated yet for this script. Click{' '}
          <strong className="text-sky-300">Run Fact-Check &amp; Visual Pack</strong> before building your shot plan.
        </div>
      ) : !expanded ? (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 bg-[#0B0D12] border border-white/[0.06] rounded-lg px-3 py-2">
          <span className="text-emerald-300 font-medium">{supportedCount} supported</span>
          <span className="text-rose-300 font-medium">{unsupportedCount} unsupported</span>
          <span className="text-amber-300 font-medium">{unclearCount} unclear</span>
          {pack ? (
            <span className="text-slate-400">
              · Visual Pack: <strong className="text-white">{pack.era}</strong> ({pack.location})
            </span>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Fact Checks */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-white">
                Extracted Script Claims ({factChecks.length})
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                {(['all', 'supported', 'unsupported', 'unclear'] as const).map((tab) => {
                  const count =
                    tab === 'all'
                      ? factChecks.length
                      : tab === 'supported'
                        ? supportedCount
                        : tab === 'unsupported'
                          ? unsupportedCount
                          : unclearCount;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setVerdictFilter(tab)}
                      className={`px-2 py-0.5 rounded border capitalize ${
                        verdictFilter === tab
                          ? 'border-sky-400 bg-sky-500/20 text-sky-200 font-medium'
                          : 'border-white/[0.1] bg-[#0B0D12] text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab} ({count})
                    </button>
                  );
                })}
              </div>
            </div>

            {filteredClaims.length === 0 ? (
              <div className="rounded border border-white/[0.06] bg-[#0B0D12] p-3 text-xs text-slate-400">
                No claims match this filter.
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {filteredClaims.map((fc) => {
                  const style = VERDICT_STYLE[fc.verdict];
                  const Icon = style.Icon;
                  return (
                    <div
                      key={fc.id}
                      data-testid="fact-check-row"
                      className="rounded border border-white/[0.07] bg-[#0B0D12] p-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.1] text-[10px] font-mono uppercase text-slate-300">
                            {fc.kind}
                          </span>
                          <span className="font-semibold text-white">{fc.subject}</span>
                        </div>
                        <p className="text-slate-300">{fc.claim}</p>
                        <p className="text-[11px] text-slate-400">{fc.explanation}</p>
                      </div>
                      <div className="flex sm:flex-col items-start sm:items-end gap-1.5 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold ${style.badgeClass}`}
                        >
                          <Icon className="w-3 h-3" />
                          {style.label}
                        </span>
                        {fc.sourceUrl ? (
                          <a
                            href={fc.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200 underline"
                          >
                            <span className="truncate max-w-[180px]">{fc.sourceTitle || fc.sourceUrl}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="text-[10px] text-slate-500">No external source</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Visual Reference Pack */}
          {pack ? (
            <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-white">
                  Visual Reference Pack (Injected into Shot Planning)
                </div>
                <div className="text-[11px] text-slate-400">
                  Era: <span className="text-amber-300 font-medium">{pack.era}</span> · Location:{' '}
                  <span className="text-slate-200">{pack.location}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderNoteGroup('Clothing & Costumes', pack.clothingNotes)}
                {renderNoteGroup('Vehicles', pack.vehicleNotes)}
                {renderNoteGroup('Landmarks & Architecture', pack.landmarkNotes)}
                {renderNoteGroup('Story Props & Objects', pack.propNotes)}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
