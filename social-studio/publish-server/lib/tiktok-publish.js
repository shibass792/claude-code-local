'use strict';

/**
 * TikTok Content Posting API — inbox/pull URL flow.
 * Posts to creator inbox for review/publish in TikTok app (pull_from_url).
 */

const { requestJson } = require('./http-json');

const DEFAULT_TIKTOK = 'https://open.tiktokapis.com';

function buildTitle(campaign) {
  const base = campaign.captionEn || campaign.captionHe || campaign.title || 'ShiBass';
  const tags = campaign.hashtags ? ` ${campaign.hashtags}` : '';
  const combined = `${base}${tags}`.trim();
  return combined.slice(0, 150);
}

async function publishTikTokPullFromUrl(campaign, mediaUrl, cfg, { request = requestJson, apiBase = DEFAULT_TIKTOK } = {}) {
  const accessToken = cfg.accessToken;
  if (!accessToken) {
    return { ok: false, skipped: true, error: 'חסר TikTok accessToken' };
  }

  const init = await request('POST', `${apiBase}/v2/post/publish/inbox/video/init/`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: {
      source_info: {
        source: 'PULL_FROM_URL',
        video_url: mediaUrl,
      },
    },
  });

  if (!init.ok) {
    const msg =
      init.body?.error?.message ||
      init.body?.error?.code ||
      `TikTok init נכשל (${init.status})`;
    return { ok: false, error: String(msg), raw: init.body };
  }

  const data = init.body?.data || {};
  const publishId = data.publish_id;
  if (!publishId) {
    return {
      ok: false,
      error: init.body?.error?.message || 'TikTok לא החזיר publish_id',
      raw: init.body,
    };
  }

  return {
    ok: true,
    platform: 'tiktok',
    inbox: true,
    publishId,
    title: buildTitle(campaign),
    note: 'הסרטון נשלח ל-inbox של היוצר ב-TikTok — יש לאשר ולפרסם באפליקציה',
    raw: init.body,
  };
}

module.exports = {
  DEFAULT_TIKTOK,
  buildTitle,
  publishTikTokPullFromUrl,
};
