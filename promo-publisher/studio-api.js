#!/usr/bin/env node
'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, 'config/.env') });

const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const {
  isAllowedOrigin: originIsAllowed,
  corsHeadersFor: buildCorsHeaders,
  extractBearerToken,
} = require('../tools/os-bridge/cors-origin');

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

function realpathOrNull(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

function isPathInside(realPath, realRoot) {
  return realPath === realRoot || realPath.startsWith(`${realRoot}${path.sep}`);
}

function containedRealFile(filePath, roots) {
  const realFile = realpathOrNull(filePath);
  if (!realFile) {
    return null;
  }
  const allowed = roots.map((root) => realpathOrNull(root)).filter(Boolean);
  if (!allowed.some((root) => isPathInside(realFile, root))) {
    return null;
  }
  try {
    return fs.statSync(realFile).isFile() ? realFile : null;
  } catch {
    return null;
  }
}

function safeResolve(relativePath) {
  const absolute = resolveFromRoot(relativePath);
  if (!absolute) {
    return null;
  }
  return containedRealFile(absolute, [ROOT]);
}

function streamRoots() {
  // Only configured scan roots + app/output dirs. Never trust music_index.json
  // roots — that file is mutable on-disk state and must not expand the
  // unauthenticated stream allowlist.
  return [...new Set([ROOT, OUTPUT_DIR, ...library.getScanRoots()])];
}

function isStreamableAudioFile(realFilePath) {
  if (!realFilePath) {
    return false;
  }
  const ext = path.extname(realFilePath).toLowerCase();
  return Object.prototype.hasOwnProperty.call(AUDIO_TYPES, ext);
}

/**
 * Unauthenticated GET /api/music/stream must only ever yield a real audio file
 * under an allowed root. Apply the extension check to the realpath so
 * safeResolve fallbacks, poisoned index entries, and *.wav → secret symlinks
 * cannot exfiltrate config/.env or other non-audio files as octet-stream.
 */
function resolveStreamPath(idOrPath) {
  const track = library.findTrack(idOrPath);
  if (track?.path) {
    const contained = containedRealFile(track.path, streamRoots());
    if (isStreamableAudioFile(contained)) {
      return contained;
    }
  }
  const fromRoot = safeResolve(idOrPath);
  if (isStreamableAudioFile(fromRoot)) {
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
  const contentType = AUDIO_TYPES[ext];
  if (!contentType) {
    sendJson(res, 404, { ok: false, mock: false, error: 'Track not found' }, req);
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType,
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

function isAllowedOrigin(origin) {
  return originIsAllowed(origin, process.env.STUDIO_ALLOWED_ORIGINS);
}

function corsHeadersFor(req) {
  return buildCorsHeaders(
    req,
    process.env.STUDIO_ALLOWED_ORIGINS,
    'Content-Type,Authorization,X-Studio-Token,X-Filename',
  );
}

function rejectUnauthorized(req, res) {
  if (isAuthorizedOperator(req)) {
    return false;
  }
  sendJson(res, 401, { ok: false, mock: false, error: 'Unauthorized: operator token required' }, req);
  return true;
}

function isAuthorizedOperator(req) {
  const supplied = extractBearerToken(req?.headers?.authorization)
    || String(req?.headers?.['x-studio-token'] || '').trim();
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

function resolveResultOk(obj) {
  if (obj.ok !== undefined) {
    return Boolean(obj.ok);
  }
  if (obj.success !== undefined) {
    return Boolean(obj.success);
  }
  return true;
}

function resolveResultStatus(ok, obj, failureStatus) {
  if (ok) {
    return 200;
  }
  if (Number.isInteger(obj.status) && obj.status >= 400) {
    return obj.status;
  }
  return failureStatus;
}

function sendResult(res, result, req, failureStatus = 400) {
  const obj = result && typeof result === 'object' ? result : {};
  const ok = resolveResultOk(obj);
  const status = resolveResultStatus(ok, obj, failureStatus);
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

const IMPLEMENTED_ROUTES = Object.freeze([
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
]);

function stripTrailingSlashes(rawPath) {
  let end = rawPath.length;
  while (end > 1 && rawPath.codePointAt(end - 1) === 47) {
    end -= 1;
  }
  return rawPath.slice(0, end) || '/';
}

async function handleApprovalRoutes(pathname, method, req, res) {
  if (pathname === '/api/approval/pending' && method === 'GET') {
    sendJson(res, 200, { ok: true, pending: approval.getPendingQueue() }, req);
    return true;
  }
  if (pathname === '/api/approval/history' && method === 'GET') {
    sendJson(res, 200, { ok: true, history: approval.getPublishHistory() }, req);
    return true;
  }
  if (pathname !== '/api/approval/mark-watched'
    && pathname !== '/api/approval/reject'
    && pathname !== '/api/approval/publish') {
    return false;
  }
  if (method !== 'POST') {
    return false;
  }
  if (rejectUnauthorized(req, res)) {
    return true;
  }
  const body = await readBody(req);
  if (pathname === '/api/approval/mark-watched') {
    const updated = approval.markWatched(body.campaignId);
    if (!updated) {
      sendJson(res, 404, { ok: false, mock: false, error: 'Campaign not found' }, req);
      return true;
    }
    sendResult(res, updated, req, 400);
    return true;
  }
  if (pathname === '/api/approval/reject') {
    sendResult(res, approval.rejectCampaign(body.campaignId), req, 400);
    return true;
  }
  const result = await approval.publishApprovedCampaign(body.campaignId || body.id, {
    captionHe: body.captionHe,
    captionEn: body.captionEn,
    hashtags: body.hashtags,
    platforms: body.platforms,
  });
  sendResult(res, result, req, 400);
  return true;
}

function handleStreamRoute(pathname, method, url, req, res) {
  if (pathname !== '/api/music/stream' && !pathname.startsWith('/api/music/stream/')) {
    return false;
  }
  if (method !== 'GET') {
    sendJson(res, 405, { ok: false, mock: false, error: 'Use GET' }, req);
    return true;
  }
  let id = '';
  if (pathname === '/api/music/stream') {
    id = url.searchParams.get('id') || url.searchParams.get('path') || '';
  } else {
    try {
      id = decodeURIComponent(pathname.slice('/api/music/stream/'.length));
    } catch {
      sendJson(res, 400, { ok: false, mock: false, error: 'Invalid track path encoding' }, req);
      return true;
    }
  }
  const filePath = resolveStreamPath(id);
  if (!filePath) {
    sendJson(res, 404, { ok: false, mock: false, error: 'Track not found' }, req);
    return true;
  }
  sendFile(res, filePath, req);
  return true;
}

async function handleMusicRoutes(pathname, method, url, req, res) {
  const isIndexRoute = pathname === '/api/music' || pathname === '/api/music/index' || pathname === '/api/media';
  if (isIndexRoute && method === 'GET') {
    sendJson(res, 200, { ok: true, ...library.getIndexStatus() }, req);
    return true;
  }
  if (pathname === '/api/music/search' && method === 'GET') {
    const tracks = library.searchTracks(url.searchParams.get('q') || '', {
      limit: Number(url.searchParams.get('limit') || 50),
      category: url.searchParams.get('category') || undefined,
    });
    sendJson(res, 200, { ok: true, tracks }, req);
    return true;
  }
  if (pathname === '/api/music/scan' && method === 'POST') {
    if (rejectUnauthorized(req, res)) {
      return true;
    }
    sendResult(res, await library.scanLibrary(), req, 502);
    return true;
  }
  return handleStreamRoute(pathname, method, url, req, res);
}

async function handleCoreRoutes(pathname, method, url, req, res) {
  if ((pathname === '/api/health' || pathname === '/api/ops/health') && method === 'GET') {
    sendJson(res, 200, { ok: true, mock: false, service: 'shibass-studio-api', port: DEFAULT_PORT }, req);
    return true;
  }
  if (pathname === '/api/engines' && method === 'GET') {
    sendJson(res, 200, await engineStatus(), req);
    return true;
  }
  if (pathname === '/api/radar' && method === 'GET') {
    sendJson(res, 200, { ok: true, feed: radar.getRadarFeed() }, req);
    return true;
  }
  if (pathname === '/api/radar/scan' && method === 'POST') {
    if (rejectUnauthorized(req, res)) {
      return true;
    }
    sendResult(res, await radar.scanWatchlist(), req, 502);
    return true;
  }
  if (pathname === '/api/hooks' && method === 'POST') {
    if (rejectUnauthorized(req, res)) {
      return true;
    }
    sendResult(res, await hooks.generateHooks(await readBody(req)), req, 502);
    return true;
  }
  if (pathname === '/api/render' && method === 'POST') {
    if (rejectUnauthorized(req, res)) {
      return true;
    }
    sendResult(res, await approval.createCampaignFromAudio(await readBody(req)), req, 502);
    return true;
  }
  return false;
}

async function handleUtilityRoutes(pathname, method, url, req, res) {
  if (pathname === '/api/connections' && method === 'GET') {
    const verify = url.searchParams.get('verify') === '1';
    sendJson(res, 200, { ok: true, ...(await approval.getConnectionHealth({ verify })) }, req);
    return true;
  }
  if (pathname === '/api/connections/verify' && method === 'POST') {
    if (rejectUnauthorized(req, res)) {
      return true;
    }
    sendJson(res, 200, { ok: true, ...(await approval.getConnectionHealth({ verify: true })) }, req);
    return true;
  }
  if (pathname === '/api/file' && method === 'GET') {
    const relative = url.searchParams.get('path');
    const absolute = safeResolve(relative);
    const exists = Boolean(absolute && fs.existsSync(absolute));
    sendJson(res, 200, { ok: exists, exists, requested: relative || '' }, req);
    return true;
  }
  if (pathname === '/api/scan' && method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      mock: false,
      implemented: [...IMPLEMENTED_ROUTES],
      unavailable: Object.keys(UNAVAILABLE_PREFIXES),
      outputDir: OUTPUT_DIR,
    }, req);
    return true;
  }
  if (pathname === '/api/mcp/status' && method === 'GET') {
    sendJson(res, 200, { ok: true, available: false, reason: 'MCP is not mounted on Studio API' }, req);
    return true;
  }
  return false;
}

function handleUnavailableRoute(pathname, req, res) {
  const unavailableKey = Object.keys(UNAVAILABLE_PREFIXES).find((prefix) => (
    pathname === prefix || pathname.startsWith(`${prefix}/`)
  ));
  if (!unavailableKey) {
    return false;
  }
  sendJson(res, 200, {
    ok: false,
    available: false,
    mock: false,
    error: UNAVAILABLE_PREFIXES[unavailableKey],
    prefix: unavailableKey,
  }, req);
  return true;
}

async function handle(req, res) {
  const origin = req.headers?.origin;
  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, mock: false, error: 'Forbidden origin' }, req);
    return;
  }

  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = stripTrailingSlashes(url.pathname);
  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    sendCors204(res, req);
    return;
  }

  try {
    const handled = (await handleCoreRoutes(pathname, method, url, req, res))
      || (await handleApprovalRoutes(pathname, method, req, res))
      || (await handleMusicRoutes(pathname, method, url, req, res))
      || (await handleUtilityRoutes(pathname, method, url, req, res))
      || handleUnavailableRoute(pathname, req, res);
    if (!handled) {
      sendJson(res, 404, { ok: false, mock: false, error: 'Unknown route' }, req);
    }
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
