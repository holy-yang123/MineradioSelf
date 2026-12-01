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

test('ensureDiskInitialized cleans up stale .tmp files and concurrent disk writes serialize safely', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-tmp-cleanup-');
  const staleTmp = path.join(cacheDir, 'deadbeef.123.tmp');
  fs.writeFileSync(staleTmp, 'partial-crash-data');
  try {
    const cache = createCoverProxyCache({
      cacheDir,
      memoryLimitBytes: 100,
      diskLimitBytes: 120,
      maxEntryBytes: 100,
    });

    await Promise.all([
      cache.getOrFetch('https://img.example.com/w1.jpg', async () => ({
        status: 200,
        contentType: 'image/jpeg',
        buffer: Buffer.alloc(60, 1),
      })),
      cache.getOrFetch('https://img.example.com/w2.jpg', async () => ({
        status: 200,
        contentType: 'image/jpeg',
        buffer: Buffer.alloc(60, 2),
      })),
      cache.getOrFetch('https://img.example.com/w3.jpg', async () => ({
        status: 200,
        contentType: 'image/jpeg',
        buffer: Buffer.alloc(60, 3),
      })),
    ]);

    assert.equal(fs.existsSync(staleTmp), false);
    const stats = cache.getStats();
    assert.ok(stats.diskBytes <= 120);
  } finally {
    cleanupDir(cacheDir);
  }
});

test('fetcher rejection clears inFlight so subsequent retries succeed', async () => {
  const { createCoverProxyCache } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-retry-');
  try {
    const cache = createCoverProxyCache({ cacheDir });
    let attempts = 0;
    const url = 'https://img.example.com/flaky.jpg';

    await assert.rejects(
      Promise.all([
        cache.getOrFetch(url, async () => {
          attempts += 1;
          await new Promise((r) => setTimeout(r, 10));
          throw new Error('upstream boom');
        }),
        cache.getOrFetch(url, async () => {
          attempts += 1;
          throw new Error('should coalesce');
        }),
      ]),
      /upstream boom/
    );
    assert.equal(attempts, 1);
    assert.equal(cache.getStats().inFlightCount, 0);

    const payload = Buffer.from('recovered-image');
    const recovered = await cache.getOrFetch(url, async () => {
      attempts += 1;
      return { status: 200, contentType: 'image/jpeg', buffer: payload };
    });
    assert.equal(attempts, 2);
    assert.equal(recovered.status, 200);
    assert.deepEqual(recovered.buffer, payload);
  } finally {
    cleanupDir(cacheDir);
  }
});

function createMockRes() {
  const res = {
    statusCode: null,
    headers: {},
    headersSent: false,
    body: null,
    ended: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers || {};
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      }
      this.ended = true;
    },
  };
  return res;
}

test('handleCoverProxyRequest handles 200 caching, non-cacheable no-store, 204/304, 502 fallback, 504 abort, and 400 validation', async () => {
  const { createCoverProxyCache, handleCoverProxyRequest } = require(path.join(root, 'cover-proxy-cache'));
  const cacheDir = makeTempDir('cover-route-');
  try {
    const cache = createCoverProxyCache({ cacheDir });
    const imgBuf = Buffer.from('png-binary-payload');
    let upstreamCalls = 0;

    // 1. 200 image/* response -> cached + Cache-Control: public, max-age=86400
    const res1 = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/cover.png',
      res: res1,
      cache,
      fetchImpl: async () => {
        upstreamCalls += 1;
        return {
          status: 200,
          headers: new Map([['content-type', 'image/png']]),
          arrayBuffer: async () => imgBuf,
        };
      },
    });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers['Content-Type'], 'image/png');
    assert.equal(res1.headers['Content-Length'], String(imgBuf.length));
    assert.equal(res1.headers['Access-Control-Allow-Origin'], '*');
    assert.equal(res1.headers['Cross-Origin-Resource-Policy'], 'cross-origin');
    assert.equal(res1.headers['Cache-Control'], 'public, max-age=86400');
    assert.deepEqual(res1.body, imgBuf);

    // Second request hits cache without calling fetchImpl
    const res1Hit = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/cover.png',
      res: res1Hit,
      cache,
      fetchImpl: async () => {
        upstreamCalls += 1;
        throw new Error('should not fetch');
      },
    });
    assert.equal(upstreamCalls, 1);
    assert.equal(res1Hit.statusCode, 200);
    assert.equal(res1Hit.headers['Cache-Control'], 'public, max-age=86400');
    assert.deepEqual(res1Hit.body, imgBuf);

    // 2. Non-200 and non-image/* -> Cache-Control: no-store
    const res404 = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/missing.jpg',
      res: res404,
      cache,
      fetchImpl: async () => ({
        status: 404,
        headers: new Map([['content-type', 'image/jpeg']]),
        arrayBuffer: async () => Buffer.from('not found'),
      }),
    });
    assert.equal(res404.statusCode, 404);
    assert.equal(res404.headers['Cache-Control'], 'no-store');

    const resHtml = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/blocked.jpg',
      res: resHtml,
      cache,
      fetchImpl: async () => ({
        status: 200,
        headers: new Map([['content-type', 'text/html; charset=utf-8']]),
        arrayBuffer: async () => Buffer.from('<html>blocked</html>'),
      }),
    });
    assert.equal(resHtml.statusCode, 200);
    assert.equal(resHtml.headers['Cache-Control'], 'no-store');

    // 3. 204 / 304 -> omit Content-Length and Cache-Control: no-store
    const res204 = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/empty.jpg',
      res: res204,
      cache,
      fetchImpl: async () => ({
        status: 204,
        headers: new Map([['content-type', 'image/jpeg'], ['content-length', '0']]),
        arrayBuffer: async () => Buffer.alloc(0),
      }),
    });
    assert.equal(res204.statusCode, 204);
    assert.equal('Content-Length' in res204.headers, false);
    assert.equal(res204.headers['Cache-Control'], 'no-store');

    // 4. Invalid/zero status -> fallback to 502 and Cache-Control: no-store
    const resInvalidStatus = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/zero-status.jpg',
      res: resInvalidStatus,
      cache: {
        getOrFetch: async () => ({ status: 0, contentType: 'image/jpeg', buffer: Buffer.alloc(0) }),
      },
    });
    assert.equal(resInvalidStatus.statusCode, 502);
    assert.equal(resInvalidStatus.headers['Cache-Control'], 'no-store');

    // 5. AbortError -> 504 with CORS header
    const resAbort = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'https://img.example.com/timeout.jpg',
      res: resAbort,
      cache,
      timeoutMs: 15,
      fetchImpl: (_url, opts) => new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    });
    assert.equal(resAbort.statusCode, 504);
    assert.equal(resAbort.headers['Access-Control-Allow-Origin'], '*');
    assert.equal(resAbort.headers['Cache-Control'], 'no-store');

    // 6. Invalid URL -> 400 with CORS header
    const resBadUrl = createMockRes();
    await handleCoverProxyRequest({
      coverUrl: 'file:///etc/passwd',
      res: resBadUrl,
      cache,
    });
    assert.equal(resBadUrl.statusCode, 400);
    assert.equal(resBadUrl.headers['Access-Control-Allow-Origin'], '*');
  } finally {
    cleanupDir(cacheDir);
  }
});

test('server.js wires handleCoverProxyRequest and packaging manifests include cover-proxy-cache.js', () => {
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSource, /require\(['"]\.\/cover-proxy-cache['"]\)/);
  assert.match(serverSource, /createCoverProxyCache\s*\(/);

  const coverRouteMatch = serverSource.match(/if\s*\(pn === '\/api\/cover'\)\s*\{[\s\S]*?(?=\n\s*if\s*\(pn === '\/api\/audio'\))/);
  assert.ok(coverRouteMatch, '/api/cover route block should exist');
  assert.match(coverRouteMatch[0], /handleCoverProxyRequest\s*\(/);

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.build.files) && pkg.build.files.includes('cover-proxy-cache.js'));

  const beta = JSON.parse(fs.readFileSync(path.join(root, 'electron-builder.internal-beta.json'), 'utf8'));
  assert.ok(Array.isArray(beta.files) && beta.files.includes('cover-proxy-cache.js'));
});
