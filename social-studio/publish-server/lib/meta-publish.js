'use strict';

/**
 * Meta Graph live publish helpers (Instagram Reels + Facebook Page video).
 * Requires publicly reachable HTTPS media URL.
 */

const { requestJson, sleep } = require('./http-json');

const DEFAULT_GRAPH = 'https://graph.facebook.com/v21.0';

function buildCaption(campaign) {
  const parts = [campaign.captionEn || campaign.captionHe || campaign.title || '']
    .concat(campaign.hashtags ? [campaign.hashtags] : [])
    .filter(Boolean);
  return parts.join('\n\n').trim();
}

async function waitForIgContainer(containerId, accessToken, { request = requestJson, graphBase = DEFAULT_GRAPH, maxAttempts = 20 } = {}) {
  for (let i = 0; i < maxAttempts; i += 1) {
    const res = await request('GET', `${graphBase}/${containerId}`, {
      query: { fields: 'status_code,status', access_token: accessToken },
    });
    if (!res.ok) {
      return {
        ok: false,
        error: res.body?.error?.message || `IG container poll failed (${res.status})`,
        raw: res.body,
      };
    }
    const code = res.body?.status_code || res.body?.status;
    if (code === 'FINISHED' || code === 'PUBLISHED') {
      return { ok: true, status: code, raw: res.body };
    }
    if (code === 'ERROR' || code === 'EXPIRED') {
      return { ok: false, error: `IG container ${code}`, raw: res.body };
    }
    await sleep(1500);
  }
  return { ok: false, error: 'IG container timed out waiting for FINISHED' };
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

const FB_VIDEO_FAILED = new Set(['error', 'expired', 'upload_failed']);

function facebookVideoStatus(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.status && typeof body.status === 'object') {
    return body.status.video_status ?? null;
  }
  return body.video_status ?? null;
}

async function waitForFacebookVideo(videoId, accessToken, { request = requestJson, graphBase = DEFAULT_GRAPH, maxAttempts = 20 } = {}) {
  for (let i = 0; i < maxAttempts; i += 1) {
    const res = await request('GET', `${graphBase}/${videoId}`, {
      query: { fields: 'status', access_token: accessToken },
    });
    if (!res.ok) {
      return {
        ok: false,
        error: res.body?.error?.message || `FB video poll failed (${res.status})`,
        raw: res.body,
      };
    }
    const status = facebookVideoStatus(res.body);
    if (status === 'ready') {
      return { ok: true, status, raw: res.body };
    }
    if (FB_VIDEO_FAILED.has(status)) {
      return { ok: false, error: `Facebook video ${status}`, raw: res.body };
    }
    await sleep(1500);
  }
  return { ok: false, error: 'Facebook video timed out waiting for ready' };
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

  // file_url create returns an id before encoding finishes — do not claim ok
  // until status.video_status is ready (else desktop may treat as published).
  const ready = await waitForFacebookVideo(res.body.id, accessToken, { request, graphBase });
  if (!ready.ok) {
    return {
      ok: false,
      error: ready.error,
      raw: ready.raw,
      mediaId: res.body.id,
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
  buildCaption,
  facebookVideoStatus,
  waitForIgContainer,
  waitForFacebookVideo,
  publishInstagramReel,
  publishFacebookVideo,
};
