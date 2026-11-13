import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject } from '../shared/demoProject';
import { blinkAt, camKeys, catmull, kick } from './motion';
import { compileShotPlanFrameState } from './storyCompiler';
import { chanEnd, groundAt } from './terrain';

test('camKeys interpolates cleanly between keyframes', () => {
  const keys = [
    { f: 0, pos: [0, 2, 10] as [number, number, number], look: [0, 1, 0] as [number, number, number], fov: 40 },
    { f: 30, pos: [10, 4, 20] as [number, number, number], look: [2, 1, 0] as [number, number, number], fov: 50 },
  ];
  const p0 = camKeys(keys, 0);
  assert.deepEqual(p0.pos, [0, 2, 10]);
  const pMid = camKeys(keys, 15);
  assert.ok(Math.abs(pMid.pos[0] - 5) < 0.01);
  assert.ok(Math.abs(pMid.fov - 45) < 0.01);
});

test('catmull passes through start and end control points', () => {
  const pts: [number, number, number][] = [
    [0, 0, 0],
    [2, 5, 2],
    [10, 0, 10],
  ];
  const a = catmull(pts, 0);
  const b = catmull(pts, 1);
  assert.deepEqual(a, [0, 0, 0]);
  assert.deepEqual(b, [10, 0, 10]);
});

test('kick alternates sign and decays to zero', () => {
  const [x0] = kick(10, [{ f: 10, a: 0.05 }], 6);
  const [x1] = kick(11, [{ f: 10, a: 0.05 }], 6);
  const [xDone] = kick(16, [{ f: 10, a: 0.05 }], 6);
  assert.ok(x0 > 0);
  assert.ok(x1 < 0);
  assert.equal(xDone, 0);
});

test('blinkAt produces short 4-frame blinks', () => {
  let blinks = 0;
  for (let f = 0; f < 300; f++) {
    if (blinkAt(f, 3) > 0) blinks++;
  }
  assert.ok(blinks > 4 && blinks < 60);
});

test('terrain carve reduces ridge height along cut centerline', () => {
  const hIntact = groundAt(0, 0, 0, 'mountain_village');
  const hCarved = groundAt(0, 0, 1, 'mountain_village');
  assert.ok(hIntact > hCarved + 5);
  assert.ok(chanEnd(1) < chanEnd(0));
});

test('Mountain Man demo shotPlan compiles valid frames across all 12 shots', () => {
  const demo = createMountainManDemoProject();
  assert.ok(demo.shotPlan);
  for (const shot of demo.shotPlan.shots) {
    const mid = Math.round((shot.startFrame + shot.endFrame) / 2);
    const st = compileShotPlanFrameState(demo.shotPlan, mid);
    assert.equal(st.shot, shot.id);
    assert.ok(Number.isFinite(st.cam.pos[0]) && Number.isFinite(st.cam.pos[1]) && Number.isFinite(st.cam.pos[2]));
  }
});
