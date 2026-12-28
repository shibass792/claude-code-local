'use strict';

const fs = require('fs');
const path = require('path');

function isUnderRoot(absolute, root) {
  const base = path.resolve(root);
  return absolute === base || absolute.startsWith(base + path.sep);
}

function sanitizeUnderRoots(candidate, roots) {
  if (!candidate || typeof candidate !== 'string' || candidate.includes('\0')) {
    return null;
  }
  const absolute = path.resolve(path.normalize(candidate));
  const list = (roots || []).filter(Boolean);
  const ok = list.some((root) => isUnderRoot(absolute, root));
  return ok ? absolute : null;
}

function statIfFile(absolute) {
  if (!absolute || typeof absolute !== 'string' || absolute.includes('\0')) {
    return null;
  }
  try {
    const st = fs.statSync(absolute);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function statIfDir(absolute) {
  if (!absolute || typeof absolute !== 'string' || absolute.includes('\0')) {
    return null;
  }
  try {
    const st = fs.statSync(absolute);
    return st.isDirectory() ? st : null;
  } catch {
    return null;
  }
}

function isSafeSpawnArg(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

function assertLoopbackHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    return null;
  }
  const host = parsed.hostname;
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (parsed.protocol !== 'http:' || !loopback) {
    return null;
  }
  return parsed.toString();
}

function assertBrowserUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  return parsed.toString();
}

module.exports = {
  isUnderRoot,
  sanitizeUnderRoots,
  statIfFile,
  statIfDir,
  isSafeSpawnArg,
  assertLoopbackHttpUrl,
  assertBrowserUrl,
};
