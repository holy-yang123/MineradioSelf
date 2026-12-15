'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TRAY_POPOVER_SIZE,
  TRAY_POPOVER_TOPMOST_LEVEL,
  detectTaskbarEdge,
  isTrayBoundsOnTaskbar,
  clampWindowPositionToWorkArea,
  computeTrayPopoverBounds,
  createTrayBlurGuard,
  normalizeTrayMiniAction,
  resolveTrayPopoverTopMostLevel,
  shouldReassertTrayPopoverTopMost,
} = require('../desktop/tray-popover');

test('detectTaskbarEdge identifies bottom, top, left, and right taskbars', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.equal(detectTaskbarEdge({ x: 0, y: 0, width: 1920, height: 1032 }, display), 'bottom');
  assert.equal(detectTaskbarEdge({ x: 0, y: 48, width: 1920, height: 1032 }, display), 'top');
  assert.equal(detectTaskbarEdge({ x: 64, y: 0, width: 1856, height: 1080 }, display), 'left');
  assert.equal(detectTaskbarEdge({ x: 0, y: 0, width: 1856, height: 1080 }, display), 'right');
});

test('computeTrayPopoverBounds centers above taskbar tray icon and clamps inside workArea', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };
  const trayBounds = { x: 1640, y: 1040, width: 32, height: 40 };

  const bounds = computeTrayPopoverBounds({
    trayBounds,
    workArea,
    displayBounds: display,
    windowSize: { width: 344, height: 256 },
    margin: 12,
  });

  assert.equal(bounds.x, Math.round(1640 + 16 - 344 / 2));
  assert.equal(bounds.y, 1032 - 256 - 12);
  assert.equal(bounds.width, 344);
  assert.equal(bounds.height, 256);

  // 图标非常靠右边缘时，窗口不会越出屏幕右侧
  const edgeBounds = computeTrayPopoverBounds({
    trayBounds: { x: 1888, y: 1040, width: 32, height: 40 },
    workArea,
    displayBounds: display,
    windowSize: { width: 344, height: 256 },
    margin: 12,
  });
  assert.equal(edgeBounds.x, 1920 - 344 - 12);
});

test('computeTrayPopoverBounds anchors directly above clicked tray icon in overflow flyout or via cursorPoint', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 };

  // 场景 A：溢出面板里的托盘图标有有效坐标 → 卡片正对图标水平居中并浮在图标正上方（不压住下方溢出面板）
  const overflowFlyoutIcon = { x: 1710, y: 840, width: 32, height: 32 };
  assert.equal(isTrayBoundsOnTaskbar(overflowFlyoutIcon, workArea, display, 'bottom'), false);
  const flyoutBounds = computeTrayPopoverBounds({
    trayBounds: overflowFlyoutIcon,
    workArea,
    displayBounds: display,
  });
  assert.equal(flyoutBounds.x, Math.round(1710 + 16 - TRAY_POPOVER_SIZE.width / 2));
  assert.equal(flyoutBounds.y, 840 - TRAY_POPOVER_SIZE.compactHeight - 10);

  // 场景 B：溢出面板图标坐标偏中间时，水平严格居中于该图标正上方
  const centerFlyoutIcon = { x: 1400, y: 840, width: 32, height: 32 };
  const centerFlyoutBounds = computeTrayPopoverBounds({
    trayBounds: centerFlyoutIcon,
    workArea,
    displayBounds: display,
  });
  assert.equal(centerFlyoutBounds.x, Math.round(1400 + 16 - TRAY_POPOVER_SIZE.width / 2));
  assert.equal(centerFlyoutBounds.y, 840 - TRAY_POPOVER_SIZE.compactHeight - 10);

  // 场景 C：tray.getBounds() 返回全零但有点击鼠标坐标 → 正对鼠标点击图标正上方弹出
  const cursorBounds = computeTrayPopoverBounds({
    trayBounds: { x: 0, y: 0, width: 0, height: 0 },
    cursorPoint: { x: 1480, y: 860 },
    workArea,
    displayBounds: display,
  });
  assert.equal(cursorBounds.x, Math.round(1480 - TRAY_POPOVER_SIZE.width / 2));
  assert.equal(cursorBounds.y, (860 - 18) - TRAY_POPOVER_SIZE.compactHeight - 10);

  // 场景 D：连鼠标坐标也没有时，安全兜底停靠在右下角
  const fallbackBounds = computeTrayPopoverBounds({
    trayBounds: { x: 0, y: 0, width: 0, height: 0 },
    workArea,
    displayBounds: display,
  });
  assert.equal(fallbackBounds.x, 1920 - TRAY_POPOVER_SIZE.width - TRAY_POPOVER_SIZE.margin);
  assert.equal(fallbackBounds.y, 1032 - TRAY_POPOVER_SIZE.compactHeight - TRAY_POPOVER_SIZE.margin);
});

test('computeTrayPopoverBounds expands upward cleanly for pinned bottom popover and respects secondary monitor coordinates', () => {
  const display = { x: -1920, y: 0, width: 1920, height: 1080 };
  const workArea = { x: -1920, y: 0, width: 1920, height: 1040 };

  const expanded = computeTrayPopoverBounds({
    pinned: true,
    currentBounds: { x: -420, y: 772, width: 344, height: 256 },
    workArea,
    displayBounds: display,
    windowSize: { width: 344, height: 420 },
    margin: 12,
  });

  // 底边维持在 772 + 256 = 1028，顶部向上伸展到 1028 - 420 = 608
  assert.equal(expanded.x, -420);
  assert.equal(expanded.y, 608);
  assert.equal(expanded.height, 420);

  // 拖出边界时钳制回副屏工作区
  const clamped = clampWindowPositionToWorkArea({ x: -2100, y: 950, width: 344, height: 256 }, workArea, 12);
  assert.equal(clamped.x, -1920 + 12);
  assert.equal(clamped.y, 1040 - 256 - 12);
});

test('createTrayBlurGuard suppresses immediate reopen flicker after blur-hide', () => {
  let clock = 1000;
  const guard = createTrayBlurGuard({ suppressMs: 280, now: () => clock });

  assert.equal(guard.shouldSuppressToggleOpen(), false);
  guard.markBlurHidden();

  clock += 120;
  assert.equal(guard.shouldSuppressToggleOpen(), true);
  // 抑制一次后即清零，再次点击应正常弹出
  assert.equal(guard.shouldSuppressToggleOpen(), false);

  guard.markBlurHidden();
  clock += 350;
  assert.equal(guard.shouldSuppressToggleOpen(), false);
});

test('normalizeTrayMiniAction validates whitelist and clamps numeric payloads', () => {
  assert.deepEqual(normalizeTrayMiniAction({ action: 'togglePlay' }), { action: 'togglePlay' });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'togglePin' }), { action: 'togglePin' });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'seek', ratio: 1.4 }), { action: 'seek', ratio: 1 });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'seek', ratio: -0.2 }), { action: 'seek', ratio: 0 });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'setVolume', volume: 0.65 }), { action: 'setVolume', volume: 0.65 });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'playQueueIndex', index: 4 }), { action: 'playQueueIndex', index: 4 });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'setExpanded', expanded: true }), { action: 'setExpanded', expanded: true });
  assert.deepEqual(normalizeTrayMiniAction({ action: 'moveBy', dx: 12.6, dy: -4.2 }), { action: 'moveBy', dx: 13, dy: -4 });

  // 非法动作或越界参数被拒绝
  assert.equal(normalizeTrayMiniAction({ action: 'evalCode' }), null);
  assert.equal(normalizeTrayMiniAction({ action: 'playQueueIndex', index: -1 }), null);
  assert.equal(normalizeTrayMiniAction({ action: 'playQueueIndex', index: 1.5 }), null);
  assert.equal(normalizeTrayMiniAction({ action: 'setVolume', volume: 'NaN' }), null);
});

test('resolveTrayPopoverTopMostLevel uses screen-saver when pinned to avoid Windows floating taskbar demotion', () => {
  assert.equal(resolveTrayPopoverTopMostLevel(true), TRAY_POPOVER_TOPMOST_LEVEL.pinned);
  assert.equal(resolveTrayPopoverTopMostLevel(true), 'screen-saver');
  assert.equal(resolveTrayPopoverTopMostLevel(false), TRAY_POPOVER_TOPMOST_LEVEL.unpinned);
  assert.equal(resolveTrayPopoverTopMostLevel(false), 'pop-up-menu');
  assert.notEqual(resolveTrayPopoverTopMostLevel(true), 'floating');
});

test('shouldReassertTrayPopoverTopMost only reasserts visible pinned popovers when needed or forced', () => {
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: false, visible: true, isAlwaysOnTop: false }), false);
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: false, isAlwaysOnTop: false }), false);
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: true, destroyed: true, isAlwaysOnTop: false }), false);

  // 正常已置顶且未最小化时，静默守卫不打扰其他菜单/窗口
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: true, isAlwaysOnTop: true, isMinimized: false }), false);

  // 系统剥离 TOPMOST、意外最小化或显式强制事件时触发恢复
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: true, isAlwaysOnTop: false, isMinimized: false }), true);
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: true, isAlwaysOnTop: true, isMinimized: true }), true);
  assert.equal(shouldReassertTrayPopoverTopMost({ pinned: true, visible: true, isAlwaysOnTop: true, isMinimized: false, force: true }), true);
});
