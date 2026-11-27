import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Film,
  History,
  Loader2,
  RotateCcw,
  Save,
  ShieldAlert,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project, ProjectVersionMeta, RenderHistoryEntry } from '../shared/types';

interface VersionHistoryDrawerProps {
  open: boolean;
  project: Project;
  onClose: () => void;
  onProjectRestored: (updated: Project) => void;
}

export function VersionHistoryDrawer({
  open,
  project,
  onClose,
  onProjectRestored,
}: VersionHistoryDrawerProps) {
  const [tab, setTab] = useState<'versions' | 'renders'>('versions');
  const [versions, setVersions] = useState<ProjectVersionMeta[]>([]);
  const [renders, setRenders] = useState<RenderHistoryEntry[]>(project.renderHistory || []);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([api.listVersions(project.id), api.getRenderHistory(project.id)])
      .then(([vRes, rRes]) => {
        if (!active) return;
        setVersions(vRes.versions);
        setRenders(rRes.renderHistory);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, project.id, project.renderHistory]);

  if (!open) return null;

  const handleSaveSnapshot = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.saveVersion(project.id, {
        label: label.trim() || `Manual Snapshot (${versions.length + 1})`,
        note: note.trim() || undefined,
        source: 'manual',
      });
      setVersions(res.versions);
      setLabel('');
      setNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (versionId: string) => {
    setRestoringId(versionId);
    setError(null);
    try {
      const res = await api.restoreVersion(project.id, versionId);
      setVersions(res.versions);
      onProjectRestored(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex justify-end">
      <div className="w-full max-w-lg bg-[#13161E] border-l border-white/[0.1] h-full flex flex-col shadow-2xl">
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-amber-400" />
              Versions &amp; Render History
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5 truncate">{project.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded border border-white/[0.1] text-slate-400 hover:text-white"
            aria-label="Close version history"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Switch Tabs */}
        <div className="px-5 pt-3 flex items-center gap-2 border-b border-white/[0.08] pb-3">
          <button
            type="button"
            onClick={() => setTab('versions')}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              tab === 'versions' ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-[#0B0D12] text-slate-300 border border-white/[0.08]'
            }`}
          >
            Snapshots ({versions.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('renders')}
            className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              tab === 'renders' ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-[#0B0D12] text-slate-300 border border-white/[0.08]'
            }`}
          >
            Render History ({renders.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error ? (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
          ) : null}

          {tab === 'versions' ? (
            <>
              <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-white">Save New Snapshot</div>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Snapshot name (e.g. Before Camera Tightening)"
                  className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                />
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional director note..."
                  className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleSaveSnapshot}
                  disabled={saving}
                  className="w-full py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {saving ? 'Saving Snapshot...' : 'Save Project Snapshot'}
                </button>
              </div>

              {loading ? (
                <div className="text-xs text-slate-400 py-8 text-center">Loading saved versions...</div>
              ) : versions.length === 0 ? (
                <div className="text-xs text-slate-500 py-8 text-center border border-dashed border-white/[0.08] rounded">
                  No saved snapshots yet. Create a snapshot above before testing major camera or timing edits.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {versions.map((v) => (
                    <div
                      key={v.versionId}
                      className="rounded border border-white/[0.08] bg-[#0B0D12] p-3 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-white truncate">{v.label}</span>
                          {v.source === 'auto_restore' ? (
                            <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-slate-300">
                              AUTO-BACKUP
                            </span>
                          ) : null}
                        </div>
                        {v.note ? <p className="text-[11px] text-slate-400">{v.note}</p> : null}
                        <div className="text-[10px] font-mono text-slate-500 flex items-center gap-2">
                          <Clock className="w-3 h-3" />
                          {new Date(v.createdAt).toLocaleString()} · {v.shotCount} shots · Stage {v.stage}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRestore(v.versionId)}
                        disabled={restoringId === v.versionId}
                        className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
                      >
                        {restoringId === v.versionId ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3 h-3" />
                        )}
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : renders.length === 0 ? (
            <div className="text-xs text-slate-500 py-10 text-center border border-dashed border-white/[0.08] rounded">
              No completed MP4 renders logged yet. Completed WebGL &amp; Blender renders appear here automatically.
            </div>
          ) : (
            <div className="space-y-3">
              {renders.map((entry) => (
                <div
                  key={entry.renderId}
                  className="rounded border border-white/[0.08] bg-[#0B0D12] p-3 flex items-center gap-3"
                >
                  {entry.thumbnailUrl ? (
                    <img
                      src={entry.thumbnailUrl}
                      alt={entry.engineLabel}
                      className="w-11 h-16 object-cover rounded border border-white/[0.1] shrink-0 bg-black"
                    />
                  ) : (
                    <div className="w-11 h-16 rounded border border-white/[0.1] bg-black flex items-center justify-center shrink-0">
                      <Film className="w-4 h-4 text-slate-600" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">{entry.engineLabel}</span>
                      {entry.qcPassed === true ? (
                        <span className="text-[10px] font-mono text-emerald-400 flex items-center gap-1 shrink-0">
                          <CheckCircle2 className="w-3 h-3" /> QC OK
                        </span>
                      ) : entry.qcPassed === false ? (
                        <span className="text-[10px] font-mono text-rose-400 flex items-center gap-1 shrink-0">
                          <ShieldAlert className="w-3 h-3" /> QC ERR
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {entry.resolution} · {entry.totalFrames}f
                      {entry.durationSec ? ` (${entry.durationSec}s)` : ''}
                      {entry.videoSizeBytes ? ` · ${(entry.videoSizeBytes / (1024 * 1024)).toFixed(2)} MB` : ''}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500">
                      {new Date(entry.renderedAt).toLocaleString()}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
