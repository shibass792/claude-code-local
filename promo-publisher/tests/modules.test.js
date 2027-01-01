'use strict';

// Redirect all generated files to a scratch dir BEFORE the modules are loaded,
// so running the suite never touches a real approval queue, radar feed or index.
process.env.SHIBASS_OUTPUT_DIR = require('fs').mkdtempSync(
  require('path').join(require('os').tmpdir(), 'shibass-out-'),
);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const approval = require('../modules/approval-publisher');
const tunnel = require('../modules/tunnel');
const { PENDING_DB, PUBLISH_RESULTS, writeJson } = require('../modules/store');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-approval-'));

function ffmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const HAS_FFMPEG = ffmpegAvailable();

function withEnv(vars, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return (async () => {
    try {
      return await fn();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  })();
}

// This file loads config/.env through approval-publisher, so the AI variables
// are pinned explicitly — otherwise a developer's real model name leaks in and
// the stub is never asked which model it has.
function withStubAi(baseUrl, fn) {
  return withEnv(
    {
      OLLAMA_HOST: baseUrl,
      OLLAMA_MODEL: undefined,
      AI_BASE_URL: undefined,
      AI_MODEL: undefined,
    },
    fn,
  );
}

function startOllamaStub() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });

      if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [{ name: 'stub-model' }] }));
        return;
      }

      const prompt = JSON.parse(body).messages.at(-1).content;
      const payload = prompt.includes('caption package')
        ? { captionHe: 'כיתוב אמיתי', captionEn: 'Real caption', hashtags: '#psytrance #bass' }
        : { hooks: [{ he: 'הוק מהמודל', en: 'Model hook', why: 'curiosity' }] };

      res.end(JSON.stringify({ message: { content: JSON.stringify(payload) } }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('buildCaption joins he/en/hashtags', () => {
  const caption = approval.buildCaption({
    captionHe: 'שלום',
    captionEn: 'Hello',
    hashtags: '#test',
  });
  assert.match(caption, /שלום/);
  assert.match(caption, /Hello/);
  assert.match(caption, /#test/);
});

test('buildCaption drops empty sections', () => {
  assert.equal(approval.buildCaption({ captionHe: 'only', captionEn: '  ' }), 'only');
  assert.equal(approval.buildCaption({}), '');
});

test('the pending queue starts empty instead of seeding a demo campaign', () => {
  if (fs.existsSync(PENDING_DB)) {
    fs.unlinkSync(PENDING_DB);
  }
  assert.deepEqual(approval.getPendingQueue(), []);
  assert.equal(fs.existsSync(PENDING_DB), false, 'reading must not write fake data');
});

test('upsertCampaign adds then updates in place', () => {
  writeJson(PENDING_DB, []);
  approval.upsertCampaign({ id: 'c1', title: 'First' });
  approval.upsertCampaign({ id: 'c2', title: 'Second' });
  assert.equal(approval.getPendingQueue().length, 2);

  approval.upsertCampaign({ id: 'c1', title: 'First (edited)' });
  const queue = approval.getPendingQueue();
  assert.equal(queue.length, 2);
  assert.equal(queue.find((item) => item.id === 'c1').title, 'First (edited)');
});

test('rejectCampaign removes item from queue', () => {
  writeJson(PENDING_DB, [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]);
  const res = approval.rejectCampaign('a');
  assert.equal(res.success, true);
  const queue = approval.getPendingQueue();
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, 'b');
});

test('markWatched flips the gate flag', () => {
  writeJson(PENDING_DB, [{ id: 'w1', title: 'W', watched: false }]);
  const updated = approval.markWatched('w1');
  assert.equal(updated.watched, true);
  assert.equal(approval.getPendingQueue()[0].watched, true);
});

test('publishApprovedCampaign ignores a forged watched flag', async () => {
  writeJson(PENDING_DB, [{
    id: 'http_gate',
    title: 'Gate',
    watched: false,
    platforms: ['instagram'],
    videoPath: 'output/renders/x.mp4',
  }]);
  const forged = await approval.publishApprovedCampaign('http_gate', {
    watched: true,
    platforms: ['instagram'],
    videoPath: '/etc/passwd',
  });
  assert.equal(forged.success, false);
  assert.match(forged.error, /צפות/);

  const missing = await approval.publishApprovedCampaign('missing', { watched: true });
  assert.equal(missing.success, false);
  assert.match(missing.error, /pending queue/);
});

test('publishCampaign requires the watch gate', async () => {
  const result = await approval.publishCampaign({
    id: 'test_unwatched',
    title: 'Test',
    watched: false,
    platforms: ['instagram'],
  });
  assert.equal(result.success, false);
  assert.match(result.error, /צפות/);
});

test('publishCampaign requires at least one platform', async () => {
  const result = await approval.publishCampaign({
    id: 'test_no_platform',
    watched: true,
    platforms: [],
  });
  assert.equal(result.success, false);
  assert.match(result.error, /פלטפורמה/);
});

test('publishCampaign requires an id', async () => {
  await assert.rejects(() => approval.publishCampaign({ watched: true }), /Campaign id/);
});

test('a missing video file fails instead of reporting a mock success', async () => {
  await withEnv({ PUBLISH_DRY_RUN: undefined }, async () => {
    const result = await approval.publishCampaign({
      id: 'test_missing_video',
      title: 'No video',
      watched: true,
      platforms: ['instagram'],
      videoPath: 'output/renders/does-not-exist.mp4',
    });

    assert.equal(result.success, false, 'this used to return success:true with mock urls');
    assert.match(result.error, /לא נמצא/);
    assert.equal(result.urls, undefined, 'no fabricated permalinks');
  });
});

test('dry run is explicit, labelled, and keeps the campaign in the queue', async () => {
  writeJson(PENDING_DB, [{ id: 'dry1', title: 'Dry', watched: true, platforms: ['instagram'] }]);
  writeJson(PUBLISH_RESULTS, []);

  await withEnv({ PUBLISH_DRY_RUN: '1' }, async () => {
    const result = await approval.publishCampaign({
      id: 'dry1',
      title: 'Dry',
      watched: true,
      platforms: ['instagram', 'tiktok'],
    });

    assert.equal(result.success, true);
    assert.equal(result.dryRun, true);
    assert.equal(result.results.length, 2);
    assert.ok(result.results.every((entry) => entry.dryRun === true));
    assert.deepEqual(result.urls, {}, 'a dry run invents no links');

    assert.equal(approval.getPendingQueue().length, 1, 'nothing was really published');

    const history = approval.getPublishHistory();
    assert.equal(history[0].dryRun, true);
  });
});

test('collectUrls only reports links the API actually returned', () => {
  const urls = approval.collectUrls([
    { platform: 'instagram', success: true, url: 'https://instagram.com/reel/REAL' },
    { platform: 'tiktok', success: true, url: null },
    { platform: 'facebook', success: false, error: 'nope' },
  ]);
  assert.deepEqual(urls, { instagram: 'https://instagram.com/reel/REAL' });
});

test('getConnectionHealth probes every real integration', async () => {
  const health = await approval.getConnectionHealth();

  for (const key of ['ai', 'renderer', 'radar', 'library', 'meta', 'tiktok', 'tunnel']) {
    assert.ok(health[key], `missing health entry: ${key}`);
    assert.ok(health[key].label, `missing label: ${key}`);
  }

  assert.equal(typeof health.ai.ok, 'boolean');
  assert.equal(typeof health.renderer.ok, 'boolean');
  assert.equal(typeof health.dryRun, 'boolean');
  assert.ok(health.meta.apiVersion, 'the pinned Graph version is reported');
});

test('createCampaignFromAudio renders a real video and writes real AI captions', async (t) => {
  if (!HAS_FFMPEG) return t.skip('ffmpeg not installed');

  const audio = path.join(TMP, 'campaign.mp3');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=150:duration=4',
    '-metadata', 'title=Dextamine',
    '-metadata', 'BPM=143',
    audio,
  ]);

  writeJson(PENDING_DB, []);
  const stub = await startOllamaStub();

  try {
    await withStubAi(stub.url, async () => {
      const stages = [];
      const { campaign, render, aiError } = await approval.createCampaignFromAudio({
        audioPath: audio,
        durationSec: 3,
        style: 'bars',
        onProgress: (p) => stages.push(p.stage),
      });

      assert.equal(aiError, null, 'no AI error when the model answers');
      assert.equal(render.width, 1080);
      assert.equal(render.height, 1920);
      assert.ok(fs.existsSync(render.outputPath), 'a real mp4 exists on disk');

      assert.equal(campaign.captionHe, 'כיתוב אמיתי');
      assert.equal(campaign.captionEn, 'Real caption');
      assert.equal(campaign.hashtags, '#psytrance #bass');
      assert.equal(campaign.hookOptions[0].he, 'הוק מהמודל');
      assert.equal(campaign.ai.model, 'stub-model');
      assert.equal(campaign.source.bpm, 143);
      assert.match(campaign.format, /1080x1920/);

      assert.ok(stages.includes('probe'));
      assert.ok(stages.includes('hooks'));
      assert.ok(stages.includes('render'));

      const queue = approval.getPendingQueue();
      assert.equal(queue[0].id, campaign.id, 'the campaign is queued for approval');
      assert.equal(queue[0].watched, false, 'the watch gate starts closed');
    });
  } finally {
    await stub.close();
  }
});

test('createCampaignFromAudio still renders when the model is offline', async (t) => {
  if (!HAS_FFMPEG) return t.skip('ffmpeg not installed');

  const audio = path.join(TMP, 'no-ai.wav');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=150:duration=3', audio,
  ]);

  writeJson(PENDING_DB, []);

  await withStubAi('http://127.0.0.1:1', async () => {
    const { campaign, render, aiError } = await approval.createCampaignFromAudio({
      audioPath: audio,
      durationSec: 2,
    });

    assert.ok(aiError, 'the AI failure is reported, not hidden');
    assert.match(aiError, /Cannot reach AI engine/);
    assert.ok(fs.existsSync(render.outputPath), 'the video is still rendered');
    assert.equal(campaign.captionHe, '', 'no invented caption text');
    assert.equal(campaign.aiError, aiError);
  });
});

test('createCampaignFromAudio rejects a missing file', async () => {
  await assert.rejects(
    () => approval.createCampaignFromAudio({ audioPath: '/nope/missing.wav' }),
    /not found/,
  );
});

test('tunnel startCloudflared rejects cleanly on missing binary instead of crashing', async () => {
  await withEnv({ CLOUDFLARE_TUNNEL_TOKEN: 'dummy' }, async () => {
    await assert.rejects(
      () => tunnel.startCloudflared('http://127.0.0.1:1234', { bin: 'nonexistent-cloudflared-bin-xyz' }),
      /ENOENT/,
    );
  });
});

test('tunnel startStaticServer serves percent-encoded filenames with Content-Length', async () => {
  const fileWithSpaces = path.join(TMP, 'My Clip Test.mp4');
  fs.writeFileSync(fileWithSpaces, Buffer.from('mp4-bytes'));
  const srv = await tunnel.startStaticServer(fileWithSpaces, 0);
  try {
    const res = await new Promise((resolve, reject) => {
      http.get(srv.localUrl, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => resolve({
          status: r.statusCode,
          headers: r.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      }).on('error', reject);
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-length'], String(Buffer.byteLength('mp4-bytes')));
    assert.equal(res.body, 'mp4-bytes');
  } finally {
    await srv.close();
  }
});

test('partial publish remembers winners so a retry cannot double-post them', async (t) => {
  const metaPublisher = require('../modules/publishers/meta');
  const tiktokPublisher = require('../modules/publishers/tiktok');
  const tunnelMod = require('../modules/tunnel');
  const { ROOT } = require('../modules/store');

  const rootRelative = 'output/renders/partial-retry.mp4';
  const rootVideo = path.join(ROOT, rootRelative);
  fs.mkdirSync(path.dirname(rootVideo), { recursive: true });
  fs.writeFileSync(rootVideo, Buffer.alloc(64, 1));

  writeJson(PENDING_DB, [
    {
      id: 'partial1',
      title: 'Partial',
      watched: true,
      platforms: ['instagram', 'tiktok'],
      videoPath: rootRelative,
    },
  ]);
  writeJson(PUBLISH_RESULTS, []);

  let igCalls = 0;
  let ttCalls = 0;
  const ttResumeIds = [];

  const igMock = t.mock.method(metaPublisher, 'publishInstagramReel', async () => {
    igCalls += 1;
    return { platform: 'instagram', success: true, url: 'https://instagram.com/reel/ONE' };
  });
  const ttMock = t.mock.method(tiktokPublisher, 'publishTikTokVideo', async (args = {}) => {
    ttCalls += 1;
    ttResumeIds.push(args.resumePublishId || null);
    return { platform: 'tiktok', success: false, error: 'inbox rejected' };
  });
  const tunnelMock = t.mock.method(tunnelMod, 'createTemporaryPublicUrl', async () => ({
    url: 'https://example.trycloudflare.com/clip.mp4',
    mode: 'test',
    close: async () => {},
  }));

  try {
    await withEnv({ PUBLISH_DRY_RUN: undefined }, async () => {
      const first = await approval.publishApprovedCampaign('partial1');

      assert.equal(first.success, false);
      assert.equal(first.partial, true);
      assert.equal(igCalls, 1);
      assert.equal(ttCalls, 1);

      const queued = approval.getPendingCampaign('partial1');
      assert.ok(queued, 'failed campaign stays queued');
      assert.deepEqual(queued.publishedPlatforms, ['instagram']);

      const second = await approval.publishApprovedCampaign('partial1');

      assert.equal(second.success, false);
      assert.equal(igCalls, 1, 'instagram must not be posted a second time');
      assert.equal(ttCalls, 2, 'tiktok is retried');
      assert.ok(
        second.results.some((row) => row.platform === 'instagram' && row.skippedAsAlreadyPublished),
        'instagram result is marked as already published',
      );
      assert.equal(ttResumeIds[1], null);
    });
  } finally {
    igMock.mock.restore();
    ttMock.mock.restore();
    tunnelMock.mock.restore();
    fs.rmSync(rootVideo, { force: true });
  }
});

test('recordPublishProgress stores a TikTok publish_id after a poll timeout', () => {
  writeJson(PENDING_DB, [
    { id: 'tt_timeout', title: 'TT', watched: true, platforms: ['tiktok'] },
  ]);

  const updated = approval.recordPublishProgress('tt_timeout', [
    {
      platform: 'tiktok',
      success: false,
      timedOut: true,
      publishId: 'v_pub_123',
      mode: 'draft',
    },
  ]);

  assert.equal(updated.pendingPublishes.tiktok.publishId, 'v_pub_123');
  assert.deepEqual(updated.publishedPlatforms, []);
});

test.after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});
