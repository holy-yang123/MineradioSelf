'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('setFocusZone("queue") does not zoom or shift the 3D camera toward lyrics', () => {
  const source = read('public/js/modules/01-scene/03-focus-cinema-camera.js');
  const lookAt = {
    x: 0,
    y: 0,
    z: 0,
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
    },
  };
  const orbit = {
    theta: 0,
    phi: 0.18,
    radius: 8.4,
    minPhi: -1.4,
    maxPhi: 1.4,
    minRadius: 2.4,
    maxRadius: 14.0,
    baselineTheta: 0,
    baselinePhi: 0.18,
    baselineRadius: 8.4,
    userTheta: 0,
    userPhi: 0.18,
    userRadius: 8.4,
    cineTheta: 0,
    cinePhi: 0,
    cineRadius: 0,
    centerLocked: true,
    recentering: false,
    lookAt: { x: 0, y: 0, z: 0 },
    focus: { active: false, type: null, theta: 0, phi: 0.18, radius: 8.4, lookAt },
  };
  const ctx = vm.createContext({
    Math,
    Number,
    String,
    Object,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
    BASE_FOV: 45,
    ZERO_VEC: { x: 0, y: 0, z: 0 },
    SKULL_PRESET_INDEX: 8,
    PEEK_HIDE_DELAY: 72,
    camPunch: 0,
    djMode: { active: false },
    beatCam: { punch: 0, radiusKick: 0, rollKick: 0 },
    fx: { preset: 7, cinemaShake: 0.5 },
    orbit,
    camera: {
      fov: 45,
      position: { set() {} },
      rotation: { z: 0 },
      lookAt() {},
      updateProjectionMatrix() {},
    },
    pointerTarget: { x: 0, y: 0 },
    pointerParallax: { x: 0, y: 0 },
    mouseWorld: { set() {} },
    mouseActive: false,
    headParallax: { x: 0, y: 0, active: false },
    headNeutral: null,
    shelfManager: null,
    clampRange: (v, min, max) => Math.max(min, Math.min(max, v)),
    shortestAngleDelta: (a, b) => b - a,
    applyFreeCameraToCamera: () => false,
    shouldUseShelfDynamicCamera: () => true,
    shelfLayoutProfile: () => ({ portrait: false }),
    shelfSummonSettings: () => ({ cameraEnterSpeed: 1, cameraExitSpeed: 1 }),
  });

  vm.runInContext(source, ctx);
  ctx.setFocusZone('queue', true);
  assert.equal(orbit.focus.active, false);
  assert.equal(orbit.focus.radius, 8.4);
  assert.equal(orbit.centerLocked, true);
});

test('renderQueuePanel skips redundant innerHTML rebuilds when visible queue signature is unchanged', () => {
  const source = read('public/js/modules/06-lyrics/01-playlist-panel-shell.js');
  let innerHtmlWrites = 0;
  let listHtml = '';
  const queueListEl = {
    children: [],
    get innerHTML() {
      return listHtml;
    },
    set innerHTML(val) {
      innerHtmlWrites += 1;
      listHtml = String(val || '');
      this.children = listHtml ? [{ className: 'queue-item' }] : [];
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const panelEl = {
    classList: { contains: () => false },
    clientHeight: 600,
    addEventListener() {},
  };
  const miniListEl = { innerHTML: '', querySelectorAll: () => [], addEventListener() {} };
  const miniCountEl = { textContent: '' };
  const elements = {
    'queue-list': queueListEl,
    'playlist-panel': panelEl,
    'mini-queue-list': miniListEl,
    'mini-queue-count': miniCountEl,
  };
  let likedId = false;
  const ctx = vm.createContext({
    Math,
    Number,
    String,
    Array,
    Object,
    isFinite,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => 0,
    document: {
      getElementById: (id) => elements[id] || null,
      addEventListener() {},
      querySelectorAll: () => [],
    },
    window: {},
    playQueue: [
      { id: '1', name: 'Song A', artist: 'Artist A', cover: 'a.jpg' },
      { id: '2', name: 'Song B', artist: 'Artist B', cover: 'b.jpg' },
    ],
    currentIdx: 0,
    queueRenderSeq: 0,
    miniQueueRenderSeq: 0,
    miniQueueOpen: false,
    queueViewTab: 'queue',
    queueHydrationState: null,
    smoothWheelScrollBound: false,
    playlistPanelPinned: false,
    bindPlaylistPanelLazyRender() {},
    bindModalBackdropClose() {},
    queuePanelVirtualWindow: () => ({ start: 0, end: 2, top: 0, bottom: 0 }),
    queueVirtualSpacerHtml: () => '',
    queuePanelItemKey: (s) => s.id,
    songCoverSrc: (s) => s.cover,
    escHtml: (s) => String(s || ''),
    isSongLiked: (s) => (s.id === '1' ? likedId : false),
    heartIconSvg: () => '<svg></svg>',
    playlistPlusIconSvg: () => '<svg></svg>',
  });
  ctx.window = ctx;

  vm.runInContext(source, ctx);

  ctx.renderQueuePanel({ animate: false, scrollCurrent: false });
  assert.equal(innerHtmlWrites, 1);

  // Repeating render with identical visible window and state must skip DOM rebuild.
  ctx.renderQueuePanel({ animate: false, scrollCurrent: false });
  assert.equal(innerHtmlWrites, 1);

  // Changing like state must invalidate signature and re-render.
  likedId = true;
  ctx.renderQueuePanel({ animate: false, scrollCurrent: false });
  assert.equal(innerHtmlWrites, 2);
});

test('playlist panel CSS caps outer blur and disables nested blur during slide motion', () => {
  const css = read('public/css/index.css');
  assert.doesNotMatch(css, /#playlist-panel\s*\{[^}]*blur\(min\(40px/);
  assert.match(css, /#playlist-panel\s*\{[^}]*blur\(min\(14px,\s*var\(--mr-glass-blur-cap,\s*14px\)\)\)/);
  assert.match(css, /html\.control-glass-svg-ok #playlist-panel\s*\{[^}]*blur\(min\(14px,\s*var\(--mr-glass-blur-cap,\s*14px\)\)\)/);
  assert.match(
    css,
    /#playlist-panel\.playlist-panel-opening \.playlist-panel-sticky[\s\S]*?#playlist-panel\.playlist-panel-closing \.pl-detail-sticky\s*\{[^}]*backdrop-filter:\s*none\s*!important/,
  );
});
