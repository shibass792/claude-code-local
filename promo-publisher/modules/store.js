const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Overridable so the test suite cannot clobber a real approval queue or index.
const OUTPUT_DIR = process.env.SHIBASS_OUTPUT_DIR
  ? path.resolve(process.env.SHIBASS_OUTPUT_DIR)
  : path.join(ROOT, 'output');

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

function sanitizeRelativePath(relativePath) {
  if (!relativePath || typeof relativePath !== 'string') {
    return null;
  }
  const segments = relativePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.');
  if (segments.some((part) => part === '..')) {
    return null;
  }
  if (!segments.every((part) => /^[A-Za-z0-9._-]+$/.test(part))) {
    return null;
  }
  return segments.join(path.sep);
}

function isPathUnderRoot(resolvedPath, rootDir) {
  const relative = path.relative(rootDir, resolvedPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

function resolveFromRoot(relativePath) {
  const safeRelative = sanitizeRelativePath(relativePath);
  if (!safeRelative) {
    return null;
  }
  const resolved = path.resolve(ROOT, safeRelative);
  if (!isPathUnderRoot(resolved, path.resolve(ROOT))) {
    return null;
  }
  return resolved;
}

module.exports = {
  ROOT,
  OUTPUT_DIR,
  PENDING_DB: path.join(OUTPUT_DIR, 'pending_campaigns.json'),
  RADAR_DB: path.join(OUTPUT_DIR, 'radar_feed.json'),
  PUBLISH_RESULTS: path.join(OUTPUT_DIR, 'publish_results.json'),
  WATCHLIST: path.join(ROOT, 'config', 'watchlist.json'),
  ensureDir,
  readJson,
  writeJson,
  sanitizeRelativePath,
  resolveFromRoot,
};
