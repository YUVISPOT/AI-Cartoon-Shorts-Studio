import type {
  ArtDirectionLock,
  CharacterBibleEntry,
  CharacterDef,
  CharacterReferenceSpec,
  CrowdFormationSpec,
  CrowdRequirement,
  CrowdScaleCategory,
  EnvironmentBiome,
  EnvironmentBlueprint,
  LightPresetId,
  ProductionBlueprint,
  PropSpec,
  ResearchReport,
  SceneObjectPlacement,
  ScriptAnalysis,
} from '../shared/types';
import { recommendBiomeFromScript } from './sceneValidation';

export function createDefaultArtDirectionLock(
  eraLabel = 'Period Storyboard',
  timeOfDay: LightPresetId = 'day'
): ArtDirectionLock {
  const isNight = timeOfDay === 'night';
  const artStyle: ArtDirectionLock['artStyle'] = isNight ? 'noir_ink_cartoon' : '2d_cartoon_storybook';
  const paletteHex = isNight
    ? ['#182032', '#2c3d59', '#f59e0b', '#cbd5e1', '#78350f']
    : ['#385f8c', '#d97706', '#e7d7b8', '#4d6b3c', '#26242b'];
  const lineStyle = isNight
    ? 'Crisp black ink contour (3px outer silhouette, 1.5px inner fold lines)'
    : 'Warm charcoal storybook ink outline (2.8px outer contour, clean hand-drawn taper)';
  const lightingStyle = isNight
    ? 'Cool midnight moon key with warm sodium practical highlights and crisp rim light'
    : 'Three-quarter warm sunlight key, cool sky fill, and clear figure-ground separation';
  return {
    locked: true,
    artStyle,
    lineStyle,
    outlinePx: isNight ? 3.0 : 2.8,
    shadingMode: isNight ? 'flat_cel' : 'two_tone_painted',
    paletteHex,
    lightingStyle,
    proportionPreset: 'storybook_3_5_head',
    stylePrompt:
      `2D illustrated cartoon character matching ${eraLabel}, ` +
      `proportions: 3.5-head stylized animation build, ${lineStyle}, ` +
      `shading: ${isNight ? 'clean flat cel shading with warm rim bounce' : 'crisp two-tone painted cel shading'}, ` +
      `lighting: ${lightingStyle}, solid pure-white or transparent background, full body head-to-toe clearly separated, NO 3D clay/CGI realism.`,
  };
}

export function classifyCrowdRequirementScale(text: string): CrowdScaleCategory {
  const lower = text.toLowerCase();
  if (/\b(millions?|tens of thousands|massive crowd|packed plaza|whole city|huge gathering)\b/i.test(lower)) {
    return 'massive_gathering';
  }
  if (/\b(thousands|army|armies|regiment|legion|battalion|brigade|troops marching)\b/i.test(lower)) {
    return 'army';
  }
  if (/\b(civilians|spectators|onlookers|citizens|crowd|villagers|townspeople|watching from both sides|hundreds)\b/i.test(lower)) {
    return 'crowd';
  }
  if (/\b(group|squad|dozen|several|few|handful)\b/i.test(lower)) {
    return 'small_group';
  }
  if (/\b(two|pair|both|couple)\b/i.test(lower)) {
    return 'pair';
  }
  return 'single';
}

export function analyzeScriptEntities(
  script: string,
  title = 'Untitled Short',
  existingCharacters: CharacterDef[] = []
): ScriptAnalysis {
  const text = `${title}\n${script}`.trim();
  const lower = text.toLowerCase();

  // Year detection (e.g., 1994, 1859, 1945)
  const yearMatch = text.match(/\b(1[6-9]\d{2}|20[0-2]\d)\b/);
  const periodYear = yearMatch ? Number(yearMatch[1]) : undefined;

  let eraLabel = periodYear ? `${periodYear}` : 'Historical / Narrative Period';
  if (periodYear && periodYear >= 1990 && periodYear <= 1999) {
    eraLabel = `1990s Small-Town America (${periodYear})`;
  } else if (periodYear && periodYear >= 1910 && periodYear <= 1950) {
    eraLabel = `Early-to-Mid 20th Century (${periodYear})`;
  } else if (periodYear && periodYear < 1910) {
    eraLabel = `${periodYear} Historical Period`;
  } else if (/\bhistoric city|soldiers marched|regiment|emperor|treaty\b/i.test(lower)) {
    eraLabel = 'Late 19th / Early 20th Century Historic Era';
  } else if (/\bgas station|sheriff|patrol car\b/i.test(lower)) {
    eraLabel = '1990s Roadside Americana';
  }

  let countryRegion = 'Unspecified Region';
  if (/\b(american|america|small american town|sheriff|u\.?s\.?a?)\b/i.test(lower)) {
    countryRegion = 'United States (Small Town)';
  } else if (/\b(british|britain|london|england)\b/i.test(lower)) {
    countryRegion = 'United Kingdom';
  } else if (/\b(india|indian|gandhi|delhi)\b/i.test(lower)) {
    countryRegion = 'India';
  } else if (/\b(historic city|europe|prussia|france|paris|berlin)\b/i.test(lower)) {
    countryRegion = 'Historic European City';
  }

  const timeOfDay: ScriptAnalysis['timeOfDay'] = /\b(night|midnight|dark|moon|flickering streetlight|quiet night|stars?)\b/i.test(lower)
    ? 'night'
    : /\b(sunset|dusk|golden|twilight|evening)\b/i.test(lower)
      ? 'golden'
      : /\b(dawn|morning|sunrise)\b/i.test(lower)
        ? 'morning'
        : 'day';

  const weather: ScriptAnalysis['weather'] = /\b(rain|storm|downpour)\b/i.test(lower)
    ? 'rain'
    : /\b(fog|mist|misty|haze)\b/i.test(lower)
      ? 'misty'
      : /\b(overcast|cloudy|gray sky)\b/i.test(lower)
        ? 'overcast'
        : 'clear';

  const recommendedBiome = recommendBiomeFromScript(text);

  let setting = 'Town plaza';
  if (recommendedBiome === 'highway_gas_station') {
    setting = 'Isolated roadside gas station & highway apron';
  } else if (recommendedBiome === 'historic_street') {
    setting = 'Wide historic city boulevard with stone sidewalks';
  } else if (recommendedBiome === 'island_coast') {
    setting = 'Coastal island shoreline';
  } else if (recommendedBiome === 'supermarket') {
    setting = 'Interior supermarket aisles';
  } else if (recommendedBiome === 'bridge_river') {
    setting = 'Timber bridge over river gorge';
  }

  const mood =
    /\b(mysterious|quiet night|flickering|eerie|stranger|suspense|isolated)\b/i.test(lower)
      ? 'Suspense / Mystery'
      : /\b(thousands of soldiers|marched|army|epic|historic)\b/i.test(lower)
        ? 'Grand Historical Spectacle'
        : /\b(funny|laugh|pig|absurd|comed)\b/i.test(lower)
          ? 'Satirical Comedy'
          : 'Cinematic Storytelling';

  // Extract character specs grounded in script
  const characters: ScriptAnalysis['characters'] = [];
  const pushChar = (c: ScriptAnalysis['characters'][number]) => {
    if (!characters.some((x) => x.id === c.id || x.name.toLowerCase() === c.name.toLowerCase())) {
      characters.push(c);
    }
  };

  if (/\bsheriff\b/i.test(lower)) {
    pushChar({
      id: 'sheriff_lead',
      name: 'Sheriff',
      role: 'Small-Town Lawman',
      identityType: 'unnamed',
      eraDetails: `${periodYear || 1994} US county sheriff in tan uniform shirt, 6-point brass star badge, Sam Browne leather belt, Stetson campaign hat.`,
    });
  }
  if (/\b(mysterious person|stranger|shadowy figure|cloaked figure|mysterious figure)\b/i.test(lower)) {
    pushChar({
      id: 'mysterious_stranger',
      name: 'Mysterious Person',
      role: 'Unknown Stranger',
      identityType: 'unnamed',
      eraDetails: 'Enigmatic 1990s stranger in dark charcoal trenchcoat with upturned collar, wide fedora casting shadow over eyes.',
    });
  }
  if (/\bgandhi\b/i.test(lower)) {
    pushChar({
      id: 'gandhi',
      name: 'Mahatma Gandhi',
      role: 'Historical Leader',
      identityType: 'historical_figure',
      eraDetails: 'Iconic round wire-rimmed glasses, white homespun khadi dhoti and shawl, wooden walking staff, thin serene build.',
    });
  }

  for (const ch of existingCharacters) {
    if (ch.id === 'hero' && ch.name === 'Lead Character') continue;
    if (ch.id === 'companion' && ch.name === 'Supporting Character') continue;
    pushChar({
      id: ch.id,
      name: ch.name,
      role: ch.role,
      identityType: ch.identityType === 'named' ? 'named' : 'unnamed',
      eraDetails: ch.visualDescription || `${ch.role} matching ${eraLabel}`,
    });
  }

  // Crowd requirements (explicitly supporting 60-250+ coordinated 2D crowds)
  const crowdRequirements: CrowdRequirement[] = [];
  const hasSoldiersArmy = /\b(thousands of soldiers|soldiers marched|army|regiments?|battalions?|troops)\b/i.test(lower);
  const hasSidewalkCivilians = /\b(civilians watched|both sides of the road|onlookers|citizens lined|spectators)\b/i.test(lower);

  if (hasSoldiersArmy) {
    crowdRequirements.push({
      id: 'crowd_marching_army',
      label: 'Marching Army Column',
      role: 'soldier',
      scaleCategory: /\bthousands\b/i.test(lower) ? 'army' : classifyCrowdRequirementScale(text),
      recommendedCount: /\bthousands\b/i.test(lower) ? 120 : 64,
      placement: 'center_road',
      movement: 'march',
    });
  }
  if (hasSidewalkCivilians) {
    crowdRequirements.push(
      {
        id: 'crowd_civilians_left',
        label: 'Left Sidewalk Civilians',
        role: 'civilian',
        scaleCategory: 'crowd',
        recommendedCount: 36,
        placement: 'left_sidewalk',
        movement: 'watch',
      },
      {
        id: 'crowd_civilians_right',
        label: 'Right Sidewalk Civilians',
        role: 'civilian',
        scaleCategory: 'crowd',
        recommendedCount: 36,
        placement: 'right_sidewalk',
        movement: 'watch',
      }
    );
  }

  // Key props, vehicles, buildings
  const keyProps: string[] = [];
  if (/\b(gas station|fuel|pump)\b/i.test(lower)) keyProps.push('fuel_pump', 'payphone', 'trash_bin');
  if (/\b(streetlight|street lamp|flickering)\b/i.test(lower)) keyProps.push('streetlight');
  if (/\b(banner|flag)\b/i.test(lower) || hasSoldiersArmy) keyProps.push('banner', 'barricade');
  if (/\b(rifle|musket|gun|pistol)\b/i.test(lower)) keyProps.push('rifle');
  if (/\b(treaty|sign|document)\b/i.test(lower)) keyProps.push('desk', 'document');

  const vehicles: string[] = [];
  if (/\bold car\b|\bcar parked\b|\bsedan\b/i.test(lower)) vehicles.push('car_sedan');
  if (/\bsheriff\b/i.test(lower)) vehicles.push('police_car');
  if (/\b(warship|ship|fleet)\b/i.test(lower)) vehicles.push('warship');

  const buildings: string[] = [];
  if (/\bgas station\b/i.test(lower)) buildings.push('gas_station');
  if (/\bhistoric city|streets|buildings\b/i.test(lower)) buildings.push('historic_building');

  const visualActionBeats = script
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  return {
    analyzedAt: new Date().toISOString(),
    eraLabel,
    periodYear,
    countryRegion,
    setting,
    recommendedBiome,
    timeOfDay,
    weather,
    mood,
    characters,
    crowdRequirements,
    keyProps: Array.from(new Set(keyProps)),
    vehicles: Array.from(new Set(vehicles)),
    buildings: Array.from(new Set(buildings)),
    visualActionBeats,
  };
}

export function buildProceduralResearchFallback(
  analysis: ScriptAnalysis,
  script: string,
  characters: CharacterDef[] = []
): ResearchReport {
  const is1994Gas = analysis.recommendedBiome === 'highway_gas_station';
  const isHistoricMarch = analysis.recommendedBiome === 'historic_street';

  const verifiedFacts: string[] = [];
  const artisticInterpretations: string[] = [];

  if (is1994Gas) {
    verifiedFacts.push(
      '1990s U.S. county sheriff deputies commonly wore tan/khaki button-down uniform shirts with dark trousers, star shield badge, leather duty belt, and campaign/Stetson hat.',
      'Rural 1994 American highway gas stations typically featured rectangular canopy overhangs over dual analog mechanical fuel pumps, neon/fluorescent storefront signage, payphones, and boxy 1980s-90s sedans.',
      'High-pressure sodium streetlights of the 1990s emitted a distinct 2200K warm amber-orange pool contrasting sharply against cool night moonlight.'
    );
    artisticInterpretations.push(
      'Stylized 3.5-head 2D cartoon proportions with crisp black ink outlines for sheriff and stranger characters.',
      'Atmospheric night contrast using flickering sodium light pulses around the mysterious figure.'
    );
  } else if (isHistoricMarch) {
    verifiedFacts.push(
      'Historic military parades through European/civic boulevards marched in disciplined multi-file columns down wide stone-paved avenues.',
      'Raised stone sidewalks flanked carriage roads with multi-story masonry townhouses and wrought-iron streetlamps.',
      'Civilian onlookers gathered along both curbs in period coats, vests, dresses, hats, and bonnets.'
    );
    artisticInterpretations.push(
      'Coordinated GPU-instanced 2D sprite atlas crowd ranks preserving crisp illustrated silhouettes across 100+ soldiers and 70+ civilians.',
      'Dramatic slightly elevated 3/4 wide avenue camera emphasizing the scale disparity between organized ranks and crowded sidewalks.'
    );
  } else {
    verifiedFacts.push(
      `Story set in ${analysis.eraLabel} (${analysis.countryRegion}) within ${analysis.setting}.`,
      `Detected time of day: ${analysis.timeOfDay}, weather: ${analysis.weather}.`
    );
    artisticInterpretations.push(
      'Hybrid 2D cartoon characters composited with grounded contact shadows inside a stylized 3D world.'
    );
  }

  const charRefs: CharacterReferenceSpec[] = [];
  const seenIds = new Set<string>();
  const addRef = (spec: CharacterReferenceSpec) => {
    if (seenIds.has(spec.characterId)) return;
    seenIds.add(spec.characterId);
    charRefs.push(spec);
  };

  for (const ac of analysis.characters) {
    addRef({
      characterId: ac.id,
      name: ac.name,
      identityType: ac.identityType,
      eraAndRegion: `${analysis.eraLabel}, ${analysis.countryRegion}`,
      silhouetteNotes:
        ac.id.includes('sheriff')
          ? 'Broad-shouldered lawman silhouette crowned by wide-brim Stetson hat'
          : ac.id.includes('stranger')
            ? 'Tall shadowy overcoat silhouette with upturned collar and tilted fedora'
            : 'Clear readable 2D cartoon silhouette with distinct headwear/wardrobe',
      facialAndHairTraits:
        ac.id.includes('stranger')
          ? 'Half-shadowed brow beneath fedora brim, intense narrow gaze'
          : ac.id.includes('sheriff')
            ? 'Alert weathered jaw, neat trim moustache, steady watchful eyes'
            : 'Expressive 2D cartoon eyes and eyebrows aligned with character role',
      clothingAndAccessories: ac.eraDetails,
      historicalAccuracyNotes: `Grounded in ${analysis.eraLabel} reference attire and accessories.`,
      artisticInterpretationNotes: 'Translated to crisp inked 2D sprite contours.',
    });
  }
  for (const ch of characters) {
    addRef({
      characterId: ch.id,
      name: ch.name,
      identityType: ch.identityType === 'named' ? 'named' : 'unnamed',
      eraAndRegion: `${analysis.eraLabel}, ${analysis.countryRegion}`,
      silhouetteNotes: `2D illustrated character (${ch.role})`,
      facialAndHairTraits: ch.visualDescription || ch.role,
      clothingAndAccessories: ch.visualDescription || `Period attire (${ch.outfitKey})`,
      historicalAccuracyNotes: `Consistent with ${analysis.eraLabel}.`,
      artisticInterpretationNotes: 'Crisp hand-inked 2D cel animation look.',
    });
  }

  return {
    researchedAt: new Date().toISOString(),
    isGrounded: false,
    eraSummary: `${analysis.eraLabel} — ${analysis.setting}`,
    periodYear: analysis.periodYear,
    countryRegion: analysis.countryRegion,
    architectureNotes: is1994Gas
      ? 'Single-story brick & corrugated awning 1994 roadside station with glowing convenience store windows, asphalt forecourt, and wooden utility poles.'
      : isHistoricMarch
        ? '3-to-4 story carved limestone/brick facades lining a wide cobblestone avenue with raised stone sidewalks and wrought-iron streetlamps.'
        : `Period architecture suitable for ${analysis.setting}.`,
    clothingNotes: is1994Gas
      ? '1994 US rural county sheriff khaki uniform + dark overcoat & fedora for mysterious stranger.'
      : isHistoricMarch
        ? 'Regimental dark tunics, crossbelts, kepi/shako headgear for soldiers; period coats, skirts, flat caps, bonnets for civilians.'
        : `Period wardrobe matching ${analysis.eraLabel}.`,
    vehicleNotes: analysis.vehicles.length
      ? `Period vehicles: ${analysis.vehicles.join(', ')} (${analysis.eraLabel}).`
      : 'No period vehicles required unless added in blueprint.',
    propNotes: analysis.keyProps.length
      ? `Story props: ${analysis.keyProps.join(', ')}.`
      : 'Supporting props derived from script beats.',
    lightingWeatherNotes: `${analysis.timeOfDay} sky, ${analysis.weather} atmosphere (${script.slice(0, 80)}).`,
    verifiedFacts,
    artisticInterpretations,
    groundingSources: [],
    characterReferences: charRefs,
  };
}

export function derivePropSpecs(
  analysis: ScriptAnalysis,
  research: ResearchReport
): PropSpec[] {
  const out: PropSpec[] = [];
  const pushProp = (spec: PropSpec) => {
    if (!out.some((p) => p.id === spec.id)) out.push(spec);
  };

  for (const kind of analysis.vehicles) {
    pushProp({
      id: `prop_${kind}`,
      name: kind === 'car_sedan' ? '1990s Old Parked Sedan' : kind === 'police_car' ? '1994 Sheriff Patrol Cruiser' : 'Historical Vessel',
      representation: '3d_object',
      objectKind: kind as PropSpec['objectKind'],
      eraNotes: research.vehicleNotes,
      visualDescription: `${analysis.eraLabel} 3D vehicle asset rendered with crisp toon shading`,
    });
  }
  for (const b of analysis.buildings) {
    pushProp({
      id: `prop_${b}`,
      name: b === 'gas_station' ? '1994 Roadside Gas Station & Canopy' : 'Historic Multi-Story Facade',
      representation: '3d_object',
      objectKind: b as PropSpec['objectKind'],
      eraNotes: research.architectureNotes,
      visualDescription: `${analysis.eraLabel} 3D architectural centerpiece`,
    });
  }
  for (const k of analysis.keyProps) {
    const isSmall2D = k === 'document' || k === 'rifle';
    pushProp({
      id: `prop_${k}`,
      name: k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      representation: isSmall2D ? '2d_sprite' : '3d_object',
      objectKind: (['fuel_pump', 'streetlight', 'payphone', 'trash_bin', 'banner', 'barricade', 'desk', 'document'].includes(k)
        ? k
        : undefined) as PropSpec['objectKind'],
      eraNotes: research.propNotes,
      visualDescription: `${k.replace(/_/g, ' ')} styled for ${analysis.eraLabel}`,
    });
  }
  return out;
}

export function deriveEnvironmentBlueprints(
  analysis: ScriptAnalysis,
  crowds: CrowdFormationSpec[] = [],
  keyObjects: SceneObjectPlacement[] = []
): EnvironmentBlueprint[] {
  const biome: EnvironmentBiome = analysis.recommendedBiome;
  return [
    {
      id: `env_primary_${biome}`,
      biome,
      title: analysis.setting,
      timeOfDay: analysis.timeOfDay,
      weather: analysis.weather,
      streetLayout:
        biome === 'highway_gas_station'
          ? 'Two-lane dark asphalt highway opening onto concrete fuel apron'
          : biome === 'historic_street'
            ? '11m cobblestone carriageway with raised 4.5m stone sidewalks on left and right'
            : `${biome} open 3D staging layout`,
      structures: analysis.buildings,
      vehicles: analysis.vehicles,
      crowdFormations: crowds,
      keyObjects,
    },
  ];
}

export function buildProductionBlueprint(
  title: string,
  analysis: ScriptAnalysis,
  research: ResearchReport
): ProductionBlueprint {
  return {
    generatedAt: new Date().toISOString(),
    sceneInfo: {
      title,
      era: analysis.eraLabel,
      location: analysis.countryRegion,
      timeOfDay: analysis.timeOfDay,
      weather: analysis.weather,
      mood: analysis.mood,
      recommendedBiome: analysis.recommendedBiome,
    },
    characterInfo: research.characterReferences,
    environmentInfo: {
      architectureStyle: research.architectureNotes,
      roadAndGroundType:
        analysis.recommendedBiome === 'highway_gas_station'
          ? 'Two-lane asphalt road + oil-stained concrete forecourt'
          : analysis.recommendedBiome === 'historic_street'
            ? 'Cobblestone boulevard + raised cut-stone sidewalks'
            : 'Period natural & cobblestone terrain',
      practicalLights:
        analysis.recommendedBiome === 'highway_gas_station'
          ? ['Flickering sodium streetlight', 'Fuel canopy overhead fluorescent', 'Warm store window spill']
          : ['Wrought-iron boulevard streetlamps'],
      vehicles: analysis.vehicles,
      props: analysis.keyProps,
      crowdPlan: analysis.crowdRequirements,
    },
  };
}

export function synthesizeInitialCharacterBible(
  characters: CharacterDef[],
  lock: ArtDirectionLock,
  research?: ResearchReport | null
): CharacterBibleEntry[] {
  const refsById = new Map((research?.characterReferences || []).map((r) => [r.characterId, r]));
  return characters.map((ch) => {
    const ref = refsById.get(ch.id);
    const hasImg = Boolean(ch.modelImageUrl);
    return {
      characterId: ch.id,
      name: ch.name,
      role: ch.role,
      locked: false,
      canonicalPrompt: `${lock.stylePrompt} Character: ${ch.name} (${ch.role}). ${ref?.clothingAndAccessories || ch.visualDescription || ch.outfitKey}`,
      referenceAssetId: ch.modelAssetId,
      referenceImageUrl: ch.modelImageUrl,
      spriteSheetAssetId: ch.modelAssetId ? `${ch.modelAssetId}_sheet` : undefined,
      spriteSheetUrl: ch.modelImageUrl,
      views: ['front', 'side', 'three_quarter', 'back'],
      expressions: ['neutral', 'stern', 'shock', 'smile'],
      poses: ['idle', 'walk_0', 'walk_1', 'walk_2', 'talk', 'react'],
      qcStatus: hasImg ? 'passed' : 'pending',
      qcNotes: hasImg ? ['2D asset attached'] : ['Procedural 2D toonbase rig ready; AI sprite optional'],
      updatedAt: new Date().toISOString(),
    };
  });
}
