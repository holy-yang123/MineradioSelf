'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const kugou = require('../kugou-api');

// 辅助 mock https 请求
async function withMockServer(handler, runTest) {
  const originalRequest = https.request;
  https.request = function (urlOrOptions, optionsOrCallback, callback) {
    let url;
    let cb;
    if (typeof urlOrOptions === 'string' || (urlOrOptions && urlOrOptions.href)) {
      url = String(urlOrOptions.href || urlOrOptions);
      cb = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
    } else {
      url = 'https://' + (urlOrOptions.host || urlOrOptions.hostname) + (urlOrOptions.path || '/');
      cb = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback;
    }
    const req = new http.ClientRequest({ createConnection: () => {} });
    process.nextTick(() => {
      try {
        const mockRes = handler({ url });
        const res = new http.IncomingMessage(null);
        res.statusCode = mockRes.statusCode || 200;
        if (cb) cb(res);
        res.push(JSON.stringify(mockRes.body || {}));
        res.push(null);
      } catch (err) {
        req.emit('error', err);
      }
    });
    return req;
  };
  try {
    return await runTest();
  } finally {
    https.request = originalRequest;
  }
}

test('Kugou concept resolves lossless and exhigh without quality downgrade for logged-in accounts', async () => {
  const conceptCookie = 'userid=88888; token=valid-concept-token; kg_mid=valid-mid';
  let requestedHash = '';
  let requestedQualityParam = '';

  await withMockServer(({ url }) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/v5/url') {
      requestedHash = parsed.searchParams.get('hash') || '';
      requestedQualityParam = parsed.searchParams.get('quality') || '';
      return {
        body: {
          status: 1,
          url: 'https://media.example/kugou-concept-lossless.flac',
        },
      };
    }
    return { body: { status: 1 } };
  }, async () => {
    const result = await kugou.handleKugouSongUrl({
      hash: 'std-hash-128',
      hqHash: 'hq-hash-320',
      sqHash: 'sq-hash-flac',
      quality: 'lossless',
    }, conceptCookie, kugou.KUGOU_PLATFORM_LITE);

    assert.strictEqual(result.playable, true, 'Kugou concept should be playable');
    assert.strictEqual(result.provider, 'kugouconcept');
    assert.strictEqual(result.level, 'lossless', 'Should resolve lossless level');
    assert.strictEqual(result.qualityDowngraded, false, 'Should not report quality downgrade when SQ is returned');
    assert.strictEqual(requestedHash, 'sq-hash-flac', 'Should request sqHash for lossless');
    assert.strictEqual(requestedQualityParam, 'flac', 'Should pass flac quality param');
  });
});

test('Frontend playback modules support Kugou concept instant quality switch and reload', () => {
  const root = path.resolve(__dirname, '..');
  const qualityOutputSrc = fs.readFileSync(path.join(root, 'public/js/modules/05-playback/00-api-quality-output.js'), 'utf8');
  const playbackStartSrc = fs.readFileSync(path.join(root, 'public/js/modules/05-playback/13-playback-start-audio.js'), 'utf8');

  // canReloadCurrentTrackForQuality 必须支持 kugouconcept
  assert.match(qualityOutputSrc, /songProviderKey\(song\) === 'kugouconcept'/);

  // clearPlaybackQualityRuntimeCapForSong 辅助函数存在并在 setPlaybackQuality 中调用
  assert.match(qualityOutputSrc, /function clearPlaybackQualityRuntimeCapForSong/);
  assert.match(qualityOutputSrc, /clearPlaybackQualityRuntimeCapForSong\(currentSong, provider\)/);

  // 13-playback-start-audio.js 在 qualitySwitch 时放开旧的降级上限压制
  assert.match(playbackStartSrc, /!opts\.qualitySwitch && playbackQualityAboveCap/);
  // 回填高音质哈希至 song 对象
  assert.match(playbackStartSrc, /song\.sqHash = data\.sqHash/);
});

test('Kugou concept automatically resolves and backfills SQ hash when song params only contain base hash', async () => {
  const conceptCookie = 'userid=88888; token=valid-concept-token; kg_mid=valid-mid';
  let requestedHash = '';
  let requestedQualityParam = '';
  let detailRequested = false;

  await withMockServer(({ url }) => {
    const parsed = new URL(url);
    if (parsed.pathname.includes('getSongInfo.php')) {
      detailRequested = true;
      return {
        body: {
          errcode: 0,
          songName: '测试歌曲',
          album_audio_id: 887766,
          extra: {
            sqhash: 'auto-resolved-sq-hash',
            '320hash': 'auto-resolved-320-hash',
          },
        },
      };
    }
    if (parsed.pathname === '/v5/url') {
      requestedHash = parsed.searchParams.get('hash') || '';
      requestedQualityParam = parsed.searchParams.get('quality') || '';
      return {
        body: {
          status: 1,
          url: 'https://media.example/auto-resolved-lossless.flac',
        },
      };
    }
    return { body: { status: 1 } };
  }, async () => {
    // 仅传入基础 hash，不提供 sqHash / hqHash
    const result = await kugou.handleKugouSongUrl({
      hash: 'base-hash-128',
      quality: 'lossless',
    }, conceptCookie, kugou.KUGOU_PLATFORM_LITE);

    assert.strictEqual(detailRequested, true, 'Should query song detail when sqHash is missing');
    assert.strictEqual(result.playable, true, 'Song should be playable');
    assert.strictEqual(result.level, 'lossless', 'Should resolve to lossless');
    assert.strictEqual(result.qualityDowngraded, false, 'Should not downgrade');
    assert.strictEqual(result.sqHash, 'auto-resolved-sq-hash', 'Should return resolved sqHash');
    assert.strictEqual(requestedHash, 'auto-resolved-sq-hash', 'Should pass resolved sqHash to gateway');
    assert.strictEqual(requestedQualityParam, 'flac', 'Should request flac quality');
  });
});

