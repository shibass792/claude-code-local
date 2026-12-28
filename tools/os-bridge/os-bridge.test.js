'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { classifyPath, isStudioProxyPath, STUDIO_PREFIXES } = require('./routes');
const { safeCorsOrigin, extractBearerToken } = require('./cors-origin');
const crypto = require('crypto');
const {
  EXTRACT_PATTERNS,
  extractApiPaths,
  collectEndpoints,
  buildScanReport,
  walkFiles,
  requestOnce,
  probeEndpoints,
} = require('./scan');
const {
  tryHandleOsBridge,
  studioProxyTarget,
  sanitizeProxyHeaders,
  probeStudio,
  getBridgeToken,
  DEFAULT_STUDIO_PROXY_TIMEOUT_MS,
  resolveStudioProxyTimeoutMs,
} = require('./proxy');
const { createOsServer, listenOsBridge, BIND_HOST } = require('./listen');
const { patchServerSource, patchServerFile } = require('./patch-server');
const { applyOsBridge } = require('./apply');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function request(server, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request({
      hostname: '127.0.0.1',
      port: address.port,
      path: urlPath,
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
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
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('classify studio, local, ollama, and unknown paths', () => {
  assert.equal(classifyPath('/api/engines').kind, 'studio-proxy');
  assert.equal(classifyPath('/api/approval/publish').kind, 'studio-proxy');
  assert.equal(classifyPath('/api/os/health').kind, 'os-bridge');
  assert.equal(classifyPath('/api/ops/health').kind, 'os-bridge');
  assert.equal(classifyPath('/api/sb-daw/jobs/').kind, 'sb-daw');
  assert.equal(classifyPath('/api/health').kind, 'local-ide');
  assert.equal(classifyPath('/api/tags').kind, 'ollama');
  assert.equal(classifyPath('/api/generate').kind, 'ollama');
  assert.equal(classifyPath('/api/mystery').kind, 'unknown');
  assert.equal(isStudioProxyPath('/api/health'), false);
  assert.equal(isStudioProxyPath('/api/sb-daw/jobs/'), false);
  assert.equal(isStudioProxyPath('/api/engines'), true);
  assert.ok(STUDIO_PREFIXES.includes('/api/scan'));
});

test('extract matches the interactive PowerShell fetch/axios regex plus json()', () => {
  const source = [
    "fetch('/api/radar')",
    "axios.get('/api/engines')",
    "axios.post(window.__getApiBase() + '/api/render')",
    "json('GET', '/api/approval/pending')",
    "fetch(`/api/music/stream/${track.id}`)",
  ].join('\n');
  const found = extractApiPaths(source);
  assert.ok(found.includes('/api/radar'));
  assert.ok(found.includes('/api/engines'));
  assert.ok(found.includes('/api/render'));
  assert.ok(found.includes('/api/approval/pending'));
  assert.ok(found.includes('/api/music/stream'));
  const fetchPattern = EXTRACT_PATTERNS[0];
  fetchPattern.lastIndex = 0;
  assert.equal(fetchPattern.test("prefetch('/api/fake')"), false);
  fetchPattern.lastIndex = 0;
  assert.equal(fetchPattern.test("refetch('/api/fake')"), false);
  fetchPattern.lastIndex = 0;
  assert.equal(fetchPattern.test("fetch('/api/radar')"), true);
});

test('scan classifies promo-publisher UI calls as studio-proxy', () => {
  const root = path.join(__dirname, '..', '..', 'promo-publisher');
  const { endpoints: rows, truncated } = collectEndpoints(root);
  assert.equal(truncated, false);
  const engines = rows.find((row) => row.endpoint === '/api/engines');
  assert.ok(engines, 'studio-api.js should declare /api/engines');
  assert.equal(engines.kind, 'studio-proxy');
  assert.equal(engines.host, 4052);
  const report = buildScanReport({ root });
  assert.equal(report.mock, false);
  assert.ok(report.summary.counts.studioProxy >= 8);
});

test('OPTIONS on studio routes is 204 even when Studio API is down', async () => {
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = 'http://127.0.0.1:9';
  const server = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const options = await request(server, 'OPTIONS', '/api/engines');
    assert.equal(options.status, 204);

    const proxied = await request(server, 'GET', '/api/engines');
    assert.equal(proxied.status, 502);
    assert.equal(proxied.json.mock, false);
    assert.match(proxied.json.error, /Studio API not running/);

    const skipped = await request(server, 'GET', '/api/health');
    assert.equal(skipped.status, 404);
    const jobs = await request(server, 'GET', '/api/sb-daw/jobs/');
    assert.equal(jobs.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('GET /api/os/health reports studio down without faking success', async () => {
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = 'http://127.0.0.1:9';
  const server = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const health = await request(server, 'GET', '/api/os/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.mock, false);
    assert.equal(health.json.studio.up, false);
    assert.ok(health.json.proxied.includes('/api/engines'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('GET /api/engines proxies to a live Studio API', async () => {
  const studio = await listen((req, res) => {
    if (req.url.startsWith('/api/engines')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mock: false, engines: ['ffmpeg'] }));
      return;
    }
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const engines = await request(osServer, 'GET', '/api/engines');
    assert.equal(engines.status, 200);
    assert.equal(engines.json.mock, false);
    assert.deepEqual(engines.json.engines, ['ffmpeg']);

    const health = await request(osServer, 'GET', '/api/os/health');
    assert.equal(health.json.studio.up, true);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('studioProxyTarget pins host to the configured studio origin', () => {
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = 'http://127.0.0.1:4052';
  try {
    const target = studioProxyTarget('http://evil.example/api/engines?x=1');
    assert.equal(target.hostname, '127.0.0.1');
    assert.equal(String(target.port), '4052');
    assert.equal(target.path, '/api/engines?x=1');
    const relative = studioProxyTarget('//evil.example/api/radar');
    assert.equal(relative.hostname, '127.0.0.1');
    assert.equal(relative.path, '/api/radar');
    process.env.STUDIO_API_ORIGIN = 'http://evil.example:4052';
    assert.equal(studioProxyTarget('/api/engines'), null);
  } finally {
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('proxy strips Location headers from studio responses', async () => {
  const studio = await listen((req, res) => {
    res.writeHead(302, {
      Location: 'http://evil.example/phish',
      Refresh: '0;url=http://evil.example/phish',
      'Content-Type': 'application/json',
    });
    res.end(JSON.stringify({ ok: true, mock: false }));
  });
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const proxied = await request(osServer, 'GET', '/api/engines');
    assert.equal(proxied.status, 302);
    assert.equal(proxied.headers.location, undefined);
    assert.equal(proxied.headers.refresh, undefined);
    assert.equal(sanitizeProxyHeaders({ Location: 'http://evil.example/' }).location, undefined);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('POST body is forwarded to Studio API', async () => {
  let received = '';
  const studio = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mock: false, echo: JSON.parse(received) }));
    });
  });
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const posted = await request(osServer, 'POST', '/api/hooks', { topic: 'drop' }, {
      Authorization: `Bearer ${getBridgeToken()}`,
    });
    assert.equal(posted.status, 200);
    assert.equal(posted.json.echo.topic, 'drop');
    assert.match(received, /drop/);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('patcher inserts the OS bridge after the sb-daw mount', () => {
  const source = [
    "const http = require('http');",
    'function onRequest(req, res) {',
    '  // shibass-sb-daw-jobs-mount',
    "  if (require('./tools/sb-daw/mount').tryHandleSbDaw(req, res)) return;",
    '  // explicit health-check path: /api/sb-daw/jobs/',
    "  res.end('legacy');",
    '}',
    'http.createServer(onRequest).listen(4000);',
    '',
  ].join('\n');
  const patched = patchServerSource(source, path.join('/tmp/fake-os', 'server.js'));
  assert.equal(patched.changed, true);
  const jobsAt = patched.source.indexOf('tryHandleSbDaw');
  const bridgeAt = patched.source.indexOf('tryHandleOsBridge');
  assert.ok(jobsAt >= 0 && bridgeAt > jobsAt);
  assert.match(patched.source, /\/api\/os\/health/);
});

test('applyOsBridge writes a standalone server.js when none exists', () => {
  const root = tempDir('os-bridge-empty-');
  const report = applyOsBridge(root);
  assert.equal(report.ok, true);
  assert.equal(report.servers[0].reason, 'wrote-standalone');
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSource, /shibass-os-bridge-standalone/);
  assert.match(serverSource, /\/api\/os\/health/);
  assert.match(serverSource, /listenOsBridge/);
});

test('applyOsBridge patches a fixture server.js', () => {
  const root = tempDir('os-bridge-root-');
  fs.writeFileSync(path.join(root, 'server.js'), [
    "const http = require('http');",
    'function onRequest(req, res) {',
    "  res.end('legacy');",
    '}',
    'http.createServer(onRequest).listen(4000);',
    '',
  ].join('\n'));
  const report = applyOsBridge(root);
  assert.equal(report.ok, true);
  assert.equal(report.mock, false);
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(serverSource, /tryHandleOsBridge/);
  assert.match(serverSource, /\/api\/os\/health/);
  const again = patchServerFile(path.join(root, 'server.js'));
  assert.equal(again.changed, false);
});

test('standalone OS listener answers /api/health and OPTIONS for studio prefixes', async () => {
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = 'http://127.0.0.1:9';
  const server = createOsServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const health = await request(server, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.service, 'shibass-os');

    const unknown = await request(server, 'GET', '/<script>alert(1)</script>');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error, 'Unknown route');
    assert.equal(unknown.raw.includes('<script>'), false);
    assert.equal(unknown.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(unknown.headers['x-content-type-options'], 'nosniff');

    const options = await request(server, 'OPTIONS', '/api/engines');
    assert.equal(options.status, 204);

    const osHealth = await request(server, 'GET', '/api/os/health');
    assert.equal(osHealth.status, 200);
    assert.equal(osHealth.json.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('https origins are reported down instead of rejecting the whole scan', async () => {
  const result = await requestOnce('https://127.0.0.1:4052', '/api/health', 'GET');
  assert.equal(result.down, true);
  assert.equal(result.ok, false);
  assert.match(result.error, /unsupported protocol/);
});

test('walkFiles reports when maxFiles truncates the walk', () => {
  const dir = tempDir('scan-trunc-');
  for (let i = 0; i < 5; i += 1) {
    fs.writeFileSync(path.join(dir, `file${i}.js`), `fetch('/api/item${i}')\n`);
  }
  const walk = walkFiles(dir, { maxFiles: 2, maxDepth: 2 });
  assert.equal(walk.files.length, 2);
  assert.equal(walk.truncated, true);
  const report = buildScanReport({ root: dir, maxFiles: 2 });
  assert.equal(report.truncated, true);
  assert.equal(report.filesScanned, 2);
});

test('OS listener binds loopback only', async () => {
  assert.equal(BIND_HOST, '127.0.0.1');
  const server = await listenOsBridge(0);
  try {
    const address = server.address();
    assert.ok(['127.0.0.1', '::1'].includes(address.address), address.address);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('proxy times out when Studio accepts and never responds', async () => {
  const studio = await listen(() => {});
  const prevOrigin = process.env.STUDIO_API_ORIGIN;
  const prevTimeout = process.env.STUDIO_PROXY_TIMEOUT_MS;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  process.env.STUDIO_PROXY_TIMEOUT_MS = '200';
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const started = Date.now();
    const proxied = await request(osServer, 'GET', '/api/engines');
    assert.equal(proxied.status, 504);
    assert.equal(proxied.json.detail, 'timeout');
    assert.ok(Date.now() - started < 4000);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prevOrigin === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prevOrigin;
    }
    if (prevTimeout === undefined) {
      delete process.env.STUDIO_PROXY_TIMEOUT_MS;
    } else {
      process.env.STUDIO_PROXY_TIMEOUT_MS = prevTimeout;
    }
  }
});

test('default studio proxy timeout covers sequential Meta/TikTok poll budgets', () => {
  // Each platform budgets ~300s of status polling; publish runs them sequentially.
  const metaPollMs = 300_000;
  const tiktokPollMs = 300_000;
  assert.ok(
    DEFAULT_STUDIO_PROXY_TIMEOUT_MS >= metaPollMs + tiktokPollMs,
    `default ${DEFAULT_STUDIO_PROXY_TIMEOUT_MS} must cover Meta+TikTok polls`,
  );
  assert.equal(resolveStudioProxyTimeoutMs({}), DEFAULT_STUDIO_PROXY_TIMEOUT_MS);
  assert.equal(resolveStudioProxyTimeoutMs({ STUDIO_PROXY_TIMEOUT_MS: '' }), DEFAULT_STUDIO_PROXY_TIMEOUT_MS);
  assert.equal(resolveStudioProxyTimeoutMs({ STUDIO_PROXY_TIMEOUT_MS: '0' }), DEFAULT_STUDIO_PROXY_TIMEOUT_MS);
  assert.equal(resolveStudioProxyTimeoutMs({ STUDIO_PROXY_TIMEOUT_MS: 'nope' }), DEFAULT_STUDIO_PROXY_TIMEOUT_MS);
  assert.equal(resolveStudioProxyTimeoutMs({ STUDIO_PROXY_TIMEOUT_MS: '200' }), 200);
});

test('proxy keeps a slow Studio publish response under the raised default', async () => {
  const studio = await listen((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, slow: true }));
    }, 250);
  });
  const prevOrigin = process.env.STUDIO_API_ORIGIN;
  const prevTimeout = process.env.STUDIO_PROXY_TIMEOUT_MS;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  // Former default (15s) is irrelevant here; assert a value above the delay works.
  // Regression: values like 200 would 504 before Studio finishes (see prior test).
  process.env.STUDIO_PROXY_TIMEOUT_MS = '5000';
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const proxied = await request(osServer, 'POST', '/api/approval/publish', '{}', {
      Authorization: `Bearer ${getBridgeToken()}`,
    });
    assert.equal(proxied.status, 200);
    assert.equal(proxied.json.ok, true);
    assert.equal(proxied.json.slow, true);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prevOrigin === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prevOrigin;
    }
    if (prevTimeout === undefined) {
      delete process.env.STUDIO_PROXY_TIMEOUT_MS;
    } else {
      process.env.STUDIO_PROXY_TIMEOUT_MS = prevTimeout;
    }
  }
});

test('INSTALL-OS-BRIDGE.ps1 pins the SHA256 of Patch-OsBridge.ps1', () => {
  const patcherPath = path.join(__dirname, 'Patch-OsBridge.ps1');
  const installerPath = path.join(__dirname, '..', '..', 'INSTALL-OS-BRIDGE.ps1');
  const hash = crypto.createHash('sha256').update(fs.readFileSync(patcherPath)).digest('hex');
  const installer = fs.readFileSync(installerPath, 'utf8');
  assert.match(installer, new RegExp(hash));
  assert.match(installer, /Get-FileHash/);
  assert.match(installer, /Assert-PatcherHash/);
});

test('Windows installer scripts are ASCII so PowerShell 5.1 does not eat quotes', () => {
  const files = [
    path.join(__dirname, 'Patch-OsBridge.ps1'),
    path.join(__dirname, '..', '..', 'INSTALL-OS-BRIDGE.ps1'),
    path.join(__dirname, '..', '..', 'Scan-ShiBassApis.ps1'),
    path.join(__dirname, '..', '..', 'Scan.ps1'),
    path.join(__dirname, '..', '..', 'START-OS-SERVER.cmd'),
    path.join(__dirname, '..', '..', 'INSTALL-OS-BRIDGE.ps1'),
  ];
  const patcher = fs.readFileSync(files[0], 'utf8');
  assert.match(patcher, /Scan-ShiBassApis\.ps1/);
  for (const filePath of files) {
    const bytes = fs.readFileSync(filePath);
    for (let i = 0; i < bytes.length; i += 1) {
      assert.ok(bytes[i] <= 127, `${path.basename(filePath)} has non-ASCII at byte ${i}`);
    }
  }
});

test('scan collects /api calls from .ts, .tsx, .jsx, .mjs, and .vue files', () => {
  const dir = tempDir('scan-exts-');
  try {
    fs.writeFileSync(path.join(dir, 'a.ts'), "fetch('/api/from-ts')\n");
    fs.writeFileSync(path.join(dir, 'b.tsx'), "fetch('/api/from-tsx')\n");
    fs.writeFileSync(path.join(dir, 'c.jsx'), "fetch('/api/from-jsx')\n");
    fs.writeFileSync(path.join(dir, 'd.mjs'), "fetch('/api/from-mjs')\n");
    fs.writeFileSync(path.join(dir, 'e.vue'), "<script>fetch('/api/from-vue')</script>\n");
    const { endpoints } = collectEndpoints(dir);
    const names = endpoints.map((e) => e.endpoint);
    for (const expected of ['/api/from-ts', '/api/from-tsx', '/api/from-jsx', '/api/from-mjs', '/api/from-vue']) {
      assert.ok(names.includes(expected), `missing ${expected}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scan keeps nested src/media and src/output while skipping root media and output dirs', () => {
  const dir = tempDir('scan-dirs-');
  try {
    fs.mkdirSync(path.join(dir, 'src', 'media'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'output'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'output'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'media', 'player.js'), "fetch('/api/src-media')\n");
    fs.writeFileSync(path.join(dir, 'src', 'output', 'export.ts'), "fetch('/api/src-output')\n");
    fs.writeFileSync(path.join(dir, 'media', 'skip.js'), "fetch('/api/root-media')\n");
    fs.writeFileSync(path.join(dir, 'output', 'skip.js'), "fetch('/api/root-output')\n");

    const { endpoints } = collectEndpoints(dir);
    const names = endpoints.map((e) => e.endpoint);
    assert.ok(names.includes('/api/src-media'));
    assert.ok(names.includes('/api/src-output'));
    assert.equal(names.includes('/api/root-media'), false);
    assert.equal(names.includes('/api/root-output'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('probeEndpoints runs OPTIONS probes concurrently instead of sequentially', async () => {
  const osServer = await listen((req, res) => {
    if (req.url === '/api/os/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    setTimeout(() => {
      res.writeHead(204);
      res.end();
    }, 150);
  });
  try {
    const osOrigin = `http://127.0.0.1:${osServer.address().port}`;
    const endpoints = Array.from({ length: 6 }, (_, i) => ({
      endpoint: `/api/item-${i}`,
      kind: 'studio-proxy',
    }));
    const started = Date.now();
    const live = await probeEndpoints(endpoints, osOrigin, 'http://127.0.0.1:9', { concurrency: 6 });
    const elapsed = Date.now() - started;
    assert.equal(live.probes.length, 6);
    assert.ok(live.probes.every((p) => p.options.ok === true));
    assert.ok(elapsed < 600, `expected concurrent probing (<600ms), got ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
  }
});

test('requestOnce only treats 204 or 200+Allow OPTIONS responses as present', async () => {
  const srv = await listen((req, res) => {
    if (req.url === '/api/ok-204') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/api/ok-200-allow') {
      res.writeHead(200, { Allow: 'GET, OPTIONS' });
      res.end();
      return;
    }
    if (req.url === '/api/catchall-200') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>fallback</html>');
      return;
    }
    res.writeHead(500);
    res.end('err');
  });
  try {
    const origin = `http://127.0.0.1:${srv.address().port}`;
    assert.equal((await requestOnce(origin, '/api/ok-204', 'OPTIONS')).ok, true);
    assert.equal((await requestOnce(origin, '/api/ok-200-allow', 'OPTIONS')).ok, true);
    assert.equal((await requestOnce(origin, '/api/catchall-200', 'OPTIONS')).ok, false);
    assert.equal((await requestOnce(origin, '/api/error-500', 'OPTIONS')).ok, false);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('bridge enforces loopback CORS origins and authorization on write methods', async () => {
  let studioWrites = 0;
  const studio = await listen((req, res) => {
    if (req.method === 'POST') studioWrites += 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true }));
  });
  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = `http://127.0.0.1:${studio.address().port}`;
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const evilGet = await request(osServer, 'GET', '/api/os/health', null, {
      Origin: 'https://evil.example',
    });
    assert.equal(evilGet.status, 403);
    assert.equal(evilGet.headers['access-control-allow-origin'], undefined);

    const evilPost = await request(osServer, 'POST', '/api/hooks', { x: 1 }, {
      Origin: 'https://evil.example',
      Authorization: `Bearer ${getBridgeToken()}`,
    });
    assert.equal(evilPost.status, 403);
    assert.equal(evilPost.headers['access-control-allow-origin'], undefined);

    const localGet = await request(osServer, 'GET', '/api/engines', null, {
      Origin: 'http://127.0.0.1:4000',
    });
    assert.equal(localGet.status, 200);
    assert.equal(localGet.headers['access-control-allow-origin'], 'http://127.0.0.1:4000');

    const unauthWrite = await request(osServer, 'POST', '/api/hooks', { topic: 'nope' });
    assert.equal(unauthWrite.status, 401);
    assert.equal(studioWrites, 0);

    const sanitized = sanitizeProxyHeaders({ 'access-control-allow-origin': '*' });
    assert.equal(sanitized['access-control-allow-origin'], undefined);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    await new Promise((resolve) => studio.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('probeStudio and localHealth handle https Studio origins without throwing', async () => {
  const probe = await probeStudio('https://127.0.0.1:4052');
  assert.equal(probe.up, false);
  assert.equal(probe.status, 0);
  assert.match(probe.error, /unsupported protocol/);

  const prev = process.env.STUDIO_API_ORIGIN;
  process.env.STUDIO_API_ORIGIN = 'https://127.0.0.1:4052';
  const osServer = await listen((req, res) => {
    if (!tryHandleOsBridge(req, res)) {
      res.writeHead(404);
      res.end('nope');
    }
  });
  try {
    const health = await request(osServer, 'GET', '/api/os/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.studio.up, false);
    assert.match(health.json.studio.error, /unsupported protocol/);
  } finally {
    await new Promise((resolve) => osServer.close(resolve));
    if (prev === undefined) {
      delete process.env.STUDIO_API_ORIGIN;
    } else {
      process.env.STUDIO_API_ORIGIN = prev;
    }
  }
});

test('patchServerSource escapes require paths containing apostrophes as valid JS', () => {
  const serverPath = path.join(os.tmpdir(), "Shibass's Studio", 'server.js');
  const expressSrc = [
    "const express = require('express');",
    'const app = express();',
    'app.listen(4000);',
    '',
  ].join('\n');
  const patchedExpress = patchServerSource(expressSrc, serverPath);
  assert.equal(patchedExpress.changed, true);
  assert.doesNotThrow(() => new vm.Script(patchedExpress.source));

  const rawSrc = [
    "const http = require('http');",
    'function onRequest(req, res) {',
    "  res.end('ok');",
    '}',
    'http.createServer(onRequest).listen(4000);',
    '',
  ].join('\n');
  const patchedRaw = patchServerSource(rawSrc, serverPath);
  assert.equal(patchedRaw.changed, true);
  assert.doesNotThrow(() => new vm.Script(patchedRaw.source));
});

test('safeCorsOrigin rebuilds loopback origins and uses the env allowlist entry', () => {
  assert.equal(safeCorsOrigin('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  assert.equal(safeCorsOrigin('https://evil.example'), null);
  assert.equal(safeCorsOrigin('https://evil.example', 'https://evil.example'), 'https://evil.example');
  assert.equal(safeCorsOrigin('not a url'), null);
});

test('extractBearerToken reads the token without a backtracking regex', () => {
  assert.equal(extractBearerToken('Bearer secret-key'), 'secret-key');
  assert.equal(extractBearerToken('bearer  spaced '), 'spaced');
  assert.equal(extractBearerToken('Basic abc'), '');
  assert.equal(extractBearerToken(''), '');
});
