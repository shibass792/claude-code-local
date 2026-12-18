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
const { buildCaption, publishInstagramReel } = require('../publish-server/lib/meta-publish');
const { buildTitle, publishTikTokPullFromUrl } = require('../publish-server/lib/tiktok-publish');
const { runLivePublish } = require('../publish-server/lib/live-publish');
const publishServer = require('../publish-server/server');
const { forwardApprovedCampaign } = require('../modules/publish-client');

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
        instagram: { accessToken: 'a', pageId: 'ig' },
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
    assert.equal(result.publishedCount, 2);
    assert.ok(result.urls.instagram);
    assert.ok(result.urls.tiktok);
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
  const port = 18788;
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
});
