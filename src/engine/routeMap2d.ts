import { INK, WORLD_INK } from './toonbase';

export interface RouteMap2DParams {
  /** 'around' (Shot 7: unbroken ridge + red 70km detour) or 'route' (Shot 10: carved pass + green shortcut) */
  mode: 'around' | 'route';
  /** 0..1 animated draw progress for the long 70km red detour route */
  routeLongReveal: number;
  /** 0..1 opacity multiplier for the long red detour route */
  routeLongAlpha: number;
  /** 0..1 animated draw progress for the short green pass route (Shot 10) */
  routeShortReveal: number;
  /** 0..1 opacity multiplier for the short green route */
  routeShortAlpha: number;
  /** Frame counter used for subtle pulse/travel animation */
  frame: number;
  /** Optional subtle zoom factor (~1.00 .. 1.09) derived from S.cam */
  zoom?: number;
  /** Optional normalized pan offset derived from S.cam */
  panX?: number;
  panY?: number;
  /** Pulse intensity (>= 1) at the CLINIC marker when help arrives or shortcut finishes */
  arrivePulse?: number;
  /** Celebratory shortcut burst intensity (>= 0) on cue word */
  shortcutComplete?: boolean;
  /** Optional actor-derived walker tint list for Shot 10 tiny travelers */
  walkerColors?: string[];
}

interface Vec2 {
  x: number;
  y: number;
}

const VILLAGE_PT: Vec2 = { x: 148, y: 516 };
const CLINIC_PT: Vec2 = { x: 162, y: 218 };

// Winding 70km detour around the far eastern flank of the unbroken ridge
const LONG_DETOUR_PTS: Vec2[] = [
  { x: 148, y: 516 },
  { x: 214, y: 536 },
  { x: 304, y: 534 },
  { x: 392, y: 504 },
  { x: 454, y: 446 },
  { x: 472, y: 368 },
  { x: 446, y: 288 },
  { x: 368, y: 238 },
  { x: 266, y: 218 },
  { x: 162, y: 218 },
];

// Direct 1km shortcut straight through the carved canyon gap
const SHORT_CUT_PTS: Vec2[] = [
  { x: 148, y: 516 },
  { x: 152, y: 438 },
  { x: 156, y: 368 },
  { x: 159, y: 294 },
  { x: 162, y: 218 },
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function polylineLength(pts: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function samplePolyline(pts: Vec2[], t: number): { points: Vec2[]; tip: Vec2; angle: number } {
  const ct = clamp01(t);
  if (pts.length === 0) return { points: [], tip: { x: 0, y: 0 }, angle: 0 };
  if (pts.length === 1 || ct <= 0) {
    return { points: [pts[0]], tip: pts[0], angle: 0 };
  }
  const total = polylineLength(pts);
  const target = ct * total;
  const out: Vec2[] = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (acc + seg >= target) {
      const u = seg > 1e-4 ? (target - acc) / seg : 1;
      const tip = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
      out.push(tip);
      return { points: out, tip, angle: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    out.push(b);
    acc += seg;
  }
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  return {
    points: [...pts],
    tip: last,
    angle: Math.atan2(last.y - prev.y, last.x - prev.x),
  };
}

function strokeSmoothPath(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawBadgePill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  title: string,
  subtitle: string | null,
  bgHex: string,
  textHex: string,
  inkW: number,
  titleSize = 16
): void {
  ctx.save();
  ctx.font = `900 ${titleSize}px "Arial Black", "Segoe UI", system-ui, sans-serif`;
  const titleW = ctx.measureText(title).width;
  let subW = 0;
  if (subtitle) {
    ctx.font = `800 11px "Segoe UI", system-ui, sans-serif`;
    subW = ctx.measureText(subtitle).width;
  }
  const boxW = Math.max(titleW, subW) + 24;
  const boxH = subtitle ? titleSize + 24 : titleSize + 14;
  const x = cx - boxW * 0.5;
  const y = cy - boxH * 0.5;

  // Soft ink drop shadow
  ctx.fillStyle = INK;
  drawRoundedRect(ctx, x + 2.5, y + 3, boxW, boxH, 10);
  ctx.fill();

  // Main pill body with character plum ink border
  ctx.fillStyle = bgHex;
  drawRoundedRect(ctx, x, y, boxW, boxH, 10);
  ctx.fill();
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (subtitle) {
    ctx.font = `800 10.5px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = textHex === '#ffffff' ? '#fef3c7' : '#7a5238';
    ctx.fillText(subtitle, cx, y + 11.5);
    ctx.font = `900 ${titleSize}px "Arial Black", "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = textHex;
    ctx.fillText(title, cx, y + 26.5);
  } else {
    ctx.font = `900 ${titleSize}px "Arial Black", "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = textHex;
    ctx.fillText(title, cx, cy + 0.5);
  }
  ctx.restore();
}

function drawCompassRose(ctx: CanvasRenderingContext2D, cx: number, cy: number, inkW: number): void {
  ctx.save();
  ctx.translate(cx, cy);

  ctx.fillStyle = '#fff9ec';
  ctx.strokeStyle = INK;
  ctx.lineWidth = inkW * 0.9;
  ctx.beginPath();
  ctx.arc(0, 0, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Crosshair ticks
  ctx.beginPath();
  ctx.moveTo(-20, 0);
  ctx.lineTo(-13, 0);
  ctx.moveTo(13, 0);
  ctx.lineTo(20, 0);
  ctx.moveTo(0, 13);
  ctx.lineTo(0, 20);
  ctx.stroke();

  // North crimson spear + South cream spear
  ctx.fillStyle = '#e04235';
  ctx.beginPath();
  ctx.moveTo(0, -19);
  ctx.lineTo(6.5, 0);
  ctx.lineTo(-6.5, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#e7d5b5';
  ctx.beginPath();
  ctx.moveTo(0, 16);
  ctx.lineTo(5.5, 0);
  ctx.lineTo(-5.5, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Crisp N badge
  ctx.fillStyle = INK;
  ctx.font = '900 11px "Arial Black", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', 0, -34);
  ctx.restore();
}

function drawMountainRange(
  ctx: CanvasRenderingContext2D,
  isShortcut: boolean,
  inkW: number
): void {
  ctx.save();

  // Base meadow shadow halo around the ridge feet
  ctx.fillStyle = 'rgba(130, 102, 74, 0.16)';
  ctx.beginPath();
  ctx.ellipse(274, 386, 206, 62, 0, 0, Math.PI * 2);
  ctx.fill();

  const drawPeakPolygon = (
    poly: Vec2[],
    ridgeSpine: Vec2[],
    fillLight: string,
    fillShadow: string
  ) => {
    ctx.beginPath();
    ctx.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
    ctx.closePath();
    ctx.fillStyle = fillLight;
    ctx.fill();

    // Right-hand shadow facet clipped inside the polygon
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(ridgeSpine[0].x, ridgeSpine[0].y);
    for (let i = 1; i < ridgeSpine.length; i++) ctx.lineTo(ridgeSpine[i].x, ridgeSpine[i].y);
    ctx.lineTo(poly[poly.length - 1].x + 20, poly[poly.length - 1].y + 20);
    ctx.lineTo(poly[0].x - 20, poly[0].y + 20);
    ctx.closePath();
    ctx.fillStyle = fillShadow;
    ctx.fill();
    ctx.restore();

    // Character-style dark-plum outer contour
    ctx.beginPath();
    ctx.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
    ctx.closePath();
    ctx.lineWidth = inkW * 1.15;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Sketchy internal ridge spine ink lines
    ctx.beginPath();
    ctx.moveTo(ridgeSpine[0].x, ridgeSpine[0].y);
    for (let i = 1; i < ridgeSpine.length; i++) ctx.lineTo(ridgeSpine[i].x, ridgeSpine[i].y);
    ctx.lineWidth = inkW * 0.85;
    ctx.strokeStyle = INK;
    ctx.stroke();
  };

  if (!isShortcut) {
    // Unbroken rocky ridge blocking the straight line between VILLAGE and CLINIC
    drawPeakPolygon(
      [
        { x: 64, y: 404 },
        { x: 96, y: 344 },
        { x: 138, y: 320 },
        { x: 168, y: 344 },
        { x: 214, y: 306 },
        { x: 266, y: 332 },
        { x: 314, y: 296 },
        { x: 368, y: 328 },
        { x: 416, y: 348 },
        { x: 438, y: 392 },
        { x: 396, y: 422 },
        { x: 318, y: 416 },
        { x: 234, y: 424 },
        { x: 146, y: 418 },
        { x: 82, y: 418 },
      ],
      [
        { x: 138, y: 320 },
        { x: 152, y: 378 },
        { x: 214, y: 306 },
        { x: 226, y: 382 },
        { x: 314, y: 296 },
        { x: 324, y: 382 },
        { x: 416, y: 348 },
      ],
      '#cfa77b',
      '#a87f58'
    );
  } else {
    // Left half of the split ridge (west of carved gap x=130..186)
    drawPeakPolygon(
      [
        { x: 56, y: 404 },
        { x: 82, y: 346 },
        { x: 112, y: 324 },
        { x: 134, y: 336 },
        { x: 130, y: 416 },
        { x: 76, y: 418 },
      ],
      [
        { x: 112, y: 324 },
        { x: 114, y: 392 },
      ],
      '#cfa77b',
      '#a87f58'
    );

    // Carved sandy pass floor cutting cleanly through the mountain at x=128..188
    ctx.fillStyle = '#f2da9b';
    ctx.beginPath();
    ctx.moveTo(126, 424);
    ctx.lineTo(132, 330);
    ctx.lineTo(182, 330);
    ctx.lineTo(188, 424);
    ctx.closePath();
    ctx.fill();

    // Right half of the split ridge (east of carved gap)
    drawPeakPolygon(
      [
        { x: 184, y: 332 },
        { x: 218, y: 306 },
        { x: 268, y: 332 },
        { x: 316, y: 296 },
        { x: 368, y: 328 },
        { x: 416, y: 348 },
        { x: 438, y: 392 },
        { x: 396, y: 422 },
        { x: 318, y: 416 },
        { x: 234, y: 424 },
        { x: 186, y: 418 },
      ],
      [
        { x: 218, y: 306 },
        { x: 228, y: 382 },
        { x: 316, y: 296 },
        { x: 324, y: 382 },
        { x: 416, y: 348 },
      ],
      '#cfa77b',
      '#a87f58'
    );

    // Bold cut canyon wall outlines flanking the carved pass
    ctx.strokeStyle = INK;
    ctx.lineWidth = inkW * 1.15;
    ctx.beginPath();
    ctx.moveTo(130, 420);
    ctx.lineTo(134, 332);
    ctx.moveTo(186, 420);
    ctx.lineTo(184, 332);
    ctx.stroke();
  }

  // Tiny 2D cartoon trees dotted along valley edge (character-matched #241726 ink)
  const trees: Vec2[] = [
    { x: 86, y: 454 },
    { x: 256, y: 456 },
    { x: 344, y: 446 },
    { x: 244, y: 274 },
    { x: 356, y: 274 },
    { x: 98, y: 264 },
  ];
  for (const t of trees) {
    ctx.fillStyle = isShortcut ? '#68b94c' : '#58894c';
    ctx.strokeStyle = INK;
    ctx.lineWidth = inkW * 0.78;
    ctx.beginPath();
    ctx.arc(t.x, t.y, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

function drawVillageIcon(ctx: CanvasRenderingContext2D, pt: Vec2, inkW: number): void {
  ctx.save();
  ctx.translate(pt.x, pt.y);

  // Soft pad under cluster
  ctx.fillStyle = '#e7cf9e';
  ctx.strokeStyle = INK;
  ctx.lineWidth = inkW * 0.9;
  ctx.beginPath();
  ctx.ellipse(0, 8, 34, 15, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const drawHut = (hx: number, hy: number, scale: number) => {
    ctx.save();
    ctx.translate(hx, hy);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    ctx.lineWidth = inkW;
    ctx.strokeStyle = INK;

    // Clay hut wall
    ctx.fillStyle = '#e6b878';
    ctx.beginPath();
    ctx.rect(-11, -9, 22, 16);
    ctx.fill();
    ctx.stroke();

    // Terracotta pitched roof
    ctx.fillStyle = '#d4663c';
    ctx.beginPath();
    ctx.moveTo(-14, -8);
    ctx.lineTo(0, -21);
    ctx.lineTo(14, -8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Door
    ctx.fillStyle = '#5c3c28';
    ctx.beginPath();
    ctx.rect(-3.5, -2, 7, 9);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  drawHut(-11, -3, 0.88);
  drawHut(10, 1, 1.0);
  ctx.restore();
}

function drawClinicIcon(
  ctx: CanvasRenderingContext2D,
  pt: Vec2,
  inkW: number,
  pulse: number,
  isNight: boolean
): void {
  ctx.save();
  ctx.translate(pt.x, pt.y);

  // Pulsing beacon halo (aligns to "arrived" word cue in Shot 7)
  if (pulse > 1.01 || isNight) {
    const radOuter = 30 + Math.max(0, pulse - 1) * 34;
    const grd = ctx.createRadialGradient(0, -4, 6, 0, -4, radOuter);
    grd.addColorStop(0, 'rgba(255, 212, 82, 0.72)');
    grd.addColorStop(0.55, 'rgba(255, 168, 56, 0.28)');
    grd.addColorStop(1, 'rgba(255, 168, 56, 0)');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(0, -4, radOuter, 0, Math.PI * 2);
    ctx.fill();

    if (pulse > 1.05) {
      ctx.strokeStyle = '#ff9824';
      ctx.lineWidth = inkW * 0.9;
      ctx.beginPath();
      ctx.arc(0, -4, 24 + (pulse - 1) * 26, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Pad
  ctx.fillStyle = '#dce6d5';
  ctx.strokeStyle = INK;
  ctx.lineWidth = inkW * 0.9;
  ctx.beginPath();
  ctx.ellipse(0, 9, 32, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Clinic building body
  ctx.lineJoin = 'round';
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  ctx.fillStyle = '#fffaf0';
  drawRoundedRect(ctx, -19, -18, 38, 26, 4);
  ctx.fill();
  ctx.stroke();

  // Roof parapet
  ctx.fillStyle = '#e04235';
  drawRoundedRect(ctx, -21, -22, 42, 7, 3);
  ctx.fill();
  ctx.stroke();

  // Crimson medical '+' sign
  ctx.fillStyle = '#e04235';
  ctx.beginPath();
  ctx.rect(-3, -12.5, 6, 15);
  ctx.rect(-7.5, -8, 15, 6);
  ctx.fill();
  ctx.restore();
}

function drawRouteArrowTip(
  ctx: CanvasRenderingContext2D,
  pt: Vec2,
  angle: number,
  fillHex: string,
  inkW: number
): void {
  ctx.save();
  ctx.translate(pt.x, pt.y);
  ctx.rotate(angle);
  ctx.lineJoin = 'round';
  ctx.lineWidth = inkW * 0.95;
  ctx.strokeStyle = INK;
  ctx.fillStyle = fillHex;
  ctx.beginPath();
  ctx.moveTo(11, 0);
  ctx.lineTo(-8, -8);
  ctx.lineTo(-4, 0);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function drawIllustratedRouteMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: RouteMap2DParams
): void {
  const isShortcut = params.mode === 'route';
  const sx = width / 540;
  const sy = height / 960;
  const scale = Math.min(sx, sy);
  const inkW = Math.max(2.0, 2.8);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);

  // Fill outer matte parchment background before applying subtle camera pan/zoom
  const outerGrad = ctx.createLinearGradient(0, 0, 0, height);
  if (isShortcut) {
    outerGrad.addColorStop(0, '#f8f0da');
    outerGrad.addColorStop(0.5, '#f2e8cc');
    outerGrad.addColorStop(1, '#e7dbb9');
  } else {
    outerGrad.addColorStop(0, '#dde1ec');
    outerGrad.addColorStop(0.45, '#ebe2cf');
    outerGrad.addColorStop(1, '#d8dceb');
  }
  ctx.fillStyle = outerGrad;
  ctx.fillRect(0, 0, width, height);

  // Center design coordinates (540x960) with subtle continuous camera zoom & pan
  const zoom = params.zoom ?? 1;
  const panX = params.panX ?? 0;
  const panY = params.panY ?? 0;
  ctx.translate(width * 0.5 + panX * scale, height * 0.5 + panY * scale);
  ctx.scale(scale * zoom, scale * zoom);
  ctx.translate(-270, -480);

  // Soft cartographic valley patches (painted cel fields, no noisy textures)
  ctx.save();
  ctx.fillStyle = isShortcut ? '#d6e7b3' : '#cfd5c6';
  ctx.beginPath();
  ctx.ellipse(156, 224, 155, 72, -0.05, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(240, 524, 210, 78, 0.04, 0, Math.PI * 2);
  ctx.fill();

  // Subtle hand-drawn cartographic grid lines inside paper frame
  ctx.strokeStyle = 'rgba(36, 23, 38, 0.07)';
  ctx.lineWidth = 1.2;
  for (let gx = 60; gx <= 480; gx += 70) {
    ctx.beginPath();
    ctx.moveTo(gx, 96);
    ctx.lineTo(gx, 628);
    ctx.stroke();
  }
  for (let gy = 110; gy <= 610; gy += 70) {
    ctx.beginPath();
    ctx.moveTo(42, gy);
    ctx.lineTo(498, gy);
    ctx.stroke();
  }
  ctx.restore();

  // Outer inked map frame border (keeps upper title & lower caption safe zone super tidy)
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = inkW * 1.05;
  drawRoundedRect(ctx, 28, 76, 484, 564, 18);
  ctx.stroke();
  ctx.restore();

  // Painted 2D mountain ridge (unbroken in Shot 7, carved cut in Shot 10)
  drawMountainRange(ctx, isShortcut, inkW);

  // Route 1: Long 70km detour around the eastern flank
  if (params.routeLongReveal > 0.01 && params.routeLongAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha = clamp01(params.routeLongAlpha);
    const sampled = samplePolyline(LONG_DETOUR_PTS, params.routeLongReveal);
    if (sampled.points.length >= 2) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Character-style dark-plum outer ink casing
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = INK;
      ctx.lineWidth = inkW * 4.1;
      ctx.stroke();

      // Bold vermilion route fill (dashed style on clean solid base)
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = '#e64234';
      ctx.lineWidth = inkW * 2.3;
      ctx.stroke();

      ctx.save();
      ctx.setLineDash([12, 10]);
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = '#ffd1c2';
      ctx.lineWidth = inkW * 0.9;
      ctx.stroke();
      ctx.restore();

      if (!isShortcut) {
        drawRouteArrowTip(ctx, sampled.tip, sampled.angle, '#e64234', inkW);
      }
    }
    ctx.restore();

    if (params.routeLongReveal > 0.45) {
      drawBadgePill(
        ctx,
        isShortcut ? 412 : 420,
        isShortcut ? 488 : 368,
        '70 km',
        isShortcut ? 'OLD DETOUR' : 'DETOUR',
        isShortcut ? '#f6e7e3' : '#fff4ef',
        '#b8281c',
        inkW * 0.9,
        15
      );
    }
  }

  // Route 2 (Shot 10): Direct green shortcut straight through the carved cut
  if (isShortcut && params.routeShortReveal > 0.01 && params.routeShortAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha = clamp01(params.routeShortAlpha);
    const sampled = samplePolyline(SHORT_CUT_PTS, params.routeShortReveal);
    if (sampled.points.length >= 2) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Dark plum outer casing
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = INK;
      ctx.lineWidth = inkW * 4.4;
      ctx.stroke();

      // Vibrant emerald green inner line
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = '#2eb854';
      ctx.lineWidth = inkW * 2.55;
      ctx.stroke();

      // Bright center highlight stitch
      strokeSmoothPath(ctx, sampled.points);
      ctx.strokeStyle = '#a7f3ba';
      ctx.lineWidth = inkW * 0.7;
      ctx.stroke();

      drawRouteArrowTip(ctx, sampled.tip, sampled.angle, '#2eb854', inkW);
    }

    // Animated tiny cartoon villagers striding north along the shortcut
    const colors = params.walkerColors?.length
      ? params.walkerColors
      : ['#3b78b8', '#e68c32', '#7a52a8', '#d9483b'];
    for (let wi = 0; wi < 4; wi++) {
      const wt = ((params.frame * 0.0085 + wi * 0.19) % 0.88) + 0.06;
      if (wt > params.routeShortReveal + 0.04) continue;
      const wp = samplePolyline(SHORT_CUT_PTS, wt).tip;
      const bob = Math.abs(Math.sin(params.frame * 0.28 + wi * 1.4)) * 2.4;
      const ox = (wi % 2 === 0 ? -1 : 1) * 5;
      ctx.fillStyle = colors[wi % colors.length];
      ctx.strokeStyle = INK;
      ctx.lineWidth = inkW * 0.72;
      ctx.beginPath();
      ctx.arc(wp.x + ox, wp.y - bob, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    if (params.routeShortReveal > 0.68 || params.shortcutComplete) {
      drawBadgePill(
        ctx,
        294,
        366,
        '60 km SHORTER!',
        'NEW MOUNTAIN CUT',
        '#2eb854',
        '#ffffff',
        inkW,
        14.5
      );
    }
  }

  // Landmarks (drawn cleanly over routes so labels & icons never get occluded)
  drawVillageIcon(ctx, VILLAGE_PT, inkW);
  drawClinicIcon(
    ctx,
    CLINIC_PT,
    inkW,
    params.arrivePulse ?? 1,
    !isShortcut
  );

  // Labelled Start & End points in matching character ink style
  drawBadgePill(
    ctx,
    VILLAGE_PT.x,
    VILLAGE_PT.y + 48,
    'VILLAGE',
    'START',
    '#fff9ec',
    INK,
    inkW,
    15
  );
  drawBadgePill(
    ctx,
    CLINIC_PT.x,
    CLINIC_PT.y - 50,
    'CLINIC',
    'END',
    '#fff9ec',
    INK,
    inkW,
    15
  );

  // Map header ribbon + compass rose cleanly inside top border
  drawBadgePill(
    ctx,
    150,
    108,
    isShortcut ? 'THE MOUNTAIN CUT' : 'THE LONG DETOUR',
    null,
    isShortcut ? '#fff9ec' : '#2f3852',
    isShortcut ? INK : '#fff9ec',
    inkW * 0.9,
    13
  );
  drawCompassRose(ctx, 464, 118, inkW);

  // Subtle world-ink edge vignette border inside viewport
  ctx.strokeStyle = WORLD_INK;
  ctx.lineWidth = inkW * 0.5;
  ctx.globalAlpha = 0.14;
  drawRoundedRect(ctx, 28, 76, 484, 564, 18);
  ctx.stroke();

  ctx.restore();
}
