'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function createRendererQualityContext({
  quality = 'high',
  adaptiveQualityGuard = true,
  devicePixelRatio = 2,
  innerWidth = 1920,
  innerHeight = 1080,
  bloom = true,
  bloomStrength = 0.8,
} = {}) {
  const source = read('public/js/modules/01-scene/00-renderer-quality.js');
  let now = 1000;
  let applyPowerCalls = 0;
  const cssBudgetCalls = [];
  const canvasEl = { style: {}, tabIndex: 0 };

  const context = vm.createContext({
    Math,
    Number,
    String,
    Object,
    Array,
    isFinite,
    innerWidth,
    innerHeight,
    performance: { now: () => now },
    window: { devicePixelRatio },
    document: {
      getElementById: (id) => (id === 'canvas-container' ? { appendChild: () => {} } : null),
    },
    THREE: {
      Scene: function Scene() {
        this.background = null;
      },
      PerspectiveCamera: function PerspectiveCamera() {},
      WebGLRenderer: function WebGLRenderer() {
        this.domElement = canvasEl;
        this.setClearColor = () => {};
        this.setPixelRatio = () => {};
        this.setSize = () => {};
        this.getPixelRatio = () => 1;
      },
    },
    fx: {
      performanceQuality: quality,
      adaptiveQualityGuard,
      foregroundFpsMode: 'vsync',
      bloom,
      bloomStrength,
    },
    uniforms: {
      uBloomStrength: { value: bloom ? bloomStrength : 0 },
    },
    normalizePerformanceQuality: (v) => String(v || 'balanced'),
    normalizeForegroundFpsMode: (v) => String(v || 'vsync'),
    foregroundFixedFpsForMode: () => null,
    isDeepBackgroundMode: () => false,
    runtimePerfBudgetLevel: () => 2,
    applyRendererPowerMode: () => {
      applyPowerCalls += 1;
    },
    applyCssCompositorBudget: (budgetLevel, guardLevel) => {
      cssBudgetCalls.push({ budgetLevel, guardLevel });
    },
  });

  vm.runInContext(source, context, { filename: '00-renderer-quality.js' });
  return {
    context,
    setNow(nextNow) {
      now = nextNow;
    },
    getApplyPowerCalls() {
      return applyPowerCalls;
    },
    getCssBudgetCalls() {
      return cssBudgetCalls;
    },
  };
}

test('adaptive quality guard stays at level 0 below threshold or before sustain window', () => {
  const { context } = createRendererQualityContext();
  assert.equal(typeof context.evaluateAdaptiveQualityGuard, 'function');
  assert.equal(typeof context.resetAdaptiveQualityGuard, 'function');
  assert.equal(context.RENDER_VISIBLE_VSYNC, true);

  let res = context.evaluateAdaptiveQualityGuard(1.5, 1000, context.fx);
  assert.deepEqual({ ...res }, { level: 0, dprScale: 1, bloomScale: 1, cssBlurLevel: 0 });

  res = context.evaluateAdaptiveQualityGuard(2.6, 2000, context.fx);
  assert.equal(res.level, 0);

  // Brief high pressure < 2000ms followed by drop must not trigger level 1
  res = context.evaluateAdaptiveQualityGuard(3.2, 3500, context.fx);
  assert.equal(res.level, 0);

  res = context.evaluateAdaptiveQualityGuard(2.0, 3600, context.fx);
  assert.equal(res.level, 0);

  // Re-entering >= 2.5 starts a fresh 2000ms window
  res = context.evaluateAdaptiveQualityGuard(2.7, 4000, context.fx);
  assert.equal(res.level, 0);
  res = context.evaluateAdaptiveQualityGuard(2.7, 5999, context.fx);
  assert.equal(res.level, 0);
});

test('adaptive quality guard escalates to level 1 and level 2 and scales DPR/bloom/CSS', () => {
  const { context } = createRendererQualityContext({
    quality: 'high',
    devicePixelRatio: 2,
    innerWidth: 1920,
    innerHeight: 1080,
  });

  const baseDpr = context.getRenderPixelRatio();
  assert.ok(baseDpr > 1.2);

  // Sustain pressure >= 2.5 for >= 2000ms -> Level 1
  context.evaluateAdaptiveQualityGuard(3.0, 1000, context.fx);
  const lvl1 = context.evaluateAdaptiveQualityGuard(3.0, 3000, context.fx);
  assert.deepEqual({ ...lvl1 }, { level: 1, dprScale: 0.88, bloomScale: 0.72, cssBlurLevel: 1 });
  assert.equal(context.runtimeFrameGuardLevel(), 1);

  const lvl1Dpr = context.getRenderPixelRatio();
  assert.ok(Math.abs(lvl1Dpr - Math.max(0.72, baseDpr * 0.88)) < 1e-6);

  // Sustain pressure >= 5.0 for >= 3000ms -> Level 2
  context.evaluateAdaptiveQualityGuard(5.2, 4000, context.fx);
  assert.equal(context.evaluateAdaptiveQualityGuard(5.4, 6999, context.fx).level, 1);
  const lvl2 = context.evaluateAdaptiveQualityGuard(5.5, 7000, context.fx);
  assert.deepEqual({ ...lvl2 }, { level: 2, dprScale: 0.78, bloomScale: 0.50, cssBlurLevel: 2 });
  assert.equal(context.runtimeFrameGuardLevel(), 2);

  const lvl2Dpr = context.getRenderPixelRatio();
  assert.ok(Math.abs(lvl2Dpr - Math.max(0.72, baseDpr * 0.78)) < 1e-6);

  // Eco quality with low DPR must still clamp at >= quality.min (0.52)
  context.fx.performanceQuality = 'eco';
  context.window.devicePixelRatio = 0.6;
  assert.ok(context.getRenderPixelRatio() >= 0.52);
  assert.equal(context.RENDER_VISIBLE_VSYNC, true);
});

test('adaptive quality guard requires sustained pressure <= 0.8 for >= 5000ms to recover', () => {
  const { context } = createRendererQualityContext();

  context.evaluateAdaptiveQualityGuard(3.0, 1000, context.fx);
  context.evaluateAdaptiveQualityGuard(3.0, 3000, context.fx);
  assert.equal(context.evaluateAdaptiveQualityGuard(5.5, 6000, context.fx).level, 1);
  assert.equal(context.evaluateAdaptiveQualityGuard(5.5, 9000, context.fx).level, 2);

  // Pressure in hysteresis band (0.8 < p < 2.5) must not recover
  assert.equal(context.evaluateAdaptiveQualityGuard(1.1, 12000, context.fx).level, 2);

  // Brief <= 0.8 (< 5000ms) followed by spike resets recovery timer
  assert.equal(context.evaluateAdaptiveQualityGuard(0.6, 13000, context.fx).level, 2);
  assert.equal(context.evaluateAdaptiveQualityGuard(0.6, 17999, context.fx).level, 2);
  assert.equal(context.evaluateAdaptiveQualityGuard(1.0, 18000, context.fx).level, 2);

  // Sustained <= 0.8 for >= 5000ms recovers to level 0
  assert.equal(context.evaluateAdaptiveQualityGuard(0.7, 19000, context.fx).level, 2);
  assert.equal(context.evaluateAdaptiveQualityGuard(0.5, 23999, context.fx).level, 2);
  const recovered = context.evaluateAdaptiveQualityGuard(0.4, 24000, context.fx);
  assert.deepEqual({ ...recovered }, { level: 0, dprScale: 1, bloomScale: 1, cssBlurLevel: 0 });
  assert.equal(context.runtimeFrameGuardLevel(), 0);
});

test('adaptive quality guard resets immediately when disabled or switched to ultra', () => {
  const harness = createRendererQualityContext({ bloom: true, bloomStrength: 0.8 });
  const { context } = harness;

  context.evaluateAdaptiveQualityGuard(3.0, 1000, context.fx);
  assert.equal(context.evaluateAdaptiveQualityGuard(3.0, 3000, context.fx).level, 1);

  // Disabling adaptiveQualityGuard resets immediately to level 0 and restores power/css/bloom
  const prevPowerCalls = harness.getApplyPowerCalls();
  const prevCssCalls = harness.getCssBudgetCalls().length;
  context.fx.adaptiveQualityGuard = false;
  const disabledRes = context.evaluateAdaptiveQualityGuard(6.0, 3500, context.fx);
  assert.deepEqual({ ...disabledRes }, { level: 0, dprScale: 1, bloomScale: 1, cssBlurLevel: 0 });
  assert.equal(context.runtimeFrameGuardLevel(), 0);
  assert.ok(harness.getApplyPowerCalls() > prevPowerCalls);
  assert.ok(harness.getCssBudgetCalls().length > prevCssCalls);
  assert.equal(context.uniforms.uBloomStrength.value, 0.8);

  // Re-enable and escalate again, then switch performanceQuality to ultra
  context.fx.adaptiveQualityGuard = true;
  context.evaluateAdaptiveQualityGuard(3.0, 4000, context.fx);
  assert.equal(context.evaluateAdaptiveQualityGuard(3.0, 6000, context.fx).level, 1);

  context.fx.performanceQuality = 'ultra';
  const ultraRes = context.evaluateAdaptiveQualityGuard(6.0, 6500, context.fx);
  assert.deepEqual({ ...ultraRes }, { level: 0, dprScale: 1, bloomScale: 1, cssBlurLevel: 0 });
  assert.equal(context.runtimeFrameGuardLevel(), 0);
  assert.equal(context.RENDER_VISIBLE_VSYNC, true);
});

test('05-fx-panel-performance syncs adaptiveQualityGuard/idlePowerSave toggles and resets guard on ultra', () => {
  const panelSource = read('public/js/modules/07-fx/05-fx-panel-performance.js');
  assert.match(panelSource, /getElementById\('t-adaptiveQualityGuard'\)/);
  assert.match(panelSource, /getElementById\('t-idlePowerSave'\)/);
  assert.match(panelSource, /next === 'ultra' && typeof resetAdaptiveQualityGuard === 'function'/);
});
