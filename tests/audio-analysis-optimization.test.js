'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function createSonicMonitorContext() {
  const windowObj = {};
  const ctx = vm.createContext({
    SONIC_PRESET_INDEX: 7,
    performance: { now: () => 1000 },
    document: { addEventListener: () => {}, getElementById: () => null },
    window: windowObj,
    requestAnimationFrame: () => 1,
    fx: {
      preset: 0,
      sonicAudioMonitorEnabled: true,
      sonicAudioAutoTrack: true,
      sonicAudioSensitivity: 100,
      sonicAudioBandStart: 1,
      sonicAudioBandEnd: 4,
      sonicAudioThreshold: 32,
      sonicAudioPulseStrength: 62
    },
    audioCtx: { sampleRate: 44100 },
    analyser: { fftSize: 1024 }
  });
  vm.runInContext(read('public/js/modules/03-beat/06-sonic-audio-monitor.js'), ctx);
  return ctx;
}

test('isSonicMonitorRequired gates on preset 7 or open panel and resets transient state on reactivation', () => {
  const ctx = createSonicMonitorContext();
  assert.equal(typeof ctx.isSonicMonitorRequired, 'function');
  assert.equal(typeof ctx.resetSonicMonitorTransientIfNeeded, 'function');

  ctx.sonicAudioMonitorState.panelOpen = false;
  assert.equal(ctx.isSonicMonitorRequired({ preset: 0 }), false);
  assert.equal(ctx.isSonicMonitorRequired(null), false);
  assert.equal(ctx.isSonicMonitorRequired({ preset: 7 }), true);

  ctx.sonicAudioMonitorState.panelOpen = true;
  assert.equal(ctx.isSonicMonitorRequired({ preset: 0 }), true);

  // Activate in preset 7 and populate transient state
  ctx.sonicAudioMonitorState.panelOpen = false;
  const spectrum = new Uint8Array(512);
  spectrum.fill(140);
  ctx.resetSonicMonitorTransientIfNeeded({ preset: 7 });
  ctx.stepSonicAudioMonitor(spectrum, 1 / 60, { fx: { preset: 7 }, playing: true, currentTime: 24.5 });
  assert.equal(ctx.sonicAudioMonitorState.lastAudioTime, 24.5);
  assert.ok(ctx.sonicAudioMonitorState.prev[0] > 0);
  assert.ok(Object.keys(ctx.sonicAudioMonitorState.smooth).length > 0);

  // Stay active: must not reset transient state
  const unchanged = ctx.resetSonicMonitorTransientIfNeeded({ preset: 7 });
  assert.equal(unchanged, false);
  assert.equal(ctx.sonicAudioMonitorState.lastAudioTime, 24.5);

  // Bypass on preset 0 + panel closed
  ctx.resetSonicMonitorTransientIfNeeded({ preset: 0 });
  assert.equal(ctx.sonicAudioMonitorState.frame.sonicDetailed, false);

  // Reactivate via preset 7: transient state must reset
  const didResetOnPreset = ctx.resetSonicMonitorTransientIfNeeded({ preset: 7 });
  assert.equal(didResetOnPreset, true);
  assert.equal(ctx.sonicAudioMonitorState.lastAudioTime, 0);
  assert.equal(ctx.sonicAudioMonitorState.prev[0], 0);
  assert.equal(ctx.sonicAudioMonitorState.frame.subBass, 0);
  assert.deepEqual(Array.from(Object.keys(ctx.sonicAudioMonitorState.smooth)), []);

  // Bypass again, then reactivate via panelOpen = true
  ctx.stepSonicAudioMonitor(spectrum, 1 / 60, { fx: { preset: 7 }, playing: true, currentTime: 30.0 });
  const decayed = ctx.stepSonicAudioMonitor(null, 1 / 60, { fx: { preset: 7 }, playing: false });
  assert.strictEqual(decayed, ctx.sonicAudioMonitorState.frame);
  ctx.resetSonicMonitorTransientIfNeeded({ preset: 0 });
  assert.equal(ctx.stepSonicAudioMonitor(null, 1 / 60, { fx: { preset: 0 }, playing: false }), null);
  ctx.sonicAudioMonitorState.panelOpen = true;
  const didResetOnPanel = ctx.resetSonicMonitorTransientIfNeeded({ preset: 0 });
  assert.equal(didResetOnPanel, true);
  assert.equal(ctx.sonicAudioMonitorState.lastAudioTime, 0);
});

test('stepSonicAudioMonitor reuses sonicAudioMonitorState.frame in place and snapshot returns shallow copy', () => {
  const ctx = createSonicMonitorContext();
  const spectrumA = new Uint8Array(512);
  const spectrumB = new Uint8Array(512);
  spectrumA.fill(90);
  spectrumB.fill(180);

  ctx.resetSonicMonitorTransientIfNeeded({ preset: 7 });
  const frame1 = ctx.stepSonicAudioMonitor(spectrumA, 1 / 60, { fx: { preset: 7 }, playing: true, currentTime: 1.0 });
  const frame2 = ctx.stepSonicAudioMonitor(spectrumB, 1 / 60, { fx: { preset: 7 }, playing: true, currentTime: 1.05 });

  assert.ok(frame1 && typeof frame1 === 'object');
  assert.strictEqual(frame1, frame2);
  assert.strictEqual(frame2, ctx.sonicAudioMonitorState.frame);
  assert.equal(frame2.sonicDetailed, true);

  const snap = ctx.getSonicAudioMonitorSnapshot();
  assert.notStrictEqual(snap.frame, ctx.sonicAudioMonitorState.frame);
  assert.equal(snap.frame.sonicDetailed, true);
});

test('main loop bypasses Sonic monitor and snapshot when inactive across playing and idle branches', () => {
  const mainLoop = read('public/js/modules/11-main-loop.js');
  assert.match(mainLoop, /var sonicMonitorRequired = typeof isSonicMonitorRequired === 'function'/);
  assert.match(mainLoop, /sonicMonitorRequired\s*&&\s*fx\s*&&\s*fx\.sonicAudioMonitorEnabled !== false\s*&&\s*typeof getSonicAudioMonitorSnapshot === 'function'[\s\S]*?getSonicAudioMonitorSnapshot\(\)\.frame/);
  assert.match(mainLoop, /if\s*\(sonicMonitorRequired\s*&&\s*typeof stepSonicAudioMonitor === 'function'\)\s*\{[\s\S]*?stepSonicAudioMonitor\(frequencyData/);
  assert.match(mainLoop, /if\s*\(sonicMonitorRequired\s*&&\s*sonicAudioFrame\s*&&\s*sonicAudioFrame\.sonicDetailed\)/);
  assert.match(mainLoop, /if\s*\(sonicMonitorRequired\s*&&\s*typeof stepSonicAudioMonitor === 'function'\)\s*\{[\s\S]*?stepSonicAudioMonitor\(null,\s*audioStepDt,\s*\{\s*fx:\s*fx,\s*playing:\s*false\s*\}\)/);
});

test('beat analysis decodes at 22050 Hz with fallback and releases ab and buffer after renderBand', async () => {
  const source = read('public/js/modules/03-beat/01-audio-beat-analysis.js');
  assert.match(source, /new DecodeCtx\(\{\s*sampleRate:\s*22050\s*\}\)/);
  assert.match(source, /catch\s*\([^)]*\)\s*\{\s*dc = new DecodeCtx\(\);\s*\}/);
  assert.match(source, /ab = null;\s*buffer = null;/);

  const renderBandEnd = source.indexOf('bands.push(await renderBand(1800, 9000))');
  const releaseIdx = source.indexOf('ab = null; buffer = null;');
  assert.ok(renderBandEnd >= 0 && releaseIdx > renderBandEnd);
  const afterRelease = source.slice(releaseIdx);
  assert.equal(/\bbuffer\.duration\b/.test(afterRelease), false, 'buffer.duration must not be read after buffer = null');

  // Behavioral check: 22050 Hz rejection falls back to default DecodeCtx()
  const ctorCalls = [];
  let offlineSampleRate = 0;
  function FakeDecodeCtx(opts) {
    ctorCalls.push(opts || null);
    if (opts && opts.sampleRate === 22050) throw new Error('sampleRate unsupported');
    return {
      decodeAudioData(_ab, resolve) {
        resolve({ sampleRate: 44100, length: 4410, duration: 0.1, numberOfChannels: 1, getChannelData: () => new Float32Array(4410) });
      },
      close() {}
    };
  }
  function FakeOfflineCtx(_ch, _len, sr) {
    offlineSampleRate = sr;
    return {
      createBufferSource: () => ({ buffer: null, connect() {}, start() {} }),
      createBiquadFilter: () => ({ type: '', frequency: { value: 0 }, Q: { value: 0 }, connect() {} }),
      destination: {},
      startRendering: async () => ({ getChannelData: () => new Float32Array(4410) })
    };
  }
  const fnMatch = source.match(/async function analyzeAudioBeats[\s\S]*$/);
  assert.ok(fnMatch);
  const ctx = vm.createContext({
    beatMapToken: 1,
    beatMapBusy: false,
    cinemaAnalysisProfileForSong: () => ({ id: 'default', softGroove: false, localRefine: false, phaseScan: false, sparseCamera: false }),
    showBeatChip: () => {},
    hideBeatChip: () => {},
    yieldToIdle: async () => {},
    yieldToPaint: async () => {},
    beatAnalysisYieldMs: () => 0,
    fetch: async () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
    analyzeMusicTempoInWorker: async () => null,
    window: { AudioContext: FakeDecodeCtx, OfflineAudioContext: FakeOfflineCtx },
    console: { warn: () => {}, log: () => {} },
    clamp01: (v) => Math.max(0, Math.min(1, v)),
    clampRange: (v, a, b) => Math.max(a, Math.min(b, v)),
    Float32Array,
    Array,
    Math,
    Promise,
    Date
  });
  vm.runInContext(source, ctx);
  const result = await ctx.analyzeAudioBeats('test.mp3', 0.1, 1, { skipMusicTempo: true });
  assert.equal(ctorCalls.length, 2);
  assert.equal(ctorCalls[0] && ctorCalls[0].sampleRate, 22050);
  assert.equal(ctorCalls[1], null);
  assert.equal(offlineSampleRate, 44100);
  assert.ok(result && result.duration === 0.1);
});
