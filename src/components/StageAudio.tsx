import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Mic,
  Music2,
  ShieldCheck,
  Sliders,
  Upload,
  Volume2,
} from 'lucide-react';
import { api, type ElevenLabsVoiceOption } from '../lib/api';
import type { Project, ShotPlan } from '../shared/types';

interface StageAudioProps {
  project: Project;
  elevenlabsConfigured: boolean;
  elevenlabsVoices: ElevenLabsVoiceOption[];
  onGenerateTts: (opts: {
    provider: 'elevenlabs' | 'gemini';
    voiceId?: string;
    modelId?: string;
    voiceName?: string;
    voiceStyle?: string;
  }) => Promise<boolean | void>;
  onUploadVoice: (file: File) => Promise<boolean | void>;
  onMixAudio: (musicEnabled: boolean, sfxEnabled: boolean, musicMood: ShotPlan['musicMood']) => Promise<boolean | void>;
  onProjectUpdate?: (updated: Project) => void;
  onAdvance: () => void;
}

const GEMINI_VOICES = [
  { id: 'Charon', label: 'Charon (Deep Documentary)' },
  { id: 'Kore', label: 'Kore (Crisp Storyteller)' },
  { id: 'Puck', label: 'Puck (Lively & Playful)' },
  { id: 'Fenrir', label: 'Fenrir (Bold & Dramatic)' },
  { id: 'Zephyr', label: 'Zephyr (Warm & Gentle)' },
];

const MOODS: { id: ShotPlan['musicMood']; label: string }[] = [
  { id: 'folk_march', label: 'Folk March (Pluck, Bansuri & Dholak)' },
  { id: 'brass_parade', label: 'Town Parade (Crisp Snare & Pluck)' },
  { id: 'mystery_box', label: 'Music Box & Pad (Reflective)' },
  { id: 'desert_drum', label: 'Desert Caravan Drum' },
  { id: 'workshop_tick', label: 'Inventor Clockwork' },
];

export function StageAudio({
  project,
  elevenlabsConfigured,
  elevenlabsVoices,
  onGenerateTts,
  onUploadVoice,
  onMixAudio,
  onProjectUpdate,
  onAdvance,
}: StageAudioProps) {
  const [mode, setMode] = useState<'elevenlabs' | 'tts' | 'upload'>(
    project.audio.mode || (elevenlabsConfigured ? 'elevenlabs' : 'tts')
  );
  const [elVoiceId, setElVoiceId] = useState(
    project.audio.elevenlabsVoiceId || elevenlabsVoices[0]?.id || 'JBFqnCBsd6RMkjVDRZzb'
  );
  const [voiceName, setVoiceName] = useState(
    GEMINI_VOICES.some((v) => v.id === project.audio.voiceName) ? project.audio.voiceName : 'Charon'
  );
  const [voiceStyle, setVoiceStyle] = useState(project.audio.voiceStyle || 'Warm, expressive cartoon storyteller');
  const [musicEnabled, setMusicEnabled] = useState(project.audio.musicEnabled);
  const [sfxEnabled, setSfxEnabled] = useState(project.audio.sfxEnabled);
  const [musicMood, setMusicMood] = useState<ShotPlan['musicMood']>(project.audio.musicMood || 'folk_march');
  const [busyTts, setBusyTts] = useState(false);
  const [busyUpload, setBusyUpload] = useState(false);
  const [busyMix, setBusyMix] = useState(false);
  const [busyTimings, setBusyTimings] = useState(false);
  const [busyAudioQa, setBusyAudioQa] = useState(false);
  const [audioQaErr, setAudioQaErr] = useState<string | null>(null);
  const [timingsError, setTimingsError] = useState<string | null>(null);
  const [cacheBust, setCacheBust] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const timingsFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMode(project.audio.mode || (elevenlabsConfigured ? 'elevenlabs' : 'tts'));
    setElVoiceId(project.audio.elevenlabsVoiceId || elevenlabsVoices[0]?.id || 'JBFqnCBsd6RMkjVDRZzb');
    setVoiceName(GEMINI_VOICES.some((v) => v.id === project.audio.voiceName) ? project.audio.voiceName : 'Charon');
    setVoiceStyle(project.audio.voiceStyle || 'Warm, expressive cartoon storyteller');
    setMusicEnabled(project.audio.musicEnabled);
    setSfxEnabled(project.audio.sfxEnabled);
    setMusicMood(project.audio.musicMood || 'folk_march');
  }, [
    project.id,
    project.audio.mode,
    project.audio.elevenlabsVoiceId,
    project.audio.voiceName,
    project.audio.voiceStyle,
    project.audio.musicEnabled,
    project.audio.sfxEnabled,
    project.audio.musicMood,
    elevenlabsConfigured,
    elevenlabsVoices,
  ]);

  const handleElevenLabsTts = async () => {
    setBusyTts(true);
    try {
      const ok = await onGenerateTts({
        provider: 'elevenlabs',
        voiceId: elVoiceId,
        modelId: project.audio.elevenlabsModelId || 'eleven_multilingual_v2',
      });
      if (ok !== false) setCacheBust((c) => c + 1);
    } finally {
      setBusyTts(false);
    }
  };

  const handleGeminiTts = async () => {
    setBusyTts(true);
    try {
      const ok = await onGenerateTts({
        provider: 'gemini',
        voiceName,
        voiceStyle,
      });
      if (ok !== false) setCacheBust((c) => c + 1);
    } finally {
      setBusyTts(false);
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyUpload(true);
    try {
      const ok = await onUploadVoice(file);
      if (ok !== false) setCacheBust((c) => c + 1);
    } finally {
      setBusyUpload(false);
      e.target.value = '';
    }
  };

  const handleMix = async () => {
    setBusyMix(true);
    try {
      const ok = await onMixAudio(musicEnabled, sfxEnabled, musicMood);
      if (ok !== false) setCacheBust((c) => c + 1);
    } finally {
      setBusyMix(false);
    }
  };

  const handleImportTimings = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusyTimings(true);
    setTimingsError(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw);
      const updated = await api.importTimings(project.id, { timingsJson: parsed });
      onProjectUpdate?.(updated);
    } catch (err) {
      setTimingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTimings(false);
    }
  };

  const handleRunAudioQa = async (force = false) => {
    setBusyAudioQa(true);
    setAudioQaErr(null);
    try {
      const res = await api.runAudioQa(project.id, force);
      onProjectUpdate?.(res.project);
    } catch (err) {
      setAudioQaErr(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAudioQa(false);
    }
  };

  const rep = project.audio.mixReport;
  const alignmentLabel = project.timing?.alignmentEngine || 'rms_syllable_dp';
  const audioQa = project.audioQa;
  const transcribeCalls = project.geminiBudgets?.transcribeCalls ?? 0;
  const transcribeLimit = project.geminiBudgets?.transcribeLimit ?? 30;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 3: Voiceover, Music & SFX Mix</h2>
          <p className="text-xs text-slate-400 mt-1">
            Generate AI narrator voiceover via ElevenLabs or Gemini TTS, or upload your own recording, then align syllables and master stems at -14 LUFS.
          </p>
        </div>
        <button
          type="button"
          onClick={onAdvance}
          className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 self-start whitespace-nowrap"
        >
          Continue to Cast & Shots
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Voiceover Source */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2">
                <Mic className="w-4 h-4 text-amber-400" />
                <h3 className="font-display text-sm font-semibold text-white">Voiceover Source</h3>
              </div>
              <div className="flex rounded border border-white/[0.1] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setMode('elevenlabs')}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap ${
                    mode === 'elevenlabs' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  ElevenLabs
                </button>
                <button
                  type="button"
                  onClick={() => setMode('tts')}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap ${
                    mode === 'tts' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Gemini TTS
                </button>
                <button
                  type="button"
                  onClick={() => setMode('upload')}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap ${
                    mode === 'upload' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Upload Audio
                </button>
              </div>
            </div>

            {mode === 'elevenlabs' ? (
              <div className="space-y-3">
                {!elevenlabsConfigured ? (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                    <span>
                      <strong className="font-semibold">ELEVENLABS_API_KEY is not configured.</strong> Add <code className="font-mono">ELEVENLABS_API_KEY</code> in Settings &gt; Secrets (or <code className="font-mono">.env</code>) to generate ElevenLabs voices, or switch to Gemini TTS / Upload Audio.
                    </span>
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">ElevenLabs Narrator Voice</label>
                  <select
                    value={elVoiceId}
                    onChange={(e) => setElVoiceId(e.target.value)}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
                  >
                    {elevenlabsVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} — {v.description}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="text-[11px] text-slate-400">
                  Uses ElevenLabs <code className="font-mono">eleven_multilingual_v2</code> MP3 output decoded cleanly to 48 kHz WAV for exact syllable alignment and -14 LUFS mastering.
                </p>
                <button
                  type="button"
                  onClick={handleElevenLabsTts}
                  disabled={busyTts || !project.script.trim()}
                  className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2"
                >
                  {busyTts ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                  {busyTts ? 'Generating ElevenLabs Voiceover...' : 'Generate ElevenLabs Voiceover & Align'}
                </button>
              </div>
            ) : mode === 'tts' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">Gemini TTS Voice</label>
                  <select
                    value={voiceName}
                    onChange={(e) => setVoiceName(e.target.value)}
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
                  >
                    {GEMINI_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">Delivery Style</label>
                  <input
                    type="text"
                    value={voiceStyle}
                    onChange={(e) => setVoiceStyle(e.target.value)}
                    placeholder="e.g. Warm, grounded documentary narrator"
                    className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleGeminiTts}
                  disabled={busyTts || !project.script.trim()}
                  className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-white/[0.08] disabled:text-slate-400 disabled:border disabled:border-white/10 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs flex items-center justify-center gap-2"
                >
                  {busyTts ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                  {busyTts ? 'Generating Gemini TTS Narration...' : 'Generate Gemini Voiceover & Align'}
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-slate-400 leading-relaxed">
                  Upload a recorded <code className="font-mono">.wav</code>, <code className="font-mono">.mp3</code>, or <code className="font-mono">.m4a</code> voiceover. FFmpeg will decode it and align every sentence to exact frames.
                </p>
                <input
                  ref={fileRef}
                  type="file"
                  accept="audio/*"
                  onChange={handleFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={busyUpload}
                  className="w-full py-6 rounded border border-dashed border-white/20 hover:border-amber-400/60 bg-[#0B0D12] text-xs font-medium text-slate-200 flex flex-col items-center justify-center gap-2 transition-colors"
                >
                  {busyUpload ? <Loader2 className="w-5 h-5 animate-spin text-amber-400" /> : <Upload className="w-5 h-5 text-amber-400" />}
                  {busyUpload ? 'Decoding & aligning syllables...' : 'Choose Voiceover Audio File'}
                </button>
              </div>
            )}

            <div className="pt-3 border-t border-white/[0.06] space-y-2">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="text-slate-400 shrink-0">Active Voiceover</span>
                <span className="font-mono text-slate-200 truncate">
                  {project.audio.hasVoiceAudio
                    ? `${project.audio.voiceFileName || 'voice.wav'} · ${project.audio.voiceDurationSec?.toFixed(2)}s`
                    : 'Not yet generated or uploaded'}
                </span>
              </div>
              {project.audio.hasVoiceAudio ? (
                <audio
                  controls
                  src={`/api/projects/${encodeURIComponent(project.id)}/audio/voice?v=${cacheBust}`}
                  className="w-full h-9"
                />
              ) : null}
            </div>
          </div>
        </div>

        {/* Right: Music, SFX & Mastering */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-white/[0.08] pb-3">
              <Music2 className="w-4 h-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">Procedural Score & Sound Effects</h3>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Musical Instrumentation Mood</label>
                <select
                  value={musicMood}
                  onChange={(e) => setMusicMood(e.target.value as ShotPlan['musicMood'])}
                  className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
                >
                  {MOODS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center gap-2.5 rounded border border-white/[0.08] bg-[#0B0D12] p-3 cursor-pointer text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={musicEnabled}
                    onChange={(e) => setMusicEnabled(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Background Score (-6 dB)
                </label>
                <label className="flex items-center gap-2.5 rounded border border-white/[0.08] bg-[#0B0D12] p-3 cursor-pointer text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={sfxEnabled}
                    onChange={(e) => setSfxEnabled(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Foley & SFX Cues (-6 dB)
                </label>
              </div>

              <button
                type="button"
                onClick={handleMix}
                disabled={busyMix}
                className="w-full py-2.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 font-semibold text-xs flex items-center justify-center gap-2"
              >
                {busyMix ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sliders className="w-3.5 h-3.5" />}
                {busyMix ? 'Synthesizing & Mastering...' : 'Synthesize Score, SFX & Master (-14 LUFS)'}
              </button>
            </div>

            {project.audio.hasMixedAudio ? (
              <div className="pt-3 border-t border-white/[0.06] space-y-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-mono text-slate-400">Mastered Mix (-14 LUFS / -1.3 dBTP)</div>
                  <audio
                    controls
                    src={`/api/projects/${encodeURIComponent(project.id)}/audio/master?v=${cacheBust}`}
                    className="w-full h-9"
                  />
                </div>
                {rep ? (
                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono bg-[#0B0D12] rounded p-3 border border-white/[0.06] tabular-nums">
                    <div>
                      <span className="text-slate-500 block">Master LUFS</span>
                      <span className="text-emerald-400">{rep.masterLufs} LUFS</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">True Peak</span>
                      <span className="text-slate-200">{rep.masterTruePeakDbtp} dBTP</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Music / SFX Rel</span>
                      <span className="text-slate-200">{rep.musicRelDb} / {rep.sfxRelDb} dB</span>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Aligned Phrase Timing Table + Timings Import/Export */}
      <div className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-white">
              Word &amp; Speech-to-Frame Alignment
            </h3>
            {project.timing ? (
              <div className="text-xs font-mono text-slate-400 tabular-nums mt-0.5">
                Engine: <span className="text-amber-300">{alignmentLabel}</span> · {project.timing.duration.toFixed(2)}s · {project.timing.frames} frames @ 30 fps · {project.timing.rateSylPerSec.toFixed(2)} syl/s · {project.timing.phrases.length} phrases
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={timingsFileRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportTimings}
              className="hidden"
            />
            <button
              type="button"
              disabled={busyTimings}
              onClick={() => timingsFileRef.current?.click()}
              className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {busyTimings ? <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" /> : <Upload className="w-3.5 h-3.5 text-amber-400" />}
              Import timings.json
            </button>
            <a
              href={`/api/projects/${encodeURIComponent(project.id)}/timings.json`}
              download={`${project.id}-timings.json`}
              className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              Export timings.json
            </a>
            <a
              href={`/api/projects/${encodeURIComponent(project.id)}/script.txt`}
              download={`${project.id}-script.txt`}
              className="px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#0B0D12] hover:bg-white/[0.05] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5 text-slate-300" />
              script.txt
            </a>
          </div>
        </div>

        {timingsError ? (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {timingsError}
          </div>
        ) : null}

        {project.timing?.phrases?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400 font-mono text-[11px]">
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Frames</th>
                  <th className="py-2 pr-3">Voice Role</th>
                  <th className="py-2">Spoken Phrase</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {project.timing.phrases.map((ph, i) => {
                  const matchedScene = project.masterTimeline?.scenes?.[i] || project.shotPlan?.shots?.[i];
                  const speakerId = matchedScene?.speakerId;
                  return (
                    <tr key={i} className="text-slate-300">
                      <td className="py-2 pr-3 font-mono text-amber-400 tabular-nums">{i + 1}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {ph.start.toFixed(2)}s – {ph.end.toFixed(2)}s
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap text-slate-400">
                        {ph.f0}..{ph.f1}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] whitespace-nowrap">
                        {speakerId ? (
                          <span className="text-emerald-300">Speaker: {speakerId} (Lip-Sync)</span>
                        ) : (
                          <span className="text-slate-400">Narrator (Mouths Closed)</span>
                        )}
                      </td>
                      <td className="py-2">{ph.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            Generate AI narration, upload audio, or import <code className="font-mono">timings.json</code> to align every word and sentence to exact 30 fps frame boundaries.
          </div>
        )}
      </div>

      {/* Audio QA Word-by-Word Check (Gemini 3.5 Transcribe) */}
      <section
        aria-label="Audio QA Voiceover Check"
        className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
              <h3 className="font-display text-sm font-semibold text-white">
                Audio QA Word-by-Word Check (Gemini 3.5 Transcribe)
              </h3>
              {audioQa ? (
                <span className="text-[11px] font-mono text-slate-400">
                  {audioQa.modelUsed} · {audioQa.cached ? 'cached' : audioQa.fallbackUsed ? 'fallback' : 'live'}
                </span>
              ) : null}
            </div>
            <p className="text-xs text-slate-400">
              Transcribes synthesized or uploaded audio (chunked for any file size) and flags missing, mispronounced, or extra words in Preview QA without modifying script or timing.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              Transcribe Budget: {transcribeCalls}/{transcribeLimit}
            </span>
            <button
              type="button"
              onClick={() => handleRunAudioQa(true)}
              disabled={!project.audio.hasVoiceAudio || busyAudioQa}
              data-testid="run-audio-qa-btn"
              className="px-3 py-1.5 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-amber-300 flex items-center gap-1.5 whitespace-nowrap"
            >
              {busyAudioQa ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              {busyAudioQa ? 'Checking Audio...' : audioQa ? 'Re-check Audio QA' : 'Run Audio QA'}
            </button>
          </div>
        </div>

        {audioQaErr ? (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {audioQaErr}
          </div>
        ) : null}

        {audioQa ? (
          <div className="space-y-3">
            {audioQa.fallbackUsed && audioQa.fallbackReason ? (
              <div className="rounded border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Fallback mode active: {audioQa.fallbackReason}
              </div>
            ) : null}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono bg-[#0B0D12] rounded p-3 border border-white/[0.06] tabular-nums">
              <div>
                <span className="text-slate-500 block text-[11px]">Word Accuracy</span>
                <span className={audioQa.wordAccuracyPct >= 95 ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}>
                  {audioQa.wordAccuracyPct}%
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[11px]">Words Heard / Script</span>
                <span className="text-slate-200">
                  {audioQa.transcribedWordCount} / {audioQa.expectedWordCount}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[11px]">Chunks Processed</span>
                <span className="text-slate-200">{audioQa.chunksProcessed}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[11px]">Flagged Issues</span>
                <span className={audioQa.issues.length > 0 ? 'text-rose-300 font-semibold' : 'text-emerald-300'}>
                  {audioQa.issues.length}
                </span>
              </div>
            </div>

            {audioQa.issues.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Every script word matched cleanly with zero missing, mispronounced, or extra words.</span>
              </div>
            ) : (
              <ul className="space-y-1.5 max-h-48 overflow-y-auto pr-1 text-xs">
                {audioQa.issues.map((issue) => (
                  <li
                    key={issue.id}
                    className="rounded border border-white/[0.08] bg-[#0B0D12] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className={issue.severity === 'error' ? 'text-rose-200' : 'text-amber-200'}>
                      <span className="font-mono font-semibold mr-2">{issue.code}</span>
                      {issue.evidence}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      Shot #{issue.shotIndex + 1} · {issue.startSec.toFixed(2)}s
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            Generate or upload voiceover above to run automatic word-by-word Audio QA with <code className="font-mono">gemini-3.5-transcribe</code>.
          </div>
        )}
      </section>
    </div>
  );
}
