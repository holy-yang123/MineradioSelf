'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('splash CSS animates only GPU compositor properties and gates motion until splash-motion-ready', () => {
  const css = read('public/css/index.css');

  const keyframesBlock = (name) => {
    const match = css.match(new RegExp(`@keyframes\\s+${name}\\s*\\{[\\s\\S]*?\\n\\}`));
    assert.ok(match, `missing @keyframes ${name}`);
    return match[0];
  };

  assert.doesNotMatch(keyframesBlock('splash-mine-in'), /\bletter-spacing\b|\bclip-path\b/);
  assert.doesNotMatch(keyframesBlock('splash-radio-in'), /\bbackground-position\b|\bclip-path\b/);
  assert.doesNotMatch(keyframesBlock('splash-signal-blip'), /\bleft\s*:/);
  assert.doesNotMatch(keyframesBlock('splash-signal-line'), /\bbox-shadow\s*:/);
  assert.doesNotMatch(keyframesBlock('splash-enter-pulse'), /\btext-shadow\s*:/);

  const splashBefore = css.match(/#splash::before\s*\{[\s\S]*?\}/);
  assert.ok(splashBefore, 'missing #splash::before');
  assert.doesNotMatch(splashBefore[0], /\bfilter\s*:/, '#splash::before must not run a full-screen blur filter');

  const splashNoise = css.match(/\.splash-bg-noise\s*\{[\s\S]*?\}/);
  assert.ok(splashNoise, 'missing .splash-bg-noise');
  assert.doesNotMatch(splashNoise[0], /\bmix-blend-mode\s*:/, '.splash-bg-noise must not force full-screen blend compositing');

  assert.match(css, /body:not\(\.splash-motion-ready\)\s+#splash[\s\S]*?animation-play-state:\s*paused\s*!important/);
});

test('03-splash caps WebGL pixel budget, aligns animation start to post-init rAF, and disposes resources on dismiss', () => {
  const source = read('public/js/modules/10-shell/03-splash.js');
  const bodyClasses = new Set();
  const splashClasses = new Set();
  const docListeners = new Map();
  const winListeners = new Map();
  const removedWinListeners = [];
  const rafQueue = [];
  let now = 500;
  let glAlphaOpt = null;
  let glDrawCount = 0;
  let glContextLost = false;
  let wakeReasons = [];
  let warmCalls = 0;
  let dataFlushCalls = 0;

  const mockGl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    FLOAT: 7,
    DEPTH_TEST: 8,
    CULL_FACE: 9,
    TRIANGLES: 10,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    getAttribLocation: () => 0,
    getUniformLocation: (_p, name) => name,
    useProgram: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    disable: () => {},
    viewport: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    drawArrays: () => { glDrawCount += 1; },
    getExtension: (name) => name === 'WEBGL_lose_context'
      ? { loseContext: () => { glContextLost = true; } }
      : null,
  };

  const mockCanvas = {
    width: 0,
    height: 0,
    getContext: (type, opts) => {
      if (type === 'webgl') {
        glAlphaOpt = opts && opts.alpha;
        return mockGl;
      }
      return null;
    },
  };

  const mockSplash = {
    style: {},
    parentNode: {},
    classList: {
      add: (c) => splashClasses.add(c),
      remove: (c) => splashClasses.delete(c),
      contains: (c) => splashClasses.has(c),
    },
    setAttribute: () => {},
    addEventListener: () => {},
    querySelector: () => null,
  };

  const ctx = vm.createContext({
    Math,
    Number,
    String,
    Array,
    Object,
    Float32Array,
    Promise,
    performance: { now: () => now },
    setTimeout: (fn) => {
      ctx.__timers.push(fn);
      return ctx.__timers.length;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (fn) => {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
    window: {
      innerWidth: 2560,
      innerHeight: 1440,
      devicePixelRatio: 2,
      addEventListener: (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      removeEventListener: (type, fn) => {
        removedWinListeners.push({ type, fn });
      },
    },
    document: {
      documentElement: { classList: { contains: () => false, remove: () => {} } },
      body: {
        classList: {
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          contains: (c) => bodyClasses.has(c),
        },
      },
      getElementById: (id) => {
        if (id === 'splash-canvas') return mockCanvas;
        if (id === 'splash') return mockSplash;
        return null;
      },
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      removeEventListener: () => {},
    },
    startupFastSkipPreference: false,
    markAppPerf: () => {},
    revealIdleParticles: () => {},
    activateHomeWallpaperPreview: () => {},
    shouldUseIdleWallpaperPreview: () => false,
    updateEmptyHomeVisibility: () => true,
    shouldForceEmptyHomeAfterSplash: () => false,
    markStartupHomeReadyForAutoplay: () => {},
    maybeRunStartupVisualGuide: () => false,
    maybeRunStartupLoginGuide: () => {},
    hasAnyPlatformLogin: () => false,
    maybeShowUploadTipOnce: () => {},
    wakeMainLoopFromIdle: (reason) => wakeReasons.push(reason),
    runDeferredStartupWarmTasks: () => { warmCalls += 1; },
    flushDeferredStartupDataTasks: () => { dataFlushCalls += 1; },
    console,
    __timers: [],
  });

  vm.runInContext(source, ctx, { filename: '03-splash.js' });

  // WebGL context disables unnecessary alpha compositing and caps pixel budget below 1280x720
  assert.equal(glAlphaOpt, false);
  assert.ok(mockCanvas.width * mockCanvas.height <= 1280 * 720 + 2560, `unexpected splash pixel count: ${mockCanvas.width}x${mockCanvas.height}`);

  // Before DOMContentLoaded + aligned rAF, motion must not have started running frames
  assert.equal(bodyClasses.has('splash-active'), true);
  assert.equal(bodyClasses.has('splash-motion-ready'), false);
  assert.equal(rafQueue.length, 0);
  assert.equal(glDrawCount, 1, 'initial frame should paint once at t=0 without starting loop early');

  // Fire DOMContentLoaded, then advance two rAF frames to start aligned motion
  now = 920;
  for (const fn of (docListeners.get('DOMContentLoaded') || [])) fn();
  assert.equal(bodyClasses.has('splash-motion-ready'), false);
  assert.equal(rafQueue.length, 1);

  now = 936;
  rafQueue.shift()();
  assert.equal(bodyClasses.has('splash-motion-ready'), false);
  assert.equal(rafQueue.length, 1);

  now = 952;
  rafQueue.shift()();
  assert.equal(bodyClasses.has('splash-motion-ready'), true);
  assert.equal(ctx.splashStartedAt, 952, 'splash WebGL clock must align to motion-ready frame');
  assert.equal(glDrawCount, 2);

  // Instant dismiss releases WebGL context, removes resize listener, wakes main loop, and runs deferred tasks
  ctx.dismissSplash({ instant: true });
  assert.equal(glContextLost, true);
  assert.equal(removedWinListeners.some((entry) => entry.type === 'resize'), true);
  assert.ok(wakeReasons.includes('splash-skip'));
  assert.equal(warmCalls, 1);
  assert.equal(dataFlushCalls, 1);
});

test('11-main-loop throttles to 250ms and skips renderer.render while splash covers the main scene', () => {
  const source = read('public/js/modules/11-main-loop.js');
  let now = 1000;
  let renderCalls = 0;

  const ctx = vm.createContext({
    window: { innerHeight: 900, devicePixelRatio: 1, addEventListener: () => {} },
    performance: { now: () => now },
    document: {
      addEventListener: () => {},
      body: { classList: { contains: (cls) => cls === 'splash-active' } },
      getElementById: () => null,
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    Math,
    Number,
    Boolean,
    isFinite,
    String,
    Array,
    Object,
    fx: { preset: 0, intensity: 1, speed: 1, bloom: false, bloomStrength: 0, foregroundFpsMode: 'vsync' },
    SKULL_PRESET_INDEX: 6,
    SONIC_PRESET_INDEX: 7,
    SONIC_WORKSHOP_PRESET_INDEX: 8,
    shelfPinnedOpen: false,
    emptyHomeActive: false,
    RENDER_VISIBLE_VSYNC: true,
    RENDER_IDLE_FPS: 60,
    RENDER_ACTIVE_FPS: 60,
    currentIdx: -1,
    bass: 0,
    mid: 0,
    treble: 0,
    smoothBass: 0,
    smoothMid: 0,
    smoothTreb: 0,
    smoothEnergy: 0,
    audioEnergy: 0,
    beatPulse: 0,
    scheduledBeatFlag: false,
    scheduledBeatPulse: 0,
    beatOnsetFlag: false,
    playing: false,
    audio: null,
    analyser: null,
    audioCtx: null,
    djMode: { active: false, sectionChange: 0, sectionEnergy: 0 },
    pointerParallax: { x: 0, y: 0 },
    pointerTarget: { x: 0, y: 0 },
    mouseWorld: { x: 0, y: 0 },
    mouseActive: false,
    orbit: { centerLocked: false, rotating: false },
    headParallax: { active: false, x: 0, y: 0 },
    gestureRotation: { x: 0, y: 0 },
    uniforms: { uTime: { value: 0 }, uVinylSpin: { value: 0 } },
    particles: { visible: true, rotation: { x: 0, y: 0, copy: () => {} } },
    bloomParticles: null,
    floatGroup: null,
    backCoverGroup: null,
    scene: {},
    camera: {},
    renderer: { render: () => { renderCalls += 1; }, getPixelRatio: () => 1 },
    createFrameGate: (name, fps) => ({ name, fps }),
    maybeTrimRuntimeCaches: () => {},
    isDeepBackgroundMode: () => false,
    sampleAdaptiveFrameCost: () => null,
    normalizeForegroundFpsMode: (v) => v || 'vsync',
    estimatedDisplayRefreshHz: () => 60,
    runtimePerfScale: () => 1,
    runtimeAudioAnalysisScale: () => 1,
    syncDesktopOverlayState: () => {},
  });

  vm.runInContext(source, ctx, { filename: '11-main-loop.js' });

  assert.equal(ctx.mainLoopBackgroundDelayMs(now), 250);
  for (let i = 0; i < 6; i++) {
    now += 600;
    ctx.animate();
  }
  assert.equal(renderCalls, 0, 'main scene must not call renderer.render while covered by opaque splash');
});
