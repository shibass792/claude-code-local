const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ROOT, OUTPUT_DIR, ensureDir, confineToRoots, confineToRoot, safeToken } = require('../store');
const { getLibrary, fileId, IMAGE_EXT, VIDEO_EXT, defaultRoots } = require('./library-index');
const { probeFfmpeg } = require('./ffmpeg-render');
const { FFMPEG_BIN } = require('../binaries');

const COVERS_DIR = path.join(ROOT, 'library', 'covers');
const THUMBS_DIR = path.join(OUTPUT_DIR, 'thumbs');

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stderr });
        return;
      }
      reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-400)}`));
    });
  });
}

function writeGradientBmp(filePath, width, height, fromRgb, toRgb) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelSize = rowSize * height;
  const buffer = Buffer.alloc(54 + pixelSize);
  buffer.write('BM', 0);
  buffer.writeUInt32LE(54 + pixelSize, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(pixelSize, 34);

  for (let y = 0; y < height; y++) {
    const tY = y / Math.max(height - 1, 1);
    for (let x = 0; x < width; x++) {
      const t = (x / Math.max(width - 1, 1) + tY) / 2;
      const i = 54 + y * rowSize + x * 3;
      buffer[i] = Math.round(fromRgb[2] + (toRgb[2] - fromRgb[2]) * t);
      buffer[i + 1] = Math.round(fromRgb[1] + (toRgb[1] - fromRgb[1]) * t);
      buffer[i + 2] = Math.round(fromRgb[0] + (toRgb[0] - fromRgb[0]) * t);
    }
  }

  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

function ensureDefaultCovers() {
  ensureDir(COVERS_DIR);
  const posters = [
    { name: 'ShiBass-studio.bmp', from: [99, 102, 241], to: [15, 17, 23] },
    { name: 'ShiBass-reels.bmp', from: [236, 72, 153], to: [49, 46, 129] },
    { name: 'ShiBass-player.bmp', from: [16, 185, 129], to: [15, 23, 42] },
    { name: 'ShiBass-radar.bmp', from: [245, 158, 11], to: [127, 29, 29] },
  ];

  return posters.map((poster) => {
    const filePath = path.join(COVERS_DIR, poster.name);
    if (!fs.existsSync(filePath)) {
      writeGradientBmp(filePath, 320, 400, poster.from, poster.to);
    }
    const stat = fs.statSync(filePath);
    return {
      id: fileId(filePath),
      name: poster.name,
      path: filePath,
      ext: '.bmp',
      kind: 'image',
      bytes: stat.size,
      mtime: stat.mtime.toISOString(),
      source: 'cover',
    };
  });
}

function thumbPathFor(id) {
  const token = safeToken(id);
  if (!token) {
    return null;
  }
  return path.join(THUMBS_DIR, `${token}.jpg`);
}

async function ensureVideoThumb(item) {
  const mediaPath = confineToRoots(item?.path, [ROOT, ...defaultRoots()]);
  if (!item || item.kind !== 'video' || !mediaPath || !fs.existsSync(mediaPath)) {
    return null;
  }

  ensureDir(THUMBS_DIR);
  const dest = thumbPathFor(item.id);
  if (!dest) {
    return null;
  }
  if (fs.existsSync(dest) && fs.statSync(dest).size > 32) {
    return dest;
  }

  const ffmpeg = await probeFfmpeg();
  if (!ffmpeg.live) {
    return null;
  }

  try {
    await runFfmpeg([
      '-y',
      '-ss',
      '0.4',
      '-i',
      mediaPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=540:-2,eq=brightness=0.12:saturation=1.2',
      dest,
    ]);
    return fs.existsSync(dest) ? dest : null;
  } catch {
    return null;
  }
}

function asGalleryItem(item, extra = {}) {
  const previewUrl =
    item.kind === 'image' ? `/api/library/file/${item.id}` : `/api/library/thumb/${item.id}`;
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    ext: item.ext,
    bytes: item.bytes,
    mtime: item.mtime,
    path: item.path,
    previewUrl,
    mediaUrl: `/api/library/file/${item.id}`,
    ...extra,
  };
}

function mergeUnique(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

async function buildGallery(library = getLibrary()) {
  const covers = ensureDefaultCovers();
  const indexed = (library.items ?? []).filter(
    (item) => IMAGE_EXT.has(item.ext) || VIDEO_EXT.has(item.ext) || item.kind === 'image' || item.kind === 'video',
  );
  const merged = mergeUnique([...covers, ...indexed]);

  const gallery = [];
  for (const item of merged) {
    if (item.kind === 'video') {
      const thumb = await ensureVideoThumb(item);
      gallery.push(
        asGalleryItem(item, {
          thumbPath: thumb,
          hasThumb: Boolean(thumb),
        }),
      );
      continue;
    }
    gallery.push(asGalleryItem(item, { hasThumb: true, source: item.source ?? 'library' }));
  }

  gallery.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
  return {
    live: true,
    generatedAt: new Date().toISOString(),
    count: gallery.length,
    images: gallery.filter((item) => item.kind === 'image').length,
    videos: gallery.filter((item) => item.kind === 'video').length,
    items: gallery,
  };
}

function getThumbFile(id) {
  const dest = confineToRoot(thumbPathFor(id), THUMBS_DIR);
  if (!dest || !fs.existsSync(dest)) {
    return null;
  }
  return dest;
}

module.exports = {
  COVERS_DIR,
  THUMBS_DIR,
  writeGradientBmp,
  ensureDefaultCovers,
  ensureVideoThumb,
  buildGallery,
  getThumbFile,
  thumbPathFor,
};
