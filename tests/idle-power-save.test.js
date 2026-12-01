'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function createMainLoopIdleContext(options = {}) {
  let now = options.startNow ?? 1000;
  let rafCount = 0;
  let nextTimerId = 1;
  const activeTimers = new Map();
  const clearedTimers = [];
  const windowListeners = new Map();
  const documentListeners = new Map();

  const audioObj = options.audio === undefined ? null : options.audio;

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    MineradioSonicTopography: options.sonicTopography ?? null,
    MineradioSonicWorkshop: options.sonicWorkshop ?? null
  };

  const ctx = vm.createContext({
    window: windowObj,
    performance: { now: () => now },
    document: {
      addEventListener: (type, fn) => {
        if (!documentListeners.has(type)) documentListeners.set(type, []);
        documentListeners.get(type).push(fn);
      },
      body: {
        classList: {
          contains: (cls) => Boolean(ctx.__splashActive && cls === 'splash-active')
        }
      },
      getElementById: () => null
    },
    requestAnimationFrame: () => {
      rafCount += 1;
      return rafCount;
    },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      activeTimers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => {
      clearedTimers.push(id);
      activeTimers.delete(id);
    },
    Math,
    Number,
    Boolean,
    isFinite,
    String,
    Array,
    Object,
    fx: options.fx || {
      preset: 0,
      intensity: 1,
      speed: 1,
      bloom: false,
      bloomStrength: 0,
      idlePowerSave: true,
      foregroundFpsMode: 'vsync'
    },
    SKULL_PRESET_INDEX: 6,
    SONIC_PRESET_INDEX: 7,
    SONIC_WORKSHOP_PRESET_INDEX: 8,
    MineradioSonicTopography: options.sonicTopography ?? null,
    MineradioSonicWorkshop: options.sonicWorkshop ?? null,
    shelfPinnedOpen: false,
    emptyHomeActive: false,
    currentIdx: 0,
    playing: Boolean(options.playing),
    audio: audioObj,
    orbit: options.orbit || { centerLocked: false, rotating: false, recentering: false, focus: { active: false } },
    freeCamera: options.freeCamera || { active: false, resetTween: null },
    presetTransition: options.presetTransition || { active: false },
    runtimePowerState: options.runtimePowerState || { onBattery: false },
    renderPerfState: {
      mode: '',
      fps: 60,
      frames: 0,
      longFrames: 0,
      lastSampleAt: 0,
      lastRenderAt: 0,
      skipped: 0
    },
    createFrameGate: (name, targetFps) => ({
      name,
      targetFps,
      shouldRun: () => false
    }),
    isDeepBackgroundMode: () => Boolean(ctx.__deepBackground),
    isLiveBackgroundKeepMode: () => false,
    isBackgroundReleaseMode: () => false,
    isRenderInteractionActive: (t) => Boolean(ctx.__interactionActive && (t || now) >= 0),
    isProgressDragPreviewActive: () => Boolean(ctx.__progressDragActive),
    isMainSceneCoveredBySplash: () => Boolean(ctx.__splashActive),
    sampleRenderPerf: () => {},
    maybeTrimRuntimeCaches: () => {},
    normalizeForegroundFpsMode: (v) => v || 'vsync',
    estimatedDisplayRefreshHz: () => 60,
    runtimePerfScale: () => 1,
    runtimeAudioAnalysisScale: () => 1,
    syncDesktopOverlayState: () => {},
    animate: () => {},
    __deepBackground: Boolean(options.deepBackground),
    __interactionActive: Boolean(options.interactionActive),
    __progressDragActive: Boolean(options.progressDragActive),
    __splashActive: Boolean(options.splashActive)
  });

  // Load only the main loop scheduling/idle helper section up to shouldUpdateVisualPresetModule
  // plus run top-level initialization safely by stubbing animate before eval.
  const mainLoopSource = read('public/js/modules/11-main-loop.js');
  // Avoid running the final top-level requestMainLoopAnimationFrame() before test inspects initial state,
  // or reset rafCount right after script load.
  vm.runInContext(mainLoopSource, ctx, { filename: '11-main-loop.js' });
  // Simulate initial animation frame having run so mainLoopAnimationRequested is false
  vm.runInContext('mainLoopAnimationRequested = false;', ctx);
  rafCount = 0;

  return {
    ctx,
    setNow: (value) => { now = value; },
    advance: (ms) => { now += ms; },
    getRafCount: () => rafCount,
    resetRafCount: () => { rafCount = 0; },
    getActiveTimers: () => Array.from(activeTimers.entries()).map(([id, info]) => ({ id, ...info })),
    getClearedTimers: () => clearedTimers.slice(),
    emitWindow: (type, event = {}) => {
      for (const fn of (windowListeners.get(type) || [])) fn(event);
    }
  };
}

test('desktop main and preload expose power state IPC and battery listeners', () => {
  const preloadSrc = read('desktop/preload.js');
  const mainSrc = read('desktop/main.js');

  assert.match(preloadSrc, /getPowerState\s*:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(\s*['"]mineradio-get-power-state['"]\s*\)/);
  assert.match(preloadSrc, /onPowerStateChange\s*:/);
  assert.match(preloadSrc, /mineradio-power-state/);

  assert.match(mainSrc, /ipcMain\.handle\(\s*['"]mineradio-get-power-state['"]/);
  assert.match(mainSrc, /powerMonitor\.isOnBatteryPower/);
  assert.match(mainSrc, /powerMonitor\.on\(\s*['"]on-battery['"]/);
  assert.match(mainSrc, /powerMonitor\.on\(\s*['"]on-ac['"]/);
  assert.match(mainSrc, /mineradio-power-state/);
});

test('08-desktop-render-power syncs runtimePowerState and exposes it in perf snapshot', async () => {
  let powerChangeListener = null;
  const wakeReasons = [];
  const ctx = vm.createContext({
    window: {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      navigator: { hardwareConcurrency: 8, deviceMemory: 8 },
      addEventListener: () => {},
      desktopWindow: {
        getPowerState: async () => ({ onBattery: true }),
        onPowerStateChange: (cb) => {
          powerChangeListener = cb;
          return () => {};
        },
        onStateChange: () => () => {}
      }
    },
    document: {
      documentElement: { classList: { toggle: () => {} } },
      body: { classList: { toggle: () => {} } },
      addEventListener: () => {}
    },
    navigator: { hardwareConcurrency: 8, deviceMemory: 8 },
    performance: { now: () => 1000 },
    innerWidth: 1280,
    innerHeight: 720,
    fx: {},
    wakeMainLoopFromIdle: (reason) => wakeReasons.push(reason),
    updateRenderPowerClasses: () => {},
    applyCssCompositorBudget: () => {},
    applyRendererPowerMode: () => {},
    normalizePerformanceBackgroundMode: (v) => v || 'auto',
    isDeepBackgroundMode: () => false,
    isLiveBackgroundKeepMode: () => false,
    refreshRuntimeHardwareSurfaceProfile: () => ({}),
    performanceQualityRank: () => 1,
    runtimePerfBudgetLevel: () => 'high',
    runtimePerfScale: () => 1,
    runtimeAudioAnalysisScale: () => 1,
    safeObjectKeys: (obj) => (obj ? Object.keys(obj) : []),
    playlistCoverCache: {},
    coverDepthCacheKeys: [],
    beatMapCache: {},
    djBeatMapCache: {},
    Math,
    Number,
    Boolean,
    String,
    Object,
    Array,
    setTimeout,
    clearTimeout
  });

  vm.runInContext(read('public/js/modules/00-state/08-desktop-render-power.js'), ctx, {
    filename: '08-desktop-render-power.js'
  });

  assert.equal(ctx.runtimePowerState.onBattery, false);
  ctx.installRenderPowerHooks();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ctx.runtimePowerState.onBattery, true);
  assert.equal(ctx.collectRuntimePerfSnapshot(1000).power.onBattery, true);

  assert.equal(typeof powerChangeListener, 'function');
  powerChangeListener({ onBattery: false });
  assert.equal(ctx.runtimePowerState.onBattery, false);
  assert.equal(ctx.collectRuntimePerfSnapshot(1000).power.onBattery, false);
  assert.ok(wakeReasons.includes('power-state'));
});

test('battery threshold is 6000ms and AC threshold is 12000ms', () => {
  const batteryEnv = createMainLoopIdleContext({
    startNow: 1000,
    runtimePowerState: { onBattery: true }
  });
  assert.equal(batteryEnv.ctx.isIdleStaticPowerSaveActive(6999), false);
  assert.equal(batteryEnv.ctx.isIdleStaticPowerSaveActive(7000), true);

  const acEnv = createMainLoopIdleContext({
    startNow: 1000,
    runtimePowerState: { onBattery: false }
  });
  assert.equal(acEnv.ctx.isIdleStaticPowerSaveActive(12999), false);
  assert.equal(acEnv.ctx.isIdleStaticPowerSaveActive(13000), true);

  acEnv.ctx.fx.idlePowerSave = false;
  assert.equal(acEnv.ctx.isIdleStaticPowerSaveActive(30000), false);
});

test('never enters idle static power save while playing or during active interaction/transitions', () => {
  const playingEnv = createMainLoopIdleContext({
    startNow: 1000,
    playing: true,
    audio: { paused: false },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(playingEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const interactionEnv = createMainLoopIdleContext({
    startNow: 1000,
    interactionActive: true,
    runtimePowerState: { onBattery: true }
  });
  assert.equal(interactionEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const orbitRotatingEnv = createMainLoopIdleContext({
    startNow: 1000,
    orbit: { rotating: true, recentering: false, focus: { active: false } },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(orbitRotatingEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const orbitRecenteringEnv = createMainLoopIdleContext({
    startNow: 1000,
    orbit: { rotating: false, recentering: true, focus: { active: false } },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(orbitRecenteringEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const orbitFocusEnv = createMainLoopIdleContext({
    startNow: 1000,
    orbit: { rotating: false, recentering: false, focus: { active: true } },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(orbitFocusEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const freeCamEnv = createMainLoopIdleContext({
    startNow: 1000,
    freeCamera: { active: true, resetTween: null },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(freeCamEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const freeCamResetEnv = createMainLoopIdleContext({
    startNow: 1000,
    freeCamera: { active: false, resetTween: {} },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(freeCamResetEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const presetTransitionEnv = createMainLoopIdleContext({
    startNow: 1000,
    presetTransition: { active: true },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(presetTransitionEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const progressDragEnv = createMainLoopIdleContext({
    startNow: 1000,
    progressDragActive: true,
    runtimePowerState: { onBattery: true }
  });
  assert.equal(progressDragEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const topoEnv = createMainLoopIdleContext({
    startNow: 1000,
    sonicTopography: { isTransitionIdle: () => false },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(topoEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const workshopEnv = createMainLoopIdleContext({
    startNow: 1000,
    sonicWorkshop: { isTransitionIdle: () => false },
    runtimePowerState: { onBattery: true }
  });
  assert.equal(workshopEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const splashEnv = createMainLoopIdleContext({
    startNow: 1000,
    splashActive: true,
    runtimePowerState: { onBattery: true }
  });
  assert.equal(splashEnv.ctx.isIdleStaticPowerSaveActive(50000), false);

  const deepBgEnv = createMainLoopIdleContext({
    startNow: 1000,
    deepBackground: true,
    runtimePowerState: { onBattery: true }
  });
  assert.equal(deepBgEnv.ctx.isIdleStaticPowerSaveActive(50000), false);
});

test('enters 500ms low-frequency schedule on idle and wakes via DOM events and audio lifecycle after audio replacement', () => {
  const env = createMainLoopIdleContext({
    startNow: 1000,
    runtimePowerState: { onBattery: true }
  });
  // Startup begins with audio === null
  assert.equal(env.ctx.audio, null);

  // Load playback switch core into the same context to verify syncPlaybackStateFromAudioEvent wiring
  env.ctx.setPlayIcon = () => {};
  env.ctx.hideLoading = () => {};
  env.ctx.switchPlaybackVisualToEmily = () => {};
  env.ctx.markStageLyricsPlaybackResume = () => {};
  env.ctx.forcePlaybackControlsInteractive = () => {};
  vm.runInContext(read('public/js/modules/05-playback/12-playback-switch-core.js'), env.ctx, {
    filename: '12-playback-switch-core.js'
  });

  // Verify DOM/window wake hooks
  let timeCursor = 7500;
  for (const evtName of ['pointerdown', 'keydown', 'wheel', 'focus']) {
    env.setNow(timeCursor);
    assert.equal(env.ctx.isIdleStaticPowerSaveActive(timeCursor), true);
    env.ctx.scheduleNextMainLoopFrame();
    const timers = env.getActiveTimers();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 500);
    env.resetRafCount();

    env.emitWindow(evtName);
    assert.equal(env.getActiveTimers().length, 0, `${evtName} should clear idle timer`);
    assert.equal(env.getRafCount(), 1, `${evtName} should request VSync rAF`);
    assert.equal(env.ctx.isIdleStaticPowerSaveActive(timeCursor), false);

    vm.runInContext('mainLoopAnimationRequested = false;', env.ctx);
    timeCursor += 7000;
  }

  // Simulate creating/replacing global audio later at runtime and firing play/playing lifecycle events
  for (const reason of ['play', 'playing']) {
    env.setNow(timeCursor);
    assert.equal(env.ctx.isIdleStaticPowerSaveActive(timeCursor), true);
    env.ctx.scheduleNextMainLoopFrame();
    assert.equal(env.getActiveTimers().length, 1);
    env.resetRafCount();

    env.ctx.audio = { src: 'track.mp3', paused: false, ended: false };
    env.ctx.syncPlaybackStateFromAudioEvent(reason);

    assert.equal(env.getActiveTimers().length, 0, `audio ${reason} should clear idle timer`);
    assert.equal(env.getRafCount(), 1, `audio ${reason} should wake VSync rAF`);
    assert.equal(env.ctx.isIdleStaticPowerSaveActive(timeCursor), false);

    // Pause and advance to next idle window
    env.ctx.audio.paused = true;
    env.ctx.playing = false;
    vm.runInContext('mainLoopAnimationRequested = false;', env.ctx);
    timeCursor += 7000;
  }
});
