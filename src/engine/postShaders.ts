import * as THREE from 'three';
import type { LightPresetId } from '../shared/types';

export interface GradePreset {
  ky: [number, number, number, number, number, number, number];
  km: [number, number, number, number, number, number, number];
  sat: [number, number, number]; // [shadows, midtones, highlights]
  tintS: [number, number, number];
  tintM: [number, number, number];
  tintH: [number, number, number];
  vig: [number, number]; // [amount, power]
  amount: number;
}

export interface SkyPalette4 {
  stops: [number, number, number]; // degree elevations [d0, d1, d2]
  colors: [string, string, string, string]; // horizon -> zenith
}

export interface TwoToneSpec {
  lit: [number, number, number];
  shade: [number, number, number];
  lift: [number, number, number];
  lambert: number;
  sideK: number;
  term: number;
  charTint: [number, number, number];
  charShade: number;
  charGrad: number;
  bodyGrad: number;
  sideTint: [number, number, number];
  blob: [number, number, number];
  actorShadow: boolean;
  water: {
    near: string;
    mid: string;
    far: string;
    crest: string;
    trough: string;
    glint: string;
    scaleNear: number;
    scaleFar: number;
  };
}

export const GRADE_PRESETS: Record<LightPresetId, GradePreset> = {
  day: {
    ky: [0.02, 0.11, 0.27, 0.54, 0.78, 0.91, 0.985],
    km: [0.85, 1.0, 1.08, 1.02, 0.88, 0.65, 0.35],
    sat: [0.96, 1.12, 0.98],
    tintS: [0.98, 0.99, 1.04],
    tintM: [1.01, 1.0, 0.98],
    tintH: [1.02, 1.0, 0.96],
    vig: [0.16, 1.6],
    amount: 0.9,
  },
  morning: {
    ky: [0.03, 0.12, 0.28, 0.55, 0.78, 0.91, 0.98],
    km: [0.9, 1.02, 1.06, 1.0, 0.86, 0.62, 0.35],
    sat: [0.92, 1.1, 0.95],
    tintS: [0.96, 0.98, 1.06],
    tintM: [1.02, 1.0, 0.98],
    tintH: [1.04, 1.0, 0.93],
    vig: [0.2, 1.7],
    amount: 0.92,
  },
  golden: {
    ky: [0.025, 0.105, 0.26, 0.53, 0.78, 0.91, 0.985],
    km: [0.85, 0.96, 1.06, 1.06, 0.92, 0.66, 0.36],
    sat: [0.95, 1.14, 0.94],
    tintS: [0.96, 0.94, 1.08],
    tintM: [1.03, 0.99, 0.94],
    tintH: [1.06, 0.99, 0.89],
    vig: [0.22, 1.8],
    amount: 0.94,
  },
  night: {
    ky: [0.015, 0.085, 0.22, 0.48, 0.74, 0.88, 0.96],
    km: [0.78, 0.92, 1.04, 1.02, 0.9, 0.68, 0.4],
    sat: [0.78, 0.84, 0.88],
    tintS: [0.94, 0.97, 1.09],
    tintM: [0.95, 0.98, 1.05],
    tintH: [0.98, 1.0, 1.05],
    vig: [0.3, 1.85],
    amount: 0.9,
  },
  memory: {
    ky: [0.04, 0.14, 0.3, 0.52, 0.74, 0.87, 0.95],
    km: [0.88, 0.96, 0.94, 0.88, 0.8, 0.62, 0.38],
    sat: [0.7, 0.74, 0.82],
    tintS: [0.99, 0.96, 1.05],
    tintM: [1.02, 0.98, 0.99],
    tintH: [1.04, 0.99, 0.95],
    vig: [0.3, 1.65],
    amount: 0.92,
  },
};

export const SKY_PALETTES: Record<LightPresetId, SkyPalette4> = {
  day: {
    stops: [4, 18, 52],
    colors: ['#cfe2f4', '#a1c6ea', '#6ca4de', '#3b79cc'],
  },
  morning: {
    stops: [4, 16, 46],
    colors: ['#f4dec0', '#d9cde2', '#90b6de', '#4982cf'],
  },
  golden: {
    stops: [3, 14, 44],
    colors: ['#ffcf8c', '#eeab90', '#a98dc4', '#5b6eb8'],
  },
  night: {
    stops: [5, 20, 50],
    colors: ['#32476d', '#23365e', '#17274d', '#0b1533'],
  },
  memory: {
    stops: [4, 16, 46],
    colors: ['#d6a088', '#a084a4', '#5c6294', '#26366b'],
  },
};

export const TWO_TONE_PRESETS: Record<LightPresetId, TwoToneSpec> = {
  day: {
    lit: [1.15, 1.11, 1.01],
    shade: [0.46, 0.52, 0.72],
    lift: [0.02, 0.025, 0.045],
    lambert: 0.74,
    sideK: 0.82,
    term: 0.38,
    charTint: [1.04, 1.02, 0.99],
    charShade: 0.72,
    charGrad: 0.18,
    bodyGrad: 0.22,
    sideTint: [0.78, 0.84, 1.04],
    blob: [0.45, 0.48, 0.62],
    actorShadow: true,
    water: {
      near: '#3e84ba',
      mid: '#569ccf',
      far: '#8dc2e6',
      crest: '#d6eefc',
      trough: '#225486',
      glint: '#fff9e4',
      scaleNear: 0.048,
      scaleFar: 0.014,
    },
  },
  morning: {
    lit: [1.2, 1.05, 0.88],
    shade: [0.46, 0.49, 0.69],
    lift: [0.024, 0.022, 0.045],
    lambert: 0.74,
    sideK: 0.81,
    term: 0.4,
    charTint: [1.05, 0.99, 0.93],
    charShade: 0.72,
    charGrad: 0.18,
    bodyGrad: 0.22,
    sideTint: [0.78, 0.83, 1.04],
    blob: [0.44, 0.46, 0.6],
    actorShadow: true,
    water: {
      near: '#4784b0',
      mid: '#689dc6',
      far: '#c7c5db',
      crest: '#fbe7cc',
      trough: '#29527c',
      glint: '#ffebc2',
      scaleNear: 0.046,
      scaleFar: 0.014,
    },
  },
  golden: {
    lit: [1.32, 0.97, 0.72],
    shade: [0.44, 0.42, 0.66],
    lift: [0.028, 0.02, 0.05],
    lambert: 0.76,
    sideK: 0.79,
    term: 0.42,
    charTint: [1.07, 0.95, 0.84],
    charShade: 0.7,
    charGrad: 0.2,
    bodyGrad: 0.24,
    sideTint: [0.78, 0.76, 1.05],
    blob: [0.42, 0.38, 0.56],
    actorShadow: true,
    water: {
      near: '#4e6f9e',
      mid: '#7f83ac',
      far: '#dfb498',
      crest: '#ffd5a2',
      trough: '#2d3f6c',
      glint: '#ffe5a3',
      scaleNear: 0.045,
      scaleFar: 0.013,
    },
  },
  night: {
    lit: [0.64, 0.74, 0.98],
    shade: [0.21, 0.27, 0.45],
    lift: [0.02, 0.028, 0.055],
    lambert: 0.7,
    sideK: 0.8,
    term: 0.42,
    charTint: [0.75, 0.81, 1.02],
    charShade: 0.68,
    charGrad: 0.16,
    bodyGrad: 0.19,
    sideTint: [0.74, 0.8, 1.06],
    blob: [0.21, 0.24, 0.38],
    actorShadow: false,
    water: {
      near: '#183054',
      mid: '#213d66',
      far: '#2d4b76',
      crest: '#6a8fbf',
      trough: '#0d1c36',
      glint: '#bcd4f5',
      scaleNear: 0.045,
      scaleFar: 0.013,
    },
  },
  memory: {
    lit: [0.98, 0.8, 0.78],
    shade: [0.38, 0.38, 0.58],
    lift: [0.028, 0.026, 0.055],
    lambert: 0.68,
    sideK: 0.82,
    term: 0.4,
    charTint: [0.92, 0.86, 0.93],
    charShade: 0.72,
    charGrad: 0.15,
    bodyGrad: 0.18,
    sideTint: [0.8, 0.8, 1.04],
    blob: [0.38, 0.36, 0.52],
    actorShadow: true,
    water: {
      near: '#405b86',
      mid: '#646d94',
      far: '#b5938e',
      crest: '#e8c4b4',
      trough: '#223152',
      glint: '#f2d9c6',
      scaleNear: 0.045,
      scaleFar: 0.013,
    },
  },
};

const HERMITE_KX = [0.0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0] as const;

export function evalHermiteCurve(
  x: number,
  ky: readonly number[],
  km: readonly number[]
): number {
  const xc = Math.max(0, Math.min(1, x));
  let idx = 0;
  for (let i = 0; i < 6; i++) {
    if (xc >= HERMITE_KX[i]) idx = i;
  }
  const x0 = HERMITE_KX[idx];
  const x1 = HERMITE_KX[idx + 1];
  const h = Math.max(1e-5, x1 - x0);
  const t = Math.max(0, Math.min(1, (xc - x0) / h));
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return Math.max(
    0,
    Math.min(
      1,
      h00 * ky[idx] + h10 * h * km[idx] + h01 * ky[idx + 1] + h11 * h * km[idx + 1]
    )
  );
}

const smoothstepJs = (edge0: number, edge1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export function gradeColorSRGB(
  rgb: [number, number, number],
  grade: GradePreset
): [number, number, number] {
  const r0 = Math.max(0, Math.min(1, rgb[0]));
  const g0 = Math.max(0, Math.min(1, rgb[1]));
  const b0 = Math.max(0, Math.min(1, rgb[2]));
  const l = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
  const targetL = evalHermiteCurve(l, grade.ky, grade.km);
  const scale = targetL / Math.max(l, 1e-4);
  const cr = l > 1e-4 ? Math.max(0, Math.min(1.5, r0 * scale)) : targetL;
  const cg = l > 1e-4 ? Math.max(0, Math.min(1.5, g0 * scale)) : targetL;
  const cb = l > 1e-4 ? Math.max(0, Math.min(1.5, b0 * scale)) : targetL;

  const wH = smoothstepJs(0.45, 0.85, l);
  const wS = 1.0 - smoothstepJs(0.15, 0.55, l);
  const wM = Math.max(0, 1.0 - wS - wH);

  const satBand = wS * grade.sat[0] + wM * grade.sat[1] + wH * grade.sat[2];
  const l2 = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
  const sr = l2 + (cr - l2) * satBand;
  const sg = l2 + (cg - l2) * satBand;
  const sb = l2 + (cb - l2) * satBand;

  const tintR = wS * grade.tintS[0] + wM * grade.tintM[0] + wH * grade.tintH[0];
  const tintG = wS * grade.tintS[1] + wM * grade.tintM[1] + wH * grade.tintH[1];
  const tintB = wS * grade.tintS[2] + wM * grade.tintM[2] + wH * grade.tintH[2];

  const outR = Math.max(0, Math.min(1, sr * tintR));
  const outG = Math.max(0, Math.min(1, sg * tintG));
  const outB = Math.max(0, Math.min(1, sb * tintB));

  const a = grade.amount;
  return [
    r0 * (1 - a) + outR * a,
    g0 * (1 - a) + outG * a,
    b0 * (1 - a) + outB * a,
  ];
}

export function resolvePresetLook(light: {
  id?: LightPresetId;
  el: number;
  sun: [number, number, number];
  sat: number;
}): {
  presetId: LightPresetId;
  twoTone: TwoToneSpec;
  grade: GradePreset;
  sky: SkyPalette4;
} {
  let id: LightPresetId = light.id || 'day';
  if (!light.id) {
    const sunLum = 0.2126 * light.sun[0] + 0.7152 * light.sun[1] + 0.0722 * light.sun[2];
    if (sunLum < 0.65) {
      id = 'night';
    } else if (light.sat < 0.85) {
      id = 'memory';
    } else if (light.el <= 14) {
      id = 'golden';
    } else if (light.el <= 28) {
      id = 'morning';
    } else {
      id = 'day';
    }
  }
  return {
    presetId: id,
    twoTone: TWO_TONE_PRESETS[id],
    grade: GRADE_PRESETS[id],
    sky: SKY_PALETTES[id],
  };
}

export type MaterialClass =
  | 'wood'
  | 'stone'
  | 'soil'
  | 'foliage'
  | 'fabric'
  | 'iron'
  | 'copper'
  | 'plaster';

// [roughness, metalness, specTintMix, subsurfaceWrap]
export const MATERIAL_CLASS_PROPS: Record<MaterialClass, [number, number, number, number]> = {
  wood: [0.58, 0.0, 0.16, 0.06],
  stone: [0.84, 0.0, 0.05, 0.0],
  soil: [0.92, 0.0, 0.02, 0.0],
  foliage: [0.7, 0.0, 0.12, 0.62],
  fabric: [0.86, 0.0, 0.1, 0.24],
  iron: [0.3, 0.84, 0.56, 0.0],
  copper: [0.22, 0.92, 0.9, 0.0],
  plaster: [0.86, 0.0, 0.04, 0.08],
};

export interface TwoToneUniforms {
  uLitCol: { value: THREE.Color };
  uShadeCol: { value: THREE.Color };
  uShadeLift: { value: THREE.Color };
  uLambert: { value: number };
  uSideK: { value: number };
  uTerm: { value: number };
  uRelief: { value: number };
  uSpecBoost: { value: number };
  uKeyIntensity: { value: number };
  uAmbientK: { value: number };
  uRimDir: { value: THREE.Vector3 };
  uRimCol: { value: THREE.Color };
  uRimIntensity: { value: number };
  uEnvIntensity: { value: number };
  uSkyTopCol: { value: THREE.Color };
  uSkyHorCol: { value: THREE.Color };
  uGndBounceCol: { value: THREE.Color };
  uPointPos: { value: [THREE.Vector4, THREE.Vector4, THREE.Vector4] };
  uPointCol: { value: [THREE.Vector3, THREE.Vector3, THREE.Vector3] };
}

export interface CardShadeUniforms {
  uCharTint: { value: THREE.Color };
  uCharShade: { value: number };
  uCharGrad: { value: number };
  uBodyGrad: { value: number };
  uSideTint: { value: THREE.Color };
  uKeyK: { value: number };
  uAmbientK: { value: number };
  uRimCol: { value: THREE.Color };
  uRimK: { value: number };
  uPointPos: { value: [THREE.Vector4, THREE.Vector4, THREE.Vector4] };
  uPointCol: { value: [THREE.Vector3, THREE.Vector3, THREE.Vector3] };
}

export interface WaterUniforms {
  uTime: { value: number };
  uNearTex: { value: THREE.Texture };
  uFarTex: { value: THREE.Texture };
  uWaterNear: { value: THREE.Color };
  uWaterMid: { value: THREE.Color };
  uWaterFar: { value: THREE.Color };
  uWaterCrest: { value: THREE.Color };
  uWaterTrough: { value: THREE.Color };
  uWaterGlint: { value: THREE.Color };
  uScaleNear: { value: number };
  uScaleFar: { value: number };
}

function getPatchedLightsBeginChunk(): string {
  const raw = String(THREE.ShaderChunk.lights_fragment_begin || '');
  const patched = raw.replace(
    /directLight\.color\s*\*=\s*\(\s*directLight\.visible\s*&&\s*receiveShadow\s*\)\s*\?\s*getShadow\(([^;]+)\)\s*:\s*1\.0\s*;/,
    'sunVis = ( directLight.visible && receiveShadow ) ? getShadow($1) : 1.0;\n\t\tdirectLight.color *= sunVis;'
  );
  return 'float sunVis = 1.0;\n' + patched;
}

const SHARED_CINEMATIC_UNIFORMS_DECL = `
uniform vec3 uLitCol; uniform vec3 uShadeCol; uniform vec3 uShadeLift;
uniform float uLambert; uniform float uSideK; uniform float uTerm; uniform float uRelief; uniform float uSpecBoost;
uniform float uKeyIntensity; uniform float uAmbientK;
uniform vec3 uRimDir; uniform vec3 uRimCol; uniform float uRimIntensity;
uniform float uEnvIntensity; uniform vec3 uSkyTopCol; uniform vec3 uSkyHorCol; uniform vec3 uGndBounceCol;
uniform vec4 uPointPos[3]; uniform vec3 uPointCol[3];
uniform vec4 uMatProps;
varying vec3 vWP; varying vec3 vWN;
`;

const TWO_TONE_CORE_BODY = `
  vec3 sunV = directionalLights[ 0 ].direction;
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  vec3 viewV = normalize( geometryViewDir );
  float ndl = dot( geometryNormal, sunV );
  float ndlPos = max( ndl, 0.0 );
  float sunTerm = sunVis * smoothstep( -0.04, uTerm, ndl );
  float skyDot = 0.5 + 0.5 * dot( geometryNormal, upV );
  float skyK = mix( uSideK, 1.0, skyDot );

  vec3 lit = uLitCol * uKeyIntensity * mix( 1.0, 0.36 + 0.76 * pow( ndlPos, 0.85 ), uLambert );
  vec3 hemiGI = reflectedLight.indirectDiffuse * ( 0.22 + 0.18 * uAmbientK );
  vec3 gndBounce = uGndBounceCol * diffuseColor.rgb * ( ( 1.0 - skyDot ) * 0.22 * uAmbientK );

  vec3 baseAlbedo = diffuseColor.rgb * ( 1.0 - uMatProps.y * 0.45 );
  vec3 shadowCol = baseAlbedo * uShadeCol * skyK + hemiGI * 0.68 + gndBounce + uShadeLift * ( 1.0 - sunTerm );
  vec3 litCol = baseAlbedo * lit * skyK + hemiGI * 0.24 + gndBounce * 0.25;

  vec3 fillContrib = vec3( 0.0 );
  #if NUM_DIR_LIGHTS > 1
  {
    float fillNdl = max( dot( geometryNormal, directionalLights[ 1 ].direction ), 0.0 );
    fillContrib = diffuseColor.rgb * directionalLights[ 1 ].color * ( fillNdl * 0.24 );
  }
  #endif

  // Subsurface scattering / backlit translucent wrap (foliage, cloth sails & tents)
  vec3 sssContrib = vec3( 0.0 );
  if ( uMatProps.w > 0.01 ) {
    float backWrap = pow( clamp( dot( viewV, -sunV ) * 0.5 + 0.5, 0.0, 1.0 ), 2.2 ) * ( 0.35 + 0.65 * clamp( -ndl * 0.5 + 0.5, 0.0, 1.0 ) );
    sssContrib = diffuseColor.rgb * uLitCol * ( backWrap * uMatProps.w * 0.36 * uKeyIntensity * ( 0.4 + 0.6 * sunVis ) );
  }

  // Camera-aware directional Rim Light for clean subject separation
  vec3 rimV = normalize( ( viewMatrix * vec4( uRimDir, 0.0 ) ).xyz );
  float ndv = clamp( dot( geometryNormal, viewV ), 0.0, 1.0 );
  float fresnel = pow( 1.0 - ndv, mix( 2.5, 3.8, uMatProps.x ) );
  float rimAlign = smoothstep( -0.15, 0.72, dot( geometryNormal, rimV ) );
  vec3 rimGlow = uRimCol * mix( vec3( 1.0 ), diffuseColor.rgb, 0.26 ) * ( fresnel * ( 0.25 + 0.75 * rimAlign ) * uRimIntensity * 0.32 );

  // Surface-specific Specular Response (metalness & roughness driven)
  vec3 halfV = normalize( sunV + viewV );
  float rough = clamp( uMatProps.x, 0.14, 0.98 );
  float shininess = mix( 105.0, 10.0, rough );
  float specPower = pow( max( dot( geometryNormal, halfV ), 0.0 ), shininess );
  vec3 specTint = mix( uLitCol, diffuseColor.rgb * uLitCol * 1.38, uMatProps.z );
  float specWeight = mix( 0.05, 0.62, 1.0 - rough ) * ( 1.0 + uMatProps.y * 1.3 );
  vec3 specCol = specTint * ( specPower * sunTerm * specWeight * uSpecBoost * uKeyIntensity );

  // Procedural Sky-to-Ground Environment Reflection (IBL approximation)
  vec3 wView = normalize( cameraPosition - vWP );
  vec3 wN = normalize( vWN );
  vec3 wRefl = reflect( -wView, wN );
  float reflUp = clamp( wRefl.y, -1.0, 1.0 );
  vec3 envSample = reflUp >= 0.0
    ? mix( uSkyHorCol, uSkyTopCol, smoothstep( 0.0, 0.68, reflUp ) )
    : mix( uSkyHorCol * 0.62, uGndBounceCol, smoothstep( 0.0, -0.55, reflUp ) );
  float envMask = mix( 0.015, 0.85, uMatProps.y ) + fresnel * mix( 0.05, 0.52, 1.0 - rough );
  vec3 envTint = mix( vec3( 1.0 ), diffuseColor.rgb * 1.25, uMatProps.y * 0.78 );
  vec3 envRefl = envSample * envTint * ( envMask * ( 1.0 - rough * 0.72 ) * uEnvIntensity * 0.34 );

  // Practical Local Point Lights (lanterns, workshop lights, explosions; max 3 active)
  vec3 pointContrib = vec3( 0.0 );
  for ( int pi = 0; pi < 3; pi++ ) {
    float pRad = uPointPos[ pi ].w;
    if ( pRad > 0.05 ) {
      vec3 toL = uPointPos[ pi ].xyz - vWP;
      float dist = length( toL );
      if ( dist < pRad ) {
        vec3 lDir = toL / max( dist, 0.001 );
        float att = pow( 1.0 - dist / pRad, 1.85 );
        float pNdl = max( dot( wN, lDir ), 0.1 );
        vec3 pH = normalize( lDir + wView );
        float pSpec = pow( max( dot( wN, pH ), 0.0 ), shininess ) * specWeight * 0.55;
        pointContrib += ( diffuseColor.rgb * pNdl + specTint * pSpec ) * uPointCol[ pi ] * att;
      }
    }
  }
`;

const TWO_TONE_LAMBERT_OVERRIDE = `
#if NUM_DIR_LIGHTS > 0
{
  ${TWO_TONE_CORE_BODY}
  reflectedLight.directDiffuse = mix( shadowCol, litCol, sunTerm ) + fillContrib + sssContrib + rimGlow + specCol + envRefl + pointContrib;
  reflectedLight.indirectDiffuse = vec3( 0.0 );
}
#endif
`;

const TWO_TONE_PHONG_OVERRIDE = `
#if NUM_DIR_LIGHTS > 0
{
  ${TWO_TONE_CORE_BODY}
  reflectedLight.directDiffuse = mix( shadowCol, litCol, sunTerm ) + fillContrib + sssContrib + rimGlow + specCol + envRefl + pointContrib;
  reflectedLight.indirectDiffuse = vec3( 0.0 );
  reflectedLight.directSpecular *= ( 0.15 + 0.45 * sunTerm ) * uSpecBoost;
}
#endif
`;

const WATER_LIGHTING_OVERRIDE = `
#if NUM_DIR_LIGHTS > 0
{
  vec3 sunV = directionalLights[ 0 ].direction;
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  vec3 viewV = normalize( geometryViewDir );
  float ndl = max( dot( geometryNormal, sunV ), 0.0 );
  float sunTerm = sunVis * smoothstep( -0.02, 0.32, ndl );
  float skyDot = 0.5 + 0.5 * dot( geometryNormal, upV );
  vec3 lit = uLitCol * uKeyIntensity * mix( 0.65, 0.52 + 0.62 * ndl, uLambert );
  vec3 bounce = reflectedLight.indirectDiffuse * 0.32;
  vec3 baseCol = diffuseColor.rgb * mix( uShadeCol * 1.08, lit, sunTerm ) * mix( 0.85, 1.0, skyDot ) + bounce;
  float fresnel = pow( 1.0 - clamp( dot( geometryNormal, viewV ), 0.0, 1.0 ), 3.2 );
  vec3 skyRefl = mix( mix( uWaterMid, uWaterFar * 1.12, 0.65 ) * uLitCol, uSkyHorCol * 1.05, 0.38 * uEnvIntensity );
  vec3 halfV = normalize( sunV + viewV );
  float sunSpec = pow( max( dot( geometryNormal, halfV ), 0.0 ), 92.0 ) * sunVis * 0.8 * uKeyIntensity;
  vec3 wPointRefl = vec3( 0.0 );
  vec3 wNWater = normalize( vec3( waterWorldPerturb.x * 0.7, 1.0, waterWorldPerturb.z * 0.7 ) );
  for ( int pi = 0; pi < 3; pi++ ) {
    float pRad = uPointPos[ pi ].w;
    if ( pRad > 0.05 ) {
      vec3 toL = uPointPos[ pi ].xyz - vWaterWP;
      float dist = length( toL );
      if ( dist < pRad * 1.25 ) {
        float att = pow( 1.0 - dist / ( pRad * 1.25 ), 2.0 );
        vec3 pDir = toL / max( dist, 0.001 );
        vec3 wToCam = normalize( cameraPosition - vWaterWP );
        float pSpec = pow( max( dot( wNWater, normalize( pDir + wToCam ) ), 0.0 ), 36.0 );
        wPointRefl += uPointCol[ pi ] * ( att * ( 0.14 + 0.85 * pSpec ) );
      }
    }
  }
  reflectedLight.directDiffuse = mix( baseCol, skyRefl, fresnel * 0.6 ) + uWaterGlint * ( sunSpec + waterGlintAmt * 0.4 * sunVis ) * uSpecBoost + wPointRefl;
  reflectedLight.indirectDiffuse = vec3( 0.0 );
}
#endif
`;

export interface WorldProjectionSpec {
  mode: 'tri' | 'planar';
  tex: THREE.Texture;
  scale: number;
  avg: THREE.Color;
}

export function patchTwoToneMaterial<T extends THREE.MeshLambertMaterial | THREE.MeshPhongMaterial>(
  mat: T,
  toneUniforms: TwoToneUniforms,
  worldProj?: WorldProjectionSpec,
  isPhong = false,
  materialClass: MaterialClass = isPhong ? 'iron' : 'plaster'
): T {
  const matPropsVec = new THREE.Vector4(...MATERIAL_CLASS_PROPS[materialClass]);
  const cacheKey = worldProj
    ? `${worldProj.mode}_twoTone_cinematic_${isPhong ? 'phong' : 'lambert'}`
    : `twoTone_cinematic_${isPhong ? 'phong' : 'lambert'}`;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uLitCol = toneUniforms.uLitCol;
    sh.uniforms.uShadeCol = toneUniforms.uShadeCol;
    sh.uniforms.uShadeLift = toneUniforms.uShadeLift;
    sh.uniforms.uLambert = toneUniforms.uLambert;
    sh.uniforms.uSideK = toneUniforms.uSideK;
    sh.uniforms.uTerm = toneUniforms.uTerm;
    sh.uniforms.uRelief = toneUniforms.uRelief;
    sh.uniforms.uSpecBoost = toneUniforms.uSpecBoost;
    sh.uniforms.uKeyIntensity = toneUniforms.uKeyIntensity;
    sh.uniforms.uAmbientK = toneUniforms.uAmbientK;
    sh.uniforms.uRimDir = toneUniforms.uRimDir;
    sh.uniforms.uRimCol = toneUniforms.uRimCol;
    sh.uniforms.uRimIntensity = toneUniforms.uRimIntensity;
    sh.uniforms.uEnvIntensity = toneUniforms.uEnvIntensity;
    sh.uniforms.uSkyTopCol = toneUniforms.uSkyTopCol;
    sh.uniforms.uSkyHorCol = toneUniforms.uSkyHorCol;
    sh.uniforms.uGndBounceCol = toneUniforms.uGndBounceCol;
    sh.uniforms.uPointPos = toneUniforms.uPointPos;
    sh.uniforms.uPointCol = toneUniforms.uPointCol;
    sh.uniforms.uMatProps = { value: matPropsVec };

    // Always inject vWP (world position) & vWN (world normal) for IBL & point lights
    sh.vertexShader = String(sh.vertexShader || '')
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vWN;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        {
          vec4 ttWP = vec4( transformed, 1.0 );
          vec3 ttN = objectNormal;
          #ifdef USE_INSTANCING
            ttWP = instanceMatrix * ttWP;
            ttN = mat3( instanceMatrix ) * ttN;
          #endif
          vWP = ( modelMatrix * ttWP ).xyz;
          vWN = normalize( mat3( modelMatrix ) * ttN );
        }`
      );

    if (worldProj) {
      sh.uniforms.tTri = { value: worldProj.tex };
      sh.uniforms.triS = { value: 1 / worldProj.scale };
      sh.uniforms.tAvg = { value: worldProj.avg };

      if (worldProj.mode === 'tri') {
        sh.fragmentShader = String(sh.fragmentShader || '')
          .replace('#include <common>', '#include <common>\nuniform sampler2D tTri; uniform float triS; uniform vec3 tAvg;')
          .replace(
            '#include <map_fragment>',
            `vec3 triBW = vWN * vWN; triBW = triBW * triBW; triBW /= max(triBW.x + triBW.y + triBW.z, 1e-5);
            vec3 triRaw = texture2D(tTri, vWP.zy * triS).rgb * triBW.x + texture2D(tTri, vWP.xz * triS).rgb * triBW.y + texture2D(tTri, vWP.xy * triS).rgb * triBW.z;
            {
              vec3 tc = mix(triRaw, tAvg, smoothstep(85.0, 360.0, distance(vWP, cameraPosition)) * 0.8);
              diffuseColor.rgb *= tc;
            }`
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
            {
              float bumpFade = 1.0 - smoothstep( 42.0, 165.0, distance( vWP, cameraPosition ) );
              if ( bumpFade > 0.01 ) {
                float e = 0.0028;
                float h0 = dot( triRaw, vec3( 0.299, 0.587, 0.114 ) );
                vec3 tx = texture2D( tTri, vWP.zy * triS + vec2( e, 0.0 ) ).rgb * triBW.x + texture2D( tTri, vWP.xz * triS + vec2( e, 0.0 ) ).rgb * triBW.y + texture2D( tTri, vWP.xy * triS + vec2( e, 0.0 ) ).rgb * triBW.z;
                vec3 ty = texture2D( tTri, vWP.zy * triS + vec2( 0.0, e ) ).rgb * triBW.x + texture2D( tTri, vWP.xz * triS + vec2( 0.0, e ) ).rgb * triBW.y + texture2D( tTri, vWP.xy * triS + vec2( 0.0, e ) ).rgb * triBW.z;
                float hx = dot( tx, vec3( 0.299, 0.587, 0.114 ) );
                float hy = dot( ty, vec3( 0.299, 0.587, 0.114 ) );
                vec3 gX = triBW.y * vec3( 1.0, 0.0, 0.0 ) + triBW.z * vec3( 1.0, 0.0, 0.0 ) + triBW.x * vec3( 0.0, 0.0, 1.0 );
                vec3 gY = triBW.y * vec3( 0.0, 0.0, 1.0 ) + triBW.z * vec3( 0.0, 1.0, 0.0 ) + triBW.x * vec3( 0.0, 1.0, 0.0 );
                vec3 wPerturb = ( ( h0 - hx ) * gX + ( h0 - hy ) * gY ) * ( 1.85 * bumpFade * uRelief );
                normal = normalize( normal + ( viewMatrix * vec4( wPerturb, 0.0 ) ).xyz );
              }
            }`
          );
      } else {
        sh.fragmentShader = String(sh.fragmentShader || '')
          .replace('#include <common>', '#include <common>\nuniform sampler2D tTri; uniform float triS; uniform vec3 tAvg;')
          .replace(
            '#include <map_fragment>',
            `vec3 planarRaw = texture2D(tTri, vWP.xz * triS).rgb;
            {
              vec3 tc = mix(planarRaw, tAvg, smoothstep(85.0, 360.0, distance(vWP, cameraPosition)) * 0.8);
              diffuseColor.rgb *= tc;
            }`
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
            {
              float bumpFade = 1.0 - smoothstep( 45.0, 175.0, distance( vWP, cameraPosition ) );
              if ( bumpFade > 0.01 ) {
                float e = 0.0024;
                float h0 = dot( planarRaw, vec3( 0.299, 0.587, 0.114 ) );
                float hx = dot( texture2D( tTri, vWP.xz * triS + vec2( e, 0.0 ) ).rgb, vec3( 0.299, 0.587, 0.114 ) );
                float hz = dot( texture2D( tTri, vWP.xz * triS + vec2( 0.0, e ) ).rgb, vec3( 0.299, 0.587, 0.114 ) );
                vec3 wPerturb = vec3( ( h0 - hx ) * 1.5, 0.0, ( h0 - hz ) * 1.5 ) * ( bumpFade * uRelief );
                normal = normalize( normal + ( viewMatrix * vec4( wPerturb, 0.0 ) ).xyz );
              }
            }`
          );
      }
    }

    sh.fragmentShader = String(sh.fragmentShader || '')
      .replace('#include <common>', `#include <common>\n${SHARED_CINEMATIC_UNIFORMS_DECL}`)
      .replace('#include <lights_fragment_begin>', getPatchedLightsBeginChunk())
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${isPhong ? TWO_TONE_PHONG_OVERRIDE : TWO_TONE_LAMBERT_OVERRIDE}`
      );
  };
  return mat;
}

export function patchCardShadeMaterial(
  mat: THREE.MeshLambertMaterial,
  cardUniforms: CardShadeUniforms,
  pullU: { value: number },
  flipU: { value: number }
): THREE.MeshLambertMaterial {
  mat.customProgramCacheKey = () => 'cardShade_cinematic';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPull = pullU;
    sh.uniforms.uCardFlip = flipU;
    sh.uniforms.uCharTint = cardUniforms.uCharTint;
    sh.uniforms.uCharShade = cardUniforms.uCharShade;
    sh.uniforms.uCharGrad = cardUniforms.uCharGrad;
    sh.uniforms.uBodyGrad = cardUniforms.uBodyGrad;
    sh.uniforms.uSideTint = cardUniforms.uSideTint;
    sh.uniforms.uKeyK = cardUniforms.uKeyK;
    sh.uniforms.uAmbientK = cardUniforms.uAmbientK;
    sh.uniforms.uRimCol = cardUniforms.uRimCol;
    sh.uniforms.uRimK = cardUniforms.uRimK;
    sh.uniforms.uPointPos = cardUniforms.uPointPos;
    sh.uniforms.uPointCol = cardUniforms.uPointCol;

    sh.vertexShader = String(sh.vertexShader || '')
      .replace('#include <common>', '#include <common>\nuniform float uPull; varying vec2 vCardUv; varying vec3 vCardWP;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvCardUv = uv;\nvCardWP = (modelMatrix * vec4(transformed, 1.0)).xyz;\n{ float d = max(length(mvPosition.xyz), 0.001); float pull = min(uPull, max(0.0, d - 0.55)); mvPosition.xyz *= (d - pull) / d; gl_Position = projectionMatrix * mvPosition; }'
      );

    sh.fragmentShader = String(sh.fragmentShader || '')
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCharTint; uniform float uCharShade; uniform float uCharGrad; uniform float uBodyGrad; uniform vec3 uSideTint; uniform float uCardFlip;
        uniform float uKeyK; uniform float uAmbientK; uniform vec3 uRimCol; uniform float uRimK;
        uniform vec4 uPointPos[3]; uniform vec3 uPointCol[3];
        varying vec2 vCardUv; varying vec3 vCardWP;`
      )
      .replace('#include <lights_fragment_begin>', getPatchedLightsBeginChunk())
      .replace(
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
        `vec3 cardCol = diffuseColor.rgb * uCharTint;
        #if NUM_DIR_LIGHTS > 0
        {
          vec3 sunV = directionalLights[ 0 ].direction;
          float sx = abs( sunV.x ) < 0.04 ? 1.0 : sign( sunV.x );
          float cardX = ( vCardUv.x - 0.5 ) * 2.0 * uCardFlip;
          float side = sx * cardX;
          float gAmt = vCardUv.y > 0.55 ? uCharGrad : uBodyGrad;
          float skyBounce = mix( 0.88, 1.06, smoothstep( 0.05, 0.92, vCardUv.y ) );
          float inkMask = smoothstep( 0.08, 0.30, dot( diffuseColor.rgb, vec3( 0.3, 0.55, 0.15 ) ) );
          float sunEdgeRim = smoothstep( 0.42, 0.95, side ) * 0.12 * sunVis * uKeyK;
          float keyGain = mix( 0.64, 1.08, clamp( uKeyK * 0.52, 0.0, 1.15 ) );
          float shadeFloor = clamp( uCharShade * mix( 0.76, 1.04, clamp( uAmbientK, 0.4, 1.3 ) ), 0.40, 0.92 );
          cardCol *= ( 1.0 + gAmt * side ) * skyBounce * keyGain;
          cardCol = mix( cardCol, cardCol * uSideTint, clamp( -side, 0.0, 1.0 ) * 0.54 );
          cardCol += diffuseColor.rgb * uCharTint * sunEdgeRim;
          // Silhouette-hugging cel rim highlight along painted inner contour (never paints over dark ink line)
          float silhouetteRim = 0.0;
          #ifdef USE_MAP
          {
            float rimStepX = sx * uCardFlip * 0.022;
            float aOut1 = texture2D( map, clamp( vMapUv + vec2( rimStepX, 0.006 ), vec2( 0.0 ), vec2( 1.0 ) ) ).a;
            float aOut2 = texture2D( map, clamp( vMapUv + vec2( rimStepX * 1.75, 0.012 ), vec2( 0.0 ), vec2( 1.0 ) ) ).a;
            float edgeFactor = clamp( 1.0 - min( aOut1, aOut2 ), 0.0, 1.0 );
            silhouetteRim = smoothstep( 0.25, 0.85, edgeFactor ) * smoothstep( 0.12, 0.65, vCardUv.y );
          }
          #endif
          cardCol += uRimCol * ( silhouetteRim * uRimK * 0.42 * inkMask );
          // Practical local lights warming nearby characters
          for ( int pi = 0; pi < 3; pi++ ) {
            float pRad = uPointPos[ pi ].w;
            if ( pRad > 0.05 ) {
              float dist = distance( vCardWP + vec3( 0.0, 0.3, 0.0 ), uPointPos[ pi ].xyz );
              if ( dist < pRad ) {
                float att = pow( 1.0 - dist / pRad, 1.7 );
                cardCol += diffuseColor.rgb * uPointCol[ pi ] * ( att * 0.48 * inkMask );
              }
            }
          }
          // Subtle foot-ground contact shadow fade near floor baseline
          cardCol *= mix( 0.84, 1.0, smoothstep( 0.0, 0.075, vCardUv.y ) );
          cardCol *= mix( shadeFloor, 1.0, sunVis );
        }
        #endif
        vec3 outgoingLight = cardCol + totalEmissiveRadiance;`
      );
  };
  return mat;
}

export function patchInstancedCrowdCardMaterial(
  mat: THREE.MeshLambertMaterial,
  cardUniforms: CardShadeUniforms
): THREE.MeshLambertMaterial {
  mat.customProgramCacheKey = () => 'instancedCrowdCardShade_cinematic';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uCharTint = cardUniforms.uCharTint;
    sh.uniforms.uCharShade = cardUniforms.uCharShade;
    sh.uniforms.uCharGrad = cardUniforms.uCharGrad;
    sh.uniforms.uBodyGrad = cardUniforms.uBodyGrad;
    sh.uniforms.uSideTint = cardUniforms.uSideTint;
    sh.uniforms.uKeyK = cardUniforms.uKeyK;
    sh.uniforms.uAmbientK = cardUniforms.uAmbientK;
    sh.uniforms.uRimCol = cardUniforms.uRimCol;
    sh.uniforms.uRimK = cardUniforms.uRimK;
    sh.uniforms.uPointPos = cardUniforms.uPointPos;
    sh.uniforms.uPointCol = cardUniforms.uPointCol;

    sh.vertexShader = String(sh.vertexShader || '')
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 aTileRect; attribute float aFlip; varying vec2 vCardUv; varying vec4 vTileRect; varying float vCardFlip; varying vec3 vCardWP;'
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        float crdU = mix(uv.x, 1.0 - uv.x, aFlip);
        #ifdef USE_MAP
          vMapUv = vec2(aTileRect.x + crdU * aTileRect.z, aTileRect.y + uv.y * aTileRect.w);
        #endif
        vCardUv = vec2(uv.x, uv.y);
        vTileRect = aTileRect;
        vCardFlip = mix(1.0, -1.0, aFlip);`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 wp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wp = instanceMatrix * wp;
          #endif
          vCardWP = (modelMatrix * wp).xyz;
        }`
      );

    sh.fragmentShader = String(sh.fragmentShader || '')
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCharTint; uniform float uCharShade; uniform float uCharGrad; uniform float uBodyGrad; uniform vec3 uSideTint;
        uniform float uKeyK; uniform float uAmbientK; uniform vec3 uRimCol; uniform float uRimK;
        uniform vec4 uPointPos[3]; uniform vec3 uPointCol[3];
        varying vec2 vCardUv; varying vec4 vTileRect; varying float vCardFlip; varying vec3 vCardWP;`
      )
      .replace('#include <lights_fragment_begin>', getPatchedLightsBeginChunk())
      .replace(
        'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
        `vec3 cardCol = diffuseColor.rgb * uCharTint;
        #if NUM_DIR_LIGHTS > 0
        {
          vec3 sunV = directionalLights[ 0 ].direction;
          float sx = abs( sunV.x ) < 0.04 ? 1.0 : sign( sunV.x );
          float cardX = ( vCardUv.x - 0.5 ) * 2.0 * vCardFlip;
          float side = sx * cardX;
          float gAmt = vCardUv.y > 0.55 ? uCharGrad : uBodyGrad;
          float skyBounce = mix( 0.88, 1.06, smoothstep( 0.05, 0.92, vCardUv.y ) );
          float inkMask = smoothstep( 0.08, 0.30, dot( diffuseColor.rgb, vec3( 0.3, 0.55, 0.15 ) ) );
          float sunEdgeRim = smoothstep( 0.42, 0.95, side ) * 0.12 * sunVis * uKeyK;
          float keyGain = mix( 0.64, 1.08, clamp( uKeyK * 0.52, 0.0, 1.15 ) );
          float shadeFloor = clamp( uCharShade * mix( 0.76, 1.04, clamp( uAmbientK, 0.4, 1.3 ) ), 0.40, 0.92 );
          cardCol *= ( 1.0 + gAmt * side ) * skyBounce * keyGain;
          cardCol = mix( cardCol, cardCol * uSideTint, clamp( -side, 0.0, 1.0 ) * 0.54 );
          cardCol += diffuseColor.rgb * uCharTint * sunEdgeRim;
          float silhouetteRim = 0.0;
          #ifdef USE_MAP
          {
            float rimStepX = sx * vCardFlip * 0.004;
            vec2 tileMin = vTileRect.xy;
            vec2 tileMax = vTileRect.xy + vTileRect.zw;
            float aOut1 = texture2D( map, clamp( vMapUv + vec2( rimStepX, 0.002 ), tileMin, tileMax ) ).a;
            float edgeFactor = clamp( 1.0 - aOut1, 0.0, 1.0 );
            silhouetteRim = smoothstep( 0.25, 0.85, edgeFactor ) * smoothstep( 0.12, 0.65, vCardUv.y );
          }
          #endif
          cardCol += uRimCol * ( silhouetteRim * uRimK * 0.36 * inkMask );
          for ( int pi = 0; pi < 3; pi++ ) {
            float pRad = uPointPos[ pi ].w;
            if ( pRad > 0.05 ) {
              float dist = distance( vCardWP + vec3( 0.0, 0.3, 0.0 ), uPointPos[ pi ].xyz );
              if ( dist < pRad ) {
                float att = pow( 1.0 - dist / pRad, 1.7 );
                cardCol += diffuseColor.rgb * uPointCol[ pi ] * ( att * 0.48 * inkMask );
              }
            }
          }
          cardCol *= mix( 0.84, 1.0, smoothstep( 0.0, 0.075, vCardUv.y ) );
          cardCol *= mix( shadeFloor, 1.0, sunVis );
        }
        #endif
        vec3 outgoingLight = cardCol + totalEmissiveRadiance;`
      );
  };
  return mat;
}

export function createWaterMaterial(
  toneUniforms: TwoToneUniforms,
  waterUniforms: WaterUniforms
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.customProgramCacheKey = () => 'waterRealistic_cinematic';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uLitCol = toneUniforms.uLitCol;
    sh.uniforms.uShadeCol = toneUniforms.uShadeCol;
    sh.uniforms.uShadeLift = toneUniforms.uShadeLift;
    sh.uniforms.uLambert = toneUniforms.uLambert;
    sh.uniforms.uSideK = toneUniforms.uSideK;
    sh.uniforms.uTerm = toneUniforms.uTerm;
    sh.uniforms.uRelief = toneUniforms.uRelief;
    sh.uniforms.uSpecBoost = toneUniforms.uSpecBoost;
    sh.uniforms.uKeyIntensity = toneUniforms.uKeyIntensity;
    sh.uniforms.uEnvIntensity = toneUniforms.uEnvIntensity;
    sh.uniforms.uSkyHorCol = toneUniforms.uSkyHorCol;
    sh.uniforms.uPointPos = toneUniforms.uPointPos;
    sh.uniforms.uPointCol = toneUniforms.uPointCol;

    sh.uniforms.uTime = waterUniforms.uTime;
    sh.uniforms.uNearTex = waterUniforms.uNearTex;
    sh.uniforms.uFarTex = waterUniforms.uFarTex;
    sh.uniforms.uWaterNear = waterUniforms.uWaterNear;
    sh.uniforms.uWaterMid = waterUniforms.uWaterMid;
    sh.uniforms.uWaterFar = waterUniforms.uWaterFar;
    sh.uniforms.uWaterCrest = waterUniforms.uWaterCrest;
    sh.uniforms.uWaterTrough = waterUniforms.uWaterTrough;
    sh.uniforms.uWaterGlint = waterUniforms.uWaterGlint;
    sh.uniforms.uScaleNear = waterUniforms.uScaleNear;
    sh.uniforms.uScaleFar = waterUniforms.uScaleFar;

    sh.vertexShader = String(sh.vertexShader || '')
      .replace('#include <common>', '#include <common>\nvarying vec3 vWaterWP;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvWaterWP = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    sh.fragmentShader = String(sh.fragmentShader || '')
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uLitCol; uniform vec3 uShadeCol; uniform vec3 uShadeLift; uniform float uLambert; uniform float uSideK; uniform float uTerm; uniform float uRelief; uniform float uSpecBoost;
        uniform float uKeyIntensity; uniform float uEnvIntensity; uniform vec3 uSkyHorCol; uniform vec4 uPointPos[3]; uniform vec3 uPointCol[3];
        uniform float uTime; uniform sampler2D uNearTex; uniform sampler2D uFarTex;
        uniform vec3 uWaterNear; uniform vec3 uWaterMid; uniform vec3 uWaterFar;
        uniform vec3 uWaterCrest; uniform vec3 uWaterTrough; uniform vec3 uWaterGlint;
        uniform float uScaleNear; uniform float uScaleFar;
        varying vec3 vWaterWP;`
      )
      .replace(
        '#include <map_fragment>',
        `float waterGlintAmt = 0.0;
        vec3 waterWorldPerturb = vec3( 0.0 );
        {
          vec3 toCam = vWaterWP - cameraPosition;
          float dCam = max( length( toCam ), 0.001 );
          float dep = abs( toCam.y ) / dCam;
          float distBand = 1.0 - smoothstep( 0.06, 0.34, dep );
          vec3 baseW = mix( mix( uWaterNear, uWaterMid, smoothstep( 18.0, 90.0, dCam ) ), uWaterFar, distBand * 0.72 );
          vec2 uvN1 = vWaterWP.xz * uScaleNear + vec2( uTime * 0.035, uTime * 0.014 );
          vec2 uvN2 = vWaterWP.xz * ( uScaleNear * 0.72 ) + vec2( -uTime * 0.022, uTime * 0.019 );
          vec2 uvF1 = vWaterWP.xz * uScaleFar + vec2( uTime * 0.018, uTime * 0.008 );
          vec3 nearWave = texture2D( uNearTex, uvN1 ).rgb * 0.65 + texture2D( uNearTex, uvN2 ).rgb * 0.35;
          vec3 nearWaveDx = texture2D( uNearTex, uvN1 + vec2( 0.012, 0.0 ) ).rgb * 0.65 + texture2D( uNearTex, uvN2 + vec2( 0.012, 0.0 ) ).rgb * 0.35;
          vec3 nearWaveDz = texture2D( uNearTex, uvN1 + vec2( 0.0, 0.012 ) ).rgb * 0.65 + texture2D( uNearTex, uvN2 + vec2( 0.0, 0.012 ) ).rgb * 0.35;
          vec3 farWave = texture2D( uFarTex, uvF1 ).rgb;
          vec3 wave = mix( nearWave, farWave, distBand );
          float hC = nearWave.r - nearWave.g;
          float hX = nearWaveDx.r - nearWaveDx.g;
          float hZ = nearWaveDz.r - nearWaveDz.g;
          waterWorldPerturb = vec3( ( hC - hX ) * 0.45, 0.0, ( hC - hZ ) * 0.45 ) * ( 1.0 - distBand * 0.65 );
          float crestW = smoothstep( 0.32, 0.78, wave.r ) * ( 0.42 - 0.16 * distBand );
          float troughW = smoothstep( 0.35, 0.82, wave.g ) * ( 0.32 - 0.14 * distBand );
          waterGlintAmt = smoothstep( 0.55, 0.92, wave.b ) * ( 0.30 + 0.26 * ( 1.0 - distBand ) );
          diffuseColor.rgb = baseW;
          diffuseColor.rgb = mix( diffuseColor.rgb, uWaterTrough, troughW );
          diffuseColor.rgb = mix( diffuseColor.rgb, uWaterCrest, crestW );
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize( normal + ( viewMatrix * vec4( waterWorldPerturb, 0.0 ) ).xyz );`
      )
      .replace('#include <lights_fragment_begin>', getPatchedLightsBeginChunk())
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${WATER_LIGHTING_OVERRIDE}`);
  };
  return mat;
}

export const SKY_VERTEX_SHADER =
  'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }';

export const SKY_FRAGMENT_SHADER = `
uniform vec3 skyC0; uniform vec3 skyC1; uniform vec3 skyC2; uniform vec3 skyC3; uniform vec3 skyStops;
uniform vec3 sunDir; uniform vec3 sunCol; uniform float sunSize;
varying vec3 vD;
void main(){
  float elDeg = degrees( asin( clamp( vD.y, -1.0, 1.0 ) ) );
  vec3 c = mix( skyC0, skyC1, smoothstep( 0.0, skyStops.x, elDeg ) );
  c = mix( c, skyC2, smoothstep( skyStops.x, skyStops.y, elDeg ) );
  c = mix( c, skyC3, smoothstep( skyStops.y, skyStops.z, elDeg ) );
  float s = max( dot( normalize( vD ), sunDir ), 0.0 );
  float halo = pow( max( s, 1e-4 ), 10.0 ) * 0.32;
  float disc = sunSize > 0.0 ? smoothstep( 1.0 - sunSize, 1.0 - sunSize * 0.65, s ) * 2.1 : 0.0;
  c += sunCol * ( halo + disc );
  gl_FragColor = vec4( c, 1.0 );
}`;

export function buildSsaoFragmentShader(taps: number, isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tND;
uniform vec2 texel;
uniform float uAoRadius;
varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 nd = ${sample0('tND', 'vUv')};
  float zc = nd.a;
  vec3 nc = nd.xyz;
  // Skip sky and flat billboard cards (cards handle contact tinting directly)
  if (zc <= 0.05 || zc >= 240.0 || dot(nc, nc) < 0.25) {
    gl_FragColor = vec4(1.0);
    return;
  }
  nc = normalize(nc);
  float screenR = clamp((uAoRadius * 28.0) / max(zc, 1.2), 2.5, 22.0);
  float phase = hash12(vUv / texel) * 6.2831853;
  float occ = 0.0;
  float wSum = 0.001;
  for (int i = 0; i < ${taps}; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / ${taps}.0) * screenR;
    float a = fi * 2.39996 + phase;
    vec2 duv = vec2(cos(a), sin(a)) * r * texel;
    vec2 suv = clamp(vUv + duv, vec2(0.0), vec2(1.0));
    vec4 q = ${sample0('tND', 'suv')};
    float zq = q.a;
    if (zq > 0.05 && zq < 300.0) {
      // Approximate view-space delta relative to plane orthogonal to camera
      float dz = zc - zq; // positive when neighbor q is closer to camera than c (potentially occluding c)
      float lateral = length(duv / texel) * (zc * 0.0016);
      float dist3 = sqrt(lateral * lateral + dz * dz);
      float rangeCheck = 1.0 - smoothstep(uAoRadius * 0.45, uAoRadius * 1.45, dist3);
      float horizonBias = dz - 0.045 * zc * 0.05 - 0.035;
      float sampleOcc = smoothstep(0.02, 0.36, horizonBias / max(uAoRadius, 0.2));
      // Slight boost on concavities where neighbor normal tilts toward sample normal
      if (dot(q.xyz, q.xyz) > 0.25) {
        float nDiff = max(0.0, 1.0 - dot(nc, normalize(q.xyz)));
        sampleOcc = max(sampleOcc, smoothstep(0.28, 0.95, nDiff) * 0.55 * step(-0.08, dz));
      }
      occ += sampleOcc * rangeCheck;
    }
    wSum += 1.0;
  }
  float ao = clamp(1.0 - (occ / wSum) * 1.15, 0.36, 1.0);
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}`;
}

export function buildAoBlurFragmentShader(isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tAO;
uniform sampler2D tND;
uniform vec2 texel;
varying vec2 vUv;
void main() {
  float zc = ${sample0('tND', 'vUv')}.a;
  if (zc <= 0.05 || zc >= 240.0) {
    gl_FragColor = vec4(1.0);
    return;
  }
  float acc = 0.0;
  float wSum = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      vec2 suv = clamp(vUv + vec2(float(x), float(y)) * texel * 1.35, vec2(0.0), vec2(1.0));
      float zq = ${sample0('tND', 'suv')}.a;
      float w = exp(-abs(zq - zc) / max(0.35, zc * 0.08));
      acc += ${sample0('tAO', 'suv')}.r * w;
      wSum += w;
    }
  }
  float v = clamp(acc / max(wSum, 0.001), 0.36, 1.0);
  gl_FragColor = vec4(v, v, v, 1.0);
}`;
}

export function buildBloomExtractShader(isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tColor;
uniform float uThreshold;
uniform float expo;
varying vec2 vUv;
void main() {
  vec3 c = max(${sample0('tColor', 'vUv')}.rgb * expo, vec3(0.0));
  float br = max(c.r, max(c.g, c.b));
  float knee = 0.12;
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / max(4.0 * knee, 1e-4);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  vec3 outC = clamp(c * max(contrib, 0.0), vec3(0.0), vec3(3.0));
  gl_FragColor = vec4(outC, 1.0);
}

`;
}

export function buildBlurSeparableShader(isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tTex;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 acc = ${sample0('tTex', 'vUv')}.rgb * 0.227027;
  acc += (${sample0('tTex', 'clamp(vUv + uDir * 1.3846, vec2(0.0), vec2(1.0))')}.rgb + ${sample0('tTex', 'clamp(vUv - uDir * 1.3846, vec2(0.0), vec2(1.0))')}.rgb) * 0.316216;
  acc += (${sample0('tTex', 'clamp(vUv + uDir * 3.2308, vec2(0.0), vec2(1.0))')}.rgb + ${sample0('tTex', 'clamp(vUv - uDir * 3.2308, vec2(0.0), vec2(1.0))')}.rgb) * 0.070270;
  gl_FragColor = vec4(acc, 1.0);
}`;
}

export function buildVolumetricShaftShader(taps: number, isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tND;
uniform vec2 uLightUv;
uniform vec3 uVolColor;
uniform float uLightVisible;
varying vec2 vUv;
void main() {
  if (uLightVisible <= 0.01) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec2 delta = (vUv - uLightUv);
  float distToLight = length(delta);
  vec2 stepUv = delta * (0.85 / float(${taps}));
  vec2 cur = vUv;
  float illum = 0.0;
  float decay = 1.0;
  for (int i = 0; i < ${taps}; i++) {
    cur -= stepUv;
    vec2 suv = clamp(cur, vec2(0.0), vec2(1.0));
    float d = ${sample0('tND', 'suv')}.a;
    // Far air / sky passes light through; nearby solids cast shaft shadows
    float trans = (d <= 0.05 || d >= 110.0) ? 1.0 : smoothstep(14.0, 95.0, d) * 0.45;
    illum += trans * decay;
    decay *= 0.94;
  }
  illum /= float(${taps});
  float radialFade = clamp(1.0 - smoothstep(0.14, 1.35, distToLight), 0.0, 1.0);
  vec3 shaft = uVolColor * (illum * radialFade * uLightVisible * 0.85);
  gl_FragColor = vec4(shaft, 1.0);
}`;
}

export function buildInkGradeFragmentShader(
  inkMaxSteps: number,
  inkStride: number,
  isWebGL2: boolean
): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tColor; uniform sampler2D tND;
uniform sampler2D tAO; uniform sampler2D tBloom; uniform sampler2D tVol;
uniform vec2 texel; uniform float px;
uniform vec3 inkCol; uniform vec3 fogCol;
uniform float expo; uniform float vign; uniform float flash; uniform float inkK; uniform float uSilhouetteOnly; uniform float encodeSRGB;
uniform float uAoStrength; uniform float uBloomStrength; uniform float uVolStrength; uniform float uContrast;
uniform float uGradeKy[7]; uniform float uGradeKm[7];
uniform vec3 uGradeSat; uniform vec3 uTintS; uniform vec3 uTintM; uniform vec3 uTintH;
uniform float uGradeAmt;
varying vec2 vUv;

vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 dec(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

vec3 acesFilmic(vec3 x) {
  x = max(x, vec3(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float evalHermite(float x){
  float kx[7];
  kx[0]=0.0; kx[1]=0.1; kx[2]=0.25; kx[3]=0.5; kx[4]=0.75; kx[5]=0.9; kx[6]=1.0;
  float xc = clamp(x, 0.0, 1.0);
  int idx = 0;
  for (int i = 0; i < 6; i++) {
    if (xc >= kx[i]) idx = i;
  }
  float x0 = 0.0, x1 = 1.0, y0 = 0.0, y1 = 1.0, m0 = 1.0, m1 = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i == idx) {
      x0 = kx[i]; x1 = kx[i + 1];
      y0 = uGradeKy[i]; y1 = uGradeKy[i + 1];
      m0 = uGradeKm[i]; m1 = uGradeKm[i + 1];
    }
  }
  float h = max(1e-5, x1 - x0);
  float t = clamp((xc - x0) / h, 0.0, 1.0);
  float t2 = t * t;
  float t3 = t2 * t;
  return clamp((2.0 * t3 - 3.0 * t2 + 1.0) * y0 + (t3 - 2.0 * t2 + t) * h * m0 + (-2.0 * t3 + 3.0 * t2) * y1 + (t3 - t2) * h * m1, 0.0, 1.0);
}

vec3 applyGradeSRGB(vec3 s){
  s = clamp(s, 0.0, 1.0);
  float l = dot(s, vec3(0.2126, 0.7152, 0.0722));
  float targetL = evalHermite(l);
  float sc = targetL / max(l, 1e-4);
  vec3 c = l > 1e-4 ? clamp(s * sc, vec3(0.0), vec3(1.5)) : vec3(targetL);
  float wH = smoothstep(0.45, 0.85, l);
  float wS = 1.0 - smoothstep(0.15, 0.55, l);
  float wM = max(0.0, 1.0 - wS - wH);
  float sb = wS * uGradeSat.x + wM * uGradeSat.y + wH * uGradeSat.z;
  float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l2), c, sb);
  vec3 tint = wS * uTintS + wM * uTintM + wH * uTintH;
  c = clamp(c * tint, vec3(0.0), vec3(1.0));
  return mix(s, c, uGradeAmt);
}

void main(){
  vec3 c = max(${sample0('tColor', 'vUv')}.rgb * expo, vec3(0.0));
  vec4 nd = ${sample0('tND', 'vUv')};
  float zc = (nd.a > 0.0 && nd.a < 1e6) ? nd.a : 1e5;
  vec3 nc = nd.xyz;

  // Apply subtle SSAO in geometry space (never darkening sky or crisp ink lines)
  if (uAoStrength > 0.01 && zc < 220.0) {
    float ao = ${sample0('tAO', 'vUv')}.r;
    float aoFade = 1.0 - smoothstep(95.0, 220.0, zc);
    c *= mix(1.0, ao, clamp(uAoStrength * 0.62 * aoFade, 0.0, 0.82));
  }

  float ink = 0.0;
  if (dot(nc, nc) > 0.25 && zc < 450.0) {
    float w = 3.0 * px;
    float bD = 99.0, bC = 99.0;
    for (int d = 0; d < 4; d++) {
      vec2 st = d == 0 ? vec2(1.0, 0.0) : d == 1 ? vec2(0.0, 1.0) : d == 2 ? vec2(0.7071, 0.7071) : vec2(0.7071, -0.7071);
      for (int s = 1; s <= ${inkMaxSteps}; s++) {
        float fs = float(s) * ${inkStride.toFixed(2)};
        float fl = fs * (d > 1 ? 1.4142 : 1.0);
        if (fl > w + 1.0) break;
        vec2 o = st * texel * fs;
        vec4 a = ${sample0('tND', 'clamp(vUv + o, vec2(0.0), vec2(1.0))')};
        vec4 b = ${sample0('tND', 'clamp(vUv - o, vec2(0.0), vec2(1.0))')};
        if (!(a.a > 0.0 && a.a < 1e5)) a.a = 1e4;
        if (!(b.a > 0.0 && b.a < 1e5)) b.a = 1e4;
        float k = 2.0 - zc / a.a - zc / b.a;
        if (k > 0.022 && (zc < a.a || zc < b.a)) bD = min(bD, fl);
        if (dot(a.xyz, a.xyz) > 0.25 && abs(a.a - zc) < zc * 0.028 && dot(a.xyz, nc) < 0.56) bC = min(bC, fl);
        if (dot(b.xyz, b.xyz) > 0.25 && abs(b.a - zc) < zc * 0.028 && dot(b.xyz, nc) < 0.56) bC = min(bC, fl);
      }
    }
    float iD = 1.0 - smoothstep(w - 0.55, w + 0.35, bD);
    float iC = (1.0 - smoothstep(w * 0.64 - 0.5, w * 0.64 + 0.35, bC)) * 0.78 * (1.0 - clamp(uSilhouetteOnly, 0.0, 1.0));
    ink = max(iD, iC) * (1.0 - smoothstep(150.0, 450.0, zc)) * inkK;
  }
  vec3 ic = mix(inkCol, fogCol * 0.65, 0.38 * smoothstep(55.0, 360.0, zc));
  c = mix(c, ic, ink);

  // Additive HDR Bloom & Condition-dependent Volumetric Light Shafts BEFORE Filmic tone curve
  if (uBloomStrength > 0.01) {
    c += ${sample0('tBloom', 'vUv')}.rgb * uBloomStrength;
  }
  if (uVolStrength > 0.01) {
    c += ${sample0('tVol', 'vUv')}.rgb * uVolStrength;
  }

  // Filmic tone mapping + gentle linear contrast shaping before Hermite sRGB grade
  c = mix(vec3(0.18), c, uContrast);
  vec3 filmic = acesFilmic(c);
  vec3 srgb = applyGradeSRGB(enc(filmic));
  vec2 q = (vUv - 0.5) * vec2(0.75, 1.0);
  srgb *= 1.0 - vign * smoothstep(0.28, 0.78, length(q));
  srgb = mix(srgb, vec3(1.0), flash);
  gl_FragColor = vec4(encodeSRGB > 0.5 ? srgb : dec(srgb), 1.0);
}`;
}

export function buildDofBleedFragmentShader(
  dofTaps: number,
  nearTaps: number,
  isWebGL2: boolean
): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tColor; uniform sampler2D tND; uniform vec2 texel;
uniform float focus; uniform float cInf; uniform float cMax; uniform float encodeSRGB;
varying vec2 vUv;

float signedCoc(float z){
  z = (z > 0.0 && z < 1e6) ? z : 1e4;
  float raw = cInf * (1.0 - focus / max(z, 0.05));
  return clamp(raw * (raw < 0.0 ? 1.2 : 1.0), -cMax, cMax);
}
vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

void main(){
  vec3 c0 = ${sample0('tColor', 'vUv')}.rgb;
  float d0 = ${sample0('tND', 'vUv')}.a;
  float s0 = signedCoc(d0);
  float r0 = abs(s0);
  if (cInf < 0.4) {
    gl_FragColor = vec4(encodeSRGB > 0.5 ? enc(c0) : c0, 1.0);
    return;
  }

  vec3 outCol = c0;
  if (r0 >= 0.65) {
    vec3 acc = c0; float ws = 1.0;
    for (int i = 0; i < ${dofTaps}; i++) {
      float fi = float(i) + 0.5, r = sqrt(fi / ${dofTaps}.0) * r0, a = fi * 2.39996;
      vec2 uv = clamp(vUv + vec2(cos(a), sin(a)) * r * texel, vec2(0.0), vec2(1.0));
      float dq = ${sample0('tND', 'uv')}.a;
      float rq = abs(signedCoc(dq));
      float w = clamp(rq - r + 1.0, 0.0, 1.0);
      if (dq < d0 * 0.96 && r0 < rq * 0.85) w *= 0.25;
      acc += ${sample0('tColor', 'uv')}.rgb * w; ws += w;
    }
    outCol = acc / max(ws, 1e-4);
  }

  // Pass 2: Near foreground bokeh bleed onto sharper planes behind it
  float dSafe0 = (d0 > 0.0 && d0 < 1e6) ? d0 : 1e4;
  vec3 fgAcc = vec3(0.0); float fgW = 0.0;
  float fgRadius = min(cMax, max(r0, cInf * 1.15));
  for (int j = 0; j < ${nearTaps}; j++) {
    float fj = float(j) + 0.5, r = sqrt(fj / ${nearTaps}.0) * fgRadius, a = fj * 2.39996 + 0.7;
    vec2 uv = clamp(vUv + vec2(cos(a), sin(a)) * r * texel, vec2(0.0), vec2(1.0));
    float ds = ${sample0('tND', 'uv')}.a;
    if (ds > 0.0 && ds < dSafe0 * 0.97) {
      float ss = signedCoc(ds);
      if (ss < -0.9 && abs(ss) >= r) {
        float w = smoothstep(r - 0.5, r + 1.2, abs(ss)) * 0.65;
        fgAcc += ${sample0('tColor', 'uv')}.rgb * w;
        fgW += w;
      }
    }
  }
  if (fgW > 0.01) {
    float fgMix = clamp(fgW / float(${nearTaps}) * 2.2, 0.0, 0.68);
    outCol = mix(outCol, fgAcc / fgW, fgMix);
  }

  gl_FragColor = vec4(encodeSRGB > 0.5 ? enc(outCol) : outCol, 1.0);
}`;
}

export function buildTransitionWhipFragmentShader(isWebGL2: boolean): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tA; uniform sampler2D tB; uniform float alpha; uniform float uWhip;
varying vec2 vUv;
vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){
  if (abs(uWhip) > 0.05) {
    float peak = sin(clamp(alpha, 0.0, 1.0) * 3.14159265);
    float blurSpan = peak * 0.085;
    vec2 zoomUv = (vUv - 0.5) * (1.0 - peak * 0.06) + 0.5;
    vec2 shiftA = vec2(uWhip * alpha * 0.14, 0.0);
    vec2 shiftB = vec2(-uWhip * (1.0 - alpha) * 0.14, 0.0);
    vec3 cA = vec3(0.0);
    vec3 cB = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      float fi = float(i) * 0.25;
      cA += ${sample0('tA', 'clamp(zoomUv + shiftA + vec2(fi * blurSpan, 0.0), vec2(0.0), vec2(1.0))')}.rgb;
      cB += ${sample0('tB', 'clamp(zoomUv + shiftB + vec2(fi * blurSpan, 0.0), vec2(0.0), vec2(1.0))')}.rgb;
    }
    cA /= 9.0;
    cB /= 9.0;
    gl_FragColor = vec4(enc(mix(cA, cB, alpha)), 1.0);
  } else {
    vec2 uvA = (vUv - 0.5) * (1.0 - alpha * 0.015) + 0.5;
    vec2 uvB = (vUv - 0.5) * (1.0 + (1.0 - alpha) * 0.015) + 0.5;
    vec3 cA = ${sample0('tA', 'clamp(uvA, vec2(0.0), vec2(1.0))')}.rgb;
    vec3 cB = ${sample0('tB', 'clamp(uvB, vec2(0.0), vec2(1.0))')}.rgb;
    gl_FragColor = vec4(enc(mix(cA, cB, alpha)), 1.0);
  }
}`;
}

