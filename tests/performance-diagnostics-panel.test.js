'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function createMockElement(id = '', initialClasses = []) {
  const attrs = new Map();
  const classes = new Set(initialClasses);
  const el = {
    id,
    hidden: false,
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentElement: null,
    classList: {
      add(...names) {
        names.forEach((n) => classes.add(n));
      },
      remove(...names) {
        names.forEach((n) => classes.delete(n));
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    appendChild(child) {
      this.children.push(child);
      if (child) child.parentElement = this;
      return child;
    },
    addEventListener() {},
  };
  return el;
}

function createDiagnosticsContext(options = {}) {
  const perfSource = read('public/js/modules/07-fx/05-fx-panel-performance.js');
  const elements = new Map();
  const registerEl = (id, initialClasses = [], initialHidden = false) => {
    const el = createMockElement(id, initialClasses);
    el.hidden = initialHidden;
    elements.set(id, el);
    return el;
  };

  const fxPanel = registerEl('fx-panel', options.panelClasses || ['show']);
  const card = registerEl('perf-diagnostics-card');
  card.setAttribute('data-open', 'false');
  const toggleBtn = registerEl('perf-diagnostics-toggle');
  toggleBtn.setAttribute('aria-expanded', 'false');
  const body = registerEl('perf-diagnostics-body', [], true);
  const summaryHintEl = registerEl('perf-diag-summary-hint');
  const fpsEl = registerEl('perf-diag-fps');
  const dprGuardEl = registerEl('perf-diag-dpr-guard');
  const frameTotalEl = registerEl('perf-diag-frame-total');
  const stagesEl = registerEl('perf-diag-stages');
  const heapPowerEl = registerEl('perf-diag-heap-power');
  const cacheHwEl = registerEl('perf-diag-cache-hw');

  registerEl('t-adaptiveQualityGuard', ['fx-toggle', 'on']);
  registerEl('t-idlePowerSave', ['fx-toggle', 'on']);
  registerEl('t-liveBackgroundKeep', ['fx-toggle']);

  let nextIntervalId = 1;
  const activeIntervals = new Map();
  const clearedIntervals = [];
  const observerRecords = [];
  const savedLayouts = [];
  const toasts = [];
  let rendererPowerCalls = 0;
  let summaryCalls = 0;
  let snapshotCalls = 0;

  let currentPerfSummary = options.perfSummary || {
    metrics: {
      'frame.total': { avgMs: 6.4, maxMs: 11.2, lastMs: 6.1, count: 120 },
      'renderer.render': { avgMs: 3.1, maxMs: 5.8, lastMs: 3.0, count: 120 },
      'audio.analysis': { avgMs: 0.7, maxMs: 1.4, lastMs: 0.6, count: 120 },
      'visual.stage-lyrics': { avgMs: 1.1, maxMs: 2.3, lastMs: 1.0, count: 120 },
    },
  };

  let currentSnapshot = options.runtimeSnapshot || {
    render: {
      fps: 60,
      displayHz: 60,
      targetFps: 60,
      adaptivePressure: 0,
      guardLevel: 0,
    },
    qualityGuard: { level: 0, dprScale: 1, bloomScale: 1, cssBlurLevel: 0 },
    viewport: { devicePixelRatio: 2, renderPixelRatio: 1.25 },
    runtime: {
      heapMB: 142,
      cacheCounts: {
        playlistCovers: 12,
        coverDepth: 4,
        beatMaps: 3,
        djBeatMaps: 1,
        stageLyricTrack: 8,
      },
    },
    power: { onBattery: false },
    hardware: options.hardwareProfile || {
      cores: 8,
      deviceMemoryGB: 8,
      devicePixelRatio: 2,
      lowCore: false,
      lowMemory: false,
      lowSpec: false,
      balancedSpec: true,
    },
  };

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      observerRecords.push(this);
    }
    observe(target, config) {
      this.target = target;
      this.config = config;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      this.cb([], this);
    }
  }

  const fxState = Object.assign(
    {
      performanceBackground: 'auto',
      liveBackgroundKeep: false,
      performanceQuality: 'ultra',
      foregroundFpsMode: 'vsync',
      adaptiveQualityGuard: true,
      idlePowerSave: true,
      lyricTextureClarity: 2,
      preset: 0,
    },
    options.fx || {}
  );

  const windowObj = {
    devicePixelRatio: 2,
    __mineradioPerf: options.omitProbe
      ? null
      : {
          summary() {
            summaryCalls += 1;
            return currentPerfSummary;
          },
        },
  };

  const context = vm.createContext({
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Promise,
    isFinite,
    performance: { now: () => 5000 },
    window: windowObj,
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(tag),
    },
    MutationObserver: MockMutationObserver,
    setInterval: (fn, delay) => {
      const id = nextIntervalId++;
      activeIntervals.set(id, { fn, delay });
      return id;
    },
    clearInterval: (id) => {
      clearedIntervals.push(id);
      activeIntervals.delete(id);
    },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => {
      if (typeof fn === 'function') fn();
      return 1;
    },
    fx: fxState,
    runtimeHardwareProfile: options.omitHardwareProfile
      ? undefined
      : (options.hardwareProfile || {
          cores: 8,
          deviceMemoryGB: 8,
          devicePixelRatio: 2,
          lowCore: false,
          lowMemory: false,
          lowSpec: false,
          balancedSpec: true,
        }),
    collectRuntimePerfSnapshot: options.omitSnapshot
      ? undefined
      : () => {
          snapshotCalls += 1;
          return currentSnapshot;
        },
    normalizePerformanceBackgroundMode: (v, keep) => (keep ? 'keep' : v || 'auto'),
    normalizePerformanceQuality: (v) => (['eco', 'balanced', 'high', 'ultra'].includes(v) ? v : 'balanced'),
    normalizeForegroundFpsMode: (v) => String(v || 'vsync'),
    normalizeLyricTextureClarity: (v) => Number(v) || 1,
    normalizeDesktopLyricsFps: (v) => Number(v) || 0,
    normalizeWallpaperFps: (v) => Number(v) || 60,
    applyRendererPowerMode: () => {
      rendererPowerCalls += 1;
    },
    updateRenderPowerClasses: () => {},
    saveLyricLayout: (payload) => {
      savedLayouts.push(payload);
    },
    showToast: (msg) => {
      toasts.push(msg);
    },
  });

  vm.runInContext(perfSource, context, { filename: '05-fx-panel-performance.js' });

  return {
    context,
    elements: {
      fxPanel,
      card,
      toggleBtn,
      body,
      summaryHintEl,
      fpsEl,
      dprGuardEl,
      frameTotalEl,
      stagesEl,
      heapPowerEl,
      cacheHwEl,
      adaptiveToggle: elements.get('t-adaptiveQualityGuard'),
      idleToggle: elements.get('t-idlePowerSave'),
    },
    getActiveIntervals: () => Array.from(activeIntervals.entries()).map(([id, info]) => ({ id, ...info })),
    getClearedIntervals: () => clearedIntervals.slice(),
    getObserverRecords: () => observerRecords.slice(),
    getSummaryCalls: () => summaryCalls,
    getSnapshotCalls: () => snapshotCalls,
    getSavedLayouts: () => savedLayouts.slice(),
    getToasts: () => toasts.slice(),
    getRendererPowerCalls: () => rendererPowerCalls,
    setPerfSummary(next) {
      currentPerfSummary = next;
    },
    setRuntimeSnapshot(next) {
      currentSnapshot = next;
    },
  };
}

test('performance diagnostics card markup and console workspace registration exist and default collapsed', () => {
  const html = read('public/index.html');
  const workspace = read('public/js/modules/07-fx/09-console-workspace.js');

  assert.match(html, /id="perf-diagnostics-card"[^>]*data-open="false"/);
  assert.match(html, /id="perf-diagnostics-toggle"[^>]*aria-expanded="false"[^>]*onclick="togglePerfDiagnosticsCard\(\)"/);
  assert.match(html, /id="perf-diagnostics-body"[^>]*hidden/);
  assert.match(html, /实时性能体检/);
  assert.match(html, /onclick="applyRecommendedPerformanceProfile\(\)"/);

  const perfSectionStart = workspace.indexOf("key: 'performance'");
  const memorySectionStart = workspace.indexOf("key: 'memory'");
  assert.ok(perfSectionStart >= 0 && memorySectionStart > perfSectionStart);
  const perfSection = workspace.slice(perfSectionStart, memorySectionStart);
  assert.match(perfSection, /fxConsoleItem\(\s*'perf-diagnostics-card'\s*,\s*'实时性能体检'/);
});

test('collapsed diagnostics card creates zero timers and performs zero DOM/perf sampling', () => {
  const env = createDiagnosticsContext();

  assert.equal(typeof env.context.togglePerfDiagnosticsCard, 'function');
  assert.equal(typeof env.context.refreshPerfDiagnosticsCard, 'function');
  assert.equal(typeof env.context.applyRecommendedPerformanceProfile, 'function');

  assert.equal(env.getActiveIntervals().length, 0);
  assert.equal(env.getSummaryCalls(), 0);
  assert.equal(env.getSnapshotCalls(), 0);
  assert.equal(env.elements.fpsEl.textContent, '');
  assert.equal(env.elements.body.hidden, true);
  assert.equal(env.elements.card.getAttribute('data-open'), 'false');

  env.context.togglePerfDiagnosticsCard(false);
  assert.equal(env.getActiveIntervals().length, 0);
  assert.equal(env.getSummaryCalls(), 0);
  assert.equal(env.getSnapshotCalls(), 0);
  assert.equal(env.elements.fpsEl.textContent, '');
});

test('expanding diagnostics card samples immediately, starts 1000ms interval, and cleans up on collapse or panel close', () => {
  const env = createDiagnosticsContext();

  env.context.togglePerfDiagnosticsCard(true);
  assert.equal(env.elements.card.getAttribute('data-open'), 'true');
  assert.equal(env.elements.toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(env.elements.body.hidden, false);

  assert.equal(env.getSummaryCalls(), 1);
  assert.equal(env.getSnapshotCalls(), 1);
  assert.match(env.elements.fpsEl.textContent, /60/);
  assert.match(env.elements.dprGuardEl.textContent, /1\.25/);
  assert.match(env.elements.dprGuardEl.textContent, /0/);
  assert.match(env.elements.frameTotalEl.textContent, /6\.4/);
  assert.match(env.elements.stagesEl.textContent, /3\.1/);
  assert.match(env.elements.stagesEl.textContent, /0\.7/);
  assert.match(env.elements.stagesEl.textContent, /1\.1/);
  assert.match(env.elements.heapPowerEl.textContent, /142/);
  assert.match(env.elements.cacheHwEl.textContent, /28/);

  const intervals = env.getActiveIntervals();
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].delay, 1000);

  env.setRuntimeSnapshot({
    render: { fps: 58, displayHz: 144, guardLevel: 1 },
    qualityGuard: { level: 1, dprScale: 0.85 },
    viewport: { devicePixelRatio: 2, renderPixelRatio: 1.05 },
    runtime: { heapMB: 160, cacheCounts: { playlistCovers: 10 } },
    power: { onBattery: true },
    hardware: { cores: 8, deviceMemoryGB: 8, lowSpec: false, balancedSpec: true },
  });
  intervals[0].fn();
  assert.equal(env.getSummaryCalls(), 2);
  assert.equal(env.getSnapshotCalls(), 2);
  assert.match(env.elements.fpsEl.textContent, /58/);
  assert.match(env.elements.fpsEl.textContent, /144/);
  assert.match(env.elements.heapPowerEl.textContent, /160/);
  assert.match(env.elements.heapPowerEl.textContent, /电池/);

  // Collapse immediately clears interval
  env.context.togglePerfDiagnosticsCard(false);
  assert.equal(env.elements.card.getAttribute('data-open'), 'false');
  assert.equal(env.elements.toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(env.elements.body.hidden, true);
  assert.equal(env.getActiveIntervals().length, 0);
  assert.equal(env.getClearedIntervals().length, 1);

  // Re-expand then close #fx-panel -> observer cleans up timer
  env.context.togglePerfDiagnosticsCard(true);
  assert.equal(env.getActiveIntervals().length, 1);
  env.elements.fxPanel.classList.remove('show', 'peek');
  const observers = env.getObserverRecords();
  assert.ok(observers.length >= 1);
  observers.forEach((obs) => obs.trigger());
  assert.equal(env.getActiveIntervals().length, 0);
  assert.equal(env.elements.card.getAttribute('data-open'), 'false');
  assert.equal(env.elements.body.hidden, true);
});

test('refreshPerfDiagnosticsCard safely handles missing probe, snapshot, or hardware profile fields', () => {
  const env = createDiagnosticsContext({
    omitProbe: true,
    omitSnapshot: true,
    omitHardwareProfile: true,
  });

  assert.doesNotThrow(() => env.context.refreshPerfDiagnosticsCard());
  assert.match(env.elements.fpsEl.textContent, /—/);
  assert.match(env.elements.frameTotalEl.textContent, /—/);
  assert.match(env.elements.heapPowerEl.textContent, /—/);

  // Explicit null/empty metrics and empty power object must render '—' instead of 0 / 交流电源
  const emptyMetricsEnv = createDiagnosticsContext({
    perfSummary: {
      metrics: {
        'frame.total': { avgMs: null, maxMs: '' },
        'renderer.render': { avgMs: '' },
      },
      render: { fps: null, displayHz: null, guardLevel: null },
    },
    runtimeSnapshot: {
      render: { fps: null, displayHz: '', guardLevel: null },
      viewport: {},
      qualityGuard: { level: null },
      runtime: { heapMB: null, cacheCounts: {} },
      power: {},
    },
  });
  emptyMetricsEnv.context.refreshPerfDiagnosticsCard();
  assert.equal(emptyMetricsEnv.elements.fpsEl.textContent, '— / —');
  assert.equal(emptyMetricsEnv.elements.frameTotalEl.textContent, '—');
  assert.equal(emptyMetricsEnv.elements.stagesEl.textContent, '— / — / —');
  assert.equal(emptyMetricsEnv.elements.heapPowerEl.textContent, '— / —');
  assert.match(emptyMetricsEnv.elements.dprGuardEl.textContent, /\/ L0$/);
});

test('applyRecommendedPerformanceProfile recommends balanced + guard + idlePowerSave on lowSpec or high pressure, and high on strong hardware', () => {
  // 1. Low core / low memory hardware
  const lowEnv = createDiagnosticsContext({
    hardwareProfile: {
      cores: 4,
      deviceMemoryGB: 4,
      lowCore: true,
      lowMemory: true,
      lowSpec: true,
      balancedSpec: true,
    },
    fx: {
      performanceQuality: 'ultra',
      adaptiveQualityGuard: false,
      idlePowerSave: false,
    },
  });

  lowEnv.context.applyRecommendedPerformanceProfile();
  assert.equal(lowEnv.context.fx.performanceQuality, 'balanced');
  assert.equal(lowEnv.context.fx.adaptiveQualityGuard, true);
  assert.equal(lowEnv.context.fx.idlePowerSave, true);
  assert.equal(lowEnv.elements.adaptiveToggle.classList.contains('on'), true);
  assert.equal(lowEnv.elements.idleToggle.classList.contains('on'), true);
  assert.equal(
    lowEnv.getSavedLayouts().length,
    1,
    'applyRecommendedPerformanceProfile must persist layout exactly once via setPerformanceQualityMode'
  );
  assert.equal(lowEnv.getSavedLayouts()[0].user, true);
  assert.ok(lowEnv.getToasts().length >= 1);
  assert.ok(lowEnv.getRendererPowerCalls() >= 1);

  // 2. Strong hardware with high runtime pressure -> still recommends balanced
  const pressureEnv = createDiagnosticsContext({
    hardwareProfile: {
      cores: 12,
      deviceMemoryGB: 16,
      lowCore: false,
      lowMemory: false,
      lowSpec: false,
      balancedSpec: false,
    },
    runtimeSnapshot: {
      render: { fps: 38, displayHz: 60, adaptivePressure: 3, guardLevel: 1 },
      qualityGuard: { level: 1 },
      runtime: { heapMB: 210, cacheCounts: {} },
      power: { onBattery: false },
    },
    fx: {
      performanceQuality: 'ultra',
      adaptiveQualityGuard: false,
      idlePowerSave: false,
    },
  });

  pressureEnv.context.applyRecommendedPerformanceProfile();
  assert.equal(pressureEnv.context.fx.performanceQuality, 'balanced');
  assert.equal(pressureEnv.context.fx.adaptiveQualityGuard, true);
  assert.equal(pressureEnv.context.fx.idlePowerSave, true);

  // 3. Strong hardware with low pressure -> recommends high
  const strongEnv = createDiagnosticsContext({
    hardwareProfile: {
      cores: 12,
      deviceMemoryGB: 16,
      lowCore: false,
      lowMemory: false,
      lowSpec: false,
      balancedSpec: false,
    },
    runtimeSnapshot: {
      render: { fps: 120, displayHz: 120, adaptivePressure: 0, guardLevel: 0 },
      qualityGuard: { level: 0 },
      runtime: { heapMB: 120, cacheCounts: {} },
      power: { onBattery: false },
    },
    fx: {
      performanceQuality: 'eco',
      adaptiveQualityGuard: false,
      idlePowerSave: false,
    },
  });

  strongEnv.context.applyRecommendedPerformanceProfile();
  assert.equal(strongEnv.context.fx.performanceQuality, 'high');
  assert.equal(strongEnv.context.fx.adaptiveQualityGuard, true);
  assert.equal(strongEnv.context.fx.idlePowerSave, true);
});
