import type {
  CharacterDef,
  CharacterOutfit,
  CharacterRenderMode,
  CharacterSpecies,
} from '../shared/types';

export interface ExtractedAppearance {
  species?: CharacterSpecies;
  furColor?: string;
  topColor?: string;
  pantsColor?: string;
  dressColor?: string;
  bootsColor?: string;
  skinColor?: string;
  hairColor?: string;
  hairWhite?: string;
  beardColor?: string;
  beardSize?: number;
  capColor?: string;
  hat?: CharacterOutfit['hat'];
  build?: CharacterOutfit['build'];
  glasses?: CharacterOutfit['glasses'];
  hasMoustache?: boolean;
  cleanShaven?: boolean;
  coat?: boolean;
  collarUp?: boolean;
  ageRange?: 'child' | 'teen' | 'adult' | 'middle_aged' | 'elderly';
}

const isHexColor = (v?: string): v is string =>
  typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());

/**
 * Resolves whether an actor renders with the procedural vector toon actor ('vector', default)
 * or the legacy static image sprite path ('sprite').
 */
export function resolveCharacterRenderMode(
  actorMode?: CharacterRenderMode,
  charMode?: CharacterRenderMode,
  planMode?: CharacterRenderMode
): CharacterRenderMode {
  const chosen = actorMode ?? charMode ?? planMode;
  return chosen === 'sprite' ? 'sprite' : 'vector';
}

/**
 * Returns true ONLY when sprite mode was explicitly selected and a usable sprite image exists
 * for a non-tool/non-sitting/non-falling beat. Default ('vector') always returns false so
 * animated vector toon characters render by default while modelImageUrl stays an identity reference.
 */
export function shouldUseSpriteCharacterModel(actor: {
  modelImageUrl?: string;
  characterRenderMode?: CharacterRenderMode;
  opts?: Record<string, unknown>;
}): boolean {
  if (actor.characterRenderMode !== 'sprite') return false;
  if (!actor.modelImageUrl) return false;
  const opts = actor.opts || {};
  if (
    opts.rifle ||
    opts.hammer ||
    opts.pot ||
    opts.prop === 'hammer' ||
    opts.prop === 'rifle' ||
    opts.action === 'shoot' ||
    opts.action === 'hammer' ||
    opts.mode === 'fall' ||
    opts.mode === 'sit' ||
    opts.mode === 'hammer'
  ) {
    return false;
  }
  return true;
}

const MOUTH_OPENNESS_MAP: Record<string, number> = {
  O: 0.95,
  laugh: 0.92,
  smileWide: 0.78,
  grin: 0.75,
  o: 0.56,
  teeth: 0.52,
  smile: 0.34,
  wave: 0.32,
  dash: 0.22,
  frown: 0.2,
};

/**
 * Converts string mouth shapes ('O', 'grin', etc.) or numeric values into 0..1 openness
 * so drawCharacterModel never produces NaN transforms during dialogue.
 */
export function spriteTalkMouthOpenness(talkMouth: unknown): number {
  if (typeof talkMouth === 'number') {
    return Number.isFinite(talkMouth) ? Math.max(0, Math.min(1, talkMouth)) : 0;
  }
  if (typeof talkMouth === 'string') {
    const trimmed = talkMouth.trim();
    if (!trimmed) return 0;
    if (trimmed in MOUTH_OPENNESS_MAP) return MOUTH_OPENNESS_MAP[trimmed];
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0.45;
  }
  return 0;
}

const NAMED_COLORS: Record<string, string> = {
  // Reds / Pinks
  'dark red': '#7f1d1d',
  'deep red': '#881337',
  crimson: '#b91c1c',
  scarlet: '#dc2626',
  burgundy: '#6b1d2f',
  maroon: '#6d1b28',
  wine: '#722038',
  rust: '#a34427',
  terracotta: '#c2593f',
  coral: '#eb6b56',
  red: '#c93b3b',
  pink: '#db6b8a',
  rose: '#d66882',
  magenta: '#a2296e',
  // Blues
  'navy blue': '#1e3354',
  navy: '#1e3354',
  'dark blue': '#1e3a5f',
  'midnight blue': '#172554',
  'royal blue': '#2952a3',
  'cobalt blue': '#2454b5',
  cobalt: '#2454b5',
  'sky blue': '#609ad6',
  'light blue': '#6d9ed1',
  'powder blue': '#8db4db',
  'slate blue': '#475569',
  denim: '#365880',
  indigo: '#3730a3',
  teal: '#1e6e72',
  turquoise: '#228b8d',
  cyan: '#2b8ea8',
  blue: '#3665a8',
  // Greens
  'dark green': '#1b4332',
  'forest green': '#1f4e38',
  'hunter green': '#224c38',
  'olive green': '#5c6632',
  olive: '#687338',
  emerald: '#257a52',
  'sage green': '#6d8b74',
  sage: '#6d8b74',
  'mint green': '#74b898',
  'light green': '#5da66a',
  'lime green': '#65a30d',
  khaki: '#9a8c62',
  green: '#347d4e',
  // Yellows / Golds / Oranges
  'mustard yellow': '#c99326',
  mustard: '#c99326',
  'golden yellow': '#d6a128',
  gold: '#d4a338',
  golden: '#d4a338',
  amber: '#d97706',
  ochre: '#be7d2a',
  yellow: '#e0b338',
  'burnt orange': '#ba4e1c',
  orange: '#dc6b27',
  peach: '#eab08a',
  // Purples
  'dark purple': '#432066',
  plum: '#5b285c',
  lavender: '#9b86c7',
  violet: '#6d3cb0',
  purple: '#6b3ba3',
  // Browns / Tans
  'dark brown': '#3b2518',
  espresso: '#2f1d14',
  chocolate: '#4a2e1f',
  chestnut: '#6e3f27',
  auburn: '#7c3323',
  ginger: '#b85428',
  caramel: '#9e6234',
  hazel: '#7a5937',
  'light brown': '#8c623d',
  camel: '#ad8453',
  tan: '#b59467',
  beige: '#d6c6aa',
  cream: '#efe8d5',
  ivory: '#f2ece0',
  brown: '#69462d',
  // Neutrals
  charcoal: '#2d323d',
  'dark gray': '#363b45',
  'dark grey': '#363b45',
  slate: '#475569',
  'light gray': '#aeb6c2',
  'light grey': '#aeb6c2',
  silver: '#c2c8d1',
  gray: '#6b7280',
  grey: '#6b7280',
  'off white': '#ece8dd',
  'off-white': '#ece8dd',
  white: '#eceff4',
  black: '#1f232c',
};

const HAIR_COLOR_ALIASES: Record<string, string> = {
  blonde: '#e3c068',
  blond: '#e3c068',
  golden: '#d4a338',
  platinum: '#e8e4d8',
  redhead: '#b85428',
  ginger: '#b85428',
  auburn: '#7c3323',
  brunette: '#4a2e1f',
  chestnut: '#633922',
  brown: '#4a2e1f',
  'dark brown': '#2f1e16',
  'light brown': '#7d5436',
  black: '#1e1918',
  raven: '#1b1718',
  'jet black': '#181516',
  jet: '#181516',
  silver: '#d4d8df',
  gray: '#9fa6b2',
  grey: '#9fa6b2',
  white: '#e8eaef',
  salt: '#b8bec8',
};

const COLOR_KEYS_SORTED = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length);
const HAIR_KEYS_SORTED = Object.keys(HAIR_COLOR_ALIASES).sort((a, b) => b.length - a.length);
const COLOR_PATTERN = COLOR_KEYS_SORTED.map((k) => k.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|');
const HAIR_COLOR_PATTERN = [...new Set([...HAIR_KEYS_SORTED, ...COLOR_KEYS_SORTED])]
  .sort((a, b) => b.length - a.length)
  .map((k) => k.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'))
  .join('|');

function resolveGarmentColor(token?: string): string | undefined {
  if (!token) return undefined;
  const normalized = token.trim().toLowerCase().replace(/\s+/g, ' ');
  if (isHexColor(normalized)) return normalized;
  return NAMED_COLORS[normalized];
}

function resolveHairColor(token?: string): string | undefined {
  if (!token) return undefined;
  const normalized = token.trim().toLowerCase().replace(/\s+/g, ' ');
  if (isHexColor(normalized)) return normalized;
  return HAIR_COLOR_ALIASES[normalized] || NAMED_COLORS[normalized];
}

function findColorForGarment(text: string, garmentWords: string[]): string | undefined {
  const nouns = garmentWords.join('|');
  // 1) Color immediately before garment (allowing up to 2 intermediate adjectives like "heavy wool")
  const beforeRe = new RegExp(
    `\\b(#[0-9a-f]{6}|${COLOR_PATTERN})\\b(?:\\s+[a-z-]+){0,2}\\s+\\b(?:${nouns})\\b`,
    'i'
  );
  const beforeMatch = text.match(beforeRe);
  if (beforeMatch?.[1]) {
    const col = resolveGarmentColor(beforeMatch[1]);
    if (col) return col;
  }

  // 2) Garment followed by "in <color>" or ": <color>"
  const afterRe = new RegExp(
    `\\b(?:${nouns})\\b(?:\\s+(?:in|of|colored|coloured|:))?\\s+\\b(#[0-9a-f]{6}|${COLOR_PATTERN})\\b`,
    'i'
  );
  const afterMatch = text.match(afterRe);
  if (afterMatch?.[1]) {
    const col = resolveGarmentColor(afterMatch[1]);
    if (col) return col;
  }
  return undefined;
}

function extractSkinTone(text: string): string | undefined {
  const rules: [RegExp, string][] = [
    [/\b(very\s+(?:pale|fair|light)|porcelain|alabaster|ivory)\s+(?:skin|complexion|skinned|face|tone)\b|\b(very\s+(?:pale|fair|light)-skinned)\b/i, '#f4d6be'],
    [/\b(pale|fair|light|rosy|peach)\s+(?:skin|complexion|skinned|face|tone)\b|\b(pale-skinned|fair-skinned|light-skinned)\b/i, '#efcaa9'],
    [/\b(olive|mediterranean|warm\s+olive)\s+(?:skin|complexion|skinned|face|tone)\b|\bolive-skinned\b/i, '#d6a477'],
    [/\b(tanned|tan|sun-?kissed|bronzed|golden\s+brown|golden)\s+(?:skin|complexion|skinned|face|tone)\b|\btan-skinned\b/i, '#c98e5e'],
    [/\b(dark\s+brown|deep\s+brown|dark|ebony|espresso|mahogany|deep)\s+(?:skin|complexion|skinned|face|tone)\b|\bdark-skinned\b/i, '#75462b'],
    [/\b(caramel|medium\s+brown|warm\s+brown|brown|copper|amber)\s+(?:skin|complexion|skinned|face|tone)\b|\bbrown-skinned\b/i, '#ae7248'],
    [/\b(medium)\s+(?:skin|complexion|tone)\b/i, '#d89f72'],
  ];
  for (const [re, hex] of rules) {
    if (re.test(text)) return hex;
  }
  return undefined;
}

function extractHatType(text: string): { hat?: CharacterOutfit['hat']; capColor?: string } {
  const hatRules: [RegExp, CharacterOutfit['hat'], string[]][] = [
    [/\btop\s*hat\b/i, 'tophat', ['top\\s*hat', 'hat']],
    [/\b(stetson|cowboy\s+hat|sheriff\s+hat|wide-brim(?:med)?\s+hat)\b/i, 'stetson', ['stetson', 'cowboy\\s+hat', 'hat']],
    [/\b(fedora|trilby|detective\s+hat|trench\s+hat)\b/i, 'fedora', ['fedora', 'trilby', 'hat']],
    [/\b(straw\s+hat|sun\s+hat|boater\s+hat)\b/i, 'straw_hat', ['straw\\s+hat', 'sun\\s+hat', 'hat']],
    [/\b(flat\s+cap|newsboy\s+cap|baker\s+boy|ivy\s+cap|tweed\s+cap)\b/i, 'flat_cap', ['flat\\s+cap', 'newsboy\\s+cap', 'cap']],
    [/\b(chef\s+hat|chef's\s+hat|toque|baker\s+hat)\b/i, 'chef', ['chef\\s+hat', 'toque', 'hat']],
    [/\b(crown|tiara|diadem|coronet)\b/i, 'crown', ['crown', 'tiara']],
    [/\b(bonnet)\b/i, 'bonnet', ['bonnet']],
    [/\b(kepi)\b/i, 'kepi', ['kepi']],
    [/\b(pickelhaube)\b/i, 'pickelhaube', ['pickelhaube']],
    [/\b(hard\s*hat|helmet|safety\s+helmet|crash\s+helmet)\b/i, 'helmet', ['helmet', 'hard\\s*hat']],
    [/\b(tall\s+shako|bearskin)\b/i, 'shako_tall', ['shako', 'bearskin']],
    [/\b(shako)\b/i, 'shako', ['shako']],
    [/\b(baseball\s+cap|trucker\s+cap|beanie|knit\s+cap|cap|beret)\b/i, 'cap', ['baseball\\s+cap', 'trucker\\s+cap', 'beanie', 'cap', 'beret']],
  ];

  for (const [re, hat, words] of hatRules) {
    if (re.test(text)) {
      return {
        hat,
        capColor: findColorForGarment(text, words),
      };
    }
  }

  if (/\b(bald|balding|shaved\s+head|clean-shaved\s+head|no\s+hair)\b/i.test(text)) {
    return { hat: 'none' };
  }
  if (
    /\b(long\s+(?:[a-z]+\s+){0,2}hair|flowing\s+hair|ponytail|pigtails|braids?|braided\s+hair|bun\b|shoulder-length\s+hair)\b/i.test(
      text
    )
  ) {
    return { hat: 'long_hair' };
  }
  if (/\b(short\s+hair|curly\s+hair|spiky\s+hair|wavy\s+hair|haircut|parted\s+hair)\b/i.test(text)) {
    return { hat: 'hair' };
  }
  return {};
}

function extractHairColor(text: string): string | undefined {
  const reBefore = new RegExp(
    `\\b(#[0-9a-f]{6}|${HAIR_COLOR_PATTERN})\\b(?:\\s+(?:wavy|curly|short|long|messy|neat|parted|cropped|flowing|braided|graying|streaked)){0,2}\\s+\\b(hair|locks|ponytail|braids?|curls)\\b`,
    'i'
  );
  const m1 = text.match(reBefore);
  if (m1?.[1]) {
    const c = resolveHairColor(m1[1]);
    if (c) return c;
  }

  const reStandalone = /\b(blonde?|redhead|ginger-haired|silver-haired|grey-haired|gray-haired|white-haired|raven-haired)\b/i;
  const m2 = text.match(reStandalone);
  if (m2?.[1]) {
    const key = m2[1].toLowerCase().replace(/-haired$/, '');
    const c = resolveHairColor(key);
    if (c) return c;
  }
  return undefined;
}

function extractGlasses(text: string): CharacterOutfit['glasses'] | undefined {
  if (/\b(no\s+glasses|without\s+glasses)\b/i.test(text)) return 'none';
  if (/\b(aviator(?:s|\s+glasses)?|sunglasses|dark\s+shades|tinted\s+glasses)\b/i.test(text)) return 'aviator';
  if (/\b(round\s+(?:wire-?rimmed\s+)?(?:glasses|spectacles|eyeglasses)|wire-?rimmed\s+glasses|spectacles)\b/i.test(text)) {
    return 'round';
  }
  if (/\b(glasses|eyeglasses|bifocals|reading\s+glasses|goggles)\b/i.test(text)) return 'square';
  return undefined;
}

function extractAgeAndBuild(text: string): {
  build?: CharacterOutfit['build'];
  ageRange?: ExtractedAppearance['ageRange'];
} {
  let ageNum: number | null = null;
  const ageMatch = text.match(/\b(\d{1,2})\s*(?:-| )?years?\s*old\b|\bage\s*(\d{1,2})\b/i);
  if (ageMatch) {
    ageNum = Number(ageMatch[1] || ageMatch[2]);
  }

  let ageRange: ExtractedAppearance['ageRange'];
  let build: CharacterOutfit['build'];

  if (
    (ageNum !== null && ageNum < 14) ||
    /\b(child|kid|young\s+boy|young\s+girl|little\s+boy|little\s+girl|toddler|schoolboy|schoolgirl|youngster|grade-school)\b/i.test(
      text
    )
  ) {
    ageRange = 'child';
    build = 'kid';
  } else if (
    (ageNum !== null && ageNum >= 14 && ageNum <= 18) ||
    /\b(teenager|teen\b|adolescent|high\s+school\s+(?:student|boy|girl))\b/i.test(text)
  ) {
    ageRange = 'teen';
    if (ageNum !== null && ageNum <= 15) build = 'kid';
  } else if (
    (ageNum !== null && ageNum >= 65) ||
    /\b(elderly|senior|old\s+(?:man|woman|gentleman|lady|farmer|craftsman|professor|doctor)|grandfather|grandmother|grandpa|grandma|aged\b|octogenarian|septuagenarian|retired)\b/i.test(
      text
    )
  ) {
    ageRange = 'elderly';
  } else if (
    (ageNum !== null && ageNum >= 45 && ageNum < 65) ||
    /\b(middle-aged|middle\s+aged)\b/i.test(text)
  ) {
    ageRange = 'middle_aged';
  }

  if (/\b(stout|portly|burly|plump|chubby|heavy-?set|stocky|rotund|barrel-?chested|broad-shouldered)\b/i.test(text)) {
    build = 'stout';
  }

  return { build, ageRange };
}

/**
 * Extracts consistent vector actor attributes (outfit colours, hat, hair, skin tone, glasses,
 * facial hair, and age/build) from character metadata text (`visualDescription`, `role`, `name`).
 */
export function extractAppearanceFromText(input: {
  name?: string;
  role?: string;
  visualDescription?: string;
  presetId?: string;
}): ExtractedAppearance {
  const combined = [input.name, input.role, input.visualDescription]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('. ');

  if (!combined) return {};

  const out: ExtractedAppearance = {};
  const { build, ageRange } = extractAgeAndBuild(combined);
  if (build) out.build = build;
  if (ageRange) out.ageRange = ageRange;

  const skinColor = extractSkinTone(combined);
  if (skinColor) out.skinColor = skinColor;

  let hairColor = extractHairColor(combined);
  const { hat, capColor } = extractHatType(combined);
  if (hat) out.hat = hat;
  if (capColor) out.capColor = capColor;

  // Elderly cue sets silver/white temples (and white hair if no explicit hair color given)
  if (ageRange === 'elderly') {
    out.hairWhite = '#e6e8ec';
    if (!hairColor && out.hat !== 'none') {
      hairColor = '#dce0e6';
    }
  } else if (/\b(graying\s+temples|grey\s+temples|silver\s+temples|salt\s+and\s+pepper)\b/i.test(combined)) {
    out.hairWhite = '#d5d9e0';
  }
  if (hairColor) out.hairColor = hairColor;

  // Facial hair
  const cleanShaven = /\bclean[- ]shaven\b/i.test(combined);
  if (cleanShaven) {
    out.cleanShaven = true;
  } else {
    if (/\b(beard|bearded|goatee|whiskers)\b/i.test(combined)) {
      const explicitBeard = findColorForGarment(combined, ['beard', 'goatee', 'whiskers']);
      out.beardColor = explicitBeard || hairColor || (ageRange === 'elderly' ? '#e6e8ec' : '#3b2a22');
      out.beardSize = /\b(long|full|thick|bushy|heavy)\s+beard\b/i.test(combined)
        ? 1.3
        : /\b(short|trimmed|neat|goatee)\b/i.test(combined)
        ? 0.75
        : 1.0;
    }
    if (/\b(moust?ache|stache)\b/i.test(combined)) {
      out.hasMoustache = true;
      if (!out.beardColor) {
        const explicitMoustache = findColorForGarment(combined, ['moustache', 'mustache', 'stache']);
        if (explicitMoustache) out.beardColor = explicitMoustache;
      }
    }
  }

  const glasses = extractGlasses(combined);
  if (glasses) out.glasses = glasses;

  // Garment colors
  let topColor = findColorForGarment(combined, [
    'jacket',
    'coat',
    'trench\\s*coat',
    'overcoat',
    'blazer',
    'suit',
    'uniform',
    'shirt',
    'sweater',
    'cardigan',
    'hoodie',
    'vest',
    'top',
    'blouse',
    'tunic',
    'kurta',
    'robe',
    'apron',
  ]);
  if (!topColor) {
    if (/\blab\s*coat\b/i.test(combined)) topColor = '#eceff4';
    else if (/\btuxedo\b/i.test(combined)) topColor = '#18181b';
    else if (/\bpolice\s+uniform\b/i.test(combined)) topColor = '#1e3a5f';
    else if (/\btrench\s*coat\b/i.test(combined)) topColor = '#7c6348';
  }
  if (topColor) out.topColor = topColor;

  if (/\b(trench\s*coat|overcoat|long\s+coat)\b/i.test(combined)) {
    out.coat = true;
  }

  const pantsColor = findColorForGarment(combined, [
    'pants',
    'trousers',
    'jeans',
    'slacks',
    'shorts',
    'breeches',
    'dhoti',
  ]);
  if (pantsColor) out.pantsColor = pantsColor;
  else if (/\bblue\s+jeans\b|\bjeans\b/i.test(combined)) out.pantsColor = '#365880';

  const dressColor = findColorForGarment(combined, ['dress', 'gown', 'skirt', 'sari', 'frock']);
  if (dressColor) out.dressColor = dressColor;

  const bootsColor = findColorForGarment(combined, ['boots', 'shoes', 'sneakers']);
  if (bootsColor) out.bootsColor = bootsColor;

  const furColor = findColorForGarment(combined, ['fur', 'feathers', 'scales']);
  if (furColor) out.furColor = furColor;

  return out;
}

const GENERIC_MODERN_MAN_JACKET = '#3d6ea8';
const GENERIC_MODERN_MAN_PANTS = '#2d3546';
const GENERIC_HAIR = '#2f241f';

/**
 * Produces a deterministic, cross-shot consistent CharacterOutfit for a CharacterDef.
 * Existing explicit outfit fields are preserved so saved and built-in projects open unchanged,
 * while missing traits or generic fallback defaults are enriched from visualDescription/role/name.
 */
export function resolveConsistentCharacterOutfit(ch: CharacterDef): CharacterOutfit {
  const base: CharacterOutfit = { ...(ch?.outfit || {}) };
  if (!ch) return base;

  const extracted = extractAppearanceFromText({
    name: ch.name,
    role: ch.role,
    visualDescription: ch.visualDescription,
    presetId: ch.outfitKey || base.presetId,
  });

  const isAnimalOrRobot = Boolean(base.species && base.species !== 'human');
  const isGenericModernMan =
    (ch.outfitKey === 'modern_man' || base.presetId === 'modern_man') &&
    base.jacket === GENERIC_MODERN_MAN_JACKET &&
    base.pants === GENERIC_MODERN_MAN_PANTS;

  if (isAnimalOrRobot) {
    if (extracted.furColor && !base.belly) {
      base.skin = base.skin || extracted.furColor;
    }
    if (extracted.topColor && (!base.jacket || base.jacket === base.skin)) {
      base.jacket = extracted.topColor;
    }
    if (extracted.pantsColor && (!base.pants || base.pants === base.skin)) {
      base.pants = extracted.pantsColor;
    }
    if (!base.hat) base.hat = 'none';
    if (!base.build && extracted.build) base.build = extracted.build;
    return base;
  }

  // Skin tone: apply extracted skin only when not explicitly set
  if (!base.skin && extracted.skinColor) {
    base.skin = extracted.skinColor;
  }

  // Age/build: apply extracted build when not explicitly set
  if (!base.build && extracted.build) {
    base.build = extracted.build;
  }

  // Glasses: apply when missing
  if (!base.glasses && extracted.glasses) {
    base.glasses = extracted.glasses;
  }

  // Hair & elderly aging
  if (!base.hairWhite && extracted.hairWhite) {
    base.hairWhite = extracted.hairWhite;
  }
  if (extracted.hairColor && (!base.hair || (isGenericModernMan && base.hair === GENERIC_HAIR))) {
    base.hair = extracted.hairColor;
    if (base.hairCol) base.hairCol = extracted.hairColor;
  }

  // Hat: apply when unset OR when overriding generic modern_man default 'hair' with a real hat/long_hair/bald
  if (extracted.hat) {
    if (!base.hat || (isGenericModernMan && base.hat === 'hair')) {
      base.hat = extracted.hat;
    }
  }
  if (extracted.capColor && (!base.cap || isGenericModernMan)) {
    base.cap = extracted.capColor;
  }

  // Facial hair
  if (extracted.cleanShaven && isGenericModernMan) {
    delete base.beard;
    delete base.moustache;
  } else {
    if (!base.beard && extracted.beardColor) {
      base.beard = extracted.beardColor;
      base.beardSize = base.beardSize ?? extracted.beardSize ?? 1.0;
    }
    if (!base.moustache && (extracted.hasMoustache || extracted.beardColor)) {
      base.moustache = extracted.beardColor || base.beard || base.hair || '#2b201b';
    }
  }

  // Garment colours (never overwrite customized non-generic colors)
  if (extracted.topColor) {
    if (base.top === undefined && (!base.jacket || isGenericModernMan)) {
      base.jacket = extracted.topColor;
    } else if (!base.top && !base.jacket) {
      base.jacket = extracted.topColor;
    }
  }
  if (extracted.pantsColor) {
    if (!base.dhoti && !base.shorts && (!base.pants || isGenericModernMan)) {
      base.pants = extracted.pantsColor;
    }
  }
  if (extracted.dressColor && !base.dress && !base.sari && !base.dhoti) {
    base.dress = extracted.dressColor;
    if (base.hat === 'hair' && isGenericModernMan && !extracted.hat) {
      base.hat = 'long_hair';
    }
  }
  if (extracted.bootsColor && !base.boots) {
    base.boots = extracted.bootsColor;
  }
  if (extracted.coat && base.coat === undefined) {
    base.coat = true;
  }

  return base;
}
