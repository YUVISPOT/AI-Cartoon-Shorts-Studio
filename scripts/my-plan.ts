import { reconcileShotPlanResult } from '../server/gemini';
import { createMountainManDemoProject } from '../src/shared/demoProject';
import type { Project } from '../src/shared/types';

export const MY_SCRIPT = [
  'In 1925, a con man named Victor Lustig read a newspaper in Paris.',
  'It said the Eiffel Tower was rusting and costing a fortune to maintain.',
  'So he forged government papers and invited six scrap dealers to a fancy hotel.',
  'He told them the tower would be sold for scrap, in total secret.',
  'One dealer, Andre Poisson, badly wanted to impress the important people.',
  'Lustig hinted he needed a bribe, and Poisson happily paid it.',
  'Poisson then handed over the money for the tower itself.',
  'Lustig vanished by train to Vienna with a suitcase of cash.',
  'Poisson was too embarrassed to tell the police.',
  'Lustig read the papers, found nothing, and came back to try again.',
  'The second group of dealers smelled a rat and called the police, so he fled.',
  "Today he's famous as the man who sold the Eiffel Tower, twice.",
];

const L = { characterId: 'lustig' };
const P = { characterId: 'poisson' };

// Shot plan written the way a model typically answers the schema: plausible but un-tuned camera numbers.
const rawShots: any[] = [
  { index: 0, title: 'Paris morning', sceneDescription: 'Victor Lustig reads a newspaper on a Paris street.', lighting: 'morning', cameraAngle: 'Wide establishing shot', cameraMovement: 'push_in',
    camStartPos: [-1.4, 1.5, 18.2], camStartLook: [0, 0.9, 10], camEndPos: [-0.6, 1.4, 16.8], camEndLook: [0, 0.9, 10], fovStart: 42, fovEnd: 40,
    actors: [{ ...L, view: 'front', x: 0, z: 10, mode: 'stand', expression: 'smile', action: 'idle' }],
    sceneObjects: [{ kind: 'newspaper', x: 0.6, z: 10 }, { kind: 'bench', x: -1.45, z: 12.8, rotY: 1.25 }, { kind: 'crate', x: 1.05, z: 14.2, scale: 0.85 }, { kind: 'historic_building', x: -5, z: 4 }, { kind: 'streetlight', x: 3, z: 8 }], sfxCues: [] },
  { index: 1, title: 'The headline', sceneDescription: 'Close-up of Lustig reacting to the newspaper headline about the rusting tower.', lighting: 'morning', cameraAngle: 'Close-up', cameraMovement: 'push_in',
    camStartPos: [0.5, 1.8, 15.5], camStartLook: [0, 1.4, 10], camEndPos: [0.3, 1.7, 14.0], camEndLook: [0, 1.4, 10], fovStart: 38, fovEnd: 36,
    actors: [{ ...L, view: 'front', x: 0, z: 10, mode: 'stand', expression: 'shock', action: 'react' }],
    sceneObjects: [{ kind: 'newspaper', x: 0.4, z: 10 }], sfxCues: [] },
  { index: 2, title: 'Forged papers', sceneDescription: 'Lustig forges government papers at a desk while six scrap dealers wait in the hotel lobby.', lighting: 'day', cameraAngle: 'Medium shot', cameraMovement: 'pan_smooth',
    camStartPos: [-3, 2.6, 19], camStartLook: [0, 1.2, 10], camEndPos: [2, 2.6, 19], camEndLook: [0, 1.2, 10], fovStart: 42, fovEnd: 42,
    actors: [{ ...L, view: 'front', x: 0, z: 10, mode: 'sit', expression: 'grin', action: 'sign', prop: 'quill' }],
    crowds: [{ label: 'scrap dealers', faction: 'neutral', role: 'civilian', formation: 'scatter', scaleCategory: 'small_group', count: 6, originX: 4, originZ: 11, mode: 'stand', view: 'front' }],
    sceneObjects: [{ kind: 'desk', x: 0, z: 10.6 }, { kind: 'document', x: 0, z: 10.4 }], sfxCues: [] },
  { index: 3, title: 'The secret', sceneDescription: 'Lustig whispers to Poisson that the tower will be sold for scrap.', lighting: 'day', cameraAngle: 'Two-shot', cameraMovement: 'dolly_smooth',
    camStartPos: [0, 2.2, 18], camStartLook: [0, 1.2, 10], camEndPos: [0, 2.0, 16], camEndLook: [0, 1.2, 10], fovStart: 40, fovEnd: 38,
    actors: [{ ...L, view: 'side', x: -1.2, z: 10, mode: 'stand', expression: 'stern', action: 'point' }, { ...P, view: 'side', x: 1.2, z: 10, mode: 'stand', expression: 'nervous', action: 'look' }], sfxCues: [] },
  { index: 4, title: 'Poisson wants in', sceneDescription: 'Close-up of Andre Poisson, eager and grinning.', lighting: 'day', cameraAngle: 'Close-up', cameraMovement: 'push_in',
    camStartPos: [0, 1.7, 14], camStartLook: [0, 1.4, 10], camEndPos: [0, 1.6, 12.5], camEndLook: [0, 1.4, 10], fovStart: 38, fovEnd: 36,
    actors: [{ ...P, view: 'front', x: 0, z: 10, mode: 'stand', expression: 'grin', action: 'point', armL: 'hip', armR: 'point' }], sfxCues: [] },
  { index: 5, title: 'The bribe', sceneDescription: 'Poisson hands Lustig a bribe in an envelope.', lighting: 'day', cameraAngle: 'Medium two-shot', cameraMovement: 'track_side',
    camStartPos: [-4, 2.4, 17], camStartLook: [0, 1.2, 10], camEndPos: [-2, 2.4, 16], camEndLook: [0, 1.2, 10], fovStart: 40, fovEnd: 40,
    actors: [{ ...L, view: 'side', x: -1, z: 10, mode: 'stand', expression: 'smile', action: 'idle' }, { ...P, view: 'side', x: 1, z: 10, mode: 'stand', expression: 'grin', action: 'point' }],
    sceneObjects: [{ kind: 'crate', x: 0, z: 10.5 }], sfxCues: [{ kind: 'clink', offsetSec: 1.5 }] },
  { index: 6, title: 'Signing over the tower', sceneDescription: 'Poisson signs a document and hands over the money for the tower.', lighting: 'day', cameraAngle: 'Close-up on document', cameraMovement: 'push_in',
    camStartPos: [1, 2.0, 15], camStartLook: [0, 1.2, 10], camEndPos: [0.5, 1.8, 13.5], camEndLook: [0, 1.2, 10], fovStart: 38, fovEnd: 36,
    actors: [{ ...P, view: 'front', x: 0, z: 10, mode: 'sit', expression: 'relief', action: 'sign', prop: 'quill' }],
    sceneObjects: [{ kind: 'desk', x: 0, z: 10.6 }, { kind: 'document', x: 0, z: 10.4 }], sfxCues: [] },
  { index: 7, title: 'Train to Vienna', sceneDescription: 'Lustig runs along the train tracks carrying a suitcase of cash.', lighting: 'golden', cameraAngle: 'Wide tracking shot', cameraMovement: 'tracking',
    camStartPos: [-5.5, 1.8, 22], camStartLook: [-3, 1.2, 10], camEndPos: [5.5, 1.8, 22], camEndLook: [3, 1.2, 10], fovStart: 44, fovEnd: 44, followActorId: 'lustig',
    actors: [{ ...L, view: 'side', x: -4.2, z: 11, moveToX: 4.2, moveToZ: 11, mode: 'run', expression: 'grin', action: 'run' }],
    sceneObjects: [{ kind: 'train_track', x: -1.8, z: 8.6, rotY: Math.PI / 2 }, { kind: 'train_track', x: 2.2, z: 8.6, rotY: Math.PI / 2 }, { kind: 'train', x: 0.4, z: 8.6, scale: 0.85, rotY: Math.PI / 2 }, { kind: 'crate', x: -3.8, z: 9.8 }], sfxCues: [{ kind: 'whoosh', offsetSec: 0.5 }] },
  { index: 8, title: 'Too embarrassed', sceneDescription: 'Poisson sits alone, sweating, too embarrassed to go to the police.', lighting: 'night', cameraAngle: 'Medium shot', cameraMovement: 'pull_back',
    camStartPos: [0, 2.2, 15], camStartLook: [0, 1.2, 10], camEndPos: [0, 2.8, 19], camEndLook: [0, 1.2, 10], fovStart: 40, fovEnd: 42,
    actors: [{ ...P, view: 'front', x: 0, z: 10, mode: 'sit', expression: 'sad', action: 'sit', sweatDrop: true }],
    sceneObjects: [{ kind: 'bench', x: 0, z: 10.3 }, { kind: 'lantern', x: 2, z: 9 }], sfxCues: [] },
  { index: 9, title: 'Back in Paris', sceneDescription: 'Lustig reads the newspaper again and finds nothing about his con.', lighting: 'day', cameraAngle: 'Medium shot', cameraMovement: 'push_in',
    camStartPos: [0, 2.4, 17], camStartLook: [0, 1.2, 10], camEndPos: [0, 2.2, 15], camEndLook: [0, 1.2, 10], fovStart: 40, fovEnd: 38,
    actors: [{ ...L, view: 'front', x: 0, z: 10, mode: 'stand', expression: 'smile', action: 'idle' }],
    sceneObjects: [{ kind: 'newspaper', x: 0.5, z: 10 }], sfxCues: [] },
  { index: 10, title: 'Police arrive', sceneDescription: 'A second group of dealers calls the police and Lustig flees.', lighting: 'day', cameraAngle: 'Wide shot', cameraMovement: 'whip_dramatic',
    camStartPos: [0, 3.2, 22], camStartLook: [0, 1.2, 10], camEndPos: [2.4, 2.8, 20], camEndLook: [0.6, 1.2, 10], fovStart: 46, fovEnd: 44, isTwist: false,
    actors: [{ ...L, view: 'side', x: -3.5, z: 11.6, moveToX: 4.5, moveToZ: 11.6, mode: 'run', expression: 'shock', action: 'run' }],
    crowds: [{ label: 'second dealers', faction: 'neutral', role: 'civilian', formation: 'scatter', scaleCategory: 'small_group', count: 5, originX: -0.8, originZ: 8.0, mode: 'stand', view: 'front' }],
    sceneObjects: [{ kind: 'police_car', x: 4.2, z: 7.4 }], sfxCues: [{ kind: 'whoosh', offsetSec: 0.2 }] },
  { index: 11, title: 'Twice', sceneDescription: 'Lustig grins at the camera, famous for selling the Eiffel Tower twice.', lighting: 'golden', cameraAngle: 'Close-up', cameraMovement: 'push_in',
    camStartPos: [0, 1.8, 14], camStartLook: [0, 1.4, 10], camEndPos: [0, 1.7, 12.5], camEndLook: [0, 1.4, 10], fovStart: 36, fovEnd: 34, isTwist: true,
    actors: [{ ...L, view: 'front', x: 0, z: 10, mode: 'stand', expression: 'grin', action: 'celebrate' }], sfxCues: [] },
];

const raw: any = {
  recommendedBiome: 'historic_street',
  characters: [
    { id: 'lustig', name: 'Victor Lustig', role: 'Con man', presetId: 'modern_man', identityType: 'named',
      visualDescription: 'Slim con man with a thin moustache, grey suit jacket, black trousers and a tan fedora hat',
      appearance: { topColor: '#6b7280', pantsColor: '#1f232c', hat: 'fedora', hasMoustache: true, hairColor: '#2f241f' } },
    { id: 'poisson', name: 'Andre Poisson', role: 'Scrap dealer', presetId: 'townsfolk_m', identityType: 'named',
      visualDescription: 'Stout middle-aged scrap dealer in a brown coat and black top hat, anxious and eager to impress',
      appearance: { build: 'stout', topColor: '#69462d', hat: 'tophat' } },
  ],
  shots: rawShots,
};

export function buildMyPlan() {
  const phraseWindows = MY_SCRIPT.map((text, i) => ({ index: i, text, startFrame: i * 100, endFrame: (i + 1) * 100 }));
  return reconcileShotPlanResult({ raw, existingCharacters: [], preserveExistingCharacters: false, phraseWindows, chosenBiome: 'historic_street', musicMood: 'brass_parade', fps: 30 });
}

export function buildMyProject(): Project {
  const p = createMountainManDemoProject();
  const plan = buildMyPlan();
  return { ...p, id: 'my-eiffel', title: 'The Man Who Sold the Eiffel Tower', isDemo: false, script: MY_SCRIPT.join(' '), shotPlan: plan, timing: undefined as any } as Project;
}
