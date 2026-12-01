'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function requestOnce(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
  });
}

test('module manifest covers all 105 modules without duplicates or missing files', () => {
  const manifestPath = path.join(ROOT, 'public', 'js', 'module-manifest.js');
  assert.equal(fs.existsSync(manifestPath), true, 'public/js/module-manifest.js should exist');

  const manifest = require(manifestPath);
  assert.ok(Array.isArray(manifest.coreModules), 'coreModules should be an array');
  assert.ok(manifest.lazyGroups && typeof manifest.lazyGroups === 'object', 'lazyGroups should be an object');

  const expectedGroups = ['wallpaperLibrary', 'accountFlows', 'gestureControl', 'cuefield'];
  assert.deepEqual(Object.keys(manifest.lazyGroups).sort(), expectedGroups.slice().sort());

  const combined = [
    ...manifest.coreModules,
    ...manifest.lazyGroups.wallpaperLibrary,
    ...manifest.lazyGroups.accountFlows,
    ...manifest.lazyGroups.gestureControl,
    ...manifest.lazyGroups.cuefield,
  ];

  assert.equal(combined.length, 105, 'core + lazy groups should cover all 105 modules');
  assert.equal(new Set(combined).size, 105, 'manifest should not contain duplicate module paths');

  for (const relPath of combined) {
    const absPath = path.join(ROOT, 'public', relPath);
    assert.equal(fs.existsSync(absPath), true, `module should exist on disk: ${relPath}`);
  }

  const cuefield = manifest.lazyGroups.cuefield;
  assert.deepEqual(cuefield, [
    'js/modules/05-playback/16-cuefield-automix-core.js',
    'js/modules/05-playback/17-cuefield-timeline-executor.js',
    'js/modules/05-playback/17a-cuefield-bridge-engine.js',
    'js/modules/05-playback/17b-cuefield-source-loop.js',
    'js/modules/05-playback/18-cuefield-automix-integration.js',
  ]);
});

test('core bundle endpoint computes mtimeMs/size ETag, serves 304 when unchanged, and invalidates immediately on mtimeMs change', async () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSource, /\/js\/mineradio-core\.bundle\.js/);

  const prevPort = process.env.PORT;
  const prevHost = process.env.HOST;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  const server = require(path.join(ROOT, 'server.js'));
  process.env.PORT = prevPort;
  process.env.HOST = prevHost;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-bundle-test-'));
  let tempServer = null;
  try {
    assert.equal(typeof server.createCoreBundleHandler, 'function', 'server should expose createCoreBundleHandler');

    const modA = path.join(tempDir, 'a.js');
    const modB = path.join(tempDir, 'b.js');
    fs.writeFileSync(modA, 'window.__A = 1;\n', 'utf8');
    fs.writeFileSync(modB, 'window.__B = 2;\n', 'utf8');

    const handler = server.createCoreBundleHandler({
      publicDir: tempDir,
      coreModules: ['a.js', 'b.js'],
    });

    tempServer = http.createServer((req, res) => handler(req, res));
    await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));
    const { port } = tempServer.address();
    const baseUrl = `http://127.0.0.1:${port}/js/mineradio-core.bundle.js`;

    const first = await requestOnce(baseUrl);
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['content-type'], 'application/javascript; charset=utf-8');
    assert.equal(first.headers['cache-control'], 'public, max-age=3600, must-revalidate');
    assert.ok(first.headers.etag, 'ETag header should be present');
    assert.match(first.body, /window\.__A = 1;/);
    assert.match(first.body, /window\.__B = 2;/);

    const notModified = await requestOnce(baseUrl, { 'If-None-Match': first.headers.etag });
    assert.equal(notModified.statusCode, 304);
    assert.equal(notModified.headers.etag, first.headers.etag);

    const statB = fs.statSync(modB);
    const nextMtime = new Date(statB.mtimeMs + 5000);
    fs.utimesSync(modB, nextMtime, nextMtime);

    const afterTouch = await requestOnce(baseUrl, { 'If-None-Match': first.headers.etag });
    assert.equal(afterTouch.statusCode, 200);
    assert.notEqual(afterTouch.headers.etag, first.headers.etag, 'ETag must change immediately when a child module mtimeMs changes');
  } finally {
    if (tempServer) await new Promise((resolve) => tempServer.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ensureMineradioFeatureLoaded coalesces concurrent requests and clears failed cache for retry', async () => {
  const manifestCode = fs.readFileSync(path.join(ROOT, 'public', 'js', 'module-manifest.js'), 'utf8');
  const loaderCode = fs.readFileSync(path.join(ROOT, 'public', 'js', 'index-loader.js'), 'utf8');

  const scriptRequests = [];
  let failNextAccountFlow = true;
  const injectedScripts = [];

  function FakeXMLHttpRequest() {
    this.status = 0;
    this.responseText = '';
    this._url = '';
  }
  FakeXMLHttpRequest.prototype.open = function (_method, url) {
    this._url = url;
  };
  FakeXMLHttpRequest.prototype.send = function () {
    if (this._url.indexOf('mineradio-core.bundle.js') >= 0) {
      this.status = 200;
      this.responseText = 'window.__CORE_BUNDLE_LOADED = true;';
      return;
    }
    if (this._url.indexOf('js/module-manifest.js') >= 0) {
      this.status = 200;
      this.responseText = manifestCode;
      return;
    }
    this.status = 404;
    this.responseText = '';
  };

  const head = {
    appendChild(el) {
      if (el.src) {
        scriptRequests.push(el.src);
        setTimeout(() => {
          if (failNextAccountFlow && el.src.indexOf('08-account/') >= 0) {
            failNextAccountFlow = false;
            if (typeof el.onerror === 'function') el.onerror(new Error('network error'));
            return;
          }
          if (typeof el.onload === 'function') el.onload();
        }, 10);
      }
    },
  };

  const currentScript = {
    parentNode: {
      insertBefore(el) {
        injectedScripts.push(el.text || '');
      },
    },
    nextSibling: null,
  };

  const windowObj = {
    location: { search: '' },
  };
  const sandbox = {
    window: windowObj,
    globalThis: windowObj,
    XMLHttpRequest: FakeXMLHttpRequest,
    document: {
      head,
      currentScript,
      createElement(tag) {
        assert.equal(tag, 'script');
        return { tagName: 'SCRIPT', src: '', text: '', async: true, onload: null, onerror: null };
      },
    },
    setTimeout,
    clearTimeout,
    Promise,
    Error,
  };

  vm.runInNewContext(manifestCode, sandbox);
  vm.runInNewContext(loaderCode, sandbox);

  assert.equal(typeof windowObj.ensureMineradioFeatureLoaded, 'function');
  assert.ok(injectedScripts.some((txt) => txt.includes('__CORE_BUNDLE_LOADED')), 'default mode should load core bundle');

  const [r1, r2] = await Promise.all([
    windowObj.ensureMineradioFeatureLoaded('wallpaperLibrary'),
    windowObj.ensureMineradioFeatureLoaded('wallpaperLibrary'),
  ]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(
    scriptRequests.filter((s) => s.includes('03-wallpaper-engine-library.js')).length,
    1,
    'concurrent calls for wallpaperLibrary must issue only a single request'
  );

  await assert.rejects(() => windowObj.ensureMineradioFeatureLoaded('accountFlows'));
  const retryResult = await windowObj.ensureMineradioFeatureLoaded('accountFlows');
  assert.equal(retryResult, true);
  assert.equal(
    scriptRequests.filter((s) => s.includes('08-account/')).length,
    3,
    'after failed load, retry should re-request and complete both accountFlows scripts'
  );
});

test('core modules do not perform unguarded gestureRotation reads before gestureControl loads', () => {
  const manifest = require(path.join(ROOT, 'public', 'js', 'module-manifest.js'));
  for (const relPath of manifest.coreModules) {
    const src = fs.readFileSync(path.join(ROOT, 'public', relPath), 'utf8');
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!/\bgestureRotation\./.test(line)) continue;
      const contextWindow = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
      assert.match(
        contextWindow,
        /typeof gestureRotation !== ['"]undefined['"]/,
        `unguarded gestureRotation read in ${relPath}:${i + 1}: ${line.trim()}`
      );
    }
  }
});

test('setCamMode rolls back fx.cam when gestureControl lazy load fails', async () => {
  const bindingsPath = path.join(ROOT, 'public', 'js', 'modules', '07-fx', '07-bindings-shelf-immersive.js');
  const source = fs.readFileSync(bindingsPath, 'utf8');
  const start = source.indexOf('async function setCamMode(m)');
  const end = source.indexOf('\nif (typeof window.toggleGesturePlayerActions', start);
  assert.ok(start >= 0 && end > start, 'setCamMode should exist in 07-bindings-shelf-immersive.js');
  const fnSource = source.slice(start, end);

  const fx = { cam: 'off' };
  const toasts = [];
  let syncCalls = 0;
  const setCamMode = new Function(
    'fx',
    'window',
    'syncGestureCameraUi',
    'saveLyricLayout',
    'showToast',
    `${fnSource}\nreturn setCamMode;`
  )(
    fx,
    {
      ensureMineradioFeatureLoaded: async () => {
        throw new Error('network error');
      },
    },
    () => { syncCalls += 1; },
    () => {},
    (msg) => { toasts.push(msg); }
  );

  const ok = await setCamMode('gesture');
  assert.equal(ok, false);
  assert.equal(fx.cam, 'off', 'fx.cam must roll back to previous value when lazy load fails');
  assert.ok(syncCalls >= 1);
  assert.ok(toasts.length >= 1);
});

test('core bundle separates modules with newlines so trailing line comments cannot swallow next module', async () => {
  const prevPort = process.env.PORT;
  const prevHost = process.env.HOST;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  const server = require(path.join(ROOT, 'server.js'));
  process.env.PORT = prevPort;
  process.env.HOST = prevHost;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-bundle-newline-'));
  let tempServer = null;
  try {
    fs.writeFileSync(path.join(tempDir, 'a.js'), 'window.__FIRST = 1; // trailing comment', 'utf8');
    fs.writeFileSync(path.join(tempDir, 'b.js'), 'window.__SECOND = 2;', 'utf8');

    const handler = server.createCoreBundleHandler({
      publicDir: tempDir,
      coreModules: ['a.js', 'b.js'],
    });
    tempServer = http.createServer((req, res) => handler(req, res));
    await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));
    const { port } = tempServer.address();
    const res = await requestOnce(`http://127.0.0.1:${port}/js/mineradio-core.bundle.js`);
    assert.equal(res.statusCode, 200);

    const sandbox = { window: {} };
    vm.runInNewContext(res.body, sandbox);
    assert.equal(sandbox.window.__FIRST, 1);
    assert.equal(sandbox.window.__SECOND, 2);
  } finally {
    if (tempServer) await new Promise((resolve) => tempServer.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
