# Local Blender Bridge Setup (Windows 11 · Steam Blender · RTX 2050 / 8 GB RAM)

Use your laptop's native **Blender** installation automatically inside **AI Cartoon Shorts Studio** without manual `.zip` exports, manual `.blend` imports, or opening Blender yourself.

## Recommended Defaults for Your Hardware
- **Blender Path**: `C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe`
- **GPU**: NVIDIA RTX 2050 (4 GB VRAM) · OptiX / CUDA auto-detected
- **RAM**: 8 GB System RAM
- **Default Preset**: **Draft (Recommended Start)** — `EEVEE` · `16 samples` · `540×960` (conservative starter default for 8 GB RAM + RTX 2050 4 GB VRAM; **Balanced 720×1280** and **High Quality 1080×1920** with optional **Cycles GPU** available in Stage 6).

---

## Quick Start (Windows 11 PowerShell)

1. Download **`local_blender_bridge.py`** and **`install_local_blender_bridge.ps1`** from Stage 6 (**Blender Bridge Settings**) into the same folder.
2. Run the automated PowerShell setup script:

```powershell
powershell -ExecutionPolicy Bypass -File .\install_local_blender_bridge.ps1
```

Or launch the bridge directly with Python (`py`, not `python3`):

```powershell
py -3 local_blender_bridge.py
```

3. Note the **6-character Pairing Code** printed in the console, open **Stage 6 -> Blender Bridge Settings**, enter the code, and click **Pair Bridge**.
4. Enable **AUTOMATIC LOCAL BLENDER RENDERING**. Every new video generation or Stage 6 render will automatically render through your local Blender, return batches of rendered frames, mux mastered AAC audio via FFmpeg, and display the final MP4 in Stage 6.

---

## Hosted HTTPS Preview vs Local Studio (`http://localhost:3000`)

Modern browsers (Chrome / Edge) sometimes block HTTPS pages (`https://ais-dev-*.run.app` or `https://ais-pre-*.run.app`) from calling `http://127.0.0.1:17420` (Mixed Content / Private Network Access).

- **Option A (Recommended for Automatic Local Blender)**: Run Studio locally on Windows so both Studio and the bridge run on loopback:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\start_local_studio.ps1
  ```
  Then open **http://localhost:3000** in your browser.
- **Option B (Hosted Studio)**: Keep **`local_blender_bridge.py`** running on `127.0.0.1:17420`. If Chrome shows *"Blocked by browser HTTPS policy"*, click the lock/site-settings icon and allow **Insecure content** / **Local network access**, or run Option A.
- **Option C (Remote Worker / Offline Kit)**: The existing remote `blender_worker.py` and Offline Scene Kit `.zip` workflows remain available in Stage 6.
