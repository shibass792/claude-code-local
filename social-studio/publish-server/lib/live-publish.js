'use strict';

/**
 * Orchestrates live publish across Instagram/Facebook/TikTok after local approval.
 */

const {
  stageLocalVideo,
  resolvePublicMediaUrl,
} = require('./media');
const { publishInstagramReel, publishFacebookVideo } = require('./meta-publish');
const { publishTikTokPullFromUrl } = require('./tiktok-publish');

function normalizePlatforms(platforms) {
  return (platforms || []).map((p) => String(p).toLowerCase());
}

function wants(platforms, name) {
  return platforms.includes(name);
}

async function prepareMediaUrl(payload, cfg, jobId, deps = {}) {
  const stage = deps.stage || stageLocalVideo;
  const resolveUrl = deps.resolveUrl || resolvePublicMediaUrl;

  const staged = payload.videoPath
    ? stage(payload.videoPath, jobId)
    : { ok: false, error: 'אין videoPath' };

  const resolved = resolveUrl({
    publicMediaUrl: payload.publicMediaUrl,
    staged: staged.ok ? staged : null,
    mediaBaseUrl: payload.mediaBaseUrl || cfg.mediaBaseUrl,
  });

  return { staged, resolved };
}

function recordPlatformResult(bucket, outcome) {
  bucket.results.push(outcome.result);
  if (outcome.url) bucket.urls[outcome.platform] = outcome.url;
  if (outcome.error) bucket.errors.push(outcome.error);
}

async function publishGraphPlatform(platform, publishFn, campaign, mediaUrl, platformCfg, deps) {
  const outcome = await publishFn(campaign, mediaUrl, platformCfg, deps);
  const recorded = {
    platform,
    result: { ...outcome, platform: outcome.platform || platform },
    url: null,
    error: null,
  };
  if (outcome.ok) recorded.url = outcome.url;
  else {
    recorded.error = `${platform}: ${outcome.error || (outcome.skipped ? 'skipped' : 'failed')}`;
  }
  return recorded;
}

function tiktokInboxUrl(outcome) {
  if (outcome.publishId) return `tiktok:inbox:${outcome.publishId}`;
  return 'tiktok:inbox';
}

async function publishTikTokPlatform(campaign, mediaUrl, cfg, deps, publishTt) {
  const ttCfg = {
    accessToken: cfg.tiktok?.accessToken,
    openId: cfg.tiktok?.openId,
  };
  const tt = await publishTt(campaign, mediaUrl, ttCfg, deps);
  const result = {
    ...tt,
    platform: tt.platform || 'tiktok',
  };
  if (tt.ok && tt.inbox !== false) result.inbox = true;
  const recorded = { platform: 'tiktok', result, url: null, error: null };
  if (tt.ok) recorded.url = tiktokInboxUrl(tt);
  else {
    recorded.error = `tiktok: ${tt.error || (tt.skipped ? 'skipped' : 'failed')}`;
  }
  return recorded;
}

function isInboxResult(row) {
  if (row.inbox) return true;
  return row.platform === 'tiktok' && row.ok && !row.skipped;
}

function livePublishNote(publishedCount, inboxCount) {
  if (publishedCount > 0 && inboxCount > 0) {
    return 'פרסום חי הושלם (ובנוסף נשלח ל-inbox ב-TikTok לאישור באפליקציה)';
  }
  if (publishedCount > 0) return 'פרסום חי הושלם';
  if (inboxCount > 0) {
    return 'הסרטון נשלח ל-inbox ב-TikTok בלבד — לא פורסם עדיין, יש לאשר ולפרסם באפליקציה';
  }
  return 'לא פורסם — בדוק טוקנים / mediaBaseUrl / שגיאות';
}

async function runLivePublish(payload, cfg, jobId, deps = {}) {
  const {
    publishIg = publishInstagramReel,
    publishFb = publishFacebookVideo,
    publishTt = publishTikTokPullFromUrl,
  } = deps;

  const platforms = normalizePlatforms(payload.platforms);
  const campaign = payload.campaign || {};
  const bucket = { results: [], urls: {}, errors: [] };

  const { staged, resolved } = await prepareMediaUrl(payload, cfg, jobId, deps);
  if (!resolved.ok) {
    return {
      ok: false,
      dryRun: false,
      jobId,
      mode: 'live',
      error: resolved.error,
      stagedRelative: resolved.stagedRelative || staged?.relativeUrl,
      results: [],
      urls: {},
    };
  }

  const mediaUrl = resolved.url;

  if (wants(platforms, 'instagram')) {
    const ig = await publishGraphPlatform(
      'instagram',
      publishIg,
      campaign,
      mediaUrl,
      {
        accessToken: cfg.instagram?.accessToken || cfg.meta?.accessToken,
        igUserId: cfg.instagram?.igUserId,
        pageId: cfg.instagram?.pageId,
      },
      deps
    );
    recordPlatformResult(bucket, ig);
  }

  if (wants(platforms, 'facebook')) {
    const fb = await publishGraphPlatform(
      'facebook',
      publishFb,
      campaign,
      mediaUrl,
      {
        accessToken: cfg.facebook?.accessToken || cfg.meta?.accessToken,
        pageId: cfg.facebook?.pageId,
      },
      deps
    );
    recordPlatformResult(bucket, fb);
  }

  if (wants(platforms, 'tiktok')) {
    const tt = await publishTikTokPlatform(campaign, mediaUrl, cfg, deps, publishTt);
    recordPlatformResult(bucket, tt);
  }

  const { results, urls, errors } = bucket;
  const published = results.filter((row) => row.ok && !row.skipped && !isInboxResult(row));
  const inboxSent = results.filter((row) => row.ok && !row.skipped && isInboxResult(row));
  // Skipped platforms are requested-but-unconfigured; counting them as
  // "not attempted" made partial publishes report ok:true and the desktop
  // queue marked PUBLISHED with no retry for the missing platforms.
  const allRequestedOk = results.length > 0 && results.every((row) => row.ok);
  const note = livePublishNote(published.length, inboxSent.length);

  return {
    ok: allRequestedOk,
    dryRun: false,
    jobId,
    mode: 'live',
    mediaUrl,
    mediaSource: resolved.source,
    stagedToken: staged?.ok ? staged.token : null,
    stagedRelative: staged?.ok ? staged.relativeUrl : null,
    results,
    urls,
    publishedCount: published.length,
    inboxCount: inboxSent.length,
    error: errors.length ? errors.join('; ') : undefined,
    note,
  };
}

module.exports = {
  normalizePlatforms,
  wants,
  prepareMediaUrl,
  runLivePublish,
};
