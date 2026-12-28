"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const PROJECT_DIR = path.resolve(__dirname, "..");

// Drives the Windows studio machine actually uses, in preference order.
const KNOWN_HOMES = [
  "F:\\shibass-ai\\promo-publisher",
  "H:\\shibass-ai\\promo-publisher",
  "D:\\shibass-ai\\promo-publisher",
];

function resolveHome() {
  if (process.env.SOCIAL_STUDIO_HOME) {
    return path.resolve(process.env.SOCIAL_STUDIO_HOME);
  }
  if (process.platform === "win32") {
    for (const candidate of KNOWN_HOMES) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return path.join(os.homedir(), "ShiBassSocialStudio");
  }
  return path.join(PROJECT_DIR, "data");
}

const DEFAULTS = {
  // Nothing reaches a social network until a human presses approve in the app.
  approval: {
    requirePreviewWatched: true,
    // Fraction of the clip that must actually play before approve unlocks.
    minWatchedFraction: 0.9,
    requireAtLeastOnePlatform: true,
  },

  render: {
    // Probed at runtime; first available wins. NVENC keeps renders at seconds.
    encoderPreference: ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"],
    crf: 20,
    nvencCq: 23,
    preset: "medium",
    audioBitrate: "192k",
    fps: 30,
    formats: {
      reel: { width: 1080, height: 1920, label: "Reels / TikTok / Shorts (9:16)" },
      feed: { width: 1080, height: 1080, label: "Feed (1:1)" },
      landscape: { width: 1920, height: 1080, label: "YouTube / Facebook (16:9)" },
    },
  },

  audio: {
    // Analysis envelope: mono, low rate, enough for onsets and drops.
    analysisSampleRate: 8000,
    envelopeHopMs: 10,
    bpmRange: [80, 200],
    // A drop is the biggest sustained energy jump after a quiet build-up.
    dropMinPositionFraction: 0.08,
  },

  creative: {
    ollamaUrl: "http://127.0.0.1:11434",
    model: "myllama",
    timeoutMs: 45000,
    // Offline fallback is deterministic, so the app never blocks on a model.
    allowOfflineFallback: true,
    genre: "psytrance",
    languages: ["he", "en"],
  },

  radar: {
    watchlistFile: "radar/watchlist.json",
    postsFile: "radar/posts.json",
    // views / median(views of that artist) — 2.5x means the algorithm pushed it.
    outlierThreshold: 2.5,
    minSamplesPerArtist: 5,
    robustZThreshold: 3,
    recencyHalfLifeDays: 45,
    maxPostsPerArtist: 60,
  },

  publish: {
    // draft = lands in the TikTok inbox so trending sounds can be added there.
    tiktokMode: "draft",
    dryRun: false,
    metaApiVersion: "v21.0",
    statusPollIntervalMs: 5000,
    statusPollTimeoutMs: 300000,
    resultsFile: "publish_results.json",
  },

  tunnel: {
    // Meta pulls the file over HTTPS, so a short-lived tunnel is opened per publish.
    provider: "cloudflared",
    binary: "cloudflared",
    localPort: 0,
    startTimeoutMs: 45000,
    maxLifetimeMs: 900000,
  },

  schedule: {
    // Israel evening prime time for electronic music audiences.
    peakHours: [19, 20, 21],
    timezoneOffsetMinutes: null,
    cadencePerDay: { instagram: 1, tiktok: 2, facebook: 1, youtube: 1 },
  },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Deep merge that returns fully independent data.
 *
 * A shallow copy of the base would leave nested objects shared with DEFAULTS,
 * so anything that tweaked config.radar at runtime would silently rewrite the
 * defaults for every later load() in the process.
 */
function deepMerge(base, override) {
  const out = isPlainObject(base) || Array.isArray(base) ? structuredClone(base) : base;
  for (const [key, value] of Object.entries(override || {})) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else if (value !== undefined) {
      out[key] = isPlainObject(value) || Array.isArray(value) ? structuredClone(value) : value;
    }
  }
  return out;
}

/** Frozen so an accidental write fails loudly instead of corrupting defaults. */
function deepFreeze(value) {
  if (isPlainObject(value) || Array.isArray(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

function readOverrides(home) {
  const file = path.join(home, "config.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    process.emitWarning(`social-studio: ignoring invalid ${file}: ${err.message}`);
    return {};
  }
}

function load(overrides = {}) {
  const home = overrides.home ? path.resolve(overrides.home) : resolveHome();
  const merged = deepMerge(deepMerge(DEFAULTS, readOverrides(home)), overrides);

  const paths = {
    project: PROJECT_DIR,
    home,
    config: path.join(home, "config"),
    campaigns: path.join(home, "campaigns"),
    output: path.join(home, "output"),
    radar: path.join(home, "radar"),
    logs: path.join(home, "logs"),
    tmp: path.join(home, ".tmp"),
    assets: path.join(home, "assets"),
    inbox: path.join(home, "inbox"),
  };

  return {
    ...merged,
    paths,
    ffmpeg: {
      ffmpeg: process.env.FFMPEG_PATH || "ffmpeg",
      ffprobe: process.env.FFPROBE_PATH || "ffprobe",
      ...(merged.ffmpeg || {}),
    },
  };
}

function ensureDirs(config) {
  for (const dir of Object.values(config.paths)) {
    if (dir === config.paths.project) continue;
    fs.mkdirSync(dir, { recursive: true });
  }
  return config;
}

deepFreeze(DEFAULTS);

module.exports = { load, ensureDirs, deepMerge, deepFreeze, DEFAULTS, PROJECT_DIR };
