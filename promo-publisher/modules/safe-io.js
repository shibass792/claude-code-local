const path = require('path');
const { OUTPUT_DIR, ROOT } = require('./store');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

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
  if (relative === '') {
    return false;
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveTrustedMediaPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('Invalid media path');
  }
  const resolved = path.resolve(filePath);
  const permitted = allowedMediaRoots().some((root) => isPathUnderRoot(resolved, root));
  if (!permitted) {
    throw new Error('Media path is outside allowed directories');
  }
  return resolved;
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
  if (!/^\/[A-Za-z0-9._-]+$/.test(parsed.pathname)) {
    throw new Error('Invalid tunnel URL path');
  }
  return parsed.toString();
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
  resolveTrustedMediaPath,
  assertLoopbackHttpUrl,
  assertAllowedExternalUrl,
};