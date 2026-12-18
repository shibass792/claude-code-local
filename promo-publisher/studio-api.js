#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').join(__dirname, 'config/.env') });

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const radar = require('./modules/radar');
const approval = require('./modules/approval-publisher');
const ai = require('./modules/ai');
const hooks = require('./modules/hooks');
const renderer = require('./modules/renderer');
const library = require('./modules/library');
const { resolveFromRoot, OUTPUT_DIR, ROOT } = require('./modules/store');

const UNAVAILABLE_PREFIXES = Object.freeze({
  '/api/instagram': 'Instagram engine is not on this Social Studio build',
  '/api/catalog': 'Catalog module is not on this Social Studio build',
  '/api/backgrounds': 'Backgrounds module is not on this Social Studio build',
  '/api/career': 'Career ladder is not on this Social Studio build',
  '/api/pack': 'Psy pack is not on this Social Studio build',
  '/api/log': 'Creation log is not on this Social Studio build',
  '/api/db': 'SQL db module is not on this Social Studio build',
});

const AUDIO_TYPES = Object.freeze({
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
});

function isInsideRoot(absolutePath) {
  if (!absolutePath) {
    return false;
  }
  const resolved = path.resolve(absolutePath);
  return resolved === ROOT || resolved.startsWith(`${ROOT}${path.sep}`);
}

function safeResolve(relativePath) {
  const absolute = resolveFromRoot(relativePath);
  if (!absolute || !isInsideRoot(absolute)) {
    return null;
  }
  return absolute;
}

function isReadableFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveStreamPath(idOrPath) {
  const track = library.findTrack(idOrPath);
  if (track?.path && isReadableFile(track.path)) {
    return track.path;
  }
  const fromRoot = safeResolve(idOrPath);
  if (fromRoot && isReadableFile(fromRoot)) {
    return fromRoot;
  }
  return null;
}

function sendFile(res, filePath, req) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendJson(res, 404, { ok: false, mock: false, error: 'Track not found' }, req);
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 404, { ok: false, mock: false, error: 'Track not found' }, req);
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': AUDIO_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    ...corsHeadersFor(req),
    'Cache-Control': 'no-store',
  });
  const stream = fs.createReadStream(filePath);
  stream.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, mock: false, error: error.message }, req);
      return;
    }
    res.destroy(error);
  });
  stream.pipe(res);
}

const DEFAULT_PORT = Number(process.env.STUDIO_API_PORT || 4052);
const BIND_HOST = process.env.STUDIO_API_HOST || '127.0.0.1';
const EPHEMERAL_OPERATOR_TOKEN = crypto.randomBytes(24).toString('hex');

function getOperatorToken() {
  return process.env.STUDIO_API_TOKEN || EPHEMERAL_OPERATOR_TOKEN;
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
  return Boolean(safeCorsOrigin(origin, process.env.STUDIO_ALLOWED_ORIGINS));
}

function corsHeadersFor(req) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Studio-Token,X-Filename',
    Allow: 'GET,POST,PUT,DELETE,OPTIONS',
  };
  const allowed = safeCorsOrigin(req?.headers?.origin, process.env.STUDIO_ALLOWED_ORIGINS);
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers.Vary = 'Origin';
  }
  return headers;
}

function isAuthorizedOperator(req) {
  const authHeader = String(req?.headers?.authorization || '');
  const match = authHeader.match(/^\s*Bearer\s+(.+)\s*$/i);
  const supplied = match ? match[1].trim() : String(req?.headers?.['x-studio-token'] || '').trim();
  const expected = getOperatorToken();
  if (!supplied || !expected) {
    return false;
  }
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload, req) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...corsHeadersFor(req),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendResult(res, result, req, failureStatus = 400) {
  const obj = result && typeof result === 'object' ? result : {};
  const ok = obj.ok !== undefined
    ? Boolean(obj.ok)
    : (obj.success !== undefined ? Boolean(obj.success) : true);
  const status = ok ? 200 : (Number.isInteger(obj.status) && obj.status >= 400 ? obj.status : failureStatus);
  sendJson(res, status, { ...obj, ok }, req);
}

function sendCors204(res, req) {
  res.writeHead(204, corsHeadersFor(req));
  res.end();
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error(`Invalid JSON: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

async function engineStatus() {
  const [aiHealth, renderHealth, radarHealth] = await Promise.all([
    ai.checkHealth().catch((error) => ({ ok: false, error: error.message })),
    renderer.checkHealth().catch((error) => ({ ok: false, error: error.message })),
    radar.checkHealth().catch((error) => ({ ok: false, error: error.message })),
  ]);
  return {
    ok: Boolean(aiHealth.ok || renderHealth.ok || radarHealth.ok),
    mock: false,
    engines: {
      ai: aiHealth,
      render: renderHealth,
      radar: radarHealth,
    },
  };
}

async function handle(req, res) {
  const origin = req.headers?.origin;
  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, mock: false, error: 'Forbidden origin' }, req);
    return;
  }

  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    sendCors204(res, req);
    return;
  }

  try {
    if ((pathname === '/api/health' || pathname === '/api/ops/health') && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        mock: false,
        service: 'shibass-studio-api',
        port: DEFAULT_PORT,
      }, req);
      return;
    }

    if (pathname === '/api/engines' && method === 'GET') {
      sendJson(res, 200, await engineStatus(), req);
      return;
    }

    if (pathname === '/api/radar' && method === 'GET') {
      sendJson(res, 200, { ok: true, feed: radar.getRadarFeed() }, req);
      return;
    }

    if (pathname === '/api/radar/scan' && method === 'POST') {
      const result = await radar.scanWatchlist();
      sendResult(res, result, req, 502);
      return;
    }

    if (pathname === '/api/hooks' && method === 'POST') {
      const body = await readBody(req);
      const result = await hooks.generateHooks(body);
      sendResult(res, result, req, 502);
      return;
    }

    if (pathname === '/api/render' && method === 'POST') {
      const body = await readBody(req);
      const result = await approval.createCampaignFromAudio(body);
      sendResult(res, result, req, 502);
      return;
    }

    if (pathname === '/api/approval/pending' && method === 'GET') {
      sendJson(res, 200, { ok: true, pending: approval.getPendingQueue() }, req);
      return;
    }

    if (pathname === '/api/approval/history' && method === 'GET') {
      sendJson(res, 200, { ok: true, history: approval.getPublishHistory() }, req);
      return;
    }

    if (pathname === '/api/approval/mark-watched' && method === 'POST') {
      if (!isAuthorizedOperator(req)) {
        sendJson(res, 401, { ok: false, mock: false, error: 'Unauthorized: operator token required' }, req);
        return;
      }
      const body = await readBody(req);
      const updated = approval.markWatched(body.campaignId);
      if (!updated) {
        sendJson(res, 404, { ok: false, mock: false, error: 'Campaign not found' }, req);
        return;
      }
      sendResult(res, updated, req, 400);
      return;
    }

    if (pathname === '/api/approval/reject' && method === 'POST') {
      if (!isAuthorizedOperator(req)) {
        sendJson(res, 401, { ok: false, mock: false, error: 'Unauthorized: operator token required' }, req);
        return;
      }
      const body = await readBody(req);
      const result = approval.rejectCampaign(body.campaignId);
      sendResult(res, result, req, 400);
      return;
    }

    if (pathname === '/api/approval/publish' && method === 'POST') {
      if (!isAuthorizedOperator(req)) {
        sendJson(res, 401, { ok: false, mock: false, error: 'Unauthorized: operator token required' }, req);
        return;
      }
      const body = await readBody(req);
      const result = await approval.publishApprovedCampaign(body.campaignId || body.id, {
        captionHe: body.captionHe,
        captionEn: body.captionEn,
        hashtags: body.hashtags,
        platforms: body.platforms,
      });
      sendResult(res, result, req, 400);
      return;
    }

    if (pathname === '/api/connections' && method === 'GET') {
      const verify = url.searchParams.get('verify') === '1';
      sendJson(res, 200, { ok: true, ...(await approval.getConnectionHealth({ verify })) }, req);
      return;
    }

    if (pathname === '/api/connections/verify' && method === 'POST') {
      sendJson(res, 200, { ok: true, ...(await approval.getConnectionHealth({ verify: true })) }, req);
      return;
    }

    if ((pathname === '/api/music' || pathname === '/api/music/index' || pathname === '/api/media') && method === 'GET') {
      sendJson(res, 200, { ok: true, ...library.getIndexStatus() }, req);
      return;
    }

    if (pathname === '/api/music/search' && method === 'GET') {
      const tracks = library.searchTracks(url.searchParams.get('q') || '', {
        limit: Number(url.searchParams.get('limit') || 50),
        category: url.searchParams.get('category') || undefined,
      });
      sendJson(res, 200, { ok: true, tracks }, req);
      return;
    }

    if (pathname === '/api/music/scan' && method === 'POST') {
      const result = await library.scanLibrary();
      sendResult(res, result, req, 502);
      return;
    }

    if (pathname === '/api/music/stream' || pathname.startsWith('/api/music/stream/')) {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, mock: false, error: 'Use GET' }, req);
        return;
      }
      let id;
      if (pathname === '/api/music/stream') {
        id = url.searchParams.get('id') || url.searchParams.get('path') || '';
      } else {
        try {
          id = decodeURIComponent(pathname.slice('/api/music/stream/'.length));
        } catch {
          sendJson(res, 400, { ok: false, mock: false, error: 'Invalid track path encoding' }, req);
          return;
        }
      }
      const filePath = resolveStreamPath(id);
      if (!filePath) {
        sendJson(res, 404, { ok: false, mock: false, error: 'Track not found' }, req);
        return;
      }
      sendFile(res, filePath, req);
      return;
    }

    if (pathname === '/api/file' && method === 'GET') {
      const relative = url.searchParams.get('path');
      const absolute = safeResolve(relative);
      const exists = Boolean(absolute && fs.existsSync(absolute));
      sendJson(res, 200, {
        ok: exists,
        exists,
        requested: relative || '',
      }, req);
      return;
    }

    if (pathname === '/api/scan' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        mock: false,
        implemented: [
          '/api/health',
          '/api/ops/health',
          '/api/engines',
          '/api/radar',
          '/api/radar/scan',
          '/api/hooks',
          '/api/render',
          '/api/approval/pending',
          '/api/approval/history',
          '/api/approval/mark-watched',
          '/api/approval/reject',
          '/api/approval/publish',
          '/api/connections',
          '/api/connections/verify',
          '/api/music',
          '/api/music/index',
          '/api/music/search',
          '/api/music/scan',
          '/api/music/stream',
          '/api/media',
          '/api/file',
          '/api/scan',
          '/api/mcp/status',
        ],
        unavailable: Object.keys(UNAVAILABLE_PREFIXES),
        outputDir: OUTPUT_DIR,
      }, req);
      return;
    }

    if (pathname === '/api/mcp/status' && method === 'GET') {
      sendJson(res, 200, { ok: true, available: false, reason: 'MCP is not mounted on Studio API' }, req);
      return;
    }

    const unavailableKey = Object.keys(UNAVAILABLE_PREFIXES).find((prefix) => (
      pathname === prefix || pathname.startsWith(`${prefix}/`)
    ));
    if (unavailableKey) {
      sendJson(res, 200, {
        ok: false,
        available: false,
        mock: false,
        error: UNAVAILABLE_PREFIXES[unavailableKey],
        prefix: unavailableKey,
      }, req);
      return;
    }

    sendJson(res, 404, { ok: false, mock: false, error: 'Unknown route' }, req);
  } catch (error) {
    sendJson(res, 500, { ok: false, mock: false, error: error.message }, req);
  }
}

function createStudioApiServer() {
  return http.createServer((req, res) => {
    Promise.resolve(handle(req, res)).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, mock: false, error: error.message }, req);
      }
    });
  });
}

function listenStudioApi(port = DEFAULT_PORT) {
  const server = createStudioApiServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, BIND_HOST, () => {
      const address = server.address();
      console.log(`[studio-api] listening on http://${BIND_HOST}:${address.port}`);
      resolve(server);
    });
  });
}

module.exports = {
  BIND_HOST,
  DEFAULT_PORT,
  createStudioApiServer,
  listenStudioApi,
  handle,
  isReadableFile,
  resolveStreamPath,
  getOperatorToken,
  isAllowedOrigin,
  isAuthorizedOperator,
};

if (require.main === module) {
  listenStudioApi().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
