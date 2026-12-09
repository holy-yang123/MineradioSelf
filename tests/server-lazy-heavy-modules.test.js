'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

test('requiring server.js does not synchronously load heavy platform modules', async (t) => {
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(source, /\}\s*=\s*require\(['"]NeteaseCloudMusicApi['"]\)/);

  const prevPort = process.env.PORT;
  const prevHost = process.env.HOST;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  let server = null;
  try {
    server = require(path.join(ROOT, 'server.js'));
  } finally {
    process.env.PORT = prevPort;
    process.env.HOST = prevHost;
  }
  t.after(async () => {
    if (!server) return;
    if (!server.listening) {
      await new Promise((resolve) => {
        server.once('listening', resolve);
        setTimeout(resolve, 2000); // 兜底：listen 失败时也不挂住测试进程
      });
    }
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  });

  for (const moduleId of [
    'NeteaseCloudMusicApi',
    './dj-analyzer',
    './qq-vip-api',
    './kugou-concept-api',
    './qishui-qr-login',
    './cuefield/feedback-log',
    './cuefield/mineradio-bridge',
    './cover-proxy-cache',
    './qishui-audio-decryptor/track-decryptor',
  ]) {
    const resolved = moduleId.startsWith('.')
      ? path.resolve(ROOT, moduleId)
      : require.resolve(moduleId, { paths: [ROOT] });
    assert.equal(require.cache[resolved], undefined, moduleId + ' should stay lazy at boot');
  }
});
