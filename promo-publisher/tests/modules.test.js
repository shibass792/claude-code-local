const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const radar = require('../modules/radar');
const approval = require('../modules/approval-publisher');
const meta = require('../modules/publishers/meta');
const tiktok = require('../modules/publishers/tiktok');
const {
  PENDING_DB,
  RADAR_DB,
  ROOT,
  writeJson,
  resolveFromRoot,
} = require('../modules/store');

test('computeOutlierScore calculates ratio', () => {
  assert.equal(radar.computeOutlierScore(100000, 40000), 2.5);
  assert.equal(radar.computeOutlierScore(0, 40000), 0);
});

test('analyzePost flags viral outliers', () => {
  const artist = { name: 'Test', handle: 'test', avgViews: 10000 };
  const viral = radar.analyzePost(artist, {
    id: 'p1',
    views: 30000,
    hookText: 'hook',
  });
  assert.equal(viral.isViral, true);
  assert.equal(viral.outlierScore, 3);
});

test('scanWatchlist writes radar feed', async () => {
  if (fs.existsSync(RADAR_DB)) {
    fs.unlinkSync(RADAR_DB);
  }
  const result = await radar.scanWatchlist();
  assert.ok(result.viral.length >= 1);
  assert.ok(fs.existsSync(RADAR_DB));
});

test('publishCampaign requires watched flag', async () => {
  const result = await approval.publishCampaign({
    id: 'test_unwatched',
    title: 'Test',
    watched: false,
    platforms: ['instagram'],
  });
  assert.equal(result.success, false);
  assert.match(result.error, /צפות/);
});

test('rejectCampaign removes item from queue', () => {
  writeJson(PENDING_DB, [
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
  ]);
  const res = approval.rejectCampaign('a');
  assert.equal(res.success, true);
  const queue = approval.getPendingQueue();
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, 'b');
});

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

test('publishCampaign fails when no platforms are selected', async () => {
  const campaignDir = path.join(ROOT, 'output', 'campaigns', 'test_no_platforms');
  fs.mkdirSync(campaignDir, { recursive: true });
  const videoRel = 'output/campaigns/test_no_platforms/reel.mp4';
  fs.writeFileSync(path.join(ROOT, videoRel), Buffer.alloc(2048));

  writeJson(PENDING_DB, [
    {
      id: 'test_no_platforms',
      title: 'No platforms',
      videoPath: videoRel,
      watched: true,
      platforms: [],
    },
  ]);

  const before = approval.getPendingQueue().map((item) => item.id);
  const result = await approval.publishCampaign({
    id: 'test_no_platforms',
    title: 'No platforms',
    videoPath: videoRel,
    watched: true,
    platforms: [],
  });

  assert.equal(result.success, false);
  assert.match(result.error, /פלטפורמה/);
  const after = approval.getPendingQueue().map((item) => item.id);
  assert.deepEqual(after, before);
});

test('resolveFromRoot blocks path traversal outside the app tree', () => {
  assert.ok(resolveFromRoot('output/pending_campaigns.json'));
  assert.equal(resolveFromRoot('../../etc/passwd'), null);
  assert.equal(resolveFromRoot('/tmp/not-in-app.mp4'), null);
});

test('resolveFromRoot allows absolute inbox paths when configured', () => {
  const inbox = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-inbox-'));
  const video = path.join(inbox, 'clip.mp4');
  fs.writeFileSync(video, Buffer.alloc(64));
  process.env.SHIBASS_SOCIAL_INBOX = inbox;
  try {
    assert.equal(resolveFromRoot(video), path.normalize(video));
  } finally {
    delete process.env.SHIBASS_SOCIAL_INBOX;
    fs.rmSync(inbox, { recursive: true, force: true });
  }
});

test('facebook publisher returns failure instead of throwing on local URLs', async () => {
  process.env.META_ACCESS_TOKEN = 'token';
  process.env.META_PAGE_ID = 'page';
  try {
    const result = await meta.publishFacebookVideo({
      videoUrl: 'http://127.0.0.1:8787/output/x.mp4',
      caption: 'test',
    });
    assert.equal(result.success, false);
    assert.equal(result.platform, 'facebook');
    assert.match(result.error, /HTTPS|Tunnel/i);
  } finally {
    delete process.env.META_ACCESS_TOKEN;
    delete process.env.META_PAGE_ID;
  }
});

test('tiktok draft mode uses inbox init endpoint', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../modules/publishers/tiktok.js'),
    'utf-8',
  );
  assert.match(source, /post\/publish\/inbox\/video\/init/);
  assert.match(source, /assertOk|error\.code/);
  assert.equal(typeof tiktok.publishTikTokVideo, 'function');
});
