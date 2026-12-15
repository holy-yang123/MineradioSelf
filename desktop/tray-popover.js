'use strict';

// 托盘迷你小屏纯逻辑模块：定位计算、溢出面板兜底、失焦防闪烁锁、动作参数校验。
// 不直接依赖 Electron API，可在 node:test 中独立验证。

const TRAY_POPOVER_SIZE = Object.freeze({
  width: 344,
  compactHeight: 256,
  expandedHeight: 420,
  margin: 12,
});

// Windows 下 Electron 对 'floating' 会启用 behind_task_bar_ 并将窗口置于 Shell_TrayWnd 之后；
// 当任务栏在全屏/切屏等场景短暂退出 TOPMOST 时，SetWindowPos(hwnd, Shell_TrayWnd) 会直接剥离
// WS_EX_TOPMOST，导致钉住的小屏永久掉到普通软件下方。钉住后统一使用 'screen-saver' 最高置顶层级。
const TRAY_POPOVER_TOPMOST_LEVEL = Object.freeze({
  pinned: 'screen-saver',
  unpinned: 'pop-up-menu',
});

const SIMPLE_ACTIONS = new Set([
  'togglePlay',
  'prevTrack',
  'nextTrack',
  'toggleLike',
  'cyclePlayMode',
  'toggleMute',
  'toggleDesktopLyrics',
  'exitDesktopMode',
  'focusMain',
  'togglePin',
  'hide',
  'quit',
]);

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  if (max < min) return min;
  return Math.max(min, Math.min(max, num));
}

function normalizeRect(rect, fallback) {
  const src = rect && typeof rect === 'object' ? rect : {};
  const fb = fallback || { x: 0, y: 0, width: 1920, height: 1080 };
  const x = Number.isFinite(Number(src.x)) ? Math.round(Number(src.x)) : fb.x;
  const y = Number.isFinite(Number(src.y)) ? Math.round(Number(src.y)) : fb.y;
  const width = Number.isFinite(Number(src.width)) && Number(src.width) > 0 ? Math.round(Number(src.width)) : fb.width;
  const height = Number.isFinite(Number(src.height)) && Number(src.height) > 0 ? Math.round(Number(src.height)) : fb.height;
  return { x, y, width, height };
}

function detectTaskbarEdge(workArea, displayBounds) {
  const wa = normalizeRect(workArea);
  const db = normalizeRect(displayBounds, wa);
  const bottomGap = (db.y + db.height) - (wa.y + wa.height);
  const topGap = wa.y - db.y;
  const leftGap = wa.x - db.x;
  const rightGap = (db.x + db.width) - (wa.x + wa.width);
  const maxGap = Math.max(bottomGap, topGap, leftGap, rightGap);
  if (maxGap <= 0) return 'bottom';
  if (bottomGap === maxGap) return 'bottom';
  if (topGap === maxGap) return 'top';
  if (rightGap === maxGap) return 'right';
  return 'left';
}

function isValidTrayBounds(trayBounds, displayBounds) {
  if (!trayBounds || typeof trayBounds !== 'object') return false;
  const x = Number(trayBounds.x);
  const y = Number(trayBounds.y);
  const width = Number(trayBounds.width);
  const height = Number(trayBounds.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return false;
  }
  if (width < 8 || height < 8 || width > 180 || height > 180) return false;
  if (x === 0 && y === 0) return false;

  const db = normalizeRect(displayBounds);
  const cx = x + width / 2;
  const cy = y + height / 2;
  return cx >= db.x && cx <= db.x + db.width && cy >= db.y && cy <= db.y + db.height;
}

function isTrayBoundsOnTaskbar(trayBounds, workArea, displayBounds, edge) {
  if (!isValidTrayBounds(trayBounds, displayBounds)) return false;
  const wa = normalizeRect(workArea);
  const cx = Number(trayBounds.x) + Number(trayBounds.width) / 2;
  const cy = Number(trayBounds.y) + Number(trayBounds.height) / 2;
  const tolerance = 14;
  if (edge === 'bottom') {
    return cy >= (wa.y + wa.height) - tolerance;
  }
  if (edge === 'top') {
    return cy <= wa.y + tolerance;
  }
  if (edge === 'right') {
    return cx >= (wa.x + wa.width) - tolerance;
  }
  if (edge === 'left') {
    return cx <= wa.x + tolerance;
  }
  return false;
}

function clampWindowPositionToWorkArea(rect, workArea, margin = TRAY_POPOVER_SIZE.margin) {
  const wa = normalizeRect(workArea);
  const m = Math.max(0, Math.round(Number(margin) || 0));
  const width = Math.min(Math.max(120, Math.round(Number(rect && rect.width) || TRAY_POPOVER_SIZE.width)), Math.max(120, wa.width - m * 2));
  const height = Math.min(Math.max(120, Math.round(Number(rect && rect.height) || TRAY_POPOVER_SIZE.compactHeight)), Math.max(120, wa.height - m * 2));
  const minX = wa.x + m;
  const maxX = Math.max(minX, wa.x + wa.width - width - m);
  const minY = wa.y + m;
  const maxY = Math.max(minY, wa.y + wa.height - height - m);
  return {
    x: Math.round(clamp(rect && rect.x, minX, maxX)),
    y: Math.round(clamp(rect && rect.y, minY, maxY)),
    width,
    height,
  };
}

function computeTrayPopoverBounds(options = {}) {
  const wa = normalizeRect(options.workArea);
  const db = normalizeRect(options.displayBounds, wa);
  const margin = Number.isFinite(Number(options.margin)) ? Math.max(0, Math.round(Number(options.margin))) : TRAY_POPOVER_SIZE.margin;
  const size = options.windowSize || {};
  const width = Math.round(Number(size.width) || TRAY_POPOVER_SIZE.width);
  const height = Math.round(Number(size.height) || TRAY_POPOVER_SIZE.compactHeight);
  const edge = detectTaskbarEdge(wa, db);

  const gap = Number.isFinite(Number(options.gap)) ? Math.max(4, Math.round(Number(options.gap))) : 10;

  // 展开/收起待播列表，或已钉住状态下重算尺寸：保持当前水平位置与底边（靠近底部时）稳定向上伸缩
  if ((options.preserveCurrentAnchor || options.pinned) && options.currentBounds && typeof options.currentBounds === 'object') {
    const cur = options.currentBounds;
    const prevHeight = Number.isFinite(Number(cur.height)) ? Number(cur.height) : height;
    const prevY = Number.isFinite(Number(cur.y)) ? Number(cur.y) : wa.y + wa.height - height - margin;
    const prevX = Number.isFinite(Number(cur.x)) ? Number(cur.x) : wa.x + wa.width - width - margin;
    const nearBottom = (prevY + prevHeight) > (wa.y + wa.height * 0.45);
    const nextY = nearBottom ? (prevY + prevHeight - height) : prevY;
    return clampWindowPositionToWorkArea({ x: prevX, y: nextY, width, height }, wa, margin);
  }

  const validTray = isValidTrayBounds(options.trayBounds, db);
  const cursor = options.cursorPoint && Number.isFinite(Number(options.cursorPoint.x)) && Number.isFinite(Number(options.cursorPoint.y))
    ? { x: Number(options.cursorPoint.x), y: Number(options.cursorPoint.y) }
    : null;
  let x;
  let y;

  if (validTray) {
    const tb = options.trayBounds;
    const cx = Number(tb.x) + Number(tb.width) / 2;
    const cy = Number(tb.y) + Number(tb.height) / 2;
    const anchorTop = Number(tb.y);
    const anchorBottom = Number(tb.y) + Number(tb.height);
    const onTaskbar = isTrayBoundsOnTaskbar(tb, wa, db, edge);

    if (onTaskbar && edge === 'right') {
      x = wa.x + wa.width - width - margin;
      y = cy - height / 2;
    } else if (onTaskbar && edge === 'left') {
      x = wa.x + margin;
      y = cy - height / 2;
    } else {
      // 无论图标固定在任务栏上还是在隐藏托盘溢出面板里，都优先正对图标中心并浮在图标正上方
      x = cx - width / 2;
      const topAnchor = Math.min(anchorTop, wa.y + wa.height);
      const aboveY = topAnchor - height - gap;
      if (aboveY >= wa.y + margin) {
        y = aboveY;
      } else {
        y = Math.max(anchorBottom, wa.y) + gap;
      }
    }
  } else if (cursor) {
    // trayBounds 不可用时，以点击瞬间的鼠标坐标作为图标锚点，正对上方弹出
    x = cursor.x - width / 2;
    const topAnchor = Math.min(cursor.y - 18, wa.y + wa.height);
    const aboveY = topAnchor - height - gap;
    if (aboveY >= wa.y + margin) {
      y = aboveY;
    } else {
      y = Math.max(cursor.y + 18, wa.y) + gap;
    }
  } else {
    // 兜底：无图标/鼠标坐标时（如右键菜单触发），停靠在任务栏对应角落
    if (edge === 'top') {
      x = wa.x + wa.width - width - margin;
      y = wa.y + margin;
    } else if (edge === 'left') {
      x = wa.x + margin;
      y = wa.y + wa.height - height - margin;
    } else {
      x = wa.x + wa.width - width - margin;
      y = wa.y + wa.height - height - margin;
    }
  }

  return clampWindowPositionToWorkArea({ x, y, width, height }, wa, margin);
}

function createTrayBlurGuard(options = {}) {
  const suppressMs = Number.isFinite(Number(options.suppressMs)) ? Math.max(0, Number(options.suppressMs)) : 280;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  let lastBlurHideAt = 0;

  return {
    markBlurHidden() {
      lastBlurHideAt = now();
    },
    shouldSuppressToggleOpen() {
      if (!lastBlurHideAt) return false;
      const elapsed = now() - lastBlurHideAt;
      if (elapsed >= 0 && elapsed <= suppressMs) {
        lastBlurHideAt = 0;
        return true;
      }
      return false;
    },
    reset() {
      lastBlurHideAt = 0;
    },
  };
}

function normalizeTrayMiniAction(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const action = String(raw.action || '').trim();
  if (!action) return null;

  if (SIMPLE_ACTIONS.has(action)) {
    return { action };
  }

  if (action === 'seek') {
    if (Number.isFinite(Number(raw.ratio))) {
      return { action: 'seek', ratio: clamp(raw.ratio, 0, 1) };
    }
    if (Number.isFinite(Number(raw.time))) {
      return { action: 'seek', time: Math.max(0, Number(raw.time)) };
    }
    return null;
  }

  if (action === 'setVolume') {
    if (!Number.isFinite(Number(raw.volume))) return null;
    return { action: 'setVolume', volume: clamp(raw.volume, 0, 1) };
  }

  if (action === 'playQueueIndex') {
    const idx = Number(raw.index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 100000) return null;
    return { action: 'playQueueIndex', index: idx };
  }

  if (action === 'setExpanded') {
    return { action: 'setExpanded', expanded: raw.expanded === true };
  }

  if (action === 'moveBy') {
    const dx = Number(raw.dx);
    const dy = Number(raw.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    return { action: 'moveBy', dx: Math.round(dx), dy: Math.round(dy) };
  }

  return null;
}

function resolveTrayPopoverTopMostLevel(pinned) {
  return pinned === true
    ? TRAY_POPOVER_TOPMOST_LEVEL.pinned
    : TRAY_POPOVER_TOPMOST_LEVEL.unpinned;
}

function shouldReassertTrayPopoverTopMost(state = {}) {
  if (!state || typeof state !== 'object') return false;
  if (state.destroyed === true || state.pinned !== true || state.visible !== true) {
    return false;
  }
  if (state.force === true) return true;
  if (state.isAlwaysOnTop === false) return true;
  if (state.isMinimized === true) return true;
  return false;
}

module.exports = {
  TRAY_POPOVER_SIZE,
  TRAY_POPOVER_TOPMOST_LEVEL,
  detectTaskbarEdge,
  isValidTrayBounds,
  isTrayBoundsOnTaskbar,
  clampWindowPositionToWorkArea,
  computeTrayPopoverBounds,
  createTrayBlurGuard,
  normalizeTrayMiniAction,
  resolveTrayPopoverTopMostLevel,
  shouldReassertTrayPopoverTopMost,
};
