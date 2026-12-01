'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function createMainLoopContext(options = {}) {
  let now = options.startNow ?? 1000;
  let getElementCalls = 0;
  let thumbEl = options.thumbEl ?? createMockElement();

  function createMockElement() {
    let transformWrites = 0;
    let transformVal = '';
    return {
      isConnected: true,
      style: {
        get transform() {
          return transformVal;
        },
        set transform(val) {
          transformWrites++;
          transformVal = String(val);
        }
      },
      get transformWrites() {
        return transformWrites;
      }
    };
  }

  const windowObj = {
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener: () => {},
    MineradioSonicTopography: options.sonicTopography ?? null,
    MineradioSonicWorkshop: options.sonicWorkshop ?? null
  };

  const ctx = vm.createContext({
    window: windowObj,
    performance: {
      now: () => now
    },
    document: {
      addEventListener: () => {},
      body: {
        classList: {
          contains: (cls) => Boolean(options.splashActive && cls === 'splash-active')
        }
      },
      getElementById: (id) => {
        if (id === 'thumb-cover') {
          getElementCalls++;
          return thumbEl;
        }
        return null;
      }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Math,
    Number,
    isFinite,
    String,
    Array,
    Object,
    fx: options.fx || { preset: 0, intensity: 1, speed: 1, bloom: false, bloomStrength: 0 },
    SKULL_PRESET_INDEX: 6,
    SONIC_PRESET_INDEX: 7,
    SONIC_WORKSHOP_PRESET_INDEX: 8,
    MineradioSonicTopography: options.sonicTopography ?? null,
    MineradioSonicWorkshop: options.sonicWorkshop ?? null,
    shelfPinnedOpen: false,
    emptyHomeActive: false,
    RENDER_VISIBLE_VSYNC: true,
    RENDER_IDLE_FPS: 60,
    RENDER_ACTIVE_FPS: 60,
    currentIdx: options.currentIdx ?? 0,
    bass: options.bass ?? 0.5,
    mid: 0.2,
    treble: 0.1,
    smoothBass: options.smoothBass ?? options.bass ?? 0.5,
    smoothMid: 0.2,
    smoothTreb: 0.1,
    smoothEnergy: 0.3,
    audioEnergy: 0.3,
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
    uniforms: {
      uTime: { value: 0 },
      uVinylSpin: { value: 0 },
      uBass: { value: 0 },
      uMid: { value: 0 },
      uTreble: { value: 0 },
      uBeat: { value: 0 },
      uEnergy: { value: 0 },
      uMouseXY: { value: { set: () => {} } },
      uMouseActive: { value: 0 },
      uParticleDim: { value: 1 },
      uBurstAmt: { value: 0 }
    },
    particles: { visible: true, rotation: { x: 0, y: 0, copy: () => {} } },
    bloomParticles: null,
    floatGroup: null,
    backCoverGroup: null,
    scene: {},
    camera: {},
    renderer: { render: () => {}, getPixelRatio: () => 1 },
    shelfManager: null,
    mainFrameGates: {
      audio: {},
      shelf: {},
      lyricsParticles: {},
      homeAudio: {},
      skullParticles: {},
      stageLyrics: {},
      desktopOverlay: {}
    },
    clamp01: (v) => Math.max(0, Math.min(1, v)),
    createFrameGate: (name, fps) => ({ name, fps }),
    maybeTrimRuntimeCaches: () => {},
    isDeepBackgroundMode: () => false,
    mainLoopDeepBackgroundSleeping: () => false,
    scheduleNextMainLoopFrame: () => {},
    sampleAdaptiveFrameCost: () => null,
    consumeFrameGate: () => 0,
    targetMainAudioFps: () => 60,
    targetMainShelfFps: () => 30,
    targetMainLyricsParticleFps: () => 30,
    targetMainHomeAudioFps: () => 30,
    targetMainSkullParticleFps: () => 30,
    targetMainStageLyricsFps: () => 30,
    targetMainDesktopOverlayFps: () => 30,
    shouldDimWallpaperForShelf: () => false,
    updateBackgroundStarRiverState: () => {},
    updateParticlePointerFrame: () => {},
    tickPresetTransition: () => {},
    updateRipples: () => {},
    updateFloatLayer: () => {},
    tickLyricsParticles: () => {},
    updateHomeAudioVisual: () => {},
    updateCinema: () => {},
    updateFreeCamera: () => {},
    updateCamera: () => {},
    applySkullCameraPose: () => {},
    tickGestureRotation: () => {},
    updateSkullParticleLayer: () => {},
    updateStageLyrics3D: () => {},
    syncDesktopOverlayState: () => {},
    tickPodcastDjBeatMap: () => {},
    tickBeatMap: () => {},
    liveCamAvg: 0,
    liveCamPeak: 0.28,
    liveCamLastRaw: 0,
    lyricSunTarget: 0,
    lyricSunHold: 0,
    lyricSunEnergy: 0,
    lyricSunAvg: 0,
    lyricSunPeak: 0.48
  });

  vm.runInContext(read('public/js/modules/11-main-loop.js'), ctx);

  return {
    ctx,
    windowObj,
    createMockElement,
    getThumbEl: () => thumbEl,
    setThumbEl: (nextEl) => {
      thumbEl = nextEl;
    },
    getGetElementCalls: () => getElementCalls,
    advanceTime: (ms) => {
      now += ms;
    }
  };
}

function createSonicTopographyContext() {
  const windowObj = {};
  function createMockColor() {
    return {
      r: 0,
      g: 0,
      b: 0,
      set: function () { return this; },
      copy: function () { return this; },
      lerp: function () { return this; },
      clone: function () { return createMockColor(); }
    };
  }
  const ctx = vm.createContext({
    window: windowObj,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    THREE: {
      Group: function Group() { return { visible: false, add: () => {}, rotation: { x: 0, y: 0, z: 0 }, position: { set: () => {} }, scale: { setScalar: () => {} } }; },
      PlaneGeometry: function PlaneGeometry() { return { rotateX: () => {}, dispose: () => {} }; },
      BoxGeometry: function BoxGeometry() { return { dispose: () => {} }; },
      ShaderMaterial: function ShaderMaterial(cfg) { return { uniforms: (cfg && cfg.uniforms) || {}, dispose: () => {} }; },
      MeshBasicMaterial: function MeshBasicMaterial() { return { color: createMockColor(), dispose: () => {} }; },
      Mesh: function Mesh(g, m) { return { geometry: g, material: m, position: { set: () => {} }, rotation: { set: () => {} } }; },
      InstancedMesh: function InstancedMesh(g, m) { return { geometry: g, material: m, instanceMatrix: { needsUpdate: false }, setMatrixAt: () => {}, setColorAt: () => {} }; },
      Color: createMockColor,
      Vector2: function Vector2(x, y) { return { x: x || 0, y: y || 0, set: function () { return this; } }; },
      Vector3: function Vector3(x, y, z) { return { x: x || 0, y: y || 0, z: z || 0, set: function () { return this; } }; },
      Vector4: function Vector4(x, y, z, w) { return { x: x || 0, y: y || 0, z: z || 0, w: w || 0, set: function () { return this; } }; },
      Quaternion: function Quaternion() { return { setFromEuler: function () { return this; }, identity: function () { return this; } }; },
      Euler: function Euler() { return { set: function () { return this; } }; },
      Matrix4: function Matrix4() { return { compose: function () { return this; }, makeTranslation: function () { return this; } }; },
      Object3D: function Object3D() { return { position: { set: () => {} }, rotation: { set: () => {} }, scale: { set: () => {} }, updateMatrix: () => {}, matrix: {} }; },
      AdditiveBlending: 2,
      DoubleSide: 2
    }
  });
  vm.runInContext(read('public/sonic-topography-preset.js'), ctx);
  return windowObj.MineradioSonicTopography;
}

function createSonicWorkshopContext() {
  let layerCreated = 0;
  const bodyClasses = new Set();
  const mockLayer = {
    id: '',
    style: { opacity: '' },
    setAttribute: () => {},
    querySelector: () => null,
    appendChild: () => {},
    remove: () => {}
  };
  const mockIframe = {
    src: '',
    title: '',
    style: {},
    setAttribute: () => {},
    contentWindow: { postMessage: () => {} },
    onload: null
  };
  const windowObj = {
    performance: { now: () => 1000 },
    requestAnimationFrame: () => 1,
    addEventListener: () => {},
    fx: { preset: 0 },
    document: {
      body: {
        firstChild: null,
        insertBefore: () => {},
        appendChild: () => {},
        classList: {
          toggle: (cls, force) => {
            if (force) bodyClasses.add(cls);
            else bodyClasses.delete(cls);
          }
        }
      },
      getElementById: () => null,
      createElement: (tag) => {
        if (tag === 'div') {
          layerCreated++;
          return mockLayer;
        }
        return mockIframe;
      }
    }
  };
  const ctx = vm.createContext({
    window: windowObj,
    document: windowObj.document,
    performance: windowObj.performance,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    isFinite
  });
  vm.runInContext(read('public/sonic-workshop-preset.js'), ctx);
  return {
    mod: windowObj.MineradioSonicWorkshop,
    bodyClasses,
    getLayerCreated: () => layerCreated
  };
}

function createStarRiverContext() {
  let alphaWrites = 0;
  let visibleWrites = 0;
  let alphaVal = 0;
  let visibleVal = false;
  const source = read('public/js/modules/02-visual/00-pointer-cover-particles.js');
  const start = source.indexOf('function backgroundStarRiverTargetAlpha()');
  const end = source.indexOf('console.log(', start);
  assert.ok(start >= 0 && end > start, 'Could not locate backgroundStarRiver helpers');
  const snippet = source.slice(start, end);

  const ctx = vm.createContext({
    fx: { preset: 5, backgroundStarRiver: true },
    SONIC_PRESET_INDEX: 7,
    SONIC_WORKSHOP_PRESET_INDEX: 8,
    SKULL_PRESET_INDEX: 6,
    backgroundStarRiverParticles: {
      get visible() {
        return visibleVal;
      },
      set visible(v) {
        visibleWrites++;
        visibleVal = Boolean(v);
      }
    },
    backgroundStarRiverUniforms: {
      uAlpha: {
        get value() {
          return alphaVal;
        },
        set value(v) {
          alphaWrites++;
          alphaVal = v;
        }
      }
    },
    Math,
    Number
  });

  vm.runInContext(snippet, ctx);
  return {
    ctx,
    getAlphaWrites: () => alphaWrites,
    getVisibleWrites: () => visibleWrites,
    resetWriteCounters: () => {
      alphaWrites = 0;
      visibleWrites = 0;
    },
    setAlpha: (v) => {
      alphaVal = v;
    },
    setVisible: (v) => {
      visibleVal = Boolean(v);
    }
  };
}

test('updateThumbCoverScaleCached caches #thumb-cover, skips <= 0.002 delta, and re-queries on node replacement or track reset', () => {
  const env = createMainLoopContext();
  const { ctx, createMockElement, getThumbEl, setThumbEl, getGetElementCalls } = env;

  assert.equal(typeof ctx.updateThumbCoverScaleCached, 'function');
  assert.equal(typeof ctx.resetThumbCoverScaleCache, 'function');

  // 初始写入应查询一次 DOM 并写入 transform
  ctx.updateThumbCoverScaleCached(1.02);
  assert.equal(getGetElementCalls(), 1);
  assert.equal(getThumbEl().transformWrites, 1);
  assert.equal(getThumbEl().style.transform, 'scale(1.02)');

  // 连续微小变化 <= 0.002：既不重复查 DOM，也不写 style.transform
  ctx.updateThumbCoverScaleCached(1.0215);
  ctx.updateThumbCoverScaleCached(1.0205);
  ctx.updateThumbCoverScaleCached(1.022);
  assert.equal(getGetElementCalls(), 1);
  assert.equal(getThumbEl().transformWrites, 1);

  // 变化 > 0.002：立即写入，但仍然命中缓存节点不查 DOM
  ctx.updateThumbCoverScaleCached(1.025);
  assert.equal(getGetElementCalls(), 1);
  assert.equal(getThumbEl().transformWrites, 2);
  assert.equal(getThumbEl().style.transform, 'scale(1.025)');

  // 切歌重置后，即使 scale 与上次相同也应立即更新
  ctx.resetThumbCoverScaleCache();
  ctx.updateThumbCoverScaleCached(1.025);
  assert.equal(getGetElementCalls(), 2);
  assert.equal(getThumbEl().transformWrites, 3);

  // 节点被替换/断连时自动重新查询新节点并立即写入
  const oldEl = getThumbEl();
  const newEl = createMockElement();
  oldEl.isConnected = false;
  setThumbEl(newEl);
  ctx.updateThumbCoverScaleCached(1.025);
  assert.equal(getGetElementCalls(), 3);
  assert.equal(newEl.transformWrites, 1);
  assert.equal(newEl.style.transform, 'scale(1.025)');
});

test('MineradioSonicTopography and MineradioSonicWorkshop expose isTransitionIdle without freezing fade-out transitions', () => {
  const topo = createSonicTopographyContext();
  assert.equal(typeof topo.isTransitionIdle, 'function');
  assert.equal(topo.isTransitionIdle({ preset: 0 }), true);
  assert.equal(topo.isTransitionIdle({ preset: 7 }), false);

  const mockScene = { add: () => {}, remove: () => {} };
  topo.onPresetChange(0, 7, { scene: mockScene, fx: { preset: 7 } });
  topo.update(0.2, { fx: { preset: 7 }, scene: mockScene, time: 1 });
  assert.equal(topo.isTransitionIdle({ preset: 7 }), false);
  // 切离 preset 7（未调用 clear），在过渡完成前 isTransitionIdle 必须为 false
  assert.equal(topo.isTransitionIdle({ preset: 0 }), false);
  for (let i = 0; i < 40; i++) {
    topo.update(0.2, { fx: { preset: 0 }, scene: mockScene, time: 1 + i * 0.2 });
  }
  assert.equal(topo.isTransitionIdle({ preset: 0 }), true);

  const wsEnv = createSonicWorkshopContext();
  const ws = wsEnv.mod;
  assert.equal(typeof ws.isTransitionIdle, 'function');
  assert.equal(ws.isTransitionIdle({ preset: 0 }), true);
  assert.equal(ws.isTransitionIdle({ preset: 8 }), false);

  ws.update(0.1, { fx: { preset: 8 }, audio: {} });
  assert.equal(ws.isTransitionIdle({ preset: 8 }), false);
  // 切离 preset 8，淡出期间 isTransitionIdle 为 false
  ws.onPresetChange(8, 0, {});
  assert.equal(ws.isTransitionIdle({ preset: 0 }), false);
  for (let i = 0; i < 40; i++) {
    ws.update(0.1, { fx: { preset: 0 }, audio: {} });
  }
  assert.equal(ws.isTransitionIdle({ preset: 0 }), true);
  assert.equal(wsEnv.bodyClasses.has('sonic-workshop-active'), false);
});

test('11-main-loop short-circuits inactive idle SonicTopography/SonicWorkshop across normal and splash paths while preserving transitions', () => {
  let topoUpdates = 0;
  let topoIdle = true;
  let wsUpdates = 0;
  let wsIdle = true;

  const sonicTopography = {
    isActive: (fx) => Number(fx && fx.preset) === 7,
    isTransitionIdle: (fx) => Number(fx && fx.preset) !== 7 && topoIdle,
    update: () => {
      topoUpdates++;
    }
  };
  const sonicWorkshop = {
    isActive: (fx) => Number(fx && fx.preset) === 8,
    isTransitionIdle: (fx) => Number(fx && fx.preset) !== 8 && wsIdle,
    update: () => {
      wsUpdates++;
    }
  };

  const env = createMainLoopContext({
    fx: { preset: 0, intensity: 1, speed: 1, bloom: false, bloomStrength: 0 },
    sonicTopography,
    sonicWorkshop
  });

  // 未激活且空闲：应完全跳过 update
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(topoUpdates, 0);
  assert.equal(wsUpdates, 0);

  // 过渡期间（未激活但 !isTransitionIdle）：必须继续执行 update
  topoIdle = false;
  wsIdle = false;
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(topoUpdates, 1);
  assert.equal(wsUpdates, 1);

  // 过渡结束变为空闲后：恢复跳过
  topoIdle = true;
  wsIdle = true;
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(topoUpdates, 1);
  assert.equal(wsUpdates, 1);

  // 切到目标预设时正常调用
  env.ctx.fx.preset = 7;
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(topoUpdates, 2);
  assert.equal(wsUpdates, 1);

  env.ctx.fx.preset = 8;
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(topoUpdates, 2);
  assert.equal(wsUpdates, 2);

  // Splash 遮罩下空闲预设 0 同样跳过 SonicWorkshop.update
  const splashEnv = createMainLoopContext({
    fx: { preset: 0, intensity: 1, speed: 1 },
    splashActive: true,
    sonicWorkshop
  });
  wsUpdates = 0;
  wsIdle = true;
  splashEnv.advanceTime(16);
  splashEnv.ctx.animate();
  assert.equal(wsUpdates, 0);

  wsIdle = false;
  splashEnv.advanceTime(16);
  splashEnv.ctx.animate();
  assert.equal(wsUpdates, 1);
});

test('11-main-loop animate updates #thumb-cover via cache and refreshes immediately on track switch', () => {
  const env = createMainLoopContext({ currentIdx: 0, bass: 0.4 });
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(env.getGetElementCalls(), 1);
  assert.equal(env.getThumbEl().transformWrites, 1);

  // 相同 idx 和相同 bass（delta = 0 <= 0.002），不查 DOM 且不重写 transform
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(env.getGetElementCalls(), 1);
  assert.equal(env.getThumbEl().transformWrites, 1);

  // 切歌（currentIdx 变化），即使 bass 相同也立即更新
  env.ctx.currentIdx = 1;
  env.advanceTime(16);
  env.ctx.animate();
  assert.equal(env.getThumbEl().transformWrites, 2);
});

test('updateBackgroundStarRiverState returns early when target is 0 and particles are already hidden unless immediate', () => {
  const env = createStarRiverContext();
  env.setAlpha(0);
  env.setVisible(false);
  env.resetWriteCounters();

  // preset 5 -> target === 0 且 !visible 且 !immediate：立即返回不写任何属性
  env.ctx.updateBackgroundStarRiverState(0.016, false);
  assert.equal(env.getAlphaWrites(), 0);
  assert.equal(env.getVisibleWrites(), 0);

  // immediate === true 时允许同步写入
  env.ctx.updateBackgroundStarRiverState(0.016, true);
  assert.equal(env.getAlphaWrites(), 1);
  assert.equal(env.getVisibleWrites(), 1);

  // 当仍然 visible === true 时，即使 target === 0 也要继续淡出直到不可见
  env.setAlpha(0.2);
  env.setVisible(true);
  env.resetWriteCounters();
  env.ctx.updateBackgroundStarRiverState(0.016, false);
  assert.equal(env.getAlphaWrites(), 1);
  assert.equal(env.getVisibleWrites(), 1);
});
