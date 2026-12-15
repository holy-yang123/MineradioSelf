'use strict';

// 任务栏播放控制：全局媒体键 + 缩略图工具栏按钮 + 任务栏进度条。
// Electron API 全部由调用方注入，模块可在 node:test 中独立验证。

const MEDIA_KEY_ACTIONS = [
  { accelerator: 'MediaPlayPause', action: 'togglePlay' },
  { accelerator: 'MediaPreviousTrack', action: 'prevTrack' },
  { accelerator: 'MediaNextTrack', action: 'nextTrack' },
];

// 纯逻辑：由播放状态计算任务栏进度条参数（Electron setProgressBar 约定：
// value ∈ [0,1]，mode: normal/paused/none；-1 表示移除进度条）。
function computeProgressState(payload) {
  payload = payload || {};
  const duration = Number(payload.duration);
  const currentTime = Number(payload.currentTime);
  if (!Number.isFinite(duration) || duration <= 0
    || !Number.isFinite(currentTime)
    || (payload.playing !== true && payload.playing !== false)) {
    return { mode: 'none', value: -1 };
  }
  const value = Math.max(0, Math.min(1, currentTime / duration));
  return { mode: payload.playing === true ? 'normal' : 'paused', value };
}

function safeCall(fn, ...args) {
  try {
    if (typeof fn === 'function') fn(...args);
  } catch (_) {}
}

// win 由 getWindow() 每次动态获取，窗口重建后自动跟随
function createTaskbarControls({ getWindow, runAction, images }) {
  images = images || {};
  let lastPayload = null;
  let lastAppliedWin = null;
  let lastButtonsPlaying = null;
  let lastProgressMode = null;
  let lastProgressBucket = null;

  function applyState(payload, options) {
    payload = payload || {};
    options = options || {};
    lastPayload = payload;
    const win = getWindow();
    if (!win || typeof win.isDestroyed === 'function' && win.isDestroyed()) return null;
    const state = computeProgressState(payload);
    // 窗口隐藏在托盘时跳过任务栏 COM 调用，并标记下次 show 时强制重绘缩略图按钮
    if (typeof win.isVisible === 'function' && win.isVisible() === false) {
      lastButtonsPlaying = null;
      return state;
    }
    const winChanged = win !== lastAppliedWin;
    lastAppliedWin = win;
    const forceProgress = options.force === true || options.forceProgress === true || winChanged;
    const bucket = state.mode === 'none' ? -1 : Math.round(state.value * 200) / 200;
    if (forceProgress || state.mode !== lastProgressMode || bucket !== lastProgressBucket) {
      lastProgressMode = state.mode;
      lastProgressBucket = bucket;
      if (state.mode === 'none') {
        safeCall(() => win.setProgressBar(-1));
      } else {
        safeCall(() => win.setProgressBar(state.value, { mode: state.mode }));
      }
    }
    const playing = payload.playing === true;
    const forceButtons = options.force === true || options.forceButtons === true || winChanged;
    if (forceButtons || playing !== lastButtonsPlaying) {
      lastButtonsPlaying = playing;
      safeCall(() => win.setThumbarButtons([
        { icon: images.prev, tooltip: '上一首', click: () => runAction('prevTrack') },
        {
          icon: playing ? images.pause : images.play,
          tooltip: playing ? '暂停' : '播放',
          click: () => runAction('togglePlay'),
        },
        { icon: images.next, tooltip: '下一首', click: () => runAction('nextTrack') },
      ]));
    }
    return state;
  }

  function clear() {
    lastPayload = null;
    lastButtonsPlaying = null;
    lastProgressMode = null;
    lastProgressBucket = null;
    const win = getWindow();
    if (!win || typeof win.isDestroyed === 'function' && win.isDestroyed()) return;
    safeCall(() => win.setProgressBar(-1));
    safeCall(() => win.setThumbarButtons([]));
  }

  return {
    applyState,
    clear,
    getState: () => lastPayload,
  };
}

// 注册固定媒体键；组合键被其他应用占用时 register 返回 false，不视为错误。
function registerMediaKeyShortcuts({ register, runAction }) {
  const registered = [];
  for (const { accelerator, action } of MEDIA_KEY_ACTIONS) {
    let ok = false;
    try {
      ok = register(accelerator, () => runAction(action)) === true;
    } catch (_) {
      ok = false;
    }
    if (ok) registered.push(accelerator);
  }
  return registered;
}

function unregisterMediaKeyShortcuts({ unregister }) {
  for (const { accelerator } of MEDIA_KEY_ACTIONS) {
    safeCall(() => unregister(accelerator));
  }
}

module.exports = {
  MEDIA_KEY_ACTIONS,
  computeProgressState,
  createTaskbarControls,
  registerMediaKeyShortcuts,
  unregisterMediaKeyShortcuts,
};
