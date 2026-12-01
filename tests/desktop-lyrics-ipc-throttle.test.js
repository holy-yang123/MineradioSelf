'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const overlaySource = fs.readFileSync(
  path.join(root, 'public', 'js', 'modules', '10-shell', '04-desktop-overlay-fullscreen.js'),
  'utf8'
);
const mainSource = fs.readFileSync(
  path.join(root, 'desktop', 'main.js'),
  'utf8'
);

function createClassList() {
  const classes = new Set();
  return {
    add: (...items) => items.forEach((c) => classes.add(c)),
    remove: (...items) => items.forEach((c) => classes.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c);
        return true;
      }
      if (force) classes.add(c);
      else classes.delete(c);
      return !!force;
    },
    contains: (c) => classes.has(c)
  };
}

function createOverlayContext(options = {}) {
  let now = options.startNow ?? 1000;
  let nextTimerId = 1;
  const activeIntervals = new Map();
  const intervalCalls = [];
  const clearIntervalCalls = [];
  const updateCalls = [];
  const enabledCalls = [];
  const wallpaperCalls = [];

  const fxState = Object.assign({
    desktopLyrics: false,
    desktopLyricsSize: 1,
    desktopLyricsOpacity: 0.92,
    desktopLyricsY: 0.76,
    desktopLyricsClickThrough: true,
    desktopLyricsCinema: false,
    desktopLyricsHighlight: false,
    desktopLyricsFps: 60,
    lyricFont: 'system',
    lyricWeight: 900,
    lyricLetterSpacing: 0,
    lyricLineHeight: 1,
    lyricScale: 1,
    lyricGlow: false,
    lyricGlowBeat: false,
    lyricGlowStrength: 0.35,
    lyricGlowParticles: false,
    lyricColor: '#d6f8ff',
    visualTintColor: '#9cffdf',
    lyricHighlightColor: '#fff0b8',
    lyricGlowColor: '#9cffdf',
    wallpaperMode: false,
    wallpaperOpacity: 1,
    wallpaperFps: 60,
    preset: 0
  }, options.fx || {});

  let customFontRecord = options.customFont || null;
  const desktopWindow = {
    isDesktop: true,
    updateDesktopLyrics: (payload) => {
      updateCalls.push(JSON.parse(JSON.stringify(payload)));
      return Promise.resolve({ ok: true });
    },
    setDesktopLyricsEnabled: (enabled, payload) => {
      enabledCalls.push({ enabled, payload: JSON.parse(JSON.stringify(payload)) });
      return Promise.resolve({ ok: true });
    },
    setWallpaperMode: (enabled, payload) => {
      wallpaperCalls.push({ enabled, payload: JSON.parse(JSON.stringify(payload)) });
      return Promise.resolve({ ok: true, enabled: !!enabled });
    },
    updateWallpaperMode: () => Promise.resolve({ ok: true }),
    onStateChange: () => () => {},
    getState: () => Promise.resolve({}),
    onWallpaperModeState: () => () => {},
    getWallpaperModeStatus: () => Promise.resolve({ supported: true, enabled: false, active: false })
  };

  const windowObj = {
    innerHeight: 900,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    desktopWindow
  };

  const audioObj = options.audio || {
    currentTime: 0.2,
    duration: 180,
    playbackRate: 1,
    paused: false,
    ended: false
  };

  const lyricsLines = options.lyricsLines || [
    { t: 0, duration: 5, text: 'Line One' },
    { t: 5, duration: 5, text: 'Line Two' }
  ];

  const ctx = vm.createContext({
    window: windowObj,
    document: {
      documentElement: {
        classList: createClassList(),
        style: { setProperty: () => {} },
        requestFullscreen: () => Promise.resolve()
      },
      body: { classList: createClassList() },
      visibilityState: 'visible',
      addEventListener: () => {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => []
    },
    performance: { now: () => now },
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      const entry = { id, fn, ms };
      activeIntervals.set(id, entry);
      intervalCalls.push({ id, ms });
      return id;
    },
    clearInterval: (id) => {
      if (id) {
        clearIntervalCalls.push(id);
        activeIntervals.delete(id);
      }
    },
    setTimeout: () => nextTimerId++,
    clearTimeout: () => {},
    Promise,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    isFinite,
    console,
    fx: fxState,
    fxDefaults: {
      desktopLyricsSize: 1,
      desktopLyricsOpacity: 0.92,
      desktopLyricsY: 0.76,
      wallpaperOpacity: 1
    },
    playing: options.playing !== undefined ? options.playing : true,
    audio: audioObj,
    lyricsLines,
    playQueue: options.playQueue || [{ name: 'Test Song', artist: 'Test Artist', cover: 'cover.jpg' }],
    currentIdx: 0,
    stageLyrics: options.stageLyrics || {
      palette: {},
      highBloom: 0,
      beatGlow: 0,
      currentText: ''
    },
    djMode: { active: false },
    currentDjBeatMap: null,
    currentBeatMap: options.beatMap || null,
    lyricsHasNativeKaraoke: false,
    beatPulse: 0,
    bass: 0,
    desktopRuntimeState: {},
    clampRange: (v, min, max) => Math.max(min, Math.min(max, v)),
    normalizeHexColor: (v, fb) => v || fb,
    normalizeDesktopLyricsFps: (v) => (v == null ? 60 : Number(v)),
    normalizeWallpaperFps: (v) => (v == null ? 60 : Number(v)),
    lyricFontStackForKey: (k) => (k === 'custom-1' ? '"CustomFont", sans-serif' : 'Inter, sans-serif'),
    lyricFontWeightValue: () => fxState.lyricWeight || 900,
    lyricLineHeightFactor: () => fxState.lyricLineHeight || 1,
    customLyricFontRecordForKey: (k) => (customFontRecord && customFontRecord.id === k ? customFontRecord : null),
    packLocalBeatMap: (map) => map,
    isDevelopmentLockedFx: () => false,
    normalizeDevelopmentLockedFxState: () => {},
    updateFxInputs: () => {},
    getAdjustedLyricPlaybackTime: (t) => t,
    getLyricLineProgress: (curLine, nextLine, t) => {
      const start = curLine ? curLine.t : 0;
      const end = nextLine ? nextLine.t : start + (curLine && curLine.duration ? curLine.duration : 4.8);
      const span = Math.max(0.75, end - start);
      return Math.max(0, Math.min(1, (t - start) / span));
    },
    currentLyricFallbackText: () => '',
    songCoverSrc: (s) => (s && s.cover) || '',
    currentLyricSong: () => null,
    syncCursorAutoHideMode: () => {},
    scheduleMainRendererViewportRefresh: () => {},
    saveLyricLayout: () => {},
    showToast: () => {},
    layoutFullscreenDiyZone: () => {},
    clearPlayerControlFocusState: () => {}
  });

  vm.runInContext(overlaySource, ctx, { filename: '04-desktop-overlay-fullscreen.js' });

  return {
    ctx,
    fx: fxState,
    audio: audioObj,
    activeIntervals,
    intervalCalls,
    clearIntervalCalls,
    updateCalls,
    enabledCalls,
    wallpaperCalls,
    advanceNow: (ms) => { now += ms; },
    setNow: (ms) => { now = ms; },
    setCustomFont: (record) => { customFontRecord = record; },
    setPlaying: (val) => { ctx.playing = !!val; audioObj.paused = !val; },
    setBeatMap: (map) => { ctx.currentBeatMap = map; },
    tickActiveIntervals: () => {
      for (const entry of Array.from(activeIntervals.values())) {
        entry.fn();
      }
    }
  };
}

test('desktop overlay scheduler does not create a persistent interval when features are disabled and cleans up on disable', () => {
  const env = createOverlayContext({
    fx: { desktopLyrics: false, wallpaperMode: false }
  });

  assert.equal(typeof env.ctx.syncDesktopOverlayScheduler, 'function', 'syncDesktopOverlayScheduler must be defined');
  assert.equal(env.activeIntervals.size, 0, 'no persistent interval may be created at startup when disabled');
  assert.equal(env.intervalCalls.length, 0, 'setInterval must not be called unconditionally on module load');

  env.fx.desktopLyrics = true;
  env.ctx.applyDesktopLyricsState(true);
  assert.equal(env.activeIntervals.size, 1, 'enabling desktopLyrics must start the 320ms scheduler');

  env.ctx.syncDesktopOverlayScheduler();
  assert.equal(env.activeIntervals.size, 1, 'repeated syncDesktopOverlayScheduler calls must not duplicate intervals');

  env.fx.desktopLyrics = false;
  env.ctx.applyDesktopLyricsState(true);
  assert.equal(env.activeIntervals.size, 0, 'disabling desktopLyrics must clear the scheduler interval');
  assert.ok(env.clearIntervalCalls.length >= 1, 'clearInterval must be invoked when disabled');

  env.fx.wallpaperMode = true;
  env.ctx.syncDesktopOverlayScheduler();
  assert.equal(env.activeIntervals.size, 1, 'enabling wallpaperMode must start the scheduler');

  env.fx.wallpaperMode = false;
  env.ctx.syncDesktopOverlayScheduler();
  assert.equal(env.activeIntervals.size, 0, 'disabling wallpaperMode must clear the scheduler');
});

test('shouldPushDesktopLyricsDynamicTick returns true only when desktopLyricsHighlight or desktopLyricsCinema is enabled', () => {
  const env = createOverlayContext();
  assert.equal(typeof env.ctx.shouldPushDesktopLyricsDynamicTick, 'function', 'shouldPushDesktopLyricsDynamicTick must be defined');

  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick(null), false);
  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick({}), false);
  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick({ desktopLyricsHighlight: false, desktopLyricsCinema: false }), false);
  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick({ desktopLyricsHighlight: true, desktopLyricsCinema: false }), true);
  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick({ desktopLyricsHighlight: false, desktopLyricsCinema: true }), true);
  assert.equal(env.ctx.shouldPushDesktopLyricsDynamicTick({ desktopLyricsHighlight: true, desktopLyricsCinema: true }), true);
});

test('same-line playback with highlight and cinema disabled triggers zero redundant IPC pushes (including across >900ms)', () => {
  const env = createOverlayContext({
    fx: {
      desktopLyrics: true,
      desktopLyricsHighlight: false,
      desktopLyricsCinema: false,
      desktopLyricsFps: 60
    },
    audio: { currentTime: 0.2, duration: 180, playbackRate: 1, paused: false, ended: false },
    lyricsLines: [
      { t: 0, duration: 5, text: 'Line One' },
      { t: 5, duration: 5, text: 'Line Two' }
    ]
  });

  // Initial forced push for Line One
  env.ctx.pushDesktopLyricsState(true);
  assert.equal(env.updateCalls.length, 1);
  assert.equal(env.updateCalls[0].text, 'Line One');

  // Advance playback within Line One across many frame intervals and > 900ms
  for (let i = 1; i <= 15; i++) {
    env.advanceNow(100);
    env.audio.currentTime = 0.2 + i * 0.25;
    env.ctx.bass = (i % 3) * 0.4;
    env.ctx.beatPulse = (i % 2) * 0.5;
    env.ctx.syncDesktopOverlayState();
  }
  assert.equal(env.updateCalls.length, 1, 'must do zero IPC pushes while staying on the same line without highlight/cinema');

  // Cross into Line Two -> non-forced tick detects line change and pushes once
  env.advanceNow(100);
  env.audio.currentTime = 5.1;
  env.ctx.syncDesktopOverlayState();
  assert.equal(env.updateCalls.length, 2, 'changing lyric line must push once');
  assert.equal(env.updateCalls[1].text, 'Line Two');

  // Stay on Line Two for > 1200ms -> zero redundant pushes
  for (let i = 1; i <= 12; i++) {
    env.advanceNow(120);
    env.audio.currentTime = 5.1 + i * 0.2;
    env.ctx.syncDesktopOverlayState();
  }
  assert.equal(env.updateCalls.length, 2, 'must do zero IPC pushes while staying on Line Two');

  // Pause -> playing state change triggers push
  env.advanceNow(50);
  env.setPlaying(false);
  env.ctx.syncDesktopOverlayState();
  assert.equal(env.updateCalls.length, 3, 'play/pause change must push');
  assert.equal(env.updateCalls[2].playing, false);
});

test('with desktopLyricsHighlight enabled, non-forced ticks push lightweight delta payloads without heavy customFont data', () => {
  const customFont = {
    id: 'custom-1',
    family: 'CustomFont',
    name: 'My Custom Font',
    dataUrl: 'data:font/woff2;base64,' + 'A'.repeat(256)
  };
  const env = createOverlayContext({
    fx: {
      desktopLyrics: true,
      desktopLyricsHighlight: true,
      desktopLyricsCinema: false,
      desktopLyricsFps: 60,
      lyricFont: 'custom-1'
    },
    customFont,
    audio: { currentTime: 0.2, duration: 180, playbackRate: 1, paused: false, ended: false }
  });

  // Initial full push includes customFont.dataUrl and static fields
  env.ctx.applyDesktopLyricsState(true);
  assert.ok(env.updateCalls.length >= 1);
  const initialPayload = env.updateCalls[env.updateCalls.length - 1];
  assert.equal(initialPayload.title, 'Test Song');
  assert.equal(initialPayload.size, 1);

  const countBefore = env.updateCalls.length;

  // Within frame interval (< 16ms) -> throttled
  env.advanceNow(5);
  env.audio.currentTime = 0.25;
  env.ctx.syncDesktopOverlayState();
  assert.equal(env.updateCalls.length, countBefore, 'must throttle within push interval');

  // After frame interval -> sends lightweight delta payload
  env.advanceNow(30);
  env.audio.currentTime = 0.8;
  env.ctx.syncDesktopOverlayState();
  assert.equal(env.updateCalls.length, countBefore + 1, 'highlight enabled must push dynamic progress tick');

  const delta = env.updateCalls[env.updateCalls.length - 1];
  assert.equal(delta.text, 'Line One');
  assert.equal(delta.playing, true);
  assert.ok(typeof delta.progress === 'number' && delta.progress > 0);
  assert.ok(delta.motion && typeof delta.motion === 'object');
  assert.ok(Object.prototype.hasOwnProperty.call(delta, 'beatMapKey'));

  // Lightweight delta must omit static fields and heavy customFont data
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'customFont'), false, 'delta must omit customFont');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'fontFamily'), false, 'delta must omit static fontFamily');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'colors'), false, 'delta must omit static colors');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'title'), false, 'delta must omit static title');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'size'), false, 'delta must omit static size');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'opacity'), false, 'delta must omit static opacity');
  assert.equal(Object.prototype.hasOwnProperty.call(delta, 'y'), false, 'delta must omit static y');
});

test('desktop/main.js merges incremental delta payloads cleanly without wiping omitted static fields or customFont dataUrl', () => {
  const mergeStart = mainSource.indexOf('function mergeDesktopLyricsState(');
  assert.ok(mergeStart >= 0, 'desktop/main.js must define mergeDesktopLyricsState');
  const mergeEnd = mainSource.indexOf('\nfunction ', mergeStart + 10);
  const mergeCode = mainSource.slice(mergeStart, mergeEnd);

  const sandbox = vm.createContext({ Object });
  vm.runInContext(mergeCode, sandbox);

  const initial = {
    enabled: true,
    title: 'Song A',
    artist: 'Artist A',
    size: 1.2,
    opacity: 0.85,
    y: 0.72,
    clickThrough: false,
    fontFamily: '"CustomFont", sans-serif',
    customFont: {
      id: 'custom-1',
      family: 'CustomFont',
      name: 'My Font',
      dataUrl: 'data:font/woff2;base64,AAAA'
    },
    colors: {
      primary: '#ffffff',
      secondary: '#a8f6ff',
      highlight: '#fff0b8',
      glow: '#9cffdf'
    },
    motion: {
      lyricGlow: true,
      lyricGlowBeat: true,
      lyricGlowStrength: 0.4,
      highBloom: 0.1,
      beatGlow: 0.2,
      beatPulse: 0.1,
      bass: 0.2
    },
    beatMapKey: 'mr|1|10|10|1800|0|local',
    beatMap: { cameraBeats: [1, 2], pulseBeats: [1] }
  };

  const delta = {
    enabled: true,
    text: 'Line Two',
    progress: 0.45,
    progressSpan: 4.2,
    playing: true,
    motion: {
      highBloom: 0.5,
      beatGlow: 0.6,
      beatPulse: 0.3,
      bass: 0.4
    },
    playback: { time: 12.3, duration: 180, rate: 1 },
    beatMapKey: 'mr|1|10|10|1800|0|local'
  };

  const merged = sandbox.mergeDesktopLyricsState(initial, delta);
  assert.equal(merged.text, 'Line Two');
  assert.equal(merged.progress, 0.45);
  assert.equal(merged.title, 'Song A');
  assert.equal(merged.artist, 'Artist A');
  assert.equal(merged.size, 1.2);
  assert.equal(merged.opacity, 0.85);
  assert.equal(merged.y, 0.72);
  assert.equal(merged.clickThrough, false);
  assert.equal(merged.fontFamily, '"CustomFont", sans-serif');
  assert.equal(merged.customFont.dataUrl, 'data:font/woff2;base64,AAAA');
  assert.equal(merged.colors.primary, '#ffffff');
  assert.equal(merged.motion.lyricGlow, true);
  assert.equal(merged.motion.highBloom, 0.5);
  assert.deepEqual(merged.beatMap, { cameraBeats: [1, 2], pulseBeats: [1] });

  // Passing same customFont metadata without dataUrl must preserve existing dataUrl
  const metadataOnlyUpdate = sandbox.mergeDesktopLyricsState(merged, {
    customFont: { id: 'custom-1', family: 'CustomFont', name: 'My Font' }
  });
  assert.equal(metadataOnlyUpdate.customFont.dataUrl, 'data:font/woff2;base64,AAAA');

  // Explicitly passing customFont: null must clear customFont
  const clearedFont = sandbox.mergeDesktopLyricsState(metadataOnlyUpdate, { customFont: null });
  assert.equal(clearedFont.customFont, null);
});

test('event-driven pushDesktopLyricsState(true) hooks exist on lyric line change, track change, lyrics render, and play/pause', () => {
  const stageLyricsSource = fs.readFileSync(
    path.join(root, 'public', 'js', 'modules', '02-visual', '14-stage-lyrics-rendering.js'),
    'utf8'
  );
  const playbackSwitchSource = fs.readFileSync(
    path.join(root, 'public', 'js', 'modules', '05-playback', '12-playback-switch-core.js'),
    'utf8'
  );
  const startAudioSource = fs.readFileSync(
    path.join(root, 'public', 'js', 'modules', '05-playback', '13-playback-start-audio.js'),
    'utf8'
  );
  const lyricsFetchSource = fs.readFileSync(
    path.join(root, 'public', 'js', 'modules', '06-lyrics', '00-lyrics-fetch-parse.js'),
    'utf8'
  );
  const seekSource = fs.readFileSync(
    path.join(root, 'public', 'js', 'modules', '06-lyrics', '04-progress-seek.js'),
    'utf8'
  );

  assert.match(stageLyricsSource, /pushDesktopLyricsState\s*\(\s*true\s*\)/, 'stage lyrics line change must trigger pushDesktopLyricsState(true)');
  assert.match(playbackSwitchSource, /pushDesktopLyricsState\s*\(\s*true\s*\)/, 'playback play/pause sync must trigger pushDesktopLyricsState(true)');
  assert.match(startAudioSource, /pushDesktopLyricsState\s*\(\s*true\s*\)/, 'track switch must trigger pushDesktopLyricsState(true)');
  assert.match(lyricsFetchSource, /pushDesktopLyricsState\s*\(\s*true\s*\)/, 'renderLyrics must trigger pushDesktopLyricsState(true)');
  assert.match(seekSource, /pushDesktopLyricsState\s*\(\s*true\s*\)/, 'seeked event must trigger pushDesktopLyricsState(true)');
});

test('applyDesktopLyricsState(false) does not send duplicate initial updateDesktopLyrics IPC after setDesktopLyricsEnabled', () => {
  const env = createOverlayContext({
    fx: {
      desktopLyrics: true,
      desktopLyricsHighlight: false,
      desktopLyricsCinema: false,
      desktopLyricsFps: 60,
    },
    audio: { currentTime: 0.2, duration: 180, playbackRate: 1, paused: false, ended: false },
  });

  env.ctx.applyDesktopLyricsState(false);
  assert.equal(env.enabledCalls.length, 1, 'setDesktopLyricsEnabled must be called once');
  assert.equal(env.updateCalls.length, 0, 'updateDesktopLyrics must not be redundantly called right after setDesktopLyricsEnabled');

  // Subsequent non-forced tick with unchanged static state must also stay silent
  env.advanceNow(1000);
  env.ctx.syncDesktopOverlayState();
  assert.equal(env.updateCalls.length, 0, 'unchanged tick after applyDesktopLyricsState(false) must not push redundant full payload');
});
