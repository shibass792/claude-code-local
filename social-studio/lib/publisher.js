"use strict";

const fs = require("fs");
const path = require("path");

const { JsonStore } = require("./jsonstore");
const { STATUS } = require("./campaigns");
const { MediaTunnel } = require("./tunnel");
const { MetaPublisher } = require("./publishers/meta");
const { TikTokPublisher } = require("./publishers/tiktok");

const CAPTION_LIMITS = { instagram: 2200, facebook: 5000, tiktok: 2200, youtube: 5000 };

/** Which render each platform wants, and whether it needs a public URL. */
const PLATFORM_TARGETS = {
  instagram: { format: "reel", needsPublicUrl: true },
  facebook: { format: "feed", needsPublicUrl: true },
  tiktok: { format: "reel", needsPublicUrl: true },
  youtube: { format: "reel", needsPublicUrl: false },
};

function composeCaption(content, platform) {
  const he = String(content?.captionHe || "").trim();
  const en = String(content?.captionEn || "").trim();
  const tags = String(content?.hashtags || "").trim();

  // TikTok's audience skews international and its caption box is small, so it
  // leads with English. Instagram and Facebook get both languages.
  const parts =
    platform === "tiktok" || platform === "youtube"
      ? [en || he, tags]
      : [he, en, tags];

  const caption = parts.filter(Boolean).join("\n\n");
  const limit = CAPTION_LIMITS[platform] || 2200;
  return caption.length <= limit ? caption : `${caption.slice(0, limit - 1)}…`;
}

class Publisher {
  constructor({
    config,
    queue,
    vault,
    logger = null,
    fetchImpl = null,
    sleep = null,
    clock = () => new Date(),
    meta = null,
    tiktok = null,
    tunnel = null,
  } = {}) {
    this.config = config;
    this.queue = queue;
    this.vault = vault;
    this.logger = logger;
    this.clock = clock;
    this.results = new JsonStore(path.join(config.paths.home, config.publish.resultsFile), []);
    this.meta = meta || new MetaPublisher({ config, vault, logger, fetchImpl, sleep });
    this.tiktok = tiktok || new TikTokPublisher({ config, vault, logger, fetchImpl, sleep });
    this.tunnel = tunnel || new MediaTunnel({ config, logger });
  }

  async connections() {
    const [meta, tiktok] = await Promise.all([this.meta.status(), this.tiktok.status()]);
    return {
      meta,
      tiktok,
      tunnel: { provider: this.config.tunnel.provider, binary: this.config.tunnel.binary },
      dryRun: Boolean(this.config.publish.dryRun),
    };
  }

  /** Copies the render somewhere obvious for platforms with no local API path. */
  #exportForManualUpload(campaign, render) {
    const dir = path.join(this.config.paths.output, "manual-upload");
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${campaign.id}_${path.basename(render.file)}`);
    fs.copyFileSync(render.file, target);
    return {
      platform: "youtube",
      id: null,
      url: null,
      file: target,
      manual: true,
      note: "Copied to the manual-upload folder - YouTube Shorts has no local publish path",
    };
  }

  async #publishTo(platform, { campaign, render, publicUrl }) {
    const caption = composeCaption(campaign.content, platform);

    if (platform === "youtube") return this.#exportForManualUpload(campaign, render);
    if (platform === "instagram" || platform === "facebook") {
      return this.meta.publish({
        platform,
        videoUrl: publicUrl,
        caption,
        title: campaign.title,
      });
    }
    if (platform === "tiktok") {
      return this.tiktok.publish({ videoUrl: publicUrl, caption });
    }
    throw new Error(`No publisher for ${platform}`);
  }

  /**
   * Publishes an approved campaign.
   *
   * assertPublishable runs here, at the last possible moment before any network
   * call, and again inside the loop. The UI already refuses to publish an
   * unapproved clip; this is the check that holds if the UI is wrong.
   */
  async publish(campaignOrId, { actor = "user" } = {}) {
    const campaign =
      typeof campaignOrId === "string" ? this.queue.get(campaignOrId) : campaignOrId;
    this.queue.assertPublishable(campaign);

    const dryRun = Boolean(this.config.publish.dryRun);
    await this.queue.transition(campaign.id, STATUS.PUBLISHING, {
      actor,
      note: dryRun ? "publishing (dry run)" : "publishing",
    });

    const startedAt = this.clock().toISOString();
    const perPlatform = [];
    const openTunnels = [];

    try {
      for (const platform of campaign.platforms) {
        const target = PLATFORM_TARGETS[platform];
        const render = this.queue.renderFor(campaign, target.format);
        if (!render) {
          perPlatform.push({ platform, success: false, error: `no render available for ${platform}` });
          continue;
        }

        try {
          let publicUrl = null;
          if (target.needsPublicUrl && !dryRun) {
            const opened = await this.tunnel.open(render.file);
            openTunnels.push(opened);
            publicUrl = opened.url;
          } else if (target.needsPublicUrl) {
            publicUrl = `https://dry-run.invalid/${path.basename(render.file)}`;
          }

          if (dryRun) {
            perPlatform.push({
              platform,
              success: true,
              dryRun: true,
              caption: composeCaption(campaign.content, platform),
              file: render.file,
              publicUrl,
            });
            continue;
          }

          // Re-checked per platform: a long upload leaves time for the queue to
          // change underneath us.
          this.queue.assertPublishable(this.queue.get(campaign.id) || campaign);

          const result = await this.#publishTo(platform, { campaign, render, publicUrl });
          perPlatform.push({ platform, success: true, ...result, file: render.file });
          if (this.logger) this.logger.info(`published ${campaign.id} to ${platform}`);
        } catch (err) {
          perPlatform.push({ platform, success: false, error: err.message, status: err.status || null });
          if (this.logger) this.logger.error(`publishing to ${platform} failed: ${err.message}`);
        }
      }
    } finally {
      for (const opened of openTunnels) {
        try {
          await opened.close();
        } catch (err) {
          if (this.logger) this.logger.warn(`closing the tunnel failed: ${err.message}`);
        }
      }
    }

    const succeeded = perPlatform.filter((r) => r.success);
    const result = {
      campaignId: campaign.id,
      title: campaign.title,
      startedAt,
      finishedAt: this.clock().toISOString(),
      approvedBy: campaign.approval?.approvedBy || null,
      approvedAt: campaign.approval?.approvedAt || null,
      dryRun,
      success: succeeded.length > 0 && succeeded.length === perPlatform.length,
      partial: succeeded.length > 0 && succeeded.length < perPlatform.length,
      platforms: perPlatform,
      urls: Object.fromEntries(
        succeeded.filter((r) => r.url).map((r) => [r.platform, r.url])
      ),
      error:
        succeeded.length === 0
          ? perPlatform.map((r) => `${r.platform}: ${r.error}`).join("; ") || "nothing was published"
          : null,
    };

    await this.results.update((rows) => [...rows, result]);
    await this.queue.recordPublishResult(campaign.id, result);
    return result;
  }

  /** Publishes everything approved or scheduled that is due, one at a time. */
  async publishDue({ actor = "scheduler" } = {}) {
    const due = this.queue.dueForPublish(this.clock());
    const results = [];
    for (const campaign of due) {
      try {
        results.push(await this.publish(campaign, { actor }));
      } catch (err) {
        if (this.logger) this.logger.error(`skipping ${campaign.id}: ${err.message}`);
        results.push({ campaignId: campaign.id, success: false, error: err.message });
      }
    }
    return results;
  }

  history({ limit = 50 } = {}) {
    return this.results.read().slice(-limit).reverse();
  }
}

module.exports = { Publisher, composeCaption, PLATFORM_TARGETS, CAPTION_LIMITS };
