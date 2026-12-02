import type { CharacterDef, CharacterOutfit, CharacterRenderMode, CharacterSpecies } from '../shared/types';
import { extractAppearanceFromText } from './characterAppearance';
import {
  BUILD,
  DEF_LIGHT,
  FACE,
  INK,
  Pen,
  Pt,
  SH_CLOTH,
  SH_FELT,
  SH_SKIN,
  SKIN,
  blobPts,
  bodyFront,
  bodySide,
  clamp,
  curve,
  faceFront,
  faceSide,
  headBlob,
  ik,
  lerp2,
  lidOf,
  mix,
  mul,
  rad,
  resolveFaceSkin,
  rnd,
  rotAbout,
  shade,
  thickAngle,
  TOON_SHORT_SPEC,
  townsfolk,
  soldier,
  KID,
  OFFICER,
  PARENT,
} from './toonbase';

// Extended expressions from cast.js
FACE.sad = { eye: ['lid', 'lid'], brow: [-4, 4], mouth: 'frown' };
FACE.stubborn = { eye: ['lid', 'lid'], brow: [6, -2], mouth: 'dash' };
FACE.strain = { eye: ['squeeze', 'squeeze'], brow: [5, -2], mouth: 'teeth' };
FACE.soft = { eye: ['happy', 'happy'], brow: [-3, 3], mouth: 'smile' };
FACE.squint = { eye: ['slit', 'slit'], brow: [3, -1], mouth: 'dash' };
FACE.mock = { eye: ['happy', 'happy'], brow: [-3, -3], mouth: 'smileWide' };
FACE.worried = { eye: ['small', 'small'], brow: [-4, 3], mouth: 'wave' };
FACE.calm = { eye: ['lid', 'lid'], brow: [-1, 1], mouth: 'smile' };

// Rural Bihar + general historical/story outfits
export const MANJHI_Y: CharacterOutfit = { top: '#e9dfc7', short: true, dhoti: '#f3eee2', pagri: '#c9452f', skin: '#b97d52', beard: '#2b201b', beardSize: 0.8, moustache: '#2b201b', barefoot: true };
export const MANJHI_M: CharacterOutfit = { ...MANJHI_Y, beard: '#8d857c', beardSize: 1.1, moustache: '#8d857c', top: '#e2d6bc' };
export const MANJHI_O: CharacterOutfit = { ...MANJHI_Y, beard: '#f2f0ea', beardSize: 1.5, moustache: '#f2f0ea', hairWhite: '#f2f0ea', skin: '#ab7048', top: '#dccfb4', dhoti: '#ece5d4', pagri: '#b7402e' };
export const FALGUNI: CharacterOutfit = { sari: '#d8572e', border: '#efc13c', top: '#8a3460', skin: '#c3875a', hairCol: '#221816', barefoot: true };
export const VIL_1: CharacterOutfit = { top: '#3f6fb5', kurta: true, dhoti: '#efe8d8', pagri: '#e0b84a', skin: '#c58c5e', moustache: '#2a1f1a', barefoot: true };
export const VIL_2: CharacterOutfit = { sari: '#3f8f5a', border: '#e8608a', top: '#e0b84a', skin: '#b8794c', hairCol: '#1e1614', barefoot: true };
export const VIL_3: CharacterOutfit = { top: '#b5653f', kurta: true, dhoti: '#efe8d8', pagri: '#f0ead9', skin: '#a86d44', moustache: '#ece8df', beard: '#ece8df', beardSize: 0.6, barefoot: true };
export const KID_BIHAR: CharacterOutfit = { build: 'kid', top: '#f08a2c', short: true, shorts: '#3b5b9a', hair: '#1f1715', skin: '#c08454', barefoot: true };
export const VIL_4: CharacterOutfit = { top: '#7b5ac9', kurta: true, dhoti: '#efe8d8', hair: '#231a17', skin: '#b0744a', moustache: '#231a17', barefoot: true };
export const VIL_5: CharacterOutfit = { sari: '#c03a5a', border: '#f1c94a', top: '#3f6fb5', skin: '#c99062', hairCol: '#1e1614', barefoot: true };

export interface PresetCharacterTemplate {
  presetId: string;
  label: string;
  era: string;
  useExtendedBody: boolean;
  outfit: CharacterOutfit;
}

export const CHARACTER_CATALOG: PresetCharacterTemplate[] = [
  { presetId: 'manjhi_y', label: 'Villager Craftsman (Young)', era: 'Rural / Folk', useExtendedBody: true, outfit: MANJHI_Y },
  { presetId: 'manjhi_o', label: 'Elder Craftsman (White Beard)', era: 'Rural / Folk', useExtendedBody: true, outfit: MANJHI_O },
  { presetId: 'falguni', label: 'Woman in Terracotta Sari', era: 'Rural / Folk', useExtendedBody: true, outfit: FALGUNI },
  { presetId: 'vil_1', label: 'Townsman in Kurta & Turban', era: 'Rural / Folk', useExtendedBody: true, outfit: VIL_1 },
  { presetId: 'vil_2', label: 'Woman in Emerald Sari', era: 'Rural / Folk', useExtendedBody: true, outfit: VIL_2 },
  { presetId: 'kid_bihar', label: 'Village Boy', era: 'Rural / Folk', useExtendedBody: true, outfit: KID_BIHAR },
  { presetId: 'modern_man', label: 'Modern Everyday Man', era: 'Modern / Everyday', useExtendedBody: false, outfit: { jacket: '#3d6ea8', pants: '#2d3546', hat: 'hair', hair: '#2f241f', buttons: '#94a3b8' } },
  { presetId: 'modern_woman', label: 'Modern Everyday Woman', era: 'Modern / Everyday', useExtendedBody: false, outfit: { jacket: '#d45b7a', dress: '#4b5c8e', hat: 'long_hair', hair: '#3b241c' } },
  { presetId: 'modern_kid', label: 'Curious Boy (Cap)', era: 'Modern / Everyday', useExtendedBody: false, outfit: KID },
  { presetId: 'kid_girl', label: 'Young Girl (Long Hair)', era: 'Modern / Everyday', useExtendedBody: false, outfit: { build: 'kid', jacket: '#eab308', dress: '#3b82f6', hat: 'long_hair', hair: '#4a2b1c' } },
  { presetId: 'scientist', label: 'Inventor / Lab Coat Scholar', era: 'Science / Lab', useExtendedBody: false, outfit: { ...PARENT, jacket: '#eceff4', pants: '#2f3848', hat: 'hair', hair: '#737985', moustache: '#737985', buttons: '#9ba3af' } },
  { presetId: 'scholar_f', label: 'Female Scientist / Engineer', era: 'Science / Lab', useExtendedBody: false, outfit: { jacket: '#eceff4', pants: '#324156', hat: 'long_hair', hair: '#2c1e1a', buttons: '#94a3b8' } },
  { presetId: 'chef', label: 'Chef / Baker', era: 'Work / Town', useExtendedBody: false, outfit: { jacket: '#f8fafc', pants: '#2d313d', hat: 'chef', buttons: '#475569', belt: '#b45309', moustache: '#4a2e20' } },
  { presetId: 'detective', label: 'Detective / Explorer', era: 'Mystery / Adventure', useExtendedBody: false, outfit: { jacket: '#9e825a', pants: '#453b31', hat: 'cap', cap: '#6e5a44', belt: '#3f3327', buttons: '#5b4b3a' } },
  { presetId: 'king_royal', label: 'King / Ruler (Crown & Beard)', era: 'Royal / Fantasy', useExtendedBody: false, outfit: { build: 'stout', jacket: '#7c2d6e', pants: '#34243e', sash: '#eab308', hat: 'crown', beard: '#e5e0d5', beardSize: 1.2, moustache: '#e5e0d5', buttons: '#fbbf24' } },
  { presetId: 'queen_royal', label: 'Queen / Princess (Crown & Gown)', era: 'Royal / Fantasy', useExtendedBody: false, outfit: { jacket: '#4f46e5', dress: '#7e22ce', hat: 'crown', hair: '#2e1d18' } },
  { presetId: 'knight', label: 'Knight / Guard (Armor & Sword)', era: 'Historical / Fantasy', useExtendedBody: false, outfit: { jacket: '#8b95a5', pants: '#475569', sash: '#b91c1c', belt: '#5c422c', sword: true, hat: 'hair', hair: '#3b2921', buttons: '#cbd5e1' } },
  { presetId: 'pirate', label: 'Pirate / Sailor Captain', era: 'Adventure / Sea', useExtendedBody: false, outfit: { jacket: '#9f2a2a', pants: '#272a36', sash: '#eab308', sword: true, hat: 'hair', hair: '#231b18', beard: '#231b18', beardSize: 0.9, moustache: '#231b18' } },
  { presetId: 'soldier', label: '19th-Century Rifleman', era: 'Historical / Military', useExtendedBody: false, outfit: soldier(0) },
  { presetId: 'officer', label: 'Commanding Officer', era: 'Historical / Military', useExtendedBody: false, outfit: OFFICER },
  { presetId: 'townsfolk_m', label: '1800s Top-Hat Gentleman', era: '1800s / Urban', useExtendedBody: false, outfit: townsfolk(0) },
  { presetId: 'townsfolk_f', label: '1800s Bonnet Lady', era: '1800s / Urban', useExtendedBody: false, outfit: townsfolk(1) },
  { presetId: 'pig', label: 'Cartoon Pig', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'pig', skin: '#f7b0be', jacket: '#f7b0be', pants: '#f7b0be', boots: '#d66f85', belly: '#fad4dc', muzzle: '#f28ca2', ear: '#f28ca2', hat: 'none' } },
  { presetId: 'rabbit', label: 'Cartoon Rabbit', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'rabbit', skin: '#f4ede6', jacket: '#f4ede6', pants: '#ded2c6', boots: '#ded2c6', belly: '#ffffff', muzzle: '#fce7eb', ear: '#f4ede6', hat: 'none' } },
  { presetId: 'monkey', label: 'Cartoon Monkey', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'monkey', skin: '#8d5b34', jacket: '#8d5b34', pants: '#734825', boots: '#573315', belly: '#f0d8be', muzzle: '#f0d8be', ear: '#8d5b34', hat: 'none' } },
  { presetId: 'cat', label: 'Cartoon Cat', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'cat', skin: '#f59e0b', jacket: '#f59e0b', pants: '#d97706', boots: '#b45309', belly: '#fef3c7', muzzle: '#fde68a', ear: '#f59e0b', hat: 'none' } },
  { presetId: 'dog', label: 'Cartoon Dog', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'dog', skin: '#c29263', jacket: '#c29263', pants: '#9e6d42', boots: '#784e27', belly: '#fbeedb', muzzle: '#f5dfc6', ear: '#8c5930', hat: 'none' } },
  { presetId: 'bear', label: 'Cartoon Bear', era: 'Animal / Creature', useExtendedBody: false, outfit: { build: 'stout', species: 'bear', skin: '#63422b', jacket: '#63422b', pants: '#4a301e', boots: '#362112', belly: '#b8906f', muzzle: '#b8906f', ear: '#63422b', hat: 'none' } },
  { presetId: 'fox', label: 'Cartoon Fox', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'fox', skin: '#ea580c', jacket: '#ea580c', pants: '#c2410c', boots: '#7c2d12', belly: '#fff7ed', muzzle: '#fff7ed', ear: '#ea580c', hat: 'none' } },
  { presetId: 'frog', label: 'Cartoon Frog', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'frog', skin: '#4d9338', jacket: '#4d9338', pants: '#3d782c', boots: '#2b581e', belly: '#c5e89b', muzzle: '#c5e89b', ear: '#4d9338', hat: 'none' } },
  { presetId: 'duck', label: 'Cartoon Duck', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'duck', skin: '#fbbf24', jacket: '#fbbf24', pants: '#f59e0b', boots: '#f97316', belly: '#fffbeb', muzzle: '#f97316', ear: '#fbbf24', hat: 'none' } },
  { presetId: 'lion', label: 'Cartoon Lion', era: 'Animal / Creature', useExtendedBody: false, outfit: { species: 'lion', skin: '#d97706', jacket: '#d97706', pants: '#b45309', boots: '#92400e', belly: '#fef3c7', muzzle: '#fef3c7', ear: '#b45309', hat: 'none' } },
  { presetId: 'robot', label: 'Cartoon Robot', era: 'Sci-Fi / Mechanical', useExtendedBody: false, outfit: { species: 'robot', skin: '#94a3b8', jacket: '#94a3b8', pants: '#64748b', boots: '#334155', belly: '#0ea5e9', muzzle: '#cbd5e1', ear: '#94a3b8', hat: 'none' } },
  { presetId: 'historical_commander', label: 'Historical Military Commander', era: 'Historical / Military', useExtendedBody: false, outfit: { jacket: '#1e293b', pants: '#f8fafc', sash: '#dc2626', hat: 'shako_tall', hair: '#1e1b18', buttons: '#eab308' } },
  { presetId: 'modern_tech_executive', label: 'Modern Technology Executive', era: 'Modern / Tech', useExtendedBody: false, outfit: { jacket: '#111827', pants: '#1f2937', hat: 'hair', hair: '#111827', buttons: '#374151' } },
  { presetId: 'historical_statesman', label: '20th-Century Political Statesman', era: '20th Century', useExtendedBody: false, outfit: { jacket: '#334155', pants: '#1e293b', hat: 'cap', cap: '#334155', moustache: '#111827', buttons: '#cbd5e1' } },
  { presetId: 'elder_statesman', label: 'Elder Statesman in Formal Suit', era: '20th Century', useExtendedBody: false, outfit: { build: 'stout', jacket: '#27272a', pants: '#18181b', hat: 'tophat', hair: '#d4d4d8', buttons: '#a1a1a1' } },
  { presetId: 'sheriff_1994', label: '1994 Small-Town Sheriff (Stetson & Star Badge)', era: '1990s Americana', useExtendedBody: false, outfit: { jacket: '#b89f6e', pants: '#3f382e', hat: 'stetson', cap: '#785f42', belt: '#2c221b', badge: '#eab308', buttons: '#c29b38', moustache: '#4a3525' } },
  { presetId: 'mysterious_stranger', label: 'Mysterious Stranger (Trenchcoat & Fedora)', era: 'Mystery / Noir', useExtendedBody: false, outfit: { jacket: '#252936', pants: '#171923', hat: 'fedora', cap: '#1e212d', coat: true, collarUp: true, buttons: '#334155' } },
  { presetId: 'historic_civilian_m', label: 'Historic Civilian Townsman (Flat Cap)', era: 'Historic Urban', useExtendedBody: false, outfit: { jacket: '#6b4f3a', pants: '#2f2b28', hat: 'flat_cap', cap: '#4b382a', belt: '#2a221c', buttons: '#9c7c54' } },
  { presetId: 'historic_civilian_f', label: 'Historic Civilian Woman (Straw Hat / Skirt)', era: 'Historic Urban', useExtendedBody: false, outfit: { jacket: '#7c4e5b', dress: '#4b3f57', hat: 'straw_hat', cap: '#e6cb7a' } },
  { presetId: 'soldier_march', label: 'Marching Infantry Soldier (Kepi & Rifle)', era: 'Historic Military', useExtendedBody: false, outfit: { jacket: '#1e3a5f', pants: '#3b4a64', hat: 'kepi', cap: '#1c2f4d', belt: '#e2d7be', rifle: true, buttons: '#d4af37' } },
];

export interface AiCharacterAppearance {
  species?: CharacterSpecies;
  furColor?: string;
  topColor?: string;
  pantsColor?: string;
  dressColor?: string;
  skinColor?: string;
  hairColor?: string;
  beardColor?: string;
  hat?: CharacterOutfit['hat'];
  build?: CharacterOutfit['build'];
  glasses?: CharacterOutfit['glasses'];
  ageRange?: 'child' | 'teen' | 'adult' | 'middle_aged' | 'elderly' | string;
  hasMoustache?: boolean;
}

const isHexColor = (v?: string): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());

const SPECIES_PATTERNS: [CharacterSpecies, RegExp][] = [
  ['pig', /\b(pig|piglet|swine|boar|hog|piggy|porky)\b/i],
  ['rabbit', /\b(rabbit|bunny|hare|cottontail)\b/i],
  ['monkey', /\b(monkey|chimp|ape|baboon|macaque|chimpanzee|gorilla|primate)\b/i],
  ['cat', /\b(cat|kitten|kitty|feline|tabby|tomcat)\b/i],
  ['dog', /\b(dog|puppy|pup|hound|wolf|canine|pooch|mutt)\b/i],
  ['bear', /\b(bear|cub|grizzly|panda|polar\s*bear)\b/i],
  ['fox', /\b(fox|vixen|foxes)\b/i],
  ['frog', /\b(frog|toad|tadpole|amphibian)\b/i],
  ['duck', /\b(duck|duckling|goose|gosling|drake)\b/i],
  ['lion', /\b(lion|lioness|cub|simba)\b/i],
  ['robot', /\b(robot|bot|android|mech|cyborg|automaton|droid)\b/i],
];

export function inferSpeciesFromText(...texts: (string | undefined)[]): CharacterSpecies | undefined {
  const combined = texts.filter(Boolean).join(' ');
  for (const [species, pattern] of SPECIES_PATTERNS) {
    if (pattern.test(combined)) return species;
  }
  return undefined;
}

export function hydrateCharacterFromAi(
  rc: {
    id?: string;
    name?: string;
    role?: string;
    presetId?: string;
    appearance?: AiCharacterAppearance;
    visualDescription?: string;
    aliases?: string[];
    identityType?: 'named' | 'unnamed';
    characterRenderMode?: CharacterRenderMode;
  },
  idx: number
): CharacterDef {
  const safeName = String(rc?.name || rc?.role || `Character ${idx + 1}`).trim();
  const safeId = String(rc?.id || safeName).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || `char_${idx}`;
  const safePreset = String(rc?.presetId || '').trim();
  const safeRole = String(rc?.role || 'Supporting Character').trim();
  const detectedSpecies = rc?.appearance?.species || inferSpeciesFromText(safeName, safeRole, safePreset, safeId);
  let tpl: PresetCharacterTemplate;
  if (detectedSpecies && detectedSpecies !== 'human') {
    tpl =
      CHARACTER_CATALOG.find((t) => t.presetId === detectedSpecies) ||
      CHARACTER_CATALOG.find((t) => t.presetId === safePreset && t.outfit.species === detectedSpecies) ||
      {
        presetId: detectedSpecies,
        label: `Cartoon ${detectedSpecies}`,
        era: 'Animal / Creature',
        useExtendedBody: false,
        outfit: { species: detectedSpecies, skin: '#c29263', jacket: '#c29263', pants: '#9e6d42', hat: 'none' },
      };
  } else {
    tpl = (safePreset ? CHARACTER_CATALOG.find((t) => t.presetId === safePreset) : null) || CHARACTER_CATALOG[idx % CHARACTER_CATALOG.length];
  }

  const outfit: CharacterOutfit = { ...tpl.outfit, presetId: tpl.presetId };
  if (detectedSpecies) outfit.species = detectedSpecies;
  const isAnimalOrRobot = outfit.species && outfit.species !== 'human';
  let useExtendedBody = isAnimalOrRobot ? false : tpl.useExtendedBody;
  const app = rc.appearance;

  // First extract outfit colors, hat, hair, skin tone, glasses, and age/build from cast text
  // so characters generated without complete structured appearance fields stay recognizable.
  const extracted = extractAppearanceFromText({
    name: safeName,
    role: safeRole,
    visualDescription: rc?.visualDescription,
    presetId: tpl.presetId,
  });

  if (extracted.furColor && isAnimalOrRobot) {
    outfit.skin = extracted.furColor;
    outfit.jacket = extracted.furColor;
    outfit.pants = extracted.furColor;
    outfit.ear = extracted.furColor;
  }
  if (extracted.topColor) {
    if (useExtendedBody) outfit.top = extracted.topColor;
    else outfit.jacket = extracted.topColor;
  }
  if (extracted.pantsColor) {
    if (outfit.dhoti) outfit.dhoti = extracted.pantsColor;
    else if (outfit.shorts) outfit.shorts = extracted.pantsColor;
    else outfit.pants = extracted.pantsColor;
  }
  if (extracted.dressColor) {
    if (outfit.sari) outfit.sari = extracted.dressColor;
    else outfit.dress = extracted.dressColor;
  }
  if (extracted.bootsColor) {
    outfit.boots = extracted.bootsColor;
  }
  if (extracted.skinColor && !isAnimalOrRobot) {
    outfit.skin = extracted.skinColor;
  }
  if (extracted.hairWhite && !isAnimalOrRobot) {
    outfit.hairWhite = extracted.hairWhite;
  }
  if (extracted.hairColor && !isAnimalOrRobot) {
    outfit.hair = extracted.hairColor;
    if (outfit.hairCol) outfit.hairCol = extracted.hairColor;
  }
  if (extracted.cleanShaven && !isAnimalOrRobot) {
    delete outfit.beard;
    delete outfit.moustache;
  } else if (!isAnimalOrRobot) {
    if (extracted.beardColor) {
      outfit.beard = extracted.beardColor;
      outfit.beardSize = outfit.beardSize ?? extracted.beardSize ?? 1.0;
      outfit.moustache = outfit.moustache || extracted.beardColor;
    }
    if (extracted.hasMoustache) {
      outfit.moustache = outfit.moustache || extracted.beardColor || outfit.hair || '#2b201b';
    }
  }
  if (extracted.hat && !useExtendedBody && !isAnimalOrRobot) {
    outfit.hat = extracted.hat;
  }
  if (extracted.capColor && !isAnimalOrRobot) {
    outfit.cap = extracted.capColor;
  }
  if (extracted.glasses && !isAnimalOrRobot) {
    outfit.glasses = extracted.glasses;
  }
  if (extracted.coat && !isAnimalOrRobot) {
    outfit.coat = true;
  }
  if (extracted.build) {
    outfit.build = extracted.build;
  }

  if (app) {
    // If furColor is provided for an animal/robot, tint its body base
    if (isAnimalOrRobot && isHexColor(app.furColor)) {
      outfit.skin = app.furColor;
      outfit.jacket = app.furColor;
      outfit.pants = app.furColor;
      outfit.ear = app.furColor;
    }

    if (isHexColor(app.topColor)) {
      if (useExtendedBody) outfit.top = app.topColor;
      else outfit.jacket = app.topColor;
    }
    if (isHexColor(app.pantsColor)) {
      if (outfit.dhoti) outfit.dhoti = app.pantsColor;
      else if (outfit.shorts) outfit.shorts = app.pantsColor;
      else outfit.pants = app.pantsColor;
    }
    if (isHexColor(app.dressColor)) {
      if (outfit.sari) outfit.sari = app.dressColor;
      else outfit.dress = app.dressColor;
    }
    if (isHexColor(app.skinColor)) {
      outfit.skin = app.skinColor;
      if (isAnimalOrRobot && !isHexColor(app.furColor) && !isHexColor(app.topColor)) {
        outfit.jacket = app.skinColor;
        outfit.pants = app.skinColor;
      }
    }
    if (isHexColor(app.hairColor)) {
      outfit.hair = app.hairColor;
      outfit.hairCol = app.hairColor;
      if (outfit.cap && !extracted.capColor) outfit.cap = app.hairColor;
    }
    if (isHexColor(app.beardColor)) {
      outfit.beard = app.beardColor;
      outfit.beardSize = outfit.beardSize ?? 1.0;
      outfit.moustache = app.beardColor;
    } else if (app.hasMoustache) {
      outfit.moustache = outfit.moustache || outfit.hair || '#2b201b';
    }
    if (app.hat && !useExtendedBody) {
      outfit.hat = app.hat;
    } else if (isAnimalOrRobot && !app.hat) {
      outfit.hat = 'none';
    }
    if (app.glasses && !isAnimalOrRobot) {
      outfit.glasses = app.glasses;
    }
    if (app.build === 'kid' || app.build === 'stout' || app.build === 'adult') {
      outfit.build = app.build;
    } else if (!outfit.build && typeof app.ageRange === 'string') {
      const ageLow = app.ageRange.toLowerCase();
      if (ageLow === 'child' || ageLow === 'kid') outfit.build = 'kid';
      else if (ageLow === 'elderly' || ageLow === 'senior') {
        outfit.hairWhite = outfit.hairWhite || '#e6e8ec';
      }
    }
    if (typeof app.ageRange === 'string' && /^(elderly|senior)$/i.test(app.ageRange.trim())) {
      outfit.hairWhite = outfit.hairWhite || '#e6e8ec';
      if (!isHexColor(app.hairColor) && !extracted.hairColor) {
        outfit.hair = outfit.hair || '#dce0e6';
      }
    }
    // If non-extended outfit picked and extended flags weren't active, keep extended disabled
    if (!outfit.dhoti && !outfit.sari && !outfit.pagri && !outfit.kurta && !outfit.shorts && !outfit.barefoot) {
      useExtendedBody = false;
    }
  }

  if (isAnimalOrRobot) {
    useExtendedBody = false;
    if (!outfit.hat) outfit.hat = 'none';
  }

  return {
    id: safeId,
    name: safeName,
    role: safeRole,
    seed: idx * 7 + 3,
    outfitKey: tpl.presetId,
    useExtendedBody,
    outfit,
    ...(rc.characterRenderMode ? { characterRenderMode: rc.characterRenderMode } : {}),
    visualDescription: rc?.visualDescription?.trim() || undefined,
    aliases: Array.isArray(rc?.aliases) ? rc.aliases.map((alias) => String(alias || '').trim()).filter(Boolean) : undefined,
    identityType: rc?.identityType === 'unnamed' ? 'unnamed' : 'named',
  };
}

const GAM_W = '#f4ead8';
const checkBand = (p: Pen, a: Pt, b: Pt, w: number, col: string) => {
  p.band([a, b], col, w, (0.9 * w) / 7);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l;
  const ny = dx / l;
  for (const s of [-0.22, 0.22]) {
    p.stroke([[a[0] + nx * w * s, a[1] + ny * w * s], [b[0] + nx * w * s, b[1] + ny * w * s]], w * 0.09, GAM_W);
  }
};

const pagriOn = (p: Pen, o: CharacterOutfit, hp: Pt[], H: ReturnType<typeof headBlob>, cx: number, hc: number, light: number, side: boolean, facing: number) => {
  if (!o.pagri) return;
  const HH = 2 * H.b;
  const u = (2 * H.a) / 100;
  const crown = hc - H.b;
  const cut = crown + 0.36 * HH;
  const ow = 0.85 * 5 * u;
  const keep = (_x: number, y: number) => y < cut;
  const n = hp.length;
  const startIdx = Math.max(0, hp.findIndex(([x, y], i) => keep(x, y) && !keep(hp[(i + n - 1) % n][0], hp[(i + n - 1) % n][1])));
  const arc = [...hp.slice(startIdx), ...hp.slice(0, startIdx)]
    .filter(([x, y]) => keep(x, y))
    .map(([x, y]): Pt => [cx + (x - cx) * 1.1, hc + (y - hc) * 1.1 - 6 * u]);
  if (arc.length < 3) return;
  const [x0, y0] = arc[arc.length - 1];
  const [x1, y1] = arc[0];
  for (let i = 1; i < 8; i++) arc.push([x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8 + 3 * u * Math.sin((i / 8) * Math.PI)]);
  const col = o.pagri;
  p.shadedFill(arc, col, mul(col, SH_FELT), light, H.a, 0.35);
  for (const k of [0.32, 0.62]) {
    const y = crown + k * 0.36 * HH * 1.05 - 6 * u;
    const w = H.a * (0.8 + 0.25 * k);
    p.arc(cx + (side ? 4 * u : 0), y + 10 * u, w, 12 * u, 195, 345, 2.4 * u, shade(col, 0.62));
    p.arc(cx + (side ? 4 * u : 0), y + 7 * u, w * 0.95, 11 * u, 200, 340, 1.4 * u, GAM_W);
  }
  p.poly(arc, null, ow);
  const s = side ? -1 : (facing || 1) * -1;
  const kx = cx + s * H.a * 0.98;
  const ky = cut - 14 * u;
  p.ell(kx, ky, 10 * u, 8 * u, shade(col, 0.9), ow * 0.8);
  p.poly([[kx + s * 4 * u, ky + 4 * u], [kx + s * 22 * u, ky + 30 * u], [kx + s * 8 * u, ky + 34 * u]], shade(col, 0.85), ow * 0.7);
};

const palluBehind = (p: Pen, o: CharacterOutfit, H: ReturnType<typeof headBlob>, cx: number, hc: number, light: number, thick: number, ow: number, side: boolean) => {
  if (!o.sari) return;
  const bb = side
    ? blobPts(cx - 14 * (H.a / 50), hc + 0.06 * 2 * H.b, { ...H, a: H.a * 1.1, b: H.b * 1.16, asym: 0, egg: 0.2, seed: H.seed + 3 })
    : blobPts(cx, hc + 0.1 * 2 * H.b, { ...H, a: H.a * 1.18, b: H.b * 1.26, asym: 0, egg: 0.25, seed: H.seed + 3 });
  p.shadedFill(bb, o.sari, mul(o.sari, SH_CLOTH), light, H.a * 1.2);
  p.inkRing(bb, ow * 0.85, thick);
};

const palluFront = (p: Pen, o: CharacterOutfit, hp: Pt[], H: ReturnType<typeof headBlob>, cx: number, hc: number, light: number, side: boolean) => {
  if (!o.sari) return;
  const HH = 2 * H.b;
  const u = (2 * H.a) / 100;
  const crown = hc - H.b;
  const ow = 0.85 * 5 * u;
  p.clip(hp, () => {
    p.ell(cx + (side ? 8 * u : 0), crown + 0.1 * HH, H.a * 0.9, 0.2 * HH, o.hairCol || '#241a18', 0);
    if (!side) p.stroke([[cx, crown + 0.04 * HH], [cx, crown + 0.2 * HH]], 3.2 * u, '#d0302c');
  });
  const cut = crown + 0.14 * HH;
  const keep = (_x: number, y: number) => y < cut;
  const n = hp.length;
  const startIdx = Math.max(0, hp.findIndex(([x, y], i) => keep(x, y) && !keep(hp[(i + n - 1) % n][0], hp[(i + n - 1) % n][1])));
  const arc = [...hp.slice(startIdx), ...hp.slice(0, startIdx)]
    .filter(([x, y]) => keep(x, y))
    .map(([x, y]): Pt => [cx + (x - cx) * 1.12, hc + (y - hc) * 1.12]);
  if (arc.length > 2) {
    p.shadedFill(arc, o.sari, mul(o.sari, SH_CLOTH), light, H.a);
    p.poly(arc, null, ow);
    p.arc(cx + (side ? 6 * u : 0), cut + 2 * u, H.a * 1.0, 9 * u, 190, 350, 5 * u, o.border || '#efc13c');
  }
  if (!side) p.dot(cx, hc - 0.36 * H.b, 3.2 * u, '#d0302c');
};

const beardOn = (p: Pen, o: CharacterOutfit, hp: Pt[], H: ReturnType<typeof headBlob>, cx: number, hc: number, side: boolean, facing: number) => {
  if (!o.beard) return;
  const u = (2 * H.a) / 100;
  const k = o.beardSize ?? 1;
  p.clip(hp, () => {
    if (side) {
      p.ell(cx + 0.18 * H.a, hc + (0.92 - 0.06 * k) * H.b, 0.86 * H.a, (0.38 + 0.08 * k) * H.b, o.beard!, 0);
      p.ell(cx - 0.42 * H.a, hc + 0.3 * H.b, 0.16 * H.a, 0.34 * H.b, o.beard!, 0);
    } else {
      p.ell(cx + 5 * u * facing, hc + (0.95 - 0.05 * k) * H.b, 0.9 * H.a, (0.4 + 0.1 * k) * H.b, o.beard!, 0);
      for (const s of [-1, 1]) p.ell(cx + s * 0.86 * H.a, hc + 0.3 * H.b, 0.16 * H.a, 0.4 * H.b, o.beard!, 0);
    }
  });
  if (k > 1.2) {
    const by = hc + H.b * 0.88;
    const bx = cx + (side ? 0.3 * H.a : 5 * u * facing);
    const w = side ? 0.5 * H.a : 0.62 * H.a;
    p.ell(bx, by + 4 * u, w * 0.8, 30 * u * (k - 1) + 10 * u, o.beard, 2.6 * u, 0, 180);
  }
};

const potDraw = (p: Pen, x: number, y: number, r: number, col = '#b4532f') => {
  p.ell(x, y - r, r, r * 0.92, col, 0.13 * r);
  p.ell(x, y - r * 1.92, r * 0.42, r * 0.16, shade(col, 0.8), 0.1 * r);
  p.arc(x, y - r * 0.95, r * 0.9, r * 0.35, 20, 160, 0.08 * r, shade(col, 0.7));
};

const hammerDraw = (p: Pen, g: Pt, ang: number, L: number, u: number): Pt => {
  const a = rad(ang);
  const e: Pt = [g[0] + Math.cos(a) * L, g[1] + Math.sin(a) * L];
  const b: Pt = [g[0] - Math.cos(a) * 14 * u, g[1] - Math.sin(a) * 14 * u];
  p.band([b, e], '#8a5a34', 6 * u, 1.6 * u, 'round');
  const hw = 26 * u;
  const hh = 15 * u;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const R = (dx: number, dy: number): Pt => [e[0] + dx * c - dy * s, e[1] + dx * s + dy * c];
  p.poly([R(-hh, -hw), R(hh, -hw), R(hh * 0.85, hw), R(-hh * 0.85, hw)], '#6f767e', 2.6 * u);
  p.stroke([R(-hh * 0.6, -hw * 0.7), R(-hh * 0.6, hw * 0.6)], 2.2 * u, '#9aa2aa');
  return e;
};

export interface BodyFrontXOpts {
  phase?: number;
  lift?: number;
  stride?: number;
  wave?: number;
  expr?: string;
  look?: number;
  blink?: boolean | number;
  light?: number;
  facing?: number;
  seed?: number;
  mode?: string;
  tilt?: number;
  headTilt?: number;
  armL?: string;
  armR?: string;
  hammer?: string | null;
  swirl?: number;
  bob?: number;
  pot?: boolean;
  prop?: string | [string, number] | null;
  flash?: boolean;
  action?: string;
  aimSlope?: number;
  talkMouth?: string;
  faceTint?: string;
  faceBrightness?: number;
}

export const bodyFrontX = (p: Pen, o: CharacterOutfit, opts: BodyFrontXOpts = {}) => {
  const hasWeaponOrDoc =
    opts.prop === 'rifle' ||
    opts.prop === 'musket' ||
    opts.prop === 'shotgun' ||
    opts.prop === 'pistol' ||
    opts.prop === 'document' ||
    opts.prop === 'quill' ||
    opts.action === 'shoot' ||
    opts.action === 'aim' ||
    opts.action === 'sign' ||
    opts.flash;
  if (
    hasWeaponOrDoc ||
    (o.species && o.species !== 'human') ||
    (!o.dhoti && !o.sari && !o.pagri && !o.kurta && !o.shorts && !o.barefoot)
  ) {
    bodyFront(p, o, opts);
    return;
  }
  const {
    phase = 0,
    lift = 60,
    wave,
    expr = 'neutral',
    look = 0,
    blink = false,
    light = DEF_LIGHT,
    facing = 0,
    seed = 1,
    mode = 'stand',
    tilt = 0,
    headTilt = 0,
    armL = 'hang',
    armR = 'hang',
    hammer = null,
    swirl = -1,
    bob: extraBob = 0,
    pot = false,
    talkMouth,
    faceTint,
    faceBrightness = TOON_SHORT_SPEC.faceBrightness,
  } = opts;
  const Bd = BUILD[o.build ?? 'adult'];
  const skin = o.skin ?? SKIN;
  const headSkin = resolveFaceSkin(skin, faceTint, faceBrightness);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H = headBlob(seed, Bd.a, facing);
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const tall = (1 + Bd.torso + Bd.legs) * HH;
  const sole = 975;
  const isRun = mode === 'run';
  const isWalky = mode === 'walk' || mode === 'march' || mode === 'stroll' || isRun;
  const walkBob =
    (isRun
      ? -0.028 * tall * Math.abs(Math.sin(two * phase))
      : mode === 'march'
      ? 0.025 * tall * Math.cos(2 * two * phase)
      : isWalky
      ? 0.015 * tall * Math.cos(2 * two * phase)
      : 0) + extraBob;
  const torsoBot = mode === 'sit' ? sole - 0.22 * HH + extraBob * 0.4 : sole - Bd.legs * HH + walkBob;
  const chin = torsoBot - Bd.torso * HH;
  const hc = chin - H.b;
  const crown = hc - H.b;
  const hipY = torsoBot - 0.12 * HH;
  const thick = thickAngle(light);
  const ow = 5 * u;
  const skinLeg = mix(skin, INK, 0.1);
  const top = o.top || o.jacket || '#e9dfc7';
  const cloth = o.dhoti || o.pants || o.sari || '#f3eee2';
  const foot = (x: number, y: number, side: number) => {
    p.ell(x + side * 5 * u, y - 3 * u, 11 * u, 5 * u, o.barefoot ? skin : o.boots || INK, 2.4 * u);
  };

  p.rot = null;
  if (mode === 'sit') {
    for (const side of [-1, 1]) {
      const h: Pt = [300 + side * 15 * u, hipY];
      const k: Pt = [300 + side * 46 * u, hipY + 0.12 * HH];
      const f: Pt = [300 + side * 20 * u, sole - 8 * u];
      p.line([h, k], cloth, 13 * u);
      p.stroke([k, f], 5.5 * u, skinLeg);
      foot(f[0], f[1] + 4 * u, -side);
    }
    if (o.dhoti) p.ell(300, hipY + 0.03 * HH, 40 * u, 16 * u, o.dhoti, ow * 0.8);
  } else if (o.sari && !o.dhoti) {
    for (const side of [-1, 1]) foot(300 + side * 14 * u, sole - 2 * u, side);
    const D = { a: 0.5 * W * 0.92, b: 0.5 * (sole - 0.06 * HH - (chin + 0.2 * HH)), nTop: 2.0, nBot: 3.2, egg: 0.32, asym: 0.02 * facing, rot: 0, noise: 0.006, seed: seed + 9 };
    const dp = blobPts(300, sole - 0.06 * HH - D.b, D);
    p.gradFill(dp, o.sari, mul(o.sari, SH_CLOTH), light);
    p.clip(dp, () => p.band([[150, sole - 0.12 * HH], [450, sole - 0.12 * HH]], o.border || '#efc13c', 0.07 * HH, 1.2 * u));
    p.inkRing(dp, ow, thick);
    for (const dx of [-6, 0, 6]) p.stroke([[300 + dx * u, hipY + 0.2 * HH], [300 + dx * 1.6 * u, sole - 0.12 * HH]], 1.6 * u, mul(o.sari, [0.7, 0.7, 0.75]));
  } else {
    const hem = hipY + (o.shorts ? 0.3 : 0.7) * (sole - hipY);
    const L = isRun ? lift * 1.48 : mode === 'march' ? lift * 1.25 : isWalky ? lift * 0.65 : 0;
    for (const [side, ph] of [
      [-1, 0],
      [1, 0.5],
    ]) {
      const up = isWalky ? Math.max(0, Math.sin(two * (phase + ph))) * L : 0;
      const fx = 300 + side * (isRun ? 23 : 20) * u;
      const fy = sole - 4 * u - up;
      p.stroke([[300 + side * 15 * u, hem - 10 * u], [fx, fy]], 5.5 * u, skinLeg);
      foot(fx, fy + 3 * u, side);
    }
    const lowCol = o.dhoti || o.shorts;
    if (lowCol) {
      const pts: Pt[] = [
        [300 - 34 * u, hipY - 0.05 * HH],
        [300 + 34 * u, hipY - 0.05 * HH],
        [300 + 44 * u, hem],
        [300 + 10 * u, hem + 6 * u],
        [300, hem - 14 * u],
        [300 - 10 * u, hem + 6 * u],
        [300 - 44 * u, hem],
      ];
      p.gradFill(pts, lowCol, mul(lowCol, SH_CLOTH), light);
      p.poly(pts, null, ow * 0.85);
      p.stroke([[300 + 4 * u, hipY + 0.05 * HH], [300 + 2 * u, hem - 16 * u]], 1.8 * u, mul(lowCol, [0.7, 0.7, 0.75]));
      if (o.dhoti) p.stroke([[300 - 22 * u, hipY + 0.2 * HH], [300 - 28 * u, hem - 4 * u]], 1.4 * u, mul(lowCol, [0.75, 0.75, 0.8]));
    }
  }

  const walkSway = isRun ? 2.8 * Math.sin(two * phase) : mode === 'march' ? 1.6 * Math.sin(two * phase) : isWalky ? 1.0 * Math.sin(two * phase) : 0;
  const A = tilt + walkSway;
  p.rot = A ? [rad(A), 300, hipY] : null;
  const long = o.kurta ? 0.22 * HH : 0;
  const T = { a: ((Bd.tw / 2) * W) / 1.06, b: 0.5 * (torsoBot + long - (chin - 0.25 * HH)), nTop: 2.2, nBot: 2.6, egg: 0.12, asym: 0.04 * facing, rot: 0, noise: 0.006, seed: seed + 7 };
  const tcx = 300 + 3 * u * facing;
  const tcy = torsoBot + long - T.b;
  const tp = blobPts(tcx, tcy, T);
  const sh = (side: number): Pt => [tcx + side * 0.85 * T.a, chin + 0.12 * HH];
  const sw = isRun ? Math.sin(two * phase) * 1.45 : isWalky ? Math.sin(two * phase) : 0;
  const pose = (name: string, side: number): { pts: [Pt, Pt, Pt]; front: boolean; finger?: boolean; late?: boolean } => {
    const S = sh(side);
    const X = (k: number) => tcx + side * k;
    if (side === 1 && name === 'hang' && wave !== undefined) {
      return {
        pts: [S, [tcx + 1.1 * T.a + 10 * u + 3 * u * wave, S[1] - 0.22 * HH], [tcx + 1.18 * T.a + 16 * u + 12 * u * wave, S[1] - 0.6 * HH]],
        front: false,
      };
    }
    switch (name) {
      case 'hip': return { pts: [S, [X(1.25 * T.a + 12 * u), S[1] + 0.34 * HH], [X(0.92 * T.a), torsoBot - 0.28 * HH]], front: true };
      case 'belly': return { pts: [S, [X(1.12 * T.a + 6 * u), S[1] + 0.42 * HH], [X(0.22 * T.a), torsoBot - 0.36 * HH]], front: true };
      case 'point': return { pts: [S, [X(1.15 * T.a + 24 * u), S[1] - 0.04 * HH], [X(1.15 * T.a + 56 * u), S[1] - 0.16 * HH]], front: false, finger: true };
      case 'temple': return { pts: [S, [X(1.3 * T.a + 16 * u), S[1] + 0.02 * HH], [300 + side * (H.a + 2 * u), hc - 0.08 * HH]], front: true, finger: true };
      case 'up': return { pts: [S, [X(1.1 * T.a + 12 * u), S[1] - 0.3 * HH], [X(1.02 * T.a + 18 * u), S[1] - 0.76 * HH]], front: false };
      case 'pot': return { pts: [S, [X(1.3 * T.a + 18 * u), S[1] - 0.3 * HH], [300 + side * 0.34 * HH, crown - 0.3 * HH]], front: false, late: true };
      case 'shoulder': return { pts: [S, [X(1.22 * T.a + 12 * u), S[1] + 0.34 * HH], [X(0.8 * T.a), S[1] + 0.02 * HH]], front: true };
      case 'chin': return { pts: [S, [X(1.15 * T.a + 6 * u), S[1] + 0.36 * HH], [300 + side * 0.35 * H.a, chin + 0.02 * HH]], front: true };
      case 'knee': return { pts: [S, [X(1.1 * T.a + 8 * u), S[1] + 0.34 * HH], [X(1.3 * T.a + 10 * u), torsoBot + 0.02 * HH]], front: false };
      default: {
        const fwd = side < 0 ? -sw : sw;
        const ex = tcx + side * (1.12 * T.a + (isRun ? 8 : 4) * u);
        const hx = ex + side * 3 * u - side * 6 * u * Math.max(0, fwd) + side * 4 * u * Math.max(0, -fwd);
        return { pts: [S, [ex, S[1] + (isRun ? 0.36 : 0.48) * HH], [hx, chin + (isRun ? 0.78 : 1.04) * HH - Math.abs(fwd) * (isRun ? 14 : 9) * u]], front: false };
      }
    }
  };
  const arms = [pose(armL, -1), pose(armR, 1)];
  const armCol = o.sleeve === false ? skin : mix(top, INK, 0.38);
  const drawArm = (a: { pts: [Pt, Pt, Pt]; finger?: boolean }) => {
    p.stroke(curve(a.pts[0], a.pts[1], a.pts[2]), 5.5 * u, armCol);
    if (o.sleeve === false || o.short) p.stroke(curve(a.pts[0], a.pts[1], a.pts[2]).slice(4), 5.5 * u, skin);
    p.dot(a.pts[2][0], a.pts[2][1], 5.5 * u, INK);
    p.dot(a.pts[2][0], a.pts[2][1], 3.6 * u, skin);
    if (a.finger) {
      const [hx, hy] = a.pts[2];
      const [ex, ey] = a.pts[1];
      const d = Math.hypot(hx - ex, hy - ey) || 1;
      p.stroke([[hx, hy], [hx + ((hx - ex) / d) * 13 * u, hy + ((hy - ey) / d) * 13 * u]], 3 * u, INK);
    }
  };
  for (const a of arms) if (!a.front && !a.late) drawArm(a);
  p.gradFill(tp, top, mul(top, SH_CLOTH), light);
  p.clip(tp, () => {
    if (o.kurta) {
      p.stroke([[tcx + 2 * u * facing, chin + 0.04 * HH], [tcx + 2 * u * facing, chin + 0.38 * HH]], 1.8 * u, mul(top, [0.7, 0.7, 0.75]));
      for (let i = 0; i < 3; i++) p.dot(tcx + 2 * u * facing, chin + 0.12 * HH + i * 0.09 * HH, 1.8 * u, shade(top, 0.6));
    }
    if (o.sari) {
      p.band([[tcx + 1.1 * T.a, torsoBot - 0.1 * HH], [tcx - 0.9 * T.a, chin - 0.02 * HH]], o.sari, 0.42 * HH, 1.6 * u);
      p.band([[tcx + 1.1 * T.a + 0.21 * HH * 0.6, torsoBot - 0.1 * HH + 0.21 * HH * 0.8], [tcx - 0.9 * T.a + 0.21 * HH * 0.6, chin - 0.02 * HH + 0.21 * HH * 0.8]], o.border || '#efc13c', 0.05 * HH, 1 * u);
    }
    if (o.gamchha) checkBand(p, [tcx - 0.62 * T.a, chin - 0.04 * HH], [tcx - 0.42 * T.a, torsoBot + long - 0.04 * HH], 0.17 * HH, o.gamchha);
  });
  p.inkRing(tp, ow, thick);
  if (o.gamchha) p.poly([[tcx - 0.62 * T.a - 0.09 * HH, chin - 0.06 * HH], [tcx - 0.62 * T.a + 0.09 * HH, chin - 0.06 * HH], [tcx - 0.62 * T.a + 0.06 * HH, chin + 0.06 * HH], [tcx - 0.62 * T.a - 0.1 * HH, chin + 0.05 * HH]], o.gamchha, 1.4 * u);
  for (const a of arms) if (a.front) drawArm(a);
  if (armR === 'shoulder' && hammer === 'shoulder') {
    const [hx, hy] = arms[1].pts[2];
    hammerDraw(p, [hx, hy], -78, 0.9 * HH, u);
    p.dot(hx, hy, 5.5 * u, INK);
    p.dot(hx, hy, 3.6 * u, skin);
  }

  const Ah = A + headTilt;
  const [cpx, cpy] = rotAbout([300, chin], rad(A), [300, hipY]);
  p.rot = Ah ? [rad(Ah), 300, chin, cpx - 300, cpy - chin] : null;
  if (o.sari) palluBehind(p, o, H, 300, hc, light, thick, ow, false);
  const hp = blobPts(300, hc, H);
  p.shadedFill(hp, headSkin, mul(headSkin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  if (o.hairWhite) p.clip(hp, () => { for (const s of [-1, 1]) p.ell(300 + s * 0.9 * H.a, hc - 0.1 * H.b, 0.22 * H.a, 0.4 * H.b, o.hairWhite!, 0); });
  if (o.hair) {
    p.clip(hp, () => p.ell(300, crown + 0.1 * HH, H.a * 1.08, 0.3 * HH, o.hair!, 0));
    p.arc(300, crown + 0.1 * HH, H.a * 1.0, 0.3 * HH, 20, 160, 2 * u, mix(o.hair, INK, 0.5));
  }
  beardOn(p, o, hp, H, 300, hc, false, facing);
  faceFront(p, 300, hc, W, expr, facing, look, lid, false, headSkin, o.moustache, false, o, talkMouth);
  if (o.pagri) pagriOn(p, o, hp, H, 300, hc, light, false, facing);
  if (o.sari) palluFront(p, o, hp, H, 300, hc, light, false);
  if (pot) potDraw(p, 300 + 6 * u, crown + 0.06 * HH, 0.36 * HH);
  p.rot = A ? [rad(A), 300, hipY] : null;
  for (const a of arms) if (a.late) drawArm(a);
  if (swirl >= 0 && armR === 'temple') {
    const [hx, hy] = arms[1].pts[2];
    const s: Pt[] = [];
    for (let t = 0; t < 26; t++) {
      const a = t * 0.55 + swirl * Math.PI * 2;
      const r = (4 + t * 0.9) * u;
      s.push([hx + 22 * u + Math.cos(a) * r, hy - 30 * u + Math.sin(a) * r * 0.8]);
    }
    p.stroke(s, 2.6 * u, INK);
  }
  p.rot = null;
};

export interface BodySideXOpts {
  phase?: number;
  expr?: string;
  mode?: string;
  blink?: boolean | number;
  k?: number;
  stride?: number;
  light?: number;
  seed?: number;
  lean0?: number;
  pot?: boolean;
  look?: number;
  armL?: string;
  armR?: string;
  prop?: string | [string, number] | null;
  flash?: boolean;
  action?: string;
  aimSlope?: number;
  talkMouth?: string;
  headTilt?: number;
  tilt?: number;
  wave?: number;
  bob?: number;
  faceTint?: string;
  faceBrightness?: number;
}

export const bodySideX = (p: Pen, o: CharacterOutfit, opts: BodySideXOpts = {}) => {
  const hasWeaponOrDoc =
    opts.prop === 'rifle' ||
    opts.prop === 'musket' ||
    opts.prop === 'shotgun' ||
    opts.prop === 'pistol' ||
    opts.prop === 'document' ||
    opts.prop === 'quill' ||
    opts.action === 'shoot' ||
    opts.action === 'aim' ||
    opts.action === 'sign' ||
    opts.flash;
  if (
    hasWeaponOrDoc ||
    (o.species && o.species !== 'human') ||
    (!o.dhoti && !o.sari && !o.pagri && !o.kurta && !o.shorts && !o.barefoot)
  ) {
    bodySide(p, o, opts);
    return;
  }
  const { phase = 0, expr = 'neutral', mode = 'walk', blink = false, k = 0, stride = 1, light = DEF_LIGHT, seed = 1, lean0 = 0, pot = false, talkMouth, headTilt = 0, tilt = 0, armR, wave, bob: extraBob = 0, faceTint, faceBrightness = TOON_SHORT_SPEC.faceBrightness } = opts;
  const Bd = BUILD[o.build ?? 'adult'];
  const skin = o.skin ?? SKIN;
  const headSkin = resolveFaceSkin(skin, faceTint, faceBrightness);
  const two = Math.PI * 2;
  const lid = lidOf(blink);
  const H = { ...headBlob(seed, Bd.a, 1), asym: 0.12, rot: rad(3 + 3 * (rnd(seed, 7) - 0.5) + headTilt) };
  const W = 2 * H.a;
  const HH = 2 * H.b;
  const u = W / 100;
  const sole = 975;
  const ankY = sole - 4 * u;
  const thick = thickAngle(light);
  const ow = 5 * u;
  const legLen = (Bd.legs + 0.12) * HH - 4 * u;
  const l1 = legLen / 2;
  const l2 = legLen / 2;
  const legs: { ank: Pt; pitch: number; near: boolean }[] = [];
  let hipY = ankY - legLen * 0.995 + extraBob * 0.5;
  let lean = lean0 + tilt * 0.45;
  let nearFwd = 0;

  const isRun = mode === 'run';
  const isWalky = mode === 'walk' || mode === 'march' || mode === 'stroll' || isRun;
  if (isWalky) {
    const S = (isRun ? 415 : 370 * (mode === 'march' ? 1 : 0.85)) * stride;
    const liftH = isRun ? 42 : mode === 'march' ? 38 : mode === 'stroll' ? 18 : 26;
    const st = (ph: number) => {
      const c = (((phase + ph) % 1) + 1) % 1;
      const stanceFrac = isRun ? 0.42 : 0.5;
      if (c < stanceFrac) {
        const s = c / stanceFrac;
        return { x: S / 2 - S * s, h: 0, stance: true, s };
      }
      const s = (c - stanceFrac) / (1 - stanceFrac);
      return { x: -S / 2 + S * s - (S / Math.PI) * Math.sin(2 * Math.PI * s), h: liftH * Math.sin(Math.PI * s), stance: false, s };
    };
    const nL = st(0);
    const fL = st(0.5);
    const stance = nL.stance ? nL : fL;
    const Leff = legLen * (1 - (isRun ? 0.06 : 0.03) * Math.sin(Math.PI * stance.s));
    const bounceY = isRun ? -16 * Math.abs(Math.sin(two * phase)) : 0;
    hipY = ankY - Math.sqrt(Math.max(1, Leff * Leff - stance.x * stance.x)) + bounceY;
    for (const [L, near] of [
      [fL, false],
      [nL, true],
    ] as const) {
      legs.push({ ank: [300 + L.x, ankY - L.h], pitch: L.stance ? 0 : rad((isRun ? 42 : 30) * Math.sin(Math.PI * L.s) * (1 - 1.6 * L.s)), near });
    }
    lean += (isRun ? 11 : mode === 'march' ? 4 : 3) + (isRun ? 3.5 : 2) * Math.cos(2 * two * phase);
    nearFwd = nL.x / (S / 2);
  } else if (mode === 'sit') {
    hipY = ankY - 0.56 * legLen + extraBob * 0.4;
    legs.push({ ank: [300 + 38 * u, ankY], pitch: 0, near: false }, { ank: [300 + 46 * u, ankY], pitch: 0, near: true });
    lean -= 2;
  } else if (mode === 'hammer') {
    hipY = ankY - 0.9 * legLen;
    legs.push({ ank: [300 - 0.42 * legLen, ankY], pitch: 0, near: false }, { ank: [300 + 0.36 * legLen, ankY], pitch: 0, near: true });
    lean += -6 + 22 * k;
  } else {
    legs.push({ ank: [300 - 6 * u, ankY], pitch: 0, near: false }, { ank: [300 + 6 * u, ankY], pitch: 0, near: true });
  }

  const torsoBot = hipY + 0.12 * HH;
  const chin = torsoBot - Bd.torso * HH;
  const hc = chin - H.b;
  const crown = hc - H.b;
  const hip: Pt = [300, hipY];
  p.rot = null;
  const skinLeg = mix(skin, INK, 0.1);
  const skinFar = mix(skin, INK, 0.3);
  const knees = legs.map((L) => (mode === 'sit' ? [300 + l1 * 0.9 + (L.near ? 4 : -4) * u, hipY + 8 * u] as Pt : ik(hip, L.ank, l1, l2)));
  const footS = (L: { ank: Pt; pitch: number }, near: boolean) => {
    const c = Math.cos(L.pitch);
    const s = Math.sin(L.pitch);
    const a: Pt = [L.ank[0] - 3 * u * c, L.ank[1] - 3 * u * s];
    const b: Pt = [L.ank[0] + 13 * u * c, L.ank[1] + 13 * u * s + 0.5 * u];
    p.stroke([a, b], 7.5 * u + 3, INK);
    p.stroke([a, b], 7.5 * u, near ? skin : skinFar);
  };

  if (o.sari && !o.dhoti) {
    legs.forEach((L) => footS(L, L.near));
    const xs = legs.map((L) => L.ank[0]);
    const front = Math.max(300 + 30 * u, Math.max(...xs) + 4 * u);
    const back = Math.min(300 - 30 * u, Math.min(...xs) - 4 * u);
    const pts: Pt[] = [[300 - 26 * u, hipY - 0.12 * HH], [300 + 28 * u, hipY - 0.12 * HH], [front + 4 * u, ankY - 10 * u], [back - 4 * u, ankY - 10 * u]];
    p.gradFill(pts, o.sari, mul(o.sari, SH_CLOTH), light);
    p.clip(pts, () => p.band([[back - 20 * u, ankY - 18 * u], [front + 20 * u, ankY - 18 * u]], o.border || '#efc13c', 0.06 * HH, 1 * u));
    p.poly(pts, null, ow * 0.85);
    p.stroke([[300 + 4 * u, hipY], [(front + back) / 2 + 6 * u, ankY - 14 * u]], 1.6 * u, mul(o.sari, [0.7, 0.7, 0.75]));
  } else {
    legs.forEach((L, i) => {
      const kn = knees[i];
      const hp0: Pt = [300 + (L.near ? 0 : -5 * u), hipY];
      p.stroke([kn, L.ank], 5.5 * u, L.near ? skinLeg : skinFar);
      if (o.dhoti) p.line([hp0, kn, lerp2(kn, L.ank, 0.18)], L.near ? o.dhoti : mul(o.dhoti, [0.8, 0.8, 0.86]), 13 * u);
      else p.stroke([hp0, kn], 5.5 * u, mix(o.pants || '#555', INK, 0.5));
      footS(L, L.near);
    });
    if (o.dhoti) p.poly([[300 + 6 * u, hipY - 0.04 * HH], [300 + 20 * u, hipY - 0.02 * HH], [300 + 16 * u, hipY + 0.42 * HH], [300 + 4 * u, hipY + 0.4 * HH]], mul(o.dhoti, [0.92, 0.92, 0.95]), 1.8 * u);
  }

  p.rot = lean ? [rad(lean), 300, hipY] : null;
  const long = o.kurta ? 0.2 * HH : 0;
  const T = { a: 0.31 * W, b: 0.5 * (torsoBot + long - (chin - 0.25 * HH)), nTop: 2.2, nBot: 2.5, egg: 0.1, asym: 0.06, rot: 0, noise: 0.006, seed: seed + 7 };
  const tcx = 300 + 2 * u;
  const tcy = torsoBot + long - T.b;
  const tp = blobPts(tcx, tcy, T);
  const top = o.top || o.jacket || '#e9dfc7';
  const armCol = mix(top, INK, 0.38);
  const farArm = mix(top, INK, 0.6);
  const S: Pt = [tcx + 0.05 * T.a, chin + 0.14 * HH];
  const aLen = 0.95 * HH;
  const swingArm = (ang: number): [Pt, Pt, Pt] => {
    const e: Pt = [S[0] + Math.sin(ang) * aLen * 0.5, S[1] + Math.cos(ang) * aLen * 0.5];
    const a2 = ang + rad(isRun ? 42 : 16) * Math.sign(ang || 1);
    return [S, e, [e[0] + Math.sin(a2) * aLen * 0.5, e[1] + Math.cos(a2) * aLen * 0.5]];
  };
  const hand = (q: Pt, col: string) => {
    p.dot(q[0], q[1], 5.5 * u, INK);
    p.dot(q[0], q[1], 3.6 * u, col);
  };
  let near: [Pt, Pt, Pt];
  let far: [Pt, Pt, Pt] | null = null;
  let grip: Pt = [S[0], S[1]];
  let hAng = 0;

  if (mode === 'hammer') {
    const kk = clamp(k, 0, 1);
    const a0 = rad(-120);
    const a1 = rad(28);
    const ga = a0 + (a1 - a0) * kk;
    const R0 = 0.62 * HH;
    grip = [S[0] + 0.12 * HH + Math.cos(ga) * R0, S[1] - 0.05 * HH + Math.sin(ga) * R0];
    hAng = -128 + 160 * kk;
    const el = (dx: number, dy: number): Pt => [(S[0] + grip[0]) / 2 + dx * u, (S[1] + grip[1]) / 2 + dy * u];
    far = [S, el(-10, 14), [grip[0] - 4 * u, grip[1] + 6 * u]];
    near = [S, el(10, 16), grip];
  } else if (pot) {
    far = [S, [S[0] - 22 * u, S[1] - 0.32 * HH], [300 - 30 * u, crown - 0.08 * HH]];
    near = swingArm(rad(-25) * nearFwd);
  } else if (wave !== undefined) {
    near = [S, [S[0] + 0.22 * HH + 3 * u * wave, S[1] - 0.24 * HH], [S[0] + 0.34 * HH + 10 * u * wave, S[1] - 0.62 * HH]];
    far = null;
  } else if (armR === 'point') {
    near = [S, [S[0] + 0.42 * HH, S[1] - 0.04 * HH], [S[0] + 0.88 * HH, S[1] - 0.12 * HH]];
    far = null;
  } else if (armR === 'up') {
    near = [S, [S[0] + 0.25 * HH, S[1] - 0.35 * HH], [S[0] + 0.35 * HH, S[1] - 0.78 * HH]];
    far = null;
  } else if (armR === 'belly') {
    near = [S, [S[0] - 8 * u, S[1] + 0.42 * HH], [tcx + 0.85 * T.a, torsoBot - 0.36 * HH]];
    far = null;
  } else if (mode === 'sit') {
    near = [S, [S[0] + 14 * u, S[1] + 0.38 * HH], [S[0] + 34 * u, torsoBot + 0.02 * HH]];
    far = [S, [S[0] + 10 * u, S[1] + 0.34 * HH], [S[0] + 28 * u, torsoBot + 0.04 * HH]];
  } else {
    const armAng = isRun ? -44 : -28;
    near = swingArm(rad(armAng) * nearFwd);
    far = isWalky ? swingArm(rad(-armAng) * nearFwd) : null;
  }

  if (far) {
    p.stroke(curve(far[0], far[1], far[2]), 5.5 * u, farArm);
    hand(far[2], skinFar);
  }
  if (mode === 'hammer' && k < 0.5) hammerDraw(p, grip, hAng, 0.95 * HH, u);
  p.gradFill(tp, top, mul(top, SH_CLOTH), light);
  p.clip(tp, () => {
    if (o.sari) p.band([[tcx + 0.8 * T.a, torsoBot - 0.05 * HH], [tcx - 0.6 * T.a, chin - 0.05 * HH]], o.sari, 0.4 * HH, 1.4 * u);
    if (o.gamchha) checkBand(p, [tcx + 0.4 * T.a, chin - 0.04 * HH], [tcx + 0.55 * T.a, torsoBot + long - 0.06 * HH], 0.15 * HH, o.gamchha);
  });
  p.inkRing(tp, ow, thick);
  if (mode === 'hammer' && k >= 0.5) hammerDraw(p, grip, hAng, 0.95 * HH, u);
  p.stroke(curve(near[0], near[1], near[2]), 5.5 * u, armCol);
  hand(near[2], skin);

  const hx = 300 + 4 * u;
  if (o.sari) palluBehind(p, o, H, hx, hc, light, thick, ow, true);
  const hp = blobPts(hx, hc, H);
  p.shadedFill(hp, headSkin, mul(headSkin, SH_SKIN), light, H.a);
  p.inkRing(hp, ow, thick);
  if (o.hairWhite) p.clip(hp, () => p.ell(hx - 0.75 * H.a, hc - 0.05 * H.b, 0.3 * H.a, 0.45 * H.b, o.hairWhite!, 0));
  if (o.hair) p.clip(hp, () => p.ell(hx - 10 * u, crown + 0.12 * HH, H.a * 1.1, 0.32 * HH, o.hair!, 0));
  beardOn(p, o, hp, H, hx, hc, true, 1);
  faceSide(p, hx, hc, W, expr, lid, false, headSkin, o.moustache, false, o, talkMouth);
  if (o.pagri) pagriOn(p, o, hp, H, hx, hc, light, true, 1);
  if (o.sari) palluFront(p, o, hp, H, hx, hc, light, true);
  if (pot) {
    potDraw(p, hx + 4 * u, crown + 0.05 * HH, 0.34 * HH);
    if (far) hand(far[2], skinFar);
  }
  p.rot = null;
};

export const fxShards = (p: Pen, seed = 1) => {
  const col = '#b4532f';
  const r = (k: number) => rnd(seed, k);
  for (let i = 0; i < 6; i++) {
    const x = 60 + i * 55 + r(i) * 20;
    const y = 140 + r(i + 9) * 30;
    const s = 22 + r(i + 3) * 20;
    const a = r(i + 5) * 6;
    const pts: Pt[] = [
      [0, -s],
      [s * 0.9, -s * 0.2],
      [s * 0.4, s * 0.7],
      [-s * 0.7, s * 0.4],
    ].map(([px, py]) => [x + px * Math.cos(a) - py * Math.sin(a), y + px * Math.sin(a) + py * Math.cos(a)]);
    p.poly(pts, i % 2 ? col : shade(col, 0.8), 6);
  }
  p.ell(200, 175, 150, 18, 'rgba(80,140,200,0.55)', 0);
};

export const fxPot = (p: Pen) => potDraw(p, 150, 280, 110);
export const fxHammerProp = (p: Pen) => hammerDraw(p, [60, 150], -8, 330, 3.2);

export const fxChips = (p: Pen, t: number, seed = 1) => {
  for (let i = 0; i < 9; i++) {
    const a = rad(-170 + 160 * rnd(seed, i));
    const v = 120 + 160 * rnd(seed, i + 20);
    const x = 200 + Math.cos(a) * v * t;
    const y = 220 + Math.sin(a) * v * t + 300 * t * t;
    const s = 9 + 9 * rnd(seed, i + 40);
    p.poly([[x - s, y], [x, y - s * 0.8], [x + s, y + s * 0.2], [x - s * 0.2, y + s]], i % 2 ? '#a58c72' : '#7d6957', 4);
  }
};

export const fxGlow = (p: Pen) => {
  const g = p.g;
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(255,240,190,1)');
  gr.addColorStop(0.25, 'rgba(255,200,110,0.8)');
  gr.addColorStop(1, 'rgba(255,160,60,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
};

export const fxBird = (p: Pen, flap: number) => {
  const y = 50 + 18 * Math.sin(flap * Math.PI * 2);
  p.stroke([[20, y], [70, 52], [100, 64], [130, 52], [180, y]], 9, '#2a2230');
};

export const fxSmoke = (p: Pen, t: number) => {
  for (let i = 0; i < 5; i++) {
    const s = (t + i / 5) % 1;
    const y = 560 - s * 520;
    const x = 150 + Math.sin(s * 5 + i) * 30 * s;
    const r = 26 + 60 * s;
    p.ell(x, y, r, r * 0.85, `rgba(232,228,236,${(0.75 * (1 - s)).toFixed(3)})`, 0);
  }
};
