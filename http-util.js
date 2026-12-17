'use strict';

const http = require('http');
const https = require('https');

// 通用 HTTP 收流：wall-clock deadline + socket 超时双保险，
// statusCode >= 400 抛错（err.statusCode/err.body/err.headers），
// 成功 resolve { text, headers, statusCode }。
// 超时时长与错误消息由调用方通过 opts 注入，保持各平台原有语义。
function httpRequestText(targetUrl, opts, body) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const lib = u.protocol === 'https:' ? https : http;
    let deadline;
    const finish = (error, value) => {
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve(value);
    };
    const timeoutMs = Math.max(250, Number(opts.timeoutMs) || 10000);
    const maxBytes = Math.max(64 * 1024, Number(opts.maxBytes) || 16 * 1024 * 1024);
    const req = lib.request(u, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout: timeoutMs,
    }, response => {
      const chunks = [];
      let totalBytes = 0;
      response.on('data', chunk => {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          const err = new Error('HTTP response exceeded maxBytes (' + maxBytes + ')');
          err.code = 'ERR_HTTP_BODY_TOO_LARGE';
          req.destroy(err);
          finish(err);
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', error => finish(error));
      response.on('aborted', () => finish(new Error(opts.abortedMessage || 'Response aborted')));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 400) {
          const err = new Error('HTTP ' + response.statusCode);
          err.statusCode = response.statusCode;
          err.body = text;
          err.headers = response.headers || {};
          finish(err);
          return;
        }
        finish(null, { text, headers: response.headers || {}, statusCode: response.statusCode });
      });
    });
    // wall-clock deadline 兜底 DNS/TLS 建连与慢速流；socket 超时兜底无响应连接
    const timeoutError = () => {
      const error = new Error(opts.timeoutMessage || 'Request timeout');
      if (opts.timeoutCode) error.code = opts.timeoutCode;
      return error;
    };
    deadline = setTimeout(() => {
      const error = timeoutError();
      req.destroy(error);
      finish(error);
    }, timeoutMs);
    // 默认不 unref：deadline 是无 I/O 事件场景下唯一能 settle Promise 的计时器，
    // unref 会让它在空转的 event loop 里永远不触发；kugou 原行为需要时显式传入。
    if (opts.unrefDeadline && typeof deadline.unref === 'function') deadline.unref();
    req.on('timeout', () => {
      const error = timeoutError();
      req.destroy(error);
      finish(error);
    });
    req.on('error', error => finish(error));
    try {
      if (body) req.write(body);
      req.end();
    } catch (error) {
      finish(error);
    }
  });
}

function parseCookieString(cookie) {
  const out = {};
  String(cookie || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx <= 0) return;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = value;
  });
  return out;
}

function isPrivateIpv4Octets(a, b) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedProxyHostname(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  // 标准点分 IPv4（Node URL 解析器会自动将十进制/十六进制/八进制 IPv4 规范化为标准四段格式）
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    return isPrivateIpv4Octets(a, b);
  }
  // IPv6 地址（含 ::ffff:xxxx:xxxx 映射的 IPv4）
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      return isPrivateIpv4Octets(a, b);
    }
    const mappedDot = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (mappedDot) {
      return isPrivateIpv4Octets(Number(mappedDot[1]), Number(mappedDot[2]));
    }
    const firstGroup = host.split(':')[0] || '';
    if (/^f[cd][0-9a-f]{2}$/.test(firstGroup) || /^fe[89ab][0-9a-f]$/.test(firstGroup)) {
      return true;
    }
  }
  return false;
}

function isSafePublicProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return !isBlockedProxyHostname(parsed.hostname);
  } catch (_) {
    return false;
  }
}

module.exports = { httpRequestText, parseCookieString, isSafePublicProxyUrl };
