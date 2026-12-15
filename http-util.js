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

module.exports = { httpRequestText, parseCookieString };
