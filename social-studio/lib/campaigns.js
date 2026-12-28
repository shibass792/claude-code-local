"use strict";

const crypto = require("crypto");
const path = require("path");

const { JsonStore } = require("./jsonstore");

const STATUS = {
  DRAFT: "DRAFT",
  RENDERING: "RENDERING",
  RENDER_FAILED: "RENDER_FAILED",
  PENDING_APPROVAL: "PENDING_APPROVAL",
  REJECTED: "REJECTED",
  APPROVED: "APPROVED",
  SCHEDULED: "SCHEDULED",
  PUBLISHING: "PUBLISHING",
  PUBLISHED: "PUBLISHED",
  PUBLISH_FAILED: "PUBLISH_FAILED",
  ARCHIVED: "ARCHIVED",
};

/**
 * The whole point of this table: there is no edge from PENDING_APPROVAL to
 * PUBLISHING. A clip can only reach the networks through APPROVED or SCHEDULED,
 * and both are only reachable from an explicit human approve() call.
 */
const TRANSITIONS = {
  [STATUS.DRAFT]: [STATUS.RENDERING, STATUS.ARCHIVED],
  [STATUS.RENDERING]: [STATUS.PENDING_APPROVAL, STATUS.RENDER_FAILED],
  [STATUS.RENDER_FAILED]: [STATUS.RENDERING, STATUS.ARCHIVED],
  [STATUS.PENDING_APPROVAL]: [STATUS.APPROVED, STATUS.SCHEDULED, STATUS.REJECTED, STATUS.RENDERING],
  [STATUS.REJECTED]: [STATUS.RENDERING, STATUS.ARCHIVED],
  [STATUS.APPROVED]: [STATUS.PUBLISHING, STATUS.SCHEDULED, STATUS.PENDING_APPROVAL],
  [STATUS.SCHEDULED]: [STATUS.PUBLISHING, STATUS.PENDING_APPROVAL, STATUS.REJECTED],
  [STATUS.PUBLISHING]: [STATUS.PUBLISHED, STATUS.PUBLISH_FAILED],
  [STATUS.PUBLISH_FAILED]: [STATUS.PUBLISHING, STATUS.PENDING_APPROVAL, STATUS.ARCHIVED],
  [STATUS.PUBLISHED]: [STATUS.ARCHIVED],
  [STATUS.ARCHIVED]: [],
};

const PLATFORMS = ["instagram", "tiktok", "facebook", "youtube"];

/** States from which the publisher is allowed to run at all. */
const PUBLISHABLE_STATES = new Set([STATUS.APPROVED, STATUS.PUBLISHING]);

class ApprovalError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "ApprovalError";
    this.code = code;
  }
}

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function newId() {
  return `camp_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
}

function normalisePlatforms(platforms) {
  if (!Array.isArray(platforms)) return [];
  const seen = new Set();
  for (const raw of platforms) {
    const name = String(raw || "").toLowerCase().trim();
    if (!PLATFORMS.includes(name)) {
      throw new ApprovalError(`Unknown platform: ${raw}`, "UNKNOWN_PLATFORM");
    }
    seen.add(name);
  }
  return [...seen];
}

class CampaignQueue {
  constructor({ file, config, clock = () => new Date() } = {}) {
    if (!file) throw new Error("CampaignQueue requires a file path");
    this.store = new JsonStore(file, []);
    this.config = config || {};
    this.clock = clock;
  }

  get approvalRules() {
    return {
      requirePreviewWatched: true,
      minWatchedFraction: 0.9,
      requireAtLeastOnePlatform: true,
      ...((this.config && this.config.approval) || {}),
    };
  }

  list(filter = {}) {
    let items = this.store.read();
    if (filter.status) {
      const wanted = Array.isArray(filter.status) ? filter.status : [filter.status];
      items = items.filter((c) => wanted.includes(c.status));
    }
    if (filter.platform) {
      items = items.filter((c) => (c.platforms || []).includes(filter.platform));
    }
    return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  get(id) {
    return this.store.read().find((c) => c.id === id) || null;
  }

  pending() {
    return this.list({ status: STATUS.PENDING_APPROVAL });
  }

  async create(input = {}) {
    const now = this.clock().toISOString();
    const campaign = {
      id: input.id || newId(),
      title: input.title || "Untitled campaign",
      status: STATUS.DRAFT,
      createdAt: now,
      updatedAt: now,
      source: input.source || null,
      templateId: input.templateId || null,
      inspiration: input.inspiration || null,
      analysis: input.analysis || null,
      renders: input.renders || [],
      content: {
        captionHe: "",
        captionEn: "",
        hashtags: "",
        hook: "",
        ...(input.content || {}),
      },
      platforms: normalisePlatforms(input.platforms || []),
      preview: { watchedFraction: 0, watchedAt: null, playedSeconds: 0 },
      approval: null,
      schedule: null,
      publish: null,
      history: [{ at: now, from: null, to: STATUS.DRAFT, actor: input.actor || "system", note: "created" }],
    };

    await this.store.update((items) => [...items, campaign]);
    return campaign;
  }

  async #mutate(id, mutator) {
    let result = null;
    let failure = null;
    await this.store.update((items) => {
      const index = items.findIndex((c) => c.id === id);
      if (index === -1) {
        failure = new ApprovalError(`Campaign not found: ${id}`, "NOT_FOUND");
        return items;
      }
      try {
        const next = mutator(structuredClone(items[index]));
        next.updatedAt = this.clock().toISOString();
        const copy = items.slice();
        copy[index] = next;
        result = next;
        return copy;
      } catch (err) {
        failure = err;
        return items;
      }
    });
    if (failure) throw failure;
    return result;
  }

  transition(id, to, { actor = "system", note = "", patch = {} } = {}) {
    return this.#mutate(id, (campaign) => {
      if (!TRANSITIONS[to] && to !== STATUS.ARCHIVED) {
        throw new ApprovalError(`Unknown status: ${to}`, "UNKNOWN_STATUS");
      }
      if (!canTransition(campaign.status, to)) {
        throw new ApprovalError(
          `Illegal transition ${campaign.status} -> ${to} for ${id}`,
          "ILLEGAL_TRANSITION"
        );
      }
      const from = campaign.status;
      Object.assign(campaign, patch);
      campaign.status = to;
      campaign.history.push({ at: this.clock().toISOString(), from, to, actor, note });
      return campaign;
    });
  }

  /**
   * Updates fields that are not part of the approved content and not the status
   * itself - the chosen template, the clip window, the asset list. Recorded as
   * an audit event so the history still explains how the campaign changed.
   */
  patch(id, fields = {}, { actor = "user", note = "" } = {}) {
    const allowed = new Set(["templateId", "source", "renderError", "analysis", "inspiration", "title"]);
    const approvalSensitive = new Set(["templateId", "source"]);
    return this.#mutate(id, (campaign) => {
      for (const key of Object.keys(fields)) {
        if (!allowed.has(key)) {
          throw new ApprovalError(`patch() cannot change ${key}`, "FORBIDDEN_FIELD");
        }
      }
      const touchesApproval = Object.keys(fields).some((key) => approvalSensitive.has(key));
      Object.assign(campaign, fields);
      campaign.history.push({
        at: this.clock().toISOString(),
        event: "patched",
        actor,
        note: note || `updated ${Object.keys(fields).join(", ")}`,
      });
      if (
        touchesApproval &&
        (campaign.status === STATUS.APPROVED || campaign.status === STATUS.SCHEDULED)
      ) {
        revokeApproval(campaign, this.clock, actor, "approved fields changed - approval revoked");
      }
      return campaign;
    });
  }

  /**
   * Editing caption / hashtags / platforms after approval revokes the approval:
   * whatever the human signed off on is the only thing that can go out.
   */
  editContent(id, { content = {}, platforms, actor = "user" } = {}) {
    return this.#mutate(id, (campaign) => {
      const nextPlatforms = platforms === undefined ? campaign.platforms : normalisePlatforms(platforms);
      const nextContent = { ...campaign.content, ...content };
      const contentChanged =
        JSON.stringify(nextContent) !== JSON.stringify(campaign.content) ||
        JSON.stringify(nextPlatforms) !== JSON.stringify(campaign.platforms);

      campaign.content = nextContent;
      campaign.platforms = nextPlatforms;

      if (
        contentChanged &&
        (campaign.status === STATUS.APPROVED || campaign.status === STATUS.SCHEDULED)
      ) {
        campaign.history.push({
          at: this.clock().toISOString(),
          from: campaign.status,
          to: STATUS.PENDING_APPROVAL,
          actor,
          note: "content edited after approval - approval revoked",
        });
        campaign.status = STATUS.PENDING_APPROVAL;
        campaign.approval = null;
        campaign.schedule = null;
      }
      return campaign;
    });
  }

  /** Called by the player in the desktop UI as the preview actually plays. */
  recordPreviewProgress(id, { playedSeconds = 0, durationSeconds = 0 } = {}) {
    return this.#mutate(id, (campaign) => {
      const fraction = durationSeconds > 0 ? Math.min(1, playedSeconds / durationSeconds) : 0;
      campaign.preview = {
        watchedFraction: Math.max(campaign.preview?.watchedFraction || 0, Number(fraction.toFixed(4))),
        playedSeconds: Math.max(campaign.preview?.playedSeconds || 0, Number(playedSeconds) || 0),
        watchedAt: this.clock().toISOString(),
      };
      return campaign;
    });
  }

  #assertApprovable(campaign, platforms) {
    const rules = this.approvalRules;
    if (campaign.status !== STATUS.PENDING_APPROVAL) {
      throw new ApprovalError(
        `Campaign ${campaign.id} is ${campaign.status}, only PENDING_APPROVAL can be approved`,
        "NOT_PENDING"
      );
    }
    if (!campaign.renders || campaign.renders.length === 0) {
      throw new ApprovalError("Nothing rendered to approve", "NO_RENDER");
    }
    if (rules.requireAtLeastOnePlatform && platforms.length === 0) {
      throw new ApprovalError("Pick at least one platform before approving", "NO_PLATFORM");
    }
    if (rules.requirePreviewWatched) {
      const watched = campaign.preview?.watchedFraction || 0;
      if (watched < rules.minWatchedFraction) {
        throw new ApprovalError(
          `Watch the preview first (${Math.round(watched * 100)}% of ${Math.round(
            rules.minWatchedFraction * 100
          )}% required)`,
          "PREVIEW_NOT_WATCHED"
        );
      }
    }
  }

  approve(id, { actor = "user", platforms, content = {}, scheduleAt = null, note = "" } = {}) {
    return this.#mutate(id, (campaign) => {
      const nextPlatforms = normalisePlatforms(
        platforms === undefined ? campaign.platforms : platforms
      );
      const nextContent = { ...campaign.content, ...content };
      this.#assertApprovable({ ...campaign, content: nextContent }, nextPlatforms);

      const at = this.clock().toISOString();
      const to = scheduleAt ? STATUS.SCHEDULED : STATUS.APPROVED;

      campaign.content = nextContent;
      campaign.platforms = nextPlatforms;
      campaign.approval = {
        approvedAt: at,
        approvedBy: actor,
        watchedFraction: campaign.preview?.watchedFraction || 0,
        platforms: nextPlatforms,
        // Snapshot of exactly what was signed off, checked again before upload.
        contentFingerprint: fingerprintContent(nextContent, nextPlatforms, campaign.renders),
      };
      campaign.schedule = scheduleAt ? { publishAt: new Date(scheduleAt).toISOString() } : null;
      campaign.history.push({ at, from: campaign.status, to, actor, note: note || "approved by human" });
      campaign.status = to;
      return campaign;
    });
  }

  reject(id, { actor = "user", reason = "" } = {}) {
    return this.transition(id, STATUS.REJECTED, { actor, note: reason || "rejected" });
  }

  dueForPublish(now = this.clock()) {
    const stamp = new Date(now).getTime();
    return this.list({ status: [STATUS.APPROVED, STATUS.SCHEDULED] }).filter((campaign) => {
      if (campaign.status === STATUS.APPROVED) return true;
      const at = campaign.schedule?.publishAt;
      return Boolean(at) && new Date(at).getTime() <= stamp;
    });
  }

  /**
   * Last line of defence. The publisher calls this immediately before the first
   * network request, so a UI bug still cannot post an unapproved clip.
   */
  assertPublishable(campaign) {
    if (!campaign) throw new ApprovalError("No campaign supplied", "NOT_FOUND");

    if (campaign.status === STATUS.SCHEDULED) {
      const at = campaign.schedule?.publishAt;
      if (!at || new Date(at).getTime() > this.clock().getTime()) {
        throw new ApprovalError(
          `Campaign ${campaign.id} is scheduled for ${at || "an unset time"}`,
          "NOT_DUE"
        );
      }
    } else if (!PUBLISHABLE_STATES.has(campaign.status)) {
      throw new ApprovalError(
        `Refusing to publish ${campaign.id}: status is ${campaign.status}, not APPROVED`,
        "NOT_APPROVED"
      );
    }

    if (!campaign.approval || !campaign.approval.approvedAt || !campaign.approval.approvedBy) {
      throw new ApprovalError(`Refusing to publish ${campaign.id}: no approval record`, "NO_APPROVAL_RECORD");
    }
    if (!campaign.platforms || campaign.platforms.length === 0) {
      throw new ApprovalError(`Refusing to publish ${campaign.id}: no target platform`, "NO_PLATFORM");
    }
    const expected = campaign.approval.contentFingerprint;
    const actual = fingerprintContent(campaign.content, campaign.platforms, campaign.renders);
    if (expected && expected !== actual) {
      throw new ApprovalError(
        `Refusing to publish ${campaign.id}: content changed after approval`,
        "CONTENT_CHANGED"
      );
    }
    if (!campaign.renders || campaign.renders.length === 0) {
      throw new ApprovalError(`Refusing to publish ${campaign.id}: no rendered file`, "NO_RENDER");
    }
    return true;
  }

  renderFor(campaign, formatOrPlatform) {
    const renders = campaign.renders || [];
    const byFormat = renders.find((r) => r.format === formatOrPlatform);
    if (byFormat) return byFormat;
    const wanted = formatOrPlatform === "facebook" ? ["feed", "reel"] : ["reel", "feed", "landscape"];
    for (const format of wanted) {
      const hit = renders.find((r) => r.format === format);
      if (hit) return hit;
    }
    return renders[0] || null;
  }

  attachRenders(id, renders, { actor = "render" } = {}) {
    return this.#mutate(id, (campaign) => {
      const next = renders.map((r) => ({
        format: r.format,
        file: r.file,
        relativeFile: r.relativeFile || path.basename(r.file),
        width: r.width,
        height: r.height,
        durationSeconds: r.durationSeconds,
        encoder: r.encoder,
        renderMs: r.renderMs,
      }));
      const changed = renderKey(campaign.renders) !== renderKey(next);
      campaign.renders = next;
      // Audit event rather than a transition, so the status path stays readable.
      campaign.history.push({
        at: this.clock().toISOString(),
        event: "renders_attached",
        actor,
        note: `attached ${renders.length} render(s)`,
      });
      if (
        changed &&
        (campaign.status === STATUS.APPROVED || campaign.status === STATUS.SCHEDULED)
      ) {
        revokeApproval(campaign, this.clock, actor, "render replaced after approval - approval revoked");
      }
      return campaign;
    });
  }

  recordPublishResult(id, result) {
    const status = result.success ? STATUS.PUBLISHED : STATUS.PUBLISH_FAILED;
    return this.transition(id, status, {
      actor: "publisher",
      note: result.success ? "published" : `failed: ${result.error || "unknown"}`,
      patch: { publish: result },
    });
  }
}

function renderKey(renders) {
  return [...(renders || [])]
    .map((render) => `${render.format || ""}:${render.relativeFile || render.file || ""}`)
    .sort((a, b) => a.localeCompare(b))
    .join("|");
}

function revokeApproval(campaign, clock, actor, note) {
  campaign.history.push({
    at: clock().toISOString(),
    from: campaign.status,
    to: STATUS.PENDING_APPROVAL,
    actor,
    note,
  });
  campaign.status = STATUS.PENDING_APPROVAL;
  campaign.approval = null;
  campaign.schedule = null;
}

function fingerprintContent(content, platforms, renders = []) {
  const payload = JSON.stringify({
    captionHe: content?.captionHe || "",
    captionEn: content?.captionEn || "",
    hashtags: content?.hashtags || "",
    platforms: [...(platforms || [])].sort((a, b) => String(a).localeCompare(String(b))),
    renders: renderKey(renders),
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

module.exports = {
  CampaignQueue,
  ApprovalError,
  STATUS,
  TRANSITIONS,
  PLATFORMS,
  PUBLISHABLE_STATES,
  canTransition,
  fingerprintContent,
};
