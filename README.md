# AI Cartoon Shorts Studio

A local-first production workspace for creating vertical 3D cartoon shorts. The app combines AI-assisted story development, narration, shot planning, procedural audio, a Three.js preview and MP4 rendering.

## Requirements

- Node.js 22.12 or newer (Node 22 LTS recommended)
- npm
- A Gemini API key for AI story/script generation, shot planning and Gemini TTS
- An ElevenLabs API key only if you want to use ElevenLabs narration
- FFmpeg available on your system for final audio/video muxing

## Run on Windows

1. Extract the project folder.
2. Open PowerShell in that folder.
3. Install dependencies:

   ```powershell
   npm install
   ```

4. Create a `.env` file in the project root (or use your platform's Secrets panel) and add the keys you want to use:

   ```env
   GEMINI_API_KEY=your_gemini_api_key
   ELEVENLABS_API_KEY=your_elevenlabs_api_key
   PORT=3000
   ```

   Keep your real keys private. Do not commit `.env` or paste API keys into frontend source files.

5. Start the app:

   ```powershell
   npm run dev
   ```

6. Open the local URL printed in the terminal.

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Express + Vite development server |
| `npm run build` | Build the frontend for production |
| `npm run preview` | Preview the built frontend |
| `npm run lint` | Run the TypeScript type check |

## Production workflow

1. **Ideas** — generate concepts or enter an original idea.
2. **Script** — draft and refine narration.
3. **Audio** — create narration, music and sound effects, or upload a voice track.
4. **Cast & Shots** — configure characters and the 3D shot plan.
5. **3D Preview** — inspect the planned animation.
6. **Export MP4** — render a vertical video or a faster draft.

The dashboard also includes a script-to-video shortcut for users who already have a finished narration script.

## Notes

- Gemini and ElevenLabs are optional integrations; the available features depend on which keys are configured.
- The 540 × 960 option is intended for faster drafts. Use 1080 × 1920 for the final vertical export.
- Rendering uses a browser-based WebGL pipeline and FFmpeg. If rendering fails, check that Chromium/Playwright and FFmpeg are available in the environment.
- Project data and generated media are stored by the local server. Back up the app's data directory before deleting or moving the project folder.


## Video-production upgrades

- **Character continuity:** Shot regeneration locks the existing cast definitions and preserves all non-selected shots. Character seed/outfit definitions remain shared across shots.
- **Animation and facial motion:** Existing walk, march, stroll, gesture, expression and camera-keyframe animation is retained. Marked/lead actors receive deterministic mouth-shape changes driven by the existing word-alignment timing when available, with a cadence fallback; this is approximate viseme-style animation, not phoneme-perfect lip sync.
- **Cinematic direction:** Shot plans retain per-shot camera paths, easing, focal length and camera movement presets.
- **Subtitles:** The renderer creates an SRT track from shot narration and embeds it as a selectable MP4 subtitle stream. Timing uses the existing phrase alignment when available, with shot ranges as a fallback; it is not speech recognition.
- **Shot regeneration:** Use Preview > select a shot > Regenerate this shot. An optional direction can guide the replacement; the other shots and the locked cast are preserved.

For exact phoneme-level lip sync and word-level subtitle timing, add a forced-alignment/viseme provider in a later integration. The current implementation deliberately does not claim phoneme accuracy.
