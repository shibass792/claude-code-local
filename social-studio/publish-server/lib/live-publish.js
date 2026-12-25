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

/** Only these names are attempted by the live orchestrator. */
const SUPPORTED_PLATFORMS = Object.freeze(['instagram', 'facebook', 'tiktok']);
const SUPPORTED_PLATFORM_SET = new Set(SUPPORTED_PLATFORMS);

function normalizePlatforms(platforms) {
  return (platforms || []).map((p) => String(p).toLowerCase().trim()).filter(Boolean);
}

function wants(platforms, name) {
  return platforms.includes(name);
}

/**
 * Names in `platforms` that the publisher will silently ignore.
 * Callers must reject these before treating a publish as successful —
 * otherwise IG/FB/TT success alone yields ok:true while the unknown
 * names never ran, and the desktop queue marks the campaign PUBLISHED.
 */
function unsupportedPlatforms(platforms) {
  const unique = [...new Set(normalizePlatforms(platforms))];
  return unique.filter((name) => !SUPPORTED_PLATFORM_SET.has(name));
}

function assertSupportedPlatforms(platforms) {
  const bad = unsupportedPlatforms(platforms);
  if (bad.length) {
    throw new Error(
      `פלטפורמות לא נתמכות: ${bad.join(', ')} (נתמכות: ${SUPPORTED_PLATFORMS.join(', ')})`,
    );
  }
  if (!normalizePlatforms(platforms).length) {
    throw new Error('בחר לפחות פלטפורמה אחת');
  }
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
  else if (!outcome.skipped) recorded.error = `${platform}: ${outcome.error}`;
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
  else if (!tt.skipped) recorded.error = `tiktok: ${tt.error}`;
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

  // Reject before staging or posting — unknown names used to be dropped with
  // no result row, so success on the known subset reported ok:true.
  const unknown = unsupportedPlatforms(platforms);
  if (unknown.length || !platforms.length) {
    const error = unknown.length
      ? `פלטפורמות לא נתמכות: ${unknown.join(', ')} (נתמכות: ${SUPPORTED_PLATFORMS.join(', ')})`
      : 'בחר לפחות פלטפורמה אחת';
    return {
      ok: false,
      dryRun: false,
      jobId,
      mode: 'live',
      error,
      results: unknown.map((platform) => ({
        platform,
        ok: false,
        skipped: false,
        error: `unsupported platform: ${platform}`,
      })),
      urls: {},
      publishedCount: 0,
      inboxCount: 0,
    };
  }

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
  const attempted = results.filter((row) => !row.skipped);
  const allAttemptedOk = attempted.length > 0 && attempted.every((row) => row.ok);
  const note = livePublishNote(published.length, inboxSent.length);

  return {
    ok: allAttemptedOk,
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
  SUPPORTED_PLATFORMS,
  normalizePlatforms,
  unsupportedPlatforms,
  assertSupportedPlatforms,
  wants,
  prepareMediaUrl,
  runLivePublish,
};
