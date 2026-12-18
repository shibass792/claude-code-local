'use strict';

const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const systemHealth = require('../modules/system-health');
const dashboard = require('../modules/dashboard');
const localSql = require('../modules/local-sql');

describe('system health map', () => {
  it('reports every component with status, location and fix', async () => {
    const report = await systemHealth.buildHealthReport({ skipOllama: true, skipPublishServer: true });
    assert.ok(report.components.length >= 11);
    assert.ok(report.overview.total === report.components.length);
    assert.ok(report.architecture?.summaryHe);
    for (const c of report.components) {
      assert.ok(c.id, 'missing id');
      assert.ok(c.nameHe, `missing nameHe for ${c.id}`);
      assert.ok(c.status, `missing status for ${c.id}`);
      assert.ok(c.summary, `missing summary for ${c.id}`);
      assert.ok(c.location, `missing location for ${c.id}`);
      assert.ok(c.fix, `missing fix for ${c.id}`);
      assert.ok(c.runsOnHe, `missing runsOnHe for ${c.id}`);
      assert.ok(Array.isArray(c.contents) && c.contents.length >= 1, `missing contents for ${c.id}`);
      assert.equal(typeof c.working, 'boolean');
    }
  });

  it('marks local engine and dry-run as working without network tokens', async () => {
    const report = await systemHealth.buildHealthReport({ skipOllama: true, skipPublishServer: true });
    const localEngine = report.components.find((c) => c.id === 'localEngine');
    const dryRun = report.components.find((c) => c.id === 'dryRunPublisher');
    const ig = report.components.find((c) => c.id === 'instagram');
    assert.equal(localEngine.status, 'ok');
    assert.equal(localEngine.working, true);
    assert.equal(dryRun.status, 'ok');
    assert.equal(ig.working, false);
    assert.ok(['blocked', 'warn'].includes(ig.status));
  });

  it('repairLocalSystems creates config and output scaffolding', () => {
    const result = systemHealth.repairLocalSystems();
    assert.equal(result.success, true);
    assert.ok(fs.existsSync(systemHealth.CONNECTIONS_FILE));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'output')));
    assert.ok(result.actions.some((a) => a.id === 'connections-config' && a.ok));
  });

  it('ensureConnectionsConfig preserves corrupted connections.json instead of overwriting it', () => {
    const cfgPath = systemHealth.CONNECTIONS_FILE;
    const hadCfg = fs.existsSync(cfgPath);
    const origCfg = hadCfg ? fs.readFileSync(cfgPath) : null;
    try {
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      fs.writeFileSync(cfgPath, '{broken-connections', 'utf8');
      const cfg = systemHealth.ensureConnectionsConfig();
      assert.equal(fs.readFileSync(cfgPath, 'utf8'), '{broken-connections');
      assert.equal(typeof cfg.instagram.igUserId, 'string');
    } finally {
      if (hadCfg) {
        fs.writeFileSync(cfgPath, origCfg);
      } else if (fs.existsSync(cfgPath)) {
        fs.unlinkSync(cfgPath);
      }
    }
  });

  it('repairLocalSystems reports SQL import failure instead of marking it ok', () => {
    const ensureSpy = mock.method(localSql, 'ensureLocalDatabase', () => ({
      ok: true,
      mode: 'sqlite',
      dbPath: localSql.DB_PATH,
    }));
    const importSpy = mock.method(localSql, 'importJsonIntoSqlite', () => ({
      ok: false,
      mode: 'sqlite',
      error: 'mock corrupt publish_history.json',
    }));
    const dumpSpy = mock.method(localSql, 'exportDump', () => ({
      ok: true,
      mode: 'sqlite',
      dumpPath: localSql.DUMP_PATH,
    }));
    try {
      const result = systemHealth.repairLocalSystems();
      const importAction = result.actions.find((a) => a.id === 'local-sql-import');
      assert.ok(importAction);
      assert.equal(importAction.ok, false);
      assert.match(importAction.message, /mock corrupt publish_history\.json/);
      assert.equal(result.success, false);
    } finally {
      ensureSpy.mock.restore();
      importSpy.mock.restore();
      dumpSpy.mock.restore();
    }
  });
});

describe('dashboard includes health board', () => {
  it('exposes health overview and component list', async () => {
    const panel = await dashboard.getDeskPanel();
    assert.ok(panel.health?.overview);
    assert.ok(panel.health.components.length >= 10);
    assert.equal(panel.stats.connectionsTotal, panel.health.overview.total);
    assert.equal(typeof panel.stats.localReady, 'boolean');
    assert.equal(typeof panel.stats.publishReady, 'boolean');
  });
});
