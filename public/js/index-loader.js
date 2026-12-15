'use strict';

(function loadMineradioIndexModules() {
  var globalScope = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this);
  var moduleCacheBust = String(Date.now());

  function readSyncText(path, bustCache) {
    var request = new XMLHttpRequest();
    var target = bustCache
      ? path + (path.indexOf('?') >= 0 ? '&' : '?') + 'v=' + moduleCacheBust
      : path;
    request.open('GET', target, false);
    request.send(null);

    if ((request.status < 200 || request.status >= 300) && request.status !== 0) {
      throw new Error('Failed to load Mineradio module: ' + path + ' (' + request.status + ')');
    }

    return request.responseText;
  }

  function injectInlineScript(code, sourceUrl) {
    var script = document.createElement('script');
    script.text = code + (sourceUrl ? '\n//# sourceURL=' + sourceUrl + '\n' : '');
    if (document.currentScript && document.currentScript.parentNode) {
      document.currentScript.parentNode.insertBefore(script, document.currentScript.nextSibling);
    } else if (document.head) {
      document.head.appendChild(script);
    }
  }

  function ensureManifest() {
    if (globalScope.MINERADIO_MODULE_MANIFEST && Array.isArray(globalScope.MINERADIO_MODULE_MANIFEST.coreModules)) {
      return globalScope.MINERADIO_MODULE_MANIFEST;
    }
    var manifestCode = readSyncText('js/module-manifest.js', false);
    injectInlineScript(manifestCode, 'mineradio-module-manifest.js');
    if (!globalScope.MINERADIO_MODULE_MANIFEST) {
      throw new Error('Failed to initialize MINERADIO_MODULE_MANIFEST');
    }
    return globalScope.MINERADIO_MODULE_MANIFEST;
  }

  var manifest = ensureManifest();
  var search = (globalScope.location && globalScope.location.search) || '';
  var useRawModules = /[?&]rawModules=1(?:&|$)/.test(search);

  if (!useRawModules && globalScope.__MINERADIO_CORE_BUNDLE_EXECUTED) {
    globalScope.__mineradioLoaderStats = { fetchMs: 0, evalMs: 0, nativeScriptTag: true };
  } else {
    var coreCode = '';
    var coreFetchStartedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!useRawModules) {
      try {
        coreCode = readSyncText('/js/mineradio-core.bundle.js', false);
      } catch (_) {
        coreCode = '';
      }
    }

    if (!coreCode) {
      coreCode = manifest.coreModules.map(function (modulePath) {
        return readSyncText(modulePath, true);
      }).join('\n');
    }
    var coreFetchMs = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - coreFetchStartedAt;

    var coreEvalStartedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    injectInlineScript(coreCode, 'mineradio-core-modules.js');
    var coreEvalMs = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - coreEvalStartedAt;
    globalScope.__mineradioLoaderStats = { fetchMs: coreFetchMs, evalMs: coreEvalMs, nativeScriptTag: false };
    if (globalScope.console && typeof globalScope.console.debug === 'function') {
      globalScope.console.debug('[MineradioPerf] core-bundle fetch ' + Math.round(coreFetchMs) + 'ms eval ' + Math.round(coreEvalMs) + 'ms');
    }
  }

  // gsap 调用点均有 window.gsap 守卫；异步加载避免阻塞首屏，短暂缺失优雅降级
  var gsapScript = document.createElement('script');
  gsapScript.src = 'vendor/gsap.min.js';
  gsapScript.async = true;
  (document.head || document.documentElement || document.body).appendChild(gsapScript);

  var loadedGroups = Object.create(null);
  var inflightGroups = Object.create(null);

  function loadExternalScript(path) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.async = false;
      script.src = path;
      script.onload = function () {
        resolve();
      };
      script.onerror = function (err) {
        reject(err instanceof Error ? err : new Error('Failed to load Mineradio feature script: ' + path));
      };
      (document.head || document.documentElement || document.body).appendChild(script);
    });
  }

  globalScope.ensureMineradioFeatureLoaded = function ensureMineradioFeatureLoaded(groupName) {
    if (loadedGroups[groupName]) {
      return Promise.resolve(true);
    }
    if (inflightGroups[groupName]) {
      return inflightGroups[groupName];
    }

    var files = manifest.lazyGroups && manifest.lazyGroups[groupName];
    if (!Array.isArray(files) || files.length === 0) {
      return Promise.reject(new Error('Unknown Mineradio feature group: ' + String(groupName)));
    }

    var chain = Promise.resolve();
    for (var i = 0; i < files.length; i++) {
      (function (filePath) {
        chain = chain.then(function () {
          return loadExternalScript(filePath);
        });
      })(files[i]);
    }

    var task = chain.then(function () {
      loadedGroups[groupName] = true;
      delete inflightGroups[groupName];
      return true;
    }, function (err) {
      delete inflightGroups[groupName];
      throw err;
    });

    inflightGroups[groupName] = task;
    return task;
  };
})();
