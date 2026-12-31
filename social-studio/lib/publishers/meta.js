"use strict";

const { requestJson, ApiError } = require("./http");

/**
 * Instagram Reels and Facebook page video through the Graph API.
 *
 * Both are pull based: a public HTTPS URL is handed over and Meta fetches the
 * file itself, which is why the studio opens a short-lived tunnel first.
 */

const REFRESH_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const FB_VIDEO_FAILED = new Set(["error", "expired"]);

/** Normalize Graph video status payloads to a single video_status string. */
function facebookVideoStatus(data) {
  if (!data || typeof data !== "object") return null;
  if (data.status && typeof data.status === "object") {
    return data.status.video_status || null;
  }
  return data.video_status || null;
}

class MetaPublisher {
  constructor({ config, vault, logger = null, fetchImpl = null, sleep = null } = {}) {
    this.config = config;
    this.vault = vault;
    this.logger = logger;
    this.fetch = fetchImpl || globalThis.fetch;
    this.sleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get base() {
    return `https://graph.facebook.com/${this.config.publish.metaApiVersion}`;
  }

  credentials() {
    const entry = this.vault.get("meta");
    if (!entry || !entry.accessToken) {
      throw new ApiError("Instagram/Facebook is not connected. Add a token in the Connections tab.", {
        status: 401,
      });
    }
    return entry;
  }

  #request(url, options = {}) {
    return requestJson(this.fetch, url, { ...options, sleep: this.sleep, logger: this.logger });
  }

  /**
   * Exchanges the stored token for a fresh long-lived one when it is close to
   * expiring. Meta tokens die quietly, and the first sign is usually a failed
   * publish, so this runs before every upload rather than on a schedule.
   */
  async ensureToken() {
    const entry = this.credentials();
    if (!entry.expiresAt || !entry.appId || !entry.appSecret) return entry;

    const remainingMs = new Date(entry.expiresAt).getTime() - Date.now();
    if (remainingMs > REFRESH_WINDOW_DAYS * DAY_MS) return entry;

    const params = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: entry.appId,
      client_secret: entry.appSecret,
      fb_exchange_token: entry.accessToken,
    });
    const { data } = await this.#request(`${this.base}/oauth/access_token?${params}`);
    if (!data || !data.access_token) {
      throw new ApiError("Meta refused to refresh the access token", { data });
    }

    const expiresAt = new Date(Date.now() + (Number(data.expires_in) || 60 * DAY_MS / 1000) * 1000).toISOString();
    const updated = this.vault.merge("meta", { accessToken: data.access_token, expiresAt });
    if (this.logger) this.logger.info(`Meta token refreshed, valid until ${expiresAt}`);
    return updated;
  }

  async status() {
    let entry;
    try {
      entry = this.credentials();
    } catch (err) {
      return { connected: false, reason: err.message };
    }

    try {
      const params = new URLSearchParams({ access_token: entry.accessToken, fields: "id,name" });
      const { data } = await this.#request(`${this.base}/me?${params}`, { retries: 0 });
      return {
        connected: true,
        account: data.name || data.id || null,
        igUserId: entry.igUserId || null,
        pageId: entry.pageId || null,
        expiresAt: entry.expiresAt || null,
      };
    } catch (err) {
      return { connected: false, reason: err.message, expiresAt: entry.expiresAt || null };
    }
  }

  /** Polls a media container until Meta finishes downloading and encoding it. */
  async #awaitContainer(containerId, accessToken) {
    const { statusPollIntervalMs, statusPollTimeoutMs } = this.config.publish;
    const deadline = Date.now() + statusPollTimeoutMs;

    while (Date.now() < deadline) {
      const params = new URLSearchParams({ access_token: accessToken, fields: "status_code,status" });
      const { data } = await this.#request(`${this.base}/${containerId}?${params}`);
      const code = data.status_code;

      if (code === "FINISHED") return data;
      if (code === "ERROR" || code === "EXPIRED") {
        throw new ApiError(`Meta could not process the video: ${data.status || code}`, { data });
      }
      await this.sleep(statusPollIntervalMs);
    }
    throw new ApiError(
      `Meta did not finish processing within ${Math.round(statusPollTimeoutMs / 1000)}s`
    );
  }

  /**
   * POST /{page-id}/videos returns an id before encoding finishes. Poll until
   * status.video_status is ready so we never mark the campaign PUBLISHED while
   * Graph still reports error/expired.
   */
  async #awaitFacebookVideo(videoId, accessToken) {
    const { statusPollIntervalMs, statusPollTimeoutMs } = this.config.publish;
    const deadline = Date.now() + statusPollTimeoutMs;

    while (Date.now() < deadline) {
      const params = new URLSearchParams({ access_token: accessToken, fields: "status" });
      const { data } = await this.#request(`${this.base}/${videoId}?${params}`);
      const status = facebookVideoStatus(data);

      if (status === "ready") return data;
      if (FB_VIDEO_FAILED.has(status)) {
        throw new ApiError(`Facebook could not process the video: ${status}`, { data });
      }
      await this.sleep(statusPollIntervalMs);
    }
    throw new ApiError(
      `Facebook did not finish processing within ${Math.round(statusPollTimeoutMs / 1000)}s`
    );
  }

  async publishInstagramReel({ videoUrl, caption, shareToFeed = true }) {
    const entry = await this.ensureToken();
    if (!entry.igUserId) {
      throw new ApiError("No Instagram user id stored. Connect the professional account first.", {
        status: 400,
      });
    }

    const { data: container } = await this.#request(`${this.base}/${entry.igUserId}/media`, {
      method: "POST",
      form: {
        media_type: "REELS",
        video_url: videoUrl,
        caption,
        share_to_feed: shareToFeed ? "true" : "false",
        access_token: entry.accessToken,
      },
    });
    if (!container || !container.id) {
      throw new ApiError("Instagram did not return a media container id", { data: container });
    }

    await this.#awaitContainer(container.id, entry.accessToken);

    const { data: published } = await this.#request(`${this.base}/${entry.igUserId}/media_publish`, {
      method: "POST",
      form: { creation_id: container.id, access_token: entry.accessToken },
    });

    return {
      platform: "instagram",
      id: published.id,
      containerId: container.id,
      url: published.id ? `https://www.instagram.com/reel/${published.id}/` : null,
    };
  }

  async publishFacebookVideo({ videoUrl, caption, title = null }) {
    const entry = await this.ensureToken();
    if (!entry.pageId) {
      throw new ApiError("No Facebook page id stored. Connect the page first.", { status: 400 });
    }
    const token = entry.pageAccessToken || entry.accessToken;

    const { data } = await this.#request(`${this.base}/${entry.pageId}/videos`, {
      method: "POST",
      form: {
        file_url: videoUrl,
        description: caption,
        ...(title ? { title } : {}),
        access_token: token,
      },
    });
    if (!data || !data.id) throw new ApiError("Facebook did not return a video id", { data });

    await this.#awaitFacebookVideo(data.id, token);

    return {
      platform: "facebook",
      id: data.id,
      url: `https://www.facebook.com/${entry.pageId}/videos/${data.id}`,
    };
  }

  publish({ platform, videoUrl, caption, title }) {
    if (platform === "instagram") return this.publishInstagramReel({ videoUrl, caption });
    if (platform === "facebook") return this.publishFacebookVideo({ videoUrl, caption, title });
    throw new ApiError(`MetaPublisher cannot publish to ${platform}`);
  }
}

module.exports = { MetaPublisher, REFRESH_WINDOW_DAYS, facebookVideoStatus, FB_VIDEO_FAILED };
