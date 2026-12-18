const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT, 'output');

/** Default inbox used by scripts/import-social-inbox.js when env is unset. */
const DEFAULT_SOCIAL_INBOX = 'H:\\shibass-ai\\10_OUTPUTS\\social';

function isInside(root, candidate) {
  const base = path.resolve(String(root));
  const resolved = path.resolve(String(candidate));
  return resolved === base || resolved.startsWith(`${base}${path.sep}`);
}

function confineToRoots(candidate, roots = [ROOT]) {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0')) {
    return null;
  }
  const resolved = path.resolve(candidate);
  for (const root of roots) {
    if (isInside(root, resolved)) {
      return resolved;
    }
  }
  return null;
}

function confineToRoot(candidate, root = ROOT) {
  return confineToRoots(candidate, [root]);
}

function inboxRoots() {
  const configured = process.env.SHIBASS_SOCIAL_INBOX
    ? path.resolve(process.env.SHIBASS_SOCIAL_INBOX)
    : path.resolve(DEFAULT_SOCIAL_INBOX);
  return [configured];
}

function mediaRoots() {
  return [ROOT, ...inboxRoots()];
}

function safeToken(value, max = 80) {
  const text = String(value ?? '');
  if (text.length === 0 || text.length > max) {
    return null;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(text)) {
    return null;
  }
  return text;
}

function safeExternalUrl(raw) {
  try {
    const parsed = new URL(String(raw));
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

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

function resolveFromRoot(relativePath) {
  if (!relativePath || typeof relativePath !== 'string') {
    return null;
  }

  const resolved = path.isAbsolute(relativePath)
    ? path.normalize(relativePath)
    : path.resolve(ROOT, relativePath);

  // App-tree paths plus social inbox absolutes from import-social-inbox.js.
  // Everything else (e.g. ../../config/.env) stays blocked.
  return confineToRoots(resolved, mediaRoots());
}

module.exports = {
  ROOT,
  OUTPUT_DIR,
  DEFAULT_SOCIAL_INBOX,
  PENDING_DB: path.join(OUTPUT_DIR, 'pending_campaigns.json'),
  RADAR_DB: path.join(OUTPUT_DIR, 'radar_feed.json'),
  PUBLISH_RESULTS: path.join(OUTPUT_DIR, 'publish_results.json'),
  CREATION_LOG: path.join(OUTPUT_DIR, 'creation_log.json'),
  LIBRARY_DB: path.join(OUTPUT_DIR, 'library_index.json'),
  WATCHLIST: path.join(ROOT, 'config', 'watchlist.json'),
  ensureDir,
  readJson,
  writeJson,
  resolveFromRoot,
  isInside,
  confineToRoot,
  confineToRoots,
  inboxRoots,
  mediaRoots,
  safeToken,
  safeExternalUrl,
};
