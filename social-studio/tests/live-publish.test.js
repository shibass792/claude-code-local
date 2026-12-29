'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const {
  stageLocalVideo,
  resolvePublicMediaUrl,
  resolveMediaFile,
  STAGING_DIR,
} = require('../publish-server/lib/media');
const { requestJson } = require('../publish-server/lib/http-json');
const {
  buildCaption,
  publishInstagramReel,
  waitForIgContainer,
  DEFAULT_IG_POLL_TIMEOUT_MS,
} = require('../publish-server/lib/meta-publish');
const { buildTitle, publishTikTokPullFromUrl } = require('../publish-server/lib/tiktok-publish');
const { runLivePublish } = require('../publish-server/lib/live-publish');
const publishServer = require('../publish-server/server');
const {
  forwardApprovedCampaign,
  DEFAULT_LIVE_TIMEOUT_MS,
} = require('../modules/publish-client');

describe('media staging', () => {
  it('stages a local file and resolves HTTPS mediaBaseUrl', () => {
    const tmp = path.join(os.tmpdir(), `shibass-vid-${Date.now()}.mp4`);
    fs.writeFileSync(tmp, Buffer.from('fake-video'));
    const staged = stageLocalVideo(tmp, 'job_test_1');
    assert.equal(staged.ok, true);
    assert.ok(staged.relativeUrl.startsWith('/media/'));
    const resolved = resolvePublicMediaUrl({
      staged,
      mediaBaseUrl: 'https://tunnel.example',
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.url, `https://tunnel.example${staged.relativeUrl}`);
    const file = resolveMediaFile(staged.token, staged.fileName);
    assert.ok(file && fs.existsSync(file));
    fs.unlinkSync(tmp);
  });

  it('accepts provided publicMediaUrl without staging', () => {
    const resolved = resolvePublicMediaUrl({
      publicMediaUrl: 'https://cdn.example/v.mp4',
      staged: null,
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.source, 'provided');
  });
});

describe('meta + tiktok helpers', () => {
  it('builds caption and title', () => {
    const campaign = {
      captionEn: 'Hook',
      hashtags: '#ShiBass',
      title: 'T',
    };
    assert.match(buildCaption(campaign), /Hook/);
    assert.match(buildTitle(campaign), /#ShiBass/);
  });

  it('publishes Instagram reel via mocked Graph', async () => {
    let step = 0;
    const request = async (method, url) => {
      step += 1;
      if (url.includes('/media_publish')) {
        return { ok: true, status: 200, body: { id: 'media_99' } };
      }
      if (url.includes('/media') && method === 'POST') {
        return { ok: true, status: 200, body: { id: 'container_1' } };
      }
      if (url.includes('container_1')) {
        return { ok: true, status: 200, body: { status_code: 'FINISHED' } };
      }
      return { ok: false, status: 500, body: {} };
    };
    const res = await publishInstagramReel(
      { captionEn: 'hi', hashtags: '#x' },
      'https://cdn.example/a.mp4',
      { accessToken: 'tok', igUserId: 'ig1' },
      { request }
    );
    assert.equal(res.ok, true);
    assert.equal(res.mediaId, 'media_99');
    assert.ok(step >= 3);
  });

  it('keeps a multi-minute IG container poll budget by default', () => {
    assert.ok(DEFAULT_IG_POLL_TIMEOUT_MS >= 300000);
  });

  it('keeps a live client deadline that outlasts Graph poll budgets', () => {
    assert.ok(DEFAULT_LIVE_TIMEOUT_MS >= DEFAULT_IG_POLL_TIMEOUT_MS);
    assert.ok(DEFAULT_LIVE_TIMEOUT_MS >= 600000);
  });

  it('retries transient IG container poll failures until FINISHED', async () => {
    const statuses = [
      { ok: false, status: 503, body: { error: { message: 'blip' } } },
      { ok: true, status: 200, body: { status_code: 'IN_PROGRESS' } },
      { ok: true, status: 200, body: { status_code: 'FINISHED' } },
    ];
    let i = 0;
    const request = async () => statuses[i++];
    let t = 0;
    const ready = await waitForIgContainer('c1', 'tok', {
      request,
      pollIntervalMs: 1,
      pollTimeoutMs: 60_000,
      sleepFn: async () => {},
      now: () => {
        t += 1;
        return t;
      },
    });
    assert.equal(ready.ok, true);
    assert.equal(ready.status, 'FINISHED');
    assert.equal(i, 3);
  });

  it('fails fast on non-transient IG container poll errors', async () => {
    const request = async () => ({
      ok: false,
      status: 400,
      body: { error: { message: 'bad token' } },
    });
    const ready = await waitForIgContainer('c1', 'tok', {
      request,
      pollIntervalMs: 1,
      pollTimeoutMs: 60_000,
      sleepFn: async () => {},
    });
    assert.equal(ready.ok, false);
    assert.match(ready.error, /bad token/);
  });

  it('times out when IG container stays IN_PROGRESS past the budget', async () => {
    const request = async () => ({
      ok: true,
      status: 200,
      body: { status_code: 'IN_PROGRESS' },
    });
    let t = 0;
    const ready = await waitForIgContainer('c1', 'tok', {
      request,
      pollIntervalMs: 1,
      pollTimeoutMs: 10,
      sleepFn: async () => {},
      now: () => {
        const cur = t;
        t += 5;
        return cur;
      },
    });
    assert.equal(ready.ok, false);
    assert.match(ready.error, /timed out/);
  });

  it('publishes TikTok inbox pull-from-url via mock', async () => {
    const request = async () => ({
      ok: true,
      status: 200,
      body: { data: { publish_id: 'p_abc' } },
    });
    const res = await publishTikTokPullFromUrl(
      { captionEn: 'hi' },
      'https://cdn.example/a.mp4',
      { accessToken: 'tt' },
      { request }
    );
    assert.equal(res.ok, true);
    assert.equal(res.publishId, 'p_abc');
  });
});

describe('live-publish orchestrator', () => {
  it('runs live path with publicMediaUrl and mocks', async () => {
    const result = await runLivePublish(
      {
        platforms: ['instagram', 'tiktok'],
        campaign: { id: 'c1', captionEn: 'Live test', hashtags: '#t' },
        publicMediaUrl: 'https://cdn.example/live.mp4',
      },
      {
        dryRun: false,
        instagram: { accessToken: 'a', igUserId: 'ig' },
        tiktok: { accessToken: 'b' },
      },
      'job_live_1',
      {
        publishIg: async () => ({
          ok: true,
          platform: 'instagram',
          mediaId: '1',
          url: 'https://instagram.com/reel/1/',
        }),
        publishFb: async () => ({ ok: false, skipped: true }),
        publishTt: async () => ({
          ok: true,
          platform: 'tiktok',
          publishId: 'tt1',
        }),
      }
    );
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, false);
    assert.equal(result.publishedCount, 1);
    assert.equal(result.inboxCount, 1);
    assert.ok(result.urls.instagram);
    assert.ok(result.urls.tiktok);
  });

  it('requires igUserId for Instagram and does not fall back to pageId', async () => {
    let requestCalled = false;
    const result = await runLivePublish(
      {
        platforms: ['instagram'],
        campaign: { id: 'c_ig_missing', captionEn: 'No igUserId' },
        publicMediaUrl: 'https://cdn.example/live.mp4',
      },
      {
        dryRun: false,
        instagram: { accessToken: 'tok', pageId: 'fb_page_123' },
      },
      'job_ig_missing',
      {
        request: async () => {
          requestCalled = true;
          return { ok: true, status: 200, body: { id: 'unexpected' } };
        },
      }
    );
    assert.equal(requestCalled, false);
    assert.equal(result.ok, false);
    assert.equal(result.publishedCount, 0);
    assert.equal(result.results[0].platform, 'instagram');
    assert.equal(result.results[0].skipped, true);
  });

  it('excludes TikTok inbox uploads from publishedCount and notes inbox status', async () => {
    const result = await runLivePublish(
      {
        platforms: ['tiktok'],
        campaign: { id: 'c_tt_inbox', captionEn: 'Inbox only' },
        publicMediaUrl: 'https://cdn.example/live.mp4',
      },
      {
        dryRun: false,
        tiktok: { accessToken: 'tt_tok' },
      },
      'job_tt_inbox',
      {
        publishTt: async () => ({
          ok: true,
          platform: 'tiktok',
          inbox: true,
          publishId: 'tt_inbox_1',
        }),
      }
    );
    assert.equal(result.ok, true);
    assert.equal(result.publishedCount, 0);
    assert.equal(result.inboxCount, 1);
    assert.equal(result.urls.tiktok, 'tiktok:inbox:tt_inbox_1');
    assert.match(result.note, /inbox/);
    assert.doesNotMatch(result.note, /פרסום חי הושלם/);
  });

  it('fails clearly without HTTPS media', async () => {
    const result = await runLivePublish(
      {
        platforms: ['tiktok'],
        campaign: { id: 'c2' },
        videoPath: path.join(STAGING_DIR, 'missing.mp4'),
      },
      { tiktok: { accessToken: 'x' } },
      'job_fail',
      {}
    );
    assert.equal(result.ok, false);
    assert.ok(result.error);
  });
});

describe('publish server live + media route', () => {
  let server;
  const port = 18789;
  const token = 'test-token-live';
  const baseUrl = `http://127.0.0.1:${port}`;
  let tmpVideo;

  before(async () => {
    tmpVideo = path.join(os.tmpdir(), `shibass-live-${Date.now()}.mp4`);
    fs.writeFileSync(tmpVideo, Buffer.from('video-bytes-for-stage'));
    server = publishServer.createServer({
      host: '127.0.0.1',
      port,
      sharedToken: token,
      dryRun: false,
      mediaBaseUrl: 'https://public.example',
      instagram: { accessToken: '', pageId: '' },
      facebook: { accessToken: '', pageId: '' },
      tiktok: { accessToken: '' },
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (tmpVideo && fs.existsSync(tmpVideo)) fs.unlinkSync(tmpVideo);
  });

  it('health reports liveReady false without tokens', async () => {
    const body = await new Promise((resolve, reject) => {
      http.get(`${baseUrl}/v1/health`, (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => resolve(JSON.parse(data)));
      }).on('error', reject);
    });
    assert.equal(body.dryRun, false);
    assert.equal(body.liveReady, false);
    assert.equal(body.mediaBaseUrlConfigured, true);
    assert.ok(body.contents.some((c) => String(c).includes('/media/')));
  });

  it('live publish without tokens returns error but stages media URL path', async () => {
    const res = await forwardApprovedCampaign(
      {
        id: 'camp_live_1',
        title: 'Live',
        captionEn: 'x',
        platforms: ['tiktok'],
        videoPath: tmpVideo,
        status: 'PENDING_APPROVAL',
      },
      ['tiktok'],
      { enabled: true, baseUrl, sharedToken: token, preferLive: true, liveTimeoutMs: 5000 }
    );
    assert.equal(res.forwarded, false);
    assert.equal(res.body.dryRun, false);
    assert.ok(res.body.error || res.body.results);
  });

  it('serves staged media after a staging-only resolve', async () => {
    const staged = stageLocalVideo(tmpVideo, 'serve_me');
    assert.equal(staged.ok, true);
    const status = await new Promise((resolve, reject) => {
      http.get(`${baseUrl}${staged.relativeUrl}`, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.equal(status, 200);
  });

  it('decodes split multi-byte UTF-8 chunks and rejects non-HTTP protocols in requestJson', async () => {
    const payloadBuf = Buffer.from(JSON.stringify({ msg: 'שלום' }), 'utf8');
    // Split directly inside a 2-byte Hebrew character so naive string += chunk corrupts it.
    const splitAt = payloadBuf.indexOf('שלום') + 1;
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.write(payloadBuf.subarray(0, splitAt));
      setTimeout(() => {
        res.end(payloadBuf.subarray(splitAt));
      }, 10);
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port: utf8Port } = srv.address();
    try {
      const res = await requestJson('GET', `http://127.0.0.1:${utf8Port}/`);
      assert.equal(res.ok, true);
      assert.equal(res.body.msg, 'שלום');
      await assert.rejects(() => requestJson('GET', 'ftp://example.com/file'), /Unsupported protocol/);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });
});
