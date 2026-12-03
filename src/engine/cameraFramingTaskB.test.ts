import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject } from '../shared/demoProject';
import { buildSubtitleChunks } from '../shared/timing';
import type { CharacterDef, ShotPlan, ShotSpec } from '../shared/types';
import {
  enforceShotCameraFraming,
  getActorWorldHeight,
  measureShotHorizonAndWall,
  projectActorScreenBox,
} from './cameraDirector';
import { autoRepairPlanIssues, reviewShotPlanFrames } from './frameReview';
import { validateCameraFraming, validateCaptionPlacementOverActors, validateShotPlanQuality } from './qcValidators';
import { diversifyPlanCameras } from './sceneValidation';
import {
  computeSubtitleChunkSafeZones,
  computeSubtitleLayout,
  getSubtitleChunkIndexAtFrame,
  LOWER_CAPTION_Y_MAX,
  LOWER_CAPTION_Y_MIN,
  resolveCaptionSafeZone,
} from './subtitles';
import { groundAt } from './terrain';

const HERO: CharacterDef = {
  id: 'hero',
  name: 'Hero',
  role: 'Lead',
  seed: 1,
  outfitKey: 'hero',
  outfit: { jacket: '#2563eb' },
};

function makeSingleShotPlan(shot: ShotSpec, biome: ShotPlan['biome'] = 'town_square'): ShotPlan {
  return {
    biome,
    fps: 30,
    totalFrames: shot.endFrame,
    twistFrame: Math.floor(shot.endFrame * 0.5),
    musicMood: 'brass_parade',
    characters: [HERO],
    shots: [shot],
  };
}

test('enforceShotCameraFraming enforces >=35% medium, >=55% closeup, >=15% wide middle-third, and lower-half horizon', () => {
  const mediumShot: ShotSpec = {
    id: 'med_far',
    index: 0,
    title: 'Too Far Medium',
    startFrame: 0,
    endFrame: 90,
    narration: 'Hero waits in the plaza.',
    sceneDescription: 'Medium shot initially framed way too far.',
    environment: 'town_square',
    lighting: 'day',
    shotType: 'medium',
    cameraAngle: 'Medium',
    cameraMovement: 'push_in',
    camStartPos: [0, 5.0, 28],
    camStartLook: [0, 1.0, 14],
    camEndPos: [0, 4.5, 26],
    camEndLook: [0, 1.0, 14],
    fovStart: 42,
    fovEnd: 40,
    actors: [{ characterId: 'hero', view: 'front', x: 0, z: 14, mode: 'stand', expression: 'calm' }],
    sfxCues: [],
  };
  const medEnf = enforceShotCameraFraming({ shot: mediumShot, characters: [HERO], biome: 'town_square' });
  const medBox = projectActorScreenBox({
    id: 'hero',
    x: 0,
    groundY: 0,
    z: 14,
    height: getActorWorldHeight(undefined, 'stand'),
    camPos: medEnf.camStartPos,
    camLook: medEnf.camStartLook,
    fovDeg: medEnf.fovStart,
    aspect: 9 / 16,
  });
  const medMetrics = measureShotHorizonAndWall({
    camPos: medEnf.camStartPos,
    camLook: medEnf.camStartLook,
    fovDeg: medEnf.fovStart,
    aspect: 9 / 16,
    biome: 'town_square',
    terrP: 0,
    focusGroundY: 0,
  });
  assert.ok(medBox.heightFraction >= 0.35, `Expected medium height >= 35%, got ${(medBox.heightFraction * 100).toFixed(1)}%`);
  assert.ok(medMetrics.horizonScreenY >= 0.48, `Expected lower-half horizon, got ${medMetrics.horizonScreenY.toFixed(2)}`);

  const closeupShot: ShotSpec = {
    ...mediumShot,
    id: 'cu_far',
    shotType: 'closeup',
    cameraAngle: 'Close-Up',
    camStartPos: [0, 3.2, 22],
    camEndPos: [0, 3.0, 21],
  };
  const cuEnf = enforceShotCameraFraming({ shot: closeupShot, characters: [HERO], biome: 'town_square' });
  const cuBox = projectActorScreenBox({
    id: 'hero',
    x: 0,
    groundY: 0,
    z: 14,
    height: getActorWorldHeight(undefined, 'stand'),
    camPos: cuEnf.camStartPos,
    camLook: cuEnf.camStartLook,
    fovDeg: cuEnf.fovStart,
    aspect: 9 / 16,
  });
  assert.ok(cuBox.heightFraction >= 0.55, `Expected closeup height >= 55%, got ${(cuBox.heightFraction * 100).toFixed(1)}%`);

  const wideShot: ShotSpec = {
    ...mediumShot,
    id: 'wide_low',
    shotType: 'wide',
    cameraAngle: 'Wide Establishing',
    camStartPos: [0, 6.0, 42],
    camStartLook: [0, 4.0, 14],
    camEndPos: [0, 5.5, 40],
    camEndLook: [0, 3.8, 14],
  };
  const wideEnf = enforceShotCameraFraming({ shot: wideShot, characters: [HERO], biome: 'town_square' });
  const wideBox = projectActorScreenBox({
    id: 'hero',
    x: 0,
    groundY: 0,
    z: 14,
    height: getActorWorldHeight(undefined, 'stand'),
    camPos: wideEnf.camStartPos,
    camLook: wideEnf.camStartLook,
    fovDeg: wideEnf.fovStart,
    aspect: 9 / 16,
  });
  const wideMetrics = measureShotHorizonAndWall({
    camPos: wideEnf.camStartPos,
    camLook: wideEnf.camStartLook,
    fovDeg: wideEnf.fovStart,
    aspect: 9 / 16,
    biome: 'town_square',
    terrP: 0,
    focusGroundY: 0,
  });
  assert.ok(wideBox.heightFraction >= 0.15, `Expected wide height >= 15%, got ${(wideBox.heightFraction * 100).toFixed(1)}%`);
  assert.ok(
    wideBox.centerScreenY >= 1 / 3 && wideBox.centerScreenY <= 2 / 3,
    `Expected wide subject in middle third, got ${wideBox.centerScreenY.toFixed(2)}`
  );
  assert.ok(wideMetrics.horizonScreenY >= 0.48, `Expected wide lower-half horizon, got ${wideMetrics.horizonScreenY.toFixed(2)}`);
});

test('enforceShotCameraFraming escapes flat rock wall domination by pulling camera back or advancing actor', () => {
  const mm = createMountainManDemoProject();
  const hookShot = structuredClone(mm.shotPlan!.shots[0]);
  const enforced = enforceShotCameraFraming({
    shot: hookShot,
    characters: mm.shotPlan!.characters,
    biome: 'mountain_village',
    terrP: hookShot.terrainProgress ?? 0,
    allowRelocateActors: true,
  });
  const actors = enforced.actors || hookShot.actors;
  const p = actors[0];
  const gy = groundAt(p.x, p.z, hookShot.terrainProgress ?? 0, 'mountain_village');
  const m = measureShotHorizonAndWall({
    camPos: enforced.camStartPos,
    camLook: enforced.camStartLook,
    fovDeg: enforced.fovStart,
    aspect: 9 / 16,
    biome: 'mountain_village',
    terrP: hookShot.terrainProgress ?? 0,
    focusGroundY: gy,
    sceneObjects: hookShot.sceneObjects,
  });
  assert.ok(
    m.wallCoverageFraction <= 0.4,
    `Expected wall coverage <= 40% after Task B enforcement, got ${(m.wallCoverageFraction * 100).toFixed(1)}% (actor=${p.x},${p.z})`
  );
});

test('resolveCaptionSafeZone and computeSubtitleLayout use lower y 0.70-0.80 safe zone and switch to upper third when needed', () => {
  // 1. Clear frame -> lower y 0.70-0.80 safe zone (clear of Shorts bottom HUD overlays)
  const clearZone = resolveCaptionSafeZone([], 0.075, 0.72);
  assert.equal(clearZone.placement, 'lower_safe');
  assert.equal(clearZone.overlapsActor, false);
  assert.ok(
    clearZone.topFraction >= LOWER_CAPTION_Y_MIN - 1e-6 && clearZone.bottomFraction <= LOWER_CAPTION_Y_MAX + 1e-6,
    `Expected clear lower zone inside [0.70, 0.80], got [${clearZone.topFraction.toFixed(3)}, ${clearZone.bottomFraction.toFixed(3)}]`
  );

  // 2. Actor occupies lower zone (e.g. y in [0.48, 0.96]) -> moves caption cleanly into upper third [0.06, 0.32]
  const busyLowerActor = [{ x0: 0.34, y0: 0.48, x1: 0.66, y1: 0.96, isPrimary: true }];
  const avoidedZone = resolveCaptionSafeZone(busyLowerActor, 0.075, 0.72);
  assert.equal(avoidedZone.placement, 'upper_third');
  assert.equal(avoidedZone.overlapsActor, false);
  assert.ok(avoidedZone.bottomFraction <= 0.32);

  // 3. computeSubtitleLayout reflects upper-third avoidance and validateCaptionPlacementOverActors verifies no intersection
  const mockCtx = {
    font: '',
    measureText: (s: string) => ({ width: s.length * 14 }),
  } as unknown as CanvasRenderingContext2D;
  const layout = computeSubtitleLayout(
    mockCtx,
    {
      text: 'Watch out ahead!',
      start: 0,
      end: 2,
      words: [
        { word: 'Watch', active: false },
        { word: 'out', active: true },
        { word: 'ahead!', active: false },
      ],
    },
    1080,
    1920,
    busyLowerActor
  );
  assert.equal(layout.placement, 'upper_third');
  assert.equal(layout.overlapsActor, false);
  assert.ok(layout.centerY < 1920 * 0.33);
  assert.equal(
    validateCaptionPlacementOverActors(busyLowerActor, {
      x0: 0.14,
      y0: avoidedZone.topFraction,
      x1: 0.86,
      y1: avoidedZone.bottomFraction,
    }),
    true
  );
  assert.equal(
    validateCaptionPlacementOverActors(busyLowerActor, { x0: 0.14, y0: 0.70, x1: 0.86, y1: 0.80 }),
    false
  );
});

test('caption placement is decided ONCE per subtitle chunk across start/mid/end frames and never flips mid-chunk', () => {
  // Actor starts far back (y in ~[0.42, 0.66], clear of [0.70, 0.80]) and walks forward to camera (y ~[0.45, 0.95], overlapping [0.70, 0.80]).
  // Chunk-level solver tests start, middle, and end frames together and picks upper_third ONCE for the entire chunk.
  const movingPlan = makeSingleShotPlan({
    id: 'chunk_walk',
    index: 0,
    title: 'Walk Into Lower Band',
    startFrame: 0,
    endFrame: 90,
    narration: 'Hero walks up.',
    sceneDescription: 'Hero approaches camera across one subtitle chunk.',
    environment: 'town_square',
    lighting: 'day',
    shotType: 'medium',
    cameraAngle: 'Medium',
    cameraMovement: 'static',
    camStartPos: [0, 0.8, 22.0],
    camStartLook: [0, 1.35, 14.0],
    camEndPos: [0, 0.8, 22.0],
    camEndLook: [0, 1.35, 14.0],
    fovStart: 42,
    fovEnd: 42,
    actors: [{ characterId: 'hero', view: 'front', x: 0, z: 11.5, moveToX: 0, moveToZ: 16.0, mode: 'walk', expression: 'calm' }],
    sfxCues: [],
  });
  const chunks = buildSubtitleChunks(null, movingPlan.shots, 30);
  assert.equal(chunks.length, 1);
  const chunkZones = computeSubtitleChunkSafeZones(movingPlan, chunks, 30, null, 9 / 16);
  assert.equal(chunkZones[0].placement, 'upper_third');
  assert.equal(chunkZones[0].overlapsActor, false);

  const mockCtx = {
    font: '',
    measureText: (s: string) => ({ width: s.length * 14 }),
  } as unknown as CanvasRenderingContext2D;
  const sub = {
    text: chunks[0].text,
    start: chunks[0].start,
    end: chunks[0].end,
    words: chunks[0].words.map((w, i) => ({ word: w.word, active: i === 0 })),
  };
  const placementsSeen = new Set<string>();
  const centerYsSeen = new Set<number>();
  for (let f = 0; f < 90; f += 15) {
    const idx = getSubtitleChunkIndexAtFrame(chunks, f, 30);
    assert.equal(idx, 0);
    const res = computeSubtitleLayout(mockCtx, sub, 1080, 1920, undefined, chunkZones[idx]);
    placementsSeen.add(res.placement);
    centerYsSeen.add(res.centerY);
  }
  assert.equal(placementsSeen.size, 1, 'Caption placement must not flip within a chunk');
  assert.equal(centerYsSeen.size, 1, 'Caption centerY must remain constant within a chunk');
});

test('qcValidators and frameReview reject undersized characters, upper-half horizon, off-middle-third wides, and Mountain Man wall domination', () => {
  // Medium shot way too far + high camera -> fails SUBJECT_TOO_SMALL + HORIZON_OUT_OF_LOWER_HALF
  const badMedPlan = makeSingleShotPlan({
    id: 'bad_med',
    index: 0,
    title: 'Bad Medium',
    startFrame: 0,
    endFrame: 90,
    narration: 'Tiny figure with sky-high horizon.',
    sceneDescription: 'Tiny figure under high camera.',
    environment: 'town_square',
    lighting: 'day',
    shotType: 'medium',
    cameraAngle: 'Medium',
    cameraMovement: 'push_in',
    camStartPos: [0, 4.5, 26],
    camStartLook: [0, 0.9, 14],
    camEndPos: [0, 4.4, 25],
    camEndLook: [0, 0.9, 14],
    fovStart: 42,
    fovEnd: 40,
    actors: [{ characterId: 'hero', view: 'front', x: 0, z: 14, mode: 'stand', expression: 'calm' }],
    sfxCues: [],
  });
  const badCamIssues = validateCameraFraming(badMedPlan, 9 / 16);
  assert.ok(badCamIssues.some((i) => i.code === 'SUBJECT_TOO_SMALL' && i.severity === 'error'));
  assert.ok(badCamIssues.some((i) => i.code === 'HORIZON_OUT_OF_LOWER_HALF' && i.severity === 'error'));

  const badReview = reviewShotPlanFrames(badMedPlan, null);
  assert.equal(badReview.passed, false);
  assert.ok(badReview.issues.some((i) => i.code === 'SUBJECT_TOO_SMALL'));
  assert.ok(badReview.issues.some((i) => i.code === 'HORIZON_OUT_OF_LOWER_HALF'));

  // autoRepairPlanIssues fixes the framing violations and makes re-review pass
  const repaired = autoRepairPlanIssues(badMedPlan, badReview);
  const reReviewed = reviewShotPlanFrames(repaired, null);
  assert.equal(reReviewed.passed, true, `Expected repaired plan to pass, got: ${JSON.stringify(reReviewed.issues)}`);

  // Wide shot with character in bottom corner fails SUBJECT_NOT_IN_MIDDLE_THIRD
  const cornerWide = makeSingleShotPlan({
    id: 'bad_wide',
    index: 0,
    title: 'Bottom Corner Wide',
    startFrame: 0,
    endFrame: 90,
    narration: 'Wide shot with corner figure.',
    sceneDescription: 'Character pushed down into bottom edge.',
    environment: 'town_square',
    lighting: 'day',
    shotType: 'wide',
    cameraAngle: 'Wide',
    cameraMovement: 'push_in',
    camStartPos: [0, 1.0, 23],
    camStartLook: [0, 3.2, 14],
    camEndPos: [0, 1.0, 22],
    camEndLook: [0, 3.2, 14],
    fovStart: 42,
    fovEnd: 40,
    actors: [{ characterId: 'hero', view: 'front', x: 0, z: 14, mode: 'stand', expression: 'calm' }],
    sfxCues: [],
  });
  const cornerIssues = validateCameraFraming(cornerWide, 9 / 16);
  assert.ok(cornerIssues.some((i) => i.code === 'SUBJECT_NOT_IN_MIDDLE_THIRD' && i.severity === 'error'));

  // Synthetic steep mountain-cliff-facing shot MUST fail on WALL_DOMINATES_FRAME
  const cliffPlan = makeSingleShotPlan(
    {
      id: 'bad_cliff',
      index: 0,
      title: 'Cliff Wall Dominance',
      startFrame: 0,
      endFrame: 90,
      narration: 'Facing straight into the mountain cliff wall.',
      sceneDescription: 'Camera looks directly into the uncut mountain ridge.',
      environment: 'mountain_village',
      lighting: 'day',
      shotType: 'medium',
      cameraAngle: 'Medium',
      cameraMovement: 'push_in',
      camStartPos: [0.25, 2.2, 26],
      camStartLook: [0.25, 3.6, 12],
      camEndPos: [0.25, 2.1, 25],
      camEndLook: [0.25, 3.5, 12],
      fovStart: 42,
      fovEnd: 41,
      terrainProgress: 0.1,
      actors: [{ characterId: 'hero', view: 'side', x: 0.25, z: 18, mode: 'stand', expression: 'stubborn' }],
      sfxCues: [],
    },
    'mountain_village'
  );
  const cliffQc = validateShotPlanQuality(cliffPlan);
  assert.equal(cliffQc.passed, false);
  assert.ok(cliffQc.issues.some((i) => i.code === 'WALL_DOMINATES_FRAME' && i.severity === 'error'));
  const cliffReview = reviewShotPlanFrames(cliffPlan, null);
  assert.equal(cliffReview.passed, false);
  assert.ok(cliffReview.issues.some((i) => i.code === 'WALL_DOMINATES_FRAME' && i.severity === 'error'));

  // Built-in demo-mountain-man now passes Task B framing checks and chunk caption placement with 0 errors
  const mm = createMountainManDemoProject();
  const mmQc = validateShotPlanQuality(mm.shotPlan!);
  assert.equal(mmQc.passed, true, `Expected Mountain Man demo QC pass, got: ${JSON.stringify(mmQc.issues.filter((i) => i.severity === 'error'))}`);

  const mmReview = reviewShotPlanFrames(mm.shotPlan!, mm.timing);
  assert.equal(mmReview.passed, true, `Expected Mountain Man demo review pass, got: ${JSON.stringify(mmReview.issues.filter((i) => i.severity === 'error'))}`);

  const mmChunks = buildSubtitleChunks(mm.timing, mm.shotPlan!.shots, mm.shotPlan!.fps || 30);
  const mmChunkZones = computeSubtitleChunkSafeZones(mm.shotPlan!, mmChunks, mm.shotPlan!.fps || 30, mm.timing, 9 / 16);
  assert.ok(mmChunkZones.every((z) => !z.overlapsActor), 'All Mountain Man demo caption chunks should avoid primary actors');
});

test('multi-shot video includes 1-2 deliberate wide shots with character in 15-30% frame height', () => {
  const allMediumShots: ShotSpec[] = Array.from({ length: 6 }, (_, i) => ({
    id: `m_${i}`,
    index: i,
    title: `Medium Beat ${i + 1}`,
    startFrame: i * 90,
    endFrame: (i + 1) * 90,
    narration: `Beat ${i + 1} continues in the plaza.`,
    sceneDescription: 'Character stands in town square.',
    environment: 'town_square',
    lighting: 'day',
    shotType: 'medium',
    cameraAngle: 'Medium',
    cameraMovement: 'push_in',
    camStartPos: [0, 1.0, 18.2],
    camStartLook: [0, 1.15, 14],
    camEndPos: [0, 1.0, 17.8],
    camEndLook: [0, 1.15, 14],
    fovStart: 42,
    fovEnd: 40,
    actors: [{ characterId: 'hero', view: 'front', x: 0, z: 14, mode: 'stand', expression: 'calm' }],
    sfxCues: [],
  }));

  const diversified = diversifyPlanCameras(allMediumShots, [HERO], 'town_square', true);
  const wideShots = diversified.filter((s) => s.shotType === 'wide' || s.shotType === 'establishing');
  assert.ok(
    wideShots.length >= 1 && wideShots.length <= 2,
    `Expected 1-2 deliberate wide shots across 6-shot video, got ${wideShots.length}`
  );

  for (const w of wideShots) {
    const box = projectActorScreenBox({
      id: 'hero',
      x: w.actors[0].x,
      groundY: groundAt(w.actors[0].x, w.actors[0].z, 0, 'town_square'),
      z: w.actors[0].z,
      height: getActorWorldHeight(undefined, 'stand'),
      camPos: w.camStartPos,
      camLook: w.camStartLook,
      fovDeg: w.fovStart,
      aspect: 9 / 16,
    });
    assert.ok(
      box.heightFraction >= 0.15 && box.heightFraction <= 0.305,
      `Expected deliberate wide shot "${w.id}" actor height in 15-30%, got ${(box.heightFraction * 100).toFixed(1)}%`
    );
  }
});
