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

async function runLivePublish(payload, cfg, jobId, deps = {}) {
  const {
    publishIg = publishInstagramReel,
    publishFb = publishFacebookVideo,
    publishTt = publishTikTokPullFromUrl,
  } = deps;

  const platforms = normalizePlatforms(payload.platforms);
  const campaign = payload.campaign || {};
  const results = [];
  const urls = {};
  const errors = [];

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
    const igCfg = {
      accessToken: cfg.instagram?.accessToken || cfg.meta?.accessToken,
      igUserId: cfg.instagram?.igUserId,
      pageId: cfg.instagram?.pageId,
    };
    const ig = await publishIg(campaign, mediaUrl, igCfg, deps);
    results.push({ ...ig, platform: ig.platform || 'instagram' });
    if (ig.ok) urls.instagram = ig.url;
    else if (!ig.skipped) errors.push(`instagram: ${ig.error}`);
  }

  if (wants(platforms, 'facebook')) {
    const fbCfg = {
      accessToken: cfg.facebook?.accessToken || cfg.meta?.accessToken,
      pageId: cfg.facebook?.pageId,
    };
    const fb = await publishFb(campaign, mediaUrl, fbCfg, deps);
    results.push({ ...fb, platform: fb.platform || 'facebook' });
    if (fb.ok) urls.facebook = fb.url;
    else if (!fb.skipped) errors.push(`facebook: ${fb.error}`);
  }

  if (wants(platforms, 'tiktok')) {
    const ttCfg = {
      accessToken: cfg.tiktok?.accessToken,
      openId: cfg.tiktok?.openId,
    };
    const tt = await publishTt(campaign, mediaUrl, ttCfg, deps);
    results.push({
      ...tt,
      platform: tt.platform || 'tiktok',
      ...(tt.ok && tt.inbox !== false ? { inbox: true } : {}),
    });
    if (tt.ok) {
      urls.tiktok = tt.publishId
        ? `tiktok:inbox:${tt.publishId}`
        : 'tiktok:inbox';
    } else if (!tt.skipped) {
      errors.push(`tiktok: ${tt.error}`);
    }
  }

  const isInbox = (r) => Boolean(r.inbox || (r.platform === 'tiktok' && r.ok && !r.skipped));
  const published = results.filter((r) => r.ok && !r.skipped && !isInbox(r));
  const inboxSent = results.filter((r) => r.ok && !r.skipped && isInbox(r));
  const attempted = results.filter((r) => !r.skipped);
  const allAttemptedOk = attempted.length > 0 && attempted.every((r) => r.ok);

  let note;
  if (published.length > 0 && inboxSent.length > 0) {
    note = 'פרסום חי הושלם (ובנוסף נשלח ל-inbox ב-TikTok לאישור באפליקציה)';
  } else if (published.length > 0) {
    note = 'פרסום חי הושלם';
  } else if (inboxSent.length > 0) {
    note = 'הסרטון נשלח ל-inbox ב-TikTok בלבד — לא פורסם עדיין, יש לאשר ולפרסם באפליקציה';
  } else {
    note = 'לא פורסם — בדוק טוקנים / mediaBaseUrl / שגיאות';
  }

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
  normalizePlatforms,
  wants,
  prepareMediaUrl,
  runLivePublish,
};
