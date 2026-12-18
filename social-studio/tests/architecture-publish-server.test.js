'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const architectureMap = require('../modules/architecture-map');
const systemHealth = require('../modules/system-health');
const publishServer = require('../publish-server/server');
const { forwardApprovedCampaign, probePublishServer } = require('../modules/publish-client');

describe('architecture map', () => {
  it('documents runsOn, contents and move hints for every known component', () => {
    const board = architectureMap.getArchitectureBoard();
    assert.ok(board.summaryHe);
    assert.ok(board.rules.length >= 3);
    assert.ok(board.byMove.keep.length >= 4);
    assert.ok(board.byMove.move.length >= 3);
    assert.ok(board.byMove.server.some((c) => c.id === 'publishServer'));
    for (const meta of Object.values(architectureMap.ARCHITECTURE.components)) {
      assert.ok(meta.runsOnHe);
      assert.ok(meta.moveHintHe);
      assert.ok(Array.isArray(meta.contents) && meta.contents.length >= 1);
    }
  });

  it('enriches health components with architecture fields', async () => {
    const report = await systemHealth.buildHealthReport({
      skipOllama: true,
      skipPublishServer: true,
    });
    assert.ok(report.architecture?.byMove);
    const localEngine = report.components.find((c) => c.id === 'localEngine');
    const publish = report.components.find((c) => c.id === 'publishServer');
    assert.equal(localEngine.runsOn, 'panel');
    assert.ok(localEngine.contents.includes('אשר / דחה') || localEngine.contents.length >= 3);
    assert.equal(localEngine.moveHint, 'keep');
    assert.ok(publish);
    assert.equal(publish.runsOn, 'publish_server');
    assert.ok(publish.contents.some((x) => String(x).includes('/v1/publish')));
  });
});

describe('publish-only server', () => {
  let server;
  const port = 18787;
  const token = 'test-token-arch';
  const baseUrl = `http://127.0.0.1:${port}`;

  before(async () => {
    server = publishServer.createServer({
      host: '127.0.0.1',
      port,
      sharedToken: token,
      dryRun: true,
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('health endpoint reports publish-only role', async () => {
    const probe = await probePublishServer({ baseUrl });
    assert.equal(probe.online, true);
    assert.equal(probe.health.approval, 'desktop-panel-only');
    assert.ok(['publish-only', 'portal+publish'].includes(probe.health.role));
  });

  it('rejects publish without approvedAt', async () => {
    const raw = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/v1/publish',
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
        (r) => {
          let body = '';
          r.on('data', (c) => {
            body += c;
          });
          r.on('end', () => resolve({ status: r.statusCode, body: JSON.parse(body || '{}') }));
        }
      );
      req.on('error', reject);
      req.write(JSON.stringify({ campaign: { id: 'nope' }, platforms: ['instagram'] }));
      req.end();
    });
    assert.equal(raw.status, 400);
    assert.match(raw.body.error || '', /approvedAt/);
  });

  it('accepts approved payload after desktop approval fields present', async () => {
    const res = await forwardApprovedCampaign(
      {
        id: 'camp_arch_1',
        title: 'Test',
        captionHe: 'בדיקה',
        platforms: ['tiktok'],
        status: 'PENDING_APPROVAL',
      },
      ['tiktok'],
      { enabled: true, baseUrl, sharedToken: token }
    );
    assert.equal(res.forwarded, true);
    assert.equal(res.body.dryRun, true);
    assert.ok(res.body.jobId);
  });
});
