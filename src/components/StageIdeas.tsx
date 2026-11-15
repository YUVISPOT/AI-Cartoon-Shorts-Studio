import { useEffect, useState } from 'react';
import { ArrowRight, Check, Loader2, PenLine, Sparkles } from 'lucide-react';
import type { Project, StoryIdea } from '../shared/types';

interface StageIdeasProps {
  project: Project;
  onGenerateIdeas: (topic: string, genre: string, durationSec: number) => Promise<void>;
  onSelectIdea: (idea: StoryIdea, autoGenerateScript: boolean) => Promise<void>;
}

export function StageIdeas({ project, onGenerateIdeas, onSelectIdea }: StageIdeasProps) {
  const [topic, setTopic] = useState('');
  const [genre, setGenre] = useState(project.genre || 'Historical Triumph');
  const [duration, setDuration] = useState(Math.round(project.targetDurationSec || 42));
  const [loadingIdeas, setLoadingIdeas] = useState(false);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [showCustom, setShowCustom] = useState(false);

  const [customTitle, setCustomTitle] = useState('');
  const [customPremise, setCustomPremise] = useState('');
  const [customHook, setCustomHook] = useState('');
  const [customTwist, setCustomTwist] = useState('');

  useEffect(() => {
    setGenre(project.genre || 'Historical Triumph');
    setDuration(Math.round(project.targetDurationSec || 42));
  }, [project.id, project.genre, project.targetDurationSec]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingIdeas(true);
    try {
      await onGenerateIdeas(topic, genre, duration);
    } finally {
      setLoadingIdeas(false);
    }
  };

  const handleChoose = async (idea: StoryIdea, autoScript: boolean) => {
    setSelectingId(idea.id);
    try {
      await onSelectIdea(idea, autoScript);
    } finally {
      setSelectingId(null);
    }
  };

  const handleCustomSubmit = async (e: React.FormEvent, autoScript: boolean) => {
    e.preventDefault();
    if (!customTitle.trim() || !customPremise.trim()) return;
    const idea: StoryIdea = {
      id: `custom-${Date.now()}`,
      title: customTitle.trim(),
      premise: customPremise.trim(),
      genre,
      targetDurationSec: duration,
      hookLine: customHook.trim() || customPremise.trim(),
      twist: customTwist.trim() || 'An unexpected reversal brings the story home.',
      visualMoments: [customPremise.trim()],
      historicalStatus: 'Original Fiction',
    };
    await handleChoose(idea, autoScript);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h2 className="font-display text-xl font-semibold text-white">Stage 1: Story Ideas & Concept</h2>
          <p className="text-xs text-slate-400 mt-1">
            Generate 10 cartoon short ideas using Gemini or enter your own story concept.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCustom((v) => !v)}
          className="px-3.5 py-2 rounded border border-white/[0.12] bg-[#13161E] hover:bg-[#1A1E28] text-xs font-medium text-slate-200 flex items-center gap-1.5 self-start whitespace-nowrap shrink-0"
        >
          <PenLine className="w-3.5 h-3.5 text-amber-400" />
          {showCustom ? 'Hide Custom Composer' : 'Enter Custom Idea'}
        </button>
      </div>

      {/* Idea Generator Form */}
      <form onSubmit={handleGenerate} className="rounded-lg border border-white/[0.08] bg-[#13161E] p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-5 space-y-1.5">
          <label className="block text-xs font-medium text-slate-300">Theme or Topic (Optional)</label>
          <input
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g. unsung inventors, clever birds, lighthouse keeper..."
            className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
          />
        </div>
        <div className="md:col-span-3 space-y-1.5">
          <label className="block text-xs font-medium text-slate-300">Genre</label>
          <select
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
            className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-400"
          >
            <option value="Historical Triumph">Historical Triumph</option>
            <option value="Folklore Twist">Folklore Twist</option>
            <option value="Comic Rivalry">Comic Rivalry</option>
            <option value="Clever Animal Fable">Clever Animal Fable</option>
            <option value="Impossible Invention">Impossible Invention</option>
            <option value="Heartwarming Slice of Life">Heartwarming Slice of Life</option>
          </select>
        </div>
        <div className="md:col-span-2 space-y-1.5">
          <label className="block text-xs font-medium text-slate-300">
            Target (<span className="font-mono text-amber-300">{duration}s</span>)
          </label>
          <input
            type="number"
            min={18}
            max={75}
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value))}
            className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm font-mono text-white focus:outline-none focus:border-amber-400"
          />
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={loadingIdeas}
            className="w-full px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap h-[38px]"
          >
            {loadingIdeas ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {loadingIdeas ? 'Generating...' : '10 Ideas'}
          </button>
        </div>
      </form>

      {/* Custom Story Composer */}
      {showCustom ? (
        <form className="rounded-lg border border-amber-500/30 bg-[#13161E] p-5 space-y-4">
          <h3 className="font-display text-sm font-semibold text-white">Custom Story Idea</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-300">Title *</label>
              <input
                type="text"
                required
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="Story title"
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-300">Opening Hook Line</label>
              <input
                type="text"
                value={customHook}
                onChange={(e) => setCustomHook(e.target.value)}
                placeholder="First spoken sentence that hooks the viewer..."
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-300">Premise *</label>
              <textarea
                rows={3}
                required
                value={customPremise}
                onChange={(e) => setCustomPremise(e.target.value)}
                placeholder="What happens in this cartoon short?"
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-300">Twist / Payoff</label>
              <textarea
                rows={3}
                value={customTwist}
                onChange={(e) => setCustomTwist(e.target.value)}
                placeholder="The surprising reveal or ending payoff..."
                className="w-full rounded bg-[#0B0D12] border border-white/[0.12] px-3 py-2 text-sm text-white"
              />
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={(e) => handleCustomSubmit(e, false)}
              disabled={!customTitle.trim() || !customPremise.trim() || selectingId !== null}
              className="px-4 py-2 rounded border border-white/[0.15] text-xs font-medium text-slate-200 hover:bg-white/[0.05] disabled:opacity-40"
            >
              Use & Write Script Myself
            </button>
            <button
              type="button"
              onClick={(e) => handleCustomSubmit(e, true)}
              disabled={!customTitle.trim() || !customPremise.trim() || selectingId !== null}
              className="px-4 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs disabled:opacity-40"
            >
              Use & Generate Script with Gemini
            </button>
          </div>
        </form>
      ) : null}

      {/* Selected Idea Summary (if already chosen) */}
      {project.selectedIdea ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-[11px] font-mono text-emerald-400">
              ACTIVE CONCEPT · {project.selectedIdea.historicalStatus} · {project.selectedIdea.targetDurationSec}s
            </div>
            <div className="font-display font-semibold text-sm text-white">{project.selectedIdea.title}</div>
            <div className="text-xs text-slate-300">{project.selectedIdea.premise}</div>
          </div>
        </div>
      ) : null}

      {/* 10 Generated Ideas */}
      {project.ideas.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {project.ideas.map((idea, idx) => {
            const isSelected = project.selectedIdea?.id === idea.id;
            const busy = selectingId === idea.id;
            return (
              <div
                key={idea.id}
                className={`rounded-lg border p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isSelected
                    ? 'border-amber-400 bg-amber-500/[0.07]'
                    : 'border-white/[0.08] bg-[#13161E] hover:border-white/[0.16]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between gap-2">
                    <span>
                      #{idx + 1} · {idea.genre} · {idea.targetDurationSec}s
                    </span>
                    <span className="text-amber-300/90">{idea.historicalStatus}</span>
                  </div>
                  <h3 className="font-display text-base font-semibold text-white leading-snug">{idea.title}</h3>
                  <p className="text-xs text-slate-300 leading-relaxed">{idea.premise}</p>
                  <div className="text-xs border-l-2 border-amber-400/60 pl-3 py-0.5 text-slate-200 italic">
                    “{idea.hookLine}”
                  </div>
                  <div className="text-xs text-slate-400">
                    <span className="text-slate-300 font-medium">Twist:</span> {idea.twist}
                  </div>
                  {idea.visualMoments?.length ? (
                    <div className="text-[11px] text-slate-400">
                      <span className="text-slate-300 font-medium">Visuals:</span> {idea.visualMoments.join(' · ')}
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleChoose(idea, false)}
                    className="px-3 py-1.5 rounded border border-white/[0.12] hover:bg-white/[0.05] text-xs font-medium text-slate-300 whitespace-nowrap"
                  >
                    Select Only
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleChoose(idea, true)}
                    className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isSelected ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <ArrowRight className="w-3.5 h-3.5" />
                    )}
                    {busy ? 'Writing Script...' : 'Select & Generate Script'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-white/[0.12] p-8 text-center text-xs text-slate-400">
          Click <strong className="text-amber-300">10 Ideas</strong> above to brainstorm concepts with Gemini, or open <strong className="text-slate-200">Enter Custom Idea</strong> to write your own.
        </div>
      )}
    </div>
  );
}
