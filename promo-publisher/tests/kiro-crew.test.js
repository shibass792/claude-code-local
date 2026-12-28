'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const {
  probeKiroCrew,
  kiroConnectionCard,
  generateHooksViaKiro,
} = require('../modules/kiro-crew');
const { generateViralHooks } = require('../modules/hooks');
const { getEngineStatus } = require('../modules/engines');

const KIRO_ENV_KEYS = [
  'KIROCREW_ORIGIN',
  'KIROCREW_PORT',
  'KIROCREW_AGENT',
  'KIROCREW_API_TOKEN',
  'KIROCREW_TOKEN',
  'KIROCREW_INTERNAL_SECRET',
  'KIROCREW_LOCAL_SECRET',
  'OLLAMA_HOST',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
];

function snapshotEnv() {
  return Object.fromEntries(KIRO_ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function drain(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function startFakeKiro(options = {}) {
  const secret = options.secret ?? 'local-secret';
  const token = options.token ?? 'sess-token';
  const chatStatus = options.chatStatus ?? 200;
  const requireAuth = options.requireAuth !== false;
  const content = options.content
    ?? 'Drop at 143 BPM hits different in the forest\nThe kick nobody warned you about\nThis bassline is illegal at 6am';
  const seen = { tokenSecret: null, authorization: null, internal: null, model: null };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('kiro');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/token/local') {
      seen.tokenSecret = req.headers['x-local-secret'] || '';
      if (seen.tokenSecret !== secret) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad secret', code: 'UNAUTHORIZED' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token, expires_in: 3600 }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const bodyText = await drain(req);
      seen.authorization = req.headers.authorization || '';
      seen.internal = req.headers['x-internal-secret'] || '';
      try {
        seen.model = JSON.parse(bodyText).model;
      } catch {
        seen.model = null;
      }
      const authorized = seen.authorization === `Bearer ${token}` || Boolean(seen.internal);
      if (requireAuth && !authorized) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
        return;
      }
      res.writeHead(chatStatus, { 'Content-Type': 'application/json' });
      if (chatStatus >= 400) {
        res.end(JSON.stringify({ error: { message: 'refused' } }));
        return;
      }
      res.end(JSON.stringify({
        choices: [{ message: { content } }],
      }));
      return;
    }
    res.writeHead(404);
    res.end('no');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        seen,
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('probe reports down when nothing listens on the Kiro port', async () => {
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = 'http://127.0.0.1:9';
  try {
    const probe = await probeKiroCrew(400);
    assert.equal(probe.mock, false);
    assert.equal(probe.up, false);
    const card = await kiroConnectionCard();
    assert.equal(card.configured, false);
    assert.match(card.statusText, /START-KIRO-CREW/);
  } finally {
    restoreEnv(prev);
  }
});

test('probe reports up when a local Kiro-like server answers', async () => {
  const fake = await startFakeKiro();
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = fake.origin;
  try {
    const probe = await probeKiroCrew(800);
    assert.equal(probe.up, true);
    assert.equal(probe.mock, false);
    const card = await kiroConnectionCard();
    assert.equal(card.configured, true);
    assert.match(card.url, /127\.0\.0\.1/);
  } finally {
    await fake.close();
    restoreEnv(prev);
  }
});

test('generateHooksViaKiro skips honestly when Kiro is down', async () => {
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = 'http://127.0.0.1:9';
  try {
    const result = await generateHooksViaKiro({ title: 'Vandeta Forest', bpm: 143 });
    assert.equal(result.ok, false);
    assert.equal(result.mock, false);
    assert.equal(result.engine, 'kiro');
    assert.match(result.error, /down/i);
  } finally {
    restoreEnv(prev);
  }
});

test('generateHooksViaKiro mints a session token and parses chat completions', async () => {
  const fake = await startFakeKiro({ secret: 'pc-secret', token: 'sess-abc' });
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = fake.origin;
  process.env.KIROCREW_LOCAL_SECRET = 'pc-secret';
  process.env.KIROCREW_AGENT = 'lite';
  delete process.env.KIROCREW_API_TOKEN;
  delete process.env.KIROCREW_TOKEN;
  delete process.env.KIROCREW_INTERNAL_SECRET;
  try {
    const result = await generateHooksViaKiro({ title: 'Vandeta Forest', bpm: 143 });
    assert.equal(result.ok, true);
    assert.equal(result.mock, false);
    assert.equal(result.engine, 'kiro');
    assert.equal(result.model, 'lite');
    assert.ok(result.hooks.length >= 2);
    assert.equal(fake.seen.tokenSecret, 'pc-secret');
    assert.equal(fake.seen.authorization, 'Bearer sess-abc');
    assert.equal(fake.seen.model, 'lite');
  } finally {
    await fake.close();
    restoreEnv(prev);
  }
});

test('generateHooksViaKiro reports 401 instead of faking success', async () => {
  const fake = await startFakeKiro({ chatStatus: 401, requireAuth: false });
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = fake.origin;
  process.env.KIROCREW_API_TOKEN = 'bad-token';
  try {
    const result = await generateHooksViaKiro({ title: 'Vandeta Forest' });
    assert.equal(result.ok, false);
    assert.equal(result.mock, false);
    assert.equal(result.status, 401);
    assert.match(result.error, /401/);
  } finally {
    await fake.close();
    restoreEnv(prev);
  }
});

test('generateViralHooks prefers Kiro when the dashboard answers', async () => {
  const fake = await startFakeKiro({ secret: 'pc-secret', token: 'sess-abc' });
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = fake.origin;
  process.env.KIROCREW_LOCAL_SECRET = 'pc-secret';
  process.env.OLLAMA_HOST = 'http://127.0.0.1:9';
  delete process.env.OPENAI_BASE_URL;
  try {
    const result = await generateViralHooks({ title: 'Vandeta Forest', bpm: 143 });
    assert.equal(result.success, true);
    assert.equal(result.mock, false);
    assert.equal(result.engine, 'kiro');
    assert.ok(result.hooks.length >= 2);
  } finally {
    await fake.close();
    restoreEnv(prev);
  }
});

test('generateViralHooks falls through to metadata when Kiro refuses auth', async () => {
  const fake = await startFakeKiro({ chatStatus: 401, requireAuth: false });
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = fake.origin;
  process.env.KIROCREW_API_TOKEN = 'expired';
  process.env.OLLAMA_HOST = 'http://127.0.0.1:9';
  delete process.env.OPENAI_BASE_URL;
  try {
    const result = await generateViralHooks({ title: 'Dextamine', bpm: 142 });
    assert.equal(result.success, true);
    assert.equal(result.mock, false);
    assert.equal(result.engine, 'metadata');
    assert.match(result.fallbackReason, /401/);
    assert.ok(result.hooks.some((line) => line.includes('Dextamine')));
  } finally {
    await fake.close();
    restoreEnv(prev);
  }
});

test('engine status includes an honest kiro chip', async () => {
  const prev = snapshotEnv();
  process.env.KIROCREW_ORIGIN = 'http://127.0.0.1:9';
  try {
    const status = await getEngineStatus();
    assert.equal(status.mock, false);
    assert.equal(status.engines.kiro.id, 'kiro');
    assert.equal(status.engines.kiro.available, false);
    assert.ok(status.engines.kiro.error);
  } finally {
    restoreEnv(prev);
  }
});
