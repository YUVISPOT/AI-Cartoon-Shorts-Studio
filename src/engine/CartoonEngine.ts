import * as THREE from 'three';
import { resolvePlanArtDirection } from '../shared/agents';
import type {
  CharacterOutfit,
  CustomEnvironmentSpec,
  EnvironmentBiome,
  ProceduralModelSpec,
  ProceduralPartSpec,
  SceneObjectPlacement,
  ShotPlan,
  TimingSummary,
} from '../shared/types';
import { resolveArtLockTintDefaults, styleSignatureFromLock } from './procedural3d';
import { buildProceduralPartGeometry as buildSharedPartGeometry } from './propBuilder3d';
import { bodyFrontX, bodySideX, fxBird, fxChips, fxGlow, fxHammerProp, fxPot, fxShards, fxSmoke } from './cast';
import { CHARACTER_CATALOG } from './cast';
import { shouldUseSpriteCharacterModel, spriteTalkMouthOpenness } from './characterAppearance';
import * as P from './paint';
import type { CompiledInstancedCrowdGroup } from './crowdSystem';
import {
  CLINIC,
  LANE,
  ROAD,
  SHORT,
  VILLAGE,
  compileShotPlanFrameForShotIndex,
  compileShotPlanFrameState,
  resolveTransitionAtFrame,
  type FrameActor,
  type FrameFx,
  type FrameState,
  type LightPreset,
} from './storyCompiler';
import { groundAt, ridgeH, sstep, terrainH } from './terrain';
import { Pen, fxBurst, fxCreak, fxExplosion, fxHeat, fxNote, fxPuff, fxRing, fxSplash, fxStars } from './toonbase';
import { drawIllustratedRouteMap } from './routeMap2d';
import {
  getActorWorldHeight,
  projectActorScreenBox,
  type ActorScreenBox,
  type Vec3,
} from './cameraDirector';
import { analyzePixelLumaStats, type PixelLumaStats } from './frameReview';
import { directShotLighting, type DirectedLightingRig } from './lightingDirector';
import {
  GRADE_PRESETS,
  SKY_FRAGMENT_SHADER,
  SKY_PALETTES,
  SKY_VERTEX_SHADER,
  TWO_TONE_PRESETS,
  buildAoBlurFragmentShader,
  buildBloomExtractShader,
  buildBlurSeparableShader,
  buildDofBleedFragmentShader,
  buildInkGradeFragmentShader,
  buildSsaoFragmentShader,
  buildTransitionWhipFragmentShader,
  buildVolumetricShaftShader,
  createWaterMaterial,
  patchCardShadeMaterial,
  patchInstancedCrowdCardMaterial,
  patchTwoToneMaterial,
  resolvePresetLook,
  type CardShadeUniforms,
  type MaterialClass,
  type TwoToneUniforms,
  type WaterUniforms,
  type WorldProjectionSpec,
} from './postShaders';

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
  flipU: { value: number };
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
  private cloudMapsDay: THREE.CanvasTexture[] = [];
  private cloudMapsGold: THREE.CanvasTexture[] = [];
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private skyPlateMesh: THREE.Mesh | null = null;
  private skyPlateUrl = '';
  private sunDisc: THREE.Sprite;
  private sunHalo: THREE.Sprite;
  private lanternHaloMat: THREE.SpriteMaterial;
  private lightPoolMat: THREE.MeshBasicMaterial;
  private propContactMat: THREE.MeshBasicMaterial;
  private shotSunCache = new Map<string, THREE.Vector3>();
  private facadeMats = new Map<string, THREE.Material>();
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;

  private cards = new Map<string, CardEntry>();
  private fxCards = new Map<string, FxEntry>();
  private sceneObjectGroups = new Map<string, { group: THREE.Group; key: string; kind: SceneObjectPlacement['kind']; baseY: number; rotY: number }>();
  private crowdBatches = new Map<string, {
    cards: THREE.InstancedMesh;
    shadows: THREE.InstancedMesh;
    tileAttr: THREE.InstancedBufferAttribute;
    flipAttr: THREE.InstancedBufferAttribute;
    maxCount: number;
  }>();
  private spriteTextures = new Map<string, THREE.Texture>();
  private characterImages = new Map<string, HTMLCanvasElement>();
  private objMatCache = new Map<string, THREE.Material>();
  private worldProjSpecs = new Map<string, WorldProjectionSpec>();
  private sharedGeos = new Map<string, THREE.BufferGeometry>();
  private animatedEnv: {
    palms: { group: THREE.Group; phase: number; baseRotZ: number }[];
    canopies: { group: THREE.Group; phase: number }[];
    gears: THREE.Mesh[];
    globes: THREE.Mesh[];
    fountainWater: THREE.Mesh[];
  } = { palms: [], canopies: [], gears: [], globes: [], fountainWater: [] };
  private texAvgCache = new WeakMap<THREE.Texture, THREE.Color>();
  private outfitKeyCache = new WeakMap<object, string>();
  private groundSlopeCache = new Map<string, number>();
  private groundSlopeCacheKey = '';
  private blobTex: THREE.CanvasTexture;
  private disposables: { dispose: () => void }[] = [];

  private rtColor: THREE.WebGLRenderTarget;
  private rtND: THREE.WebGLRenderTarget;
  private rtPost: THREE.WebGLRenderTarget;
  private rtAO: THREE.WebGLRenderTarget | null = null;
  private rtAOB: THREE.WebGLRenderTarget | null = null;
  private rtBloomA: THREE.WebGLRenderTarget | null = null;
  private rtBloomB: THREE.WebGLRenderTarget | null = null;
  private rtVol: THREE.WebGLRenderTarget | null = null;
  private rtTransA: THREE.WebGLRenderTarget | null = null;
  private rtTransB: THREE.WebGLRenderTarget | null = null;
  private dummyWhiteTex: THREE.DataTexture;
  private dummyBlackTex: THREE.DataTexture;

  private ndWorld: THREE.ShaderMaterial;
  private fsScene: THREE.Scene;
  private fsCam: THREE.OrthographicCamera;
  private fsQuad: THREE.Mesh;
  private ssaoMat: THREE.ShaderMaterial;
  private aoBlurMat: THREE.ShaderMaterial;
  private bloomExtractMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private volMat: THREE.ShaderMaterial;
  private inkMat: THREE.ShaderMaterial;
  private dofMat: THREE.ShaderMaterial;
  private transitionMat: THREE.ShaderMaterial;
  private mapBlitMat: THREE.ShaderMaterial;
  private mapCanvas: HTMLCanvasElement | null = null;
  private mapCtx: CanvasRenderingContext2D | null = null;
  private mapTex: THREE.CanvasTexture | null = null;

  private readonly _camR = new THREE.Vector3();
  private readonly _camU = new THREE.Vector3();
  private readonly _camF = new THREE.Vector3();
  private readonly _lightDir = new THREE.Vector3();
  private readonly _fillDir = new THREE.Vector3();
  private readonly _shadowC = new THREE.Vector3();
  private readonly _volProj = new THREE.Vector3();
  private readonly _ndHidden: THREE.Object3D[] = [];
  private readonly _ndSwapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  private readonly isSoftwareGl: boolean;
  private lastShadowSig = '';
  private currentShadowMapSize = 0;
  private activeRig: DirectedLightingRig | null = null;
  private _volVisible = 0;
  private toneUniforms: TwoToneUniforms;
  private cardUniforms: CardShadeUniforms;
  private waterUniforms: WaterUniforms;
  private blobTint: THREE.Color = new THREE.Color(0.49, 0.51, 0.62);
  private actorCastShadow = false;
  private latestFrameState: Pick<FrameState, 'fx' | 'sceneObjects' | 'actors'> | null = null;
  private lastRenderedActorBoxes: ActorScreenBox[] = [];

  private shotPlan: ShotPlan;
  private timing: TimingSummary | null = null;
  private contextLost = false;

  private customEnvRoot: THREE.Group | null = null;
  private customEnvKey = '';
  private customEnvDisposables: { dispose: () => void }[] = [];
  private customEnvAnimated: { mesh: THREE.Object3D; motion: ProceduralPartSpec['motion']; baseY: number; baseRotZ: number }[] = [];
  private townPlazaClutter: THREE.Object3D[] = [];
  private orbitYaw = 0;
  private orbitPitch = 0;
  private orbitZoom = 1;
  private readonly _orbitOffset = new THREE.Vector3();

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
    this.px = Math.max(0.1, height / 1920);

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
    this.isSoftwareGl = isSoftwareGl;

    this.renderer.shadowMap.type = isSoftwareGl ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.3, 2400);
    this.camera.layers.enableAll();
    this.scene.fog = new THREE.Fog(0xb8d0ec, 80, 900);

    // Stylized two-tone, cardShade, and animated water shared uniform blocks
    const dayTwoTone = TWO_TONE_PRESETS.day;
    const sharedPointPos: [THREE.Vector4, THREE.Vector4, THREE.Vector4] = [
      new THREE.Vector4(0, 0, 0, 0),
      new THREE.Vector4(0, 0, 0, 0),
      new THREE.Vector4(0, 0, 0, 0),
    ];
    const sharedPointCol: [THREE.Vector3, THREE.Vector3, THREE.Vector3] = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0),
    ];
    this.toneUniforms = {
      uLitCol: { value: new THREE.Color(...dayTwoTone.lit) },
      uShadeCol: { value: new THREE.Color(...dayTwoTone.shade) },
      uShadeLift: { value: new THREE.Color(...dayTwoTone.lift) },
      uLambert: { value: dayTwoTone.lambert },
      uSideK: { value: dayTwoTone.sideK },
      uTerm: { value: dayTwoTone.term },
      uRelief: { value: 1.15 },
      uSpecBoost: { value: 1.1 },
      uKeyIntensity: { value: 1.08 },
      uAmbientK: { value: 0.98 },
      uRimDir: { value: new THREE.Vector3(-0.5, 0.5, 0.7).normalize() },
      uRimCol: { value: new THREE.Color(1.12, 1.04, 0.9) },
      uRimIntensity: { value: 0.9 },
      uEnvIntensity: { value: 0.9 },
      uSkyTopCol: { value: new THREE.Color('#3b79cc').convertSRGBToLinear() },
      uSkyHorCol: { value: new THREE.Color('#cfe2f4').convertSRGBToLinear() },
      uGndBounceCol: { value: new THREE.Color(0.32, 0.34, 0.24) },
      uPointPos: { value: sharedPointPos },
      uPointCol: { value: sharedPointCol },
    };
    this.cardUniforms = {
      uCharTint: { value: new THREE.Color(...dayTwoTone.charTint) },
      uCharShade: { value: dayTwoTone.charShade },
      uCharGrad: { value: dayTwoTone.charGrad },
      uBodyGrad: { value: dayTwoTone.bodyGrad },
      uSideTint: { value: new THREE.Color(...dayTwoTone.sideTint) },
      uKeyK: { value: 1.08 },
      uAmbientK: { value: 0.98 },
      uRimCol: { value: new THREE.Color(1.12, 1.04, 0.9) },
      uRimK: { value: 0.9 },
      uPointPos: { value: sharedPointPos },
      uPointCol: { value: sharedPointCol },
    };

    const waveRes = isSoftwareGl && width <= 540 ? 256 : 512;
    const nearWaveTex = new THREE.CanvasTexture(P.waterNearTex(51, waveRes));
    nearWaveTex.colorSpace = THREE.NoColorSpace;
    nearWaveTex.wrapS = nearWaveTex.wrapT = THREE.RepeatWrapping;
    nearWaveTex.minFilter = THREE.LinearFilter;
    nearWaveTex.magFilter = THREE.LinearFilter;
    const farWaveTex = new THREE.CanvasTexture(P.waterFarTex(67, waveRes));
    farWaveTex.colorSpace = THREE.NoColorSpace;
    farWaveTex.wrapS = farWaveTex.wrapT = THREE.RepeatWrapping;
    farWaveTex.minFilter = THREE.LinearFilter;
    farWaveTex.magFilter = THREE.LinearFilter;
    this.disposables.push(nearWaveTex, farWaveTex);

    this.waterUniforms = {
      uTime: { value: 0 },
      uNearTex: { value: nearWaveTex },
      uFarTex: { value: farWaveTex },
      uWaterNear: { value: new THREE.Color(dayTwoTone.water.near).convertSRGBToLinear() },
      uWaterMid: { value: new THREE.Color(dayTwoTone.water.mid).convertSRGBToLinear() },
      uWaterFar: { value: new THREE.Color(dayTwoTone.water.far).convertSRGBToLinear() },
      uWaterCrest: { value: new THREE.Color(dayTwoTone.water.crest).convertSRGBToLinear() },
      uWaterTrough: { value: new THREE.Color(dayTwoTone.water.trough).convertSRGBToLinear() },
      uWaterGlint: { value: new THREE.Color(dayTwoTone.water.glint).convertSRGBToLinear() },
      uScaleNear: { value: dayTwoTone.water.scaleNear },
      uScaleFar: { value: dayTwoTone.water.scaleFar },
    };

    const sampleCanvasAvgLinear = (c: HTMLCanvasElement): THREE.Color => {
      try {
        const ctx = c.getContext('2d');
        if (!ctx) return new THREE.Color(0.5, 0.5, 0.5);
        const w = c.width;
        const h = c.height;
        const data = ctx.getImageData(0, 0, w, h).data;
        const step = Math.max(4, Math.floor((w * h) / 256)) * 4;
        let r = 0, g = 0, b = 0, count = 0;
        for (let i = 0; i < data.length; i += step) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          count++;
        }
        const inv = 1 / (Math.max(1, count) * 255);
        return new THREE.Color(r * inv, g * inv, b * inv).convertSRGBToLinear();
      } catch {
        return new THREE.Color(0.5, 0.5, 0.5);
      }
    };

    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);
    const ctex = (c: HTMLCanvasElement, rep = true) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = maxAniso;
      this.texAvgCache.set(t, sampleCanvasAvgLinear(c));
      this.disposables.push(t);
      return t;
    };
    const toon = (opts: THREE.MeshLambertMaterialParameters, matClass: MaterialClass = 'plaster') => {
      const m = patchTwoToneMaterial(new THREE.MeshLambertMaterial({ ...opts }), this.toneUniforms, undefined, false, matClass);
      this.disposables.push(m);
      return m;
    };
    const phongTwoTone = (opts: THREE.MeshPhongMaterialParameters, matClass: MaterialClass = 'iron') => {
      const m = patchTwoToneMaterial(
        new THREE.MeshPhongMaterial({ shininess: 46, specular: 0xbac6d6, ...opts }),
        this.toneUniforms,
        undefined,
        true,
        matClass
      );
      this.disposables.push(m);
      return m;
    };
    const triToon = (
      tex: THREE.CanvasTexture,
      scale: number,
      color = 0xffffff,
      extra: THREE.MeshLambertMaterialParameters = {},
      matClass: MaterialClass = 'stone'
    ) => {
      const avg = this.texAvgCache.get(tex) || new THREE.Color(0.5, 0.5, 0.5);
      const m = patchTwoToneMaterial(
        new THREE.MeshLambertMaterial({ color, ...extra }),
        this.toneUniforms,
        { mode: 'tri', tex, scale, avg },
        false,
        matClass
      );
      this.disposables.push(m);
      return m;
    };
    const planarToon = (
      tex: THREE.CanvasTexture,
      scale: number,
      color = 0xffffff,
      extra: THREE.MeshLambertMaterialParameters = {},
      matClass: MaterialClass = 'soil'
    ) => {
      const avg = this.texAvgCache.get(tex) || new THREE.Color(0.5, 0.5, 0.5);
      const m = patchTwoToneMaterial(
        new THREE.MeshLambertMaterial({ color, ...extra }),
        this.toneUniforms,
        { mode: 'planar', tex, scale, avg },
        false,
        matClass
      );
      this.disposables.push(m);
      return m;
    };

    const texSize = isSoftwareGl && width <= 540 ? 512 : 1024;
    const cobbleSize = isSoftwareGl && width <= 540 ? 1024 : 2048;
    const texCache = new Map<string, THREE.CanvasTexture>();
    const selfToneUniforms = this.toneUniforms;
    const selfWaterUniforms = this.waterUniforms;
    const selfDisposables = this.disposables;
    const lazyTex = (key: string, build: () => HTMLCanvasElement) => {
      const hit = texCache.get(key);
      if (hit) return hit;
      const t = ctex(build());
      texCache.set(key, t);
      return t;
    };

    // Expose wood & stone WorldProjectionSpecs for rich textured prop materials (desks, ships, boulders)
    const woodTex = lazyTex('wood', () => P.woodTex(7, texSize));
    const rockTex = lazyTex('rock2', () => P.rockTex(23, texSize));
    this.worldProjSpecs.set('wood', {
      mode: 'tri',
      tex: woodTex,
      scale: 2.2,
      avg: this.texAvgCache.get(woodTex) || new THREE.Color(0.45, 0.32, 0.2),
    });
    this.worldProjSpecs.set('stone', {
      mode: 'tri',
      tex: rockTex,
      scale: 3.5,
      avg: this.texAvgCache.get(rockTex) || new THREE.Color(0.45, 0.45, 0.48),
    });

    const MAT: Record<string, THREE.Material> = {
      get rock() { return triToon(lazyTex('rock', () => P.rockTex(11, texSize)), 9, 0xffffff, {}, 'stone'); },
      get boulder() { return triToon(rockTex, 4, 0xffffff, {}, 'stone'); },
      get grass() { return triToon(lazyTex('grass', () => P.grassTex(3, texSize)), 14, 0xffffff, {}, 'foliage'); },
      get grassFlat() { return planarToon(lazyTex('grass', () => P.grassTex(3, texSize)), 14, 0xffffff, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'foliage'); },
      get dirt() { return triToon(lazyTex('dirt', () => P.dirtTex(2, texSize)), 8, 0xffffff, {}, 'soil'); },
      get lane() { return triToon(lazyTex('dirt', () => P.dirtTex(2, texSize)), 6, 0xf2e6d6, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, 'soil'); },
      get mud() { return triToon(lazyTex('mud', () => P.mudTex(4, texSize)), 4, 0xffffff, {}, 'soil'); },
      get mud2() { return triToon(lazyTex('mud2', () => P.mudTex(14, texSize, '#d8a874')), 4, 0xffffff, {}, 'plaster'); },
      get mudW() { return triToon(lazyTex('mudW', () => P.mudTex(24, texSize, '#dfd0b4')), 4, 0xffffff, {}, 'plaster'); },
      get stone() { return triToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 4, 0xffffff, {}, 'stone'); },
      get stoneRibbon() { return triToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 4, 0xffffff, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, 'stone'); },
      get stoneFlat() { return planarToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 4, 0xffffff, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'stone'); },
      get cobble() { return triToon(lazyTex('cobble', () => P.cobbleTex(21, cobbleSize)), 5, 0xffffff, {}, 'stone'); },
      get cobbleRibbon() { return triToon(lazyTex('cobble', () => P.cobbleTex(21, cobbleSize)), 5, 0xffffff, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, 'stone'); },
      get cobbleFlat() { return planarToon(lazyTex('cobble', () => P.cobbleTex(21, cobbleSize)), 5, 0xffffff, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'stone'); },
      get asphaltFlat() { return planarToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 6, 0x2c303a, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'stone'); },
      get asphaltRoad() { return triToon(lazyTex('stone', () => P.stoneTex(15, texSize)), 5, 0x242832, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }, 'stone'); },
      get supermarketTileFlat() { return planarToon(lazyTex('supermarketTile', () => P.supermarketTileTex(81, texSize)), 3.2, 0xffffff, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'stone'); },
      get brick() { return triToon(lazyTex('brick', () => P.brickTex(9, texSize)), 2.2, 0xffffff, {}, 'stone'); },
      get sand() { return triToon(lazyTex('sand', () => P.dirtTex(31, texSize, '#dfb679')), 12, 0xffffff, {}, 'soil'); },
      get sandFlat() { return planarToon(lazyTex('sand', () => P.dirtTex(31, texSize, '#dfb679')), 12, 0xffffff, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }, 'soil'); },
      get water() {
        const m = createWaterMaterial(selfToneUniforms, selfWaterUniforms);
        selfDisposables.push(m);
        return m;
      },
      get tile() { return toon({ map: lazyTex('tile', () => P.tileTex(5, texSize, false)) }, 'stone'); },
      get slateTile() { return toon({ map: lazyTex('slateTile', () => P.tileTex(19, texSize, true)) }, 'stone'); },
      get thatch() { return toon({ map: lazyTex('thatch', () => P.thatchTex(6, texSize)) }, 'fabric'); },
      get wood() { return triToon(woodTex, 2, 0xffffff, {}, 'wood'); },
      get leaf() { return triToon(lazyTex('leaf', () => P.leafTex(8, texSize)), 3, 0xffffff, {}, 'foliage'); },
      get leaf2() { return triToon(lazyTex('leaf2', () => P.leafTex(18, texSize, '#4f7a34')), 3, 0xffffff, {}, 'foliage'); },
      get leafCanopy() { return toon({ map: lazyTex('leafCanopy1', () => P.leafCanopyTex(8, '#5aa83c')) }, 'foliage'); },
      get leafCanopy2() { return toon({ map: lazyTex('leafCanopy2', () => P.leafCanopyTex(18, '#4c9a37')) }, 'foliage'); },
      palm: toon({ color: 0x5f9a3e }, 'foliage'),
      get trunk() { return triToon(woodTex, 1.5, 0x9a8070, {}, 'wood'); },
      door: toon({ color: 0x3a2618 }, 'wood'),
      dark: toon({ color: 0x2a1f1a }, 'wood'),
      trimStone: toon({ color: 0xefe3c8 }, 'stone'),
      chimCap: toon({ color: 0x9a8778 }, 'stone'),
      chimPot: toon({ color: 0xb8684a }, 'stone'),
      get hay() { return triToon(lazyTex('thatch', () => P.thatchTex(6, texSize)), 2.5, 0xffffff, {}, 'fabric'); },
      get white() { return triToon(lazyTex('mudW', () => P.mudTex(24, texSize, '#e9dcc4')), 3, 0xffffff, {}, 'plaster'); },
      hill: toon({ color: 0x8c8fa8 }, 'stone'),
      hill2: toon({ color: 0x9a9db4 }, 'stone'),
      get mustard() { return planarToon(lazyTex('mustard', () => P.grassTex(41, texSize, '#d9b93c')), 10, 0xffffff, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }, 'foliage'); },
      get paddy() { return planarToon(lazyTex('paddy', () => P.grassTex(42, texSize, '#7fa84a')), 10, 0xffffff, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }, 'foliage'); },
      metal: phongTwoTone({ color: 0x7b8594 }, 'iron'),
      copper: phongTwoTone({ color: 0xd08944 }, 'copper'),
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

    // Lazy-build ONLY the active initial biome; secondary biomes build on demand when switched in setActiveBiome
    this.setActiveBiome(this.biome);

    // 4-Stop Elevation Sky + Clouds
    const daySky = SKY_PALETTES.day;
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        skyC0: { value: new THREE.Color(daySky.colors[0]).convertSRGBToLinear() },
        skyC1: { value: new THREE.Color(daySky.colors[1]).convertSRGBToLinear() },
        skyC2: { value: new THREE.Color(daySky.colors[2]).convertSRGBToLinear() },
        skyC3: { value: new THREE.Color(daySky.colors[3]).convertSRGBToLinear() },
        skyStops: { value: new THREE.Vector3(...daySky.stops) },
        sunDir: { value: new THREE.Vector3() },
        sunCol: { value: new THREE.Color() },
        sunSize: { value: 0 },
      },
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
    });
    this.disposables.push(this.skyMat);
    const skyGeo = new THREE.SphereGeometry(2000, 20, 12);
    this.disposables.push(skyGeo);
    this.sky = new THREE.Mesh(skyGeo, this.skyMat);
    this.sky.layers.set(NOINK);
    this.sky.renderOrder = -1;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    const sunDiscTex = ctex(P.discTex(), false);
    const sunHaloTex = ctex(P.haloTex(), false);
    const discMat = new THREE.SpriteMaterial({
      map: sunDiscTex,
      color: new THREE.Color(4.5, 3.4, 2.0),
      fog: false,
      depthWrite: false,
    });
    const haloMat = new THREE.SpriteMaterial({
      map: sunHaloTex,
      color: new THREE.Color(1, 0.88, 0.7),
      fog: false,
      depthWrite: false,
      depthTest: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
    });
    this.lanternHaloMat = new THREE.SpriteMaterial({
      map: sunHaloTex,
      color: new THREE.Color(1.0, 0.78, 0.38),
      opacity: 0.72,
      fog: false,
      depthWrite: false,
      depthTest: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
    });
    this.lightPoolMat = new THREE.MeshBasicMaterial({
      map: sunHaloTex,
      color: new THREE.Color(0.55, 0.36, 0.14),
      opacity: 0.45,
      depthWrite: false,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.disposables.push(sunDiscTex, sunHaloTex, discMat, haloMat, this.lanternHaloMat, this.lightPoolMat);
    this.sunDisc = new THREE.Sprite(discMat);
    this.sunHalo = new THREE.Sprite(haloMat);
    this.sunDisc.renderOrder = -0.5;
    this.sunHalo.renderOrder = 5;
    for (const spr of [this.sunDisc, this.sunHalo]) {
      spr.frustumCulled = false;
      spr.layers.set(NOINK);
      spr.visible = false;
      this.scene.add(spr);
    }

    this.cloudMapsDay = [0, 1, 2, 3].map((k) => ctex(P.cloudCanvas(k + 3, P.CLOUD_DAY), false));
    this.cloudMapsGold = [0, 1, 2, 3].map((k) => ctex(P.cloudCanvas(k + 3, P.CLOUD_GOLD), false));
    const cloudGeo = new THREE.PlaneGeometry(1, 0.5);
    this.disposables.push(cloudGeo);
    for (let i = 0; i < 10; i++) {
      const t = this.cloudMapsDay[i % 4];
      const cm = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, fog: false });
      this.disposables.push(cm);
      const m = new THREE.Mesh(cloudGeo, cm);
      const a = (i / 10) * Math.PI * 2 + 0.3;
      const r = 850 + (i % 3) * 120;
      const baseScale = 260 + (i % 3) * 90;
      m.userData.base = [Math.cos(a) * r, 160 + (i % 4) * 45, Math.sin(a) * r - 100];
      m.userData.baseScale = baseScale;
      m.userData.variant = i % 4;
      m.scale.setScalar(baseScale);
      m.layers.set(NOINK);
      this.scene.add(m);
      this.clouds.push(m);
    }

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    const initShadowRes = this.isSoftwareGl ? (width <= 540 ? 512 : 1024) : (width <= 540 ? 1024 : 2048);
    this.currentShadowMapSize = initShadowRes;
    this.sun.shadow.mapSize.set(initShadowRes, initShadowRes);
    this.sun.shadow.radius = 2.0;
    this.sun.shadow.bias = -0.00032;
    this.sun.shadow.normalBias = 0.026;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.fillLight = new THREE.DirectionalLight(0xaad0ff, 0.9);
    this.fillLight.castShadow = false;
    this.scene.add(this.fillLight);
    this.scene.add(this.fillLight.target);

    const blobCanvas = document.createElement('canvas');
    blobCanvas.width = blobCanvas.height = 128;
    const bgCtx = blobCanvas.getContext('2d')!;
    bgCtx.clearRect(0, 0, 128, 128);
    const bGr = bgCtx.createRadialGradient(64, 64, 0, 64, 64, 62);
    bGr.addColorStop(0.0, 'rgba(255, 255, 255, 0.56)');
    bGr.addColorStop(0.45, 'rgba(255, 255, 255, 0.46)');
    bGr.addColorStop(0.7, 'rgba(255, 255, 255, 0.24)');
    bGr.addColorStop(0.88, 'rgba(255, 255, 255, 0.06)');
    bGr.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    bgCtx.fillStyle = bGr;
    bgCtx.fillRect(0, 0, 128, 128);
    this.blobTex = ctex(blobCanvas, false);

    this.propContactMat = new THREE.MeshBasicMaterial({
      map: this.blobTex,
      color: new THREE.Color(0.16, 0.17, 0.23),
      transparent: true,
      opacity: 0.54,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.disposables.push(this.propContactMat);

    // 1x1 dummy textures when optional post passes (AO/Bloom/Vol) are skipped in performance profile
    this.dummyWhiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.dummyWhiteTex.needsUpdate = true;
    this.dummyBlackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.dummyBlackTex.needsUpdate = true;
    this.disposables.push(this.dummyWhiteTex, this.dummyBlackTex);

    // Cinematic post pipeline (HalfFloat HDR + ND buffer + optional half-res SSAO, quarter-res Bloom & Volumetrics)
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

    const inkMaxSteps = isSoftwareGl ? (width <= 540 ? 3 : 4) : 6;
    const inkStride = isSoftwareGl ? (width <= 540 ? 1.15 : 1.0) : 1.0;
    const dofTaps = isSoftwareGl ? 8 : 24;
    const nearTaps = isSoftwareGl ? 6 : 14;
    const ssaoTaps = isSoftwareGl ? 8 : 14;
    const volTaps = isSoftwareGl ? 10 : 18;
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const dayGrade = GRADE_PRESETS.day;

    this.ssaoMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tND: { value: this.rtND.texture },
        texel: { value: new THREE.Vector2(1 / Math.max(2, Math.floor(width / 2)), 1 / Math.max(2, Math.floor(height / 2))) },
        uAoRadius: { value: 1.0 },
      },
      vertexShader: FSV,
      fragmentShader: buildSsaoFragmentShader(ssaoTaps, isWebGL2),
    });

    this.aoBlurMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tAO: { value: this.dummyWhiteTex },
        tND: { value: this.rtND.texture },
        texel: { value: new THREE.Vector2(1 / Math.max(2, Math.floor(width / 2)), 1 / Math.max(2, Math.floor(height / 2))) },
      },
      vertexShader: FSV,
      fragmentShader: buildAoBlurFragmentShader(isWebGL2),
    });

    this.bloomExtractMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: this.rtColor.texture },
        uThreshold: { value: 1.02 },
        expo: { value: 1.0 },
      },
      vertexShader: FSV,
      fragmentShader: buildBloomExtractShader(isWebGL2),
    });

    this.blurMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tTex: { value: this.dummyBlackTex },
        uDir: { value: new THREE.Vector2(1 / Math.max(2, Math.floor(width / 4)), 0) },
      },
      vertexShader: FSV,
      fragmentShader: buildBlurSeparableShader(isWebGL2),
    });

    this.volMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tND: { value: this.rtND.texture },
        uLightUv: { value: new THREE.Vector2(0.5, 0.75) },
        uVolColor: { value: new THREE.Color(1.0, 0.92, 0.72) },
        uLightVisible: { value: 0 },
      },
      vertexShader: FSV,
      fragmentShader: buildVolumetricShaftShader(volTaps, isWebGL2),
    });

    this.inkMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: this.rtColor.texture },
        tND: { value: this.rtND.texture },
        tAO: { value: this.dummyWhiteTex },
        tBloom: { value: this.dummyBlackTex },
        tVol: { value: this.dummyBlackTex },
        texel: { value: new THREE.Vector2(1 / width, 1 / height) },
        px: { value: this.px },
        inkCol: { value: new THREE.Color(0x030303) },
        fogCol: { value: new THREE.Color() },
        expo: { value: 1 },
        vign: { value: 0.18 },
        flash: { value: 0 },
        inkK: { value: 0.72 },
        uSilhouetteOnly: { value: 1.0 },
        encodeSRGB: { value: 0 },
        uAoStrength: { value: 0 },
        uBloomStrength: { value: 0 },
        uVolStrength: { value: 0 },
        uContrast: { value: 1.0 },
        uGradeKy: { value: [...dayGrade.ky] },
        uGradeKm: { value: [...dayGrade.km] },
        uGradeSat: { value: new THREE.Vector3(...dayGrade.sat) },
        uTintS: { value: new THREE.Vector3(...dayGrade.tintS) },
        uTintM: { value: new THREE.Vector3(...dayGrade.tintM) },
        uTintH: { value: new THREE.Vector3(...dayGrade.tintH) },
        uGradeAmt: { value: dayGrade.amount },
      },
      vertexShader: FSV,
      fragmentShader: buildInkGradeFragmentShader(inkMaxSteps, inkStride, isWebGL2),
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
        cMax: { value: 18 * this.px },
        encodeSRGB: { value: 1 },
      },
      vertexShader: FSV,
      fragmentShader: buildDofBleedFragmentShader(dofTaps, nearTaps, isWebGL2),
    });

    this.transitionMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tA: { value: null },
        tB: { value: null },
        alpha: { value: 0 },
        uWhip: { value: 0 },
      },
      vertexShader: FSV,
      fragmentShader: buildTransitionWhipFragmentShader(isWebGL2),
    });

    this.mapBlitMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tMap: { value: this.dummyWhiteTex },
        encodeSRGB: { value: 1 },
      },
      vertexShader: FSV,
      fragmentShader: `varying vec2 vUv; uniform sampler2D tMap; uniform float encodeSRGB;
      vec3 srgbToLin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
      void main(){
        vec4 c = texture2D(tMap, vUv);
        vec3 outRgb = encodeSRGB > 0.5 ? c.rgb : srgbToLin(c.rgb);
        gl_FragColor = vec4(outRgb, 1.0);
      }`,
    });

    this.disposables.push(
      this.ssaoMat,
      this.aoBlurMat,
      this.bloomExtractMat,
      this.blurMat,
      this.volMat,
      this.inkMat,
      this.dofMat,
      this.transitionMat,
      this.mapBlitMat
    );
  }

  updateShotPlan(shotPlan: ShotPlan) {
    this.shotPlan = shotPlan;
    this.lastShadowSig = '';
    this.groundSlopeCache.clear();
    this.shotSunCache.clear();
  }

  setOrbitOffset(yawRad = 0, pitchRad = 0, zoomFactor = 1) {
    this.orbitYaw = Number.isFinite(yawRad) ? yawRad : 0;
    this.orbitPitch = Number.isFinite(pitchRad) ? Math.max(-0.55, Math.min(0.65, pitchRad)) : 0;
    this.orbitZoom = Number.isFinite(zoomFactor) ? Math.max(0.55, Math.min(1.85, zoomFactor)) : 1;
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
    this.px = Math.max(0.1, height / 1920);
    this.canvas.width = width;
    this.canvas.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.rtColor.setSize(width, height);
    this.rtND.setSize(width, height);
    this.rtPost.setSize(width, height);
    const aw = Math.max(2, Math.floor(width / 2));
    const ah = Math.max(2, Math.floor(height / 2));
    const bw = Math.max(2, Math.floor(width / 4));
    const bh = Math.max(2, Math.floor(height / 4));
    this.rtAO?.setSize(aw, ah);
    this.rtAOB?.setSize(aw, ah);
    this.rtBloomA?.setSize(bw, bh);
    this.rtBloomB?.setSize(bw, bh);
    this.rtVol?.setSize(bw, bh);
    this.rtTransA?.setSize(width, height);
    this.rtTransB?.setSize(width, height);
    this.ssaoMat.uniforms.texel.value.set(1 / aw, 1 / ah);
    this.aoBlurMat.uniforms.texel.value.set(1 / aw, 1 / ah);
    this.inkMat.uniforms.texel.value.set(1 / width, 1 / height);
    this.inkMat.uniforms.px.value = this.px;
    this.dofMat.uniforms.texel.value.set(1 / width, 1 / height);
    this.dofMat.uniforms.cMax.value = 18 * this.px;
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

  private getGeo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.sharedGeos.get(key);
    if (!g) {
      g = make();
      this.sharedGeos.set(key, g);
      this.disposables.push(g);
    }
    return g;
  }

  private getFacadeMat(key: string, wm: number, hm: number, opts: P.FacadeOptions): THREE.Material {
    const hit = this.facadeMats.get(key);
    if (hit) return hit;
    const canvas = P.facadeTex(wm, hm, opts, this.isSoftwareGl && this.width <= 540 ? 80 : 128);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const w = canvas.width;
        const h = canvas.height;
        const data = ctx.getImageData(0, 0, w, h).data;
        const step = Math.max(4, Math.floor((w * h) / 256)) * 4;
        let r = 0, g = 0, b = 0, count = 0;
        for (let i = 0; i < data.length; i += step) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          count++;
        }
        const inv = 1 / (Math.max(1, count) * 255);
        this.texAvgCache.set(t, new THREE.Color(r * inv, g * inv, b * inv).convertSRGBToLinear());
      }
    } catch {
      this.texAvgCache.set(t, new THREE.Color(0.5, 0.5, 0.5));
    }
    this.disposables.push(t);
    const m = patchTwoToneMaterial(new THREE.MeshLambertMaterial({ map: t }), this.toneUniforms);
    this.disposables.push(m);
    this.facadeMats.set(key, m);
    return m;
  }

  private buildBiomeWorld(biome: EnvironmentBiome, MAT: Record<string, THREE.Material>, root: THREE.Group) {
    const rnd = P.rng(77);

    // Ground plane tailored to biome (single-projection planarToon for flat horizon)
    const groundMat =
      biome === 'island_coast'
        ? MAT.water
        : biome === 'desert_dunes'
        ? MAT.sandFlat
        : biome === 'town_square' || biome === 'historic_street'
        ? MAT.cobbleFlat
        : biome === 'highway_gas_station'
        ? MAT.asphaltFlat
        : biome === 'lab_workshop'
        ? MAT.stoneFlat
        : biome === 'supermarket'
        ? MAT.supermarketTileFlat
        : MAT.grassFlat;
    const gPlane = new THREE.PlaneGeometry(2400, 2400, 1, 1);
    gPlane.rotateX(-Math.PI / 2);
    this.disposables.push(gPlane);
    const gMesh = new THREE.Mesh(gPlane, groundMat);
    if (biome === 'desert_dunes') gMesh.position.y = -0.35;
    if (biome === 'island_coast') gMesh.position.y = 0.0;
    if (biome === 'bridge_river') gMesh.position.y = -0.35;
    if (biome === 'highway_gas_station') gMesh.position.y = -0.02;
    this.addW(gMesh, false, true);

    const unitTrunkGeo = this.getGeo('unit_trunk_cyl', () =>
      new THREE.CylinderGeometry(0.11, 0.2, 1, 10, 1, true).translate(0, 0.5, 0)
    );
    const unitLobeGeo = this.getGeo('unit_lobe_sph', () => new THREE.SphereGeometry(1, 16, 12));
    const unitHedgeGeo = this.getGeo('unit_hedge_box', () => {
      const hg = new THREE.BoxGeometry(1, 1, 1, 14, 8, 8);
      const p = hg.attributes.position as THREE.BufferAttribute;
      const n = hg.attributes.normal as THREE.BufferAttribute;
      const R = [0.14, 0.3, 0.36];
      const v = new THREE.Vector3();
      const e = new THREE.Vector3();
      const qv = [0, 0, 0];
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        for (let a = 0; a < 3; a++) {
          const c = v.getComponent(a);
          const lim = a === 1 && c < 0 ? 0.5 : 0.5 - R[a];
          qv[a] = THREE.MathUtils.clamp(c, -lim, lim);
          e.setComponent(a, (c - qv[a]) / R[a]);
        }
        const L = e.length();
        if (L < 1e-6) continue;
        e.divideScalar(L);
        p.setXYZ(i, qv[0] + e.x * R[0], qv[1] + e.y * R[1], qv[2] + e.z * R[2]);
        const nn = new THREE.Vector3(e.x / R[0], e.y / R[1], e.z / R[2]).normalize();
        n.setXYZ(i, nn.x, nn.y, nn.z);
      }
      hg.translate(0, 0.5, 0);
      return hg;
    });
    const unitPalmTrunkGeo = this.getGeo('palm_trunk_cyl', () => new THREE.CylinderGeometry(0.18, 0.3, 1, 7, 3));
    const unitPalmCrownGeo = this.getGeo('palm_crown_ico', () => new THREE.IcosahedronGeometry(0.6, 0));
    const unitPalmFrondGeo = this.getGeo('palm_frond_cone', () => new THREE.ConeGeometry(0.9, 3.2, 4));

    const blobTree = (x: number, z: number, s: number, mat: THREE.Material = MAT.leafCanopy, trunkH = 0) => {
      const y0 = groundAt(x, z, 0, biome);
      const g = new THREE.Group();
      const canopyMat = mat === MAT.leaf2 ? MAT.leafCanopy2 : mat === MAT.leaf ? MAT.leafCanopy : mat;
      if (trunkH) {
        const t = new THREE.Mesh(unitTrunkGeo, MAT.trunk);
        t.scale.set(s * 0.9, trunkH + 0.15, s * 0.9);
        t.position.y = -0.05;
        g.add(t);
        const cy = trunkH + s * 0.45;
        const center = new THREE.Mesh(unitLobeGeo, canopyMat);
        center.position.set(0, cy, 0);
        center.scale.set(s * 0.92, s * 0.82, s * 0.92);
        g.add(center);
        const a0 = rnd() * Math.PI * 2;
        for (let i = 0; i < 4; i++) {
          const a = a0 + (i * Math.PI) / 2 + (rnd() - 0.5) * 0.4;
          const dist = s * (0.58 + rnd() * 0.18);
          const bs = s * (0.56 + rnd() * 0.16);
          const lobe = new THREE.Mesh(unitLobeGeo, canopyMat);
          lobe.position.set(Math.cos(a) * dist, cy - s * 0.12 + (rnd() - 0.5) * s * 0.14, Math.sin(a) * dist);
          lobe.scale.set(bs, bs * 0.88, bs);
          g.add(lobe);
        }
        const topPuff = new THREE.Mesh(unitLobeGeo, canopyMat);
        topPuff.position.set((rnd() - 0.5) * s * 0.16, cy + s * 0.52, (rnd() - 0.5) * s * 0.16);
        topPuff.scale.set(s * 0.6, s * 0.54, s * 0.6);
        g.add(topPuff);
      } else {
        const n = 3;
        for (let i = 0; i < n; i++) {
          const bs = s * (0.55 + rnd() * 0.25);
          const b = new THREE.Mesh(unitLobeGeo, canopyMat);
          b.position.set((rnd() - 0.5) * s * 0.85, s * (0.3 + rnd() * 0.35), (rnd() - 0.5) * s * 0.85);
          b.scale.set(bs, bs * 0.82, bs);
          g.add(b);
        }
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
      if (trunkH) {
        this.animatedEnv.canopies.push({ group: g, phase: x * 0.37 + z * 0.21 });
      }
      return g;
    };

    const hedgeBox = (x: number, z: number, w: number, h: number, d: number, rot = 0) => {
      const y0 = groundAt(x, z, 0, biome);
      const m = new THREE.Mesh(unitHedgeGeo, MAT.leafCanopy2);
      m.position.set(x, y0 - 0.04, z);
      m.rotation.y = rot;
      m.scale.set(w, h + 0.04, d);
      return this.addW(m, true, true);
    };

    const palm = (x: number, z: number, h = 9) => {
      const y0 = groundAt(x, z, 0, biome);
      const g = new THREE.Group();
      const lean = (rnd() - 0.5) * 0.25;
      const t = new THREE.Mesh(unitPalmTrunkGeo, MAT.trunk);
      t.scale.set(1, h, 1);
      t.position.y = h / 2;
      t.rotation.z = lean;
      g.add(t);
      const top = new THREE.Vector3(-Math.sin(lean) * h, Math.cos(lean) * h, 0);
      const cr = new THREE.Mesh(unitPalmCrownGeo, MAT.palm);
      cr.position.copy(top);
      g.add(cr);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        const f = new THREE.Mesh(unitPalmFrondGeo, MAT.palm);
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
      this.animatedEnv.palms.push({ group: g, phase: x * 0.29 + z * 0.17, baseRotZ: g.rotation.z });
    };

    const roofGeo = (w: number, d: number, rise: number, over: number) => {
      const hw = w / 2 + over;
      const hd = d / 2 + over;
      const g = new THREE.BufferGeometry();
      const v = [-hw, 0, hd, hw, 0, hd, hw, rise, 0, -hw, rise, 0, -hw, rise, 0, hw, rise, 0, hw, 0, -hd, -hw, 0, -hd];
      const ru = (w + 2 * over) / 4;
      const rv = Math.hypot(hd, rise) / 4;
      const uv = [0, 0, ru, 0, ru, rv, 0, rv, 0, rv, ru, rv, ru, 0, 0, 0];
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
      g.computeVertexNormals();
      return g;
    };

    const wallQuad = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      d: [number, number, number]
    ) => {
      const qg = new THREE.BufferGeometry();
      const va = new THREE.Vector3(...a);
      const vb = new THREE.Vector3(...b);
      const vd = new THREE.Vector3(...d);
      const n = new THREE.Vector3().subVectors(vb, va).cross(new THREE.Vector3().subVectors(vd, va)).normalize();
      qg.setAttribute(
        'position',
        new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3)
      );
      qg.setAttribute(
        'normal',
        new THREE.Float32BufferAttribute([n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z], 3)
      );
      qg.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
      this.disposables.push(qg);
      return qg;
    };

    const HOUSE_STYLES = [
      { wall: '#ecdab2', shutter: '#3f6fb5', roof: 'tile', timber: false, brick: false },
      { wall: '#d8a95f', shutter: '#2f6a43', roof: 'tile', timber: false, brick: false },
      { wall: '#c47a5c', shutter: '#2f5f6a', roof: 'slate', timber: false, brick: false },
      { wall: '#efdcb8', shutter: '#2f5f6a', roof: 'tile', timber: true, brick: false },
      { wall: '#ddbd78', shutter: '#5a3b2a', roof: 'tile', timber: false, brick: false },
      { wall: '#e3d2b8', shutter: '#2f6a43', roof: 'slate', timber: false, brick: true },
    ] as const;

    const VILLAGE_STYLES = [
      { wall: '#c98f5a', shutter: '#5a3b2a', roof: 'tile', timber: false, brick: false },
      { wall: '#d8a874', shutter: '#4a3525', roof: 'thatch', timber: false, brick: false },
      { wall: '#e9dcc4', shutter: '#6e4a30', roof: 'tile', timber: false, brick: false },
    ] as const;



    const unitBoxGeo = this.getGeo('unit_box', () => new THREE.BoxGeometry(1, 1, 1));
    const house = (x: number, z: number, w: number, d: number, hgt: number, rot: number, kind = 0) => {
      const g = new THREE.Group();
      const y0 = groundAt(x, z, 0, biome);
      const isVillage = biome === 'mountain_village';
      const st = isVillage ? VILLAGE_STYLES[kind % VILLAGE_STYLES.length] : HOUSE_STYLES[kind % HOUSE_STYLES.length];
      const fW = Math.round(w * 2) / 2;
      const fH = Math.round(hgt * 2) / 2;
      const frontMat = this.getFacadeMat(
        `${isVillage ? 'v' : 't'}_f_${kind % 6}_${fW}_${fH}`,
        w,
        hgt,
        { wall: st.wall, shutter: st.shutter, door: true, timber: st.timber, brick: st.brick, rustic: isVillage, seed: 31 + kind * 17 }
      );
      const sideMat = this.getFacadeMat(
        `${isVillage ? 'v' : 't'}_s_${kind % 6}_${fH}`,
        isVillage ? d : 8,
        hgt,
        { wall: st.wall, shutter: st.shutter, door: false, timber: st.timber, brick: st.brick, rustic: isVillage, seed: 71 + kind * 17 }
      );

      const hw = w / 2;
      const hd = d / 2;
      g.add(new THREE.Mesh(wallQuad([-hw, 0, hd], [hw, 0, hd], [hw, hgt, hd], [-hw, hgt, hd]), frontMat));
      g.add(new THREE.Mesh(wallQuad([hw, 0, -hd], [-hw, 0, -hd], [-hw, hgt, -hd], [hw, hgt, -hd]), sideMat));
      g.add(new THREE.Mesh(wallQuad([-hw, 0, -hd], [-hw, 0, hd], [-hw, hgt, hd], [-hw, hgt, -hd]), sideMat));
      g.add(new THREE.Mesh(wallQuad([hw, 0, hd], [hw, 0, -hd], [hw, hgt, -hd], [hw, hgt, hd]), sideMat));

      // Plinth + cornice trim + window sills & door step/hood relief
      const plinth = new THREE.Mesh(unitBoxGeo, MAT.stone);
      plinth.scale.set(w + 0.16, 0.42, d + 0.16);
      plinth.position.y = 0.2;
      g.add(plinth);

      if (!isVillage) {
        for (const [cx, cy, cz, sx, sy, sz] of [
          [0, hgt - 0.14, hd + 0.08, w + 0.22, 0.26, 0.16],
          [0, hgt - 0.14, -hd - 0.08, w + 0.22, 0.26, 0.16],
          [-hw - 0.08, hgt - 0.14, 0, 0.16, 0.26, d + 0.22],
          [hw + 0.08, hgt - 0.14, 0, 0.16, 0.26, d + 0.22],
        ] as const) {
          const corn = new THREE.Mesh(unitBoxGeo, MAT.trimStone);
          corn.position.set(cx, cy, cz);
          corn.scale.set(sx, sy, sz);
          g.add(corn);
        }
        const nWin = Math.max(1, Math.floor(w / 2.2));
        const floors = Math.max(1, Math.floor(hgt / 2.8));
        for (let fl = 0; fl < floors; fl++) {
          for (let i = 0; i < nWin; i++) {
            const wx = -hw + ((i + 0.5) * w) / nWin;
            const yb = fl * 2.8 + 0.9;
            if (fl === 0 && i === Math.floor(nWin / 2)) {
              const step = new THREE.Mesh(unitBoxGeo, MAT.stone);
              step.position.set(wx, 0.1, hd + 0.18);
              step.scale.set(1.5, 0.2, 0.44);
              g.add(step);
              const hood = new THREE.Mesh(unitBoxGeo, MAT.trimStone);
              hood.position.set(wx, 2.34, hd + 0.1);
              hood.scale.set(1.42, 0.14, 0.28);
              g.add(hood);
            } else if (yb + 1.3 < hgt) {
              const sill = new THREE.Mesh(unitBoxGeo, MAT.trimStone);
              sill.position.set(wx, yb - 0.12, hd + 0.04);
              sill.scale.set(1.16, 0.1, 0.14);
              g.add(sill);
            }
          }
        }
      }

      const rise = 1.4 + 0.2 * w;
      const over = 0.45;
      const rMat = st.roof === 'thatch' ? MAT.thatch : st.roof === 'slate' ? MAT.slateTile : MAT.tile;
      const roof = new THREE.Mesh(roofGeo(w, d, rise, over), rMat);
      roof.position.y = hgt - 0.05;
      g.add(roof);

      const gableMat = st.brick ? MAT.brick : [MAT.mud, MAT.mud2, MAT.mudW][kind % 3];
      const gabGeo = new THREE.ExtrudeGeometry(
        new THREE.Shape([
          new THREE.Vector2(-hd, 0),
          new THREE.Vector2(hd, 0),
          new THREE.Vector2(0, (rise * hd) / (hd + over) - 0.02),
        ]),
        { depth: w - 0.02, bevelEnabled: false }
      );
      this.disposables.push(gabGeo);
      const gab = new THREE.Mesh(gabGeo, gableMat);
      gab.rotation.y = Math.PI / 2;
      gab.position.set(-hw + 0.01, hgt - 0.05, 0);
      g.add(gab);

      if (!isVillage) {
        const chx = hw * 0.45 * (kind % 2 ? 1 : -1);
        const chz = -hd * 0.35;
        const chTop = hgt + rise + 0.75;
        const chim = new THREE.Mesh(unitBoxGeo, MAT.brick);
        chim.position.set(chx, hgt + rise * 0.5 + 0.35, chz);
        chim.scale.set(0.75, rise * 0.7 + 0.9, 0.75);
        g.add(chim);
        const cap = new THREE.Mesh(unitBoxGeo, MAT.chimCap);
        cap.position.set(chx, chTop, chz);
        cap.scale.set(0.95, 0.16, 0.95);
        g.add(cap);
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.38, 10), MAT.chimPot);
        pot.position.set(chx, chTop + 0.24, chz);
        g.add(pot);
      }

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

    const ribbon = (pts: [number, number][], w: number, mat: THREE.Material, lift = 0.06) => {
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
        const edgeLift = i === 0 || i === n ? -0.04 : lift;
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

    // Instanced distant horizon hills common to outdoor biomes (no ink pass needed at 700..1050m)
    if (biome !== 'lab_workshop' && biome !== 'supermarket') {
      const hillGeo = this.getGeo('horizon_hill', () => new THREE.SphereGeometry(1, 10, 6));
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
      const h1 = this.addInstanced(hillGeo, MAT.hill, mats1, false, false);
      const h2 = this.addInstanced(hillGeo, MAT.hill2, mats2, false, false);
      if (h1) h1.userData.noND = true;
      if (h2) h2.userData.noND = true;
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

      // Batch all background shrub trees into 2 InstancedMeshes (smooth spheres avoid facet creases)
      const shrubGeo = new THREE.SphereGeometry(1, 10, 8);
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
          dummy.scale.set(bs, bs * 0.78, bs);
          dummy.updateMatrix();
          (isLeaf1 ? leafMats1 : leafMats2).push(dummy.matrix.clone());
        }
      }
      this.addInstanced(shrubGeo, MAT.leafCanopy, leafMats1, true, true);
      this.addInstanced(shrubGeo, MAT.leafCanopy2, leafMats2, true, true);

      for (const h of VILLAGE.houses) house(h[0], h[1], h[2], h[3], h[4], h[5], h[6]);
      for (const t of VILLAGE.palms) palm(t[0], t[1], t[2]);
      for (const t of VILLAGE.trees) blobTree(t[0], t[1], t[2], MAT.leafCanopy, t[3]);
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
      for (let fi = 0; fi < VILLAGE.fields.length; fi++) {
        const fl = VILLAGE.fields[fi];
        const g = new THREE.PlaneGeometry(fl[2], fl[3]);
        g.rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(g, fl[4] ? MAT.mustard : MAT.paddy);
        m.position.set(fl[0], 0.07 + (fi % 2) * 0.008, fl[1]);
        m.rotation.y = fl[5] || 0;
        this.addW(m, false, true);
      }

      ribbon(ROAD, 8, MAT.lane, 0.095);
      ribbon(LANE, 4.5, MAT.lane, 0.065);
      this.routeLong = routeLine(ROAD, '#e8382e', 5.5);
      this.routeShort = routeLine(SHORT, '#3fd15a', 5.5);
      this.shortRoad = ribbon(SHORT, 3.6, MAT.lane, 0.075);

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
      blobTree(CLINIC[0] - 7, CLINIC[1] - 2, 2.2, MAT.leafCanopy, 2.5);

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
      const addPlazaClutter = (obj: THREE.Object3D, cast = true, recv = true) => {
        obj.userData.isTownPlazaClutter = true;
        this.townPlazaClutter.push(obj);
        return this.addW(obj, cast, recv);
      };
      addPlazaClutter(ribbon([[0, 60], [0, -40]], 7.5, MAT.stoneRibbon, 0.055), false, true);
      addPlazaClutter(ribbon([[-50, 8], [50, 8]], 7.5, MAT.stoneRibbon, 0.085), false, true);
      const plazaTrim = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 5.8, 0.16, 24), MAT.stone);
      plazaTrim.position.set(0, 0.07, 8);
      addPlazaClutter(plazaTrim, false, true);
      const fountainBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.6, 0.58, 20), MAT.stone);
      fountainBase.position.set(0, 0.29, 8);
      addPlazaClutter(fountainBase);
      const fountainCoping = new THREE.Mesh(new THREE.TorusGeometry(3.22, 0.18, 8, 24), MAT.trimStone);
      fountainCoping.rotation.x = Math.PI / 2;
      fountainCoping.position.set(0, 0.72, 8);
      addPlazaClutter(fountainCoping);
      const fountainPool = new THREE.Mesh(new THREE.CylinderGeometry(2.85, 2.85, 0.12, 20), MAT.water);
      fountainPool.position.set(0, 0.62, 8);
      addPlazaClutter(fountainPool, false, true);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.55, 2.2, 12), MAT.stone);
      col.position.set(0, 1.3, 8);
      addPlazaClutter(col);
      const spout = new THREE.Mesh(new THREE.SphereGeometry(0.48, 12, 10), MAT.water);
      spout.position.set(0, 2.48, 8);
      addPlazaClutter(spout, false, false);
      this.animatedEnv.fountainWater.push(spout);

      for (const [x, z, rot, k] of [
        [-11.5, 24, Math.PI / 2, 0],
        [-12.5, 10, Math.PI / 2, 1],
        [-11.5, -6, Math.PI / 2, 3],
        [11.5, 22, -Math.PI / 2, 2],
        [12.5, 6, -Math.PI / 2, 4],
        [11.5, -8, -Math.PI / 2, 5],
        [-6.5, -20, 0, 0],
        [6.5, -20, 0, 3],
      ] as [number, number, number, number][]) {
        const hGroup = house(x, z, 6.4, 4.8, 3.8 + (k % 2) * 1.4, rot, k);
        hGroup.userData.isTownPlazaClutter = true;
        this.townPlazaClutter.push(hGroup);
      }
      for (const [hx, hz, hr] of [
        [-7.5, 20, Math.PI / 2],
        [7.5, 20, Math.PI / 2],
        [-7.5, -4, Math.PI / 2],
        [7.5, -4, Math.PI / 2],
      ] as const) {
        const hg = hedgeBox(hx, hz, 3.2, 1.15, 0.95, hr);
        hg.userData.isTownPlazaClutter = true;
        this.townPlazaClutter.push(hg);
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
        this.townPlazaClutter.push(globe);
      }
      const postIm = this.addInstanced(postGeo, MAT.metal, postMats, true, true);
      if (postIm) this.townPlazaClutter.push(postIm);
      for (const [tx, tz] of [[-16, 18], [16, 18], [-15, -16], [15, -16]]) {
        const treeG = blobTree(tx, tz, 2.2, MAT.leafCanopy, 2.4);
        this.townPlazaClutter.push(treeG);
      }
    } else if (biome === 'bridge_river') {
      const river = new THREE.Mesh(new THREE.PlaneGeometry(600, 28), MAT.water);
      river.rotation.x = -Math.PI / 2;
      river.position.set(0, 0.05, 0);
      this.addW(river, false, true);

      // Contoured riverbanks on both sides matching terrain.ts sstep(14, 22, |z|) * 2.4
      for (const side of [-1, 1]) {
        const bankGeo = new THREE.PlaneGeometry(240, 140, 1, 24);
        bankGeo.rotateX(-Math.PI / 2);
        const bp = bankGeo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < bp.count; i++) {
          const vz = bp.getZ(i) + side * 83;
          bp.setZ(i, vz);
          const rise = sstep(14, 22, Math.abs(vz)) * 2.4;
          const bedDrop = (1 - sstep(13.2, 14.2, Math.abs(vz))) * -0.55;
          bp.setY(i, rise + bedDrop);
        }
        bankGeo.computeVertexNormals();
        this.disposables.push(bankGeo);
        this.addW(new THREE.Mesh(bankGeo, MAT.grassFlat), false, true);

        // Stone embankment quay wall & coping at z = +-13.5
        const quay = new THREE.Mesh(new THREE.BoxGeometry(220, 2.4, 2.2), MAT.stone);
        quay.position.set(0, 1.0, side * 14.2);
        this.addW(quay);
        const coping = new THREE.Mesh(new THREE.BoxGeometry(220, 0.28, 2.5), MAT.trimStone);
        coping.position.set(0, 2.26, side * 14.2);
        this.addW(coping);

        // Cobblestone quay promenade strip
        const cobbleQuay = new THREE.Mesh(new THREE.BoxGeometry(80, 0.14, 6.5), MAT.cobble);
        cobbleQuay.position.set(0, 2.36, side * 19.5);
        this.addW(cobbleQuay, false, true);
      }

      // Plank bridge deck & under-deck cross ribs (deck top at y = 1.725 matching terrain.ts)
      const deck = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.45, 34), MAT.wood);
      deck.position.set(0, 1.5, 0);
      this.addW(deck);
      const ribGeo = new THREE.BoxGeometry(6.0, 0.28, 0.34);
      const postGeo = new THREE.BoxGeometry(0.18, 1.02, 0.18);
      const dummy = new THREE.Object3D();
      const ribMats: THREE.Matrix4[] = [];
      const postMats: THREE.Matrix4[] = [];
      for (let rz = -16; rz <= 16; rz += 2) {
        dummy.position.set(0, 1.24, rz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ribMats.push(dummy.matrix.clone());
        for (const px of [-2.58, 2.58]) {
          dummy.position.set(px, 2.2, rz);
          dummy.updateMatrix();
          postMats.push(dummy.matrix.clone());
        }
      }
      this.addInstanced(ribGeo, MAT.trunk, ribMats, true, true);
      this.addInstanced(postGeo, MAT.wood, postMats, true, true);

      const pierGeo = new THREE.CylinderGeometry(0.32, 0.38, 3.2, 10);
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

      for (const px of [-2.58, 2.58]) {
        const railTop = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.14, 34), MAT.wood);
        railTop.position.set(px, 2.7, 0);
        this.addW(railTop);
        const railMid = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 34), MAT.wood);
        railMid.position.set(px, 2.22, 0);
        this.addW(railMid);
      }

      // Stone portal pylons at bridge ends + iron suspension catenary cables + bridge lanterns
      const pylonGlobeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.75, 1.35, 0.65) });
      this.disposables.push(pylonGlobeMat);
      for (const sz of [-17.2, 17.2]) {
        for (const px of [-2.85, 2.85]) {
          const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.1, 5.4, 1.1), MAT.stone);
          pylon.position.set(px, 2.7, sz);
          this.addW(pylon);
          const cap = new THREE.Mesh(new THREE.ConeGeometry(0.85, 0.9, 4), MAT.trimStone);
          cap.rotation.y = Math.PI / 4;
          cap.position.set(px, 5.85, sz);
          this.addW(cap);
          const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), pylonGlobeMat);
          bulb.position.set(px, 4.4, sz + (sz > 0 ? -0.62 : 0.62));
          root.add(bulb);
        }
      }
      for (const px of [-2.85, 2.85]) {
        const cablePts: THREE.Vector3[] = [];
        for (let i = 0; i <= 16; i++) {
          const u = i / 16;
          const zc = -17.2 + u * 34.4;
          const yc = 5.15 - Math.sin(u * Math.PI) * 1.9;
          cablePts.push(new THREE.Vector3(px, yc, zc));
        }
        const cableGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePts), 16, 0.06, 6, false);
        this.disposables.push(cableGeo);
        this.addW(new THREE.Mesh(cableGeo, MAT.metal), true, false);
      }

      ribbon([[0, 60], [0, 17]], 5.2, MAT.cobbleRibbon, 0.1);
      ribbon([[0, -17], [0, -60]], 5.2, MAT.cobbleRibbon, 0.1);
      for (const [tx, tz] of [[-10, 22], [10, 24], [-12, -22], [11, -24], [-24, 20], [22, -20]]) {
        blobTree(tx, tz, 2.4, MAT.leafCanopy, 2.6);
      }
      for (const [hx, hz] of [[-7.5, 23], [7.5, 23], [-7.5, -23], [7.5, -23]]) {
        hedgeBox(hx, hz, 3.0, 1.1, 0.95, 0);
      }
      house(-12, 32, 5.8, 4.6, 3.6, Math.PI / 2, 0);
      house(12, 30, 5.6, 4.4, 5.0, -Math.PI / 2, 3);
      house(12, -32, 5.8, 4.6, 3.6, -Math.PI / 2, 1);
      house(-12, -30, 5.6, 4.4, 5.0, Math.PI / 2, 2);
    } else if (biome === 'castle_cliff') {
      ribbon([[0, 50], [0, -10]], 6, MAT.stoneRibbon, 0.075);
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
      // Timber wall pilasters & ceiling beam for genuine interior architecture depth
      for (const bx of [-9, 9]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.65, 12, 0.7), MAT.wood);
        post.position.set(bx, 6, -11.45);
        this.addW(post);
      }
      const headerBeam = new THREE.Mesh(new THREE.BoxGeometry(36, 0.8, 1.1), MAT.wood);
      headerBeam.position.set(0, 9.2, -11.35);
      this.addW(headerBeam);
      const bench = new THREE.Mesh(new THREE.BoxGeometry(7, 1.1, 2.4), MAT.wood);
      bench.position.set(0, 0.55, -2.5);
      this.addW(bench);
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.35, 1.2), MAT.wood);
      shelf.position.set(-6, 3.6, -11.04);
      this.addW(shelf);
      const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 1.8, 12), MAT.copper);
      coil.position.set(-2.0, 2.0, -2.5);
      this.addW(coil);
      const globeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.85, 1.38, 0.65) });
      this.disposables.push(globeMat);
      const globe = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), globeMat);
      globe.position.set(2.0, 1.65, -2.5);
      root.add(globe);
      this.animatedEnv.globes.push(globe);
      const gear = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.2, 8, 18), MAT.metal);
      gear.position.set(0, 4.2, -11.4);
      this.addW(gear);
      this.animatedEnv.gears.push(gear);
    } else if (biome === 'supermarket') {
      const smWallMat = this.objMat('smWall', 0xf8fafc, 'plaster');
      const smWainscotMat = this.objMat('smWainscot', 0x0f766e, 'stone');
      const smStripeMat = this.objMat('smStripe', 0xf97316, 'plaster');
      const smCeilingMat = this.objMat('smCeiling', 0xe2e8f0, 'plaster');
      const smMetalMat = this.objMat('smMetal', 0xcbd5e1, 'iron');
      const smFrameDark = this.objMat('smFrameDark', 0x334155, 'iron');
      const smGlassMat = this.objMat('smCoolerGlass', 0xbae6fd, 'plaster');
      const makeStoreSignTex = (title: string, subtitle: string, bg: string, accent: string) => {
        const cv = document.createElement('canvas');
        cv.width = 512;
        cv.height = 192;
        const ctx = cv.getContext('2d')!;
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = accent;
        ctx.fillRect(0, 0, cv.width, 22);
        ctx.fillRect(0, cv.height - 14, cv.width, 14);
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 54px "Plus Jakarta Sans", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(title, cv.width / 2, 96);
        ctx.fillStyle = '#fef3c7';
        ctx.font = 'bold 30px "Plus Jakarta Sans", Arial, sans-serif';
        ctx.fillText(subtitle, cv.width / 2, 146);
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        this.disposables.push(tex);
        const mat = new THREE.MeshLambertMaterial({ map: tex });
        this.disposables.push(mat);
        return mat;
      };

      // Perimeter interior walls + teal tiled lower wainscot + coral header stripe
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(29.2, 6.4, 0.7), smWallMat);
      backWall.position.set(0, 3.2, -12.5);
      this.addW(backWall);
      const backWainscot = new THREE.Mesh(new THREE.BoxGeometry(29.0, 1.35, 0.16), smWainscotMat);
      backWainscot.position.set(0, 0.68, -12.08);
      this.addW(backWainscot);
      const backStripe = new THREE.Mesh(new THREE.BoxGeometry(29.0, 0.18, 0.18), smStripeMat);
      backStripe.position.set(0, 1.44, -12.06);
      this.addW(backStripe);

      for (const sx of [-14.2, 14.2]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.7, 6.4, 34), smWallMat);
        sideWall.position.set(sx, 3.2, 4.5);
        this.addW(sideWall);
        const sideWainscot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.35, 33.6), smWainscotMat);
        sideWainscot.position.set(sx - Math.sign(sx) * 0.36, 0.68, 4.5);
        this.addW(sideWainscot);
        const sideStripe = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 33.6), smStripeMat);
        sideStripe.position.set(sx - Math.sign(sx) * 0.35, 1.44, 4.5);
        this.addW(sideStripe);
      }

      // Ceiling canopy + structural beams + bright overhead fluorescent light panels
      const ceiling = new THREE.Mesh(new THREE.BoxGeometry(29.4, 0.35, 34.4), smCeilingMat);
      ceiling.position.set(0, 6.35, 4.5);
      this.addW(ceiling, false, true);
      const fluorMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.45, 1.48, 1.42) });
      this.disposables.push(fluorMat);
      for (const bz of [-8, -2, 4, 10, 16]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(28.4, 0.32, 0.45), smFrameDark);
        beam.position.set(0, 6.08, bz);
        this.addW(beam, false, true);
        for (const lx of [-5.5, 0, 5.5]) {
          const lampFixture = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.1, 0.52), smMetalMat);
          lampFixture.position.set(lx, 5.95, bz + 1.8);
          this.addW(lampFixture, false, false);
          const panel = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.05, 0.38), fluorMat);
          panel.position.set(lx, 5.88, bz + 1.8);
          panel.layers.set(NOINK);
          root.add(panel);
        }
      }

      // Back-wall marquee banner + hanging overhead aisle signs
      const marketBanner = new THREE.Mesh(
        new THREE.BoxGeometry(8.8, 1.5, 0.16),
        makeStoreSignTex('FRESH MARKET', 'EVERYDAY GROCERIES & BAKERY', '#0f766e', '#f97316')
      );
      marketBanner.position.set(0, 4.75, -11.98);
      this.addW(marketBanner, false, true);

      for (const [ax, title, sub] of [
        [-6.2, 'AISLE 1', 'CEREAL · SNACKS'],
        [6.2, 'AISLE 2', 'PASTA · DRINKS'],
      ] as const) {
        const signMat = makeStoreSignTex(title, sub, '#1e3a8a', '#f59e0b');
        const signBoard = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.85, 0.1), signMat);
        signBoard.position.set(ax, 4.35, 3.0);
        this.addW(signBoard, true, false);
        for (const rx of [-0.9, 0.9]) {
          const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.55, 6), smMetalMat);
          rod.position.set(ax + rx, 5.45, 3.0);
          this.addW(rod, false, false);
        }
      }

      // Back wall refrigerated dairy/produce cooler cases stocked with 3D cartons
      const prodColors = [0xef4444, 0x3b82f6, 0xf59e0b, 0x10b981, 0xa855f7, 0xf97316];
      const prodMats = prodColors.map((c, idx) => this.objMat(`smProd_${idx}`, c, 'plaster'));
      const unitBox = new THREE.BoxGeometry(1, 1, 1);
      const prodMatrices = prodMats.map(() => [] as THREE.Matrix4[]);
      const coolerShelfMats: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();

      for (const cx of [-7.8, 0, 7.8]) {
        const cabinet = new THREE.Mesh(new THREE.BoxGeometry(6.4, 2.75, 1.15), smFrameDark);
        cabinet.position.set(cx, 1.38, -11.45);
        this.addW(cabinet);
        const backing = new THREE.Mesh(new THREE.BoxGeometry(6.0, 2.1, 0.1), smGlassMat);
        backing.position.set(cx, 1.48, -11.05);
        this.addW(backing, false, true);
        for (const sy of [0.65, 1.25, 1.85]) {
          dummy.position.set(cx, sy, -10.82);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(5.9, 0.08, 0.65);
          dummy.updateMatrix();
          coolerShelfMats.push(dummy.matrix.clone());
          for (let px = -2.4; px <= 2.4; px += 0.6) {
            const pIdx = Math.abs(Math.round((cx + px) * 3 + sy * 5)) % prodMats.length;
            dummy.position.set(cx + px, sy + 0.22, -10.78);
            dummy.scale.set(0.32, 0.36, 0.28);
            dummy.updateMatrix();
            prodMatrices[pIdx].push(dummy.matrix.clone());
          }
        }
      }

      // Two flanking 3D stocked gondola aisles at x = ±6.2, z in [-2.5..8.5]
      const gondolaBaseMats: THREE.Matrix4[] = [];
      const gondolaBackMats: THREE.Matrix4[] = [];
      for (const ax of [-6.2, 6.2]) {
        dummy.position.set(ax, 0.14, 3.0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1.25, 0.28, 11.0);
        dummy.updateMatrix();
        gondolaBaseMats.push(dummy.matrix.clone());

        dummy.position.set(ax, 1.18, 3.0);
        dummy.scale.set(0.14, 2.08, 10.9);
        dummy.updateMatrix();
        gondolaBackMats.push(dummy.matrix.clone());

        for (const sy of [0.34, 0.86, 1.38, 1.9]) {
          dummy.position.set(ax, sy, 3.0);
          dummy.scale.set(1.18, 0.07, 10.9);
          dummy.updateMatrix();
          coolerShelfMats.push(dummy.matrix.clone());
          for (let pz = -1.9; pz <= 7.9; pz += 0.65) {
            for (const sideX of [-0.34, 0.34]) {
              const pIdx = Math.abs(Math.round(ax * 2 + pz * 3 + sy * 7 + sideX * 5)) % prodMats.length;
              const h = 0.26 + ((pIdx % 3) * 0.05);
              dummy.position.set(ax + sideX, sy + 0.04 + h * 0.5, pz);
              dummy.scale.set(0.28, h, 0.42);
              dummy.updateMatrix();
              prodMatrices[pIdx].push(dummy.matrix.clone());
            }
          }
        }
      }
      this.addInstanced(unitBox.clone(), smWainscotMat, gondolaBaseMats, true, true);
      this.addInstanced(unitBox.clone(), smWallMat, gondolaBackMats, true, true);
      this.addInstanced(unitBox.clone(), smMetalMat, coolerShelfMats, true, true);
      for (let i = 0; i < prodMats.length; i++) {
        this.addInstanced(unitBox.clone(), prodMats[i], prodMatrices[i], true, true);
      }
      unitBox.dispose();
    } else if (biome === 'island_coast') {
      // Sandy beach perimeter ring
      const beachGeo = new THREE.CylinderGeometry(28.0, 31.8, 0.44, 48);
      this.disposables.push(beachGeo);
      const beach = new THREE.Mesh(beachGeo, MAT.sand);
      beach.position.set(0, 0.1, 6);
      this.addW(beach, false, true);

      // Sculpted green island landmass clearly above beach top (0.32) on the plateau and dropping below sea outside
      const islGeo = new THREE.PlaneGeometry(58, 56, 48, 48);
      islGeo.rotateX(-Math.PI / 2);
      const posAttr = islGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i);
        const vz = posAttr.getZ(i) + 6;
        posAttr.setZ(i, vz);
        const rGrass = Math.hypot(vx / 24.5, (vz - 6) / 22.5);
        const hIsland = Math.max(0.36, groundAt(vx, vz, 0, 'island_coast'));
        const h = rGrass < 0.85 ? hIsland : THREE.MathUtils.lerp(hIsland, -0.35, sstep(0.85, 1.02, rGrass));
        posAttr.setY(i, h);
      }
      islGeo.computeVertexNormals();
      this.disposables.push(islGeo);
      this.addW(new THREE.Mesh(islGeo, MAT.grass), false, true);

      // Coastal trees & shoreline boulders placed along island edge (clear of central stage)
      for (const [tx, tz] of [[-17, 16], [17, 15], [-19, 2], [19, 3], [-14, -7], [15, -6], [-8, 22], [9, 22]]) {
        blobTree(tx, tz, 1.9, MAT.leaf, 2.2);
      }
      const bGeo = new THREE.DodecahedronGeometry(1, 0);
      const dummy = new THREE.Object3D();
      const bMats: THREE.Matrix4[] = [];
      for (const [bx, bz, bs] of [[-23, -8, 1.6], [23, -7, 1.8], [-25, 11, 1.5], [24, 13, 1.7], [-12, -16, 1.3], [14, -15, 1.4]]) {
        dummy.position.set(bx, Math.max(0.1, groundAt(bx, bz, 0, 'island_coast')) + bs * 0.2, bz);
        dummy.rotation.set(bx * 0.2, bz * 0.3, 0);
        dummy.scale.set(bs * 1.2, bs * 0.75, bs);
        dummy.updateMatrix();
        bMats.push(dummy.matrix.clone());
      }
      this.addInstanced(bGeo, MAT.boulder, bMats, true, true);
    } else if (biome === 'highway_gas_station') {
      // Isolated 1994 two-lane rural American highway + gas station forecourt pad + roadside desert verges
      const highwayStrip = new THREE.Mesh(new THREE.BoxGeometry(260, 0.04, 8.6), MAT.asphaltRoad);
      highwayStrip.position.set(0, 0.0, 9.5);
      this.addW(highwayStrip, false, true);

      const stripeMat = this.objMat('hwYellowStripe', 0xfacc15, 'plaster');
      const whiteLineMat = this.objMat('hwWhiteEdge', 0xe2e8f0, 'plaster');
      for (let hx = -48; hx <= 48; hx += 6.2) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.02, 0.16), stripeMat);
        dash.position.set(hx, 0.022, 9.5);
        this.addW(dash, false, true);
      }
      for (const ez of [5.35, 13.65]) {
        const edge = new THREE.Mesh(new THREE.BoxGeometry(260, 0.018, 0.14), whiteLineMat);
        edge.position.set(0, 0.022, ez);
        this.addW(edge, false, true);
      }

      // Concrete gas station apron & fuel island curb
      const apronMat = this.objMat('hwConcretePad', 0x646b76, 'stone');
      const apron = new THREE.Mesh(new THREE.BoxGeometry(26, 0.04, 15.5), apronMat);
      apron.position.set(0, -0.005, -2.5);
      this.addW(apron, false, true);

      const curbMat = this.objMat('hwIslandCurb', 0x94a3b8, 'stone');
      const pumpIsland = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.16, 1.5), curbMat);
      pumpIsland.position.set(-0.9, 0.08, -2.6);
      this.addW(pumpIsland, true, true);

      // Desert gravel shoulders & roadside wooden utility poles + distant bushes
      for (const sx of [-26, 26]) {
        const desertShoulder = new THREE.Mesh(new THREE.BoxGeometry(36, 0.35, 90), MAT.sand);
        desertShoulder.position.set(sx * 1.32, 0.12, -5);
        this.addW(desertShoulder, false, true);
      }
      const poleWood = this.objMat('hwPoleWood', 0x4b3621, 'wood', 'wood');
      for (const px of [-26, -15, 15, 26]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 7.6, 8), poleWood);
        pole.position.set(px, 3.8, 15.2);
        this.addW(pole, true, true);
        const crossArm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 1.6), poleWood);
        crossArm.position.set(px, 7.2, 15.2);
        this.addW(crossArm, true, false);
      }
      const powerWire = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 64, 5), this.objMat('hwWire', 0x1e293b, 'iron'));
      powerWire.rotation.z = Math.PI / 2;
      powerWire.position.set(0, 7.25, 15.7);
      this.addW(powerWire, false, false);
      for (const [bx, bz, bs] of [[-14.5, 2.2, 1.1], [13.5, 1.5, 1.2], [-17, -6, 1.3], [15.5, -8, 1.25]] as const) {
        blobTree(bx, bz, bs, MAT.leaf2, 0);
      }
    } else if (biome === 'historic_street') {
      // Wide historic cobblestone boulevard (|x| <= 4.65) + raised 0.18m cut-stone sidewalks + multi-story historic facades
      const roadStrip = new THREE.Mesh(new THREE.BoxGeometry(9.4, 0.04, 150), MAT.cobbleRibbon);
      roadStrip.position.set(0, -0.005, -12);
      this.addW(roadStrip, false, true);

      const walkTopMat = this.objMat('hsSidewalk', 0xbdb6a6, 'stone', 'stone');
      const curbMat = this.objMat('hsCurb', 0x8f887a, 'stone', 'stone');
      for (const side of [-1, 1] as const) {
        const walk = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.18, 150), walkTopMat);
        walk.position.set(side * 7.85, 0.09, -12);
        this.addW(walk, false, true);
        const curb = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.21, 150), curbMat);
        curb.position.set(side * 4.78, 0.105, -12);
        this.addW(curb, true, true);
      }

      // Flanking multi-story historic masonry buildings creating canyon corridor along boulevard
      const zSlots = [-68, -54, -40, -26, -12, 2, 16, 30];
      for (let i = 0; i < zSlots.length; i++) {
        const hz = zSlots[i];
        house(-14.6, hz, 11.2, 7.6, 5.8 + (i % 3) * 1.4, Math.PI / 2, i % 6);
        house(14.6, hz + 3.5, 11.2, 7.6, 6.2 + ((i + 1) % 3) * 1.3, -Math.PI / 2, (i + 3) % 6);
      }
      for (const [tx, tz] of [[-9.6, -18], [9.6, -18], [-9.6, 10], [9.6, 10]] as const) {
        blobTree(tx, tz, 1.55, MAT.leafCanopy, 2.3);
      }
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
    const sc = this.width <= 420 ? 1.05 : this.width <= 540 ? 1.15 : DW > 600 ? 1.4 : 1.45;
    const cv = document.createElement('canvas');
    cv.width = Math.round(DW * sc);
    cv.height = Math.round(DH * sc);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.anisotropy = 1;
    const geo = new THREE.PlaneGeometry(DW * SC, DH * SC);
    geo.translate(0, (DH * SC) / 2 - 25 * SC, 0);
    const mat = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
    const pullU = { value: 0.0 };
    const flipU = { value: 1 };
    patchCardShadeMaterial(mat, this.cardUniforms, pullU, flipU);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.order = 'YXZ';
    mesh.castShadow = this.actorCastShadow;
    mesh.receiveShadow = true;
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
      blending: THREE.NormalBlending,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const blob = new THREE.Mesh(bg, blobMat);
    blob.layers.set(NOINK);
    blob.renderOrder = 1;
    this.scene.add(mesh);
    this.scene.add(blob);
    this.disposables.push(tex, geo, mat, mesh.customDepthMaterial, bg, blobMat);

    const entry: CardEntry = { id, DW, DH, sc, cv, g: cv.getContext('2d')!, tex, mesh, blob, key: '', pullU, flipU };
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
      stars: [420, 210],
      creak: [300, 300],
      note: [220, 240],
      splash: [800, 800],
      ring: [600, 600],
      explosion: [500, 500],
      heat: [400, 400],
    };
    const [w, h] = FXSIZE[kind];
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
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

  private resolveShotSunDir(L: LightPreset, S: FrameState): THREE.Vector3 {
    const el = (L.el * Math.PI) / 180;
    const az = (L.az * Math.PI) / 180;
    if (this.shotPlan.usesMountainManDemo) {
      return this._lightDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
    }
    const cacheKey = `${S.shot}:${L.az}:${L.el}`;
    let cached = this.shotSunCache.get(cacheKey);
    if (!cached) {
      const shot = this.shotPlan.shots.find((sh) => sh.id === S.shot);
      let fx = 0;
      let fz = 0;
      if (shot) {
        const dx0 = shot.camStartLook[0] - shot.camStartPos[0];
        const dz0 = shot.camStartLook[2] - shot.camStartPos[2];
        const n0 = Math.hypot(dx0, dz0) || 1;
        const dx1 = shot.camEndLook[0] - shot.camEndPos[0];
        const dz1 = shot.camEndLook[2] - shot.camEndPos[2];
        const n1 = Math.hypot(dx1, dz1) || 1;
        fx = dx0 / n0 + dx1 / n1;
        fz = dz0 / n0 + dz1 / n1;
      } else {
        fx = -this._camF.x;
        fz = -this._camF.z;
      }
      const n = Math.hypot(fx, fz) || 1;
      fx /= n;
      fz /= n;
      // Rotate shot forward vector by L.az toward screen-right (-fz, fx), lifted by el
      const hx = fx * Math.cos(az) - fz * Math.sin(az);
      const hz = fz * Math.cos(az) + fx * Math.sin(az);
      cached = new THREE.Vector3(hx * Math.cos(el), Math.sin(el), hz * Math.cos(el)).normalize();
      this.shotSunCache.set(cacheKey, cached);
    }
    return this._lightDir.copy(cached);
  }

  private applyLight(L: LightPreset, S: FrameState) {
    const { environment: envArt, texture: texArt } = resolvePlanArtDirection(this.shotPlan);
    const d = this.resolveShotSunDir(L, S);
    const look = resolvePresetLook(L);
    const activeShot = this.shotPlan.shots.find((sh) => sh.id === S.shot);

    const rig = directShotLighting({
      biome: S.biome,
      presetId: look.presetId,
      light: L,
      sunDir: [d.x, d.y, d.z],
      camPos: S.cam.pos,
      camLook: S.cam.look,
      actors: S.actors,
      sceneObjects: S.sceneObjects,
      fx: S.fx,
      shot: activeShot,
      shotCount: this.shotPlan.shots.length,
      shadow: S.shadow,
      texArt,
      envArt,
      viewportWidth: this.width,
      isSoftwareGl: this.isSoftwareGl,
      maxTextureSize: this.renderer.capabilities.maxTextureSize || 4096,
      baseVignette: S.vign ?? 0.18,
    });
    this.activeRig = rig;

    // Adaptive shadow map resize only when quality profile changes
    if (rig.shadowMapSize !== this.currentShadowMapSize) {
      this.currentShadowMapSize = rig.shadowMapSize;
      this.sun.shadow.mapSize.set(rig.shadowMapSize, rig.shadowMapSize);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
      this.lastShadowSig = '';
    }

    // Layered Lighting Rig: Key + Hemisphere Sky/Biome-Ground Bounce + Cool Fill + Camera-Aware Rim + 3 Practical Point Lights
    this.sun.color.setRGB(...rig.keyColor);
    this.sun.intensity = Math.PI * rig.keyIntensity;
    this.hemi.color.setRGB(...rig.skyColor);
    this.hemi.groundColor.setRGB(...rig.groundBounceColor);
    this.hemi.intensity = Math.PI * rig.hemiIntensity;

    const c = this._shadowC.set(...rig.shadowCenter);
    const r = rig.shadowRadiusWorld;
    this.sun.position.copy(c).addScaledVector(d, 200);
    this.sun.target.position.copy(c);
    this.sun.shadow.radius = rig.shadowBlurRadius;
    this.sun.shadow.bias = rig.shadowBias;
    this.sun.shadow.normalBias = rig.shadowNormalBias;

    const fillDir = this._fillDir.set(...rig.fillDir).normalize();
    this.fillLight.position.copy(c).addScaledVector(fillDir, 120);
    this.fillLight.target.position.copy(c);
    this.fillLight.color.setRGB(...rig.fillColor);
    this.fillLight.intensity = rig.fillIntensity;

    const sc = this.sun.shadow.camera;
    sc.left = -r;
    sc.right = r;
    sc.top = r;
    sc.bottom = -r;
    sc.near = 1;
    sc.far = 420;
    sc.updateProjectionMatrix();

    const warmth = texArt.warmthShift;
    this.toneUniforms.uLitCol.value.setRGB(
      Math.max(0.2, look.twoTone.lit[0] * (1 + warmth * 0.4)),
      Math.max(0.2, look.twoTone.lit[1] * (1 + warmth * 0.1)),
      Math.max(0.2, look.twoTone.lit[2] * (1 - warmth * 0.5))
    );
    this.toneUniforms.uShadeCol.value.setRGB(...look.twoTone.shade);
    this.toneUniforms.uShadeLift.value.setRGB(...look.twoTone.lift);
    const artLock = this.shotPlan.artDirectionLock;
    const artLockDefaults = resolveArtLockTintDefaults(artLock, L.id);
    this.toneUniforms.uLambert.value = Math.min(1.15, Math.max(0.35, look.twoTone.lambert * texArt.materialContrast));
    this.toneUniforms.uSideK.value = look.twoTone.sideK;
    this.toneUniforms.uTerm.value = artLock
      ? artLock.shadingMode === 'flat_cel'
        ? Math.min(look.twoTone.term, artLockDefaults.terminatorCrispness)
        : (look.twoTone.term + artLockDefaults.terminatorCrispness) * 0.5
      : look.twoTone.term;
    this.toneUniforms.uRelief.value = texArt.microRelief;
    this.toneUniforms.uSpecBoost.value = texArt.specularBoost;
    this.toneUniforms.uKeyIntensity.value = rig.keyIntensity;
    this.toneUniforms.uAmbientK.value = rig.hemiIntensity;
    this.toneUniforms.uRimDir.value.set(...rig.rimDir).normalize();
    this.toneUniforms.uRimCol.value.setRGB(...rig.rimColor);
    this.toneUniforms.uRimIntensity.value = rig.rimIntensity;
    this.toneUniforms.uEnvIntensity.value = rig.envIntensity;
    this.toneUniforms.uGndBounceCol.value.setRGB(...rig.groundBounceColor);

    // Merge directed rig pointLights + customEnvironment practicalLights (up to 3 slots)
    const customPracticals = this.shotPlan.customEnvironment?.practicalLights || [];
    for (let i = 0; i < 3; i++) {
      const pl = rig.pointLights[i];
      if (pl) {
        this.toneUniforms.uPointPos.value[i].set(pl.pos[0], pl.pos[1], pl.pos[2], pl.radius);
        this.toneUniforms.uPointCol.value[i].set(
          pl.color[0] * pl.intensity,
          pl.color[1] * pl.intensity,
          pl.color[2] * pl.intensity
        );
      } else {
        const cp = customPracticals[i - rig.pointLights.length];
        if (cp) {
          const c = new THREE.Color(cp.colorHex).convertSRGBToLinear();
          this.toneUniforms.uPointPos.value[i].set(cp.x, cp.y, cp.z, cp.radius);
          this.toneUniforms.uPointCol.value[i].set(c.r * cp.intensity, c.g * cp.intensity, c.b * cp.intensity);
        } else {
          this.toneUniforms.uPointPos.value[i].set(0, 0, 0, 0);
          this.toneUniforms.uPointCol.value[i].set(0, 0, 0);
        }
      }
    }

    this.cardUniforms.uCharTint.value.setRGB(...look.twoTone.charTint);
    this.cardUniforms.uCharShade.value = look.twoTone.charShade;
    this.cardUniforms.uCharGrad.value = look.twoTone.charGrad;
    this.cardUniforms.uBodyGrad.value = look.twoTone.bodyGrad;
    this.cardUniforms.uSideTint.value.setRGB(...look.twoTone.sideTint);
    this.cardUniforms.uKeyK.value = rig.keyIntensity;
    this.cardUniforms.uAmbientK.value = rig.hemiIntensity;
    this.cardUniforms.uRimCol.value.setRGB(...rig.rimColor);
    this.cardUniforms.uRimK.value = rig.rimIntensity;

    this.waterUniforms.uWaterNear.value.set(look.twoTone.water.near).convertSRGBToLinear();
    this.waterUniforms.uWaterMid.value.set(look.twoTone.water.mid).convertSRGBToLinear();
    this.waterUniforms.uWaterFar.value.set(look.twoTone.water.far).convertSRGBToLinear();
    this.waterUniforms.uWaterCrest.value.set(look.twoTone.water.crest).convertSRGBToLinear();
    this.waterUniforms.uWaterTrough.value.set(look.twoTone.water.trough).convertSRGBToLinear();
    this.waterUniforms.uWaterGlint.value.set(look.twoTone.water.glint).convertSRGBToLinear();
    this.waterUniforms.uScaleNear.value = look.twoTone.water.scaleNear;
    this.waterUniforms.uScaleFar.value = look.twoTone.water.scaleFar;

    this.blobTint.setRGB(...look.twoTone.blob);
    this.propContactMat.color.setRGB(
      this.blobTint.r * 0.34,
      this.blobTint.g * 0.34,
      this.blobTint.b * 0.42
    );
    this.actorCastShadow = look.twoTone.actorShadow;

    const adjustSkySat = (hex: string, target: THREE.Color) => {
      target.set(hex).convertSRGBToLinear();
      const luma = target.r * 0.2126 + target.g * 0.7152 + target.b * 0.0722;
      const lockSat = artLock?.artStyle === 'noir_ink_cartoon' ? 0.72 : artLock?.artStyle === 'vintage_cel' ? 1.12 : 1.0;
      target.r = Math.max(0, luma + (target.r - luma) * envArt.skySaturation * lockSat);
      target.g = Math.max(0, luma + (target.g - luma) * envArt.skySaturation * lockSat);
      target.b = Math.max(0, luma + (target.b - luma) * envArt.skySaturation * lockSat);
    };
    adjustSkySat(look.sky.colors[0], this.skyMat.uniforms.skyC0.value);
    adjustSkySat(look.sky.colors[1], this.skyMat.uniforms.skyC1.value);
    adjustSkySat(look.sky.colors[2], this.skyMat.uniforms.skyC2.value);
    adjustSkySat(look.sky.colors[3], this.skyMat.uniforms.skyC3.value);
    this.skyMat.uniforms.skyStops.value.set(...look.sky.stops);
    this.skyMat.uniforms.sunDir.value.copy(d);
    this.skyMat.uniforms.sunCol.value.setRGB(L.sun[0] * 0.6, L.sun[1] * 0.5, L.sun[2] * 0.4);
    this.skyMat.uniforms.sunSize.value = L.disc || 0;

    // Feed live procedural IBL sky horizon & zenith colors to all materials
    this.toneUniforms.uSkyHorCol.value.copy(this.skyMat.uniforms.skyC0.value);
    this.toneUniforms.uSkyTopCol.value.copy(this.skyMat.uniforms.skyC3.value);

    const showSunSprite = (L.disc || 0) > 0 && d.y > 0.02;
    this.sunDisc.visible = this.sunHalo.visible = showSunSprite;
    if (showSunSprite) {
      this.sunDisc.position.copy(this.camera.position).addScaledVector(d, 900);
      this.sunDisc.scale.setScalar(2 * 900 * Math.tan(THREE.MathUtils.degToRad(L.id === 'golden' ? 1.85 : 1.35)));
      this.sunHalo.position.copy(this.sunDisc.position);
      this.sunHalo.scale.setScalar(2 * 900 * Math.tan(THREE.MathUtils.degToRad(L.id === 'golden' ? 22 : 14)));
      (this.sunHalo.material as THREE.SpriteMaterial).color
        .setRGB(L.sun[0] * 0.85, L.sun[1] * 0.65, L.sun[2] * 0.45);
    }

    // Project volumetric light source to screen UV (only active when source is broadly in front of lens)
    if (rig.volumetricStrength > 0.01) {
      const sx = rig.volumetricSourcePos[0] - this.camera.position.x;
      const sy = rig.volumetricSourcePos[1] - this.camera.position.y;
      const sz = rig.volumetricSourcePos[2] - this.camera.position.z;
      const sLen = Math.hypot(sx, sy, sz) || 1;
      // Camera forward is -_camF in Three.js
      const fwdDot = -(sx * this._camF.x + sy * this._camF.y + sz * this._camF.z) / sLen;
      this._volProj.set(...rig.volumetricSourcePos).project(this.camera);
      const u = THREE.MathUtils.clamp(this._volProj.x * 0.5 + 0.5, -0.35, 1.35);
      const v = THREE.MathUtils.clamp(this._volProj.y * 0.5 + 0.5, -0.25, 1.35);
      this.volMat.uniforms.uLightUv.value.set(u, v);
      this.volMat.uniforms.uVolColor.value.setRGB(...rig.volumetricColor);
      this._volVisible = fwdDot > -0.15 ? THREE.MathUtils.smoothstep(fwdDot, -0.15, 0.55) : 0;
    } else {
      this._volVisible = 0;
    }

    const fog = this.scene.fog as THREE.Fog;
    fog.color.set(L.hor).convertSRGBToLinear();
    const atmoFogBoost = envArt.atmosphere === 'misty' ? 1.2 : envArt.atmosphere === 'nocturne' ? 1.15 : 1.0;
    const fogFactor = Math.max(0.35, envArt.fogDensity * atmoFogBoost);
    fog.near = L.fog[0] / fogFactor;
    fog.far = L.fog[1] / fogFactor;

    this.ssaoMat.uniforms.uAoRadius.value = rig.aoRadius;
    this.bloomExtractMat.uniforms.uThreshold.value = rig.bloomThreshold;
    this.bloomExtractMat.uniforms.expo.value = rig.exposure;

    this.inkMat.uniforms.px.value = this.px * texArt.inkWeight * artLockDefaults.outlineWeightScale;
    this.inkMat.uniforms.inkK.value = Math.min(0.98, Math.max(0.45, 0.96 * (0.85 + 0.15 * texArt.inkWeight)));
    this.inkMat.uniforms.uSilhouetteOnly.value = 1.0;
    this.inkMat.uniforms.inkCol.value.setHex(
      artLock?.artStyle === 'noir_ink_cartoon' ? 0x090d14 : artLock?.artStyle === 'vintage_cel' ? 0x161210 : 0x030303
    );
    this.inkMat.uniforms.fogCol.value.copy(fog.color);
    this.inkMat.uniforms.expo.value = rig.exposure;
    this.inkMat.uniforms.uContrast.value = rig.contrastBoost * (artLock?.artStyle === 'noir_ink_cartoon' ? 1.08 : 1.0);
    this.inkMat.uniforms.uAoStrength.value = rig.aoStrength;
    this.inkMat.uniforms.uBloomStrength.value = rig.bloomStrength;
    this.inkMat.uniforms.uVolStrength.value = rig.volumetricStrength * this._volVisible;
    this.inkMat.uniforms.uGradeKy.value = [...look.grade.ky];
    this.inkMat.uniforms.uGradeKm.value = [...look.grade.km];
    const styleSatMul = artLock?.artStyle === 'noir_ink_cartoon' ? 0.74 : artLock?.artStyle === 'vintage_cel' ? 1.1 : 1.0;
    const satBoost = (0.82 + 0.18 * envArt.skySaturation) * styleSatMul;
    this.inkMat.uniforms.uGradeSat.value.set(
      look.grade.sat[0] * satBoost,
      look.grade.sat[1] * satBoost,
      look.grade.sat[2] * satBoost
    );
    this.inkMat.uniforms.uTintS.value.set(...look.grade.tintS);
    this.inkMat.uniforms.uTintM.value.set(...look.grade.tintM);
    this.inkMat.uniforms.uTintH.value.set(...look.grade.tintH);
    this.inkMat.uniforms.uGradeAmt.value = look.grade.amount;
  }

  private drawActor(p: Pen, a: FrameActor) {
    const faceBrightness =
      this.shotPlan?.artDirectionLock?.artStyle &&
      this.shotPlan.artDirectionLock.artStyle !== 'toon_short'
        ? 1.0
        : 0.93;
    const opts = { faceBrightness, ...(a.opts || {}) };
    if (a.kind === 'front') bodyFrontX(p, a.outfit, opts);
    else bodySideX(p, a.outfit, opts);
  }

  /** Preload and background-key the generated character models before frame rendering starts. */
  async prepareCharacterImages(): Promise<void> {
    const urls = Array.from(new Set(
      (this.shotPlan.characters || []).map((character) => character.modelImageUrl).filter((url): url is string => Boolean(url))
    ));
    await Promise.all(urls.map(async (url) => {
      if (this.characterImages.has(url)) return;
      try {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = url;
        if (typeof image.decode === 'function') {
          await image.decode();
        } else {
          await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error(`Could not load character sprite ${url}`));
          });
        }

        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx || canvas.width === 0 || canvas.height === 0) return;
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

        // SpriteGen deliberately uses a white background. Remove only the white
        // region connected to the image edges so white clothing/eyes remain opaque.
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const { data } = frame;
        const width = canvas.width;
        const height = canvas.height;
        const total = width * height;
        const visited = new Uint8Array(total);
        const stack = new Int32Array(total);
        let stackSize = 0;
        const isBackground = (pixel: number): boolean => {
          const offset = pixel * 4;
          const r = data[offset];
          const g = data[offset + 1];
          const b = data[offset + 2];
          return r >= 232 && g >= 232 && b >= 232 && Math.max(r, g, b) - Math.min(r, g, b) <= 24;
        };
        const enqueue = (pixel: number) => {
          if (pixel < 0 || pixel >= total || visited[pixel] || !isBackground(pixel)) return;
          visited[pixel] = 1;
          stack[stackSize++] = pixel;
        };
        for (let x = 0; x < width; x++) {
          enqueue(x);
          enqueue((height - 1) * width + x);
        }
        for (let y = 1; y < height - 1; y++) {
          enqueue(y * width);
          enqueue(y * width + width - 1);
        }
        while (stackSize > 0) {
          const pixel = stack[--stackSize];
          data[pixel * 4 + 3] = 0;
          const x = pixel % width;
          const y = (pixel / width) | 0;
          if (x > 0) enqueue(pixel - 1);
          if (x + 1 < width) enqueue(pixel + 1);
          if (y > 0) enqueue(pixel - width);
          if (y + 1 < height) enqueue(pixel + width);
        }
        ctx.putImageData(frame, 0, 0);
        this.characterImages.set(url, canvas);
      } catch (error) {
        // Rendering has a fully featured procedural actor fallback; a failed
        // sprite load must never stop lip-sync, scene rendering, or MP4 export.
        console.warn(`[CartoonEngine] character model image unavailable (${url}):`, error);
      }
    }));
  }

  private drawCharacterModel(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, actor?: FrameActor): void {
    const maxWidth = 548;
    const maxHeight = 960;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const opts = actor?.opts || {};
    const gait = Number(opts.phase ?? opts.gait ?? 0);
    const isMoving = opts.mode === 'walk' || opts.mode === 'run' || opts.mode === 'march' || opts.mode === 'stroll';
    const bobY = isMoving ? -Math.abs(Math.sin(gait * Math.PI * 2)) * (opts.mode === 'run' ? 28 : 16) : 0;
    const strideSquash = isMoving ? 1 + Math.sin(gait * Math.PI * 4) * 0.022 : 1;
    const talkOpen = spriteTalkMouthOpenness(opts.talkMouth);
    const talkBounce = talkOpen > 0 ? Math.sin(talkOpen * Math.PI) * 0.018 : 0;
    const tiltRad = (((Number(opts.tilt || 0) + Number(opts.headTilt || 0) * 0.4) * Math.PI) / 180) + (isMoving ? Math.sin(gait * Math.PI * 2) * 0.04 : 0);

    ctx.save();
    ctx.translate(300, 990 + bobY);
    ctx.rotate(tiltRad);
    ctx.scale(1 / (strideSquash + talkBounce), strideSquash + talkBounce);
    ctx.drawImage(image, -width / 2, -height, width, height);
    ctx.restore();
  }

  private canUseGeneratedCharacterModel(actor: FrameActor): boolean {
    return shouldUseSpriteCharacterModel(actor);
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
      case 'stars': fxStars(p, s.t ?? 0); break;
      case 'creak': fxCreak(p, s.t ?? 0); break;
      case 'note': fxNote(p, s.seed || 0, s.col || '#1f2a44'); break;
      case 'splash': fxSplash(p, s.t ?? 0); break;
      case 'ring': fxRing(p, s.t ?? 0); break;
      case 'explosion': fxExplosion(p, s.t ?? 0); break;
      case 'heat': fxHeat(p, s.t ?? 0); break;
    }
  }

  setTiming(timing: TimingSummary | null) {
    this.timing = timing;
  }

  private objMat(
    key: string,
    colorHex: number,
    matClass: MaterialClass = 'plaster',
    projKey?: 'wood' | 'stone',
    emissiveHex?: number
  ): THREE.MeshLambertMaterial | THREE.MeshPhongMaterial {
    const cacheKey = `${key}_${colorHex.toString(16)}_${matClass}_${projKey || ''}_${emissiveHex || 0}`;
    const existing = this.objMatCache.get(cacheKey);
    if (existing) return existing as THREE.MeshLambertMaterial | THREE.MeshPhongMaterial;
    const isPhong = matClass === 'iron' || matClass === 'copper';
    const worldProj = projKey ? this.worldProjSpecs.get(projKey) : undefined;
    const mat = isPhong
      ? patchTwoToneMaterial(
          new THREE.MeshPhongMaterial({ color: colorHex, shininess: matClass === 'copper' ? 68 : 42, specular: 0xc2d0e0 }),
          this.toneUniforms,
          worldProj,
          true,
          matClass
        )
      : patchTwoToneMaterial(
          new THREE.MeshLambertMaterial({
            color: colorHex,
            ...(emissiveHex !== undefined ? { emissive: emissiveHex, emissiveIntensity: 1.65 } : {}),
          }),
          this.toneUniforms,
          worldProj,
          false,
          matClass
        );
    this.objMatCache.set(cacheKey, mat);
    this.disposables.push(mat);
    return mat;
  }

  private addPropContactShadow(g: THREE.Group, w: number, d: number, y = 0.03) {
    let geo = this.sharedGeos.get('propContactQuad');
    if (!geo) {
      geo = new THREE.PlaneGeometry(1, 1);
      geo.rotateX(-Math.PI / 2);
      this.sharedGeos.set('propContactQuad', geo);
      this.disposables.push(geo);
    }
    const shadowQuad = new THREE.Mesh(geo, this.propContactMat);
    shadowQuad.position.set(0, y, 0);
    shadowQuad.scale.set(w, 1, d);
    shadowQuad.layers.set(NOINK);
    shadowQuad.renderOrder = 1;
    shadowQuad.userData.propContactShadow = true;
    g.add(shadowQuad);
  }

  private factionColor(faction?: SceneObjectPlacement['faction']): number {
    if (faction === 'british') return 0xdc2626;
    if (faction === 'german') return 0x1e293b;
    if (faction === 'american') return 0x1d4ed8;
    return 0xd97706;
  }

  private buildProceduralPartGeometry(p: ProceduralPartSpec, collectDisposables: { dispose: () => void }[]): THREE.BufferGeometry {
    return buildSharedPartGeometry(p, collectDisposables);
  }

  private buildProceduralCompositeGroup(
    spec: ProceduralModelSpec,
    extraDisposables?: { dispose: () => void }[]
  ): THREE.Group {
    const g = new THREE.Group();
    const wrap = new THREE.Group();
    const trash = extraDisposables || this.disposables;

    for (const p of spec.parts || []) {
      const geo = this.buildProceduralPartGeometry(p, trash);
      const colHex = new THREE.Color(p.colorHex || '#8b5e3c').getHex();
      const emisHex = p.emissiveHex ? new THREE.Color(p.emissiveHex).getHex() : undefined;
      const projKey =
        p.materialClass === 'wood' ? 'wood' : p.materialClass === 'stone' ? 'stone' : undefined;
      const mat = this.objMat(`proc_${p.materialClass}`, colHex, p.materialClass, projKey, emisHex);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(p.position[0], p.position[1], p.position[2]);
      if (p.rotation) mesh.rotation.set(p.rotation[0], p.rotation[1], p.rotation[2]);
      if (p.scale) mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const useInk = p.inkOutline ?? spec.inkOutline ?? true;
      if (useInk === false) {
        mesh.layers.set(NOINK);
      } else {
        mesh.userData.isWorld = true;
      }
      if (p.motion && p.motion !== 'none') {
        mesh.userData.procMotion = p.motion;
        mesh.userData.baseY = p.position[1];
        mesh.userData.baseRotZ = p.rotation?.[2] ?? 0;
      }
      wrap.add(mesh);
    }

    // Measure actual generated Box3 and seat exact bottom flush on y = 0
    const box = new THREE.Box3().setFromObject(wrap);
    if (Number.isFinite(box.min.y)) {
      wrap.position.y -= box.min.y;
    }
    g.add(wrap);

    this.addPropContactShadow(
      g,
      Math.max(0.85, (spec.boundsHalfW || 0.7) * 2.25),
      Math.max(0.85, (spec.boundsHalfD || 0.7) * 2.25)
    );
    return g;
  }

  private disposeCustomEnv() {
    if (this.customEnvRoot) {
      this.scene.remove(this.customEnvRoot);
      this.customEnvRoot = null;
    }
    for (const d of this.customEnvDisposables) d.dispose();
    this.customEnvDisposables = [];
    this.customEnvAnimated = [];
    this.customEnvKey = '';
  }

  private syncCustomEnvironmentLayer(customEnv?: CustomEnvironmentSpec | null, biome?: EnvironmentBiome) {
    const showCustom = Boolean(customEnv && !this.shotPlan.usesMountainManDemo);
    const hidePlaza = Boolean(showCustom && biome === 'town_square');
    for (const c of this.townPlazaClutter) {
      c.visible = !hidePlaza;
    }

    if (!showCustom || !customEnv) {
      if (this.customEnvRoot) this.disposeCustomEnv();
      return;
    }

    const sig = `${customEnv.id}:${styleSignatureFromLock(this.shotPlan.artDirectionLock)}:${customEnv.groundColorHex}:${customEnv.wallColorHex || ''}:${customEnv.landmarks.length}`;
    if (sig === this.customEnvKey && this.customEnvRoot) {
      this.customEnvRoot.visible = true;
      return;
    }

    this.disposeCustomEnv();
    this.customEnvKey = sig;
    const root = new THREE.Group();
    this.customEnvRoot = root;
    this.scene.add(root);

    const addPart = (mesh: THREE.Object3D, cast = true, recv = true) => {
      mesh.castShadow = cast;
      mesh.receiveShadow = recv;
      mesh.userData.isWorld = true;
      root.add(mesh);
      return mesh;
    };

    // Ground slab / floor plane with style-harmonized texture projection
    const gCol = new THREE.Color(customEnv.groundColorHex || '#a89f91').getHex();
    const gMatClass: MaterialClass =
      customEnv.groundStyle === 'wood_plank'
        ? 'wood'
        : customEnv.groundStyle === 'grass'
          ? 'foliage'
          : customEnv.groundStyle === 'dirt' || customEnv.groundStyle === 'sand'
            ? 'soil'
            : 'stone';
    const gProj =
      customEnv.groundStyle === 'wood_plank' ? 'wood' : gMatClass === 'stone' ? 'stone' : undefined;
    const groundMat = this.objMat('customEnvGround', gCol, gMatClass, gProj);
    const floorW = customEnv.roomBounds ? customEnv.roomBounds.halfW * 2 + 1.2 : 68;
    const floorD = customEnv.roomBounds ? customEnv.roomBounds.maxZ - customEnv.roomBounds.minZ + 2 : 68;
    const floorZ = customEnv.roomBounds
      ? (customEnv.roomBounds.minZ + customEnv.roomBounds.maxZ) * 0.5
      : 4;
    const floorGeo = new THREE.BoxGeometry(floorW, 0.08, floorD);
    this.customEnvDisposables.push(floorGeo);
    const floorMesh = new THREE.Mesh(floorGeo, groundMat);
    floorMesh.position.set(0, 0.025, floorZ);
    addPart(floorMesh, false, true);

    if (customEnv.pathOrRoad) {
      const pCol = new THREE.Color(customEnv.pathOrRoad.colorHex).getHex();
      const pClass: MaterialClass = customEnv.pathOrRoad.kind === 'carpet' ? 'fabric' : 'stone';
      const pGeo = new THREE.BoxGeometry(customEnv.pathOrRoad.width, 0.04, floorD - 1);
      this.customEnvDisposables.push(pGeo);
      const pMesh = new THREE.Mesh(pGeo, this.objMat('customEnvPath', pCol, pClass));
      pMesh.position.set(0, 0.068, floorZ);
      addPart(pMesh, false, true);
    }

    // Room enclosure (walls, wainscot trim, timber/stone pilasters, windows)
    if (customEnv.roomBounds) {
      const rb = customEnv.roomBounds;
      const wallHex = new THREE.Color(customEnv.wallColorHex || '#e5d8c2').getHex();
      const accentHex = new THREE.Color(customEnv.accentColorHex || '#7c4a2d').getHex();
      const wallMat = this.objMat('customEnvWall', wallHex, 'plaster');
      const trimMat = this.objMat('customEnvTrim', accentHex, 'wood', 'wood');
      const totalD = rb.maxZ - rb.minZ;
      const midZ = (rb.minZ + rb.maxZ) * 0.5;

      if (rb.hasBackWall) {
        const bwGeo = new THREE.PlaneGeometry(rb.halfW * 2 + 0.8, rb.wallHeight);
        this.customEnvDisposables.push(bwGeo);
        const bw = new THREE.Mesh(bwGeo, wallMat);
        bw.position.set(0, rb.wallHeight * 0.5, rb.minZ);
        addPart(bw, false, true);

        const wainGeo = new THREE.BoxGeometry(rb.halfW * 2 + 0.4, 1.1, 0.16);
        this.customEnvDisposables.push(wainGeo);
        const wain = new THREE.Mesh(wainGeo, trimMat);
        wain.position.set(0, 0.55, rb.minZ + 0.12);
        addPart(wain, false, true);

        for (const px of [-rb.halfW * 0.6, 0, rb.halfW * 0.6]) {
          const pilGeo = new THREE.BoxGeometry(0.45, rb.wallHeight, 0.24);
          this.customEnvDisposables.push(pilGeo);
          const pil = new THREE.Mesh(pilGeo, trimMat);
          pil.position.set(px, rb.wallHeight * 0.5, rb.minZ + 0.14);
          addPart(pil, true, true);
        }

        if (rb.hasWindows) {
          const winMat = new THREE.MeshBasicMaterial({
            color: new THREE.Color(rb.windowGlowHex || '#fde68a'),
          });
          this.customEnvDisposables.push(winMat);
          for (const wx of [-rb.halfW * 0.35, rb.halfW * 0.35]) {
            const winFrameGeo = new THREE.BoxGeometry(2.1, 2.2, 0.16);
            const winPaneGeo = new THREE.BoxGeometry(1.75, 1.85, 0.12);
            this.customEnvDisposables.push(winFrameGeo, winPaneGeo);
            const frame = new THREE.Mesh(winFrameGeo, trimMat);
            frame.position.set(wx, rb.wallHeight * 0.54, rb.minZ + 0.14);
            addPart(frame, true, true);
            const pane = new THREE.Mesh(winPaneGeo, winMat);
            pane.position.set(wx, rb.wallHeight * 0.54, rb.minZ + 0.2);
            pane.layers.set(NOINK);
            root.add(pane);
          }
        }
      }

      if (rb.hasSideWalls) {
        // Inward-facing single-sided walls cull automatically when orbiting outside the room
        const swGeo = new THREE.PlaneGeometry(totalD + 0.8, rb.wallHeight);
        this.customEnvDisposables.push(swGeo);
        for (const sx of [-rb.halfW, rb.halfW]) {
          const sw = new THREE.Mesh(swGeo, wallMat);
          sw.position.set(sx, rb.wallHeight * 0.5, midZ);
          sw.rotation.y = sx < 0 ? Math.PI / 2 : -Math.PI / 2;
          addPart(sw, false, true);
        }
      }
    }

    // Build custom composite 3D landmarks
    for (const lm of customEnv.landmarks || []) {
      const grp = this.buildProceduralCompositeGroup(lm.modelSpec, this.customEnvDisposables);
      const y0 = biome ? groundAt(lm.x, lm.z, 0, biome) : 0;
      grp.position.set(lm.x, Math.max(0.04, y0), lm.z);
      if (lm.rotY) grp.rotation.y = lm.rotY;
      if (lm.scale) grp.scale.setScalar(lm.scale);
      grp.traverse((child) => {
        if ((child as THREE.Mesh).isMesh && child.userData.procMotion && child.userData.procMotion !== 'none') {
          this.customEnvAnimated.push({
            mesh: child,
            motion: child.userData.procMotion,
            baseY: child.userData.baseY ?? child.position.y,
            baseRotZ: child.userData.baseRotZ ?? child.rotation.z,
          });
        }
      });
      root.add(grp);
    }

    // GPU-instanced scatter props with seeded scale & color variation
    const dummy = new THREE.Object3D();
    for (let si = 0; si < (customEnv.scatter || []).length; si++) {
      const sc = customEnv.scatter![si];
      const count = Math.max(1, Math.min(80, sc.count));
      const baseGeo =
        sc.kind === 'tree'
          ? new THREE.DodecahedronGeometry(0.9, 1)
          : sc.kind === 'rock'
            ? new THREE.DodecahedronGeometry(0.7, 0)
            : sc.kind === 'column' || sc.kind === 'lamp'
              ? new THREE.CylinderGeometry(0.18, 0.24, 2.4, 10)
              : new THREE.BoxGeometry(0.75, 0.72, 0.75);
      this.customEnvDisposables.push(baseGeo);
      const matClass: MaterialClass =
        sc.kind === 'tree' || sc.kind === 'bush'
          ? 'foliage'
          : sc.kind === 'rock' || sc.kind === 'column'
            ? 'stone'
            : sc.kind === 'lamp'
              ? 'iron'
              : 'wood';
      const mat = this.objMat(`envScatter_${sc.kind}_${si}`, new THREE.Color(sc.colorHex).getHex(), matClass);
      const im = new THREE.InstancedMesh(baseGeo, mat, count);
      const baseColor = new THREE.Color(sc.colorHex);
      const jitterColor = new THREE.Color();
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + si * 0.7;
        const t = ((i * 37 + si * 19) % 100) / 100;
        const rad = sc.minRadius + t * (sc.maxRadius - sc.minRadius);
        const px = Math.cos(ang) * rad;
        const pz = Math.sin(ang) * rad - 2;
        const sMin = sc.scaleRange[0];
        const sMax = sc.scaleRange[1];
        const scale = sMin + (((i * 53) % 100) / 100) * (sMax - sMin);
        const yBase = sc.kind === 'tree' ? 1.5 * scale : sc.kind === 'column' || sc.kind === 'lamp' ? 1.2 * scale : 0.36 * scale;
        dummy.position.set(px, yBase, pz);
        dummy.rotation.set(0, ang, 0);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        const lumaJit = 0.88 + (((i * 29) % 24) / 100);
        jitterColor.copy(baseColor).multiplyScalar(lumaJit);
        im.setColorAt(i, jitterColor);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      addPart(im, true, true);
    }
  }

  private buildSceneObjectGroup(obj: SceneObjectPlacement): THREE.Group {
    const g = new THREE.Group();
    const markWorld = (root: THREE.Object3D) => {
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          if (o.layers.mask !== 1) return; // Keep NOINK helper quads out of shadow/ink passes
          o.castShadow = true;
          o.receiveShadow = true;
          o.userData.isWorld = true;
        }
      });
    };

    if (obj.kind === 'custom_3d' || obj.kind === 'generated_prop') {
      const spec =
        obj.modelSpec ||
        this.shotPlan.proceduralModels?.find(
          (m) => m.id === obj.modelId || m.id === obj.assetId || m.name === obj.label
        );
      if (spec) {
        return this.buildProceduralCompositeGroup(spec);
      }
    }

    const loadWorldTex = (url: string) => {
      let tex = this.spriteTextures.get(url);
      if (!tex) {
        tex = new THREE.TextureLoader().load(url);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);
        this.spriteTextures.set(url, tex);
        this.disposables.push(tex);
      }
      return tex;
    };

    if (obj.kind === 'custom_sprite' && obj.imageUrl) {
      const tex = loadWorldTex(obj.imageUrl);
      const geo = new THREE.PlaneGeometry(3.2, 3.2);
      geo.translate(0, 1.6, 0);
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.layers.set(NOINK);
      this.disposables.push(geo, mat);
      g.add(mesh);
      return g;
    }

    const hullWood = this.objMat('hullWood', 0x8d5e34, 'wood', 'wood');
    const darkWood = this.objMat('darkWood', 0x5c3c1e, 'wood', 'wood');
    const sailCanvas = this.objMat('sailCanvas', 0xf6efe0, 'fabric');
    const ironMat = this.objMat('iron', 0x475569, 'iron');
    const goldMat = this.objMat('gold', 0xeab308, 'copper');
    const factionMat = this.objMat('faction', this.factionColor(obj.faction), 'fabric');

    if (obj.kind === 'background_plate') {
      const w = obj.plateAspect === '9:16' ? 5.6 : obj.plateAspect === '4:1' ? 16.0 : 11.2;
      const h = obj.plateAspect === '9:16' ? 9.6 : obj.plateAspect === '4:1' ? 4.5 : 6.3;
      const plateTex = obj.imageUrl
        ? loadWorldTex(obj.imageUrl)
        : (() => {
            const cv = document.createElement('canvas');
            cv.width = 512;
            cv.height = 288;
            const ctx = cv.getContext('2d')!;
            ctx.fillStyle = '#9ec5e6';
            ctx.fillRect(0, 0, cv.width, cv.height * 0.68);
            ctx.fillStyle = '#475569';
            ctx.fillRect(0, cv.height * 0.48, cv.width, cv.height * 0.22);
            ctx.fillStyle = '#5c7c58';
            ctx.fillRect(0, cv.height * 0.68, cv.width, cv.height * 0.32);
            ctx.strokeStyle = '#241726';
            ctx.lineWidth = 10;
            ctx.strokeRect(5, 5, cv.width - 10, cv.height - 10);
            const fallbackTex = new THREE.CanvasTexture(cv);
            fallbackTex.colorSpace = THREE.SRGBColorSpace;
            this.disposables.push(fallbackTex);
            return fallbackTex;
          })();
      const plateMat = new THREE.MeshLambertMaterial({ map: plateTex, side: THREE.DoubleSide });
      const plateGeo = new THREE.BoxGeometry(w, h, 0.14);
      const plateMesh = new THREE.Mesh(plateGeo, plateMat);
      plateMesh.position.set(0, h / 2, 0);
      g.add(plateMesh);

      // Architectural frame border posts on layer 0 so ndWorld + inkMat trace silhouette ink lines around the plate
      const postL = new THREE.Mesh(new THREE.BoxGeometry(0.18, h + 0.18, 0.24), darkWood);
      postL.position.set(-w / 2 - 0.08, h / 2, 0);
      const postR = new THREE.Mesh(new THREE.BoxGeometry(0.18, h + 0.18, 0.24), darkWood);
      postR.position.set(w / 2 + 0.08, h / 2, 0);
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(w + 0.34, 0.18, 0.24), darkWood);
      railTop.position.set(0, h + 0.08, 0);
      g.add(postL, postR, railTop);
      this.disposables.push(plateMat, plateGeo);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'warship') {
      // Multi-part 19th-century naval frigate / steam warship with waterline wake
      const wakeDeep = this.objMat('wakeDeep', 0x265c87);
      wakeDeep.polygonOffset = true;
      wakeDeep.polygonOffsetFactor = -2;
      wakeDeep.polygonOffsetUnits = -2;
      const wakeFoam = this.objMat('wakeFoam', 0xdbf0fc);
      wakeFoam.polygonOffset = true;
      wakeFoam.polygonOffsetFactor = -2;
      wakeFoam.polygonOffsetUnits = -2;
      const wakeRing = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.12, 14.8), wakeDeep);
      wakeRing.position.set(0, 0.06, 0.8);
      g.add(wakeRing);
      const foamStrip = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.1, 13.6), wakeFoam);
      foamStrip.position.set(0, 0.09, 0.7);
      g.add(foamStrip);

      const hull = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.6, 11.5), hullWood);
      hull.position.set(0, 0.75, 0);
      g.add(hull);
      const bowShape = new THREE.Shape([
        new THREE.Vector2(-1.7, 0),
        new THREE.Vector2(1.7, 0),
        new THREE.Vector2(0, 3.4),
      ]);
      const bowGeo = new THREE.ExtrudeGeometry(bowShape, { depth: 1.55, bevelEnabled: false });
      bowGeo.rotateX(Math.PI / 2);
      const bow = new THREE.Mesh(bowGeo, hullWood);
      bow.position.set(0, 1.53, 5.74);
      g.add(bow);
      const gunStripe = new THREE.Mesh(new THREE.BoxGeometry(3.52, 0.36, 11.2), sailCanvas);
      gunStripe.position.set(0, 1.05, 0);
      g.add(gunStripe);
      const bowsprit = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 4.2, 6), darkWood);
      bowsprit.rotation.x = Math.PI / 2 - 0.25;
      bowsprit.position.set(0, 1.9, 8.2);
      g.add(bowsprit);
      // Smokestack
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 3.2, 10), ironMat);
      stack.position.set(0, 2.8, 0.8);
      g.add(stack);
      // 3 Masts with cross-yards & sails
      for (const [mz, mh] of [[-3.4, 6.2], [0.0, 7.4], [3.4, 5.6]] as const) {
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, mh, 7), darkWood);
        mast.position.set(0, 1.4 + mh / 2, mz);
        g.add(mast);
        const sail = new THREE.Mesh(new THREE.BoxGeometry(3.2, mh * 0.48, 0.14), sailCanvas);
        sail.position.set(0, 1.8 + mh * 0.52, mz + 0.12);
        g.add(sail);
      }
      // Naval ensign flag on stern mast
      const flag = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.85, 0.08), factionMat);
      flag.position.set(0.75, 7.3, -3.4);
      flag.userData.waveMesh = true;
      flag.userData.baseRotY = 0;
      g.add(flag);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'boat') {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.65, 4.2), hullWood);
      hull.position.set(0, 0.3, 0);
      g.add(hull);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.2, 6), darkWood);
      mast.position.set(0, 1.9, 0.2);
      g.add(mast);
      const sail = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.8, 0.08), sailCanvas);
      sail.position.set(0, 2.1, 0.26);
      g.add(sail);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'tent' || obj.kind === 'camp') {
      const tentShape = new THREE.Shape([
        new THREE.Vector2(-1.45, 0),
        new THREE.Vector2(1.45, 0),
        new THREE.Vector2(0, 2.2),
      ]);
      const tentGeo = new THREE.ExtrudeGeometry(tentShape, { depth: 3.1, bevelEnabled: false });
      tentGeo.translate(0, 0, -1.55);
      const tentBody = new THREE.Mesh(tentGeo, sailCanvas);
      g.add(tentBody);
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.35, 0.12), darkWood);
      door.position.set(0, 0.68, 1.54);
      g.add(door);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.9, 6), darkWood);
      pole.position.set(0, 1.45, 0);
      g.add(pole);
      const pennant = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.45, 0.06), factionMat);
      pennant.position.set(0.45, 2.75, 0);
      pennant.userData.waveMesh = true;
      pennant.userData.baseRotY = 0;
      g.add(pennant);
      this.addPropContactShadow(g, 3.4, 3.6);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'potato_patch' || obj.kind === 'crops') {
      const soilMat = this.objMat('soil', 0x5c3c24, 'soil');
      const cropMat = this.objMat('cropLeaf', 0x4d8b31, 'foliage');
      const soilBed = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.16, 3.6), soilMat);
      soilBed.position.set(0, 0.08, 0);
      g.add(soilBed);
      for (let r = -1.15; r <= 1.15; r += 0.76) {
        const mound = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.18, 0.34), soilMat);
        mound.position.set(0, 0.2, r);
        g.add(mound);
        for (let c = -1.6; c <= 1.6; c += 0.8) {
          const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 1), cropMat);
          bush.scale.set(1.1, 0.85, 1.1);
          bush.position.set(c, 0.42, r);
          g.add(bush);
        }
      }
      // Corner fence posts
      for (const [fx, fz] of [[-2.35, -1.75], [2.35, -1.75], [-2.35, 1.75], [2.35, 1.75]]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.85, 6), darkWood);
        post.position.set(fx, 0.42, fz);
        g.add(post);
      }
      this.addPropContactShadow(g, 5.2, 4.0, 0.02);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'desk') {
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.14, 1.1), hullWood);
      top.position.set(0, 0.92, 0);
      g.add(top);
      const apron = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.74, 0.08), darkWood);
      apron.position.set(0, 0.52, 0.36);
      g.add(apron);
      for (const [lx, lz] of [[-0.95, -0.42], [0.95, -0.42], [-0.95, 0.42], [0.95, 0.42]]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.9, 0.12), darkWood);
        leg.position.set(lx, 0.45, lz);
        g.add(leg);
      }
      // Treaty parchment + wax seal + inkwell & quill on desk top
      const paper = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.03, 0.56), sailCanvas);
      paper.position.set(-0.1, 1.01, 0.04);
      g.add(paper);
      const seal = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.03, 10), this.objMat('sealRed', 0xdc2626, 'plaster'));
      seal.position.set(0.12, 1.03, 0.18);
      g.add(seal);
      const inkwell = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.12, 8), ironMat);
      inkwell.position.set(0.55, 1.05, -0.15);
      g.add(inkwell);
      const quill = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.46, 5), sailCanvas);
      quill.position.set(0.58, 1.24, -0.12);
      quill.rotation.z = -0.35;
      g.add(quill);
      this.addPropContactShadow(g, 2.55, 1.45);
      markWorld(g);
      return g;
    }

    const makeLabelTex = (headline: string, sub?: string, bg = '#f8f4e8', fg = '#18181b', border = '#241726') => {
      const cv = document.createElement('canvas');
      cv.width = 1024;
      cv.height = 768;
      const ctx = cv.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.strokeStyle = border;
      ctx.lineWidth = 28;
      ctx.strokeRect(20, 20, cv.width - 40, cv.height - 40);
      if (sub) {
        ctx.fillStyle = '#991b1b';
        ctx.font = 'bold 56px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.fillText(sub.slice(0, 32), cv.width / 2, 128);
        ctx.fillRect(72, 164, cv.width - 144, 8);
      }
      ctx.fillStyle = fg;
      ctx.font = '900 88px "Plus Jakarta Sans", Arial, sans-serif';
      ctx.textAlign = 'center';
      const words = (headline || 'EXTRA!').split(/\s+/);
      const lines: string[] = [];
      let cur = '';
      for (const w of words) {
        const test = cur ? `${cur} ${w}` : w;
        if (ctx.measureText(test).width > cv.width - 144 && cur) {
          lines.push(cur);
          cur = w;
        } else {
          cur = test;
        }
      }
      if (cur) lines.push(cur);
      const startY = sub ? 300 : 240;
      lines.slice(0, 4).forEach((ln, li) => {
        ctx.fillText(ln, cv.width / 2, startY + li * 108);
      });
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);
      this.disposables.push(tex);
      return tex;
    };

    if (obj.kind === 'document') {
      if (obj.imageUrl) {
        const tex = loadWorldTex(obj.imageUrl);
        const mat = new THREE.MeshLambertMaterial({ map: tex });
        this.disposables.push(mat);
        const scroll = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.06, 1.35), mat);
        scroll.position.set(0, 0.95, 0);
        scroll.rotation.x = 0.25;
        g.add(scroll);
      } else if (obj.label) {
        const tex = makeLabelTex(obj.label, 'OFFICIAL RECORD');
        const mat = new THREE.MeshLambertMaterial({ map: tex });
        this.disposables.push(mat);
        const scroll = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.06, 1.35), mat);
        scroll.position.set(0, 0.95, 0);
        scroll.rotation.x = 0.25;
        g.add(scroll);
      } else {
        const scroll = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 1.35), sailCanvas);
        scroll.position.set(0, 0.95, 0);
        scroll.rotation.x = 0.25;
        g.add(scroll);
      }
      const seal = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.06, 10), this.objMat('sealRed', 0xdc2626));
      seal.position.set(0.22, 0.88, 0.35);
      g.add(seal);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'newspaper') {
      const isCarried = Boolean(obj.carriedByActorId);
      const tex = obj.imageUrl
        ? loadWorldTex(obj.imageUrl)
        : makeLabelTex(
            obj.label || 'PARIS DAILY CHRONICLE',
            'THE DAILY HERALD',
            '#f5f0e1',
            '#111827',
            '#27272a'
          );
      const mat = new THREE.MeshLambertMaterial({ map: tex });
      this.disposables.push(mat);
      if (isCarried) {
        const page = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.3, 0.03), mat);
        page.position.set(0, 0.06, 0);
        g.add(page);
      } else {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.92, 6), darkWood);
        post.position.set(0, 0.46, 0);
        const page = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 0.04), mat);
        page.position.set(0, 0.96, 0);
        g.add(post, page);
        this.addPropContactShadow(g, 0.65, 0.45);
      }
      markWorld(g);
      return g;
    }

    if (obj.kind === 'sign') {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.2, 8), darkWood);
      post.position.set(0, 1.1, 0);
      g.add(post);
      const tex = obj.imageUrl
        ? loadWorldTex(obj.imageUrl)
        : makeLabelTex(obj.label || 'NOTICE', undefined, '#fef3c7', '#1c1917', '#78350f');
      const mat = new THREE.MeshLambertMaterial({ map: tex });
      this.disposables.push(mat);
      const board = new THREE.Mesh(new THREE.BoxGeometry(1.85, 1.05, 0.1), mat);
      board.position.set(0, 2.15, 0.06);
      g.add(board);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'thermometer') {
      const board = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.85, 0.12), sailCanvas);
      board.position.set(0, 1.25, 0);
      g.add(board);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), this.objMat('thermoRed', 0xdc2626));
      bulb.position.set(0, 0.55, 0.08);
      g.add(bulb);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.25, 10), this.objMat('thermoRed', 0xdc2626));
      col.position.set(0, 1.22, 0.08);
      g.add(col);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'train_track') {
      for (let i = -3; i <= 3; i++) {
        const tie = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 0.24), darkWood);
        tie.position.set(0, 0.06, i * 0.72);
        g.add(tie);
      }
      for (const rx of [-0.62, 0.62]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 5.2), ironMat);
        rail.position.set(rx, 0.18, 0);
        g.add(rail);
      }
      markWorld(g);
      return g;
    }

    if (obj.kind === 'cannon') {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 1.85, 10), ironMat);
      barrel.rotation.x = Math.PI / 2 - 0.14;
      barrel.position.set(0, 0.72, 0.2);
      g.add(barrel);
      const carriage = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.42, 1.2), hullWood);
      carriage.position.set(0, 0.45, -0.05);
      g.add(carriage);
      for (const wx of [-0.5, 0.5]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.14, 12), darkWood);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(wx, 0.38, 0.1);
        g.add(wheel);
      }
      markWorld(g);
      this.addPropContactShadow(g, 1.85, 2.2);
      return g;
    }

    if (obj.kind === 'tree') {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 2.2, 10, 1, true), darkWood);
      trunk.position.set(0, 1.1, 0);
      g.add(trunk);
      const leafMat = this.matProxy.leafCanopy || this.objMat('treeLeaf', 0x4b8738, 'foliage');
      for (const [cx, cy, cz, cr] of [
        [0, 2.55, 0, 1.12],
        [-0.58, 2.15, 0.32, 0.78],
        [0.58, 2.2, -0.24, 0.8],
        [0.08, 3.08, 0.1, 0.68],
      ] as const) {
        const crown = new THREE.Mesh(new THREE.SphereGeometry(cr, 14, 10), leafMat);
        crown.scale.set(1, 0.9, 1);
        crown.position.set(cx, cy, cz);
        g.add(crown);
      }
      this.addPropContactShadow(g, 2.4, 2.4);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'crate') {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.95, 0.95), hullWood);
      box.position.set(0, 0.475, 0);
      g.add(box);
      const brace = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.14, 1.0), darkWood);
      brace.position.set(0, 0.48, 0);
      g.add(brace);
      this.addPropContactShadow(g, 1.35, 1.35);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'lantern') {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 2.1, 6), ironMat);
      post.position.set(0, 1.05, 0);
      g.add(post);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.22, 6), ironMat);
      cap.position.set(0, 2.28, 0);
      g.add(cap);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), this.objMat('lanternGlow', 0xffdf7a, 'plaster', undefined, 0xffd268));
      bulb.position.set(0, 2.08, 0);
      g.add(bulb);
      this.addPropContactShadow(g, 0.95, 0.95);
      markWorld(g);

      // Practical additive halo & warm ground light spill (NOINK layer so toon ink doesn't outline glow)
      const halo = new THREE.Sprite(this.lanternHaloMat);
      halo.position.set(0, 2.08, 0);
      halo.scale.set(1.55, 1.55, 1.55);
      halo.layers.set(NOINK);
      g.add(halo);

      let poolGeo = this.sharedGeos.get('lanternPool');
      if (!poolGeo) {
        poolGeo = new THREE.PlaneGeometry(3.4, 3.4);
        poolGeo.rotateX(-Math.PI / 2);
        this.sharedGeos.set('lanternPool', poolGeo);
        this.disposables.push(poolGeo);
      }
      const pool = new THREE.Mesh(poolGeo, this.lightPoolMat);
      pool.position.set(0, 0.055, 0);
      pool.renderOrder = 1;
      pool.layers.set(NOINK);
      g.add(pool);
      return g;
    }

    if (obj.kind === 'boulder') {
      const rockMat = this.objMat('boulderStone', 0x908e96, 'stone', 'stone');
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1.15, 0), rockMat);
      rock.scale.set(1.2, 0.82, 1.0);
      rock.position.set(0, 0.65, 0);
      g.add(rock);
      this.addPropContactShadow(g, 2.75, 2.35);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'table') {
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.12, 1.2), hullWood);
      top.position.set(0, 0.88, 0);
      g.add(top);
      for (const [lx, lz] of [[-0.85, -0.45], [0.85, -0.45], [-0.85, 0.45], [0.85, 0.45]] as const) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.85, 0.11), darkWood);
        leg.position.set(lx, 0.425, lz);
        g.add(leg);
      }
      this.addPropContactShadow(g, 2.35, 1.5);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'cart') {
      const bed = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.28, 1.45), hullWood);
      bed.position.set(0, 0.52, 0);
      g.add(bed);
      for (const hx of [-0.42, 0.42]) {
        const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.72, 6), darkWood);
        handle.rotation.x = Math.PI * 0.34;
        handle.position.set(hx, 0.78, -0.82);
        g.add(handle);
      }
      const crateCargo = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.44, 0.85), darkWood);
      crateCargo.position.set(0, 0.86, 0.1);
      g.add(crateCargo);
      for (const [wx, wz] of [[-0.58, 0.4], [0.58, 0.4], [-0.58, -0.35], [0.58, -0.35]] as const) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.1, 12), darkWood);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(wx, 0.32, wz);
        wheel.userData.cartWheel = true;
        g.add(wheel);
      }
      this.addPropContactShadow(g, 1.45, 1.85);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'door') {
      const jambL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.4, 0.24), darkWood);
      jambL.position.set(-0.68, 1.2, 0);
      const jambR = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.4, 0.24), darkWood);
      jambR.position.set(0.68, 1.2, 0);
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.2, 0.26), darkWood);
      lintel.position.set(0, 2.45, 0);
      g.add(jambL, jambR, lintel);

      const hinge = new THREE.Group();
      hinge.position.set(-0.56, 0, 0);
      hinge.userData.doorLeaf = true;
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(1.12, 2.28, 0.1), hullWood);
      leaf.position.set(0.56, 1.14, 0);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), goldMat);
      knob.position.set(0.98, 1.05, 0.08);
      hinge.add(leaf, knob);
      g.add(hinge);
      this.addPropContactShadow(g, 1.65, 0.85);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'chair') {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.08, 0.56), hullWood);
      seat.position.set(0, 0.48, 0);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.52, 0.08), darkWood);
      back.position.set(0, 0.76, -0.24);
      g.add(seat, back);
      for (const [lx, lz] of [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]] as const) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.46, 0.08), darkWood);
        leg.position.set(lx, 0.23, lz);
        g.add(leg);
      }
      this.addPropContactShadow(g, 0.75, 0.75);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'bench') {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.1, 0.62), hullWood);
      seat.position.set(0, 0.46, 0);
      const back = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.42, 0.08), darkWood);
      back.position.set(0, 0.72, -0.26);
      g.add(seat, back);
      for (const lx of [-0.72, 0.72]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.45, 0.54), ironMat);
        leg.position.set(lx, 0.225, 0);
        g.add(leg);
      }
      this.addPropContactShadow(g, 2.1, 0.9);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'shopping_cart') {
      const chrome = this.objMat('cartChrome', 0xcbd5e1, 'iron');
      const redTrim = this.objMat('cartRed', 0xdc2626, 'plaster');
      const wheelMat = this.objMat('cartWheelMat', 0x1e293b, 'iron');
      // Base chassis rails + lower tray
      const lowerTray = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.96), chrome);
      lowerTray.position.set(0, 0.24, 0.02);
      g.add(lowerTray);
      for (const sx of [-0.3, 0.3]) {
        const baseRail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 1.05), chrome);
        baseRail.position.set(sx, 0.19, 0.02);
        const rearStrut = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.84, 0.045), chrome);
        rearStrut.position.set(sx, 0.6, -0.48);
        rearStrut.rotation.x = -0.16;
        const frontStrut = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.04), chrome);
        frontStrut.position.set(sx, 0.38, 0.44);
        g.add(baseRail, rearStrut, frontStrut);
      }
      // Red ergonomic push handlebar + child seat flap
      const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.7, 10), redTrim);
      handlebar.rotation.z = Math.PI / 2;
      handlebar.position.set(0, 1.01, -0.58);
      const childFlap = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.04), redTrim);
      childFlap.position.set(0, 0.78, -0.36);
      childFlap.rotation.x = -0.22;
      g.add(handlebar, childFlap);
      // Wire basket cage (bottom grid + upper rim + vertical/horizontal side bars)
      const basketBottom = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.92), chrome);
      basketBottom.position.set(0, 0.5, 0.04);
      g.add(basketBottom);
      const topRimF = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.05, 0.05), redTrim);
      topRimF.position.set(0, 0.94, 0.51);
      const topRimB = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.05, 0.05), chrome);
      topRimB.position.set(0, 0.94, -0.42);
      g.add(topRimF, topRimB);
      for (const sx of [-0.32, 0.32]) {
        const topRimS = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 0.94), chrome);
        topRimS.position.set(sx, 0.94, 0.045);
        const midRailS = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.92), chrome);
        midRailS.position.set(sx, 0.72, 0.045);
        g.add(topRimS, midRailS);
        for (let bz = -0.34; bz <= 0.44; bz += 0.19) {
          const rib = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.44, 0.024), chrome);
          rib.position.set(sx, 0.72, bz);
          g.add(rib);
        }
      }
      for (let bx = -0.24; bx <= 0.24; bx += 0.16) {
        const frontRib = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.44, 0.024), chrome);
        frontRib.position.set(bx, 0.72, 0.5);
        g.add(frontRib);
      }
      // Subtle groceries tucked inside basket
      const milkCarton = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.14), this.objMat('cartMilk', 0x38bdf8, 'plaster'));
      milkCarton.position.set(-0.14, 0.64, 0.22);
      const juiceBox = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.26, 0.12), this.objMat('cartJuice', 0xf97316, 'plaster'));
      juiceBox.position.set(0.12, 0.65, 0.14);
      const appleBag = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), this.objMat('cartApple', 0x22c55e, 'foliage'));
      appleBag.position.set(0.02, 0.62, 0.34);
      g.add(milkCarton, juiceBox, appleBag);
      // 4 swivel caster wheels
      for (const [wx, wz] of [[-0.28, 0.42], [0.28, 0.42], [-0.28, -0.4], [0.28, -0.4]] as const) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.055, 10), wheelMat);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(wx, 0.095, wz);
        wheel.userData.cartWheel = true;
        g.add(wheel);
      }
      this.addPropContactShadow(g, 1.05, 1.45);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'shelf') {
      const shelfBody = this.objMat('shelfBody', 0xf1f5f9, 'plaster');
      const shelfTrim = this.objMat('shelfTrim', 0x0f766e, 'iron');
      const shelfSign = this.objMat('shelfPromo', 0xf97316, 'plaster');
      // Base plinth & tall center pegboard backing (2.1m tall for crisp foreground/background occlusion)
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.22, 0.96), shelfTrim);
      plinth.position.set(0, 0.11, 0);
      const pegboard = new THREE.Mesh(new THREE.BoxGeometry(3.96, 1.98, 0.1), shelfBody);
      pegboard.position.set(0, 1.12, 0);
      const header = new THREE.Mesh(new THREE.BoxGeometry(3.98, 0.24, 0.22), shelfSign);
      header.position.set(0, 2.08, 0);
      g.add(plinth, pegboard, header);

      // 4 double-sided shelf tiers stocked with colorful 3D cereal boxes, cans, and bottles
      const shelfProdMats = [
        this.objMat('sProdRed', 0xef4444, 'plaster'),
        this.objMat('sProdBlue', 0x2563eb, 'plaster'),
        this.objMat('sProdAmber', 0xf59e0b, 'plaster'),
        this.objMat('sProdGreen', 0x16a34a, 'plaster'),
        this.objMat('sProdPurple', 0x9333ea, 'plaster'),
        this.objMat('sProdOrange', 0xf97316, 'plaster'),
      ];
      for (let t = 0; t < 4; t++) {
        const sy = 0.26 + t * 0.5;
        const deck = new THREE.Mesh(new THREE.BoxGeometry(3.94, 0.06, 0.92), shelfBody);
        deck.position.set(0, sy, 0);
        const frontLip = new THREE.Mesh(new THREE.BoxGeometry(3.96, 0.045, 0.03), shelfTrim);
        frontLip.position.set(0, sy + 0.01, 0.46);
        const backLip = new THREE.Mesh(new THREE.BoxGeometry(3.96, 0.045, 0.03), shelfTrim);
        backLip.position.set(0, sy + 0.01, -0.46);
        g.add(deck, frontLip, backLip);

        for (let px = -1.68; px <= 1.68; px += 0.48) {
          for (const sideZ of [-0.26, 0.26]) {
            const pIdx = Math.abs(Math.round(px * 4 + t * 3 + sideZ * 7)) % shelfProdMats.length;
            const isCylinder = (pIdx + t) % 3 === 1;
            const ph = 0.24 + (pIdx % 3) * 0.045;
            const prod = isCylinder
              ? new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, ph, 8), shelfProdMats[pIdx])
              : new THREE.Mesh(new THREE.BoxGeometry(0.28, ph, 0.2), shelfProdMats[pIdx]);
            prod.position.set(px, sy + 0.03 + ph * 0.5, sideZ);
            g.add(prod);
          }
        }
      }
      this.addPropContactShadow(g, 4.3, 1.3);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'checkout_counter') {
      const bodyMat = this.objMat('coBody', 0x0f766e, 'plaster');
      const beltMat = this.objMat('coBelt', 0x1e293b, 'stone');
      const steelMat = this.objMat('coSteel', 0xcbd5e1, 'iron');
      const cabinet = new THREE.Mesh(new THREE.BoxGeometry(3.15, 0.9, 1.02), bodyMat);
      cabinet.position.set(0, 0.45, 0);
      const topTrim = new THREE.Mesh(new THREE.BoxGeometry(3.22, 0.08, 1.08), steelMat);
      topTrim.position.set(0, 0.92, 0);
      const belt = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.03, 0.68), beltMat);
      belt.position.set(-0.55, 0.97, 0);
      const scannerPad = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.48), this.objMat('coScan', 0x38bdf8, 'iron'));
      scannerPad.position.set(0.5, 0.97, 0);
      const registerBase = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.44), ironMat);
      registerBase.position.set(0.95, 1.02, -0.18);
      const monitorStand = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.28, 6), steelMat);
      monitorStand.position.set(0.95, 1.18, -0.2);
      const screen = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 0.06), ironMat);
      screen.position.set(0.95, 1.38, -0.18);
      screen.rotation.x = -0.18;
      const divider = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.45), this.objMat('coDiv', 0xf97316, 'plaster'));
      divider.position.set(-0.2, 1.0, 0.05);
      g.add(cabinet, topTrim, belt, scannerPad, registerBase, monitorStand, screen, divider);
      this.addPropContactShadow(g, 3.45, 1.35);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'pickup_item') {
      // Vibrant colorful 3D cereal/grocery carton with top seal stripe
      const cartonMat = this.objMat('cerealBox', 0xf97316, 'plaster');
      const bandMat = this.objMat('cerealStripe', 0x2563eb, 'plaster');
      const labelMat = this.objMat('cerealLabel', 0xfef08a, 'plaster');
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.18), cartonMat);
      box.position.set(0, 0.22, 0);
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.355, 0.11, 0.195), bandMat);
      band.position.set(0, 0.25, 0);
      const medallion = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.14, 0.205), labelMat);
      medallion.position.set(0, 0.14, 0);
      g.add(box, band, medallion);
      this.addPropContactShadow(g, 0.52, 0.42);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'gas_station') {
      const wallMat = this.objMat('gsWall', 0xece5d4, 'plaster');
      const trimMat = this.objMat('gsTrim', 0x0f5c54, 'iron');
      const rustStripe = this.objMat('gsStripe', 0xd94826, 'plaster');
      const roofDark = this.objMat('gsRoof', 0x334155, 'iron');
      const winGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.35, 1.08, 0.68) });
      this.disposables.push(winGlow);

      // Convenience store main building
      const storeBody = new THREE.Mesh(new THREE.BoxGeometry(8.8, 3.55, 4.4), wallMat);
      storeBody.position.set(0, 1.78, 0);
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(9.1, 0.55, 4.7), trimMat);
      fascia.position.set(0, 3.65, 0);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.16, 0.16, 4.76), rustStripe);
      stripe.position.set(0, 3.36, 0);
      // Warm illuminated storefront windows + glass door
      const winL = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.65, 0.12), winGlow);
      winL.position.set(-2.35, 1.65, 2.21);
      const winR = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.65, 0.12), winGlow);
      winR.position.set(2.35, 1.65, 2.21);
      const doorGlass = new THREE.Mesh(new THREE.BoxGeometry(1.35, 2.35, 0.12), winGlow);
      doorGlass.position.set(0, 1.2, 2.21);
      const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.52, 2.48, 0.14), roofDark);
      doorFrame.position.set(0, 1.24, 2.18);
      g.add(storeBody, fascia, stripe, doorFrame, winL, winR, doorGlass);

      // Illuminated rooftop marquee sign ("STARLIGHT GAS · 24 HRS")
      const signTex = makeLabelTex('STARLIGHT GAS', 'OPEN 24 HOURS', '#0f5c54', '#fef08a', '#d94826');
      const signMat = new THREE.MeshBasicMaterial({ map: signTex });
      this.disposables.push(signMat);
      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.25, 0.24), signMat);
      signBoard.position.set(0, 4.55, 1.9);
      g.add(signBoard);

      // Forward forecourt steel canopy extending over the pump island (relative x:+2.3, z:+4.9 puts canopy right over (-2.2..0.4, -2.6))
      const canopyDeck = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.58, 4.8), wallMat);
      canopyDeck.position.set(2.3, 4.15, 4.9);
      const canopyFascia = new THREE.Mesh(new THREE.BoxGeometry(8.92, 0.22, 4.92), rustStripe);
      canopyFascia.position.set(2.3, 4.28, 4.9);
      const soffitGlow = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.08, 2.4), winGlow);
      soffitGlow.position.set(2.3, 3.84, 4.9);
      soffitGlow.layers.set(NOINK);
      for (const px of [-0.6, 5.2]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.38, 3.9, 0.38), roofDark);
        col.position.set(px, 1.95, 4.9);
        g.add(col);
      }
      // Ice cooler chest outside store entrance
      const iceChest = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.92, 0.72), this.objMat('gsIce', 0xe2e8f0, 'iron'));
      iceChest.position.set(-3.1, 0.46, 2.55);
      g.add(canopyDeck, canopyFascia, soffitGlow, iceChest);
      this.addPropContactShadow(g, 9.6, 5.2);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'fuel_pump') {
      const pumpRed = this.objMat('pumpRed', 0xb91c1c, 'iron');
      const pumpCream = this.objMat('pumpCream', 0xfef3c7, 'plaster');
      const dialGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 1.15, 0.85) });
      this.disposables.push(dialGlow);
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.72, 0.54), pumpRed);
      body.position.set(0, 0.86, 0);
      const topCap = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.16, 0.58), pumpCream);
      topCap.position.set(0, 1.78, 0);
      const dial = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.42, 0.57), dialGlow);
      dial.position.set(0, 1.24, 0);
      const hose = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.032, 6, 12, Math.PI), ironMat);
      hose.position.set(0.42, 0.92, 0);
      hose.rotation.z = -Math.PI / 2;
      g.add(body, topCap, dial, hose);
      this.addPropContactShadow(g, 1.15, 0.85);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'car_sedan' || obj.kind === 'police_car') {
      const isPolice = obj.kind === 'police_car';
      const bodyColor = isPolice ? 0x111827 : 0x5c6b58;
      const bodyMat = this.objMat(isPolice ? 'copBlack' : 'sedanBody', bodyColor, 'iron');
      const doorMat = isPolice ? this.objMat('copWhite', 0xf8fafc, 'plaster') : bodyMat;
      const glassMat = this.objMat('carGlass', 0x1e293b, 'iron');
      const chromeMat = this.objMat('carChrome', 0xcbd5e1, 'iron');
      const tireMat = this.objMat('carTire', 0x0f172a, 'stone');
      const headLightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.42, 1.1) });
      const tailLightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.25, 0.2) });
      this.disposables.push(headLightMat, tailLightMat);

      // Lower chassis + hood/trunk + mid door stripe
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.68, 4.35), bodyMat);
      chassis.position.set(0, 0.54, 0);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.56, 2.1), isPolice ? doorMat : bodyMat);
      cabin.position.set(0, 1.12, -0.1);
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.44, 1.85), glassMat);
      windshield.position.set(0, 1.12, -0.1);
      const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.16, 0.22), chromeMat);
      frontBumper.position.set(0, 0.36, 2.2);
      const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.16, 0.22), chromeMat);
      rearBumper.position.set(0, 0.36, -2.2);
      g.add(chassis, cabin, windshield, frontBumper, rearBumper);

      if (isPolice) {
        const whiteDoors = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.62, 1.85), doorMat);
        whiteDoors.position.set(0, 0.56, -0.08);
        const badgeL = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 6), goldMat);
        badgeL.rotation.z = Math.PI / 2;
        badgeL.position.set(-0.96, 0.6, 0.05);
        const badgeR = badgeL.clone();
        badgeR.position.x = 0.96;
        // Red & blue sheriff roof lightbar
        const barBase = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.08, 0.28), chromeMat);
        barBase.position.set(0, 1.44, -0.05);
        const lightRed = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.14, 0.24), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.75, 0.22, 0.22) }));
        lightRed.position.set(-0.32, 1.5, -0.05);
        const lightBlue = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.14, 0.24), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 0.68, 1.85) }));
        lightBlue.position.set(0.32, 1.5, -0.05);
        this.disposables.push(lightRed.material, lightBlue.material);
        g.add(whiteDoors, badgeL, badgeR, barBase, lightRed, lightBlue);
      }

      for (const lx of [-0.62, 0.62]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.08), headLightMat);
        hl.position.set(lx, 0.56, 2.18);
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.16, 0.08), tailLightMat);
        tl.position.set(lx, 0.58, -2.18);
        g.add(hl, tl);
      }
      for (const [wx, wz] of [[-0.92, 1.32], [0.92, 1.32], [-0.92, -1.32], [0.92, -1.32]] as const) {
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 14), tireMat);
        tire.rotation.z = Math.PI / 2;
        tire.position.set(wx, 0.34, wz);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.26, 10), chromeMat);
        hub.rotation.z = Math.PI / 2;
        hub.position.set(wx, 0.34, wz);
        g.add(tire, hub);
      }
      this.addPropContactShadow(g, 2.35, 4.75);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'streetlight') {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.13, 4.35, 8), ironMat);
      pole.position.set(0, 2.18, 0);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.08, 0.1), ironMat);
      arm.position.set(-0.42, 4.28, 0);
      const hood = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.2, 8), ironMat);
      hood.position.set(-0.84, 4.24, 0);
      const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.85, 1.25, 0.55) });
      const haloMat = this.lanternHaloMat.clone();
      haloMat.color.setRGB(1.0, 0.68, 0.28);
      const poolMat = this.lightPoolMat.clone();
      poolMat.color.setRGB(0.75, 0.45, 0.16);
      this.disposables.push(bulbMat, haloMat, poolMat);

      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), bulbMat);
      bulb.position.set(-0.84, 4.06, 0);
      bulb.userData.flickerBulb = true;
      g.add(pole, arm, hood, bulb);
      this.addPropContactShadow(g, 0.85, 0.85);
      markWorld(g);

      const halo = new THREE.Sprite(haloMat);
      halo.position.set(-0.84, 4.04, 0);
      halo.scale.set(2.35, 2.35, 2.35);
      halo.layers.set(NOINK);
      halo.userData.flickerHalo = true;
      g.add(halo);

      let poolGeo = this.sharedGeos.get('streetPool');
      if (!poolGeo) {
        poolGeo = new THREE.PlaneGeometry(5.8, 5.8);
        poolGeo.rotateX(-Math.PI / 2);
        this.sharedGeos.set('streetPool', poolGeo);
        this.disposables.push(poolGeo);
      }
      const pool = new THREE.Mesh(poolGeo, poolMat);
      pool.position.set(-0.84, 0.055, 0);
      pool.renderOrder = 1;
      pool.layers.set(NOINK);
      pool.userData.flickerPool = true;
      g.add(pool);
      return g;
    }

    if (obj.kind === 'historic_building') {
      const masonry = this.objMat('hbMasonry', 0xd6c3a5, 'stone', 'stone');
      const roofMat = this.objMat('hbRoof', 0x475569, 'stone');
      const bBody = new THREE.Mesh(new THREE.BoxGeometry(5.6, 5.4, 4.4), masonry);
      bBody.position.set(0, 2.7, 0);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(4.2, 1.8, 4), roofMat);
      roof.rotation.y = Math.PI / 4;
      roof.position.set(0, 6.3, 0);
      g.add(bBody, roof);
      this.addPropContactShadow(g, 6.0, 4.8);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'eiffel_tower') {
      const towerIron = this.objMat('eiffelIron', 0x3b3532, 'iron');
      const towerTrim = this.objMat('eiffelTrim', 0x8a6d43, 'iron');
      const beaconMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.35, 0.55) });
      this.disposables.push(beaconMat);

      const addBeam = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r0: number, r1: number, mat = towerIron) => {
        const p0 = new THREE.Vector3(x0, y0, z0);
        const p1 = new THREE.Vector3(x1, y1, z1);
        const len = p0.distanceTo(p1);
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, len, 6), mat);
        beam.position.copy(p0).lerp(p1, 0.5);
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p1.clone().sub(p0).normalize());
        g.add(beam);
      };

      const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      // Lower curved legs (base +-3.1 -> 1st deck +-1.55 at y=5.2) with X cross-braces
      for (const [sx, sz] of corners) {
        addBeam(sx * 3.1, 0, sz * 3.1, sx * 2.25, 2.6, sz * 2.25, 0.28, 0.22);
        addBeam(sx * 2.25, 2.6, sz * 2.25, sx * 1.55, 5.2, sz * 1.55, 0.22, 0.17);
        // Upper-mid tapered legs (1st deck -> 2nd deck +-0.9 at y=11.0)
        addBeam(sx * 1.48, 5.3, sz * 1.48, sx * 0.9, 11.0, sz * 0.9, 0.16, 0.12);
        // Spire lattice legs (2nd deck -> summit +-0.24 at y=20.2)
        addBeam(sx * 0.84, 11.1, sz * 0.84, sx * 0.24, 20.2, sz * 0.24, 0.11, 0.055);
      }

      // Base perimeter arches + lattice diagonals on front/back & sides
      for (let i = 0; i < 4; i++) {
        const [xA, zA] = corners[i];
        const [xB, zB] = corners[(i + 1) % 4];
        // Decorative base arch girder
        const arch = new THREE.Mesh(new THREE.TorusGeometry(2.15, 0.14, 6, 14, Math.PI), towerTrim);
        arch.position.set((xA + xB) * 1.45, 0.2, (zA + zB) * 1.45);
        arch.rotation.y = Math.atan2(zB - zA, xB - xA);
        g.add(arch);
        // Lower & mid X-bracing diagonals
        addBeam(xA * 2.25, 2.6, zA * 2.25, xB * 1.55, 5.1, zB * 1.55, 0.06, 0.06);
        addBeam(xB * 2.25, 2.6, zB * 2.25, xA * 1.55, 5.1, zA * 1.55, 0.06, 0.06);
        addBeam(xA * 1.42, 5.5, zA * 1.42, xB * 0.95, 10.8, zB * 0.95, 0.05, 0.05);
        addBeam(xB * 1.42, 5.5, zB * 1.42, xA * 0.95, 10.8, zA * 0.95, 0.05, 0.05);
        // Spire horizontal collar rings
        for (const ry of [13.8, 16.5, 18.8]) {
          const t = (ry - 11.1) / 9.1;
          const r = 0.84 * (1 - t) + 0.24 * t;
          addBeam(xA * r, ry, zA * r, xB * r, ry, zB * r, 0.05, 0.05);
        }
      }

      // Observation decks
      const deck1 = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.42, 3.6), towerTrim);
      deck1.position.set(0, 5.25, 0);
      const deck2 = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.34, 2.15), towerTrim);
      deck2.position.set(0, 11.0, 0);
      const summitCap = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.38, 1.35, 8), towerTrim);
      summitCap.position.set(0, 20.85, 0);
      const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.06, 2.4, 6), towerIron);
      antenna.position.set(0, 22.5, 0);
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), beaconMat);
      beacon.position.set(0, 21.55, 0);
      g.add(deck1, deck2, summitCap, antenna, beacon);
      this.addPropContactShadow(g, 6.8, 6.8);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'train') {
      const locoIron = this.objMat('trainIron', 0x1e293b, 'iron');
      const cabPaint = this.objMat('trainCab', 0x1e3a5f, 'iron');
      const trimRed = this.objMat('trainRed', 0x991b1b, 'iron');
      const brassMat = this.objMat('trainBrass', 0xd97706, 'iron');
      const coalMat = this.objMat('trainCoal', 0x0f172a, 'stone');
      const lampGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.75, 1.45, 0.8) });
      this.disposables.push(lampGlow);

      // Chassis frame along Z (+Z front cowcatcher, -Z coal tender)
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.32, 5.8), locoIron);
      frame.position.set(0, 0.56, 0);
      const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 2.95, 12), locoIron);
      boiler.rotation.x = Math.PI / 2;
      boiler.position.set(0, 1.32, 1.05);
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.16, 0.85, 10), locoIron);
      stack.position.set(0, 2.15, 2.08);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), brassMat);
      dome.position.set(0, 1.98, 1.0);
      const headlamp = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.24, 10), lampGlow);
      headlamp.rotation.x = Math.PI / 2;
      headlamp.position.set(0, 1.52, 2.58);
      const cowcatcher = new THREE.Mesh(new THREE.ConeGeometry(0.75, 0.72, 4), trimRed);
      cowcatcher.rotation.y = Math.PI / 4;
      cowcatcher.rotation.x = Math.PI / 2;
      cowcatcher.position.set(0, 0.48, 2.95);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.62, 1.42, 1.25), cabPaint);
      cab.position.set(0, 1.42, -0.82);
      const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.14, 1.45), trimRed);
      cabRoof.position.set(0, 2.18, -0.82);
      const tender = new THREE.Mesh(new THREE.BoxGeometry(1.48, 1.05, 1.55), cabPaint);
      tender.position.set(0, 1.22, -2.35);
      const coal = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.3, 1.25), coalMat);
      coal.position.set(0, 1.78, -2.35);
      g.add(frame, boiler, stack, dome, headlamp, cowcatcher, cab, cabRoof, tender, coal);

      for (const wz of [1.9, 0.75, -0.55, -2.2]) {
        for (const wx of [-0.82, 0.82]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.14, 12), trimRed);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(wx, 0.38, wz);
          const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 8), brassMat);
          hub.rotation.z = Math.PI / 2;
          hub.position.set(wx, 0.38, wz);
          g.add(wheel, hub);
        }
      }
      this.addPropContactShadow(g, 2.2, 6.2);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'hotel_facade') {
      const facadeMat = this.objMat('hotelWall', 0xe7d8be, 'stone', 'stone');
      const mansardMat = this.objMat('hotelRoof', 0x334155, 'stone');
      const awningMat = this.objMat('hotelAwning', 0x991b1b, 'fabric');
      const goldTrim = this.objMat('hotelGold', 0xd97706, 'iron');
      const winGlow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.35, 1.15, 0.75) });
      this.disposables.push(winGlow);

      const mainBlock = new THREE.Mesh(new THREE.BoxGeometry(6.0, 5.6, 2.6), facadeMat);
      mainBlock.position.set(0, 2.8, 0);
      const mansard = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.35, 2.8), mansardMat);
      mansard.position.set(0, 6.15, 0);
      const doorway = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.2, 0.18), winGlow);
      doorway.position.set(0, 1.1, 1.28);
      const awning = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.24, 1.15), awningMat);
      awning.position.set(0, 2.38, 1.72);
      awning.rotation.x = 0.22;
      const marquee = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.42, 0.18), goldTrim);
      marquee.position.set(0, 2.88, 1.36);
      g.add(mainBlock, mansard, doorway, awning, marquee);

      for (const wy of [3.95, 5.05]) {
        for (const wx of [-1.85, 0, 1.85]) {
          const pane = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.88, 0.1), winGlow);
          pane.position.set(wx, wy, 1.31);
          const rail = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.22, 0.16), ironMat);
          rail.position.set(wx, wy - 0.34, 1.38);
          g.add(pane, rail);
        }
      }
      this.addPropContactShadow(g, 6.4, 3.2);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'payphone') {
      const booth = new THREE.Mesh(new THREE.BoxGeometry(0.75, 2.1, 0.75), ironMat);
      booth.position.set(0, 1.05, 0);
      const phoneBox = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.56, 0.34), this.objMat('ppBox', 0x2563eb, 'iron'));
      phoneBox.position.set(0, 1.32, 0.1);
      g.add(booth, phoneBox);
      this.addPropContactShadow(g, 0.95, 0.95);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'trash_bin') {
      const bin = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.28, 0.92, 10), ironMat);
      bin.position.set(0, 0.46, 0);
      g.add(bin);
      this.addPropContactShadow(g, 0.75, 0.75);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'barricade') {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.22, 0.12), this.objMat('barOrange', 0xf97316, 'wood'));
      rail.position.set(0, 0.85, 0);
      for (const lx of [-0.85, 0.85]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.05, 0.65), darkWood);
        leg.position.set(lx, 0.525, 0);
        g.add(leg);
      }
      g.add(rail);
      this.addPropContactShadow(g, 2.4, 0.9);
      markWorld(g);
      return g;
    }

    if (obj.kind === 'banner') {
      const poleL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8), darkWood);
      poleL.position.set(-1.3, 1.8, 0);
      const poleR = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8), darkWood);
      poleR.position.set(1.3, 1.8, 0);
      let clothMat: THREE.Material = factionMat;
      if (obj.imageUrl || obj.label) {
        const tex = obj.imageUrl
          ? loadWorldTex(obj.imageUrl)
          : makeLabelTex(obj.label || 'BANNER', undefined, '#fef3c7', '#18181b', '#241726');
        clothMat = new THREE.MeshLambertMaterial({ map: tex });
        this.disposables.push(clothMat);
      }
      const cloth = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.9, 0.08), clothMat);
      cloth.position.set(0, 3.05, 0);
      g.add(poleL, poleR, cloth);
      this.addPropContactShadow(g, 2.8, 0.6);
      markWorld(g);
      return g;
    }

    // flag (default)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8), darkWood);
    pole.position.set(0, 1.8, 0);
    g.add(pole);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), goldMat);
    finial.position.set(0, 3.65, 0);
    g.add(finial);
    const banner = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.82, 0.07), factionMat);
    banner.position.set(0.7, 3.05, 0);
    banner.userData.waveMesh = true;
    banner.userData.baseRotY = 0;
    g.add(banner);
    this.addPropContactShadow(g, 0.9, 0.9);
    markWorld(g);
    return g;
  }

  private renderSceneObjects(
    objs: SceneObjectPlacement[],
    f: number,
    actorTransforms: Map<string, { x: number; y: number; z: number; s: number; kind: 'front' | 'side'; dir: [number, number] }>
  ) {
    const seen = new Set<string>();
    for (let i = 0; i < objs.length; i++) {
      const obj = objs[i];
      const id = obj.id || `${obj.kind}_${i}`;
      seen.add(id);
      const specSig =
        obj.kind === 'custom_3d' || obj.kind === 'generated_prop'
          ? `${obj.modelId || obj.assetId || ''}:${obj.modelSpec?.styleSignature || ''}:${obj.modelSpec?.inkOutline ?? true}:${obj.modelSpec?.parts?.length || 0}`
          : '';
      const key = `${obj.kind}:${obj.faction || 'neutral'}:${obj.imageUrl || ''}:${obj.label || ''}:${obj.carriedByActorId ? '1' : '0'}:${specSig}`;
      let entry = this.sceneObjectGroups.get(id);
      if (!entry || entry.key !== key) {
        if (entry) {
          this.scene.remove(entry.group);
        }
        const group = this.buildSceneObjectGroup(obj);
        this.scene.add(group);
        entry = {
          group,
          key,
          kind: obj.kind,
          baseY: obj.y ?? 0,
          rotY: obj.rotY ?? 0,
        };
        this.sceneObjectGroups.set(id, entry);
      }
      if (obj.carriedByActorId) {
        const carrier = actorTransforms.get(obj.carriedByActorId);
        if (!carrier) {
          entry.group.visible = false;
          continue;
        }
        const yMult = obj.kind === 'newspaper' ? 0.88 : 0.94;
        const latMult = obj.kind === 'newspaper' ? 0.48 : 0.38;
        const handY = carrier.y + yMult * carrier.s;
        let hx = carrier.x;
        let hz = carrier.z;
        if (carrier.kind === 'front') {
          hx += this._camR.x * (latMult * carrier.s) - this._camF.x * 0.16;
          hz += this._camR.z * (latMult * carrier.s) - this._camF.z * 0.16;
        } else {
          hx += carrier.dir[0] * (0.44 * carrier.s) - this._camF.x * 0.14;
          hz += carrier.dir[1] * (0.44 * carrier.s) - this._camF.z * 0.14;
        }
        entry.group.position.set(hx, handY, hz);
        entry.group.rotation.set(0, Math.atan2(this.camera.position.x - hx, this.camera.position.z - hz), 0);
        entry.group.scale.setScalar(obj.scale ?? 1);
        entry.group.visible = true;
        for (const child of entry.group.children) {
          if (child.userData.propContactShadow) child.visible = false;
        }
        continue;
      }
      const baseY = obj.y ?? entry.baseY;
      const isWater = obj.kind === 'warship' || obj.kind === 'boat';
      const bob = isWater ? Math.sin(f * 0.06 + i * 1.4) * 0.14 : 0;
      const pitch = isWater ? Math.sin(f * 0.045 + i) * 0.035 : 0;
      entry.group.position.set(obj.x, baseY + bob, obj.z);
      entry.group.rotation.set(pitch, obj.rotY ?? 0, isWater ? Math.cos(f * 0.05 + i) * 0.025 : 0);
      entry.group.scale.setScalar(obj.scale ?? 1);
      entry.group.visible = true;
      entry.group.traverse((child) => {
        if (child.userData.propContactShadow) {
          child.visible = true;
        }
        if (child.userData.waveMesh) {
          child.rotation.y = (child.userData.baseRotY || 0) + Math.sin(f * 0.14 + i * 1.3) * 0.16;
        }
        if (child.userData.doorLeaf) {
          child.rotation.y = -(Math.PI * 0.46) * (obj.openProgress ?? 0);
        }
        if (child.userData.cartWheel) {
          child.rotation.x = (obj.x + obj.z) * 2.2;
        }
        const pm = child.userData.procMotion as ProceduralPartSpec['motion'] | undefined;
        if (pm === 'spin') child.rotation.z = f * 0.04;
        else if (pm === 'swing') child.rotation.z = (child.userData.baseRotZ || 0) + Math.sin(f * 0.12) * 0.18;
        else if (pm === 'bob') child.position.y = (child.userData.baseY ?? child.position.y) + Math.sin(f * 0.08 + i) * 0.06;
        else if (pm === 'flicker') {
          const fl = 0.9 + Math.sin(f * 0.35 + i) * 0.12;
          child.scale.set(fl, fl * (0.95 + Math.cos(f * 0.47) * 0.12), fl);
        }
        const flickerGain = obj.flicker ? (obj.openProgress ?? 1) : 1;
        if (child.userData.flickerBulb) {
          const bm = (child as THREE.Mesh).material as THREE.MeshBasicMaterial;
          bm.color.setRGB(1.85 * flickerGain, 1.25 * flickerGain, 0.55 * flickerGain);
        }
        if (child.userData.flickerHalo) {
          const sm = (child as THREE.Sprite).material as THREE.SpriteMaterial;
          sm.opacity = 0.78 * flickerGain;
          const sc = 2.35 * (0.45 + 0.55 * flickerGain);
          child.scale.set(sc, sc, sc);
        }
        if (child.userData.flickerPool) {
          const pm2 = (child as THREE.Mesh).material as THREE.MeshBasicMaterial;
          pm2.opacity = 0.52 * flickerGain;
        }
      });
    }
    for (const [id, entry] of this.sceneObjectGroups) {
      if (!seen.has(id)) {
        entry.group.visible = false;
      }
    }
  }

  private getOrCreateCrowdBatch(roleKey: string, faction: CompiledInstancedCrowdGroup['faction'], role: CompiledInstancedCrowdGroup['role']) {
    const existing = this.crowdBatches.get(roleKey);
    if (existing) return existing;

    const tileW = 320;
    const tileH = 440;
    const cols = 6;
    const rows = 4;
    const atlasCv = document.createElement('canvas');
    atlasCv.width = tileW * cols;
    atlasCv.height = tileH * rows;
    const ctx = atlasCv.getContext('2d')!;
    ctx.clearRect(0, 0, atlasCv.width, atlasCv.height);

    const soldierBase: CharacterOutfit = CHARACTER_CATALOG.find((c) => c.presetId === 'soldier_march')?.outfit || {
      jacket: '#3b4f6b', skin: '#f1c29f', hair: '#3b2416', pants: '#273042', hat: 'kepi', badge: '#d4af37', coat: true, collarUp: true,
    };
    const civMaleBase: CharacterOutfit = CHARACTER_CATALOG.find((c) => c.presetId === 'historic_civilian_m')?.outfit || {
      jacket: '#4e5d52', skin: '#ecc4a0', hair: '#4a3022', pants: '#2c2520', hat: 'flat_cap', coat: true,
    };
    const civFemBase: CharacterOutfit = CHARACTER_CATALOG.find((c) => c.presetId === 'historic_civilian_f')?.outfit || {
      jacket: '#9c4242', dress: '#3d3028', skin: '#f2cba8', hair: '#5a3620', coat: true,
    };

    const skinTones = ['#f2c5a2', '#e4b38b', '#d19870', '#f5d0b5'];
    const hairTones = ['#2a1b12', '#523420', '#70492b', '#1c1816'];
    const soldierBodies =
      faction === 'british'
        ? ['#b91c1c', '#991b1b', '#c22727', '#a31c1c']
        : faction === 'german'
        ? ['#475569', '#3f4a59', '#526071', '#364150']
        : ['#2b4c7e', '#33588f', '#243f6b', '#3a6096'];
    const soldierHat: CharacterOutfit['hat'] =
      faction === 'german' ? 'pickelhaube' : faction === 'british' ? 'shako' : 'kepi';
    const civBodies = ['#4e5d52', '#8c3b3b', '#3b526b', '#7a5c3e'];
    const effectiveRole: CompiledInstancedCrowdGroup['role'] =
      role === 'civilian' || role === 'worker' || role === 'noble' || faction === 'neutral'
        ? 'civilian'
        : role;
    const isSoldier = effectiveRole === 'soldier';
    const civHats: CharacterOutfit['hat'][] = ['fedora', 'none', 'straw_hat', 'tophat'];

    const pen = new Pen(ctx);
    const tileScale = 0.44;
    for (let r = 0; r < rows; r++) {
      const outfit: CharacterOutfit = isSoldier
        ? {
            ...soldierBase,
            jacket: soldierBodies[r % soldierBodies.length],
            skin: skinTones[r % skinTones.length],
            hair: hairTones[r % hairTones.length],
            hat: soldierHat,
            moustache: r % 2 === 0 ? hairTones[r % hairTones.length] : undefined,
          }
        : r % 2 === 0
        ? {
            ...civMaleBase,
            jacket: civBodies[r % civBodies.length],
            skin: skinTones[r % skinTones.length],
            hair: hairTones[r % hairTones.length],
            hat: civHats[r],
          }
        : {
            ...civFemBase,
            jacket: civBodies[r % civBodies.length],
            skin: skinTones[r % skinTones.length],
            hair: hairTones[r % hairTones.length],
            hat: civHats[r],
          };

      for (let c = 0; c < cols; c++) {
        const tx = c * tileW;
        const ty = r * tileH;
        const opts: Record<string, unknown> =
          c < 4
            ? { mode: 'walk', gait: c * 0.25, ...(isSoldier ? { rifle: 1 } : {}) }
            : c === 4
            ? { mode: 'stand', ...(isSoldier ? { rifle: 1 } : { armR: 'chest' }) }
            : { mode: 'stand', armR: isSoldier ? 'up' : 'wave', wave: 0.45, ...(isSoldier ? { rifle: 1 } : {}) };

        ctx.save();
        ctx.beginPath();
        ctx.rect(tx + 2, ty + 2, tileW - 4, tileH - 4);
        ctx.clip();
        ctx.translate(tx + tileW / 2 - 300 * tileScale, ty + 4);
        ctx.scale(tileScale, tileScale);
        bodySideX(pen, outfit, opts);
        ctx.restore();
      }
    }

    const tex = new THREE.CanvasTexture(atlasCv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 1;

    const maxCount = 260;
    const cardW = (tileW / 440) * 2.25;
    const cardH = 2.25;
    const geo = new THREE.PlaneGeometry(cardW, cardH);
    geo.translate(0, cardH / 2 - 25 * SC, 0);

    const tileData = new Float32Array(maxCount * 4);
    const flipData = new Float32Array(maxCount);
    const tileAttr = new THREE.InstancedBufferAttribute(tileData, 4);
    tileAttr.setUsage(THREE.DynamicDrawUsage);
    const flipAttr = new THREE.InstancedBufferAttribute(flipData, 1);
    flipAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aTileRect', tileAttr);
    geo.setAttribute('aFlip', flipAttr);

    const mat = patchInstancedCrowdCardMaterial(
      new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.45, side: THREE.DoubleSide }),
      this.cardUniforms
    );

    const cards = new THREE.InstancedMesh(geo, mat, maxCount);
    cards.count = 0;
    cards.frustumCulled = false;
    cards.castShadow = true;
    cards.receiveShadow = true;
    cards.layers.set(NOINK);

    const depthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: tex,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    depthMat.onBeforeCompile = (sh) => {
      sh.vertexShader = String(sh.vertexShader || '')
        .replace('#include <common>', '#include <common>\nattribute vec4 aTileRect; attribute float aFlip;')
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          #ifdef USE_MAP
            float crdDU = mix(uv.x, 1.0 - uv.x, aFlip);
            vMapUv = vec2(aTileRect.x + crdDU * aTileRect.z, aTileRect.y + uv.y * aTileRect.w);
          #endif`
        );
    };
    cards.customDepthMaterial = depthMat;

    cards.userData.nd = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex } },
      side: THREE.DoubleSide,
      vertexShader: `
        attribute vec4 aTileRect;
        attribute float aFlip;
        varying vec2 vUv;
        varying float vZ;
        void main() {
          float u = mix(uv.x, 1.0 - uv.x, aFlip);
          vUv = vec2(aTileRect.x + u * aTileRect.z, aTileRect.y + uv.y * aTileRect.w);
          vec4 wp = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            wp = instanceMatrix * wp;
          #endif
          vec4 mv = modelViewMatrix * wp;
          vZ = min(-mv.z, 3500.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map;
        varying vec2 vUv;
        varying float vZ;
        void main() {
          if (texture2D(map, vUv).a < 0.45) discard;
          gl_FragColor = vec4(0.0, 0.0, 0.0, vZ);
        }`,
    });

    const shadowGeo = new THREE.PlaneGeometry(1.05, 0.55);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.blobTex,
      color: new THREE.Color(0.16, 0.17, 0.23),
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const shadows = new THREE.InstancedMesh(shadowGeo, shadowMat, maxCount);
    shadows.count = 0;
    shadows.frustumCulled = false;
    shadows.layers.set(NOINK);
    shadows.renderOrder = 1;

    this.scene.add(cards);
    this.scene.add(shadows);
    this.disposables.push(tex, geo, mat, depthMat, cards.userData.nd, shadowGeo, shadowMat);

    const entry = { cards, shadows, tileAttr, flipAttr, maxCount };
    this.crowdBatches.set(roleKey, entry);
    return entry;
  }

  private renderInstancedCrowds(groups: CompiledInstancedCrowdGroup[], S: FrameState) {
    const usedKeys = new Set<string>();
    const byKey = new Map<string, { role: CompiledInstancedCrowdGroup['role']; faction: CompiledInstancedCrowdGroup['faction']; list: CompiledInstancedCrowdGroup[] }>();
    for (const grp of groups) {
      const effectiveRole: CompiledInstancedCrowdGroup['role'] =
        grp.role === 'civilian' || grp.role === 'worker' || grp.role === 'noble' || grp.faction === 'neutral'
          ? 'civilian'
          : grp.role;
      const k = `${effectiveRole}:${grp.faction}`;
      let bucket = byKey.get(k);
      if (!bucket) {
        bucket = { role: effectiveRole, faction: grp.faction, list: [] };
        byKey.set(k, bucket);
      }
      bucket.list.push(grp);
    }

    const dummy = new THREE.Object3D();
    const sDummy = new THREE.Object3D();
    const cols = 6;
    const rows = 4;
    const uW = 1 / cols;
    const vH = 1 / rows;
    const sunDx = this._lightDir.x;
    const sunDz = this._lightDir.z;
    const sunHL = Math.hypot(sunDx, sunDz) || 1;
    const stretch = 1.0 + 0.48 * Math.max(0, 1 - S.light.el / 60);

    for (const [k, bucket] of byKey) {
      usedKeys.add(k);
      const batch = this.getOrCreateCrowdBatch(k, bucket.faction, bucket.role);
      const sm = batch.shadows.material as THREE.MeshBasicMaterial;
      sm.color.setRGB(this.blobTint.r * 0.36, this.blobTint.g * 0.36, this.blobTint.b * 0.44);

      let n = 0;
      for (const grp of bucket.list) {
        for (const m of grp.members) {
          if (n >= batch.maxCount) break;
          const yaw = Math.atan2(this.camera.position.x - m.x, this.camera.position.z - m.z);
          dummy.position.set(m.x, m.y + 0.015, m.z);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(m.scale, m.scale, m.scale);
          dummy.updateMatrix();
          batch.cards.setMatrixAt(n, dummy.matrix);

          const blobOff = 0.16 * m.scale * stretch;
          sDummy.position.set(m.x - (sunDx / sunHL) * blobOff, m.y + 0.045, m.z - (sunDz / sunHL) * blobOff);
          sDummy.rotation.set(0, Math.atan2(-sunDx, -sunDz), 0);
          sDummy.scale.set(0.92 * m.scale, 1, stretch * m.scale);
          sDummy.updateMatrix();
          batch.shadows.setMatrixAt(n, sDummy.matrix);

          const rowIdx = Math.max(0, Math.min(rows - 1, m.variantIdx));
          const colIdx = Math.max(0, Math.min(cols - 1, m.frameCol));
          const u0 = colIdx * uW;
          const v0 = 1.0 - (rowIdx + 1) * vH;
          batch.tileAttr.setXYZW(n, u0, v0, uW, vH);
          batch.flipAttr.setX(n, m.mirror < 0 ? 1.0 : 0.0);
          n++;
        }
      }
      batch.cards.count = n;
      batch.shadows.count = n;
      batch.cards.visible = n > 0;
      batch.shadows.visible = n > 0;
      batch.cards.instanceMatrix.needsUpdate = true;
      batch.shadows.instanceMatrix.needsUpdate = true;
      batch.tileAttr.needsUpdate = true;
      batch.flipAttr.needsUpdate = true;
      (batch.cards.material as THREE.MeshLambertMaterial).color.setRGB(...S.light.card);
    }

    for (const [k, batch] of this.crowdBatches) {
      if (!usedKeys.has(k)) {
        batch.cards.count = 0;
        batch.shadows.count = 0;
        batch.cards.visible = false;
        batch.shadows.visible = false;
      }
    }
  }

  private animateEnvironment(f: number) {
    this.waterUniforms.uTime.value = f / (this.shotPlan.fps || 30);
    for (const item of this.animatedEnv.palms) {
      item.group.rotation.z = item.baseRotZ + Math.sin(f * 0.035 + item.phase) * 0.032;
    }
    for (const item of this.animatedEnv.canopies) {
      item.group.rotation.z = Math.sin(f * 0.04 + item.phase) * 0.02;
    }
    for (const gear of this.animatedEnv.gears) {
      gear.rotation.z = f * 0.024;
    }
    for (const globe of this.animatedEnv.globes) {
      globe.scale.setScalar(1 + Math.sin(f * 0.08) * 0.07);
    }
    for (const water of this.animatedEnv.fountainWater) {
      const s = Math.sin(f * 0.11) * 0.08;
      water.scale.set(1 + s, 1 + s * 1.6, 1 + s);
    }
    for (let ai = 0; ai < this.customEnvAnimated.length; ai++) {
      const item = this.customEnvAnimated[ai];
      if (item.motion === 'spin') item.mesh.rotation.z = f * 0.038;
      else if (item.motion === 'swing') item.mesh.rotation.z = item.baseRotZ + Math.sin(f * 0.11 + ai) * 0.16;
      else if (item.motion === 'bob') item.mesh.position.y = item.baseY + Math.sin(f * 0.08 + ai) * 0.05;
      else if (item.motion === 'flicker') {
        const fl = 0.92 + Math.sin(f * 0.34 + ai * 2.1) * 0.14;
        item.mesh.scale.set(fl, fl * (0.94 + Math.cos(f * 0.45 + ai) * 0.14), fl);
      }
    }
  }

  private ensureAoTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    const aw = Math.max(2, Math.floor(this.width / 2));
    const ah = Math.max(2, Math.floor(this.height / 2));
    if (!this.rtAO) {
      this.rtAO = new THREE.WebGLRenderTarget(aw, ah, { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.disposables.push(this.rtAO);
    }
    if (!this.rtAOB) {
      this.rtAOB = new THREE.WebGLRenderTarget(aw, ah, { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.disposables.push(this.rtAOB);
    }
    return [this.rtAO, this.rtAOB];
  }

  private ensureBloomTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    const bw = Math.max(2, Math.floor(this.width / 4));
    const bh = Math.max(2, Math.floor(this.height / 4));
    if (!this.rtBloomA) {
      this.rtBloomA = new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.disposables.push(this.rtBloomA);
    }
    if (!this.rtBloomB) {
      this.rtBloomB = new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.disposables.push(this.rtBloomB);
    }
    return [this.rtBloomA, this.rtBloomB];
  }

  private ensureVolTarget(): THREE.WebGLRenderTarget {
    const vw = Math.max(2, Math.floor(this.width / 4));
    const vh = Math.max(2, Math.floor(this.height / 4));
    if (!this.rtVol) {
      this.rtVol = new THREE.WebGLRenderTarget(vw, vh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.disposables.push(this.rtVol);
    }
    return this.rtVol;
  }

  private ensureTransitionTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] {
    if (!this.rtTransA) {
      this.rtTransA = new THREE.WebGLRenderTarget(this.width, this.height, { type: THREE.HalfFloatType });
      this.disposables.push(this.rtTransA);
    }
    if (!this.rtTransB) {
      this.rtTransB = new THREE.WebGLRenderTarget(this.width, this.height, { type: THREE.HalfFloatType });
      this.disposables.push(this.rtTransB);
    }
    return [this.rtTransA, this.rtTransB];
  }

  getActorScreenBoxes(): ActorScreenBox[] {
    return this.lastRenderedActorBoxes;
  }

  sampleCanvasLumaStats(): PixelLumaStats {
    const gl = this.renderer.getContext();
    const w = this.width;
    const h = this.height;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return analyzePixelLumaStats(buf, w, h);
  }

  renderFrame(f: number, returnDataUrl = true): string {
    if (this.contextLost || this.renderer.getContext().isContextLost()) {
      throw new Error('WebGL context lost');
    }
    const trans = resolveTransitionAtFrame(this.shotPlan, f);
    if (!trans) {
      const S = compileShotPlanFrameState(this.shotPlan, f, this.timing);
      this.renderStateToTarget(f, S, null, true);
    } else {
      const [rtA, rtB] = this.ensureTransitionTargets();
      const stateA = compileShotPlanFrameForShotIndex(this.shotPlan, trans.prevIndex, f, this.timing);
      this.renderStateToTarget(f, stateA, rtA, false);
      const stateB = compileShotPlanFrameForShotIndex(this.shotPlan, trans.nextIndex, f, this.timing);
      this.renderStateToTarget(f, stateB, rtB, false);

      this.transitionMat.uniforms.tA.value = rtA.texture;
      this.transitionMat.uniforms.tB.value = rtB.texture;
      this.transitionMat.uniforms.alpha.value = trans.alpha;
      this.transitionMat.uniforms.uWhip.value = trans.mode === 'whip' ? (trans.whipDir || 1) : 0;
      this.fsQuad.material = this.transitionMat;
      this.renderer.setRenderTarget(null);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
    }
    return returnDataUrl ? this.canvas.toDataURL('image/jpeg', 0.88) : '';
  }

  private renderStateToTarget(
    f: number,
    S: FrameState,
    outputTarget: THREE.WebGLRenderTarget | null,
    applySRGB: boolean
  ) {
    if (S.world.routeLong || S.world.routeShort) {
      if (!this.mapCanvas || !this.mapCtx || !this.mapTex) {
        this.mapCanvas = document.createElement('canvas');
        this.mapCanvas.width = this.width;
        this.mapCanvas.height = this.height;
        this.mapCtx = this.mapCanvas.getContext('2d', { alpha: false });
        this.mapTex = new THREE.CanvasTexture(this.mapCanvas);
        this.mapTex.colorSpace = THREE.NoColorSpace;
        this.mapTex.minFilter = THREE.LinearFilter;
        this.mapTex.magFilter = THREE.LinearFilter;
        this.disposables.push(this.mapTex);
      }
      if (this.mapCtx && this.mapTex) {
        const camDist = Math.hypot(
          S.cam.pos[0] - S.cam.look[0],
          S.cam.pos[1] - S.cam.look[1],
          S.cam.pos[2] - S.cam.look[2]
        );
        const zoom = Math.max(0.96, Math.min(1.12, 1.0 + (550 - camDist) * 0.00075));
        const panX = Math.max(-18, Math.min(18, (92 - S.cam.pos[0]) * 0.9));
        const panY = Math.max(-18, Math.min(18, (35 - S.cam.pos[2]) * 0.32));
        const lanternFx = S.fx.find((x) => x.id === 'lantern');
        const arrivePulse =
          lanternFx && lanternFx.size > 34
            ? 1 + (lanternFx.size - 34) / 16
            : 1;
        const walkerColors = S.actors
          .map((a) => a.outfit?.kurta || a.outfit?.jacket || a.outfit?.cap)
          .filter((c): c is string => typeof c === 'string' && c.length > 0);
        const isShortcut = Boolean(S.world.short || S.world.routeShort);

        this.lastRenderedActorBoxes = [];
        drawIllustratedRouteMap(this.mapCtx, this.width, this.height, {
          mode: isShortcut ? 'route' : 'around',
          routeLongReveal: S.world.routeLong?.reveal ?? 0,
          routeLongAlpha: S.world.routeLong?.alpha ?? 1,
          routeShortReveal: S.world.routeShort?.reveal ?? 0,
          routeShortAlpha: S.world.routeShort?.alpha ?? 1,
          frame: f,
          zoom,
          panX,
          panY,
          arrivePulse,
          shortcutComplete: isShortcut && S.actors.some((act) => act.opts?.expr === 'laugh'),
          walkerColors,
        });
        this.mapTex.needsUpdate = true;
        this.mapBlitMat.uniforms.tMap.value = this.mapTex;
        this.mapBlitMat.uniforms.encodeSRGB.value = applySRGB ? 1 : 0;
        this.fsQuad.material = this.mapBlitMat;
        this.renderer.setRenderTarget(outputTarget);
        this.renderer.setClearColor(0x000000, 1);
        this.renderer.clear();
        this.renderer.render(this.fsScene, this.fsCam);
        return;
      }
    }

    if (S.biome !== this.biome) {
      this.setActiveBiome(S.biome);
    }
    this.syncCustomEnvironmentLayer(this.shotPlan.customEnvironment, S.biome);
    if (S.biome === 'mountain_village') {
      this.setProgress(S.world.progress);
    }
    this.animateEnvironment(f);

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
    if (this.orbitYaw !== 0 || this.orbitPitch !== 0 || this.orbitZoom !== 1) {
      this._orbitOffset.set(
        S.cam.pos[0] - S.cam.look[0],
        S.cam.pos[1] - S.cam.look[1],
        S.cam.pos[2] - S.cam.look[2]
      );
      const rXZ = Math.hypot(this._orbitOffset.x, this._orbitOffset.z) || 0.001;
      const baseYaw = Math.atan2(this._orbitOffset.x, this._orbitOffset.z) + this.orbitYaw;
      const distTotal = Math.max(2.2, this._orbitOffset.length() * this.orbitZoom);
      const basePitch = Math.atan2(this._orbitOffset.y, rXZ) + this.orbitPitch;
      const clampedPitch = Math.max(-0.25, Math.min(1.15, basePitch));
      const nextHoriz = Math.cos(clampedPitch) * distTotal;
      this.camera.position.set(
        S.cam.look[0] + Math.sin(baseYaw) * nextHoriz,
        Math.max(0.45, S.cam.look[1] + Math.sin(clampedPitch) * distTotal),
        S.cam.look[2] + Math.cos(baseYaw) * nextHoriz
      );
    }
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

    const seenCards = new Set<string>();
    const actorTransforms = new Map<string, { x: number; y: number; z: number; s: number; kind: 'front' | 'side'; dir: [number, number] }>();
    const pKey = `${S.biome}:${Math.round(S.world.progress * 400)}`;
    if (pKey !== this.groundSlopeCacheKey) {
      this.groundSlopeCacheKey = pKey;
      this.groundSlopeCache.clear();
    }
    const actorPoseParts: string[] = [];

    for (const a of S.actors) {
      const gKey = `${a.pos[0].toFixed(2)},${a.pos[1].toFixed(2)}`;
      let gySlope = this.groundSlopeCache.get(gKey);
      if (gySlope === undefined) {
        const gy = groundAt(a.pos[0], a.pos[1], S.world.progress, S.biome);
        gySlope = Math.max(
          gy,
          0.5 *
            (groundAt(a.pos[0] + 0.25, a.pos[1], S.world.progress, S.biome) +
              groundAt(a.pos[0] - 0.25, a.pos[1], S.world.progress, S.biome)),
          0.5 *
            (groundAt(a.pos[0], a.pos[1] + 0.25, S.world.progress, S.biome) +
              groundAt(a.pos[0], a.pos[1] - 0.25, S.world.progress, S.biome))
        );
        if (this.groundSlopeCache.size > 512) this.groundSlopeCache.clear();
        this.groundSlopeCache.set(gKey, gySlope);
      }
      const y = a.y ?? gySlope + 0.015;
      const s = a.scale || 1;
      const sunDx = this._lightDir.x;
      const sunDz = this._lightDir.z;
      const sunHL = Math.hypot(sunDx, sunDz) || 1;
      const stretch = 1.0 + 0.48 * Math.max(0, 1 - S.light.el / 60);
      const blobOff = 0.16 * s * stretch;

      let outfitStr = this.outfitKeyCache.get(a.outfit);
      if (outfitStr === undefined) {
        outfitStr = JSON.stringify(a.outfit);
        this.outfitKeyCache.set(a.outfit, outfitStr);
      }

      // Strictly 2D illustrated character billboard cards (hybrid 2D/3D architecture)
      const DW = a.wide ? 1000 : 600;
      const DH = a.wide ? 1150 : 1000;
      const c = this.getCard(a.id, DW, DH);
      seenCards.add(a.id);
      const renderMode = a.characterRenderMode || 'vector';
      const key =
        a.kind +
        renderMode +
        JSON.stringify(a.opts) +
        outfitStr +
        (a.outfitKey || '') +
        (renderMode === 'sprite' && a.modelImageUrl
          ? `${a.modelImageUrl}_t${Math.round(spriteTalkMouthOpenness(a.opts?.talkMouth) * 4)}_g${Math.round(Number(a.opts?.phase ?? a.opts?.gait ?? 0) * 10)}`
          : '');
      if (key !== c.key) {
        c.key = key;
        c.g.setTransform(1, 0, 0, 1, 0, 0);
        c.g.clearRect(0, 0, c.cv.width, c.cv.height);
        c.g.setTransform(c.sc, 0, 0, c.sc, 0, 0);
        c.g.translate((DW - 600) / 2, DH - 1000);
        const modelImage = a.modelImageUrl ? this.characterImages.get(a.modelImageUrl) : undefined;
        if (modelImage && this.canUseGeneratedCharacterModel(a)) {
          this.drawCharacterModel(c.g, modelImage, a);
        } else {
          this.drawActor(new Pen(c.g), a);
        }
        c.tex.needsUpdate = true;
      }
      c.mesh.position.set(a.pos[0], y + (a.lift || 0), a.pos[1]);
      let mirror = c.lastMirror ?? 1;
      if (a.kind === 'side' && a.dir) {
        const dot = a.dir[0] * this._camR.x + a.dir[1] * this._camR.z;
        if (Math.abs(dot) > 0.08) mirror = dot < 0 ? -1 : 1;
      }
      c.lastMirror = mirror;
      c.mesh.scale.set(s * mirror, s, s);
      c.mesh.rotation.set(0, Math.atan2(this.camera.position.x - a.pos[0], this.camera.position.z - a.pos[1]), ((a.roll || 0) * Math.PI) / 180);
      (c.mesh.material as THREE.MeshLambertMaterial).color.setRGB(...S.light.card);
      c.pullU.value = a.pull ?? 0.0;
      c.flipU.value = mirror;
      c.mesh.castShadow = this.actorCastShadow;
      c.mesh.visible = a.visible !== false;
      c.blob.visible = a.visible !== false && a.blob !== false && !a.lift;
      c.blob.position.set(
        a.pos[0] - (sunDx / sunHL) * blobOff,
        gySlope + 0.045,
        a.pos[1] - (sunDz / sunHL) * blobOff
      );
      c.blob.scale.set(0.95 * s, 1, stretch * s);
      c.blob.rotation.y = Math.atan2(-sunDx, -sunDz);
      (c.blob.material as THREE.MeshBasicMaterial).color.setRGB(
        this.blobTint.r * 0.36,
        this.blobTint.g * 0.36,
        this.blobTint.b * 0.44
      );
      const baseCharId = String(a?.id || '').replace(/_\d+$/, '');
      const xform = {
        x: a.pos[0],
        y: y + (a.lift || 0),
        z: a.pos[1],
        s,
        kind: a.kind,
        dir: a.dir || ([0, 1] as [number, number]),
      };
      actorTransforms.set(a.id, xform);
      if (!actorTransforms.has(baseCharId)) actorTransforms.set(baseCharId, xform);
      actorPoseParts.push(`${a.id}:${a.pos[0].toFixed(2)},${a.pos[1].toFixed(2)},${mirror}:${key.length}:${c.mesh.rotation.y.toFixed(2)}`);
    }
    this.lastRenderedActorBoxes = S.actors
      .filter((a) => a.visible !== false && !String(a.id || '').includes('crowd_'))
      .map((a) => {
        const gy = groundAt(a.pos[0], a.pos[1], S.world.progress, S.biome);
        const h = getActorWorldHeight(
          a.outfit?.species as string | undefined,
          a.opts?.mode as string | undefined,
          a.outfit?.build as string | undefined,
          a.scale ?? 1
        );
        return projectActorScreenBox({
          id: a.id,
          x: a.pos[0],
          groundY: a.y ?? gy,
          z: a.pos[1],
          height: h,
          camPos: [this.camera.position.x, this.camera.position.y, this.camera.position.z] as Vec3,
          camLook: S.cam.look as Vec3,
          fovDeg: this.camera.fov,
          aspect: this.width / Math.max(1, this.height),
          rollDeg: S.cam.roll || 0,
          isPrimary: true,
          isFocal: true,
        });
      });
    for (const [id, c] of this.cards) {
      if (!seenCards.has(id)) {
        c.mesh.visible = false;
        c.blob.visible = false;
      }
    }
    this.renderInstancedCrowds(S.instancedCrowds || [], S);
    this.renderSceneObjects(S.sceneObjects || [], f, actorTransforms);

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

    const { environment: envArt } = resolvePlanArtDirection(this.shotPlan);
    const cloudScaleMult = 0.72 + envArt.cloudDensity * 0.28;
    const isGoldSky = S.light.id === 'golden' || S.light.id === 'memory';
    for (const [i, m] of this.clouds.entries()) {
      const b = m.userData.base as [number, number, number];
      const baseScale = (m.userData.baseScale as number) || 300;
      m.position.set(b[0] + f * 0.25 * (1 + (i % 3) * 0.3), b[1], b[2]);
      m.scale.setScalar(baseScale * cloudScaleMult);
      m.visible = envArt.cloudDensity >= 0.25 && (i < Math.max(2, Math.round(envArt.cloudDensity * 7)));
      m.quaternion.copy(this.camera.quaternion);
      const cMat = m.material as THREE.MeshBasicMaterial;
      cMat.opacity = Math.min(1, Math.max(0.2, envArt.cloudDensity * 0.9));
      const v = (m.userData.variant as number) || 0;
      const targetMap = isGoldSky ? this.cloudMapsGold[v] : this.cloudMapsDay[v];
      if (targetMap && cMat.map !== targetMap) {
        cMat.map = targetMap;
        cMat.needsUpdate = true;
      }
      if (isGoldSky) cMat.color.setRGB(1, 1, 1);
      else cMat.color.setRGB(...S.light.cloud);
    }
    this.sky.position.copy(this.camera.position);

    // Panoramic generated sky/skyline backdrop rendered on world layer 0 so ink-outline pass traces contours
    if (S.skyTextureUrl) {
      if (!this.skyPlateMesh || this.skyPlateUrl !== S.skyTextureUrl) {
        if (this.skyPlateMesh) {
          this.scene.remove(this.skyPlateMesh);
        }
        let skyTex = this.spriteTextures.get(S.skyTextureUrl);
        if (!skyTex) {
          skyTex = new THREE.TextureLoader().load(S.skyTextureUrl);
          skyTex.colorSpace = THREE.SRGBColorSpace;
          this.spriteTextures.set(S.skyTextureUrl, skyTex);
          this.disposables.push(skyTex);
        }
        const skyRingGeo = new THREE.CylinderGeometry(240, 240, 120, 28, 1, true);
        skyRingGeo.scale(-1, 1, 1);
        const skyRingMat = new THREE.MeshBasicMaterial({ map: skyTex, fog: false, side: THREE.FrontSide });
        this.disposables.push(skyRingGeo, skyRingMat);
        this.skyPlateMesh = new THREE.Mesh(skyRingGeo, skyRingMat);
        this.skyPlateMesh.userData.isWorld = true;
        this.skyPlateMesh.renderOrder = -0.5;
        this.scene.add(this.skyPlateMesh);
        this.skyPlateUrl = S.skyTextureUrl;
      }
      this.skyPlateMesh.position.set(this.camera.position.x, 38, this.camera.position.z);
      this.skyPlateMesh.visible = true;
    } else if (this.skyPlateMesh) {
      this.skyPlateMesh.visible = false;
    }

    // Only re-render shadow map when light frustum, terrain notch, scene objects, or shot changes
    const rig = this.activeRig;
    const objSig = (S.sceneObjects || []).map((o) => `${o.id}:${o.x.toFixed(1)},${o.z.toFixed(1)}`).join('|');
    const crowdSig = (S.instancedCrowds || []).map((c) => `${c.id}:${c.members.length}:${c.members[0]?.z.toFixed(1) ?? 0}`).join('|');
    const actorPoseSig = this.isSoftwareGl
      ? `${Math.floor(f / 15)}`
      : actorPoseParts.join(';');
    const shadowSig = `${pKey}|${S.shot}:${Math.round(S.light.az / 2)},${Math.round(S.light.el / 2)}|${rig ? `${Math.round(rig.shadowCenter[0])},${Math.round(rig.shadowCenter[2])},${rig.shadowRadiusWorld.toFixed(1)},${rig.shadowMapSize}` : `${Math.round(S.shadow.c[0])},${Math.round(S.shadow.c[2])},${S.shadow.r}`}|${objSig}|${crowdSig}|${actorPoseSig}`;

    // Pass 1: HDR Linear Scene Colour
    this.renderer.shadowMap.enabled = true;
    if (shadowSig !== this.lastShadowSig) {
      this.lastShadowSig = shadowSig;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.setRenderTarget(this.rtColor);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);

    // Pass 2: Normal + Depth buffer (for Ink outlines, SSAO, Volumetric shaft occlusion, DoF)
    const hidden = this._ndHidden;
    const swapped = this._ndSwapped;
    hidden.length = 0;
    swapped.length = 0;
    this.scene.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.nd) {
        swapped.push([m, m.material]);
        m.material = m.userData.nd;
      } else if (m.userData.isWorld && !m.userData.noND) {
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
    for (let i = 0; i < swapped.length; i++) swapped[i][0].material = swapped[i][1];
    for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
    swapped.length = 0;
    hidden.length = 0;

    // Optional Cinematic Post Passes: Half-Res SSAO, Quarter-Res Bloom, Quarter-Res Volumetrics
    let activeAoTex: THREE.Texture = this.dummyWhiteTex;
    let activeBloomTex: THREE.Texture = this.dummyBlackTex;
    let activeVolTex: THREE.Texture = this.dummyBlackTex;

    const allowSsaoPass = !this.isSoftwareGl;
    const allowVolPass = !this.isSoftwareGl || (this.width > 540 && (rig?.volumetricStrength ?? 0) > 0.25);

    if (allowSsaoPass && rig && rig.aoStrength > 0.01) {
      const [aoRaw, aoBlurred] = this.ensureAoTargets();
      this.fsQuad.material = this.ssaoMat;
      this.renderer.setRenderTarget(aoRaw);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);

      this.aoBlurMat.uniforms.tAO.value = aoRaw.texture;
      this.fsQuad.material = this.aoBlurMat;
      this.renderer.setRenderTarget(aoBlurred);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
      activeAoTex = aoBlurred.texture;
    }

    if (rig && rig.bloomStrength > 0.01) {
      const [bA, bB] = this.ensureBloomTargets();
      const bw = bA.width;
      const bh = bA.height;
      this.fsQuad.material = this.bloomExtractMat;
      this.renderer.setRenderTarget(bA);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);

      this.blurMat.uniforms.tTex.value = bA.texture;
      this.blurMat.uniforms.uDir.value.set(1.5 / bw, 0);
      this.fsQuad.material = this.blurMat;
      this.renderer.setRenderTarget(bB);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);

      this.blurMat.uniforms.tTex.value = bB.texture;
      this.blurMat.uniforms.uDir.value.set(0, 1.5 / bh);
      this.renderer.setRenderTarget(bA);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
      activeBloomTex = bA.texture;
    }

    if (allowVolPass && rig && rig.volumetricStrength > 0.01 && this._volVisible > 0.01) {
      const vRt = this.ensureVolTarget();
      this.volMat.uniforms.uLightVisible.value = this._volVisible;
      this.fsQuad.material = this.volMat;
      this.renderer.setRenderTarget(vRt);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
      activeVolTex = vRt.texture;
    }

    // Pass 3 (+ optional Pass 4): Composite AO + Ink + Bloom + Volumetrics + ACES Filmic + Hermite Grade
    const scaledCInf = S.dof.cInf * this.px;
    this.inkMat.uniforms.tAO.value = activeAoTex;
    this.inkMat.uniforms.tBloom.value = activeBloomTex;
    this.inkMat.uniforms.tVol.value = activeVolTex;
    this.inkMat.uniforms.flash.value = S.flash || 0;
    this.inkMat.uniforms.vign.value = rig ? rig.vignetteAmount : (S.vign ?? 0.18);
    this.fsQuad.material = this.inkMat;

    if (scaledCInf < 0.4) {
      this.inkMat.uniforms.encodeSRGB.value = applySRGB ? 1 : 0;
      this.renderer.setRenderTarget(outputTarget);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
    } else {
      this.inkMat.uniforms.encodeSRGB.value = 0;
      this.renderer.setRenderTarget(this.rtPost);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);

      // Pass 4: lens blur -> target
      this.dofMat.uniforms.focus.value = S.dof.focus;
      this.dofMat.uniforms.cInf.value = scaledCInf;
      this.dofMat.uniforms.encodeSRGB.value = applySRGB ? 1 : 0;
      this.fsQuad.material = this.dofMat;
      this.renderer.setRenderTarget(outputTarget);
      this.renderer.clear();
      this.renderer.render(this.fsScene, this.fsCam);
    }
  }

  dispose() {
    this.disposeCustomEnv();
    for (const d of this.disposables) d.dispose();
    this.renderer.dispose();
  }
}
