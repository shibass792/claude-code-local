'use strict';

const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawnSync } = require('child_process');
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

  it('keeps publish_history idempotent across repeated importJsonIntoSqlite runs', (t) => {
    if (!localSql.sqliteAvailable()) {
      t.skip('sqlite3 is not available');
      return;
    }
    const outputDir = path.join(__dirname, '..', 'output');
    const pendingPath = path.join(outputDir, 'pending_campaigns.json');
    const historyPath = path.join(outputDir, 'publish_history.json');
    const snap = new Map();
    for (const file of [pendingPath, historyPath, localSql.DB_PATH]) {
      snap.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
    }
    try {
      fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(
        pendingPath,
        JSON.stringify([{ id: 'camp_idem_1', title: 'Idem', status: 'PUBLISHED', platforms: ['instagram'] }], null, 2),
        'utf8'
      );
      fs.writeFileSync(
        historyPath,
        JSON.stringify([
          {
            campaignId: 'camp_idem_1',
            title: 'Idem',
            platforms: ['instagram'],
            dryRun: false,
            urls: { instagram: 'https://instagram.com/reel/1/' },
            publishedAt: '2026-12-18T10:00:00.000Z',
            serverJobId: 'job_idem_1',
          },
        ], null, 2),
        'utf8'
      );
      if (fs.existsSync(localSql.DB_PATH)) fs.unlinkSync(localSql.DB_PATH);

      const first = localSql.importJsonIntoSqlite();
      const second = localSql.importJsonIntoSqlite();
      assert.equal(first.ok, true);
      assert.equal(second.ok, true);

      const countRes = spawnSync(
        'sqlite3',
        [localSql.DB_PATH, "SELECT COUNT(*) FROM publish_history WHERE campaign_id = 'camp_idem_1';"],
        { encoding: 'utf8' }
      );
      assert.equal(countRes.status, 0);
      assert.equal(countRes.stdout.trim(), '1');
    } finally {
      for (const [file, content] of snap.entries()) {
        if (content === null) {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } else {
          fs.writeFileSync(file, content);
        }
      }
    }
  });

  it('exportDump returns ok:false when sqlite3 is unavailable', () => {
    const origBin = process.env.SHIBASS_SQLITE_BIN;
    const dumpExisted = fs.existsSync(localSql.DUMP_PATH);
    const dumpBackup = dumpExisted ? fs.readFileSync(localSql.DUMP_PATH) : null;
    try {
      if (dumpExisted) fs.unlinkSync(localSql.DUMP_PATH);
      process.env.SHIBASS_SQLITE_BIN = '';
      assert.equal(localSql.sqliteAvailable(), false);
      const res = localSql.exportDump();
      assert.equal(res.ok, false);
      assert.equal(res.mode, 'schema-only');
      assert.equal(res.dumpPath, null);
      assert.ok(res.error);
      assert.equal(fs.existsSync(localSql.DUMP_PATH), false);
    } finally {
      if (origBin === undefined) delete process.env.SHIBASS_SQLITE_BIN;
      else process.env.SHIBASS_SQLITE_BIN = origBin;
      if (dumpBackup !== null) {
        fs.writeFileSync(localSql.DUMP_PATH, dumpBackup);
      } else if (fs.existsSync(localSql.DUMP_PATH)) {
        fs.unlinkSync(localSql.DUMP_PATH);
      }
    }
  });

  it('indexes campaigns.remix_from in schema.sql', (t) => {
    if (!localSql.sqliteAvailable()) {
      t.skip('sqlite3 is not available');
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-schema-'));
    const tmpDb = path.join(tmpDir, 'test.sqlite');
    try {
      const schemaSql = fs.readFileSync(localSql.SCHEMA_PATH, 'utf8');
      const apply = spawnSync('sqlite3', [tmpDb], { input: schemaSql, encoding: 'utf8' });
      assert.equal(apply.status, 0, apply.stderr);

      const idxInfo = spawnSync('sqlite3', [tmpDb, "PRAGMA index_info('idx_campaigns_remix_from');"], {
        encoding: 'utf8',
      });
      assert.equal(idxInfo.status, 0);
      assert.match(idxInfo.stdout, /remix_from/);

      const plan = spawnSync(
        'sqlite3',
        [tmpDb, "EXPLAIN QUERY PLAN SELECT id FROM campaigns WHERE remix_from = 'c1';"],
        { encoding: 'utf8' }
      );
      assert.equal(plan.status, 0);
      assert.match(plan.stdout, /idx_campaigns_remix_from/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('aborts and rolls back runSql transactions on SQL error via -bail', (t) => {
    if (!localSql.sqliteAvailable()) {
      t.skip('sqlite3 is not available');
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-bail-'));
    const tmpDb = path.join(tmpDir, 'bail.sqlite');
    try {
      localSql.runSql(tmpDb, fs.readFileSync(localSql.SCHEMA_PATH, 'utf8'));
      assert.throws(() => {
        localSql.runSql(
          tmpDb,
          [
            'BEGIN;',
            "INSERT INTO meta(key,value) VALUES ('bail_probe','1');",
            "INSERT INTO publish_history(campaign_id,title,published_at) VALUES ('missing_fk','t','now');",
            'COMMIT;',
          ].join('\n')
        );
      });
      const countRes = spawnSync(
        'sqlite3',
        [tmpDb, "SELECT COUNT(*) FROM meta WHERE key = 'bail_probe';"],
        { encoding: 'utf8' }
      );
      assert.equal(countRes.status, 0);
      assert.equal(countRes.stdout.trim(), '0');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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
    try {
      const result = driveSync.syncToDrive({ folderPath: folder });
      assert.equal(result.ok, true);
      assert.ok(result.copied.length >= 1);
      assert.equal(fs.existsSync(path.join(folder, 'sync-manifest.json')), true);
      assert.equal(fs.existsSync(path.join(folder, 'schema.sql')), true);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('syncToDrive returns structured failure when copying fails partway through', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-drive-fail-'));
    try {
      // Directory colliding with watchlist.json forces copyFileSync to throw EISDIR.
      fs.mkdirSync(path.join(folder, 'watchlist.json'));
      const result = driveSync.syncToDrive({ folderPath: folder });
      assert.equal(result.ok, false);
      assert.equal(result.failedFile, 'watchlist.json');
      assert.ok(Array.isArray(result.copied));
      assert.ok(result.error);
      assert.equal(fs.existsSync(path.join(folder, 'sync-manifest.json')), false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('syncFromDrive preserves earlier backups across repeated pulls', () => {
    const outputDir = path.join(__dirname, '..', 'output');
    const historyPath = path.join(outputDir, 'publish_history.json');
    const hadHistory = fs.existsSync(historyPath);
    const origHistory = hadHistory ? fs.readFileSync(historyPath) : null;
    const driveFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-drive-pull-'));
    const createdBackups = [];
    try {
      fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(historyPath, JSON.stringify([{ id: 'v0' }]), 'utf8');

      const driveFile = path.join(driveFolder, 'publish_history.json');
      fs.writeFileSync(driveFile, JSON.stringify([{ id: 'v1' }]), 'utf8');
      const pull1 = driveSync.syncFromDrive({ folderPath: driveFolder });
      assert.equal(pull1.ok, true);
      assert.equal(pull1.backups.length, 1);
      createdBackups.push(...pull1.backups);

      fs.writeFileSync(driveFile, JSON.stringify([{ id: 'v2' }]), 'utf8');
      const pull2 = driveSync.syncFromDrive({ folderPath: driveFolder });
      assert.equal(pull2.ok, true);
      assert.equal(pull2.backups.length, 1);
      createdBackups.push(...pull2.backups);

      assert.notEqual(pull1.backups[0], pull2.backups[0]);
      assert.equal(fs.existsSync(pull1.backups[0]), true);
      assert.equal(fs.existsSync(pull2.backups[0]), true);
      assert.deepEqual(JSON.parse(fs.readFileSync(pull1.backups[0], 'utf8')), [{ id: 'v0' }]);
      assert.deepEqual(JSON.parse(fs.readFileSync(pull2.backups[0], 'utf8')), [{ id: 'v1' }]);
      assert.deepEqual(JSON.parse(fs.readFileSync(historyPath, 'utf8')), [{ id: 'v2' }]);
    } finally {
      for (const bak of createdBackups) {
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
      }
      if (hadHistory) {
        fs.writeFileSync(historyPath, origHistory);
      } else if (fs.existsSync(historyPath)) {
        fs.unlinkSync(historyPath);
      }
      fs.rmSync(driveFolder, { recursive: true, force: true });
    }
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

  it('streams files in sendFile without calling readFileSync', async () => {
    const readSyncSpy = mock.method(fs, 'readFileSync');
    const streamSpy = mock.method(fs, 'createReadStream');
    let res;
    try {
      res = await get('/sql/schema.sql');
      assert.equal(res.status, 200);
      assert.equal(readSyncSpy.mock.callCount(), 0);
      assert.ok(streamSpy.mock.callCount() >= 1);
    } finally {
      readSyncSpy.mock.restore();
      streamSpy.mock.restore();
    }
    assert.equal(res.body, fs.readFileSync(localSql.SCHEMA_PATH, 'utf8'));
  });

  it('blocks path traversal and sibling-prefix bypasses in safeResolve and static routes', async () => {
    const root = path.join(__dirname, '..', 'publish-server', 'public', 'assets');
    assert.equal(publishServer.safeResolve(root, '../../etc/passwd'), null);
    assert.equal(publishServer.safeResolve(root, '..%2f..%2fconfig.json'), null);
    assert.equal(
      publishServer.safeResolve(root, `../${path.basename(root)}-sibling/secret.txt`),
      null
    );
    const traversal = await get('/assets/..%2f..%2fconfig.json');
    assert.equal(traversal.status, 404);
  });
});
