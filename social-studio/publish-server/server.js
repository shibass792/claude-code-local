'use strict';

/**
 * Minimal publish-only server.
 * Does NOT approve campaigns — the desktop panel must approve first.
 *
 * Endpoints:
 *   GET  /v1/health
 *   POST /v1/publish   { campaign, approvedAt, platforms } + Authorization: Bearer <token>
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname);
const CONFIG_PATH = path.join(ROOT, 'config.json');
const LOG_PATH = path.join(ROOT, 'publish-log.json');

function defaultConfig() {
  return {
    host: '127.0.0.1',
    port: 8787,
    sharedToken: 'change-me-local-only',
    dryRun: true,
    note: 'Tokens for Meta/TikTok live here when dryRun=false. Approval stays on desktop.',
    instagram: { accessToken: '', pageId: '' },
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

function appendLog(entry) {
  const log = readJson(LOG_PATH, []);
  log.unshift(entry);
  writeJson(LOG_PATH, log.slice(0, 200));
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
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
  const expected = `Bearer ${cfg.sharedToken}`;
  if (!cfg.sharedToken || cfg.sharedToken === 'change-me-local-only') {
    return header === expected;
  }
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
  if (!body.campaign || !body.campaign.id) {
    throw new Error('חסר campaign.id');
  }
  if (!body.approvedAt) {
    throw new Error('חסר approvedAt — השרת מקבל רק קמפיין שאושר בפאנל');
  }
  if (!Array.isArray(body.platforms) || !body.platforms.length) {
    throw new Error('בחר לפחות פלטפורמה אחת');
  }
  if (body.campaign.status && body.campaign.status !== 'PUBLISHED' && body.campaign.status !== 'PENDING_APPROVAL') {
    // Allow pending payload that was just approved client-side before status flip
  }
}

async function handlePublish(req, res, cfg) {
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
  const urls = {};
  for (const platform of body.platforms) {
    urls[platform] = dryRun
      ? `https://${platform}.com/shibass/server-dry/${body.campaign.id}`
      : null;
  }

  const result = {
    ok: true,
    jobId,
    dryRun,
    receivedAt: new Date().toISOString(),
    campaignId: body.campaign.id,
    platforms: body.platforms,
    urls,
    note: dryRun
      ? 'dry-run בשרת — לא נשלח ל-Meta/TikTok. שים dryRun:false + טוקנים ב-publish-server/config.json לפרסום חי.'
      : 'מצב חי — וויירו כאן קריאות Graph/TikTok (עדיין לא מחוברות בסקאפולד).',
  };

  appendLog({
    jobId,
    campaignId: body.campaign.id,
    platforms: body.platforms,
    dryRun,
    approvedAt: body.approvedAt,
    at: result.receivedAt,
  });

  return sendJson(res, 200, result);
}

function handleHealth(_req, res, cfg) {
  return sendJson(res, 200, {
    ok: true,
    service: 'shibass-publish-server',
    role: 'publish-only',
    approval: 'desktop-panel-only',
    dryRun: cfg.dryRun !== false,
    host: cfg.host,
    port: cfg.port,
    contents: [
      'POST /v1/publish',
      'GET /v1/health',
      'sharedToken auth',
      'publish-log.json',
    ],
    keepsLocal: ['approval UI', 'watchedOnce gate', 'reject', 'radar', 'templates'],
  });
}

function createServer(cfg) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${cfg.host}:${cfg.port}`);
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      return handleHealth(req, res, cfg);
    }
    if (req.method === 'POST' && url.pathname === '/v1/publish') {
      return handlePublish(req, res, cfg);
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/v1')) {
      return sendJson(res, 200, {
        service: 'shibass-publish-server',
        endpoints: ['GET /v1/health', 'POST /v1/publish'],
      });
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

function start(options = {}) {
  const cfg = { ...ensureConfig(), ...options };
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    // eslint-disable-next-line no-console
    console.log(
      `[shibass-publish-server] listening on http://${cfg.host}:${cfg.port} (dryRun=${cfg.dryRun !== false})`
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
  assertApprovedPayload,
  authOk,
};
