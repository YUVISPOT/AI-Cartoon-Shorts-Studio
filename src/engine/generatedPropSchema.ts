import type {
  ProceduralMaterialClass,
  ProceduralModelSpec,
  ProceduralPartRole,
  ProceduralPartShape,
  ProceduralPartSpec,
  SceneObjectKind,
  SceneObjectPlacement,
} from '../shared/types';
import { normalizeModelBottomCenter } from './procedural3d';

export type PropSizeCategory = 'landmark' | 'building' | 'vehicle' | 'small_prop';
export type BuiltinPreferredKind = 'eiffel_tower' | 'train' | 'hotel_facade';

const LANDMARK_NAME_RE =
  /\b(eiffel|tower|lighthouse|statue|monument|obelisk|arch|triomphe|cathedral|spire|windmill|clock\s*tower|water\s*tower|pyramid|pagoda|colossus|landmark|skyscraper|minaret)\b/i;

const BUILTIN_LANDMARK_SET = new Set<SceneObjectKind>([
  'eiffel_tower',
  'historic_building',
  'hotel_facade',
  'gas_station',
]);

export function resolveBuiltinSceneObjectKind(
  name: string,
  description?: string
): BuiltinPreferredKind | null {
  const cleanName = String(name || '').replace(/_/g, ' ').trim();
  const combined = `${cleanName} ${String(description || '').replace(/_/g, ' ')}`.trim();
  if (!combined) return null;
  if (/\beiffel(?:\s+tower)?\b/i.test(combined)) {
    return 'eiffel_tower';
  }
  if (/\b(steam\s+locomotive|locomotive|steam\s+train|passenger\s+train|freight\s+train|train\s+engine|train\s+car|caboose|train)\b/i.test(cleanName || combined)) {
    if (!/\b(toy|miniature|ticket|bench|platform|sign|bag|station)\b/i.test(cleanName)) {
      return 'train';
    }
  }
  if (/\b(hotel(?:\s+facade)?|grand\s+hotel)\b/i.test(cleanName || combined)) {
    if (!/\b(key|bell|luggage|cart|sign|desk|bed|chair)\b/i.test(cleanName)) {
      return 'hotel_facade';
    }
  }
  return null;
}

export function classifyPropSizeCategory(
  spec: Pick<ProceduralModelSpec, 'name' | 'category' | 'description'>
): PropSizeCategory {
  const text = `${spec.name || ''} ${spec.description || ''}`;
  if (spec.category === 'vehicle') return 'vehicle';
  if (spec.category === 'structure' || spec.category === 'foliage') {
    return LANDMARK_NAME_RE.test(text) ? 'landmark' : 'building';
  }
  if (LANDMARK_NAME_RE.test(text) && !/\b(miniature|toy|model|keychain|figurine|souvenir)\b/i.test(text)) {
    return 'landmark';
  }
  return 'small_prop';
}

export function isLandmarkSceneObject(
  obj: Pick<SceneObjectPlacement, 'kind' | 'label' | 'modelSpec'>
): boolean {
  if (BUILTIN_LANDMARK_SET.has(obj.kind)) return true;
  if ((obj.kind === 'generated_prop' || obj.kind === 'custom_3d') && obj.modelSpec) {
    if ((obj.modelSpec.boundsHeight ?? 0) >= 10) return true;
    return classifyPropSizeCategory(obj.modelSpec) === 'landmark';
  }
  if ((obj.kind === 'generated_prop' || obj.kind === 'custom_3d') && obj.label) {
    return LANDMARK_NAME_RE.test(obj.label);
  }
  return false;
}

const CATEGORY_HEIGHT_BOUNDS: Record<
  PropSizeCategory,
  { minH: number; maxH: number; maxHalfXZ: number }
> = {
  landmark: { minH: 14.0, maxH: 22.0, maxHalfXZ: 5.5 },
  building: { minH: 2.5, maxH: 7.5, maxHalfXZ: 4.5 },
  vehicle: { minH: 1.4, maxH: 2.8, maxHalfXZ: 3.8 },
  small_prop: { minH: 0.35, maxH: 1.35, maxHalfXZ: 1.2 },
};

export function normalizeGeneratedPropDimensions(
  spec: ProceduralModelSpec,
  opts?: { maxParts?: number; minParts?: number }
): ProceduralModelSpec {
  const maxParts = opts?.maxParts ?? ((spec.parts?.length ?? 0) > 12 ? 60 : 12);
  const minParts = opts?.minParts ?? 1;
  let current = normalizeModelBottomCenter(spec, { maxParts, minParts });

  const sizeCat = classifyPropSizeCategory(current);
  const bounds =
    sizeCat === 'small_prop' && current.category === 'furniture'
      ? { minH: 0.7, maxH: 1.8, maxHalfXZ: 1.6 }
      : current.category === 'foliage' && sizeCat === 'building'
        ? { minH: 1.8, maxH: 5.5, maxHalfXZ: 2.6 }
        : CATEGORY_HEIGHT_BOUNDS[sizeCat];

  const r3 = (v: number) => Number(v.toFixed(3));
  const clampDim = (v: number) =>
    Math.max(MIN_GENERATED_PROP_DIM, Math.min(MAX_GENERATED_PROP_DIM, r3(v)));

  for (let iter = 0; iter < 5; iter++) {
    const curH = Math.max(0.05, current.boundsHeight || 0.4);
    let k = 1;
    if (curH < bounds.minH) k = bounds.minH / curH;
    else if (curH > bounds.maxH) k = bounds.maxH / curH;

    const maxHalf = Math.max(current.boundsHalfW || 0.28, current.boundsHalfD || 0.28);
    if (maxHalf * k > bounds.maxHalfXZ) {
      k = Math.min(k, Math.max(0.05, bounds.maxHalfXZ / maxHalf));
    }

    if (Math.abs(k - 1) <= 0.005) {
      return current;
    }

    const scaledParts: ProceduralPartSpec[] = current.parts.map((p) => {
      const nextPos: [number, number, number] = [
        r3(p.position[0] * k),
        r3(p.position[1] * k),
        r3(p.position[2] * k),
      ];
      let nextDims = p.dims;
      if (p.dims) {
        if (p.shape === 'torus') {
          nextDims = [
            clampDim(p.dims[0] * k),
            clampDim(p.dims[1] * k),
            p.dims[2],
          ];
        } else {
          nextDims = [
            clampDim(p.dims[0] * k),
            clampDim(p.dims[1] * k),
            clampDim(p.dims[2] * k),
          ];
        }
      }
      const nextLathe = p.latheProfile
        ? p.latheProfile.map(([rad, yy]): [number, number] => [r3(rad * k), r3(yy * k)])
        : undefined;
      const nextExtrude = p.extrudeShape
        ? p.extrudeShape.map(([ex, ey]): [number, number] => [r3(ex * k), r3(ey * k)])
        : undefined;
      const nextTube = p.tubePoints
        ? p.tubePoints.map(([tx, ty, tz]): [number, number, number] => [r3(tx * k), r3(ty * k), r3(tz * k)])
        : undefined;
      const nextBevel =
        p.bevel !== undefined
          ? Math.max(0.002, Math.min(0.3, r3(p.bevel * k)))
          : undefined;

      return {
        ...p,
        position: nextPos,
        ...(nextDims ? { dims: nextDims } : {}),
        ...(nextLathe ? { latheProfile: nextLathe } : {}),
        ...(nextExtrude ? { extrudeShape: nextExtrude } : {}),
        ...(nextTube ? { tubePoints: nextTube } : {}),
        ...(nextBevel !== undefined ? { bevel: nextBevel } : {}),
      };
    });

    current = normalizeModelBottomCenter(
      {
        ...current,
        parts: scaledParts,
      },
      { maxParts, minParts }
    );
  }

  return current;
}

export const MAX_GENERATED_PROP_PRIMITIVES = 60;
export const MAX_GENERATED_PROP_JSON_BYTES = 48 * 1024;
export const MIN_GENERATED_PROP_POS_XZ = -25;
export const MAX_GENERATED_PROP_POS_XZ = 25;
export const MIN_GENERATED_PROP_POS_Y = -5;
export const MAX_GENERATED_PROP_POS_Y = 45;
export const MIN_GENERATED_PROP_DIM = 0.01;
export const MAX_GENERATED_PROP_DIM = 24;
export const MIN_GENERATED_PROP_SCALE = 0.02;
export const MAX_GENERATED_PROP_SCALE = 8;
export const MAX_GEOMETRY_POINTS = 32;

export const ALLOWED_PRIMITIVE_SHAPES: readonly ProceduralPartShape[] = [
  'box',
  'rounded_box',
  'cylinder',
  'cone',
  'sphere',
  'lathe',
  'extrude',
  'tube',
  'torus',
];

const ALLOWED_SHAPE_SET = new Set<string>(ALLOWED_PRIMITIVE_SHAPES);

const ALLOWED_MATERIALS: readonly ProceduralMaterialClass[] = [
  'wood',
  'stone',
  'soil',
  'foliage',
  'fabric',
  'iron',
  'copper',
  'plaster',
];
const ALLOWED_MATERIAL_SET = new Set<string>(ALLOWED_MATERIALS);

const ALLOWED_CATEGORIES = new Set(['prop', 'furniture', 'vehicle', 'structure', 'foliage']);
const ALLOWED_ROLES = new Set<ProceduralPartRole>(['primary', 'secondary', 'accent']);

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'eval',
  'function',
  'script',
  'code',
  'toString',
  'valueOf',
]);

const FORBIDDEN_STRING_RE =
  /(__proto__|constructor\s*\(|prototype|<script|javascript:|eval\s*\(|new\s+Function|=>\s*\{|process\.env|require\s*\(|import\s*\()/i;

export interface RawDeclarativePrimitiveInput {
  id?: string;
  role?: string;
  shape: string;
  position: unknown;
  rotation?: unknown;
  scale?: unknown;
  dims?: unknown;
  color?: unknown;
  colorHex?: unknown;
  materialClass?: unknown;
  roughness?: unknown;
  metalness?: unknown;
  emissiveHex?: unknown;
  emissiveIntensity?: unknown;
  bevel?: unknown;
  inkOutline?: unknown;
  latheProfile?: unknown;
  extrudeShape?: unknown;
  tubePoints?: unknown;
}

export interface RawDeclarativePropInput {
  id?: unknown;
  name?: unknown;
  category?: unknown;
  description?: unknown;
  eraNotes?: unknown;
  inkOutline?: unknown;
  interaction?: unknown;
  parts?: unknown;
  primitives?: unknown;
}

export interface PropValidationResult {
  ok: boolean;
  spec?: ProceduralModelSpec;
  errors: string[];
}

function scanObjectSafety(value: unknown, pathLabel: string, depth: number, errors: string[]): void {
  if (depth > 8) {
    errors.push(`${pathLabel}: exceeds maximum nesting depth (8).`);
    return;
  }
  if (value === null || value === undefined) return;
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    errors.push(`${pathLabel}: forbidden executable or non-JSON value.`);
    return;
  }
  if (typeof value === 'string') {
    if (value.length > 2000) {
      errors.push(`${pathLabel}: string exceeds 2000 character limit.`);
    } else if (FORBIDDEN_STRING_RE.test(value)) {
      errors.push(`${pathLabel}: contains forbidden script/code-like token.`);
    }
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(`${pathLabel}: non-finite number.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 128) {
      errors.push(`${pathLabel}: array exceeds 128 items.`);
      return;
    }
    for (let i = 0; i < value.length; i++) {
      scanObjectSafety(value[i], `${pathLabel}[${i}]`, depth + 1, errors);
      if (errors.length >= 12) return;
    }
    return;
  }
  if (typeof value === 'object') {
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 64) {
      errors.push(`${pathLabel}: object exceeds 64 keys.`);
      return;
    }
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) {
        errors.push(`${pathLabel}.${k}: forbidden key "${k}".`);
        if (errors.length >= 12) return;
        continue;
      }
      scanObjectSafety((value as Record<string, unknown>)[k], `${pathLabel}.${k}`, depth + 1, errors);
      if (errors.length >= 12) return;
    }
  }
}

function normalizeHexColor(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase();
  }
  return null;
}

function parseFiniteVec3(
  val: unknown,
  label: string,
  bounds: [number, number][],
  errors: string[]
): [number, number, number] | null {
  if (!Array.isArray(val) || val.length !== 3) {
    errors.push(`${label}: must be a [x, y, z] 3-number tuple.`);
    return null;
  }
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const n = val[i];
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      errors.push(`${label}[${i}]: must be a finite number.`);
      return null;
    }
    const [lo, hi] = bounds[i];
    if (n < lo || n > hi) {
      errors.push(`${label}[${i}]=${n} is out of bounds [${lo}, ${hi}].`);
      return null;
    }
    out[i] = n;
  }
  return out;
}

function parsePoint2List(
  val: unknown,
  label: string,
  minLen: number,
  xBounds: [number, number],
  yBounds: [number, number],
  errors: string[]
): [number, number][] | undefined {
  if (!Array.isArray(val) || val.length < minLen || val.length > MAX_GEOMETRY_POINTS) {
    errors.push(`${label}: must contain ${minLen}..${MAX_GEOMETRY_POINTS} [a, b] points.`);
    return undefined;
  }
  const out: [number, number][] = [];
  for (let i = 0; i < val.length; i++) {
    const pt = val[i];
    if (!Array.isArray(pt) || pt.length !== 2) {
      errors.push(`${label}[${i}]: must be a 2-number pair.`);
      return undefined;
    }
    const [a, b] = pt;
    if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) {
      errors.push(`${label}[${i}]: non-finite coordinate.`);
      return undefined;
    }
    if (a < xBounds[0] || a > xBounds[1] || b < yBounds[0] || b > yBounds[1]) {
      errors.push(`${label}[${i}]: point [${a}, ${b}] out of allowed bounds.`);
      return undefined;
    }
    out.push([a, b]);
  }
  return out;
}

function parsePoint3List(
  val: unknown,
  label: string,
  minLen: number,
  errors: string[]
): [number, number, number][] | undefined {
  if (!Array.isArray(val) || val.length < minLen || val.length > 24) {
    errors.push(`${label}: must contain ${minLen}..24 [x, y, z] points.`);
    return undefined;
  }
  const out: [number, number, number][] = [];
  for (let i = 0; i < val.length; i++) {
    const v = parseFiniteVec3(
      val[i],
      `${label}[${i}]`,
      [
        [-15, 15],
        [-5, 35],
        [-15, 15],
      ],
      errors
    );
    if (!v) return undefined;
    out.push(v);
  }
  return out;
}

export function validateGeneratedPropJson(
  rawInput: unknown,
  opts?: {
    maxPrimitives?: number;
    maxBytes?: number;
    idHint?: string;
    nameHint?: string;
    eraNotesHint?: string;
  }
): PropValidationResult {
  const maxPrimitives = Math.min(MAX_GENERATED_PROP_PRIMITIVES, Math.max(1, opts?.maxPrimitives ?? MAX_GENERATED_PROP_PRIMITIVES));
  const maxBytes = opts?.maxBytes ?? MAX_GENERATED_PROP_JSON_BYTES;
  const errors: string[] = [];

  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    const bytes = new TextEncoder().encode(rawInput).byteLength;
    if (bytes > maxBytes) {
      return {
        ok: false,
        errors: [`Declarative 3D JSON payload (${bytes} bytes) exceeds ${maxBytes} byte limit.`],
      };
    }
    if (FORBIDDEN_STRING_RE.test(rawInput) || /"(?:__proto__|constructor|prototype)"\s*:/i.test(rawInput)) {
      return {
        ok: false,
        errors: ['Declarative 3D JSON string contains forbidden prototype or executable pattern.'],
      };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      return {
        ok: false,
        errors: [`Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`],
      };
    }
  } else if (rawInput !== null && typeof rawInput === 'object') {
    try {
      const serialized = JSON.stringify(rawInput);
      const bytes = new TextEncoder().encode(serialized).byteLength;
      if (bytes > maxBytes) {
        return {
          ok: false,
          errors: [`Declarative 3D spec (${bytes} bytes) exceeds ${maxBytes} byte limit.`],
        };
      }
    } catch {
      return { ok: false, errors: ['Declarative 3D spec is not JSON-serializable.'] };
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errors: ['Declarative 3D prop payload must be a JSON object.'] };
  }

  scanObjectSafety(parsed, 'root', 0, errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const obj = parsed as RawDeclarativePropInput;
  const rawParts = Array.isArray(obj.parts)
    ? obj.parts
    : Array.isArray(obj.primitives)
      ? obj.primitives
      : null;

  if (!rawParts) {
    return { ok: false, errors: ['Declarative 3D prop must contain a "parts" (or "primitives") array.'] };
  }
  if (rawParts.length === 0) {
    return { ok: false, errors: ['Declarative 3D prop must contain at least 1 primitive.'] };
  }
  if (rawParts.length > maxPrimitives) {
    return {
      ok: false,
      errors: [`Primitive count (${rawParts.length}) exceeds maximum allowed (${maxPrimitives}).`],
    };
  }

  const rawName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : opts?.nameHint?.trim() || 'Generated Prop';
  if (rawName.length > 120) {
    errors.push('name exceeds 120 characters.');
  }

  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'prop';
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
      : opts?.idHint || `genprop_${slug}`;

  const category =
    typeof obj.category === 'string' && ALLOWED_CATEGORIES.has(obj.category)
      ? (obj.category as ProceduralModelSpec['category'])
      : 'prop';
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim().slice(0, 400)
      : `Declarative 3D ${rawName}`;
  const defaultInk = typeof obj.inkOutline === 'boolean' ? obj.inkOutline : true;
  const interaction =
    typeof obj.interaction === 'string' && ['none', 'seat', 'cart', 'door', 'pickup', 'focal'].includes(obj.interaction)
      ? (obj.interaction as ProceduralModelSpec['interaction'])
      : 'focal';

  const validatedParts: ProceduralPartSpec[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const rawP = rawParts[i];
    if (!rawP || typeof rawP !== 'object' || Array.isArray(rawP)) {
      errors.push(`parts[${i}]: must be an object.`);
      continue;
    }
    const p = rawP as RawDeclarativePrimitiveInput;
    const pLabel = `parts[${i}]`;

    const shape = typeof p.shape === 'string' ? p.shape.trim().toLowerCase() : '';
    if (!ALLOWED_SHAPE_SET.has(shape)) {
      errors.push(`${pLabel}.shape "${String(p.shape)}" is not allowed.`);
      continue;
    }

    const pos = parseFiniteVec3(
      p.position,
      `${pLabel}.position`,
      [
        [MIN_GENERATED_PROP_POS_XZ, MAX_GENERATED_PROP_POS_XZ],
        [MIN_GENERATED_PROP_POS_Y, MAX_GENERATED_PROP_POS_Y],
        [MIN_GENERATED_PROP_POS_XZ, MAX_GENERATED_PROP_POS_XZ],
      ],
      errors
    );
    if (!pos) continue;

    let rotation: [number, number, number] | undefined;
    if (p.rotation !== undefined) {
      const r = parseFiniteVec3(
        p.rotation,
        `${pLabel}.rotation`,
        [
          [-Math.PI * 2 - 0.05, Math.PI * 2 + 0.05],
          [-Math.PI * 2 - 0.05, Math.PI * 2 + 0.05],
          [-Math.PI * 2 - 0.05, Math.PI * 2 + 0.05],
        ],
        errors
      );
      if (!r) continue;
      rotation = r;
    }

    let scale: [number, number, number] | undefined;
    if (p.scale !== undefined) {
      const s = parseFiniteVec3(
        p.scale,
        `${pLabel}.scale`,
        [
          [MIN_GENERATED_PROP_SCALE, MAX_GENERATED_PROP_SCALE],
          [MIN_GENERATED_PROP_SCALE, MAX_GENERATED_PROP_SCALE],
          [MIN_GENERATED_PROP_SCALE, MAX_GENERATED_PROP_SCALE],
        ],
        errors
      );
      if (!s) continue;
      scale = s;
    }

    let dims: [number, number, number] | undefined;
    if (p.dims !== undefined) {
      if ((shape === 'cone' || shape === 'cylinder') && Array.isArray(p.dims) && p.dims.length === 2) {
        const [rRaw, hRaw] = p.dims;
        if (
          typeof rRaw !== 'number' ||
          !Number.isFinite(rRaw) ||
          typeof hRaw !== 'number' ||
          !Number.isFinite(hRaw)
        ) {
          errors.push(`${pLabel}.dims: 2-number dims for ${shape} must be finite numbers [radius, height].`);
          continue;
        }
        if (
          rRaw < MIN_GENERATED_PROP_DIM ||
          rRaw > MAX_GENERATED_PROP_DIM ||
          hRaw < MIN_GENERATED_PROP_DIM ||
          hRaw > MAX_GENERATED_PROP_DIM
        ) {
          errors.push(
            `${pLabel}.dims: 2-number dims [${rRaw}, ${hRaw}] out of bounds [${MIN_GENERATED_PROP_DIM}, ${MAX_GENERATED_PROP_DIM}].`
          );
          continue;
        }
        dims = [rRaw, hRaw, rRaw];
      } else if (shape === 'torus') {
        const d = parseFiniteVec3(
          p.dims,
          `${pLabel}.dims`,
          [
            [MIN_GENERATED_PROP_DIM, MAX_GENERATED_PROP_DIM],
            [MIN_GENERATED_PROP_DIM, MAX_GENERATED_PROP_DIM],
            [4, 64],
          ],
          errors
        );
        if (!d) continue;
        dims = d;
      } else {
        const d = parseFiniteVec3(
          p.dims,
          `${pLabel}.dims`,
          [
            [MIN_GENERATED_PROP_DIM, MAX_GENERATED_PROP_DIM],
            [MIN_GENERATED_PROP_DIM, MAX_GENERATED_PROP_DIM],
            [MIN_GENERATED_PROP_DIM, MAX_GENERATED_PROP_DIM],
          ],
          errors
        );
        if (!d) continue;
        dims = d;
      }
    } else if (shape !== 'lathe' && shape !== 'tube') {
      dims = [0.6, 0.6, 0.6];
    }

    const colorHex = normalizeHexColor(p.colorHex ?? p.color);
    if (!colorHex) {
      errors.push(`${pLabel}.colorHex: must be a valid #RRGGBB or #RGB hex color.`);
      continue;
    }

    const emissiveHex = p.emissiveHex !== undefined ? normalizeHexColor(p.emissiveHex) : undefined;
    if (p.emissiveHex !== undefined && !emissiveHex) {
      errors.push(`${pLabel}.emissiveHex: invalid hex color.`);
      continue;
    }

    const matClass =
      typeof p.materialClass === 'string' && ALLOWED_MATERIAL_SET.has(p.materialClass)
        ? (p.materialClass as ProceduralMaterialClass)
        : 'iron';

    const role: ProceduralPartRole =
      typeof p.role === 'string' && ALLOWED_ROLES.has(p.role as ProceduralPartRole)
        ? (p.role as ProceduralPartRole)
        : i === 0
          ? 'primary'
          : i < rawParts.length - 1
            ? 'secondary'
            : 'accent';

    let roughness: number | undefined;
    if (p.roughness !== undefined) {
      if (typeof p.roughness !== 'number' || !Number.isFinite(p.roughness) || p.roughness < 0 || p.roughness > 1) {
        errors.push(`${pLabel}.roughness must be between 0 and 1.`);
        continue;
      }
      roughness = p.roughness;
    }

    let metalness: number | undefined;
    if (p.metalness !== undefined) {
      if (typeof p.metalness !== 'number' || !Number.isFinite(p.metalness) || p.metalness < 0 || p.metalness > 1) {
        errors.push(`${pLabel}.metalness must be between 0 and 1.`);
        continue;
      }
      metalness = p.metalness;
    }

    let latheProfile: [number, number][] | undefined;
    if (shape === 'lathe') {
      latheProfile = parsePoint2List(p.latheProfile, `${pLabel}.latheProfile`, 2, [0, 12], [-5, 40], errors);
      if (!latheProfile) continue;
    }

    let extrudeShape: [number, number][] | undefined;
    if (shape === 'extrude') {
      extrudeShape = parsePoint2List(p.extrudeShape, `${pLabel}.extrudeShape`, 3, [-12, 12], [-12, 12], errors);
      if (!extrudeShape) continue;
    }

    let tubePoints: [number, number, number][] | undefined;
    if (shape === 'tube') {
      tubePoints = parsePoint3List(p.tubePoints, `${pLabel}.tubePoints`, 2, errors);
      if (!tubePoints) continue;
    }

    const partInkOutline = typeof p.inkOutline === 'boolean' ? p.inkOutline : defaultInk;
    validatedParts.push({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 48) : `part_${i + 1}`,
      role,
      shape: shape as ProceduralPartShape,
      position: pos,
      ...(rotation ? { rotation } : {}),
      ...(scale ? { scale } : {}),
      ...(dims ? { dims } : {}),
      colorHex,
      materialClass: matClass,
      ...(roughness !== undefined ? { roughness } : {}),
      ...(metalness !== undefined ? { metalness } : {}),
      ...(emissiveHex ? { emissiveHex } : {}),
      ...(typeof p.emissiveIntensity === 'number' && Number.isFinite(p.emissiveIntensity)
        ? { emissiveIntensity: Math.max(0, Math.min(4, p.emissiveIntensity)) }
        : {}),
      ...(typeof p.bevel === 'number' && Number.isFinite(p.bevel) ? { bevel: Math.max(0.002, Math.min(0.3, p.bevel)) } : {}),
      inkOutline: partInkOutline,
      ...(latheProfile ? { latheProfile } : {}),
      ...(extrudeShape ? { extrudeShape } : {}),
      ...(tubePoints ? { tubePoints } : {}),
    });
  }

  if (errors.length > 0 || validatedParts.length === 0) {
    return {
      ok: false,
      errors: errors.length > 0 ? errors : ['No valid primitives survived validation.'],
    };
  }

  const normalized = normalizeGeneratedPropDimensions(
    {
      id,
      name: rawName,
      category,
      description,
      eraNotes: typeof obj.eraNotes === 'string' ? obj.eraNotes.slice(0, 200) : opts?.eraNotesHint,
      boundsHalfW: 1,
      boundsHalfD: 1,
      boundsHeight: 1,
      interaction,
      inkOutline: defaultInk,
      parts: validatedParts,
    },
    { maxParts: maxPrimitives, minParts: 1 }
  );

  return { ok: true, spec: normalized, errors: [] };
}

/**
 * Pure declarative 3D JSON description of the Eiffel Tower using primitives
 * (box, cylinder, cone, sphere, lathe profile, extrude arch outline) + optional ink outline.
 * Proves the tower can regenerate cleanly from declarative JSON alone (<= 60 primitives).
 */
export function buildDeclarativeEiffelTowerJson(): RawDeclarativePropInput {
  const archExtrude: [number, number][] = [
    [-1.4, 0],
    [-1.4, 1.3],
    [1.4, 1.3],
    [1.4, 0],
    [1.05, 0],
    [0.85, 0.78],
    [0.45, 1.02],
    [-0.45, 1.02],
    [-0.85, 0.78],
    [-1.05, 0],
  ];

  const legOffsets: Array<{ id: string; px: number; pz: number; rx: number; rz: number }> = [
    { id: 'pier_fl', px: -1.9, pz: 1.9, rx: -0.34, rz: -0.34 },
    { id: 'pier_fr', px: 1.9, pz: 1.9, rx: -0.34, rz: 0.34 },
    { id: 'pier_bl', px: -1.9, pz: -1.9, rx: 0.34, rz: -0.34 },
    { id: 'pier_br', px: 1.9, pz: -1.9, rx: 0.34, rz: 0.34 },
  ];

  const midOffsets: Array<{ id: string; px: number; pz: number; rx: number; rz: number }> = [
    { id: 'mid_fl', px: -0.95, pz: 0.95, rx: -0.22, rz: -0.22 },
    { id: 'mid_fr', px: 0.95, pz: 0.95, rx: -0.22, rz: 0.22 },
    { id: 'mid_bl', px: -0.95, pz: -0.95, rx: 0.22, rz: -0.22 },
    { id: 'mid_br', px: 0.95, pz: -0.95, rx: 0.22, rz: 0.22 },
  ];

  const parts: RawDeclarativePrimitiveInput[] = [
    // 4 stone masonry plinth bases
    { id: 'plinth_fl', role: 'secondary', shape: 'box', position: [-2.35, 0.28, 2.35], dims: [1.15, 0.56, 1.15], colorHex: '#9a8f80', materialClass: 'stone', roughness: 0.88, inkOutline: true },
    { id: 'plinth_fr', role: 'secondary', shape: 'box', position: [2.35, 0.28, 2.35], dims: [1.15, 0.56, 1.15], colorHex: '#9a8f80', materialClass: 'stone', roughness: 0.88, inkOutline: true },
    { id: 'plinth_bl', role: 'secondary', shape: 'box', position: [-2.35, 0.28, -2.35], dims: [1.15, 0.56, 1.15], colorHex: '#9a8f80', materialClass: 'stone', roughness: 0.88, inkOutline: true },
    { id: 'plinth_br', role: 'secondary', shape: 'box', position: [2.35, 0.28, -2.35], dims: [1.15, 0.56, 1.15], colorHex: '#9a8f80', materialClass: 'stone', roughness: 0.88, inkOutline: true },

    // 4 lower tapered wrought-iron piers
    ...legOffsets.map((l) => ({
      id: l.id,
      role: 'primary',
      shape: 'box',
      position: [l.px, 2.6, l.pz],
      rotation: [l.rx, 0, l.rz],
      dims: [0.68, 4.7, 0.68],
      colorHex: '#6b5643',
      materialClass: 'iron',
      roughness: 0.48,
      inkOutline: true,
    })),

    // 4 extruded ornamental arch skirts between first-tier piers
    { id: 'arch_front', role: 'secondary', shape: 'extrude', position: [0, 3.35, 1.68], dims: [0.2, 0.2, 0.14], colorHex: '#7c6550', materialClass: 'iron', roughness: 0.46, extrudeShape: archExtrude, inkOutline: true },
    { id: 'arch_back', role: 'secondary', shape: 'extrude', position: [0, 3.35, -1.68], dims: [0.2, 0.2, 0.14], colorHex: '#7c6550', materialClass: 'iron', roughness: 0.46, extrudeShape: archExtrude, inkOutline: true },
    { id: 'arch_left', role: 'secondary', shape: 'extrude', position: [-1.68, 3.35, 0], rotation: [0, Math.PI / 2, 0], dims: [0.2, 0.2, 0.14], colorHex: '#7c6550', materialClass: 'iron', roughness: 0.46, extrudeShape: archExtrude, inkOutline: true },
    { id: 'arch_right', role: 'secondary', shape: 'extrude', position: [1.68, 3.35, 0], rotation: [0, Math.PI / 2, 0], dims: [0.2, 0.2, 0.14], colorHex: '#7c6550', materialClass: 'iron', roughness: 0.46, extrudeShape: archExtrude, inkOutline: true },

    // 1st observation deck + parapet frieze
    { id: 'deck_1', role: 'primary', shape: 'rounded_box', position: [0, 4.95, 0], dims: [3.35, 0.48, 3.35], bevel: 0.05, colorHex: '#5a4636', materialClass: 'iron', roughness: 0.44, inkOutline: true },
    { id: 'deck_1_railing', role: 'accent', shape: 'box', position: [0, 5.32, 0], dims: [3.48, 0.22, 3.48], colorHex: '#8a725b', materialClass: 'copper', roughness: 0.34, inkOutline: true },

    // 4 mid-tier inclined piers
    ...midOffsets.map((m) => ({
      id: m.id,
      role: 'primary',
      shape: 'box',
      position: [m.px, 7.25, m.pz],
      rotation: [m.rx, 0, m.rz],
      dims: [0.48, 4.4, 0.48],
      colorHex: '#6b5643',
      materialClass: 'iron',
      roughness: 0.48,
      inkOutline: true,
    })),

    // 2nd observation deck
    { id: 'deck_2', role: 'primary', shape: 'rounded_box', position: [0, 9.45, 0], dims: [2.05, 0.44, 2.05], bevel: 0.04, colorHex: '#5a4636', materialClass: 'iron', roughness: 0.44, inkOutline: true },

    // Upper slender tapered spire formed with lathe profile
    {
      id: 'upper_spire_lathe',
      role: 'primary',
      shape: 'lathe',
      position: [0, 9.65, 0],
      latheProfile: [
        [0.72, 0],
        [0.52, 2.4],
        [0.36, 5.2],
        [0.24, 7.6],
        [0.2, 8.6],
      ],
      colorHex: '#6e5844',
      materialClass: 'iron',
      roughness: 0.46,
      inkOutline: true,
    },

    // Summit balcony + cupola + antenna spire + top beacon sphere
    { id: 'summit_deck', role: 'secondary', shape: 'cylinder', position: [0, 18.25, 0], dims: [0.48, 0.38, 0.48], colorHex: '#4f3d2e', materialClass: 'iron', roughness: 0.42, inkOutline: true },
    { id: 'summit_cupola', role: 'secondary', shape: 'cone', position: [0, 18.88, 0], dims: [0.38, 0.9, 0.38], colorHex: '#7d6650', materialClass: 'iron', roughness: 0.4, inkOutline: true },
    { id: 'antenna_needle', role: 'accent', shape: 'cylinder', position: [0, 20.4, 0], dims: [0.05, 2.35, 0.09], colorHex: '#d4af37', materialClass: 'copper', roughness: 0.25, inkOutline: true },
    { id: 'summit_beacon', role: 'accent', shape: 'sphere', position: [0, 21.62, 0], dims: [0.14, 0.14, 0.14], colorHex: '#fde047', materialClass: 'copper', roughness: 0.2, emissiveHex: '#facc15', emissiveIntensity: 1.5, inkOutline: true },
  ];

  return {
    id: 'genprop_eiffel_tower',
    name: 'Eiffel Tower',
    category: 'structure',
    description: '1889 wrought-iron lattice Eiffel Tower landmark with four arched base piers, two viewing decks, tapered upper shaft, summit balcony, and radio spire.',
    eraNotes: '1889-1930s Paris wrought-iron landmark',
    inkOutline: true,
    interaction: 'focal',
    parts,
  };
}
