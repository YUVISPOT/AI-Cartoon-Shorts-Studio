import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Box, Check, Eye, Image as ImageIcon, Loader2, Plus, RefreshCw, Sparkles, Trash2, Upload, Wand2, X } from 'lucide-react';
import { CHARACTER_CATALOG } from '../engine/cast';
import { resolveConsistentCharacterOutfit } from '../engine/characterAppearance';
import { normalizeGeneratedPropDimensions } from '../engine/generatedPropSchema';
import { placePropInShotSafely, recommendBiomeFromScript } from '../engine/sceneValidation';
import { placeObjectCollisionFree } from '../engine/worldModules';
import { api } from '../lib/api';
import type {
  AgentAssignment,
  AgentRoleId,
  ArmPoseId,
  CameraMovementType,
  CameraShotType,
  CharacterDef,
  CharacterRenderMode,
  EnvironmentBiome,
  ExpressionId,
  LightingEmotion,
  LightPresetId,
  ProceduralModelSpec,
  ProductionArtDirection,
  Project,
  PropSpec,
  SceneObjectKind,
  SfxCueKind,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
} from '../shared/types';
import { AgentStudioPanel } from './AgentStudioPanel';
import { CharacterPortrait } from './CharacterPortrait';
import { PropOrbitPreview } from './PropOrbitPreview';
import { ResearchFactCheckPanel } from './ResearchFactCheckPanel';

interface StageCastShotsProps {
  project: Project;
  onGenerateShotPlan: (biome: EnvironmentBiome, musicMood: ShotPlan['musicMood']) => Promise<boolean | void>;
  onUpdateShotPlan: (shotPlan: ShotPlan) => Promise<boolean | void>;
  onRegenerateShot: (shotIndex: number, instruction?: string) => Promise<boolean | void>;
  onSaveAgent: (role: AgentRoleId, patch: Partial<AgentAssignment>) => Promise<boolean | void>;
  onRunAgent: (role: AgentRoleId, focusNote?: string) => Promise<boolean | void>;
  onProjectUpdate?: (project: Project) => void;
  onAdvanceToPreview: () => void;
}

const BIOME_OPTIONS: { id: EnvironmentBiome; label: string }[] = [
  { id: 'mountain_village', label: 'Mountain Village & Ridge' },
  { id: 'town_square', label: 'Cobblestone Town Square' },
  { id: 'bridge_river', label: 'Wooden River Bridge' },
  { id: 'castle_cliff', label: 'Castle Courtyard' },
  { id: 'desert_dunes', label: 'Desert Dunes & Oasis' },
  { id: 'lab_workshop', label: 'Inventor Workshop' },
  { id: 'island_coast', label: 'Island Coastline & Sea' },
  { id: 'supermarket', label: '3D Supermarket Interior' },
  { id: 'highway_gas_station', label: '1994 Roadside Gas Station' },
  { id: 'historic_street', label: 'Historic City Boulevard' },
];

const LIGHT_OPTIONS: LightPresetId[] = ['day', 'morning', 'golden', 'night', 'memory'];
const SHOT_TYPE_OPTIONS: { id: CameraShotType | ''; label: string }[] = [
  { id: '', label: 'Auto (Director)' },
  { id: 'establishing', label: 'Establishing' },
  { id: 'wide', label: 'Wide' },
  { id: 'two_shot', label: 'Two-Shot' },
  { id: 'medium', label: 'Medium' },
  { id: 'ots', label: 'Over-the-Shoulder' },
  { id: 'closeup', label: 'Close-Up' },
  { id: 'extreme_closeup', label: 'Extreme Close-Up' },
  { id: 'low_angle', label: 'Low Angle' },
  { id: 'high_angle', label: 'High Angle' },
  { id: 'reaction', label: 'Reaction' },
  { id: 'tracking', label: 'Tracking Follow' },
];
const EMOTION_OPTIONS: LightingEmotion[] = [
  'neutral',
  'warm_joy',
  'suspense',
  'tension',
  'triumph',
  'mystery',
  'comedy',
  'shock',
];
const FUNCTIONAL_PROP_KINDS: { kind: SceneObjectKind; label: string; flicker?: boolean }[] = [
  { kind: 'shopping_cart', label: 'Shopping Cart' },
  { kind: 'shelf', label: 'Grocery Shelf' },
  { kind: 'checkout_counter', label: 'Checkout Counter' },
  { kind: 'gas_station', label: 'Gas Station' },
  { kind: 'fuel_pump', label: 'Fuel Pump' },
  { kind: 'car_sedan', label: 'Old Sedan' },
  { kind: 'police_car', label: 'Sheriff Cruiser' },
  { kind: 'streetlight', label: 'Flickering Streetlight', flicker: true },
  { kind: 'historic_building', label: 'Historic Building' },
  { kind: 'eiffel_tower', label: 'Eiffel Tower' },
  { kind: 'train', label: 'Vintage Train' },
  { kind: 'hotel_facade', label: 'Grand Hotel' },
  { kind: 'banner', label: 'Banner' },
  { kind: 'barricade', label: 'Barricade' },
  { kind: 'cart', label: 'Wooden Cart' },
  { kind: 'door', label: 'Door' },
  { kind: 'chair', label: 'Chair' },
  { kind: 'bench', label: 'Bench' },
  { kind: 'pickup_item', label: 'Pickup Item' },
];
const MOVE_OPTIONS: CameraMovementType[] = [
  'push_in',
  'pull_back',
  'pull_out',
  'dolly',
  'dolly_smooth',
  'pan',
  'pan_smooth',
  'pan_orbit',
  'tilt',
  'crane_down',
  'crane_up',
  'aerial_reveal',
  'track_side',
  'tracking',
  'whip_dramatic',
  'static',
];
const EXPR_OPTIONS: ExpressionId[] = [
  'neutral',
  'stern',
  'stubborn',
  'strain',
  'calm',
  'soft',
  'smile',
  'smile_closed',
  'grin',
  'laugh',
  'whistle',
  'mock',
  'sad',
  'worried',
  'nervous',
  'shock',
  'relief',
  'relief_open',
  'dazed',
  'pained',
  'squint',
];
const ARM_OPTIONS: ArmPoseId[] = ['hang', 'hip', 'belly', 'point', 'temple', 'up', 'pot', 'shoulder', 'chin', 'knee'];
type PropId = NonNullable<ShotActorPlacement['prop']>;
const PROP_OPTIONS: PropId[] = [
  'shako',
  'icecream',
  'hammer',
  'pot',
  'rifle',
  'musket',
  'shotgun',
  'pistol',
  'sword',
  'document',
  'quill',
];
const SFX_OPTIONS: SfxCueKind[] = [
  'whoosh',
  'rock_hit',
  'hammer_hit',
  'step_soft',
  'crack_sharp',
  'crash_big',
  'clay_break',
  'splash_big',
  'cuckoo',
  'bird_chirps',
  'crickets',
  'breeze',
  'tap',
  'clink',
  'ting',
  'hurrah',
  'applause',
];

export function StageCastShots({
  project,
  onGenerateShotPlan,
  onUpdateShotPlan,
  onRegenerateShot,
  onSaveAgent,
  onRunAgent,
  onProjectUpdate,
  onAdvanceToPreview,
}: StageCastShotsProps) {
  const plan = project.shotPlan;
  const inferredScriptBiome = project.script?.trim()
    ? recommendBiomeFromScript(project.script)
    : undefined;
  const resolvedBiome: EnvironmentBiome =
    (plan?.shots?.length ? plan.biome : undefined) ||
    project.analysis?.recommendedBiome ||
    inferredScriptBiome ||
    plan?.biome ||
    'town_square';
  const [biome, setBiome] = useState<EnvironmentBiome>(resolvedBiome);
  const [selectedShotIdx, setSelectedShotIdx] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [regeneratingShot, setRegeneratingShot] = useState(false);
  const [sceneInstruction, setSceneInstruction] = useState('');
  const [referenceChar, setReferenceChar] = useState<CharacterDef | null>(null);
  const [draftArt, setDraftArt] = useState<ProductionArtDirection | undefined>(plan?.artDirection);
  const [newPropName, setNewPropName] = useState('');
  const [newPropNotes, setNewPropNotes] = useState('');
  const [propBusyId, setPropBusyId] = useState<string | null>(null);
  const [propError, setPropError] = useState<string | null>(null);
  const [researchBusy, setResearchBusy] = useState(false);
  const [mediaBusy, setMediaBusy] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [refUploadMode, setRefUploadMode] = useState<'outfit' | 'person' | 'place'>('outfit');
  const [refUploadNotes, setRefUploadNotes] = useState('');
  const [propTextInput, setPropTextInput] = useState('');
  const [propTextKind, setPropTextKind] = useState<'newspaper' | 'document' | 'sign' | 'banner'>('newspaper');
  const artSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPlanRef = useRef(plan);
  latestPlanRef.current = plan;

  const characters = plan?.characters || [];
  const shots = plan?.shots || [];
  const activeShot: ShotSpec | undefined = shots[selectedShotIdx] || shots[0];

  const propAssets = useMemo(() => {
    const map = new Map<
      string,
      {
        propId: string;
        spec: ProceduralModelSpec;
        accepted: boolean;
        fallbackUsed: boolean;
        sourceModel?: string;
        eraNotes?: string;
      }
    >();
    const addEntry = (propId: string, spec?: ProceduralModelSpec, meta?: Partial<PropSpec>) => {
      if (!spec || !Array.isArray(spec.parts) || spec.parts.length === 0) return;
      const key = spec.id || propId;
      map.set(key, {
        propId: propId || spec.id,
        spec,
        accepted: Boolean(meta?.accepted ?? spec.accepted),
        fallbackUsed: Boolean(meta?.fallbackUsed ?? spec.fallbackUsed),
        sourceModel: meta?.sourceModel || spec.sourceModel,
        eraNotes: meta?.eraNotes || spec.eraNotes,
      });
    };
    for (const p of project.propSpecs || []) {
      if (p.modelSpec) addEntry(p.id, p.modelSpec, p);
    }
    for (const m of plan?.proceduralModels || []) {
      if (!map.has(m.id)) addEntry(m.id, m);
    }
    for (const s of shots) {
      for (const o of s.sceneObjects || []) {
        if ((o.kind === 'generated_prop' || o.kind === 'custom_3d') && o.modelSpec) {
          addEntry(o.assetId || o.modelId || o.modelSpec.id, o.modelSpec);
        }
      }
    }
    return Array.from(map.values());
  }, [project.propSpecs, plan?.proceduralModels, shots]);

  const handleGeneratePropAsset = async (nameOverride?: string) => {
    const targetName = (nameOverride ?? newPropName).trim();
    if (!targetName) return;
    setPropBusyId('__generate__');
    setPropError(null);
    try {
      const res = await api.generatePropModel(project.id, {
        name: targetName,
        description: newPropNotes.trim() || undefined,
        attachToShotIndex: shots.length > 0 ? selectedShotIdx : undefined,
      });
      onProjectUpdate?.(res.project);
      if (!nameOverride) {
        setNewPropName('');
        setNewPropNotes('');
      }
    } catch (err) {
      setPropError(err instanceof Error ? err.message : String(err));
    } finally {
      setPropBusyId(null);
    }
  };

  const handleAcceptPropAsset = async (propId: string) => {
    setPropBusyId(propId);
    setPropError(null);
    try {
      const updated = await api.acceptPropModel(project.id, propId);
      onProjectUpdate?.(updated);
    } catch (err) {
      setPropError(err instanceof Error ? err.message : String(err));
    } finally {
      setPropBusyId(null);
    }
  };

  const handleRegeneratePropAsset = async (propId: string, name: string, description?: string) => {
    setPropBusyId(propId);
    setPropError(null);
    try {
      const hasPropSpec = (project.propSpecs || []).some(
        (p) => p.id === propId || p.assetId === propId || p.modelSpec?.id === propId
      );
      if (hasPropSpec) {
        const updated = await api.regeneratePropModel(project.id, propId);
        onProjectUpdate?.(updated);
      } else {
        const res = await api.generatePropModel(project.id, {
          name,
          description,
          forceRegenerate: true,
        });
        onProjectUpdate?.(res.project);
      }
    } catch (err) {
      setPropError(err instanceof Error ? err.message : String(err));
    } finally {
      setPropBusyId(null);
    }
  };

  useEffect(() => {
    const scriptBiome = project.script?.trim() ? recommendBiomeFromScript(project.script) : undefined;
    setBiome(
      (plan?.shots?.length ? plan.biome : undefined) ||
        project.analysis?.recommendedBiome ||
        scriptBiome ||
        plan?.biome ||
        'town_square'
    );
  }, [project.id, project.script, plan?.biome, plan?.shots?.length, project.analysis?.recommendedBiome]);

  useEffect(() => {
    setDraftArt(plan?.artDirection);
  }, [project.id, plan?.artDirection]);

  useEffect(() => {
    setSelectedShotIdx(0);
    setSceneInstruction('');
  }, [project.id]);

  useEffect(() => {
    return () => {
      if (artSaveTimerRef.current) clearTimeout(artSaveTimerRef.current);
    };
  }, [project.id]);

  useEffect(() => {
    if (shots.length > 0 && selectedShotIdx >= shots.length) {
      setSelectedShotIdx(shots.length - 1);
    }
  }, [shots.length, selectedShotIdx]);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const ok = await onGenerateShotPlan(biome, project.audio.musicMood || plan?.musicMood || 'folk_march');
      if (ok !== false) setSelectedShotIdx(0);
    } finally {
      setGenerating(false);
    }
  };

  const handleRegenerateCurrentShot = async () => {
    if (!activeShot) return;
    setRegeneratingShot(true);
    try {
      const ok = await onRegenerateShot(selectedShotIdx, sceneInstruction.trim() || undefined);
      if (ok !== false) setSceneInstruction('');
    } finally {
      setRegeneratingShot(false);
    }
  };

  const updatePlan = (patch: Partial<ShotPlan>) => {
    if (!plan) return;
    if (artSaveTimerRef.current) {
      clearTimeout(artSaveTimerRef.current);
      artSaveTimerRef.current = null;
    }
    const baseArt = patch.artDirection ?? draftArt ?? plan.artDirection;
    void onUpdateShotPlan({
      ...plan,
      ...(baseArt ? { artDirection: baseArt } : {}),
      ...patch,
      usesMountainManDemo: false,
    });
  };

  const handleUpdateArtDirection = (nextArt: ProductionArtDirection) => {
    setDraftArt(nextArt);
    if (!plan) return;
    if (artSaveTimerRef.current) clearTimeout(artSaveTimerRef.current);
    artSaveTimerRef.current = setTimeout(() => {
      const currentPlan = latestPlanRef.current;
      if (!currentPlan) return;
      void onUpdateShotPlan({ ...currentPlan, artDirection: nextArt, usesMountainManDemo: false });
    }, 220);
  };

  const panelProject = useMemo<Project>(() => {
    if (!plan) return project;
    return {
      ...project,
      shotPlan: {
        ...plan,
        artDirection: draftArt ?? plan.artDirection,
      },
    };
  }, [project, plan, draftArt]);

  const addCharacter = () => {
    if (!plan) return;
    const tpl = CHARACTER_CATALOG[characters.length % CHARACTER_CATALOG.length];
    const newChar: CharacterDef = {
      id: `char_${Date.now().toString(36)}`,
      name: tpl.label.split('(')[0].trim(),
      role: 'Supporting',
      seed: (characters.length + 1) * 5,
      outfitKey: tpl.presetId,
      useExtendedBody: tpl.useExtendedBody,
      outfit: { ...tpl.outfit, presetId: tpl.presetId },
    };
    updatePlan({ characters: [...characters, newChar] });
  };

  const changeCharPreset = (charIdx: number, presetId: string) => {
    if (!plan) return;
    const tpl = CHARACTER_CATALOG.find((t) => t.presetId === presetId);
    if (!tpl) return;
    const next = characters.map((c, i) =>
      i === charIdx
        ? {
            ...c,
            outfitKey: tpl.presetId,
            useExtendedBody: tpl.useExtendedBody,
            outfit: { ...tpl.outfit, presetId: tpl.presetId },
          }
        : c
    );
    updatePlan({ characters: next });
  };

  const regenerateCharSeed = (charIdx: number) => {
    if (!plan) return;
    const next = characters.map((c, i) =>
      i === charIdx
        ? {
            ...c,
            seed: (c.seed * 17 + 13) % 997,
          }
        : c
    );
    updatePlan({ characters: next });
    if (referenceChar && referenceChar.id === characters[charIdx]?.id) {
      setReferenceChar(next[charIdx]);
    }
  };

  const patchShot = (idx: number, patch: Partial<ShotSpec>) => {
    if (!plan) return;
    const nextShots = plan.shots.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    updatePlan({ shots: nextShots });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 4: Cast, Environment & Shot Plan</h2>
          <p className="text-xs text-slate-400 mt-1">
            Select character designs, choose your 3D world biome, and let Gemini map every spoken phrase to animated camera & character choreography.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={biome}
            onChange={(e) => {
              const b = e.target.value as EnvironmentBiome;
              setBiome(b);
              updatePlan({ biome: b });
            }}
            className="rounded bg-[#13161E] border border-white/[0.12] px-3 py-2 text-xs text-white"
          >
            {BIOME_OPTIONS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating || !project.script.trim()}
            className="px-3.5 py-2 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-300 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {generating ? 'Planning Shots...' : shots.length ? 'Regenerate AI Shot Plan' : 'Generate AI Shot Plan'}
          </button>
          <button
            type="button"
            disabled={!shots.length}
            onClick={onAdvanceToPreview}
            className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            Preview 3D Animation
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Fact-Check & Visual Reference Pack (before Shot Plan runs) */}
      <ResearchFactCheckPanel
        project={project}
        compact={Boolean(shots.length)}
        busy={researchBusy}
        onRunFactCheck={async (force) => {
          setResearchBusy(true);
          try {
            const updated = await api.runResearch(project.id, {
              script: project.script,
              title: project.title,
              force,
            });
            onProjectUpdate?.(updated);
          } finally {
            setResearchBusy(false);
          }
        }}
      />

      {/* Specialist Agent Production Team */}
      <AgentStudioPanel
        project={panelProject}
        onSaveAgent={onSaveAgent}
        onRunAgent={onRunAgent}
        onUpdateArtDirection={handleUpdateArtDirection}
      />

      {/* Character Roster */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold uppercase tracking-wider text-slate-400">
            Character Cast ({characters.length})
          </h3>
          <button
            type="button"
            onClick={addCharacter}
            className="px-3 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" />
            Add Character
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {characters.map((ch, idx) => (
            <div key={ch.id} className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3 flex gap-3 items-center">
              <button
                type="button"
                onClick={() => setReferenceChar(ch)}
                title="Click to view full reference sheet"
                className="relative group rounded bg-[#0B0D12] border border-white/[0.06] p-1.5 flex items-center justify-center hover:border-amber-400/50 transition-colors"
              >
                <CharacterPortrait outfit={resolveConsistentCharacterOutfit(ch)} seed={ch.seed} expression="calm" size={56} />
                <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded">
                  <Eye className="w-4 h-4 text-amber-300" />
                </div>
              </button>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <input
                    type="text"
                    value={ch.name}
                    onChange={(e) => {
                      if (!plan) return;
                      const next = characters.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c));
                      updatePlan({ characters: next });
                    }}
                    className="w-full bg-transparent text-xs font-semibold text-white border-b border-transparent focus:border-amber-400 focus:outline-none truncate"
                  />
                  <span className="px-1.5 py-0.5 rounded text-[9px] uppercase font-mono font-bold tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/25 shrink-0">
                    {ch.outfit.species || 'human'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="truncate">{ch.role}</span>
                  <button
                    type="button"
                    onClick={() => regenerateCharSeed(idx)}
                    title="Regenerate this character's seed & features"
                    className="p-1 hover:text-amber-400 transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                </div>
                <select
                  value={ch.outfitKey}
                  onChange={(e) => changeCharPreset(idx, e.target.value)}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2 py-1 text-[11px] text-slate-200"
                >
                  {CHARACTER_CATALOG.map((t) => (
                    <option key={t.presetId} value={t.presetId}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`${ch.name} render mode`}
                  value={ch.characterRenderMode || ''}
                  onChange={(e) => {
                    if (!plan) return;
                    const val = e.target.value as CharacterRenderMode | '';
                    const next = characters.map((c, i) =>
                      i === idx ? { ...c, characterRenderMode: val || undefined } : c
                    );
                    updatePlan({ characters: next });
                  }}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1 text-[10px] text-slate-300"
                >
                  <option value="">Renderer: Plan Default</option>
                  <option value="vector">Renderer: Vector Toon Actor</option>
                  <option value="sprite">
                    {ch.modelImageUrl ? 'Renderer: Sprite Mode (Static Image)' : 'Renderer: Sprite Mode (Needs Model)'}
                  </option>
                </select>
                <div className="flex items-center justify-between gap-1.5 pt-0.5">
                  <label
                    className="flex-1 cursor-pointer px-2 py-1 rounded border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-[10px] font-medium text-amber-200 flex items-center justify-center gap-1"
                    title="Upload a photo to restyle into cartoon_reference & extract vector actor outfit"
                  >
                    {mediaBusy === `ref:${ch.id}` ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Upload className="w-3 h-3" />
                    )}
                    <span>{mediaBusy === `ref:${ch.id}` ? 'Restyling...' : 'Photo → Outfit'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      aria-label={`Upload reference photo for ${ch.name}`}
                      disabled={mediaBusy !== null}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        setMediaBusy(`ref:${ch.id}`);
                        setMediaError(null);
                        try {
                          const res = await api.editCharacterReferencePhoto(project.id, file, {
                            characterId: ch.id,
                            mode: refUploadMode,
                            notes: refUploadNotes || undefined,
                          });
                          onProjectUpdate?.(res.project);
                        } catch (err) {
                          setMediaError(err instanceof Error ? err.message : String(err));
                        } finally {
                          setMediaBusy(null);
                        }
                      }}
                      className="sr-only"
                    />
                  </label>
                  {ch.cartoonReferenceUrl ? (
                    <button
                      type="button"
                      onClick={() => setReferenceChar(ch)}
                      className="px-1.5 py-1 rounded border border-emerald-500/30 bg-emerald-500/10 text-[9px] font-mono text-emerald-300"
                    >
                      Ref
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>

        {mediaError ? (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {mediaError}
          </div>
        ) : null}

        {/* Character Reference Sheet Modal */}
        {referenceChar && (() => {
          const modalChar = characters.find((c) => c.id === referenceChar.id) || referenceChar;
          return (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-lg rounded-xl border border-white/[0.15] bg-[#13161E] p-6 space-y-5 shadow-2xl">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-display text-base font-bold text-white">{modalChar.name}</h4>
                    <span className="px-2 py-0.5 rounded text-[10px] uppercase font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      {modalChar.outfit.species || 'human'} · vector
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">Role: {modalChar.role} · ID: {modalChar.id}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setReferenceChar(null)}
                  className="p-1.5 rounded-lg border border-white/[0.08] text-slate-400 hover:text-white hover:bg-white/[0.05]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className={`grid grid-cols-1 ${(modalChar.cartoonReferenceUrl || modalChar.modelImageUrl) ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4`}>
                <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-4 flex flex-col items-center gap-2">
                  <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">Front View</div>
                  <CharacterPortrait outfit={resolveConsistentCharacterOutfit(modalChar)} seed={modalChar.seed} expression="calm" size={110} view="front" />
                </div>
                <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-4 flex flex-col items-center gap-2">
                  <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">Profile / Side View</div>
                  <CharacterPortrait outfit={resolveConsistentCharacterOutfit(modalChar)} seed={modalChar.seed} expression="calm" size={110} view="side" />
                </div>
                {(modalChar.cartoonReferenceUrl || modalChar.modelImageUrl) ? (
                  <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-4 flex flex-col items-center gap-2">
                    <div className="text-[11px] font-mono text-amber-300/90 uppercase tracking-wider">
                      {modalChar.cartoonReferenceUrl ? 'Cartoon Reference' : 'AI Identity Reference'}
                    </div>
                    <img
                      src={modalChar.cartoonReferenceUrl || modalChar.modelImageUrl}
                      alt={`${modalChar.name} cartoon reference`}
                      className="h-[110px] w-auto object-contain rounded bg-white/95 p-1"
                    />
                  </div>
                ) : null}
              </div>

              <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-3 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono text-[11px] text-slate-400">PERSISTENT VECTOR ACTOR PALETTE</div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Reference upload mode"
                      value={refUploadMode}
                      onChange={(e) => setRefUploadMode(e.target.value as 'outfit' | 'person' | 'place')}
                      className="rounded bg-[#13161E] border border-white/[0.12] px-2 py-1 text-[10px] text-slate-200"
                    >
                      <option value="outfit">Outfit Photo</option>
                      <option value="person">Person Photo</option>
                      <option value="place">Place Style</option>
                    </select>
                    <label className="cursor-pointer px-2.5 py-1 rounded bg-amber-500/20 border border-amber-500/40 hover:bg-amber-500/30 text-[10px] font-semibold text-amber-200 flex items-center gap-1">
                      <Upload className="w-3 h-3" />
                      Upload Photo
                      <input
                        type="file"
                        accept="image/*"
                        disabled={mediaBusy !== null}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          setMediaBusy(`ref:${modalChar.id}`);
                          setMediaError(null);
                          try {
                            const res = await api.editCharacterReferencePhoto(project.id, file, {
                              characterId: modalChar.id,
                              mode: refUploadMode,
                              notes: refUploadNotes || undefined,
                            });
                            onProjectUpdate?.(res.project);
                          } catch (err) {
                            setMediaError(err instanceof Error ? err.message : String(err));
                          } finally {
                            setMediaBusy(null);
                          }
                        }}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>
                <input
                  type="text"
                  value={refUploadNotes}
                  onChange={(e) => setRefUploadNotes(e.target.value)}
                  placeholder="Optional clothing notes (e.g. navy coat, beret, round glasses)..."
                  className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2.5 py-1 text-[11px] text-white placeholder:text-slate-600"
                />
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="text-slate-500">Skin/Fur: </span>
                    <span className="font-mono text-slate-200">{resolveConsistentCharacterOutfit(modalChar).skin || 'default'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Jacket/Top: </span>
                    <span className="font-mono text-slate-200">{resolveConsistentCharacterOutfit(modalChar).jacket || resolveConsistentCharacterOutfit(modalChar).top || 'none'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Hat/Hair: </span>
                    <span className="font-mono text-slate-200">{resolveConsistentCharacterOutfit(modalChar).hat || 'none'}</span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const idx = characters.findIndex((c) => c.id === modalChar.id);
                    if (idx >= 0) regenerateCharSeed(idx);
                  }}
                  className="px-3.5 py-2 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
                  Reroll Variations
                </button>
                <button
                  type="button"
                  onClick={() => setReferenceChar(null)}
                  className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
          );
        })()}
      </section>

      {/* Declarative 3D Props & Landmarks with Interactive Orbit Preview */}
      <section className="space-y-3" aria-label="Generated 3D Props and Landmarks">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold uppercase tracking-wider text-slate-400">
              3D Prop &amp; Landmark Assets ({propAssets.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              Declarative Three.js primitives (up to 60 parts) cached by prompt hash. Drag any preview to orbit, accept, or regenerate.
            </p>
          </div>
          <div className="text-[11px] font-mono text-slate-400">
            AI Call Budget: {project.geminiBudgets?.propGenCalls ?? 0}/{project.geminiBudgets?.propGenLimit ?? 20}
          </div>
        </div>

        <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3.5 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div className="sm:col-span-4 space-y-1">
              <label htmlFor="prop-gen-name" className="block text-[11px] text-slate-400">
                Prop or Landmark Name
              </label>
              <input
                id="prop-gen-name"
                type="text"
                value={newPropName}
                onChange={(e) => setNewPropName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newPropName.trim()) {
                    e.preventDefault();
                    void handleGeneratePropAsset();
                  }
                }}
                placeholder="e.g. Eiffel Tower, Guillotine, Printing Press..."
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="sm:col-span-5 space-y-1">
              <label htmlFor="prop-gen-notes" className="block text-[11px] text-slate-400">
                Era / Visual Details (Optional)
              </label>
              <input
                id="prop-gen-notes"
                type="text"
                value={newPropNotes}
                onChange={(e) => setNewPropNotes(e.target.value)}
                placeholder="e.g. 1925 wrought iron, brass gears, ink outline..."
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="sm:col-span-3 flex items-center gap-2">
              <button
                type="button"
                disabled={!newPropName.trim() || propBusyId === '__generate__'}
                onClick={() => void handleGeneratePropAsset()}
                className="w-full px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5"
              >
                {propBusyId === '__generate__' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Box className="w-3.5 h-3.5" />
                )}
                {propBusyId === '__generate__' ? 'Generating...' : 'Generate 3D Prop'}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-500">Quick try:</span>
            {['Eiffel Tower', 'Victorian Printing Press', '18th-Century Guillotine'].map((sample) => (
              <button
                key={sample}
                type="button"
                disabled={propBusyId !== null}
                onClick={() => void handleGeneratePropAsset(sample)}
                className="px-2 py-0.5 rounded border border-white/[0.1] bg-[#0B0D12] hover:border-amber-400/50 text-slate-300"
              >
                + {sample}
              </button>
            ))}
          </div>
          {propError ? (
            <div className="text-xs text-rose-400">{propError}</div>
          ) : null}
        </div>

        {propAssets.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {propAssets.map((item) => {
              const isBusy = propBusyId === item.propId;
              return (
                <div
                  key={item.spec.id}
                  data-testid="generated-prop-card"
                  className="rounded-lg border border-white/[0.08] bg-[#13161E] p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="text-xs font-semibold text-white truncate">{item.spec.name}</h4>
                      <div className="text-[10px] font-mono text-slate-400 truncate">
                        {item.spec.parts.length} primitives · {item.spec.boundsHeight.toFixed(1)}m tall ·{' '}
                        {item.fallbackUsed ? 'procedural fallback' : item.sourceModel || 'declarative 3D'}
                      </div>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 border ${
                        item.accepted
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-white/[0.05] text-slate-300 border-white/[0.1]'
                      }`}
                    >
                      {item.accepted ? 'Accepted' : 'Draft'}
                    </span>
                  </div>

                  <PropOrbitPreview spec={item.spec} height={200} />

                  <p className="text-[11px] text-slate-400 line-clamp-2">{item.spec.description}</p>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      aria-label={`Accept ${item.spec.name}`}
                      disabled={isBusy || item.accepted}
                      onClick={() => void handleAcceptPropAsset(item.propId)}
                      className={`px-2.5 py-1.5 rounded text-[11px] font-semibold flex items-center gap-1 border transition-colors ${
                        item.accepted
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 cursor-default'
                          : 'border-emerald-500/40 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                      {item.accepted ? 'Accepted' : 'Accept'}
                    </button>

                    <button
                      type="button"
                      aria-label={`Regenerate ${item.spec.name}`}
                      disabled={isBusy}
                      onClick={() =>
                        void handleRegeneratePropAsset(item.propId, item.spec.name, item.spec.description)
                      }
                      className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:border-amber-400/50 text-[11px] font-medium text-slate-200 flex items-center gap-1"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
                      ) : (
                        <RefreshCw className="w-3 h-3 text-amber-400" />
                      )}
                      Regenerate
                    </button>

                    {activeShot ? (
                      <button
                        type="button"
                        aria-label={`Add ${item.spec.name} to shot ${activeShot.index + 1}`}
                        onClick={() => {
                          const existing = activeShot.sceneObjects || [];
                          const anchor = activeShot.actors[0];
                          const normalizedSpec = normalizeGeneratedPropDimensions(item.spec, {
                            maxParts: item.spec.parts.length > 12 ? 60 : 12,
                            minParts: 1,
                          });
                          const candidate = {
                            id: `${normalizedSpec.id}_s${activeShot.index}_${existing.length}`,
                            kind: 'generated_prop' as SceneObjectKind,
                            label: normalizedSpec.name,
                            assetId: normalizedSpec.id,
                            modelId: normalizedSpec.id,
                            modelSpec: normalizedSpec,
                            x: (anchor?.x ?? activeShot.camStartLook[0]) + 1.8,
                            z: (anchor?.z ?? activeShot.camStartLook[2]) - 1.2,
                            scale: 1,
                          };
                          const placed = placePropInShotSafely(
                            candidate,
                            activeShot,
                            existing,
                            plan?.biome || activeShot.environment,
                            plan?.characters || []
                          );
                          patchShot(selectedShotIdx, { sceneObjects: [...existing, placed] });
                        }}
                        className="px-2.5 py-1.5 rounded border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium text-amber-200 flex items-center gap-1 ml-auto"
                      >
                        <Plus className="w-3 h-3" />
                        Add to Shot
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-white/[0.1] p-5 text-center text-xs text-slate-500">
            No custom 3D props generated for this project yet. Enter a prop or landmark above to build and orbit-preview it in Three.js.
          </div>
        )}
      </section>

      {/* Shots List + Shot Inspector */}
      {shots.length > 0 ? (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Shot Sequence */}
          <div className="lg:col-span-5 rounded-lg border border-white/[0.08] bg-[#13161E] overflow-hidden flex flex-col max-h-[600px]">
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between text-xs">
              <span className="font-display font-semibold text-white">Shot Breakdown ({shots.length})</span>
              <span className="font-mono text-slate-400 tabular-nums">
                {plan?.totalFrames} frames · {((plan?.totalFrames || 0) / (plan?.fps || 30)).toFixed(1)}s
              </span>
            </div>
            <div className="overflow-y-auto divide-y divide-white/[0.06]">
              {shots.map((s, idx) => {
                const durSec = ((s.endFrame - s.startFrame) / (plan?.fps || 30)).toFixed(2);
                const selected = idx === selectedShotIdx;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedShotIdx(idx)}
                    className={`w-full text-left px-4 py-3 transition-colors space-y-1 ${
                      selected ? 'bg-amber-500/[0.1] border-l-2 border-amber-400' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                      <span className="text-amber-400">
                        SHOT {idx + 1} · {s.lighting.toUpperCase()}
                      </span>
                      <span className="tabular-nums">
                        {s.startFrame}..{s.endFrame} ({durSec}s)
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-white truncate">{s.title}</div>
                    <div className="text-[11px] text-slate-400 line-clamp-1">{s.narration}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Shot Editor */}
          {activeShot ? (
            <div className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
              <div className="border-b border-white/[0.08] pb-3 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="w-full min-w-0">
                    <div className="text-[11px] font-mono text-amber-400">
                      SHOT {selectedShotIdx + 1} · FRAMES {activeShot.startFrame}–{activeShot.endFrame}
                    </div>
                    <input
                      type="text"
                      value={activeShot.title}
                      onChange={(e) => patchShot(selectedShotIdx, { title: e.target.value })}
                      className="font-display text-base font-semibold text-white bg-transparent border-b border-transparent focus:border-amber-400 focus:outline-none mt-0.5 w-full"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleRegenerateCurrentShot}
                    disabled={regeneratingShot}
                    className="px-3 py-1.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-300 font-semibold text-[11px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {regeneratingShot ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                    {regeneratingShot ? 'Regenerating Scene...' : 'Regenerate This Scene'}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={sceneInstruction}
                    onChange={(e) => setSceneInstruction(e.target.value)}
                    placeholder="Optional direction for this scene only (e.g. dramatic low angle, shock expression)..."
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Scene & Visual Description</label>
                <textarea
                  rows={2}
                  value={activeShot.sceneDescription}
                  onChange={(e) => patchShot(selectedShotIdx, { sceneDescription: e.target.value })}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.1] px-3 py-2 text-xs text-slate-200"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Synchronized Narration</label>
                <div className="rounded bg-[#0B0D12] border border-white/[0.06] px-3 py-2 text-xs text-slate-300 italic">
                  “{activeShot.narration}”
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Lighting Preset</label>
                  <select
                    value={activeShot.lighting}
                    onChange={(e) => patchShot(selectedShotIdx, { lighting: e.target.value as LightPresetId })}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    {LIGHT_OPTIONS.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Camera Movement</label>
                  <select
                    value={activeShot.cameraMovement}
                    onChange={(e) => patchShot(selectedShotIdx, { cameraMovement: e.target.value as CameraMovementType })}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    {MOVE_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Environment Biome</label>
                  <select
                    value={activeShot.environment}
                    onChange={(e) => patchShot(selectedShotIdx, { environment: e.target.value as EnvironmentBiome })}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    {BIOME_OPTIONS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Shot Framing Preset</label>
                  <select
                    aria-label="Shot Framing Preset"
                    value={activeShot.shotType || ''}
                    onChange={(e) =>
                      patchShot(selectedShotIdx, {
                        shotType: e.target.value ? (e.target.value as CameraShotType) : undefined,
                      })
                    }
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    {SHOT_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.id || 'auto'} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Lighting Emotion</label>
                  <select
                    aria-label="Lighting Emotion"
                    value={activeShot.emotion || 'neutral'}
                    onChange={(e) => patchShot(selectedShotIdx, { emotion: e.target.value as LightingEmotion })}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    {EMOTION_OPTIONS.map((em) => (
                      <option key={em} value={em}>
                        {String(em || '').replace('_', ' ')}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Character Style</label>
                  <select
                    aria-label="Character Style"
                    value={plan?.characterRenderMode || 'vector'}
                    onChange={(e) => {
                      if (!plan) return;
                      const characterRenderMode = e.target.value as CharacterRenderMode;
                      void onUpdateShotPlan({ ...plan, rigMode: '2d', characterRenderMode });
                    }}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="vector">2D Vector Toon Actor (Default)</option>
                    <option value="sprite">Static Sprite Model (Legacy)</option>
                  </select>
                </div>
              </div>

              {/* Camera Coordinates */}
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div className="rounded bg-[#0B0D12] border border-white/[0.06] p-2.5 space-y-1.5">
                  <div className="font-mono text-slate-400">Cam Start Pos (X, Y, Z)</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[0, 1, 2].map((axis) => (
                      <input
                        key={axis}
                        type="number"
                        step="0.5"
                        value={activeShot.camStartPos[axis]}
                        onChange={(e) => {
                          const next = [...activeShot.camStartPos] as [number, number, number];
                          next[axis] = Number(e.target.value);
                          patchShot(selectedShotIdx, { camStartPos: next });
                        }}
                        className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 font-mono text-white"
                      />
                    ))}
                  </div>
                </div>
                <div className="rounded bg-[#0B0D12] border border-white/[0.06] p-2.5 space-y-1.5">
                  <div className="font-mono text-slate-400">Cam End Pos (X, Y, Z)</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[0, 1, 2].map((axis) => (
                      <input
                        key={axis}
                        type="number"
                        step="0.5"
                        value={activeShot.camEndPos[axis]}
                        onChange={(e) => {
                          const next = [...activeShot.camEndPos] as [number, number, number];
                          next[axis] = Number(e.target.value);
                          patchShot(selectedShotIdx, { camEndPos: next });
                        }}
                        className="w-full rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 font-mono text-white"
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Actors in Shot */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">Characters in Shot ({activeShot.actors.length})</span>
                  {characters.length > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        patchShot(selectedShotIdx, {
                          actors: [
                            ...activeShot.actors,
                            {
                              characterId: characters[0].id,
                              view: 'front',
                              x: 0,
                              z: 8,
                              mode: 'stand',
                              expression: 'calm',
                              armL: 'hang',
                              armR: 'hang',
                            },
                          ],
                        })
                      }
                      className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" /> Add Actor
                    </button>
                  ) : null}
                </div>

                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {activeShot.actors.map((act, aIdx) => (
                    <div key={aIdx} className="rounded bg-[#0B0D12] border border-white/[0.07] p-3 space-y-2 text-[11px]">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <select
                          aria-label={`Actor ${aIdx + 1} character`}
                          value={act.characterId}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) => (i === aIdx ? { ...a, characterId: e.target.value } : a));
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          {characters.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`Actor ${aIdx + 1} motion mode`}
                          value={act.mode}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, mode: e.target.value as typeof act.mode } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          {['stand', 'walk', 'march', 'stroll', 'hammer', 'sit', 'fall', 'push'].map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`Actor ${aIdx + 1} expression`}
                          value={act.expression}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, expression: e.target.value as ExpressionId } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          {EXPR_OPTIONS.map((ex) => (
                            <option key={ex} value={ex}>
                              {ex}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`Actor ${aIdx + 1} arm pose`}
                          value={act.armR || 'hang'}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, armR: e.target.value as ArmPoseId } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          {ARM_OPTIONS.map((ap) => (
                            <option key={ap} value={ap}>
                              Arm: {ap}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <select
                          aria-label={`Actor ${aIdx + 1} view`}
                          value={act.view || 'front'}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, view: e.target.value as 'front' | 'side' } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          <option value="front">View: Front</option>
                          <option value="side">View: Side</option>
                        </select>
                        <select
                          aria-label={`Actor ${aIdx + 1} left arm pose`}
                          value={act.armL || 'hang'}
                          onChange={(e) => {
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, armL: e.target.value as ArmPoseId } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          {ARM_OPTIONS.map((ap) => (
                            <option key={ap} value={ap}>
                              Arm L: {ap}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`Actor ${aIdx + 1} prop`}
                          value={act.prop || ''}
                          onChange={(e) => {
                            const val = e.target.value ? (e.target.value as PropId) : undefined;
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx ? { ...a, prop: val } : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          <option value="">Prop: none</option>
                          {PROP_OPTIONS.map((pr) => (
                            <option key={pr} value={pr}>
                              Prop: {pr}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select
                          aria-label={`Actor ${aIdx + 1} interaction`}
                          value={act.interaction?.kind || ''}
                          onChange={(e) => {
                            const kind = e.target.value as NonNullable<ShotActorPlacement['interaction']>['kind'] | '';
                            const next = activeShot.actors.map((a, i) =>
                              i === aIdx
                                ? {
                                    ...a,
                                    interaction: kind
                                      ? {
                                          kind,
                                          objectId:
                                            a.interaction?.objectId ||
                                            activeShot.sceneObjects?.[0]?.id,
                                        }
                                      : undefined,
                                  }
                                : a
                            );
                            patchShot(selectedShotIdx, { actors: next });
                          }}
                          className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                        >
                          <option value="">Interaction: None</option>
                          <option value="pickup">Interact: Pick Up Object</option>
                          <option value="push_cart">Interact: Push Cart</option>
                          <option value="open_door">Interact: Open Door</option>
                          <option value="sit_on">Interact: Sit On Seat</option>
                          <option value="talk_to">Interact: Look / Talk To</option>
                        </select>
                        {act.interaction?.kind && (activeShot.sceneObjects?.length || 0) > 0 ? (
                          <select
                            aria-label={`Actor ${aIdx + 1} target object`}
                            value={act.interaction.objectId || ''}
                            onChange={(e) => {
                              const next = activeShot.actors.map((a, i) =>
                                i === aIdx && a.interaction
                                  ? { ...a, interaction: { ...a.interaction, objectId: e.target.value || undefined } }
                                  : a
                              );
                              patchShot(selectedShotIdx, { actors: next });
                            }}
                            className="rounded bg-[#13161E] border border-white/[0.1] px-2 py-1.5 text-white"
                          >
                            <option value="">Auto-match nearest object</option>
                            {(activeShot.sceneObjects || []).map((obj, oIdx) => {
                              const oid = obj.id || `${obj.kind}_${oIdx}`;
                              return (
                                <option key={oid} value={oid}>
                                  Target: {obj.label || obj.kind} ({oid})
                                </option>
                              );
                            })}
                          </select>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <label className="flex items-center gap-1.5">
                            <span className="text-slate-400 font-mono">X</span>
                            <input
                              type="number"
                              step="0.5"
                              value={act.x}
                              onChange={(e) => {
                                const next = activeShot.actors.map((a, i) => (i === aIdx ? { ...a, x: Number(e.target.value) } : a));
                                patchShot(selectedShotIdx, { actors: next });
                              }}
                              className="w-20 rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 font-mono text-white"
                            />
                          </label>
                          <label className="flex items-center gap-1.5">
                            <span className="text-slate-400 font-mono">Z</span>
                            <input
                              type="number"
                              step="0.5"
                              value={act.z}
                              onChange={(e) => {
                                const next = activeShot.actors.map((a, i) => (i === aIdx ? { ...a, z: Number(e.target.value) } : a));
                                patchShot(selectedShotIdx, { actors: next });
                              }}
                              className="w-20 rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 font-mono text-white"
                            />
                          </label>
                          <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={act.lipSync !== false}
                              onChange={(e) => {
                                const next = activeShot.actors.map((a, i) =>
                                  i === aIdx ? { ...a, lipSync: e.target.checked } : a
                                );
                                patchShot(selectedShotIdx, { actors: next });
                              }}
                              className="accent-amber-500"
                            />
                            Lip-Sync
                          </label>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove actor ${aIdx + 1}`}
                          onClick={() =>
                            patchShot(selectedShotIdx, {
                              actors: activeShot.actors.filter((_, i) => i !== aIdx),
                            })
                          }
                          className="p-1.5 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded bg-[#0B0D12] border border-white/[0.06] px-3 py-2.5 text-[11px] text-slate-300 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    {activeShot.crowds?.length ? (
                      <span>
                        <strong className="text-amber-300">Formations:</strong>{' '}
                        {activeShot.crowds.map((c) => `${c.label} (${c.count})`).join(', ')}
                      </span>
                    ) : null}
                    <span>
                      <strong className="text-amber-300">Scene Props & Landmarks ({activeShot.sceneObjects?.length || 0})</strong>
                    </span>
                  </div>
                </div>
                {(activeShot.sceneObjects?.length || 0) > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {activeShot.sceneObjects!.map((obj, oIdx) => (
                      <div
                        key={obj.id || `${obj.kind}_${oIdx}`}
                        className="flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#13161E] px-2 py-1 text-[10px] text-slate-200"
                      >
                        <span>{obj.label || obj.kind}</span>
                        {obj.kind === 'streetlight' ? (
                          <button
                            type="button"
                            onClick={() => {
                              const next = activeShot.sceneObjects!.map((o, idx) =>
                                idx === oIdx ? { ...o, flicker: !o.flicker } : o
                              );
                              patchShot(selectedShotIdx, { sceneObjects: next });
                            }}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${
                              obj.flicker
                                ? 'bg-amber-500/25 text-amber-300 border border-amber-400/40'
                                : 'bg-white/[0.06] text-slate-400'
                            }`}
                          >
                            {obj.flicker ? 'Flicker ON' : 'Steady'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            const next = activeShot.sceneObjects!.filter((_, idx) => idx !== oIdx);
                            patchShot(selectedShotIdx, { sceneObjects: next });
                          }}
                          className="text-slate-500 hover:text-rose-400 ml-0.5"
                          aria-label={`Remove prop ${obj.label || obj.kind}`}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500 font-mono">Add Prop:</span>
                  {FUNCTIONAL_PROP_KINDS.map((fp) => (
                    <button
                      key={fp.kind}
                      type="button"
                      onClick={() => {
                        const existing = activeShot.sceneObjects || [];
                        const anchor = activeShot.actors[0];
                        const rawCandidate = {
                          id: `${fp.kind}_${activeShot.index}_${existing.length}`,
                          kind: fp.kind,
                          label: fp.label,
                          ...(fp.flicker ? { flicker: true } : {}),
                          x: (anchor?.x ?? activeShot.camStartLook[0]) + 1.4,
                          z: (anchor?.z ?? activeShot.camStartLook[2]) + 0.6,
                        };
                        const actorBlockers = activeShot.actors.map((a, idx) => ({
                          id: `__actor_blocker_${idx}`,
                          kind: 'crate' as SceneObjectKind,
                          x: a.x,
                          z: a.z,
                        }));
                        const placed = placeObjectCollisionFree(
                          rawCandidate,
                          [...existing, ...actorBlockers],
                          activeShot.environment,
                          activeShot.terrainProgress ?? 0
                        );
                        patchShot(selectedShotIdx, { sceneObjects: [...existing, placed] });
                      }}
                      className="px-2 py-1 rounded border border-white/[0.1] bg-[#13161E] hover:border-amber-400/50 text-[10px] text-slate-200 flex items-center gap-1"
                    >
                      <Plus className="w-2.5 h-2.5 text-amber-400" />
                      {fp.label}
                    </button>
                  ))}
                </div>

                {/* Nano Banana 2.1: Background Plates, Skyline Textures & Text Prop Surfaces */}
                <div className="pt-2 border-t border-white/[0.06] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5" />
                      Scene Backdrop &amp; Prop Textures (Nano Banana 2.1 · Ink Pass)
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      Image Budget: {project.geminiBudgets?.imageGenCalls ?? 0}/{project.geminiBudgets?.imageGenLimit ?? 24}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={mediaBusy !== null}
                      onClick={async () => {
                        setMediaBusy(`plate:${activeShot.index}`);
                        setMediaError(null);
                        try {
                          const res = await api.generateScenePlate(project.id, {
                            role: 'background_plate',
                            shotIndex: activeShot.index,
                            description: activeShot.sceneDescription,
                            aspectRatio: '16:9',
                          });
                          onProjectUpdate?.(res.project);
                        } catch (err) {
                          setMediaError(err instanceof Error ? err.message : String(err));
                        } finally {
                          setMediaBusy(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-[10px] font-semibold text-amber-200 flex items-center gap-1"
                    >
                      {mediaBusy === `plate:${activeShot.index}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImageIcon className="w-3 h-3" />}
                      Gen Background Plate
                    </button>
                    <button
                      type="button"
                      disabled={mediaBusy !== null}
                      onClick={async () => {
                        setMediaBusy(`sky:${activeShot.index}`);
                        setMediaError(null);
                        try {
                          const res = await api.generateScenePlate(project.id, {
                            role: 'sky_texture',
                            shotIndex: activeShot.index,
                            description: `${activeShot.environment.replace(/_/g, ' ')} sky and distant skyline for ${activeShot.title}`,
                            aspectRatio: '4:1',
                          });
                          onProjectUpdate?.(res.project);
                        } catch (err) {
                          setMediaError(err instanceof Error ? err.message : String(err));
                        } finally {
                          setMediaBusy(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded border border-white/[0.12] bg-[#13161E] hover:border-amber-400/50 disabled:opacity-50 text-[10px] font-medium text-slate-200 flex items-center gap-1"
                    >
                      {mediaBusy === `sky:${activeShot.index}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-400" />}
                      Gen Skyline Texture
                    </button>
                    <div className="flex items-center gap-1 flex-1 min-w-[220px]">
                      <select
                        aria-label="Textured prop type"
                        value={propTextKind}
                        onChange={(e) => setPropTextKind(e.target.value as 'newspaper' | 'document' | 'sign' | 'banner')}
                        className="rounded bg-[#13161E] border border-white/[0.12] px-1.5 py-1 text-[10px] text-white"
                      >
                        <option value="newspaper">Newspaper</option>
                        <option value="sign">Sign</option>
                        <option value="document">Document</option>
                        <option value="banner">Banner</option>
                      </select>
                      <input
                        type="text"
                        aria-label="Shot prop texture headline"
                        value={propTextInput}
                        onChange={(e) => setPropTextInput(e.target.value)}
                        placeholder={activeShot.title || 'Exact prop text...'}
                        className="flex-1 min-w-[100px] rounded bg-[#13161E] border border-white/[0.12] px-2 py-1 text-[10px] text-white placeholder:text-slate-600"
                      />
                      <button
                        type="button"
                        disabled={mediaBusy !== null}
                        onClick={async () => {
                          setMediaBusy(`propTex:${activeShot.index}`);
                          setMediaError(null);
                          try {
                            const res = await api.generatePropTexture(project.id, {
                              shotIndex: activeShot.index,
                              propKind: propTextKind,
                              suppliedText: propTextInput.trim() || activeShot.title,
                            });
                            onProjectUpdate?.(res.project);
                          } catch (err) {
                            setMediaError(err instanceof Error ? err.message : String(err));
                          } finally {
                            setMediaBusy(null);
                          }
                        }}
                        className="px-2 py-1 rounded border border-white/[0.12] bg-[#13161E] hover:border-amber-400/50 disabled:opacity-50 text-[10px] text-slate-200 whitespace-nowrap"
                      >
                        {mediaBusy === `propTex:${activeShot.index}` ? 'Generating...' : 'Gen Prop Texture'}
                      </button>
                    </div>
                  </div>
                  {(activeShot.backgroundPlateUrl || activeShot.skyTextureUrl) ? (
                    <div className="flex flex-wrap gap-3 pt-1">
                      {activeShot.backgroundPlateUrl ? (
                        <div className="flex items-center gap-2 rounded bg-[#13161E] border border-white/[0.08] p-1.5">
                          <img
                            src={activeShot.backgroundPlateUrl}
                            alt={`Shot ${activeShot.index + 1} background plate`}
                            className="h-10 w-18 object-cover rounded border border-white/[0.1]"
                          />
                          <div className="text-[9px] font-mono text-slate-300">
                            <div>Background Plate</div>
                            <div className="text-emerald-300">World Ink Pass Active</div>
                          </div>
                        </div>
                      ) : null}
                      {activeShot.skyTextureUrl ? (
                        <div className="flex items-center gap-2 rounded bg-[#13161E] border border-white/[0.08] p-1.5">
                          <img
                            src={activeShot.skyTextureUrl}
                            alt={`Shot ${activeShot.index + 1} sky texture`}
                            className="h-10 w-24 object-cover rounded border border-white/[0.1]"
                          />
                          <div className="text-[9px] font-mono text-slate-300">
                            <div>Skyline Backdrop</div>
                            <div className="text-emerald-300">World Ink Pass Active</div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* SFX Cues */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">Sound Effect Cues ({activeShot.sfxCues.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      patchShot(selectedShotIdx, {
                        sfxCues: [...activeShot.sfxCues, { kind: 'whoosh', offsetSec: 0.2 }],
                      })
                    }
                    className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add SFX Cue
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeShot.sfxCues.map((cue, cIdx) => (
                    <div key={cIdx} className="flex items-center gap-1.5 rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1 text-[11px]">
                      <select
                        value={cue.kind}
                        onChange={(e) => {
                          const next = activeShot.sfxCues.map((c, i) =>
                            i === cIdx ? { ...c, kind: e.target.value as SfxCueKind } : c
                          );
                          patchShot(selectedShotIdx, { sfxCues: next });
                        }}
                        className="bg-transparent text-amber-300 font-medium focus:outline-none"
                      >
                        {SFX_OPTIONS.map((k) => (
                          <option key={k} value={k} className="bg-[#0B0D12]">
                            {k}
                          </option>
                        ))}
                      </select>
                      <span className="text-slate-500">@</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={cue.offsetSec}
                        onChange={(e) => {
                          const next = activeShot.sfxCues.map((c, i) =>
                            i === cIdx ? { ...c, offsetSec: Number(e.target.value) } : c
                          );
                          patchShot(selectedShotIdx, { sfxCues: next });
                        }}
                        className="w-12 bg-transparent font-mono text-white focus:outline-none"
                      />
                      <span className="text-slate-500">s</span>
                      <button
                        type="button"
                        onClick={() =>
                          patchShot(selectedShotIdx, {
                            sfxCues: activeShot.sfxCues.filter((_, i) => i !== cIdx),
                          })
                        }
                        className="text-slate-500 hover:text-rose-400 ml-1"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <div className="rounded-lg border border-dashed border-white/[0.12] p-10 text-center space-y-2">
          <div className="text-sm font-medium text-white">No shots generated yet</div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Choose your 3D world environment above and click <strong className="text-amber-300">Generate AI Shot Plan</strong> to build synchronized camera paths, lighting, and character choreography.
          </p>
        </div>
      )}
    </div>
  );
}
