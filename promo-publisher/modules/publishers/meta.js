const axios = require('axios');

function getMetaConfig() {
  return {
    accessToken: process.env.META_ACCESS_TOKEN ?? '',
    pageId: process.env.META_PAGE_ID ?? '',
    igUserId: process.env.META_IG_USER_ID ?? '',
  };
}

function isConfigured() {
  const cfg = getMetaConfig();
  return Boolean(cfg.accessToken && cfg.pageId && cfg.igUserId);
}

function isPublicHttpsUrl(videoUrl) {
  if (!videoUrl || typeof videoUrl !== 'string') {
    return false;
  }
  if (videoUrl.startsWith('http://127.0.0.1') || videoUrl.startsWith('http://localhost')) {
    return false;
  }
  return videoUrl.startsWith('https://');
}

async function publishInstagramReel({ videoUrl, caption }) {
  const cfg = getMetaConfig();
  if (!isConfigured()) {
    return {
      platform: 'instagram',
      success: false,
      mock: false,
      live: false,
      error: 'META credentials missing — set META_ACCESS_TOKEN, META_PAGE_ID, META_IG_USER_ID',
    };
  }

  if (!isPublicHttpsUrl(videoUrl)) {
    return {
      platform: 'instagram',
      success: false,
      mock: false,
      live: false,
      error: 'Instagram Graph Reels need a public HTTPS URL (Cloudflare Tunnel)',
    };
  }

  try {
    const createRes = await axios.post(
      `https://graph.facebook.com/v21.0/${cfg.igUserId}/media`,
      null,
      {
        params: {
          media_type: 'REELS',
          video_url: videoUrl,
          caption,
          access_token: cfg.accessToken,
        },
        timeout: 30000,
      },
    );

    const creationId = createRes.data.id;
    const publishRes = await axios.post(
      `https://graph.facebook.com/v21.0/${cfg.igUserId}/media_publish`,
      null,
      {
        params: {
          creation_id: creationId,
          access_token: cfg.accessToken,
        },
        timeout: 30000,
      },
    );

    return {
      platform: 'instagram',
      success: true,
      mock: false,
      live: true,
      id: publishRes.data.id,
    };
  } catch (error) {
    return {
      platform: 'instagram',
      success: false,
      mock: false,
      live: false,
      error: error.response?.data?.error?.message ?? error.message,
    };
  }
}

async function publishFacebookVideo({ videoUrl, caption }) {
  const cfg = getMetaConfig();
  if (!cfg.accessToken || !cfg.pageId) {
    return {
      platform: 'facebook',
      success: false,
      mock: false,
      live: false,
      error: 'META credentials missing — set META_ACCESS_TOKEN and META_PAGE_ID',
    };
  }

  // Meta cannot fetch loopback URLs. Return a structured failure instead of
  // throwing so a prior Instagram publish does not leave the campaign queued
  // for a retry that double-posts.
  if (!isPublicHttpsUrl(videoUrl)) {
    return {
      platform: 'facebook',
      success: false,
      mock: false,
      live: false,
      error: 'Facebook Page videos need a public HTTPS URL (Cloudflare Tunnel)',
    };
  }

  try {
    const res = await axios.post(
      `https://graph.facebook.com/v21.0/${cfg.pageId}/videos`,
      null,
      {
        params: {
          file_url: videoUrl,
          description: caption,
          access_token: cfg.accessToken,
        },
        timeout: 60000,
      },
    );

    return {
      platform: 'facebook',
      success: true,
      mock: false,
      live: true,
      id: res.data.id,
    };
  } catch (error) {
    return {
      platform: 'facebook',
      success: false,
      mock: false,
      live: false,
      error: error.response?.data?.error?.message ?? error.message,
    };
  }
}

module.exports = {
  getMetaConfig,
  isConfigured,
  isPublicHttpsUrl,
  publishInstagramReel,
  publishFacebookVideo,
};
