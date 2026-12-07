import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Unlock,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  ArtDirectionLock,
  CharacterOutfit,
  LookDevDeliverable,
  ProductionMode,
  Project,
} from '../shared/types';
import { CharacterPortrait } from './CharacterPortrait';
import { ResearchFactCheckPanel } from './ResearchFactCheckPanel';

interface ProductionPipelinePanelProps {
  project: Project;
  onProjectUpdate: (project: Project) => void;
  onSelectStage: (stage: number) => void;
  onError: (message: string | null) => void;
}

type PipelineStepId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

const PIPELINE_STEPS: { id: PipelineStepId; label: string; shortLabel: string }[] = [
  { id: 1, label: '1. Script Analysis', shortLabel: '1. Analysis' },
  { id: 2, label: '2. Research', shortLabel: '2. Research' },
  { id: 3, label: '3. Blueprint', shortLabel: '3. Blueprint' },
  { id: 4, label: '4. Art Lock', shortLabel: '4. Art Lock' },
  { id: 5, label: '5. Character Bible', shortLabel: '5. Characters' },
  { id: 6, label: '6. Crowd Scale', shortLabel: '6. Crowds' },
  { id: 7, label: '7. Prop Design', shortLabel: '7. Props' },
  { id: 8, label: '8. 3D Env', shortLabel: '8. 3D Env' },
  { id: 9, label: '9. Shot Staging', shortLabel: '9. Staging' },
  { id: 10, label: '10. Live 3D Render', shortLabel: '10. Preview' },
  { id: 11, label: '11. Final Export', shortLabel: '11. Export' },
];

type LookDevCategoryFilter = 'all' | LookDevDeliverable['category'];

const LOOKDEV_TABS: { id: LookDevCategoryFilter; label: string }[] = [
  { id: 'all', label: 'All Previews' },
  { id: 'character_design', label: 'Character Design' },
  { id: 'character_expression', label: 'Expressions' },
  { id: 'character_pose', label: 'Poses' },
  { id: 'prop_preview', label: '3D Props' },
  { id: 'environment_preview', label: '3D Environments' },
  { id: 'scene_lookdev', label: 'Scene Look-Dev' },
];

export function ProductionPipelinePanel({
  project,
  onProjectUpdate,
  onSelectStage,
  onError,
}: ProductionPipelinePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeStep, setActiveStep] = useState<PipelineStepId>(1);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [charInstruction, setCharInstruction] = useState<Record<string, string>>({});
  const [propInstruction, setPropInstruction] = useState<Record<string, string>>({});
  const [envInstruction, setEnvInstruction] = useState('');
  const [prodMode, setProdMode] = useState<ProductionMode>(project.productionMode || 'auto');
  const [lookDevFilter, setLookDevFilter] = useState<LookDevCategoryFilter>('all');
  const [rejectReason, setRejectReason] = useState('');
  const styleFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (project.productionMode) setProdMode(project.productionMode);
  }, [project.productionMode]);

  // Editable Art Direction Lock draft
  const [artDraft, setArtDraft] = useState<ArtDirectionLock>(() => ({
    locked: project.artDirectionLock?.locked ?? true,
    artStyle: project.artDirectionLock?.artStyle ?? 'toon_short',
    lineStyle: project.artDirectionLock?.lineStyle ?? 'Dark plum #241726 character ink contours and near-black #030303 world silhouette ink (3px at 1080w)',
    outlinePx: project.artDirectionLock?.outlinePx ?? 3,
    shadingMode: project.artDirectionLock?.shadingMode ?? 'two_tone_painted',
    paletteHex: project.artDirectionLock?.paletteHex ?? ['#241726', '#030303', '#385f8c', '#d97706', '#e7d7b8'],
    lightingStyle: project.artDirectionLock?.lightingStyle ?? 'Lit painted 3D sunlight key with cool fill, 0.93 face brightness, zero blush or eye highlights',
    proportionPreset: project.artDirectionLock?.proportionPreset ?? 'storybook_3_5_head',
    stylePrompt:
      project.artDirectionLock?.stylePrompt ??
      'Flat 2D cartoon character with ~0.94 bean head, ~3.5-head adults, ~0.055 stick limbs, dot hands, dark plum (#241726) ink, near-black (#030303) world ink, zero blush or eye highlights, and 0.93 face brightness.',
  }));

  useEffect(() => {
    if (project.artDirectionLock) {
      setArtDraft(project.artDirectionLock);
    }
  }, [project.artDirectionLock]);

  const runAction = async (key: string, fn: () => Promise<Project>) => {
    setBusyAction(key);
    onError(null);
    try {
      const updated = await fn();
      onProjectUpdate(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const stepCompleted = (id: PipelineStepId): boolean => {
    switch (id) {
      case 1:
        return Boolean(project.analysis);
      case 2:
        return Boolean(project.research);
      case 3:
        return Boolean(project.blueprint);
      case 4:
        return Boolean(project.artDirectionLock?.locked);
      case 5:
        return (project.characterBible?.length ?? 0) > 0;
      case 6:
        return (
          (project.analysis?.crowdRequirements?.length ?? 0) > 0 ||
          Boolean(project.shotPlan?.shots?.some((s) => (s.crowds?.length ?? 0) > 0))
        );
      case 7:
        return (project.propSpecs?.length ?? 0) > 0;
      case 8:
        return (project.environmentBlueprints?.length ?? 0) > 0;
      case 9:
        return (project.shotPlan?.shots?.length ?? 0) > 0;
      case 10:
        return Boolean(project.shotPlan?.shots?.length);
      case 11:
        return Boolean(project.render.hasVideo);
      default:
        return false;
    }
  };

  const completedCount = PIPELINE_STEPS.filter((s) => stepCompleted(s.id)).length;

  const selectStep = (step: PipelineStepId) => {
    if (activeStep === step && expanded) {
      setExpanded(false);
    } else {
      setActiveStep(step);
      setExpanded(true);
    }
  };

  const handleAnalyze = async () => {
    setActiveStep(1);
    setExpanded(true);
    await runAction('analyze', () =>
      api.analyzeScript(project.id, { script: project.script, title: project.title })
    );
  };

  const handleResearch = async () => {
    setActiveStep(2);
    setExpanded(true);
    await runAction('research', () =>
      api.runResearch(project.id, { script: project.script, title: project.title, force: true })
    );
  };

  const handleBlueprint = async () => {
    setActiveStep(3);
    setExpanded(true);
    await runAction('blueprint', () => api.buildBlueprint(project.id));
  };

  const handleSaveArtLock = async (overrideLocked?: boolean) => {
    const next =
      overrideLocked !== undefined ? { ...artDraft, locked: overrideLocked } : artDraft;
    setArtDraft(next);
    await runAction('artlock', () => api.updateArtLock(project.id, next));
  };

  const findCharacterOutfit = (charId: string): CharacterOutfit | undefined => {
    return project.shotPlan?.characters?.find((c) => c.id === charId)?.outfit;
  };

  const totalCrowdCountInShots = (project.shotPlan?.shots ?? []).reduce((maxCount, shot) => {
    const c = (shot.crowds ?? []).reduce((sum, f) => sum + (f.count || 0), 0);
    return Math.max(maxCount, c);
  }, 0);

  const handleModeChange = async (nextMode: ProductionMode) => {
    setProdMode(nextMode);
    await runAction('mode', () => api.updateProject(project.id, { productionMode: nextMode }));
  };

  const handleRunFullPipeline = async (resumeFromGate = false) => {
    await runAction(resumeFromGate ? 'pipeline-resume' : 'pipeline-run', async () => {
      const res = await api.runPipeline(project.id, {
        mode: prodMode,
        resumeFromGate,
      });
      return res.project;
    });
  };

  const handleStyleScreenshot = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setActiveStep(4);
    setExpanded(true);
    await runAction('style-bible', () => api.analyzeStyleBible(project.id, { file }));
  };

  const pausedGate = project.pipelineState?.pausedAtGate;
  const dirtyScenes = project.render.dirtyScenes || [];
  const spriteSheetsMap = project.spriteSheets || {};
  const lookDevItems = project.lookDev?.items || [];
  const filteredLookDev =
    lookDevFilter === 'all'
      ? lookDevItems
      : lookDevItems.filter((item) => item.category === lookDevFilter);

  return (
    <section
      aria-label="11-Step Production Pipeline"
      className="mb-6 rounded-lg border border-white/[0.08] bg-[#13161E] overflow-hidden"
    >
      {/* Top Pipeline Bar */}
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08]">
        <div className="flex items-center gap-2.5">
          <Compass className="w-4 h-4 text-amber-400 shrink-0" />
          <div>
            <div className="text-xs font-semibold text-slate-100 flex flex-wrap items-center gap-2">
              <span>Script-Aware Production Pipeline</span>
              <span className="text-[11px] font-mono tabular-nums text-amber-300">
                {completedCount}/11 Ready
              </span>
              {project.artDirectionLock?.locked ? (
                <span className="text-[11px] font-medium text-emerald-300 flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Art Locked
                </span>
              ) : null}
              {pausedGate ? (
                <span className="text-[11px] font-mono text-amber-300">
                  Gate Paused: {pausedGate}
                </span>
              ) : null}
            </div>
            <p className="text-[11px] text-slate-400">
              Blender Primary 3D Engine + Strictly 2D Sprite Characters · {prodMode === 'auto' ? 'Autonomous Full Run' : 'Director Review Gates'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded border border-white/[0.1] bg-[#0B0D12] p-0.5 text-[11px]">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleModeChange('auto')}
              className={`px-2 py-1 rounded font-medium whitespace-nowrap shrink-0 transition-colors ${
                prodMode === 'auto' ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              AUTO
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleModeChange('review')}
              className={`px-2 py-1 rounded font-medium whitespace-nowrap shrink-0 transition-colors ${
                prodMode === 'review' ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-white'
              }`}
            >
              REVIEW
            </button>
          </div>

          {pausedGate ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleRunFullPipeline(true)}
              className="px-2.5 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              Resume Gate
            </button>
          ) : null}

          <button
            type="button"
            disabled={busyAction !== null || !project.script.trim()}
            onClick={() => handleRunFullPipeline(false)}
            className="px-2.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {busyAction === 'pipeline-run' ? 'Running...' : 'Run 11-Stage Pipeline'}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleAnalyze}
            className="px-2.5 py-1.5 rounded bg-[#0B0D12] hover:bg-white/[0.06] border border-white/[0.1] text-[11px] font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            {busyAction === 'analyze' ? 'Analyzing...' : 'Analyze'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleResearch}
            className="px-2.5 py-1.5 rounded bg-[#0B0D12] hover:bg-white/[0.06] border border-white/[0.1] text-[11px] font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Search className="w-3.5 h-3.5 text-sky-400" />
            {busyAction === 'research' ? 'Researching...' : 'Research'}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleBlueprint}
            className="px-2.5 py-1.5 rounded bg-[#0B0D12] hover:bg-white/[0.06] border border-white/[0.1] text-[11px] font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Layers className="w-3.5 h-3.5 text-amber-400" />
            {busyAction === 'blueprint' ? 'Building...' : 'Blueprint'}
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="px-2.5 py-1.5 rounded bg-[#0B0D12] hover:bg-white/[0.06] border border-white/[0.1] text-[11px] font-medium text-slate-300 flex items-center gap-1 whitespace-nowrap shrink-0"
            aria-expanded={expanded}
          >
            {expanded ? (
              <>
                <span>Hide</span>
                <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                <span>Inspect</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* 11-Step Horizontal Step Strip */}
      <div className="px-3 py-2 bg-[#0E1118] border-b border-white/[0.06] flex items-center gap-1.5 overflow-x-auto">
        {PIPELINE_STEPS.map((st) => {
          const done = stepCompleted(st.id);
          const isActive = expanded && activeStep === st.id;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => selectStep(st.id)}
              className={`shrink-0 px-2.5 py-1.5 rounded-md text-[11px] font-medium border transition-colors flex items-center gap-1.5 ${
                isActive
                  ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                  : done
                    ? 'bg-slate-800/90 text-slate-200 border-emerald-500/30 hover:bg-slate-800'
                    : 'bg-[#13161E] text-slate-400 border-white/[0.06] hover:text-slate-200 hover:border-white/[0.14]'
              }`}
            >
              {done && !isActive ? (
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
              ) : null}
              <span>{st.shortLabel}</span>
            </button>
          );
        })}
      </div>

      {/* Expanded Step Details */}
      {expanded ? (
        <div className="p-4 bg-[#10131B]">
          {/* STEP 1: SCRIPT ANALYSIS */}
          {activeStep === 1 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">1. Script Analysis</h3>
                  <p className="text-xs text-slate-400">
                    Extracts era, region, lighting, weather, characters, crowds, props, vehicles, and structures before visual generation.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleAnalyze}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'analyze' ? 'animate-spin' : ''}`} />
                  Re-Analyze Script
                </button>
              </div>

              {!project.analysis ? (
                <div className="rounded-lg border border-dashed border-white/[0.12] p-5 text-center text-xs text-slate-400">
                  No script analysis yet. Click <span className="text-amber-300 font-medium">Analyze Script</span> to extract entities and era details.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Setting & Era</div>
                    <div className="text-slate-100 font-medium">
                      {project.analysis.eraLabel}
                      {project.analysis.periodYear ? ` (${project.analysis.periodYear})` : ''}
                    </div>
                    <div className="text-slate-300">Region: {project.analysis.countryRegion}</div>
                    <div className="text-slate-300">Biome: <span className="font-mono text-amber-300">{project.analysis.recommendedBiome}</span></div>
                    <div className="text-slate-400">
                      {project.analysis.timeOfDay} · {project.analysis.weather} · {project.analysis.mood}
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Characters ({project.analysis.characters.length})
                    </div>
                    <ul className="space-y-1">
                      {project.analysis.characters.map((c) => (
                        <li key={c.id} className="text-slate-200 flex items-center justify-between gap-2">
                          <span className="font-medium">{c.name}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                            {c.role} · {c.identityType}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Vehicles, Props & Structures</div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Vehicles:</span>{' '}
                      {project.analysis.vehicles.length ? project.analysis.vehicles.join(', ') : 'None detected'}
                    </div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Buildings:</span>{' '}
                      {project.analysis.buildings.length ? project.analysis.buildings.join(', ') : 'None detected'}
                    </div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Props:</span>{' '}
                      {project.analysis.keyProps.length ? project.analysis.keyProps.join(', ') : 'None detected'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* STEP 2: RESEARCH */}
          {activeStep === 2 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <span>2. Grounded Historical & Visual Research</span>
                    {project.research ? (
                      project.research.isGrounded ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                          Google Search Grounded
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300">
                          Procedural Fallback (Ungrounded)
                        </span>
                      )
                    ) : null}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Separates verified historical/reference facts from artistic interpretations. External links appear only from real Search grounding results.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleResearch}
                  className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Search className="w-3.5 h-3.5" />
                  {busyAction === 'research' ? 'Researching...' : 'Run Grounded Research'}
                </button>
              </div>

              {!project.research ? (
                <div className="rounded-lg border border-dashed border-white/[0.12] p-5 text-center text-xs text-slate-400">
                  No research report yet. Click <span className="text-sky-300 font-medium">Run Research</span> to compile era architecture, clothing, and lighting facts.
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                        Verified Facts ({project.research.verifiedFacts.length})
                      </div>
                      <ul className="space-y-1 text-slate-200 list-disc pl-4">
                        {project.research.verifiedFacts.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                        Artistic Interpretations ({project.research.artisticInterpretations.length})
                      </div>
                      <ul className="space-y-1 text-slate-200 list-disc pl-4">
                        {project.research.artisticInterpretations.map((note, idx) => (
                          <li key={idx}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1 text-slate-300">
                      <div><span className="text-slate-400 font-medium">Architecture:</span> {project.research.architectureNotes}</div>
                      <div><span className="text-slate-400 font-medium">Clothing:</span> {project.research.clothingNotes}</div>
                      <div><span className="text-slate-400 font-medium">Vehicles & Props:</span> {project.research.vehicleNotes} {project.research.propNotes}</div>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Grounding Citations ({project.research.groundingSources.length})
                      </div>
                      {project.research.groundingSources.length === 0 ? (
                        <p className="text-slate-400">
                          No external search URLs recorded (running offline/procedural historical baseline without fabricated citations).
                        </p>
                      ) : (
                        <ul className="space-y-1">
                          {project.research.groundingSources.map((src, i) => (
                            <li key={i}>
                              <a
                                href={src.uri}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sky-300 hover:text-sky-200 inline-flex items-center gap-1 underline"
                              >
                                <span>{src.title || src.uri}</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  <ResearchFactCheckPanel
                    project={project}
                    busy={busyAction === 'research'}
                    onRunFactCheck={handleResearch}
                  />
                </div>
              )}
            </div>
          ) : null}

          {/* STEP 3: PRODUCTION BLUEPRINT */}
          {activeStep === 3 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">3. Structured Production Blueprint</h3>
                  <p className="text-xs text-slate-400">
                    Binds script analysis and research into concrete scene geometry specs, practical lights, vehicles, and character bibles.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleBlueprint}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Layers className="w-3.5 h-3.5" />
                  {busyAction === 'blueprint' ? 'Rebuilding...' : 'Generate / Refresh Blueprint'}
                </button>
              </div>

              {!project.blueprint ? (
                <div className="rounded-lg border border-dashed border-white/[0.12] p-5 text-center text-xs text-slate-400">
                  No production blueprint built yet. Click <span className="text-amber-300 font-medium">Build Blueprint</span> to synchronize characters, props, and 3D environment plans.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Scene Specification</div>
                    <div className="text-white font-semibold">{project.blueprint.sceneInfo.title}</div>
                    <div className="text-slate-300">Era: {project.blueprint.sceneInfo.era}</div>
                    <div className="text-slate-300">Location: {project.blueprint.sceneInfo.location}</div>
                    <div className="text-slate-300">
                      Time: <span className="font-mono text-amber-300">{project.blueprint.sceneInfo.timeOfDay}</span> · Weather: {project.blueprint.sceneInfo.weather} · Mood: {project.blueprint.sceneInfo.mood}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Environment & Practical Lighting</div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Architecture:</span> {project.blueprint.environmentInfo.architectureStyle}
                    </div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Ground / Road:</span> {project.blueprint.environmentInfo.roadAndGroundType}
                    </div>
                    <div className="text-slate-300">
                      <span className="text-slate-400">Practical Lights:</span> {project.blueprint.environmentInfo.practicalLights.join(', ') || 'Natural sky/key'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* STEP 4: STYLE BIBLE & ART DIRECTION LOCK */}
          {activeStep === 4 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">4. Style Bible &amp; Global Art Direction Lock</h3>
                  <p className="text-xs text-slate-400">
                    Analyze a reference screenshot or choose a style preset to lock outline weight, contrast, shadow softness, proportions, and palette across 2D sprites and 3D Blender worlds.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={styleFileRef}
                    type="file"
                    accept="image/*"
                    onChange={handleStyleScreenshot}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => styleFileRef.current?.click()}
                    className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-amber-400" />
                    {busyAction === 'style-bible' ? 'Analyzing Screenshot...' : 'Upload Reference Screenshot'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleSaveArtLock(!artDraft.locked)}
                    className={`px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 border whitespace-nowrap ${
                      artDraft.locked
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                        : 'bg-[#0B0D12] text-slate-200 border-white/[0.1]'
                    }`}
                  >
                    {artDraft.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    {artDraft.locked ? 'Locked' : 'Unlocked'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleSaveArtLock()}
                    className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold whitespace-nowrap"
                  >
                    Save Art Lock
                  </button>
                </div>
              </div>

              {/* Style Presets + Active Style Bible Summary */}
              <div className="rounded border border-white/[0.08] bg-[#13161E] p-3.5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200">Multimodal Style Bible Presets</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'toon_short', label: 'Toon Short (Locked)' },
                        { id: 'storybook_warm', label: 'Storybook Warm' },
                        { id: 'crisp_cel', label: 'Crisp Cel' },
                        { id: 'noir_ink', label: 'Noir Ink' },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runAction(`style-${preset.id}`, () =>
                            api.analyzeStyleBible(project.id, { presetKey: preset.id })
                          )
                        }
                        className="px-2.5 py-1 rounded border border-white/[0.1] bg-[#0B0D12] hover:border-amber-400/50 text-[11px] text-slate-200 whitespace-nowrap"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                {project.styleBible ? (
                  <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-slate-200">{project.styleBible.summary}</div>
                      <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                        Source: {project.styleBible.source} · Outline: {project.styleBible.outlineWeightPx}px · Contrast: {project.styleBible.contrastLevel} · Shadow Softness: {project.styleBible.shadowSoftness}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {project.styleBible.paletteHex.map((hex) => (
                        <span
                          key={hex}
                          className="w-5 h-5 rounded border border-white/20"
                          style={{ backgroundColor: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-slate-400 text-[11px]">
                    Upload a screenshot reference or click a preset above to derive a locked Style Bible before baking sprites.
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <label className="block space-y-1">
                  <span className="text-slate-400">Art Style</span>
                  <select
                    value={artDraft.artStyle}
                    onChange={(e) =>
                      setArtDraft((prev) => ({
                        ...prev,
                        artStyle: e.target.value as ArtDirectionLock['artStyle'],
                      }))
                    }
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="toon_short">Toon Short (2D/3D Locked)</option>
                    <option value="2d_cartoon_storybook">2D Cartoon Storybook</option>
                    <option value="vintage_cel">Vintage Cel Animation</option>
                    <option value="noir_ink_cartoon">Noir Ink Cartoon</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400">Shading Mode</span>
                  <select
                    value={artDraft.shadingMode}
                    onChange={(e) =>
                      setArtDraft((prev) => ({
                        ...prev,
                        shadingMode: e.target.value as ArtDirectionLock['shadingMode'],
                      }))
                    }
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="two_tone_painted">Two-Tone Painted Cel</option>
                    <option value="flat_cel">Flat Crisp Cel</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400">Proportion Preset</span>
                  <select
                    value={artDraft.proportionPreset}
                    onChange={(e) =>
                      setArtDraft((prev) => ({
                        ...prev,
                        proportionPreset: e.target.value as ArtDirectionLock['proportionPreset'],
                      }))
                    }
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="storybook_3_5_head">Storybook (3.5-head)</option>
                    <option value="heroic_4_head">Heroic Toon (4-head)</option>
                    <option value="classic_toon">Classic Comic Toon</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <label className="block space-y-1">
                  <span className="text-slate-400">Outline Width (px)</span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    step={0.5}
                    value={artDraft.outlinePx}
                    onChange={(e) =>
                      setArtDraft((prev) => ({ ...prev, outlinePx: Number(e.target.value) || 3 }))
                    }
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200 font-mono tabular-nums"
                  />
                </label>
                <label className="block space-y-1 md:col-span-3">
                  <span className="text-slate-400">Line Style</span>
                  <input
                    type="text"
                    value={artDraft.lineStyle}
                    onChange={(e) => setArtDraft((prev) => ({ ...prev, lineStyle: e.target.value }))}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-slate-400">Global Style Prompt Injected Into Sprite Synthesis</span>
                <textarea
                  rows={2}
                  value={artDraft.stylePrompt}
                  onChange={(e) => setArtDraft((prev) => ({ ...prev, stylePrompt: e.target.value }))}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-slate-200"
                />
              </label>
            </div>
          ) : null}

          {/* STEP 5: CHARACTER BIBLE & 2D SPRITE SHEETS */}
          {activeStep === 5 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">5. 2D Character Bible &amp; Sprite Sheet Atlases</h3>
                  <p className="text-xs text-slate-400">
                    Strictly 2D character sprites only (never 3D character meshes). Bakes multi-pose, multi-expression RGBA sprite atlases for Blender billboard planes.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null || !(project.shotPlan?.characters?.length || project.characterBible?.length)}
                    onClick={() => runAction('bake-sprites', () => api.bakeSprites(project.id))}
                    className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    {busyAction === 'bake-sprites' ? 'Baking 2D Atlases...' : 'Bake 2D Sprite Sheets'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectStage(4)}
                    className="px-3 py-1.5 rounded bg-[#0B0D12] hover:bg-white/[0.06] border border-white/[0.1] text-xs text-slate-200 whitespace-nowrap"
                  >
                    Open Cast &amp; Shots
                  </button>
                </div>
              </div>

              {!project.characterBible || project.characterBible.length === 0 ? (
                <div className="rounded border border-dashed border-white/[0.12] p-5 text-center text-xs text-slate-400">
                  No character bible entries yet. Click <span className="text-amber-300 font-medium">Blueprint</span> or generate a Shot Plan in Stage 4.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {project.characterBible.map((entry) => {
                    const outfit = findCharacterOutfit(entry.characterId);
                    const regenBusy = busyAction === `regen-char-${entry.characterId}`;
                    const lockBusy = busyAction === `lock-char-${entry.characterId}`;
                    const sheetMeta = spriteSheetsMap[entry.characterId];
                    return (
                      <div
                        key={entry.characterId}
                        className="rounded border border-white/[0.08] bg-[#13161E] p-3 space-y-2.5"
                      >
                        <div className="flex gap-3 items-start">
                          <div className="w-20 h-28 rounded bg-[#0B0D12] border border-white/[0.08] flex items-center justify-center overflow-hidden shrink-0">
                            {entry.referenceImageUrl ? (
                              <img
                                src={entry.referenceImageUrl}
                                alt={entry.name}
                                className="w-full h-full object-contain"
                              />
                            ) : outfit ? (
                              <CharacterPortrait outfit={outfit} size={64} />
                            ) : (
                              <Users className="w-6 h-6 text-slate-500" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0 space-y-1.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-semibold text-white truncate">
                                {entry.name}{' '}
                                <span className="text-[11px] font-normal text-slate-400">({entry.role})</span>
                              </div>
                              <span
                                className={`text-[10px] font-mono ${
                                  entry.qcStatus === 'passed'
                                    ? 'text-emerald-300'
                                    : entry.qcStatus === 'warning'
                                      ? 'text-amber-300'
                                      : 'text-slate-400'
                                }`}
                              >
                                QC: {entry.qcStatus}
                              </span>
                            </div>

                            <div className="text-[11px] text-slate-400 line-clamp-2">{entry.canonicalPrompt}</div>

                            <div className="flex flex-wrap gap-2 text-[10px] font-mono text-slate-400">
                              <span>Views: {entry.views.join(', ')}</span>
                              <span>· Poses: {entry.poses.length}</span>
                              <span>· Expr: {entry.expressions.length}</span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              <input
                                type="text"
                                placeholder="Optional regen note..."
                                value={charInstruction[entry.characterId] || ''}
                                onChange={(e) =>
                                  setCharInstruction((prev) => ({
                                    ...prev,
                                    [entry.characterId]: e.target.value,
                                  }))
                                }
                                className="flex-1 min-w-[120px] rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1 text-[11px] text-slate-200"
                              />
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() =>
                                  runAction(`lock-char-${entry.characterId}`, () =>
                                    api.toggleCharacterLock(project.id, entry.characterId, !entry.locked)
                                  )
                                }
                                className={`px-2 py-1 rounded text-[11px] font-medium border flex items-center gap-1 ${
                                  entry.locked
                                    ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/30'
                                    : 'bg-[#0B0D12] text-slate-300 border-white/[0.08]'
                                }`}
                              >
                                {entry.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                                {lockBusy ? '...' : entry.locked ? 'Locked' : 'Lock'}
                              </button>
                              <button
                                type="button"
                                disabled={busyAction !== null || entry.locked}
                                onClick={() =>
                                  runAction(`regen-char-${entry.characterId}`, () =>
                                    api.regenerateCharacterBible(
                                      project.id,
                                      entry.characterId,
                                      charInstruction[entry.characterId]
                                    )
                                  )
                                }
                                title={entry.locked ? 'Unlock character to regenerate' : 'Regenerate 2D character identity'}
                                className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
                              >
                                <RefreshCw className={`w-3 h-3 ${regenBusy ? 'animate-spin' : ''}`} />
                                Regen
                              </button>
                            </div>
                          </div>
                        </div>

                        {sheetMeta ? (
                          <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                              <span className="text-emerald-300">
                                2D Billboard Atlas ({sheetMeta.cols}×{sheetMeta.rows} · {sheetMeta.width}×{sheetMeta.height}px)
                              </span>
                              <span>{sheetMeta.localFileName}</span>
                            </div>
                            <img
                              src={`${sheetMeta.sheetUrl}?v=${encodeURIComponent(sheetMeta.generatedAt)}`}
                              alt={`${entry.name} 2D sprite sheet`}
                              className="w-full h-24 object-contain rounded bg-[#0B0D12] border border-white/[0.08]"
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* STEP 6: CROWD & ARMY SCALE */}
          {activeStep === 6 ? (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">6. Crowd & Army Scale Planner (GPU Instanced 2D Sprites)</h3>
                  <p className="text-xs text-slate-400">
                    Removes legacy 24-unit limits. Renders synchronized armies, marching columns, and sidewalk crowds via GPU-instanced 2D sprite atlases.
                  </p>
                </div>
                {totalCrowdCountInShots > 0 ? (
                  <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 font-semibold">
                    Active Peak: {totalCrowdCountInShots} 2D Figures Instanced
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Script Crowd Requirements ({project.analysis?.crowdRequirements?.length ?? 0})
                  </div>
                  {(project.analysis?.crowdRequirements ?? []).length === 0 ? (
                    <p className="text-slate-400">No large crowd or army formations required by this script.</p>
                  ) : (
                    <ul className="space-y-2">
                      {project.analysis!.crowdRequirements.map((cr) => (
                        <li
                          key={cr.id}
                          className="rounded border border-white/[0.06] bg-[#0B0D12] p-2 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-semibold text-slate-100">{cr.label}</div>
                            <div className="text-[11px] text-slate-400">
                              Role: {cr.role} · Placement: {cr.placement} · Motion: {cr.movement}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono text-amber-300 font-semibold">{cr.recommendedCount} units</div>
                            <div className="text-[10px] text-slate-400 uppercase">{cr.scaleCategory}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Shot Plan Crowd Formations
                  </div>
                  {totalCrowdCountInShots === 0 ? (
                    <p className="text-slate-400">Generate a shot plan to populate per-shot GPU crowd formations.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {(project.shotPlan?.shots[0]?.crowds ?? []).map((cf, i) => (
                        <li
                          key={cf.id || i}
                          className="rounded border border-white/[0.06] bg-[#0B0D12] px-2.5 py-1.5 flex items-center justify-between"
                        >
                          <span className="text-slate-200 font-medium">{cf.label}</span>
                          <span className="font-mono text-emerald-300">
                            {cf.count} ({cf.side || 'center'})
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {/* STEP 7: PROP & VEHICLE DESIGN */}
          {activeStep === 7 ? (
            <div className="space-y-4 text-xs">
              <div>
                <h3 className="text-sm font-semibold text-white">7. Story 3D Models, Props &amp; Vehicles</h3>
                <p className="text-xs text-slate-400">
                  Synthesizes multi-part procedural 3D models harmonized to your Art Direction palette &amp; ink weight for large story items and vehicles, while keeping handheld items 2D.
                </p>
              </div>
              {!project.propSpecs || project.propSpecs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/[0.12] p-5 text-center text-slate-400">
                  No prop specs compiled yet. Run <span className="text-amber-300 font-medium">Build Blueprint</span> to generate 3D prop and vehicle models.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {project.propSpecs.map((prop) => {
                    const mSpec = prop.modelSpec;
                    const regenBusy = busyAction === `regen-prop-${prop.id}`;
                    const roleCounts = mSpec
                      ? {
                          primary: mSpec.parts.filter((pt) => pt.role === 'primary').length,
                          secondary: mSpec.parts.filter((pt) => pt.role === 'secondary').length,
                          accent: mSpec.parts.filter((pt) => pt.role === 'accent').length,
                        }
                      : null;
                    const partColors = mSpec
                      ? Array.from(new Set(mSpec.parts.map((pt) => pt.colorHex))).slice(0, 5)
                      : [];
                    return (
                      <div
                        key={prop.id}
                        className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 space-y-2 flex flex-col justify-between"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-100 flex items-center gap-1.5">
                              <Box className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              {prop.name}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                prop.representation === '3d_object'
                                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                  : 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                              }`}
                            >
                              {prop.representation === '3d_object'
                                ? mSpec
                                  ? `3D · ${mSpec.parts.length} parts`
                                  : '3D Object'
                                : '2D Sprite'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400">{prop.eraNotes}</div>
                          <div className="text-[11px] text-slate-300">{prop.visualDescription}</div>
                          {mSpec ? (
                            <div className="pt-1 space-y-1.5 border-t border-white/[0.06]">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-300 font-mono">
                                <span>
                                  {(mSpec.boundsHalfW * 2).toFixed(1)}×{(mSpec.boundsHalfD * 2).toFixed(1)}×
                                  {mSpec.boundsHeight.toFixed(1)}m
                                </span>
                                <span className="text-slate-400">
                                  P:{roleCounts?.primary} S:{roleCounts?.secondary} A:{roleCounts?.accent}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1">
                                  {partColors.map((hex) => (
                                    <span
                                      key={hex}
                                      className="w-3.5 h-3.5 rounded-sm border border-white/20"
                                      style={{ backgroundColor: hex }}
                                      title={hex}
                                    />
                                  ))}
                                </div>
                                <span className="text-[10px] text-amber-300/90 uppercase tracking-wide">
                                  {mSpec.category} · {mSpec.interaction}
                                </span>
                              </div>
                            </div>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5 pt-1">
                          <input
                            type="text"
                            placeholder="Material or shape note..."
                            value={propInstruction[prop.id] || ''}
                            onChange={(e) =>
                              setPropInstruction((prev) => ({
                                ...prev,
                                [prop.id]: e.target.value,
                              }))
                            }
                            className="flex-1 min-w-0 rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1 text-[11px] text-slate-200"
                          />
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              runAction(`regen-prop-${prop.id}`, () =>
                                api.regeneratePropModel(project.id, prop.id, propInstruction[prop.id])
                              )
                            }
                            title="Synthesize / refresh style-matched 3D model"
                            className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40 shrink-0"
                          >
                            <RefreshCw className={`w-3 h-3 ${regenBusy ? 'animate-spin' : ''}`} />
                            Regen 3D
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* STEP 8: 3D ENVIRONMENT BLUEPRINTS & 6-CATEGORY LOOK-DEV GALLERY */}
          {activeStep === 8 ? (
            <div className="space-y-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">8. 3D Environments &amp; Look-Development Gate</h3>
                  <p className="text-xs text-slate-400">
                    Inspect all 6 look-dev deliverables (character designs, expressions, poses, 3D props, 3D environments, and per-scene renders) before full Blender rendering.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction !== null || !project.shotPlan?.shots?.length}
                    onClick={() => runAction('lookdev-gen', () => api.generateLookDev(project.id))}
                    className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    {busyAction === 'lookdev-gen' ? 'Generating Look-Dev...' : 'Generate Look-Dev Bundle'}
                  </button>
                  <input
                    type="text"
                    placeholder="Setting cue (e.g. cozy bakery)..."
                    value={envInstruction}
                    onChange={(e) => setEnvInstruction(e.target.value)}
                    className="w-48 rounded bg-[#0B0D12] border border-white/[0.08] px-2.5 py-1.5 text-[11px] text-slate-200"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runAction('regen-env-0', () =>
                        api.regenerateEnvironmentBlueprint(project.id, 0, envInstruction)
                      )
                    }
                    className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.06] text-slate-200 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${busyAction === 'regen-env-0' ? 'animate-spin' : ''}`} />
                    Regen Env
                  </button>
                </div>
              </div>

              {/* Look-Dev Approval Bar */}
              <div className="rounded border border-white/[0.08] bg-[#13161E] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">Look-Dev Status:</span>
                    <span
                      className={`font-mono text-[11px] ${
                        project.lookDev?.status === 'approved'
                          ? 'text-emerald-300'
                          : project.lookDev?.status === 'rejected'
                            ? 'text-rose-300'
                            : 'text-amber-300'
                      }`}
                    >
                      {project.lookDev ? project.lookDev.status.toUpperCase() : 'NOT GENERATED'}
                    </span>
                  </div>
                  {project.lookDev ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Revision note if rejecting..."
                        className="w-44 rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1 text-[11px] text-slate-200"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runAction('lookdev-approve', () => api.approveLookDev(project.id, 'approve'))
                        }
                        className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px] flex items-center gap-1 whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Approve Look-Dev
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          runAction('lookdev-reject', () =>
                            api.approveLookDev(project.id, 'reject', rejectReason || 'Needs look revision')
                          )
                        }
                        className="px-2.5 py-1 rounded border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold text-[11px] flex items-center gap-1 whitespace-nowrap"
                      >
                        <XCircle className="w-3 h-3" />
                        Reject
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* 6 Category Tabs */}
                <div className="flex flex-wrap items-center gap-1">
                  {LOOKDEV_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setLookDevFilter(tab.id)}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                        lookDevFilter === tab.id
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'bg-[#0B0D12] text-slate-400 hover:text-white border border-white/[0.06]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {filteredLookDev.length === 0 ? (
                  <div className="py-5 text-center text-slate-400 border border-dashed border-white/[0.08] rounded">
                    {project.lookDev
                      ? 'No previews in this category.'
                      : 'Click "Generate Look-Dev Bundle" above after building a Shot Plan to inspect character sheets, props, environments, and per-scene renders.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {filteredLookDev.map((item) => {
                      const sceneApproved =
                        item.sceneIndex !== undefined &&
                        Boolean(project.lookDev?.approvedSceneIndices?.includes(item.sceneIndex));
                      return (
                        <div
                          key={item.id}
                          className="rounded border border-white/[0.08] bg-[#0B0D12] overflow-hidden flex flex-col"
                        >
                          <img
                            src={`${item.imageUrl}?v=${encodeURIComponent(item.generatedAt)}`}
                            alt={item.title}
                            className="w-full h-36 object-cover bg-black"
                          />
                          <div className="p-2.5 space-y-1.5 flex-1 flex flex-col justify-between">
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-100 truncate">{item.title}</span>
                                <span className="font-mono text-[10px] text-amber-300 shrink-0">
                                  {item.rendererLabel === 'blender'
                                    ? 'Blender Render'
                                    : item.rendererLabel === 'toon_2d_sheet'
                                      ? '2D Sprite Sheet'
                                      : 'WebGL Preview'}
                                </span>
                              </div>
                              {item.subtitle ? (
                                <div className="text-[11px] text-slate-400 truncate">{item.subtitle}</div>
                              ) : null}
                            </div>

                            {item.category === 'scene_lookdev' && item.sceneIndex !== undefined ? (
                              <div className="pt-1.5 border-t border-white/[0.06] flex items-center justify-between gap-2">
                                <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-200">
                                  <input
                                    type="checkbox"
                                    checked={sceneApproved}
                                    disabled={busyAction !== null}
                                    onChange={(e) =>
                                      runAction(`approve-scene-${item.sceneIndex}`, () =>
                                        api.approveScene(project.id, item.sceneIndex!, e.target.checked)
                                      )
                                    }
                                    className="accent-amber-500"
                                  />
                                  Approve Scene {item.sceneIndex + 1}
                                </label>
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() =>
                                    runAction(`regen-cached-${item.sceneIndex}`, () =>
                                      api.regenerateCachedScene(project.id, item.sceneIndex!)
                                    )
                                  }
                                  className="text-[10px] font-mono text-amber-300 hover:text-amber-200 underline whitespace-nowrap"
                                >
                                  Regen Scene
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {project.environmentBlueprints && project.environmentBlueprints.length > 0 ? (
                <div className="space-y-3">
                  {project.environmentBlueprints.map((env) => {
                    const ce = env.customEnvironment;
                    return (
                      <div
                        key={env.id}
                        className="rounded border border-white/[0.08] bg-[#13161E] p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-white">{env.title}</span>
                          <span className="font-mono text-[11px] text-amber-300">
                            {env.biome} · {env.timeOfDay} · {env.weather}
                          </span>
                        </div>
                        <div className="text-slate-300">{env.streetLayout}</div>
                        <div className="text-slate-400">
                          Structures: {env.structures.join(', ') || 'Default biome structures'}
                        </div>
                        {ce ? (
                          <div className="text-[11px] text-slate-400 font-mono">
                            Custom Stage: {ce.title} · {ce.settingType} · {ce.landmarks.length} landmarks
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* STEP 9: SHOT STAGING & MASTER TIMELINE */}
          {activeStep === 9 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-white">9. Scene Assembly &amp; Word-Anchored Shot Staging</h3>
                <p className="text-slate-400">
                  {project.shotPlan?.shots?.length
                    ? `${project.shotPlan.shots.length} shots staged in ${project.shotPlan.biome} (${project.shotPlan.totalFrames} frames @ ${project.shotPlan.fps}fps) · ${dirtyScenes.length} dirty scene(s).`
                    : 'No shots staged yet. Proceed to Stage 4 to generate the shot plan.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectStage(4)}
                className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Film className="w-3.5 h-3.5" />
                Open Stage 4: Cast &amp; Shots
              </button>
            </div>
          ) : null}

          {/* STEP 10: LIVE PREVIEW & DIRTY SCENE CACHE */}
          {activeStep === 10 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-white">10. Scene Cache, Selective Regen &amp; Live Preview</h3>
                <p className="text-slate-400">
                  {dirtyScenes.length > 0
                    ? `Detected edits in Scene(s) ${dirtyScenes.map((i) => i + 1).join(', ')}. Re-render only modified scenes without invalidating clean frames.`
                    : 'Inspect hybrid 2D characters & 3D environments with dynamic camera motion.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {dirtyScenes.length > 0 ? (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runAction('regen-dirty', () => api.regenerateCachedScene(project.id, dirtyScenes[0]))
                    }
                    className="px-3.5 py-2 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 font-semibold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'regen-dirty' ? 'animate-spin' : ''}`} />
                    Regenerate Dirty Scene(s)
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onSelectStage(5)}
                  className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  Open Stage 5: Live Preview
                </button>
              </div>
            </div>
          ) : null}

          {/* STEP 11: FINAL BLENDER EXPORT & QA */}
          {activeStep === 11 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <span>11. Primary Blender Render, Visual QA &amp; MP4 Export</span>
                  {project.qcReport && !project.qcReport.passed ? (
                    <span className="inline-flex items-center gap-1 text-amber-300 text-[11px]">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {project.qcReport.blockingErrorCount} QC issue(s)
                    </span>
                  ) : null}
                </h3>
                <p className="text-slate-400">
                  Render final frames via Primary Blender Engine, verify FFmpeg flicker &amp; lip-sync QA, and export mastered -14.0 LUFS MP4 + SRT.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectStage(6)}
                className="px-3.5 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Open Stage 6: Render &amp; Export
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
