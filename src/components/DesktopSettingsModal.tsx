import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderOpen,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  api,
  type DependencyCheckReport,
  type DesktopArtifactInfo,
  type DesktopPackageStatus,
  type DesktopSettingsView,
  type DesktopStatusResponse,
} from '../lib/api';
import { downloadDesktopArtifact, type DesktopDownloadProgress } from '../lib/desktopDownload';
import type { DesktopStartupState } from '../../electron/processManager';

interface DesktopSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSettingsChanged: () => Promise<void> | void;
  initialTab?: 'keys' | 'dependencies' | 'services';
}

export function DesktopSettingsModal({
  open,
  onClose,
  onSettingsChanged,
  initialTab = 'keys',
}: DesktopSettingsModalProps) {
  const [tab, setTab] = useState<'keys' | 'dependencies' | 'services'>(initialTab);
  const [settings, setSettings] = useState<DesktopSettingsView | null>(null);
  const [deps, setDeps] = useState<DependencyCheckReport | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatusResponse | null>(null);
  const [desktopPkg, setDesktopPkg] = useState<DesktopPackageStatus | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DesktopDownloadProgress | null>(null);
  const [downloadKind, setDownloadKind] = useState<DesktopArtifactInfo['kind'] | null>(null);
  const [electronState, setElectronState] = useState<DesktopStartupState | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const [geminiInput, setGeminiInput] = useState('');
  const [elevenlabsInput, setElevenlabsInput] = useState('');
  const [blenderPath, setBlenderPath] = useState('');
  const [pythonPath, setPythonPath] = useState('');
  const [ffmpegPath, setFfmpegPath] = useState('');

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingGemini, setTestingGemini] = useState(false);
  const [recheckingDeps, setRecheckingDeps] = useState(false);
  const [restartingServices, setRestartingServices] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const isElectron = typeof window !== 'undefined' && Boolean(window.desktopStudio?.isDesktop);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, pkgRes, stVer, startup] = await Promise.all([
        api.getDesktopStatus(),
        api.getDesktopPackage().catch(() => null),
        window.desktopStudio?.getAppVersion().catch(() => null) ?? Promise.resolve(null),
        window.desktopStudio?.getStartupState().catch(() => null) ?? Promise.resolve(null),
      ]);
      setDesktopStatus(statusRes);
      setDesktopPkg(pkgRes);
      setSettings(statusRes.settings);
      setDeps(statusRes.dependencies);
      setBlenderPath(statusRes.settings.blenderPath || '');
      setPythonPath(statusRes.settings.pythonPath || '');
      setFfmpegPath(statusRes.settings.ffmpegPath || '');
      setAppVersion(stVer);
      setElectronState(startup);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setFeedback(null);
    void loadAll();

    const unsub = window.desktopStudio?.onStartupState?.((st) => {
      setElectronState(st);
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unsub?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, initialTab, loadAll, onClose]);

  if (!open) return null;

  const handleSaveKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.updateDesktopSettings({
        ...(geminiInput.trim() ? { geminiApiKey: geminiInput.trim() } : {}),
        ...(elevenlabsInput.trim() ? { elevenlabsApiKey: elevenlabsInput.trim() } : {}),
      });
      setSettings(res.settings);
      setGeminiInput('');
      setElevenlabsInput('');
      await onSettingsChanged();
      setFeedback({
        kind: 'ok',
        text: 'API key configuration saved securely on the local Studio backend.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async (which: 'gemini' | 'elevenlabs') => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.updateDesktopSettings(
        which === 'gemini' ? { clearGeminiApiKey: true } : { clearElevenlabsApiKey: true }
      );
      setSettings(res.settings);
      await onSettingsChanged();
      setFeedback({
        kind: 'ok',
        text: `${which === 'gemini' ? 'Gemini' : 'ElevenLabs'} key removed from saved desktop settings.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestGemini = async () => {
    setTestingGemini(true);
    setFeedback(null);
    try {
      if (geminiInput.trim()) {
        const saved = await api.updateDesktopSettings({ geminiApiKey: geminiInput.trim() });
        setSettings(saved.settings);
        setGeminiInput('');
        await onSettingsChanged();
      }
      const res = await api.testGeminiKey();
      setFeedback({
        kind: 'ok',
        text: res.message || 'Gemini API connection verified.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingGemini(false);
    }
  };

  const handleSavePaths = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.updateDesktopSettings({
        blenderPath: blenderPath.trim(),
        pythonPath: pythonPath.trim(),
        ffmpegPath: ffmpegPath.trim(),
      });
      setSettings(res.settings);
      const report = await api.getDesktopDependencies();
      setDeps(report);
      await onSettingsChanged();
      setFeedback({
        kind: 'ok',
        text: 'Executable overrides saved and dependencies re-checked.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRecheckDeps = async () => {
    setRecheckingDeps(true);
    setFeedback(null);
    try {
      const [report, statusRes] = await Promise.all([
        api.getDesktopDependencies(),
        api.getDesktopStatus(),
      ]);
      setDeps(report);
      setDesktopStatus(statusRes);
      await onSettingsChanged();
      setFeedback({
        kind: report.allRequiredReady ? 'ok' : 'err',
        text: report.allRequiredReady
          ? 'All required desktop rendering dependencies are ready.'
          : 'Required FFmpeg dependency was not detected. Configure the FFmpeg path below.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRecheckingDeps(false);
    }
  };

  const handleBrowse = async (kind: 'blender' | 'python' | 'ffmpeg') => {
    const picked = await window.desktopStudio?.browseExecutable(kind);
    if (!picked) return;
    if (kind === 'blender') setBlenderPath(picked);
    if (kind === 'python') setPythonPath(picked);
    if (kind === 'ffmpeg') setFfmpegPath(picked);
  };

  const handleRestartServices = async () => {
    if (!window.desktopStudio) return;
    setRestartingServices(true);
    setFeedback(null);
    try {
      const next = await window.desktopStudio.restartServices();
      setElectronState(next);
      await loadAll();
      await onSettingsChanged();
      setFeedback({
        kind: 'ok',
        text: next.statusLabel || 'Background Studio backend and Local Blender Bridge restarted.',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRestartingServices(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-settings-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[88vh] rounded-lg border border-white/[0.12] bg-[#0F1219] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] bg-[#13161E] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 id="studio-settings-title" className="font-display text-base font-semibold text-white">
              Studio Desktop Settings &amp; Dependencies
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {isElectron
                ? `Self-contained Desktop Edition${appVersion ? ` v${appVersion}` : ''} · Auto-managed backend & Blender bridge`
                : 'Local Studio Server · Encrypted key storage & dependency diagnostics'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded border border-white/[0.08] text-slate-400 hover:text-white hover:border-white/20 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 border-b border-white/[0.08] bg-[#0B0D12] flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('keys')}
            className={`px-3.5 py-2.5 text-xs font-medium border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'keys' ? 'border-amber-400 text-amber-300' : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            API Keys
          </button>
          <button
            type="button"
            onClick={() => setTab('dependencies')}
            className={`px-3.5 py-2.5 text-xs font-medium border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'dependencies'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            Dependencies &amp; Paths
            {deps && !deps.allRequiredReady ? (
              <span className="w-2 h-2 rounded-full bg-rose-400" aria-label="Missing required dependency" />
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setTab('services')}
            className={`px-3.5 py-2.5 text-xs font-medium border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              tab === 'services'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Desktop Services
          </button>
        </div>

        {/* Feedback Banner */}
        {feedback ? (
          <div
            className={`mx-5 mt-4 rounded border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
              feedback.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {feedback.kind === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        ) : null}

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {loading && !settings ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              Loading studio configuration...
            </div>
          ) : tab === 'keys' ? (
            <form onSubmit={handleSaveKeys} className="space-y-5">
              <div className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-2 text-xs">
                <div className="flex items-center gap-2 text-slate-200 font-medium">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Local Encrypted Credential Storage
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  API keys are stored only in the Studio backend&apos;s protected user data directory
                  {isElectron ? ' (encrypted via Windows DPAPI + AES-256-GCM)' : ''}. Raw keys are never sent back to the UI or saved in browser storage.
                </p>
              </div>

              {/* Gemini API Key */}
              <div className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label htmlFor="settings-gemini-key" className="text-xs font-semibold text-white block">
                      Gemini API Key
                    </label>
                    <span className="text-[11px] text-slate-400">
                      Used for Story Ideas, Script Writing, Gemini TTS narration, and AI 3D Shot Planning.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono">
                    {settings?.hasGeminiKey ? (
                      <span className="text-emerald-400">
                        Configured ({settings.geminiKeyMask}) · {settings.geminiKeySource}
                      </span>
                    ) : (
                      <span className="text-amber-300">Not configured</span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="settings-gemini-key"
                    type="password"
                    autoComplete="off"
                    value={geminiInput}
                    onChange={(e) => setGeminiInput(e.target.value)}
                    placeholder={
                      settings?.hasGeminiKey
                        ? `Saved key (${settings.geminiKeyMask}) — enter new key to replace`
                        : 'Paste Gemini API key (AIza...)'
                    }
                    className="flex-1 min-w-[220px] rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={testingGemini || (!geminiInput.trim() && !settings?.hasGeminiKey)}
                    onClick={() => void handleTestGemini()}
                    className="px-3 py-2 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-amber-400/50 disabled:opacity-45 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {testingGemini ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <Activity className="w-3.5 h-3.5 text-amber-400" />}
                    Test Key
                  </button>
                  {settings?.geminiKeySource === 'settings' ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleClearKey('gemini')}
                      className="px-2.5 py-2 rounded border border-rose-500/30 text-rose-300 hover:bg-rose-500/10 text-xs flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              {/* ElevenLabs API Key */}
              <div className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label htmlFor="settings-elevenlabs-key" className="text-xs font-semibold text-white block">
                      ElevenLabs API Key <span className="text-slate-500 font-normal">(Optional)</span>
                    </label>
                    <span className="text-[11px] text-slate-400">
                      Enables ElevenLabs expressive narrator voices (Gemini TTS and custom audio uploads also work without it).
                    </span>
                  </div>
                  <div className="text-[11px] font-mono">
                    {settings?.hasElevenlabsKey ? (
                      <span className="text-emerald-400">
                        Configured ({settings.elevenlabsKeyMask}) · {settings.elevenlabsKeySource}
                      </span>
                    ) : (
                      <span className="text-slate-500">Not configured</span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="settings-elevenlabs-key"
                    type="password"
                    autoComplete="off"
                    value={elevenlabsInput}
                    onChange={(e) => setElevenlabsInput(e.target.value)}
                    placeholder={
                      settings?.hasElevenlabsKey
                        ? `Saved key (${settings.elevenlabsKeyMask}) — enter new key to replace`
                        : 'Paste ElevenLabs API key (optional)'
                    }
                    className="flex-1 min-w-[220px] rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                  />
                  {settings?.elevenlabsKeySource === 'settings' ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleClearKey('elevenlabs')}
                      className="px-2.5 py-2 rounded border border-rose-500/30 text-rose-300 hover:bg-rose-500/10 text-xs flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={saving || (!geminiInput.trim() && !elevenlabsInput.trim())}
                  className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-500 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Save API Keys
                </button>
              </div>
            </form>
          ) : tab === 'dependencies' ? (
            <div className="space-y-5">
              {/* Detected Status List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                      Detected Local Tools
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {deps ? `Host: ${deps.platform} · Last checked ${new Date(deps.checkedAt).toLocaleTimeString()}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={recheckingDeps}
                    onClick={() => void handleRecheckDeps()}
                    className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#13161E] hover:border-amber-400/50 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${recheckingDeps ? 'animate-spin' : ''}`} />
                    Re-check Dependencies
                  </button>
                </div>

                <div className="space-y-2">
                  {(deps?.items || []).map((item) => (
                    <div
                      key={item.id}
                      className="rounded border border-white/[0.08] bg-[#13161E] p-3 flex flex-col gap-1.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-medium text-white">
                          {item.found ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          ) : (
                            <AlertTriangle
                              className={`w-4 h-4 shrink-0 ${item.required ? 'text-rose-400' : 'text-amber-400'}`}
                            />
                          )}
                          <span>{item.label}</span>
                          {item.required ? (
                            <span className="text-[10px] font-mono uppercase text-slate-400">Required</span>
                          ) : null}
                        </div>
                        <span
                          className={`text-[11px] font-mono ${
                            item.found ? 'text-emerald-400' : item.required ? 'text-rose-300' : 'text-amber-300'
                          }`}
                        >
                          {item.found ? item.version || 'Detected' : 'Missing'}
                        </span>
                      </div>
                      {item.path ? (
                        <div className="text-[11px] font-mono text-slate-300 truncate">{item.path}</div>
                      ) : null}
                      <div className="text-[11px] text-slate-400">
                        {item.found ? item.details : item.helpHint}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Executable Path Overrides */}
              <form onSubmit={handleSavePaths} className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-3.5">
                <div>
                  <h3 className="text-xs font-semibold text-white">Custom Executable Overrides</h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Leave blank for automatic detection (Steam Blender, Program Files, Python py launcher, system PATH).
                  </p>
                </div>

                {[
                  {
                    id: 'path-blender',
                    kind: 'blender' as const,
                    label: 'Blender Executable',
                    placeholder: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe',
                    val: blenderPath,
                    setVal: setBlenderPath,
                  },
                  {
                    id: 'path-python',
                    kind: 'python' as const,
                    label: 'Python 3 Executable',
                    placeholder: 'Auto-detect (py -3 / python3)',
                    val: pythonPath,
                    setVal: setPythonPath,
                  },
                  {
                    id: 'path-ffmpeg',
                    kind: 'ffmpeg' as const,
                    label: 'FFmpeg Executable',
                    placeholder: 'Auto-detect (bundled bin/ffmpeg.exe or PATH)',
                    val: ffmpegPath,
                    setVal: setFfmpegPath,
                  },
                ].map((field) => (
                  <div key={field.id} className="space-y-1">
                    <label htmlFor={field.id} className="block text-[11px] font-medium text-slate-300">
                      {field.label}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={field.id}
                        type="text"
                        value={field.val}
                        onChange={(e) => field.setVal(e.target.value)}
                        placeholder={field.placeholder}
                        className="flex-1 rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                      />
                      {isElectron ? (
                        <button
                          type="button"
                          onClick={() => void handleBrowse(field.kind)}
                          className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-amber-400/50 text-xs text-slate-200 whitespace-nowrap"
                        >
                          Browse...
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    Save Paths &amp; Re-check
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded border border-white/[0.08] bg-[#13161E] p-3.5 space-y-1">
                  <div className="text-[11px] text-slate-400">Studio Backend Server</div>
                  <div className="font-mono text-white font-medium">
                    127.0.0.1:{desktopStatus?.port ?? electronState?.backend.port ?? '3000'}
                  </div>
                  <div className="text-[11px] text-emerald-400">
                    {desktopStatus?.desktopMode ? 'Desktop Auto-Managed Process' : 'Local / Web Runtime'}
                  </div>
                </div>

                <div className="rounded border border-white/[0.08] bg-[#13161E] p-3.5 space-y-1">
                  <div className="text-[11px] text-slate-400">Local Blender Bridge</div>
                  <div className="font-mono text-white font-medium">
                    {desktopStatus?.bridge?.probe?.reachable
                      ? desktopStatus.bridge.serverPaired
                        ? 'Auto-Paired & Connected'
                        : 'Reachable (Pairing pending)'
                      : 'Inactive (Cloud WebGL Ready)'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono truncate">
                    {desktopStatus?.bridge?.probe?.health?.hardware?.blenderVersion ||
                      desktopStatus?.bridge?.settings?.bridgeUrl ||
                      '127.0.0.1:17420'}
                  </div>
                </div>
              </div>

              <div className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-white">Studio Workspace Data Directory</div>
                    <div className="font-mono text-[11px] text-slate-400 mt-0.5 break-all">
                      {settings?.dataDir || 'data/'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isElectron ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void window.desktopStudio?.openDataFolder()}
                          className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-white/25 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
                          Open Data Folder
                        </button>
                        <button
                          type="button"
                          disabled={restartingServices}
                          onClick={() => void handleRestartServices()}
                          className="px-3 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs text-amber-200 flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <RotateCcw className={`w-3.5 h-3.5 ${restartingServices ? 'animate-spin' : ''}`} />
                          {restartingServices ? 'Restarting...' : 'Restart Services'}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>

              {!isElectron ? (
                <div className="rounded border border-white/[0.08] bg-[#13161E] p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-white">Windows Desktop Edition</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Standalone desktop app auto-launches the backend server and Local Blender Bridge without PowerShell scripts or pairing codes.
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {desktopPkg?.zip ? (
                      <button
                        type="button"
                        disabled={Boolean(downloadProgress)}
                        onClick={async () => {
                          if (!desktopPkg.zip || downloadProgress) return;
                          setFeedback(null);
                          setDownloadKind('zip');
                          setDownloadProgress({ loadedBytes: 0, totalBytes: desktopPkg.zip.sizeBytes, percent: 0 });
                          try {
                            await downloadDesktopArtifact(desktopPkg.zip, (p) => setDownloadProgress(p));
                            setFeedback({ kind: 'ok', text: `Downloaded ${desktopPkg.zip.filename} cleanly.` });
                          } catch (err) {
                            setFeedback({
                              kind: 'err',
                              text: err instanceof Error ? err.message : 'Failed to download desktop bundle.',
                            });
                          } finally {
                            setDownloadProgress(null);
                            setDownloadKind(null);
                          }
                        }}
                        className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-75 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                      >
                        {downloadProgress && downloadKind === 'zip' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        {downloadProgress && downloadKind === 'zip'
                          ? `Downloading ${downloadProgress.percent}% (${Math.round(downloadProgress.loadedBytes / (1024 * 1024))}/${Math.max(1, Math.round(downloadProgress.totalBytes / (1024 * 1024)))} MB)`
                          : `Download Windows Desktop App (.zip · ${(desktopPkg.zip.sizeBytes / (1024 * 1024)).toFixed(0)} MB)`}
                      </button>
                    ) : null}
                    {desktopPkg?.portable ? (
                      <button
                        type="button"
                        disabled={Boolean(downloadProgress)}
                        onClick={async () => {
                          if (!desktopPkg.portable || downloadProgress) return;
                          setFeedback(null);
                          setDownloadKind('portable');
                          setDownloadProgress({ loadedBytes: 0, totalBytes: desktopPkg.portable.sizeBytes, percent: 0 });
                          try {
                            await downloadDesktopArtifact(desktopPkg.portable, (p) => setDownloadProgress(p));
                          } catch (err) {
                            setFeedback({
                              kind: 'err',
                              text: err instanceof Error ? err.message : 'Failed to download portable build.',
                            });
                          } finally {
                            setDownloadProgress(null);
                            setDownloadKind(null);
                          }
                        }}
                        className="px-3 py-1.5 rounded border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-75 text-amber-200 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {downloadProgress && downloadKind === 'portable'
                          ? `Downloading ${downloadProgress.percent}%...`
                          : 'Download Portable .exe'}
                      </button>
                    ) : null}
                    {desktopPkg?.installer ? (
                      <button
                        type="button"
                        disabled={Boolean(downloadProgress)}
                        onClick={async () => {
                          if (!desktopPkg.installer || downloadProgress) return;
                          setFeedback(null);
                          setDownloadKind('installer');
                          setDownloadProgress({ loadedBytes: 0, totalBytes: desktopPkg.installer.sizeBytes, percent: 0 });
                          try {
                            await downloadDesktopArtifact(desktopPkg.installer, (p) => setDownloadProgress(p));
                          } catch (err) {
                            setFeedback({
                              kind: 'err',
                              text: err instanceof Error ? err.message : 'Failed to download installer.',
                            });
                          } finally {
                            setDownloadProgress(null);
                            setDownloadKind(null);
                          }
                        }}
                        className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-amber-400/50 disabled:opacity-75 text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-amber-400" />
                        {downloadProgress && downloadKind === 'installer'
                          ? `Downloading ${downloadProgress.percent}%...`
                          : 'Download Installer (.exe)'}
                      </button>
                    ) : null}
                    {desktopPkg?.buildScriptAvailable ? (
                      <a
                        href="/api/desktop/build-ps1"
                        download="build_windows_desktop.ps1"
                        className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-white/25 text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-slate-400" />
                        build_windows_desktop.ps1
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {electronState?.logs?.length ? (
                <div className="rounded border border-white/[0.08] bg-[#0B0D12] p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <Terminal className="w-3.5 h-3.5 text-amber-400" />
                    Desktop Service Log (Sanitized)
                  </div>
                  <pre className="max-h-44 overflow-y-auto text-[11px] font-mono text-slate-400 leading-relaxed whitespace-pre-wrap">
                    {electronState.logs.slice(-30).join('\n')}
                  </pre>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
