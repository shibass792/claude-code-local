const fs = require('fs');
const nodePath = require('path');
const { ROOT, OUTPUT_DIR, ensureDir, readJson, writeJson } = require('../store');
const { appendLog } = require('./creation-log');
const gallery = require('./gallery');
const renderer = require('./video-renderer');
const player = require('./universal-player');
const approvalEngine = require('../approval-publisher');

const SEEN_PATH = nodePath.join(OUTPUT_DIR, 'inbox_seen.json');
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.ogg', '.m4a']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv']);
const IMAGE_EXTS = gallery.IMAGE_EXTS;

let watchers = [];
let pollTimer = null;
let running = false;
let busy = false;
let lastEvent = null;
let watchedRoots = [];
const pendingPaths = new Set();

function splitEnvFolders(value) {
  return String(value ?? '')
    .split(/[;|,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function defaultInboxRoots() {
  const fromEnv = [
    process.env.SHIBASS_SOCIAL_INBOX,
    process.env.SOCIAL_INBOX,
    ...splitEnvFolders(process.env.GALLERY_ROOTS),
  ].filter(Boolean);
  const fallback = process.platform === 'win32'
    ? 'H:\\shibass-ai\\10_OUTPUTS\\social'
    : nodePath.join(ROOT, 'media', 'social-inbox');
  return [
    ...fromEnv,
    fallback,
    nodePath.join(ROOT, 'media'),
  ];
}

function loadSeen() {
  return readJson(SEEN_PATH, {});
}

function saveSeen(seen) {
  writeJson(SEEN_PATH, seen);
}

function fingerprint(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return null;
  }
}

function classify(filePath) {
  const ext = nodePath.extname(filePath).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    return 'image';
  }
  if (AUDIO_EXTS.has(ext)) {
    return 'audio';
  }
  if (VIDEO_EXTS.has(ext)) {
    return 'video';
  }
  return null;
}

function isIgnoredName(name) {
  return name.startsWith('.') || name.endsWith('.tmp') || name.endsWith('.crdownload') || name.endsWith('.part');
}

function listMediaFiles(roots) {
  const files = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) {
      continue;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || isIgnoredName(entry.name)) {
        continue;
      }
      const full = nodePath.join(root, entry.name);
      if (classify(full)) {
        files.push(full);
      }
    }
  }
  return files;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntilStable(filePath, attempts = 4, delayMs = 250) {
  let last = fingerprint(filePath);
  for (let i = 0; i < attempts; i += 1) {
    await wait(delayMs);
    const next = fingerprint(filePath);
    if (next && next === last) {
      return true;
    }
    last = next;
  }
  return Boolean(fingerprint(filePath));
}

function recordEvent(event) {
  lastEvent = { ...event, at: new Date().toISOString() };
  appendLog({
    engine: 'inbox',
    event: event.ok === false ? 'failed' : event.action,
    level: event.ok === false ? 'error' : 'info',
    message: event.message,
    data: { path: event.path, kind: event.kind },
  });
}

async function processFile(filePath, options = {}) {
  const abs = nodePath.resolve(filePath);
  const kind = classify(abs);
  if (!kind) {
    return { ok: false, skipped: true, reason: 'unsupported' };
  }
  if (!fs.existsSync(abs)) {
    return { ok: false, skipped: true, reason: 'missing' };
  }

  const seen = loadSeen();
  const print = fingerprint(abs);
  if (!options.force && seen[abs] === print) {
    return { ok: true, skipped: true, reason: 'seen' };
  }

  if (!options.skipStable) {
    await waitUntilStable(abs);
  }

  let result = { ok: true, kind, path: abs, action: kind };

  try {
    if (kind === 'image') {
      await gallery.scanGallery([...watchedRoots, nodePath.dirname(abs), nodePath.join(OUTPUT_DIR, 'renders')]);
      result.action = 'gallery';
      result.message = `Cover indexed ${nodePath.basename(abs)}`;
    } else if (kind === 'audio') {
      const hook = nodePath.basename(abs, nodePath.extname(abs));
      const render = await renderer.renderVerticalReel({
        hook,
        audioPath: abs,
        durationSeconds: 8,
      });
      if (!render.ok) {
        throw new Error(render.error ?? 'render failed');
      }
      approvalEngine.enqueueRenderedCampaign(render);
      await gallery.scanGallery([...watchedRoots, nodePath.join(OUTPUT_DIR, 'renders')]);
      player.scanLibrary([nodePath.dirname(abs)]);
      result.action = 'render';
      result.campaignId = `camp_${render.id}`;
      result.videoPath = render.relativePath;
      result.message = `Rendered and queued ${hook}`;
    } else {
      const campaign = approvalEngine.enqueueVideoFile(abs);
      await gallery.scanGallery([...watchedRoots, nodePath.dirname(abs), nodePath.join(OUTPUT_DIR, 'renders')]);
      result.action = 'enqueue';
      result.campaignId = campaign?.id;
      result.videoPath = campaign?.videoPath;
      result.message = `Queued video ${nodePath.basename(abs)}`;
    }
  } catch (error) {
    result = {
      ok: false,
      kind,
      path: abs,
      action: kind,
      message: error.message,
    };
  }

  if (result.ok) {
    const latest = loadSeen();
    latest[abs] = fingerprint(abs);
    saveSeen(latest);
  }
  recordEvent(result);
  return result;
}

function markExistingSeen(roots) {
  const seen = loadSeen();
  for (const filePath of listMediaFiles(roots)) {
    const print = fingerprint(filePath);
    if (print && !seen[filePath]) {
      seen[filePath] = print;
    }
  }
  saveSeen(seen);
}

async function ingestNewFiles(roots = watchedRoots) {
  const scanRoots = roots?.length ? roots : watchedRoots.length ? watchedRoots : defaultInboxRoots();
  const seen = loadSeen();
  const results = [];
  for (const filePath of listMediaFiles(scanRoots)) {
    if (seen[filePath] === fingerprint(filePath)) {
      continue;
    }
    results.push(await processFile(filePath, { skipStable: true }));
  }
  return results;
}

function enqueueWatch(filePath) {
  if (!classify(filePath) || isIgnoredName(nodePath.basename(filePath))) {
    return;
  }
  pendingPaths.add(nodePath.resolve(filePath));
}

async function flushQueue() {
  if (busy || pendingPaths.size === 0) {
    return;
  }
  busy = true;
  const batch = [...pendingPaths];
  pendingPaths.clear();
  try {
    for (const filePath of batch) {
      await processFile(filePath);
    }
  } finally {
    busy = false;
    if (pendingPaths.size) {
      setTimeout(() => {
        flushQueue().catch(() => {});
      }, 50);
    }
  }
}

function startWatcher(options = {}) {
  stopWatcher();
  watchedRoots = (options.roots ?? defaultInboxRoots())
    .map((root) => nodePath.resolve(root))
    .filter((root, index, all) => all.indexOf(root) === index);

  for (const root of watchedRoots) {
    ensureDir(root);
  }

  if (options.markExisting !== false) {
    markExistingSeen(watchedRoots);
  }

  const pollMs = Number(options.pollMs ?? process.env.INBOX_POLL_MS ?? 4000);

  for (const root of watchedRoots) {
    try {
      const watcher = fs.watch(root, { persistent: true }, (_event, filename) => {
        if (!filename) {
          return;
        }
        enqueueWatch(nodePath.join(root, filename.toString()));
        setTimeout(() => {
          flushQueue().catch((error) => recordEvent({ ok: false, action: 'watch', message: error.message }));
        }, 400);
      });
      watcher.on('error', (error) => {
        recordEvent({ ok: false, action: 'watch', message: error.message, path: root });
      });
      watchers.push(watcher);
    } catch (error) {
      recordEvent({ ok: false, action: 'watch', message: error.message, path: root });
    }
  }

  pollTimer = setInterval(() => {
    for (const filePath of listMediaFiles(watchedRoots)) {
      const seen = loadSeen();
      if (seen[filePath] !== fingerprint(filePath)) {
        enqueueWatch(filePath);
      }
    }
    flushQueue().catch(() => {});
  }, pollMs);
  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }

  running = true;
  recordEvent({
    ok: true,
    action: 'start',
    message: `Watching ${watchedRoots.length} inbox folder(s)`,
    path: watchedRoots[0],
    kind: 'watch',
  });
  return getStatus();
}

function stopWatcher() {
  for (const watcher of watchers) {
    watcher.close();
  }
  watchers = [];
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  running = false;
  return getStatus();
}

function getStatus() {
  return {
    running,
    busy,
    roots: watchedRoots,
    queued: pendingPaths.size,
    lastEvent,
    seen: Object.keys(loadSeen()).length,
  };
}

module.exports = {
  AUDIO_EXTS,
  VIDEO_EXTS,
  SEEN_PATH,
  defaultInboxRoots,
  classify,
  processFile,
  ingestNewFiles,
  startWatcher,
  stopWatcher,
  getStatus,
  markExistingSeen,
};
