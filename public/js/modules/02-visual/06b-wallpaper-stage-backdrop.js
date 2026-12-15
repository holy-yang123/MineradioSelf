// ============================================================
//  全内嵌零拷贝 GPU 硬件合成壁纸舞台驱动（v3 极致性能版）
//   - 0 次 WebGL gl.texImage2D 拷贝、0 像素 WebGL 背景着色器绘制
//   - 视频/图片直通 Chromium 硬件解码与 GPU Compositor 合成层
//   - 静态纯黑柔雾/暗角/歌词护眼遮罩（平时 0 逐帧计算）
//   - 仅当视差位移 > 0.08px 时更新单次 translate3d，静止时每帧 0 写入
// ============================================================
(function () {
  function clampNum(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  var state = {
    active: false,
    paused: false,
    media: null,
    kind: '',
    mediaWidth: 1920,
    mediaHeight: 1080,
    smartContain: false,
    dimmed: false,
    time: 0,
    parallaxX: 0,
    parallaxY: 0,
    lastAppliedTransform: '',
    lastAppliedBlur: '',
    lastLayerDimmed: false,
    settings: {
      opacity: 1,
      positionX: 0,
      positionY: 0,
      scale: 1.0,
      stageBlend: 0.38,
      lyricGuard: 0.22,
      depth3d: 0.28,
      softBlur: 0.0,
      ambientMotion: false
    }
  };

  function getLayer() {
    return typeof document !== 'undefined' ? document.getElementById('wallpaper-engine-layer') : null;
  }

  function refreshMediaMetrics() {
    if (!state.media) return;
    var isVideo = state.kind === 'video';
    var w = isVideo
      ? (Number(state.media.videoWidth) || state.mediaWidth || 1920)
      : (Number(state.media.naturalWidth) || Number(state.media.width) || state.mediaWidth || 1920);
    var h = isVideo
      ? (Number(state.media.videoHeight) || state.mediaHeight || 1080)
      : (Number(state.media.naturalHeight) || Number(state.media.height) || state.mediaHeight || 1080);
    state.mediaWidth = Math.max(1, w);
    state.mediaHeight = Math.max(1, h);

    var viewW = Math.max(1, window.innerWidth || 1280);
    var viewH = Math.max(1, window.innerHeight || 720);
    var viewAspect = viewW / viewH;
    var mediaAspect = state.mediaWidth / state.mediaHeight;
    var ratioGap = Math.max(viewAspect / mediaAspect, mediaAspect / viewAspect);
    var nextSmartContain = ratioGap > 1.24 && state.settings.scale <= 1.04;
    state.smartContain = nextSmartContain;

    var layer = getLayer();
    if (layer) {
      layer.classList.toggle('smart-contain', nextSmartContain);
    }
  }

  function applyStaticLayerVars() {
    var layer = getLayer();
    if (!layer) return;
    var s = state.settings;
    layer.style.setProperty('--wallpaper-engine-visual-opacity', s.opacity.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-stage-blend', s.stageBlend.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-lyric-guard', s.lyricGuard.toFixed(3));
    // 仅在柔焦 > 0.005 时启用 blur，默认完全不设 CSS filter（零离屏合成开销）
    var blurValue = s.softBlur > 0.005 ? ('blur(' + (s.softBlur * 12).toFixed(1) + 'px)') : 'none';
    if (blurValue !== state.lastAppliedBlur) {
      state.lastAppliedBlur = blurValue;
      layer.style.setProperty('--wallpaper-engine-media-filter', blurValue);
    }
  }

  function applyMediaTransform(force, contextWidth, contextHeight) {
    if (!state.media) return;
    var s = state.settings;
    var viewW = Math.max(1, Number(contextWidth) || window.innerWidth || 1280);
    var viewH = Math.max(1, Number(contextHeight) || window.innerHeight || 720);
    var ambient = s.ambientMotion && !state.paused ? 1 : 0;

    var breathScale = ambient ? (1 + 0.012 * Math.sin(state.time * 0.36)) : 1;
    var breathPxX = ambient ? (0.006 * viewW * Math.sin(state.time * 0.21)) : 0;
    var breathPxY = ambient ? (0.004 * viewH * Math.cos(state.time * 0.27)) : 0;

    var overscan = state.smartContain ? 1.0 : (1.0 + s.depth3d * 0.026 + ambient * 0.014);
    var appliedScale = Math.max(s.scale, overscan) * breathScale;

    var tx = (s.positionX * 0.34 * viewW) + (state.parallaxX * 0.022 * s.depth3d * viewW) + breathPxX;
    var ty = (s.positionY * 0.34 * viewH) + (state.parallaxY * 0.022 * s.depth3d * viewH) + breathPxY;

    // 量化到 0.2px，彻底避免静止或微抖时每帧触发 DOM 样式写入
    var qx = Math.round(tx * 5) / 5;
    var qy = Math.round(ty * 5) / 5;
    var qs = Math.round(appliedScale * 2000) / 2000;
    var nextTransform = 'translate3d(' + qx + 'px,' + qy + 'px,0) scale(' + qs + ')';
    if (!force && nextTransform === state.lastAppliedTransform) return;
    state.lastAppliedTransform = nextTransform;
    state.media.style.transform = nextTransform;
  }

  function setSettings(next) {
    if (!next || typeof next !== 'object') return;
    if (next.opacity !== undefined) state.settings.opacity = clampNum(next.opacity, 0.15, 1, 1);
    if (next.positionX !== undefined) state.settings.positionX = clampNum(next.positionX, -0.5, 0.5, 0);
    if (next.positionY !== undefined) state.settings.positionY = clampNum(next.positionY, -0.5, 0.5, 0);
    if (next.scale !== undefined) state.settings.scale = clampNum(next.scale, 1, 1.6, 1.0);
    if (next.stageBlend !== undefined) state.settings.stageBlend = clampNum(next.stageBlend, 0, 1, 0.38);
    if (next.lyricGuard !== undefined) state.settings.lyricGuard = clampNum(next.lyricGuard, 0, 1, 0.22);
    if (next.depth3d !== undefined) state.settings.depth3d = clampNum(next.depth3d, 0, 1, 0.28);
    if (next.softBlur !== undefined) state.settings.softBlur = clampNum(next.softBlur, 0, 1, 0.0);
    if (next.ambientMotion !== undefined) state.settings.ambientMotion = next.ambientMotion === true;
    applyStaticLayerVars();
    if (state.active) {
      refreshMediaMetrics();
      applyMediaTransform(true);
    }
  }

  function setMediaSource(element, options) {
    options = options && typeof options === 'object' ? options : {};
    if (!element) {
      clear(options.immediate === true);
      return false;
    }
    var isVideo = String(element.tagName || '').toUpperCase() === 'VIDEO';
    state.media = element;
    state.kind = isVideo ? 'video' : 'image';
    state.active = true;
    state.lastAppliedTransform = '';
    if (options.ambientMotion !== undefined) {
      state.settings.ambientMotion = options.ambientMotion === true;
    } else {
      state.settings.ambientMotion = !isVideo;
    }
    applyStaticLayerVars();
    refreshMediaMetrics();
    applyMediaTransform(true);
    return true;
  }

  function clear() {
    if (state.media) {
      try { state.media.style.removeProperty('transform'); } catch (e) { }
    }
    state.active = false;
    state.media = null;
    state.kind = '';
    state.smartContain = false;
    state.dimmed = false;
    state.lastAppliedTransform = '';
    state.lastLayerDimmed = false;
    var layer = getLayer();
    if (layer) {
      layer.classList.remove('smart-contain', 'stage-dimmed');
    }
  }

  function setPaused(paused) {
    state.paused = paused === true;
  }

  function handleResize() {
    if (!state.active) return;
    refreshMediaMetrics();
    applyMediaTransform(true);
  }

  function update(dt, context) {
    if (!state.active || state.paused || !state.media) return;

    // 歌单架 / 主页打开时仅切换一次轻量 class（纯 GPU opacity 过渡）
    var nextDimmed = !!(context && context.dimmed === true);
    if (nextDimmed !== state.lastLayerDimmed) {
      state.lastLayerDimmed = nextDimmed;
      state.dimmed = nextDimmed;
      var layer = getLayer();
      if (layer) layer.classList.toggle('stage-dimmed', nextDimmed);
    }

    var needParallax = state.settings.depth3d > 0.005;
    var needAmbient = state.settings.ambientMotion === true;
    if (!needParallax && !needAmbient) return;

    var safeDt = Math.min(0.1, Math.max(0.001, Number(dt) || 0.016));
    if (needAmbient) state.time += safeDt;

    if (needParallax) {
      var camTheta = context && Number.isFinite(Number(context.orbitTheta)) ? Number(context.orbitTheta) : 0;
      var camPhi = context && Number.isFinite(Number(context.orbitPhi)) ? Number(context.orbitPhi) : 0;
      var pointerX = context && Number.isFinite(Number(context.mouseX)) ? Number(context.mouseX) : 0;
      var pointerY = context && Number.isFinite(Number(context.mouseY)) ? Number(context.mouseY) : 0;
      var targetPx = clampNum(camTheta * 0.36 + pointerX * 0.14, -1.0, 1.0, 0);
      var targetPy = clampNum((camPhi - 0.08) * 0.40 + pointerY * 0.12, -0.85, 0.85, 0);
      var dx = targetPx - state.parallaxX;
      var dy = targetPy - state.parallaxY;
      if (Math.abs(dx) > 0.0015 || Math.abs(dy) > 0.0015) {
        var ease = Math.min(1, safeDt * 5.2);
        state.parallaxX += dx * ease;
        state.parallaxY += dy * ease;
      } else if (!needAmbient) {
        return;
      }
    }

    applyMediaTransform(false, context && context.width, context && context.height);
  }

  function isActive() {
    return state.active === true;
  }

  function getState() {
    return {
      mode: 'gpu-zero-copy-compositor',
      active: state.active,
      kind: state.kind,
      paused: state.paused,
      smartContain: state.smartContain,
      dimmed: state.dimmed,
      settings: Object.assign({}, state.settings)
    };
  }

  window.MineradioWallpaperBackdrop = {
    init: function () { return true; },
    setMediaSource: setMediaSource,
    setSettings: setSettings,
    setPaused: setPaused,
    handleResize: handleResize,
    update: update,
    clear: clear,
    isActive: isActive,
    getState: getState
  };
})();
