'use strict';

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

function parseRequestUrl(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch (err) {
    return { error: err };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: new Error(`Unsupported protocol: ${url.protocol}`) };
  }
  return { url };
}

function appendQuery(url, query) {
  if (!query || typeof query !== 'object') return;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
}

function encodeJsonPayload(body) {
  if (body === undefined) return null;
  if (typeof body === 'string') return body;
  return JSON.stringify(body);
}

function requestLibrary(protocol) {
  if (protocol === 'https:') return https;
  return http;
}

function requestJson(method, urlString, { query, body, headers = {}, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = parseRequestUrl(urlString);
    if (parsed.error) {
      reject(parsed.error);
      return;
    }
    const url = parsed.url;
    appendQuery(url, query);

    let settled = false;
    let deadline = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      fn(value);
    };

    const lib = requestLibrary(url.protocol);
    const payload = encodeJsonPayload(body);
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          const data = Buffer.concat(chunks).toString('utf8');
          let parsed = data;
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          finish(resolve, {
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            body: parsed,
          });
        });
        res.on('error', (err) => finish(reject, err));
      }
    );

    deadline = setTimeout(() => {
      req.destroy();
      finish(reject, new Error(`timeout ${method} ${url.hostname}`));
    }, timeoutMs);

    req.on('timeout', () => {
      req.destroy();
      finish(reject, new Error(`timeout ${method} ${url.hostname}`));
    });
    req.on('error', (err) => finish(reject, err));
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  requestJson,
  sleep,
};
