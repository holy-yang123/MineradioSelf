'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const kugou = require('../kugou-api');
const kugouConcept = require('../kugou-concept-api');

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

test('Kugou concept live VIP probe reflects ad-earned tvip even when saved cookie says ordinary', async () => {
  kugou.clearKugouSessionCaches();
  const conceptCookie = 'userid=77701; token=concept-ad-vip-token; kg_mid=concept-ad-mid; vip_type=0';
  let phase = 'ordinary';
  let webRoleInfoCalled = false;
  const requestedUrls = [];

  await withMockServer(({ url }) => {
    requestedUrls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === '/recharge/roleinfo') {
      webRoleInfoCalled = true;
      return { body: { status: 1, data: { role: 0 } } };
    }
    if (parsed.pathname === '/v1/get_union_vip') {
      if (phase === 'ordinary') {
        return {
          body: {
            status: 1,
            data: {
              userid: 77701,
              is_vip: 0,
              vip_type: 0,
              busi_vip: [
                { is_vip: 0, product_type: 'tvip', vip_end_time: '' },
              ],
            },
          },
        };
      }
      if (phase === 'ad_vip') {
        return {
          body: {
            status: 1,
            data: {
              userid: 77701,
              is_vip: 0,
              vip_type: 0,
              busi_vip: [
                { is_vip: 1, product_type: 'tvip', vip_end_time: '2099-12-31 23:59:59' },
              ],
            },
          },
        };
      }
      return {
        body: {
          status: 1,
          data: {
            userid: 77701,
            is_vip: 0,
            vip_type: 0,
            busi_vip: [
              { is_vip: 1, product_type: 'tvip', vip_end_time: '2000-01-01 00:00:00' },
            ],
          },
        },
      };
    }
    return {
      body: {
        status: 1,
        data: { userid: 77701, is_vip: 0, vip_type: 0 },
      },
    };
  }, async () => {
    const initial = await kugouConcept.getKugouConceptLoginInfo(conceptCookie, { force: true });
    assert.strictEqual(webRoleInfoCalled, false, 'Concept VIP probe must skip web roleinfo');
    assert.strictEqual(initial.loggedIn, true);
    assert.strictEqual(initial.isVip, false, 'Initially ordinary before watching ad');
    assert.strictEqual(initial.vipLevel, 'none');

    // 模拟手机端看完广告领取概念版 VIP，带 force 立即跳过缓存获取最新权益
    phase = 'ad_vip';
    const upgraded = await kugouConcept.getKugouConceptLoginInfo(conceptCookie, { force: true });
    assert.strictEqual(upgraded.isVip, true, 'Should immediately detect ad-earned concept VIP');
    assert.strictEqual(upgraded.vipLevel, 'vip');
    assert.strictEqual(upgraded.membershipVerified, true);
    assert.ok(upgraded.expiresAt > Date.now(), 'Should preserve future expiry timestamp');

    // 模拟广告 VIP 过期后，强制刷新恢复为普通状态
    phase = 'expired';
    const expired = await kugouConcept.getKugouConceptLoginInfo(conceptCookie, { force: true });
    assert.strictEqual(expired.isVip, false, 'Expired ad VIP should return to ordinary');
    assert.strictEqual(expired.vipLevel, 'none');
  });

  assert.ok(
    requestedUrls.some((u) => u.includes('/v1/get_union_vip') && u.includes('appid=3116') && u.includes('busi_type=concept')),
    'Should query /v1/get_union_vip with Kugou concept appid=3116 and busi_type=concept'
  );
});

test('Frontend binds Kugou concept foreground VIP refresh, modal refresh, and auto quality upgrade', () => {
  const root = path.resolve(__dirname, '..');
  const loginStatusSrc = fs.readFileSync(path.join(root, 'public/js/modules/08-account/02-login-status.js'), 'utf8');
  const userModalSrc = fs.readFileSync(path.join(root, 'public/js/modules/08-account/04-user-modal-logout.js'), 'utf8');
  const qualityOutputSrc = fs.readFileSync(path.join(root, 'public/js/modules/05-playback/00-api-quality-output.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

  assert.match(loginStatusSrc, /function refreshKugouConceptVipStatusNow/);
  assert.match(loginStatusSrc, /\/api\/kugouconcept\/login\/status\?t=.*forceVip=1/);
  assert.match(loginStatusSrc, /upgradeCurrentKugouConceptQualityAfterVipSync/);
  assert.match(userModalSrc, /refreshKugouConceptVipStatusNow\('account-modal'\)/);
  assert.match(qualityOutputSrc, /function clearPlaybackQualityRuntimeCapsForProvider/);
  assert.match(qualityOutputSrc, /function upgradeCurrentKugouConceptQualityAfterVipSync/);
  assert.match(serverSrc, /getKugouConceptLoginInfo\(kugouConceptCookie,\s*\{\s*force\s*\}\)/);
});

