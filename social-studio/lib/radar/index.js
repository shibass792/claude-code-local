"use strict";

const path = require("path");

const { JsonStore } = require("../jsonstore");
const outliers = require("./outliers");
const reverse = require("./reverse");
const manual = require("./collectors/manual");
const ytdlp = require("./collectors/ytdlp");

/** A starting watchlist for the genre; the user edits it from the app. */
const DEFAULT_WATCHLIST = [
  { name: "Astrix", handle: "astrixofficial", platform: "youtube", url: null, genre: "psytrance" },
  { name: "Vini Vici", handle: "vinivicimusic", platform: "youtube", url: null, genre: "psytrance" },
  { name: "Infected Mushroom", handle: "infectedmushroom", platform: "youtube", url: null, genre: "psytrance" },
  { name: "Ace Ventura", handle: "aceventuramusic", platform: "youtube", url: null, genre: "progressive" },
  { name: "Morten Granau", handle: "mortengranau", platform: "youtube", url: null, genre: "psytrance" },
];

function normalisePost(raw) {
  if (!raw || (!raw.id && !raw.url)) return null;
  const artist = raw.artist || raw.handle || "unknown";
  return {
    id: String(raw.id || `${artist}:${raw.url}`),
    artist,
    handle: raw.handle || null,
    platform: raw.platform || "unknown",
    url: raw.url || null,
    title: raw.title || "",
    caption: raw.caption || raw.description || "",
    hookText: raw.hookText || null,
    views: Math.max(0, Number(raw.views) || 0),
    likes: Math.max(0, Number(raw.likes) || 0),
    comments: Math.max(0, Number(raw.comments) || 0),
    shares: Math.max(0, Number(raw.shares) || 0),
    saves: Math.max(0, Number(raw.saves) || 0),
    durationSeconds: Number(raw.durationSeconds) || null,
    cutCount: Number.isFinite(Number(raw.cutCount)) ? Number(raw.cutCount) : null,
    publishedAt: raw.publishedAt || null,
    collectedAt: raw.collectedAt || new Date().toISOString(),
    collector: raw.collector || "manual",
  };
}

class Radar {
  constructor({ config, logger = null, clock = () => new Date() } = {}) {
    this.config = config;
    this.logger = logger;
    this.clock = clock;
    this.watchlistStore = new JsonStore(
      path.join(config.paths.home, config.radar.watchlistFile),
      DEFAULT_WATCHLIST
    );
    this.postsStore = new JsonStore(path.join(config.paths.home, config.radar.postsFile), []);
  }

  watchlist() {
    return this.watchlistStore.read();
  }

  addArtist(artist) {
    if (!artist || !artist.name) throw new Error("An artist needs at least a name");
    const entry = {
      name: String(artist.name).trim(),
      handle: artist.handle || String(artist.name).toLowerCase().replace(/\s+/g, ""),
      platform: artist.platform || "youtube",
      url: artist.url || null,
      genre: artist.genre || this.config.creative.genre,
    };
    return this.watchlistStore.update((list) => {
      const existing = list.findIndex((a) => a.handle === entry.handle);
      if (existing >= 0) {
        const merged = list.slice();
        merged[existing] = { ...merged[existing], ...entry };
        return merged;
      }
      return [...list, entry];
    }).then(() => entry);
  }

  removeArtist(handle) {
    return this.watchlistStore.update((list) => list.filter((a) => a.handle !== handle));
  }

  posts() {
    return this.postsStore.read();
  }

  /** Merges freshly collected posts over stored ones, newest metrics winning. */
  async ingest(rawPosts) {
    const incoming = rawPosts.map(normalisePost).filter(Boolean);
    if (incoming.length === 0) return { added: 0, updated: 0, total: this.posts().length };

    let added = 0;
    let updated = 0;
    await this.postsStore.update((stored) => {
      const byId = new Map(stored.map((p) => [p.id, p]));
      for (const post of incoming) {
        if (byId.has(post.id)) updated += 1;
        else added += 1;
        byId.set(post.id, { ...byId.get(post.id), ...post });
      }

      // Keep the window bounded per artist so the store cannot grow forever.
      const byArtist = new Map();
      for (const post of byId.values()) {
        if (!byArtist.has(post.artist)) byArtist.set(post.artist, []);
        byArtist.get(post.artist).push(post);
      }
      const trimmed = [];
      for (const list of byArtist.values()) {
        list.sort((a, b) => String(b.publishedAt || b.collectedAt).localeCompare(String(a.publishedAt || a.collectedAt)));
        trimmed.push(...list.slice(0, this.config.radar.maxPostsPerArtist));
      }
      return trimmed;
    });

    return { added, updated, total: this.posts().length };
  }

  /**
   * One scan pass. The manual file is read first because it always works, then
   * yt-dlp is asked for each watchlist entry that has a URL. Per-artist errors
   * are collected rather than thrown, so one dead link cannot abort the scan.
   */
  async scan({ manualFile = null, useYtDlp = true, limit = null } = {}) {
    const errors = [];
    const collected = [];

    const file = manualFile || path.join(this.config.paths.radar, "manual-posts.json");
    const manualPosts = manual.collect({ file, logger: this.logger });
    if (manualPosts.length > 0) collected.push(...manualPosts);

    if (useYtDlp) {
      const probe = await ytdlp.available({ binary: this.config.radar.ytdlpBinary || "yt-dlp" });
      if (!probe.ok) {
        errors.push({ artist: null, error: probe.error || "yt-dlp unavailable" });
      } else {
        for (const artist of this.watchlist()) {
          if (!artist.url) continue;
          const result = await ytdlp.collectArtist(artist, {
            limit: limit || this.config.radar.maxPostsPerArtist,
            binary: this.config.radar.ytdlpBinary || "yt-dlp",
          });
          if (result.error) errors.push({ artist: artist.name, error: result.error });
          collected.push(...result.posts);
        }
      }
    }

    const ingested = await this.ingest(collected);
    if (this.logger) {
      this.logger.info(
        `radar scan: ${ingested.added} new, ${ingested.updated} updated, ${errors.length} error(s)`
      );
    }
    return { ...ingested, collected: collected.length, errors, scannedAt: this.clock().toISOString() };
  }

  scored() {
    return outliers.findOutliers(this.posts(), {
      now: this.clock(),
      halfLifeDays: this.config.radar.recencyHalfLifeDays,
      outlierThreshold: this.config.radar.outlierThreshold,
      minSamplesPerArtist: this.config.radar.minSamplesPerArtist,
      robustZThreshold: this.config.radar.robustZThreshold,
    });
  }

  /** Winning structures, ranked, with the edit template that reproduces each. */
  ideas({ limit = 12 } = {}) {
    const ranked = outliers.rankIdeas(this.scored(), { limit, now: this.clock() });
    return ranked.map((post) => ({
      ...reverse.reverseEngineer(post),
      ideaScore: post.ideaScore,
      shareRate: post.shareRate,
      saveRate: post.saveRate,
      engagementRate: post.engagementRate,
      baselineViews: post.baselineViews,
      ageDays: post.ageDays,
    }));
  }

  summary() {
    const posts = this.posts();
    const scored = this.scored();
    return {
      artists: this.watchlist().length,
      posts: posts.length,
      winners: scored.filter((p) => p.isWinner).length,
      lastCollectedAt:
        posts.map((p) => p.collectedAt).sort((a, b) => String(a).localeCompare(String(b))).at(-1) || null,
    };
  }
}

module.exports = { Radar, normalisePost, DEFAULT_WATCHLIST, outliers, reverse, collectors: { manual, ytdlp } };
