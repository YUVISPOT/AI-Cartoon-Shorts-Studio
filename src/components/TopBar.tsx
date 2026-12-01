import { ArrowLeft, Film, Plus, Settings } from 'lucide-react';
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
  onOpenSettings: () => void;
}

export function TopBar({
  project,
  activeStage,
  onSelectStage,
  onBackHome,
  onNewProject,
  onOpenSettings,
}: TopBarProps) {
  return (
    <header className="h-14 border-b border-white/[0.08] bg-[#0B0D12]/95 backdrop-blur sticky top-0 z-40 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-3">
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
          <div className="w-7 h-7 rounded bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
            <Film className="w-4 h-4 text-amber-400" />
          </div>
          <span className="font-display font-semibold text-sm tracking-normal text-white truncate">
            AI Cartoon Shorts Studio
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
        <div className="hidden md:block text-xs text-slate-500 whitespace-nowrap">
          Vertical 9:16 · 1080×1920 · 30 fps · Blender + 2D Sprites · FFmpeg
        </div>
      )}

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenSettings}
          title="Studio Settings & Dependencies"
          className="p-2 rounded border border-white/[0.08] bg-[#13161E] hover:border-amber-400/50 text-slate-300 hover:text-white transition-colors"
        >
          <Settings className="w-3.5 h-3.5 text-amber-400" />
        </button>
        {project ? (
          <button
            type="button"
            onClick={() => onSelectStage(6)}
            className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors"
          >
            Render MP4
          </button>
        ) : (
          <button
            type="button"
            onClick={onNewProject}
            className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            New Project
          </button>
        )}
      </div>
    </header>
  );
}
