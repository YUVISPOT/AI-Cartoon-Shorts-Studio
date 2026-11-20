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
    lit: [1.16, 1.12, 1.01],
    shade: [0.55, 0.6, 0.79],
    lift: [0.025, 0.03, 0.058],
    lambert: 0.25,
    sideK: 0.85,
    term: 0.15,
    charTint: [1.05, 1.02, 0.99],
    charShade: 0.76,
    charGrad: 0.14,
    bodyGrad: 0.18,
    sideTint: [0.83, 0.87, 1.04],
    blob: [0.47, 0.5, 0.63],
    actorShadow: false,
    water: {
      near: '#458cc2',
      mid: '#5ea4d4',
      far: '#8dc2e6',
      crest: '#d6eefc',
      trough: '#285f94',
      glint: '#fff9e4',
      scaleNear: 0.048,
      scaleFar: 0.014,
    },
  },
  morning: {
    lit: [1.22, 1.06, 0.88],
    shade: [0.55, 0.57, 0.77],
    lift: [0.03, 0.025, 0.055],
    lambert: 0.26,
    sideK: 0.84,
    term: 0.15,
    charTint: [1.06, 0.99, 0.93],
    charShade: 0.76,
    charGrad: 0.14,
    bodyGrad: 0.18,
    sideTint: [0.82, 0.85, 1.04],
    blob: [0.46, 0.48, 0.62],
    actorShadow: true,
    water: {
      near: '#4e8cb8',
      mid: '#6fa4cc',
      far: '#c7c5db',
      crest: '#fbe7cc',
      trough: '#305c88',
      glint: '#ffebc2',
      scaleNear: 0.046,
      scaleFar: 0.014,
    },
  },
  golden: {
    lit: [1.34, 0.98, 0.72],
    shade: [0.52, 0.48, 0.74],
    lift: [0.035, 0.022, 0.062],
    lambert: 0.28,
    sideK: 0.82,
    term: 0.14,
    charTint: [1.08, 0.95, 0.84],
    charShade: 0.74,
    charGrad: 0.16,
    bodyGrad: 0.2,
    sideTint: [0.82, 0.78, 1.06],
    blob: [0.44, 0.4, 0.58],
    actorShadow: true,
    water: {
      near: '#5677a8',
      mid: '#8689b2',
      far: '#dfb498',
      crest: '#ffd5a2',
      trough: '#354878',
      glint: '#ffe5a3',
      scaleNear: 0.045,
      scaleFar: 0.013,
    },
  },
  night: {
    lit: [0.58, 0.68, 0.92],
    shade: [0.22, 0.28, 0.46],
    lift: [0.024, 0.032, 0.065],
    lambert: 0.24,
    sideK: 0.82,
    term: 0.17,
    charTint: [0.72, 0.78, 1.0],
    charShade: 0.7,
    charGrad: 0.13,
    bodyGrad: 0.16,
    sideTint: [0.76, 0.82, 1.06],
    blob: [0.21, 0.24, 0.38],
    actorShadow: false,
    water: {
      near: '#1b355c',
      mid: '#24426c',
      far: '#2d4b76',
      crest: '#6a8fbf',
      trough: '#0f203d',
      glint: '#bcd4f5',
      scaleNear: 0.045,
      scaleFar: 0.013,
    },
  },
  memory: {
    lit: [0.96, 0.78, 0.76],
    shade: [0.42, 0.42, 0.62],
    lift: [0.035, 0.032, 0.065],
    lambert: 0.22,
    sideK: 0.85,
    term: 0.17,
    charTint: [0.9, 0.84, 0.92],
    charShade: 0.76,
    charGrad: 0.11,
    bodyGrad: 0.15,
    sideTint: [0.84, 0.82, 1.04],
    blob: [0.38, 0.36, 0.52],
    actorShadow: true,
    water: {
      near: '#45618e',
      mid: '#69729a',
      far: '#b5938e',
      crest: '#e8c4b4',
      trough: '#28385c',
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

export interface TwoToneUniforms {
  uLitCol: { value: THREE.Color };
  uShadeCol: { value: THREE.Color };
  uShadeLift: { value: THREE.Color };
  uLambert: { value: number };
  uSideK: { value: number };
  uTerm: { value: number };
}

export interface CardShadeUniforms {
  uCharTint: { value: THREE.Color };
  uCharShade: { value: number };
  uCharGrad: { value: number };
  uBodyGrad: { value: number };
  uSideTint: { value: THREE.Color };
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
  const raw = THREE.ShaderChunk.lights_fragment_begin;
  const patched = raw.replace(
    /directLight\.color\s*\*=\s*\(\s*directLight\.visible\s*&&\s*receiveShadow\s*\)\s*\?\s*getShadow\(([^;]+)\)\s*:\s*1\.0\s*;/,
    'sunVis = ( directLight.visible && receiveShadow ) ? getShadow($1) : 1.0;\n\t\tdirectLight.color *= sunVis;'
  );
  return 'float sunVis = 1.0;\n' + patched;
}

const TWO_TONE_LAMBERT_OVERRIDE = `
#if NUM_DIR_LIGHTS > 0
{
  vec3 sunV = directionalLights[ 0 ].direction;
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  float ndl = max( dot( geometryNormal, sunV ), 0.0 );
  float sunTerm = sunVis * smoothstep( 0.0, uTerm, ndl );
  float skyK = mix( uSideK, 1.0, 0.5 + 0.5 * dot( geometryNormal, upV ) );
  vec3 lit = uLitCol * mix( 1.0, ndl, uLambert );
  reflectedLight.directDiffuse = diffuseColor.rgb * mix( uShadeCol, lit, sunTerm ) * skyK + uShadeLift * ( 1.0 - sunTerm );
  reflectedLight.indirectDiffuse = vec3( 0.0 );
}
#endif
`;

const TWO_TONE_PHONG_OVERRIDE = `
#if NUM_DIR_LIGHTS > 0
{
  vec3 sunV = directionalLights[ 0 ].direction;
  vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
  float ndl = max( dot( geometryNormal, sunV ), 0.0 );
  float sunTerm = sunVis * smoothstep( 0.0, uTerm, ndl );
  float skyK = mix( uSideK, 1.0, 0.5 + 0.5 * dot( geometryNormal, upV ) );
  vec3 lit = uLitCol * mix( 1.0, ndl, uLambert );
  reflectedLight.directDiffuse = diffuseColor.rgb * mix( uShadeCol, lit, sunTerm ) * skyK + uShadeLift * ( 1.0 - sunTerm );
  reflectedLight.indirectDiffuse = vec3( 0.0 );
  reflectedLight.directSpecular *= sunTerm;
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
  isPhong = false
): T {
  const cacheKey = worldProj
    ? `${worldProj.mode}_twoTone_${isPhong ? 'phong' : 'lambert'}`
    : `twoTone_${isPhong ? 'phong' : 'lambert'}`;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uLitCol = toneUniforms.uLitCol;
    sh.uniforms.uShadeCol = toneUniforms.uShadeCol;
    sh.uniforms.uShadeLift = toneUniforms.uShadeLift;
    sh.uniforms.uLambert = toneUniforms.uLambert;
    sh.uniforms.uSideK = toneUniforms.uSideK;
    sh.uniforms.uTerm = toneUniforms.uTerm;

    if (worldProj) {
      sh.uniforms.tTri = { value: worldProj.tex };
      sh.uniforms.triS = { value: 1 / worldProj.scale };
      sh.uniforms.tAvg = { value: worldProj.avg };

      if (worldProj.mode === 'tri') {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vTP; varying vec3 vTN;')
          .replace(
            '#include <worldpos_vertex>',
            `#include <worldpos_vertex>
            vec4 triWP = vec4(transformed, 1.0);
            vec3 triN = objectNormal;
            #ifdef USE_INSTANCING
              triWP = instanceMatrix * triWP;
              triN = mat3(instanceMatrix) * triN;
            #endif
            vTP = (modelMatrix * triWP).xyz;
            vTN = normalize(mat3(modelMatrix) * triN);`
          );
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform sampler2D tTri; uniform float triS; uniform vec3 tAvg; varying vec3 vTP; varying vec3 vTN;')
          .replace(
            '#include <map_fragment>',
            `{
              vec3 n2 = vTN * vTN; vec3 bw = n2 * n2; bw /= max(bw.x + bw.y + bw.z, 1e-5);
              vec3 tc = texture2D(tTri, vTP.zy * triS).rgb * bw.x + texture2D(tTri, vTP.xz * triS).rgb * bw.y + texture2D(tTri, vTP.xy * triS).rgb * bw.z;
              tc = mix(tc, tAvg, smoothstep(70.0, 320.0, distance(vTP, cameraPosition)) * 0.85);
              diffuseColor.rgb *= tc;
            }`
          );
      } else {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vTP;')
          .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform sampler2D tTri; uniform float triS; uniform vec3 tAvg; varying vec3 vTP;')
          .replace(
            '#include <map_fragment>',
            `{
              vec3 tc = texture2D(tTri, vTP.xz * triS).rgb;
              tc = mix(tc, tAvg, smoothstep(70.0, 320.0, distance(vTP, cameraPosition)) * 0.85);
              diffuseColor.rgb *= tc;
            }`
          );
      }
    }

    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uLitCol; uniform vec3 uShadeCol; uniform vec3 uShadeLift; uniform float uLambert; uniform float uSideK; uniform float uTerm;'
      )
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
  mat.customProgramCacheKey = () => 'cardShade';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPull = pullU;
    sh.uniforms.uCardFlip = flipU;
    sh.uniforms.uCharTint = cardUniforms.uCharTint;
    sh.uniforms.uCharShade = cardUniforms.uCharShade;
    sh.uniforms.uCharGrad = cardUniforms.uCharGrad;
    sh.uniforms.uBodyGrad = cardUniforms.uBodyGrad;
    sh.uniforms.uSideTint = cardUniforms.uSideTint;

    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uPull; varying vec2 vCardUv;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvCardUv = uv;\n{ float d = max(length(mvPosition.xyz), 0.001); float pull = min(uPull, max(0.0, d - 0.55)); mvPosition.xyz *= (d - pull) / d; gl_Position = projectionMatrix * mvPosition; }'
      );

    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uCharTint; uniform float uCharShade; uniform float uCharGrad; uniform float uBodyGrad; uniform vec3 uSideTint; uniform float uCardFlip; varying vec2 vCardUv;'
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
          cardCol *= 1.0 + gAmt * side;
          cardCol = mix( cardCol, cardCol * uSideTint, clamp( -side, 0.0, 1.0 ) * 0.58 );
          cardCol *= mix( uCharShade, 1.0, sunVis );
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
  mat.customProgramCacheKey = () => 'waterTwoTone';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uLitCol = toneUniforms.uLitCol;
    sh.uniforms.uShadeCol = toneUniforms.uShadeCol;
    sh.uniforms.uShadeLift = toneUniforms.uShadeLift;
    sh.uniforms.uLambert = toneUniforms.uLambert;
    sh.uniforms.uSideK = toneUniforms.uSideK;
    sh.uniforms.uTerm = toneUniforms.uTerm;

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

    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWaterWP;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvWaterWP = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uLitCol; uniform vec3 uShadeCol; uniform vec3 uShadeLift; uniform float uLambert; uniform float uSideK; uniform float uTerm;
        uniform float uTime; uniform sampler2D uNearTex; uniform sampler2D uFarTex;
        uniform vec3 uWaterNear; uniform vec3 uWaterMid; uniform vec3 uWaterFar;
        uniform vec3 uWaterCrest; uniform vec3 uWaterTrough; uniform vec3 uWaterGlint;
        uniform float uScaleNear; uniform float uScaleFar;
        varying vec3 vWaterWP;`
      )
      .replace(
        '#include <map_fragment>',
        `{
          vec3 toCam = vWaterWP - cameraPosition;
          float dCam = max( length( toCam ), 0.001 );
          float dep = abs( toCam.y ) / dCam;
          float distBand = 1.0 - smoothstep( 0.06, 0.34, dep );
          vec3 baseW = mix( mix( uWaterNear, uWaterMid, smoothstep( 18.0, 90.0, dCam ) ), uWaterFar, distBand * 0.72 );
          vec2 uvN1 = vWaterWP.xz * uScaleNear + vec2( uTime * 0.035, uTime * 0.014 );
          vec2 uvN2 = vWaterWP.xz * ( uScaleNear * 0.72 ) + vec2( -uTime * 0.022, uTime * 0.019 );
          vec2 uvF1 = vWaterWP.xz * uScaleFar + vec2( uTime * 0.018, uTime * 0.008 );
          vec3 nearWave = texture2D( uNearTex, uvN1 ).rgb * 0.65 + texture2D( uNearTex, uvN2 ).rgb * 0.35;
          vec3 farWave = texture2D( uFarTex, uvF1 ).rgb;
          vec3 wave = mix( nearWave, farWave, distBand );
          float crestW = smoothstep( 0.32, 0.78, wave.r ) * ( 0.42 - 0.16 * distBand );
          float troughW = smoothstep( 0.35, 0.82, wave.g ) * ( 0.32 - 0.14 * distBand );
          float glintW = smoothstep( 0.55, 0.92, wave.b ) * ( 0.28 + 0.24 * ( 1.0 - distBand ) );
          diffuseColor.rgb = baseW;
          diffuseColor.rgb = mix( diffuseColor.rgb, uWaterTrough, troughW );
          diffuseColor.rgb = mix( diffuseColor.rgb, uWaterCrest, crestW );
          diffuseColor.rgb += uWaterGlint * glintW;
        }`
      )
      .replace('#include <lights_fragment_begin>', getPatchedLightsBeginChunk())
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${TWO_TONE_LAMBERT_OVERRIDE}`);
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

export function buildInkGradeFragmentShader(
  inkMaxSteps: number,
  inkStride: number,
  isWebGL2: boolean
): string {
  const sample0 = (tex: string, uv: string) =>
    isWebGL2 ? `textureLod(${tex}, ${uv}, 0.0)` : `texture2D(${tex}, ${uv})`;
  return `
uniform sampler2D tColor; uniform sampler2D tND; uniform vec2 texel; uniform float px;
uniform vec3 inkCol; uniform vec3 fogCol;
uniform float expo; uniform float vign; uniform float flash; uniform float inkK; uniform float encodeSRGB;
uniform float uGradeKy[7]; uniform float uGradeKm[7];
uniform vec3 uGradeSat; uniform vec3 uTintS; uniform vec3 uTintM; uniform vec3 uTintH;
uniform float uGradeAmt;
varying vec2 vUv;

vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 dec(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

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
  float ink = 0.0;
  if (dot(nc, nc) > 0.25 && zc < 450.0) {
    float w = mix(3.4, 2.2, smoothstep(1.8, 4.5, log(max(zc, 0.05)))) * px;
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
    float iC = (1.0 - smoothstep(w * 0.64 - 0.5, w * 0.64 + 0.35, bC)) * 0.78;
    ink = max(iD, iC) * (1.0 - smoothstep(150.0, 450.0, zc)) * inkK;
  }
  vec3 ic = mix(inkCol, fogCol * 0.65, 0.38 * smoothstep(55.0, 360.0, zc));
  c = mix(c, ic, ink);

  vec3 srgb = applyGradeSRGB(enc(c));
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
