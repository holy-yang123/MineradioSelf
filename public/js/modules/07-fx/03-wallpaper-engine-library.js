// ============================================================
//  Wallpaper Engine 全内嵌 3D 舞台幕布控制器
//   - Video / Image：原生直读 mineradio-wallpaper:// 零外挂窗口
//   - Scene（.pkg/.pak）：默认秒开 3D 动效预览；支持按需录制 10s 本地循环视频
//   - 统一经由 window.MineradioWallpaperBackdrop 单 Pass 沉浸融合渲染
//   - 零外部 DWM 贴背窗口、零常驻 60fps 玻璃录屏、零四周穿帮
// ============================================================
var WALLPAPER_ENGINE_SELECTION_STORE_KEY = 'mineradio-wallpaper-engine-selection-v1';
var WALLPAPER_ENGINE_HIDDEN_STORE_KEY = 'mineradio-wallpaper-engine-hidden-v1';
var WALLPAPER_ENGINE_FAVORITE_STORE_KEY = 'mineradio-wallpaper-engine-favorites-v1';
var WALLPAPER_ENGINE_RENDER_BATCH = 240;
var WALLPAPER_ENGINE_PREPARED_STREAM_TTL_MS = 15000;
var WALLPAPER_ENGINE_RECORD_DURATION_MS = 8000;
var WALLPAPER_ENGINE_RECORD_FPS_H264 = 60;
var WALLPAPER_ENGINE_RECORD_FPS_FALLBACK = 30;
var WALLPAPER_ENGINE_RECORD_BITRATE_H264 = 12000000;
var WALLPAPER_ENGINE_RECORD_BITRATE_FALLBACK = 10000000;
var WALLPAPER_ENGINE_RECORD_FPS = 60;
var wallpaperEngineAutoRecordSkippedIds = new Set();

var WALLPAPER_ENGINE_STAGE_PRESETS = {
  immersive: {
    label: '沉浸融合',
    opacity: 1,
    scale: 1.0,
    stageBlend: 0.38,
    lyricGuard: 0.22,
    depth3d: 0.28,
    softBlur: 0.0
  },
  vivid: {
    label: '清晰原画',
    opacity: 1,
    scale: 1.0,
    stageBlend: 0.14,
    lyricGuard: 0.08,
    depth3d: 0.12,
    softBlur: 0.0
  },
  cinema: {
    label: '影院深境',
    opacity: 0.96,
    scale: 1.0,
    stageBlend: 0.62,
    lyricGuard: 0.48,
    depth3d: 0.42,
    softBlur: 0.18
  }
};

var wallpaperEngineProjects = [];
var wallpaperEngineLibrarySnapshot = null;
var wallpaperEngineMediaToken = '';
var wallpaperEngineLibraryBusy = false;
var wallpaperEngineLayerToken = 0;
var wallpaperEnginePreviewObserver = null;
var wallpaperEngineSearchRenderTimer = 0;
var wallpaperEnginePreviewScrollTimer = 0;
var wallpaperEngineVideoRetryTimer = 0;
var wallpaperEngineRenderLimit = WALLPAPER_ENGINE_RENDER_BATCH;
var wallpaperEngineRuntimeError = '';
var wallpaperEngineProjectDetailsId = '';
var wallpaperEnginePreparedCaptureStreams = new Map();

var wallpaperEngineLoopRecordState = {
  active: false,
  id: '',
  title: '',
  sessionId: '',
  stream: null,
  recorder: null,
  chunks: [],
  timer: 0,
  progressTimer: 0,
  startedAt: 0,
  progress: 0,
  canceling: false
};

function clampWallpaperEngineNumber(value, min, max, fallback) {
  var n = Number(value);
  if (!isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function readWallpaperEngineIdSet(key) {
  try {
    var raw = JSON.parse(localStorage.getItem(key) || '[]');
    return new Set((Array.isArray(raw) ? raw : []).map(String).filter(function (id) {
      return /^[a-f0-9]{24}$/i.test(id);
    }));
  } catch (e) {
    return new Set();
  }
}

var hiddenWallpaperEngineIds = readWallpaperEngineIdSet(WALLPAPER_ENGINE_HIDDEN_STORE_KEY);
var favoriteWallpaperEngineIds = readWallpaperEngineIdSet(WALLPAPER_ENGINE_FAVORITE_STORE_KEY);

function saveWallpaperEngineIdSet(key, values) {
  try { localStorage.setItem(key, JSON.stringify(Array.from(values))); } catch (e) { }
}

function normalizeWallpaperEngineSelection(value) {
  value = value && typeof value === 'object' ? value : {};
  var id = String(value.id || '').replace(/[^a-f0-9]/gi, '').slice(0, 24);
  var rawPreset = String(value.visualPreset || 'immersive');
  var preset = (rawPreset === 'vivid' || rawPreset === 'cinema' || rawPreset === 'custom')
    ? rawPreset : 'immersive';
  var rawKind = String(value.kind || 'preview');
  // 旧存档里的 kind === 'engine' 自动无缝迁移到全内嵌模式（有缓存循环则走 loop，否则走 preview 3D 动效）
  var kind = (rawKind === 'media' || rawKind === 'loop' || rawKind === 'preview') ? rawKind : 'preview';
  var storedVersion = Number(value.version) || 1;
  var migrateV3 = storedVersion < 3;
  var defaultPreset = WALLPAPER_ENGINE_STAGE_PRESETS[preset] || WALLPAPER_ENGINE_STAGE_PRESETS.immersive;
  return {
    version: 3,
    active: value.active === true && id.length === 24,
    id: id,
    title: String(value.title || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160),
    kind: kind,
    mediaType: value.mediaType === 'video' ? 'video' : 'image',
    mediaAnimated: value.mediaAnimated === true,
    projectType: String(value.projectType || 'unknown').slice(0, 32),
    hasPreview: value.hasPreview === true,
    previewAnimated: value.previewAnimated === true,
    hasRecordedLoop: value.hasRecordedLoop === true,
    recordedLoopUpdatedAt: Math.max(0, Number(value.recordedLoopUpdatedAt) || 0),
    visualPreset: preset,
    visualOpacity: clampWallpaperEngineNumber(migrateV3 ? defaultPreset.opacity : value.visualOpacity, 0.15, 1, 1),
    visualPositionX: clampWallpaperEngineNumber(value.visualPositionX, -0.5, 0.5, 0),
    visualPositionY: clampWallpaperEngineNumber(value.visualPositionY, -0.5, 0.5, 0),
    visualScale: clampWallpaperEngineNumber(migrateV3 ? 1.0 : value.visualScale, 1, 1.6, 1.0),
    visualStageBlend: clampWallpaperEngineNumber(migrateV3 ? defaultPreset.stageBlend : value.visualStageBlend, 0, 1, 0.38),
    visualLyricGuard: clampWallpaperEngineNumber(migrateV3 ? defaultPreset.lyricGuard : value.visualLyricGuard, 0, 1, 0.22),
    visualDepth3d: clampWallpaperEngineNumber(migrateV3 ? defaultPreset.depth3d : value.visualDepth3d, 0, 1, 0.28),
    visualSoftBlur: clampWallpaperEngineNumber(migrateV3 ? defaultPreset.softBlur : value.visualSoftBlur, 0, 1, 0.0),
    updatedAt: Math.max(0, Number(value.updatedAt) || 0)
  };
}

function readWallpaperEngineSelection() {
  try {
    return normalizeWallpaperEngineSelection(JSON.parse(localStorage.getItem(WALLPAPER_ENGINE_SELECTION_STORE_KEY) || '{}'));
  } catch (e) {
    return normalizeWallpaperEngineSelection({});
  }
}

var wallpaperEngineSelection = readWallpaperEngineSelection();

function saveWallpaperEngineSelection() {
  try {
    localStorage.setItem(
      WALLPAPER_ENGINE_SELECTION_STORE_KEY,
      JSON.stringify(normalizeWallpaperEngineSelection(wallpaperEngineSelection))
    );
  } catch (e) { }
}

function wallpaperEngineDesktopApi() {
  try {
    if (typeof getDesktopWindowApi === 'function') return getDesktopWindowApi();
    return window.desktopWindow || null;
  } catch (e) {
    return null;
  }
}

function wallpaperEngineVisualSettings() {
  return {
    opacity: clampWallpaperEngineNumber(wallpaperEngineSelection.visualOpacity, 0.15, 1, 1),
    positionX: clampWallpaperEngineNumber(wallpaperEngineSelection.visualPositionX, -0.5, 0.5, 0),
    positionY: clampWallpaperEngineNumber(wallpaperEngineSelection.visualPositionY, -0.5, 0.5, 0),
    scale: clampWallpaperEngineNumber(wallpaperEngineSelection.visualScale, 1, 1.6, 1.0),
    stageBlend: clampWallpaperEngineNumber(wallpaperEngineSelection.visualStageBlend, 0, 1, 0.38),
    lyricGuard: clampWallpaperEngineNumber(wallpaperEngineSelection.visualLyricGuard, 0, 1, 0.22),
    depth3d: clampWallpaperEngineNumber(wallpaperEngineSelection.visualDepth3d, 0, 1, 0.28),
    softBlur: clampWallpaperEngineNumber(wallpaperEngineSelection.visualSoftBlur, 0, 1, 0.0)
  };
}

function syncWallpaperEngineVisualControls() {
  var settings = wallpaperEngineVisualSettings();
  var controls = [
    ['wallpaper-engine-stage-blend', settings.stageBlend, Math.round(settings.stageBlend * 100) + '%'],
    ['wallpaper-engine-lyric-guard', settings.lyricGuard, Math.round(settings.lyricGuard * 100) + '%'],
    ['wallpaper-engine-depth3d', settings.depth3d, Math.round(settings.depth3d * 100) + '%'],
    ['wallpaper-engine-soft-blur', settings.softBlur, Math.round(settings.softBlur * 100) + '%'],
    ['wallpaper-engine-opacity', settings.opacity, Math.round(settings.opacity * 100) + '%'],
    ['wallpaper-engine-position-x', settings.positionX * 100, Math.round(settings.positionX * 100) + '%'],
    ['wallpaper-engine-position-y', settings.positionY * 100, Math.round(settings.positionY * 100) + '%'],
    ['wallpaper-engine-scale', settings.scale, settings.scale.toFixed(2) + '×']
  ];
  controls.forEach(function (entry) {
    var input = document.getElementById(entry[0]);
    if (!input) return;
    input.value = String(entry[1]);
    var output = input.parentElement && input.parentElement.querySelector('output');
    if (output) output.textContent = entry[2];
  });
  var preset = String(wallpaperEngineSelection.visualPreset || 'immersive');
  document.querySelectorAll('[data-we-stage-preset]').forEach(function (btn) {
    var active = btn.getAttribute('data-we-stage-preset') === preset;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function applyWallpaperEngineVisualSettings() {
  var settings = wallpaperEngineVisualSettings();
  var layer = document.getElementById('wallpaper-engine-layer');
  if (layer) {
    layer.style.setProperty('--wallpaper-engine-visual-opacity', settings.opacity.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-visual-position-x', (settings.positionX * 100).toFixed(2) + '%');
    layer.style.setProperty('--wallpaper-engine-visual-position-y', (settings.positionY * 100).toFixed(2) + '%');
    layer.style.setProperty('--wallpaper-engine-visual-scale', settings.scale.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-stage-blend', settings.stageBlend.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-lyric-guard', settings.lyricGuard.toFixed(3));
    layer.style.setProperty('--wallpaper-engine-soft-blur', (settings.softBlur * 14).toFixed(2) + 'px');
  }
  if (window.MineradioWallpaperBackdrop && typeof window.MineradioWallpaperBackdrop.setSettings === 'function') {
    window.MineradioWallpaperBackdrop.setSettings(settings);
  }
  syncWallpaperEngineVisualControls();
}

function applyWallpaperEngineStagePreset(presetKey) {
  var preset = WALLPAPER_ENGINE_STAGE_PRESETS[presetKey];
  if (!preset) return;
  wallpaperEngineSelection.visualPreset = presetKey;
  wallpaperEngineSelection.visualOpacity = preset.opacity;
  wallpaperEngineSelection.visualScale = preset.scale;
  wallpaperEngineSelection.visualStageBlend = preset.stageBlend;
  wallpaperEngineSelection.visualLyricGuard = preset.lyricGuard;
  wallpaperEngineSelection.visualDepth3d = preset.depth3d;
  wallpaperEngineSelection.visualSoftBlur = preset.softBlur;
  saveWallpaperEngineSelection();
  applyWallpaperEngineVisualSettings();
  if (typeof showToast === 'function') showToast('壁纸融合模式：' + preset.label);
}

function setWallpaperEngineVisualSetting(name, rawValue) {
  var value = Number(rawValue);
  if (!Number.isFinite(value)) return;
  if (name === 'opacity') wallpaperEngineSelection.visualOpacity = clampWallpaperEngineNumber(value, 0.15, 1, 1);
  else if (name === 'positionX') wallpaperEngineSelection.visualPositionX = clampWallpaperEngineNumber(value / 100, -0.5, 0.5, 0);
  else if (name === 'positionY') wallpaperEngineSelection.visualPositionY = clampWallpaperEngineNumber(value / 100, -0.5, 0.5, 0);
  else if (name === 'scale') wallpaperEngineSelection.visualScale = clampWallpaperEngineNumber(value, 1, 1.6, 1.08);
  else if (name === 'stageBlend') {
    wallpaperEngineSelection.visualStageBlend = clampWallpaperEngineNumber(value, 0, 1, 0.65);
    wallpaperEngineSelection.visualPreset = 'custom';
  } else if (name === 'lyricGuard') {
    wallpaperEngineSelection.visualLyricGuard = clampWallpaperEngineNumber(value, 0, 1, 0.65);
    wallpaperEngineSelection.visualPreset = 'custom';
  } else if (name === 'depth3d') {
    wallpaperEngineSelection.visualDepth3d = clampWallpaperEngineNumber(value, 0, 1, 0.55);
    wallpaperEngineSelection.visualPreset = 'custom';
  } else if (name === 'softBlur') {
    wallpaperEngineSelection.visualSoftBlur = clampWallpaperEngineNumber(value, 0, 1, 0.12);
    wallpaperEngineSelection.visualPreset = 'custom';
  } else return;
  saveWallpaperEngineSelection();
  applyWallpaperEngineVisualSettings();
}

function normalizeWallpaperEngineProject(item) {
  item = item && typeof item === 'object' ? item : {};
  var id = String(item.id || '').replace(/[^a-f0-9]/gi, '').slice(0, 24);
  if (id.length !== 24) return null;
  var projectType = String(item.projectType || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'unknown';
  var mediaType = item.mediaType === 'video' ? 'video' : (item.mediaType === 'image' ? 'image' : '');
  return {
    id: id,
    title: String(item.title || 'Wallpaper Engine').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Wallpaper Engine',
    projectType: projectType,
    mediaType: mediaType,
    mediaAnimated: item.mediaAnimated === true,
    playable: item.playable === true && !!mediaType,
    enginePlayable: item.enginePlayable === true && projectType === 'scene',
    hasRecordedLoop: item.hasRecordedLoop === true,
    recordedLoopUpdatedAt: Math.max(0, Number(item.recordedLoopUpdatedAt) || 0),
    previewOnly: item.previewOnly === true || (item.playable !== true && item.enginePlayable !== true),
    hasPreview: item.hasPreview === true,
    previewAnimated: item.previewAnimated === true,
    source: String(item.source || '').slice(0, 32),
    sourceLabel: String(item.sourceLabel || '本地项目').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80),
    workshopId: String(item.workshopId || '').replace(/\D/g, '').slice(0, 32),
    propertyCount: Math.max(0, Math.min(256, Number(item.propertyCount) || 0)),
    audioPropertyCount: Math.max(0, Math.min(256, Number(item.audioPropertyCount) || 0)),
    mutedAudioPropertyCount: Math.max(0, Math.min(256, Number(item.mutedAudioPropertyCount) || 0)),
    updatedAt: Math.max(0, Number(item.updatedAt) || 0),
    safetyMode: item.playable ? 'direct-media' : (item.hasRecordedLoop ? 'recorded-loop' : 'stage-preview')
  };
}

function wallpaperEngineProjectById(id) {
  id = String(id || '');
  for (var i = 0; i < wallpaperEngineProjects.length; i++) {
    if (wallpaperEngineProjects[i].id === id) return wallpaperEngineProjects[i];
  }
  return null;
}

function wallpaperEngineMediaUrl(item, kind) {
  item = item || {};
  var route = kind === 'media' ? 'media' : (kind === 'loop' ? 'loop' : 'preview');
  var version = route === 'loop' ? (item.recordedLoopUpdatedAt || Date.now()) : (item.updatedAt || 0);
  return 'mineradio-wallpaper://' + route + '/' + encodeURIComponent(item.id || '') +
    '?v=' + encodeURIComponent(String(version)) +
    '&token=' + encodeURIComponent(wallpaperEngineMediaToken);
}

function wallpaperEngineProjectLabel(item) {
  item = item || {};
  if (item.playable && item.mediaType === 'video') return 'Video · 3D 舞台直出';
  if (item.playable && item.mediaType === 'image') return '图片 · 3D 呼吸动效';
  if (item.hasRecordedLoop) return 'Scene · 已缓存动态循环';
  if (item.projectType === 'scene' && item.enginePlayable) return 'Scene · 3D 动效预览（可录制循环）';
  if (item.projectType === 'scene') return 'Scene · 3D 动效预览';
  if (item.projectType === 'web') return 'Web · 3D 动效预览';
  if (item.projectType === 'application') return 'Application · 3D 动效预览';
  return '本地项目 · 3D 动效预览';
}

function syncWallpaperEngineLoopActionBar() {
  var bar = document.getElementById('wallpaper-engine-loop-bar');
  var label = document.getElementById('wallpaper-engine-loop-status');
  var recordBtn = document.getElementById('wallpaper-engine-record-loop-btn');
  var deleteBtn = document.getElementById('wallpaper-engine-delete-loop-btn');
  if (!bar) return;

  var recording = wallpaperEngineLoopRecordState.active;
  var selected = wallpaperEngineSelection.active ? wallpaperEngineProjectById(wallpaperEngineSelection.id) : null;
  var isScene = !!(selected && selected.enginePlayable);
  var visible = recording || isScene;
  bar.style.display = visible ? 'flex' : 'none';
  if (!visible) return;

  if (recording) {
    if (label) {
      label.textContent = wallpaperEngineLoopRecordState.canceling
        ? '正在停止录制并关闭临时 WE 窗口…'
        : ('正在录制动态循环 ' + Math.round(wallpaperEngineLoopRecordState.progress * 100) + '%（录完自动关闭 WE）');
    }
    if (recordBtn) {
      recordBtn.textContent = '取消录制';
      recordBtn.disabled = wallpaperEngineLoopRecordState.canceling;
    }
    if (deleteBtn) deleteBtn.style.display = 'none';
    return;
  }

  if (selected && selected.hasRecordedLoop) {
    if (label) label.textContent = '已使用本地缓存动态循环（零外挂窗口）';
    if (recordBtn) {
      recordBtn.textContent = '重新录制 (10s)';
      recordBtn.disabled = false;
    }
    if (deleteBtn) {
      deleteBtn.style.display = '';
      deleteBtn.disabled = false;
    }
  } else {
    if (label) label.textContent = '当前为 3D 动效预览，可录成 10 秒本地循环动态壁纸';
    if (recordBtn) {
      recordBtn.textContent = '录制动态循环 (10s)';
      recordBtn.disabled = false;
    }
    if (deleteBtn) deleteBtn.style.display = 'none';
  }
}

function updateWallpaperEngineEntryUi(message) {
  var value = document.getElementById('wallpaper-engine-value');
  var restore = document.getElementById('wallpaper-engine-restore-btn');
  var controlsWrap = document.getElementById('wallpaper-engine-stage-controls');
  var active = !!wallpaperEngineSelection.active;
  if (value) {
    if (message) value.textContent = message;
    else if (wallpaperEngineLoopRecordState.active) {
      value.textContent = '正在录制「' + (wallpaperEngineLoopRecordState.title || 'Scene') + '」动态循环…';
    } else if (active && wallpaperEngineRuntimeError) {
      value.textContent = wallpaperEngineRuntimeError + ' · 已显示原背景';
    } else if (active && wallpaperEngineSelection.kind === 'loop') {
      value.textContent = (wallpaperEngineSelection.title || '已选择') + ' · 3D 舞台动态循环';
    } else if (active && wallpaperEngineSelection.kind === 'media' && wallpaperEngineSelection.mediaType === 'video') {
      value.textContent = (wallpaperEngineSelection.title || '已选择') + ' · 3D 舞台视频直出';
    } else if (active) {
      value.textContent = (wallpaperEngineSelection.title || '已选择') + ' · 3D 舞台动效融合';
    } else {
      value.textContent = '未启用 · 原背景保留';
    }
  }
  if (restore) restore.disabled = !active;
  if (controlsWrap) controlsWrap.classList.toggle('active', active);
  syncWallpaperEngineLoopActionBar();
}

function cancelWallpaperEngineVideoRetry() {
  if (wallpaperEngineVideoRetryTimer) clearTimeout(wallpaperEngineVideoRetryTimer);
  wallpaperEngineVideoRetryTimer = 0;
}

function stopWallpaperEngineMediaStream(stream) {
  if (!stream || !stream.getTracks) return;
  stream.getTracks().forEach(function (track) {
    try { track.stop(); } catch (e) { }
  });
}

function stopWallpaperEnginePreparedCaptureStreams(sessionId) {
  var expected = String(sessionId || '');
  wallpaperEnginePreparedCaptureStreams.forEach(function (entry, id) {
    if (expected && id !== expected) return;
    if (entry && entry.timer) clearTimeout(entry.timer);
    stopWallpaperEngineMediaStream(entry && entry.stream);
    wallpaperEnginePreparedCaptureStreams.delete(id);
  });
}

function storeWallpaperEnginePreparedCaptureStream(sessionId, stream) {
  sessionId = String(sessionId || '');
  stopWallpaperEnginePreparedCaptureStreams(sessionId);
  var entry = { stream: stream, timer: 0 };
  entry.timer = setTimeout(function () {
    if (wallpaperEnginePreparedCaptureStreams.get(sessionId) !== entry) return;
    wallpaperEnginePreparedCaptureStreams.delete(sessionId);
    stopWallpaperEngineMediaStream(stream);
  }, WALLPAPER_ENGINE_PREPARED_STREAM_TTL_MS);
  wallpaperEnginePreparedCaptureStreams.set(sessionId, entry);
}

function takeWallpaperEnginePreparedCaptureStream(sessionId) {
  sessionId = String(sessionId || '');
  var entry = wallpaperEnginePreparedCaptureStreams.get(sessionId);
  if (!entry) return null;
  wallpaperEnginePreparedCaptureStreams.delete(sessionId);
  if (entry.timer) clearTimeout(entry.timer);
  return entry.stream || null;
}

async function hardenWallpaperEngineCaptureStream(stream) {
  if (!stream) return stream;
  var audioTracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
  audioTracks.forEach(function (track) {
    try { if (stream.removeTrack) stream.removeTrack(track); } catch (e) { }
    try { track.stop(); } catch (e2) { }
  });
  var tracks = stream.getVideoTracks ? stream.getVideoTracks() : [];
  var cursorResults = await Promise.all(tracks.map(function (track) {
    if (!track || typeof track.applyConstraints !== 'function') return Promise.resolve(false);
    return Promise.resolve(track.applyConstraints({ cursor: 'never' })).then(function () {
      try {
        var settings = typeof track.getSettings === 'function' ? track.getSettings() : null;
        if (!settings || settings.cursor !== 'never') return false;
      } catch (e3) { return false; }
      return true;
    }).catch(function () { return false; });
  }));
  try {
    stream.__mineradioCursorSuppressed = !!tracks.length && cursorResults.every(function (v) { return v === true; });
  } catch (e4) { }
  return stream;
}

// 仅用于按需离线录制 Scene 10 秒循环；严格强制 sourceIdOnly 避免 Win10 display-capture 黄框。
async function openWallpaperEngineCaptureStream(sessionId, fps, sourceId, options) {
  if (!navigator.mediaDevices || !/^[a-f0-9]{24}$/i.test(String(sessionId || ''))) {
    throw new Error('WALLPAPER_CAPTURE_UNSUPPORTED');
  }
  options = options && typeof options === 'object' ? options : {};
  sourceId = String(sourceId || '');
  var maxFrameRate = Math.max(24, Math.min(60, Math.round(Number(fps) || WALLPAPER_ENGINE_RECORD_FPS)));
  var diagnostics = {
    sessionId: String(sessionId || ''),
    sourceId: sourceId,
    maxFrameRate: maxFrameRate,
    attempts: [],
    selectedPath: '',
    purpose: 'record-loop',
    sourceIdOnly: options.sourceIdOnly === true,
    trustedCursorFreeSurface: options.trustedCursorFreeSurface === true
  };
  try { window.__mineradioWallpaperEngineCaptureDiagnostics = diagnostics; } catch (e) { }

  if (options.sourceIdOnly === true) {
    diagnostics.attempts.push({ path: 'display-media-disabled', ok: false, error: 'DISPLAY_MEDIA_FALLBACK_DISABLED' });
  }

  var sourceError = null;
  if (/^window:\d+:\d+$/.test(sourceId) && typeof navigator.mediaDevices.getUserMedia === 'function') {
    try {
      var sourceStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          cursor: { exact: 'never' },
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxFrameRate: maxFrameRate
          }
        }
      });
      if (sourceStream && sourceStream.getVideoTracks && sourceStream.getVideoTracks().length) {
        var hardened = await hardenWallpaperEngineCaptureStream(sourceStream);
        if (hardened.__mineradioCursorSuppressed || options.trustedCursorFreeSurface === true) {
          diagnostics.selectedPath = 'source-id-media';
          return hardened;
        }
        stopWallpaperEngineMediaStream(hardened);
        sourceError = new Error('WALLPAPER_CAPTURE_CURSOR_SUPPRESSION_UNVERIFIED');
      } else {
        stopWallpaperEngineMediaStream(sourceStream);
        throw new Error('WALLPAPER_CAPTURE_STREAM_EMPTY');
      }
    } catch (error) {
      sourceError = error;
    }
  }
  throw new Error('WALLPAPER_CAPTURE_FAILED: ' + String(sourceError && (sourceError.message || sourceError.name) || 'source-id-media unavailable'));
}

window.__mineradioPrepareWallpaperEngineCapture = async function (sessionId, fps, sourceId, options) {
  sessionId = String(sessionId || '');
  options = options && typeof options === 'object' ? options : {};
  if (!/^[a-f0-9]{24}$/i.test(sessionId)) return { ok: false, error: 'WALLPAPER_ENGINE_SESSION_INVALID' };
  try {
    var stream = await openWallpaperEngineCaptureStream(sessionId, fps, sourceId, {
      sourceIdOnly: true,
      purpose: 'record-loop',
      trustedCursorFreeSurface: options.trustedCursorFreeSurface === true
    });
    storeWallpaperEnginePreparedCaptureStream(sessionId, stream);
    return { ok: true };
  } catch (error) {
    stopWallpaperEnginePreparedCaptureStreams(sessionId);
    return {
      ok: false,
      error: String(error && (error.message || error.name) || error || 'WALLPAPER_CAPTURE_PREPARE_FAILED').slice(0, 500)
    };
  }
};

function clearWallpaperEngineLayerMedia(immediateBackdropClear) {
  cancelWallpaperEngineVideoRetry();
  var layer = document.getElementById('wallpaper-engine-layer');
  var image = document.getElementById('wallpaper-engine-image');
  var video = document.getElementById('wallpaper-engine-video');
  if (layer) layer.classList.remove('ready', 'image-ready', 'video-ready', 'dom-fallback');
  if (image) {
    image.onload = null;
    image.onerror = null;
    image.removeAttribute('src');
  }
  if (video) {
    video.onloadeddata = null;
    video.onerror = null;
    try { video.pause(); } catch (e) { }
    if (video.srcObject) {
      try { video.srcObject = null; } catch (e2) { }
    }
    video.removeAttribute('poster');
    video.removeAttribute('src');
    try { video.load(); } catch (e3) { }
  }
  if (window.MineradioWallpaperBackdrop && typeof window.MineradioWallpaperBackdrop.clear === 'function') {
    window.MineradioWallpaperBackdrop.clear(immediateBackdropClear === true);
  }
}

function restoreOriginalBackgroundAfterWallpaperEngine() {
  document.body.classList.remove('wallpaper-engine-active', 'wallpaper-engine-stage-active');
  try {
    if (typeof applyCustomBackground === 'function') applyCustomBackground();
  } catch (e) { }
}

function suspendOriginalBackgroundForWallpaperEngine() {
  var video = document.getElementById('custom-bg-video');
  if (video) {
    try { video.pause(); } catch (e) { }
  }
}

function wallpaperEngineLayerReady(mode, element, options, token) {
  if (token !== wallpaperEngineLayerToken || !wallpaperEngineSelection.active) return;
  options = options && typeof options === 'object' ? options : {};
  var layer = document.getElementById('wallpaper-engine-layer');
  if (window.MineradioWallpaperBackdrop
    && typeof window.MineradioWallpaperBackdrop.setMediaSource === 'function'
    && element) {
    window.MineradioWallpaperBackdrop.setMediaSource(element, {
      ambientMotion: options.ambientMotion === true
    });
  }

  document.body.classList.add('wallpaper-engine-active', 'wallpaper-engine-stage-active');
  if (layer) {
    layer.classList.remove('dom-fallback');
    layer.classList.add('ready');
    layer.classList.toggle('video-ready', mode === 'video');
    layer.classList.toggle('image-ready', mode !== 'video');
  }
  if (mode === 'video') {
    var staleImage = document.getElementById('wallpaper-engine-image');
    if (staleImage) {
      staleImage.onload = null;
      staleImage.onerror = null;
      staleImage.removeAttribute('src');
    }
  } else {
    var staleVideo = document.getElementById('wallpaper-engine-video');
    if (staleVideo) {
      try { staleVideo.pause(); } catch (e) { }
    }
  }
  applyWallpaperEngineVisualSettings();
  suspendOriginalBackgroundForWallpaperEngine();
  wallpaperEngineRuntimeError = '';
  updateWallpaperEngineEntryUi();
  renderWallpaperEngineLibrary();
}

function wallpaperEngineLayerFailed(item, attemptedKind, token) {
  if (token !== wallpaperEngineLayerToken) return;
  if ((attemptedKind === 'media' || attemptedKind === 'loop') && item && item.hasPreview) {
    wallpaperEngineSelection.kind = 'preview';
    wallpaperEngineSelection.mediaType = 'image';
    saveWallpaperEngineSelection();
    if (typeof showToast === 'function') showToast('动态视频解码失败，已自动切换为 3D 动效预览');
    applyWallpaperEngineBackground(item, true);
    return;
  }
  wallpaperEngineRuntimeError = '媒体不可用';
  restoreOriginalBackgroundAfterWallpaperEngine();
  clearWallpaperEngineLayerMedia(true);
  updateWallpaperEngineEntryUi();
  if (typeof showToast === 'function') showToast('壁纸媒体不可用，已恢复原背景');
}

function requestWallpaperEngineVideoPlayback(video, item, kind, token, attempt) {
  cancelWallpaperEngineVideoRetry();
  if (!video || token !== wallpaperEngineLayerToken || !wallpaperEngineSelection.active) return;
  if (document.hidden) {
    try { video.pause(); } catch (e) { }
    if (window.MineradioWallpaperBackdrop) window.MineradioWallpaperBackdrop.setPaused(true);
    return;
  }
  if (window.MineradioWallpaperBackdrop) window.MineradioWallpaperBackdrop.setPaused(false);
  var promise;
  try {
    promise = video.play();
  } catch (error) {
    if (Number(attempt) >= 2) wallpaperEngineLayerFailed(item, kind, token);
    return;
  }
  if (!promise || !promise.then) {
    wallpaperEngineLayerReady('video', video, { ambientMotion: false }, token);
    return;
  }
  promise.then(function () {
    if (token !== wallpaperEngineLayerToken || !wallpaperEngineSelection.active) return;
    wallpaperEngineLayerReady('video', video, { ambientMotion: false }, token);
  }).catch(function (error) {
    if (token !== wallpaperEngineLayerToken || !wallpaperEngineSelection.active) return;
    var interrupted = document.hidden || (error && (error.name === 'AbortError' || /interrupted|pause\(\)/i.test(String(error.message || ''))));
    if (!interrupted || Number(attempt) >= 6) {
      wallpaperEngineLayerFailed(item, kind, token);
      return;
    }
    if (document.hidden) return;
    var retryDelay = Math.min(400, 120 + Number(attempt) * 60);
    wallpaperEngineVideoRetryTimer = setTimeout(function () {
      wallpaperEngineVideoRetryTimer = 0;
      requestWallpaperEngineVideoPlayback(video, item, kind, token, Number(attempt) + 1);
    }, retryDelay);
  });
}

function resolveWallpaperEngineEffectiveKind(item) {
  if (!item) return 'preview';
  if (item.playable && item.mediaType === 'video') return 'media';
  if (item.hasRecordedLoop) return 'loop';
  if (item.playable && item.mediaType === 'image') return 'media';
  return 'preview';
}

function applyWallpaperEngineBackground(item, quiet) {
  item = item || wallpaperEngineProjectById(wallpaperEngineSelection.id);
  if (!item || !wallpaperEngineSelection.active) {
    wallpaperEngineRuntimeError = item ? '' : '项目离线';
    restoreOriginalBackgroundAfterWallpaperEngine();
    clearWallpaperEngineLayerMedia(true);
    updateWallpaperEngineEntryUi(item ? '' : '项目离线 · 已显示原背景');
    return false;
  }

  var kind = resolveWallpaperEngineEffectiveKind(item);
  var isVideo = (kind === 'loop') || (kind === 'media' && item.mediaType === 'video');
  if (!isVideo && kind === 'preview' && !item.hasPreview) {
    wallpaperEngineLayerFailed(item, kind, wallpaperEngineLayerToken);
    return false;
  }

  wallpaperEngineSelection.kind = kind;
  wallpaperEngineSelection.mediaType = isVideo ? 'video' : 'image';
  wallpaperEngineSelection.hasRecordedLoop = item.hasRecordedLoop === true;
  wallpaperEngineSelection.recordedLoopUpdatedAt = item.recordedLoopUpdatedAt || 0;
  saveWallpaperEngineSelection();

  var image = document.getElementById('wallpaper-engine-image');
  var video = document.getElementById('wallpaper-engine-video');
  if (!image || !video) return false;

  var token = ++wallpaperEngineLayerToken;
  cancelWallpaperEngineVideoRetry();
  updateWallpaperEngineEntryUi('正在加载 ' + (item.title || '壁纸') + '…');

  if (isVideo) {
    image.onload = null;
    image.onerror = null;
    video.onloadeddata = null;
    video.oncanplay = null;
    video.onended = null;
    video.onerror = null;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    var playbackDispatched = false;
    var triggerVideoPlayback = function () {
      if (playbackDispatched || token !== wallpaperEngineLayerToken) return;
      playbackDispatched = true;
      requestWallpaperEngineVideoPlayback(video, item, kind, token, 0);
    };
    video.onloadeddata = triggerVideoPlayback;
    video.oncanplay = triggerVideoPlayback;
    video.onended = function () {
      if (token !== wallpaperEngineLayerToken || !wallpaperEngineSelection.active || document.hidden) return;
      try {
        video.currentTime = 0;
        var replay = video.play();
        if (replay && replay.catch) replay.catch(function () { });
      } catch (e) { }
    };
    video.onerror = function () {
      if (token !== wallpaperEngineLayerToken) return;
      wallpaperEngineLayerFailed(item, kind, token);
    };
    video.src = wallpaperEngineMediaUrl(item, kind === 'loop' ? 'loop' : 'media');
    video.load();
    if (video.readyState >= 2) {
      Promise.resolve().then(triggerVideoPlayback);
    }
  } else {
    try { video.pause(); } catch (e) { }
    video.onloadeddata = null;
    video.oncanplay = null;
    video.onended = null;
    video.onerror = null;
    var isAnimatedGif = kind === 'media' ? item.mediaAnimated === true : item.previewAnimated === true;
    image.crossOrigin = 'anonymous';
    image.onload = function () {
      if (token !== wallpaperEngineLayerToken) return;
      wallpaperEngineLayerReady('image', image, {
        ambientMotion: !isAnimatedGif,
        forceDomFallback: isAnimatedGif
      }, token);
    };
    image.onerror = function () {
      if (token !== wallpaperEngineLayerToken) return;
      wallpaperEngineLayerFailed(item, kind, token);
    };
    image.src = wallpaperEngineMediaUrl(item, kind === 'media' ? 'media' : 'preview');
  }

  if (!quiet && typeof showToast === 'function') {
    if (kind === 'loop') showToast('已启用 1080p 3D 舞台动态循环壁纸');
    else if (isVideo) showToast('已启用 3D 舞台视频壁纸');
    else if (item.enginePlayable) showToast('正在后台生成 1080p 高清动态循环（约 10 秒，完成后自动关闭 WE）…');
    else showToast('已启用 3D 舞台壁纸融合');
  }
  // 选中未录制过的 Scene 项目且本机 WE 可用时，自动后台静默录制一次 1080p 高清动态循环，
  // 彻底解决 512px 缩略预览图模糊且静止的问题；录完立即关闭 WE，此后永久秒播。
  var runtimeAvailable = !(wallpaperEngineLibrarySnapshot
    && wallpaperEngineLibrarySnapshot.runtime
    && wallpaperEngineLibrarySnapshot.runtime.available === false);
  if (kind === 'preview'
    && item.enginePlayable
    && !item.hasRecordedLoop
    && runtimeAvailable
    && !(wallpaperEngineLoopRecordState.active && wallpaperEngineLoopRecordState.id === item.id)
    && !wallpaperEngineAutoRecordSkippedIds.has(item.id)
    && !document.hidden) {
    var autoTargetId = item.id;
    setTimeout(function () {
      if (!wallpaperEngineSelection.active
        || wallpaperEngineSelection.id !== autoTargetId
        || wallpaperEngineAutoRecordSkippedIds.has(autoTargetId)
        || document.hidden) return;
      var latest = wallpaperEngineProjectById(autoTargetId);
      if (latest && latest.enginePlayable && !latest.hasRecordedLoop) {
        recordWallpaperEngineSceneLoop(autoTargetId, { auto: true });
      }
    }, 360);
  }
  return true;
}

function activateWallpaperEngineItem(id) {
  var item = wallpaperEngineProjectById(id);
  if (!item || (!item.playable && !item.hasRecordedLoop && !item.hasPreview)) {
    if (typeof showToast === 'function') showToast('该项目没有可用媒体或预览图');
    return;
  }
  if (wallpaperEngineLoopRecordState.active && wallpaperEngineLoopRecordState.id !== item.id) {
    cancelWallpaperEngineLoopRecording(true);
  }
  var kind = resolveWallpaperEngineEffectiveKind(item);
  var isVideo = (kind === 'loop') || (kind === 'media' && item.mediaType === 'video');
  wallpaperEngineSelection = normalizeWallpaperEngineSelection(Object.assign({}, wallpaperEngineSelection, {
    active: true,
    id: item.id,
    title: item.title,
    kind: kind,
    mediaType: isVideo ? 'video' : 'image',
    mediaAnimated: item.mediaAnimated,
    projectType: item.projectType,
    hasPreview: item.hasPreview,
    previewAnimated: item.previewAnimated,
    hasRecordedLoop: item.hasRecordedLoop,
    recordedLoopUpdatedAt: item.recordedLoopUpdatedAt,
    updatedAt: item.updatedAt
  }));
  saveWallpaperEngineSelection();
  wallpaperEngineRuntimeError = '';
  applyWallpaperEngineBackground(item, false);
  closeWallpaperEngineLibrary();
}

function deactivateWallpaperEngineBackground(quiet) {
  if (wallpaperEngineLoopRecordState.active) {
    cancelWallpaperEngineLoopRecording(true);
  }
  wallpaperEngineSelection.active = false;
  saveWallpaperEngineSelection();
  wallpaperEngineRuntimeError = '';
  ++wallpaperEngineLayerToken;
  restoreOriginalBackgroundAfterWallpaperEngine();
  clearWallpaperEngineLayerMedia(false);
  updateWallpaperEngineEntryUi();
  renderWallpaperEngineLibrary();
  if (!quiet && typeof showToast === 'function') showToast('已恢复原背景媒体');
}

function selectPreferredLoopRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  // 优先 H.264（绝大多数核显/独显支持硬件解码，播放占用最低），其次 VP8 / VP9
  var candidates = [
    'video/webm;codecs=h264',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9',
    'video/webm'
  ];
  for (var i = 0; i < candidates.length; i++) {
    try {
      if (typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(candidates[i])) {
        return candidates[i];
      }
    } catch (e) { }
  }
  return '';
}

function cleanupWallpaperEngineLoopRecordState() {
  if (wallpaperEngineLoopRecordState.timer) clearTimeout(wallpaperEngineLoopRecordState.timer);
  if (wallpaperEngineLoopRecordState.progressTimer) clearInterval(wallpaperEngineLoopRecordState.progressTimer);
  stopWallpaperEngineMediaStream(wallpaperEngineLoopRecordState.stream);
  wallpaperEngineLoopRecordState.active = false;
  wallpaperEngineLoopRecordState.id = '';
  wallpaperEngineLoopRecordState.title = '';
  wallpaperEngineLoopRecordState.sessionId = '';
  wallpaperEngineLoopRecordState.stream = null;
  wallpaperEngineLoopRecordState.recorder = null;
  wallpaperEngineLoopRecordState.chunks = [];
  wallpaperEngineLoopRecordState.timer = 0;
  wallpaperEngineLoopRecordState.progressTimer = 0;
  wallpaperEngineLoopRecordState.startedAt = 0;
  wallpaperEngineLoopRecordState.progress = 0;
  wallpaperEngineLoopRecordState.canceling = false;
  updateWallpaperEngineEntryUi();
  renderWallpaperEngineLibrary();
}

async function cancelWallpaperEngineLoopRecording(quiet) {
  if (!wallpaperEngineLoopRecordState.active) return;
  wallpaperEngineLoopRecordState.canceling = true;
  if (wallpaperEngineLoopRecordState.id) {
    wallpaperEngineAutoRecordSkippedIds.add(wallpaperEngineLoopRecordState.id);
  }
  var sessionId = wallpaperEngineLoopRecordState.sessionId;
  syncWallpaperEngineLoopActionBar();
  try {
    if (wallpaperEngineLoopRecordState.recorder && wallpaperEngineLoopRecordState.recorder.state !== 'inactive') {
      wallpaperEngineLoopRecordState.recorder.onstop = null;
      wallpaperEngineLoopRecordState.recorder.stop();
    }
  } catch (e) { }
  cleanupWallpaperEngineLoopRecordState();
  var api = wallpaperEngineDesktopApi();
  if (api && typeof api.cancelWallpaperEngineLoopRecord === 'function') {
    await Promise.resolve(api.cancelWallpaperEngineLoopRecord({ sessionId: sessionId })).catch(function () { return null; });
  }
  if (!quiet && typeof showToast === 'function') showToast('已取消录制，临时 WE 窗口已关闭');
}

async function recordWallpaperEngineSceneLoop(id, options) {
  options = options && typeof options === 'object' ? options : {};
  id = String(id || (wallpaperEngineSelection.active ? wallpaperEngineSelection.id : ''));
  var item = wallpaperEngineProjectById(id);
  if (!item || !item.enginePlayable) {
    if (!options.auto && typeof showToast === 'function') showToast('只有 Wallpaper Engine Scene 项目需要录制动态循环');
    return false;
  }
  if (!options.auto) wallpaperEngineAutoRecordSkippedIds.delete(item.id);
  if (wallpaperEngineLoopRecordState.active) {
    if (options.auto) {
      if (wallpaperEngineLoopRecordState.id === item.id) return false;
      await cancelWallpaperEngineLoopRecording(true);
      if (!wallpaperEngineSelection.active || wallpaperEngineSelection.id !== item.id || document.hidden) {
        return false;
      }
    } else {
      await cancelWallpaperEngineLoopRecording(false);
      return false;
    }
  }
  var api = wallpaperEngineDesktopApi();
  if (!api || typeof api.startWallpaperEngineLoopRecord !== 'function'
    || typeof api.saveWallpaperEngineLoopRecord !== 'function') {
    if (!options.auto && typeof showToast === 'function') showToast('当前桌面环境暂不支持离线录制循环');
    return false;
  }
  var mimeType = selectPreferredLoopRecorderMimeType();
  if (!mimeType) {
    if (!options.auto && typeof showToast === 'function') showToast('当前内核不支持 WebM 循环视频录制');
    return false;
  }

  wallpaperEngineLoopRecordState.active = true;
  wallpaperEngineLoopRecordState.id = item.id;
  wallpaperEngineLoopRecordState.title = item.title;
  wallpaperEngineLoopRecordState.progress = 0;
  wallpaperEngineLoopRecordState.canceling = false;
  updateWallpaperEngineEntryUi();
  renderWallpaperEngineLibrary();
  if (!options.auto && typeof showToast === 'function') showToast('正在后台录制 1080p 60帧高清循环（10 秒），录完自动关闭 WE…');

  var sessionId = '';
  try {
    var usesH264 = /h264/i.test(mimeType);
    var targetFps = usesH264 ? WALLPAPER_ENGINE_RECORD_FPS_H264 : WALLPAPER_ENGINE_RECORD_FPS_FALLBACK;
    var targetBitrate = usesH264 ? WALLPAPER_ENGINE_RECORD_BITRATE_H264 : WALLPAPER_ENGINE_RECORD_BITRATE_FALLBACK;
    var started = await api.startWallpaperEngineLoopRecord({
      id: item.id,
      fps: targetFps
    });
    if (!wallpaperEngineLoopRecordState.active || wallpaperEngineLoopRecordState.canceling) return false;
    if (!started || started.ok !== true || !started.sessionId) {
      throw new Error(started && started.error || 'WALLPAPER_ENGINE_RECORD_START_FAILED');
    }
    sessionId = String(started.sessionId);
    wallpaperEngineLoopRecordState.sessionId = sessionId;

    var stream = takeWallpaperEnginePreparedCaptureStream(sessionId);
    if (!stream) throw new Error('WALLPAPER_CAPTURE_PREPARED_STREAM_MISSING');
    wallpaperEngineLoopRecordState.stream = stream;

    // 预热 650ms，等窗口泊位到屏幕外且冲刷掉首帧/任何残留光标帧，再开始正式录制
    await new Promise(function (resolve) { setTimeout(resolve, 650); });
    if (!wallpaperEngineLoopRecordState.active || wallpaperEngineLoopRecordState.canceling) return false;

    var chunks = [];
    var recorder = new MediaRecorder(stream, {
      mimeType: mimeType,
      videoBitsPerSecond: targetBitrate
    });
    wallpaperEngineLoopRecordState.recorder = recorder;
    wallpaperEngineLoopRecordState.chunks = chunks;
    wallpaperEngineLoopRecordState.startedAt = performance.now();

    var recordedBlob = await new Promise(function (resolve, reject) {
      recorder.ondataavailable = function (event) {
        if (event && event.data && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = function (event) {
        reject((event && event.error) || new Error('WALLPAPER_LOOP_RECORD_FAILED'));
      };
      recorder.onstop = function () {
        if (wallpaperEngineLoopRecordState.canceling) {
          reject(new Error('WALLPAPER_LOOP_RECORD_CANCELED'));
          return;
        }
        resolve(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(500);
      wallpaperEngineLoopRecordState.progressTimer = setInterval(function () {
        if (!wallpaperEngineLoopRecordState.active) return;
        var elapsed = performance.now() - wallpaperEngineLoopRecordState.startedAt;
        wallpaperEngineLoopRecordState.progress = Math.max(0.02, Math.min(0.98, elapsed / WALLPAPER_ENGINE_RECORD_DURATION_MS));
        syncWallpaperEngineLoopActionBar();
      }, 150);
      wallpaperEngineLoopRecordState.timer = setTimeout(function () {
        try {
          if (recorder.state !== 'inactive') recorder.stop();
        } catch (e) { }
      }, WALLPAPER_ENGINE_RECORD_DURATION_MS);
    });

    if (!recordedBlob || recordedBlob.size < 2048) throw new Error('WALLPAPER_LOOP_RECORD_EMPTY');
    var bytes = new Uint8Array(await recordedBlob.arrayBuffer());
    var saved = await api.saveWallpaperEngineLoopRecord({
      id: item.id,
      sessionId: sessionId,
      data: bytes
    });
    if (!saved || saved.ok !== true) throw new Error(saved && saved.error || 'WALLPAPER_LOOP_SAVE_FAILED');

    var loopUpdatedAt = Number(saved.updatedAt) || Date.now();
    item.hasRecordedLoop = true;
    item.recordedLoopUpdatedAt = loopUpdatedAt;
    item.safetyMode = 'recorded-loop';
    var latestItem = wallpaperEngineProjectById(item.id);
    if (latestItem && latestItem !== item) {
      latestItem.hasRecordedLoop = true;
      latestItem.recordedLoopUpdatedAt = loopUpdatedAt;
      latestItem.safetyMode = 'recorded-loop';
    } else {
      latestItem = item;
    }
    if (wallpaperEngineLibrarySnapshot && Array.isArray(wallpaperEngineLibrarySnapshot.projects)) {
      for (var pIdx = 0; pIdx < wallpaperEngineLibrarySnapshot.projects.length; pIdx++) {
        var snapProj = wallpaperEngineLibrarySnapshot.projects[pIdx];
        if (snapProj && snapProj.id === item.id) {
          snapProj.hasRecordedLoop = true;
          snapProj.recordedLoopUpdatedAt = loopUpdatedAt;
          snapProj.safetyMode = 'recorded-loop';
        }
      }
      wallpaperEngineLibrarySnapshot.recordedLoopCount = wallpaperEngineProjects.filter(function (proj) {
        return proj && proj.hasRecordedLoop === true;
      }).length;
    }
    cleanupWallpaperEngineLoopRecordState();

    if (wallpaperEngineSelection.active && wallpaperEngineSelection.id === item.id) {
      applyWallpaperEngineBackground(latestItem, true);
    }
    if (typeof showToast === 'function') showToast('动态循环录制完成并已关闭 WE，现已切换为全内嵌 3D 舞台播放');
    return true;
  } catch (error) {
    var wasCanceled = wallpaperEngineLoopRecordState.canceling
      || /CANCELED|SUPERSEDED/i.test(String(error && error.message || ''));
    if (options.auto && item && item.id) {
      wallpaperEngineAutoRecordSkippedIds.add(item.id);
    }
    cleanupWallpaperEngineLoopRecordState();
    if (api && typeof api.cancelWallpaperEngineLoopRecord === 'function') {
      await Promise.resolve(api.cancelWallpaperEngineLoopRecord({ sessionId: sessionId })).catch(function () { return null; });
    }
    if (!wasCanceled && typeof showToast === 'function') {
      showToast('高清循环生成失败：' + wallpaperEngineRecordErrorText(error));
    }
    return false;
  }
}

async function deleteWallpaperEngineSceneLoop(id) {
  id = String(id || (wallpaperEngineSelection.active ? wallpaperEngineSelection.id : ''));
  var item = wallpaperEngineProjectById(id);
  var api = wallpaperEngineDesktopApi();
  if (!id || !api || typeof api.deleteWallpaperEngineLoopRecord !== 'function') return;
  try {
    var result = await api.deleteWallpaperEngineLoopRecord(id);
    if (!result || result.ok !== true) throw new Error(result && result.error || '删除失败');
    if (item) {
      item.hasRecordedLoop = false;
      item.recordedLoopUpdatedAt = 0;
      item.safetyMode = 'stage-preview';
    }
    if (wallpaperEngineSelection.active && wallpaperEngineSelection.id === id && item) {
      applyWallpaperEngineBackground(item, true);
    } else {
      updateWallpaperEngineEntryUi();
      renderWallpaperEngineLibrary();
    }
    if (typeof showToast === 'function') showToast('已清除该壁纸的录制循环缓存');
  } catch (error) {
    if (typeof showToast === 'function') showToast('清除循环缓存失败：' + (error && error.message || '未知错误'));
  }
}

function toggleWallpaperEngineLoopRecording() {
  if (wallpaperEngineLoopRecordState.active) {
    cancelWallpaperEngineLoopRecording(false);
    return;
  }
  if (wallpaperEngineSelection.active) {
    recordWallpaperEngineSceneLoop(wallpaperEngineSelection.id);
  }
}

function wallpaperEngineRecordErrorText(error) {
  var code = String(error && (error.code || error.message) || error || '');
  if (/WALLPAPER_ENGINE_NOT_INSTALLED/.test(code)) return '未找到本机 Wallpaper Engine 本体';
  if (/WALLPAPER_ENGINE_HOST_ELEVATED/.test(code)) return '播放器正以管理员运行，请普通权限重启后再录制';
  if (/WALLPAPER_ENGINE_WINDOW_TIMEOUT/.test(code)) return 'WE 临时窗口启动超时';
  if (/WALLPAPER_CAPTURE_FAILED|WALLPAPER_CAPTURE_PREPARE_FAILED/.test(code)) return '窗口画面采集失败，请保持窗口未最小化后重试';
  return code || '请确认本机已安装 Wallpaper Engine';
}

function wallpaperEngineFilteredProjects() {
  var search = document.getElementById('wallpaper-engine-search');
  var query = String(search && search.value || '').trim().toLowerCase();
  return wallpaperEngineProjects.filter(function (item) {
    if (hiddenWallpaperEngineIds.has(item.id)) return false;
    if (!query) return true;
    return (item.title + ' ' + item.projectType + ' ' + item.sourceLabel + ' ' + item.workshopId).toLowerCase().indexOf(query) >= 0;
  }).sort(function (a, b) {
    var activeA = wallpaperEngineSelection.active && wallpaperEngineSelection.id === a.id ? 1 : 0;
    var activeB = wallpaperEngineSelection.active && wallpaperEngineSelection.id === b.id ? 1 : 0;
    var favA = favoriteWallpaperEngineIds.has(a.id) ? 1 : 0;
    var favB = favoriteWallpaperEngineIds.has(b.id) ? 1 : 0;
    return activeB - activeA
      || favB - favA
      || Number(b.playable) - Number(a.playable)
      || Number(b.hasRecordedLoop) - Number(a.hasRecordedLoop)
      || Number(b.enginePlayable) - Number(a.enginePlayable)
      || a.title.localeCompare(b.title, 'zh-CN');
  });
}

function disconnectWallpaperEnginePreviewObserver() {
  if (wallpaperEnginePreviewObserver) wallpaperEnginePreviewObserver.disconnect();
  wallpaperEnginePreviewObserver = null;
}

function loadWallpaperEnginePreviewsNearViewport() {
  var grid = document.getElementById('wallpaper-engine-grid');
  var modal = document.getElementById('wallpaper-engine-modal');
  if (!grid || (modal && !modal.classList.contains('show'))) return;
  var viewport = grid.getBoundingClientRect();
  grid.querySelectorAll('img[data-src]').forEach(function (image) {
    var rect = image.getBoundingClientRect();
    var nearby = rect.bottom >= viewport.top - 220 && rect.top <= viewport.bottom + 220;
    if (nearby) {
      if (!image.getAttribute('src')) image.src = image.dataset.src || '';
    } else if (image.dataset.animated === '1') {
      image.removeAttribute('src');
      image.classList.remove('loaded');
    }
  });
}

function extendWallpaperEngineLibraryNearEnd() {
  var grid = document.getElementById('wallpaper-engine-grid');
  if (!grid || !grid.querySelector('[data-wallpaper-action="load-more"]')) return;
  var remaining = grid.scrollHeight - grid.scrollTop - grid.clientHeight;
  if (remaining > Math.max(280, grid.clientHeight * 0.7)) return;
  wallpaperEngineRenderLimit += WALLPAPER_ENGINE_RENDER_BATCH;
  renderWallpaperEngineLibrary(true);
}

function scheduleWallpaperEnginePreviewViewportUpdate() {
  if (wallpaperEnginePreviewObserver) {
    extendWallpaperEngineLibraryNearEnd();
    return;
  }
  if (wallpaperEnginePreviewScrollTimer) return;
  wallpaperEnginePreviewScrollTimer = setTimeout(function () {
    wallpaperEnginePreviewScrollTimer = 0;
    loadWallpaperEnginePreviewsNearViewport();
    extendWallpaperEngineLibraryNearEnd();
  }, 60);
}

function observeWallpaperEnginePreviews() {
  disconnectWallpaperEnginePreviewObserver();
  var grid = document.getElementById('wallpaper-engine-grid');
  if (!grid || typeof IntersectionObserver === 'undefined') {
    if (grid) {
      grid.querySelectorAll('img[data-src]').forEach(function (img) {
        img.onload = function () { img.classList.add('loaded'); };
      });
      loadWallpaperEnginePreviewsNearViewport();
    }
    return;
  }
  wallpaperEnginePreviewObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      var img = entry.target;
      if (entry.isIntersecting) {
        if (!img.getAttribute('src')) img.src = img.dataset.src || '';
      } else if (img.dataset.animated === '1') {
        img.removeAttribute('src');
        img.classList.remove('loaded');
      }
    });
  }, { root: grid, rootMargin: '220px 0px', threshold: 0.01 });
  grid.querySelectorAll('img[data-src]').forEach(function (img) {
    img.onload = function () { img.classList.add('loaded'); };
    wallpaperEnginePreviewObserver.observe(img);
  });
  loadWallpaperEnginePreviewsNearViewport();
}

function renderWallpaperEngineManualRoots() {
  var host = document.getElementById('wallpaper-engine-manual-roots');
  if (!host) return;
  var roots = wallpaperEngineLibrarySnapshot && Array.isArray(wallpaperEngineLibrarySnapshot.manualRoots)
    ? wallpaperEngineLibrarySnapshot.manualRoots : [];
  host.innerHTML = roots.map(function (root) {
    return '<span class="wallpaper-engine-root-chip"><span title="手动导入目录">' + escHtml(root.name || '导入目录') + '</span>' +
      '<button type="button" data-wallpaper-action="remove-root" data-root-id="' + escHtml(root.id || '') + '" title="移除此索引目录">×</button></span>';
  }).join('');
}

function renderWallpaperEngineLibrary(preserveRenderLimit) {
  var grid = document.getElementById('wallpaper-engine-grid');
  if (!grid) return;
  var modal = document.getElementById('wallpaper-engine-modal');
  if (modal && !modal.classList.contains('show')) {
    disconnectWallpaperEnginePreviewObserver();
    return;
  }
  if (!preserveRenderLimit) wallpaperEngineRenderLimit = WALLPAPER_ENGINE_RENDER_BATCH;
  disconnectWallpaperEnginePreviewObserver();
  if (wallpaperEngineLibraryBusy) {
    grid.innerHTML = '<div class="wallpaper-engine-empty">正在读取 project.json 元数据，不扫描大型素材文件…</div>';
    return;
  }
  var items = wallpaperEngineFilteredProjects();
  if (!items.length) {
    grid.innerHTML = '<div class="wallpaper-engine-empty">' +
      (wallpaperEngineProjects.length ? '没有符合筛选条件的壁纸' : '没有识别到 Wallpaper Engine 项目<br>可以点击“导入目录”手动选择项目或素材库') +
      '</div>';
    return;
  }
  var visibleItems = items.slice(0, wallpaperEngineRenderLimit);
  grid.innerHTML = visibleItems.map(function (item) {
    var favorite = favoriteWallpaperEngineIds.has(item.id);
    var active = wallpaperEngineSelection.active && wallpaperEngineSelection.id === item.id;
    var preview = item.hasPreview ? wallpaperEngineMediaUrl(item, 'preview') : '';
    var recordingThis = wallpaperEngineLoopRecordState.active && wallpaperEngineLoopRecordState.id === item.id;
    var recordBtn = item.enginePlayable
      ? '<button class="wallpaper-engine-card-record' + (item.hasRecordedLoop ? ' recorded' : '') + (recordingThis ? ' recording' : '') +
        '" type="button" data-wallpaper-action="record-loop" data-wallpaper-id="' + item.id + '" title="' +
        (recordingThis ? '取消录制' : (item.hasRecordedLoop ? '重新录制 10 秒动态循环' : '录制 10 秒本地动态循环')) + '">' +
        (recordingThis ? '■' : (item.hasRecordedLoop ? '↻' : '●')) + '</button>'
      : '';
    return '<article class="wallpaper-engine-card' + (favorite ? ' favorite' : '') + (active ? ' active' : '') + '" tabindex="0" role="button" data-wallpaper-id="' + item.id + '">' +
      (preview ? '<img class="wallpaper-engine-card-preview" data-src="' + escHtml(preview) + '" data-animated="' + (item.previewAnimated ? '1' : '0') + '" alt="" loading="lazy" decoding="async">' : '<div class="wallpaper-engine-card-placeholder"></div>') +
      '<button class="wallpaper-engine-card-star' + (favorite ? ' active' : '') + '" type="button" data-wallpaper-action="favorite" data-wallpaper-id="' + item.id + '" title="' + (favorite ? '取消星标' : '星标并置顶') + '">' + (favorite ? '★' : '☆') + '</button>' +
      recordBtn +
      '<button class="wallpaper-engine-card-settings" type="button" data-wallpaper-action="details" data-wallpaper-id="' + item.id + '" title="读取项目设置">⚙</button>' +
      '<button class="wallpaper-engine-card-hide" type="button" data-wallpaper-action="hide" data-wallpaper-id="' + item.id + '" title="从列表隐藏">×</button>' +
      '<div class="wallpaper-engine-card-meta">' + escHtml(item.title) + '<small>' + escHtml(wallpaperEngineProjectLabel(item)) + '</small></div>' +
      '</article>';
  }).join('') + (visibleItems.length < items.length
    ? '<button type="button" class="wallpaper-engine-load-more" data-wallpaper-action="load-more">继续加载 ' + visibleItems.length + ' / ' + items.length + '</button>'
    : '');
  observeWallpaperEnginePreviews();
}

function normalizeWallpaperEngineProjectDetails(details) {
  details = details && typeof details === 'object' ? details : {};
  var id = String(details.id || '').replace(/[^a-f0-9]/gi, '').slice(0, 24);
  if (id.length !== 24) return null;
  var properties = Array.isArray(details.properties) ? details.properties.slice(0, 256).map(function (property) {
    property = property && typeof property === 'object' ? property : {};
    var key = String(property.key || '').replace(/[^a-z0-9_.-]/gi, '').slice(0, 128);
    if (!key) return null;
    var value = property.value;
    if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') value = null;
    if (typeof value === 'string') value = value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 512);
    var options = Array.isArray(property.options) ? property.options.slice(0, 64).map(function (option) {
      option = option && typeof option === 'object' ? option : {};
      var optionValue = option.value;
      if (typeof optionValue !== 'boolean' && typeof optionValue !== 'number' && typeof optionValue !== 'string') return null;
      return {
        label: String(option.label || '选项').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160),
        value: optionValue
      };
    }).filter(Boolean) : [];
    return {
      key: key,
      label: String(property.label || key).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || key,
      type: String(property.type || 'unknown').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'unknown',
      value: value,
      options: options,
      audio: property.audio === true,
      autoMuted: property.autoMuted === true
    };
  }).filter(Boolean) : [];
  return {
    id: id,
    title: String(details.title || 'Wallpaper Engine').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Wallpaper Engine',
    projectType: String(details.projectType || 'unknown').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'unknown',
    workshopId: String(details.workshopId || '').replace(/\D/g, '').slice(0, 32),
    propertyCount: Math.max(0, Math.min(256, Number(details.propertyCount) || properties.length)),
    audioPropertyCount: Math.max(0, Math.min(256, Number(details.audioPropertyCount) || 0)),
    mutedAudioPropertyCount: Math.max(0, Math.min(256, Number(details.mutedAudioPropertyCount) || 0)),
    properties: properties
  };
}

function wallpaperEnginePropertyValueLabel(property) {
  if (property.options && property.options.length) {
    var selected = property.options.find(function (option) { return String(option.value) === String(property.value); });
    if (selected) return selected.label;
  }
  if (typeof property.value === 'boolean') return property.value ? '开启' : '关闭';
  if (typeof property.value === 'number') return String(Math.round(property.value * 1000) / 1000);
  if (typeof property.value === 'string' && property.value) return property.value;
  return '未设置';
}

function renderWallpaperEngineProjectDetails(details, error) {
  var drawer = document.getElementById('wallpaper-engine-details-drawer');
  var title = document.getElementById('wallpaper-engine-details-title');
  var summary = document.getElementById('wallpaper-engine-details-summary');
  var properties = document.getElementById('wallpaper-engine-details-properties');
  var weButton = document.getElementById('wallpaper-engine-details-we');
  var workshopButton = document.getElementById('wallpaper-engine-details-workshop');
  if (!drawer || !title || !summary || !properties) return;
  drawer.classList.add('show');
  drawer.setAttribute('aria-hidden', 'false');
  if (error) {
    title.textContent = '项目设置';
    summary.textContent = error;
    properties.innerHTML = '<div class="wallpaper-engine-details-empty">无法读取此项目的 project.json 设置。</div>';
    if (weButton) weButton.disabled = true;
    if (workshopButton) workshopButton.disabled = true;
    return;
  }
  if (!details) {
    title.textContent = '正在读取项目设置…';
    summary.textContent = '只读取 project.json 元数据，不解包大型 Scene 文件。';
    properties.innerHTML = '<div class="wallpaper-engine-details-empty">读取中…</div>';
    if (weButton) weButton.disabled = true;
    if (workshopButton) workshopButton.disabled = true;
    return;
  }
  title.textContent = details.title;
  summary.textContent = '已读取 ' + details.propertyCount + ' 项设置 · 检测到 ' + details.audioPropertyCount +
    ' 项音频控制 · 录制动态循环时自动静音 ' + details.mutedAudioPropertyCount + ' 项';
  properties.innerHTML = details.properties.length ? details.properties.map(function (property) {
    var badge = property.audio
      ? '<span class="wallpaper-engine-property-badge' + (property.autoMuted ? '' : ' warning') + '">' + (property.autoMuted ? '录制时静音' : '音频相关') + '</span>'
      : '';
    return '<div class="wallpaper-engine-property-row">' +
      '<div class="wallpaper-engine-property-copy"><strong>' + escHtml(property.label) + '</strong><small>' +
      escHtml(property.key + ' · ' + property.type) + '</small></div>' +
      badge + '<span class="wallpaper-engine-property-value">' + escHtml(wallpaperEnginePropertyValueLabel(property)) + '</span></div>';
  }).join('') : '<div class="wallpaper-engine-details-empty">这个项目没有声明可调整的用户属性。</div>';
  var canOpen = /^\d{5,32}$/.test(details.workshopId);
  if (weButton) weButton.disabled = !canOpen;
  if (workshopButton) workshopButton.disabled = !canOpen;
}

async function showWallpaperEngineProjectDetails(id) {
  id = String(id || '');
  var api = wallpaperEngineDesktopApi();
  wallpaperEngineProjectDetailsId = id;
  renderWallpaperEngineProjectDetails(null, '');
  if (!api || typeof api.getWallpaperEngineProjectDetails !== 'function') {
    renderWallpaperEngineProjectDetails(null, '当前环境不支持读取 Wallpaper Engine 项目设置');
    return;
  }
  try {
    var response = await api.getWallpaperEngineProjectDetails(id);
    if (wallpaperEngineProjectDetailsId !== id) return;
    if (!response || response.ok === false) throw new Error(response && response.error || '读取失败');
    var details = normalizeWallpaperEngineProjectDetails(response);
    if (!details) throw new Error('项目设置格式无效');
    renderWallpaperEngineProjectDetails(details, '');
  } catch (error) {
    if (wallpaperEngineProjectDetailsId === id) renderWallpaperEngineProjectDetails(null, error.message || '读取失败');
  }
}

function closeWallpaperEngineProjectDetails() {
  wallpaperEngineProjectDetailsId = '';
  var drawer = document.getElementById('wallpaper-engine-details-drawer');
  if (drawer) {
    drawer.classList.remove('show');
    drawer.setAttribute('aria-hidden', 'true');
  }
}

async function launchWallpaperEngineProjectDetails(target) {
  var id = wallpaperEngineProjectDetailsId;
  var api = wallpaperEngineDesktopApi();
  if (!id || !api || typeof api.openWallpaperEngineProjectDetails !== 'function') return;
  try {
    var response = await api.openWallpaperEngineProjectDetails(id, target === 'workshop' ? 'workshop' : 'we');
    if (!response || response.ok === false) throw new Error(response && response.error || '打开失败');
    if (response.opened === 'wallpaper-engine') showToast('已在 Wallpaper Engine 中定位此壁纸');
    else if (response.fallback) showToast('当前 WE 版本无法直接定位，已打开创意工坊详情');
    else showToast('已打开创意工坊详情');
  } catch (error) {
    showToast(error.message === 'WALLPAPER_ENGINE_WORKSHOP_DETAILS_UNAVAILABLE'
      ? '手动导入项目没有 Workshop ID，暂时无法在 WE 中定位'
      : (error.message || '无法打开 Wallpaper Engine 项目详情'));
  }
}

function scheduleWallpaperEngineLibraryRender() {
  clearTimeout(wallpaperEngineSearchRenderTimer);
  wallpaperEngineSearchRenderTimer = setTimeout(function () {
    wallpaperEngineSearchRenderTimer = 0;
    renderWallpaperEngineLibrary();
  }, 90);
}

function updateWallpaperEngineLibraryStatus(snapshot, error) {
  var status = document.getElementById('wallpaper-engine-library-status');
  if (!status) return;
  status.classList.toggle('loading', wallpaperEngineLibraryBusy);
  if (wallpaperEngineLibraryBusy) {
    status.textContent = '正在识别 Steam 创意工坊与本地项目…';
  } else if (error) {
    status.textContent = '识别失败：' + error;
  } else if (snapshot) {
    var loopCount = Number(snapshot.recordedLoopCount) || 0;
    status.textContent = '已识别 ' + (snapshot.count || 0) + ' 个项目 · ' +
      (snapshot.dynamicCount || 0) + ' 个视频直出 · ' +
      loopCount + ' 个已缓存循环 · ' +
      (snapshot.enginePlayableCount || 0) + ' 个 Scene 可录制循环 · 用时 ' + (snapshot.elapsedMs || 0) + 'ms';
  } else {
    status.textContent = '等待识别本机 Wallpaper Engine 库';
  }
}

function consumeWallpaperEngineSnapshot(snapshot) {
  wallpaperEngineLibrarySnapshot = snapshot || null;
  wallpaperEngineMediaToken = /^[a-f0-9]{48}$/i.test(String(snapshot && snapshot.mediaToken || ''))
    ? String(snapshot.mediaToken).toLowerCase() : '';
  wallpaperEngineProjects = snapshot && Array.isArray(snapshot.projects)
    ? snapshot.projects.map(normalizeWallpaperEngineProject).filter(Boolean)
    : [];
  renderWallpaperEngineManualRoots();
  updateWallpaperEngineLibraryStatus(snapshot, '');
  renderWallpaperEngineLibrary();
  if (wallpaperEngineSelection.active) {
    var selected = wallpaperEngineProjectById(wallpaperEngineSelection.id);
    if (selected) {
      var effectiveKind = resolveWallpaperEngineEffectiveKind(selected);
      var isVideo = effectiveKind === 'loop' || (effectiveKind === 'media' && selected.mediaType === 'video');
      wallpaperEngineSelection = normalizeWallpaperEngineSelection(Object.assign({}, wallpaperEngineSelection, {
        title: selected.title,
        kind: effectiveKind,
        mediaType: isVideo ? 'video' : 'image',
        mediaAnimated: selected.mediaAnimated,
        projectType: selected.projectType,
        hasPreview: selected.hasPreview,
        previewAnimated: selected.previewAnimated,
        hasRecordedLoop: selected.hasRecordedLoop,
        recordedLoopUpdatedAt: selected.recordedLoopUpdatedAt,
        updatedAt: selected.updatedAt
      }));
      saveWallpaperEngineSelection();
    }
  }
  syncWallpaperEngineLoopActionBar();
}

async function loadWallpaperEngineLibrary(force, showNotice) {
  var api = wallpaperEngineDesktopApi();
  if (!api || typeof api.listWallpaperEngineProjects !== 'function') {
    updateWallpaperEngineLibraryStatus(null, '仅桌面版支持本地壁纸识别');
    if (showNotice && typeof showToast === 'function') showToast('当前环境不支持 Wallpaper Engine 本地识别');
    return [];
  }
  if (wallpaperEngineLibraryBusy) return wallpaperEngineProjects;
  wallpaperEngineLibraryBusy = true;
  var failure = '';
  updateWallpaperEngineLibraryStatus(null, '');
  renderWallpaperEngineLibrary();
  try {
    var snapshot = await api.listWallpaperEngineProjects({ force: force === true });
    if (!snapshot || snapshot.ok === false) throw new Error(snapshot && snapshot.error || '扫描失败');
    consumeWallpaperEngineSnapshot(snapshot);
    if (showNotice && typeof showToast === 'function') {
      showToast(snapshot.count ? ('已识别 ' + snapshot.count + ' 个 Wallpaper Engine 项目') : '没有识别到 Wallpaper Engine 项目');
    }
    return wallpaperEngineProjects;
  } catch (e) {
    failure = e.message || '扫描失败';
    wallpaperEngineProjects = [];
    wallpaperEngineLibrarySnapshot = null;
    wallpaperEngineMediaToken = '';
    if (showNotice && typeof showToast === 'function') showToast('Wallpaper Engine 识别失败');
    return [];
  } finally {
    wallpaperEngineLibraryBusy = false;
    updateWallpaperEngineLibraryStatus(wallpaperEngineLibrarySnapshot, failure);
    renderWallpaperEngineLibrary();
  }
}

async function openWallpaperEngineLibrary() {
  var modal = document.getElementById('wallpaper-engine-modal');
  if (modal) modal.classList.add('show');
  if (!wallpaperEngineLibrarySnapshot) await loadWallpaperEngineLibrary(false, false);
  else renderWallpaperEngineLibrary();
}

function closeWallpaperEngineLibrary() {
  closeWallpaperEngineProjectDetails();
  var modal = document.getElementById('wallpaper-engine-modal');
  if (modal) modal.classList.remove('show');
  clearTimeout(wallpaperEngineSearchRenderTimer);
  wallpaperEngineSearchRenderTimer = 0;
  clearTimeout(wallpaperEnginePreviewScrollTimer);
  wallpaperEnginePreviewScrollTimer = 0;
  disconnectWallpaperEnginePreviewObserver();
  document.querySelectorAll('#wallpaper-engine-grid img[data-animated="1"]').forEach(function (image) {
    image.removeAttribute('src');
    image.classList.remove('loaded');
  });
}

async function refreshWallpaperEngineLibrary() {
  await loadWallpaperEngineLibrary(true, true);
}

async function chooseWallpaperEngineDirectory() {
  var api = wallpaperEngineDesktopApi();
  if (!api || typeof api.chooseWallpaperEngineDirectory !== 'function') {
    if (typeof showToast === 'function') showToast('当前环境不支持目录导入');
    return;
  }
  if (wallpaperEngineLibraryBusy) return;
  wallpaperEngineLibraryBusy = true;
  var failure = '';
  updateWallpaperEngineLibraryStatus(null, '');
  renderWallpaperEngineLibrary();
  try {
    var snapshot = await api.chooseWallpaperEngineDirectory();
    if (snapshot && snapshot.canceled) return;
    if (!snapshot || snapshot.ok === false) throw new Error(snapshot && snapshot.error || '导入失败');
    consumeWallpaperEngineSnapshot(snapshot);
    if (typeof showToast === 'function') showToast('目录已加入壁纸索引，共识别 ' + (snapshot.count || 0) + ' 个项目');
  } catch (e) {
    failure = e.message || '导入失败';
    if (typeof showToast === 'function') showToast(e.message || 'Wallpaper Engine 目录导入失败');
  } finally {
    wallpaperEngineLibraryBusy = false;
    updateWallpaperEngineLibraryStatus(wallpaperEngineLibrarySnapshot, failure);
    renderWallpaperEngineLibrary();
  }
}

async function chooseWallpaperEngineProjectFile() {
  var api = wallpaperEngineDesktopApi();
  if (!api || typeof api.chooseWallpaperEngineProjectFile !== 'function') {
    if (typeof showToast === 'function') showToast('当前环境不支持 Wallpaper Engine 项目导入');
    return;
  }
  if (wallpaperEngineLibraryBusy) return;
  wallpaperEngineLibraryBusy = true;
  var failure = '';
  updateWallpaperEngineLibraryStatus(null, '');
  renderWallpaperEngineLibrary();
  try {
    var snapshot = await api.chooseWallpaperEngineProjectFile();
    if (snapshot && snapshot.canceled) return;
    if (!snapshot || snapshot.ok === false) throw new Error(snapshot && snapshot.error || '导入失败');
    consumeWallpaperEngineSnapshot(snapshot);
    if (typeof showToast === 'function') showToast('Wallpaper Engine 项目已加入 3D 舞台壁纸库');
  } catch (e) {
    failure = e.message || '项目文件导入失败';
    if (typeof showToast === 'function') showToast(failure);
  } finally {
    wallpaperEngineLibraryBusy = false;
    updateWallpaperEngineLibraryStatus(wallpaperEngineLibrarySnapshot, failure);
    renderWallpaperEngineLibrary();
  }
}

async function removeWallpaperEngineDirectory(rootId) {
  var api = wallpaperEngineDesktopApi();
  if (!api || typeof api.removeWallpaperEngineDirectory !== 'function') return;
  if (wallpaperEngineLibraryBusy) return;
  wallpaperEngineLibraryBusy = true;
  updateWallpaperEngineLibraryStatus(null, '');
  renderWallpaperEngineLibrary();
  var failure = '';
  try {
    var snapshot = await api.removeWallpaperEngineDirectory(rootId);
    if (!snapshot || snapshot.ok === false) throw new Error(snapshot && snapshot.error || '移除失败');
    consumeWallpaperEngineSnapshot(snapshot);
    if (typeof showToast === 'function') showToast('已移除手动导入目录，Steam 自动识别不受影响');
  } catch (e) {
    failure = e.message || '目录移除失败';
    if (typeof showToast === 'function') showToast(e.message || '目录移除失败');
  } finally {
    wallpaperEngineLibraryBusy = false;
    updateWallpaperEngineLibraryStatus(wallpaperEngineLibrarySnapshot, failure);
    renderWallpaperEngineLibrary();
  }
}

function toggleFavoriteWallpaperEngineItem(id) {
  id = String(id || '');
  if (favoriteWallpaperEngineIds.has(id)) favoriteWallpaperEngineIds.delete(id);
  else favoriteWallpaperEngineIds.add(id);
  saveWallpaperEngineIdSet(WALLPAPER_ENGINE_FAVORITE_STORE_KEY, favoriteWallpaperEngineIds);
  renderWallpaperEngineLibrary();
}

function hideWallpaperEngineItem(id) {
  id = String(id || '');
  hiddenWallpaperEngineIds.add(id);
  saveWallpaperEngineIdSet(WALLPAPER_ENGINE_HIDDEN_STORE_KEY, hiddenWallpaperEngineIds);
  renderWallpaperEngineLibrary();
}

function restoreHiddenWallpaperEngineItems() {
  if (!hiddenWallpaperEngineIds.size) {
    if (typeof showToast === 'function') showToast('没有已隐藏的壁纸');
    return;
  }
  hiddenWallpaperEngineIds.clear();
  saveWallpaperEngineIdSet(WALLPAPER_ENGINE_HIDDEN_STORE_KEY, hiddenWallpaperEngineIds);
  renderWallpaperEngineLibrary();
  if (typeof showToast === 'function') showToast('已恢复全部隐藏壁纸');
}

function bindWallpaperEngineLibraryEvents() {
  var grid = document.getElementById('wallpaper-engine-grid');
  if (grid && !grid._wallpaperEngineBound) {
    grid._wallpaperEngineBound = true;
    grid.addEventListener('scroll', scheduleWallpaperEnginePreviewViewportUpdate, { passive: true });
    grid.addEventListener('click', function (event) {
      var action = event.target && event.target.closest ? event.target.closest('[data-wallpaper-action]') : null;
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        var actionName = action.getAttribute('data-wallpaper-action');
        var id = action.getAttribute('data-wallpaper-id');
        if (actionName === 'favorite') toggleFavoriteWallpaperEngineItem(id);
        else if (actionName === 'hide') hideWallpaperEngineItem(id);
        else if (actionName === 'details') showWallpaperEngineProjectDetails(id);
        else if (actionName === 'record-loop') recordWallpaperEngineSceneLoop(id);
        else if (actionName === 'load-more') {
          wallpaperEngineRenderLimit += WALLPAPER_ENGINE_RENDER_BATCH;
          renderWallpaperEngineLibrary(true);
        }
        return;
      }
      var card = event.target && event.target.closest ? event.target.closest('[data-wallpaper-id]') : null;
      if (card) activateWallpaperEngineItem(card.getAttribute('data-wallpaper-id'));
    });
    grid.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target && event.target.closest && event.target.closest('[data-wallpaper-action]')) return;
      var card = event.target && event.target.closest ? event.target.closest('.wallpaper-engine-card[data-wallpaper-id]') : null;
      if (!card || event.target !== card) return;
      event.preventDefault();
      activateWallpaperEngineItem(card.getAttribute('data-wallpaper-id'));
    });
  }

  var roots = document.getElementById('wallpaper-engine-manual-roots');
  if (roots && !roots._wallpaperEngineBound) {
    roots._wallpaperEngineBound = true;
    roots.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-wallpaper-action="remove-root"]') : null;
      if (button) removeWallpaperEngineDirectory(button.getAttribute('data-root-id'));
    });
  }

  if (!document._wallpaperEngineKeyBound) {
    document._wallpaperEngineKeyBound = true;
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        var drawer = document.getElementById('wallpaper-engine-details-drawer');
        if (drawer && drawer.classList.contains('show')) closeWallpaperEngineProjectDetails();
        else closeWallpaperEngineLibrary();
      }
    });

    // 全内嵌模式最小化/隐藏时仅暂停视频解码与纹理刷新，恢复可见瞬间续播，零外部进程重启
    document.addEventListener('visibilitychange', function () {
      var video = document.getElementById('wallpaper-engine-video');
      if (!wallpaperEngineSelection.active) return;
      if (window.MineradioWallpaperBackdrop) {
        window.MineradioWallpaperBackdrop.setPaused(document.hidden);
      }
      var isVideo = wallpaperEngineSelection.kind === 'loop'
        || (wallpaperEngineSelection.kind === 'media' && wallpaperEngineSelection.mediaType === 'video');
      if (isVideo && video) {
        if (document.hidden) {
          cancelWallpaperEngineVideoRetry();
          try { video.pause(); } catch (e) { }
        } else if (document.body.classList.contains('wallpaper-engine-active')) {
          var item = wallpaperEngineProjectById(wallpaperEngineSelection.id);
          requestWallpaperEngineVideoPlayback(video, item, wallpaperEngineSelection.kind, wallpaperEngineLayerToken, 0);
        }
      }
    });

    window.addEventListener('pagehide', function () {
      cancelWallpaperEngineVideoRetry();
      ++wallpaperEngineLayerToken;
      stopWallpaperEnginePreparedCaptureStreams();
      if (wallpaperEngineLoopRecordState.active) {
        cancelWallpaperEngineLoopRecording(true);
      }
      clearWallpaperEngineLayerMedia(true);
    });
  }
}

function initializeWallpaperEngineLibrary() {
  bindWallpaperEngineLibraryEvents();
  applyWallpaperEngineVisualSettings();
  updateWallpaperEngineEntryUi();
  if (!wallpaperEngineSelection.active) return;
  setTimeout(function () {
    loadWallpaperEngineLibrary(false, false).then(function () {
      var item = wallpaperEngineProjectById(wallpaperEngineSelection.id);
      if (item) applyWallpaperEngineBackground(item, true);
      else {
        wallpaperEngineRuntimeError = '项目离线';
        updateWallpaperEngineEntryUi('项目离线 · 已显示原背景');
      }
    });
  }, 120);
}

initializeWallpaperEngineLibrary();
