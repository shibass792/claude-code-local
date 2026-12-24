'use strict';

process.env.SHIBASS_OUTPUT_DIR = require('fs').mkdtempSync(
  require('path').join(require('os').tmpdir(), 'shibass-studio-api-'),
);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { createStudioApiServer, listenStudioApi, BIND_HOST, getOperatorToken } = require('../studio-api');
const library = require('../modules/library');
const radar = require('../modules/radar');
const { PENDING_DB, ROOT, writeJson } = require('../modules/store');

function listen() {
  const server = createStudioApiServer();
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(server, method, urlPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request({
      hostname: '127.0.0.1',
      port: address.port,
      path: urlPath,
      method,
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, raw, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

test('studio API answers OPTIONS so Scan.ps1 does not mark routes missing', async () => {
  const server = await listen();
  try {
    for (const pathName of ['/api/health', '/api/engines', '/api/radar', '/api/hooks', '/api/approval/pending']) {
      const res = await request(server, 'OPTIONS', pathName);
      assert.equal(res.status, 204, pathName);
    }
  } finally {
    server.close();
  }
});

test('studio API health and engines are real JSON, not 404', async () => {
  const server = await listen();
  try {
    const health = await request(server, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.mock, false);

    const ops = await request(server, 'GET', '/api/ops/health');
    assert.equal(ops.status, 200);
    assert.equal(ops.json.ok, true);

    const engines = await request(server, 'GET', '/api/engines');
    assert.equal(engines.status, 200);
    assert.ok(engines.json.engines);
    assert.ok(engines.json.engines.ai);
    assert.ok(engines.json.engines.render);

    const pending = await request(server, 'GET', '/api/approval/pending');
    assert.equal(pending.status, 200);
    assert.ok(Array.isArray(pending.json.pending));

    const unknown = await request(server, 'GET', '/api/does-not-exist');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.ok, false);
  } finally {
    server.close();
  }
});

test('studio API implements music, connections, and honest unavailable prefixes', async () => {
  const server = await listen();
  try {
    const music = await request(server, 'GET', '/api/music/index');
    assert.equal(music.status, 200);
    assert.equal(typeof music.json.indexed, 'boolean');

    const search = await request(server, 'GET', '/api/music/search?q=test');
    assert.equal(search.status, 200);
    assert.ok(Array.isArray(search.json.tracks));

    const connections = await request(server, 'GET', '/api/connections');
    assert.equal(connections.status, 200);
    assert.ok(connections.json.ai);
    assert.ok(connections.json.renderer);

    const instagram = await request(server, 'GET', '/api/instagram/session');
    assert.equal(instagram.status, 200);
    assert.equal(instagram.json.available, false);
    assert.equal(instagram.json.mock, false);

    const missingStream = await request(server, 'GET', '/api/music/stream/does-not-exist');
    assert.equal(missingStream.status, 404);

    const escaped = await request(server, 'GET', '/api/file?path=' + encodeURIComponent('../../../etc/passwd'));
    assert.equal(escaped.json.exists, false);
    assert.equal(escaped.json.path, undefined);

    const localFile = await request(server, 'GET', '/api/file?path=studio-api.js');
    assert.equal(localFile.json.exists, true);
    assert.equal(localFile.json.path, undefined);
    assert.equal(localFile.json.requested, 'studio-api.js');
    assert.ok(!path.isAbsolute(String(localFile.json.requested)));
  } finally {
    server.close();
  }
});

test('studio API streams an indexed audio file', async () => {
  const audioPath = path.join(process.env.SHIBASS_OUTPUT_DIR, 'clip.wav');
  fs.writeFileSync(audioPath, Buffer.from('RIFF'));
  fs.writeFileSync(library.MUSIC_INDEX, JSON.stringify({
    scannedAt: new Date().toISOString(),
    roots: [process.env.SHIBASS_OUTPUT_DIR],
    totals: { all: 1, audio: 1, midi: 0, project: 0 },
    tracks: [{
      path: audioPath,
      name: 'clip',
      fileName: 'clip.wav',
      displayName: 'clip',
      category: 'audio',
    }],
  }));

  const server = await listen();
  try {
    const res = await request(server, 'GET', '/api/music/stream/clip.wav');
    assert.equal(res.status, 200);
    assert.ok(res.json === null || res.raw);
  } finally {
    server.close();
  }
});

test('studio API listener binds loopback only', async () => {
  assert.equal(BIND_HOST, '127.0.0.1');
  const server = await listenStudioApi(0);
  try {
    const address = server.address();
    assert.ok(['127.0.0.1', '::1'].includes(address.address), address.address);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('streaming a directory does not crash the API', async () => {
  const server = await listen();
  try {
    const res = await request(server, 'GET', '/api/music/stream/modules');
    assert.equal(res.status, 404);
    assert.equal(res.json.ok, false);
  } finally {
    server.close();
  }
});

test('publish rejects a caller-supplied watched flag unless the queue agrees', async () => {
  writeJson(PENDING_DB, [{
    id: 'http_unwatched',
    title: 'Nope',
    watched: false,
    platforms: ['instagram'],
  }]);
  const auth = { Authorization: `Bearer ${getOperatorToken()}` };
  const server = await listen();
  try {
    const forged = await request(server, 'POST', '/api/approval/publish', {
      id: 'http_unwatched',
      watched: true,
      platforms: ['instagram'],
    }, auth);
    assert.equal(forged.status, 400);
    assert.equal(forged.json.ok, false);
    assert.match(forged.json.error, /צפות|pending queue/);

    const missing = await request(server, 'POST', '/api/approval/publish', {
      id: 'does-not-exist',
      watched: true,
      platforms: ['instagram'],
    }, auth);
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /pending queue/);
  } finally {
    server.close();
  }
});

test('mark-watched, reject, and publish require operator auth and reject cross-site origins', async () => {
  writeJson(PENDING_DB, [{
    id: 'auth_gate_1',
    title: 'Auth Gate',
    watched: false,
    platforms: ['instagram'],
  }]);
  const auth = { Authorization: `Bearer ${getOperatorToken()}` };
  const server = await listen();
  try {
    const unauthWatch = await request(server, 'POST', '/api/approval/mark-watched', {
      campaignId: 'auth_gate_1',
    });
    assert.equal(unauthWatch.status, 401);
    assert.equal(unauthWatch.json.ok, false);

    const unauthPublish = await request(server, 'POST', '/api/approval/publish', {
      campaignId: 'auth_gate_1',
      platforms: ['instagram'],
    });
    assert.equal(unauthPublish.status, 401);
    assert.equal(unauthPublish.json.ok, false);

    const evilWatch = await request(server, 'POST', '/api/approval/mark-watched', {
      campaignId: 'auth_gate_1',
    }, { ...auth, Origin: 'https://evil.example' });
    assert.equal(evilWatch.status, 403);
    assert.equal(evilWatch.headers['access-control-allow-origin'], undefined);

    const evilPublish = await request(server, 'POST', '/api/approval/publish', {
      campaignId: 'auth_gate_1',
      platforms: ['instagram'],
    }, { ...auth, Origin: 'https://evil.example' });
    assert.equal(evilPublish.status, 403);
    assert.equal(evilPublish.headers['access-control-allow-origin'], undefined);

    const evilPreflight = await request(server, 'OPTIONS', '/api/approval/publish', null, {
      Origin: 'https://evil.example',
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers['access-control-allow-origin'], undefined);

    const pendingBefore = await request(server, 'GET', '/api/approval/pending');
    assert.equal(pendingBefore.json.pending.find((c) => c.id === 'auth_gate_1').watched, false);

    const okWatch = await request(server, 'POST', '/api/approval/mark-watched', {
      campaignId: 'auth_gate_1',
    }, { ...auth, Origin: 'http://127.0.0.1:4000' });
    assert.equal(okWatch.status, 200);
    assert.equal(okWatch.headers['access-control-allow-origin'], 'http://127.0.0.1:4000');
    assert.equal(okWatch.json.watched, true);
  } finally {
    server.close();
  }
});

test('music stream decodes URL-encoded track paths with spaces and non-ASCII names', async () => {
  const fileName = 'My Track שלום.wav';
  const audioPath = path.join(process.env.SHIBASS_OUTPUT_DIR, fileName);
  fs.writeFileSync(audioPath, Buffer.from('RIFF'));
  fs.writeFileSync(library.MUSIC_INDEX, JSON.stringify({
    scannedAt: new Date().toISOString(),
    roots: [process.env.SHIBASS_OUTPUT_DIR],
    totals: { all: 1, audio: 1, midi: 0, project: 0 },
    tracks: [{
      path: audioPath,
      name: 'My Track שלום',
      fileName,
      displayName: 'My Track שלום',
      category: 'audio',
    }],
  }));

  const server = await listen();
  try {
    const res = await request(server, 'GET', `/api/music/stream/${encodeURIComponent(fileName)}`);
    assert.equal(res.status, 200);
    assert.equal(res.raw, 'RIFF');

    const badEncoding = await request(server, 'GET', '/api/music/stream/%E0%A4%A');
    assert.equal(badEncoding.status, 400);
    assert.equal(badEncoding.json.ok, false);
  } finally {
    server.close();
  }
});

test('routes preserve result.ok:false with non-200 status and return 404 on missing mark-watched target', async (t) => {
  const scanMock = t.mock.method(radar, 'scanWatchlist', async () => ({
    ok: false,
    error: 'yt-dlp failed',
  }));
  const auth = { Authorization: `Bearer ${getOperatorToken()}` };
  const server = await listen();
  try {
    const scanRes = await request(server, 'POST', '/api/radar/scan', null, auth);
    assert.equal(scanRes.status, 502);
    assert.equal(scanRes.json.ok, false);
    assert.equal(scanRes.json.error, 'yt-dlp failed');

    const missingWatch = await request(server, 'POST', '/api/approval/mark-watched', {
      campaignId: 'nonexistent_campaign_id',
    }, auth);
    assert.equal(missingWatch.status, 404);
    assert.equal(missingWatch.json.ok, false);
  } finally {
    scanMock.mock.restore();
    server.close();
  }
});

test('mutating studio routes reject requests without the operator token', async () => {
  const server = await listen();
  try {
    for (const pathName of [
      '/api/radar/scan',
      '/api/hooks',
      '/api/render',
      '/api/music/scan',
      '/api/connections/verify',
    ]) {
      const res = await request(server, 'POST', pathName, { topic: 'drop' });
      assert.equal(res.status, 401, pathName);
      assert.equal(res.json.ok, false);
    }
  } finally {
    server.close();
  }
});

test('music stream refuses a symlink that leaves the allowed roots', async () => {
  const outsideDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'shibass-outside-'));
  const secretPath = path.join(outsideDir, 'secret.wav');
  fs.writeFileSync(secretPath, Buffer.from('SECRET'));

  const linkName = 'escape-link.wav';
  const linkPath = path.join(process.env.SHIBASS_OUTPUT_DIR, linkName);
  fs.symlinkSync(secretPath, linkPath);
  fs.writeFileSync(library.MUSIC_INDEX, JSON.stringify({
    scannedAt: new Date().toISOString(),
    roots: [process.env.SHIBASS_OUTPUT_DIR],
    totals: { all: 1, audio: 1, midi: 0, project: 0 },
    tracks: [{
      path: linkPath,
      name: 'escape-link',
      fileName: linkName,
      displayName: 'escape-link',
      category: 'audio',
    }],
  }));

  const server = await listen();
  try {
    const streamed = await request(server, 'GET', `/api/music/stream/${linkName}`);
    assert.equal(streamed.status, 404);
    assert.equal(streamed.json.ok, false);
    assert.notEqual(streamed.raw, 'SECRET');
  } finally {
    server.close();
    fs.rmSync(outsideDir, { recursive: true, force: true });
    fs.rmSync(linkPath, { force: true });
  }
});

test('stream refuses a repository symlink that points outside the root', async () => {
  const outsideDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'shibass-root-outside-'));
  const secretPath = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(secretPath, 'ROOTSECRET');
  const linkName = 'graphify-escape-link.wav';
  const linkPath = path.join(ROOT, linkName);
  fs.symlinkSync(secretPath, linkPath);

  const server = await listen();
  try {
    const streamed = await request(server, 'GET', `/api/music/stream?path=${linkName}`);
    assert.equal(streamed.status, 404);
    assert.notEqual(streamed.raw, 'ROOTSECRET');

    const probed = await request(server, 'GET', `/api/file?path=${linkName}`);
    assert.equal(probed.json.exists, false);
  } finally {
    server.close();
    fs.rmSync(linkPath, { force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('music stream refuses non-audio files under the app root via safeResolve', async () => {
  const secretRel = path.join('config', 'envsecret.txt');
  const secretPath = path.join(ROOT, secretRel);
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, 'SECRET_TOKEN=abc123\n');

  const server = await listen();
  try {
    const streamed = await request(server, 'GET', `/api/music/stream/${secretRel.replace(/\\/g, '/')}`);
    assert.equal(streamed.status, 404);
    assert.equal(streamed.json.ok, false);
    assert.notEqual(streamed.raw, 'SECRET_TOKEN=abc123\n');
  } finally {
    server.close();
    fs.rmSync(secretPath, { force: true });
  }
});

test('music stream ignores poisoned index.roots outside configured scan roots', async () => {
  const outsideDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'shibass-index-poison-'));
  const walletPath = path.join(outsideDir, 'wallet.dat');
  fs.writeFileSync(walletPath, 'PRIVATE_WALLET_BYTES');

  fs.writeFileSync(library.MUSIC_INDEX, JSON.stringify({
    scannedAt: new Date().toISOString(),
    roots: [outsideDir],
    totals: { all: 1, audio: 1, midi: 0, project: 0 },
    tracks: [{
      path: walletPath,
      name: 'wallet.dat',
      fileName: 'wallet.dat',
      displayName: 'wallet.dat',
      category: 'audio',
    }],
  }));

  const server = await listen();
  try {
    const streamed = await request(server, 'GET', '/api/music/stream/wallet.dat');
    assert.equal(streamed.status, 404);
    assert.equal(streamed.json.ok, false);
    assert.notEqual(streamed.raw, 'PRIVATE_WALLET_BYTES');
  } finally {
    server.close();
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('music stream refuses an in-root audio symlink whose realpath is non-audio', async () => {
  const secretPath = path.join(ROOT, 'config', 'envsecret.txt');
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, 'SECRET_TOKEN=abc123\n');

  const mediaDir = path.join(ROOT, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const linkName = 'drop.wav';
  const linkPath = path.join(mediaDir, linkName);
  try {
    fs.unlinkSync(linkPath);
  } catch {
    // absent is fine
  }
  fs.symlinkSync(secretPath, linkPath);

  fs.writeFileSync(library.MUSIC_INDEX, JSON.stringify({
    scannedAt: new Date().toISOString(),
    roots: [ROOT],
    totals: { all: 1, audio: 1, midi: 0, project: 0 },
    tracks: [{
      path: linkPath,
      name: 'drop',
      fileName: linkName,
      displayName: 'drop',
      category: 'audio',
    }],
  }));

  const server = await listen();
  try {
    const streamed = await request(server, 'GET', `/api/music/stream/${linkName}`);
    assert.equal(streamed.status, 404);
    assert.equal(streamed.json.ok, false);
    assert.notEqual(streamed.raw, 'SECRET_TOKEN=abc123\n');
  } finally {
    server.close();
    fs.rmSync(linkPath, { force: true });
    fs.rmSync(secretPath, { force: true });
  }
});
