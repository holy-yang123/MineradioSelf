'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const QRCode = require('qrcode');
const { httpRequestText, parseCookieString } = require('./http-util');
const {
  KUGOU_PLATFORM_LITE,
  extractKugouAuth,
  normalizeKugouCookieInput,
  buildKugouRequestCookie,
  kugouCookieHasLogin,
  kugouCookieHasPlayback,
  handleKugouUserPlaylists,
  handleKugouPlaylistTracks,
  handleKugouSongUrl,
  handleKugouLyric,
  fetchKugouVipInfo,
  normalizeKugouVipPayloadV2,
  kugouMembershipRights,
  clearKugouSessionCaches,
} = require('./kugou-api');

const KUGOU_CONCEPT_APPID = 3116;
const KUGOU_CONCEPT_CLIENTVER = 11440;
const KUGOU_SRC_APPID = 2919;
const KUGOU_WEB_SIGN_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const KUGOU_LOGIN_USER_BASE = 'https://login-user.kugou.com';
const KUGOU_HEADERS = {
  Referer: 'https://www.kugou.com/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

function createKugouConceptMid(seed) {
  return crypto.createHash('md5').update(String(seed || 'kugouconcept') + Date.now() + Math.random()).digest('hex');
}

function signatureWebParams(params) {
  const paramsString = Object.keys(params || {})
    .map((key) => `${key}=${params[key]}`)
    .sort()
    .join('');
  return crypto.createHash('md5').update(`${KUGOU_WEB_SIGN_SALT}${paramsString}${KUGOU_WEB_SIGN_SALT}`).digest('hex');
}

function requestText(targetUrl, opts) {
  opts = opts || {};
  return httpRequestText(targetUrl, Object.assign({}, opts, {
    headers: Object.assign({}, KUGOU_HEADERS, opts.headers || {}),
    timeoutMs: Math.max(250, Number(opts.timeoutMs) || 12000),
  })).then(meta => meta.text);
}

async function requestJson(targetUrl, opts) {
  const text = await requestText(targetUrl, opts);
  return JSON.parse(text);
}

function buildKugouConceptWebQuery(params) {
  const clienttime = Math.floor(Date.now() / 1000);
  const payload = Object.assign({
    appid: KUGOU_CONCEPT_APPID,
    clientver: KUGOU_CONCEPT_CLIENTVER,
    clienttime,
    srcappid: KUGOU_SRC_APPID,
    mid: createKugouConceptMid('login'),
    uuid: '-',
    dfid: '-',
  }, params || {});
  payload.signature = signatureWebParams(payload);
  return Object.keys(payload)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(payload[key])}`)
    .join('&');
}

async function kugouConceptWebRequest(path, params) {
  const query = buildKugouConceptWebQuery(params);
  const url = `${KUGOU_LOGIN_USER_BASE}${path}?${query}`;
  const json = await requestJson(url);
  if (!json || Number(json.status) === 0 || (json.error_code && Number(json.error_code) !== 0)) {
    const err = new Error(String(json && (json.err_msg || json.error_msg || json.msg) || 'KUGOU_CONCEPT_API_FAILED'));
    err.body = json;
    throw err;
  }
  return json;
}

function buildKugouConceptLoginCookie(data) {
  data = data || {};
  const parts = [];
  const token = String(data.token || data.t || '').trim();
  const userid = String(data.userid || data.user_id || data.uid || '').trim();
  const dfid = String(data.dfid || data.DFID || '').trim();
  const mid = String(data.mid || data.kg_mid || '').trim();
  if (token) parts.push('token=' + token);
  if (userid) parts.push('userid=' + userid);
  if (dfid) parts.push('kg_dfid=' + dfid);
  if (mid) parts.push('kg_mid=' + mid);
  if (data.vip_type != null) parts.push('vip_type=' + data.vip_type);
  if (data.vip_token) parts.push('vip_token=' + data.vip_token);
  return parts.join('; ');
}

const KUGOU_CONCEPT_QR_SESSION_TTL_MS = 10 * 60 * 1000;
const kugouConceptQrSessions = new Map();

function pruneKugouConceptQrSessions(now = Date.now()) {
  for (const [key, entry] of kugouConceptQrSessions.entries()) {
    if (!entry || now - entry.createdAt > KUGOU_CONCEPT_QR_SESSION_TTL_MS) {
      kugouConceptQrSessions.delete(key);
    }
  }
  while (kugouConceptQrSessions.size > 32) {
    const oldestKey = kugouConceptQrSessions.keys().next().value;
    if (oldestKey === undefined) break;
    kugouConceptQrSessions.delete(oldestKey);
  }
}

async function handleKugouConceptQrKey() {
  const mid = createKugouConceptMid('login');
  const qrcodeTxtPrefix = `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${KUGOU_CONCEPT_APPID}&`;
  const json = await kugouConceptWebRequest('/v2/qrcode', {
    mid,
    type: 1,
    plat: 4,
    qrcode_txt: qrcodeTxtPrefix,
  });
  const data = json && json.data ? json.data : {};
  const key = String(data.qrcode || data.unikey || data.key || '').trim();
  if (!key) throw new Error('KUGOU_CONCEPT_QR_KEY_FAILED');
  const url = `${qrcodeTxtPrefix}qrcode=${encodeURIComponent(key)}`;
  const rawImg = String(data.qrcode_img || '').trim();
  const img = /^data:image\/[a-z0-9.+-]+;base64,/i.test(rawImg) ? rawImg : '';
  pruneKugouConceptQrSessions();
  kugouConceptQrSessions.set(key, {
    mid,
    url,
    img,
    createdAt: Date.now(),
  });
  return { provider: 'kugouconcept', key, url, img };
}

async function handleKugouConceptQrCreate(key) {
  const qrKey = String(key || '').trim();
  if (!qrKey) throw new Error('KUGOU_CONCEPT_QR_KEY_REQUIRED');
  const session = kugouConceptQrSessions.get(qrKey);
  const url = (session && session.url)
    || `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${KUGOU_CONCEPT_APPID}&qrcode=${encodeURIComponent(qrKey)}`;
  const img = (session && session.img)
    || await QRCode.toDataURL(url, { margin: 1, width: 280 });
  return { provider: 'kugouconcept', key: qrKey, url, img };
}

async function handleKugouConceptQrCheck(key) {
  const qrKey = String(key || '').trim();
  if (!qrKey) throw new Error('KUGOU_CONCEPT_QR_KEY_REQUIRED');
  const session = kugouConceptQrSessions.get(qrKey);
  const reqParams = {
    plat: 4,
    qrcode: qrKey,
  };
  if (session && session.mid) reqParams.mid = session.mid;
  const json = await kugouConceptWebRequest('/v2/get_userinfo_qrcode', reqParams);
  const data = json && json.data ? json.data : {};
  const status = Number(data.status);
  if (status === 4) {
    kugouConceptQrSessions.delete(qrKey);
    const cookie = buildKugouConceptLoginCookie(data);
    const auth = extractKugouAuth(cookie);
    const info = await getKugouConceptLoginInfo(cookie, { force: true });
    return Object.assign({}, info, {
      status,
      qrStatus: 'success',
      cookie,
      saved: false,
      loggedIn: auth.loggedIn || !!(data.token && data.userid),
      playbackKeyReady: auth.playbackReady,
    });
  }
  if (status === 0) {
    kugouConceptQrSessions.delete(qrKey);
  }
  const qrStatus = status === 0 ? 'expired'
    : status === 2 ? 'scanned'
      : status === 1 ? 'waiting'
        : String(status || 'waiting');
  return {
    provider: 'kugouconcept',
    status,
    qrStatus,
    loggedIn: false,
  };
}

async function getKugouConceptLoginInfo(cookie, opts) {
  opts = opts || {};
  const auth = extractKugouAuth(cookie);
  const nickname = auth.nickname || (auth.loggedIn ? ('酷狗概念版 ' + (auth.userid || '用户')) : '酷狗概念版');
  const vipProbe = (auth.loggedIn && auth.playbackReady)
    ? await fetchKugouVipInfo(cookie, auth, KUGOU_PLATFORM_LITE, { force: !!opts.force }).catch(() => null)
    : null;
  const vip = normalizeKugouVipPayloadV2(vipProbe, auth);
  const useLiveVip = !!vip.membershipKnown;
  const isSvip = useLiveVip ? vip.isSvip : auth.isSvip;
  const isVip = useLiveVip ? vip.isVip : auth.isVip;
  const vipLevel = isSvip ? 'svip' : (isVip ? 'vip' : 'none');
  const vipType = useLiveVip ? vip.vipType : auth.vipType;
  const svipType = useLiveVip ? vip.svipType : auth.svipType;
  return {
    provider: 'kugouconcept',
    loggedIn: auth.loggedIn,
    playbackReady: auth.playbackReady,
    playbackKeyReady: auth.playbackReady,
    userId: auth.userid,
    nickname,
    avatar: auth.avatar || '',
    vipType,
    svipType,
    vipLevel,
    isVip,
    isSvip,
    vipLabel: vipLevel === 'svip' ? 'SVIP' : (vipLevel === 'vip' ? 'VIP' : '无VIP'),
    membershipKnown: !!vip.membershipKnown,
    membershipVerified: !!vip.membershipVerified,
    membershipStale: !!vip.membershipStale,
    vipSyncState: vip.vipSyncState || (vip.membershipKnown ? 'checked' : 'unknown'),
    membershipSource: useLiveVip ? (vip.membershipSource || 'kugou-vip-api') : (auth.membershipKnown ? 'kugou-cookie-hint' : 'none'),
    membershipRights: kugouMembershipRights(Object.assign({}, vip, {
      isVip,
      isSvip,
      vipLevel,
      playbackReady: auth.playbackReady,
    })),
    expiresAt: Number(vip.expiresAt) || 0,
    vipCheckedAt: vip.membershipKnown ? Date.now() : 0,
    hasCookie: !!cookie,
    hasToken: !!auth.token,
  };
}

function clearKugouConceptSessionCaches() {
  clearKugouSessionCaches();
}

async function handleKugouConceptUserPlaylists(cookie) {
  return handleKugouUserPlaylists(cookie, KUGOU_PLATFORM_LITE);
}

async function handleKugouConceptPlaylistTracks(playlistId, cookie, opts) {
  return handleKugouPlaylistTracks(playlistId, cookie, Object.assign({}, opts || {}, { platformConfig: KUGOU_PLATFORM_LITE }));
}

async function handleKugouConceptSongUrl(params, cookie) {
  return handleKugouSongUrl(params, cookie, KUGOU_PLATFORM_LITE);
}

async function handleKugouConceptLyric(hash, albumAudioId, duration) {
  return handleKugouLyric(hash, albumAudioId, duration);
}

module.exports = {
  handleKugouConceptQrKey,
  handleKugouConceptQrCreate,
  handleKugouConceptQrCheck,
  getKugouConceptLoginInfo,
  handleKugouConceptUserPlaylists,
  handleKugouConceptPlaylistTracks,
  handleKugouConceptSongUrl,
  handleKugouConceptLyric,
  normalizeKugouConceptCookieInput: normalizeKugouCookieInput,
  clearKugouConceptSessionCaches,
  kugouConceptCookieHasLogin: kugouCookieHasLogin,
  kugouConceptCookieHasPlayback: kugouCookieHasPlayback,
  buildKugouConceptRequestCookie: buildKugouRequestCookie,
  extractKugouConceptAuth: extractKugouAuth,
  parseCookieString,
};
