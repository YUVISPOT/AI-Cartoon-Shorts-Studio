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

