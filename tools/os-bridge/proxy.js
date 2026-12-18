'use strict';

const http = require('http');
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

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,X-Filename,X-Background-Id',
});

const JSON_HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  ...CORS_HEADERS,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});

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
]);

function sendJson(res, status, payload) {
  if (typeof res.setHeader === 'function') {
    for (const [key, value] of Object.entries(JSON_HEADERS)) {
      res.setHeader(key, value);
    }
  }
  if (status === 204) {
    if (typeof res.status === 'function') {
      res.status(204).end();
      return;
    }
    if (typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(204, { ...CORS_HEADERS });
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
    res.writeHead(status, { ...JSON_HEADERS });
  }
  res.end(body);
}

function sendCors204(res) {
  sendJson(res, 204, { ok: true });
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
    const req = http.request({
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

function studioProxyTarget(reqUrl) {
  let origin;
  try {
    origin = new URL(studioOrigin());
  } catch {
    return null;
  }
  let incoming;
  try {
    incoming = new URL(String(reqUrl || '/'), 'http://127.0.0.1');
  } catch {
    return null;
  }
  const path = `${incoming.pathname}${incoming.search}`;
  if (!path.startsWith('/')) {
    return null;
  }
  return {
    protocol: origin.protocol,
    hostname: origin.hostname,
    port: origin.port || (origin.protocol === 'https:' ? 443 : 80),
    host: origin.host,
    path,
  };
}

function sanitizeProxyHeaders(headers) {
  const out = {
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
  };
  for (const [key, value] of Object.entries(headers || {})) {
    if (BLOCKED_PROXY_HEADERS.has(String(key).toLowerCase())) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

function proxyToStudio(req, res) {
  const origin = studioOrigin();
  const target = studioProxyTarget(req.url);
  if (!target) {
    sendJson(res, 400, { ok: false, mock: false, error: 'Invalid URL' });
    return;
  }

  const headers = { ...req.headers, host: target.host };
  delete headers.connection;

  const timeoutMs = Number(process.env.STUDIO_PROXY_TIMEOUT_MS || 15000);
  const proxyReq = http.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    path: target.path,
    method: req.method,
    headers,
    timeout: timeoutMs,
  }, (proxyRes) => {
    const outHeaders = sanitizeProxyHeaders(proxyRes.headers);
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
    });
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
    sendJson(res, 200, await localHealth());
    return;
  }
  if (pathname === '/api/os/scan') {
    const root = process.env.SHIBASS_ROOT || process.cwd();
    sendJson(res, 200, buildScanReport({
      root,
      probe: false,
    }));
    return;
  }
  sendJson(res, 404, { ok: false, mock: false, error: `Unknown OS route ${pathname}` });
}

function tryHandleOsBridge(req, res) {
  const pathname = pathnameOf(req.url);
  const method = String(req.method || 'GET').toUpperCase();

  if (pathname === '/api/os/health' || pathname === '/api/os/scan' || pathname === '/api/ops/health') {
    if (method === 'OPTIONS') {
      sendCors204(res);
      return true;
    }
    Promise.resolve(dispatchLocal(req, res, pathname)).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, mock: false, error: error.message });
      }
    });
    return true;
  }

  if (!isStudioProxyPath(pathname)) {
    return false;
  }

  if (method === 'OPTIONS') {
    sendCors204(res);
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
  studioProxyTarget,
  sanitizeProxyHeaders,
  proxyToStudio,
  tryHandleOsBridge,
  mountOsBridge,
  classifyPath,
};
