"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Reads posts from a file the user maintains themselves - a hand-kept JSON or
 * JSONL export. This is the zero-dependency, zero-cost path and the one that
 * always works: no scraping, no API keys, no rate limits.
 */

function parse(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"))
    .map((line) => JSON.parse(line));
}

function collect({ file, logger = null } = {}) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const rows = parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    if (logger) logger.warn(`radar: could not read ${path.basename(file)}: ${err.message}`);
    return [];
  }
}

module.exports = { id: "manual", collect, parse };
