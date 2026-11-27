/**
 * Fortress props for the "ink explainer" look: stone wall, gate arch, pagoda roof, a multi-arrow
 * launcher cart and a torch. Pure three.js primitives (no textures, no DOM) built with materials
 * supplied by CartoonEngine so they pick up the same two-tone/ink shading as every other prop.
 *
 * NOTE: written without being able to render or type-check against three in the authoring
 * environment. Review visually before relying on it.
 */
import * as THREE from 'three';

export const FORTRESS_KINDS = ['stone_wall', 'gate_arch', 'pagoda_roof', 'arrow_cart', 'torch'] as const;
export type FortressKind = (typeof FORTRESS_KINDS)[number];

export function isFortressKind(kind: string): kind is FortressKind {
  return (FORTRESS_KINDS as readonly string[]).includes(kind);
}

export interface FortressMaterials {
  stone: THREE.Material;
  stoneDark: THREE.Material;
  wood: THREE.Material;
  darkWood: THREE.Material;
  iron: THREE.Material;
  lacquer: THREE.Material;
  bamboo: THREE.Material;
  flame: THREE.Material;
}

/** Number of arrows on the launcher cart; matches the "82 arrows at once" beat of the reference. */
export const ARROW_CART_ARROWS = 82;

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

function wall(m: FortressMaterials): THREE.Group {
  const g = new THREE.Group();
  const W = 8;
  const H = 3.6;
  const D = 0.9;
  g.add(box(W, H, D, m.stone, 0, H / 2, 0));
  // mortar courses give the flat face a brick read
  for (let i = 1; i < 9; i++) g.add(box(W + 0.02, 0.04, D + 0.02, m.stoneDark, 0, (H * i) / 9, 0));
  // crenellations
  for (let i = 0; i < 8; i++) g.add(box(0.7, 0.55, D, m.stone, -W / 2 + 0.55 + i, H + 0.275, 0));
  return g;
}

function gate(m: FortressMaterials): THREE.Group {
  const g = new THREE.Group();
  const pierW = 2.4;
  const H = 4.2;
  const D = 1.2;
  const openW = 2.6;
  for (const sx of [-1, 1]) g.add(box(pierW, H, D, m.stone, sx * (openW / 2 + pierW / 2), H / 2, 0));
  g.add(box(openW + pierW * 2, 1.1, D, m.stone, 0, H - 0.55, 0));
  // arch: half-cylinder cap above the opening
  const arch = new THREE.Mesh(new THREE.CylinderGeometry(openW / 2, openW / 2, D, 16, 1, false, 0, Math.PI), m.stone);
  arch.rotation.x = Math.PI / 2;
  arch.rotation.z = Math.PI / 2;
  arch.position.set(0, H - 1.1, 0);
  g.add(arch);
  for (const sx of [-1, 1]) g.add(box(0.18, 2.8, 0.1, m.darkWood, sx * (openW / 2 - 0.1), 1.4, D / 2 - 0.1));
  return g;
}

function pagodaRoof(m: FortressMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(box(3.2, 1.8, 3.2, m.lacquer, 0, 0.9, 0));
  for (let tier = 0; tier < 2; tier++) {
    const roof = new THREE.Mesh(new THREE.ConeGeometry(3.1 - tier * 1.0, 1.3, 4), m.lacquer);
    roof.rotation.y = Math.PI / 4;
    roof.position.set(0, 2.3 + tier * 1.2, 0);
    g.add(roof);
  }
  return g;
}

function arrowCart(m: FortressMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(box(1.5, 0.22, 1.1, m.wood, 0, 0.62, 0));
  for (const sx of [-1, 1]) {
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.12, 14), m.darkWood);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(sx * 0.82, 0.46, 0);
    g.add(wheel);
  }
  // launcher box with a perforated front panel (+Z is the firing direction)
  g.add(box(1.2, 1.0, 0.7, m.wood, 0, 1.2, -0.1));
  const cols = 10;
  const shaftGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.0, 5);
  const tipGeo = new THREE.ConeGeometry(0.04, 0.12, 5);
  for (let i = 0; i < ARROW_CART_ARROWS; i++) {
    const cx = (i % cols) - (cols - 1) / 2;
    const cy = Math.floor(i / cols);
    const x = cx * 0.105;
    const y = 0.82 + cy * 0.105;
    const shaft = new THREE.Mesh(shaftGeo, m.bamboo);
    shaft.rotation.x = Math.PI / 2;
    shaft.position.set(x, y, 0.75);
    g.add(shaft);
    const tip = new THREE.Mesh(tipGeo, m.iron);
    tip.rotation.x = Math.PI / 2;
    tip.position.set(x, y, 1.31);
    g.add(tip);
  }
  return g;
}

function torch(m: FortressMaterials): THREE.Group {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.4, 6), m.darkWood);
  pole.position.set(0, 0.7, 0);
  g.add(pole);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.4, 7), m.flame);
  flame.position.set(0, 1.6, 0);
  g.add(flame);
  return g;
}

/** Returns a prop group in local coordinates (origin on the ground), or null for non-fortress kinds. */
export function buildFortressProp(kind: string, m: FortressMaterials): THREE.Group | null {
  switch (kind) {
    case 'stone_wall':
      return wall(m);
    case 'gate_arch':
      return gate(m);
    case 'pagoda_roof':
      return pagodaRoof(m);
    case 'arrow_cart':
      return arrowCart(m);
    case 'torch':
      return torch(m);
    default:
      return null;
  }
}
