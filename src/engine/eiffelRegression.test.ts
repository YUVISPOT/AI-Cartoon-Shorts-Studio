import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMyPlan } from '../../scripts/my-plan';
import { autoRepairPlanIssues, reviewShotPlanFrames } from './frameReview';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { compileInstancedCrowdGroup } from './crowdSystem';
import { groundAt } from './terrain';
import {
  LANDMARK_OBJECT_KINDS,
  computeLandmarkHeadLineOffset,
  computeScreenBoxOverlapFraction,
  enforceShotCameraFraming,
  getActorWorldHeight,
  isBoxWithinMargin,
  projectActorScreenBox,
  projectSceneObjectScreenBox,
  resolveStoryShotType,
  type Vec3,
} from './cameraDirector';

const NON_OCCLUDING_KINDS = new Set([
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

const MILITARY_HATS = new Set(['shako', 'shako_tall', 'cap', 'kepi', 'pickelhaube', 'helmet']);

function primaryHeights(plan: ReturnType<typeof buildMyPlan>, shotIdx: number, samples = 6) {
  const s = plan.shots[shotIdx];
  const out: Array<number | null> = [];
  for (let k = 0; k < samples; k++) {
    const f = Math.round(s.startFrame + ((s.endFrame - 1 - s.startFrame) * k) / (samples - 1));
    const st = compileShotPlanFrameForShotIndex(plan, shotIdx, f, null);
    const a = st.actors.find((x) => x.visible !== false && !String(x.id).includes('crowd_'));
    if (!a) { out.push(null); continue; }
    const b = projectActorScreenBox({
      id: a.id, x: a.pos[0], groundY: a.y ?? 0, z: a.pos[1],
      height: getActorWorldHeight(a.outfit?.species as any, a.opts?.mode as any, a.outfit?.build as any, a.scale ?? 1),
      camPos: st.cam.pos as any, camLook: st.cam.look as any, fovDeg: st.cam.fov, aspect: 9 / 16, rollDeg: st.cam.roll || 0,
    });
    out.push(b.inFrame ? b.heightFraction : null);
  }
  return out;
}

describe('Eiffel Tower story (non-demo, historic_street) regression', () => {
  const raw = buildMyPlan();
  const plan = autoRepairPlanIssues(raw, reviewShotPlanFrames(raw, null));

  it('does not inject a 120-soldier march into a story about two civilians', () => {
    for (const s of plan.shots) {
      const total = (s.crowds || []).reduce((n, c) => n + (c.count || 0), 0);
      assert.ok(total <= 20, `shot ${s.index} has ${total} crowd members`);
    }
  });

  it('keeps the six scrap dealers the plan asked for in shot 2', () => {
    const crowd = (plan.shots[2].crowds || []).find((c) => /dealer/i.test(c.label || ''));
    assert.ok(crowd, 'dealers crowd was deleted');
    assert.equal(crowd!.count, 6);
  });

  it('honours authored close-ups (shots 1, 4, 6, 11) with the character >= 55% of frame height', () => {
    for (const i of [1, 4, 6, 11]) {
      assert.equal(resolveStoryShotType(plan.shots[i], plan.dialogue, 30), 'closeup', `shot ${i} type`);
      const hs = primaryHeights(plan, i);
      assert.ok(hs.every((h) => h !== null && h >= 0.55), `shot ${i} heights: ${hs.map((h) => (h === null ? 'OUT' : Math.round(h * 100) + '%')).join(' ')}`);
    }
  });

  it('tracking shot 7 keeps Lustig in frame the whole time', () => {
    const hs = primaryHeights(plan, 7);
    assert.ok(hs.every((h) => h !== null), `shot 7: ${hs.map((h) => (h === null ? 'OUT' : Math.round(h * 100) + '%')).join(' ')}`);
  });

  it('keeps foreground scene objects <= 15% overlap in close-ups/mediums and uses carried/beside shot-specific newspapers', () => {
    for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
      const s = plan.shots[sIdx];
      const shotType = resolveStoryShotType(s, plan.dialogue, plan.fps || 30);
      const isCloseupOrMedium =
        shotType === 'closeup' ||
        shotType === 'extreme_closeup' ||
        shotType === 'reaction' ||
        shotType === 'medium' ||
        shotType === 'two_shot' ||
        shotType === 'ots';

      // Item 3b: newspaper headline & carried/beside check
      for (const obj of s.sceneObjects || []) {
        if (obj.kind === 'newspaper') {
          assert.ok(obj.label && obj.label.trim().length > 0, `shot ${sIdx} newspaper has empty label`);
          assert.ok(!/breaking\s*news/i.test(obj.label), `shot ${sIdx} newspaper still uses BREAKING NEWS`);
          const prim = s.actors[0];
          const held = Boolean(obj.carriedByActorId && s.actors.some((a) => a.characterId === obj.carriedByActorId && a.heldObjectId === obj.id));
          const distBeside = prim ? Math.hypot(obj.x - prim.x, obj.z - prim.z) : 99;
          assert.ok(held || distBeside >= 0.85, `shot ${sIdx} newspaper neither held nor beside actor (dist=${distBeside.toFixed(2)})`);
        }
      }

      if (!isCloseupOrMedium) continue;

      for (const frac of [0, 0.5, 1]) {
        const f = Math.round(s.startFrame + (s.endFrame - 1 - s.startFrame) * frac);
        const st = compileShotPlanFrameForShotIndex(plan, sIdx, f, null);
        const prim = st.actors.find((a) => a.visible !== false && !String(a.id).includes('crowd_'));
        if (!prim) continue;
        const pGy = groundAt(prim.pos[0], prim.pos[1], st.world.progress, st.biome);
        const pBox = projectActorScreenBox({
          id: prim.id,
          x: prim.pos[0],
          groundY: prim.y ?? pGy,
          z: prim.pos[1],
          height: getActorWorldHeight(prim.outfit?.species as any, prim.opts?.mode as any, prim.outfit?.build as any, prim.scale ?? 1),
          camPos: st.cam.pos as Vec3,
          camLook: st.cam.look as Vec3,
          fovDeg: st.cam.fov,
          aspect: 9 / 16,
          rollDeg: st.cam.roll || 0,
        });

        for (let oIdx = 0; oIdx < (st.sceneObjects || []).length; oIdx++) {
          const obj = st.sceneObjects![oIdx];
          if (NON_OCCLUDING_KINDS.has(obj.kind)) continue;
          if ((obj.kind === 'bench' || obj.kind === 'chair') && prim.opts?.mode === 'sit' && obj.z <= prim.pos[1] - 0.14) {
            continue;
          }
          const oGy = groundAt(obj.x, obj.z, st.world.progress, st.biome);
          const objBox = projectSceneObjectScreenBox({
            id: obj.id || `${obj.kind}_${oIdx}`,
            obj,
            groundY: oGy,
            camPos: st.cam.pos as Vec3,
            camLook: st.cam.look as Vec3,
            fovDeg: st.cam.fov,
            aspect: 9 / 16,
            rollDeg: st.cam.roll || 0,
            carrier: obj.carriedByActorId
              ? { x: prim.pos[0], y: prim.y ?? pGy, z: prim.pos[1], scale: prim.scale ?? 1, kind: prim.kind, dir: (prim.dir || [1, 0]) as [number, number] }
              : undefined,
          });
          if (objBox.inFrame && objBox.minDepth <= pBox.depth + 0.25) {
            const ov = computeScreenBoxOverlapFraction(objBox, pBox);
            assert.ok(ov <= 0.15, `shot ${sIdx} frame ${f}: ${obj.kind} covers ${(ov * 100).toFixed(1)}% of ${prim.id}`);
          }
        }
      }
    }
  });

  it('renders civilian role and neutral faction crowd members as civilians without soldier uniforms or hats', () => {
    for (const sIdx of [2, 10]) {
      const s = plan.shots[sIdx];
      const f = Math.round((s.startFrame + s.endFrame) * 0.5);
      const st = compileShotPlanFrameForShotIndex(plan, sIdx, f, null);
      const crowdActors = st.actors.filter((a) => String(a.id).includes('crowd_'));
      assert.ok(crowdActors.length > 0, `expected crowd actors in shot ${sIdx}`);
      for (const a of crowdActors) {
        assert.equal(a.outfitKey, 'civilian', `shot ${sIdx} ${a.id} outfitKey=${a.outfitKey}`);
        assert.equal(Boolean(a.opts?.rifle), false, `shot ${sIdx} ${a.id} must not carry rifle`);
        assert.notEqual(a.opts?.prop, 'rifle');
        assert.ok(!MILITARY_HATS.has(String(a.outfit?.hat || '')), `shot ${sIdx} ${a.id} wearing military hat ${a.outfit?.hat}`);
      }
    }

    // Also verify instanced crowds normalize neutral faction and civilian role
    const civInstanced = compileInstancedCrowdGroup(
      { id: 'civ_large', label: 'City Crowd', faction: 'american', role: 'civilian', formation: 'scatter', scaleCategory: 'crowd', count: 30, originX: 0, originZ: 0 },
      0, 0, 0, 30, 'historic_street', 0
    );
    assert.equal(civInstanced.role, 'civilian');
    assert.equal(civInstanced.prop, null);

    const neutralInstanced = compileInstancedCrowdGroup(
      { id: 'neutral_large', label: 'Neutral Crowd', faction: 'neutral', role: 'soldier', formation: 'scatter', scaleCategory: 'crowd', count: 30, originX: 0, originZ: 0 },
      1, 0, 0, 30, 'historic_street', 0
    );
    assert.equal(neutralInstanced.role, 'civilian');
    assert.equal(neutralInstanced.prop, null);

    // Small crowd with neutral faction & role soldier still compiles to civilian outfit without rifle/military hat
    const synPlan = structuredClone(plan);
    synPlan.shots[2].crowds = [
      { id: 'neutral_small', label: 'Neutral spectators', faction: 'neutral', role: 'soldier', formation: 'scatter', scaleCategory: 'small_group', count: 4, originX: 2, originZ: 10 },
    ];
    const synState = compileShotPlanFrameForShotIndex(synPlan, 2, synPlan.shots[2].startFrame + 5, null);
    for (const a of synState.actors.filter((x) => String(x.id).includes('neutral_small'))) {
      assert.equal(a.outfitKey, 'civilian');
      assert.equal(Boolean(a.opts?.rifle), false);
      assert.ok(!MILITARY_HATS.has(String(a.outfit?.hat || '')));
    }
  });

  it('keeps landmarks (eiffel_tower etc.) at least 2.5m sideways from the primary actor head line', () => {
    for (let sIdx = 0; sIdx < plan.shots.length; sIdx++) {
      const s = plan.shots[sIdx];
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const f = Math.round(s.startFrame + (s.endFrame - 1 - s.startFrame) * frac);
        const st = compileShotPlanFrameForShotIndex(plan, sIdx, f, null);
        const prim = st.actors.find((a) => a.visible !== false && !String(a.id).includes('crowd_'));
        if (!prim) continue;
        for (const obj of st.sceneObjects || []) {
          if (!LANDMARK_OBJECT_KINDS.has(obj.kind)) continue;
          const off = computeLandmarkHeadLineOffset([obj.x, obj.z], prim.pos, [st.cam.pos[0], st.cam.pos[2]]);
          if (off.along > 0) {
            assert.ok(
              Math.abs(off.sideways) >= 2.5,
              `shot ${sIdx} frame ${f}: landmark ${obj.kind} at (${obj.x},${obj.z}) only ${Math.abs(off.sideways).toFixed(2)}m sideways from head line`
            );
          }
        }
      }
    }
  });

  it('frames two-shots with >= 5% margin for both principal actors or switches to OTS when unable to fit in 9:16', () => {
    // Verify Shots 3 & 5 in the Eiffel plan either keep both actors within 5% margin or switched to OTS
    for (const sIdx of [3, 5]) {
      const s = plan.shots[sIdx];
      const stType = resolveStoryShotType(s, plan.dialogue, plan.fps || 30);
      assert.ok(stType === 'two_shot' || stType === 'ots', `shot ${sIdx} resolved to ${stType}`);
      if (stType === 'two_shot') {
        for (const frac of [0, 0.5, 1]) {
          const f = Math.round(s.startFrame + (s.endFrame - 1 - s.startFrame) * frac);
          const st = compileShotPlanFrameForShotIndex(plan, sIdx, f, null);
          const principals = st.actors.filter((a) => a.visible !== false && !String(a.id).includes('crowd_'));
          for (const act of principals.slice(0, 2)) {
            const gy = groundAt(act.pos[0], act.pos[1], st.world.progress, st.biome);
            const box = projectActorScreenBox({
              id: act.id,
              x: act.pos[0],
              groundY: act.y ?? gy,
              z: act.pos[1],
              height: getActorWorldHeight(act.outfit?.species as any, act.opts?.mode as any, act.outfit?.build as any, act.scale ?? 1),
              camPos: st.cam.pos as Vec3,
              camLook: st.cam.look as Vec3,
              fovDeg: st.cam.fov,
              aspect: 9 / 16,
              rollDeg: st.cam.roll || 0,
            });
            assert.ok(isBoxWithinMargin(box, 0.05), `shot ${sIdx} ${act.id} out of 5% safe margin`);
          }
        }
      }
    }

    // Tight two-shot that CAN fit in 9:16 keeps shotType === 'two_shot' with >= 5% margin for both actors
    const fitRes = enforceShotCameraFraming({
      shot: {
        ...plan.shots[3],
        shotType: 'two_shot',
        cameraAngle: 'Two-shot',
        actors: [
          { characterId: 'lustig', view: 'front', x: -0.55, z: 10, mode: 'stand', expression: 'neutral' },
          { characterId: 'poisson', view: 'front', x: 0.55, z: 10, mode: 'stand', expression: 'neutral' },
        ],
      },
      characters: plan.characters,
      biome: 'town_square',
    });
    assert.equal(fitRes.shotType, 'two_shot');
    for (const [ax, az] of [[-0.55, 10], [0.55, 10]]) {
      const boxStart = projectActorScreenBox({
        id: 'a', x: ax, groundY: 0, z: az, height: 1.75,
        camPos: fitRes.camStartPos, camLook: fitRes.camStartLook, fovDeg: fitRes.fovStart, aspect: 9 / 16,
      });
      const boxEnd = projectActorScreenBox({
        id: 'a', x: ax, groundY: 0, z: az, height: 1.75,
        camPos: fitRes.camEndPos, camLook: fitRes.camEndLook, fovDeg: fitRes.fovEnd, aspect: 9 / 16,
      });
      assert.ok(isBoxWithinMargin(boxStart, 0.05), 'fit two-shot start actor out of 5% margin');
      assert.ok(isBoxWithinMargin(boxEnd, 0.05), 'fit two-shot end actor out of 5% margin');
    }

    // Wide-separated two-shot that CANNOT fit in 9:16 automatically switches to OTS
    const otsRes = enforceShotCameraFraming({
      shot: {
        ...plan.shots[3],
        shotType: 'two_shot',
        cameraAngle: 'Two-shot',
        actors: [
          { characterId: 'lustig', view: 'side', x: -3.2, z: 10, mode: 'stand', expression: 'neutral' },
          { characterId: 'poisson', view: 'side', x: 3.2, z: 10, mode: 'stand', expression: 'neutral' },
        ],
      },
      characters: plan.characters,
      biome: 'historic_street',
    });
    assert.equal(otsRes.shotType, 'ots');
  });

  it('frame review has 0 errors after auto-repair', () => {
    const r = reviewShotPlanFrames(plan, null);
    assert.equal(r.issues.filter((i) => i.severity === 'error').length, 0, r.issues.map((i) => `${i.shotIndex}:${i.code}`).join(' '));
  });
});

