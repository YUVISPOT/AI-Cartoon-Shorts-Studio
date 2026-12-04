import assert from 'node:assert/strict';
import test from 'node:test';
import { createMountainManDemoProject } from '../shared/demoProject';
import { drawIllustratedRouteMap } from './routeMap2d';
import { compileShotPlanFrameForShotIndex } from './storyCompiler';
import { INK } from './toonbase';

function createMockCanvas2dContext() {
  const texts: string[] = [];
  const strokeStyles: string[] = [];
  const fillStyles: string[] = [];
  let lineToCalls = 0;

  const makeGrad = () => ({ addColorStop: () => {} });
  const state = {
    strokeStyle: '',
    fillStyle: '',
  };
  const ctx = {
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v: string) { state.strokeStyle = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v: string) { state.fillStyle = v; },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {},
    fillRect() {},
    rect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {
      lineToCalls++;
    },
    quadraticCurveTo() {},
    arc() {},
    ellipse() {},
    clip() {},
    setLineDash() {},
    createLinearGradient: makeGrad,
    createRadialGradient: makeGrad,
    measureText(txt: string) {
      return { width: txt.length * 9 };
    },
    fillText(txt: string) {
      texts.push(txt);
    },
    fill() {
      if (typeof state.fillStyle === 'string') fillStyles.push(state.fillStyle);
    },
    stroke() {
      if (typeof state.strokeStyle === 'string') strokeStyles.push(state.strokeStyle);
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts, strokeStyles, fillStyles, getLineToCalls: () => lineToCalls };
}

test('drawIllustratedRouteMap renders labelled Start/End points, route lines, and character #241726 ink for Shots 7 and 10', () => {
  const aroundRec = createMockCanvas2dContext();
  drawIllustratedRouteMap(aroundRec.ctx, 540, 960, {
    mode: 'around',
    routeLongReveal: 0.92,
    routeLongAlpha: 1,
    routeShortReveal: 0,
    routeShortAlpha: 0,
    frame: 890,
    arrivePulse: 1.4,
  });

  assert.ok(aroundRec.texts.includes('START'));
  assert.ok(aroundRec.texts.includes('VILLAGE'));
  assert.ok(aroundRec.texts.includes('END'));
  assert.ok(aroundRec.texts.includes('CLINIC'));
  assert.ok(aroundRec.texts.includes('70 km'));
  assert.ok(aroundRec.strokeStyles.includes(INK), 'Map outlines must use character dark-plum INK #241726');
  assert.ok(aroundRec.getLineToCalls() > 20);

  const routeRec = createMockCanvas2dContext();
  drawIllustratedRouteMap(routeRec.ctx, 540, 960, {
    mode: 'route',
    routeLongReveal: 1,
    routeLongAlpha: 0.45,
    routeShortReveal: 1,
    routeShortAlpha: 1,
    frame: 1126,
    shortcutComplete: true,
    walkerColors: ['#3b78b8', '#e68c32'],
  });

  assert.ok(routeRec.texts.includes('START'));
  assert.ok(routeRec.texts.includes('VILLAGE'));
  assert.ok(routeRec.texts.includes('END'));
  assert.ok(routeRec.texts.includes('CLINIC'));
  assert.ok(routeRec.texts.includes('60 km SHORTER!'));
  assert.ok(routeRec.strokeStyles.includes(INK), 'Shortcut map outlines must use character dark-plum INK #241726');
});

test('Mountain Man Shots 7 and 10 compile as sharp 2D map shots across their full shot ranges', () => {
  const mm = createMountainManDemoProject().shotPlan!;
  const st7Mid = compileShotPlanFrameForShotIndex(mm, 7, 865);
  assert.ok(st7Mid.world.routeLong && st7Mid.world.routeLong.reveal > 0.3);
  assert.equal(st7Mid.dof.cInf, 0);

  const st10Start = compileShotPlanFrameForShotIndex(mm, 10, 1048);
  const st10End = compileShotPlanFrameForShotIndex(mm, 10, 1130);
  assert.equal(st10Start.world.short, true);
  assert.ok(st10Start.world.routeShort && st10End.world.routeShort);
  assert.ok(st10End.world.routeShort!.reveal > st10Start.world.routeShort!.reveal);
  assert.equal(st10Start.dof.cInf, 0);
  assert.equal(st10End.dof.cInf, 0);
});
