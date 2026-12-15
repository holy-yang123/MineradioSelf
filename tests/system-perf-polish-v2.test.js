'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('Stage 1: index.html removes render-blocking Google Fonts, uses local woff2 fonts, and activates native script bundle loading', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /fonts\.googleapis\.com/i, 'index.html must not block startup on external Google Fonts');
  assert.match(html, /<script src="js\/module-manifest\.js"><\/script>/);
  assert.match(html, /<script src="js\/mineradio-core\.bundle\.js"><\/script>/);

  for (const fontName of [
    'unifrakturcook-700.woff2',
    'cinzel-decorative-700.woff2',
    'cinzel-decorative-900.woff2',
  ]) {
    const fontPath = path.join(ROOT, 'public', 'assets', 'fonts', fontName);
    assert.equal(fs.existsSync(fontPath), true, `local font should exist: ${fontName}`);
    assert.ok(fs.statSync(fontPath).size > 4000, `local font should be non-empty: ${fontName}`);
  }

  const manifestCode = fs.readFileSync(path.join(ROOT, 'public', 'js', 'module-manifest.js'), 'utf8');
  const loaderCode = fs.readFileSync(path.join(ROOT, 'public', 'js', 'index-loader.js'), 'utf8');
  let xhrCalls = 0;
  function DisallowedSyncXHR() {
    xhrCalls += 1;
  }
  DisallowedSyncXHR.prototype.open = function () {};
  DisallowedSyncXHR.prototype.send = function () {};

  const windowObj = {
    location: { search: '' },
    __MINERADIO_CORE_BUNDLE_EXECUTED: true,
  };
  const sandbox = {
    window: windowObj,
    globalThis: windowObj,
    XMLHttpRequest: DisallowedSyncXHR,
    document: {
      head: { appendChild() {} },
      createElement() { return { tagName: 'SCRIPT', src: '', text: '', async: true }; },
    },
    Promise,
    Error,
  };
  vm.runInNewContext(manifestCode, sandbox);
  vm.runInNewContext(loaderCode, sandbox);
  assert.equal(xhrCalls, 0, 'index-loader must issue zero sync XHR calls when native bundle script already executed');
  assert.equal(windowObj.__mineradioLoaderStats.nativeScriptTag, true);
});

test('Stage 1: regular and internal-beta packaging configs enable asar and include all required server dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const beta = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.internal-beta.json'), 'utf8'));

  assert.equal(pkg.build.asar, true, 'production build should enable asar archive packaging');
  assert.equal(beta.asar, true, 'internal-beta build should enable asar archive packaging');
  assert.match(pkg.scripts['build:win:internal-beta'], /build-core-bundle\.js/, 'internal-beta script must build core bundle first');

  for (const requiredFile of [
    'http-util.js',
    'qishui-auth-v6.js',
    'qishui-qr-login.js',
    'qishui-auth-v6/**/*',
    'qishui-audio-decryptor/**/*',
    'cover-proxy-cache.js',
  ]) {
    assert.ok(pkg.build.files.includes(requiredFile), `package.json build.files missing ${requiredFile}`);
    assert.ok(beta.files.includes(requiredFile), `internal-beta files missing ${requiredFile}`);
  }

  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /public\/js\/mineradio-core\.bundle\.js/);
});

test('Stage 1 & 3: local server enforces local-only API origin check, blocks static path traversal, and supports static 304 ETag', async () => {
  const prevPort = process.env.PORT;
  const prevHost = process.env.HOST;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  delete require.cache[require.resolve(path.join(ROOT, 'server.js'))];
  const server = require(path.join(ROOT, 'server.js'));
  process.env.PORT = prevPort;
  process.env.HOST = prevHost;

  if (!server.listening) {
    await new Promise((resolve) => server.once('listening', resolve));
  }
  const { port } = server.address();
  const request = (urlPath, headers = {}) => new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}${urlPath}`, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });

  try {
    // 1. Cross-site malicious web origin must be rejected on /api/*
    const crossSite = await request('/api/app/version', { Origin: 'https://evil.example.com' });
    assert.equal(crossSite.statusCode, 403);

    // 2. Trusted localhost origin must succeed
    const localOrigin = await request('/api/app/version', { Origin: `http://127.0.0.1:${port}` });
    assert.equal(localOrigin.statusCode, 200);

    // 3. Encoded path traversal must never escape public/
    const traversal = await request('/%2e%2e/package.json');
    assert.ok(traversal.statusCode === 403 || traversal.statusCode === 404);

    // 4. Static assets return ETag and 304 on If-None-Match, and woff2 gets font/woff2 MIME
    const fontRes = await request('/assets/fonts/unifrakturcook-700.woff2');
    assert.equal(fontRes.statusCode, 200);
    assert.equal(fontRes.headers['content-type'], 'font/woff2');
    assert.ok(fontRes.headers.etag, 'static asset should include ETag');

    const font304 = await request('/assets/fonts/unifrakturcook-700.woff2', {
      'If-None-Match': fontRes.headers.etag,
    });
    assert.equal(font304.statusCode, 304);
  } finally {
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test('Stage 2: CSS strips hidden backdrop-filters, pauses hidden infinite animations, and animates #fx-panel on compositor transform', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'index.css'), 'utf8');
  assert.doesNotMatch(css, /transition:\s*right\s+\.55s/, '#fx-panel should not transition layout property right');
  assert.match(css, /html\s+\.upload-panel:not\(\.show\)/);
  assert.match(css, /html\s+body:not\(\.empty-home-active\)\s+#empty-home\s+\.home-hero/);
  assert.match(css, /animation-play-state:\s*paused\s*!important/);
});

test('Stage 3: dead app-memory.js is removed, Qishui auth exposes suspend + quit safety, and win-native-helper idles on BOUNDS NONE', async () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'desktop', 'app-memory.js')), false, 'unused desktop/app-memory.js should be removed');

  const qishuiAuthSource = fs.readFileSync(path.join(ROOT, 'qishui-auth-v6.js'), 'utf8');
  assert.match(qishuiAuthSource, /async suspend\(\)/);
  assert.match(qishuiAuthSource, /before-quit/);

  const helper = require(path.join(ROOT, 'desktop', 'win-native-helper'));
  assert.match(helper.HELPER_CS_SOURCE, /bool outside = \(b == null\);/);
  assert.match(helper.HELPER_CS_SOURCE, /--register-window-message/);

  if (process.platform === 'win32' && helper.findCscPath()) {
    const msgId = await helper.runWinNativeHelperJson(['--register-window-message', 'TaskbarCreated']);
    assert.ok(Number.isInteger(msgId) && msgId > 0, `expected positive TaskbarCreated message ID, got ${msgId}`);
  }
});

test('Stage 4: taskbar controls deduplicate 500ms thumbar rebuilds, skip hidden tray window, and restore buttons on show', () => {
  const { createTaskbarControls } = require(path.join(ROOT, 'desktop', 'taskbar-controls'));
  let visible = true;
  const calls = { progress: 0, thumbar: 0 };
  const win = {
    isDestroyed: () => false,
    isVisible: () => visible,
    setProgressBar: () => { calls.progress += 1; },
    setThumbarButtons: () => { calls.thumbar += 1; },
  };
  const controls = createTaskbarControls({
    getWindow: () => win,
    runAction: () => {},
    images: { prev: 'p', play: 'pl', pause: 'pa', next: 'n' },
  });

  // 20 periodic 500ms timeupdate ticks while playing: thumbar buttons must be set ONLY ONCE
  for (let i = 0; i < 20; i++) {
    controls.applyState({ playing: true, currentTime: i * 0.5, duration: 200 });
  }
  assert.equal(calls.thumbar, 1, 'thumbar buttons must not rebuild on every timeupdate while playing is unchanged');

  // Hide to tray -> zero taskbar COM calls while hidden
  visible = false;
  const beforeHiddenProgress = calls.progress;
  controls.applyState({ playing: true, currentTime: 50, duration: 200 });
  controls.applyState({ playing: false, currentTime: 50, duration: 200 });
  assert.equal(calls.progress, beforeHiddenProgress, 'hidden tray window should skip setProgressBar');
  assert.equal(calls.thumbar, 1, 'hidden tray window should skip setThumbarButtons');

  // Restore window from tray -> forceButtons re-applies thumbar buttons immediately
  visible = true;
  controls.applyState(controls.getState(), { forceButtons: true });
  assert.equal(calls.thumbar, 2, 'restoring window from tray should re-apply thumbar buttons');
});

test('Stage 4: single-key shortcuts ignore Ctrl/Alt/Meta combos and interactive button Space presses', () => {
  const shortcutsCode = fs.readFileSync(
    path.join(ROOT, 'public', 'js', 'modules', '10-shell', '01-viewport-resize-shortcuts.js'),
    'utf8'
  );
  let keydownHandler = null;
  const triggered = [];
  const sandbox = {
    window: { addEventListener() {} },
    document: {
      fullscreenElement: null,
      body: { classList: { contains: () => false } },
      getElementById: () => null,
      addEventListener(type, fn) {
        if (type === 'keydown') keydownHandler = fn;
      },
    },
    innerWidth: 1280,
    innerHeight: 720,
    desktopRuntimeState: { fullscreen: false },
    desktopFullscreenActive: false,
    immersiveMode: false,
    diyPlayerMode: true,
    freeCamera: { active: false },
    miniQueueOpen: false,
    shelfManager: null,
    applyRendererPowerMode() {},
    isTypingTarget: () => false,
    handleConfiguredLocalHotkey: () => false,
    shouldSuppressDefaultConfiguredHotkey: () => false,
    toggleFullscreen: () => triggered.push('fullscreen'),
    toggleImmersiveMode: () => triggered.push('immersive'),
    toggleFxPanel: () => triggered.push('fx'),
    toggleLyricsPanel: () => triggered.push('lyrics'),
    togglePlay: () => triggered.push('play'),
    nextTrack: () => triggered.push('next'),
    prevTrack: () => triggered.push('prev'),
    setTimeout,
  };
  vm.runInNewContext(shortcutsCode, sandbox);
  assert.equal(typeof keydownHandler, 'function');

  const fire = (overrides) => keydownHandler(Object.assign({
    code: '',
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    target: { closest: () => null },
    preventDefault() {},
    stopPropagation() {},
  }, overrides));

  // Modifier combos must NOT hijack user intent
  fire({ code: 'KeyF', ctrlKey: true });
  fire({ code: 'KeyP', ctrlKey: true });
  fire({ code: 'KeyI', ctrlKey: true, shiftKey: true });
  fire({ code: 'ArrowRight', altKey: true });
  fire({ code: 'Space', target: { closest: (sel) => (sel.includes('button') ? {} : null) } });
  assert.deepEqual(triggered, [], 'Ctrl/Alt combos and focused buttons must not trigger single-key player actions');

  // Plain single keys still work normally
  fire({ code: 'KeyF' });
  fire({ code: 'KeyI' });
  fire({ code: 'Space' });
  assert.deepEqual(triggered, ['fullscreen', 'immersive', 'play']);
});
