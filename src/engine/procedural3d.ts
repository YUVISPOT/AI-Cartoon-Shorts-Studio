import type {
  ArtDirectionLock,
  CustomEnvironmentSpec,
  EnvironmentBiome,
  LightPresetId,
  ProceduralMaterialClass,
  ProceduralModelSpec,
  ProceduralPartSpec,
  ResearchReport,
  SceneObjectPlacement,
  ScriptAnalysis,
} from '../shared/types';

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function hexToRgb(hex: string): [number, number, number] {
  const safeHex = typeof hex === 'string' && hex.trim() ? hex : '#8c8c8c';
  const clean = safeHex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [140, 140, 140];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (c: number) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

export function styleSignatureFromLock(artLock?: ArtDirectionLock | null): string {
  if (!artLock) return 'default';
  const pal = (artLock.paletteHex || []).slice(0, 5).join(',');
  return `${artLock.artStyle}|${artLock.shadingMode}|${artLock.outlinePx}|${pal}`;
}

/**
 * Harmonizes a base material color with the active ArtDirectionLock so that
 * 3D props, buildings, and environments share a cohesive visual look with 2D characters.
 */
export function harmonizeHexWithPalette(
  baseHex: string,
  artLock?: ArtDirectionLock | null,
  role: 'primary' | 'secondary' | 'accent' | 'ground' | 'wall' = 'primary'
): string {
  const [r, g, b] = hexToRgb(baseHex);
  if (!artLock) return rgbToHex(r, g, b);

  let [h, s, l] = rgbToHsl(r, g, b);
  const palette = (artLock.paletteHex || []).filter((p) => typeof p === 'string' && /^#[0-9a-f]{6}$/i.test(p));

  if (palette.length > 0 && s > 0.08) {
    // Find nearest palette color in RGB distance and gently pull hue/tone toward it
    let best = hexToRgb(palette[0]);
    let bestDist = Infinity;
    for (const pHex of palette) {
      const prgb = hexToRgb(pHex);
      const d = (prgb[0] - r) ** 2 + (prgb[1] - g) ** 2 + (prgb[2] - b) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = prgb;
      }
    }
    const pull = role === 'accent' ? 0.24 : role === 'ground' || role === 'wall' ? 0.34 : 0.16;
    const mr = r * (1 - pull) + best[0] * pull;
    const mg = g * (1 - pull) + best[1] * pull;
    const mb = b * (1 - pull) + best[2] * pull;
    [h, s, l] = rgbToHsl(mr, mg, mb);
  }

  if (artLock.artStyle === 'noir_ink_cartoon') {
    s = clamp(s * 0.56, 0.04, 0.52);
    if (role === 'ground' || role === 'wall') l = clamp(l * 0.72, 0.14, 0.52);
    else if (role === 'accent') l = clamp(l * 1.04, 0.34, 0.78);
    else l = clamp(l * 0.85, 0.16, 0.68);
  } else if (artLock.artStyle === 'vintage_cel') {
    s = clamp(s * 1.14, 0.08, 0.88);
    l = clamp(l * 0.98 + 0.02, 0.16, 0.84);
  } else {
    // 2d_cartoon_storybook
    s = clamp(s * 0.94, 0.06, 0.78);
    l = clamp(l * 0.96 + 0.03, 0.18, 0.86);
  }

  const [nr, ng, nb] = hslToRgb(h, s, l);
  return rgbToHex(nr, ng, nb);
}

const DEFAULT_CLASS_ROUGHNESS: Record<ProceduralMaterialClass, number> = {
  wood: 0.78,
  stone: 0.86,
  soil: 0.92,
  foliage: 0.82,
  fabric: 0.9,
  iron: 0.32,
  copper: 0.26,
  plaster: 0.74,
};

function partLocalHalfExtents(p: ProceduralPartSpec): { hx: number; hy: number; hz: number; minYLocal: number; maxYLocal: number } {
  const sx = Math.abs(p.scale?.[0] ?? 1);
  const sy = Math.abs(p.scale?.[1] ?? 1);
  const sz = Math.abs(p.scale?.[2] ?? 1);
  const d = p.dims || [1, 1, 1];

  if (p.shape === 'sphere') {
    const rad = (d[0] || 0.5) * Math.max(sx, sy, sz);
    return { hx: rad, hy: rad, hz: rad, minYLocal: -rad, maxYLocal: rad };
  }
  if (p.shape === 'cylinder') {
    const r = Math.max(d[0] || 0.3, d[2] || 0.3) * Math.max(sx, sz);
    const h = (d[1] || 1) * sy;
    return { hx: r, hy: h * 0.5, hz: r, minYLocal: -h * 0.5, maxYLocal: h * 0.5 };
  }
  if (p.shape === 'cone') {
    const r = (d[0] || 0.4) * Math.max(sx, sz);
    const h = (d[1] || 1) * sy;
    return { hx: r, hy: h * 0.5, hz: r, minYLocal: -h * 0.5, maxYLocal: h * 0.5 };
  }
  if (p.shape === 'torus') {
    const major = (d[0] || 0.5) * Math.max(sx, sz);
    const tube = (d[1] || 0.08) * Math.max(sx, sy, sz);
    const rx = p.rotation?.[0] || 0;
    const flatXZ = Math.abs(Math.sin(rx)) > 0.7;
    if (flatXZ) {
      return { hx: major + tube, hy: tube, hz: major + tube, minYLocal: -tube, maxYLocal: tube };
    }
    return { hx: major + tube, hy: major + tube, hz: tube, minYLocal: -(major + tube), maxYLocal: major + tube };
  }
  if (p.shape === 'lathe' && p.latheProfile?.length) {
    let maxR = 0.25;
    let minY = 0;
    let maxY = 1;
    minY = Infinity;
    maxY = -Infinity;
    for (const [rad, yy] of p.latheProfile) {
      maxR = Math.max(maxR, Math.abs(rad));
      minY = Math.min(minY, yy);
      maxY = Math.max(maxY, yy);
    }
    return {
      hx: maxR * sx,
      hy: ((maxY - minY) * sy) * 0.5,
      hz: maxR * sz,
      minYLocal: minY * sy,
      maxYLocal: maxY * sy,
    };
  }
  if (p.shape === 'extrude' && p.extrudeShape?.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [ex, ey] of p.extrudeShape) {
      minX = Math.min(minX, ex);
      maxX = Math.max(maxX, ex);
      minY = Math.min(minY, ey);
      maxY = Math.max(maxY, ey);
    }
    const depth = (d[2] || 0.3) * sz;
    return {
      hx: ((maxX - minX) * sx) * 0.5,
      hy: ((maxY - minY) * sy) * 0.5,
      hz: depth * 0.5,
      minYLocal: minY * sy,
      maxYLocal: maxY * sy,
    };
  }
  if (p.shape === 'tube' && p.tubePoints?.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const rad = d[0] || 0.06;
    for (const [tx, ty, tz] of p.tubePoints) {
      minX = Math.min(minX, tx - rad);
      maxX = Math.max(maxX, tx + rad);
      minY = Math.min(minY, ty - rad);
      maxY = Math.max(maxY, ty + rad);
      minZ = Math.min(minZ, tz - rad);
      maxZ = Math.max(maxZ, tz + rad);
    }
    return {
      hx: Math.max(Math.abs(minX), Math.abs(maxX)) * sx,
      hy: ((maxY - minY) * sy) * 0.5,
      hz: Math.max(Math.abs(minZ), Math.abs(maxZ)) * sz,
      minYLocal: minY * sy,
      maxYLocal: maxY * sy,
    };
  }

  // box / rounded_box
  const w = (d[0] || 1) * sx;
  const h = (d[1] || 1) * sy;
  const dep = (d[2] || 1) * sz;
  // Approximate tilt if rotated around X/Z
  const rx = Math.abs(p.rotation?.[0] || 0);
  const rz = Math.abs(p.rotation?.[2] || 0);
  const rotBoostY = Math.sin(rx) * dep * 0.5 + Math.sin(rz) * w * 0.5;
  const effHy = h * 0.5 * Math.max(0.5, Math.abs(Math.cos(rx)) * Math.abs(Math.cos(rz))) + rotBoostY;
  return {
    hx: w * 0.5,
    hy: effHy,
    hz: dep * 0.5,
    minYLocal: -effHy,
    maxYLocal: effHy,
  };
}

/**
 * Ensures 3–12 parts across primary/secondary/accent roles, enforces material roughness contrast
 * between adjacent parts, centers X/Z at [0,0], and seats the lowest geometry flush at y = 0.
 */
export function normalizeModelBottomCenter(
  spec: ProceduralModelSpec,
  opts?: { maxParts?: number; minParts?: number }
): ProceduralModelSpec {
  const maxParts = Math.max(1, Math.min(60, opts?.maxParts ?? 12));
  const minParts = Math.max(1, Math.min(maxParts, opts?.minParts ?? 3));
  let parts = (spec.parts || []).slice(0, maxParts).map((p, idx) => ({
    ...p,
    id: p.id || `part_${idx + 1}`,
    roughness: p.roughness ?? DEFAULT_CLASS_ROUGHNESS[p.materialClass || 'wood'],
  }));

  // Guarantee at least minParts for composite craftsmanship
  while (parts.length < minParts) {
    const base = parts[0] || {
      id: 'base',
      role: 'primary' as const,
      shape: 'rounded_box' as const,
      position: [0, 0.35, 0] as [number, number, number],
      dims: [1.0, 0.7, 0.8] as [number, number, number],
      colorHex: '#8b5e3c',
      materialClass: 'wood' as const,
      roughness: 0.78,
    };
    if (parts.length === 0) {
      parts.push(base);
    } else if (parts.length === 1) {
      parts.push({
        id: 'trim_band',
        role: 'secondary',
        shape: 'box',
        position: [0, (base.position?.[1] ?? 0.35) + 0.32, 0],
        dims: [
          ((base.dims?.[0] ?? 1) * 1.04),
          0.1,
          ((base.dims?.[2] ?? 0.8) * 1.04),
        ],
        colorHex: '#5c4033',
        materialClass: 'stone',
        roughness: 0.86,
      });
    } else {
      parts.push({
        id: 'brass_accent',
        role: 'accent',
        shape: 'cylinder',
        position: [0, (base.position?.[1] ?? 0.35) + 0.42, (base.dims?.[2] ?? 0.8) * 0.35],
        dims: [0.09, 0.14, 0.09],
        colorHex: '#d4af37',
        materialClass: 'copper',
        roughness: 0.26,
        metalness: 0.72,
      });
    }
  }

  // Ensure role diversity across primary / secondary / accent
  const roles = new Set(parts.map((p) => p.role));
  if (!roles.has('primary')) parts[0].role = 'primary';
  if (!roles.has('secondary') && parts.length >= 2) parts[1].role = 'secondary';
  if (!roles.has('accent') && parts.length >= 3) parts[parts.length - 1].role = 'accent';

  // Ensure adjacent parts maintain visible roughness contrast (matte wood/stone vs satin/metal accents)
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1];
    const cur = parts[i];
    const rPrev = prev.roughness ?? DEFAULT_CLASS_ROUGHNESS[prev.materialClass];
    const rCur = cur.roughness ?? DEFAULT_CLASS_ROUGHNESS[cur.materialClass];
    if (cur.role === 'accent' && Math.abs(rCur - rPrev) < 0.25) {
      cur.roughness = rPrev > 0.55 ? 0.26 : 0.84;
    }
  }

  // Compute bounding box & shift so bottom rests flush on y = 0 and X/Z centered
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const p of parts) {
    const ext = partLocalHalfExtents(p);
    minX = Math.min(minX, p.position[0] - ext.hx);
    maxX = Math.max(maxX, p.position[0] + ext.hx);
    minY = Math.min(minY, p.position[1] + ext.minYLocal);
    maxY = Math.max(maxY, p.position[1] + ext.maxYLocal);
    minZ = Math.min(minZ, p.position[2] - ext.hz);
    maxZ = Math.max(maxZ, p.position[2] + ext.hz);
  }

  if (!Number.isFinite(minY)) minY = 0;
  if (!Number.isFinite(maxY)) maxY = 1.2;
  const cx = Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) * 0.5 : 0;
  const cz = Number.isFinite(minZ) && Number.isFinite(maxZ) ? (minZ + maxZ) * 0.5 : 0;

  parts = parts.map((p) => ({
    ...p,
    position: [
      Number((p.position[0] - cx).toFixed(3)),
      Number((p.position[1] - minY).toFixed(3)),
      Number((p.position[2] - cz).toFixed(3)),
    ],
  }));

  const halfW = Math.max(0.28, Number((((maxX - minX) || 0.8) * 0.5).toFixed(2)));
  const halfD = Math.max(0.28, Number((((maxZ - minZ) || 0.8) * 0.5).toFixed(2)));
  const height = Math.max(0.4, Number(((maxY - minY) || 1.0).toFixed(2)));

  return {
    ...spec,
    boundsHalfW: halfW,
    boundsHalfD: halfD,
    boundsHeight: height,
    parts,
  };
}

/** Re-harmonizes all part colors on an existing ProceduralModelSpec to match a new ArtDirectionLock. */
export function harmonizeProceduralModel(
  spec: ProceduralModelSpec,
  artLock?: ArtDirectionLock | null
): ProceduralModelSpec {
  const sig = styleSignatureFromLock(artLock);
  const nextParts = (spec?.parts || []).map((p) => {
    const keepGlow = Boolean(p.emissiveHex && (p.emissiveIntensity ?? 0) > 0.4);
    const safeColor = typeof p.colorHex === 'string' && p.colorHex ? p.colorHex : '#8b5e3c';
    const nextColor = keepGlow
      ? safeColor
      : harmonizeHexWithPalette(safeColor, artLock, p.role || 'primary');
    return {
      ...p,
      colorHex: nextColor,
    };
  });
  return normalizeModelBottomCenter(
    {
      ...spec,
      styleSignature: sig,
      parts: nextParts,
    },
    {
      maxParts: nextParts.length > 12 ? 60 : 12,
      minParts: spec?.promptHash || spec?.id?.startsWith('genprop_') ? 1 : 3,
    }
  );
}

function slugify(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'custom_prop';
}

function buildSpecificCompositeParts(key: string): {
  category: ProceduralModelSpec['category'];
  interaction: ProceduralModelSpec['interaction'];
  seatY?: number;
  parts: ProceduralPartSpec[];
} | null {
  if (/\b(anvil|blacksmith|forge|hearth)\b/.test(key)) {
    const isAnvilOnly = /\banvil\b/.test(key) && !/\b(forge|hearth)\b/.test(key);
    if (isAnvilOnly) {
      return {
        category: 'prop',
        interaction: 'focal',
        parts: [
          { id: 'stump_base', role: 'secondary', shape: 'cylinder', position: [0, 0.34, 0], dims: [0.34, 0.68, 0.38], colorHex: '#6b472a', materialClass: 'wood', roughness: 0.85 },
          { id: 'iron_band', role: 'accent', shape: 'torus', position: [0, 0.56, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.35, 0.03, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
          { id: 'anvil_foot', role: 'primary', shape: 'rounded_box', position: [0, 0.76, 0], dims: [0.76, 0.16, 0.36], bevel: 0.03, colorHex: '#3f4756', materialClass: 'iron', roughness: 0.34 },
          { id: 'anvil_waist', role: 'primary', shape: 'rounded_box', position: [0, 0.94, 0], dims: [0.46, 0.24, 0.28], bevel: 0.03, colorHex: '#334155', materialClass: 'iron', roughness: 0.36 },
          { id: 'anvil_face', role: 'primary', shape: 'rounded_box', position: [-0.08, 1.12, 0], dims: [0.82, 0.18, 0.32], bevel: 0.02, colorHex: '#475569', materialClass: 'iron', roughness: 0.24 },
          { id: 'anvil_horn', role: 'secondary', shape: 'cone', position: [0.54, 1.11, 0], rotation: [0, 0, -Math.PI / 2], dims: [0.13, 0.48, 0.02], colorHex: '#526074', materialClass: 'iron', roughness: 0.24 },
          { id: 'hammer_head', role: 'accent', shape: 'box', position: [-0.14, 1.27, 0.02], rotation: [0, 0.4, 0], dims: [0.24, 0.11, 0.11], colorHex: '#1e293b', materialClass: 'iron', roughness: 0.3 },
          { id: 'hammer_handle', role: 'accent', shape: 'cylinder', position: [-0.14, 1.26, 0.24], rotation: [Math.PI / 2, 0, 0.4], dims: [0.025, 0.44, 0.028], colorHex: '#8b5e3c', materialClass: 'wood', roughness: 0.78 },
        ],
      };
    }
    return {
      category: 'structure',
      interaction: 'focal',
      parts: [
        { id: 'hearth_plinth', role: 'primary', shape: 'rounded_box', position: [0, 0.5, 0], dims: [2.2, 1.0, 1.5], bevel: 0.05, colorHex: '#78716c', materialClass: 'stone', roughness: 0.88 },
        { id: 'hearth_back', role: 'primary', shape: 'rounded_box', position: [0, 1.65, -0.45], dims: [2.0, 1.35, 0.55], bevel: 0.04, colorHex: '#9a3412', materialClass: 'stone', roughness: 0.85 },
        { id: 'chimney_hood', role: 'secondary', shape: 'cone', position: [0, 2.75, -0.2], dims: [1.18, 1.1, 0.42], colorHex: '#27272a', materialClass: 'iron', roughness: 0.38 },
        { id: 'flue_pipe', role: 'secondary', shape: 'cylinder', position: [0, 3.65, -0.2], dims: [0.28, 1.1, 0.3], colorHex: '#1e293b', materialClass: 'iron', roughness: 0.34 },
        { id: 'coal_bed', role: 'accent', shape: 'sphere', position: [0, 1.02, 0.05], scale: [1.3, 0.42, 0.9], dims: [0.46, 0.46, 0.46], colorHex: '#ea580c', materialClass: 'stone', roughness: 0.65, emissiveHex: '#f97316', emissiveIntensity: 1.85, motion: 'flicker' },
        { id: 'bellows_body', role: 'secondary', shape: 'extrude', position: [1.28, 1.18, 0.05], rotation: [0, -Math.PI / 2, 0], dims: [0.5, 0.4, 0.42], extrudeShape: [[-0.45, -0.22], [0.45, -0.08], [0.45, 0.08], [-0.45, 0.22]], colorHex: '#7c4a2d', materialClass: 'wood', roughness: 0.82 },
        { id: 'quenching_tub', role: 'secondary', shape: 'cylinder', position: [-1.35, 0.42, 0.28], dims: [0.36, 0.84, 0.32], colorHex: '#6b472a', materialClass: 'wood', roughness: 0.8 },
        { id: 'copper_tong_rack', role: 'accent', shape: 'tube', position: [-0.88, 1.35, 0.42], tubePoints: [[0, -0.25, 0], [0.06, 0.08, 0.08], [0.18, 0.25, 0]], dims: [0.035, 0.035, 0.035], colorHex: '#b45309', materialClass: 'copper', roughness: 0.28 },
      ],
    };
  }

  if (/\b(bakery|oven|pastry|bread|patisserie|baker)\b/.test(key)) {
    const isOven = /\b(oven|hearth|kiln)\b/.test(key);
    if (isOven) {
      return {
        category: 'structure',
        interaction: 'focal',
        parts: [
          { id: 'oven_plinth', role: 'primary', shape: 'rounded_box', position: [0, 0.48, 0], dims: [2.25, 0.96, 1.85], bevel: 0.05, colorHex: '#d6c5ae', materialClass: 'stone', roughness: 0.88 },
          { id: 'brick_dome', role: 'primary', shape: 'sphere', position: [0, 1.0, -0.06], scale: [1.05, 0.92, 0.95], dims: [0.98, 0.98, 0.98], colorHex: '#b4533c', materialClass: 'stone', roughness: 0.84 },
          { id: 'hearth_mouth', role: 'secondary', shape: 'rounded_box', position: [0, 1.24, 0.72], dims: [0.92, 0.56, 0.32], bevel: 0.05, colorHex: '#78350f', materialClass: 'stone', roughness: 0.86 },
          { id: 'glowing_embers', role: 'accent', shape: 'box', position: [0, 1.18, 0.65], dims: [0.64, 0.32, 0.16], colorHex: '#fb923c', materialClass: 'plaster', roughness: 0.4, emissiveHex: '#f97316', emissiveIntensity: 1.9, motion: 'flicker' },
          { id: 'copper_chimney', role: 'accent', shape: 'cylinder', position: [0, 2.35, -0.15], dims: [0.22, 1.1, 0.24], colorHex: '#b87333', materialClass: 'copper', roughness: 0.26 },
          { id: 'peel_paddle', role: 'secondary', shape: 'box', position: [1.18, 1.05, 0.3], rotation: [0, 0, -0.18], dims: [0.12, 1.9, 0.36], colorHex: '#926239', materialClass: 'wood', roughness: 0.78 },
        ],
      };
    }
    return {
      category: 'furniture',
      interaction: 'focal',
      parts: [
        { id: 'counter_body', role: 'primary', shape: 'rounded_box', position: [0, 0.5, 0], dims: [2.5, 1.0, 1.0], bevel: 0.04, colorHex: '#8d5b3a', materialClass: 'wood', roughness: 0.82 },
        { id: 'marble_slab', role: 'secondary', shape: 'rounded_box', position: [0, 1.05, 0], dims: [2.62, 0.12, 1.1], bevel: 0.02, colorHex: '#f1ede4', materialClass: 'stone', roughness: 0.42 },
        { id: 'glass_case_frame', role: 'secondary', shape: 'rounded_box', position: [-0.45, 1.38, 0.05], dims: [1.35, 0.55, 0.68], bevel: 0.03, colorHex: '#bae6fd', materialClass: 'plaster', roughness: 0.22 },
        { id: 'brass_rail', role: 'accent', shape: 'cylinder', position: [-0.45, 1.66, 0.38], rotation: [0, 0, Math.PI / 2], dims: [0.03, 1.36, 0.03], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
        { id: 'loaf_1', role: 'accent', shape: 'sphere', position: [-0.72, 1.24, 0.08], scale: [1.4, 0.75, 0.9], dims: [0.15, 0.15, 0.15], colorHex: '#d97706', materialClass: 'plaster', roughness: 0.78 },
        { id: 'loaf_2', role: 'accent', shape: 'sphere', position: [-0.22, 1.24, 0.08], scale: [1.4, 0.75, 0.9], dims: [0.15, 0.15, 0.15], colorHex: '#c2691e', materialClass: 'plaster', roughness: 0.78 },
        { id: 'cake_stand', role: 'accent', shape: 'lathe', position: [0.68, 1.11, 0.04], latheProfile: [[0.14, 0], [0.05, 0.06], [0.05, 0.18], [0.24, 0.22], [0.24, 0.25], [0, 0.25]], colorHex: '#e7e5e4', materialClass: 'plaster', roughness: 0.32 },
        { id: 'pastry_dome', role: 'accent', shape: 'sphere', position: [0.68, 1.44, 0.04], scale: [1.1, 0.78, 1.1], dims: [0.17, 0.17, 0.17], colorHex: '#f472b6', materialClass: 'plaster', roughness: 0.45 },
      ],
    };
  }

  if (/\b(locomotive|steam train|train engine|train car|railcar|caboose)\b/.test(key)) {
    return {
      category: 'vehicle',
      interaction: 'focal',
      parts: [
        { id: 'chassis_frame', role: 'primary', shape: 'rounded_box', position: [0, 0.62, 0], dims: [1.75, 0.32, 4.4], bevel: 0.04, colorHex: '#1f2937', materialClass: 'iron', roughness: 0.38 },
        { id: 'boiler_cylinder', role: 'primary', shape: 'cylinder', position: [0, 1.48, -0.45], rotation: [Math.PI / 2, 0, 0], dims: [0.72, 2.55, 0.72], colorHex: '#27272a', materialClass: 'iron', roughness: 0.34 },
        { id: 'cab_house', role: 'secondary', shape: 'rounded_box', position: [0, 1.72, 1.35], dims: [1.82, 1.88, 1.45], bevel: 0.05, colorHex: '#7f1d1d', materialClass: 'wood', roughness: 0.76 },
        { id: 'cab_roof', role: 'secondary', shape: 'rounded_box', position: [0, 2.74, 1.35], dims: [2.04, 0.18, 1.7], bevel: 0.04, colorHex: '#334155', materialClass: 'iron', roughness: 0.35 },
        { id: 'smokestack', role: 'secondary', shape: 'lathe', position: [0, 2.15, -1.22], latheProfile: [[0.18, 0], [0.16, 0.55], [0.3, 0.85], [0.22, 0.92], [0, 0.92]], colorHex: '#18181b', materialClass: 'iron', roughness: 0.32 },
        { id: 'brass_dome', role: 'accent', shape: 'sphere', position: [0, 2.18, -0.32], dims: [0.32, 0.32, 0.32], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.22 },
        { id: 'cowcatcher', role: 'secondary', shape: 'cone', position: [0, 0.44, -2.42], rotation: [-Math.PI / 2, 0, 0], dims: [0.85, 0.65, 0.1], colorHex: '#374151', materialClass: 'iron', roughness: 0.4 },
        { id: 'headlamp', role: 'accent', shape: 'cylinder', position: [0, 1.85, -1.78], rotation: [Math.PI / 2, 0, 0], dims: [0.18, 0.24, 0.18], colorHex: '#fde047', materialClass: 'copper', roughness: 0.25, emissiveHex: '#facc15', emissiveIntensity: 1.5 },
        { id: 'wheel_fl', role: 'accent', shape: 'cylinder', position: [-0.88, 0.42, -1.2], rotation: [0, 0, Math.PI / 2], dims: [0.42, 0.14, 0.42], colorHex: '#b91c1c', materialClass: 'iron', roughness: 0.3, motion: 'spin' },
        { id: 'wheel_fr', role: 'accent', shape: 'cylinder', position: [0.88, 0.42, -1.2], rotation: [0, 0, Math.PI / 2], dims: [0.42, 0.14, 0.42], colorHex: '#b91c1c', materialClass: 'iron', roughness: 0.3, motion: 'spin' },
        { id: 'wheel_bl', role: 'accent', shape: 'cylinder', position: [-0.88, 0.42, 1.05], rotation: [0, 0, Math.PI / 2], dims: [0.42, 0.14, 0.42], colorHex: '#b91c1c', materialClass: 'iron', roughness: 0.3, motion: 'spin' },
        { id: 'wheel_br', role: 'accent', shape: 'cylinder', position: [0.88, 0.42, 1.05], rotation: [0, 0, Math.PI / 2], dims: [0.42, 0.14, 0.42], colorHex: '#b91c1c', materialClass: 'iron', roughness: 0.3, motion: 'spin' },
      ],
    };
  }

  if (/\b(judge|courtroom|bench|podium|lectern|gavel)\b/.test(key)) {
    return {
      category: 'furniture',
      interaction: 'focal',
      parts: [
        { id: 'dais_platform', role: 'secondary', shape: 'rounded_box', position: [0, 0.16, 0], dims: [3.2, 0.32, 1.85], bevel: 0.04, colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.84 },
        { id: 'bench_front', role: 'primary', shape: 'rounded_box', position: [0, 0.88, 0.45], dims: [2.8, 1.15, 0.42], bevel: 0.04, colorHex: '#713f12', materialClass: 'wood', roughness: 0.78 },
        { id: 'bench_top', role: 'secondary', shape: 'rounded_box', position: [0, 1.48, 0.42], dims: [2.98, 0.12, 0.72], bevel: 0.03, colorHex: '#451a03', materialClass: 'wood', roughness: 0.72 },
        { id: 'brass_plaque', role: 'accent', shape: 'box', position: [0, 0.94, 0.68], dims: [0.72, 0.34, 0.04], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.25 },
        { id: 'scale_post', role: 'accent', shape: 'cylinder', position: [-0.88, 1.76, 0.45], dims: [0.03, 0.44, 0.04], colorHex: '#ca8a04', materialClass: 'copper', roughness: 0.24 },
        { id: 'scale_beam', role: 'accent', shape: 'cylinder', position: [-0.88, 1.96, 0.45], rotation: [0, 0, Math.PI / 2], dims: [0.02, 0.42, 0.02], colorHex: '#ca8a04', materialClass: 'copper', roughness: 0.24 },
        { id: 'gavel_block', role: 'accent', shape: 'cylinder', position: [0.64, 1.57, 0.5], dims: [0.11, 0.06, 0.11], colorHex: '#3e2723', materialClass: 'wood', roughness: 0.76 },
      ],
    };
  }

  if (/\b(telescope|observatory|spyglass|astrolabe)\b/.test(key)) {
    return {
      category: 'prop',
      interaction: 'focal',
      parts: [
        { id: 'tripod_leg_1', role: 'secondary', shape: 'cylinder', position: [-0.34, 0.56, 0.22], rotation: [0.22, 0, -0.32], dims: [0.04, 1.24, 0.055], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'tripod_leg_2', role: 'secondary', shape: 'cylinder', position: [0.34, 0.56, 0.22], rotation: [0.22, 0, 0.32], dims: [0.04, 1.24, 0.055], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'tripod_leg_3', role: 'secondary', shape: 'cylinder', position: [0, 0.56, -0.38], rotation: [-0.36, 0, 0], dims: [0.04, 1.24, 0.055], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'brass_yoke', role: 'accent', shape: 'cylinder', position: [0, 1.18, 0], dims: [0.12, 0.18, 0.14], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
        { id: 'optical_tube', role: 'primary', shape: 'cylinder', position: [0, 1.38, -0.05], rotation: [1.18, 0, 0], dims: [0.14, 1.35, 0.1], colorHex: '#b47b35', materialClass: 'copper', roughness: 0.26 },
        { id: 'dew_shield', role: 'accent', shape: 'cylinder', position: [0, 1.62, -0.62], rotation: [1.18, 0, 0], dims: [0.17, 0.32, 0.16], colorHex: '#f59e0b', materialClass: 'copper', roughness: 0.22 },
        { id: 'lens_glass', role: 'accent', shape: 'sphere', position: [0, 1.67, -0.74], scale: [1, 1, 0.4], dims: [0.14, 0.14, 0.14], colorHex: '#7dd3fc', materialClass: 'plaster', roughness: 0.18 },
      ],
    };
  }

  if (/\b(campfire|cauldron|pot|bonfire|firepit|kettle)\b/.test(key)) {
    return {
      category: 'prop',
      interaction: 'focal',
      parts: [
        { id: 'stone_ring', role: 'secondary', shape: 'torus', position: [0, 0.14, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.68, 0.14, 10], colorHex: '#78716c', materialClass: 'stone', roughness: 0.9 },
        { id: 'fire_glow', role: 'accent', shape: 'cone', position: [0, 0.36, 0], dims: [0.34, 0.56, 0.04], colorHex: '#fb923c', materialClass: 'plaster', roughness: 0.4, emissiveHex: '#f97316', emissiveIntensity: 2.0, motion: 'flicker' },
        { id: 'tripod_a', role: 'secondary', shape: 'cylinder', position: [-0.45, 0.92, 0.35], rotation: [0.28, 0, -0.28], dims: [0.04, 1.98, 0.05], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.85 },
        { id: 'tripod_b', role: 'secondary', shape: 'cylinder', position: [0.45, 0.92, 0.35], rotation: [0.28, 0, 0.28], dims: [0.04, 1.98, 0.05], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.85 },
        { id: 'tripod_c', role: 'secondary', shape: 'cylinder', position: [0, 0.92, -0.52], rotation: [-0.36, 0, 0], dims: [0.04, 1.98, 0.05], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.85 },
        { id: 'cauldron_pot', role: 'primary', shape: 'lathe', position: [0, 0.64, 0], latheProfile: [[0.02, 0], [0.26, 0.06], [0.38, 0.26], [0.34, 0.48], [0.39, 0.54], [0.31, 0.54]], colorHex: '#27272a', materialClass: 'iron', roughness: 0.36 },
        { id: 'chain_bail', role: 'accent', shape: 'cylinder', position: [0, 1.46, 0], dims: [0.025, 0.68, 0.025], colorHex: '#52525b', materialClass: 'iron', roughness: 0.32 },
      ],
    };
  }

  if (/\b(barrel|keg|cask|tavern bar|bar counter|saloon)\b/.test(key)) {
    if (/\b(bar counter|tavern bar|saloon)\b/.test(key)) {
      return {
        category: 'furniture',
        interaction: 'focal',
        parts: [
          { id: 'bar_front', role: 'primary', shape: 'rounded_box', position: [0, 0.54, 0], dims: [2.8, 1.08, 0.86], bevel: 0.04, colorHex: '#6b4226', materialClass: 'wood', roughness: 0.8 },
          { id: 'bar_top', role: 'secondary', shape: 'rounded_box', position: [0, 1.12, 0], dims: [2.98, 0.11, 1.04], bevel: 0.03, colorHex: '#452411', materialClass: 'wood', roughness: 0.68 },
          { id: 'brass_footrail', role: 'accent', shape: 'cylinder', position: [0, 0.18, 0.52], rotation: [0, 0, Math.PI / 2], dims: [0.035, 2.75, 0.035], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
          { id: 'keg_tap', role: 'secondary', shape: 'cylinder', position: [-0.82, 1.44, -0.08], rotation: [Math.PI / 2, 0, 0], dims: [0.24, 0.56, 0.24], colorHex: '#8d5b3a', materialClass: 'wood', roughness: 0.78 },
          { id: 'brass_spigot', role: 'accent', shape: 'cylinder', position: [-0.82, 1.38, 0.24], rotation: [Math.PI / 2, 0, 0], dims: [0.035, 0.14, 0.035], colorHex: '#f59e0b', materialClass: 'copper', roughness: 0.24 },
          { id: 'lantern_mug', role: 'accent', shape: 'cylinder', position: [0.75, 1.32, 0.14], dims: [0.1, 0.26, 0.11], colorHex: '#fde047', materialClass: 'copper', roughness: 0.28, emissiveHex: '#f59e0b', emissiveIntensity: 1.2 },
        ],
      };
    }
    return {
      category: 'prop',
      interaction: 'none',
      parts: [
        { id: 'stave_body', role: 'primary', shape: 'lathe', position: [0, 0, 0], latheProfile: [[0.34, 0], [0.43, 0.24], [0.46, 0.5], [0.43, 0.76], [0.34, 1.0], [0, 1.0]], colorHex: '#8d5b3a', materialClass: 'wood', roughness: 0.8 },
        { id: 'hoop_low', role: 'accent', shape: 'torus', position: [0, 0.22, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.43, 0.025, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
        { id: 'hoop_mid', role: 'accent', shape: 'torus', position: [0, 0.5, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.46, 0.025, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
        { id: 'hoop_high', role: 'accent', shape: 'torus', position: [0, 0.78, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.43, 0.025, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
        { id: 'brass_bung', role: 'secondary', shape: 'cylinder', position: [0.18, 1.02, 0.12], dims: [0.05, 0.05, 0.05], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.25 },
      ],
    };
  }

  if (/\b(clock|grandfather clock|pendulum)\b/.test(key)) {
    return {
      category: 'furniture',
      interaction: 'focal',
      parts: [
        { id: 'base_plinth', role: 'secondary', shape: 'rounded_box', position: [0, 0.24, 0], dims: [0.84, 0.48, 0.56], bevel: 0.03, colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.76 },
        { id: 'waist_trunk', role: 'primary', shape: 'rounded_box', position: [0, 1.12, 0], dims: [0.66, 1.28, 0.44], bevel: 0.02, colorHex: '#6b3e22', materialClass: 'wood', roughness: 0.74 },
        { id: 'hood_crown', role: 'secondary', shape: 'rounded_box', position: [0, 2.02, 0], dims: [0.8, 0.56, 0.52], bevel: 0.04, colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.76 },
        { id: 'finial_spire', role: 'accent', shape: 'cone', position: [0, 2.42, 0], dims: [0.1, 0.26, 0.02], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
        { id: 'clock_dial', role: 'accent', shape: 'cylinder', position: [0, 2.0, 0.27], rotation: [Math.PI / 2, 0, 0], dims: [0.24, 0.04, 0.24], colorHex: '#fef3c7', materialClass: 'plaster', roughness: 0.35 },
        { id: 'pendulum_rod', role: 'accent', shape: 'cylinder', position: [0, 1.15, 0.24], dims: [0.02, 0.72, 0.02], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24, motion: 'swing' },
        { id: 'pendulum_bob', role: 'accent', shape: 'sphere', position: [0, 0.78, 0.24], scale: [1, 1, 0.4], dims: [0.11, 0.11, 0.11], colorHex: '#f59e0b', materialClass: 'copper', roughness: 0.22, motion: 'swing' },
      ],
    };
  }

  if (/\b(piano|harpsichord|organ)\b/.test(key)) {
    return {
      category: 'furniture',
      interaction: 'focal',
      parts: [
        { id: 'piano_body', role: 'primary', shape: 'rounded_box', position: [0, 0.88, 0], dims: [1.85, 0.34, 1.55], bevel: 0.05, colorHex: '#18181b', materialClass: 'wood', roughness: 0.32 },
        { id: 'leg_fl', role: 'secondary', shape: 'cylinder', position: [-0.78, 0.38, 0.62], dims: [0.06, 0.76, 0.04], colorHex: '#27272a', materialClass: 'wood', roughness: 0.38 },
        { id: 'leg_fr', role: 'secondary', shape: 'cylinder', position: [0.78, 0.38, 0.62], dims: [0.06, 0.76, 0.04], colorHex: '#27272a', materialClass: 'wood', roughness: 0.38 },
        { id: 'leg_rear', role: 'secondary', shape: 'cylinder', position: [0, 0.38, -0.62], dims: [0.07, 0.76, 0.05], colorHex: '#27272a', materialClass: 'wood', roughness: 0.38 },
        { id: 'keybed', role: 'accent', shape: 'box', position: [0, 0.78, 0.82], dims: [1.66, 0.1, 0.28], colorHex: '#f8fafc', materialClass: 'plaster', roughness: 0.28 },
        { id: 'open_lid', role: 'secondary', shape: 'box', position: [0.08, 1.32, -0.1], rotation: [0, 0, -0.44], dims: [1.75, 0.06, 1.48], colorHex: '#1e1b24', materialClass: 'wood', roughness: 0.28 },
        { id: 'brass_pedals', role: 'accent', shape: 'box', position: [0, 0.14, 0.56], dims: [0.34, 0.24, 0.12], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
      ],
    };
  }

  if (/\b(bookcase|bookshelf|library shelf|archive)\b/.test(key)) {
    return {
      category: 'furniture',
      interaction: 'none',
      parts: [
        { id: 'frame_back', role: 'primary', shape: 'rounded_box', position: [0, 1.25, -0.18], dims: [1.9, 2.5, 0.14], bevel: 0.02, colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'side_l', role: 'secondary', shape: 'box', position: [-0.9, 1.25, 0.05], dims: [0.12, 2.5, 0.52], colorHex: '#6b4426', materialClass: 'wood', roughness: 0.78 },
        { id: 'side_r', role: 'secondary', shape: 'box', position: [0.9, 1.25, 0.05], dims: [0.12, 2.5, 0.52], colorHex: '#6b4426', materialClass: 'wood', roughness: 0.78 },
        { id: 'shelf_1', role: 'secondary', shape: 'box', position: [0, 0.65, 0.05], dims: [1.72, 0.08, 0.48], colorHex: '#784e2d', materialClass: 'wood', roughness: 0.78 },
        { id: 'shelf_2', role: 'secondary', shape: 'box', position: [0, 1.38, 0.05], dims: [1.72, 0.08, 0.48], colorHex: '#784e2d', materialClass: 'wood', roughness: 0.78 },
        { id: 'shelf_top', role: 'secondary', shape: 'box', position: [0, 2.46, 0.06], dims: [2.02, 0.12, 0.58], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.76 },
        { id: 'books_low', role: 'accent', shape: 'box', position: [-0.15, 0.92, 0.06], dims: [1.18, 0.42, 0.34], colorHex: '#991b1b', materialClass: 'fabric', roughness: 0.86 },
        { id: 'books_mid', role: 'accent', shape: 'box', position: [0.18, 1.65, 0.06], dims: [1.08, 0.44, 0.34], colorHex: '#1e3a8a', materialClass: 'fabric', roughness: 0.86 },
        { id: 'brass_lantern', role: 'accent', shape: 'cylinder', position: [-0.55, 1.56, 0.14], dims: [0.09, 0.24, 0.09], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.26, emissiveHex: '#f59e0b', emissiveIntensity: 0.9 },
      ],
    };
  }

  if (/\b(throne|royal chair|altar|pedestal)\b/.test(key)) {
    return {
      category: 'furniture',
      interaction: 'seat',
      seatY: 0.76,
      parts: [
        { id: 'dais', role: 'secondary', shape: 'rounded_box', position: [0, 0.14, 0], dims: [1.85, 0.28, 1.65], bevel: 0.04, colorHex: '#78716c', materialClass: 'stone', roughness: 0.86 },
        { id: 'seat_frame', role: 'primary', shape: 'rounded_box', position: [0, 0.52, 0.05], dims: [1.05, 0.48, 0.92], bevel: 0.03, colorHex: '#713f12', materialClass: 'wood', roughness: 0.76 },
        { id: 'velvet_cushion', role: 'accent', shape: 'rounded_box', position: [0, 0.78, 0.08], dims: [0.88, 0.14, 0.78], bevel: 0.04, colorHex: '#991b1b', materialClass: 'fabric', roughness: 0.92 },
        { id: 'high_back', role: 'primary', shape: 'rounded_box', position: [0, 1.48, -0.34], dims: [1.04, 1.56, 0.2], bevel: 0.04, colorHex: '#713f12', materialClass: 'wood', roughness: 0.76 },
        { id: 'crown_crest', role: 'accent', shape: 'cylinder', position: [0, 2.34, -0.32], rotation: [Math.PI / 2, 0, 0], dims: [0.22, 0.14, 0.22], colorHex: '#eab308', materialClass: 'copper', roughness: 0.24 },
        { id: 'arm_l', role: 'secondary', shape: 'rounded_box', position: [-0.48, 0.96, 0.06], dims: [0.14, 0.26, 0.82], bevel: 0.02, colorHex: '#854d0e', materialClass: 'copper', roughness: 0.3 },
        { id: 'arm_r', role: 'secondary', shape: 'rounded_box', position: [0.48, 0.96, 0.06], dims: [0.14, 0.26, 0.82], bevel: 0.02, colorHex: '#854d0e', materialClass: 'copper', roughness: 0.3 },
      ],
    };
  }

  if (/\b(windmill|watermill|mill)\b/.test(key)) {
    return {
      category: 'structure',
      interaction: 'focal',
      parts: [
        { id: 'stone_tower', role: 'primary', shape: 'cylinder', position: [0, 1.75, 0], dims: [0.82, 3.5, 1.25], colorHex: '#d6cfc2', materialClass: 'stone', roughness: 0.88 },
        { id: 'conical_roof', role: 'secondary', shape: 'cone', position: [0, 4.05, 0], dims: [1.08, 1.28, 0.04], colorHex: '#9a3412', materialClass: 'wood', roughness: 0.8 },
        { id: 'mill_door', role: 'secondary', shape: 'rounded_box', position: [0, 0.75, 1.12], dims: [0.76, 1.4, 0.18], bevel: 0.02, colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.82 },
        { id: 'rotor_hub', role: 'accent', shape: 'cylinder', position: [0, 3.15, 0.96], rotation: [Math.PI / 2, 0, 0], dims: [0.18, 0.38, 0.18], colorHex: '#334155', materialClass: 'iron', roughness: 0.34, motion: 'spin' },
        { id: 'sail_vert', role: 'accent', shape: 'box', position: [0, 3.15, 1.14], dims: [0.34, 3.15, 0.06], colorHex: '#f8fafc', materialClass: 'fabric', roughness: 0.9, motion: 'spin' },
        { id: 'sail_horiz', role: 'accent', shape: 'box', position: [0, 3.15, 1.14], dims: [3.15, 0.34, 0.06], colorHex: '#f8fafc', materialClass: 'fabric', roughness: 0.9, motion: 'spin' },
      ],
    };
  }

  if (/\b(market stall|stall|booth|awning|kiosk)\b/.test(key)) {
    return {
      category: 'structure',
      interaction: 'focal',
      parts: [
        { id: 'counter_base', role: 'primary', shape: 'rounded_box', position: [0, 0.48, 0.25], dims: [2.6, 0.96, 0.92], bevel: 0.04, colorHex: '#8d5b3a', materialClass: 'wood', roughness: 0.82 },
        { id: 'post_fl', role: 'secondary', shape: 'cylinder', position: [-1.22, 1.3, 0.65], dims: [0.06, 2.6, 0.07], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'post_fr', role: 'secondary', shape: 'cylinder', position: [1.22, 1.3, 0.65], dims: [0.06, 2.6, 0.07], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'post_bl', role: 'secondary', shape: 'cylinder', position: [-1.22, 1.42, -0.58], dims: [0.06, 2.84, 0.07], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'post_br', role: 'secondary', shape: 'cylinder', position: [1.22, 1.42, -0.58], dims: [0.06, 2.84, 0.07], colorHex: '#5c3a21', materialClass: 'wood', roughness: 0.8 },
        { id: 'awning_canopy', role: 'accent', shape: 'box', position: [0, 2.62, 0.06], rotation: [0.22, 0, 0], dims: [2.88, 0.12, 1.65], colorHex: '#dc2626', materialClass: 'fabric', roughness: 0.9 },
        { id: 'awning_stripe', role: 'accent', shape: 'box', position: [0, 2.66, 0.08], rotation: [0.22, 0, 0], dims: [1.2, 0.13, 1.66], colorHex: '#fef3c7', materialClass: 'fabric', roughness: 0.9 },
        { id: 'crate_goods', role: 'secondary', shape: 'rounded_box', position: [-0.62, 1.12, 0.25], dims: [0.76, 0.34, 0.56], bevel: 0.02, colorHex: '#b45309', materialClass: 'wood', roughness: 0.78 },
        { id: 'brass_scale', role: 'accent', shape: 'cylinder', position: [0.72, 1.15, 0.25], dims: [0.16, 0.36, 0.12], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.26 },
      ],
    };
  }

  if (/\b(carriage|wagon|stagecoach|horse cart)\b/.test(key)) {
    return {
      category: 'vehicle',
      interaction: 'focal',
      parts: [
        { id: 'wagon_bed', role: 'primary', shape: 'rounded_box', position: [0, 0.85, 0], dims: [1.65, 0.62, 2.8], bevel: 0.04, colorHex: '#7c4a2d', materialClass: 'wood', roughness: 0.8 },
        { id: 'canopy_hoop', role: 'secondary', shape: 'cylinder', position: [0, 1.66, 0], rotation: [Math.PI / 2, 0, 0], dims: [0.82, 2.65, 0.82], colorHex: '#f3ead8', materialClass: 'fabric', roughness: 0.92 },
        { id: 'driver_bench', role: 'secondary', shape: 'box', position: [0, 1.24, 1.38], dims: [1.4, 0.18, 0.42], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.78 },
        { id: 'wheel_fl', role: 'accent', shape: 'torus', position: [-0.94, 0.48, 0.95], rotation: [0, Math.PI / 2, 0], dims: [0.46, 0.06, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.34, motion: 'spin' },
        { id: 'wheel_fr', role: 'accent', shape: 'torus', position: [0.94, 0.48, 0.95], rotation: [0, Math.PI / 2, 0], dims: [0.46, 0.06, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.34, motion: 'spin' },
        { id: 'wheel_bl', role: 'accent', shape: 'torus', position: [-0.94, 0.56, -0.95], rotation: [0, Math.PI / 2, 0], dims: [0.54, 0.06, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.34, motion: 'spin' },
        { id: 'wheel_br', role: 'accent', shape: 'torus', position: [0.94, 0.56, -0.95], rotation: [0, Math.PI / 2, 0], dims: [0.54, 0.06, 12], colorHex: '#334155', materialClass: 'iron', roughness: 0.34, motion: 'spin' },
        { id: 'brass_lantern', role: 'accent', shape: 'cylinder', position: [0.82, 1.56, 1.42], dims: [0.1, 0.24, 0.1], colorHex: '#fbbf24', materialClass: 'copper', roughness: 0.24, emissiveHex: '#f59e0b', emissiveIntensity: 1.4 },
      ],
    };
  }

  if (/\b(chest|treasure|trunk|strongbox)\b/.test(key)) {
    return {
      category: 'prop',
      interaction: 'focal',
      parts: [
        { id: 'chest_box', role: 'primary', shape: 'rounded_box', position: [0, 0.32, 0], dims: [1.18, 0.62, 0.78], bevel: 0.03, colorHex: '#7c4a2d', materialClass: 'wood', roughness: 0.78 },
        { id: 'chest_lid', role: 'secondary', shape: 'cylinder', position: [0, 0.64, 0], rotation: [0, 0, Math.PI / 2], dims: [0.38, 1.18, 0.38], colorHex: '#62381f', materialClass: 'wood', roughness: 0.76 },
        { id: 'band_l', role: 'accent', shape: 'box', position: [-0.42, 0.42, 0], dims: [0.09, 0.82, 0.84], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
        { id: 'band_r', role: 'accent', shape: 'box', position: [0.42, 0.42, 0], dims: [0.09, 0.82, 0.84], colorHex: '#334155', materialClass: 'iron', roughness: 0.32 },
        { id: 'gold_lock', role: 'accent', shape: 'rounded_box', position: [0, 0.56, 0.42], dims: [0.18, 0.22, 0.06], bevel: 0.01, colorHex: '#eab308', materialClass: 'copper', roughness: 0.22 },
      ],
    };
  }

  return null;
}

function synthesizeFallbackComposite(
  name: string,
  description: string
): {
  category: ProceduralModelSpec['category'];
  interaction: ProceduralModelSpec['interaction'];
  seatY?: number;
  parts: ProceduralPartSpec[];
} {
  const txt = `${name} ${description}`.toLowerCase();
  const h = hashStr(txt);
  const woodColors = ['#7c4a2d', '#8d5b3a', '#5c3a21', '#a06a44'];
  const accentColors = ['#d4af37', '#b87333', '#dc2626', '#2563eb', '#0f766e'];
  const stoneColors = ['#78716c', '#94a3b8', '#b8b2a6', '#57534e'];
  const wCol = woodColors[h % woodColors.length];
  const aCol = accentColors[(h >> 3) % accentColors.length];
  const sCol = stoneColors[(h >> 6) % stoneColors.length];

  // Vehicle archetype
  if (/\b(truck|bus|van|tractor|boat|ship|submarine|spaceship|rocket|plane|bike|motorcycle|scooter)\b/.test(txt)) {
    return {
      category: 'vehicle',
      interaction: 'focal',
      parts: [
        { id: 'hull_chassis', role: 'primary', shape: 'rounded_box', position: [0, 0.58, 0], dims: [1.75, 0.54, 3.4], bevel: 0.06, colorHex: aCol, materialClass: 'iron', roughness: 0.34 },
        { id: 'cabin_top', role: 'secondary', shape: 'rounded_box', position: [0, 1.15, -0.25], dims: [1.5, 0.68, 1.65], bevel: 0.05, colorHex: '#e2e8f0', materialClass: 'plaster', roughness: 0.72 },
        { id: 'bumper_trim', role: 'secondary', shape: 'box', position: [0, 0.38, 1.72], dims: [1.82, 0.18, 0.16], colorHex: '#334155', materialClass: 'iron', roughness: 0.28 },
        { id: 'wheel_fl', role: 'accent', shape: 'cylinder', position: [-0.88, 0.34, 1.05], rotation: [0, 0, Math.PI / 2], dims: [0.34, 0.2, 0.34], colorHex: '#18181b', materialClass: 'soil', roughness: 0.88, motion: 'spin' },
        { id: 'wheel_fr', role: 'accent', shape: 'cylinder', position: [0.88, 0.34, 1.05], rotation: [0, 0, Math.PI / 2], dims: [0.34, 0.2, 0.34], colorHex: '#18181b', materialClass: 'soil', roughness: 0.88, motion: 'spin' },
        { id: 'wheel_bl', role: 'accent', shape: 'cylinder', position: [-0.88, 0.34, -1.05], rotation: [0, 0, Math.PI / 2], dims: [0.34, 0.2, 0.34], colorHex: '#18181b', materialClass: 'soil', roughness: 0.88, motion: 'spin' },
        { id: 'wheel_br', role: 'accent', shape: 'cylinder', position: [0.88, 0.34, -1.05], rotation: [0, 0, Math.PI / 2], dims: [0.34, 0.2, 0.34], colorHex: '#18181b', materialClass: 'soil', roughness: 0.88, motion: 'spin' },
      ],
    };
  }

  // Machine / contraption / press / console archetype
  if (/\b(machine|engine|press|loom|reactor|computer|console|terminal|generator|pump|radar|antenna|gramophone|radio|camera)\b/.test(txt)) {
    return {
      category: 'prop',
      interaction: 'focal',
      parts: [
        { id: 'plinth_base', role: 'secondary', shape: 'rounded_box', position: [0, 0.18, 0], dims: [1.55, 0.36, 1.15], bevel: 0.04, colorHex: sCol, materialClass: 'stone', roughness: 0.86 },
        { id: 'chassis_core', role: 'primary', shape: 'rounded_box', position: [0, 0.84, 0], dims: [1.26, 0.98, 0.92], bevel: 0.05, colorHex: '#334155', materialClass: 'iron', roughness: 0.34 },
        { id: 'copper_pipe', role: 'accent', shape: 'tube', position: [-0.55, 1.1, 0.1], tubePoints: [[0, -0.4, 0], [0, 0.35, 0], [0.35, 0.55, 0]], dims: [0.06, 0.06, 0.06], colorHex: '#b87333', materialClass: 'copper', roughness: 0.24 },
        { id: 'flywheel', role: 'accent', shape: 'torus', position: [0.7, 0.92, 0], rotation: [0, Math.PI / 2, 0], dims: [0.34, 0.06, 12], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24, motion: 'spin' },
        { id: 'dial_gauge', role: 'accent', shape: 'cylinder', position: [0, 1.12, 0.48], rotation: [Math.PI / 2, 0, 0], dims: [0.16, 0.06, 0.16], colorHex: '#fef08a', materialClass: 'plaster', roughness: 0.32, emissiveHex: '#facc15', emissiveIntensity: 0.7 },
      ],
    };
  }

  // Seating / sofa / stool archetype
  if (/\b(sofa|couch|stool|armchair|pew|recliner|seat)\b/.test(txt)) {
    return {
      category: 'furniture',
      interaction: 'seat',
      seatY: 0.56,
      parts: [
        { id: 'leg_fl', role: 'secondary', shape: 'cylinder', position: [-0.62, 0.18, 0.32], dims: [0.05, 0.36, 0.04], colorHex: wCol, materialClass: 'wood', roughness: 0.8 },
        { id: 'leg_fr', role: 'secondary', shape: 'cylinder', position: [0.62, 0.18, 0.32], dims: [0.05, 0.36, 0.04], colorHex: wCol, materialClass: 'wood', roughness: 0.8 },
        { id: 'leg_bl', role: 'secondary', shape: 'cylinder', position: [-0.62, 0.18, -0.32], dims: [0.05, 0.36, 0.04], colorHex: wCol, materialClass: 'wood', roughness: 0.8 },
        { id: 'leg_br', role: 'secondary', shape: 'cylinder', position: [0.62, 0.18, -0.32], dims: [0.05, 0.36, 0.04], colorHex: wCol, materialClass: 'wood', roughness: 0.8 },
        { id: 'cushion', role: 'primary', shape: 'rounded_box', position: [0, 0.45, 0.02], dims: [1.45, 0.22, 0.76], bevel: 0.05, colorHex: aCol, materialClass: 'fabric', roughness: 0.9 },
        { id: 'backrest', role: 'primary', shape: 'rounded_box', position: [0, 0.82, -0.32], dims: [1.45, 0.62, 0.18], bevel: 0.04, colorHex: aCol, materialClass: 'fabric', roughness: 0.9 },
      ],
    };
  }

  // Counter / table / altar / cabinet / bed archetype
  if (/\b(counter|table|cabinet|dresser|bed|wardrobe|stand|workbench|station)\b/.test(txt)) {
    return {
      category: 'furniture',
      interaction: 'focal',
      parts: [
        { id: 'top_slab', role: 'primary', shape: 'rounded_box', position: [0, 0.92, 0], dims: [1.95, 0.14, 0.96], bevel: 0.03, colorHex: wCol, materialClass: 'wood', roughness: 0.76 },
        { id: 'apron', role: 'secondary', shape: 'box', position: [0, 0.76, 0], dims: [1.75, 0.18, 0.78], colorHex: wCol, materialClass: 'wood', roughness: 0.8 },
        { id: 'leg_fl', role: 'secondary', shape: 'box', position: [-0.84, 0.42, 0.36], dims: [0.11, 0.84, 0.11], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.82 },
        { id: 'leg_fr', role: 'secondary', shape: 'box', position: [0.84, 0.42, 0.36], dims: [0.11, 0.84, 0.11], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.82 },
        { id: 'leg_bl', role: 'secondary', shape: 'box', position: [-0.84, 0.42, -0.36], dims: [0.11, 0.84, 0.11], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.82 },
        { id: 'leg_br', role: 'secondary', shape: 'box', position: [0.84, 0.42, -0.36], dims: [0.11, 0.84, 0.11], colorHex: '#4a2c18', materialClass: 'wood', roughness: 0.82 },
        { id: 'brass_vessel', role: 'accent', shape: 'lathe', position: [0.35, 0.99, 0.05], latheProfile: [[0.12, 0], [0.16, 0.16], [0.09, 0.32], [0.13, 0.38], [0, 0.38]], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
      ],
    };
  }

  // Structure / monument / arch / statue / well / kiosk archetype
  if (/\b(arch|monument|statue|tower|gazebo|well|shrine|gate|pillar|fountain|bridge)\b/.test(txt)) {
    return {
      category: 'structure',
      interaction: 'focal',
      parts: [
        { id: 'stone_plinth', role: 'primary', shape: 'rounded_box', position: [0, 0.28, 0], dims: [1.85, 0.56, 1.85], bevel: 0.05, colorHex: sCol, materialClass: 'stone', roughness: 0.88 },
        { id: 'column_l', role: 'secondary', shape: 'cylinder', position: [-0.62, 1.38, 0], dims: [0.16, 1.72, 0.2], colorHex: '#d6d3d1', materialClass: 'stone', roughness: 0.84 },
        { id: 'column_r', role: 'secondary', shape: 'cylinder', position: [0.62, 1.38, 0], dims: [0.16, 1.72, 0.2], colorHex: '#d6d3d1', materialClass: 'stone', roughness: 0.84 },
        { id: 'arch_lintel', role: 'primary', shape: 'rounded_box', position: [0, 2.38, 0], dims: [1.75, 0.36, 0.58], bevel: 0.04, colorHex: sCol, materialClass: 'stone', roughness: 0.86 },
        { id: 'crest_emblem', role: 'accent', shape: 'torus', position: [0, 2.75, 0], dims: [0.22, 0.05, 10], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.24 },
      ],
    };
  }

  // Default rich 5-part lathed & framed focal prop
  return {
    category: 'prop',
    interaction: 'focal',
    parts: [
      { id: 'pedestal_base', role: 'secondary', shape: 'rounded_box', position: [0, 0.16, 0], dims: [0.95, 0.32, 0.95], bevel: 0.04, colorHex: wCol, materialClass: 'wood', roughness: 0.82 },
      { id: 'collar_trim', role: 'secondary', shape: 'cylinder', position: [0, 0.38, 0], dims: [0.36, 0.14, 0.42], colorHex: sCol, materialClass: 'stone', roughness: 0.86 },
      { id: 'vessel_body', role: 'primary', shape: 'lathe', position: [0, 0.44, 0], latheProfile: [[0.18, 0], [0.32, 0.24], [0.28, 0.52], [0.15, 0.72], [0.22, 0.84], [0, 0.84]], colorHex: aCol, materialClass: 'copper', roughness: 0.28 },
      { id: 'ring_handle', role: 'accent', shape: 'torus', position: [0, 0.86, 0.26], dims: [0.11, 0.025, 10], colorHex: '#e2e8f0', materialClass: 'iron', roughness: 0.3 },
    ],
  };
}

/**
 * Generates a cohesive 3–12 part ProceduralModelSpec for any item demanded by a story script,
 * harmonized with the project's active ArtDirectionLock.
 */
export function synthesizeProceduralModel(params: {
  id?: string;
  name: string;
  description?: string;
  eraNotes?: string;
  artLock?: ArtDirectionLock | null;
}): ProceduralModelSpec {
  const name = String(params.name ?? '').trim() || 'Story Prop';
  const desc = String(params.description ?? '').trim() || name;
  const searchKey = `${name} ${desc}`.toLowerCase();
  const specific = buildSpecificCompositeParts(searchKey) || synthesizeFallbackComposite(name, desc);

  const rawSpec: ProceduralModelSpec = {
    id: params.id || `model_${slugify(name)}`,
    name,
    category: specific.category,
    description: desc,
    eraNotes: params.eraNotes,
    styleSignature: styleSignatureFromLock(params.artLock),
    boundsHalfW: 0.8,
    boundsHalfD: 0.8,
    boundsHeight: 1.5,
    interaction: specific.interaction,
    seatY: specific.seatY,
    parts: specific.parts,
  };

  return harmonizeProceduralModel(rawSpec, params.artLock);
}

interface SettingTemplate {
  settingType: CustomEnvironmentSpec['settingType'];
  title: string;
  groundStyle: CustomEnvironmentSpec['groundStyle'];
  groundHex: string;
  wallHex?: string;
  accentHex: string;
  pathOrRoad?: CustomEnvironmentSpec['pathOrRoad'];
  roomBounds?: CustomEnvironmentSpec['roomBounds'];
  landmarkItems: Array<{ name: string; x: number; z: number; rotY: number; scale?: number }>;
  scatter?: CustomEnvironmentSpec['scatter'];
  practicalLights?: CustomEnvironmentSpec['practicalLights'];
}

function detectCustomSettingTemplate(text: string, analysis?: ScriptAnalysis, research?: ResearchReport | null): SettingTemplate | null {
  const lower = `${text} ${analysis?.locationLabel || ''} ${research?.architectureNotes || ''} ${research?.eraSummary || ''}`.toLowerCase();

  if (/\b(blacksmith|smithy|forge|anvil)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Blacksmith Smithy Interior',
      groundStyle: 'stone',
      groundHex: '#57534e',
      wallHex: '#78716c',
      accentHex: '#b45309',
      roomBounds: { halfW: 12.5, minZ: -11, maxZ: 19, wallHeight: 7.2, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#fb923c' },
      landmarkItems: [
        { name: 'Blacksmith Forge Hearth', x: -3.2, z: -7.5, rotY: 0.25, scale: 1.25 },
        { name: 'Iron Anvil on Stump', x: 2.2, z: -3.2, rotY: -0.4, scale: 1.15 },
        { name: 'Oak Barrel', x: 6.8, z: -6.8, rotY: 0, scale: 1.1 },
      ],
      scatter: [
        { kind: 'crate', count: 8, minRadius: 5, maxRadius: 11, colorHex: '#6b4426', scaleRange: [0.85, 1.15] },
      ],
      practicalLights: [
        { x: -3.0, y: 1.6, z: -6.8, colorHex: '#ff7a28', radius: 13, intensity: 1.55, flicker: true },
        { x: 2.0, y: 3.4, z: -1.5, colorHex: '#ffd79a', radius: 12, intensity: 0.85 },
      ],
    };
  }

  if (/\b(bakery|patisserie|pastry shop|bread shop|boulangerie)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Artisan Bakery Interior',
      groundStyle: 'tile',
      groundHex: '#d6c5ae',
      wallHex: '#f5ead6',
      accentHex: '#b45309',
      roomBounds: { halfW: 12.5, minZ: -11, maxZ: 19, wallHeight: 6.4, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#fef08a' },
      landmarkItems: [
        { name: 'Brick Bakery Oven', x: -4.2, z: -7.8, rotY: 0.35, scale: 1.2 },
        { name: 'Pastry Display Counter', x: 2.8, z: -2.4, rotY: -0.18, scale: 1.08 },
        { name: 'Wood Bookcase Shelf', x: 7.4, z: -8.2, rotY: -0.35, scale: 0.95 },
      ],
      scatter: [
        { kind: 'crate', count: 6, minRadius: 5.5, maxRadius: 10.5, colorHex: '#926239', scaleRange: [0.85, 1.1] },
      ],
      practicalLights: [
        { x: -3.8, y: 1.6, z: -6.5, colorHex: '#ff944d', radius: 12, intensity: 1.4, flicker: true },
        { x: 2.4, y: 4.1, z: 0.5, colorHex: '#fff1c9', radius: 14, intensity: 1.0 },
      ],
    };
  }

  if (/\b(courtroom|trial|judge|verdict|courthouse|tribunal)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Historic Courtroom Hall',
      groundStyle: 'wood_plank',
      groundHex: '#6b4426',
      wallHex: '#e7dcc8',
      accentHex: '#7f1d1d',
      pathOrRoad: { kind: 'carpet', width: 2.8, colorHex: '#881337' },
      roomBounds: { halfW: 13.5, minZ: -12, maxZ: 20, wallHeight: 7.6, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#e0f2fe' },
      landmarkItems: [
        { name: 'Judge Bench & Scales', x: 0, z: -7.4, rotY: 0, scale: 1.18 },
        { name: 'Library Bookcase', x: -7.8, z: -9.0, rotY: 0.35, scale: 1.05 },
        { name: 'Library Bookcase', x: 7.8, z: -9.0, rotY: -0.35, scale: 1.05 },
      ],
      practicalLights: [
        { x: 0, y: 4.8, z: -4.5, colorHex: '#ffe9b8', radius: 16, intensity: 1.15 },
      ],
    };
  }

  if (/\b(library|archive|study|manuscript|bookstore|museum)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Grand Library & Study',
      groundStyle: 'wood_plank',
      groundHex: '#5c3a21',
      wallHex: '#d9ccb4',
      accentHex: '#1e3a8a',
      pathOrRoad: { kind: 'carpet', width: 3.4, colorHex: '#7f1d1d' },
      roomBounds: { halfW: 13.0, minZ: -11.5, maxZ: 19, wallHeight: 7.8, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#fef3c7' },
      landmarkItems: [
        { name: 'Grand Bookcase', x: -5.2, z: -8.6, rotY: 0.15, scale: 1.2 },
        { name: 'Grand Bookcase', x: 5.2, z: -8.6, rotY: -0.15, scale: 1.2 },
        { name: 'Grandfather Clock', x: 0, z: -9.2, rotY: 0, scale: 1.1 },
      ],
      practicalLights: [
        { x: -3.5, y: 3.8, z: -2.0, colorHex: '#ffcf86', radius: 14, intensity: 1.1 },
        { x: 3.5, y: 3.8, z: -2.0, colorHex: '#ffcf86', radius: 14, intensity: 1.1 },
      ],
    };
  }

  if (/\b(tavern|inn|pub|saloon|bar|cafe|bistro|diner)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Storybook Tavern Interior',
      groundStyle: 'wood_plank',
      groundHex: '#634128',
      wallHex: '#d6c3a5',
      accentHex: '#b45309',
      roomBounds: { halfW: 12.8, minZ: -11, maxZ: 19, wallHeight: 6.6, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#fde68a' },
      landmarkItems: [
        { name: 'Tavern Bar Counter', x: -3.2, z: -7.2, rotY: 0.15, scale: 1.12 },
        { name: 'Oak Barrel', x: 6.2, z: -7.6, rotY: 0.4, scale: 1.18 },
        { name: 'Grandfather Clock', x: 8.6, z: -8.4, rotY: -0.4, scale: 1.0 },
      ],
      practicalLights: [
        { x: -2.5, y: 3.2, z: -4.5, colorHex: '#ffbe6b', radius: 14, intensity: 1.25 },
        { x: 4.0, y: 3.2, z: 2.0, colorHex: '#ffbe6b', radius: 12, intensity: 0.95 },
      ],
    };
  }

  if (/\b(observatory|planetarium|astronomer|telescope|stars)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Brass Observatory Dome',
      groundStyle: 'stone',
      groundHex: '#334155',
      wallHex: '#1e293b',
      accentHex: '#d4af37',
      roomBounds: { halfW: 13.0, minZ: -11, maxZ: 19, wallHeight: 7.5, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#7dd3fc' },
      landmarkItems: [
        { name: 'Brass Telescope', x: 0, z: -5.4, rotY: 0.2, scale: 1.35 },
        { name: 'Archive Bookcase', x: -7.5, z: -8.2, rotY: 0.45, scale: 1.05 },
        { name: 'Grandfather Clock', x: 7.4, z: -8.2, rotY: -0.4, scale: 1.0 },
      ],
      practicalLights: [
        { x: 0, y: 3.6, z: -4.5, colorHex: '#7dd3fc', radius: 14, intensity: 1.1 },
      ],
    };
  }

  if (/\b(train station|railway|platform|depot|locomotive)\b/.test(lower)) {
    return {
      settingType: 'outdoor_street',
      title: 'Historic Railway Platform',
      groundStyle: 'cobble',
      groundHex: '#64748b',
      wallHex: '#9a3412',
      accentHex: '#d4af37',
      pathOrRoad: { kind: 'road', width: 4.5, colorHex: '#475569' },
      landmarkItems: [
        { name: 'Steam Locomotive', x: -5.6, z: -7.5, rotY: Math.PI / 2, scale: 1.18 },
        { name: 'Grandfather Clock', x: 6.4, z: -7.8, rotY: -0.3, scale: 1.1 },
        { name: 'Market Stall Awning', x: 8.4, z: 2.2, rotY: -Math.PI / 2, scale: 0.95 },
      ],
      scatter: [
        { kind: 'lamp', count: 6, minRadius: 8, maxRadius: 18, colorHex: '#334155', secondaryHex: '#fde047', scaleRange: [0.95, 1.05] },
      ],
      practicalLights: [
        { x: -3.2, y: 2.2, z: -7.0, colorHex: '#fde047', radius: 13, intensity: 1.2 },
      ],
    };
  }

  if (/\b(market|bazaar|square|fair|carnival|festival)\b/.test(lower)) {
    return {
      settingType: 'outdoor_street',
      title: 'Bustling Story Market Square',
      groundStyle: 'cobble',
      groundHex: '#a89f91',
      wallHex: '#e7dcc8',
      accentHex: '#dc2626',
      landmarkItems: [
        { name: 'Market Stall Awning', x: -6.8, z: -5.2, rotY: 0.45, scale: 1.1 },
        { name: 'Market Stall Awning', x: 6.8, z: -4.8, rotY: -0.45, scale: 1.1 },
        { name: 'Oak Barrel', x: -4.5, z: 1.5, rotY: 0, scale: 1.05 },
      ],
      scatter: [
        { kind: 'crate', count: 10, minRadius: 6, maxRadius: 14, colorHex: '#8d5b3a', scaleRange: [0.85, 1.15] },
      ],
    };
  }

  if (/\b(forest|woods|camp|campfire|meadow|grove|enchanted)\b/.test(lower)) {
    return {
      settingType: 'outdoor_nature',
      title: 'Woodland Clearing & Camp',
      groundStyle: 'grass',
      groundHex: '#5a8f49',
      accentHex: '#d97706',
      landmarkItems: [
        { name: 'Campfire Cauldron Tripod', x: -3.6, z: -3.8, rotY: 0.25, scale: 1.15 },
        { name: 'Covered Wagon', x: 7.4, z: -7.5, rotY: -0.65, scale: 1.05 },
      ],
      scatter: [
        { kind: 'tree', count: 24, minRadius: 10, maxRadius: 28, colorHex: '#3f7a38', secondaryHex: '#5c3a21', scaleRange: [0.85, 1.25] },
        { kind: 'rock', count: 12, minRadius: 8, maxRadius: 22, colorHex: '#78716c', scaleRange: [0.75, 1.2] },
      ],
      practicalLights: [
        { x: -3.6, y: 1.1, z: -3.8, colorHex: '#ff8c38', radius: 11, intensity: 1.45, flicker: true },
      ],
    };
  }

  if (/\b(castle|throne|palace|kingdom|royal|king|queen|knight)\b/.test(lower)) {
    return {
      settingType: 'indoor_room',
      title: 'Royal Stone Great Hall',
      groundStyle: 'stone',
      groundHex: '#94a3b8',
      wallHex: '#cbd5e1',
      accentHex: '#b91c1c',
      pathOrRoad: { kind: 'carpet', width: 3.2, colorHex: '#991b1b' },
      roomBounds: { halfW: 13.5, minZ: -12, maxZ: 20, wallHeight: 8.2, hasBackWall: true, hasSideWalls: true, hasWindows: true, windowGlowHex: '#fde68a' },
      landmarkItems: [
        { name: 'Royal Throne Dais', x: 0, z: -8.2, rotY: 0, scale: 1.2 },
        { name: 'Treasure Chest', x: -5.4, z: -7.2, rotY: 0.4, scale: 1.1 },
      ],
      practicalLights: [
        { x: -5.2, y: 3.8, z: -4.0, colorHex: '#ffb35c', radius: 14, intensity: 1.25, flicker: true },
        { x: 5.2, y: 3.8, z: -4.0, colorHex: '#ffb35c', radius: 14, intensity: 1.25, flicker: true },
      ],
    };
  }

  return null;
}

export function harmonizeEnvironmentSpec(
  env: CustomEnvironmentSpec,
  artLock?: ArtDirectionLock | null
): CustomEnvironmentSpec {
  return {
    ...env,
    groundColorHex: harmonizeHexWithPalette(env.groundColorHex || '#78716c', artLock, 'ground'),
    accentColorHex: harmonizeHexWithPalette(env.accentColorHex || '#d97706', artLock, 'accent'),
    wallColorHex: env.wallColorHex ? harmonizeHexWithPalette(env.wallColorHex, artLock, 'wall') : undefined,
    pathOrRoad: env.pathOrRoad
      ? {
          ...env.pathOrRoad,
          colorHex: harmonizeHexWithPalette(env.pathOrRoad.colorHex || '#64748b', artLock, 'secondary'),
        }
      : undefined,
    landmarks: (env.landmarks || []).map((lm) => ({
      ...lm,
      modelSpec: harmonizeProceduralModel(lm.modelSpec, artLock),
    })),
    scatter: env.scatter?.map((sc) => ({
      ...sc,
      colorHex: harmonizeHexWithPalette(sc.colorHex || '#78716c', artLock, 'secondary'),
      secondaryHex: sc.secondaryHex
        ? harmonizeHexWithPalette(sc.secondaryHex, artLock, 'primary')
        : undefined,
    })),
  };
}

/**
 * Builds a script-driven CustomEnvironmentSpec when the story depicts a tailored indoor/outdoor
 * setting (smithy, bakery, courtroom, library, tavern, railway station, forest camp, royal hall, etc.),
 * harmonized with the project's ArtDirectionLock.
 */
export function synthesizeCustomEnvironment(params: {
  title: string;
  script: string;
  biome: EnvironmentBiome;
  analysis?: ScriptAnalysis;
  research?: ResearchReport | null;
  artLock?: ArtDirectionLock | null;
  sceneObjects?: SceneObjectPlacement[];
}): CustomEnvironmentSpec | null {
  // Dedicated built-in specialist worlds stay native unless an explicit indoor room is requested
  const template = detectCustomSettingTemplate(`${params.title} ${params.script}`, params.analysis, params.research);
  if (!template) {
    // If biome is town_square or lab_workshop and the story names custom props/structures, build a gentle custom environment layer
    if (params.biome !== 'town_square' && params.biome !== 'lab_workshop') {
      return null;
    }
    const items = params.analysis?.importantObjects || [];
    if (items.length === 0 && !(params.analysis?.structures?.length)) return null;

    const baseLandmarks: CustomEnvironmentSpec['landmarks'] = [];
    const offsets: [number, number, number][] = [
      [-5.6, -5.8, 0.35],
      [5.6, -5.8, -0.35],
    ];
    for (let i = 0; i < Math.min(2, items.length); i++) {
      const modelSpec = synthesizeProceduralModel({
        name: items[i],
        description: `${items[i]} in ${params.analysis?.eraLabel || 'storybook'} style`,
        eraNotes: params.analysis?.eraLabel,
        artLock: params.artLock,
      });
      baseLandmarks.push({
        modelSpec,
        x: offsets[i][0],
        z: offsets[i][1],
        rotY: offsets[i][2],
        scale: 1.05,
      });
    }
    return harmonizeEnvironmentSpec(
      {
        id: `env_${slugify(params.title || 'stage')}`,
        title: params.analysis?.locationLabel || 'Custom Story Stage',
        settingType: params.biome === 'lab_workshop' ? 'indoor_room' : 'outdoor_street',
        groundStyle: params.biome === 'lab_workshop' ? 'wood_plank' : 'cobble',
        groundColorHex: params.biome === 'lab_workshop' ? '#634128' : '#b8b0a0',
        accentColorHex: params.artLock?.paletteHex?.[2] || '#d97706',
        landmarks: baseLandmarks,
      },
      params.artLock
    );
  }

  // Respect existing dedicated specialist biomes unless script specifies an indoor room
  if (
    template.settingType !== 'indoor_room' &&
    (params.biome === 'supermarket' ||
      params.biome === 'highway_gas_station' ||
      params.biome === 'bridge_river' ||
      params.biome === 'island_coast')
  ) {
    return null;
  }

  const landmarks: CustomEnvironmentSpec['landmarks'] = template.landmarkItems.map((item) => ({
    modelSpec: synthesizeProceduralModel({
      name: item.name,
      description: `${item.name} tailored for ${template.title}`,
      eraNotes: params.analysis?.eraLabel,
      artLock: params.artLock,
    }),
    x: item.x,
    z: item.z,
    rotY: item.rotY,
    scale: item.scale ?? 1.0,
  }));

  const envSpec: CustomEnvironmentSpec = {
    id: `env_${slugify(template.title)}`,
    title: template.title,
    settingType: template.settingType,
    groundStyle: template.groundStyle,
    groundColorHex: template.groundHex,
    wallColorHex: template.wallHex,
    accentColorHex: template.accentHex,
    pathOrRoad: template.pathOrRoad,
    roomBounds: template.roomBounds,
    landmarks,
    scatter: template.scatter,
    practicalLights: template.practicalLights,
  };

  return harmonizeEnvironmentSpec(envSpec, params.artLock);
}

/**
 * Derives an ArtDirection-aligned tint palette hex list for UI swatches and environment harmonization.
 */
export function resolveArtLockTintDefaults(
  artLock?: ArtDirectionLock | null,
  lighting: LightPresetId = 'day'
): { outlineWeightScale: number; terminatorCrispness: number; fogTintHex?: string } {
  if (!artLock) {
    return { outlineWeightScale: 1, terminatorCrispness: 0.38 };
  }
  const outlineWeightScale = clamp((artLock.outlinePx || 2.8) / 2.8, 0.55, 1.85);
  const terminatorCrispness = artLock.shadingMode === 'flat_cel' ? 0.14 : 0.36;
  const fogTintHex =
    artLock.artStyle === 'noir_ink_cartoon'
      ? '#475569'
      : lighting === 'night'
      ? undefined
      : artLock.paletteHex?.[3];
  return { outlineWeightScale, terminatorCrispness, fogTintHex };
}
