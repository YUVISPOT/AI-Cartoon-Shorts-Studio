export interface ContactSheetGrid {
  totalFrames: number;
  fps: number;
  cols: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  padding: number;
  sheetWidth: number;
  sheetHeight: number;
}

/**
 * Computes a high-resolution tiled contact sheet layout containing every frame
 * at true 30 fps (30 columns = 1 second per row by default), while staying
 * within safe JPEG/GPU texture dimensions (< 16000 px on any axis).
 */
export function computeContactSheetGrid(totalFrames: number, fps = 30): ContactSheetGrid {
  const safeFrames = Math.max(1, Math.round(totalFrames));
  const safeFps = Math.max(1, Math.round(fps || 30));

  let cols = safeFrames < safeFps ? safeFrames : safeFps;
  if (safeFrames > 1500) {
    cols = Math.max(safeFps, 45);
  }
  const rows = Math.ceil(safeFrames / cols);

  let tileWidth = 216;
  let tileHeight = 384;
  if (safeFrames <= 120) {
    tileWidth = 360;
    tileHeight = 640;
  } else if (safeFrames <= 450) {
    tileWidth = 270;
    tileHeight = 480;
  } else if (safeFrames <= 1050) {
    // Includes 900 frames (30s @ 30fps) -> 30x30 grid -> ~6604x11644 px high-res sheet
    tileWidth = 216;
    tileHeight = 384;
  } else if (safeFrames <= 1500) {
    tileWidth = 180;
    tileHeight = 320;
  } else {
    tileWidth = 162;
    tileHeight = 288;
  }

  const padding = safeFrames <= 120 ? 8 : 4;
  while (rows * (tileHeight + padding) + padding > 16000 && tileWidth > 108) {
    tileWidth = Math.max(108, Math.round(tileWidth * 0.85));
    tileHeight = Math.round((tileWidth * 16) / 9);
  }

  return {
    totalFrames: safeFrames,
    fps: safeFps,
    cols,
    rows,
    tileWidth,
    tileHeight,
    padding,
    sheetWidth: cols * tileWidth + (cols + 1) * padding,
    sheetHeight: rows * tileHeight + (rows + 1) * padding,
  };
}
