import type {
  CharacterDef,
  CrowdFormationSpec,
  EnvironmentBiome,
  SceneObjectKind,
  SceneObjectPlacement,
  SentenceVisualAction,
  SentenceVisualAnalysis,
  ShotActorPlacement,
  ShotPlan,
  ShotSpec,
} from '../shared/types';
import {
  LANDMARK_OBJECT_KINDS,
  computeDirectedCameraForShot,
  computeLandmarkHeadLineOffset,
  computeScreenBoxOverlapFraction,
  enforceShotCameraFraming,
  getActorWorldHeight,
  measureShotHorizonAndWall,
  projectActorScreenBox,
  projectSceneObjectScreenBox,
  resolveStoryShotType,
  type Vec3,
} from './cameraDirector';
import { buildHistoricMarchCrowds } from './crowdSystem';
import { isLandmarkSceneObject, resolveBuiltinSceneObjectKind } from './generatedPropSchema';
import { getBiomeStageAnchor, sanitizeActorPosition, sanitizeShotSpec } from './sceneSanitizer';
import { extractSceneObjectObstacles, placeObjectCollisionFree } from './worldModules';
import { groundAt } from './terrain';
import { synthesizeProceduralModel } from './procedural3d';

export interface ShotValidationResult {
  valid: boolean;
  missing: string[];
  fixesNeeded: string[];
}

const ANIMAL_KEYWORDS: { re: RegExp; species: string }[] = [
  { re: /\b(pigs?|hogs?|boars?|swine)\b/i, species: 'pig' },
  { re: /\b(dogs?|hounds?|puppies|puppy)\b/i, species: 'dog' },
  { re: /\b(cats?|kittens?)\b/i, species: 'cat' },
  { re: /\b(bears?|grizzlies)\b/i, species: 'bear' },
  { re: /\b(rabbits?|bunnies|hares?)\b/i, species: 'rabbit' },
  { re: /\b(fox|foxes)\b/i, species: 'fox' },
  { re: /\b(frogs?|toads?)\b/i, species: 'frog' },
  { re: /\b(ducks?|ducklings?)\b/i, species: 'duck' },
  { re: /\b(lions?|lioness)\b/i, species: 'lion' },
  { re: /\b(monkeys?|apes?|chimps?)\b/i, species: 'monkey' },
  { re: /\b(robots?|androids?|automaton)\b/i, species: 'robot' },
];

const FACTION_PATTERNS: { re: RegExp; faction: 'american' | 'british' | 'german' }[] = [
  { re: /\b(america|american|americans|u\.?s\.?a?|united states)\b/i, faction: 'american' },
  { re: /\b(britain|british|england|english|redcoats?)\b/i, faction: 'british' },
  { re: /\b(german|germany|prussian|prussia|kaiser)\b/i, faction: 'german' },
];

const FIREARM_RE = /\b(shot|shoot|shoots|shooting|fired|fires?|gunshot|rifle|musket|shotgun|pistol|revolver|firearm)\b/i;
const SIGN_RE = /\b(signature|signed|sign|signing|treaty|decree|contract|document|settled it)\b/i;
const RULER_RE = /\b(emperor|king|queen|monarch|kaiser|czar|sultan|ruler)\b/i;
const FARMER_RE = /\b(farmer|settler|peasant|gardener|rancher)\b/i;
const OFFICER_RE = /\b(officer|general|commander|captain|colonel)\b/i;
const SOLDIER_SINGULAR_RE = /\b(a|one|the)\s+(soldier|trooper|guard|rifleman|infantryman)\b/i;
const SOLDIER_PLURAL_RE = /\b(soldiers|troops|troopers|regiments?|battalions?|guards|infantry|marines)\b/i;
const TWO_ARMIES_RE = /\b(two|both|opposing|rival)\s+(armies|forces|camps|sides|nations)\b/i;
const ARMY_RE = /\b(army|armies|legion|brigade|corps)\b/i;

const CHARACTER_MATCH_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'his', 'her', 'its', 'that', 'this', 'from', 'into', 'over',
  'out', 'one', 'two', 'all', 'not', 'but', 'are', 'was', 'were', 'has', 'had', 'have',
  'she', 'him', 'they', 'man', 'men', 'boy', 'girl', 'old', 'new', 'big', 'own', 'owned',
  'company', 'island', 'war', 'end', 'whole', 'only', 'lead', 'character', 'supporting',
  'american', 'british', 'german', 'english', 'french', 'spanish', 'royal', 'animal',
  'commander', 'soldier', 'soldiers', 'officer',
]);

function escapeRegexToken(token: string): string {
  return String(token ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCharactersInText(text: string, characters: CharacterDef[]): string[] {
  const safeText = String(text ?? '');
  const matched: string[] = [];
  for (const c of characters || []) {
    if (!c) continue;
    const species = typeof c.outfit?.species === 'string' ? c.outfit.species.toLowerCase() : undefined;
    const isAnimal = Boolean(species && species !== 'human');
    const idTokens = String(c.id ?? '')
      .toLowerCase()
      .split(/[_-\s]+/)
      .filter((t) => t.length > 2 && !CHARACTER_MATCH_STOP_WORDS.has(t));
    const nameTokens = String(c.name ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 2 && !CHARACTER_MATCH_STOP_WORDS.has(t));
    const aliasTokens = (c.aliases || [])
      .flatMap((alias) => String(alias ?? '').toLowerCase().split(/[\s_-]+/))
      .filter((t) => t.length > 2 && !CHARACTER_MATCH_STOP_WORDS.has(t));
    const roleTokens = isAnimal
      ? []
      : String(c.role ?? '')
          .toLowerCase()
          .split(/[\s-]+/)
          .filter((t) => t.length > 2 && !CHARACTER_MATCH_STOP_WORDS.has(t));
    const hit =
      (species && species !== 'human' && new RegExp(`\\b${escapeRegexToken(species)}s?\\b`, 'i').test(safeText)) ||
      nameTokens.some((t) => new RegExp(`\\b${escapeRegexToken(t)}\\b`, 'i').test(safeText)) ||
      aliasTokens.some((t) => new RegExp(`\\b${escapeRegexToken(t)}\\b`, 'i').test(safeText)) ||
      roleTokens.some((t) => new RegExp(`\\b${escapeRegexToken(t)}\\b`, 'i').test(safeText)) ||
      idTokens.some((t) => new RegExp(`\\b${escapeRegexToken(t)}\\b`, 'i').test(safeText));
    if (hit && c.id) matched.push(c.id);
  }
  return matched;
}

export function recommendBiomeFromScript(script: string): EnvironmentBiome {
  const text = String(script ?? '').toLowerCase();
  if (/\b(gas\s*station|fuel\s*pump|filling\s*station|petrol\s*station|motel|sheriff.*roadside|isolated.*station|1994.*sheriff)\b/i.test(text)) {
    return 'highway_gas_station';
  }
  if (/\b(historic\s*city|thousands\s+of\s+soldiers|soldiers\s+marched|marched\s+through\s+the\s+streets|both\s+sides\s+of\s+the\s+road|boulevard|parade|eiffel\s+tower|in\s+paris|paris|champs-?elysees|vienna)\b/i.test(text)) {
    return 'historic_street';
  }
  if (/\b(island|warships?|fleet|navy|naval|coast|ocean|harbor|sea)\b/i.test(text)) {
    return 'island_coast';
  }
  if (/\b(bridge|river|stream|ferry|canal)\b/i.test(text)) {
    return 'bridge_river';
  }
  if (/\b(castle|throne|knight|kingdom|palace|fortress)\b/i.test(text)) {
    return 'castle_cliff';
  }
  if (/\b(desert|dune|oasis|camel|sahara|caravan|sand)\b/i.test(text)) {
    return 'desert_dunes';
  }
  if (/\b(supermarket|grocery|aisle|shopping\s*cart|checkout|cashier|store|mall|market)\b/i.test(text)) {
    return 'supermarket';
  }
  if (/\b(lab|workshop|inventor|scientist|machine|gears|coil)\b/i.test(text)) {
    return 'lab_workshop';
  }
  if (/\b(mountain|ridge|hammer|chisel|cliff|village)\b/i.test(text)) {
    return 'mountain_village';
  }
  return 'town_square';
}

export interface AnalysisContext {
  lastAnimal?: string;
  lastHumanSubject?: string;
}

export function analyzeSentenceVisuals(
  narration: string,
  sentenceIndex: number,
  allCharacters: CharacterDef[] = [],
  context: AnalysisContext = {}
): SentenceVisualAnalysis {
  const subjects: string[] = [];
  const charactersNeeded = matchCharactersInText(narration, allCharacters);
  const animals: string[] = [];
  const props: string[] = [];
  const vehicles: string[] = [];
  const structures: string[] = [];
  const actions: SentenceVisualAction[] = [];
  const factions: string[] = [];
  const requiredVisuals: string[] = [];

  for (const fp of FACTION_PATTERNS) {
    if (fp.re.test(narration)) factions.push(fp.faction);
  }

  for (const ak of ANIMAL_KEYWORDS) {
    if (ak.re.test(narration)) {
      animals.push(ak.species);
      subjects.push(ak.species);
    }
  }

  // Resolve pronoun "it" to recent animal/object when applicable
  if (animals.length === 0 && /\bit\b/i.test(narration) && context.lastAnimal && FIREARM_RE.test(narration)) {
    animals.push(context.lastAnimal);
    subjects.push(context.lastAnimal);
  }
  if (animals.length === 0 && /\bit\s+(wandered|ran|walked|crossed|strolled|trotted)\b/i.test(narration) && context.lastAnimal) {
    animals.push(context.lastAnimal);
    subjects.push(context.lastAnimal);
  }

  // Ensure matching animal CharacterDef is included in charactersNeeded
  for (const sp of animals) {
    const match = allCharacters.find((c) => c.outfit?.species === sp);
    if (match && !charactersNeeded.includes(match.id)) {
      charactersNeeded.push(match.id);
    }
    requiredVisuals.push(`animal:${sp}`);
  }

  if (FARMER_RE.test(narration)) {
    subjects.push('farmer');
    const farmerChar = allCharacters.find((c) => /farmer/i.test(c.name) || /farmer/i.test(c.role) || /farmer/i.test(c.id));
    if (farmerChar && !charactersNeeded.includes(farmerChar.id)) charactersNeeded.push(farmerChar.id);
    requiredVisuals.push('character:farmer');
  }

  if (RULER_RE.test(narration)) {
    subjects.push('emperor');
    const rulerChar = allCharacters.find(
      (c) => RULER_RE.test(c.name) || RULER_RE.test(c.role) || c.outfit?.hat === 'crown'
    );
    if (rulerChar && !charactersNeeded.includes(rulerChar.id)) charactersNeeded.push(rulerChar.id);
    requiredVisuals.push('character:royal_ruler');
  }

  if (OFFICER_RE.test(narration)) {
    subjects.push('officer');
    const offChar = allCharacters.find((c) => OFFICER_RE.test(c.name) || OFFICER_RE.test(c.role));
    if (offChar && !charactersNeeded.includes(offChar.id)) charactersNeeded.push(offChar.id);
  }

  // Quantity & crowd extraction
  let quantity: SentenceVisualAnalysis['quantity'] = 'single';
  let minActorCount = Math.max(1, charactersNeeded.length);
  let minVehicleCount = 0;
  let minStructureCount = 0;

  if (TWO_ARMIES_RE.test(narration)) {
    quantity = 'army';
    minActorCount = Math.max(minActorCount, 24);
    requiredVisuals.push('crowd:two_armies');
  } else if (/\bthousands\s+of\s+soldiers|soldiers\s+marched|historic\s+city.*soldiers|marched.*streets\b/i.test(narration)) {
    quantity = 'army';
    minActorCount = Math.max(minActorCount, 80);
    requiredVisuals.push('crowd:marching_army');
  } else if (ARMY_RE.test(narration)) {
    quantity = 'army';
    minActorCount = Math.max(minActorCount, 24);
    requiredVisuals.push('crowd:army');
  } else if (/\bmore\s+soldiers\b/i.test(narration) || /\b(crowd|mob|horde|regiments?|legions?)\b/i.test(narration)) {
    quantity = 'crowd';
    minActorCount = Math.max(minActorCount, 18);
    requiredVisuals.push('crowd:soldiers_large');
  } else if (SOLDIER_PLURAL_RE.test(narration)) {
    quantity = 'crowd';
    minActorCount = Math.max(minActorCount, 12);
    requiredVisuals.push('crowd:soldiers');
  } else if (SOLDIER_SINGULAR_RE.test(narration)) {
    quantity = 'single';
    minActorCount = Math.max(minActorCount, 1);
  }
  if (/\b(civilians|onlookers|citizens|spectators).*(watched|both\s+sides|sidewalk|street)\b/i.test(narration)) {
    quantity = 'army';
    minActorCount = Math.max(minActorCount, 80);
    requiredVisuals.push('crowd:sidewalk_civilians');
  }

  // Vehicles & ships & period cars
  if (/\b(warships|battleships|ships|vessels|frigates|fleet|armada)\b/i.test(narration)) {
    vehicles.push('warship');
    minVehicleCount = /\b(fleet|armada|warships)\b/i.test(narration) ? 3 : 2;
    if (quantity === 'single') quantity = 'fleet';
    requiredVisuals.push(`vehicle:warship>=${minVehicleCount}`);
  } else if (/\b(warship|battleship|ship|frigate)\b/i.test(narration)) {
    vehicles.push('warship');
    minVehicleCount = 1;
    requiredVisuals.push('vehicle:warship>=1');
  } else if (/\bboats?\b/i.test(narration)) {
    vehicles.push('boat');
    minVehicleCount = /\bboats\b/i.test(narration) ? 2 : 1;
    requiredVisuals.push(`vehicle:boat>=${minVehicleCount}`);
  }
  if (/\b(old\s+car|parked\s+car|car\s+parked|sedan|car\s+near\s+the\s+entrance)\b/i.test(narration)) {
    vehicles.push('car_sedan');
    minVehicleCount = Math.max(minVehicleCount, 1);
    requiredVisuals.push('vehicle:car_sedan');
  }
  if (/\b(sheriff|patrol\s+car|cruiser)\b/i.test(narration)) {
    vehicles.push('police_car');
    requiredVisuals.push('vehicle:police_car');
  }

  // Structures & environment props
  if (/\bpotato\s+patch\b/i.test(narration)) {
    structures.push('potato_patch');
    minStructureCount += 1;
    requiredVisuals.push('structure:potato_patch');
  } else if (/\b(crops|farm\s+patch|vegetable\s+patch|garden|field)\b/i.test(narration)) {
    structures.push('crops');
    minStructureCount += 1;
    requiredVisuals.push('structure:crops');
  }

  if (/\b(camp|camped|encampment|tents?)\b/i.test(narration)) {
    structures.push('tent');
    if (/\b(two|both)\b/i.test(narration) || /\barmies\b/i.test(narration)) {
      minStructureCount += 4;
      requiredVisuals.push('structure:two_military_camps');
    } else {
      minStructureCount += 2;
      requiredVisuals.push('structure:tent');
    }
  }

  if (/\b(claimed|flags?|banners?)\b/i.test(narration)) {
    structures.push('flag');
    requiredVisuals.push('structure:flag');
  }

  if (/\beiffel\s+tower\b|\brusting\s+tower\b|\btower\s+(?:would\s+be\s+sold|for\s+scrap|itself)\b|\bin\s+paris\b/i.test(narration)) {
    structures.push('eiffel_tower');
    minStructureCount += 1;
    requiredVisuals.push('landmark:eiffel_tower');
  }
  if (/\bby\s+train\b|\btrain\s+to\b|\btrain\s+station\b|\blocomo/i.test(narration)) {
    structures.push('train');
    minStructureCount += 1;
    requiredVisuals.push('landmark:train');
  }
  if (/\bhotel\b/i.test(narration)) {
    structures.push('hotel_facade');
    minStructureCount += 1;
    requiredVisuals.push('landmark:hotel_facade');
  }

  // Firearm / shooting detection
  if (FIREARM_RE.test(narration)) {
    const weaponProp = /\bmusket\b/i.test(narration)
      ? 'musket'
      : /\bshotgun\b/i.test(narration)
      ? 'shotgun'
      : /\bpistol\b/i.test(narration)
      ? 'pistol'
      : 'rifle';
    props.push(weaponProp);
    const shooter = subjects.find((s) => s !== animals[0]) || context.lastHumanSubject || 'shooter';
    const target = animals[0] || undefined;
    actions.push({ actor: shooter, action: 'shoot', target, prop: weaponProp });
    requiredVisuals.push(`prop:${weaponProp}`, 'action:shoot');
    if (target) requiredVisuals.push(`facing:${shooter}->${target}`);
  }

  // Signature / official document detection
  if (SIGN_RE.test(narration)) {
    props.push('document', 'quill');
    if (!structures.includes('desk')) {
      structures.push('desk');
      minStructureCount += 1;
    }
    actions.push({
      actor: subjects.includes('emperor') ? 'emperor' : 'signer',
      action: 'sign',
      prop: 'document',
    });
    requiredVisuals.push('prop:document', 'structure:desk', 'action:sign');
  }

  if (/\bsword\b/i.test(narration)) {
    props.push('sword');
    requiredVisuals.push('prop:sword');
  }

  if (/\bglar(e|ed|ing)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'armies', action: 'glare' });
    requiredVisuals.push('action:glare');
  }

  // Script-aware locomotion & physical acting beats
  if (/\b(ran|run|runs|running|sprinted|sprinting|rushed|rushing|dashed|fled|fleeing|chased)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'run' });
    requiredVisuals.push('action:run');
  } else if (/\b(walked|walk|walks|walking|strolled|strolling|stepped|approached|entered|crossed|climbed)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'walk' });
    requiredVisuals.push('action:walk');
  } else if (/\b(arriv(e|ed|ing)|march(ed|ing)?|wander(ed|ing)?)\b/i.test(narration)) {
    actions.push({
      actor: subjects[0] || 'group',
      action: /\bwander/i.test(narration) ? 'wander' : 'march',
    });
  }

  if (/\b(sat|sit|sits|sitting|seated|knelt|kneeling|rested)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'sit' });
    requiredVisuals.push('action:sit');
  }
  if (/\b(waved|wave|waving|greeted|beckoned)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'wave' });
    requiredVisuals.push('action:wave');
  }
  if (/\b(pointed|point|pointing|gestured)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'point' });
    requiredVisuals.push('action:point');
  }
  if (/\b(laughed|laugh|laughs|laughing|mocked|chuckled|giggled)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'laugh' });
    requiredVisuals.push('action:laugh');
  }
  if (/\b(cheered|celebrated|rejoiced|triumphed)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'celebrate' });
    requiredVisuals.push('action:celebrate');
  }
  if (/\b(gasped|shocked|startled|stunned|flinched|surprised)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'shock' });
    requiredVisuals.push('action:shock');
  } else if (/\b(react(ed|ing)?|recoiled|winced)\b/i.test(narration)) {
    actions.push({ actor: subjects[0] || 'lead', action: 'react' });
    requiredVisuals.push('action:react');
  }
  if (/\b(looked|look|looking|gazed|stared|peered|glanced|watched)\b/i.test(narration) && !actions.some((a) => a.action === 'glare')) {
    actions.push({ actor: subjects[0] || 'lead', action: 'look' });
    requiredVisuals.push('action:look');
  }

  // Additional general scenery & story props mentioned in narration
  if (/\b(crate|crates|barrel|cargo|chest|box)\b/i.test(narration)) {
    structures.push('crate');
    minStructureCount += 1;
    requiredVisuals.push('structure:crate');
  }
  if (/\b(lantern|lamp|torch)\b/i.test(narration)) {
    structures.push('lantern');
    minStructureCount += 1;
    requiredVisuals.push('structure:lantern');
  }
  if (/\b(boulder|boulders|giant rock|huge rock)\b/i.test(narration)) {
    structures.push('boulder');
    minStructureCount += 1;
    requiredVisuals.push('structure:boulder');
  }
  if (/\b(table|tables|dining|tavern table)\b/i.test(narration) && !structures.includes('desk')) {
    structures.push('table');
    minStructureCount += 1;
    requiredVisuals.push('structure:table');
  }
  if (/\b(tree|trees|oak|pine|woods|forest)\b/i.test(narration)) {
    structures.push('tree');
    minStructureCount += 1;
    requiredVisuals.push('structure:tree');
  }

  if (/\bgas\s*station|isolated\s*station|filling\s*station\b/i.test(narration)) {
    structures.push('gas_station', 'fuel_pump');
    minStructureCount += 2;
    requiredVisuals.push('structure:gas_station', 'structure:fuel_pump');
  }
  if (/\bstreetlight|street\s*lamp|flickering\b/i.test(narration)) {
    structures.push('streetlight');
    minStructureCount += 1;
    requiredVisuals.push('structure:streetlight');
  }

  // Rich procedural 3D item extraction from arbitrary narration sentences
  const SENTENCE_3D_ITEMS: Array<[RegExp, string]> = [
    [/\b(anvil)\b/i, 'Iron Anvil'],
    [/\b(forge|smithy|hearth)\b/i, 'Blacksmith Forge Hearth'],
    [/\b(brick\s+oven|bakery\s+oven|oven|kiln)\b/i, 'Brick Bakery Oven'],
    [/\b(pastry|display\s+case|bakery\s+counter)\b/i, 'Pastry Display Counter'],
    [/\b(locomotive|steam\s+train|train\s+engine|caboose)\b/i, 'Steam Locomotive'],
    [/\b(judge\s+bench|podium|lectern|gavel)\b/i, 'Judge Bench'],
    [/\b(telescope|spyglass|astrolabe)\b/i, 'Brass Telescope'],
    [/\b(cauldron|campfire|kettle)\b/i, 'Campfire Cauldron Tripod'],
    [/\b(grandfather\s+clock|pendulum\s+clock|clock)\b/i, 'Grandfather Clock'],
    [/\b(grand\s+piano|piano|organ)\b/i, 'Grand Piano'],
    [/\b(bookcase|bookshelf)\b/i, 'Library Bookcase'],
    [/\b(throne|royal\s+chair|altar)\b/i, 'Royal Throne'],
    [/\b(windmill|watermill)\b/i, 'Stone Windmill'],
    [/\b(market\s+stall|stall|booth|awning)\b/i, 'Market Stall Awning'],
    [/\b(carriage|wagon|stagecoach)\b/i, 'Covered Wagon'],
    [/\b(tavern\s+bar|bar\s+counter|saloon\s+bar)\b/i, 'Tavern Bar Counter'],
    [/\b(barrel|keg|cask)\b/i, 'Oak Barrel'],
    [/\b(treasure\s+chest|chest|strongbox)\b/i, 'Treasure Chest'],
  ];
  for (const [rx, itemName] of SENTENCE_3D_ITEMS) {
    if (rx.test(narration)) {
      const token = `custom_3d:${itemName}`;
      if (!structures.includes(token)) {
        structures.push(token);
        minStructureCount += 1;
        requiredVisuals.push(`structure:${itemName}`);
      }
    }
  }

  // Environment hint
  let environmentHint: EnvironmentBiome | null = null;
  if (/\b(gas\s*station|fuel\s*pump|highway.*station)\b/i.test(narration)) {
    environmentHint = 'highway_gas_station';
  } else if (/\b(historic\s*city|thousands\s+of\s+soldiers|both\s+sides\s+of\s+the\s+road)\b/i.test(narration)) {
    environmentHint = 'historic_street';
  } else if (/\b(island|coast|ocean|sea|warships?|navy|fleet)\b/i.test(narration)) {
    environmentHint = 'island_coast';
  } else if (/\b(signature|desk|study|palace|office|chamber)\b/i.test(narration)) {
    environmentHint = null; // keep story's primary biome or allow desk prop cleanly in any biome
  } else if (/\b(bridge|river)\b/i.test(narration)) {
    environmentHint = 'bridge_river';
  }

  // Camera framing
  let cameraFraming: SentenceVisualAnalysis['cameraFraming'] = 'medium';
  if (minActorCount >= 4 || minVehicleCount >= 1 || minStructureCount >= 2 || /\b(island|armies|warships|nearly went to war|giant|massive|huge)\b/i.test(narration)) {
    cameraFraming = 'wide';
  } else if (/\b(signature|only casualty|whispered|gasped|shocked|tears)\b/i.test(narration) && minActorCount <= 1) {
    cameraFraming = 'closeup';
  }

  return {
    sentenceIndex,
    narration,
    subjects: Array.from(new Set(subjects)),
    charactersNeeded: Array.from(new Set(charactersNeeded)),
    animals: Array.from(new Set(animals)),
    props: Array.from(new Set(props)),
    vehicles: Array.from(new Set(vehicles)),
    structures: Array.from(new Set(structures)),
    quantity,
    minActorCount,
    minVehicleCount,
    minStructureCount,
    factions: Array.from(new Set(factions)),
    actions,
    environmentHint,
    cameraFraming,
    requiredVisuals: Array.from(new Set(requiredVisuals)),
  };
}

export function analyzeScriptSentences(
  phrases: string[],
  allCharacters: CharacterDef[] = []
): SentenceVisualAnalysis[] {
  const ctx: AnalysisContext = {};
  return phrases.map((text, idx) => {
    const analysis = analyzeSentenceVisuals(text, idx, allCharacters, ctx);
    if (analysis.animals.length > 0) ctx.lastAnimal = analysis.animals[0];
    const nonAnimalSubj = analysis.subjects.find((s) => !analysis.animals.includes(s));
    if (nonAnimalSubj) ctx.lastHumanSubject = nonAnimalSubj;
    return analysis;
  });
}

export function mergeVisualAnalyses(
  det: SentenceVisualAnalysis,
  ai?: Partial<SentenceVisualAnalysis> | null
): SentenceVisualAnalysis {
  if (!ai) return det;
  return {
    ...det,
    subjects: Array.from(new Set([...det.subjects, ...(ai.subjects || [])])),
    charactersNeeded: Array.from(new Set([...det.charactersNeeded, ...(ai.charactersNeeded || [])])),
    animals: Array.from(new Set([...det.animals, ...(ai.animals || [])])),
    props: Array.from(new Set([...det.props, ...(ai.props || [])])),
    vehicles: Array.from(new Set([...det.vehicles, ...(ai.vehicles || [])])),
    structures: Array.from(new Set([...det.structures, ...(ai.structures || [])])),
    minActorCount: Math.max(det.minActorCount, ai.minActorCount || 0),
    minVehicleCount: Math.max(det.minVehicleCount, ai.minVehicleCount || 0),
    minStructureCount: Math.max(det.minStructureCount, ai.minStructureCount || 0),
    factions: Array.from(new Set([...det.factions, ...(ai.factions || [])])),
    actions: det.actions.length ? det.actions : ai.actions || [],
    environmentHint: det.environmentHint || ai.environmentHint || null,
    cameraFraming: det.cameraFraming === 'wide' || ai.cameraFraming === 'wide' ? 'wide' : det.cameraFraming,
    requiredVisuals: Array.from(new Set([...det.requiredVisuals, ...(ai.requiredVisuals || [])])),
  };
}

function isWeaponProp(prop?: string | null): boolean {
  return prop === 'rifle' || prop === 'musket' || prop === 'shotgun' || prop === 'pistol';
}

export function validateShotVisualCompleteness(
  shot: ShotSpec,
  analysis: SentenceVisualAnalysis,
  characters: CharacterDef[]
): ShotValidationResult {
  const missing: string[] = [];
  const fixesNeeded: string[] = [];
  const charById = new Map(characters.map((c) => [c.id, c]));

  const actorSpecies = new Set<string>(
    shot.actors.map((a) => charById.get(a.characterId)?.outfit?.species || 'human')
  );
  const actorChars = new Set(shot.actors.map((a) => a.characterId));

  // 1. Animals required
  for (const sp of analysis.animals) {
    if (!actorSpecies.has(sp)) {
      missing.push(`Missing animal species "${sp}"`);
      fixesNeeded.push(`Add ${sp} character to shot actors.`);
    }
  }

  // 2. Named/matched characters required
  for (const cid of analysis.charactersNeeded) {
    if (!actorChars.has(cid)) {
      const ch = charById.get(cid);
      missing.push(`Missing required character "${ch?.name || cid}"`);
      fixesNeeded.push(`Include characterId "${cid}" (${ch?.name || cid}) in shot.actors.`);
    }
  }

  // 3. Royal ruler figure check if no matched charId yet
  if (analysis.subjects.includes('emperor')) {
    const hasRoyal = shot.actors.some((a) => {
      const ch = charById.get(a.characterId);
      return ch && (RULER_RE.test(ch.name) || RULER_RE.test(ch.role) || ch.outfit?.hat === 'crown');
    });
    if (!hasRoyal) {
      missing.push('Missing royal/emperor figure in shot');
      fixesNeeded.push('Include an emperor/king character wearing a crown in shot.actors.');
    }
  }

  // 4. Firearms & shooting interaction
  const shootAction = analysis.actions.find((ac) => ac.action === 'shoot');
  if (shootAction) {
    const shooter = shot.actors.find(
      (a) => isWeaponProp(a.prop) || a.action === 'shoot' || a.action === 'aim'
    );
    if (!shooter || !isWeaponProp(shooter.prop)) {
      missing.push('Missing firearm prop (rifle/musket) on shooter');
      fixesNeeded.push('Equip shooter actor with prop: "rifle" (or musket/shotgun), action: "shoot", and flashAtStart: true.');
    } else if (shooter.action !== 'shoot' && shooter.action !== 'aim') {
      missing.push('Shooter is holding weapon passively without aiming/shooting action');
      fixesNeeded.push('Set shooter action: "shoot", view: "side", and targetCharacterId pointing to target.');
    }
    if (shootAction.target && shot.actors.length >= 2) {
      const targetActor = shot.actors.find((a) => {
        const ch = charById.get(a.characterId);
        return ch?.outfit?.species === shootAction.target || a.characterId === shootAction.target;
      });
      if (shooter && targetActor) {
        if (shooter.view !== 'side') {
          missing.push('Shooter is not in side profile facing target');
          fixesNeeded.push('Set shooter view: "side" and targetCharacterId to the target so shooter aims toward target.');
        }
        if (shooter.dirX !== undefined) {
          const toTargetX = targetActor.x - shooter.x;
          if (Math.abs(toTargetX) > 0.1 && Math.sign(shooter.dirX) !== Math.sign(toTargetX)) {
            missing.push('Shooter is facing away from target');
            fixesNeeded.push('Aim shooter dirX toward target character.');
          }
        } else if (!shooter.targetCharacterId) {
          missing.push('Shooter has no targetCharacterId or facing vector toward target');
          fixesNeeded.push(`Set shooter targetCharacterId: "${targetActor.characterId}".`);
        }
      }
    }
    if (!shot.flashAtStart) {
      missing.push('Missing gunshot muzzle flash (flashAtStart)');
      fixesNeeded.push('Set flashAtStart: true and add crack_sharp SFX cue.');
    }
  }

  // 5. Signing / document scene
  const signAction = analysis.actions.find((ac) => ac.action === 'sign');
  if (signAction) {
    const hasDocProp = shot.actors.some((a) => a.prop === 'document' || a.prop === 'quill' || a.action === 'sign');
    const hasDeskObj = (shot.sceneObjects || []).some((o) => o.kind === 'desk');
    const hasDocObj = (shot.sceneObjects || []).some((o) => o.kind === 'document');
    if (!hasDocProp && !hasDocObj) {
      missing.push('Missing document/quill prop for signing');
      fixesNeeded.push('Give signing character prop: "document" and action: "sign".');
    }
    if (!hasDeskObj) {
      missing.push('Missing desk scene object for signing scene');
      fixesNeeded.push('Add a "desk" (with document) in shot.sceneObjects.');
    }
  }

  const matchesGeneratedObjectKey = (o: SceneObjectPlacement, rawKey: string): boolean => {
    if (o.kind !== 'custom_3d' && o.kind !== 'generated_prop') return false;
    const stripped = rawKey.startsWith('custom_3d:')
      ? rawKey.slice(10)
      : rawKey.startsWith('generated_prop:')
        ? rawKey.slice(15)
        : rawKey;
    const normKey = stripped.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!normKey) return false;
    const candidates = [o.label, o.modelSpec?.name, o.modelId, o.assetId].filter(Boolean) as string[];
    return candidates.some((c) => {
      const normCand = c.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      return normCand === normKey || normCand.includes(normKey) || normKey.includes(normCand);
    });
  };

  // 6. Vehicles (warships / boats only — land cars handled per-biome)
  const wantsMarineShips = analysis.vehicles.includes('warship') || analysis.vehicles.includes('boat');
  if (wantsMarineShips && analysis.minVehicleCount > 0) {
    const vehicleObjs = (shot.sceneObjects || []).filter(
      (o) =>
        o.kind === 'warship' ||
        o.kind === 'boat' ||
        matchesGeneratedObjectKey(o, 'warship') ||
        matchesGeneratedObjectKey(o, 'boat')
    );
    if (vehicleObjs.length < analysis.minVehicleCount) {
      missing.push(`Expected >= ${analysis.minVehicleCount} ship/boat objects, found ${vehicleObjs.length}`);
      fixesNeeded.push(`Add ${analysis.minVehicleCount} warship/boat entries in shot.sceneObjects positioned in open water.`);
    }
  }

  // 7. Crowds & Armies
  const totalCrowdCount = (shot.crowds || []).reduce((sum, c) => sum + Math.max(0, c.count || 0), 0);
  const totalHumanSoldiers = totalCrowdCount + shot.actors.length;
  if (analysis.minActorCount >= 4 && totalHumanSoldiers < analysis.minActorCount) {
    missing.push(`Expected army/crowd >= ${analysis.minActorCount} figures, found ${totalHumanSoldiers}`);
    fixesNeeded.push(`Add CrowdFormationSpec entries in shot.crowds totaling >= ${analysis.minActorCount} soldiers.`);
  }
  if (analysis.requiredVisuals.includes('crowd:two_armies')) {
    const distinctCrowds = (shot.crowds || []).length;
    if (distinctCrowds < 2) {
      missing.push(`Expected two distinct opposing army formations, found ${distinctCrowds}`);
      fixesNeeded.push('Add 2 separate CrowdFormationSpec formations on opposite sides facing each other.');
    }
  }

  // 8. Structures (potato_patch, crops, tent, camp, custom_3d, generated_prop)
  for (const st of analysis.structures) {
    const stStr = String(st ?? '');
    const matches = (shot.sceneObjects || []).filter(
      (o) =>
        o.kind === st ||
        (st === 'tent' && o.kind === 'camp') ||
        (st === 'potato_patch' && o.kind === 'crops') ||
        matchesGeneratedObjectKey(o, stStr)
    );
    if (matches.length === 0) {
      missing.push(`Missing structure "${st}" in sceneObjects`);
      fixesNeeded.push(`Add "${st}" to shot.sceneObjects.`);
    } else if (analysis.requiredVisuals.includes('structure:two_military_camps') && st === 'tent' && matches.length < 2) {
      missing.push('Expected tents/camps for both armies');
      fixesNeeded.push('Add military tents on both sides in shot.sceneObjects.');
    }
  }

  // 9. Wide camera framing check for ships/armies
  if (analysis.cameraFraming === 'wide' && (analysis.minVehicleCount > 0 || analysis.minActorCount >= 5)) {
    const startDist = Math.hypot(
      shot.camStartPos[0] - shot.camStartLook[0],
      shot.camStartPos[1] - shot.camStartLook[1],
      shot.camStartPos[2] - shot.camStartLook[2]
    );
    if (startDist < 7.0) {
      missing.push(`Camera too close (${startDist.toFixed(1)}m) for wide fleet/army composition`);
      fixesNeeded.push('Pull camStartPos / camEndPos back >= 12m so full formation or ships are clearly framed.');
    }
  }

  return {
    valid: missing.length === 0,
    missing,
    fixesNeeded,
  };
}

const HEADLINE_STOP_WORDS = new Set([
  'in', 'a', 'an', 'the', 'named', 'read', 'reads', 'reading', 'newspaper', 'newspapers',
  'papers', 'paper', 'said', 'it', 'was', 'were', 'is', 'are', 'and', 'to', 'for', 'about',
  'that', 'this', 'again', 'on', 'of', 'with', 'at', 'by', 'from', 'into', 'as', 'his', 'her',
  'he', 'she', 'they', 'their', 'him', 'them', 'man', 'con', 'one', 'then', 'came', 'back',
  'try', 'closeup', 'close', 'up', 'medium', 'wide', 'establishing', 'shot', 'reacting',
  'headline', 'breaking', 'news',
]);

export function deriveNewspaperHeadline(shot: Partial<ShotSpec>): string {
  const existing = (shot.sceneObjects || []).find((o) => o.kind === 'newspaper')?.label?.trim();
  if (existing && !/breaking\s*news/i.test(existing)) {
    return existing.toUpperCase().slice(0, 28);
  }
  const source = (shot.narration || shot.sceneDescription || shot.title || '').trim();
  const rawTokens = source
    .replace(/[^a-zA-Z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const picked: string[] = [];
  for (const tok of rawTokens) {
    const clean = tok.toLowerCase().replace(/^'+|'+$/g, '');
    if (clean.length < 2 || HEADLINE_STOP_WORDS.has(clean)) continue;
    if (!picked.includes(tok.toUpperCase())) {
      picked.push(tok.toUpperCase());
    }
    if (picked.length >= 4) break;
  }
  if (picked.length >= 2) {
    return picked.join(' ').slice(0, 28);
  }
  const fallbackTitle = (shot.title || 'DAILY EDITION').trim().toUpperCase();
  if (!/breaking\s*news/i.test(fallbackTitle) && fallbackTitle.length > 0) {
    return fallbackTitle.slice(0, 28);
  }
  return 'PARIS DAILY EDITION';
}

const NON_OCCLUDING_KINDS = new Set<SceneObjectKind>([
  'train_track',
  'potato_patch',
  'crops',
  'eiffel_tower',
  'historic_building',
  'hotel_facade',
  'warship',
  'boat',
  'gas_station',
  'streetlight',
]);

export function resolveSceneObjectsForShotFraming(
  shot: ShotSpec,
  characters: ReadonlyArray<CharacterDef>,
  biome: EnvironmentBiome
): ShotSpec {
  const objs = (shot.sceneObjects || []).map((o) => ({ ...o }));
  if (objs.length === 0) return shot;

  const actors = (shot.actors || []).map((a) => ({ ...a }));
  const charById = new Map(characters.map((c) => [c.id, c]));
  const terrP = shot.terrainProgress ?? 0;
  const shotType = resolveStoryShotType(shot);
  const isCloseupOrMedium =
    shotType === 'closeup' ||
    shotType === 'extreme_closeup' ||
    shotType === 'reaction' ||
    shotType === 'medium' ||
    shotType === 'two_shot' ||
    shotType === 'ots';

  const primaryIdx = actors.findIndex(
    (a) => a.characterId === shot.speakerId || a.characterId === shot.followActorId
  );
  const primary = actors[primaryIdx >= 0 ? primaryIdx : 0];
  const headline = deriveNewspaperHeadline(shot);

  for (let idx = 0; idx < objs.length; idx++) {
    const o = objs[idx];
    if (!o.id) o.id = `${o.kind}_${shot.index}_${idx}`;

    // Item 3b: newspaper headline & prop/beside placement
    if (o.kind === 'newspaper') {
      if (!o.label || /breaking\s*news/i.test(o.label)) {
        o.label = headline;
      }
      if (
        primary &&
        !primary.heldObjectId &&
        primary.action !== 'shoot' &&
        primary.action !== 'sign' &&
        primary.prop !== 'document' &&
        primary.prop !== 'quill'
      ) {
        primary.heldObjectId = o.id;
        o.carriedByActorId = primary.characterId;
        o.x = Number((primary.x + 0.48).toFixed(2));
        o.z = Number(primary.z.toFixed(2));
      } else if (primary && Math.hypot(o.x - primary.x, o.z - primary.z) < 0.85) {
        o.x = Number((primary.x + (o.x >= primary.x ? 0.95 : -0.95)).toFixed(2));
      }
    }

    // Ensure seats (bench/chair) for sitting actors are behind actor center so backrest never hides actor
    if (o.kind === 'bench' || o.kind === 'chair') {
      const sitter = actors.find(
        (a) => a.mode === 'sit' && Math.hypot(a.x - o.x, a.z - o.z) < 1.35
      );
      if (sitter && o.z >= sitter.z - 0.14) {
        o.x = sitter.x;
        o.z = Number((sitter.z - 0.24).toFixed(2));
      }
    }
  }

  // Item 3a: in close-ups & mediums, no non-seat foreground scene object may cover > 15% of principal actors' screen boxes
  if (isCloseupOrMedium && primary) {
    const actorHelpers = actors.map((act) => {
      const ch = charById.get(act.characterId);
      return {
        act,
        h: getActorWorldHeight(ch?.outfit?.species, act.mode, ch?.outfit?.build, act.scale ?? 1),
        endX: act.moveToX ?? act.x,
        endZ: act.moveToZ ?? act.z,
      };
    });

    const maxOverlapForObject = (candObj: SceneObjectPlacement): number => {
      let maxOv = 0;
      for (const ah of actorHelpers) {
        const poses: Array<{ pos: Vec3; look: Vec3; fov: number; ax: number; az: number }> = [
          { pos: shot.camStartPos, look: shot.camStartLook, fov: shot.fovStart || 40, ax: ah.act.x, az: ah.act.z },
          { pos: shot.camEndPos, look: shot.camEndLook, fov: shot.fovEnd || 38, ax: ah.endX, az: ah.endZ },
        ];
        for (const pose of poses) {
          const agy = groundAt(pose.ax, pose.az, terrP, biome);
          const actorBox = projectActorScreenBox({
            id: ah.act.characterId,
            x: pose.ax,
            groundY: agy,
            z: pose.az,
            height: ah.h,
            camPos: pose.pos,
            camLook: pose.look,
            fovDeg: pose.fov,
            aspect: 9 / 16,
            rollDeg: shot.rollDeg || 0,
          });
          const ogy = groundAt(candObj.x, candObj.z, terrP, biome);
          const objBox = projectSceneObjectScreenBox({
            id: candObj.id || candObj.kind,
            obj: candObj,
            groundY: ogy,
            camPos: pose.pos,
            camLook: pose.look,
            fovDeg: pose.fov,
            aspect: 9 / 16,
            rollDeg: shot.rollDeg || 0,
            carrier: candObj.carriedByActorId
              ? {
                  x: pose.ax,
                  y: agy,
                  z: pose.az,
                  scale: ah.act.scale ?? 1,
                  kind: ah.act.view || 'front',
                  dir: [ah.act.dirX ?? 0, ah.act.dirZ ?? 1],
                }
              : undefined,
          });
          if (objBox.inFrame && objBox.minDepth <= actorBox.depth + 0.25) {
            maxOv = Math.max(maxOv, computeScreenBoxOverlapFraction(objBox, actorBox));
          }
        }
      }
      return maxOv;
    };

    const fdx = shot.camStartLook[0] - shot.camStartPos[0];
    const fdz = shot.camStartLook[2] - shot.camStartPos[2];
    const fl = Math.hypot(fdx, fdz) || 1;
    const fx = fdx / fl;
    const fz = fdz / fl;
    const rx = -fz;
    const rz = fx;
    const maxAbsX = biome === 'historic_street' ? 5.4 : biome === 'supermarket' ? 4.8 : 12;

    for (let idx = 0; idx < objs.length; idx++) {
      const o = objs[idx];
      if (NON_OCCLUDING_KINDS.has(o.kind) || o.carriedByActorId) continue;
      if (
        (o.kind === 'bench' || o.kind === 'chair') &&
        actors.some((a) => a.mode === 'sit' && o.z <= a.z - 0.14 && Math.hypot(a.x - o.x, a.z - o.z) < 1.35)
      ) {
        continue;
      }

      let curOv = maxOverlapForObject(o);
      if (curOv <= 0.15) continue;

      const signPref = o.x >= primary.x ? 1 : -1;
      const candidates: Array<[number, number]> = [];
      const baseSpan = o.kind === 'desk' || o.kind === 'table' ? [1.35, 1.65, 1.95, 2.25] : [0.95, 1.25, 1.6, 2.0];
      for (const dist of baseSpan) {
        for (const sgn of [signPref, -signPref]) {
          candidates.push([
            Math.max(-maxAbsX, Math.min(maxAbsX, primary.x + rx * (sgn * dist))),
            primary.z + rz * (sgn * dist) + 0.1,
          ]);
        }
      }
      // Also test placing behind the primary actor along forward vector
      candidates.push([
        Math.max(-maxAbsX, Math.min(maxAbsX, primary.x + rx * signPref * 0.9)),
        primary.z + fz * 1.15,
      ]);

      let bestCand = { x: o.x, z: o.z, ov: curOv };
      for (const [cx, cz] of candidates) {
        const testObj = { ...o, x: Number(cx.toFixed(2)), z: Number(cz.toFixed(2)) };
        const ov = maxOverlapForObject(testObj);
        if (ov < bestCand.ov - 1e-4) {
          bestCand = { x: testObj.x, z: testObj.z, ov };
          if (ov <= 0.15) break;
        }
      }
      o.x = bestCand.x;
      o.z = bestCand.z;
    }
  }

  // Item 5: Keep landmarks (built-in or landmark generated_prop) >= 18m from camera and >= 3m sideways from primary actor's head line
  if (primary || objs.some((o) => isLandmarkSceneObject(o))) {
    const sampleCamAt = (t: number): Vec3 => {
      const s = shot.camStartPos || [0, 2, 16];
      const e = shot.camEndPos || s;
      if (shot.camVia) {
        const omt = 1 - t;
        return [
          omt * omt * s[0] + 2 * omt * t * shot.camVia[0] + t * t * e[0],
          omt * omt * s[1] + 2 * omt * t * shot.camVia[1] + t * t * e[1],
          omt * omt * s[2] + 2 * omt * t * shot.camVia[2] + t * t * e[2],
        ];
      }
      return [
        s[0] + (e[0] - s[0]) * t,
        s[1] + (e[1] - s[1]) * t,
        s[2] + (e[2] - s[2]) * t,
      ];
    };
    const sampleActorAt = (t: number): [number, number] =>
      primary
        ? [
            primary.x + ((primary.moveToX ?? primary.x) - primary.x) * t,
            primary.z + ((primary.moveToZ ?? primary.z) - primary.z) * t,
          ]
        : [shot.camStartLook?.[0] ?? 0, shot.camStartLook?.[2] ?? 0];
    const minSidewaysClearance = (lx: number, lz: number): number => {
      if (!primary) return Infinity;
      let minSide = Infinity;
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const cam = sampleCamAt(t);
        const { along, sideways } = computeLandmarkHeadLineOffset([lx, lz], sampleActorAt(t), [cam[0], cam[2]]);
        if (along > 0) {
          minSide = Math.min(minSide, Math.abs(sideways));
        }
      }
      return minSide;
    };
    const minCameraDistance = (lx: number, lz: number): number => {
      let minD = Infinity;
      for (const t of [0, 0.5, 1]) {
        const cam = sampleCamAt(t);
        minD = Math.min(minD, Math.hypot(lx - cam[0], lz - cam[2]));
      }
      return minD;
    };

    const sCam = sampleCamAt(0.5);
    const sLook = shot.camStartLook || [0, 1.2, 0];
    const fdx = sLook[0] - sCam[0];
    const fdz = sLook[2] - sCam[2];
    const fLen = Math.hypot(fdx, fdz) || 1;
    const fx = fdx / fLen;
    const fz = fdz / fLen;

    for (const o of objs) {
      if (!isLandmarkSceneObject(o)) continue;
      const curMinSide = minSidewaysClearance(o.x, o.z);
      const curMinCam = minCameraDistance(o.x, o.z);
      if (curMinSide >= 3.05 && curMinCam >= 18.0) continue;

      const corridorMaxX =
        o.kind === 'eiffel_tower' && biome === 'historic_street'
          ? 6.4
          : biome === 'historic_street'
            ? 8.5
            : 16.0;
      const zDepths =
        curMinCam >= 18.0
          ? [o.z]
          : [
              o.z,
              Number((sCam[2] + fz * 20).toFixed(2)),
              Number((sCam[2] + fz * 26).toFixed(2)),
              Number((sCam[2] + fz * 34).toFixed(2)),
              o.z - 12,
              o.z - 22,
            ];

      const candidates: Array<{ x: number; z: number; minSide: number; minCam: number; penalty: number }> = [];
      const maxSteps = Math.floor(corridorMaxX * 2);
      for (const cz of zDepths) {
        for (let step = 6; step <= maxSteps; step++) {
          const mag = step * 0.5;
          for (const sgn of [1, -1]) {
            const cx = Number((sgn * mag).toFixed(2));
            if (Math.abs(cx) > corridorMaxX) continue;
            const minSide = minSidewaysClearance(cx, cz);
            const minCam = minCameraDistance(cx, cz);
            candidates.push({
              x: cx,
              z: cz,
              minSide,
              minCam,
              penalty: Math.abs(cx - o.x) * 0.15 + Math.abs(cx) * 0.05 + Math.abs(cz - o.z) * 0.04,
            });
          }
        }
      }

      const passing = candidates.filter((c) => c.minSide >= 3.05 && c.minCam >= 18.0);
      if (passing.length > 0) {
        passing.sort((a, b) => a.penalty - b.penalty);
        o.x = passing[0].x;
        o.z = passing[0].z;
      } else {
        const sidePassing = candidates.filter((c) => c.minSide >= 3.05);
        if (sidePassing.length > 0) {
          sidePassing.sort((a, b) => b.minCam - a.minCam || a.penalty - b.penalty);
          o.x = sidePassing[0].x;
          o.z = sidePassing[0].z;
        } else if (candidates.length > 0) {
          candidates.sort((a, b) => b.minSide - a.minSide || b.minCam - a.minCam);
          if (candidates[0].minSide > curMinSide || candidates[0].minCam > curMinCam) {
            o.x = candidates[0].x;
            o.z = candidates[0].z;
          }
        }
      }
    }
  }

  // Item 5 (Establishing): ensure lower half of frame has foreground grounded props (not just plain ground)
  if (shotType === 'establishing' && primary) {
    const camPos = shot.camStartPos || [0, 1.5, 18];
    const camLook = shot.camStartLook || [primary.x, 1.0, primary.z];
    const fov = shot.fovStart || 42;
    const hasLowerHalfProp = objs.some((o) => {
      if (o.carriedByActorId || LANDMARK_OBJECT_KINDS.has(o.kind)) return false;
      const ogy = groundAt(o.x, o.z, terrP, biome);
      const b = projectSceneObjectScreenBox({
        id: o.id || o.kind,
        obj: o,
        groundY: ogy,
        camPos,
        camLook,
        fovDeg: fov,
        aspect: 9 / 16,
        rollDeg: shot.rollDeg || 0,
      });
      return b.inFrame && b.y1 > 0.56 && b.x1 > 0.05 && b.x0 < 0.95;
    });

    if (!hasLowerHalfProp) {
      const fdx = primary.x - camPos[0];
      const fdz = primary.z - camPos[2];
      const fLen = Math.hypot(fdx, fdz) || 1;
      const fx = fdx / fLen;
      const fz = fdz / fLen;
      const rx = -fz;
      const rz = fx;
      const fgDist = Math.min(fLen * 0.68, Math.max(2.6, fLen - 2.4));
      const lat = fgDist * Math.tan((fov * Math.PI) / 360) * (9 / 16) * 0.62;
      const kind: SceneObjectKind =
        biome === 'historic_street' || biome === 'town_square'
          ? 'bench'
          : biome === 'mountain_village' || biome === 'island_coast' || biome === 'castle_cliff'
          ? 'boulder'
          : 'crate';
      const fxPos = Number((camPos[0] + fx * fgDist - rx * lat).toFixed(2));
      const fzPos = Number((camPos[2] + fz * fgDist - rz * lat).toFixed(2));
      objs.push({
        id: `${kind}_fg_${shot.index}`,
        kind,
        x: fxPos,
        y: Number(groundAt(fxPos, fzPos, terrP, biome).toFixed(3)),
        z: fzPos,
        rotY: 0.4,
      });
    }
  }

  return {
    ...shot,
    actors,
    sceneObjects: objs,
  };
}

/**
 * Places a generated or built-in prop into a shot safely:
 * - Landmarks are placed >= 18m from camera and >= 3m to the side of the primary actor's head line.
 * - No placed prop may cause FACE_HIDDEN, OBJECT_OCCLUDES_ACTOR, or WALL_DOMINATES_FRAME.
 */
export function placePropInShotSafely(
  candidate: SceneObjectPlacement,
  shot: ShotSpec,
  existingObjects: ReadonlyArray<SceneObjectPlacement>,
  biome: EnvironmentBiome,
  characters: ReadonlyArray<CharacterDef> = []
): SceneObjectPlacement {
  const terrP = shot.terrainProgress ?? 0;
  const aspect = 9 / 16;
  const charById = new Map(characters.map((c) => [c.id, c]));
  const primary =
    (shot.actors || []).find(
      (a) => a.characterId === shot.speakerId || a.characterId === shot.followActorId
    ) || shot.actors?.[0];

  const isLandmark = isLandmarkSceneObject(candidate);
  const obs = extractSceneObjectObstacles([candidate])[0];
  const isLarge =
    isLandmark ||
    (obs ? obs.height >= 1.8 || Math.max(obs.halfW, obs.halfD) >= 1.0 : false);

  const sampleCamAt = (t: number): { pos: Vec3; look: Vec3; fov: number } => {
    const sPos = shot.camStartPos || [0, 1.5, 16];
    const ePos = shot.camEndPos || sPos;
    const sLook = shot.camStartLook || [0, 1.2, 0];
    const eLook = shot.camEndLook || sLook;
    const sFov = shot.fovStart || 40;
    const eFov = shot.fovEnd || sFov;
    return {
      pos: [
        sPos[0] + (ePos[0] - sPos[0]) * t,
        sPos[1] + (ePos[1] - sPos[1]) * t,
        sPos[2] + (ePos[2] - sPos[2]) * t,
      ],
      look: [
        sLook[0] + (eLook[0] - sLook[0]) * t,
        sLook[1] + (eLook[1] - sLook[1]) * t,
        sLook[2] + (eLook[2] - sLook[2]) * t,
      ],
      fov: sFov + (eFov - sFov) * t,
    };
  };

  const midCam = sampleCamAt(0.5);
  const fdx = midCam.look[0] - midCam.pos[0];
  const fdz = midCam.look[2] - midCam.pos[2];
  const fLen = Math.hypot(fdx, fdz) || 1;
  const fx = fdx / fLen;
  const fz = fdz / fLen;
  const rx = -fz;
  const rz = fx;

  const anchorX = primary?.x ?? midCam.look[0] ?? 0;
  const anchorZ = primary?.z ?? midCam.look[2] ?? 0;

  const actorBlockers: SceneObjectPlacement[] = (shot.actors || []).map((a, aIdx) => ({
    id: `__actor_blocker_${aIdx}`,
    kind: 'crate' as SceneObjectKind,
    x: a.x,
    z: a.z,
  }));

  const corridorMaxX = biome === 'historic_street' ? 8.2 : biome === 'supermarket' ? 4.2 : 16;

  const evaluateCandidate = (rawX: number, rawZ: number) => {
    const clampedX = Math.max(-corridorMaxX, Math.min(corridorMaxX, rawX));
    const clampedZ = Math.max(-52, Math.min(40, rawZ));
    const draft: SceneObjectPlacement = {
      ...candidate,
      x: Number(clampedX.toFixed(2)),
      z: Number(clampedZ.toFixed(2)),
    };
    const placed = isLandmark
      ? {
          ...draft,
          y: draft.y ?? Number(groundAt(draft.x, draft.z, terrP, biome).toFixed(3)),
        }
      : placeObjectCollisionFree(
          draft,
          [...existingObjects, ...actorBlockers],
          biome,
          terrP
        );
    // Keep historic_street landmarks/large props inside avenue bounds after collision adjustment
    if (biome === 'historic_street' && Math.abs(placed.x) > corridorMaxX) {
      placed.x = Number((Math.sign(placed.x) * corridorMaxX).toFixed(2));
      placed.y = Number(groundAt(placed.x, placed.z, terrP, biome).toFixed(3));
    }

    let minCamDist = Infinity;
    let minSideways = Infinity;
    let minAlong = Infinity;
    let maxWallCov = 0;
    let occludesPrimary = false;
    let outOfViewCount = 0;

    for (const t of [0, 0.5, 1]) {
      const cam = sampleCamAt(t);
      const camDist = Math.hypot(placed.x - cam.pos[0], placed.z - cam.pos[2]);
      if (camDist < minCamDist) minCamDist = camDist;

      const actX = primary ? primary.x + ((primary.moveToX ?? primary.x) - primary.x) * t : cam.look[0];
      const actZ = primary ? primary.z + ((primary.moveToZ ?? primary.z) - primary.z) * t : cam.look[2];
      const hl = computeLandmarkHeadLineOffset([placed.x, placed.z], [actX, actZ], [cam.pos[0], cam.pos[2]]);
      if (hl.along < minAlong) minAlong = hl.along;
      if (hl.along > 0 && Math.abs(hl.sideways) < minSideways) {
        minSideways = Math.abs(hl.sideways);
      }

      const ogy = groundAt(placed.x, placed.z, terrP, biome);
      const objBox = projectSceneObjectScreenBox({
        id: placed.id || candidate.kind,
        obj: placed,
        groundY: ogy,
        camPos: cam.pos,
        camLook: cam.look,
        fovDeg: cam.fov,
        aspect,
        rollDeg: 0,
      });
      if (!objBox.inFrame) outOfViewCount++;

      if (primary) {
        const ch = charById.get(primary.characterId);
        const species = ch?.outfit?.species || 'human';
        const pGy = groundAt(actX, actZ, terrP, biome);
        const pHeight = getActorWorldHeight(species, primary.mode, ch?.outfit?.build, 1);
        const pBox = projectActorScreenBox({
          id: primary.characterId,
          x: actX,
          groundY: pGy,
          z: actZ,
          height: pHeight,
          camPos: cam.pos,
          camLook: cam.look,
          fovDeg: cam.fov,
          aspect,
          rollDeg: 0,
        });
        if (objBox.inFrame && objBox.minDepth <= pBox.depth + 0.35) {
          const faceBox = {
            x0: pBox.x0 + (pBox.x1 - pBox.x0) * 0.2,
            x1: pBox.x1 - (pBox.x1 - pBox.x0) * 0.2,
            y0: pBox.y0,
            y1: pBox.y0 + (pBox.y1 - pBox.y0) * 0.34,
            inFrame: pBox.inFrame,
          };
          const bodyOv = computeScreenBoxOverlapFraction(objBox, pBox);
          const faceOv = computeScreenBoxOverlapFraction(objBox, faceBox);
          const centralBand = Math.min(objBox.x1, 0.65) > Math.max(objBox.x0, 0.35);
          const intersects =
            Math.min(objBox.x1, pBox.x1) > Math.max(objBox.x0, pBox.x0) &&
            Math.min(objBox.y1, pBox.y1) > Math.max(objBox.y0, pBox.y0);
          if (bodyOv > 0.12 || faceOv > 0.02 || (centralBand && intersects)) {
            occludesPrimary = true;
          }
        }
      }

      const focusGroundY = groundAt(actX, actZ, terrP, biome);
      const hw = measureShotHorizonAndWall({
        camPos: cam.pos,
        camLook: cam.look,
        fovDeg: cam.fov,
        aspect,
        biome,
        terrP,
        focusGroundY,
        sceneObjects: [...existingObjects, placed],
      });
      if (hw.wallCoverageFraction > maxWallCov) {
        maxWallCov = hw.wallCoverageFraction;
      }
    }

    const landmarkOk = !isLandmark || (minCamDist >= 18.2 && minAlong > 0 && minSideways >= 3.15);
    const framingOk = !occludesPrimary && maxWallCov <= 0.38;
    return {
      placed,
      valid: landmarkOk && framingOk,
      landmarkOk,
      framingOk,
      occludesPrimary,
      maxWallCov,
      minCamDist,
      minSideways,
      outOfViewCount,
    };
  };

  const rawCandidates: Array<[number, number]> = [];
  if (isLandmark) {
    const camDists = [20, 24, 30, 38, 46];
    const sides = [3.6, -3.6, 4.8, -4.8, 6.2, -6.2, 7.8, -7.8];
    for (const d of camDists) {
      for (const s of sides) {
        rawCandidates.push([
          midCam.pos[0] + fx * d + rx * s,
          midCam.pos[2] + fz * d + rz * s,
        ]);
      }
    }
  } else if (isLarge) {
    const backs = [3.0, 6.0, 10.0, 15.0, 22.0, 30.0];
    const sides = [2.8, -2.8, 3.8, -3.8, 5.2, -5.2, 6.8, -6.8];
    for (const b of backs) {
      for (const s of sides) {
        rawCandidates.push([
          anchorX + fx * b + rx * s,
          anchorZ + fz * b + rz * s,
        ]);
      }
    }
  } else {
    const sides = [1.4, -1.4, 2.0, -2.0, 2.8, -2.8, 3.6, -3.6];
    const backs = [0.3, 1.2, 2.4, 4.0];
    for (const b of backs) {
      for (const s of sides) {
        rawCandidates.push([
          anchorX + fx * b + rx * s,
          anchorZ + fz * b + rz * s,
        ]);
      }
    }
  }

  let bestValid: ReturnType<typeof evaluateCandidate> | null = null;
  let bestFallback: ReturnType<typeof evaluateCandidate> | null = null;

  for (const [cx, cz] of rawCandidates) {
    const res = evaluateCandidate(cx, cz);
    if (res.valid) {
      if (
        !bestValid ||
        res.outOfViewCount < bestValid.outOfViewCount ||
        (res.outOfViewCount === bestValid.outOfViewCount && res.maxWallCov < bestValid.maxWallCov)
      ) {
        bestValid = res;
        if (res.outOfViewCount === 0 && res.maxWallCov <= 0.30) break;
      }
    } else if (
      !bestFallback ||
      (res.landmarkOk && !bestFallback.landmarkOk) ||
      (res.framingOk && !bestFallback.framingOk) ||
      (!res.occludesPrimary && bestFallback.occludesPrimary) ||
      res.maxWallCov < bestFallback.maxWallCov
    ) {
      bestFallback = res;
    }
  }

  return (bestValid || bestFallback)?.placed ?? candidate;
}

function defaultSoldierOutfitForFaction(faction?: 'american' | 'british' | 'german' | 'neutral') {
  if (faction === 'neutral') {
    return { jacket: '#4e5d52', pants: '#2c2520', hat: 'flat_cap' as const, rifle: false };
  }
  if (faction === 'british') {
    return { jacket: '#b91c1c', pants: '#e2e8f0', hat: 'shako_tall' as const, belt: '#f8fafc', rifle: true };
  }
  if (faction === 'german') {
    return { jacket: '#1e3a5f', pants: '#334155', hat: 'shako' as const, belt: '#d4af37', rifle: true };
  }
  return { jacket: '#23477d', pants: '#3b4a64', hat: 'cap' as const, cap: '#1e3a6e', belt: '#d6c3a5', rifle: true };
}

export function repairShotWithVisualAnalysis(
  shot: ShotSpec,
  analysis: SentenceVisualAnalysis,
  characters: CharacterDef[],
  defaultBiome: EnvironmentBiome
): ShotSpec {
  const biome = shot.environment || analysis.environmentHint || defaultBiome || 'town_square';
  const [anchorX, anchorZ] = getBiomeStageAnchor(biome);
  const charById = new Map(characters.map((c) => [c.id, c]));

  const actors: ShotActorPlacement[] = shot.actors.map((a) => ({ ...a }));
  const crowds: CrowdFormationSpec[] = (shot.crowds || []).map((c) => ({ ...c }));
  const sceneObjects: SceneObjectPlacement[] = (shot.sceneObjects || []).map((o) => ({ ...o }));
  const sfxCues = [...(shot.sfxCues || [])];
  const fxHints = [...(shot.fxHints || [])];
  let flashAtStart = Boolean(shot.flashAtStart);
  const narrationText = `${analysis.narration || ''} ${shot.sceneDescription || ''}`;

  // 1. Add missing animals
  for (const sp of analysis.animals) {
    const hasSp = actors.some((a) => charById.get(a.characterId)?.outfit?.species === sp);
    if (!hasSp) {
      const ch = characters.find((c) => c.outfit?.species === sp);
      if (ch) {
        const [px, pz] = sanitizeActorPosition(anchorX + 1.4, anchorZ + 0.5, biome);
        actors.push({
          characterId: ch.id,
          view: 'side',
          x: px,
          z: pz,
          dirX: -1,
          dirZ: 0,
          mode: analysis.actions.some((a) => a.action === 'shoot') ? 'fall' : 'stroll',
          expression: analysis.actions.some((a) => a.action === 'shoot') ? 'shock' : 'soft',
        });
      }
    }
  }

  // 2. Add missing explicitly matched characters
  for (const cid of analysis.charactersNeeded) {
    if (!actors.some((a) => a.characterId === cid)) {
      const ch = charById.get(cid);
      const idx = actors.length;
      const offsetX = idx % 2 === 0 ? -1.8 : 1.8;
      const [px, pz] = sanitizeActorPosition(anchorX + offsetX, anchorZ + 0.3 * idx, biome);
      const isRuler = ch && (RULER_RE.test(ch.name) || RULER_RE.test(ch.role) || ch.outfit?.hat === 'crown');
      actors.push({
        characterId: cid,
        view: ch?.outfit?.species && ch.outfit.species !== 'human' ? 'side' : 'front',
        x: px,
        z: pz,
        mode: 'stand',
        expression: isRuler ? 'calm' : 'neutral',
      });
    }
  }

  // 3. Repair shooting action & facing
  const shootAction = analysis.actions.find((a) => a.action === 'shoot');
  if (shootAction) {
    let shooter = actors.find((a) => {
      const ch = charById.get(a.characterId);
      return isWeaponProp(a.prop) || (ch && (ch.outfit?.species || 'human') === 'human');
    });
    if (!shooter && actors.length > 0) shooter = actors[0];

    const target = actors.find((a) => {
      if (a === shooter) return false;
      const ch = charById.get(a.characterId);
      return shootAction.target ? ch?.outfit?.species === shootAction.target || a.characterId === shootAction.target : true;
    });

    if (shooter) {
      shooter.prop = (shootAction.prop as ShotActorPlacement['prop']) || shooter.prop || 'rifle';
      shooter.action = 'shoot';
      shooter.view = 'side';
      shooter.mode = 'stand';
      shooter.expression = 'stern';
      flashAtStart = true;

      if (target) {
        if (Math.abs(target.x - shooter.x) < 1.2) {
          const [sx, sz] = sanitizeActorPosition(anchorX - 1.5, anchorZ, biome);
          const [tx, tz] = sanitizeActorPosition(anchorX + 1.4, anchorZ, biome);
          shooter.x = sx;
          shooter.z = sz;
          target.x = tx;
          target.z = tz;
        }
        const dx = target.x - shooter.x;
        const dz = target.z - shooter.z;
        const dl = Math.hypot(dx, dz) || 1;
        shooter.dirX = Number((dx / dl).toFixed(3));
        shooter.dirZ = Number((dz / dl).toFixed(3));
        shooter.targetCharacterId = target.characterId;
        target.view = 'side';
        target.mode = 'fall';
        target.expression = 'shock';
      } else {
        shooter.dirX = shooter.dirX ?? 1;
        shooter.dirZ = shooter.dirZ ?? 0;
      }
      if (!sfxCues.some((c) => c.kind === 'crack_sharp' || c.kind === 'rock_hit')) {
        sfxCues.push({ kind: 'crack_sharp', offsetSec: 0.15 });
      }
      if (!fxHints.includes('smoke')) fxHints.push('smoke');
    }
  }

  // 4. Repair signing / document action (including forging government papers)
  const signAction = analysis.actions.find((a) => a.action === 'sign');
  const forgedPapersCue = /\bforged(?:\s+\w+){0,2}\s+(?:papers?|documents?)\b/i.test(narrationText);
  if ((signAction || forgedPapersCue) && actors.length > 0) {
    let signer = actors.find((a) => {
      const ch = charById.get(a.characterId);
      return ch && (RULER_RE.test(ch.name) || RULER_RE.test(ch.role) || ch.outfit?.hat === 'crown');
    });
    if (!signer) signer = actors[0];
    if (signer) {
      signer.prop = signer.prop || 'document';
      signer.action = 'sign';
      if (forgedPapersCue) {
        signer.mode = 'sit';
        signer.prop = 'quill';
        signer.expression = signer.expression === 'neutral' ? 'grin' : signer.expression;
      } else {
        signer.view = 'front';
        signer.mode = 'stand';
        signer.expression = 'calm';
      }
      if (!sceneObjects.some((o) => o.kind === 'desk')) {
        sceneObjects.push({
          id: `desk_${shot.index}`,
          kind: 'desk',
          x: signer.x,
          z: signer.z + 1.05,
          scale: 1.0,
          label: forgedPapersCue ? 'Forging Desk & Papers' : 'Signing Desk & Treaty',
        });
      }
      if (!sceneObjects.some((o) => o.kind === 'document')) {
        sceneObjects.push({
          id: `doc_${shot.index}`,
          kind: 'document',
          x: signer.x,
          z: signer.z + 0.45,
          scale: 1.0,
        });
      }
      if (!sfxCues.some((c) => c.kind === 'tap')) {
        sfxCues.push({ kind: 'tap', offsetSec: 0.6 });
      }
    }
  }

  // 4b. Story-specific props from narration: newspaper, bench, suitcase/bribe, police_car, embarrassed sit
  if (/\b(newspapers?|read(?:s|ing)?\s+(?:the\s+|a\s+)?papers?)\b/i.test(narrationText) && !sceneObjects.some((o) => o.kind === 'newspaper')) {
    sceneObjects.push({
      id: `newspaper_${shot.index}`,
      kind: 'newspaper',
      x: Number(((actors[0]?.x ?? anchorX) + 0.5).toFixed(2)),
      z: Number((actors[0]?.z ?? anchorZ).toFixed(2)),
      label: deriveNewspaperHeadline(shot),
    });
  }
  if (/\bpolice\b/i.test(narrationText) && !sceneObjects.some((o) => o.kind === 'police_car')) {
    sceneObjects.push({
      id: `police_car_${shot.index}`,
      kind: 'police_car',
      x: Math.max(-5.2, Math.min(5.2, anchorX + 3.6)),
      z: anchorZ - 2.6,
      scale: 0.92,
      rotY: -0.38,
    });
  }
  if (/\b(embarrassed|ashamed)\b/i.test(narrationText) && actors.length > 0 && !shootAction && !signAction) {
    actors[0].mode = 'sit';
    actors[0].action = 'sit';
    actors[0].expression = 'sad';
    actors[0].sweatDrop = true;
    if (!sceneObjects.some((o) => o.kind === 'bench' || o.kind === 'chair')) {
      sceneObjects.push({
        id: `bench_${shot.index}`,
        kind: 'bench',
        x: actors[0].x,
        z: Number((actors[0].z - 0.24).toFixed(2)),
      });
    }
  }
  if (/\b(bribe|suitcase\s+of\s+cash|handed\s+over\s+the\s+money|envelope)\b/i.test(narrationText) && !sceneObjects.some((o) => o.kind === 'crate' || o.kind === 'pickup_item')) {
    sceneObjects.push({
      id: `cash_case_${shot.index}`,
      kind: 'crate',
      x: Number(((actors[0]?.x ?? anchorX) + 0.95).toFixed(2)),
      z: Number(((actors[0]?.z ?? anchorZ) + 0.35).toFixed(2)),
      scale: 0.55,
      label: 'Cash Briefcase',
    });
  }

  // 5. Repair marine vehicles (warships / boats) with separated echelon 3/4 broadside angles in open water
  const wantsMarineShips = analysis.vehicles.includes('warship') || analysis.vehicles.includes('boat');
  if (wantsMarineShips && analysis.minVehicleCount > 0) {
    const existingShips = sceneObjects.filter((o) => o.kind === 'warship' || o.kind === 'boat');
    const kind: SceneObjectKind = analysis.vehicles.includes('boat') && !analysis.vehicles.includes('warship') ? 'boat' : 'warship';
    const slots: [number, number, number, number][] = [
      [-9.0, -34, 0.95, 0.85],
      [8.8, -41, 0.95, -0.9],
      [-0.5, -55, 1.0, 0.92],
      [-10.0, -60, 0.9, -0.85],
    ];
    for (let i = existingShips.length; i < analysis.minVehicleCount; i++) {
      const [sx, sz, sScale, sRot] = slots[i % slots.length];
      sceneObjects.push({
        id: `${kind}_${shot.index}_${i}`,
        kind,
        x: anchorX + sx,
        y: 0.05,
        z: (biome === 'island_coast' ? 0 : 6) + sz,
        scale: kind === 'boat' ? 1.0 : sScale,
        rotY: sRot,
        faction: analysis.factions[i % Math.max(1, analysis.factions.length)] as SceneObjectPlacement['faction'] || 'british',
      });
    }
  }

  // 5b. Repair highway gas station / historic vehicles / streetlights
  if (biome === 'highway_gas_station') {
    if (!sceneObjects.some((o) => o.kind === 'gas_station')) {
      sceneObjects.push({ id: `gas_station_${shot.index}`, kind: 'gas_station', x: -3.2, z: -7.5, scale: 1.0, rotY: 0 });
    }
    if (!sceneObjects.some((o) => o.kind === 'fuel_pump')) {
      sceneObjects.push(
        { id: `pump_1_${shot.index}`, kind: 'fuel_pump', x: -2.2, z: -2.6, scale: 1.0 },
        { id: `pump_2_${shot.index}`, kind: 'fuel_pump', x: 0.4, z: -2.6, scale: 1.0 }
      );
    }
    if (!sceneObjects.some((o) => o.kind === 'car_sedan')) {
      sceneObjects.push({ id: `old_sedan_${shot.index}`, kind: 'car_sedan', x: -4.2, z: 0.2, scale: 1.0, rotY: 0.28, label: 'Old 1980s Parked Car' });
    }
    if (!sceneObjects.some((o) => o.kind === 'police_car')) {
      sceneObjects.push({ id: `sheriff_cruiser_${shot.index}`, kind: 'police_car', x: 1.6, z: 6.2, scale: 1.0, rotY: -0.42, label: '1994 Sheriff Patrol Car' });
    }
    if (!sceneObjects.some((o) => o.kind === 'streetlight')) {
      sceneObjects.push({ id: `flicker_light_${shot.index}`, kind: 'streetlight', x: 5.8, z: -0.4, scale: 1.05, flicker: true, label: 'Flickering Streetlight' });
    }
    // Keep patrol cruiser clear of the right-hand streetlight & stranger line of sight
    const lamp = sceneObjects.find((o) => o.kind === 'streetlight');
    const cruiser = sceneObjects.find((o) => o.kind === 'police_car');
    if (lamp && cruiser && Math.hypot(cruiser.x - lamp.x, cruiser.z - (lamp.z + 3.5)) < 4.4) {
      cruiser.x = 1.6;
      cruiser.z = 6.2;
      cruiser.rotY = -0.42;
    }
    // Position mysterious figure cleanly under the flickering streetlight if present
    const strangerAct = actors.find((a) => /stranger|mysterious/i.test(a.characterId));
    if (lamp && strangerAct) {
      strangerAct.x = lamp.x - 0.5;
      strangerAct.z = lamp.z + 0.65;
    }
  }

  if (biome === 'historic_street') {
    if (!sceneObjects.some((o) => o.kind === 'streetlight')) {
      for (const lx of [-4.9, 4.9]) {
        for (const lz of [-28, -8, 12]) {
          sceneObjects.push({ id: `street_lamp_${lx}_${lz}_${shot.index}`, kind: 'streetlight', x: lx, z: lz, scale: 0.92 });
        }
      }
    }
  }

  // 6. Repair crowds / armies without deleting plan-authored crowds
  const totalCrowd = crowds.reduce((s, c) => s + Math.max(0, c.count || 0), 0);
  const needsMarchingArmy = analysis.requiredVisuals.includes('crowd:marching_army');
  const needsSidewalkCivilians = analysis.requiredVisuals.includes('crowd:sidewalk_civilians');
  const civGroupMatch = narrationText.match(
    /\b(three|four|five|six|seven|eight|dozen|second\s+group\s+of|group\s+of)\s+(?:[a-z]+\s+)?(dealers?|merchants?|buyers?|reporters?|customers?|citizens?|workers?|onlookers?|villagers?)\b/i
  );

  if (needsMarchingArmy) {
    if (totalCrowd < 60 || crowds.length < 2) {
      const marchCrowds = buildHistoricMarchCrowds(shot.index);
      if (crowds.length === 0) {
        crowds.push(...marchCrowds);
      } else {
        const hasSoldierArmy = crowds.some((c) => c.role === 'soldier' && (c.count || 0) >= 20);
        if (!hasSoldierArmy) {
          crowds.push(marchCrowds[0]);
        }
        if (needsSidewalkCivilians) {
          if (!crowds.some((c) => c.side === 'left_sidewalk')) crowds.push(marchCrowds[1]);
          if (!crowds.some((c) => c.side === 'right_sidewalk')) crowds.push(marchCrowds[2]);
        }
      }
    }
  } else if (needsSidewalkCivilians && biome === 'historic_street') {
    const existingCivCount = crowds
      .filter((c) => c.role === 'civilian')
      .reduce((s, c) => s + Math.max(0, c.count || 0), 0);
    const remaining = Math.max(0, 12 - existingCivCount);
    if (remaining > 0) {
      const leftCount = Math.ceil(remaining / 2);
      const rightCount = Math.floor(remaining / 2);
      if (leftCount > 0) {
        crowds.push({
          id: `civilians_left_ambient_${shot.index}`,
          label: `Left Sidewalk Civilians (${leftCount})`,
          faction: 'neutral',
          role: 'civilian',
          formation: 'line_sidewalk',
          side: 'left_sidewalk',
          scaleCategory: 'small_group',
          count: leftCount,
          originX: -5.9,
          originZ: -4,
          dirX: 1,
          dirZ: 0,
          rows: 1,
          spacingX: 1.15,
          spacingZ: 1.85,
          mode: 'stand',
          view: 'side',
          prop: null,
          expression: 'smile',
        });
      }
      if (rightCount > 0) {
        crowds.push({
          id: `civilians_right_ambient_${shot.index}`,
          label: `Right Sidewalk Civilians (${rightCount})`,
          faction: 'neutral',
          role: 'civilian',
          formation: 'line_sidewalk',
          side: 'right_sidewalk',
          scaleCategory: 'small_group',
          count: rightCount,
          originX: 5.9,
          originZ: -4,
          dirX: -1,
          dirZ: 0,
          rows: 1,
          spacingX: 1.15,
          spacingZ: 1.85,
          mode: 'stand',
          view: 'side',
          prop: null,
          expression: 'smile',
        });
      }
    }
  } else if (civGroupMatch && !crowds.some((c) => c.role === 'civilian')) {
    const NUM_WORDS: Record<string, number> = {
      three: 3,
      four: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      dozen: 10,
    };
    const qTok = (civGroupMatch[1] || '').toLowerCase();
    const count = NUM_WORDS[qTok] ?? 5;
    const noun = civGroupMatch[2] || 'civilians';
    const [cx, cz] = sanitizeActorPosition(anchorX + 3.2, anchorZ - 2.2, biome);
    crowds.push({
      id: `civ_group_${shot.index}`,
      label: `${noun}`,
      faction: 'neutral',
      role: 'civilian',
      formation: 'scatter',
      scaleCategory: 'small_group',
      count,
      originX: cx,
      originZ: cz,
      dirX: -1,
      dirZ: 0.2,
      rows: 2,
      spacingX: 1.0,
      spacingZ: 1.05,
      mode: 'stand',
      view: 'front',
      prop: null,
      expression: 'calm',
    });
  } else if (analysis.requiredVisuals.includes('crowd:two_armies')) {
    if (crowds.length < 2) {
      const f1 = (analysis.factions[0] as CrowdFormationSpec['faction']) || 'american';
      const f2 = (analysis.factions[1] as CrowdFormationSpec['faction']) || 'british';
      crowds.length = 0;
      const [lx, lz] = sanitizeActorPosition(anchorX - 3.1, anchorZ + 1.2, biome);
      const [rx, rz] = sanitizeActorPosition(anchorX + 3.1, anchorZ + 1.2, biome);
      crowds.push(
        {
          id: `army_left_${shot.index}`,
          label: `${f1} Army`,
          faction: f1,
          role: 'soldier',
          formation: 'ranks',
          scaleCategory: 'crowd',
          outfit: defaultSoldierOutfitForFaction(f1),
          count: 24,
          originX: lx,
          originZ: lz,
          dirX: 1,
          dirZ: 0,
          rows: 6,
          spacingX: 1.0,
          spacingZ: 1.35,
          mode: 'stand',
          view: 'side',
          prop: 'rifle',
          expression: 'stern',
        },
        {
          id: `army_right_${shot.index}`,
          label: `${f2} Army`,
          faction: f2,
          role: 'soldier',
          formation: 'ranks',
          scaleCategory: 'crowd',
          outfit: defaultSoldierOutfitForFaction(f2),
          count: 24,
          originX: rx,
          originZ: rz,
          dirX: -1,
          dirZ: 0,
          rows: 6,
          spacingX: 1.0,
          spacingZ: 1.35,
          mode: 'stand',
          view: 'side',
          prop: 'rifle',
          expression: 'stern',
        }
      );
    }
  } else if (analysis.minActorCount >= 4 && totalCrowd + actors.length < analysis.minActorCount) {
    const needed = Math.max(8, analysis.minActorCount - actors.length);
    const faction = (analysis.factions[0] as CrowdFormationSpec['faction']) || 'american';
    const [cx, cz] = sanitizeActorPosition(anchorX, anchorZ + 2.4, biome);
    crowds.push({
      id: `crowd_${shot.index}`,
      label: 'Arriving Soldiers',
      faction,
      role: 'soldier',
      formation: 'march_column',
      scaleCategory: needed >= 40 ? 'army' : 'crowd',
      outfit: defaultSoldierOutfitForFaction(faction),
      count: needed,
      originX: cx,
      originZ: cz,
      dirX: 1,
      dirZ: 0,
      rows: Math.max(3, Math.round(Math.sqrt(needed))),
      spacingX: 1.05,
      spacingZ: 1.4,
      mode: analysis.actions.some((a) => a.action === 'march') ? 'march' : 'stand',
      view: 'side',
      prop: 'rifle',
      expression: 'stern',
    });
  }

  // 7. Repair structures within clean 9:16 composition anchored near the shot's active actors/focus
  const objAnchorX = actors.length
    ? actors.reduce((s, a) => s + a.x, 0) / actors.length
    : Number.isFinite(shot.camStartLook?.[0])
      ? shot.camStartLook[0]
      : anchorX;
  const objAnchorZ = actors.length
    ? actors.reduce((s, a) => s + a.z, 0) / actors.length
    : Number.isFinite(shot.camStartLook?.[2])
      ? shot.camStartLook[2]
      : anchorZ;
  let customIdx = 0;
  for (const st of analysis.structures) {
    const stStr = String(st ?? '');
    const customLabel = stStr.startsWith('custom_3d:')
      ? stStr.slice(10)
      : stStr.startsWith('generated_prop:')
        ? stStr.slice(15)
        : null;
    const customLower = customLabel?.toLowerCase() ?? null;
    const has = sceneObjects.some(
      (o) =>
        o.kind === st ||
        (st === 'tent' && o.kind === 'camp') ||
        (customLower !== null &&
          (o.kind === 'custom_3d' || o.kind === 'generated_prop') &&
          (o.label?.toLowerCase() === customLower ||
            o.modelSpec?.name?.toLowerCase() === customLower ||
            o.modelId?.toLowerCase() === customLower ||
            o.assetId?.toLowerCase() === customLower))
    );
    if (!has) {
      if (customLabel) {
        const builtinKind = resolveBuiltinSceneObjectKind(customLabel, analysis.narration);
        if (builtinKind) {
          customIdx++;
          const placedBuiltin = placePropInShotSafely(
            {
              id: `${builtinKind}_${shot.index}_${customIdx}`,
              kind: builtinKind,
              label: customLabel,
              x: objAnchorX + 3.6,
              z: builtinKind === 'eiffel_tower' ? -42 : objAnchorZ - 18,
              scale: builtinKind === 'train' ? 0.85 : builtinKind === 'hotel_facade' ? 0.9 : 1.0,
            },
            shot,
            sceneObjects,
            biome,
            characters
          );
          sceneObjects.push(placedBuiltin);
        } else {
          const modelSpec = synthesizeProceduralModel({
            name: customLabel,
            description: `${customLabel} for scene "${analysis.narration.slice(0, 80)}"`,
          });
          const sideOffset = customIdx % 2 === 0 ? -1.65 : 1.75;
          customIdx++;
          sceneObjects.push({
            id: `${modelSpec.id}_${shot.index}_${customIdx}`,
            kind: 'custom_3d',
            label: customLabel,
            modelId: modelSpec.id,
            modelSpec,
            x: Number((objAnchorX + sideOffset).toFixed(2)),
            z: Number((objAnchorZ - 1.25).toFixed(2)),
            scale: 1.0,
          });
        }
      } else if (st === 'tent' && analysis.requiredVisuals.includes('structure:two_military_camps')) {
        sceneObjects.push(
          { id: `tent_l1_${shot.index}`, kind: 'tent', x: anchorX - 3.4, z: anchorZ - 3.6, scale: 0.95, rotY: 0.25, faction: 'american' },
          { id: `tent_l2_${shot.index}`, kind: 'tent', x: anchorX - 4.8, z: anchorZ - 2.2, scale: 0.85, rotY: 0.4, faction: 'american' },
          { id: `tent_r1_${shot.index}`, kind: 'tent', x: anchorX + 3.4, z: anchorZ - 3.6, scale: 0.95, rotY: -0.25, faction: 'british' },
          { id: `tent_r2_${shot.index}`, kind: 'tent', x: anchorX + 4.8, z: anchorZ - 2.2, scale: 0.85, rotY: -0.4, faction: 'british' }
        );
      } else if (st === 'potato_patch' || st === 'crops') {
        sceneObjects.push({
          id: `${st}_${shot.index}`,
          kind: st as SceneObjectKind,
          x: anchorX,
          z: anchorZ - 1.8,
          scale: 0.9,
        });
      } else if (st === 'flag') {
        const f1 = (analysis.factions[0] as SceneObjectPlacement['faction']) || 'american';
        const f2 = (analysis.factions[1] as SceneObjectPlacement['faction']) || 'british';
        sceneObjects.push({ id: `flag_a_${shot.index}`, kind: 'flag', x: anchorX - 2.4, z: anchorZ - 1.6, rotY: 0, faction: f1 });
        if (analysis.factions.length >= 2 || /\bboth\b/i.test(analysis.narration)) {
          sceneObjects.push({ id: `flag_b_${shot.index}`, kind: 'flag', x: anchorX + 2.4, z: anchorZ - 1.6, rotY: Math.PI, faction: f2 });
        }
      } else if (st === 'tent') {
        sceneObjects.push(
          { id: `tent_a_${shot.index}`, kind: 'tent', x: anchorX - 3.2, z: anchorZ - 2.5, scale: 0.95, faction: 'american' },
          { id: `tent_b_${shot.index}`, kind: 'tent', x: anchorX + 3.2, z: anchorZ - 2.5, scale: 0.95, faction: 'british' }
        );
      } else if (st === 'tree') {
        sceneObjects.push({ id: `tree_${shot.index}`, kind: 'tree', x: anchorX - 2.8, z: anchorZ - 2.6, scale: 1.05 });
      } else if (st === 'crate') {
        sceneObjects.push({ id: `crate_${shot.index}`, kind: 'crate', x: anchorX + 2.1, z: anchorZ - 0.8, scale: 0.95 });
      } else if (st === 'lantern') {
        sceneObjects.push({ id: `lantern_${shot.index}`, kind: 'lantern', x: anchorX - 1.9, z: anchorZ + 0.4, scale: 1.0 });
      } else if (st === 'boulder') {
        sceneObjects.push({ id: `boulder_${shot.index}`, kind: 'boulder', x: anchorX + 2.6, z: anchorZ - 2.2, scale: 1.15 });
      } else if (st === 'table') {
        sceneObjects.push({ id: `table_${shot.index}`, kind: 'table', x: anchorX, z: anchorZ + 0.8, scale: 1.0 });
      } else if (st === 'eiffel_tower') {
        sceneObjects.push({ id: `eiffel_tower_${shot.index}`, kind: 'eiffel_tower', x: 3.8, z: -42, scale: 1.05 });
      } else if (st === 'train') {
        if (!sceneObjects.some((o) => o.kind === 'train_track')) {
          const trackZ = Number((objAnchorZ - 2.4).toFixed(2));
          sceneObjects.push(
            { id: `train_track_a_${shot.index}`, kind: 'train_track', x: Number((objAnchorX - 1.8).toFixed(2)), z: trackZ, rotY: Math.PI / 2 },
            { id: `train_track_b_${shot.index}`, kind: 'train_track', x: Number((objAnchorX + 2.2).toFixed(2)), z: trackZ, rotY: Math.PI / 2 }
          );
        }
        const track = sceneObjects.find((o) => o.kind === 'train_track');
        const tx = track ? track.x + 0.6 : objAnchorX + 0.6;
        const tz = track ? track.z : objAnchorZ - 2.4;
        const trot = track?.rotY ?? Math.PI / 2;
        sceneObjects.push({ id: `train_${shot.index}`, kind: 'train', x: Number(tx.toFixed(2)), z: Number(tz.toFixed(2)), scale: 0.82, rotY: trot });
      } else if (st === 'hotel_facade') {
        sceneObjects.push({ id: `hotel_facade_${shot.index}`, kind: 'hotel_facade', x: -5.4, z: -2.2, scale: 0.9, rotY: 0.25 });
      }
    }
  }

  // 7b. Upgrade idle actors to match script-aware actions & locomotion when AI left them standing still
  if (actors.length > 0 && !shootAction && !signAction) {
    const primaryAction = analysis.actions[0]?.action;
    const mover = actors[0];
    if ((primaryAction === 'run' || primaryAction === 'walk' || primaryAction === 'wander') && mover.moveToX === undefined && mover.moveToZ === undefined && mover.mode !== 'fall' && mover.mode !== 'hammer' && mover.mode !== 'sit') {
      const span = primaryAction === 'run' ? 4.2 : 2.6;
      const dir = (mover.dirX ?? 1) >= 0 ? 1 : -1;
      const [sx, sz] = sanitizeActorPosition(anchorX - dir * span * 0.45, mover.z, biome);
      const [ex, ez] = sanitizeActorPosition(anchorX + dir * span * 0.55, mover.z, biome);
      mover.x = sx;
      mover.z = sz;
      mover.moveToX = ex;
      mover.moveToZ = ez;
      mover.dirX = dir;
      mover.dirZ = 0;
      mover.view = 'side';
      mover.mode = primaryAction === 'run' ? 'run' : 'walk';
      mover.action = primaryAction;
    } else if (primaryAction === 'sit' && mover.mode === 'stand') {
      mover.mode = 'sit';
      mover.action = 'sit';
    } else if ((primaryAction === 'laugh' || primaryAction === 'celebrate' || primaryAction === 'wave' || primaryAction === 'point' || primaryAction === 'shock' || primaryAction === 'react' || primaryAction === 'look' || primaryAction === 'glare') && !mover.action) {
      mover.action = primaryAction;
      if (primaryAction === 'laugh' && mover.expression === 'neutral') mover.expression = 'laugh';
      if (primaryAction === 'shock' && mover.expression === 'neutral') mover.expression = 'shock';
      if (primaryAction === 'glare' && mover.expression === 'neutral') mover.expression = 'stern';
      if (primaryAction === 'look' && actors.length >= 2 && !mover.lookAtTargetId) {
        mover.lookAtTargetId = actors[1].characterId;
      }
    }
  }

  // 8. Optimize camera angles & distance for 9:16 vertical composition
  let camStartPos = [...shot.camStartPos] as [number, number, number];
  let camEndPos = [...shot.camEndPos] as [number, number, number];
  let camStartLook = [...shot.camStartLook] as [number, number, number];
  let camEndLook = [...shot.camEndLook] as [number, number, number];
  let fovStart = shot.fovStart;
  let fovEnd = shot.fovEnd;

  const isStatic = shot.cameraMovement === 'static';
  const startDist = Math.hypot(
    camStartPos[0] - camStartLook[0],
    camStartPos[1] - camStartLook[1],
    camStartPos[2] - camStartLook[2]
  );

  const totalCrowdAfter = crowds.reduce((s, c) => s + Math.max(0, c.count || 0), 0);
  const angleText = (shot.cameraAngle || '').toLowerCase();
  const hasCloseupOrMedAngle =
    angleText.includes('close') || angleText.includes('medium') || /\bmcu\b/.test(angleText) || angleText.includes('two-shot') || angleText.includes('two shot');

  if (biome === 'historic_street' && totalCrowdAfter >= 20 && !hasCloseupOrMedAngle) {
    if (startDist < 20 || camStartPos[1] < 5.5) {
      camStartLook = [0, 1.4, -12];
      camEndLook = [0, 1.4, -8];
      camStartPos = [-4.2, 8.2, 22.0];
      camEndPos = isStatic ? [...camStartPos] : [3.8, 7.6, 19.5];
      fovStart = Math.max(fovStart || 46, 46);
      fovEnd = isStatic ? fovStart : 44;
    }
  } else if (
    analysis.cameraFraming === 'wide' &&
    (analysis.minVehicleCount > 0 || analysis.minActorCount >= 12 || (analysis.minActorCount >= 5 && !hasCloseupOrMedAngle))
  ) {
    if (startDist < 22 || (analysis.minVehicleCount > 0 && biome === 'island_coast' && camStartPos[1] < 9.5)) {
      if (analysis.minVehicleCount > 0 && biome === 'island_coast') {
        // Elevated 3/4 coastal angle looking across soldiers on shore toward separated broadside warships in open sea
        camStartLook = [anchorX, 1.5, anchorZ - 24];
        camEndLook = [anchorX, 1.4, anchorZ - 22];
        camStartPos = [anchorX + 3.2, 13.5, anchorZ + 28.5];
        camEndPos = isStatic ? [...camStartPos] : [anchorX - 2.8, 11.8, anchorZ + 24.5];
        fovStart = Math.max(fovStart || 46, 46);
        fovEnd = isStatic ? fovStart : 44;
      } else if (biome !== 'highway_gas_station') {
        camStartLook = [anchorX, 2.38, anchorZ];
        camEndLook = [anchorX, 2.38, anchorZ];
        camStartPos = [anchorX - 1.6, 2.3, anchorZ + 11.2];
        camEndPos = isStatic ? [...camStartPos] : [anchorX + 1.4, 2.3, anchorZ + 9.8];
        fovStart = Math.max(fovStart || 46, 46);
        fovEnd = isStatic ? fovStart : 44;
      }
    }
  } else if (signAction && actors.length >= 1) {
    const signer = actors[0];
    const desk = sceneObjects.find((o) => o.kind === 'desk');
    const deskZ = desk?.z ?? signer.z + 1.05;
    const baseY = groundAt(signer.x, signer.z, shot.terrainProgress ?? 0, biome);
    const badAngle = camStartPos[2] < deskZ + 2.4 || startDist > 7.5 || startDist < 2.2;
    if (badAngle) {
      camStartLook = [signer.x, baseY + 1.12, signer.z + 0.45];
      camEndLook = [signer.x, baseY + 1.12, signer.z + 0.45];
      camStartPos = [signer.x + 0.45, baseY + 1.04, deskZ + 3.4];
      camEndPos = isStatic ? [...camStartPos] : [signer.x + 0.15, baseY + 1.02, deskZ + 2.8];
      fovStart = 38;
      fovEnd = isStatic ? 38 : 36;
    }
  } else if (shootAction && actors.length >= 2) {
    const midX = (actors[0].x + actors[1].x) * 0.5;
    const midZ = (actors[0].z + actors[1].z) * 0.5;
    const baseY = groundAt(midX, midZ, shot.terrainProgress ?? 0, biome);
    if (startDist < 4.5 || startDist > 9.0 || camStartPos[2] < midZ + 2.5) {
      camStartLook = [midX, baseY + 1.08, midZ - 0.15];
      camEndLook = [midX, baseY + 1.08, midZ - 0.15];
      camStartPos = [midX - 0.55, baseY + 1.0, midZ + 6.4];
      camEndPos = isStatic ? [...camStartPos] : [midX - 0.25, baseY + 0.98, midZ + 5.6];
      fovStart = 40;
      fovEnd = isStatic ? 40 : 38;
    }
  } else if (analysis.cameraFraming === 'closeup' && actors.length === 1) {
    const solo = actors[0];
    const ch = charById.get(solo.characterId);
    const isLow = ch?.outfit?.species === 'pig' || ch?.outfit?.species === 'frog' || ch?.outfit?.species === 'duck';
    const baseY = groundAt(solo.x, solo.z, shot.terrainProgress ?? 0, biome);
    const targetY = baseY + (isLow ? 0.52 : 1.18);
    if (startDist > 3.6 || startDist < 1.5) {
      camStartLook = [solo.x, targetY, solo.z];
      camEndLook = [solo.moveToX ?? solo.x, targetY, solo.moveToZ ?? solo.z];
      camStartPos = [solo.x + (isLow ? 0.25 : 0.4), targetY - 0.06, solo.z + (isLow ? 1.9 : 2.9)];
      camEndPos = isStatic ? [...camStartPos] : [solo.x + (isLow ? 0.15 : 0.2), targetY - 0.06, solo.z + (isLow ? 1.7 : 2.5)];
      fovStart = 38;
      fovEnd = isStatic ? 38 : 36;
    }
  }

  // Resolve collision-free positions on newly placed props
  const collisionCheckedObjects: SceneObjectPlacement[] = [];
  for (const so of sceneObjects) {
    const safeObj = placeObjectCollisionFree(so, collisionCheckedObjects, biome, shot.terrainProgress ?? 0);
    collisionCheckedObjects.push(safeObj);
  }

  // Synthesize motivated SFX cues when missing so pasted/deterministic scripts never render silent SFX
  if (sfxCues.length === 0) {
    const durSec = Math.max(0.8, ((shot.endFrame || 90) - (shot.startFrame || 0)) / 30);
    const midOff = Number(Math.min(Math.max(0.25, durSec * 0.4), 1.4).toFixed(2));
    if (analysis.actions.some((a) => a.action === 'run') || collisionCheckedObjects.some((o) => o.kind === 'train')) {
      sfxCues.push({ kind: 'whoosh', offsetSec: 0.25 });
    } else if (/\b(bribe|paid|money|cash|sold|coins?)\b/i.test(narrationText)) {
      sfxCues.push({ kind: 'clink', offsetSec: midOff });
    } else if (/\b(papers?|newspaper|forged|signature|signed|read)\b/i.test(narrationText)) {
      sfxCues.push({ kind: 'tap', offsetSec: midOff });
    } else if (/\b(famous|twice|celebrat|cheer|triumph)\b/i.test(narrationText)) {
      sfxCues.push({ kind: 'ting', offsetSec: midOff });
    } else if (shot.lighting === 'night' || /\b(night|quiet|embarrassed|dark)\b/i.test(narrationText)) {
      sfxCues.push({ kind: 'crickets', offsetSec: 0.15 });
    } else if (analysis.actions.some((a) => a.action === 'walk' || a.action === 'march')) {
      sfxCues.push({ kind: 'step_soft', offsetSec: 0.2 });
    } else if (shot.lighting === 'morning') {
      sfxCues.push({ kind: 'bird_chirps', offsetSec: 0.2 });
    } else {
      sfxCues.push({ kind: 'breeze', offsetSec: 0.15 });
    }
  }

  const repaired: ShotSpec = {
    ...shot,
    environment: biome,
    flashAtStart,
    actors,
    crowds: crowds.length ? crowds : undefined,
    sceneObjects: collisionCheckedObjects.length ? collisionCheckedObjects : undefined,
    visualAnalysis: analysis,
    fxHints,
    sfxCues,
    camStartPos,
    camEndPos,
    camStartLook,
    camEndLook,
    fovStart,
    fovEnd,
  };

  const sanitized = sanitizeShotSpec(repaired, characters, biome);
  const hasWarships = (sanitized.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat');
  if (hasWarships || (totalCrowdAfter >= 20 && !angleText.includes('close'))) {
    const isElevated =
      sanitized.camStartPos[1] > 9.5 ||
      (biome === 'historic_street' && sanitized.camStartPos[1] >= 5.5);
    return {
      ...sanitized,
      shotType: isElevated ? 'high_angle' : 'wide',
      ...(isElevated && !/\b(high|aerial|overhead)\b/i.test(sanitized.cameraAngle || '')
        ? { cameraAngle: hasWarships ? 'High-angle coastal fleet view' : 'High-angle crowd overlook' }
        : {}),
    };
  }

  const enforced = enforceShotCameraFraming({
    shot: sanitized,
    characters,
    biome,
    terrP: sanitized.terrainProgress ?? 0,
    allowRelocateActors: !signAction && !shootAction,
  });

  // Preserve +Z front framing for treaty desk scenes
  const desk = (sanitized.sceneObjects || []).find((o) => o.kind === 'desk');
  let finalStartPos = enforced.camStartPos;
  let finalEndPos = enforced.camEndPos;
  if (signAction && desk) {
    const minZ = desk.z + 2.4;
    if (finalStartPos[2] < minZ) finalStartPos = [finalStartPos[0], finalStartPos[1], minZ];
    if (finalEndPos[2] < minZ) finalEndPos = [finalEndPos[0], finalEndPos[1], minZ];
  }

  const resolvedShot: ShotSpec = {
    ...sanitized,
    shotType: enforced.shotType,
    cameraAngle:
      enforced.shotType === 'ots' && sanitized.shotType !== 'ots'
        ? 'Over-the-shoulder shot'
        : sanitized.cameraAngle,
    camStartPos: finalStartPos,
    camStartLook: enforced.camStartLook,
    camEndPos: finalEndPos,
    camEndLook: enforced.camEndLook,
    fovStart: enforced.fovStart,
    fovEnd: enforced.fovEnd,
    actors: enforced.actors || sanitized.actors,
  };
  return resolveSceneObjectsForShotFraming(resolvedShot, characters, biome);
}

/**
 * Ensures any key role/animal mentioned across script analyses exists in plan.characters
 * and repairs every shot to pass full visual completeness.
 */
export function ensurePlanCompleteness(plan: ShotPlan): ShotPlan {
  if (plan.usesMountainManDemo) return plan;

  const characters = [...plan.characters];
  const analyses = analyzeScriptSentences(
    plan.shots.map((s) => s.narration || s.sceneDescription),
    characters
  );

  // Synthesize missing critical characters mentioned across script (e.g. an animal or royal figure)
  for (const an of analyses) {
    for (const sp of an.animals) {
      if (!characters.some((c) => c.outfit?.species === sp)) {
        const id = `${sp}_char`;
        characters.push({
          id,
          name: sp.charAt(0).toUpperCase() + sp.slice(1),
          role: 'Animal',
          seed: 11 + characters.length * 3,
          outfitKey: sp,
          outfit: sp === 'pig'
            ? { species: 'pig', skin: '#f7b0be', jacket: '#f7b0be', pants: '#f7b0be', boots: '#d66f85', belly: '#fad4dc', muzzle: '#f28ca2', ear: '#f28ca2', hat: 'none' }
            : { species: sp as CharacterDef['outfit']['species'], hat: 'none' },
        });
      }
    }
    if (an.subjects.includes('emperor') && !characters.some((c) => RULER_RE.test(c.name) || RULER_RE.test(c.role) || c.outfit?.hat === 'crown')) {
      characters.push({
        id: 'emperor_arbiter',
        name: 'Emperor',
        role: 'Emperor',
        seed: 19,
        outfitKey: 'king_royal',
        outfit: {
          build: 'stout',
          jacket: '#7c2d6e',
          pants: '#34243e',
          sash: '#eab308',
          hat: 'crown',
          beard: '#e5e0d5',
          beardSize: 1.2,
          moustache: '#e5e0d5',
          buttons: '#fbbf24',
        },
      });
    }
  }

  // Re-run analysis with complete cast so characterNeeded IDs match newly added characters
  const finalAnalyses = analyzeScriptSentences(
    plan.shots.map((s) => s.narration || s.sceneDescription),
    characters
  );

  const repairedShots = plan.shots.map((shot, i) => {
    const merged = mergeVisualAnalyses(finalAnalyses[i], shot.visualAnalysis);
    return repairShotWithVisualAnalysis(shot, merged, characters, plan.biome);
  });

  const diversifiedShots = diversifyPlanCameras(repairedShots, characters, plan.biome);

  return {
    ...plan,
    characters,
    shots: diversifiedShots,
  };
}

/**
 * Ensures consecutive non-static shots vary shot scale, lateral camera azimuth, movement type,
 * curved camVia arcs, listener eye-line contacts (lookAtTargetId), and motivated transitions.
 * Preserves static shots, elevated warship angles, shooting two-shots, and close-ups.
 */
export function diversifyPlanCameras(
  shots: ShotSpec[],
  characters: CharacterDef[],
  defaultBiome: EnvironmentBiome,
  convertStaticToPushIn = false
): ShotSpec[] {
  if (shots.length === 0) return shots;
  const presets: ShotSpec['cameraMovement'][] = [
    'push_in',
    'pan_orbit',
    'track_side',
    'pull_back',
    'crane_down',
    'dolly_smooth',
  ];
  const CURVED_MOVES = new Set<ShotSpec['cameraMovement']>([
    'pan_smooth',
    'pan_orbit',
    'track_side',
    'aerial_reveal',
    'dolly_smooth',
  ]);
  const isWideLike = (st: ShotSpec['shotType'] | undefined) => st === 'wide' || st === 'establishing';
  const selectDeliberateWideIndices = (): Set<number> => {
    const selected = new Set<number>();
    const existing = shots
      .map((s, i) => ({ s, i, st: resolveStoryShotType(s) }))
      .filter(({ st }) => isWideLike(st))
      .map(({ i }) => i);
    for (const i of existing) selected.add(i);
    if (shots.length < 3) return selected;

    const targetWideCount = shots.length >= 6 ? 2 : 1;
    if (selected.size >= targetWideCount) return selected;

    const isEligibleWide = (s: ShotSpec) => {
      if ((s.actors?.length || 0) === 0) return false;
      const st = resolveStoryShotType(s);
      if (isWideLike(st)) return false;
      if (st === 'extreme_closeup' || st === 'closeup' || st === 'reaction') return false;
      const hasPinned = (s.actors || []).some(
        (a) => a.action === 'shoot' || a.action === 'sign' || a.prop === 'document'
      );
      return !hasPinned;
    };

    const preferredOrder: number[] = [];
    if (shots.length >= 1) preferredOrder.push(0);
    if (shots.length >= 6) preferredOrder.push(Math.floor(shots.length * 0.6));
    for (let i = 1; i < shots.length; i++) {
      if (!preferredOrder.includes(i)) preferredOrder.push(i);
    }

    for (const candIdx of preferredOrder) {
      if (selected.size >= targetWideCount) break;
      const s = shots[candIdx];
      if (!s || !isEligibleWide(s)) continue;
      // Space multiple deliberate wide shots at least 2 shots apart when possible
      const tooClose = Array.from(selected).some((w) => Math.abs(w - candIdx) < 2);
      if (tooClose && preferredOrder.some((j) => isEligibleWide(shots[j]) && Array.from(selected).every((w) => Math.abs(w - j) >= 2))) {
        continue;
      }
      selected.add(candIdx);
    }
    return selected;
  };
  const deliberateWideIndices = selectDeliberateWideIndices();
  const out: ShotSpec[] = [];

  const allSameLighting = shots.length >= 4 && new Set(shots.map((s) => s.lighting || 'day')).size === 1;
  const lightingBase = shots[0]?.lighting || 'day';

  for (let idx = 0; idx < shots.length; idx++) {
    let cur = { ...shots[idx] };
    const prev = idx > 0 ? out[idx - 1] : undefined;
    const biome = cur.environment || defaultBiome || 'town_square';

    // Break monochrome all-'day' plans only when every shot in the sequence was stamped with the identical lighting preset
    if (allSameLighting && idx > 0) {
      const txt = `${cur.narration || ''} ${cur.sceneDescription || ''}`;
      if (/\b(night|quiet|secret|hotel|meeting|behind\s+closed|bribe|suspicio|flicker)\b/i.test(txt)) {
        cur.lighting = 'night';
      } else if (/\b(morning|1925|spring|paris|arrived|newspaper|dawn)\b/i.test(txt)) {
        cur.lighting = 'morning';
      } else if (/\b(embarrassed|twice|train|vienna|sunset|golden|escape|years?\s+later|remember)\b/i.test(txt)) {
        cur.lighting = 'golden';
      } else if (idx === shots.length - 1 && lightingBase === 'day') {
        cur.lighting = 'golden';
      }
    }

    const explicitShotType = cur.shotType;
    let inferredShotType = resolveStoryShotType(cur);
    const isDeliberateWide = deliberateWideIndices.has(idx);
    if (isDeliberateWide && !isWideLike(inferredShotType)) {
      inferredShotType = idx === 0 ? 'establishing' : 'wide';
      cur.cameraAngle = idx === 0 ? 'Wide establishing shot' : 'Wide environmental shot';
    }
    cur.shotType = inferredShotType;
    if (explicitShotType && (explicitShotType === 'ots' || explicitShotType === 'reaction')) {
      const directed = computeDirectedCameraForShot({ shot: cur, defaultBiome: biome });
      cur = sanitizeShotSpec(
        {
          ...cur,
          camStartPos: directed.camStartPos,
          camStartLook: directed.camStartLook,
          camEndPos: directed.camEndPos,
          camEndLook: directed.camEndLook,
          fovStart: directed.fovStart,
          fovEnd: directed.fovEnd,
        },
        characters,
        biome
      );
    }

    // 1. Listener eye-line continuity: in 2+ actor shots, point idle listeners toward speaker or partner
    if ((cur.actors?.length || 0) >= 2) {
      const focalActor =
        (cur.speakerId && cur.actors.find((a) => a.characterId === cur.speakerId)) ||
        cur.actors.find((a) => a.action === 'shoot' || a.action === 'sign' || a.action === 'point') ||
        cur.actors[0];
      cur.actors = cur.actors.map((a, aIdx) => {
        if (
          a.lookAtTargetId ||
          a.targetCharacterId ||
          a.moveToX !== undefined ||
          a.moveToZ !== undefined ||
          a.action === 'shoot' ||
          a.action === 'aim' ||
          a.mode === 'fall'
        ) {
          return a;
        }
        const partner =
          focalActor && focalActor.characterId !== a.characterId
            ? focalActor
            : cur.actors[(aIdx + 1) % cur.actors.length];
        if (!partner || partner.characterId === a.characterId) return a;
        return { ...a, lookAtTargetId: partner.characterId };
      });
    }

    if (convertStaticToPushIn && cur.cameraMovement === 'static') {
      cur.cameraMovement = 'push_in';
      const dx = cur.camEndPos[0] - cur.camStartPos[0];
      const dz = cur.camEndPos[2] - cur.camStartPos[2];
      if (Math.hypot(dx, cur.camEndPos[1] - cur.camStartPos[1], dz) < 0.35) {
        const vx = cur.camStartPos[0] - cur.camStartLook[0];
        const vz = cur.camStartPos[2] - cur.camStartLook[2];
        cur.camEndPos = [
          cur.camStartLook[0] + vx * 0.86,
          cur.camStartPos[1],
          cur.camStartLook[2] + vz * 0.86,
        ];
        cur.fovEnd = Math.min(cur.fovEnd || cur.fovStart || 40, (cur.fovStart || 40) - 2);
      }
    }

    // 2. Motivated shot transition inference when not explicitly set:
    //    hard cuts ONLY on big environment/camera jumps; all other same-scene cuts default to glide.
    if (!cur.transition && prev) {
      const text = `${cur.narration || ''} ${cur.sceneDescription || ''}`;
      const posJump = Math.hypot(
        cur.camStartPos[0] - prev.camStartPos[0],
        cur.camStartPos[1] - prev.camStartPos[1],
        cur.camStartPos[2] - prev.camStartPos[2]
      );
      const lookJump = Math.hypot(
        cur.camStartLook[0] - prev.camStartLook[0],
        cur.camStartLook[1] - prev.camStartLook[1],
        cur.camStartLook[2] - prev.camStartLook[2]
      );
      const isBigJump =
        cur.environment !== prev.environment ||
        posJump >= 6.5 ||
        lookJump >= 4.5;

      if (cur.isTwist || cur.cameraMovement === 'whip_dramatic') {
        cur.transition = 'whip';
      } else if (
        cur.lighting !== prev.lighting ||
        cur.lighting === 'memory' ||
        /\b(years?|months?|weeks?|later|meanwhile|finally|remember|once upon|flashback)\b/i.test(text)
      ) {
        cur.transition = 'dissolve';
      } else if (isBigJump) {
        cur.transition = 'cut';
      } else {
        cur.transition = 'glide';
      }
    }

    const hasPinnedAction = (cur.actors || []).some(
      (a) => a.action === 'shoot' || a.action === 'sign' || a.prop === 'document'
    );
    const curCrowdTotal = (cur.crowds || []).reduce((sum, c) => sum + Math.max(0, c.count || 0), 0);
    const hasLargeFleetOrArmy =
      (cur.visualAnalysis?.minVehicleCount || 0) > 0 ||
      (cur.visualAnalysis?.minActorCount || 0) >= 5 ||
      curCrowdTotal >= 20;

    const keepAuthoredCloseup =
      inferredShotType === 'closeup' || inferredShotType === 'extreme_closeup' || inferredShotType === 'reaction';

    if (idx > 0 && prev && !hasPinnedAction && !hasLargeFleetOrArmy && !isDeliberateWide && !keepAuthoredCloseup) {
      const dPrev = Math.hypot(
        prev.camStartPos[0] - prev.camStartLook[0],
        prev.camStartPos[1] - prev.camStartLook[1],
        prev.camStartPos[2] - prev.camStartLook[2]
      );
      const dCur = Math.hypot(
        cur.camStartPos[0] - cur.camStartLook[0],
        cur.camStartPos[1] - cur.camStartLook[1],
        cur.camStartPos[2] - cur.camStartLook[2]
      );
      const azPrev = Math.atan2(
        prev.camStartPos[0] - prev.camStartLook[0],
        prev.camStartPos[2] - prev.camStartLook[2]
      );
      const azCur = Math.atan2(
        cur.camStartPos[0] - cur.camStartLook[0],
        cur.camStartPos[2] - cur.camStartLook[2]
      );
      const samePos =
        Math.hypot(
          cur.camStartPos[0] - prev.camStartPos[0],
          cur.camStartPos[1] - prev.camStartPos[1],
          cur.camStartPos[2] - prev.camStartPos[2]
        ) < 0.45;
      const prevStoryType = resolveStoryShotType(prev);
      const repeatedMediumRun =
        (inferredShotType === 'medium' || inferredShotType === 'two_shot') &&
        (prevStoryType === 'medium' || prevStoryType === 'two_shot');
      const sameSideAngle = Math.sign(azCur || 1) === Math.sign(azPrev || 1) && Math.abs(azCur - azPrev) < 0.35;
      const sameScaleAndAngle =
        (Math.abs(dCur - dPrev) < 1.1 && Math.abs(azCur - azPrev) < 0.14) ||
        (repeatedMediumRun && sameSideAngle);
      const sameMove = cur.cameraMovement === prev.cameraMovement;

      if (samePos || sameMove || sameScaleAndAngle || repeatedMediumRun) {
        let nextMv: ShotSpec['cameraMovement'] = cur.cameraMovement;
        if (sameMove) {
          nextMv = presets[idx % presets.length];
          if (nextMv === prev.cameraMovement) {
            nextMv = presets[(idx + 1) % presets.length];
          }
        }
        const needScaleContrast = samePos || sameScaleAndAngle || repeatedMediumRun;
        const canPushClose =
          needScaleContrast &&
          cur.actors.length === 1 &&
          cur.actors[0].moveToX === undefined &&
          (idx % 2 === 1 || prevStoryType === 'medium');
        const canPromoteOts =
          needScaleContrast &&
          !canPushClose &&
          cur.actors.length >= 2 &&
          prevStoryType !== 'ots';
        const sideSign = azPrev >= 0 ? -1 : 1;
        const baseVx = cur.camStartPos[0] - cur.camStartLook[0];
        const baseVz = cur.camStartPos[2] - cur.camStartLook[2];
        const rXZ = Math.hypot(baseVx, baseVz) || 4.0;
        const targetAz = sameSideAngle ? sideSign * 0.44 : azCur;
        const scaleMult = canPushClose ? 0.65 : needScaleContrast ? (dPrev < 7.5 ? 1.18 : 0.86) : 1.0;
        const newR = rXZ * scaleMult;
        const newStartX = sameSideAngle ? cur.camStartLook[0] + Math.sin(targetAz) * newR : cur.camStartLook[0] + baseVx * scaleMult + sideSign * (canPushClose ? 0.65 : 1.1);
        const newStartZ = sameSideAngle ? cur.camStartLook[2] + Math.cos(targetAz) * newR : cur.camStartLook[2] + baseVz * scaleMult;

        cur = sanitizeShotSpec(
          {
            ...cur,
            shotType: canPushClose
              ? (idx % 3 === 1 ? 'closeup' : 'reaction')
              : canPromoteOts
                ? 'ots'
                : cur.shotType,
            cameraMovement: nextMv,
            cameraAngle: canPushClose
              ? 'Intimate Close-Up'
              : canPromoteOts
                ? 'Over-the-shoulder shot'
                : needScaleContrast && scaleMult > 1.1
                  ? '3/4 Medium Wide'
                  : cur.cameraAngle,
            camStartPos: [
              newStartX,
              canPushClose ? Math.max(1.22, cur.camStartPos[1]) : cur.camStartPos[1],
              newStartZ,
            ],
            camEndPos: [
              sameSideAngle ? cur.camEndLook[0] + Math.sin(targetAz * 0.85) * (newR * 0.88) : cur.camEndPos[0] - sideSign * 0.45,
              cur.camEndPos[1],
              sameSideAngle ? cur.camEndLook[2] + Math.cos(targetAz * 0.85) * (newR * 0.88) : cur.camEndPos[2] - (canPushClose ? 0.4 : 0.6),
            ],
            fovStart: canPushClose ? Math.min(cur.fovStart || 38, 35) : cur.fovStart,
            fovEnd: canPushClose ? Math.min(cur.fovEnd || 36, 33) : cur.fovEnd,
          },
          characters,
          biome
        );
      }
    }

    // 3. Enforce strict Task B framing, horizon lower-half, and wall-clearance guarantees
    const hasShipsOrAerial =
      cur.cameraMovement === 'aerial_reveal' ||
      cur.shotType === 'high_angle' ||
      (cur.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat');
    if (!hasShipsOrAerial) {
      const enforced = enforceShotCameraFraming({
        shot: cur,
        characters,
        biome,
        terrP: cur.terrainProgress ?? 0,
        shotType: cur.shotType,
        allowRelocateActors: !hasPinnedAction && !hasLargeFleetOrArmy,
      });
      const desk = (cur.sceneObjects || []).find((o) => o.kind === 'desk');
      let nextStartPos = enforced.camStartPos;
      let nextEndPos = enforced.camEndPos;
      if (hasPinnedAction && desk) {
        const minZ = desk.z + 2.4;
        if (nextStartPos[2] < minZ) nextStartPos = [nextStartPos[0], nextStartPos[1], minZ];
        if (nextEndPos[2] < minZ) nextEndPos = [nextEndPos[0], nextEndPos[1], minZ];
      }
      cur = {
        ...cur,
        shotType: enforced.shotType,
        cameraAngle:
          enforced.shotType === 'ots' && cur.shotType !== 'ots'
            ? 'Over-the-shoulder shot'
            : cur.cameraAngle,
        camStartPos: nextStartPos,
        camStartLook: enforced.camStartLook,
        ...(enforced.camVia ? { camVia: enforced.camVia } : {}),
        camEndPos: nextEndPos,
        camEndLook: enforced.camEndLook,
        fovStart: enforced.fovStart,
        fovEnd: enforced.fovEnd,
        actors: enforced.actors || cur.actors,
      };
    }

    // 4. Ensure smooth curved camVia arcs on orbital / dolly / pan shots without breaking framing bounds
    if (!cur.camVia && cur.cameraMovement !== 'static' && CURVED_MOVES.has(cur.cameraMovement)) {
      const arcSign = idx % 2 === 0 ? 1 : -1;
      const midX = (cur.camStartPos[0] + cur.camEndPos[0]) * 0.5;
      const midY = (cur.camStartPos[1] + cur.camEndPos[1]) * 0.5;
      const midZ = (cur.camStartPos[2] + cur.camEndPos[2]) * 0.5;
      const midLookX = (cur.camStartLook[0] + cur.camEndLook[0]) * 0.5;
      const midLookY = (cur.camStartLook[1] + cur.camEndLook[1]) * 0.5;
      const midLookZ = (cur.camStartLook[2] + cur.camEndLook[2]) * 0.5;
      const baseD = Math.hypot(midX - midLookX, midZ - midLookZ) || 1;
      const lateralOffset = arcSign * Math.min(0.65, baseD * 0.14);
      const candX =
        biome === 'historic_street'
          ? Math.max(-5.5, Math.min(5.5, midX + lateralOffset))
          : midX + lateralOffset;
      const altX =
        biome === 'historic_street'
          ? Math.max(-5.5, Math.min(5.5, midX - lateralOffset))
          : midX - lateralOffset;
      const gCand = groundAt(candX, midZ, cur.terrainProgress ?? 0, biome);
      const gAlt = groundAt(altX, midZ, cur.terrainProgress ?? 0, biome);
      const safeViaX = gAlt + 0.15 < gCand ? altX : candX;
      const gVia = Math.min(gCand, gAlt + 0.15 < gCand ? gAlt : gCand);
      const isAerialOrHigh =
        cur.cameraMovement === 'aerial_reveal' ||
        cur.shotType === 'high_angle' ||
        (cur.sceneObjects || []).some((o) => o.kind === 'warship' || o.kind === 'boat');
      const rawViaY = isAerialOrHigh
        ? midY + 1.0
        : Math.min(midY, midLookY - 0.14);
      const safeViaY = Math.max(gVia + 0.55, rawViaY);
      if (!isAerialOrHigh && safeViaY > midLookY - 0.14) {
        const lift = safeViaY + 0.14 - midLookY;
        cur = {
          ...cur,
          camStartLook: [
            cur.camStartLook[0],
            Number((cur.camStartLook[1] + lift).toFixed(2)),
            cur.camStartLook[2],
          ],
          camEndLook: [
            cur.camEndLook[0],
            Number((cur.camEndLook[1] + lift).toFixed(2)),
            cur.camEndLook[2],
          ],
        };
      }
      cur = {
        ...cur,
        camVia: [
          Number(safeViaX.toFixed(2)),
          Number(safeViaY.toFixed(2)),
          Number(midZ.toFixed(2)),
        ],
      };
    }

    // 5. Ensure consecutive close-ups never share the same body pose (vary arm poses / actions)
    const finalType = resolveStoryShotType(cur);
    if (
      (finalType === 'closeup' || finalType === 'extreme_closeup' || finalType === 'reaction') &&
      cur.actors.length > 0
    ) {
      const a0 = cur.actors[0];
      const poseKey = (a: ShotActorPlacement) =>
        `${a.mode || 'stand'}|${a.action || 'idle'}|${a.armL || 'hang'}|${a.armR || 'hang'}|${a.prop || 'none'}`;
      const curKey = poseKey(a0);
      const prevCUKey = (out as ShotSpec[] & { _lastCUPose?: string })._lastCUPose;
      if (prevCUKey && curKey === prevCUKey && !a0.prop && !a0.heldObjectId) {
        const poseAlts: Array<{ action: ShotActorPlacement['action']; armL: ShotActorPlacement['armL']; armR: ShotActorPlacement['armR'] }> = [
          { action: 'point', armL: 'hip', armR: 'point' },
          { action: 'wave', armL: 'hang', armR: 'up' },
          { action: 'react', armL: 'chin', armR: 'hang' },
          { action: 'laugh', armL: 'belly', armR: 'belly' },
          { action: 'glare', armL: 'hip', armR: 'hip' },
          { action: 'celebrate', armL: 'up', armR: 'up' },
        ];
        const chosen =
          poseAlts.find(
            (alt) => `${a0.mode || 'stand'}|${alt.action}|${alt.armL}|${alt.armR}|none` !== prevCUKey
          ) || poseAlts[0];
        cur = {
          ...cur,
          actors: [
            { ...a0, action: chosen.action, armL: chosen.armL, armR: chosen.armR },
            ...cur.actors.slice(1),
          ],
        };
      }
      (out as ShotSpec[] & { _lastCUPose?: string })._lastCUPose = poseKey(cur.actors[0]);
    }

    out.push(resolveSceneObjectsForShotFraming(cur, characters, biome));
  }

  return out;
}

export function applyDirectorVarietyPass(plan: ShotPlan): ShotPlan {
  if (plan.usesMountainManDemo || !plan.shots?.length) return plan;
  return {
    ...plan,
    shots: diversifyPlanCameras(plan.shots, plan.characters || [], plan.biome, true),
  };
}

