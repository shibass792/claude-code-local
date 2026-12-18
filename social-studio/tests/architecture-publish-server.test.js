'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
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

  it('returns fresh copies so caller mutations do not alter ARCHITECTURE', () => {
    const first = architectureMap.getArchitectureBoard();
    const originalTitle = first.rules[0].titleHe;
    const originalCount = first.byMove.keep[0].contents.length;

    first.byMove.keep[0].contents.push('mutated-entry');
    first.rules[0].titleHe = 'mutated-title';
    first.rules.push({ id: 'extra', titleHe: 'x', detailHe: 'y' });

    const second = architectureMap.getArchitectureBoard();
    assert.equal(second.byMove.keep[0].contents.length, originalCount);
    assert.ok(!second.byMove.keep[0].contents.includes('mutated-entry'));
    assert.equal(second.rules[0].titleHe, originalTitle);
    assert.ok(!second.rules.some((r) => r.id === 'extra'));

    const enriched = architectureMap.enrichComponent({ id: first.byMove.keep[0].id });
    enriched.contents.push('mutated-enriched');
    const enrichedAgain = architectureMap.enrichComponent({ id: first.byMove.keep[0].id });
    assert.ok(!enrichedAgain.contents.includes('mutated-enriched'));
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

  it('preserves corrupted publish-log.json instead of overwriting it', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-log-'));
    const tmpLog = path.join(tmpDir, 'publish-log.json');
    try {
      fs.writeFileSync(tmpLog, '{broken-json', 'utf8');
      const resInvalid = publishServer.appendLog({ jobId: 'j1' }, tmpLog);
      assert.equal(resInvalid.ok, false);
      assert.equal(resInvalid.corrupt, true);
      assert.equal(fs.readFileSync(tmpLog, 'utf8'), '{broken-json');

      fs.writeFileSync(tmpLog, '{"not":"an-array"}', 'utf8');
      const resNonArray = publishServer.appendLog({ jobId: 'j2' }, tmpLog);
      assert.equal(resNonArray.ok, false);
      assert.equal(resNonArray.corrupt, true);
      assert.equal(fs.readFileSync(tmpLog, 'utf8'), '{"not":"an-array"}');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const hadLog = fs.existsSync(publishServer.LOG_PATH);
    const origLog = hadLog ? fs.readFileSync(publishServer.LOG_PATH) : null;
    try {
      fs.writeFileSync(publishServer.LOG_PATH, '{broken-live-log', 'utf8');
      const res = await forwardApprovedCampaign(
        {
          id: 'camp_corrupt_log',
          title: 'Test',
          captionHe: 'בדיקה',
          platforms: ['tiktok'],
          status: 'PENDING_APPROVAL',
        },
        ['tiktok'],
        { enabled: true, baseUrl, sharedToken: token }
      );
      assert.equal(res.forwarded, true);
      assert.ok(res.body.logWarning);
      assert.equal(fs.readFileSync(publishServer.LOG_PATH, 'utf8'), '{broken-live-log');
    } finally {
      if (hadLog) {
        fs.writeFileSync(publishServer.LOG_PATH, origLog);
      } else if (fs.existsSync(publishServer.LOG_PATH)) {
        fs.unlinkSync(publishServer.LOG_PATH);
      }
    }
  });
});
