# AI Cartoon Shorts Studio

End-to-end 9:16 vertical animated cartoon shorts studio powered by Gemini, ElevenLabs / Gemini TTS, Three.js WebGL 4-pass cel shading + ink outlines, procedural music/SFX mixing (-14 LUFS mastering via FFmpeg), live lip-sync, word-highlighted subtitles, and headless Chromium MP4 rendering.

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
## Automatic Character Models

Character casting is part of the normal shot-plan and Auto Produce flows. The script analysis returns a reusable cast with identity-specific appearance notes and aliases; the server then creates or reuses one image asset per detected character through the existing Gemini image provider. Generated character assets are stored in `data/assets/` and referenced from the saved shot plan, so they are reused across scenes and future projects when the same stable named identity is detected. Unnamed people are project-scoped to prevent unrelated roles from sharing a model.

The existing `GEMINI_API_KEY` and optional `GEMINI_IMAGE_MODEL` configuration are used; no additional provider or API key is introduced. Character-model generation failures are non-fatal: the existing animated procedural character renderer remains available, preserving scene rendering and lip-sync rather than failing the whole video.
