# AI Cartoon Shorts Studio (Desktop Edition)

End-to-end 9:16 vertical animated cartoon shorts studio powered by Gemini, ElevenLabs / Gemini TTS, Three.js WebGL 4-pass cel shading + ink outlines, procedural music/SFX mixing (-14 LUFS mastering via FFmpeg), live lip-sync, word-highlighted subtitles, Local Blender Bridge, and Electron desktop packaging.

## Windows Desktop Application

The application is fully transformed into a self-contained **Windows desktop application** using **Electron** and **electron-builder**.

- **Zero-Setup Experience**: Double-clicking the desktop shortcut launches Electron with a startup status screen, allocates free loopback ports, and automatically starts the Express backend + bundled `local_blender_bridge.py`.
- **Auto-Pairing**: Automatically pairs the Studio backend with the Local Blender Bridge over `127.0.0.1` without requiring manual pairing codes or terminals.
- **Secure Settings & API Key Management**: Access API keys, executable paths (Blender, Python, FFmpeg), and service diagnostics via the top-bar **Settings** modal. Stored securely in `userData` via DPAPI/AES-256-GCM encryption.
- **Tracked Process Management**: On exit, only child PIDs spawned by the application are terminated (never unrelated user Blender or Python processes).

## Building Windows Installers & Portable EXE

To compile and package the Windows desktop installers (`.exe` NSIS installer and portable `.exe` in `release/`):

```bash
# Compile desktop bundles and package using electron-builder
npm run desktop:build

# Or on Windows PowerShell:
.\build_windows_desktop.ps1
```

## Prerequisites & Local Development

- **Node.js** (`>= 20`) and **npm**
- **FFmpeg** (`ffmpeg` and `ffprobe`) for audio mastering and H.264 MP4 muxing

```bash
# Install dependencies
npm install

# Start development server on port 3000
npm run dev
```

## Verification & Build Commands

```bash
npm run lint           # TypeScript type-check (tsc --noEmit)
npm run build          # Build Vite SPA
npm run desktop:compile # Compile Electron main, preload, and server bundles
```

## Storage & Data Folder

Project state, audio stems, stills, cached frames, and exported MP4 files are stored under `userData/studio-data/projects/` (or local `data/projects/` in web dev mode). Access your data folder instantly via the application menu or Desktop Settings modal.


## Reference look ("ink explainer")

`artDirection.visualStyle = 'ink_explainer_3d'` (default for NEW projects; selectable on Stage 4) enables:

- `src/engine/referenceStyle.ts` — re-cuts the shot plan: beats <= 3.4 s, varied shot scale, always-moving camera,
  DOF on close-ups, lighting that follows night/morning cues, explosion/burst fx hints. Never splits dialogue shots.
- One-word `word_pop` captions at ~70 % frame height (`captionStyleForPlan`).
- A reference-style block in the Gemini shot-plan prompt.
- Fortress props: `stone_wall`, `gate_arch`, `pagoda_roof`, `arrow_cart` (82 arrows), `torch` (`src/engine/fortressProps.ts`).

Status: pure logic is unit-tested (`tsx --test src/engine/referenceStyle.test.ts src/shared/wordPopCaptions.test.ts`).
Fortress props, the Stage 4 selector and the server wiring were written without a renderer or dependencies available —
run `bun run lint`, `bun test`, and render a sample before relying on them. Not yet built: arrow-burst / fireball / rain
effects, a fortress biome (props currently sit on the existing biomes), shielded soldier crowds.
