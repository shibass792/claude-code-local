"use strict";

const fs = require("fs");
const path = require("path");

const { load, ensureDirs } = require("./config");
const logging = require("./logger");
const { Ffmpeg } = require("./ffmpeg");
const { Vault } = require("./vault");
const { CampaignQueue, STATUS } = require("./campaigns");
const { Renderer } = require("./render");
const { Creative } = require("./creative");
const { Radar } = require("./radar");
const { Publisher } = require("./publisher");
const templates = require("./templates");
const audio = require("./audio");
const remix = require("./remix");
const scheduler = require("./scheduler");

const AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".flac", ".aiff", ".aif", ".m4a", ".ogg"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".mkv", ".avi", ".webm"]);

function classifyAsset(file) {
  const extension = path.extname(file).toLowerCase();
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  return null;
}

/**
 * Sorts a dropped file list into the asset slots the templates expect. A second
 * audio file becomes the dry/reference side of a before-after edit.
 */
function assetsFromFiles(files = []) {
  const assets = {};
  const extras = [];
  for (const file of files) {
    const kind = classifyAsset(file);
    if (!kind) continue;
    if (kind === "audio" && !assets.audio) assets.audio = file;
    else if (kind === "audio" && !assets.audioB) assets.audioB = file;
    else if (kind === "image" && !assets.image) assets.image = file;
    else if (kind === "video" && !assets.video) assets.video = file;
    else extras.push(file);
  }
  return { assets, extras };
}

/**
 * One object the desktop app and the CLI both drive. Nothing in here reaches a
 * social network; that is the Publisher's job, and only after approval.
 */
class Studio {
  constructor({ home = null, config = null, logger = null } = {}) {
    this.config = ensureDirs(config || load(home ? { home } : {}));
    this.logger =
      logger ||
      logging.create({ file: path.join(this.config.paths.logs, "studio.log"), scope: "studio" });

    this.ffmpeg = new Ffmpeg({ ...this.config.ffmpeg, logger: this.logger });
    this.vault = new Vault({ file: path.join(this.config.paths.config, "tokens.enc") });
    this.queue = new CampaignQueue({
      file: path.join(this.config.paths.home, "campaigns.json"),
      config: this.config,
    });
    this.renderer = new Renderer({ ffmpeg: this.ffmpeg, config: this.config, logger: this.logger });
    this.creative = new Creative({ config: this.config, logger: this.logger });
    this.radar = new Radar({ config: this.config, logger: this.logger });
    this.publisher = new Publisher({
      config: this.config,
      queue: this.queue,
      vault: this.vault,
      logger: this.logger,
    });
  }

  templates() {
    return templates.list();
  }

  /** Releases the log stream. Called on app quit and between tests. */
  close() {
    this.logger.close?.();
  }

  /**
   * Analyses the dropped material and queues one campaign per plan, each in
   * DRAFT. Nothing is rendered yet - renderCampaign does that, so the UI can
   * show progress.
   */
  async ingest({ files = [], title = null, count = 3, formats = null, useRadar = true } = {}) {
    const { assets, extras } = assetsFromFiles(files);
    if (!assets.audio) {
      throw new Error("Drop at least one audio file (WAV, MP3, FLAC, M4A or OGG)");
    }
    for (const [slot, file] of Object.entries(assets)) {
      if (!fs.existsSync(file)) throw new Error(`${slot} file not found: ${file}`);
    }

    const resolvedTitle = title || path.basename(assets.audio, path.extname(assets.audio));
    this.logger.info(`analysing ${path.basename(assets.audio)}`);
    const analysis = await audio.analyzeFile(assets.audio, {
      ffmpeg: this.ffmpeg,
      config: this.config.audio,
    });

    const ideas = useRadar ? this.radar.ideas({ limit: count }) : [];
    const plans = remix.buildPlans({ assets, analysis, title: resolvedTitle, ideas, count, formats });

    const campaigns = [];
    const errors = [];
    for (const plan of plans) {
      try {
        const copy = await this.creative.generate({
          templateId: plan.templateId,
          analysis,
          title: resolvedTitle,
          inspiration: plan.inspiration,
          artistName: this.config.creative.artistName || null,
        });

        const campaign = await this.queue.create({
          title: resolvedTitle,
          templateId: plan.templateId,
          source: { assets, extras, clip: plan.clip, formats: plan.formats },
          analysis: {
            bpm: analysis.bpm,
            bpmConfidence: analysis.bpmConfidence,
            beatOffsetSeconds: analysis.beatOffsetSeconds,
            durationSeconds: analysis.durationSeconds,
            drop: analysis.drop,
            loudness: analysis.loudness,
          },
          inspiration: plan.inspiration,
          content: {
            hook: copy.hook,
            captionHe: copy.captionHe,
            captionEn: copy.captionEn,
            hashtags: copy.hashtags,
            copySource: copy.source,
          },
          // Nothing is preselected: approve() refuses an empty platform list, so
          // the human has to make that choice deliberately.
          platforms: [],
        });
        campaigns.push(campaign);
      } catch (err) {
        errors.push({ templateId: plan.templateId, error: err.message });
      }
    }

    if (campaigns.length === 0 && errors.length > 0) {
      throw new Error(errors.map((entry) => entry.error).join("; "));
    }

    return { analysis, campaigns, assets, plans, errors };
  }

  /** Renders a queued campaign and moves it into the approval queue. */
  async renderCampaign(campaignId, { onProgress = null } = {}) {
    const campaign = this.queue.get(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    await this.queue.transition(campaignId, STATUS.RENDERING, { actor: "render" });
    const outputDir = path.join(this.config.paths.campaigns, campaignId);

    try {
      const renders = await this.renderer.renderAll({
        templateId: campaign.templateId,
        assets: campaign.source.assets,
        formats: campaign.source.formats,
        analysis: campaign.analysis,
        clip: campaign.source.clip,
        text: {
          hook: campaign.content.hook,
          title: campaign.title,
          labelBefore: "DRY",
          labelAfter: "ShiBass MASTER",
        },
        outputDir,
        basename: campaign.templateId,
        onProgress,
      });

      await this.queue.attachRenders(campaignId, renders);
      await this.queue.transition(campaignId, STATUS.PENDING_APPROVAL, {
        actor: "render",
        note: `rendered ${renders.length} format(s) with ${renders[0].encoder}`,
      });
      return this.queue.get(campaignId);
    } catch (err) {
      await this.queue.transition(campaignId, STATUS.RENDER_FAILED, {
        actor: "render",
        note: err.message,
        patch: { renderError: err.message },
      });
      throw err;
    }
  }

  /** Ingest plus render, so one drop produces a ready approval queue. */
  async ingestAndRender(options = {}) {
    const result = await this.ingest(options);
    const rendered = [];
    const failed = [];
    for (const campaign of result.campaigns) {
      try {
        rendered.push(await this.renderCampaign(campaign.id, { onProgress: options.onProgress }));
      } catch (err) {
        failed.push({ campaignId: campaign.id, error: err.message });
      }
    }
    return { ...result, rendered, failed };
  }

  /** Re-renders with a different structure, keeping the campaign's identity. */
  async rerender(campaignId, { templateId = null, lengthSeconds = null } = {}) {
    const campaign = this.queue.get(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    const nextTemplate = templateId
      ? remix.chooseTemplate(templateId, campaign.source.assets)
      : campaign.templateId;
    const clip = lengthSeconds
      ? remix.chooseClip(campaign.analysis, lengthSeconds)
      : campaign.source.clip;

    const copy = await this.creative.generate({
      templateId: nextTemplate,
      analysis: campaign.analysis,
      title: campaign.title,
      inspiration: campaign.inspiration,
    });

    await this.queue.editContent(campaignId, {
      content: { hook: copy.hook, captionHe: copy.captionHe, captionEn: copy.captionEn, hashtags: copy.hashtags },
    });
    await this.queue.patch(
      campaignId,
      { templateId: nextTemplate, source: { ...campaign.source, clip } },
      { note: `re-render as ${nextTemplate}` }
    );
    return this.renderCampaign(campaignId);
  }

  suggestSchedule() {
    return scheduler.planQueue(this.queue.pending(), {
      now: new Date(),
      config: this.config,
      history: this.publisher.history({ limit: 200 }),
    });
  }

  async status() {
    const [ffmpegOk, encoder, creative, connections] = await Promise.all([
      this.ffmpeg.available(),
      this.ffmpeg.pickEncoder(this.config.render.encoderPreference).catch(() => null),
      this.creative.available(),
      this.publisher.connections(),
    ]);

    return {
      home: this.config.paths.home,
      // The UI mirrors these rules in its own gate; the queue enforces them.
      approval: this.config.approval,
      ffmpeg: { available: ffmpegOk, encoder },
      creative: { ...creative, model: this.config.creative.model },
      connections,
      vault: this.vault.status(),
      radar: this.radar.summary(),
      queue: {
        pending: this.queue.pending().length,
        approved: this.queue.list({ status: STATUS.APPROVED }).length,
        scheduled: this.queue.list({ status: STATUS.SCHEDULED }).length,
        published: this.queue.list({ status: STATUS.PUBLISHED }).length,
        failed: this.queue.list({ status: [STATUS.PUBLISH_FAILED, STATUS.RENDER_FAILED] }).length,
      },
    };
  }
}

module.exports = { Studio, assetsFromFiles, classifyAsset };
