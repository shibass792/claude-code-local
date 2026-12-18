const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ROOT, OUTPUT_DIR, ensureDir } = require('../store');
const { appendLog } = require('./creation-log');
const { runCommand } = require('./video-renderer');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);
const THUMB_DIR = path.join(OUTPUT_DIR, 'thumbs');
const INDEX_PATH = path.join(OUTPUT_DIR, 'gallery_index.json');

let lastIndex = { scannedAt: null, count: 0, items: [], roots: [] };

function makeId(filePath) {
  return crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 16);
}

function defaultRoots() {
  const extra = String(process.env.GALLERY_ROOTS ?? '')
    .split(/[;|]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  return [
    path.join(ROOT, 'media'),
    path.join(OUTPUT_DIR, 'renders'),
    path.join(OUTPUT_DIR, 'thumbs'),
    path.join(ROOT, 'assets'),
    ...extra,
  ];
}

function walkFiles(dir, files, depth, maxDepth) {
  if (depth > maxDepth || !fs.existsSync(dir)) {
    return;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, files, depth + 1, maxDepth);
      continue;
    }
    if (entry.isFile()) {
      files.push(full);
    }
  }
}

function findCoverForVideo(videoPath, files) {
  const base = videoPath.replace(path.extname(videoPath), '');
  return files.find((file) => {
    const ext = path.extname(file).toLowerCase();
    return IMAGE_EXTS.has(ext) && file.replace(path.extname(file), '') === base;
  });
}

async function extractPoster(videoPath, destPath) {
  ensureDir(path.dirname(destPath));
  await runCommand('ffmpeg', [
    '-y',
    '-ss',
    '0.4',
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-vf',
    'scale=540:-2',
    destPath,
  ]);
  return destPath;
}

function toPublicItem(item) {
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    ext: item.ext,
    bytes: item.bytes,
    mtime: item.mtime,
    src: `/api/gallery/file/${item.id}`,
    thumb: `/api/gallery/thumb/${item.id}`,
    relativePath: path.relative(ROOT, item.path).replace(/\\/g, '/'),
  };
}

async function scanGallery(roots = defaultRoots()) {
  const existing = new Set();
  const files = [];
  const resolvedRoots = roots
    .map((root) => path.resolve(root))
    .filter((root) => fs.existsSync(root) && !existing.has(root) && existing.add(root));

  for (const root of resolvedRoots) {
    walkFiles(root, files, 0, 5);
  }

  const mediaFiles = files.filter((file) => {
    const ext = path.extname(file).toLowerCase();
    return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext);
  });

  const items = [];
  for (const filePath of mediaFiles) {
    const ext = path.extname(filePath).toLowerCase();
    const stat = fs.statSync(filePath);
    const kind = VIDEO_EXTS.has(ext) ? 'video' : 'image';
    const id = makeId(filePath);
    const item = {
      id,
      name: path.basename(filePath),
      kind,
      ext,
      path: filePath,
      bytes: stat.size,
      mtime: stat.mtimeMs,
      thumbPath: filePath,
    };

    if (kind === 'video') {
      const cover = findCoverForVideo(filePath, mediaFiles);
      const poster = path.join(THUMB_DIR, `${id}.jpg`);
      if (cover) {
        item.thumbPath = cover;
      } else if (fs.existsSync(poster)) {
        item.thumbPath = poster;
      } else {
        try {
          await extractPoster(filePath, poster);
          item.thumbPath = poster;
        } catch (error) {
          item.thumbError = error.message;
          item.thumbPath = null;
        }
      }
    }

    items.push(item);
  }

  items.sort((a, b) => b.mtime - a.mtime);
  lastIndex = {
    scannedAt: new Date().toISOString(),
    count: items.length,
    imageCount: items.filter((item) => item.kind === 'image').length,
    videoCount: items.filter((item) => item.kind === 'video').length,
    roots: resolvedRoots,
    items,
  };
  ensureDir(OUTPUT_DIR);
  fs.writeFileSync(
    INDEX_PATH,
    JSON.stringify(
      {
        scannedAt: lastIndex.scannedAt,
        count: lastIndex.count,
        imageCount: lastIndex.imageCount,
        videoCount: lastIndex.videoCount,
        roots: lastIndex.roots,
        items: items.map(toPublicItem),
      },
      null,
      2,
    ),
    'utf-8',
  );

  appendLog({
    engine: 'gallery',
    event: items.length ? 'success' : 'empty',
    message: `Gallery indexed ${items.length} media files (${lastIndex.imageCount} images, ${lastIndex.videoCount} videos)`,
    data: { count: items.length, roots: resolvedRoots },
  });

  return getIndexOrEmpty();
}

function getIndexOrEmpty() {
  return {
    scannedAt: lastIndex.scannedAt,
    count: lastIndex.count,
    imageCount: lastIndex.imageCount ?? 0,
    videoCount: lastIndex.videoCount ?? 0,
    roots: lastIndex.roots,
    items: (lastIndex.items ?? []).map(toPublicItem),
  };
}

function getItemById(id) {
  return (lastIndex.items ?? []).find((item) => item.id === id) ?? null;
}

function getThumbPath(item) {
  if (item.thumbPath && fs.existsSync(item.thumbPath)) {
    return item.thumbPath;
  }
  return item.path;
}

module.exports = {
  IMAGE_EXTS,
  VIDEO_EXTS,
  THUMB_DIR,
  defaultRoots,
  scanGallery,
  getIndexOrEmpty,
  getItemById,
  getThumbPath,
  toPublicItem,
};
