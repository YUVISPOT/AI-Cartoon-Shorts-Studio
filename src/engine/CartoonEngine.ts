import * as THREE from 'three';
import type { EnvironmentBiome, ShotPlan, TimingSummary } from '../shared/types';
import { bodyFrontX, bodySideX, fxBird, fxChips, fxGlow, fxHammerProp, fxPot, fxShards, fxSmoke } from './cast';
import * as P from './paint';
import { CLINIC, LANE, ROAD, SHORT, VILLAGE, compileShotPlanFrameState, type FrameActor, type FrameFx, type FrameState, type LightPreset } from './storyCompiler';
import { groundAt, ridgeH, terrainH } from './terrain';
import { Pen, fxBlob, fxBurst, fxPuff } from './toonbase';

const NOINK = 1;
const SC = 0.00225;

interface CardEntry {
  id: string;
  DW: number;
  DH: number;
  sc: number;
  cv: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  blob: THREE.Mesh;
  key: string;
  pullU: { value: number };
  lastMirror?: number;
}

interface FxEntry {
  id: string;
  kind: FrameFx['kind'];
  cv: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  key: string;
}

interface RouteLine {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  L: number;
}

export class CartoonEngine {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private width: number;
  private height: number;
  private px: number;
  private biome: EnvironmentBiome;

  private worldMeshes: THREE.Object3D[] = [];
  private ridgeGeo: THREE.BufferGeometry | null = null;
  private rPos: Float32Array | null = null;
  private rBase: Float32Array | null = null;
  private ridgeNX = 0;
  private ridgeNZ = 0;
  private ridgeP = -1;

  private shortRoad: THREE.Mesh | null = null;
  private routeLong: RouteLine | null = null;
  private routeShort: RouteLine | null = null;
  private slab: THREE.Mesh | null = null;
  private plug: THREE.Mesh[] = [];
  private biomeWorlds = new Map<EnvironmentBiome, THREE.Group>();
  private activeBuildRoot: THREE.Group | null = null;
  private matProxy: Record<string, THREE.Material> = {};
  private clouds: THREE.Mesh[] = [];
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;

  private cards = new Map<string, CardEntry>();
  private fxCards = new Map<string, FxEntry>();
  private blobTex: THREE.CanvasTexture;
  private disposables: { dispose: () => void }[] = [];

  private rtColor: THREE.WebGLRenderTarget;
  private rtND: THREE.WebGLRenderTarget;
  private rtPost: THREE.WebGLRenderTarget;
  private ndWorld: THREE.ShaderMaterial;
  private fsScene: THREE.Scene;
  private fsCam: THREE.OrthographicCamera;
  private fsQuad: THREE.Mesh;
  private inkMat: THREE.ShaderMaterial;
  private dofMat: THREE.ShaderMaterial;

  private readonly _camR = new THREE.Vector3();
  private readonly _camU = new THREE.Vector3();
  private readonly _camF = new THREE.Vector3();
  private readonly _lightDir = new THREE.Vector3();
  private readonly _shadowC = new THREE.Vector3();

  private shotPlan: ShotPlan;
  private timing: TimingSummary | null = null;
  private contextLost = false;

  constructor(
    canvas: HTMLCanvasElement,
    shotPlan: ShotPlan,
    width = 1080,
    height = 1920,
    timing: TimingSummary | null = null
  ) {
    this.canvas = canvas;
    this.shotPlan = shotPlan;
    this.timing = timing;
    this.biome = shotPlan.biome || 'mountain_village';
    this.width = width;
    this.height = height;
    this.px = width / 1080;

    canvas.width = width;
    canvas.height = height;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = true;

    const glCtx = this.renderer.getContext();
    const dbgExt = glCtx.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = String(
      (dbgExt ? glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) : glCtx.getParameter(glCtx.RENDERER)) || ''
    ).toLowerCase();
    const isSoftwareGl =
      rendererStr.includes('swiftshader') ||
      rendererStr.includes('llvmpipe') ||
      rendererStr.includes('software');

    this.renderer.shadowMap.type = isSoftwareGl ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 3000);
    this.camera.layers.enableAll();
    this.scene.fog = new THREE.Fog(0xb8d0ec, 80, 900);

    // Toon gradient + textures
    const gradData = new Uint8Array([0, 0, 255, 255]);
    const grad = new THREE.DataTexture(gradData, 4, 1, THREE.RedFormat);
    grad.minFilter = grad.magFilter = THREE.NearestFilter;
    grad.needsUpdate = true;
    this.disposables.push(grad);

    const ctex = (c: HTMLCanvasElement, rep = true) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = isSoftwareGl ? 1 : 4;
      this.disposables.push(t);
      return t;
    };
    const toon = (opts: THREE.MeshToonMaterialParameters) => {
      const m = new THREE.MeshToonMaterial({ gradientMap: grad, ...opts });
      this.disposables.push(m);
      return m;
    };
    const triToon = (tex: THREE.CanvasTexture, scale: number, color = 0xffffff, extra: THREE.MeshToonMaterialParameters = {}) => {
      const m = toon({ color, ...extra });
      m.customProgramCacheKey = () => 'tri';
      m.onBeforeCompile = (sh) => {
        sh.uniforms.tTri = { value: tex };
        sh.uniforms.triS = { value: 1 / scale };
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
          .replace('#include <common>', '#include <common>\nuniform sampler2D tTri; uniform float triS; varying vec3 vTP; varying vec3 vTN;')
          .replace(
            '#include <map_fragment>',
            `{
              vec3 bw = pow(max(abs(vTN), vec3(1e-4)), vec3(4.0)); bw /= max(bw.x + bw.y + bw.z, 1e-5);
              vec3 tc = texture2D(tTri, vTP.zy * triS).rgb * bw.x + texture2D(tTri, vTP.xz * triS).rgb * bw.y + texture2D(tTri, vTP.xy * triS).rgb * bw.z;
              vec3 ta = textureLod(tTri, vec2(0.5), 7.0).rgb;
              tc = mix(tc, ta, smoothstep(70.0, 320.0, distance(vTP, cameraPosition)) * 0.85);
              diffuseColor.rgb *= tc;
            }`
          );
      };
      return m;
    };

    const texSize = isSoftwareGl ? 256 : 512;
    const texCache = new Map<string, THREE.CanvasTexture>();
    const lazyTex = (key: string, build: () => HTMLCanvasElement) => {
      const hit = texCache.get(key);
      if (hit) return hit;
      const t = ctex(build());
      texCache.set(key, t);
      return t;
    };

    const MAT: Record<string, THREE.Material> = {
      get rock() { return triToon(lazyTex('rock', () => P.rockTex(11, texSize)), 9); },
      get boulder() { return triToon(lazyTex('rock2', () => P.rockTex(23, texSize)), 4); },
      get grass() { return triToon(lazyTex('grass', () => P.grassTex(3, texSize)), 14); },
      get dirt() { return triToon(lazyTex('dirt', () => P.dirtTex(2, texSize)), 8); },
      get lane() { return triToon(lazyTex('dirt', () => P.dirtTex(2, texSize)), 6, 0xf2e6d6, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); },
      get mud() { return triToon(lazyTex('mud', () => P.mudTex(4, texSize)), 4); },
      get mud2() { return triToon(lazyTex('mud2', () => P.mudTex(14, texSize, '#d8a874')), 4); },
      get mudW() { return triToon(lazyTex('mudW', () => P.mudTex(24, texSize, '#e9dcc4')), 4); },
      get stone() { return triToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 4); },
      get sand() { return triToon(lazyTex('sand', () => P.dirtTex(31, texSize, '#dfb679')), 12); },
      water: toon({ color: 0x4b93c4 }),
      get tile() { return toon({ map: lazyTex('tile', () => P.tileTex(5, texSize)) }); },
      get thatch() { return toon({ map: lazyTex('thatch', () => P.thatchTex(6, texSize)) }); },
      get wood() { return triToon(lazyTex('wood', () => P.woodTex(7, texSize)), 2); },
      get leaf() { return triToon(lazyTex('leaf', () => P.leafTex(8, texSize)), 3); },
      get leaf2() { return triToon(lazyTex('leaf2', () => P.leafTex(18, texSize, '#4f7a34')), 3); },
      palm: toon({ color: 0x5f9a3e }),
      get trunk() { return triToon(lazyTex('wood', () => P.woodTex(7, texSize)), 1.5, 0x9a8070); },
      door: toon({ color: 0x3a2618 }),
      dark: toon({ color: 0x2a1f1a }),
      get hay() { return triToon(lazyTex('thatch', () => P.thatchTex(6, texSize)), 2.5); },
      get white() { return triToon(lazyTex('mudW', () => P.mudTex(24, texSize, '#e9dcc4')), 3, 0xffffff); },
      hill: toon({ color: 0x8c8fa8 }),
      hill2: toon({ color: 0x9a9db4 }),
      get mustard() { return triToon(lazyTex('mustard', () => P.grassTex(41, texSize, '#d9b93c')), 10); },
      get paddy() { return triToon(lazyTex('paddy', () => P.grassTex(42, texSize, '#7fa84a')), 10); },
      metal: toon({ color: 0x7b8594 }),
      copper: toon({ color: 0xd08944 }),
    };
    // Cache material getters once accessed so each biome reuses one Material instance per key
    const matProxy: Record<string, THREE.Material> = {};
    for (const k of Object.keys(MAT)) {
      Object.defineProperty(matProxy, k, {
        enumerable: true,
        get: () => {
          const cached = texCache.get(`_mat_${k}`) as unknown as THREE.Material | undefined;
          if (cached) return cached;
          const m = MAT[k];
          texCache.set(`_mat_${k}`, m as unknown as THREE.CanvasTexture);
          return m;
        },
      });
    }
    this.matProxy = matProxy;

    const initialBiomes = new Set<EnvironmentBiome>([this.biome]);
    for (const s of shotPlan.shots || []) {
      if (s.environment) initialBiomes.add(s.environment);
    }
    for (const b of initialBiomes) {
      this.ensureBiomeWorld(b);
    }
    this.setActiveBiome(this.biome);

    // Sky + Clouds
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color() },
        mid: { value: new THREE.Color() },
        hor: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3() },
        sunCol: { value: new THREE.Color() },
        sunSize: { value: 0 },
      },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 hor; uniform vec3 sunDir; uniform vec3 sunCol; uniform float sunSize; varying vec3 vD;
      void main(){ float h = clamp(vD.y, 0.0, 1.0); vec3 c = mix(mix(hor, mid, smoothstep(0.0, 0.22, h)), top, smoothstep(0.18, 0.85, h));
        float s = max(dot(normalize(vD), sunDir), 0.0); c += sunCol * (pow(max(s, 1e-4), 12.0) * 0.35 + smoothstep(1.0 - sunSize, 1.0 - sunSize * 0.7, s) * 2.0);
        gl_FragColor = vec4(c, 1.0); }`,
    });
    this.disposables.push(this.skyMat);
    const skyGeo = new THREE.SphereGeometry(2000, 32, 16);
    this.disposables.push(skyGeo);
    this.sky = new THREE.Mesh(skyGeo, this.skyMat);
    this.sky.layers.set(NOINK);
    this.sky.renderOrder = -1;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    const cloudGeo = new THREE.PlaneGeometry(1, 0.5);
    this.disposables.push(cloudGeo);
    for (let i = 0; i < 10; i++) {
      const t = ctex(P.cloudCanvas(i + 3), false);
      const cm = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, fog: false });
      this.disposables.push(cm);
      const m = new THREE.Mesh(cloudGeo, cm);
      const a = (i / 10) * Math.PI * 2 + 0.3;
      const r = 850 + (i % 3) * 120;
      m.userData.base = [Math.cos(a) * r, 160 + (i % 4) * 45, Math.sin(a) * r - 100];
      m.scale.setScalar(260 + (i % 3) * 90);
      m.layers.set(NOINK);
      this.scene.add(m);
      this.clouds.push(m);
    }

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    const shadowRes = isSoftwareGl ? 1024 : 2048;
    this.sun.shadow.mapSize.set(shadowRes, shadowRes);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    const blobCanvas = document.createElement('canvas');
    blobCanvas.width = blobCanvas.height = 128;
    const bgCtx = blobCanvas.getContext('2d')!;
    fxBlob(new Pen(bgCtx), '#7d7f96');
    this.blobTex = ctex(blobCanvas, false);

    // 4-Pass post pipeline (HalfFloat ND buffer + 0x MSAA + tuned taps on CPU SwiftShader)
    const msaa = !isSoftwareGl && this.renderer.capabilities.isWebGL2 ? 4 : 0;
    this.rtColor = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: msaa });
    this.rtND = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.rtPost = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
    this.disposables.push(this.rtColor, this.rtND, this.rtPost);

    this.ndWorld = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: `varying vec3 vN; varying float vZ;
      void main(){
        vec3 n = normal;
        vec4 wp = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          n = mat3(instanceMatrix) * n;
          wp = instanceMatrix * wp;
        #endif
        vN = normalize(normalMatrix * n);
        vec4 mv = modelViewMatrix * wp;
        vZ = min(-mv.z, 3500.0);
        gl_Position = projectionMatrix * mv;
      }`,
      fragmentShader: 'varying vec3 vN; varying float vZ; void main(){ float nl = length(vN); vec3 n = (nl > 1e-4 ? vN / nl : vec3(0.0, 0.0, 1.0)) * (gl_FrontFacing ? 1.0 : -1.0); gl_FragColor = vec4(n, vZ); }',
    });
    this.disposables.push(this.ndWorld);

    const FSV = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    this.fsScene = new THREE.Scene();
    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const fsGeo = new THREE.PlaneGeometry(2, 2);
    this.disposables.push(fsGeo);
    this.fsQuad = new THREE.Mesh(fsGeo);
    this.fsQuad.frustumCulled = false;
    this.fsScene.add(this.fsQuad);

    const inkMaxSteps = isSoftwareGl ? 3 : 6;
    const inkStride = isSoftwareGl ? 1.35 : 1.0;
    const dofTaps = isSoftwareGl ? 10 : 32;

    this.inkMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: this.rtColor.texture },
        tND: { value: this.rtND.texture },
        texel: { value: new THREE.Vector2(1 / width, 1 / height) },
        px: { value: this.px },
        inkCol: { value: new THREE.Color(0x0b0a0c) },
        fogCol: { value: new THREE.Color() },
        sat: { value: 1.08 },
        expo: { value: 1 },
        lift: { value: new THREE.Vector3(0.02, 0.025, 0.05) },
        gain: { value: new THREE.Vector3(1, 1, 1) },
        vign: { value: 0.18 },
        flash: { value: 0 },
        inkK: { value: 1 },
      },
      vertexShader: FSV,
      fragmentShader: `uniform sampler2D tColor; uniform sampler2D tND; uniform vec2 texel; uniform float px; uniform vec3 inkCol; uniform vec3 fogCol;
      uniform float sat; uniform float expo; uniform vec3 lift; uniform vec3 gain; uniform float vign; uniform float flash; uniform float inkK; varying vec2 vUv;
      vec3 shoulder(vec3 x){ return mix(x, 0.78 + 0.3 * (1.0 - exp(-(x - 0.78) / 0.3)), step(0.78, x)); }
      void main(){
        vec3 c = max(texture2D(tColor, vUv).rgb * expo, vec3(0.0));
        vec4 nd = texture2D(tND, vUv); float zc = (nd.a > 0.0 && nd.a < 1e6) ? nd.a : 1e5; vec3 nc = nd.xyz;
        float ink = 0.0;
        if (dot(nc, nc) > 0.25 && zc < 4000.0) {
          float w = mix(4.5, 3.0, smoothstep(1.8, 4.5, log(max(zc, 0.05)))) * px;
          float bD = 99.0, bC = 99.0;
          for (int d = 0; d < 4; d++) {
            vec2 st = d == 0 ? vec2(1.0, 0.0) : d == 1 ? vec2(0.0, 1.0) : d == 2 ? vec2(0.7071, 0.7071) : vec2(0.7071, -0.7071);
            for (int s = 1; s <= ${inkMaxSteps}; s++) {
              float fs = float(s) * ${inkStride.toFixed(2)};
              float fl = fs * (d > 1 ? 1.4142 : 1.0);
              if (fl > w + 1.0) break;
              vec2 o = st * texel * fs;
              vec4 a = texture2D(tND, clamp(vUv + o, vec2(0.0), vec2(1.0)));
              vec4 b = texture2D(tND, clamp(vUv - o, vec2(0.0), vec2(1.0)));
              if (!(a.a > 0.0 && a.a < 1e5)) a.a = 1e4;
              if (!(b.a > 0.0 && b.a < 1e5)) b.a = 1e4;
              float k = 2.0 - zc / a.a - zc / b.a;
              if (k > 0.02) bD = min(bD, fl);
              if (dot(a.xyz, a.xyz) > 0.25 && abs(a.a - zc) < zc * 0.03 && dot(a.xyz, nc) < 0.7) bC = min(bC, fl);
              if (dot(b.xyz, b.xyz) > 0.25 && abs(b.a - zc) < zc * 0.03 && dot(b.xyz, nc) < 0.7) bC = min(bC, fl);
            }
          }
          float iD = 1.0 - smoothstep(w - 0.6, w + 0.4, bD);
          float iC = (1.0 - smoothstep(w * 0.7 - 0.6, w * 0.7 + 0.4, bC)) * 0.85;
          ink = max(iD, iC) * (1.0 - smoothstep(170.0, 560.0, zc)) * inkK;
        }
        vec3 ic = mix(inkCol, fogCol * 0.55, 0.3 * smoothstep(60.0, 400.0, zc));
        c = mix(c, ic, ink);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, sat);
        c = c * gain + lift * (1.0 - clamp(c, 0.0, 1.0));
        c = shoulder(c);
        vec2 q = (vUv - 0.5) * vec2(0.75, 1.0);
        c *= 1.0 - vign * smoothstep(0.25, 0.75, length(q));
        c = mix(c, vec3(1.0), flash);
        gl_FragColor = vec4(c, 1.0);
      }`,
    });

    this.dofMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: this.rtPost.texture },
        tND: { value: this.rtND.texture },
        texel: { value: new THREE.Vector2(1 / width, 1 / height) },
        focus: { value: 10 },
        cInf: { value: 0 },
        cMax: { value: 18 },
      },
      vertexShader: FSV,
      fragmentShader: `uniform sampler2D tColor; uniform sampler2D tND; uniform vec2 texel; uniform float focus; uniform float cInf; uniform float cMax; varying vec2 vUv;
      float coc(float z){ z = (z > 0.0 && z < 1e6) ? z : 1e4; return min(cMax, cInf * abs(1.0 - focus / max(z, 0.05))); }
      vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      void main(){
        vec3 c0 = texture2D(tColor, vUv).rgb;
        float cc = coc(texture2D(tND, vUv).a);
        if (cInf < 0.4 || cc < 0.8) { gl_FragColor = vec4(enc(c0), 1.0); return; }
        vec3 acc = c0; float ws = 1.0;
        for (int i = 0; i < ${dofTaps}; i++) {
          float fi = float(i) + 0.5, r = sqrt(fi / ${dofTaps}.0) * cc, a = fi * 2.39996;
          vec2 uv = clamp(vUv + vec2(cos(a), sin(a)) * r * texel, vec2(0.0), vec2(1.0));
          float cq = coc(texture2D(tND, uv).a);
          float w = clamp(cq - r + 1.0, 0.0, 1.0);
          acc += texture2D(tColor, uv).rgb * w; ws += w;
        }
        gl_FragColor = vec4(enc(acc / max(ws, 1e-4)), 1.0);
      }`,
    });
    this.disposables.push(this.inkMat, this.dofMat);
  }

  updateShotPlan(shotPlan: ShotPlan) {
    this.shotPlan = shotPlan;
    const needed = new Set<EnvironmentBiome>([shotPlan.biome || this.biome]);
    for (const s of shotPlan.shots || []) {
      if (s.environment) needed.add(s.environment);
    }
    for (const b of needed) {
      this.ensureBiomeWorld(b);
    }
  }

  private ensureBiomeWorld(biome: EnvironmentBiome) {
    if (this.biomeWorlds.has(biome)) return;
    const root = new THREE.Group();
    root.visible = false;
    this.scene.add(root);
    this.biomeWorlds.set(biome, root);
    this.activeBuildRoot = root;
    try {
      this.buildBiomeWorld(biome, this.matProxy, root);
    } finally {
      this.activeBuildRoot = null;
    }
  }

  private setActiveBiome(biome: EnvironmentBiome) {
    this.ensureBiomeWorld(biome);
    this.biome = biome;
    for (const [b, g] of this.biomeWorlds) {
      g.visible = b === biome;
    }
  }

  setSize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.px = width / 1080;
    this.canvas.width = width;
    this.canvas.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.rtColor.setSize(width, height);
    this.rtND.setSize(width, height);
    this.rtPost.setSize(width, height);
    this.inkMat.uniforms.texel.value.set(1 / width, 1 / height);
    this.inkMat.uniforms.px.value = this.px;
    this.dofMat.uniforms.texel.value.set(1 / width, 1 / height);
  }

  private addW = (mesh: THREE.Object3D, cast = true, recv = true) => {
    mesh.castShadow = cast;
    mesh.receiveShadow = recv;
    mesh.layers.set(0);
    mesh.userData.isWorld = true;
    (this.activeBuildRoot || this.scene).add(mesh);
    this.worldMeshes.push(mesh);
    return mesh;
  };

  private addInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrices: THREE.Matrix4[],
    cast = true,
    recv = true
  ) {
    if (!matrices.length) return null;
    this.disposables.push(geo);
    const im = new THREE.InstancedMesh(geo, mat, matrices.length);
    for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, matrices[i]);
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    return this.addW(im, cast, recv);
  }

  private buildBiomeWorld(biome: EnvironmentBiome, MAT: Record<string, THREE.Material>, root: THREE.Group) {
    const rnd = P.rng(77);

    // Ground plane tailored to biome
    const groundMat = biome === 'desert_dunes' ? MAT.sand : biome === 'town_square' || biome === 'lab_workshop' ? MAT.stone : MAT.grass;
    const gPlane = new THREE.PlaneGeometry(2400, 2400, 1, 1);
    gPlane.rotateX(-Math.PI / 2);
    this.disposables.push(gPlane);
    const gMesh = new THREE.Mesh(gPlane, groundMat);
    if (biome === 'desert_dunes') gMesh.position.y = -0.35;
    this.addW(gMesh, false, true);

    const blobTree = (x: number, z: number, s: number, mat: THREE.Material = MAT.leaf, trunkH = 0) => {
      const y0 = groundAt(x, z, 0, biome);
      const g = new THREE.Group();
      if (trunkH) {
        const t = new THREE.Mesh(new THREE.CylinderGeometry(0.12 * s, 0.2 * s, trunkH, 7), MAT.trunk);
        t.position.y = trunkH / 2;
        g.add(t);
      }
      const n = trunkH ? 5 : 2 + ((rnd() * 2) | 0);
      for (let i = 0; i < n; i++) {
        const b = new THREE.Mesh(new THREE.IcosahedronGeometry(s * (0.55 + rnd() * 0.35), 1), mat);
        b.position.set((rnd() - 0.5) * s * 1.2, trunkH + s * (0.3 + rnd() * 0.5), (rnd() - 0.5) * s * 1.2);
        b.scale.y = 0.75;
        g.add(b);
      }
      g.position.set(x, y0, z);
      g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = o.receiveShadow = true;
          o.userData.isWorld = true;
          this.worldMeshes.push(o);
        }
      });
      root.add(g);
      return g;
    };

    const palm = (x: number, z: number, h = 9) => {
      const y0 = groundAt(x, z, 0, biome);
      const g = new THREE.Group();
      const lean = (rnd() - 0.5) * 0.25;
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.3, h, 7, 4), MAT.trunk);
      t.position.y = h / 2;
      t.rotation.z = lean;
      g.add(t);
      const top = new THREE.Vector3(-Math.sin(lean) * h, Math.cos(lean) * h, 0);
      const cr = new THREE.Mesh(new THREE.IcosahedronGeometry(0.6, 0), MAT.palm);
      cr.position.copy(top);
      g.add(cr);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        const f = new THREE.Mesh(new THREE.ConeGeometry(0.9, 3.2, 4), MAT.palm);
        f.scale.set(1, 1, 0.18);
        f.position.copy(top).add(new THREE.Vector3(Math.cos(a) * 1.3, 0.2, Math.sin(a) * 1.3));
        f.rotation.set(0, -a, 0);
        f.rotateZ(-Math.PI / 2 - 0.35);
        g.add(f);
      }
      g.position.set(x, y0, z);
      g.rotation.y = rnd() * 6;
      g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = o.receiveShadow = true;
          o.userData.isWorld = true;
          this.worldMeshes.push(o);
        }
      });
      root.add(g);
    };

    const roofGeo = (w: number, d: number, rise: number, over: number) => {
      const hw = w / 2 + over;
      const hd = d / 2 + over;
      const g = new THREE.BufferGeometry();
      const v = [-hw, 0, hd, hw, 0, hd, hw, rise, 0, -hw, rise, 0, -hw, rise, 0, hw, rise, 0, hw, 0, -hd, -hw, 0, -hd];
      const uv = [0, 0, w / 2.2, 0, w / 2.2, hd / 1.6, 0, hd / 1.6, 0, hd / 1.6, w / 2.2, hd / 1.6, w / 2.2, 0, 0, 0];
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
      g.computeVertexNormals();
      return g;
    };

    const house = (x: number, z: number, w: number, d: number, hgt: number, rot: number, kind = 0) => {
      const g = new THREE.Group();
      const y0 = groundAt(x, z, 0, biome);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, hgt, d), [MAT.mud, MAT.mud2, MAT.mudW][kind % 3]);
      wall.position.y = hgt / 2;
      g.add(wall);
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.35, d + 0.3), MAT.dirt);
      plinth.position.y = 0.17;
      g.add(plinth);
      const rise = 1.4 + 0.2 * w;
      const over = 0.45;
      const rMat = kind % 2 ? MAT.thatch : MAT.tile;
      const roof = new THREE.Mesh(roofGeo(w, d, rise, over), rMat);
      roof.position.y = hgt;
      (roof.material as THREE.Material).side = THREE.DoubleSide;
      g.add(roof);
      const gab = new THREE.Mesh(
        new THREE.ExtrudeGeometry(
          new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(0, (rise * (d / 2)) / (d / 2 + over) - 0.02)]),
          { depth: w - 0.02, bevelEnabled: false }
        ),
        [MAT.mud, MAT.mud2, MAT.mudW][kind % 3]
      );
      gab.rotation.y = Math.PI / 2;
      gab.position.set(-w / 2 + 0.01, hgt, 0);
      g.add(gab);
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.8, 0.08), MAT.door);
      door.position.set(w * 0.15, 0.95, d / 2 + 0.02);
      g.add(door);
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.55, 0.08), MAT.dark);
      win.position.set(-w * 0.25, hgt * 0.62, d / 2 + 0.02);
      g.add(win);
      g.position.set(x, y0, z);
      g.rotation.y = rot;
      g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = o.receiveShadow = true;
          o.userData.isWorld = true;
          this.worldMeshes.push(o);
        }
      });
      root.add(g);
      return g;
    };

    const ribbon = (pts: [number, number][], w: number, mat: THREE.Material, lift = 0.025) => {
      const curve = new THREE.CatmullRomCurve3(pts.map((pt) => new THREE.Vector3(pt[0], 0, pt[1])));
      const L = curve.getLength();
      const n = Math.max(8, Math.round(L / 1.5));
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const pt = curve.getPointAt(t);
        const d = curve.getTangentAt(t);
        const nx = -d.z;
        const nz = d.x;
        const edgeLift = i === 0 || i === n ? -0.02 : lift;
        for (const s of [-1, 1]) {
          const x = pt.x + (nx * s * w) / 2;
          const z = pt.z + (nz * s * w) / 2;
          pos.push(x, groundAt(x, z, 1, biome) + edgeLift, z);
          uv.push(s * 0.5, (t * L) / w);
        }
        if (i < n) {
          const a = i * 2;
          // Winding order facing +Y upward
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      this.disposables.push(g);
      return this.addW(new THREE.Mesh(g, mat), false, true) as THREE.Mesh;
    };

    const routeLine = (pts: [number, number][], color: string, w: number): RouteLine => {
      const curve = new THREE.CatmullRomCurve3(pts.map((pt) => new THREE.Vector3(pt[0], 0, pt[1])));
      const L = curve.getLength();
      const n = Math.round(L / 1.2);
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const pt = curve.getPointAt(t);
        const d = curve.getTangentAt(t);
        const nx = -d.z;
        const nz = d.x;
        for (const s of [-1, 1]) {
          const x = pt.x + (nx * s * w) / 2;
          const z = pt.z + (nz * s * w) / 2;
          pos.push(x, groundAt(x, z, 1, biome) + 0.35, z);
          uv.push(s * 0.5, t * L);
        }
        if (i < n) {
          const a = i * 2;
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          col: { value: new THREE.Color(color).convertSRGBToLinear() },
          reveal: { value: 0 },
          alpha: { value: 1 },
          dash: { value: 12 },
        },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `uniform vec3 col; uniform float reveal; uniform float alpha; uniform float dash; varying vec2 vUv;
          void main(){ if (vUv.y > reveal) discard; if (fract(vUv.y / dash) > 0.62) discard;
            vec3 c = mix(col, vec3(0.012), step(0.36, abs(vUv.x))); gl_FragColor = vec4(c, alpha); }`,
      });
      this.disposables.push(g, mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.layers.set(NOINK);
      mesh.renderOrder = 2;
      mesh.visible = false;
      root.add(mesh);
      return { mesh, mat, L };
    };

    // Instanced distant horizon hills common to outdoor biomes
    if (biome !== 'lab_workshop') {
      const hillGeo = new THREE.SphereGeometry(1, 14, 9);
      const mats1: THREE.Matrix4[] = [];
      const mats2: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + rnd() * 0.3;
        const r = 700 + rnd() * 350;
        dummy.position.set(Math.cos(a) * r, -10, Math.sin(a) * r - 150);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(120 + rnd() * 160, 40 + rnd() * 70, 80 + rnd() * 80);
        dummy.updateMatrix();
        (i % 2 ? mats1 : mats2).push(dummy.matrix.clone());
      }
      this.addInstanced(hillGeo, MAT.hill, mats1, false, false);
      this.addInstanced(hillGeo, MAT.hill2, mats2, false, false);
    }

    if (biome === 'mountain_village') {
      const xs: number[] = [];
      const zs: number[] = [];
      {
        let x = -620;
        while (x < 330) {
          xs.push(x);
          const a = Math.abs(x);
          x += a < 7 ? 0.25 : a < 22 ? 0.7 : a < 70 ? 2 : 5;
        }
        xs.push(330);
      }
      {
        let z = -62;
        while (z < 62) {
          zs.push(z);
          const a = Math.abs(z);
          z += a < 30 ? 0.45 : 1.6;
        }
        zs.push(62);
      }
      this.ridgeNX = xs.length;
      this.ridgeNZ = zs.length;
      this.ridgeGeo = new THREE.BufferGeometry();
      this.rPos = new Float32Array(this.ridgeNX * this.ridgeNZ * 3);
      this.rBase = new Float32Array(this.ridgeNX * this.ridgeNZ);
      for (let j = 0; j < this.ridgeNZ; j++) {
        for (let i = 0; i < this.ridgeNX; i++) {
          const k = j * this.ridgeNX + i;
          this.rPos[k * 3] = xs[i];
          this.rPos[k * 3 + 2] = zs[j];
          this.rBase[k] = ridgeH(xs[i], zs[j]);
        }
      }
      const idx: number[] = [];
      for (let j = 0; j < this.ridgeNZ - 1; j++) {
        for (let i = 0; i < this.ridgeNX - 1; i++) {
          const a = j * this.ridgeNX + i;
          const b = a + 1;
          const c = a + this.ridgeNX;
          const d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
      this.ridgeGeo.setIndex(idx);
      this.ridgeGeo.setAttribute('position', new THREE.BufferAttribute(this.rPos, 3));
      this.disposables.push(this.ridgeGeo);
      this.setProgress(0);
      this.addW(new THREE.Mesh(this.ridgeGeo, MAT.rock), true, true);

      const bGeo = new THREE.DodecahedronGeometry(1, 0);
      this.disposables.push(bGeo);
      const dummy = new THREE.Object3D();
      const boulderMats: THREE.Matrix4[] = [];
      for (let i = 0; i < 260; i++) {
        const x = -260 + rnd() * 500;
        const z = (rnd() - 0.5) * 70;
        if (Math.abs(x) < 12) continue;
        const h = ridgeH(x, z) - 0.35;
        if (h < 0.3 && (rnd() < 0.7 || Math.abs(z) > 30)) continue;
        const s = 0.6 + rnd() * rnd() * 3.2;
        dummy.scale.set(s * (0.8 + rnd() * 0.6), s * (0.5 + rnd() * 0.4), s * (0.8 + rnd() * 0.6));
        dummy.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
        dummy.position.set(x, Math.max(0, h) + s * 0.15, z);
        dummy.updateMatrix();
        boulderMats.push(dummy.matrix.clone());
      }
      this.addInstanced(bGeo, MAT.boulder, boulderMats, true, true);

      // Batch all background shrub trees into 2 InstancedMeshes (MAT.leaf / MAT.leaf2)
      const shrubGeo = new THREE.IcosahedronGeometry(1, 1);
      const leafMats1: THREE.Matrix4[] = [];
      const leafMats2: THREE.Matrix4[] = [];
      for (let i = 0; i < 140; i++) {
        const x = -300 + rnd() * 560;
        const z = (rnd() - 0.5) * 60;
        if (Math.abs(x) < 10 && Math.abs(z) < 30) continue;
        if (ridgeH(x, z) < 1.5) continue;
        const s = 0.6 + rnd() * 0.9;
        const y0 = groundAt(x, z, 0, biome);
        const isLeaf1 = rnd() < 0.5;
        const n = 2 + ((rnd() * 2) | 0);
        for (let b = 0; b < n; b++) {
          const bs = s * (0.55 + rnd() * 0.35);
          dummy.position.set(x + (rnd() - 0.5) * s * 1.2, y0 + s * (0.3 + rnd() * 0.5), z + (rnd() - 0.5) * s * 1.2);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(bs, bs * 0.75, bs);
          dummy.updateMatrix();
          (isLeaf1 ? leafMats1 : leafMats2).push(dummy.matrix.clone());
        }
      }
      this.addInstanced(shrubGeo, MAT.leaf, leafMats1, true, true);
      this.addInstanced(shrubGeo, MAT.leaf2, leafMats2, true, true);

      for (const h of VILLAGE.houses) house(h[0], h[1], h[2], h[3], h[4], h[5], h[6]);
      for (const t of VILLAGE.palms) palm(t[0], t[1], t[2]);
      for (const t of VILLAGE.trees) blobTree(t[0], t[1], t[2], MAT.leaf, t[3]);
      for (const [hx, hz, hs] of VILLAGE.hay) {
        const g = new THREE.Group();
        const b = new THREE.Mesh(new THREE.CylinderGeometry(1.3 * hs, 1.4 * hs, 1.4 * hs, 10), MAT.hay);
        b.position.y = 0.7 * hs;
        g.add(b);
        const c = new THREE.Mesh(new THREE.ConeGeometry(1.45 * hs, 1.6 * hs, 10), MAT.hay);
        c.position.y = 2.2 * hs;
        g.add(c);
        g.position.set(hx, groundAt(hx, hz, 0, biome), hz);
        g.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            o.castShadow = o.receiveShadow = true;
            o.userData.isWorld = true;
            this.worldMeshes.push(o);
          }
        });
        root.add(g);
      }
      for (const fl of VILLAGE.fields) {
        const g = new THREE.PlaneGeometry(fl[2], fl[3]);
        g.rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(g, fl[4] ? MAT.mustard : MAT.paddy);
        m.position.set(fl[0], 0.04, fl[1]);
        m.rotation.y = fl[5] || 0;
        this.addW(m, false, true);
      }

      ribbon(ROAD, 8, MAT.lane, 0.08);
      ribbon(LANE, 4.5, MAT.lane);
      this.routeLong = routeLine(ROAD, '#e8382e', 5.5);
      this.routeShort = routeLine(SHORT, '#3fd15a', 5.5);
      this.shortRoad = ribbon(SHORT, 3.6, MAT.lane);

      // Clinic
      const clinic = new THREE.Group();
      const cb = new THREE.Mesh(new THREE.BoxGeometry(7, 3.4, 5), MAT.white);
      cb.position.y = 1.7;
      clinic.add(cb);
      const par = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.5, 5.4), MAT.white);
      par.position.y = 3.6;
      clinic.add(par);
      const cd = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.1, 0.1), MAT.door);
      cd.position.set(0, 1.05, 2.53);
      clinic.add(cd);
      for (const s of [-1, 1]) {
        const w = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.8, 0.1), new THREE.MeshBasicMaterial({ color: 0xffc56a }));
        w.position.set(s * 2.3, 1.9, 2.53);
        clinic.add(w);
      }
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff0b0 }));
      lamp.position.set(0.9, 2.4, 2.75);
      clinic.add(lamp);
      clinic.position.set(CLINIC[0], 0, CLINIC[1]);
      clinic.rotation.y = CLINIC[2];
      clinic.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = o.receiveShadow = true;
          o.userData.isWorld = true;
          this.worldMeshes.push(o);
        }
      });
      root.add(clinic);
      blobTree(CLINIC[0] - 7, CLINIC[1] - 2, 2.2, MAT.leaf, 2.5);

      this.slab = new THREE.Mesh(bGeo, MAT.boulder);
      this.slab.scale.set(3.4, 1.6, 2.6);
      this.addW(this.slab);
      this.slab.visible = false;

      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 5; i++) {
          const m = new THREE.Mesh(bGeo, MAT.boulder);
          const s = 1.15 + rnd() * 0.5;
          m.scale.set(s, s * 0.9, s * 0.8);
          m.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
          m.userData.home = [(i - 2) * 1.75 + (rnd() - 0.5) * 0.4, 0.9 + j * 1.55 + (rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.8];
          m.userData.vel = [(i - 2) * 1.6 + (rnd() - 0.5) * 2, 4 + rnd() * 5, -(9 + rnd() * 9)];
          m.userData.spin = [(rnd() - 0.5) * 9, (rnd() - 0.5) * 9, (rnd() - 0.5) * 9];
          m.userData.rot0 = [m.rotation.x, m.rotation.y, m.rotation.z];
          this.addW(m);
          m.visible = false;
          this.plug.push(m);
        }
      }
    } else if (biome === 'town_square') {
      ribbon([[0, 60], [0, -40]], 7, MAT.lane, 0.014);
      ribbon([[-50, 8], [50, 8]], 7, MAT.lane, 0.022);
      const fountainBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.6, 0.7, 16), MAT.stone);
      fountainBase.position.set(0, 0.35, 8);
      this.addW(fountainBase);
      const fountainPool = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.7, 0.72, 16), MAT.water);
      fountainPool.position.set(0, 0.38, 8);
      this.addW(fountainPool, false, true);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.55, 2.2, 12), MAT.stone);
      col.position.set(0, 1.3, 8);
      this.addW(col);

      for (const [x, z, rot, k] of [
        [-11, 24, Math.PI / 2, 0],
        [-12, 10, Math.PI / 2, 1],
        [-11, -6, Math.PI / 2, 2],
        [11, 22, -Math.PI / 2, 1],
        [12, 6, -Math.PI / 2, 0],
        [11, -8, -Math.PI / 2, 2],
        [-6, -20, 0, 0],
        [6, -20, 0, 1],
      ] as [number, number, number, number][]) {
        house(x, z, 6.2, 4.8, 3.6 + (k % 2) * 0.8, rot, k);
      }
      const postGeo = new THREE.CylinderGeometry(0.08, 0.12, 3.2, 8);
      const globeGeo = new THREE.SphereGeometry(0.24, 10, 8);
      const globeMat = new THREE.MeshBasicMaterial({ color: 0xffe4a0 });
      this.disposables.push(globeGeo, globeMat);
      const dummy = new THREE.Object3D();
      const postMats: THREE.Matrix4[] = [];
      for (const [lx, lz] of [[-6.8, 16], [6.8, 16], [-6.8, 0], [6.8, 0], [-6.8, 30], [6.8, 30]]) {
        dummy.position.set(lx, 1.6, lz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postMats.push(dummy.matrix.clone());
        const globe = new THREE.Mesh(globeGeo, globeMat);
        globe.position.set(lx, 3.3, lz);
        root.add(globe);
      }
      this.addInstanced(postGeo, MAT.metal, postMats, true, true);
      for (const [tx, tz] of [[-16, 18], [16, 18], [-15, -16], [15, -16]]) blobTree(tx, tz, 2.2, MAT.leaf, 2.4);
    } else if (biome === 'bridge_river') {
      const river = new THREE.Mesh(new THREE.PlaneGeometry(600, 26), MAT.water);
      river.rotation.x = -Math.PI / 2;
      river.position.set(0, 0.05, 0);
      this.addW(river, false, true);

      const deck = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.45, 34), MAT.wood);
      deck.position.set(0, 1.5, 0);
      this.addW(deck);
      const pierGeo = new THREE.CylinderGeometry(0.32, 0.38, 3.2, 10);
      const dummy = new THREE.Object3D();
      const pierMats: THREE.Matrix4[] = [];
      for (const pz of [-12, -4, 4, 12]) {
        for (const px of [-2.3, 2.3]) {
          dummy.position.set(px, 1.2, pz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          pierMats.push(dummy.matrix.clone());
        }
      }
      this.addInstanced(pierGeo, MAT.stone, pierMats, true, true);
      for (const px of [-2.55, 2.55]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 34), MAT.wood);
        rail.position.set(px, 2.45, 0);
        this.addW(rail);
      }
      ribbon([[0, 60], [0, 17]], 5.2, MAT.lane, 0.06);
      ribbon([[0, -17], [0, -60]], 5.2, MAT.lane, 0.06);
      for (const [tx, tz] of [[-10, 22], [10, 24], [-12, -22], [11, -24], [-24, 20], [22, -20]]) {
        blobTree(tx, tz, 2.4, MAT.leaf, 2.6);
      }
      house(-12, 32, 5.5, 4.4, 3.2, Math.PI / 2, 0);
      house(12, -32, 5.5, 4.4, 3.2, -Math.PI / 2, 1);
    } else if (biome === 'castle_cliff') {
      ribbon([[0, 50], [0, -10]], 6, MAT.stone, 0.04);
      const keep = new THREE.Mesh(new THREE.BoxGeometry(14, 14, 10), MAT.stone);
      keep.position.set(0, 7, -24);
      this.addW(keep);
      for (const sx of [-8.5, 8.5]) {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.9, 17, 12), MAT.stone);
        tower.position.set(sx, 8.5, -20);
        this.addW(tower);
        const spire = new THREE.Mesh(new THREE.ConeGeometry(3.1, 4.5, 12), MAT.tile);
        spire.position.set(sx, 19.2, -20);
        this.addW(spire);
      }
      const gate = new THREE.Mesh(new THREE.BoxGeometry(3.4, 4.8, 0.6), MAT.door);
      gate.position.set(0, 2.4, -18.9);
      this.addW(gate);
      const dummy = new THREE.Object3D();
      const merlonGeo = new THREE.BoxGeometry(1.1, 1.3, 0.8);
      const merlonMats: THREE.Matrix4[] = [];
      for (let i = -3; i <= 3; i++) {
        dummy.position.set(i * 2.1, 14.6, -19.2);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        merlonMats.push(dummy.matrix.clone());
      }
      this.addInstanced(merlonGeo, MAT.stone, merlonMats, true, true);

      const bGeo = new THREE.DodecahedronGeometry(1, 0);
      const boulderMats: THREE.Matrix4[] = [];
      for (let i = 0; i < 40; i++) {
        const x = (rnd() - 0.5) * 90;
        const z = (rnd() - 0.5) * 80;
        if (Math.abs(x) < 12 && z > -16) continue;
        const s = 1.2 + rnd() * 2.5;
        dummy.position.set(x, s * 0.3, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(s, s * 0.7, s);
        dummy.updateMatrix();
        boulderMats.push(dummy.matrix.clone());
      }
      this.addInstanced(bGeo, MAT.boulder, boulderMats, true, true);
    } else if (biome === 'desert_dunes') {
      const dGeo = new THREE.PlaneGeometry(400, 400, 96, 96);
      dGeo.rotateX(-Math.PI / 2);
      const posAttr = dGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const z = posAttr.getZ(i);
        const edge = Math.max(Math.abs(x), Math.abs(z));
        const rimDrop = edge > 175 ? ((edge - 175) / 25) * 0.35 : 0;
        posAttr.setY(i, groundAt(x, z, 0, 'desert_dunes') - rimDrop);
      }
      dGeo.computeVertexNormals();
      this.disposables.push(dGeo);
      this.addW(new THREE.Mesh(dGeo, MAT.sand), true, true);
      for (const [px, pz, ph] of [[-12, 18, 9], [14, 14, 10], [-18, -10, 8], [16, -14, 9.5]]) palm(px, pz, ph);
      for (const [rx, rz] of [[-6, -6], [6, -6], [-9, 4], [9, 4]]) {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.7, 4.5 + rnd() * 2, 10), MAT.mud2);
        pillar.position.set(rx, groundAt(rx, rz, 0, 'desert_dunes') + 2, rz);
        this.addW(pillar);
      }
    } else if (biome === 'lab_workshop') {
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(36, 12, 0.8), MAT.mudW);
      backWall.position.set(0, 6, -12);
      this.addW(backWall);
      for (const sx of [-16, 16]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.8, 12, 36), MAT.mudW);
        sideWall.position.set(sx, 6, 4);
        this.addW(sideWall);
      }
      const bench = new THREE.Mesh(new THREE.BoxGeometry(7, 1.1, 2.4), MAT.wood);
      bench.position.set(0, 0.55, -2.5);
      this.addW(bench);
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.35, 1.2), MAT.wood);
      shelf.position.set(-6, 3.6, -11.0);
      this.addW(shelf);
      const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 1.8, 12), MAT.copper);
      coil.position.set(-2.0, 2.0, -2.5);
      this.addW(coil);
      const globe = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
      globe.position.set(2.0, 1.65, -2.5);
      root.add(globe);
      const gear = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.2, 8, 18), MAT.metal);
      gear.position.set(0, 4.2, -11.4);
      this.addW(gear);
    }
  }

  private setProgress(p: number) {
    if (!this.ridgeGeo || !this.rPos || !this.rBase) return;
    const qp = Math.round(p * 400) / 400;
    if (qp === this.ridgeP) return;
    this.ridgeP = qp;
    const total = this.ridgeNX * this.ridgeNZ;
    for (let k = 0; k < total; k++) {
      this.rPos[k * 3 + 1] = terrainH(this.rPos[k * 3], this.rPos[k * 3 + 2], qp, this.rBase[k]);
    }
    (this.ridgeGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.ridgeGeo.computeVertexNormals();
    this.ridgeGeo.computeBoundingSphere();
  }

  private ndCardMat(map: THREE.Texture, pullU: { value: number }) {
    const m = new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, uPull: pullU },
      side: THREE.DoubleSide,
      vertexShader:
        'uniform float uPull; varying vec2 vUv; varying float vZ; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.0); float d = max(length(mv.xyz), 0.001); float pull = min(uPull, max(0.0, d - 0.55)); mv.xyz *= (d - pull) / d; vZ = -mv.z; gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; varying float vZ; void main(){ if (texture2D(map, vUv).a < 0.5) discard; gl_FragColor = vec4(0.0, 0.0, 0.0, vZ); }',
    });
    this.disposables.push(m);
    return m;
  }

  private getCard(id: string, DW: number, DH: number): CardEntry {
    const existing = this.cards.get(id);
    if (existing && existing.DW === DW && existing.DH === DH) return existing;
    if (existing) {
      this.scene.remove(existing.mesh);
      this.scene.remove(existing.blob);
      existing.tex.dispose();
      existing.mesh.geometry.dispose();
      (existing.mesh.material as THREE.Material).dispose();
      existing.mesh.customDepthMaterial?.dispose();
      (existing.mesh.userData.nd as THREE.Material | undefined)?.dispose();
      existing.blob.geometry.dispose();
      (existing.blob.material as THREE.Material).dispose();
    }
    const sc = DW > 600 ? 1.4 : 1.5;
    const cv = document.createElement('canvas');
    cv.width = Math.round(DW * sc);
    cv.height = Math.round(DH * sc);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 2;
    const geo = new THREE.PlaneGeometry(DW * SC, DH * SC);
    geo.translate(0, (DH * SC) / 2 - 25 * SC, 0);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
    const pullU = { value: 0.3 };
    mat.customProgramCacheKey = () => 'cardpull';
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uPull = pullU;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uPull;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n{ float d = max(length(mvPosition.xyz), 0.001); float pull = min(uPull, max(0.0, d - 0.55)); mvPosition.xyz *= (d - pull) / d; gl_Position = projectionMatrix * mvPosition; }'
        );
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.order = 'YXZ';
    mesh.castShadow = true;
    mesh.layers.set(NOINK);
    mesh.customDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: tex,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    mesh.userData.nd = this.ndCardMat(tex, pullU);

    const bg = new THREE.PlaneGeometry(1.1, 0.55);
    bg.rotateX(-Math.PI / 2);
    const blobMat = new THREE.MeshBasicMaterial({
      map: this.blobTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const blob = new THREE.Mesh(bg, blobMat);
    blob.layers.set(NOINK);
    this.scene.add(mesh);
    this.scene.add(blob);
    this.disposables.push(tex, geo, mat, mesh.customDepthMaterial, bg, blobMat);

    const entry: CardEntry = { id, DW, DH, sc, cv, g: cv.getContext('2d')!, tex, mesh, blob, key: '', pullU };
    this.cards.set(id, entry);
    return entry;
  }

  private getFx(id: string, kind: FrameFx['kind']): FxEntry {
    const existing = this.fxCards.get(id);
    if (existing && existing.kind === kind) return existing;
    if (existing) {
      this.scene.remove(existing.mesh);
      existing.tex.dispose();
      existing.mesh.geometry.dispose();
      (existing.mesh.material as THREE.Material).dispose();
    }
    const FXSIZE: Record<FrameFx['kind'], [number, number]> = {
      burst: [500, 500],
      puff: [300, 300],
      chips: [400, 400],
      shards: [400, 200],
      pot: [300, 300],
      bird: [200, 100],
      smoke: [300, 600],
      glow: [256, 256],
      hammer: [420, 200],
    };
    const [w, h] = FXSIZE[kind];
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(1, h / w);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: kind !== 'glow',
      blending: kind === 'glow' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.layers.set(NOINK);
    this.scene.add(mesh);
    this.disposables.push(tex, geo, mat);
    const entry: FxEntry = { id, kind, cv, g: cv.getContext('2d')!, tex, mesh, key: '' };
    this.fxCards.set(id, entry);
    return entry;
  }

  private applyLight(L: LightPreset, S: FrameState) {
    const el = (L.el * Math.PI) / 180;
    const az = (L.az * Math.PI) / 180;
    const d = this._lightDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
    this.sun.color.setRGB(L.sun[0], L.sun[1], L.sun[2]);
    this.sun.intensity = Math.PI;
    this.hemi.color.setRGB(L.amb[0], L.amb[1], L.amb[2]);
    this.hemi.groundColor.setRGB(L.gnd[0], L.gnd[1], L.gnd[2]);
    this.hemi.intensity = Math.PI;
    const c = this._shadowC.set(S.shadow.c[0], S.shadow.c[1], S.shadow.c[2]);
    const r = S.shadow.r;
    this.sun.position.copy(c).addScaledVector(d, 200);
    this.sun.target.position.copy(c);
    const sc = this.sun.shadow.camera;
    sc.left = -r;
    sc.right = r;
    sc.top = r;
    sc.bottom = -r;
    sc.near = 1;
    sc.far = 420;
    sc.updateProjectionMatrix();

    this.skyMat.uniforms.top.value.set(L.top).convertSRGBToLinear();
    this.skyMat.uniforms.hor.value.set(L.hor).convertSRGBToLinear();
    this.skyMat.uniforms.mid.value.set(L.mid).convertSRGBToLinear();
    this.skyMat.uniforms.sunDir.value.copy(d);
    this.skyMat.uniforms.sunCol.value.setRGB(L.sun[0] * 0.6, L.sun[1] * 0.5, L.sun[2] * 0.4);
    this.skyMat.uniforms.sunSize.value = L.disc || 0;

    const fog = this.scene.fog as THREE.Fog;
    fog.color.set(L.hor).convertSRGBToLinear();
    fog.near = L.fog[0];
    fog.far = L.fog[1];

    this.inkMat.uniforms.fogCol.value.copy(fog.color);
    this.inkMat.uniforms.sat.value = L.sat;
    this.inkMat.uniforms.expo.value = L.expo ?? 1;
    this.inkMat.uniforms.lift.value.set(L.lift[0], L.lift[1], L.lift[2]);
    this.inkMat.uniforms.gain.value.set(L.gain[0], L.gain[1], L.gain[2]);
  }

  private drawActor(p: Pen, a: FrameActor) {
    if (a.kind === 'front') bodyFrontX(p, a.outfit, a.opts);
    else bodySideX(p, a.outfit, a.opts);
  }

  private drawFx(p: Pen, s: FrameFx) {
    switch (s.kind) {
      case 'burst': fxBurst(p, s.t ?? 0, s.col || '#fff3b0'); break;
      case 'puff': fxPuff(p, s.t ?? 0); break;
      case 'chips': fxChips(p, s.t ?? 0, s.seed || 1); break;
      case 'shards': fxShards(p, s.seed || 1); break;
      case 'pot': fxPot(p); break;
      case 'bird': fxBird(p, s.t ?? 0); break;
      case 'smoke': fxSmoke(p, s.t ?? 0); break;
      case 'glow': fxGlow(p); break;
      case 'hammer': fxHammerProp(p); break;
    }
  }

  setTiming(timing: TimingSummary | null) {
    this.timing = timing;
  }

  renderFrame(f: number, returnDataUrl = true): string {
    if (this.contextLost || this.renderer.getContext().isContextLost()) {
      throw new Error('WebGL context lost');
    }
    const S = compileShotPlanFrameState(this.shotPlan, f, this.timing);
    if (S.biome !== this.biome) {
      this.setActiveBiome(S.biome);
    }
    if (S.biome === 'mountain_village') {
      this.setProgress(S.world.progress);
    }

    if (this.shortRoad) this.shortRoad.visible = !!S.world.short;
    for (const [r, v] of [
      [this.routeLong, S.world.routeLong],
      [this.routeShort, S.world.routeShort],
    ] as [RouteLine | null, { reveal: number; alpha: number } | undefined][]) {
      if (!r) continue;
      r.mesh.visible = !!v && v.reveal > 0;
      if (v) {
        r.mat.uniforms.reveal.value = v.reveal * r.L;
        r.mat.uniforms.alpha.value = v.alpha ?? 1;
      }
    }

    this.camera.position.set(...S.cam.pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(...S.cam.look);
    this.camera.fov = S.cam.fov;
    this.camera.updateProjectionMatrix();
    if (S.cam.roll) this.camera.rotateZ((S.cam.roll * Math.PI) / 180);
    this.camera.updateMatrixWorld();

    this.camera.matrixWorld.extractBasis(this._camR, this._camU, this._camF);
    this.applyLight(S.light, S);

    if (this.slab) {
      this.slab.visible = !!S.world.slab;
      if (S.world.slab) {
        this.slab.position.set(...S.world.slab.pos);
        this.slab.rotation.set(...S.world.slab.rot);
      }
    }
    for (const m of this.plug) {
      const pg = S.world.plug;
      m.visible = !!pg;
      if (!pg) continue;
      const h = m.userData.home as [number, number, number];
      const t = Math.max(0, pg.t);
      const v = m.userData.vel as [number, number, number];
      const sp = m.userData.spin as [number, number, number];
      const r0 = m.userData.rot0 as [number, number, number];
      m.position.set(pg.pos[0] + h[0] + v[0] * t, Math.max(0.6, pg.pos[1] + h[1] + v[1] * t - 4.9 * t * t), pg.pos[2] + h[2] + v[2] * t);
      m.rotation.set(r0[0] + sp[0] * t, r0[1] + sp[1] * t, r0[2] + sp[2] * t);
    }

    const seen = new Set<string>();
    for (const a of S.actors) {
      const DW = a.wide ? 1000 : 600;
      const DH = a.wide ? 1150 : 1000;
      const c = this.getCard(a.id, DW, DH);
      seen.add(a.id);
      const key = a.kind + JSON.stringify(a.opts) + JSON.stringify(a.outfit) + (a.outfitKey || '');
      if (key !== c.key) {
        c.key = key;
        c.g.setTransform(1, 0, 0, 1, 0, 0);
        c.g.clearRect(0, 0, c.cv.width, c.cv.height);
        c.g.setTransform(c.sc, 0, 0, c.sc, 0, 0);
        c.g.translate((DW - 600) / 2, DH - 1000);
        this.drawActor(new Pen(c.g), a);
        c.tex.needsUpdate = true;
      }
      const gy = groundAt(a.pos[0], a.pos[1], S.world.progress, S.biome);
      const gySlope = Math.max(
        gy,
        0.5 *
          (groundAt(a.pos[0] + 0.25, a.pos[1], S.world.progress, S.biome) +
            groundAt(a.pos[0] - 0.25, a.pos[1], S.world.progress, S.biome)),
        0.5 *
          (groundAt(a.pos[0], a.pos[1] + 0.25, S.world.progress, S.biome) +
            groundAt(a.pos[0], a.pos[1] - 0.25, S.world.progress, S.biome))
      );
      const y = a.y ?? gySlope + 0.015;
      c.mesh.position.set(a.pos[0], y + (a.lift || 0), a.pos[1]);
      const s = a.scale || 1;
      let mirror = c.lastMirror ?? 1;
      if (a.kind === 'side' && a.dir) {
        const dot = a.dir[0] * this._camR.x + a.dir[1] * this._camR.z;
        if (Math.abs(dot) > 0.08) mirror = dot < 0 ? -1 : 1;
      }
      c.lastMirror = mirror;
      c.mesh.scale.set(s * mirror, s, s);
      c.mesh.rotation.set(0, Math.atan2(this.camera.position.x - a.pos[0], this.camera.position.z - a.pos[1]), ((a.roll || 0) * Math.PI) / 180);
      (c.mesh.material as THREE.MeshBasicMaterial).color.setRGB(...S.light.card);
      c.pullU.value = a.pull ?? 0.3;
      c.mesh.visible = a.visible !== false;
      c.blob.visible = a.visible !== false && a.blob !== false && !a.lift;
      c.blob.position.set(a.pos[0], gySlope + 0.03, a.pos[1]);
      c.blob.scale.setScalar(s);
      c.blob.rotation.y = c.mesh.rotation.y;
    }
    for (const [id, c] of this.cards) {
      if (!seen.has(id)) {
        c.mesh.visible = false;
        c.blob.visible = false;
      }
    }

    const seenFx = new Set<string>();
    for (const e of S.fx) {
      const c = this.getFx(e.id, e.kind);
      seenFx.add(e.id);
      const key = JSON.stringify([e.t, e.seed, e.col]);
      if (key !== c.key) {
        c.key = key;
        c.g.setTransform(1, 0, 0, 1, 0, 0);
        c.g.clearRect(0, 0, c.cv.width, c.cv.height);
        this.drawFx(new Pen(c.g), e);
        c.tex.needsUpdate = true;
      }
      c.mesh.position.set(...e.pos);
      if (e.flat) c.mesh.rotation.set(-Math.PI / 2, 0, e.rot || 0);
      else {
        c.mesh.quaternion.copy(this.camera.quaternion);
        if (e.rot) c.mesh.rotateZ(e.rot);
      }
      c.mesh.scale.set(e.size * (e.mirror ? -1 : 1), e.size, e.size);
      const mat = c.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = e.alpha ?? 1;
      if (e.kind === 'glow') {
        mat.color.setRGB(1, 1, 1);
      } else {
        mat.color.setRGB(S.light.card[0], S.light.card[1], S.light.card[2]);
      }
      c.mesh.visible = true;
    }
    for (const [id, c] of this.fxCards) {
      if (!seenFx.has(id)) c.mesh.visible = false;
    }

    for (const [i, m] of this.clouds.entries()) {
      const b = m.userData.base as [number, number, number];
      m.position.set(b[0] + f * 0.25 * (1 + (i % 3) * 0.3), b[1], b[2]);
      m.quaternion.copy(this.camera.quaternion);
      (m.material as THREE.MeshBasicMaterial).color.setRGB(...S.light.cloud);
    }
    this.sky.position.copy(this.camera.position);

    // Pass 1: colour
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.setRenderTarget(this.rtColor);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);

    // Pass 2: normal + depth
    const hidden: THREE.Object3D[] = [];
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible) return;
      if (m.userData.nd) {
        swapped.push([m, m.material]);
        m.material = m.userData.nd;
      } else if (m.userData.isWorld) {
        swapped.push([m, m.material]);
        m.material = this.ndWorld;
      } else {
        hidden.push(m);
        m.visible = false;
      }
    });
    const fog = this.scene.fog;
    this.scene.fog = null;
    this.renderer.shadowMap.enabled = false;
    this.renderer.setRenderTarget(this.rtND);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.scene.fog = fog;
    for (const [o, m] of swapped) o.material = m;
    for (const o of hidden) o.visible = true;

    // Pass 3: ink + grade
    this.inkMat.uniforms.flash.value = S.flash || 0;
    this.inkMat.uniforms.vign.value = S.vign ?? 0.18;
    this.fsQuad.material = this.inkMat;
    this.renderer.setRenderTarget(this.rtPost);
    this.renderer.clear();
    this.renderer.render(this.fsScene, this.fsCam);

    // Pass 4: lens blur -> screen
    this.dofMat.uniforms.focus.value = S.dof.focus;
    this.dofMat.uniforms.cInf.value = S.dof.cInf * this.px;
    this.fsQuad.material = this.dofMat;
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.fsScene, this.fsCam);

    return returnDataUrl ? this.canvas.toDataURL('image/jpeg', 0.86) : '';
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.renderer.dispose();
  }
}
