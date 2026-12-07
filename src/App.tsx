import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { DesktopSettingsModal } from './components/DesktopSettingsModal';
import { ProjectDashboard } from './components/ProjectDashboard';
import { StageAudio } from './components/StageAudio';
import { StageCastShots } from './components/StageCastShots';
import { StageExport } from './components/StageExport';
import { StageIdeas } from './components/StageIdeas';
import { StagePreview } from './components/StagePreview';
import { StageScript } from './components/StageScript';
import { ProductionPipelinePanel } from './components/ProductionPipelinePanel';
import { STAGES, TopBar } from './components/TopBar';
import { api, type AutoProducePayload, type ElevenLabsVoiceOption } from './lib/api';
import {
  probeLocalBridgeFromBrowser,
  runBrowserMediatedLocalBlenderRender,
} from './lib/localBridgeClient';
import { resolveAutoProduceRenderTarget } from './shared/renderTarget';
import type {
  AgentAssignment,
  AgentRoleId,
  BlenderRenderConfig,
  EnvironmentBiome,
  Project,
  ShotPlan,
  StoryIdea,
} from './shared/types';

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [activeStage, setActiveStage] = useState(1);
  const [geminiConfigured, setGeminiConfigured] = useState(true);
  const [elevenlabsConfigured, setElevenlabsConfigured] = useState(false);
  const [elevenlabsVoices, setElevenlabsVoices] = useState<ElevenLabsVoiceOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'keys' | 'dependencies' | 'services'>('keys');

  const loadAll = useCallback(async () => {
    try {
      const [list, health, el] = await Promise.all([
        api.listProjects(),
        api.health(),
        api.elevenlabsVoices().catch(() => ({ configured: false, voices: [] })),
      ]);
      setProjects(list);
      setGeminiConfigured(health.geminiConfigured);
      setElevenlabsConfigured(health.elevenlabsConfigured || el.configured);
      setElevenlabsVoices(el.voices);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll active project render progress while rendering, auto-producing, or running Autonomous QC
  const renderState = activeProject?.render.state;
  const isPipelineRunning = Boolean(activeProject?.pipelineState?.stages?.some((s) => s.status === 'running'));
  const isAutoQcRunning = Boolean(activeProject?.autonomousQc?.active);
  const isRendering =
    renderState === 'audio' ||
    renderState === 'planning' ||
    renderState === 'stills' ||
    renderState === 'frames' ||
    renderState === 'muxing' ||
    renderState === 'qa' ||
    isPipelineRunning ||
    isAutoQcRunning;

  useEffect(() => {
    const projectId = activeProject?.id;
    if (!projectId || !isRendering) return;
    const timer = setInterval(async () => {
      try {
        const fresh = await api.getProject(projectId);
        setActiveProject(fresh);
        setProjects((prev) => prev.map((p) => (p.id === fresh.id ? fresh : p)));
      } catch {
        // ignore transient poll error
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeProject?.id, isRendering]);

  const syncUpdated = (updated: Project) => {
    setActiveProject(updated);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      return exists ? prev.map((p) => (p.id === updated.id ? updated : p)) : [updated, ...prev];
    });
  };

  const withErrorBoundary = async (fn: () => Promise<void>): Promise<boolean> => {
    setErrorMsg(null);
    try {
      await fn();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      return false;
    }
  };

  const handleOpenProject = (proj: Project, stage?: number) => {
    setErrorMsg(null);
    setActiveProject(proj);
    setActiveStage(stage ?? proj.stage ?? 1);
  };

  const handleCreateProject = async (data: {
    title: string;
    genre: string;
    targetDurationSec: number;
    biome: EnvironmentBiome;
  }) => {
    return withErrorBoundary(async () => {
      const created = await api.createProject(data);
      syncUpdated(created);
      setActiveStage(1);
    });
  };

  const handleQuickNewProject = async () => {
    await handleCreateProject({
      title: 'Untitled Cartoon Short',
      genre: 'Historical Triumph',
      targetDurationSec: 40,
      biome: 'town_square',
    });
  };

  const handleDeleteProject = async (id: string) => {
    await withErrorBoundary(async () => {
      await api.deleteProject(id);
      setProjects((prev) => prev.filter((p) => p.id !== id));
      if (activeProject?.id === id) setActiveProject(null);
    });
  };

  const handleResetDemo = async () => {
    await withErrorBoundary(async () => {
      const demo = await api.resetDemo();
      syncUpdated(demo);
    });
  };

  const handleSelectStage = async (stage: number) => {
    setActiveStage(stage);
    if (activeProject && stage !== activeProject.stage) {
      try {
        const updated = await api.updateProject(activeProject.id, { stage });
        syncUpdated(updated);
      } catch {
        // non-blocking
      }
    }
  };

  // Stage 1 actions
  const handleGenerateIdeas = async (topic: string, genre: string, durationSec: number) => {
    if (!activeProject) return;
    await withErrorBoundary(async () => {
      const { ideas } = await api.generateIdeas({
        projectId: activeProject.id,
        topic,
        genre,
        targetDurationSec: durationSec,
      });
      const updated = await api.updateProject(activeProject.id, {
        genre,
        targetDurationSec: durationSec,
        ideas,
      });
      syncUpdated(updated);
    });
  };

  const handleSelectIdea = async (idea: StoryIdea, autoGenerateScript: boolean) => {
    if (!activeProject) return;
    await withErrorBoundary(async () => {
      if (autoGenerateScript) {
        const res = await api.generateScript({
          projectId: activeProject.id,
          idea,
          targetDurationSec: idea.targetDurationSec || activeProject.targetDurationSec,
        });
        const updated = await api.updateProject(activeProject.id, {
          stage: 2,
          script: res.script,
          visualPlanSummary: res.visualPlanSummary,
        });
        syncUpdated(updated);
        setActiveStage(2);
      } else {
        const updated = await api.updateProject(activeProject.id, {
          title: idea.title,
          genre: idea.genre,
          selectedIdea: idea,
          targetDurationSec: idea.targetDurationSec,
          stage: 2,
        });
        syncUpdated(updated);
        setActiveStage(2);
      }
    });
  };

  // Stage 2 actions
  const handleSaveScript = async (
    script: string,
    visualPlanSummary: string,
    approved: boolean,
    advance = false
  ) => {
    if (!activeProject) return;
    await withErrorBoundary(async () => {
      const updated = await api.updateProject(activeProject.id, {
        script,
        visualPlanSummary,
        scriptApproved: approved,
        stage: advance ? 3 : activeProject.stage,
      });
      syncUpdated(updated);
      if (advance) setActiveStage(3);
    });
  };

  const handleRegenerateScript = async () => {
    if (!activeProject?.selectedIdea) return;
    await withErrorBoundary(async () => {
      const res = await api.generateScript({
        projectId: activeProject.id,
        idea: activeProject.selectedIdea!,
        targetDurationSec: activeProject.targetDurationSec,
      });
      const fresh = await api.getProject(activeProject.id);
      syncUpdated({ ...fresh, script: res.script, visualPlanSummary: res.visualPlanSummary });
    });
  };

  // Stage 3 actions
  const handleGenerateTts = async (opts: {
    provider: 'elevenlabs' | 'gemini';
    voiceId?: string;
    modelId?: string;
    voiceName?: string;
    voiceStyle?: string;
  }) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.generateTts(activeProject.id, {
        script: activeProject.script,
        ...opts,
      });
      syncUpdated(updated);
    });
  };

  // Auto-produce actions (Dashboard & Stage 2)
  const triggerAutoProduceWithBridge = async (projectId: string, opts: AutoProducePayload) => {
    let serverBridgeReady = false;
    let shouldUseBrowserBridge = false;
    let bridgeSettings = null as Awaited<ReturnType<typeof api.localBridgeStatus>>['settings'] | null;
    if (opts.renderTarget !== 'webgl_preview') {
      try {
        const srv = await api.localBridgeStatus();
        bridgeSettings = srv.settings;
        serverBridgeReady = Boolean(srv.probe.reachable && srv.serverPaired);
        if (srv.settings.autoRenderEnabled && !serverBridgeReady) {
          const br = await probeLocalBridgeFromBrowser(srv.settings.bridgeUrl, false);
          if (br.reachable && br.verifiedToken) {
            shouldUseBrowserBridge = true;
          }
        }
      } catch {
        // ignore probe failure; falls back cleanly to built-in WebGL when bridge is unavailable
      }
    }

    const resolvedTarget = resolveAutoProduceRenderTarget(
      opts.renderTarget,
      serverBridgeReady || shouldUseBrowserBridge
    );
    const deferToBrowserBridge = shouldUseBrowserBridge && resolvedTarget === 'blender';

    await api.autoProduce(projectId, {
      ...opts,
      renderTarget: resolvedTarget,
      deferRenderToClientBridge: deferToBrowserBridge,
    });
    const fresh = await api.getProject(projectId);
    syncUpdated(fresh);
    setActiveStage(6);

    if (deferToBrowserBridge && bridgeSettings) {
      const cfg = bridgeSettings;
      void (async () => {
        for (let i = 0; i < 180; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const latest = await api.getProject(projectId).catch(() => null);
          if (!latest) return;
          syncUpdated(latest);
          if (latest.render.state === 'failed' || latest.render.state === 'cancelled') return;
          if (latest.render.state === 'idle' && (latest.shotPlan?.shots?.length || 0) > 0) {
            await runBrowserMediatedLocalBlenderRender({
              projectId,
              config: {
                engine: cfg.engine,
                qualityPreset: cfg.qualityPreset,
                samples: cfg.samples,
                device: cfg.device,
                resolution: cfg.resolution,
              },
              bridgeUrl: cfg.bridgeUrl,
              onProjectUpdate: syncUpdated,
            }).catch((err) => {
              setErrorMsg(err instanceof Error ? err.message : String(err));
            });
            return;
          }
        }
      })();
    }
  };

  const handleAutoProduce = async (opts: AutoProducePayload) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      await triggerAutoProduceWithBridge(activeProject.id, opts);
    });
  };

  const handleAutoProduceFromDashboard = async (opts: AutoProducePayload) => {
    return withErrorBoundary(async () => {
      const words = opts.script.trim() ? opts.script.trim().split(/\s+/).length : 90;
      const targetDurationSec = Math.max(15, Math.min(90, Math.round(words / 3.1)));
      const created = await api.createProject({
        title: opts.title || 'Auto-Produced Short',
        genre: 'Custom Script',
        targetDurationSec,
        biome: opts.biome === 'auto' ? 'town_square' : opts.biome,
      });
      syncUpdated(created);
      try {
        await triggerAutoProduceWithBridge(created.id, opts);
      } catch (err) {
        // Keep created project open on Stage 2 with the pasted script so user doesn't lose their work
        const saved = await api.updateProject(created.id, { script: opts.script, stage: 2 });
        syncUpdated(saved);
        setActiveStage(2);
        throw err;
      }
    });
  };

  const handleUploadVoice = async (file: File) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.uploadVoice(activeProject.id, file);
      syncUpdated(updated);
    });
  };

  const handleMixAudio = async (
    musicEnabled: boolean,
    sfxEnabled: boolean,
    musicMood: ShotPlan['musicMood']
  ) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.mixAudio(activeProject.id, {
        musicEnabled,
        sfxEnabled,
        musicMood,
      });
      syncUpdated(updated);
    });
  };

  // Stage 4 actions
  const handleGenerateShotPlan = async (biome: EnvironmentBiome, musicMood: ShotPlan['musicMood']) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.generateShotPlan(activeProject.id, { biome, musicMood });
      syncUpdated(updated);
    });
  };

  const handleUpdateShotPlan = async (shotPlan: ShotPlan) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.updateProject(activeProject.id, { shotPlan });
      syncUpdated(updated);
    });
  };

  const handleRegenerateShot = async (shotIndex: number, instruction?: string) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.regenerateShot(activeProject.id, shotIndex, instruction);
      syncUpdated(updated);
    });
  };

  const handleSaveAgent = async (role: AgentRoleId, patch: Partial<AgentAssignment>) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.updateAgents(activeProject.id, { [role]: patch });
      syncUpdated(updated);
    });
  };

  const handleRunAgent = async (role: AgentRoleId, focusNote?: string) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.runAgent(activeProject.id, role, focusNote);
      syncUpdated(updated);
    });
  };

  // Stage 5 actions
  const handleGenerateContactSheet = async () => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.generateContactSheet(activeProject.id);
      syncUpdated(updated);
    });
  };

  // Stage 6 actions
  const handleStartRender = async (
    resolution: '1080x1920' | '540x960',
    allowInstrumental: boolean,
    renderMode: 'local_blender' | 'cloud' = 'local_blender'
  ) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      if (renderMode === 'local_blender') {
        let shouldUseBrowserBridge = false;
        let bridgeCfg: BlenderRenderConfig | null = null;
        let bridgeUrl = '';
        try {
          const srv = await api.localBridgeStatus();
          if (!(srv.probe.reachable && srv.serverPaired)) {
            const br = await probeLocalBridgeFromBrowser(srv.settings.bridgeUrl, false);
            if (br.reachable && br.verifiedToken) {
              shouldUseBrowserBridge = true;
              bridgeUrl = srv.settings.bridgeUrl;
              bridgeCfg = {
                engine: srv.settings.engine,
                qualityPreset: srv.settings.qualityPreset,
                samples: srv.settings.samples,
                device: srv.settings.device,
                resolution: srv.settings.resolution,
              };
            }
          }
        } catch {
          // Probe errors are handled by explicit server-side Blender error reporting
        }
        if (shouldUseBrowserBridge && bridgeCfg) {
          const updated = await runBrowserMediatedLocalBlenderRender({
            projectId: activeProject.id,
            config: bridgeCfg,
            bridgeUrl,
            onProjectUpdate: syncUpdated,
          });
          syncUpdated(updated);
          return;
        }
      }
      await api.startRender(activeProject.id, { resolution, allowInstrumental, renderMode });
      const fresh = await api.getProject(activeProject.id);
      syncUpdated(fresh);
    });
  };

  const handleResumeRender = async (allowInstrumental: boolean) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      await api.resumeRender(activeProject.id, allowInstrumental);
      const fresh = await api.getProject(activeProject.id);
      syncUpdated(fresh);
    });
  };

  const handleCancelRender = async () => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      await api.cancelRender(activeProject.id);
      const fresh = await api.getProject(activeProject.id);
      syncUpdated(fresh);
    });
  };

  const handleQueueBlenderRender = async (config: BlenderRenderConfig) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      await api.queueBlenderRender(activeProject.id, config);
      const fresh = await api.getProject(activeProject.id);
      syncUpdated(fresh);
    });
  };

  const handleImportBlenderRender = async (file: File) => {
    if (!activeProject) return false;
    return withErrorBoundary(async () => {
      const updated = await api.importBlenderRender(activeProject.id, file);
      syncUpdated(updated);
    });
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#F1F5F9] flex flex-col">
      <TopBar
        project={activeProject}
        activeStage={activeStage}
        onSelectStage={handleSelectStage}
        onBackHome={() => {
          setActiveProject(null);
          setErrorMsg(null);
        }}
        onNewProject={handleQuickNewProject}
        onOpenSettings={() => {
          setSettingsInitialTab('keys');
          setSettingsModalOpen(true);
        }}
      />

      <DesktopSettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onSettingsChanged={loadAll}
        initialTab={settingsInitialTab}
      />

      {/* Mobile Stage Tabs when inside a project */}
      {activeProject ? (
        <div className="md:hidden border-b border-white/[0.08] bg-[#13161E] px-3 py-2 grid grid-cols-3 gap-1.5">
          {STAGES.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => handleSelectStage(st.id)}
              className={`px-2 py-1.5 rounded text-[11px] font-medium whitespace-nowrap text-center transition-colors ${
                activeStage === st.id
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'bg-[#0B0D12] text-slate-300 border border-white/[0.06]'
              }`}
            >
              {st.id}. {st.label}
            </button>
          ))}
        </div>
      ) : null}

      {/* Global Error Banner */}
      {errorMsg ? (
        <div className="max-w-6xl w-full mx-auto px-4 lg:px-6 pt-4">
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-rose-300 hover:text-white shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : null}

      <main className="flex-1">
        {loading ? (
          <div className="max-w-6xl mx-auto px-6 py-20 text-center text-xs text-slate-400 font-mono">
            Loading AI Cartoon Shorts Studio...
          </div>
        ) : !activeProject ? (
          <ProjectDashboard
            projects={projects}
            geminiConfigured={geminiConfigured}
            elevenlabsConfigured={elevenlabsConfigured}
            elevenlabsVoices={elevenlabsVoices}
            onOpenProject={handleOpenProject}
            onCreateProject={handleCreateProject}
            onAutoProduceNew={handleAutoProduceFromDashboard}
            onDeleteProject={handleDeleteProject}
            onResetDemo={handleResetDemo}
          />
        ) : (
          <div className="max-w-6xl mx-auto px-4 lg:px-6 py-7">
            <ProductionPipelinePanel
              project={activeProject}
              onProjectUpdate={syncUpdated}
              onSelectStage={handleSelectStage}
              onError={setErrorMsg}
            />
            {activeStage === 1 ? (
              <StageIdeas
                project={activeProject}
                onGenerateIdeas={handleGenerateIdeas}
                onSelectIdea={handleSelectIdea}
              />
            ) : activeStage === 2 ? (
              <StageScript
                project={activeProject}
                elevenlabsConfigured={elevenlabsConfigured}
                elevenlabsVoices={elevenlabsVoices}
                onSaveScript={handleSaveScript}
                onRegenerateScript={handleRegenerateScript}
                onRunResearch={async (scriptText, force) => {
                  return withErrorBoundary(async () => {
                    const updated = await api.runResearch(activeProject.id, {
                      script: scriptText,
                      title: activeProject.title,
                      force,
                    });
                    syncUpdated(updated);
                  });
                }}
                onAutoProduce={handleAutoProduce}
              />
            ) : activeStage === 3 ? (
              <StageAudio
                project={activeProject}
                elevenlabsConfigured={elevenlabsConfigured}
                elevenlabsVoices={elevenlabsVoices}
                onGenerateTts={handleGenerateTts}
                onUploadVoice={handleUploadVoice}
                onMixAudio={handleMixAudio}
                onProjectUpdate={syncUpdated}
                onAdvance={() => handleSelectStage(4)}
              />
            ) : activeStage === 4 ? (
              <StageCastShots
                project={activeProject}
                onGenerateShotPlan={handleGenerateShotPlan}
                onUpdateShotPlan={handleUpdateShotPlan}
                onRegenerateShot={handleRegenerateShot}
                onSaveAgent={handleSaveAgent}
                onRunAgent={handleRunAgent}
                onProjectUpdate={syncUpdated}
                onAdvanceToPreview={() => handleSelectStage(5)}
              />
            ) : activeStage === 5 ? (
              <StagePreview
                project={activeProject}
                onGenerateContactSheet={handleGenerateContactSheet}
                onRegenerateShot={handleRegenerateShot}
                onProjectUpdate={syncUpdated}
                onAdvanceToExport={() => handleSelectStage(6)}
              />
            ) : (
              <StageExport
                project={activeProject}
                onStartRender={handleStartRender}
                onResumeRender={handleResumeRender}
                onQueueBlenderRender={handleQueueBlenderRender}
                onImportBlenderRender={handleImportBlenderRender}
                onCancelRender={handleCancelRender}
                onProjectUpdate={syncUpdated}
                onGoToAudio={() => handleSelectStage(3)}
                onGoToShots={() => handleSelectStage(4)}
                onRetryAutoProduce={(res) =>
                  handleAutoProduce({
                    title: activeProject.title,
                    script: activeProject.script,
                    provider: activeProject.audio.mode === 'elevenlabs' ? 'elevenlabs' : 'gemini',
                    elevenlabsVoiceId: activeProject.audio.elevenlabsVoiceId,
                    voiceName: activeProject.audio.voiceName,
                    voiceStyle: activeProject.audio.voiceStyle,
                    biome: 'auto',
                    musicMood: activeProject.audio.musicMood,
                    musicEnabled: activeProject.audio.musicEnabled,
                    sfxEnabled: activeProject.audio.sfxEnabled,
                    resolution: res,
                  })
                }
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
