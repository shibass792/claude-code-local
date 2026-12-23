const fs = require('node:fs');
const path = require('node:path');
const { OUTPUT_DIR, ROOT, sanitizeRelativePath } = require('./store');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Only real video containers — blocks tunnel/publish of .env / source / configs. */
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

function allowedMediaRoots() {
  const roots = [path.resolve(ROOT), path.resolve(OUTPUT_DIR)];
  const shibassRoot = process.env.SHIBASS_ROOT;
  if (shibassRoot && typeof shibassRoot === 'string') {
    roots.push(path.resolve(shibassRoot));
    roots.push(path.resolve(shibassRoot, '10_OUTPUTS'));
  }
  return [...new Set(roots)];
}

function isPathUnderRoot(resolvedPath, rootDir) {
  const relative = path.relative(rootDir, resolvedPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

function realpathOrNull(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

function isAllowedVideoFile(realPath) {
  if (!realPath || !VIDEO_EXTENSIONS.has(path.extname(realPath).toLowerCase())) {
    return false;
  }
  try {
    return fs.statSync(realPath).isFile();
  } catch {
    return false;
  }
}

function containedRealVideo(candidatePath, roots = allowedMediaRoots()) {
  const realFile = realpathOrNull(candidatePath);
  if (!realFile || !isAllowedVideoFile(realFile)) {
    return null;
  }
  const allowed = roots.map((root) => realpathOrNull(root)).filter(Boolean);
  if (!allowed.some((root) => isPathUnderRoot(realFile, root) || realFile === root)) {
    return null;
  }
  return realFile;
}

/**
 * Resolve a campaign video path for the public publish tunnel.
 * Lexical sanitize alone is not enough: existsSync follows symlinks while
 * returning the link path, so a renders/*.mp4 → config/.env link would be
 * served as video/mp4 to Cloudflare/Meta/TikTok. Realpath + video extension
 * close that hole.
 */
function resolveTrustedRelativeVideoPath(relativeVideoPath) {
  const safeRelative = sanitizeRelativePath(relativeVideoPath);
  if (!safeRelative) {
    throw new Error('Invalid media path');
  }
  const roots = allowedMediaRoots();
  for (const root of roots) {
    const resolved = path.resolve(root, safeRelative);
    if (!isPathUnderRoot(resolved, root)) {
      continue;
    }
    const contained = containedRealVideo(resolved, roots);
    if (contained) {
      return contained;
    }
  }
  throw new Error('Media file not found under allowed directories');
}

function resolveTrustedVideoFile(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) {
    throw new Error('Invalid media path');
  }
  if (path.isAbsolute(filePath)) {
    const contained = containedRealVideo(filePath);
    if (!contained) {
      throw new Error('Media file not found under allowed directories');
    }
    return contained;
  }
  return resolveTrustedRelativeVideoPath(filePath);
}

function assertLoopbackHttpUrl(localUrl) {
  let parsed;
  try {
    parsed = new URL(localUrl);
  } catch {
    throw new Error('Invalid tunnel URL');
  }
  if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('Tunnel URL must use http on 127.0.0.1 or localhost');
  }
  // "/" (no file) or a single percent-encoded filename segment — no extra slashes.
  if (!/^\/(?:[A-Za-z0-9._%-]+)?$/.test(parsed.pathname)) {
    throw new Error('Invalid tunnel URL path');
  }
  return parsed.toString();
}

const PERMITTED_EXTERNAL_HOSTS = [
  'instagram.com',
  'facebook.com',
  'fb.watch',
  'tiktok.com',
  'youtube.com',
  'youtu.be',
];

function permittedExternalHost(hostname) {
  let host = String(hostname || '').toLowerCase();
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  for (const suffix of PERMITTED_EXTERNAL_HOSTS) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      return host;
    }
  }
  return null;
}

/**
 * Rebuild an https permalink from an allowlisted host. The returned string is
 * not the caller's input: only the parsed host, path and query are kept.
 */
function toPermittedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }
  const host = permittedExternalHost(parsed.hostname);
  if (!host) {
    return null;
  }
  if (parsed.pathname.includes('\\') || parsed.pathname.includes('\0')) {
    return null;
  }
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;
  if (!pathAndQuery.startsWith('/')) {
    return null;
  }
  return `https://${host}${pathAndQuery}`;
}

function assertAllowedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return true;
  }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return true;
  }
  return false;
}

module.exports = {
  VIDEO_EXTENSIONS,
  resolveTrustedRelativeVideoPath,
  resolveTrustedVideoFile,
  assertLoopbackHttpUrl,
  assertAllowedExternalUrl,
  toPermittedExternalUrl,
};