import { ArrowLeft, Film, Plus } from 'lucide-react';
import type { Project } from '../shared/types';

export const STAGES = [
  { id: 1, label: 'Ideas' },
  { id: 2, label: 'Script' },
  { id: 3, label: 'Audio' },
  { id: 4, label: 'Cast & Shots' },
  { id: 5, label: '3D Preview' },
  { id: 6, label: 'Export MP4' },
];

interface TopBarProps {
  project: Project | null;
  activeStage: number;
  onSelectStage: (stage: number) => void;
  onBackHome: () => void;
  onNewProject: () => void;
}

export function TopBar({
  project,
  activeStage,
  onSelectStage,
  onBackHome,
  onNewProject,
}: TopBarProps) {
  return (
    <header className="studio-topbar min-h-16 border-b border-white/[0.08] bg-[#0B0D12]/90 backdrop-blur-xl sticky top-0 z-40 px-3 sm:px-5 lg:px-8 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 md:flex-initial">
        {project ? (
          <button
            type="button"
            onClick={onBackHome}
            className="flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0 pr-2 border-r border-white/[0.08]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Projects
          </button>
        ) : null}
        <button
          type="button"
          onClick={onBackHome}
          className="flex items-center gap-2 text-left min-w-0 group"
        >
          <div className="brand-mark w-9 h-9 rounded-xl border flex items-center justify-center shrink-0">
            <Film className="w-[18px] h-[18px]" />
          </div>
          <span className="font-display font-bold text-[13px] sm:text-sm tracking-tight text-white truncate">
            AI Cartoon <span className="text-amber-300">Shorts</span> Studio
          </span>
        </button>
        {project ? (
          <span className="hidden xl:inline-block text-xs text-slate-400 truncate pl-2 border-l border-white/[0.08] max-w-[220px]">
            {project.title}
          </span>
        ) : null}
      </div>

      {project ? (
        <nav aria-label="Production stages" className="hidden md:flex items-center gap-1 overflow-x-auto">
          {STAGES.map((st) => {
            const isActive = activeStage === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => onSelectStage(st.id)}
                className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                  isActive
                    ? 'border-amber-400 text-amber-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="font-mono text-[11px] opacity-60 mr-1.5">{st.id}.</span>
                {st.label}
              </button>
            );
          })}
        </nav>
      ) : (
        <div className="hidden md:flex items-center gap-2 text-[10px] font-mono tracking-wide text-slate-500 whitespace-nowrap">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_9px_rgba(74,222,128,.6)]" />
          CREATIVE WORKSPACE <span className="text-slate-700">/</span> 9:16 VIDEO
        </div>
      )}

      {project ? <select className="stage-mobile-select md:hidden" aria-label="Choose production stage" value={activeStage} onChange={(e) => onSelectStage(Number(e.target.value))}>{STAGES.map((st) => <option key={st.id} value={st.id}>{st.id}. {st.label}</option>)}</select> : null}

      <div className="flex items-center gap-2 shrink-0">
        {project ? (
          <button
            type="button"
            onClick={() => onSelectStage(6)}
            className="topbar-primary px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors"
          >
            Render MP4
          </button>
        ) : (
          <button
            type="button"
            onClick={onNewProject}
            className="topbar-primary px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New Project
          </button>
        )}
      </div>
    </header>
  );
}
