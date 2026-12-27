'use strict';

/**
 * TikTok Content Posting API — inbox/pull URL flow.
 * Posts to creator inbox for review/publish in TikTok app (pull_from_url).
 *
 * inbox/video/init only starts an async download. Claiming ok on publish_id
 * alone marks the campaign published while TikTok may still fail with
 * video_pull_failed / format checks. Poll status/fetch until a terminal state.
 */

const { requestJson, sleep } = require('./http-json');

const DEFAULT_TIKTOK = 'https://open.tiktokapis.com';

const POLL_INTERVAL_MS = Number(process.env.TIKTOK_POLL_INTERVAL_MS ?? 2000);
const POLL_TIMEOUT_MS = Number(process.env.TIKTOK_POLL_TIMEOUT_MS ?? 300000);

const TIKTOK_SUCCESS = new Set(['SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE']);
const TIKTOK_FAILED = new Set(['FAILED']);

function buildTitle(campaign) {
  const base = campaign.captionEn || campaign.captionHe || campaign.title || 'ShiBass';
  const tags = campaign.hashtags ? ` ${campaign.hashtags}` : '';
  const combined = `${base}${tags}`.trim();
  return combined.slice(0, 150);
}

/**
 * TikTok often returns HTTP 200 with failures in body.error (code !== 'ok').
 */
function tiktokApiError(body) {
  const err = body?.error;
  if (!err || typeof err !== 'object') return null;
  if (!err.code || err.code === 'ok') return null;
  return [err.code, err.message, err.log_id ? `log_id=${err.log_id}` : null]
    .filter(Boolean)
    .join(' | ');
}

async function fetchPublishStatus(publishId, accessToken, { request = requestJson, apiBase = DEFAULT_TIKTOK } = {}) {
  const res = await request('POST', `${apiBase}/v2/post/publish/status/fetch/`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: { publish_id: publishId },
  });
  const apiErr = tiktokApiError(res.body);
  if (!res.ok || apiErr) {
    return {
      ok: false,
      error: apiErr || res.body?.error?.message || `TikTok status fetch failed (${res.status})`,
      raw: res.body,
    };
  }
  return { ok: true, data: res.body?.data || {}, raw: res.body };
}

/**
 * Wait until TikTok finishes pulling the video into the creator inbox (or fails).
 */
async function waitForTikTokPublish(
  publishId,
  accessToken,
  {
    request = requestJson,
    apiBase = DEFAULT_TIKTOK,
    pollIntervalMs = POLL_INTERVAL_MS,
    pollTimeoutMs = POLL_TIMEOUT_MS,
  } = {},
) {
  const startedAt = Date.now();

  for (;;) {
    const statusRes = await fetchPublishStatus(publishId, accessToken, { request, apiBase });
    if (!statusRes.ok) {
      return statusRes;
    }

    const status = statusRes.data.status;
    if (TIKTOK_SUCCESS.has(status)) {
      return { ok: true, status, data: statusRes.data, raw: statusRes.raw };
    }
    if (TIKTOK_FAILED.has(status)) {
      return {
        ok: false,
        status,
        error: `TikTok publish FAILED: ${statusRes.data.fail_reason || 'no reason given'}`,
        data: statusRes.data,
        raw: statusRes.raw,
      };
    }
    if (Date.now() - startedAt > pollTimeoutMs) {
      return {
        ok: false,
        status,
        error: `TikTok still ${status || 'unknown'} after ${Math.round(pollTimeoutMs / 1000)}s`,
        data: statusRes.data,
        raw: statusRes.raw,
        timedOut: true,
      };
    }

    await sleep(pollIntervalMs);
  }
}

async function publishTikTokPullFromUrl(
  campaign,
  mediaUrl,
  cfg,
  {
    request = requestJson,
    apiBase = DEFAULT_TIKTOK,
    pollIntervalMs = POLL_INTERVAL_MS,
    pollTimeoutMs = POLL_TIMEOUT_MS,
  } = {},
) {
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

  const initApiErr = tiktokApiError(init.body);
  if (!init.ok || initApiErr) {
    const msg =
      initApiErr ||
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

  // init only queues the pull — do not claim ok until status is terminal success.
  const ready = await waitForTikTokPublish(publishId, accessToken, {
    request,
    apiBase,
    pollIntervalMs,
    pollTimeoutMs,
  });
  if (!ready.ok) {
    return {
      ok: false,
      platform: 'tiktok',
      inbox: true,
      publishId,
      status: ready.status || null,
      error: ready.error,
      raw: ready.raw,
      ...(ready.timedOut ? { timedOut: true } : {}),
    };
  }

  return {
    ok: true,
    platform: 'tiktok',
    inbox: true,
    publishId,
    status: ready.status,
    title: buildTitle(campaign),
    note: 'הסרטון נשלח ל-inbox של היוצר ב-TikTok — יש לאשר ולפרסם באפליקציה',
    raw: ready.raw,
  };
}

module.exports = {
  DEFAULT_TIKTOK,
  POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
  buildTitle,
  tiktokApiError,
  fetchPublishStatus,
  waitForTikTokPublish,
  publishTikTokPullFromUrl,
};
