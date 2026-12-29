'use strict';

/**
 * Meta Graph live publish helpers (Instagram Reels + Facebook Page video).
 * Requires publicly reachable HTTPS media URL.
 */

const { requestJson, sleep } = require('./http-json');

const DEFAULT_GRAPH = 'https://graph.facebook.com/v21.0';

/** Meta allows IG Reels containers several minutes; ~30s was causing false failures. */
const DEFAULT_IG_POLL_INTERVAL_MS = Number(process.env.META_IG_POLL_INTERVAL_MS || 4000);
const DEFAULT_IG_POLL_TIMEOUT_MS = Number(process.env.META_IG_POLL_TIMEOUT_MS || 300000);

function buildCaption(campaign) {
  const parts = [campaign.captionEn || campaign.captionHe || campaign.title || '']
    .concat(campaign.hashtags ? [campaign.hashtags] : [])
    .filter(Boolean);
  return parts.join('\n\n').trim();
}

function isTransientIgPollFailure(res) {
  const status = Number(res?.status) || 0;
  return status === 0 || status === 429 || status >= 500;
}

/**
 * Poll an Instagram media container until FINISHED (or ERROR/EXPIRED/timeout).
 * Transient Graph blips (5xx/429) retry within the timeout budget; hard 4xx fail fast.
 */
async function waitForIgContainer(
  containerId,
  accessToken,
  {
    request = requestJson,
    graphBase = DEFAULT_GRAPH,
    pollIntervalMs = DEFAULT_IG_POLL_INTERVAL_MS,
    pollTimeoutMs = DEFAULT_IG_POLL_TIMEOUT_MS,
    sleepFn = sleep,
    now = Date.now,
  } = {}
) {
  const startedAt = now();
  let lastError = null;
  let lastStatus = null;

  for (;;) {
    const res = await request('GET', `${graphBase}/${containerId}`, {
      query: { fields: 'status_code,status', access_token: accessToken },
    });

    if (!res.ok) {
      lastError = res.body?.error?.message || `IG container poll failed (${res.status})`;
      if (!isTransientIgPollFailure(res)) {
        return { ok: false, error: lastError, raw: res.body };
      }
    } else {
      const code = res.body?.status_code || res.body?.status;
      lastStatus = code;
      if (code === 'FINISHED' || code === 'PUBLISHED') {
        return { ok: true, status: code, raw: res.body };
      }
      if (code === 'ERROR' || code === 'EXPIRED') {
        return { ok: false, error: `IG container ${code}`, raw: res.body };
      }
    }

    if (now() - startedAt > pollTimeoutMs) {
      return {
        ok: false,
        error:
          lastError ||
          `IG container timed out waiting for FINISHED (last=${lastStatus || 'unknown'})`,
        raw: null,
      };
    }
    await sleepFn(pollIntervalMs);
  }
}

async function publishInstagramReel(campaign, mediaUrl, cfg, { request = requestJson, graphBase = DEFAULT_GRAPH } = {}) {
  const igUserId = cfg.igUserId;
  const accessToken = cfg.accessToken;
  if (!accessToken || !igUserId) {
    return { ok: false, skipped: true, error: 'חסר accessToken או igUserId ל-Instagram' };
  }

  const caption = buildCaption(campaign);
  const create = await request('POST', `${graphBase}/${igUserId}/media`, {
    query: {
      media_type: 'REELS',
      video_url: mediaUrl,
      caption,
      share_to_feed: 'true',
      access_token: accessToken,
    },
  });
  if (!create.ok || !create.body?.id) {
    return {
      ok: false,
      error: create.body?.error?.message || `יצירת container נכשלה (${create.status})`,
      raw: create.body,
    };
  }

  const containerId = create.body.id;
  const ready = await waitForIgContainer(containerId, accessToken, { request, graphBase });
  if (!ready.ok) return { ok: false, error: ready.error, raw: ready.raw, containerId };

  const publish = await request('POST', `${graphBase}/${igUserId}/media_publish`, {
    query: {
      creation_id: containerId,
      access_token: accessToken,
    },
  });
  if (!publish.ok || !publish.body?.id) {
    return {
      ok: false,
      error: publish.body?.error?.message || `media_publish נכשל (${publish.status})`,
      raw: publish.body,
      containerId,
    };
  }

  return {
    ok: true,
    platform: 'instagram',
    mediaId: publish.body.id,
    containerId,
    url: `https://www.instagram.com/reel/${publish.body.id}/`,
  };
}

async function publishFacebookVideo(campaign, mediaUrl, cfg, { request = requestJson, graphBase = DEFAULT_GRAPH } = {}) {
  const pageId = cfg.pageId;
  const accessToken = cfg.accessToken;
  if (!accessToken || !pageId) {
    return { ok: false, skipped: true, error: 'חסר accessToken או pageId ל-Facebook' };
  }

  const description = buildCaption(campaign);
  const res = await request('POST', `${graphBase}/${pageId}/videos`, {
    query: {
      file_url: mediaUrl,
      description,
      published: 'true',
      access_token: accessToken,
    },
  });
  if (!res.ok || !res.body?.id) {
    return {
      ok: false,
      error: res.body?.error?.message || `פרסום Facebook נכשל (${res.status})`,
      raw: res.body,
    };
  }
  return {
    ok: true,
    platform: 'facebook',
    mediaId: res.body.id,
    url: `https://www.facebook.com/${pageId}/videos/${res.body.id}/`,
  };
}

module.exports = {
  DEFAULT_GRAPH,
  DEFAULT_IG_POLL_INTERVAL_MS,
  DEFAULT_IG_POLL_TIMEOUT_MS,
  buildCaption,
  isTransientIgPollFailure,
  waitForIgContainer,
  publishInstagramReel,
  publishFacebookVideo,
};
