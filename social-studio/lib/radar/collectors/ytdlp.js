"use strict";

const { spawn } = require("child_process");

/**
 * Pulls public post metadata with yt-dlp. Free, local, and only ever touches
 * pages the user explicitly put on their own watchlist.
 *
 * yt-dlp is optional: when it is missing the collector reports that clearly and
 * the radar carries on with whatever the manual collector supplied.
 */

const DEFAULT_LIMIT = 30;

function runYtDlp(args, { binary = "yt-dlp", timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, error: err.message, stdout: "" });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, error: `yt-dlp timed out after ${timeoutMs}ms`, stdout });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-8000);
    });
    child.on("error", (err) =>
      finish({
        ok: false,
        error:
          err.code === "ENOENT"
            ? "yt-dlp is not installed or not on PATH"
            : err.message,
        stdout,
      })
    );
    child.on("close", (code) =>
      finish({ ok: code === 0, error: code === 0 ? null : stderr.trim().split("\n").pop(), stdout })
    );
  });
}

function toIsoDate(uploadDate) {
  // yt-dlp reports YYYYMMDD.
  const match = String(uploadDate || "").match(/^(\d{4})(\d{2})(\d{2})$/);
  return match ? `${match[1]}-${match[2]}-${match[3]}T12:00:00.000Z` : null;
}

function normaliseEntry(entry, artist) {
  if (!entry || !entry.id) return null;
  return {
    id: `${artist.handle}:${entry.id}`,
    artist: artist.name,
    handle: artist.handle,
    platform: artist.platform || "youtube",
    url: entry.webpage_url || entry.url || null,
    title: entry.title || "",
    caption: entry.description || "",
    views: Number(entry.view_count) || 0,
    likes: Number(entry.like_count) || 0,
    comments: Number(entry.comment_count) || 0,
    shares: Number(entry.repost_count) || 0,
    saves: 0,
    durationSeconds: Number(entry.duration) || null,
    publishedAt: toIsoDate(entry.upload_date) || entry.timestamp
      ? toIsoDate(entry.upload_date) || new Date(Number(entry.timestamp) * 1000).toISOString()
      : null,
    collectedAt: new Date().toISOString(),
    collector: "yt-dlp",
  };
}

async function collectArtist(artist, { limit = DEFAULT_LIMIT, binary = "yt-dlp", runner = runYtDlp } = {}) {
  if (!artist || !artist.url) {
    return { posts: [], error: `${artist?.name || "artist"} has no watchlist URL` };
  }

  const result = await runner(
    [
      "--dump-json",
      "--flat-playlist",
      "--no-warnings",
      "--playlist-end",
      String(limit),
      artist.url,
    ],
    { binary }
  );

  const posts = [];
  for (const line of String(result.stdout || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const normalised = normaliseEntry(JSON.parse(line), artist);
      if (normalised) posts.push(normalised);
    } catch {
      // A single unparsable line should not lose the rest of the scan.
    }
  }

  if (posts.length === 0 && !result.ok) return { posts, error: result.error || "yt-dlp returned nothing" };
  return { posts, error: null };
}

async function available({ binary = "yt-dlp", runner = runYtDlp } = {}) {
  const result = await runner(["--version"], { binary, timeoutMs: 15000 });
  return { ok: result.ok, version: result.ok ? String(result.stdout).trim() : null, error: result.error };
}

module.exports = { id: "yt-dlp", collectArtist, available, normaliseEntry, toIsoDate, runYtDlp };
