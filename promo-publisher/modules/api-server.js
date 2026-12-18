const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { ROOT, confineToRoot, confineToRoots, safeToken } = require('./store');
const { defaultRoots } = require('./engines/library-index');
const { readLog, getFormattedLog, clearLog, appendLog } = require('./creation-log');
const { generateViralHooks, probeOllama } = require('./engines/ollama-hooks');
const { renderVerticalReel, probeFfmpeg } = require('./engines/ffmpeg-render');
const { probeInstagram } = require('./engines/instagram-graph');
const { scanLibrary, getLibrary, getLibraryItem } = require('./engines/library-index');
const { buildGallery, ensureVideoThumb, getThumbFile, ensureDefaultCovers } = require('./engines/gallery');
const { enrichQueueWithFilmstrips, getFilmstripFramePath, filmstripForCampaign } = require('./engines/filmstrip');
const { getDeskSnapshot } = require('./desk-panel');
const radar = require('./radar');
const approval = require('./approval-publisher');

const DEFAULT_PORT = Number(process.env.SHIBASS_STUDIO_API_PORT ?? 17891);
const UI_DIR = path.join(ROOT, 'ui');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, url) {
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const filePath = confineToRoot(path.join(UI_DIR, relative), UI_DIR);
  if (!filePath) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function streamFile(res, filePath, downloadName) {
  const safePath = confineToRoots(filePath, [ROOT, ...defaultRoots()]);
  if (!safePath || !fs.existsSync(safePath)) {
    sendJson(res, 404, { error: 'File not found' });
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  const name = safeToken(path.parse(downloadName ?? path.basename(safePath)).name);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Disposition': `inline; filename="${name ?? 'media'}${ext}"`,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(safePath).pipe(res);
}

function streamLibraryFile(res, id) {
  const itemId = safeToken(id);
  if (!itemId) {
    sendJson(res, 404, { error: 'Library item not found' });
    return;
  }
  const covers = ensureDefaultCovers();
  const cover = covers.find((item) => item.id === itemId);
  const item = cover ?? getLibraryItem(itemId);
  if (!item || !fs.existsSync(item.path)) {
    sendJson(res, 404, { error: 'Library item not found' });
    return;
  }
  streamFile(res, item.path, item.name);
}

async function streamLibraryThumb(res, id) {
  const itemId = safeToken(id);
  if (!itemId) {
    sendJson(res, 404, { error: 'Library item not found' });
    return;
  }
  const covers = ensureDefaultCovers();
  const item = covers.find((entry) => entry.id === itemId) ?? getLibraryItem(itemId);
  if (!item) {
    sendJson(res, 404, { error: 'Library item not found' });
    return;
  }
  if (item.kind === 'image') {
    streamFile(res, item.path, item.name);
    return;
  }
  const existing = getThumbFile(id);
  if (existing) {
    streamFile(res, existing, `${itemId}.jpg`);
    return;
  }
  const generated = await ensureVideoThumb(item);
  if (!generated) {
    sendJson(res, 404, { error: 'Thumbnail not available' });
    return;
  }
  streamFile(res, generated, `${itemId}.jpg`);
}

function serveOutput(res, url) {
  const outputRoot = path.join(ROOT, 'output');
  const relative = url.pathname.replace(/^\/+/, '');
  const filePath = confineToRoot(path.join(ROOT, relative), outputRoot);
  if (!filePath) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false;
  }
  streamFile(res, filePath);
  return true;
}

async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, await approval.getConnectionHealth());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/desk') {
    sendJson(res, 200, await getDeskSnapshot());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/gallery') {
    sendJson(res, 200, await buildGallery());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/pending') {
    sendJson(res, 200, await enrichQueueWithFilmstrips(approval.getPendingQueue()));
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/filmstrip/')) {
    const parts = url.pathname.split('/').filter(Boolean);
    const campaignId = safeToken(decodeURIComponent(parts[2] ?? ''));
    if (!campaignId) {
      sendJson(res, 400, { error: 'Invalid campaign id' });
      return;
    }
    if (parts[3] === 'frame') {
      const filePath = getFilmstripFramePath(campaignId, parts[4]);
      if (!filePath) {
        sendJson(res, 404, { error: 'Filmstrip frame not found' });
        return;
      }
      streamFile(res, filePath, `frame-${parts[4]}.jpg`);
      return;
    }
    const queue = approval.getPendingQueue();
    const campaign = queue.find((item) => item.id === campaignId);
    if (!campaign) {
      sendJson(res, 404, { error: 'Campaign not found' });
      return;
    }
    sendJson(res, 200, await filmstripForCampaign(campaign));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/history') {
    sendJson(res, 200, approval.getPublishHistory());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/log') {
    sendJson(res, 200, { entries: readLog(), text: getFormattedLog() });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/log/clear') {
    sendJson(res, 200, clearLog());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/instagram/health') {
    sendJson(res, 200, await probeInstagram());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/ollama/health') {
    sendJson(res, 200, await probeOllama());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/ffmpeg/health') {
    sendJson(res, 200, await probeFfmpeg());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/library') {
    sendJson(res, 200, getLibrary());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/library/scan') {
    ensureDefaultCovers();
    sendJson(res, 200, scanLibrary());
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/library/file/')) {
    streamLibraryFile(res, safeToken(url.pathname.split('/').pop()));
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/library/thumb/')) {
    await streamLibraryThumb(res, safeToken(url.pathname.split('/').pop()));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/hooks') {
    const body = await readBody(req);
    sendJson(res, 200, await generateViralHooks(body));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/render') {
    const body = await readBody(req);
    const audioPath = confineToRoots(body.audioPath, [ROOT, ...defaultRoots()]);
    if (!audioPath) {
      sendJson(res, 400, { error: 'Audio path is not allowed' });
      return;
    }
    const rendered = await renderVerticalReel({
      audioPath,
      hook: body.hook,
      title: body.title,
    });
    const campaign = approval.enqueueRenderedCampaign({
      id: `camp_${Date.now()}`,
      title: body.title || path.basename(audioPath),
      videoPath: rendered.relativePath,
      duration: 'render',
      captionHe: body.captionHe ?? '',
      captionEn: body.hook ?? '',
      hashtags: body.hashtags ?? '#Psytrance #ShiBass',
    });
    sendJson(res, 200, { ...rendered, campaign });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/radar/scan') {
    sendJson(res, 200, await radar.scanWatchlist());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/radar') {
    sendJson(res, 200, await radar.getTopTrendingContent());
    return;
  }

  sendJson(res, 404, { error: `Unknown route ${req.method} ${url.pathname}` });
}

function createStudioApiServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (url.pathname.startsWith('/output/') && serveOutput(res, url)) {
        return;
      }
      if (!serveStatic(req, res, url)) {
        sendJson(res, 404, { error: 'Not found' });
      }
    } catch (error) {
      appendLog('error', 'api', error.message);
      sendJson(res, 500, { error: error.message });
    }
  });
}

function startStudioApiServer(port = DEFAULT_PORT) {
  const server = createStudioApiServer();
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    // Bind loopback only — this API serves local media and drive renders with
    // no auth. Listening on 0.0.0.0 would expose the studio to the LAN.
    server.listen(port, '127.0.0.1', () => {
      appendLog('success', 'api', `Studio API listening on http://127.0.0.1:${port}`);
      resolve({ server, port, url: `http://127.0.0.1:${port}` });
    });
  });
}

if (require.main === module) {
  startStudioApiServer().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_PORT,
  createStudioApiServer,
  startStudioApiServer,
};
