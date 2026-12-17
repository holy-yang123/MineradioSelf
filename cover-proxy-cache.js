'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isSafePublicProxyUrl } = require('./http-util');

const DEFAULT_MEMORY_LIMIT_BYTES = 24 * 1024 * 1024; // 24MB
const DEFAULT_MAX_ENTRY_BYTES = 2 * 1024 * 1024; // 2MB
const DEFAULT_DISK_LIMIT_BYTES = 128 * 1024 * 1024; // 128MB
const CACHE_MAGIC = Buffer.from('MRCC');
const CACHE_FILE_EXT = '.cache';
const MAX_META_BYTES = 64 * 1024;

function resolveCacheDir(explicitDir) {
  if (typeof explicitDir === 'string' && explicitDir.trim()) {
    return explicitDir.trim();
  }
  const envDir = process.env.MINERADIO_COVER_CACHE_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return envDir.trim();
  }
  return path.join(os.tmpdir(), 'mineradio-cover-cache');
}

function hashUrl(url) {
  return crypto.createHash('sha256').update(String(url)).digest('hex');
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return Buffer.from(value);
  return Buffer.alloc(0);
}

function normalizeFetchedResponse(raw) {
  if (!raw || typeof raw !== 'object') {
    return { status: 502, contentType: '', contentLength: null, buffer: Buffer.alloc(0) };
  }
  const status = Number(raw.status) || 0;
  const contentType = typeof raw.contentType === 'string' ? raw.contentType : '';
  const contentLength = raw.contentLength != null ? String(raw.contentLength) : null;
  const buffer = toBuffer(raw.buffer);
  return { status, contentType, contentLength, buffer };
}

function isCacheableResponse(res) {
  return Boolean(
    res &&
    res.status === 200 &&
    /^image\//i.test(String(res.contentType || '').trim())
  );
}

function encodeCacheFile(url, contentType, buffer) {
  const metaJson = Buffer.from(JSON.stringify({
    url: String(url),
    contentType: String(contentType || ''),
    size: buffer.length,
  }), 'utf8');
  const header = Buffer.allocUnsafe(8);
  CACHE_MAGIC.copy(header, 0);
  header.writeUInt32BE(metaJson.length, 4);
  return Buffer.concat([header, metaJson, buffer]);
}

function decodeCacheFile(rawBuf) {
  if (!Buffer.isBuffer(rawBuf) || rawBuf.length < 8) return null;
  if (!rawBuf.subarray(0, 4).equals(CACHE_MAGIC)) return null;
  const metaLen = rawBuf.readUInt32BE(4);
  if (metaLen === 0 || metaLen > MAX_META_BYTES || 8 + metaLen > rawBuf.length) return null;
  let meta;
  try {
    meta = JSON.parse(rawBuf.subarray(8, 8 + metaLen).toString('utf8'));
  } catch (_) {
    return null;
  }
  if (!meta || typeof meta.url !== 'string' || typeof meta.contentType !== 'string') return null;
  const payload = rawBuf.subarray(8 + metaLen);
  if (payload.length !== Number(meta.size)) return null;
  return {
    url: meta.url,
    contentType: meta.contentType,
    buffer: payload,
  };
}

async function readCacheFileMeta(filePath) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const head = Buffer.alloc(8);
    const r1 = await fh.read(head, 0, 8, 0);
    if (r1.bytesRead < 8 || !head.subarray(0, 4).equals(CACHE_MAGIC)) return null;
    const metaLen = head.readUInt32BE(4);
    if (metaLen === 0 || metaLen > MAX_META_BYTES) return null;
    const metaBuf = Buffer.alloc(metaLen);
    const r2 = await fh.read(metaBuf, 0, metaLen, 8);
    if (r2.bytesRead < metaLen) return null;
    const meta = JSON.parse(metaBuf.toString('utf8'));
    if (!meta || typeof meta.url !== 'string' || typeof meta.contentType !== 'string') return null;
    const stat = await fh.stat();
    const payloadSize = stat.size - 8 - metaLen;
    if (payloadSize < 0 || payloadSize !== Number(meta.size)) return null;
    return {
      url: meta.url,
      contentType: meta.contentType,
      size: payloadSize,
      mtimeMs: stat.mtimeMs,
    };
  } catch (_) {
    return null;
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Creates a two-level (memory LRU + disk LRU) cover proxy cache with in-flight request coalescing.
 */
function createCoverProxyCache(options = {}) {
  const cacheDir = resolveCacheDir(options.cacheDir);
  const memoryLimitBytes = options.memoryLimitBytes === undefined
    ? DEFAULT_MEMORY_LIMIT_BYTES
    : Math.max(0, Number(options.memoryLimitBytes) || 0);
  const maxEntryBytes = options.maxEntryBytes === undefined
    ? DEFAULT_MAX_ENTRY_BYTES
    : Math.max(0, Number(options.maxEntryBytes) || 0);
  const diskLimitBytes = options.diskLimitBytes === undefined
    ? DEFAULT_DISK_LIMIT_BYTES
    : Math.max(0, Number(options.diskLimitBytes) || 0);

  const memMap = new Map();
  let memoryBytes = 0;

  const diskIndex = new Map();
  let diskBytes = 0;
  let diskReady = false;
  let diskDisabled = false;
  let diskInitPromise = null;

  const inFlight = new Map();
  let diskMutationQueue = Promise.resolve();

  function enqueueDiskMutation(task) {
    const next = diskMutationQueue.then(task, task);
    diskMutationQueue = next.catch(() => {});
    return next;
  }

  function touchDiskIndex(key) {
    const existing = diskIndex.get(key);
    if (!existing) return;
    diskIndex.delete(key);
    diskIndex.set(key, existing);
  }

  function getFromMemory(key) {
    const entry = memMap.get(key);
    if (!entry) return null;
    memMap.delete(key);
    memMap.set(key, entry);
    touchDiskIndex(key);
    return {
      status: 200,
      contentType: entry.contentType,
      contentLength: String(entry.size),
      buffer: entry.buffer,
    };
  }

  function setMemory(key, entry) {
    const size = entry.buffer.length;
    if (memoryLimitBytes <= 0 || size > maxEntryBytes || size > memoryLimitBytes) {
      return;
    }
    const existing = memMap.get(key);
    if (existing) {
      memoryBytes -= existing.size;
      memMap.delete(key);
    }
    while (memoryBytes + size > memoryLimitBytes && memMap.size > 0) {
      const oldestKey = memMap.keys().next().value;
      const oldest = memMap.get(oldestKey);
      memMap.delete(oldestKey);
      if (oldest) memoryBytes -= oldest.size;
    }
    memMap.set(key, {
      contentType: entry.contentType,
      buffer: entry.buffer,
      size,
    });
    memoryBytes += size;
  }

  function removeDiskIndexEntry(key) {
    const existing = diskIndex.get(key);
    if (!existing) return;
    diskBytes -= existing.size;
    if (diskBytes < 0) diskBytes = 0;
    diskIndex.delete(key);
  }

  async function evictDiskIfNeeded() {
    while (diskBytes > diskLimitBytes && diskIndex.size > 0) {
      const oldestKey = diskIndex.keys().next().value;
      const oldest = diskIndex.get(oldestKey);
      removeDiskIndexEntry(oldestKey);
      if (oldest && oldest.filePath) {
        await fs.promises.unlink(oldest.filePath).catch(() => {});
      }
    }
  }

  async function ensureDiskInitialized() {
    if (diskReady || diskDisabled || diskLimitBytes <= 0) return;
    if (diskInitPromise) {
      await diskInitPromise;
      return;
    }
    diskInitPromise = (async () => {
      try {
        await fs.promises.mkdir(cacheDir, { recursive: true });
        const entries = await fs.promises.readdir(cacheDir, { withFileTypes: true });
        const discovered = [];
        const fileEntries = entries.filter((d) => d.isFile());
        const CONCURRENCY = 16;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(CONCURRENCY, fileEntries.length) }, async () => {
          while (cursor < fileEntries.length) {
            const dirent = fileEntries[cursor++];
            const filePath = path.join(cacheDir, dirent.name);
            if (dirent.name.endsWith('.tmp')) {
              await fs.promises.unlink(filePath).catch(() => {});
              continue;
            }
            if (!dirent.name.endsWith(CACHE_FILE_EXT)) continue;
            const key = dirent.name.slice(0, -CACHE_FILE_EXT.length);
            const meta = await readCacheFileMeta(filePath);
            if (!meta) {
              await fs.promises.unlink(filePath).catch(() => {});
              continue;
            }
            discovered.push({
              key,
              filePath,
              size: meta.size,
              contentType: meta.contentType,
              url: meta.url,
              mtimeMs: meta.mtimeMs,
            });
          }
        });
        await Promise.all(workers);
        discovered.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const item of discovered) {
          diskIndex.set(item.key, {
            filePath: item.filePath,
            size: item.size,
            contentType: item.contentType,
            url: item.url,
          });
          diskBytes += item.size;
        }
        await evictDiskIfNeeded();
        diskReady = true;
      } catch (_) {
        diskDisabled = true;
      }
    })();
    await diskInitPromise;
  }

  const pendingDiskWrites = new Map();

  async function readFromDisk(key, url) {
    try {
      const pendingWrite = pendingDiskWrites.get(key);
      if (pendingWrite) await pendingWrite;
      await ensureDiskInitialized();
      if (diskDisabled || diskLimitBytes <= 0) return null;
      const entry = diskIndex.get(key);
      if (!entry) return null;
      const raw = await fs.promises.readFile(entry.filePath);
      const decoded = decodeCacheFile(raw);
      if (!decoded || decoded.url !== url) {
        removeDiskIndexEntry(key);
        await fs.promises.unlink(entry.filePath).catch(() => {});
        return null;
      }
      diskIndex.delete(key);
      diskIndex.set(key, entry);
      const now = new Date();
      fs.promises.utimes(entry.filePath, now, now).catch(() => {});
      return {
        status: 200,
        contentType: decoded.contentType,
        contentLength: String(decoded.buffer.length),
        buffer: decoded.buffer,
      };
    } catch (_) {
      removeDiskIndexEntry(key);
      return null;
    }
  }

  async function writeToDisk(key, url, entry) {
    return enqueueDiskMutation(async () => {
      let tmpPath = '';
      try {
        await ensureDiskInitialized();
        if (diskDisabled || diskLimitBytes <= 0) return;
        const size = entry.buffer.length;
        if (size > diskLimitBytes) return;

        const targetPath = path.join(cacheDir, `${key}${CACHE_FILE_EXT}`);
        tmpPath = path.join(
          cacheDir,
          `${key}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
        );
        const encoded = encodeCacheFile(url, entry.contentType, entry.buffer);
        await fs.promises.writeFile(tmpPath, encoded);
        await fs.promises.rename(tmpPath, targetPath);
        tmpPath = '';

        removeDiskIndexEntry(key);
        diskIndex.set(key, {
          filePath: targetPath,
          size,
          contentType: entry.contentType,
          url,
        });
        diskBytes += size;
        await evictDiskIfNeeded();
      } catch (_) {
        if (tmpPath) {
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      }
    });
  }

  async function getOrFetch(url, fetcher, fetchOpts) {
    if (typeof url !== 'string' || !url) {
      throw new TypeError('cover url must be a non-empty string');
    }
    if (typeof fetcher !== 'function') {
      throw new TypeError('fetcher must be a function');
    }

    const key = hashUrl(url);
    const memHit = getFromMemory(key);
    if (memHit) return memHit;

    const existingFlight = inFlight.get(key);
    if (existingFlight) return existingFlight;

    const backgroundDiskWrite = Boolean(fetchOpts && fetchOpts.backgroundDiskWrite);
    const workPromise = (async () => {
      const diskHit = await readFromDisk(key, url);
      if (diskHit) {
        setMemory(key, diskHit);
        return diskHit;
      }

      const raw = await Promise.resolve(fetcher(url));
      const normalized = normalizeFetchedResponse(raw);
      if (isCacheableResponse(normalized)) {
        setMemory(key, normalized);
        const diskTask = writeToDisk(key, url, normalized).catch(() => {});
        if (backgroundDiskWrite) {
          const tracked = diskTask.finally(() => {
            if (pendingDiskWrites.get(key) === tracked) pendingDiskWrites.delete(key);
          });
          pendingDiskWrites.set(key, tracked);
        } else {
          await diskTask;
        }
      }
      return normalized;
    })();

    const managedPromise = workPromise.finally(() => {
      if (inFlight.get(key) === managedPromise) {
        inFlight.delete(key);
      }
    });
    inFlight.set(key, managedPromise);
    return managedPromise;
  }

  function getStats() {
    return {
      cacheDir,
      memoryLimitBytes,
      maxEntryBytes,
      diskLimitBytes,
      memoryBytes,
      memoryEntries: memMap.size,
      diskBytes,
      diskEntries: diskIndex.size,
      inFlightCount: inFlight.size,
    };
  }

  return {
    getOrFetch,
    getStats,
  };
}

/**
 * Handles an HTTP /api/cover proxy request using the provided cover cache.
 */
async function handleCoverProxyRequest({
  coverUrl,
  res,
  cache,
  fetchImpl = fetch,
  requestHeaders = {},
  timeoutMs = 12000,
}) {
  try {
    if (!isSafePublicProxyUrl(coverUrl)) {
      res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
      res.end('Invalid cover url');
      return;
    }
    const result = await cache.getOrFetch(coverUrl, async (targetUrl) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetchImpl(targetUrl, {
          headers: requestHeaders,
          signal: controller.signal,
        });
        const contentType = (resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '') || '';
        const contentLength = resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-length') : null;
        if (contentLength && Number(contentLength) > 12 * 1024 * 1024) {
          return { status: 413, contentType: 'text/plain', contentLength: null, buffer: Buffer.alloc(0) };
        }
        const buffer = Buffer.from(await resp.arrayBuffer());
        if (buffer.length > 12 * 1024 * 1024) {
          return { status: 413, contentType: 'text/plain', contentLength: null, buffer: Buffer.alloc(0) };
        }
        return {
          status: resp.status,
          contentType,
          contentLength,
          buffer,
        };
      } finally {
        clearTimeout(timer);
      }
    }, { backgroundDiskWrite: true });
    const rawStatus = Number(result && result.status);
    const status = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 502;
    const rawCt = String((result && result.contentType) || '').trim();
    const ct = rawCt || 'image/jpeg';
    const cacheControl = status === 200 && /^image\//i.test(rawCt) ? 'public, max-age=86400' : 'no-store';
    const hdr = {
      'Content-Type': ct,
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': cacheControl,
    };
    if (status !== 204 && status !== 304) {
      if (result && result.buffer && result.buffer.length > 0) {
        hdr['Content-Length'] = String(result.buffer.length);
      } else if (result && result.contentLength) {
        hdr['Content-Length'] = String(result.contentLength);
      }
    }
    res.writeHead(status, hdr);
    if (status === 204 || status === 304) {
      res.end();
    } else {
      res.end((result && result.buffer) || Buffer.alloc(0));
    }
  } catch (err) {
    console.error('[Cover]', err);
    if (!res.headersSent) {
      const errStatus = err && err.name === 'AbortError' ? 504 : 500;
      res.writeHead(errStatus, {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
    }
    res.end();
  }
}

module.exports = {
  createCoverProxyCache,
  handleCoverProxyRequest,
  DEFAULT_MEMORY_LIMIT_BYTES,
  DEFAULT_MAX_ENTRY_BYTES,
  DEFAULT_DISK_LIMIT_BYTES,
};
