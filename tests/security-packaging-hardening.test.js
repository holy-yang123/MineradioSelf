'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

test('packaging manifests exclude duplicate core modules and unused preview.gif while retaining all lazyGroups', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const beta = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.internal-beta.json'), 'utf8'));
  const manifest = require(path.join(ROOT, 'public', 'js', 'module-manifest.js'));

  const allLazyFiles = Object.values(manifest.lazyGroups || {}).flat().map((rel) => `public/${rel}`);
  assert.ok(allLazyFiles.length >= 9, 'expected lazyGroups modules to be present');

  for (const [label, files] of [['package.json', pkg.build.files], ['internal-beta', beta.files]]) {
    assert.ok(files.includes('!public/js/modules/**/*'), `${label} must exclude bundled core modules directory`);
    assert.ok(files.includes('!public/sonic-topography-preset.js'), `${label} must exclude bundled sonic-topography-preset.js`);
    assert.ok(files.includes('!public/sonic-workshop-preset.js'), `${label} must exclude bundled sonic-workshop-preset.js`);
    assert.ok(files.includes('!public/vendor/sonic-workshop/preview.gif'), `${label} must exclude unused preview.gif`);

    const excludeModulesIdx = files.indexOf('!public/js/modules/**/*');
    for (const lazyFile of allLazyFiles) {
      const includeIdx = files.indexOf(lazyFile);
      assert.ok(
        includeIdx > excludeModulesIdx,
        `${label} must explicitly re-include lazy module ${lazyFile} after !public/js/modules/**/*`
      );
    }
  }
});

test('desktop windows enforce sandbox:true and route clipboard through trusted main-window IPC', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'preload.js'), 'utf8');

  assert.doesNotMatch(mainSrc, /sandbox:\s*false/, 'desktop/main.js must not disable Chromium sandbox on BrowserWindows');
  assert.match(mainSrc, /ipcMain\.handle\('mineradio-clipboard-write-text'/);
  assert.match(mainSrc, /ipcMain\.handle\('mineradio-clipboard-read-text'/);
  assert.doesNotMatch(preloadSrc.split(/\r?\n/)[0], /\bclipboard\b/, 'sandboxed desktop/preload.js must not import Electron clipboard directly');
  assert.doesNotMatch(preloadSrc, /\bclipboard\.(?:readText|writeText)\b/, 'sandboxed desktop/preload.js must not call clipboard directly');
  assert.match(preloadSrc, /ipcRenderer\.invoke\('mineradio-clipboard-write-text'/);
  assert.match(preloadSrc, /ipcRenderer\.invoke\('mineradio-clipboard-read-text'/);
});

test('isSafePublicProxyUrl blocks loopback, private LAN, link-local, IPv6-mapped private, and non-HTTP URLs while allowing public URLs', () => {
  const { isSafePublicProxyUrl } = require(path.join(ROOT, 'http-util.js'));

  const blocked = [
    '',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://127.0.0.1:3000/api/app/version',
    'http://localhost:3000/',
    'http://sub.localhost/test.png',
    'http://my-printer.local/cover.jpg',
    'http://0.0.0.0/x.png',
    'http://10.0.0.1/secret.mp3',
    'http://172.16.5.9/secret.mp3',
    'http://192.168.1.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/internal',
    'http://[::1]:3000/',
    'http://[::ffff:127.0.0.1]:3000/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://2130706433/',
    'http://0x7f000001/',
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicProxyUrl(url), false, `expected blocked proxy URL: ${url}`);
  }

  const allowed = [
    'https://p1.music.126.net/abc/123.jpg',
    'https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg',
    'http://imge.kugou.com/stdmusic/20240101/test.jpg',
    'https://v1.qishui.com/audio.m4a#auth=token',
    'https://img.example.com/cover.png',
  ];
  for (const url of allowed) {
    assert.equal(isSafePublicProxyUrl(url), true, `expected allowed public URL: ${url}`);
  }
});

test('cover and audio proxy routes reject loopback/private target URLs with 400 and server user caches stay bounded', async () => {
  const { createCoverProxyCache, handleCoverProxyRequest } = require(path.join(ROOT, 'cover-proxy-cache.js'));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mineradio-ssrf-test-'));
  try {
    const cache = createCoverProxyCache({ cacheDir });
    let fetched = false;
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      writeHead(code, hdrs) { this.statusCode = code; this.headers = hdrs || {}; },
      end(chunk) { this.body = chunk ? String(chunk) : ''; },
    };
    await handleCoverProxyRequest({
      coverUrl: 'http://127.0.0.1:3000/api/app/version',
      res,
      cache,
      fetchImpl: async () => {
        fetched = true;
        throw new Error('must not call fetchImpl for private URL');
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(fetched, false);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSrc, /qqLikedPlaylistCoverByUser\.size > 64/);
  assert.match(serverSrc, /qqVipInfoCache\.size > 64/);
  assert.match(serverSrc, /neteaseVipInfoCache\.size > 64/);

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
  try {
    const audioRes = await new Promise((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${port}/api/audio?url=${encodeURIComponent('http://127.0.0.1:' + port + '/api/app/version')}`,
        (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolve({ statusCode: r.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
    });
    assert.equal(audioRes.statusCode, 400);
    assert.match(audioRes.body, /Invalid audio url/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
