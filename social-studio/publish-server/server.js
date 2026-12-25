'use strict';

/**
 * ShiBass local server:
 * - Serves HTML portal + studio UI (read-only in browser)
 * - Serves CMD/PS1 downloads
 * - Serves schema.sql (read-only copy) — live SQLite stays on the machine / Drive
 * - POST /v1/publish only after desktop approval
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveMediaFile } = require('./lib/media');
const { runLivePublish, assertSupportedPlatforms } = require('./lib/live-publish');

const ROOT = path.join(__dirname);
const STUDIO_ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const LOG_PATH = path.join(ROOT, 'publish-log.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.sql': 'application/sql; charset=utf-8',
  '.cmd': 'application/octet-stream',
  '.ps1': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const DOWNLOAD_MAP = {
  'START-SERVER.cmd': path.join(STUDIO_ROOT, 'START-SERVER.cmd'),
  'START-SERVER.ps1': path.join(STUDIO_ROOT, 'START-SERVER.ps1'),
  'START-DESKTOP.cmd': path.join(STUDIO_ROOT, 'START-DESKTOP.cmd'),
  'START-DESKTOP.ps1': path.join(STUDIO_ROOT, 'START-DESKTOP.ps1'),
  'OPEN-PORTAL.cmd': path.join(STUDIO_ROOT, 'OPEN-PORTAL.cmd'),
  'OPEN-PORTAL.ps1': path.join(STUDIO_ROOT, 'OPEN-PORTAL.ps1'),
  'SYNC-DRIVE.cmd': path.join(STUDIO_ROOT, 'SYNC-DRIVE.cmd'),
  'SYNC-DRIVE.ps1': path.join(STUDIO_ROOT, 'SYNC-DRIVE.ps1'),
  'INIT-LOCAL-SQL.cmd': path.join(STUDIO_ROOT, 'INIT-LOCAL-SQL.cmd'),
  'INIT-LOCAL-SQL.ps1': path.join(STUDIO_ROOT, 'INIT-LOCAL-SQL.ps1'),
  'ShiBass-Social-Studio.cmd': path.join(STUDIO_ROOT, '..', 'launchers', 'ShiBass-Social-Studio.cmd'),
};

function defaultConfig() {
  return {
    host: '127.0.0.1',
    port: 8787,
    sharedToken: 'change-me-local-only',
    dryRun: true,
    mediaBaseUrl: '',
    serveStatic: true,
    note: 'HTML/CMD/PS1 from server. SQL stays local or Drive Desktop until hosting is purchased. Live publish needs dryRun:false + tokens + mediaBaseUrl HTTPS.',
    instagram: { accessToken: '', pageId: '', igUserId: '' },
    facebook: { accessToken: '', pageId: '' },
    tiktok: { accessToken: '', openId: '' },
  };
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function ensureConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    writeJson(CONFIG_PATH, defaultConfig());
  }
  return { ...defaultConfig(), ...readJson(CONFIG_PATH, {}) };
}

function appendLog(entry, logPath = LOG_PATH) {
  try {
    let log = [];
    if (fs.existsSync(logPath)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(logPath, 'utf8'));
      } catch {
        return {
          ok: false,
          corrupt: true,
          error: 'publish-log.json פגום — הלוג הקיים נשמר ולא הוחלף',
        };
      }
      if (!Array.isArray(parsed)) {
        return {
          ok: false,
          corrupt: true,
          error: 'publish-log.json פגום — הלוג הקיים נשמר ולא הוחלף',
        };
      }
      log = parsed;
    }
    log.unshift(entry);
    writeJson(logPath, log.slice(0, 200));
    return { ok: true };
  } catch (err) {
    // Never fail the publish response because logging failed.
    return { ok: false, error: err.message || String(err) };
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function safeResolve(rootDir, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(requestPath || ''));
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const resolvedRoot = path.resolve(rootDir);
  const cleaned = decoded.replace(/^[/\\]+/, '');
  const absolute = path.resolve(resolvedRoot, cleaned);
  if (absolute !== resolvedRoot && !absolute.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return absolute;
}

function sendFile(res, filePath, downloadName) {
  if (!filePath) {
    sendJson(res, 404, { ok: false, error: 'File not found' });
    return true;
  }
  fs.stat(filePath, (statErr, stat) => {
    if (statErr || !stat?.isFile()) {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 404, { ok: false, error: 'File not found' });
      }
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Content-Length': stat.size,
    };
    if (downloadName) {
      headers['Content-Disposition'] = `attachment; filename="${downloadName}"`;
    }
    const stream = fs.createReadStream(filePath);
    stream.once('open', () => {
      if (res.writableEnded || res.destroyed) {
        stream.destroy();
        return;
      }
      res.writeHead(200, headers);
      stream.pipe(res);
    });
    stream.on('error', (err) => {
      if (!res.headersSent && !res.writableEnded) {
        const status = err?.code === 'ENOENT' ? 404 : 500;
        const message = status === 404 ? 'File not found' : err.message || 'File read error';
        sendJson(res, status, { ok: false, error: message });
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!res.writableEnded && !stream.destroyed) {
        stream.destroy();
      }
    });
  });
  return true;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB — publish payloads are JSON metadata

function readBody(req, { maxBytes = MAX_BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error(`גוף בקשה גדול מדי (מעל ${maxBytes} בתים)`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function authOk(req, cfg) {
  const header = req.headers.authorization || '';
  if (!cfg.sharedToken || cfg.sharedToken === 'change-me-local-only') {
    return false;
  }
  const expected = `Bearer ${cfg.sharedToken}`;
  try {
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function assertApprovedPayload(body) {
  if (!body || typeof body !== 'object') {
    throw new Error('גוף בקשה ריק');
  }
  if (!body.campaign?.id) {
    throw new Error('חסר campaign.id');
  }
  if (!body.approvedAt) {
    throw new Error('חסר approvedAt — השרת מקבל רק קמפיין שאושר בפאנל');
  }
  if (!Array.isArray(body.platforms) || !body.platforms.length) {
    throw new Error('בחר לפחות פלטפורמה אחת');
  }
  // Dry-run used to mint fake URLs for any string (e.g. "twitter") and return
  // ok:true; live mode ignored unknown names with no result row. Reject both.
  assertSupportedPlatforms(body.platforms);
}

async function handlePublish(req, res, cfg) {
  if (!cfg.sharedToken || cfg.sharedToken === 'change-me-local-only') {
    return sendJson(res, 401, {
      ok: false,
      error: 'sharedToken עדיין ברירת המחדל change-me-local-only — החלף אותו לפני פרסום',
    });
  }
  if (!authOk(req, cfg)) {
    return sendJson(res, 401, { ok: false, error: 'Unauthorized — sharedToken לא תואם' });
  }

  let body;
  try {
    body = await readBody(req);
    assertApprovedPayload(body);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message || 'בקשה לא תקינה' });
  }

  const dryRun = cfg.dryRun !== false;
  const jobId = `pub_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const receivedAt = new Date().toISOString();

  let result;
  if (dryRun) {
    const urls = {};
    for (const platform of body.platforms) {
      urls[platform] = `https://${platform}.com/shibass/server-dry/${body.campaign.id}`;
    }
    result = {
      ok: true,
      jobId,
      dryRun: true,
      mode: 'dry-run',
      receivedAt,
      campaignId: body.campaign.id,
      platforms: body.platforms,
      urls,
      note: 'dry-run בשרת — לא נשלח ל-Meta/TikTok. שים dryRun:false + טוקנים + mediaBaseUrl (HTTPS) ב-publish-server/config.json לפרסום חי.',
    };
  } else {
    try {
      const live = await runLivePublish(body, cfg, jobId);
      result = {
        ...live,
        receivedAt,
        campaignId: body.campaign.id,
        platforms: body.platforms,
      };
    } catch (err) {
      result = {
        ok: false,
        jobId,
        dryRun: false,
        mode: 'live',
        receivedAt,
        campaignId: body.campaign.id,
        platforms: body.platforms,
        urls: {},
        error: err.message || String(err),
      };
    }
  }

  const logResult = appendLog({
    jobId,
    campaignId: body.campaign.id,
    platforms: body.platforms,
    dryRun: result.dryRun !== false,
    mode: result.mode,
    ok: result.ok,
    approvedAt: body.approvedAt,
    urls: result.urls,
    error: result.error,
    at: receivedAt,
  });
  if (!logResult.ok) {
    result.logWarning = logResult.error;
  }

  return sendJson(res, result.ok ? 200 : 502, result);
}

function handleMedia(req, res, url) {
  // GET /media/:token/:fileName — public fetch for Meta/TikTok (via tunnel HTTPS)
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[0] !== 'media') {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  const token = parts[1];
  const fileName = parts[2];
  const filePath = resolveMediaFile(token, fileName);
  if (!filePath) {
    return sendJson(res, 404, { ok: false, error: 'Media not found' });
  }
  return sendFile(res, filePath);
}

function handleHealth(_req, res, cfg) {
  const liveReady = Boolean(
    cfg.dryRun === false &&
      cfg.mediaBaseUrl &&
      /^https:\/\//i.test(cfg.mediaBaseUrl) &&
      ((cfg.instagram?.accessToken && cfg.instagram?.igUserId) ||
        (cfg.facebook?.accessToken && cfg.facebook?.pageId) ||
        cfg.tiktok?.accessToken)
  );
  return sendJson(res, 200, {
    ok: true,
    service: 'shibass-publish-server',
    role: 'portal+publish',
    approval: 'desktop-panel-only',
    dryRun: cfg.dryRun !== false,
    liveReady,
    mediaBaseUrlConfigured: Boolean(cfg.mediaBaseUrl),
    host: cfg.host,
    port: cfg.port,
    serves: ['HTML portal', 'CMD/PS1 downloads', 'studio UI read-only', 'schema.sql copy', 'staged media'],
    sqlPolicy: 'local_or_google_drive_until_hosting',
    contents: [
      'GET /',
      'GET /studio/',
      'GET /downloads/*',
      'GET /sql/schema.sql',
      'GET /media/:token/:file',
      'GET /v1/health',
      'POST /v1/publish',
    ],
    keepsLocal: ['approval UI', 'SQLite DB', 'watchedOnce gate', 'reject', 'radar', 'tokens'],
  });
}

function handleStatic(req, res, url) {
  // Portal home
  if (url.pathname === '/' || url.pathname === '/index.html') {
    return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }

  // Portal assets
  if (url.pathname.startsWith('/assets/')) {
    const filePath = safeResolve(path.join(PUBLIC_DIR, 'assets'), url.pathname.slice('/assets/'.length));
    return sendFile(res, filePath);
  }

  // Studio UI (browser read-only — Electron IPC will not work here)
  if (url.pathname === '/studio' || url.pathname === '/studio/') {
    return sendFile(res, path.join(STUDIO_ROOT, 'ui', 'index.html'));
  }
  if (url.pathname.startsWith('/studio/')) {
    const rel = url.pathname.slice('/studio/'.length);
    const filePath = safeResolve(path.join(STUDIO_ROOT, 'ui'), rel || 'index.html');
    return sendFile(res, filePath);
  }

  // SQL schema download (live DB file is NOT served — stays local/Drive)
  if (url.pathname === '/sql/schema.sql') {
    return sendFile(res, path.join(STUDIO_ROOT, 'sql', 'schema.sql'), 'schema.sql');
  }

  // Script downloads
  if (url.pathname.startsWith('/downloads/')) {
    const name = path.basename(url.pathname);
    const mapped = DOWNLOAD_MAP[name];
    if (!mapped) return sendJson(res, 404, { ok: false, error: 'Unknown download' });
    return sendFile(res, mapped, name);
  }

  // Catalog of downloads
  if (url.pathname === '/v1/downloads') {
    return sendJson(res, 200, {
      ok: true,
      files: Object.keys(DOWNLOAD_MAP),
      sql: ['/sql/schema.sql'],
      note: 'Live SQLite DB is not exposed over HTTP — use SYNC-DRIVE or local INIT-LOCAL-SQL.',
    });
  }

  return null;
}

function isServiceIndex(pathname) {
  return pathname === '/v1' || pathname === '/api';
}

async function routeApi(req, res, cfg, url) {
  if (req.method === 'GET' && url.pathname === '/v1/health') {
    return handleHealth(req, res, cfg);
  }
  if (req.method === 'POST' && url.pathname === '/v1/publish') {
    await handlePublish(req, res, cfg);
    return undefined;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
    return handleMedia(req, res, url);
  }
  return null;
}

function routePublicGet(req, res, cfg, url) {
  if (req.method !== 'GET') return null;
  if (cfg.serveStatic !== false) {
    const handled = handleStatic(req, res, url);
    if (handled !== null) return handled;
  }
  if (isServiceIndex(url.pathname)) {
    return sendJson(res, 200, {
      service: 'shibass-publish-server',
      endpoints: [
        'GET /',
        'GET /studio/',
        'GET /downloads/*',
        'GET /sql/schema.sql',
        'GET /media/:token/:file',
        'GET /v1/health',
        'POST /v1/publish',
      ],
    });
  }
  return null;
}

function createServer(cfg) {
  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${cfg.host}:${cfg.port}`);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      return;
    }

    try {
      const apiResult = await routeApi(req, res, cfg, url);
      if (apiResult !== null) return;
      const publicResult = routePublicGet(req, res, cfg, url);
      if (publicResult !== null) return;
      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: err.message || 'Internal server error' });
      }
    }
  });
}

function start(options = {}) {
  const cfg = { ...ensureConfig(), ...options };
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    // eslint-disable-next-line no-console
    console.log(
      `[shibass-publish-server] http://${cfg.host}:${cfg.port}  portal=/  studio=/studio/  downloads=/downloads/`
    );
  });
  return server;
}

if (require.main === module) {
  start();
}

module.exports = {
  start,
  createServer,
  ensureConfig,
  defaultConfig,
  CONFIG_PATH,
  LOG_PATH,
  DOWNLOAD_MAP,
  PUBLIC_DIR,
  assertApprovedPayload,
  authOk,
  handleStatic,
  appendLog,
  sendFile,
  safeResolve,
};
