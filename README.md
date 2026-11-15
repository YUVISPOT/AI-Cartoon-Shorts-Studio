# AI Cartoon Shorts Studio

End-to-end 9:16 vertical animated cartoon shorts studio powered by Gemini, ElevenLabs / Gemini TTS, Three.js WebGL 4-pass cel shading + ink outlines, procedural music/SFX mixing (-14 LUFS mastering via FFmpeg), dialogue-driven lip-sync, word-highlighted subtitles, and headless Chromium MP4 rendering.

## Prerequisites

- **Bun** (`>= 1.2`) and/or **Node.js** (`>= 20`)
- **FFmpeg** (`ffmpeg` and `ffprobe` in `PATH`) for audio decoding/mastering and H.264 MP4 muxing
- **Playwright Chromium** (installed automatically via `bunx playwright install chromium` or `npx playwright install chromium` when rendering MP4s locally)

## Local Setup

1. Install dependencies (uses `bun.lock`):
   ```bash
   bun install
   ```
2. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Set `GEMINI_API_KEY` (and optionally `ELEVENLABS_API_KEY`) in `.env` or `.env.local`.
3. Install headless Chromium for MP4 export (only needed once locally if not already installed):
   ```bash
   bunx playwright install chromium
   ```
4. Start the development server on port 3000:
   ```bash
   bun run dev
   ```

## Production Build & Start

```bash
bun run build
bun run start
```

## Verification Commands

```bash
bun run lint   # TypeScript type-check (tsc --noEmit)
bun test       # Run backend and timing/cache unit tests
bun run build  # Build frontend & render entry bundle into dist/
```

## Storage & Data Folder

Project state, audio stems, stills, cached frames, and exported MP4 files are stored under `data/projects/<project-id>/`. The `data/projects/` directory and the built-in `demo-mountain-man` sample project are initialized automatically on server startup via `initStorage()`. Generated project folders are excluded from Git by `.gitignore`.

## Lip-Sync & Dialogue (narration is NOT character dialogue)

- Lip-sync is **off for every character by default**. The narrator voiceover never moves any character's mouth - not the
  pig, not soldiers, not whoever happens to be first or visible in a shot. Silent characters keep a resting/expression
  mouth plus idle blinking, breathing sway, head movement and occasional glances.
- A character only lip-syncs during a `DialogueSegment` in `ShotPlan.dialogue` whose `speakerId` is **exactly** that
  character's `CharacterDef.id` (`src/shared/dialogue.ts`). Segments with unknown speakers are dropped, never reassigned.
  If one character id is placed several times in a shot, only its first placement speaks.
- Visemes are derived from the dialogue line's own text / word timings - never from the combined narration track.
- Edit lines in **Cast & Shots → Character Dialogue**. The old per-actor `lipSync` flag is deprecated and ignored.
- Re-planning shots keeps dialogue lines whose speaker still exists.
- Regression tests: `src/engine/lipsync.test.ts` (Pig War narration case + explicit soldier-dialogue case).
