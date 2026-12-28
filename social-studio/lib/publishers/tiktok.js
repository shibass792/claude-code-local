"use strict";

const { requestJson, ApiError } = require("./http");

/**
 * TikTok Content Posting API.
 *
 * Two modes, and the default is deliberate:
 *
 *   draft  - the clip lands in the TikTok inbox as an unpublished draft. The
 *            artist then adds a trending sound in the app, which is where the
 *            reach actually comes from, and posts it. This works with an
 *            unaudited app.
 *   direct - posts straight to the profile. Requires an audited app with the
 *            video.publish scope, so it stays opt-in.
 */

const BASE = "https://open.tiktokapis.com";
const REFRESH_WINDOW_SECONDS = 30 * 60;

class TikTokPublisher {
  constructor({ config, vault, logger = null, fetchImpl = null, sleep = null } = {}) {
    this.config = config;
    this.vault = vault;
    this.logger = logger;
    this.fetch = fetchImpl || globalThis.fetch;
    this.sleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  credentials() {
    const entry = this.vault.get("tiktok");
    if (!entry || !entry.accessToken) {
      throw new ApiError("TikTok is not connected. Add a token in the Connections tab.", { status: 401 });
    }
    return entry;
  }

  #request(url, options = {}) {
    return requestJson(this.fetch, url, { ...options, sleep: this.sleep, logger: this.logger });
  }

  /** TikTok access tokens last hours, so this refreshes eagerly. */
  async ensureToken() {
    const entry = this.credentials();
    if (!entry.refreshToken || !entry.clientKey || !entry.clientSecret) return entry;

    const remainingMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() - Date.now() : 0;
    if (remainingMs > REFRESH_WINDOW_SECONDS * 1000) return entry;

    const { data } = await this.#request(`${BASE}/v2/oauth/token/`, {
      method: "POST",
      form: {
        client_key: entry.clientKey,
        client_secret: entry.clientSecret,
        grant_type: "refresh_token",
        refresh_token: entry.refreshToken,
      },
    });
    if (!data || !data.access_token) {
      throw new ApiError("TikTok refused to refresh the access token", { data });
    }

    const updated = this.vault.merge("tiktok", {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || entry.refreshToken,
      expiresAt: new Date(Date.now() + (Number(data.expires_in) || 86400) * 1000).toISOString(),
    });
    if (this.logger) this.logger.info("TikTok token refreshed");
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
      const { data } = await this.#request(
        `${BASE}/v2/post/publish/creator_info/query/`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${entry.accessToken}` },
          body: {},
          retries: 0,
        }
      );
      const info = data?.data || {};
      return {
        connected: true,
        account: info.creator_username || entry.openId || null,
        mode: this.config.publish.tiktokMode,
        privacyOptions: info.privacy_level_options || null,
        expiresAt: entry.expiresAt || null,
      };
    } catch (err) {
      return { connected: false, reason: err.message, expiresAt: entry.expiresAt || null };
    }
  }

  async #poll(publishId, accessToken) {
    const { statusPollIntervalMs, statusPollTimeoutMs } = this.config.publish;
    const deadline = Date.now() + statusPollTimeoutMs;

    while (Date.now() < deadline) {
      const { data } = await this.#request(`${BASE}/v2/post/publish/status/fetch/`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}` },
        body: { publish_id: publishId },
      });
      const status = data?.data?.status;
      if (status === "PUBLISH_COMPLETE" || status === "SEND_TO_USER_INBOX") return data.data;
      if (status === "FAILED") {
        throw new ApiError(`TikTok upload failed: ${data?.data?.fail_reason || "unknown reason"}`, { data });
      }
      await this.sleep(statusPollIntervalMs);
    }
    throw new ApiError(
      `TikTok did not finish processing within ${Math.round(statusPollTimeoutMs / 1000)}s`
    );
  }

  async publish({ videoUrl, caption, mode = null, privacyLevel = "SELF_ONLY" }) {
    const entry = await this.ensureToken();
    const resolvedMode = mode || this.config.publish.tiktokMode || "draft";

    const endpoint =
      resolvedMode === "direct"
        ? `${BASE}/v2/post/publish/video/init/`
        : `${BASE}/v2/post/publish/inbox/video/init/`;

    const body = {
      source_info: { source: "PULL_FROM_URL", video_url: videoUrl },
      ...(resolvedMode === "direct"
        ? {
            post_info: {
              title: String(caption || "").slice(0, 2200),
              privacy_level: privacyLevel,
              disable_comment: false,
              disable_duet: false,
              disable_stitch: false,
            },
          }
        : {}),
    };

    const { data } = await this.#request(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${entry.accessToken}` },
      body,
    });

    const publishId = data?.data?.publish_id;
    if (!publishId) throw new ApiError("TikTok did not return a publish id", { data });

    const final = await this.#poll(publishId, entry.accessToken);

    return {
      platform: "tiktok",
      id: publishId,
      mode: resolvedMode,
      status: final.status,
      // A draft has no public URL until the artist posts it from the app.
      url: resolvedMode === "direct" ? "https://www.tiktok.com/" : null,
      note:
        resolvedMode === "draft"
          ? "Waiting in the TikTok inbox - add a trending sound and post from the app"
          : null,
    };
  }
}

module.exports = { TikTokPublisher, TIKTOK_BASE: BASE };
