applyDiyMode(diyPlayerMode, { save: false });
bindFxPanel();
applySavedLyricPaletteState();
bindQualityControl();
bindAudioOutputControls();
bindVolumeControls();
initControlGlassSurface();
bindPlayerControlAnimations();
var deferredStartupWarmTasksQueued = false;
function runDeferredStartupWarmTasks() {
  if (deferredStartupWarmTasksQueued) return;
  deferredStartupWarmTasksQueued = true;
  scheduleUiWarmTask(function () {
    updateControlGlassDisplacementMap();
    updateSearchBoxGlassDisplacementMap();
    updateSearchPillGlassDisplacementMap();
    scheduleUiWarmTask(function () {
      try {
        if (renderer && renderer.compile && scene && camera) renderer.compile(scene, camera);
      } catch (e) { }
    }, 900);
  }, 420);
}
if (!document.body.classList.contains('splash-active') || (typeof startupFastSkipPreference !== 'undefined' && startupFastSkipPreference)) {
  runDeferredStartupWarmTasks();
}
applyUserCapsuleAutoHideState();
applyFxFabAutoHideState();
initializeDesktopCloseBehavior();
applyStartupAutoplayUi();
applyControlsAutoHidePreference();
applyDesktopLyricsState(false);
applyWallpaperModeState(false);
setShelfMode(fx.shelf);
if (fx.shelf === 'side') setShelfPinnedOpen(!!fx.shelfPinnedOpen, true, false);
var restoredPlaybackAtStartup = restoreLastPlaybackSnapshot();
var persistedLocalLibraryRestorePromise = Promise.resolve(restorePersistedLocalLibrary()).then(function (restored) {
  if (restored) restoredPlaybackAtStartup = true;
  else if (!restoredLastPlaybackSnapshot) restoredPlaybackAtStartup = false;
  return restored;
}, function () { return false; });
var builtInPlaylistRestorePromise = typeof refreshBuiltInPlaylists === 'function'
  ? Promise.resolve(refreshBuiltInPlaylists(false))
  : Promise.resolve(false);
applyStartupStarfieldPreset();
switchPlaylistTab(queueViewTab, { save: false, animate: false, refresh: false });
applyPlaylistPanelPinState(false);
if (fx.floatLayer) createFloatLayer();
if (fx.particleLyrics) createLyricsParticles();
if (fx.backCover) createBackCoverLayer();
initIdleGuideCanvas();
var startupLoginStatusPromise = Promise.all([refreshLoginStatus(), refreshQQLoginStatus({ forceVip: true, reason: 'startup' }), refreshKugouLoginStatus(), refreshKugouConceptLoginStatus(), refreshQishuiLoginStatus(), persistedLocalLibraryRestorePromise, builtInPlaylistRestorePromise]);
startQQLoginStatusAutoRefresh();
startKugouLoginStatusAutoRefresh();
startKugouConceptLoginStatusAutoRefresh();
startQishuiLoginStatusAutoRefresh();
if (typeof setupFullscreenDiyLayoutTracking === 'function') setupFullscreenDiyLayoutTracking();
var deferredStartupLoggedInDataPending = false;
var deferredStartupLoggedInDataFlushed = false;
function flushDeferredStartupDataTasks() {
  if (!deferredStartupLoggedInDataPending || deferredStartupLoggedInDataFlushed) return;
  deferredStartupLoggedInDataPending = false;
  deferredStartupLoggedInDataFlushed = true;
  if (hasAnyPlatformLogin()) {
    refreshUserPlaylists(true);
    loadHomeDiscover(true);
  }
}
if (startupLoginStatusPromise && startupLoginStatusPromise.then) {
  startupLoginStatusPromise.then(function () {
    if (hasAnyPlatformLogin()) {
      var splashCovering = document.body.classList.contains('splash-active') && !document.body.classList.contains('splash-revealing');
      if (splashCovering) {
        deferredStartupLoggedInDataPending = true;
      } else {
        deferredStartupLoggedInDataFlushed = true;
        refreshUserPlaylists(true);
        loadHomeDiscover(true);
      }
    }
    if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('login-status');
    if (document.body.classList.contains('splash-active')) return;
    var homeShown = updateEmptyHomeVisibility({ forceLoad: hasAnyPlatformLogin() });
    if (!hasAnyPlatformLogin()) maybeRunStartupLoginGuide('status');
    else if (!homeShown) maybeRunStartupLoginGuide('status');
  }, function () {
    if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('login-status');
  });
} else if (restoredPlaybackAtStartup) {
  queueStartupAutoplayAfterHomeReveal('startup');
}
var collectNameInput = document.getElementById('collect-new-name');
if (collectNameInput) {
  collectNameInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      createPlaylistFromCollect();
    }
  });
}
var customLyricInput = document.getElementById('custom-lyric-input');
if (customLyricInput) {
  customLyricInput.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveCustomLyricForCurrent();
    }
  });
}
safeRenderQueuePanel('startup');
if (!restoredPlaybackAtStartup) {
  restoredPlaybackAtStartup = restoreLastPlaybackSnapshot();
  if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('startup-restore');
}
safeRenderQueuePanel('startup-restore');
updateCustomCoverButton();
updateCustomLyricControls();
updateLikeButtons();
setTimeout(function () {
  if (typeof window.ensureMineradioFeatureLoaded === 'function') {
    window.ensureMineradioFeatureLoaded('accountFlows').then(function () {
      if (typeof initUpdatePreview === 'function') initUpdatePreview();
    }).catch(function () { });
  } else if (typeof initUpdatePreview === 'function') {
    initUpdatePreview();
  }
}, 9000);
window.addEventListener('beforeunload', function () {
  saveLastPlaybackSnapshot(true, 'beforeunload');
});

// ============================================================
//  主循环
