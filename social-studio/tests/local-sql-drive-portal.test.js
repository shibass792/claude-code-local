'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const localSql = require('../modules/local-sql');
const driveSync = require('../modules/drive-sync');
const publishServer = require('../publish-server/server');
const systemHealth = require('../modules/system-health');

describe('local SQL stays on machine', () => {
  it('has schema and can init sqlite locally', () => {
    assert.equal(fs.existsSync(localSql.SCHEMA_PATH), true);
    const init = localSql.ensureLocalDatabase();
    assert.equal(init.ok, true);
    assert.ok(['sqlite', 'schema-only'].includes(init.mode));
    if (init.mode === 'sqlite') {
      const imported = localSql.importJsonIntoSqlite();
      assert.equal(imported.ok, true);
      const dump = localSql.exportDump();
      assert.equal(dump.ok, true);
      assert.equal(fs.existsSync(localSql.DUMP_PATH), true);
      assert.equal(fs.existsSync(localSql.DB_PATH), true);
    }
  });

  it('health report includes localSql + driveSync components', async () => {
    const report = await systemHealth.buildHealthReport({
      skipOllama: true,
      skipPublishServer: true,
    });
    assert.ok(report.components.find((c) => c.id === 'localSql'));
    assert.ok(report.components.find((c) => c.id === 'driveSync'));
    assert.ok(report.architecture.summaryHe.includes('SQL') || report.architecture.rules.some((r) => r.id === 'sql-local-or-drive'));
  });
});

describe('Drive folder sync', () => {
  it('copies SQL/JSON into a temp Drive-like folder', () => {
    localSql.ensureLocalDatabase();
    try {
      localSql.importJsonIntoSqlite();
      localSql.exportDump();
    } catch {
      /* schema-only ok */
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-drive-'));
    const result = driveSync.syncToDrive({ folderPath: folder });
    assert.equal(result.ok, true);
    assert.ok(result.copied.length >= 1);
    assert.equal(fs.existsSync(path.join(folder, 'sync-manifest.json')), true);
    assert.equal(fs.existsSync(path.join(folder, 'schema.sql')), true);
  });
});

describe('server serves HTML + CMD/PS1', () => {
  let server;
  const port = 18788;

  before(async () => {
    server = publishServer.createServer({
      host: '127.0.0.1',
      port,
      sharedToken: 'portal-test',
      dryRun: true,
      serveStatic: true,
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  function get(pathname) {
    return new Promise((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}${pathname}`, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString('utf8'),
              type: res.headers['content-type'] || '',
            });
          });
        })
        .on('error', reject);
    });
  }

  it('serves portal HTML at /', async () => {
    const res = await get('/');
    assert.equal(res.status, 200);
    assert.match(res.type, /text\/html/);
    assert.match(res.body, /SHIBASS/);
    assert.match(res.body, /SQL/);
  });

  it('serves START-SERVER.cmd download', async () => {
    const res = await get('/downloads/START-SERVER.cmd');
    assert.equal(res.status, 200);
    assert.match(res.body, /publish-server|npm run publish-server/i);
  });

  it('serves START-DESKTOP.ps1 download', async () => {
    const res = await get('/downloads/START-DESKTOP.ps1');
    assert.equal(res.status, 200);
    assert.match(res.body, /npm start/i);
  });

  it('serves schema.sql but not live DB over HTTP catalog note', async () => {
    const schema = await get('/sql/schema.sql');
    assert.equal(schema.status, 200);
    assert.match(schema.body, /CREATE TABLE/i);
    const catalog = await get('/v1/downloads');
    assert.equal(catalog.status, 200);
    const json = JSON.parse(catalog.body);
    assert.match(json.note || '', /not exposed/i);
  });

  it('serves studio index under /studio/', async () => {
    const res = await get('/studio/');
    assert.equal(res.status, 200);
    assert.match(res.body, /ShiBass Social Studio/i);
  });
});
