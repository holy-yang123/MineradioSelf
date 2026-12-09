'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MEDIA_KEY_ACTIONS,
  computeProgressState,
  createTaskbarControls,
  registerMediaKeyShortcuts,
} = require('../desktop/taskbar-controls');

function createStubWindow() {
  const calls = {
    progress: [],
    thumbar: [],
    destroyed: false,
  };
  return {
    calls,
    isDestroyed: () => calls.destroyed,
    setProgressBar: (value, options) => calls.progress.push({ value, options }),
    setThumbarButtons: (buttons) => calls.thumbar.push(buttons),
  };
}

test('progress state follows playing flag and clamps into [0,1]', () => {
  assert.deepEqual(computeProgressState({ playing: true, currentTime: 30, duration: 120 }),
    { mode: 'normal', value: 0.25 });
  assert.deepEqual(computeProgressState({ playing: false, currentTime: 0, duration: 100 }),
    { mode: 'paused', value: 0 });
  assert.deepEqual(computeProgressState({ playing: true, currentTime: 500, duration: 100 }),
    { mode: 'normal', value: 1 });
  assert.deepEqual(computeProgressState({ playing: true, currentTime: -5, duration: 100 }),
    { mode: 'normal', value: 0 });
});

test('progress state falls back to none without a usable duration or playing flag', () => {
  for (const payload of [
    { playing: true, currentTime: 10, duration: 0 },
    { playing: true, currentTime: 10, duration: NaN },
    { playing: true, currentTime: NaN, duration: 100 },
    { playing: true, currentTime: 10 },
    { currentTime: 10, duration: 100 },
    { playing: 'yes', currentTime: 10, duration: 100 },
    null,
    undefined,
  ]) {
    assert.deepEqual(computeProgressState(payload), { mode: 'none', value: -1 }, JSON.stringify(payload));
  }
});

test('applyState pushes progress bar and thumbar buttons and toggles play/pause icon', () => {
  const win = createStubWindow();
  const images = { prev: 'img-prev', play: 'img-play', pause: 'img-pause', next: 'img-next' };
  const controls = createTaskbarControls({ getWindow: () => win, runAction: () => {}, images });

  const state = controls.applyState({ playing: true, currentTime: 60, duration: 240 });
  assert.deepEqual(state, { mode: 'normal', value: 0.25 });
  assert.deepEqual(win.calls.progress.at(-1), { value: 0.25, options: { mode: 'normal' } });
  const playingButtons = win.calls.thumbar.at(-1);
  assert.equal(playingButtons.length, 3);
  assert.equal(playingButtons[0].icon, 'img-prev');
  assert.equal(playingButtons[1].icon, 'img-pause');
  assert.equal(playingButtons[2].icon, 'img-next');

  controls.applyState({ playing: false, currentTime: 60, duration: 240 });
  assert.deepEqual(win.calls.progress.at(-1), { value: 0.25, options: { mode: 'paused' } });
  assert.equal(win.calls.thumbar.at(-1)[1].icon, 'img-play');
});

test('thumbar button clicks forward mapped actions to runAction', () => {
  const win = createStubWindow();
  const actions = [];
  const controls = createTaskbarControls({
    getWindow: () => win,
    runAction: (action) => actions.push(action),
    images: { prev: 'p', play: 'pl', pause: 'pa', next: 'n' },
  });
  controls.applyState({ playing: true, currentTime: 1, duration: 10 });
  win.calls.thumbar.at(-1).forEach((button) => button.click());
  assert.deepEqual(actions, ['prevTrack', 'togglePlay', 'nextTrack']);
});

test('cleared state resets progress bar and removes thumbar buttons', () => {
  const win = createStubWindow();
  const controls = createTaskbarControls({
    getWindow: () => win,
    runAction: () => {},
    images: {},
  });
  controls.applyState({ playing: true, currentTime: 1, duration: 10 });
  controls.clear();
  assert.equal(win.calls.progress.at(-1).value, -1);
  assert.deepEqual(win.calls.thumbar.at(-1), []);
  assert.deepEqual(controls.getState(), null);
});

test('applyState is safe when the window is missing or destroyed', () => {
  const win = createStubWindow();
  const controls = createTaskbarControls({
    getWindow: () => win,
    runAction: () => {},
    images: {},
  });
  win.calls.destroyed = true;
  assert.equal(controls.applyState({ playing: true, currentTime: 1, duration: 10 }), null);
  const missing = createTaskbarControls({ getWindow: () => null, runAction: () => {}, images: {} });
  assert.equal(missing.applyState({ playing: true, currentTime: 1, duration: 10 }), null);
});

test('media key shortcuts map to playback actions and tolerate occupied keys', () => {
  const registered = [];
  const actions = [];
  const ok = registerMediaKeyShortcuts({
    register: (accelerator, callback) => {
      registered.push(accelerator);
      callback();
      return true;
    },
    runAction: (action) => actions.push(action),
  });
  assert.deepEqual(registered, MEDIA_KEY_ACTIONS.map((item) => item.accelerator));
  assert.deepEqual(actions, MEDIA_KEY_ACTIONS.map((item) => item.action));

  const rejected = registerMediaKeyShortcuts({
    register: () => { throw new Error('occupied'); },
    runAction: () => {},
  });
  assert.deepEqual(rejected, []);

  const partial = registerMediaKeyShortcuts({
    register: (accelerator) => accelerator !== 'MediaPlayPause',
    runAction: () => {},
  });
  assert.deepEqual(partial, ['MediaPreviousTrack', 'MediaNextTrack']);
});
