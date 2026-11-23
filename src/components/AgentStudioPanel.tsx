import { useEffect, useState } from 'react';
import {
  BookOpen,
  Camera,
  ChevronDown,
  ChevronUp,
  Layers,
  Loader2,
  Mountain,
  Play,
  Users,
  Volume2,
} from 'lucide-react';
import {
  AGENT_ROLES_META,
  normalizeAgentAssignments,
  resolveDefaultTextureLightingSpec,
  resolvePlanArtDirection,
} from '../shared/agents';
import type {
  AgentAssignment,
  AgentRoleId,
  EnvironmentArtSpec,
  ProductionArtDirection,
  Project,
  RenderQualityProfile,
  TextureLightingSpec,
} from '../shared/types';

interface AgentStudioPanelProps {
  project: Project;
  onSaveAgent: (role: AgentRoleId, patch: Partial<AgentAssignment>) => Promise<boolean | void>;
  onRunAgent: (role: AgentRoleId, focusNote?: string) => Promise<boolean | void>;
  onUpdateArtDirection: (artDirection: ProductionArtDirection) => void;
}

const ROLE_ICON: Record<AgentRoleId, typeof Layers> = {
  texture: Layers,
  environment: Mountain,
  character: Users,
  cinematography: Camera,
  script: BookOpen,
  audio: Volume2,
};

const SURFACE_STYLES: { id: TextureLightingSpec['surfaceStyle']; label: string }[] = [
  { id: 'crisp_hd_toon', label: 'Crisp HD Toon' },
  { id: 'storybook_painted', label: 'Storybook Painted' },
  { id: 'weathered_natural', label: 'Weathered Natural' },
  { id: 'cinematic_film', label: 'Cinematic Film' },
];

const QUALITY_PROFILES: { id: RenderQualityProfile; label: string }[] = [
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'performance', label: 'Performance' },
];

const ATMOSPHERES: { id: EnvironmentArtSpec['atmosphere']; label: string }[] = [
  { id: 'crisp', label: 'Crisp Daylight' },
  { id: 'misty', label: 'Misty Depth' },
  { id: 'golden_haze', label: 'Golden Haze' },
  { id: 'dramatic', label: 'Dramatic Contrast' },
  { id: 'nocturne', label: 'Nocturne' },
];

export function AgentStudioPanel({
  project,
  onSaveAgent,
  onRunAgent,
  onUpdateArtDirection,
}: AgentStudioPanelProps) {
  const agents = normalizeAgentAssignments(project.agents);
  const [expanded, setExpanded] = useState(true);
  const [runningRole, setRunningRole] = useState<AgentRoleId | null>(null);
  const [draftNotes, setDraftNotes] = useState<Record<AgentRoleId, string>>(() => ({
    texture: agents.texture.focusNote,
    environment: agents.environment.focusNote,
    character: agents.character.focusNote,
    cinematography: agents.cinematography.focusNote,
    script: agents.script.focusNote,
    audio: agents.audio.focusNote,
  }));

  useEffect(() => {
    const norm = normalizeAgentAssignments(project.agents);
    setDraftNotes({
      texture: norm.texture.focusNote,
      environment: norm.environment.focusNote,
      character: norm.character.focusNote,
      cinematography: norm.cinematography.focusNote,
      script: norm.script.focusNote,
      audio: norm.audio.focusNote,
    });
  }, [project.id, project.agents]);

  const plan = project.shotPlan;
  const resolvedArt = resolvePlanArtDirection({
    biome: plan?.biome || 'town_square',
    artDirection: plan?.artDirection,
  });

  const activeCount = AGENT_ROLES_META.filter((m) => agents[m.role].enabled).length;

  const handleRun = async (role: AgentRoleId) => {
    setRunningRole(role);
    try {
      await onRunAgent(role, draftNotes[role]);
    } finally {
      setRunningRole(null);
    }
  };

  const updateTexture = (patch: Partial<TextureLightingSpec>) => {
    onUpdateArtDirection({
      ...resolvedArt,
      texture: { ...resolvedArt.texture, ...patch },
    });
  };

  const updateEnvironment = (patch: Partial<EnvironmentArtSpec>) => {
    onUpdateArtDirection({
      ...resolvedArt,
      environment: { ...resolvedArt.environment, ...patch },
    });
  };

  return (
    <section
      aria-label="Focused Specialist Agents"
      className="rounded-lg border border-white/[0.08] bg-[#13161E] overflow-hidden"
    >
      <div className="px-4 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 text-xs font-mono uppercase tracking-wider text-amber-400">
            <span>Specialist Production Team</span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-300 tabular-nums">{activeCount} / 6 Active</span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Each specialist focuses exclusively on one craft domain—texture shaders, 3D environment, cast generation, cinematography, script, or audio—without overwriting the others.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="px-3 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          {expanded ? <ChevronUp className="w-3.5 h-3.5 text-amber-400" /> : <ChevronDown className="w-3.5 h-3.5 text-amber-400" />}
          {expanded ? 'Hide Specialists' : 'Configure Specialists'}
        </button>
      </div>

      {expanded ? (
        <div className="divide-y divide-white/[0.08]">
          {/* 6 Specialist Agent Cards */}
          <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {AGENT_ROLES_META.map((meta) => {
              const Icon = ROLE_ICON[meta.role];
              const state = agents[meta.role];
              const isBusy = runningRole === meta.role;
              const requiresShots =
                meta.role !== 'script' && meta.role !== 'character'
                  ? !(plan?.shots?.length)
                  : meta.role === 'character'
                    ? !plan
                    : !project.script.trim() && !project.selectedIdea;

              const statusColor =
                state.status === 'error'
                  ? 'text-rose-400'
                  : state.status === 'ready'
                    ? 'text-emerald-400'
                    : isBusy || state.status === 'working'
                      ? 'text-amber-300'
                      : 'text-slate-500';

              const statusText = isBusy
                ? 'WORKING'
                : !state.enabled
                  ? 'LOCKED'
                  : state.status.toUpperCase();

              return (
                <div
                  key={meta.role}
                  data-agent-role={meta.role}
                  className={`rounded-lg border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                    state.enabled
                      ? 'border-white/[0.09] bg-[#0B0D12]'
                      : 'border-white/[0.05] bg-[#0B0D12]/60 opacity-75'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Icon className="w-4 h-4 text-amber-400 shrink-0" />
                          <h3 className="font-display text-sm font-semibold text-white truncate">
                            {meta.title}
                          </h3>
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-slate-400 flex items-center gap-1.5">
                          <span className="truncate">{meta.specialty}</span>
                          <span className="text-slate-600">·</span>
                          <span className={statusColor}>{statusText}</span>
                        </div>
                      </div>

                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer shrink-0 select-none">
                        <input
                          type="checkbox"
                          checked={state.enabled}
                          onChange={(e) => void onSaveAgent(meta.role, { enabled: e.target.checked })}
                          className="accent-amber-500"
                        />
                        <span>Active</span>
                      </label>
                    </div>

                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      {meta.focusDomain}
                    </p>

                    <div className="space-y-1">
                      <label
                        htmlFor={`agent-focus-${meta.role}`}
                        className="block text-[10px] font-mono uppercase tracking-wider text-slate-500"
                      >
                        Focus Directive
                      </label>
                      <textarea
                        id={`agent-focus-${meta.role}`}
                        rows={2}
                        value={draftNotes[meta.role]}
                        onChange={(e) =>
                          setDraftNotes((prev) => ({ ...prev, [meta.role]: e.target.value }))
                        }
                        onBlur={() => {
                          if (draftNotes[meta.role].trim() !== state.focusNote) {
                            void onSaveAgent(meta.role, { focusNote: draftNotes[meta.role] });
                          }
                        }}
                        className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-slate-200 leading-snug focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </div>

                  <div className="space-y-2 pt-1 border-t border-white/[0.06]">
                    {state.lastSummary ? (
                      <div
                        className={`text-[11px] leading-snug line-clamp-2 ${
                          state.status === 'error' ? 'text-rose-300' : 'text-slate-300'
                        }`}
                      >
                        {state.lastSummary}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 truncate">
                        Deliverable: {meta.deliverable}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono text-slate-500 truncate">
                        {state.updatedAt
                          ? `Ran ${new Date(state.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                          : 'Ready to specialize'}
                      </span>
                      <button
                        type="button"
                        disabled={isBusy || runningRole !== null || !state.enabled || requiresShots}
                        onClick={() => void handleRun(meta.role)}
                        title={
                          requiresShots
                            ? 'Generate a Shot Plan or draft script first'
                            : `Run ${meta.title}`
                        }
                        className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 text-amber-300 font-semibold text-[11px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Play className="w-3 h-3" />
                        )}
                        {isBusy ? 'Running...' : meta.actionLabel}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Direct Texture & Environment Controls Applied Live in 3D Engine */}
          {plan ? (
            <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-6 bg-[#0E1118]">
              {/* Texture & Lighting Controls */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-400" />
                    Texture & Lighting Shader Controls
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Render quality profile"
                      value={resolvedArt.texture.qualityProfile}
                      onChange={(e) => {
                        updateTexture({
                          qualityProfile: e.target.value as RenderQualityProfile,
                        });
                      }}
                      className="rounded bg-[#13161E] border border-white/[0.12] px-2.5 py-1 text-[11px] text-white"
                    >
                      {QUALITY_PROFILES.map((q) => (
                        <option key={q.id} value={q.id}>
                          Quality: {q.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Texture surface style preset"
                      value={resolvedArt.texture.surfaceStyle}
                      onChange={(e) => {
                        const nextStyle = e.target.value as TextureLightingSpec['surfaceStyle'];
                        updateTexture(resolveDefaultTextureLightingSpec(nextStyle));
                      }}
                      className="rounded bg-[#13161E] border border-white/[0.12] px-2.5 py-1 text-[11px] text-white"
                    >
                      {SURFACE_STYLES.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[11px]">
                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Key Light</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.keyLightIntensity.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Key Light"
                      min={0.6}
                      max={1.6}
                      step={0.05}
                      value={resolvedArt.texture.keyLightIntensity}
                      onChange={(e) => updateTexture({ keyLightIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Ambient</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.ambientIntensity.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ambient"
                      min={0.5}
                      max={1.6}
                      step={0.05}
                      value={resolvedArt.texture.ambientIntensity}
                      onChange={(e) => updateTexture({ ambientIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Rim Light</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.rimLightIntensity.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Rim Light"
                      min={0}
                      max={1.8}
                      step={0.05}
                      value={resolvedArt.texture.rimLightIntensity}
                      onChange={(e) => updateTexture({ rimLightIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Ambient Occlusion</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.aoIntensity.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ambient Occlusion"
                      min={0}
                      max={1.2}
                      step={0.05}
                      value={resolvedArt.texture.aoIntensity}
                      onChange={(e) => updateTexture({ aoIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Bloom</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.bloomIntensity.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Bloom"
                      min={0}
                      max={0.8}
                      step={0.05}
                      value={resolvedArt.texture.bloomIntensity}
                      onChange={(e) => updateTexture({ bloomIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Exposure</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.exposure.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Exposure"
                      min={0.75}
                      max={1.4}
                      step={0.02}
                      value={resolvedArt.texture.exposure}
                      onChange={(e) => updateTexture({ exposure: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Env Reflections</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.envIntensity.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Env Reflections"
                      min={0}
                      max={1.4}
                      step={0.05}
                      value={resolvedArt.texture.envIntensity}
                      onChange={(e) => updateTexture({ envIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Volumetric Shafts</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.volumetricIntensity.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Volumetric Shafts"
                      min={0}
                      max={1.0}
                      step={0.05}
                      value={resolvedArt.texture.volumetricIntensity}
                      onChange={(e) => updateTexture({ volumetricIntensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Micro Relief</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.microRelief.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Micro Relief"
                      min={0.4}
                      max={2.2}
                      step={0.05}
                      value={resolvedArt.texture.microRelief}
                      onChange={(e) => updateTexture({ microRelief: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Ink Weight</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.inkWeight.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ink Weight"
                      min={0.5}
                      max={1.6}
                      step={0.05}
                      value={resolvedArt.texture.inkWeight}
                      onChange={(e) => updateTexture({ inkWeight: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Specular Sheen</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.specularBoost.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Specular Sheen"
                      min={0.5}
                      max={1.8}
                      step={0.05}
                      value={resolvedArt.texture.specularBoost}
                      onChange={(e) => updateTexture({ specularBoost: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Fill Bounce</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.fillLightBoost.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Fill Bounce"
                      min={0.5}
                      max={1.6}
                      step={0.05}
                      value={resolvedArt.texture.fillLightBoost}
                      onChange={(e) => updateTexture({ fillLightBoost: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Shadow Blur</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.texture.shadowSoftness.toFixed(1)}px</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Shadow Blur"
                      min={0.8}
                      max={3.2}
                      step={0.1}
                      value={resolvedArt.texture.shadowSoftness}
                      onChange={(e) => updateTexture({ shadowSoftness: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Color Warmth</span>
                      <span className="text-amber-300 tabular-nums">
                        {resolvedArt.texture.warmthShift >= 0 ? '+' : ''}
                        {resolvedArt.texture.warmthShift.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Color Warmth"
                      min={-0.25}
                      max={0.25}
                      step={0.02}
                      value={resolvedArt.texture.warmthShift}
                      onChange={(e) => updateTexture({ warmthShift: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>
                </div>

                {resolvedArt.texture.lightingDiagnosis || resolvedArt.texture.paletteNotes ? (
                  <p className="text-[11px] text-slate-400 leading-snug pt-0.5">
                    {resolvedArt.texture.lightingDiagnosis || resolvedArt.texture.paletteNotes}
                  </p>
                ) : null}
              </div>

              {/* Environment Atmosphere Controls */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <Mountain className="w-3.5 h-3.5 text-amber-400" />
                    Environment Atmosphere & Sky Controls
                  </div>
                  <select
                    aria-label="Environment atmosphere preset"
                    value={resolvedArt.environment.atmosphere}
                    onChange={(e) =>
                      updateEnvironment({
                        atmosphere: e.target.value as EnvironmentArtSpec['atmosphere'],
                      })
                    }
                    className="rounded bg-[#13161E] border border-white/[0.12] px-2.5 py-1 text-[11px] text-white"
                  >
                    {ATMOSPHERES.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[11px]">
                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Fog Density</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.environment.fogDensity.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Fog Density"
                      min={0.4}
                      max={1.8}
                      step={0.05}
                      value={resolvedArt.environment.fogDensity}
                      onChange={(e) => updateEnvironment({ fogDensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Sky Saturation</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.environment.skySaturation.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Sky Saturation"
                      min={0.6}
                      max={1.4}
                      step={0.04}
                      value={resolvedArt.environment.skySaturation}
                      onChange={(e) => updateEnvironment({ skySaturation: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <div className="flex justify-between text-slate-400 font-mono">
                      <span>Cloud Cover</span>
                      <span className="text-amber-300 tabular-nums">{resolvedArt.environment.cloudDensity.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Cloud Cover"
                      min={0.2}
                      max={1.5}
                      step={0.05}
                      value={resolvedArt.environment.cloudDensity}
                      onChange={(e) => updateEnvironment({ cloudDensity: Number(e.target.value) })}
                      className="w-full accent-amber-500"
                    />
                  </label>
                </div>

                {resolvedArt.environment.stagingNotes ? (
                  <p className="text-[11px] text-slate-400 leading-snug pt-0.5">
                    {resolvedArt.environment.stagingNotes}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
