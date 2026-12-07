import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Loader2, RefreshCw, Wand2 } from 'lucide-react';
import type { AutoProducePayload, ElevenLabsVoiceOption } from '../lib/api';
import { AGENT_ROLES_META, normalizeAgentAssignments } from '../shared/agents';
import type { AgentAssignment, AgentRoleId, EnvironmentBiome, Project, ShotPlan } from '../shared/types';
import { ResearchFactCheckPanel } from './ResearchFactCheckPanel';

interface StageScriptProps {
  project: Project;
  elevenlabsConfigured: boolean;
  elevenlabsVoices: ElevenLabsVoiceOption[];
  onSaveScript: (script: string, visualPlanSummary: string, approved: boolean, advance?: boolean) => Promise<boolean | void>;
  onRegenerateScript: () => Promise<boolean | void>;
  onRunResearch?: (script: string, force?: boolean) => Promise<boolean | void>;
  onAutoProduce: (opts: AutoProducePayload) => Promise<boolean | void>;
}

const GEMINI_VOICES = [
  { id: 'Charon', label: 'Charon (Deep Documentary)' },
  { id: 'Kore', label: 'Kore (Crisp Storyteller)' },
  { id: 'Puck', label: 'Puck (Lively & Playful)' },
  { id: 'Fenrir', label: 'Fenrir (Bold & Dramatic)' },
  { id: 'Zephyr', label: 'Zephyr (Warm & Gentle)' },
];

const BIOME_CHOICES: { id: EnvironmentBiome | 'auto'; label: string }[] = [
  { id: 'auto', label: 'Auto-Detect Best 3D World from Script' },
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

const MOODS: { id: ShotPlan['musicMood']; label: string }[] = [
  { id: 'folk_march', label: 'Folk March (Pluck, Bansuri & Dholak)' },
  { id: 'brass_parade', label: 'Town Parade (Crisp Snare & Pluck)' },
  { id: 'mystery_box', label: 'Music Box & Pad (Reflective)' },
  { id: 'desert_drum', label: 'Desert Caravan Drum' },
  { id: 'workshop_tick', label: 'Inventor Clockwork' },
];

export function StageScript({
  project,
  elevenlabsConfigured,
  elevenlabsVoices,
  onSaveScript,
  onRegenerateScript,
  onRunResearch,
  onAutoProduce,
}: StageScriptProps) {
  const [script, setScript] = useState(project.script);
  const [summary, setSummary] = useState(project.visualPlanSummary);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const [showAutoPanel, setShowAutoPanel] = useState(false);
  const [provider, setProvider] = useState<'elevenlabs' | 'gemini'>(
    project.audio.mode === 'tts' && !elevenlabsConfigured ? 'gemini' : 'elevenlabs'
  );
  const [elVoiceId, setElVoiceId] = useState(
    project.audio.elevenlabsVoiceId || elevenlabsVoices[0]?.id || 'JBFqnCBsd6RMkjVDRZzb'
  );
  const [geminiVoice, setGeminiVoice] = useState(
    GEMINI_VOICES.some((v) => v.id === project.audio.voiceName) ? project.audio.voiceName : 'Charon'
  );
  const [biome, setBiome] = useState<EnvironmentBiome | 'auto'>('auto');
  const [musicMood, setMusicMood] = useState<ShotPlan['musicMood']>(project.audio.musicMood || 'folk_march');
  const [resolution, setResolution] = useState<'1080x1920' | '540x960'>(
    project.render.resolution === '540x960' ? '540x960' : '1080x1920'
  );
  const [renderTarget, setRenderTarget] = useState<'auto' | 'webgl_preview' | 'blender'>('auto');
  const [agentConfigs, setAgentConfigs] = useState<Record<AgentRoleId, AgentAssignment>>(() =>
    normalizeAgentAssignments(project.agents)
  );
  const [startingAuto, setStartingAuto] = useState(false);

  useEffect(() => {
    setScript(project.script);
    setSummary(project.visualPlanSummary);
  }, [project.id, project.script, project.visualPlanSummary]);

  useEffect(() => {
    setMusicMood(project.audio.musicMood || 'folk_march');
    setResolution(project.render.resolution === '540x960' ? '540x960' : '1080x1920');
  }, [project.id, project.audio.musicMood, project.render.resolution]);

  useEffect(() => {
    setAgentConfigs(normalizeAgentAssignments(project.agents));
  }, [project.id, project.agents]);

  const words = script.trim() ? script.trim().split(/\s+/).length : 0;
  const estSec = words / 3.15;
  const target = project.selectedIdea?.targetDurationSec || project.targetDurationSec || 40;
  const sentences = script
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const handleSave = async (approved: boolean, advance = false) => {
    setSaving(true);
    try {
      await onSaveScript(script, summary, approved, advance);
    } finally {
      setSaving(false);
    }
  };

  const handleRegen = async () => {
    setRegenerating(true);
    try {
      await onRegenerateScript();
    } finally {
      setRegenerating(false);
    }
  };

  const handleAutoProduce = async () => {
    setStartingAuto(true);
    try {
      await onAutoProduce({
        script,
        provider,
        elevenlabsVoiceId: elVoiceId,
        voiceName: geminiVoice,
        voiceStyle: project.audio.voiceStyle,
        biome,
        musicMood,
        musicEnabled: project.audio.musicEnabled,
        sfxEnabled: project.audio.sfxEnabled,
        resolution,
        agents: agentConfigs,
        renderTarget,
      });
    } finally {
      setStartingAuto(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 2: Narration Script</h2>
          <p className="text-xs text-slate-400 mt-1">
            Paste or edit spoken narration cleanly (no stage brackets). Approve step-by-step or auto-produce the entire MP4 video directly from your script.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {project.selectedIdea ? (
            <button
              type="button"
              onClick={handleRegen}
              disabled={regenerating}
              className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
            >
              {regenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-amber-400" />}
              Regenerate Script
            </button>
          ) : null}
          <button
            type="button"
            disabled={!script.trim()}
            onClick={() => setShowAutoPanel((v) => !v)}
            className="px-3.5 py-2 rounded border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-300 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Auto-Produce Video
          </button>
          <button
            type="button"
            disabled={saving || !script.trim()}
            onClick={() => handleSave(true, true)}
            className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            Approve & Go to Audio
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showAutoPanel ? (
        <div className="rounded-lg border border-amber-500/40 bg-[#13161E] p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">
                One-Click Auto-Produce from Script
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Generates narrator voiceover, aligns speech frames, directs 3D shots with Gemini, renders via Local Blender Bridge (when paired) or Built-in WebGL, and exports final MP4.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAutoPanel(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          {provider === 'elevenlabs' && !elevenlabsConfigured ? (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                <strong className="font-semibold">ELEVENLABS_API_KEY is not configured.</strong> Add <code className="font-mono">ELEVENLABS_API_KEY</code> in Settings &gt; Secrets (or <code className="font-mono">.env</code>), or switch narrator to Gemini TTS below.
              </span>
            </div>
          ) : null}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Narrator Engine</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as 'elevenlabs' | 'gemini')}
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
              >
                <option value="elevenlabs">ElevenLabs Narrator</option>
                <option value="gemini">Gemini TTS Narrator</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Narrator Voice</label>
              {provider === 'elevenlabs' ? (
                <select
                  value={elVoiceId}
                  onChange={(e) => setElVoiceId(e.target.value)}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                >
                  {elevenlabsVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} — {v.description}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={geminiVoice}
                  onChange={(e) => setGeminiVoice(e.target.value)}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
                >
                  {GEMINI_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">3D World Biome</label>
              <select
                value={biome}
                onChange={(e) => setBiome(e.target.value as EnvironmentBiome | 'auto')}
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-xs text-white"
              >
                {BIOME_CHOICES.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Music & Resolution</label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={musicMood}
                  onChange={(e) => setMusicMood(e.target.value as ShotPlan['musicMood'])}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2 py-2 text-xs text-white"
                >
                  {MOODS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label.split(' (')[0]}
                    </option>
                  ))}
                </select>
                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value as '1080x1920' | '540x960')}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-2 py-2 text-xs text-white"
                >
                  <option value="1080x1920">1080×1920 HD</option>
                  <option value="540x960">540×960 Fast</option>
                </select>
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-2 border-t border-white/[0.06]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">Specialist Agent Assignments (6 Focused Roles)</span>
              <span className="font-mono text-[11px] text-slate-500">
                {AGENT_ROLES_META.filter((m) => agentConfigs[m.role].enabled).length} / 6 active
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {AGENT_ROLES_META.map((meta) => {
                const cfg = agentConfigs[meta.role];
                return (
                  <div
                    key={meta.role}
                    className="rounded border border-white/[0.08] bg-[#0B0D12] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-white truncate">{meta.title}</span>
                      <label className="flex items-center gap-1 text-[10px] text-slate-400 cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          checked={cfg.enabled}
                          onChange={(e) =>
                            setAgentConfigs((prev) => ({
                              ...prev,
                              [meta.role]: { ...prev[meta.role], enabled: e.target.checked },
                            }))
                          }
                          className="accent-amber-500"
                        />
                        Active
                      </label>
                    </div>
                    <input
                      type="text"
                      value={cfg.focusNote}
                      onChange={(e) =>
                        setAgentConfigs((prev) => ({
                          ...prev,
                          [meta.role]: { ...prev[meta.role], focusNote: e.target.value },
                        }))
                      }
                      aria-label={`${meta.title} focus directive`}
                      className="w-full rounded bg-[#13161E] border border-white/[0.08] px-2 py-1 text-[11px] text-slate-300 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <span className="text-slate-400">Render Engine</span>
              <select
                aria-label="Stage 2 Auto-Produce Render Engine"
                value={renderTarget}
                onChange={(e) => setRenderTarget(e.target.value as 'auto' | 'webgl_preview' | 'blender')}
                className="rounded bg-[#0B0D12] border border-white/[0.12] px-2.5 py-1.5 text-xs text-white"
              >
                <option value="auto">Auto (Blender if paired, else WebGL MP4)</option>
                <option value="webgl_preview">Built-in WebGL MP4 (No Blender needed)</option>
                <option value="blender">Primary Blender Only (Requires Bridge)</option>
              </select>
            </label>
            <button
              type="button"
              disabled={startingAuto || !script.trim()}
              onClick={handleAutoProduce}
              className="px-5 py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center gap-2"
            >
              {startingAuto ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
              {startingAuto ? 'Starting Auto-Production...' : 'Generate Voice, Shots & Render MP4'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">Spoken Narration</span>
              <span className="font-mono text-slate-400 tabular-nums">
                {words} words · ~{estSec.toFixed(1)}s est. (target {target}s) · {sentences.length} sentences
              </span>
            </div>
            <textarea
              rows={11}
              value={script}
              onChange={(e) => setScript(e.target.value)}
              placeholder="Write or paste the spoken narration for your cartoon short..."
              className="w-full rounded bg-[#0B0D12] border border-white/[0.1] p-3.5 text-sm leading-relaxed text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
            />
            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-slate-500">
                Status: {project.scriptApproved ? 'Approved for voiceover' : 'Draft (unapproved)'}
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave(project.scriptApproved, false)}
                className="px-3 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs font-medium text-slate-200"
              >
                Save Draft
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-2">
            <label className="block text-xs font-medium text-slate-300">Visual Arc Summary (Directs Shots)</label>
            <textarea
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="High-level visual beats and environment notes..."
              className="w-full rounded bg-[#0B0D12] border border-white/[0.1] p-3 text-xs leading-relaxed text-slate-200 focus:outline-none focus:border-amber-400"
            />
          </div>
        </div>

        <div className="lg:col-span-4 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-3">
            <h3 className="font-display text-sm font-semibold text-white">Short-Form Pacing Guide</h3>
            <ul className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
              <li className="border-l-2 border-amber-400/70 pl-2.5">
                <strong className="text-white block">1. Hook (0–3.5s)</strong>
                Start directly in the visual action or surprising premise.
              </li>
              <li className="border-l-2 border-white/20 pl-2.5">
                <strong className="text-white block">2. Setting & Goal</strong>
                Establish who, where, and what stands in their way.
              </li>
              <li className="border-l-2 border-white/20 pl-2.5">
                <strong className="text-white block">3. Escalation</strong>
                Show rising stakes, obstacles, or public doubt.
              </li>
              <li className="border-l-2 border-white/20 pl-2.5">
                <strong className="text-white block">4. Twist / Pivot</strong>
                Reveal the hidden motive or unexpected setback.
              </li>
              <li className="border-l-2 border-emerald-400/70 pl-2.5">
                <strong className="text-white block">5. Payoff</strong>
                Land a concrete visual victory or closing punchline.
              </li>
            </ul>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-4 space-y-2">
            <h3 className="font-display text-sm font-semibold text-white">Sentence Breakdown</h3>
            <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
              {sentences.map((s, idx) => (
                <div key={idx} className="text-xs text-slate-400 border-b border-white/[0.05] pb-1.5">
                  <span className="font-mono text-amber-400 mr-1.5">{idx + 1}.</span>
                  {s}
                </div>
              ))}
              {sentences.length === 0 ? (
                <div className="text-xs text-slate-500">Sentences will appear here as you draft.</div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <ResearchFactCheckPanel
        project={project}
        scriptOverride={script}
        onRunFactCheck={onRunResearch ? (force) => onRunResearch(script, force) : undefined}
      />
    </div>
  );
}
