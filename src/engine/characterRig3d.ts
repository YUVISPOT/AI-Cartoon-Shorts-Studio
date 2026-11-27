import * as THREE from 'three';
import type { CharacterOutfit } from '../shared/types';
import { resolveRigTemplate, type CharacterRigTemplate } from './master';
import type { JointEuler, SkeletonPose } from './rigAnimation';
import { patchTwoToneMaterial, type MaterialClass, type TwoToneUniforms } from './postShaders';

const NOINK = 1;

export interface CharacterRig3d {
  id: string;
  outfitKey: string;
  template: CharacterRigTemplate;
  root: THREE.Group;
  pelvis: THREE.Group;
  spine: THREE.Group;
  chest: THREE.Group;
  neck: THREE.Group;
  head: THREE.Group;
  eyeL: THREE.Group;
  eyeR: THREE.Group;
  pupilL: THREE.Mesh;
  pupilR: THREE.Mesh;
  browL: THREE.Mesh;
  browR: THREE.Mesh;
  mouth: THREE.Mesh;
  shoulderL: THREE.Group;
  upperArmL: THREE.Group;
  elbowL: THREE.Group;
  forearmL: THREE.Group;
  wristL: THREE.Group;
  handL: THREE.Group;
  socketL: THREE.Group;
  shoulderR: THREE.Group;
  upperArmR: THREE.Group;
  elbowR: THREE.Group;
  forearmR: THREE.Group;
  wristR: THREE.Group;
  handR: THREE.Group;
  socketR: THREE.Group;
  hipL: THREE.Group;
  thighL: THREE.Group;
  kneeL: THREE.Group;
  shinL: THREE.Group;
  ankleL: THREE.Group;
  footL: THREE.Group;
  hipR: THREE.Group;
  thighR: THREE.Group;
  kneeR: THREE.Group;
  shinR: THREE.Group;
  ankleR: THREE.Group;
  footR: THREE.Group;
  blob: THREE.Mesh;
  activePropKey: string;
  lastPose?: SkeletonPose;
  lastShotId?: string;
  headLocalTopY: number;
  ndMat: THREE.ShaderMaterial;
  disposables: { dispose: () => void }[];
}

export interface RigWorldBounds {
  rootPos: [number, number, number];
  headTop: [number, number, number];
  eyeCenter: [number, number, number];
  handRPos: [number, number, number];
  handLPos: [number, number, number];
  footLPos: [number, number, number];
  footRPos: [number, number, number];
}

function setEuler(group: THREE.Group, r: JointEuler) {
  group.rotation.set(r.x, r.y, r.z);
}

function makeCapsulePart(
  rTop: number,
  rBot: number,
  len: number,
  seg = 10
): THREE.CylinderGeometry {
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, seg);
  geo.translate(0, -len * 0.5, 0);
  return geo;
}

function buildHandPropMesh(
  propName: string,
  makeMat: (hex: string | number, cls?: MaterialClass) => THREE.Material,
  disposables: { dispose: () => void }[]
): THREE.Group {
  const g = new THREE.Group();
  const wood = makeMat('#6b4423', 'wood');
  const iron = makeMat('#475569', 'iron');
  const gold = makeMat('#eab308', 'copper');
  const paper = makeMat('#f8f1dc', 'plaster');

  if (propName === 'hammer') {
    const handle = new THREE.CylinderGeometry(0.025, 0.028, 0.72, 7);
    handle.rotateX(Math.PI / 2);
    handle.translate(0, 0, 0.26);
    const head = new THREE.BoxGeometry(0.24, 0.11, 0.11);
    head.translate(0, 0, 0.6);
    disposables.push(handle, head);
    g.add(new THREE.Mesh(handle, wood), new THREE.Mesh(head, iron));
  } else if (propName === 'rifle' || propName === 'musket' || propName === 'shotgun') {
    const stock = new THREE.BoxGeometry(0.055, 0.09, 0.42);
    stock.translate(0, -0.01, 0.14);
    const barrel = new THREE.CylinderGeometry(0.022, 0.026, 0.68, 7);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(0, 0.03, 0.54);
    disposables.push(stock, barrel);
    g.add(new THREE.Mesh(stock, wood), new THREE.Mesh(barrel, iron));
  } else if (propName === 'pistol') {
    const grip = new THREE.BoxGeometry(0.04, 0.12, 0.05);
    grip.translate(0, -0.04, 0);
    const barrel = new THREE.BoxGeometry(0.04, 0.05, 0.24);
    barrel.translate(0, 0.03, 0.11);
    disposables.push(grip, barrel);
    g.add(new THREE.Mesh(grip, wood), new THREE.Mesh(barrel, iron));
  } else if (propName === 'sword') {
    const hilt = new THREE.BoxGeometry(0.18, 0.03, 0.04);
    const blade = new THREE.BoxGeometry(0.035, 0.015, 0.74);
    blade.translate(0, 0, 0.38);
    disposables.push(hilt, blade);
    g.add(new THREE.Mesh(hilt, gold), new THREE.Mesh(blade, iron));
  } else if (propName === 'document') {
    const scroll = new THREE.BoxGeometry(0.26, 0.02, 0.34);
    scroll.translate(0, 0.02, 0.14);
    disposables.push(scroll);
    g.add(new THREE.Mesh(scroll, paper));
  } else if (propName === 'quill') {
    const feather = new THREE.ConeGeometry(0.03, 0.3, 6);
    feather.rotateX(Math.PI * 0.3);
    feather.translate(0, 0.12, 0.06);
    disposables.push(feather);
    g.add(new THREE.Mesh(feather, paper));
  } else if (propName === 'pot') {
    const clay = makeMat('#b45309', 'stone');
    const body = new THREE.SphereGeometry(0.18, 10, 8);
    body.scale(1, 0.88, 1);
    body.translate(0, 0.14, 0.16);
    disposables.push(body);
    g.add(new THREE.Mesh(body, clay));
  } else if (propName === 'icecream') {
    const cone = new THREE.ConeGeometry(0.07, 0.22, 8);
    cone.rotateX(Math.PI);
    const scoop = new THREE.SphereGeometry(0.08, 8, 8);
    scoop.translate(0, 0.14, 0);
    disposables.push(cone, scoop);
    g.add(new THREE.Mesh(cone, wood), new THREE.Mesh(scoop, makeMat('#f472b6', 'plaster')));
  } else if (propName === 'pickup_crate') {
    const crate = new THREE.BoxGeometry(0.32, 0.26, 0.32);
    crate.translate(0, 0.06, 0.18);
    disposables.push(crate);
    g.add(new THREE.Mesh(crate, wood));
  }
  return g;
}

export function createCharacterRig3d(params: {
  id: string;
  outfit: CharacterOutfit;
  outfitKey: string;
  toneUniforms: TwoToneUniforms;
  blobTex: THREE.Texture;
}): CharacterRig3d {
  const { id, outfit, outfitKey, toneUniforms, blobTex } = params;
  const tpl = resolveRigTemplate(outfit.species, outfit.build);
  const disposables: { dispose: () => void }[] = [];

  const ndMat = new THREE.ShaderMaterial({
    vertexShader:
      'varying vec3 vN; varying float vZ; void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vZ = -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader:
      'varying vec3 vN; varying float vZ; void main(){ vec3 n = normalize(vN)*0.5+0.5; gl_FragColor = vec4(n, vZ); }',
  });
  disposables.push(ndMat);

  const makeMat = (hex: string | number, matClass: MaterialClass = 'fabric') => {
    const mat = patchTwoToneMaterial(
      new THREE.MeshLambertMaterial({ color: hex }),
      toneUniforms,
      undefined,
      false,
      matClass
    );
    disposables.push(mat);
    return mat;
  };

  const species = tpl.species;
  const isPig = species === 'pig';
  const isRobot = species === 'robot';
  const skinHex =
    outfit.skin ||
    (isPig
      ? '#f9a8d4'
      : species === 'frog'
      ? '#4ade80'
      : species === 'duck'
      ? '#facc15'
      : isRobot
      ? '#94a3b8'
      : '#ebb894');
  const coatHex = outfit.jacket || outfit.top || outfit.dress || (outfit.kurta ? '#f1e5cc' : isPig ? '#f472b6' : '#3d6ea8');
  const pantsHex = outfit.pants || outfit.dhoti || outfit.shorts || (outfit.dress ? coatHex : '#2d3546');
  const bootHex = outfit.boots || (outfit.barefoot ? skinHex : '#292524');
  const hairHex = outfit.hair || outfit.hairCol || '#2f241f';

  const skinMat = makeMat(skinHex, isRobot ? 'iron' : 'plaster');
  const coatMat = makeMat(coatHex, isRobot ? 'iron' : 'fabric');
  const pantsMat = makeMat(pantsHex, isRobot ? 'iron' : 'fabric');
  const bootMat = makeMat(bootHex, isRobot ? 'iron' : 'wood');
  const hairMat = makeMat(hairHex, 'fabric');
  const eyeWhiteMat = makeMat('#ffffff', 'plaster');
  const eyeDarkMat = makeMat('#111827', 'plaster');

  const root = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.position.set(0, tpl.pelvisHeight, 0);
  root.add(pelvis);

  const spine = new THREE.Group();
  pelvis.add(spine);
  const chest = new THREE.Group();
  chest.position.set(0, tpl.torsoLen * 0.48, 0);
  spine.add(chest);
  const neck = new THREE.Group();
  neck.position.set(0, tpl.torsoLen * 0.52, 0);
  chest.add(neck);
  const head = new THREE.Group();
  head.position.set(0, tpl.headRadius * 0.95, 0);
  neck.add(head);

  // Pelvis + Torso silhouette
  if (tpl.quadruped) {
    const bodyGeo = new THREE.CapsuleGeometry(0.22, tpl.torsoLen * 0.72, 6, 12);
    bodyGeo.rotateX(Math.PI / 2);
    disposables.push(bodyGeo);
    const bodyMesh = new THREE.Mesh(bodyGeo, isPig ? skinMat : coatMat);
    bodyMesh.position.set(0, 0.08, 0.04);
    pelvis.add(bodyMesh);
  } else {
    const pelvisGeo = new THREE.SphereGeometry(tpl.hipHalfWidth * 1.35, 12, 10);
    pelvisGeo.scale(1.15, 0.72, 0.92);
    disposables.push(pelvisGeo);
    pelvis.add(new THREE.Mesh(pelvisGeo, pantsMat));

    const torsoGeo = new THREE.CylinderGeometry(
      tpl.shoulderHalfWidth * 0.88,
      tpl.hipHalfWidth * 1.18,
      tpl.torsoLen,
      12
    );
    torsoGeo.translate(0, tpl.torsoLen * 0.45, 0);
    disposables.push(torsoGeo);
    const torsoMesh = new THREE.Mesh(torsoGeo, coatMat);
    if (outfit.build === 'stout') torsoMesh.scale.set(1.15, 1, 1.12);
    spine.add(torsoMesh);

    if (outfit.belt) {
      const beltGeo = new THREE.CylinderGeometry(tpl.hipHalfWidth * 1.24, tpl.hipHalfWidth * 1.24, 0.08, 12);
      beltGeo.translate(0, 0.12, 0);
      disposables.push(beltGeo);
      spine.add(new THREE.Mesh(beltGeo, makeMat(outfit.belt, 'wood')));
    }
    if (outfit.sash) {
      const sashGeo = new THREE.BoxGeometry(tpl.shoulderHalfWidth * 1.6, 0.09, 0.24);
      sashGeo.rotateZ(0.55);
      sashGeo.translate(0, tpl.torsoLen * 0.52, 0.05);
      disposables.push(sashGeo);
      spine.add(new THREE.Mesh(sashGeo, makeMat(outfit.sash, 'fabric')));
    }
  }

  // Head + facial rig
  const hr = tpl.headRadius;
  const headGeo = isRobot
    ? new THREE.BoxGeometry(hr * 1.75, hr * 1.75, hr * 1.65)
    : new THREE.SphereGeometry(hr, 14, 12);
  if (!isRobot) headGeo.scale(0.95, 1.06, 0.98);
  disposables.push(headGeo);
  head.add(new THREE.Mesh(headGeo, skinMat));

  // Snout / Ears for animals
  if (isPig || species === 'dog' || species === 'fox' || species === 'bear' || species === 'cat') {
    const snoutGeo = new THREE.CylinderGeometry(hr * 0.36, hr * 0.44, hr * 0.42, 10);
    snoutGeo.rotateX(Math.PI / 2);
    snoutGeo.translate(0, -hr * 0.12, hr * 0.96);
    disposables.push(snoutGeo);
    head.add(new THREE.Mesh(snoutGeo, outfit.muzzle ? makeMat(outfit.muzzle, 'plaster') : skinMat));

    const earGeo = new THREE.ConeGeometry(hr * 0.3, hr * 0.5, 8);
    disposables.push(earGeo);
    for (const ex of [-hr * 0.65, hr * 0.65]) {
      const ear = new THREE.Mesh(earGeo, outfit.ear ? makeMat(outfit.ear, 'plaster') : skinMat);
      ear.position.set(ex, hr * 0.85, 0);
      ear.rotation.z = ex > 0 ? -0.35 : 0.35;
      head.add(ear);
    }
  }

  // Nose for humans
  if (species === 'human') {
    const noseGeo = new THREE.SphereGeometry(hr * 0.17, 8, 8);
    disposables.push(noseGeo);
    const nose = new THREE.Mesh(noseGeo, skinMat);
    nose.position.set(0, -hr * 0.04, hr * 0.96);
    head.add(nose);
  }

  // Eyes + Pupils
  const eyeGeo = new THREE.SphereGeometry(hr * 0.2, 8, 8);
  eyeGeo.scale(0.9, 1.1, 0.55);
  const pupilGeo = new THREE.SphereGeometry(hr * 0.105, 8, 8);
  pupilGeo.scale(1, 1, 0.65);
  const browGeo = new THREE.BoxGeometry(hr * 0.36, hr * 0.08, hr * 0.08);
  const mouthGeo = new THREE.BoxGeometry(hr * 0.42, hr * 0.14, hr * 0.08);
  disposables.push(eyeGeo, pupilGeo, browGeo, mouthGeo);

  const eyeL = new THREE.Group();
  eyeL.position.set(hr * 0.36, hr * 0.16, hr * 0.82);
  eyeL.add(new THREE.Mesh(eyeGeo, eyeWhiteMat));
  const pupilL = new THREE.Mesh(pupilGeo, eyeDarkMat);
  pupilL.position.set(0, 0, hr * 0.1);
  eyeL.add(pupilL);
  head.add(eyeL);

  const eyeR = new THREE.Group();
  eyeR.position.set(-hr * 0.36, hr * 0.16, hr * 0.82);
  eyeR.add(new THREE.Mesh(eyeGeo, eyeWhiteMat));
  const pupilR = new THREE.Mesh(pupilGeo, eyeDarkMat);
  pupilR.position.set(0, 0, hr * 0.1);
  eyeR.add(pupilR);
  head.add(eyeR);

  const browL = new THREE.Mesh(browGeo, hairMat);
  browL.position.set(hr * 0.36, hr * 0.42, hr * 0.88);
  head.add(browL);

  const browR = new THREE.Mesh(browGeo, hairMat);
  browR.position.set(-hr * 0.36, hr * 0.42, hr * 0.88);
  head.add(browR);

  const mouth = new THREE.Mesh(mouthGeo, eyeDarkMat);
  mouth.position.set(0, -hr * 0.38, hr * 0.86);
  head.add(mouth);

  // Hair / Hat / Pagri / Beard
  let headLocalTopY = hr * 1.15;
  if (outfit.pagri) {
    const turGeo = new THREE.TorusGeometry(hr * 0.82, hr * 0.32, 8, 14);
    turGeo.rotateX(Math.PI / 2);
    turGeo.translate(0, hr * 0.72, 0);
    disposables.push(turGeo);
    head.add(new THREE.Mesh(turGeo, makeMat(outfit.pagri, 'fabric')));
    headLocalTopY = hr * 1.48;
  } else if (outfit.hat === 'shako' || outfit.hat === 'shako_tall') {
    const h = outfit.hat === 'shako_tall' ? hr * 1.45 : hr * 1.05;
    const hatGeo = new THREE.CylinderGeometry(hr * 0.86, hr * 0.76, h, 12);
    hatGeo.translate(0, hr * 0.92 + h * 0.4, 0);
    disposables.push(hatGeo);
    head.add(new THREE.Mesh(hatGeo, makeMat('#1f2937', 'fabric')));
    headLocalTopY = hr * 0.92 + h * 0.9;
  } else if (outfit.hat === 'tophat') {
    const brim = new THREE.CylinderGeometry(hr * 1.35, hr * 1.35, 0.05, 14);
    brim.translate(0, hr * 0.86, 0);
    const cyl = new THREE.CylinderGeometry(hr * 0.8, hr * 0.75, hr * 1.2, 12);
    cyl.translate(0, hr * 1.46, 0);
    disposables.push(brim, cyl);
    const topMat = makeMat('#18181b', 'fabric');
    head.add(new THREE.Mesh(brim, topMat), new THREE.Mesh(cyl, topMat));
    headLocalTopY = hr * 2.1;
  } else if (outfit.hat === 'crown') {
    const crownGeo = new THREE.CylinderGeometry(hr * 0.9, hr * 0.75, hr * 0.55, 8);
    crownGeo.translate(0, hr * 1.05, 0);
    disposables.push(crownGeo);
    head.add(new THREE.Mesh(crownGeo, makeMat('#eab308', 'copper')));
    headLocalTopY = hr * 1.4;
  } else if (outfit.hat !== 'none' && !isPig && !isRobot) {
    const hairCap = new THREE.SphereGeometry(hr * 1.05, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58);
    hairCap.translate(0, hr * 0.08, -hr * 0.04);
    disposables.push(hairCap);
    head.add(new THREE.Mesh(hairCap, hairMat));
    if (outfit.hat === 'cap') {
      const capMat = makeMat(outfit.cap || '#1e3a6e', 'fabric');
      const visor = new THREE.BoxGeometry(hr * 1.15, 0.05, hr * 0.85);
      visor.translate(0, hr * 0.56, hr * 0.78);
      disposables.push(visor);
      head.add(new THREE.Mesh(visor, capMat));
    }
  }
  if (outfit.beard) {
    const beardGeo = new THREE.ConeGeometry(hr * 0.62, hr * 0.9, 9);
    beardGeo.rotateX(Math.PI);
    beardGeo.translate(0, -hr * 0.65, hr * 0.56);
    disposables.push(beardGeo);
    head.add(new THREE.Mesh(beardGeo, makeMat(outfit.beard, 'fabric')));
  }
  if (outfit.moustache) {
    const mGeo = new THREE.BoxGeometry(hr * 0.82, hr * 0.14, hr * 0.16);
    mGeo.translate(0, -hr * 0.22, hr * 0.9);
    disposables.push(mGeo);
    head.add(new THREE.Mesh(mGeo, makeMat(outfit.moustache, 'fabric')));
  }

  // Arms helper
  const buildArm = (side: 1 | -1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(
      side * tpl.shoulderHalfWidth,
      tpl.quadruped ? -0.05 : tpl.torsoLen * 0.42,
      tpl.quadruped ? 0.22 : 0
    );
    chest.add(shoulder);

    const upperArm = new THREE.Group();
    shoulder.add(upperArm);
    const uaGeo = makeCapsulePart(0.068, 0.058, tpl.upperArmLen);
    disposables.push(uaGeo);
    upperArm.add(new THREE.Mesh(uaGeo, tpl.quadruped ? skinMat : coatMat));

    const elbow = new THREE.Group();
    elbow.position.set(0, -tpl.upperArmLen, 0);
    upperArm.add(elbow);

    const forearm = new THREE.Group();
    elbow.add(forearm);
    const faGeo = makeCapsulePart(0.056, 0.046, tpl.forearmLen);
    disposables.push(faGeo);
    forearm.add(new THREE.Mesh(faGeo, outfit.short ? skinMat : tpl.quadruped ? skinMat : coatMat));

    const wrist = new THREE.Group();
    wrist.position.set(0, -tpl.forearmLen, 0);
    forearm.add(wrist);

    const hand = new THREE.Group();
    wrist.add(hand);
    const handGeo = new THREE.SphereGeometry(0.06, 8, 8);
    handGeo.scale(1, 1.15, 0.9);
    disposables.push(handGeo);
    hand.add(new THREE.Mesh(handGeo, skinMat));

    const socket = new THREE.Group();
    socket.position.set(0, -0.02, 0.04);
    hand.add(socket);

    return { shoulder, upperArm, elbow, forearm, wrist, hand, socket };
  };

  const L = buildArm(1);
  const R = buildArm(-1);

  // Legs helper
  const buildLeg = (side: 1 | -1) => {
    const hip = new THREE.Group();
    hip.position.set(side * tpl.hipHalfWidth, 0, tpl.quadruped ? -0.22 : 0);
    pelvis.add(hip);

    const thigh = new THREE.Group();
    hip.add(thigh);
    const thGeo = makeCapsulePart(0.088, 0.072, tpl.thighLen);
    disposables.push(thGeo);
    thigh.add(new THREE.Mesh(thGeo, tpl.quadruped ? skinMat : pantsMat));

    const knee = new THREE.Group();
    knee.position.set(0, -tpl.thighLen, 0);
    thigh.add(knee);

    const shin = new THREE.Group();
    knee.add(shin);
    const shGeo = makeCapsulePart(0.07, 0.056, tpl.shinLen);
    disposables.push(shGeo);
    shin.add(new THREE.Mesh(shGeo, outfit.barefoot ? skinMat : pantsMat));

    const ankle = new THREE.Group();
    ankle.position.set(0, -tpl.shinLen, 0);
    shin.add(ankle);

    const foot = new THREE.Group();
    ankle.add(foot);
    const footGeo = new THREE.BoxGeometry(0.11, 0.07, 0.22);
    footGeo.translate(0, -0.03, 0.05);
    disposables.push(footGeo);
    foot.add(new THREE.Mesh(footGeo, bootMat));

    return { hip, thigh, knee, shin, ankle, foot };
  };

  const legL = buildLeg(1);
  const legR = buildLeg(-1);

  // Mark every mesh inside rig for cel shading, shadow casting, and ND outline pass
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData.nd = ndMat;
      m.userData.isActor3d = true;
    }
  });

  // Ground contact shadow blob
  const bg = new THREE.PlaneGeometry(1.05, 0.72);
  bg.rotateX(-Math.PI / 2);
  const blobMat = new THREE.MeshBasicMaterial({
    map: blobTex,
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
  disposables.push(bg, blobMat);

  return {
    id,
    outfitKey,
    template: tpl,
    root,
    pelvis,
    spine,
    chest,
    neck,
    head,
    eyeL,
    eyeR,
    pupilL,
    pupilR,
    browL,
    browR,
    mouth,
    shoulderL: L.shoulder,
    upperArmL: L.upperArm,
    elbowL: L.elbow,
    forearmL: L.forearm,
    wristL: L.wrist,
    handL: L.hand,
    socketL: L.socket,
    shoulderR: R.shoulder,
    upperArmR: R.upperArm,
    elbowR: R.elbow,
    forearmR: R.forearm,
    wristR: R.wrist,
    handR: R.hand,
    socketR: R.socket,
    hipL: legL.hip,
    thighL: legL.thigh,
    kneeL: legL.knee,
    shinL: legL.shin,
    ankleL: legL.ankle,
    footL: legL.foot,
    hipR: legR.hip,
    thighR: legR.thigh,
    kneeR: legR.knee,
    shinR: legR.shin,
    ankleR: legR.ankle,
    footR: legR.foot,
    blob,
    activePropKey: '',
    headLocalTopY,
    ndMat,
    disposables,
  };
}

export function syncRigHandProp(
  rig: CharacterRig3d,
  propName: string | undefined | null
) {
  const key = propName || '';
  if (rig.activePropKey === key) return;
  rig.activePropKey = key;
  while (rig.socketR.children.length > 0) {
    rig.socketR.remove(rig.socketR.children[0]);
  }
  if (!key) return;
  const localMat = (hex: string | number) => {
    const m = new THREE.MeshLambertMaterial({ color: hex });
    rig.disposables.push(m);
    return m;
  };
  const propGroup = buildHandPropMesh(key, localMat, rig.disposables);
  propGroup.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.userData.nd = rig.ndMat;
    }
  });
  rig.socketR.add(propGroup);
}

export function applyPoseToRig(rig: CharacterRig3d, pose: SkeletonPose) {
  rig.pelvis.position.set(...pose.pelvisPos);
  setEuler(rig.pelvis, pose.pelvisRot);
  setEuler(rig.spine, pose.spineRot);
  setEuler(rig.chest, pose.chestRot);
  setEuler(rig.neck, pose.neckRot);
  setEuler(rig.head, pose.headRot);

  // Squash & stretch preserving volume
  const sy = pose.squashY || 1;
  const sxz = 1 / Math.sqrt(Math.max(0.5, sy));
  rig.spine.scale.set(sxz, sy, sxz);

  setEuler(rig.shoulderL, pose.armL.shoulder);
  rig.elbowL.rotation.set(pose.armL.elbowX, 0, 0);
  setEuler(rig.wristL, pose.armL.wrist);

  setEuler(rig.shoulderR, pose.armR.shoulder);
  rig.elbowR.rotation.set(pose.armR.elbowX, 0, 0);
  setEuler(rig.wristR, pose.armR.wrist);

  setEuler(rig.hipL, pose.legL.hip);
  rig.kneeL.rotation.set(pose.legL.kneeX, 0, 0);
  rig.ankleL.rotation.set(pose.legL.ankleX, 0, 0);

  setEuler(rig.hipR, pose.legR.hip);
  rig.kneeR.rotation.set(pose.legR.kneeX, 0, 0);
  rig.ankleR.rotation.set(pose.legR.ankleX, 0, 0);

  // Facial rig (eyelid blink via eye scaleY, pupil gaze offset, brow angle, mouth aperture)
  const eyeScaleY = Math.max(0.1, 1 - pose.blink * 0.9);
  rig.eyeL.scale.set(1, eyeScaleY, 1);
  rig.eyeR.scale.set(1, eyeScaleY, 1);

  const pOffX = pose.eyeYaw * 0.04;
  const pOffY = pose.eyePitch * 0.035;
  const pBaseZ = rig.template.headRadius * 0.1;
  rig.pupilL.position.set(pOffX, pOffY, pBaseZ);
  rig.pupilR.position.set(pOffX, pOffY, pBaseZ);

  const hr = rig.template.headRadius;
  rig.browL.position.y = hr * (0.42 + pose.browTilt * 0.06);
  rig.browR.position.y = hr * (0.42 + pose.browTilt * 0.06);
  rig.browL.rotation.z = pose.browTilt * 0.25;
  rig.browR.rotation.z = -pose.browTilt * 0.25;

  rig.mouth.scale.set(
    0.85 + Math.abs(pose.mouthSmile) * 0.35,
    0.45 + pose.mouthOpen * 2.1,
    1
  );
}

export function getRigWorldBounds(rig: CharacterRig3d): RigWorldBounds {
  rig.root.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const toArr = (obj: THREE.Object3D, ly = 0): [number, number, number] => {
    v.set(0, ly, 0).applyMatrix4(obj.matrixWorld);
    return [v.x, v.y, v.z];
  };
  return {
    rootPos: toArr(rig.root),
    headTop: toArr(rig.head, rig.headLocalTopY),
    eyeCenter: toArr(rig.head, rig.template.headRadius * 0.14),
    handRPos: toArr(rig.socketR),
    handLPos: toArr(rig.socketL),
    footLPos: toArr(rig.footL),
    footRPos: toArr(rig.footR),
  };
}

export function disposeCharacterRig3d(rig: CharacterRig3d) {
  for (const d of rig.disposables) d.dispose();
}
