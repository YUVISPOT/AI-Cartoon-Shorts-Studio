import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Laptop,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Unlink,
} from 'lucide-react';
import { api, type DesktopArtifactInfo, type DesktopPackageStatus, type LocalBridgeServerStateResponse } from '../lib/api';
import { downloadDesktopArtifact, type DesktopDownloadProgress } from '../lib/desktopDownload';
import {
  cancelBrowserLocalBridgeJob,
  DEFAULT_LOCAL_BRIDGE_URL,
  getStoredLocalBridgeToken,
  isHostedHttpsContext,
  pairLocalBridgeFromBrowser,
  probeLocalBridgeFromBrowser,
  runBrowserMediatedLocalBlenderRender,
  setStoredLocalBridgeToken,
  testLocalBridgeFromBrowser,
  type BrowserBridgeProbeResult,
} from '../lib/localBridgeClient';
import {
  downloadLocalBridgeAsset,
  type LocalBridgeAssetId,
} from '../lib/localBridgeAssets';
import { BLENDER_QUALITY_PRESETS, resolvePresetSettings } from '../shared/blenderPresets';
import type {
  BlenderEngine,
  BlenderQualityPreset,
  BlenderResolution,
  LocalBlenderSettings,
  LocalBridgeConnectionStatus,
  LocalBridgeHardwareInfo,
  LocalBridgeJobState,
  Project,
} from '../shared/types';

interface BlenderBridgeSettingsProps {
  project: Project;
  allowInstrumental: boolean;
  onProjectUpdate: (updated: Project) => void;
  onCancelRender: () => Promise<boolean | void>;
}

interface ConnectionDiagnosticState {
  testedAt: string;
  bridgeUrl: string;
  server: {
    reachable: boolean;
    latencyMs: number | null;
    paired: boolean;
    tokenValid: boolean;
    error?: string;
  };
  browser: {
    reachable: boolean;
    browserBlocked: boolean;
    latencyMs: number | null;
    paired: boolean;
    tokenValid: boolean;
    error?: string;
  };
  hardware: LocalBridgeHardwareInfo | null;
}

const DEFAULT_SETTINGS: LocalBlenderSettings = {
  autoRenderEnabled: false,
  bridgeUrl: DEFAULT_LOCAL_BRIDGE_URL,
  engine: 'EEVEE',
  qualityPreset: 'draft',
  samples: 16,
  device: 'auto',
  resolution: '540x960',
};

function formatEta(etaSeconds: number | null | undefined): string | null {
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds) || etaSeconds <= 0) {
    return null;
  }
  const mins = Math.floor(etaSeconds / 60);
  const secs = Math.round(etaSeconds % 60);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function deriveStatusLabel(status: LocalBridgeConnectionStatus): { label: string; toneClass: string } {
  switch (status) {
    case 'blender_detected':
      return { label: 'Blender detected', toneClass: 'text-emerald-400' };
    case 'connected':
      return { label: 'Connected', toneClass: 'text-emerald-400' };
    case 'rendering':
      return { label: 'Rendering', toneClass: 'text-amber-400' };
    case 'uploading_frames':
      return { label: 'Uploading frames', toneClass: 'text-amber-400' };
    case 'completed':
      return { label: 'Completed', toneClass: 'text-emerald-400' };
    case 'failed':
      return { label: 'Failed', toneClass: 'text-rose-400' };
    case 'waiting_for_pairing':
      return { label: 'Waiting for pairing', toneClass: 'text-amber-300' };
    case 'browser_blocked':
      return { label: 'Blocked by browser HTTPS policy', toneClass: 'text-amber-300' };
    case 'not_installed':
      return { label: 'Bridge not installed', toneClass: 'text-slate-400' };
    default:
      return { label: 'Bridge not running', toneClass: 'text-slate-400' };
  }
}

export function BlenderBridgeSettings({
  project,
  allowInstrumental,
  onProjectUpdate,
  onCancelRender,
}: BlenderBridgeSettingsProps) {
  const [settings, setSettings] = useState<LocalBlenderSettings>(DEFAULT_SETTINGS);
  const [serverState, setServerState] = useState<LocalBridgeServerStateResponse | null>(null);
  const [browserProbe, setBrowserProbe] = useState<BrowserBridgeProbeResult | null>(null);
  const [pairingCode, setPairingCode] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [rePairOpen, setRePairOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [probing, setProbing] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionDiagnostic, setConnectionDiagnostic] = useState<ConnectionDiagnosticState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showInstructions, setShowInstructions] = useState<boolean | null>(null);

  const [desktopPkg, setDesktopPkg] = useState<DesktopPackageStatus | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DesktopDownloadProgress | null>(null);
  const [downloadKind, setDownloadKind] = useState<DesktopArtifactInfo['kind'] | null>(null);
  const [downloadErr, setDownloadErr] = useState<string | null>(null);
  const [browserJobPhase, setBrowserJobPhase] = useState<'rendering' | 'uploading_frames' | null>(null);
  const [browserJobState, setBrowserJobState] = useState<LocalBridgeJobState | null>(null);
  const abortCtrlRef = useRef<AbortController | null>(null);

  const handleDownloadDesktopArtifact = async (artifact: DesktopArtifactInfo) => {
    if (downloadProgress) return;
    setDownloadErr(null);
    setDownloadKind(artifact.kind);
    setDownloadProgress({ loadedBytes: 0, totalBytes: artifact.sizeBytes, percent: 0 });
    try {
      await downloadDesktopArtifact(artifact, (p) => setDownloadProgress(p));
    } catch (err) {
      setDownloadErr(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadProgress(null);
      setDownloadKind(null);
    }
  };

  const isElectron = typeof window !== 'undefined' && Boolean(window.desktopStudio?.isDesktop);
  const hostedHttps = isHostedHttpsContext();

  const refreshStatus = useCallback(async (forceHardwareProbe = false) => {
    setProbing(true);
    try {
      const srv = await api.localBridgeStatus();
      setServerState(srv);
      setSettings(srv.settings);
      if (hostedHttps || srv.probe.reachable || forceHardwareProbe) {
        const br = await probeLocalBridgeFromBrowser(srv.settings.bridgeUrl, forceHardwareProbe);
        setBrowserProbe(br);
      } else {
        setBrowserProbe(null);
      }
    } catch {
      const br = await probeLocalBridgeFromBrowser(DEFAULT_LOCAL_BRIDGE_URL, forceHardwareProbe);
      setBrowserProbe(br);
    } finally {
      setProbing(false);
    }
  }, [hostedHttps]);

  useEffect(() => {
    void refreshStatus(false);
    if (!isElectron) {
      void api.getDesktopPackage().then(setDesktopPkg).catch(() => undefined);
    }
    const id = setInterval(() => {
      void refreshStatus(false);
    }, 5000);
    return () => clearInterval(id);
  }, [refreshStatus, isElectron]);

  const effectiveHardware: LocalBridgeHardwareInfo | null =
    browserProbe?.hardware || serverState?.probe?.health?.hardware || null;
  const serverReachable = Boolean(serverState?.probe?.reachable);
  const browserReachable = Boolean(browserProbe?.reachable);
  const isReachable = serverReachable || browserReachable;
  const serverPaired = Boolean(serverState?.serverPaired && serverState?.probe?.health?.paired);
  const browserPaired = Boolean(browserProbe?.verifiedToken);
  const isPaired = serverPaired || browserPaired;

  const r = project.render;
  const projectIsLocalRunning =
    (r.state === 'frames' || r.state === 'muxing' || r.state === 'audio') &&
    (Boolean(browserJobPhase) || (r.renderEngineLabel || '').toLowerCase().includes('local blender'));

  let connectionStatus: LocalBridgeConnectionStatus = 'not_running';
  if (browserJobPhase === 'uploading_frames' || (projectIsLocalRunning && r.state === 'muxing')) {
    connectionStatus = 'uploading_frames';
  } else if (browserJobPhase === 'rendering' || (projectIsLocalRunning && r.state === 'frames')) {
    connectionStatus = 'rendering';
  } else if (r.state === 'failed' && (r.renderEngineLabel || '').toLowerCase().includes('local blender')) {
    connectionStatus = 'failed';
  } else if (r.state === 'completed' && (r.renderEngineLabel || '').toLowerCase().includes('local blender')) {
    connectionStatus = 'completed';
  } else if (isReachable) {
    if (!isPaired) {
      connectionStatus = 'waiting_for_pairing';
    } else if (effectiveHardware?.blenderDetected) {
      connectionStatus = 'blender_detected';
    } else {
      connectionStatus = 'connected';
    }
  } else if (browserProbe?.browserBlocked && !serverReachable) {
    connectionStatus = 'browser_blocked';
  } else if (!serverState?.serverPaired && !getStoredLocalBridgeToken()) {
    connectionStatus = 'not_installed';
  } else {
    connectionStatus = 'not_running';
  }

  const statusMeta = deriveStatusLabel(connectionStatus);
  const instructionsVisible = showInstructions ?? (!isElectron && !isReachable);
  const hasShots = (project.shotPlan?.shots?.length || 0) > 0;
  const isAnyProjectRenderRunning =
    r.state === 'audio' ||
    r.state === 'planning' ||
    r.state === 'stills' ||
    r.state === 'frames' ||
    r.state === 'muxing' ||
    r.state === 'qa' ||
    Boolean(browserJobPhase);

  const patchSettings = async (patch: Partial<LocalBlenderSettings>) => {
    const prev = settings;
    setSettings((cur) => ({ ...cur, ...patch }));
    setSavingSettings(true);
    setActionError(null);
    try {
      const res = await api.updateLocalBridgeSettings(patch);
      setSettings(res.settings);
    } catch (err) {
      setSettings(prev);
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleEngineChange = (engine: BlenderEngine) => {
    const resolved = resolvePresetSettings(settings.qualityPreset, engine);
    void patchSettings({ engine, samples: resolved.samples, resolution: resolved.resolution });
  };

  const handlePresetChange = (qualityPreset: BlenderQualityPreset) => {
    const resolved = resolvePresetSettings(qualityPreset, settings.engine);
    void patchSettings({ qualityPreset, samples: resolved.samples, resolution: resolved.resolution });
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    setActionError(null);
    const targetUrl = settings.bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL;
    try {
      const srv = await api.testLocalBridge(targetUrl).catch((err) => ({
        ok: false,
        reachable: false,
        latencyMs: null,
        paired: false,
        tokenValid: false,
        hardware: null,
        bridgeUrl: targetUrl,
        error: err instanceof Error ? err.message : 'Server probe failed',
      }));

      let br: {
        reachable: boolean;
        browserBlocked: boolean;
        latencyMs: number | null;
        paired: boolean;
        tokenValid: boolean;
        hardware: LocalBridgeHardwareInfo | null;
        error?: string;
      };

      if (!hostedHttps && !srv.reachable) {
        br = {
          reachable: false,
          browserBlocked: false,
          latencyMs: null,
          paired: false,
          tokenValid: false,
          hardware: null,
          error: srv.error || 'Bridge not listening on 127.0.0.1:17420',
        };
      } else {
        br = await testLocalBridgeFromBrowser(targetUrl).catch((err) => ({
          reachable: false,
          browserBlocked: hostedHttps,
          latencyMs: null,
          paired: false,
          tokenValid: false,
          hardware: null,
          error: err instanceof Error ? err.message : 'Browser probe failed',
        }));
      }

      setConnectionDiagnostic({
        testedAt: new Date().toLocaleTimeString(),
        bridgeUrl: srv.bridgeUrl || targetUrl,
        server: {
          reachable: srv.reachable,
          latencyMs: srv.latencyMs,
          paired: srv.paired,
          tokenValid: srv.tokenValid,
          error: srv.error,
        },
        browser: {
          reachable: br.reachable,
          browserBlocked: br.browserBlocked,
          latencyMs: br.latencyMs,
          paired: br.paired,
          tokenValid: br.tokenValid,
          error: br.error,
        },
        hardware: srv.hardware || br.hardware || effectiveHardware,
      });
      await refreshStatus(false);
    } finally {
      setTestingConnection(false);
    }
  };

  const handlePair = async () => {
    const code = pairingCode.trim().toUpperCase();
    if (!code) {
      setActionError('Enter the 6-character pairing code from local_blender_bridge.py.');
      return;
    }
    setPairingBusy(true);
    setActionError(null);
    try {
      if (serverReachable) {
        await api.pairLocalBridgeOnServer(code, settings.bridgeUrl);
        // Server proxy owns the Bearer token; clear any redundant client-side copy.
        setStoredLocalBridgeToken(null);
      } else {
        // Attempt direct browser pairing on user click even if background probe failed or was PNA-blocked.
        await pairLocalBridgeFromBrowser(code, settings.bridgeUrl);
      }
      setPairingCode('');
      setRePairOpen(false);
      await refreshStatus(true);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg.toLowerCase().includes('failed to fetch') || rawMsg.toLowerCase().includes('networkerror')) {
        setActionError(
          hostedHttps
            ? `Browser blocked or could not reach ${settings.bridgeUrl} from this HTTPS page. Allow Local Network Access for this site in your browser address bar, or run start_local_studio.ps1 locally on http://localhost:3000.`
            : `Could not reach ${settings.bridgeUrl}. Ensure local_blender_bridge.py is running on port 17420.`
        );
      } else {
        setActionError(rawMsg);
      }
    } finally {
      setPairingBusy(false);
    }
  };

  const handleUnpair = async () => {
    setPairingBusy(true);
    setActionError(null);
    try {
      setStoredLocalBridgeToken(null);
      await api.unpairLocalBridgeOnServer().catch(() => undefined);
      setRePairOpen(false);
      await refreshStatus(false);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleStartLocalRender = async () => {
    setActionError(null);
    if (!hasShots) {
      setActionError('Generate or load a Shot Plan in Stage 4 before rendering.');
      return;
    }
    if (!project.audio.hasVoiceAudio && !allowInstrumental) {
      setActionError('Generate narration in Stage 3 or allow instrumental render above.');
      return;
    }

    if (serverReachable && serverPaired) {
      try {
        await api.startServerLocalBlenderRender(project.id, {
          engine: settings.engine,
          qualityPreset: settings.qualityPreset,
          samples: settings.samples,
          device: settings.device,
          resolution: settings.resolution,
          frameStep: settings.frameStep ?? 2,
          allowInstrumental,
        });
        const fresh = await api.getProject(project.id);
        onProjectUpdate(fresh);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (browserReachable && browserPaired) {
      const ctrl = new AbortController();
      abortCtrlRef.current = ctrl;
      setBrowserJobPhase('rendering');
      try {
        const updated = await runBrowserMediatedLocalBlenderRender({
          projectId: project.id,
          config: {
            engine: settings.engine,
            qualityPreset: settings.qualityPreset,
            samples: settings.samples,
            device: settings.device,
            resolution: settings.resolution,
            frameStep: settings.frameStep ?? 2,
          },
          bridgeUrl: settings.bridgeUrl,
          signal: ctrl.signal,
          onJobState: (jobState, phase) => {
            setBrowserJobState(jobState);
            setBrowserJobPhase(phase);
          },
          onProjectUpdate,
        });
        onProjectUpdate(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'Cancelled by user') {
          setActionError(msg);
        }
      } finally {
        setBrowserJobPhase(null);
        setBrowserJobState(null);
        abortCtrlRef.current = null;
      }
      return;
    }

    setActionError('Start and pair local_blender_bridge.py before launching a Local Blender render.');
  };

  const handleCancelLocalRender = async () => {
    if (abortCtrlRef.current) {
      abortCtrlRef.current.abort();
    }
    if (browserJobState?.jobId) {
      await cancelBrowserLocalBridgeJob(browserJobState.jobId, settings.bridgeUrl);
    }
    await onCancelRender();
    setBrowserJobPhase(null);
    setBrowserJobState(null);
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const handleDownloadAsset = (assetId: LocalBridgeAssetId) => {
    setActionError(null);
    try {
      downloadLocalBridgeAsset(assetId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const etaDisplay = formatEta(browserJobState?.etaSeconds ?? r.etaSeconds);
  const displayRendered = browserJobState?.renderedFrames ?? r.renderedFrames;
  const displayTotal = browserJobState?.totalFrames ?? (project.shotPlan?.totalFrames || r.totalFrames || 0);
  const displayProgress = browserJobState
    ? browserJobPhase === 'uploading_frames'
      ? 90
      : Math.min(86, 5 + Math.round((browserJobState.renderedFrames / Math.max(1, browserJobState.totalFrames)) * 80))
    : r.progress;
  const displayShotTitle = browserJobState?.currentShotTitle ?? r.currentShotTitle;
  const displayShotIndex = browserJobState?.currentShotIndex ?? r.currentShotIndex;
  const displayError = actionError || (connectionStatus === 'failed' ? r.error : null);
  const canRetryLocalRender =
    hasShots &&
    isReachable &&
    isPaired &&
    !isAnyProjectRenderRunning &&
    (connectionStatus === 'failed' || r.state === 'failed' || r.state === 'cancelled' || Boolean(actionError));
  const computeCapabilities: string[] = [];
  if (effectiveHardware?.optixAvailable) computeCapabilities.push('OptiX');
  if (effectiveHardware?.cudaAvailable) computeCapabilities.push('CUDA');

  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="flex items-center gap-2.5">
          <Laptop className="w-4 h-4 text-amber-400 shrink-0" />
          <div>
            <h3 className="font-display text-sm font-semibold text-white">Blender Bridge Settings</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Automatic Local Blender Bridge (127.0.0.1:17420)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className={`text-xs font-medium flex items-center gap-1.5 ${statusMeta.toneClass}`}>
            {connectionStatus === 'rendering' || connectionStatus === 'uploading_frames' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : connectionStatus === 'blender_detected' || connectionStatus === 'connected' || connectionStatus === 'completed' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            {statusMeta.label}
          </span>
          <button
            type="button"
            onClick={() => void handleTestConnection()}
            disabled={testingConnection || probing}
            className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-amber-400/50 text-slate-200 hover:text-white disabled:opacity-50 text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap"
          >
            {testingConnection ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            ) : (
              <Activity className="w-3.5 h-3.5 text-amber-400" />
            )}
            {testingConnection ? 'Testing...' : 'Test Connection'}
          </button>
          <button
            type="button"
            onClick={() => void refreshStatus(true)}
            disabled={probing}
            aria-label="Refresh local bridge status"
            className="p-1.5 rounded border border-white/[0.08] bg-[#0B0D12] hover:border-white/20 text-slate-300 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Detected Hardware & System Information */}
      <div className="rounded bg-[#0B0D12] border border-white/[0.08] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-300">
          <span className="flex items-center gap-1.5">
            <Laptop className="w-3.5 h-3.5 text-amber-400" />
            <span className="font-mono text-[11px]">
              {effectiveHardware?.blenderDetected
                ? effectiveHardware.blenderVersion || 'Blender Detected'
                : 'Blender not detected yet'}
            </span>
          </span>
          <span className="hidden sm:inline text-slate-600">·</span>
          <span className="flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-sky-400" />
            <span className="font-mono text-[11px] tabular-nums">
              {effectiveHardware
                ? effectiveHardware.gpus.length > 0
                  ? `${effectiveHardware.gpus[0]}${computeCapabilities.length ? ` (${computeCapabilities.join(' / ')})` : ''}`
                  : `CPU (${effectiveHardware.cpuCores || '?'} cores)`
                : 'GPU: Awaiting bridge'}
            </span>
          </span>
          <span className="hidden sm:inline text-slate-600">·</span>
          <span className="flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-mono text-[11px] tabular-nums">
              {effectiveHardware?.ramGb ? `${effectiveHardware.ramGb} GB RAM` : 'RAM: --'}
              {effectiveHardware?.cpuCores ? ` · ${effectiveHardware.cpuCores} threads` : ''}
              {effectiveHardware?.osPlatform ? ` · ${effectiveHardware.osPlatform}` : ''}
            </span>
          </span>
        </div>
        {effectiveHardware?.ramGb && effectiveHardware.ramGb <= 10 ? (
          <span className="text-[11px] text-amber-300/90 font-mono">8GB Safe Draft Default</span>
        ) : null}
      </div>

      {/* Explicit Connection Test Diagnostic Result */}
      {connectionDiagnostic ? (
        <div className="rounded bg-[#0B0D12] border border-white/[0.08] px-3.5 py-2.5 text-[11px] space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
            <span className="font-semibold text-white">Connection Test ({connectionDiagnostic.bridgeUrl})</span>
            <span className="font-mono text-slate-500">Checked {connectionDiagnostic.testedAt}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono">
            <div className="text-slate-300">
              Server Proxy:{' '}
              {connectionDiagnostic.server.reachable ? (
                <span className="text-emerald-400">
                  Connected ({connectionDiagnostic.server.latencyMs ?? 0}ms)
                  {connectionDiagnostic.server.tokenValid
                    ? ' · Token verified'
                    : connectionDiagnostic.server.paired
                      ? ' · Paired'
                      : ' · Unpaired'}
                </span>
              ) : (
                <span className="text-rose-300">
                  Unreachable ({connectionDiagnostic.server.error || 'Connection refused'})
                </span>
              )}
            </div>
            <div className="text-slate-300">
              Direct Browser CORS:{' '}
              {connectionDiagnostic.browser.reachable ? (
                <span className="text-emerald-400">
                  Connected ({connectionDiagnostic.browser.latencyMs ?? 0}ms)
                  {connectionDiagnostic.browser.tokenValid ? ' · Token verified' : ''}
                </span>
              ) : connectionDiagnostic.browser.browserBlocked ? (
                <span className="text-amber-300">
                  Blocked by HTTPS/PNA policy
                </span>
              ) : (
                <span className="text-slate-400">
                  Unreachable ({connectionDiagnostic.browser.error || 'Connection refused'})
                </span>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Hosted HTTPS Warning when Chrome blocks 127.0.0.1 */}
      {connectionStatus === 'browser_blocked' ? (
        <div className="rounded border border-amber-500/35 bg-amber-500/[0.08] p-3.5 space-y-2 text-xs text-amber-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <div className="space-y-1">
              <div className="font-semibold">
                Browser HTTPS security blocked direct access to http://127.0.0.1:17420
              </div>
              <p className="text-[11px] text-amber-100/80 leading-relaxed">
                Hosted preview URLs (<span className="font-mono">https://ais-*</span>) block HTTP loopback calls unless allowed. For seamless 1-click automatic Blender rendering on Windows 11, run Studio locally on{' '}
                <span className="font-mono">http://localhost:3000</span> using <span className="font-mono">start_local_studio.ps1</span>.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            <a
              href="/api/blender/local-bridge/studio-ps1"
              download="start_local_studio.ps1"
              onClick={(e) => {
                e.preventDefault();
                handleDownloadAsset('studio-ps1');
              }}
              className="px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download start_local_studio.ps1
            </a>
          </div>
        </div>
      ) : null}

      {/* Desktop Mode Zero-Setup Banner OR Web Download Card */}
      {isElectron ? (
        <div className="rounded border border-emerald-500/30 bg-emerald-500/[0.06] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong>Desktop Edition Active</strong> · Local Blender Bridge is auto-started and paired internally (no PowerShell or pairing code needed).
            </span>
          </div>
        </div>
      ) : desktopPkg && (desktopPkg.zip || desktopPkg.portable || desktopPkg.installer) ? (
        <div className="rounded border border-amber-500/35 bg-amber-500/[0.07] p-3.5 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-[240px] flex-1">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <Laptop className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                Skip PowerShell &amp; Pairing Codes — Run as a Desktop App
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Extract and launch <span className="font-mono text-amber-200">AI Cartoon Shorts Studio.exe</span> directly on Windows 11. It auto-detects Blender &amp; FFmpeg and starts the bridge internally with zero scripts or codes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {desktopPkg.installer ? (
                <button
                  type="button"
                  disabled={Boolean(downloadProgress)}
                  onClick={() => void handleDownloadDesktopArtifact(desktopPkg.installer!)}
                  className="px-3 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-75 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                >
                  {downloadProgress && downloadKind === 'installer' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {downloadProgress && downloadKind === 'installer'
                    ? `Downloading ${downloadProgress.percent}%...`
                    : `Windows Installer (${(desktopPkg.installer.sizeBytes / (1024 * 1024)).toFixed(0)} MB)`}
                </button>
              ) : null}
              {desktopPkg.portable ? (
                <button
                  type="button"
                  disabled={Boolean(downloadProgress)}
                  onClick={() => void handleDownloadDesktopArtifact(desktopPkg.portable!)}
                  className="px-3 py-2 rounded border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-75 text-amber-200 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                >
                  {downloadProgress && downloadKind === 'portable' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {downloadProgress && downloadKind === 'portable'
                    ? `Downloading ${downloadProgress.percent}%...`
                    : `Portable .exe (${(desktopPkg.portable.sizeBytes / (1024 * 1024)).toFixed(0)} MB)`}
                </button>
              ) : null}
              {desktopPkg.zip ? (
                <button
                  type="button"
                  disabled={Boolean(downloadProgress)}
                  onClick={() => void handleDownloadDesktopArtifact(desktopPkg.zip!)}
                  className="px-3 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-75 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                >
                  {downloadProgress && downloadKind === 'zip' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {downloadProgress && downloadKind === 'zip'
                    ? `Downloading ${downloadProgress.percent}% (${Math.round(downloadProgress.loadedBytes / (1024 * 1024))}/${Math.max(1, Math.round(downloadProgress.totalBytes / (1024 * 1024)))} MB)`
                    : `Windows Desktop App (.zip · ${(desktopPkg.zip.sizeBytes / (1024 * 1024)).toFixed(0)} MB)`}
                </button>
              ) : null}
            </div>
          </div>
          {downloadErr ? (
            <div className="text-[11px] text-rose-300 font-mono">{downloadErr}</div>
          ) : null}
        </div>
      ) : null}

      {/* Pairing Control */}
      {!isPaired || rePairOpen ? (
        <div className="rounded bg-[#0B0D12] border border-amber-500/35 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-amber-400" />
              Pair Local Blender Bridge
            </span>
            <span className="text-[11px] text-slate-400">
              Enter 6-character code from <span className="font-mono text-slate-300">install_local_blender_bridge.ps1</span> ({settings.bridgeUrl})
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={pairingCode}
              onChange={(e) => setPairingCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && pairingCode.trim() && !pairingBusy) {
                  e.preventDefault();
                  void handlePair();
                }
              }}
              placeholder="6-CHAR CODE (e.g. ZTEPRM)"
              maxLength={12}
              aria-label="Bridge pairing code"
              className="flex-1 rounded bg-[#13161E] border border-white/[0.12] px-3 py-2 text-xs font-mono tracking-widest text-white uppercase focus:border-amber-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={pairingBusy || !pairingCode.trim()}
              onClick={() => void handlePair()}
              className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {pairingBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
              Pair Bridge
            </button>
          </div>
        </div>
      ) : null}

      {/* Automatic Mode Toggle + Re-pair / Unpair */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded bg-[#0B0D12] border border-white/[0.08] px-3.5 py-3">
        <label className="flex items-center gap-3 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={settings.autoRenderEnabled}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) => void patchSettings({ autoRenderEnabled: e.target.checked })}
            className="w-4 h-4 accent-amber-500 rounded"
          />
          <div>
            <div className="text-xs font-semibold tracking-wide text-white uppercase">
              AUTOMATIC LOCAL BLENDER RENDERING
            </div>
            <div className="text-[11px] text-slate-400">
              Primary Blender 3D rendering for environments, lighting, cameras, props &amp; 2D character sprites (explicit error reporting on failure; no silent WebGL fallback)
            </div>
          </div>
        </label>

        {isPaired ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pairingBusy || isAnyProjectRenderRunning}
              onClick={() => setRePairOpen((v) => !v)}
              className="px-2.5 py-1.5 rounded border border-white/[0.1] hover:border-amber-400/40 text-slate-300 hover:text-white text-[11px] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Link2 className="w-3 h-3" />
              {rePairOpen ? 'Hide Re-pair' : 'Re-pair'}
            </button>
            <button
              type="button"
              disabled={pairingBusy || isAnyProjectRenderRunning}
              onClick={() => void handleUnpair()}
              className="px-2.5 py-1.5 rounded border border-white/[0.1] hover:border-rose-500/40 text-slate-300 hover:text-rose-300 text-[11px] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Unlink className="w-3 h-3" />
              Unpair Bridge
            </button>
          </div>
        ) : null}
      </div>

      {/* Engine, Quality Preset, Compute Device, Resolution, Cadence */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Render Engine</label>
          <select
            value={settings.engine}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) => handleEngineChange(e.target.value === 'CYCLES' ? 'CYCLES' : 'EEVEE')}
            className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-2 text-xs text-white"
          >
            <option value="EEVEE">EEVEE (Fast Laptop Default)</option>
            <option value="CYCLES">Cycles (RTX Path Traced)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Quality Preset</label>
          <select
            value={settings.qualityPreset}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) =>
              handlePresetChange(
                e.target.value === 'balanced' || e.target.value === 'high' ? e.target.value : 'draft'
              )
            }
            className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-2 text-xs text-white"
          >
            {Object.values(BLENDER_QUALITY_PRESETS).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Compute Device</label>
          <select
            value={settings.device}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) =>
              void patchSettings({
                device: e.target.value === 'gpu' || e.target.value === 'cpu' ? e.target.value : 'auto',
              })
            }
            className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-2 text-xs text-white"
          >
            <option value="auto">Auto (OptiX / CUDA / CPU)</option>
            <option value="gpu">GPU Preferred</option>
            <option value="cpu">CPU Only</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Output Resolution</label>
          <select
            value={settings.resolution}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) =>
              void patchSettings({
                resolution: e.target.value as BlenderResolution,
              })
            }
            className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-2 text-xs text-white font-mono"
          >
            <option value="540x960">540 × 960 (9:16 Draft)</option>
            <option value="720x1280">720 × 1280 (9:16 Balanced)</option>
            <option value="1080x1920">1080 × 1920 (9:16 Full HD)</option>
            <option value="1280x720">1280 × 720 (16:9 HD)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-slate-400 mb-1">Frame Cadence</label>
          <select
            value={settings.frameStep ?? 2}
            disabled={savingSettings || isAnyProjectRenderRunning}
            onChange={(e) =>
              void patchSettings({
                frameStep: e.target.value === '1' ? 1 : 2,
              })
            }
            className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-2 text-xs text-white"
          >
            <option value={2}>On-2s (2× Faster)</option>
            <option value={1}>30 fps (1:1 Full)</option>
          </select>
        </div>
      </div>

      <div className="text-[11px] text-slate-400 font-mono tabular-nums flex flex-wrap items-center justify-between gap-2">
        <span>
          Active profile: {settings.engine} · {settings.samples} samples · {settings.resolution} · {settings.frameStep === 1 ? '30 fps (1:1)' : 'On-2s (2× fast)'}
        </span>
        <span>{BLENDER_QUALITY_PRESETS[settings.qualityPreset].description}</span>
      </div>

      {/* Active / Failed Job Telemetry */}
      {projectIsLocalRunning || connectionStatus === 'failed' || connectionStatus === 'completed' ? (
        <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-white truncate">
              {browserJobState?.stageLabel || r.stageLabel}
            </span>
            <span className="font-mono text-amber-400 tabular-nums shrink-0">{displayProgress}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                connectionStatus === 'failed'
                  ? 'bg-rose-500'
                  : connectionStatus === 'completed'
                  ? 'bg-emerald-500'
                  : 'bg-amber-500'
              }`}
              style={{ width: `${Math.max(3, displayProgress)}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
            <span>
              Frames: {displayRendered} / {displayTotal}
              {displayShotTitle
                ? ` · Shot ${(displayShotIndex ?? 0) + 1}: ${displayShotTitle}`
                : ''}
            </span>
            <span>{etaDisplay ? `ETA ~${etaDisplay}` : statusMeta.label}</span>
          </div>
        </div>
      ) : null}

      {/* Last Error */}
      {displayError ? (
        <div className="rounded border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{displayError}</span>
          {canRetryLocalRender ? (
            <button
              type="button"
              onClick={() => void handleStartLocalRender()}
              className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 font-semibold text-[11px] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              Retry Render
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Action Buttons: Render / Cancel / Retry */}
      <div className="flex flex-wrap items-center gap-3">
        {projectIsLocalRunning ? (
          <button
            type="button"
            onClick={() => void handleCancelLocalRender()}
            className="flex-1 py-2.5 px-4 rounded border border-rose-500/50 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold text-xs flex items-center justify-center gap-2"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            Cancel Local Blender Render
          </button>
        ) : (
          <button
            type="button"
            disabled={isAnyProjectRenderRunning || !hasShots || !isReachable || !isPaired}
            onClick={() => void handleStartLocalRender()}
            className="flex-1 py-2.5 px-4 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
          >
            {canRetryLocalRender ? <RotateCcw className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {canRetryLocalRender
              ? `Retry Local Blender Render (${settings.engine} · ${settings.resolution})`
              : `Render Now in Local Blender (${settings.engine} · ${settings.resolution})`}
          </button>
        )}
      </div>

      {/* Setup Scripts & Windows 11 Instructions */}
      <div className="border-t border-white/[0.08] pt-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-white flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-amber-400" />
            Local Bridge Scripts &amp; Windows Setup
          </div>
          <button
            type="button"
            onClick={() => setShowInstructions(!instructionsVisible)}
            className="text-[11px] text-amber-300 hover:text-amber-200 font-medium"
          >
            {instructionsVisible ? 'Hide commands' : 'Show commands'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/blender/local-bridge/script"
            download="local_blender_bridge.py"
            onClick={(e) => {
              e.preventDefault();
              handleDownloadAsset('script');
            }}
            className="px-3 py-1.5 rounded border border-white/15 bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            local_blender_bridge.py
          </a>
          <a
            href="/api/blender/local-bridge/install-ps1"
            download="install_local_blender_bridge.ps1"
            onClick={(e) => {
              e.preventDefault();
              handleDownloadAsset('install-ps1');
            }}
            className="px-3 py-1.5 rounded border border-white/15 bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            install_local_blender_bridge.ps1
          </a>
          <a
            href="/api/blender/local-bridge/start-ps1"
            download="start_local_blender_bridge.ps1"
            onClick={(e) => {
              e.preventDefault();
              handleDownloadAsset('start-ps1');
            }}
            className="px-3 py-1.5 rounded border border-white/15 bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            start_local_blender_bridge.ps1
          </a>
          <a
            href="/api/blender/local-bridge/studio-ps1"
            download="start_local_studio.ps1"
            onClick={(e) => {
              e.preventDefault();
              handleDownloadAsset('studio-ps1');
            }}
            className="px-3 py-1.5 rounded border border-white/15 bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-amber-400" />
            start_local_studio.ps1
          </a>
          <a
            href="/api/blender/local-bridge/setup-md"
            download="LOCAL_BLENDER_SETUP.md"
            onClick={(e) => {
              e.preventDefault();
              handleDownloadAsset('setup-md');
            }}
            className="px-3 py-1.5 rounded border border-white/15 bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 font-medium text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-slate-400" />
            Setup Guide (.md)
          </a>
        </div>

        {instructionsVisible ? (
          <div className="rounded bg-[#0B0D12] border border-white/[0.08] p-3 space-y-2 text-[11px] text-slate-300">
            <p className="text-slate-400">
              1. Place <span className="font-mono text-slate-200">local_blender_bridge.py</span> and{' '}
              <span className="font-mono text-slate-200">install_local_blender_bridge.ps1</span> in one folder on Windows 11, then run:
            </p>
            <div className="flex items-center justify-between gap-2 rounded bg-black/50 border border-white/[0.06] px-2.5 py-1.5">
              <code className="font-mono text-slate-200 overflow-x-auto">
                powershell -ExecutionPolicy Bypass -File .\install_local_blender_bridge.ps1
              </code>
              <button
                type="button"
                onClick={() =>
                  void copyText('install', 'powershell -ExecutionPolicy Bypass -File .\\install_local_blender_bridge.ps1')
                }
                className="text-amber-300 hover:text-amber-200 shrink-0 flex items-center gap-1"
              >
                {copiedId === 'install' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'install' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-slate-400">2. Or launch the bridge directly with Python (<span className="font-mono">py</span>):</p>
            <div className="flex items-center justify-between gap-2 rounded bg-black/50 border border-white/[0.06] px-2.5 py-1.5">
              <code className="font-mono text-slate-200 overflow-x-auto">py -3 local_blender_bridge.py</code>
              <button
                type="button"
                onClick={() => void copyText('py', 'py -3 local_blender_bridge.py')}
                className="text-amber-300 hover:text-amber-200 shrink-0 flex items-center gap-1"
              >
                {copiedId === 'py' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'py' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
