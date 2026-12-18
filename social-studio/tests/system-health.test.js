'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const systemHealth = require('../modules/system-health');
const dashboard = require('../modules/dashboard');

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
