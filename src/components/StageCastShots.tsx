import { useEffect, useState } from 'react';
import { ArrowRight, Eye, Loader2, Plus, RefreshCw, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import { CHARACTER_CATALOG } from '../engine/cast';
import type {
  ArmPoseId,
  CameraMovementType,
  CharacterDef,
  DialogueSegment,
  EnvironmentBiome,
  ExpressionId,
  LightPresetId,
  Project,
  SfxCueKind,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
} from '../shared/types';
import { CharacterPortrait } from './CharacterPortrait';

interface StageCastShotsProps {
  project: Project;
  onGenerateShotPlan: (biome: EnvironmentBiome, musicMood: ShotPlan['musicMood']) => Promise<void>;
  onUpdateShotPlan: (shotPlan: ShotPlan) => Promise<void>;
  onRegenerateShot: (shotIndex: number, instruction?: string) => Promise<void>;
  onAdvanceToPreview: () => void;
}

const BIOME_OPTIONS: { id: EnvironmentBiome; label: string }[] = [
  { id: 'mountain_village', label: 'Mountain Village & Ridge' },
  { id: 'town_square', label: 'Cobblestone Town Square' },
  { id: 'bridge_river', label: 'Wooden River Bridge' },
  { id: 'castle_cliff', label: 'Castle Courtyard' },
  { id: 'desert_dunes', label: 'Desert Dunes & Oasis' },
  { id: 'lab_workshop', label: 'Inventor Workshop' },
];

const LIGHT_OPTIONS: LightPresetId[] = ['day', 'morning', 'golden', 'night', 'memory'];
const MOVE_OPTIONS: CameraMovementType[] = [
  'push_in',
  'pull_back',
  'crane_down',
  'crane_up',
  'pan_orbit',
  'aerial_reveal',
  'track_side',
  'whip_dramatic',
  'static',
  'pan_smooth',
  'dolly_smooth',
  'tracking',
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
const PROP_OPTIONS: PropId[] = ['shako', 'icecream', 'hammer', 'pot', 'rifle', 'musket', 'shotgun', 'pistol', 'sword'];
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
  onAdvanceToPreview,
}: StageCastShotsProps) {
  const plan = project.shotPlan;
  const [biome, setBiome] = useState<EnvironmentBiome>(plan?.biome || 'town_square');
  const [selectedShotIdx, setSelectedShotIdx] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [regeneratingShot, setRegeneratingShot] = useState(false);
  const [sceneInstruction, setSceneInstruction] = useState('');
  const [referenceChar, setReferenceChar] = useState<CharacterDef | null>(null);

  const characters = plan?.characters || [];
  const shots = plan?.shots || [];
  const activeShot: ShotSpec | undefined = shots[selectedShotIdx] || shots[0];

  useEffect(() => {
    setBiome(plan?.biome || 'town_square');
  }, [project.id, plan?.biome]);

  useEffect(() => {
    setSelectedShotIdx(0);
    setSceneInstruction('');
  }, [project.id]);

  useEffect(() => {
    if (shots.length > 0 && selectedShotIdx >= shots.length) {
      setSelectedShotIdx(shots.length - 1);
    }
  }, [shots.length, selectedShotIdx]);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      await onGenerateShotPlan(biome, project.audio.musicMood || plan?.musicMood || 'folk_march');
      setSelectedShotIdx(0);
    } finally {
      setGenerating(false);
    }
  };

  const handleRegenerateCurrentShot = async () => {
    if (!activeShot) return;
    setRegeneratingShot(true);
    try {
      await onRegenerateShot(selectedShotIdx, sceneInstruction.trim() || undefined);
      setSceneInstruction('');
    } finally {
      setRegeneratingShot(false);
    }
  };

  const updatePlan = (patch: Partial<ShotPlan>) => {
    if (!plan) return;
    void onUpdateShotPlan({ ...plan, ...patch, usesMountainManDemo: false });
  };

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


  // --- Character dialogue (explicit lines only; narration never lip-syncs) ---
  const planFps = plan?.fps || 30;
  const allDialogue: DialogueSegment[] = plan?.dialogue || [];
  const shotStartSec = activeShot ? activeShot.startFrame / planFps : 0;
  const shotEndSec = activeShot ? activeShot.endFrame / planFps : 0;
  const shotSpeakerIds: string[] = activeShot
    ? Array.from(
        new Set(
          activeShot.actors
            .map((a) => a.characterId)
            .filter((id): id is string => Boolean(id) && characters.some((c) => c.id === id))
        )
      )
    : [];
  const shotDialogue = allDialogue
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.endSec > shotStartSec && line.startSec < shotEndSec);

  const setDialogue = (next: DialogueSegment[]) => {
    if (!plan) return;
    void onUpdateShotPlan({ ...plan, dialogue: next, usesMountainManDemo: false });
  };
  const addDialogueLine = () => {
    if (!activeShot || shotSpeakerIds.length === 0) return;
    const startSec = Number((shotStartSec + 0.2).toFixed(2));
    const endSec = Number(Math.min(shotEndSec, startSec + 1.5).toFixed(2));
    setDialogue([
      ...allDialogue,
      { id: `dlg_${Date.now().toString(36)}`, speakerId: shotSpeakerIds[0], text: 'New line', startSec, endSec },
    ]);
  };
  const patchDialogueLine = (index: number, patch: Partial<DialogueSegment>) =>
    setDialogue(allDialogue.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  const removeDialogueLine = (index: number) => setDialogue(allDialogue.filter((_, i) => i !== index));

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
                <CharacterPortrait outfit={ch.outfit} seed={ch.seed} expression="calm" size={56} />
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
              </div>
            </div>
          ))}
        </div>

        {/* Character Reference Sheet Modal */}
        {referenceChar && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-lg rounded-xl border border-white/[0.15] bg-[#13161E] p-6 space-y-5 shadow-2xl">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-display text-base font-bold text-white">{referenceChar.name}</h4>
                    <span className="px-2 py-0.5 rounded text-[10px] uppercase font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      {referenceChar.outfit.species || 'human'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">Role: {referenceChar.role} · ID: {referenceChar.id}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setReferenceChar(null)}
                  className="p-1.5 rounded-lg border border-white/[0.08] text-slate-400 hover:text-white hover:bg-white/[0.05]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-4 flex flex-col items-center gap-2">
                  <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">Front View</div>
                  <CharacterPortrait outfit={referenceChar.outfit} seed={referenceChar.seed} expression="calm" size={110} view="front" />
                </div>
                <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-4 flex flex-col items-center gap-2">
                  <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">Profile / Side View</div>
                  <CharacterPortrait outfit={referenceChar.outfit} seed={referenceChar.seed} expression="calm" size={110} view="side" />
                </div>
              </div>

              <div className="rounded-lg bg-[#0B0D12] border border-white/[0.06] p-3 text-xs space-y-2">
                <div className="font-mono text-[11px] text-slate-400">PERSISTENT REFERENCE PALETTE</div>
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="text-slate-500">Skin/Fur: </span>
                    <span className="font-mono text-slate-200">{referenceChar.outfit.skin || 'default'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Jacket/Top: </span>
                    <span className="font-mono text-slate-200">{referenceChar.outfit.jacket || referenceChar.outfit.top || 'none'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Seed: </span>
                    <span className="font-mono text-slate-200">{referenceChar.seed}</span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const idx = characters.findIndex((c) => c.id === referenceChar.id);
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

              {/* Character dialogue: the ONLY thing that moves a character's mouth. Narration never does. */}
              <div className="space-y-2" data-testid="dialogue-editor">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    Character Dialogue ({shotDialogue.length})
                  </span>
                  <button
                    type="button"
                    disabled={shotSpeakerIds.length === 0}
                    onClick={addDialogueLine}
                    className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-1 disabled:opacity-40"
                  >
                    <Plus className="w-3 h-3" /> Add Dialogue Line
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Narration is not character dialogue: every character keeps a resting mouth while the narrator speaks.
                  A character only lip-syncs during a line assigned to them here.
                </p>
                {shotDialogue.map(({ line, index }) => (
                  <div key={line.id} className="flex flex-wrap items-center gap-2 rounded bg-[#0B0D12] border border-white/[0.08] px-2 py-1.5 text-[11px]">
                    <select
                      aria-label="Speaker"
                      value={line.speakerId}
                      onChange={(e) => patchDialogueLine(index, { speakerId: e.target.value })}
                      className="bg-[#13161E] border border-white/[0.1] rounded px-1.5 py-1 text-amber-300"
                    >
                      {!shotSpeakerIds.includes(line.speakerId) && (
                        <option value={line.speakerId}>{characters.find((c) => c.id === line.speakerId)?.name || line.speakerId} (not in shot)</option>
                      )}
                      {shotSpeakerIds.map((id) => (
                        <option key={id} value={id}>
                          {characters.find((c) => c.id === id)?.name || id}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="Dialogue text"
                      value={line.text}
                      onChange={(e) => patchDialogueLine(index, { text: e.target.value, words: undefined })}
                      className="flex-1 min-w-[10rem] rounded bg-[#13161E] border border-white/[0.1] px-2 py-1 text-white"
                    />
                    <input
                      aria-label="Start seconds"
                      type="number"
                      step="0.1"
                      min="0"
                      value={line.startSec}
                      onChange={(e) => patchDialogueLine(index, { startSec: Number(e.target.value), words: undefined })}
                      className="w-16 rounded bg-[#13161E] border border-white/[0.1] px-1.5 py-1 font-mono text-white"
                    />
                    <span className="text-slate-500">to</span>
                    <input
                      aria-label="End seconds"
                      type="number"
                      step="0.1"
                      min="0"
                      value={line.endSec}
                      onChange={(e) => patchDialogueLine(index, { endSec: Number(e.target.value), words: undefined })}
                      className="w-16 rounded bg-[#13161E] border border-white/[0.1] px-1.5 py-1 font-mono text-white"
                    />
                    <button
                      type="button"
                      aria-label="Remove dialogue line"
                      onClick={() => removeDialogueLine(index)}
                      className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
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
