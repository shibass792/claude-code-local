'use strict';

const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');
const {
  STUDIO_PREFIXES,
  LOCAL_OS_PATHS,
  LOCAL_SB_DAW_PREFIX,
  isStudioProxyPath,
  classifyPath,
  pathnameOf,
  studioOrigin,
} = require('./routes');
const { buildScanReport } = require('./scan');

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EPHEMERAL_BRIDGE_TOKEN = crypto.randomBytes(24).toString('hex');

function getBridgeToken() {
  return process.env.OS_BRIDGE_TOKEN || process.env.STUDIO_API_TOKEN || EPHEMERAL_BRIDGE_TOKEN;
}

function safeCorsOrigin(originHeader, extraEnv) {
  if (!originHeader) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(String(originHeader));
  } catch {
    return null;
  }
  const protocol = parsed.protocol === 'https:' ? 'https:' : (parsed.protocol === 'http:' ? 'http:' : null);
  if (!protocol) {
    return null;
  }
  let host = null;
  if (parsed.hostname === '127.0.0.1') {
    host = '127.0.0.1';
  } else if (parsed.hostname === 'localhost') {
    host = 'localhost';
  } else if (parsed.hostname === '[::1]') {
    host = '[::1]';
  }
  if (host) {
    if (!parsed.port) {
      return `${protocol}//${host}`;
    }
    const portMatch = String(parsed.port).match(/^[0-9]{1,5}$/);
    if (!portMatch) {
      return null;
    }
    const port = Number(portMatch[0]);
    if (port < 1 || port > 65535) {
      return null;
    }
    return `${protocol}//${host}:${portMatch[0]}`;
  }
  const extra = String(extraEnv || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return extra.find((item) => item === parsed.origin) || null;
}

function isAllowedOrigin(origin) {
  return Boolean(safeCorsOrigin(origin, process.env.OS_BRIDGE_ALLOWED_ORIGINS));
}

function corsHeadersFor(req) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Studio-Token,X-Os-Bridge-Token,X-Filename,X-Background-Id',
    Allow: 'GET,POST,PUT,DELETE,OPTIONS',
  };
  const allowed = safeCorsOrigin(req?.headers?.origin, process.env.OS_BRIDGE_ALLOWED_ORIGINS);
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers.Vary = 'Origin';
  }
  return headers;
}

function isWriteAuthorized(req) {
  const authHeader = String(req?.headers?.authorization || '');
  const match = authHeader.match(/^\s*Bearer\s+(.+)\s*$/i);
  const supplied = match
    ? match[1].trim()
    : String(req?.headers?.['x-os-bridge-token'] || req?.headers?.['x-studio-token'] || '').trim();
  const expected = getBridgeToken();
  if (!supplied || !expected) {
    return false;
  }
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const BLOCKED_PROXY_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'location',
  'refresh',
  'content-location',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
]);

function sendJson(res, status, payload, req) {
  const cors = corsHeadersFor(req);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...cors,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (typeof res.setHeader === 'function') {
    for (const [key, value] of Object.entries(headers)) {
      res.setHeader(key, value);
    }
  }
  if (status === 204) {
    if (typeof res.status === 'function') {
      res.status(204).end();
      return;
    }
    if (typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(204, cors);
    }
    res.end();
    return;
  }
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(status).json(payload);
    return;
  }
  const body = JSON.stringify(payload);
  if (typeof res.writeHead === 'function' && !res.headersSent) {
    res.writeHead(status, headers);
  }
  res.end(body);
}

function sendCors204(res, req) {
  sendJson(res, 204, { ok: true }, req);
}

function probeStudio(origin, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };
    let target;
    try {
      target = new URL('/api/health', origin);
    } catch (error) {
      finish({ up: false, status: 0, error: error.message, origin });
      return;
    }
    if (target.protocol !== 'http:') {
      finish({ up: false, status: 0, error: `unsupported protocol ${target.protocol}`, origin });
      return;
    }
    let req;
    try {
      req = http.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 80,
        path: target.pathname,
        method: 'GET',
        timeout: timeoutMs,
      }, (res) => {
        res.resume();
        finish({
          up: res.statusCode !== 404 && res.statusCode < 500,
          status: res.statusCode,
          origin,
        });
      });
    } catch (error) {
      finish({ up: false, status: 0, error: error.message, origin });
      return;
    }
    req.on('timeout', () => {
      req.destroy();
      finish({ up: false, status: 0, error: 'timeout', origin });
    });
    req.on('error', (error) => {
      finish({ up: false, status: 0, error: error.message, origin });
    });
    req.end();
  });
}

async function localHealth() {
  const origin = studioOrigin();
  const studio = await probeStudio(origin);
  return {
    ok: true,
    mock: false,
    port: 4000,
    path: '/api/os/health',
    studio: {
      origin,
      up: studio.up,
      status: studio.status,
      error: studio.error || null,
    },
    local: [...LOCAL_OS_PATHS, `${LOCAL_SB_DAW_PREFIX}/jobs/`],
    proxied: [...STUDIO_PREFIXES],
    note: studio.up
      ? 'Studio API is up. 4000 proxies studio /api routes to 4052.'
      : 'Studio API is down. Start promo-publisher with npm run api. Missing OPTIONS on 4000 before this bridge was a false alarm.',
  };
}

function isLoopbackHttpOrigin(url) {
  return Boolean(
    url
    && url.protocol === 'http:'
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost'),
  );
}

function studioProxyUrl(reqUrl) {
  let origin;
  try {
    origin = new URL(studioOrigin());
  } catch {
    return null;
  }
  if (!isLoopbackHttpOrigin(origin)) {
    return null;
  }

  let incoming;
  try {
    incoming = new URL(String(reqUrl || '/'), origin);
  } catch {
    return null;
  }

  const target = new URL(origin.origin);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  if (!isLoopbackHttpOrigin(target) || !target.pathname.startsWith('/') || target.pathname.startsWith('//')) {
    return null;
  }
  return target;
}

function studioProxyTarget(reqUrl) {
  const target = studioProxyUrl(reqUrl);
  if (!target) {
    return null;
  }
  return {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || '80',
    host: target.host,
    path: `${target.pathname}${target.search}`,
  };
}

function sanitizeProxyHeaders(headers, req) {
  const out = {
    'x-content-type-options': 'nosniff',
  };
  for (const [key, value] of Object.entries(corsHeadersFor(req))) {
    out[key.toLowerCase()] = value;
  }
  for (const [key, value] of Object.entries(headers || {})) {
    if (BLOCKED_PROXY_HEADERS.has(String(key).toLowerCase())) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

function proxyToStudio(req, res) {
  const reqOrigin = req.headers?.origin;
  if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
    sendJson(res, 403, { ok: false, mock: false, error: 'Forbidden origin' }, req);
    return;
  }
  const method = String(req.method || 'GET').toUpperCase();
  if (WRITE_METHODS.has(method) && !isWriteAuthorized(req)) {
    sendJson(res, 401, {
      ok: false,
      mock: false,
      error: 'Unauthorized: authorization token required for write requests',
    }, req);
    return;
  }

  const origin = studioOrigin();
  const target = studioProxyUrl(req.url);
  if (
    !target
    || target.protocol !== 'http:'
    || (target.hostname !== '127.0.0.1' && target.hostname !== 'localhost')
  ) {
    sendJson(res, 400, { ok: false, mock: false, error: 'Invalid URL' }, req);
    return;
  }

  const headers = { ...req.headers, host: target.host };
  delete headers.connection;

  const timeoutMs = Number(process.env.STUDIO_PROXY_TIMEOUT_MS || 15000);
  const proxyReq = http.request(target.href, {
    method: req.method,
    headers,
    timeout: timeoutMs,
  }, (proxyRes) => {
    const outHeaders = sanitizeProxyHeaders(proxyRes.headers, req);
    if (typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(proxyRes.statusCode || 502, outHeaders);
    }
    proxyRes.pipe(res);
  });

  let settled = false;
  const failProxy = (status, error) => {
    if (settled) {
      return;
    }
    settled = true;
    proxyReq.destroy();
    if (res.headersSent) {
      res.end();
      return;
    }
    sendJson(res, status, {
      ok: false,
      mock: false,
      error: `Studio API not running on ${origin}`,
      studio: origin,
      detail: error,
    }, req);
  };

  proxyReq.on('timeout', () => {
    failProxy(504, 'timeout');
  });

  proxyReq.on('error', (error) => {
    failProxy(502, error.message);
  });

  req.on('aborted', () => {
    proxyReq.destroy();
  });

  req.pipe(proxyReq);
}

async function dispatchLocal(req, res, pathname) {
  if (pathname === '/api/os/health' || pathname === '/api/ops/health') {
    sendJson(res, 200, await localHealth(), req);
    return;
  }
  if (pathname === '/api/os/scan') {
    const root = process.env.SHIBASS_ROOT || process.cwd();
    sendJson(res, 200, buildScanReport({
      root,
      probe: false,
    }), req);
    return;
  }
  sendJson(res, 404, { ok: false, mock: false, error: 'Unknown OS route' }, req);
}

function tryHandleOsBridge(req, res) {
  const pathname = pathnameOf(req.url);
  const method = String(req.method || 'GET').toUpperCase();
  const isLocalOs = pathname === '/api/os/health' || pathname === '/api/os/scan' || pathname === '/api/ops/health';
  const isProxy = !isLocalOs && isStudioProxyPath(pathname);

  if (!isLocalOs && !isProxy) {
    return false;
  }

  const origin = req.headers?.origin;
  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, mock: false, error: 'Forbidden origin' }, req);
    return true;
  }

  if (method === 'OPTIONS') {
    sendCors204(res, req);
    return true;
  }

  if (WRITE_METHODS.has(method) && !isWriteAuthorized(req)) {
    sendJson(res, 401, {
      ok: false,
      mock: false,
      error: 'Unauthorized: authorization token required for write requests',
    }, req);
    return true;
  }

  if (isLocalOs) {
    Promise.resolve(dispatchLocal(req, res, pathname)).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, mock: false, error: error.message }, req);
      }
    });
    return true;
  }

  proxyToStudio(req, res);
  return true;
}

function mountOsBridge(app) {
  if (!app || typeof app.use !== 'function') {
    throw new Error('mountOsBridge requires an Express-style app with use()');
  }
  app.use((req, res, next) => {
    if (tryHandleOsBridge(req, res)) {
      return;
    }
    next();
  });
  return {
    ok: true,
    mock: false,
    local: [...LOCAL_OS_PATHS],
    proxied: [...STUDIO_PREFIXES],
  };
}

module.exports = {
  sendJson,
  sendCors204,
  probeStudio,
  localHealth,
  studioProxyUrl,
  studioProxyTarget,
  sanitizeProxyHeaders,
  proxyToStudio,
  tryHandleOsBridge,
  mountOsBridge,
  classifyPath,
  getBridgeToken,
  isAllowedOrigin,
  isWriteAuthorized,
  corsHeadersFor,
};
