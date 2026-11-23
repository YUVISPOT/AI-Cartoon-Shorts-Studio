#!/usr/bin/env python3
"""
Generate build/icon.png, build/icon.ico (multi-size PNG-in-ICO), and public/app-icon.png
from the generated studio artwork using ffmpeg + Python stdlib only.
"""
import os
import shutil
import struct
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD_DIR = os.path.join(ROOT, "build")
PUBLIC_DIR = os.path.join(ROOT, "public")
IMAGES_DIR = os.path.join(ROOT, "src", "assets", "images")

def find_source_artwork():
    if os.path.isdir(IMAGES_DIR):
        candidates = sorted(
            f for f in os.listdir(IMAGES_DIR)
            if f.startswith("studio_app_icon") and f.lower().endswith((".png", ".jpg", ".jpeg"))
        )
        if candidates:
            return os.path.join(IMAGES_DIR, candidates[-1])
    raise FileNotFoundError("Could not find studio_app_icon artwork in src/assets/images")

def resize_png(ffmpeg_bin: str, src: str, dst: str, size: int):
    subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            src,
            "-vf",
            f"scale={size}:{size}:flags=lanczos",
            dst,
        ],
        check=True,
    )

def write_ico(png_entries: list[tuple[int, bytes]], out_path: str):
    # ICONDIR header: reserved=0, type=1 (ICO), count=len(entries)
    count = len(png_entries)
    header = struct.pack("<HHH", 0, 1, count)
    offset = 6 + 16 * count
    dir_entries = []
    blobs = []
    for size, png_bytes in png_entries:
        dim = 0 if size >= 256 else size
        # bWidth, bHeight, bColorCount, bReserved, wPlanes, wBitCount, dwBytesInRes, dwImageOffset
        dir_entries.append(
            struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png_bytes), offset)
        )
        blobs.append(png_bytes)
        offset += len(png_bytes)
    with open(out_path, "wb") as f:
        f.write(header)
        for entry in dir_entries:
            f.write(entry)
        for blob in blobs:
            f.write(blob)

def main():
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg is required to generate desktop icons")
    src = find_source_artwork()
    os.makedirs(BUILD_DIR, exist_ok=True)
    os.makedirs(PUBLIC_DIR, exist_ok=True)

    icon_512 = os.path.join(BUILD_DIR, "icon.png")
    app_icon_128 = os.path.join(PUBLIC_DIR, "app-icon.png")
    icon_ico = os.path.join(BUILD_DIR, "icon.ico")

    resize_png(ffmpeg_bin, src, icon_512, 512)
    resize_png(ffmpeg_bin, src, app_icon_128, 128)

    sizes = [16, 32, 48, 64, 128, 256]
    entries = []
    with tempfile.TemporaryDirectory() as tmpdir:
        for sz in sizes:
            p = os.path.join(tmpdir, f"icon_{sz}.png")
            resize_png(ffmpeg_bin, icon_512, p, sz)
            with open(p, "rb") as rf:
                entries.append((sz, rf.read()))

    write_ico(entries, icon_ico)
    print(f"Generated {icon_512}, {icon_ico}, and {app_icon_128}")

if __name__ == "__main__":
    main()
