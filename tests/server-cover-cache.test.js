'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'mineradio-cover-test-'));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

test('concurrent getOrFetch calls for the same URL coalesce into a single fetcher invocation', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-coalesce-');
  try {
    const cache = createCoverProxyCache({ cacheDir });
    let fetchCalls = 0;
    const payload = Buffer.from('fake-jpeg-bytes-coalesce');

    const fetcher = async () => {
      fetchCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { status: 200, contentType: 'image/jpeg', buffer: payload };
    };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => cache.getOrFetch('https://img.example.com/a.jpg', fetcher))
    );

    assert.equal(fetchCalls, 1);
    for (const r of results) {
      assert.equal(r.status, 200);
      assert.equal(r.contentType, 'image/jpeg');
      assert.deepEqual(r.buffer, payload);
    }
  } finally {
    cleanupDir(cacheDir);
  }
});

test('memory LRU hit and disk LRU hit avoid re-invoking fetcher', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-hit-');
  try {
    const cache1 = createCoverProxyCache({
      cacheDir,
      memoryLimitBytes: 100,
      diskLimitBytes: 1000,
      maxEntryBytes: 100,
    });
    let fetchCalls = 0;
    const bufA = Buffer.alloc(60, 0xaa);
    const bufB = Buffer.alloc(60, 0xbb);

    await cache1.getOrFetch('https://img.example.com/1.png', async () => {
      fetchCalls += 1;
      return { status: 200, contentType: 'image/png', buffer: bufA };
    });
    assert.equal(fetchCalls, 1);

    // Memory hit
    const memHit = await cache1.getOrFetch('https://img.example.com/1.png', async () => {
      fetchCalls += 1;
      return { status: 200, contentType: 'image/png', buffer: bufA };
    });
    assert.equal(fetchCalls, 1);
    assert.deepEqual(memHit.buffer, bufA);

    // Insert B (60B) -> evicts A from 100B memory LRU, but A stays on disk
    await cache1.getOrFetch('https://img.example.com/2.png', async () => {
      fetchCalls += 1;
      return { status: 200, contentType: 'image/png', buffer: bufB };
    });
    assert.equal(fetchCalls, 2);

    // Disk hit on same instance after memory eviction
    const diskHitSameInstance = await cache1.getOrFetch('https://img.example.com/1.png', async () => {
      fetchCalls += 1;
      return { status: 200, contentType: 'image/png', buffer: bufA };
    });
    assert.equal(fetchCalls, 2);
    assert.equal(diskHitSameInstance.contentType, 'image/png');
    assert.deepEqual(diskHitSameInstance.buffer, bufA);

    // Disk hit on a fresh instance with empty memory
    const cache2 = createCoverProxyCache({
      cacheDir,
      memoryLimitBytes: 100,
      diskLimitBytes: 1000,
      maxEntryBytes: 100,
    });
    const diskHitNewInstance = await cache2.getOrFetch('https://img.example.com/2.png', async () => {
      fetchCalls += 1;
      return { status: 200, contentType: 'image/png', buffer: bufB };
    });
    assert.equal(fetchCalls, 2);
    assert.deepEqual(diskHitNewInstance.buffer, bufB);
  } finally {
    cleanupDir(cacheDir);
  }
});

test('memory and disk LRU evict least-recently-used entries when exceeding limits', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-evict-');
  try {
    const cache = createCoverProxyCache({
      cacheDir,
      memoryLimitBytes: 100,
      diskLimitBytes: 120,
      maxEntryBytes: 100,
    });
    const calls = { a: 0, b: 0, c: 0 };
    const mk = (byte) => Buffer.alloc(50, byte);

    await cache.getOrFetch('https://img.example.com/a.jpg', async () => {
      calls.a += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(1) };
    });
    await cache.getOrFetch('https://img.example.com/b.jpg', async () => {
      calls.b += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(2) };
    });

    // Touch A so B becomes the LRU entry in both memory and disk
    await cache.getOrFetch('https://img.example.com/a.jpg', async () => {
      calls.a += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(1) };
    });
    assert.equal(calls.a, 1);

    // Add C (50B): total 150B > 100B mem & > 120B disk -> evicts B, keeps A and C
    await cache.getOrFetch('https://img.example.com/c.jpg', async () => {
      calls.c += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(3) };
    });
    assert.equal(calls.c, 1);

    // A must still be cached (no new fetch)
    await cache.getOrFetch('https://img.example.com/a.jpg', async () => {
      calls.a += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(1) };
    });
    assert.equal(calls.a, 1);

    // B must have been evicted from both memory and disk -> triggers fetch again
    await cache.getOrFetch('https://img.example.com/b.jpg', async () => {
      calls.b += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: mk(2) };
    });
    assert.equal(calls.b, 2);
  } finally {
    cleanupDir(cacheDir);
  }
});

test('entries larger than single-entry memory cap skip memory LRU without throwing', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-single-cap-');
  try {
    const cache = createCoverProxyCache({
      cacheDir,
      memoryLimitBytes: 24 * 1024 * 1024,
      maxEntryBytes: 100,
      diskLimitBytes: 1024,
    });
    let calls = 0;
    const bigBuf = Buffer.alloc(200, 0x55);
    const r1 = await cache.getOrFetch('https://img.example.com/big.jpg', async () => {
      calls += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: bigBuf };
    });
    assert.equal(calls, 1);
    assert.deepEqual(r1.buffer, bigBuf);

    const stats = cache.getStats();
    assert.equal(stats.memoryBytes, 0);
    assert.equal(stats.memoryEntries, 0);

    // Still served from disk cache
    const r2 = await cache.getOrFetch('https://img.example.com/big.jpg', async () => {
      calls += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: bigBuf };
    });
    assert.equal(calls, 1);
    assert.deepEqual(r2.buffer, bigBuf);
  } finally {
    cleanupDir(cacheDir);
  }
});

test('non-200 or non-image responses pass through uncached without throwing', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-noncache-');
  try {
    const cache = createCoverProxyCache({ cacheDir });
    let calls404 = 0;
    const res404a = await cache.getOrFetch('https://img.example.com/missing.jpg', async () => {
      calls404 += 1;
      return { status: 404, contentType: 'image/jpeg', buffer: Buffer.from('not found') };
    });
    const res404b = await cache.getOrFetch('https://img.example.com/missing.jpg', async () => {
      calls404 += 1;
      return { status: 404, contentType: 'image/jpeg', buffer: Buffer.from('not found') };
    });
    assert.equal(calls404, 2);
    assert.equal(res404a.status, 404);
    assert.equal(res404b.status, 404);

    let callsHtml = 0;
    const resHtml1 = await cache.getOrFetch('https://img.example.com/challenge.jpg', async () => {
      callsHtml += 1;
      return { status: 200, contentType: 'text/html; charset=utf-8', buffer: Buffer.from('<html>blocked</html>') };
    });
    const resHtml2 = await cache.getOrFetch('https://img.example.com/challenge.jpg', async () => {
      callsHtml += 1;
      return { status: 200, contentType: 'text/html; charset=utf-8', buffer: Buffer.from('<html>blocked</html>') };
    });
    assert.equal(callsHtml, 2);
    assert.equal(resHtml1.status, 200);
    assert.equal(resHtml2.contentType, 'text/html; charset=utf-8');
    assert.equal(cache.getStats().memoryEntries, 0);
    assert.equal(cache.getStats().diskEntries, 0);
  } finally {
    cleanupDir(cacheDir);
  }
});

test('disk read/write errors fail open without breaking response', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const tmpFile = path.join(os.tmpdir(), `mineradio-not-a-dir-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  fs.writeFileSync(tmpFile, 'occupied');
  try {
    // Passing a regular file path as cacheDir forces mkdir/write errors on disk operations
    const cache = createCoverProxyCache({ cacheDir: path.join(tmpFile, 'nested') });
    const img = Buffer.from('ok-image-bytes');
    let calls = 0;
    const r1 = await cache.getOrFetch('https://img.example.com/fail-open.webp', async () => {
      calls += 1;
      return { status: 200, contentType: 'image/webp', buffer: img };
    });
    assert.equal(calls, 1);
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.buffer, img);

    // Memory LRU still works even when disk fails
    const r2 = await cache.getOrFetch('https://img.example.com/fail-open.webp', async () => {
      calls += 1;
      return { status: 200, contentType: 'image/webp', buffer: img };
    });
    assert.equal(calls, 1);
    assert.deepEqual(r2.buffer, img);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) {}
  }
});

test('default limits and cacheDir respect requirements and MINERADIO_COVER_CACHE_DIR', () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const prevEnv = process.env.MINERADIO_COVER_CACHE_DIR;
  try {
    delete process.env.MINERADIO_COVER_CACHE_DIR;
    const defaultCache = createCoverProxyCache();
    const s1 = defaultCache.getStats();
    assert.equal(s1.memoryLimitBytes, 24 * 1024 * 1024);
    assert.equal(s1.maxEntryBytes, 2 * 1024 * 1024);
    assert.equal(s1.diskLimitBytes, 128 * 1024 * 1024);
    assert.equal(s1.cacheDir, path.join(os.tmpdir(), 'mineradio-cover-cache'));

    const customDir = path.join(os.tmpdir(), 'mineradio-env-cover-cache-test');
    process.env.MINERADIO_COVER_CACHE_DIR = customDir;
    const envCache = createCoverProxyCache();
    assert.equal(envCache.getStats().cacheDir, customDir);
  } finally {
    if (prevEnv === undefined) delete process.env.MINERADIO_COVER_CACHE_DIR;
    else process.env.MINERADIO_COVER_CACHE_DIR = prevEnv;
  }
});

test('server.js wires cover-proxy-cache into /api/cover with required headers and abort timeout', () => {
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSource, /require\(['"]\.\/cover-proxy-cache['"]\)/);
  assert.match(serverSource, /createCoverProxyCache\s*\(/);

  const coverRouteMatch = serverSource.match(/if\s*\(pn === '\/api\/cover'\)\s*\{[\s\S]*?(?=\n\s*if\s*\(pn === '\/api\/audio'\))/);
  assert.ok(coverRouteMatch, '/api/cover route block should exist');
  const routeCode = coverRouteMatch[0];
  assert.match(routeCode, /coverProxyCache\.getOrFetch\s*\(/);
  assert.match(routeCode, /AbortController|fetchWithTimeout/);
  assert.match(routeCode, /'Content-Type'/);
  assert.match(routeCode, /'Content-Length'/);
  assert.match(routeCode, /'Access-Control-Allow-Origin':\s*'\*'/);
  assert.match(routeCode, /'Cross-Origin-Resource-Policy':\s*'cross-origin'/);
  assert.match(routeCode, /'Cache-Control':\s*'public, max-age=86400'/);
});
