import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMyPlan } from '../../scripts/my-plan';
import { autoRepairPlanIssues, reviewShotPlanFrames } from './frameReview';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { getActorWorldHeight, projectActorScreenBox, resolveStoryShotType } from './cameraDirector';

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

  it('frame review has 0 errors after auto-repair', () => {
    const r = reviewShotPlanFrames(plan, null);
    assert.equal(r.issues.filter((i) => i.severity === 'error').length, 0, r.issues.map((i) => `${i.shotIndex}:${i.code}`).join(' '));
  });
});
