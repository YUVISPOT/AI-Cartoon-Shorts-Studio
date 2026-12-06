import * as THREE from 'three';
import type { ProceduralModelSpec, ProceduralPartSpec } from '../shared/types';

export interface DisposableResource {
  dispose: () => void;
}

export function buildProceduralPartGeometry(
  p: ProceduralPartSpec,
  collectDisposables: DisposableResource[]
): THREE.BufferGeometry {
  const d = p.dims || [0.6, 0.6, 0.6];
  const w = Math.max(0.03, d[0] || 0.6);
  const h = Math.max(0.03, d[1] || 0.6);
  const dep = Math.max(0.03, d[2] || 0.6);

  if (p.shape === 'rounded_box') {
    const r = Math.min(w * 0.25, h * 0.25, Math.max(0.015, p.bevel ?? 0.03));
    const hw = Math.max(0.01, w * 0.5 - r);
    const hh = Math.max(0.01, h * 0.5 - r);
    const shape = new THREE.Shape();
    shape.moveTo(-hw, -hh - r);
    shape.lineTo(hw, -hh - r);
    shape.quadraticCurveTo(hw + r, -hh - r, hw + r, -hh);
    shape.lineTo(hw + r, hh);
    shape.quadraticCurveTo(hw + r, hh + r, hw, hh + r);
    shape.lineTo(-hw, hh + r);
    shape.quadraticCurveTo(-hw - r, hh + r, -hw - r, hh);
    shape.lineTo(-hw - r, -hh);
    shape.quadraticCurveTo(-hw - r, -hh - r, -hw, -hh - r);
    const bevelSize = Math.min(r * 0.7, dep * 0.2, 0.035);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.02, dep - bevelSize * 2),
      bevelEnabled: true,
      bevelThickness: bevelSize,
      bevelSize,
      bevelSegments: 2,
    });
    geo.center();
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'cylinder') {
    const geo = new THREE.CylinderGeometry(w, dep, h, 14);
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'cone') {
    const geo = new THREE.ConeGeometry(w, h, 12);
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'sphere') {
    const geo = new THREE.SphereGeometry(w, 14, 10);
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'torus') {
    const geo = new THREE.TorusGeometry(w, Math.max(0.012, h), 10, Math.max(10, Math.round(dep || 16)));
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'lathe' && p.latheProfile?.length) {
    const pts = p.latheProfile.map(([rad, yy]) => new THREE.Vector2(Math.max(0, rad), yy));
    const geo = new THREE.LatheGeometry(pts, 16);
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'extrude' && p.extrudeShape?.length) {
    const shape = new THREE.Shape(p.extrudeShape.map(([ex, ey]) => new THREE.Vector2(ex, ey)));
    const bev = Math.max(0.008, p.bevel ?? 0.02);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: dep,
      bevelEnabled: true,
      bevelThickness: bev,
      bevelSize: bev,
      bevelSegments: 2,
    });
    geo.center();
    collectDisposables.push(geo);
    return geo;
  }

  if (p.shape === 'tube' && p.tubePoints?.length && p.tubePoints.length >= 2) {
    const curve = new THREE.CatmullRomCurve3(p.tubePoints.map(([tx, ty, tz]) => new THREE.Vector3(tx, ty, tz)));
    const geo = new THREE.TubeGeometry(curve, 14, Math.max(0.015, w), 8, false);
    collectDisposables.push(geo);
    return geo;
  }

  const geo = new THREE.BoxGeometry(w, h, dep);
  collectDisposables.push(geo);
  return geo;
}

export function buildGeneratedPropGroup(
  spec: ProceduralModelSpec,
  opts?: {
    disposables?: DisposableResource[];
    addCreaseOutlines?: boolean;
    noInkLayer?: number;
    castShadow?: boolean;
    receiveShadow?: boolean;
    createMaterial?: (part: ProceduralPartSpec) => THREE.Material;
  }
): THREE.Group {
  const root = new THREE.Group();
  const wrap = new THREE.Group();
  const trash = opts?.disposables || [];
  const castShadow = opts?.castShadow ?? true;
  const receiveShadow = opts?.receiveShadow ?? true;

  let outlineMat: THREE.LineBasicMaterial | null = null;

  for (const p of spec.parts || []) {
    const geo = buildProceduralPartGeometry(p, trash);
    let mat: THREE.Material;
    if (opts?.createMaterial) {
      mat = opts.createMaterial(p);
    } else {
      const col = new THREE.Color(p.colorHex || '#8b5e3c');
      const rough = p.roughness ?? (p.materialClass === 'iron' || p.materialClass === 'copper' ? 0.36 : 0.72);
      const metal = p.metalness ?? (p.materialClass === 'iron' ? 0.55 : p.materialClass === 'copper' ? 0.7 : 0.08);
      const std = new THREE.MeshStandardMaterial({
        color: col,
        roughness: rough,
        metalness: metal,
        ...(p.emissiveHex
          ? { emissive: new THREE.Color(p.emissiveHex), emissiveIntensity: p.emissiveIntensity ?? 1.0 }
          : {}),
      });
      trash.push(std);
      mat = std;
    }

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(p.position[0], p.position[1], p.position[2]);
    if (p.rotation) mesh.rotation.set(p.rotation[0], p.rotation[1], p.rotation[2]);
    if (p.scale) mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;

    const partInk = p.inkOutline ?? spec.inkOutline ?? true;
    if (partInk === false && opts?.noInkLayer !== undefined) {
      mesh.layers.set(opts.noInkLayer);
    } else {
      mesh.userData.isWorld = true;
    }

    if (p.motion && p.motion !== 'none') {
      mesh.userData.procMotion = p.motion;
      mesh.userData.baseY = p.position[1];
      mesh.userData.baseRotZ = p.rotation?.[2] ?? 0;
    }

    if (opts?.addCreaseOutlines && partInk !== false) {
      if (!outlineMat) {
        outlineMat = new THREE.LineBasicMaterial({
          color: 0x111827,
          transparent: true,
          opacity: 0.72,
        });
        trash.push(outlineMat);
      }
      const edges = new THREE.EdgesGeometry(geo, 28);
      trash.push(edges);
      const line = new THREE.LineSegments(edges, outlineMat);
      mesh.add(line);
    }

    wrap.add(mesh);
  }

  // Seat exact generated geometry flush at y = 0 and center X/Z
  const box = new THREE.Box3().setFromObject(wrap);
  if (Number.isFinite(box.min.y)) {
    const cx = Number.isFinite(box.min.x) && Number.isFinite(box.max.x) ? (box.min.x + box.max.x) * 0.5 : 0;
    const cz = Number.isFinite(box.min.z) && Number.isFinite(box.max.z) ? (box.min.z + box.max.z) * 0.5 : 0;
    wrap.position.x -= cx;
    wrap.position.y -= box.min.y;
    wrap.position.z -= cz;
  }

  root.add(wrap);
  return root;
}
