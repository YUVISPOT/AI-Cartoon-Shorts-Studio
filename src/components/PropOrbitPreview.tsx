import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildGeneratedPropGroup, type DisposableResource } from '../engine/propBuilder3d';
import type { ProceduralModelSpec } from '../shared/types';

function probeSoftwareWebGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    return /SwiftShader|llvmpipe|Software Rasterizer|Microsoft Basic Render/i.test(renderer);
  } catch {
    return true;
  }
}

function afterDraw(callback: () => void): void {
  requestAnimationFrame(() => setTimeout(callback, 0));
}

export interface PropOrbitPreviewProps {
  spec: ProceduralModelSpec;
  height?: number;
}

export function PropOrbitPreview({ spec, height = 210 }: PropOrbitPreviewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const specSig = `${spec.id}:${spec.parts?.length || 0}:${spec.inkOutline ?? true}:${spec.generatedAt || ''}:${spec.styleSignature || ''}:${spec.parts?.map((p) => `${p.shape}:${p.colorHex}`).join(',') || ''}`;

  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const isSoftwareGl = probeSoftwareWebGl();
    const disposables: DisposableResource[] = [];

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftwareGl;
    if (!isSoftwareGl) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    const width = Math.max(220, host.clientWidth || 260);
    const viewH = Math.max(160, host.clientHeight || height);
    renderer.setSize(width, viewH, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x141824);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(38, width / viewH, 0.1, 200);

    // Warm key directional light + cool hemisphere fill
    const hemi = new THREE.HemisphereLight(0xcbdcff, 0x252b3b, 0.95);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff1d6, 2.25);
    key.position.set(6, 11, 8);
    if (!isSoftwareGl) {
      key.castShadow = true;
      key.shadow.mapSize.set(512, 512);
      key.shadow.bias = -0.0005;
    }
    scene.add(key);

    const rim = new THREE.DirectionalLight(0x7dd3fc, 0.85);
    rim.position.set(-7, 5, -6);
    scene.add(rim);

    // Build validated 3D prop group
    const propGroup = buildGeneratedPropGroup(spec, {
      disposables,
      addCreaseOutlines: true,
      castShadow: !isSoftwareGl,
      receiveShadow: !isSoftwareGl,
    });
    scene.add(propGroup);

    const bbox = new THREE.Box3().setFromObject(propGroup);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    bbox.getSize(size);
    bbox.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 1.0);

    // Pedestal floor & soft contact shadow disc beneath grounded prop
    const floorRadius = Math.max(1.2, Math.max(size.x, size.z) * 0.85);
    const plinthGeo = new THREE.CylinderGeometry(floorRadius, floorRadius * 1.06, 0.08, 28);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x1e2536,
      roughness: 0.88,
      metalness: 0.1,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.set(0, -0.045, 0);
    plinth.receiveShadow = !isSoftwareGl;
    disposables.push(plinthGeo, plinthMat);
    scene.add(plinth);

    const shadowGeo = new THREE.CircleGeometry(Math.max(0.55, Math.max(size.x, size.z) * 0.56), 24);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x05070c,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.set(0, 0.006, 0);
    disposables.push(shadowGeo, shadowMat);
    scene.add(shadowDisc);

    // Frame prop cleanly in viewport based on Box3 size
    const dist = maxDim * 1.85;
    camera.position.set(dist * 0.72, Math.max(center.y + maxDim * 0.28, size.y * 0.68), dist * 0.92);
    camera.far = Math.max(150, dist * 10);
    camera.updateProjectionMatrix();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, Math.max(0.25, center.y), 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = Math.max(1.1, maxDim * 0.65);
    controls.maxDistance = Math.max(12, maxDim * 6.5);
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let disposed = false;
    let rafId = 0;
    let pending = false;
    let softwarePumpActive = false;

    const renderNow = () => {
      pending = false;
      if (disposed) return;
      if (!isSoftwareGl && controls.enableDamping) {
        controls.update();
      }
      renderer.render(scene, camera);
    };

    const requestRender = () => {
      if (disposed || pending) return;
      pending = true;
      if (isSoftwareGl) {
        if (!softwarePumpActive) {
          softwarePumpActive = true;
          afterDraw(() => {
            softwarePumpActive = false;
            renderNow();
          });
        }
      } else {
        rafId = requestAnimationFrame(renderNow);
      }
    };

    controls.addEventListener('change', requestRender);

    const resizeObserver = new ResizeObserver((entries) => {
      if (disposed) return;
      const rect = entries[0]?.contentRect;
      const nextW = Math.max(160, Math.round(rect?.width || host.clientWidth || width));
      const nextH = Math.max(140, Math.round(rect?.height || host.clientHeight || viewH));
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH, false);
      requestRender();
    });
    resizeObserver.observe(host);

    // Initial render
    renderNow();

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('change', requestRender);
      controls.dispose();
      for (const d of disposables) {
        d.dispose();
      }
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [specSig, height]);

  return (
    <div
      ref={mountRef}
      data-testid="prop-orbit-canvas"
      data-prop-id={spec.id}
      data-parts={spec.parts?.length || 0}
      aria-label={`Interactive 3D orbit preview for ${spec.name}`}
      style={{ height: `${height}px` }}
      className="w-full rounded border border-white/[0.08] bg-[#141824] overflow-hidden cursor-grab active:cursor-grabbing"
    />
  );
}
