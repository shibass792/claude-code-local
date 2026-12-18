const fs = require('fs');
const http = require('http');
const path = require('path');
const { ROOT } = require('../store');
const approvalEngine = require('../approval-publisher');
const radar = require('../radar');
const creationLog = require('./creation-log');
const gallery = require('./gallery');
const player = require('./universal-player');
const instagram = require('./instagram-engine');
const renderer = require('./video-renderer');
const reelhook = require('./reelhook');
const inbox = require('./inbox-watcher');
const desktopShortcut = require('./desktop-shortcut');

const PORTS_FILE = path.join(ROOT, '..', 'scripts', 'config', 'shibass-ports.json');
const REGISTRY_FILE = path.join(ROOT, '..', 'scripts', 'config', 'shibass-service-registry.json');

function readJsonFile(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function flattenPorts(ports) {
  const services = [
    {
      id: 'social-studio-api',
      name: 'Social Studio Engines API',
      nameHe: 'מנועי הסטודיו החברתי',
      port: Number(process.env.ENGINES_API_PORT ?? 4051),
      url: `http://127.0.0.1:${process.env.ENGINES_API_PORT ?? 4051}`,
      health: '/api/health',
      group: 'סטודיו',
    },
  ];

  const groups = {
    tier1_always_on: 'ליבה',
    tier2_panel_managed: 'פאנלים',
    social_studio_electron: 'סטודיו',
    dev_only: 'פיתוח',
  };

  for (const [tier, label] of Object.entries(groups)) {
    const bucket = ports[tier];
    if (!bucket || typeof bucket !== 'object') {
      continue;
    }
    for (const [id, value] of Object.entries(bucket)) {
      if (!value || typeof value !== 'object' || !value.port) {
        continue;
      }
      services.push({
        id,
        name: value.name ?? id,
        nameHe: value.nameHe ?? value.name ?? id,
        port: value.port,
        url: value.url ?? `http://127.0.0.1:${value.port}`,
        health: value.health ?? '/',
        group: label,
        note: value.note ?? '',
      });
    }
  }

  const registry = readJsonFile(REGISTRY_FILE, { services: [] });
  for (const entry of registry.services ?? []) {
    if (!entry.port || services.some((service) => service.port === entry.port)) {
      continue;
    }
    services.push({
      id: entry.id,
      name: entry.name,
      nameHe: entry.nameHe ?? entry.name,
      port: entry.port,
      url: entry.url ?? `http://127.0.0.1:${entry.port}`,
      health: entry.healthPath ?? '/',
      group: entry.group ?? 'אחר',
      note: entry.note ?? '',
    });
  }

  return services;
}

function probeHttp(urlString, timeoutMs = 700) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      finish({ online: false, status: 0, error: 'bad-url' });
      return;
    }

    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      finish({ online: false, status: 0, error: 'remote-host-skipped' });
      return;
    }

    const req = http.get(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        finish({ online: res.statusCode < 500, status: res.statusCode });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ online: false, status: 0, error: 'timeout' });
    });
    req.on('error', (error) => {
      finish({ online: false, status: 0, error: error.code ?? error.message });
    });
  });
}

async function probeServices(services, enabled) {
  if (!enabled) {
    return services.map((service) => ({ ...service, online: null, httpStatus: null }));
  }
  return Promise.all(
    services.map(async (service) => {
      const healthUrl = `${service.url.replace(/\/$/, '')}${service.health.startsWith('/') ? service.health : `/${service.health}`}`;
      const result = await probeHttp(healthUrl);
      return {
        ...service,
        online: result.online,
        httpStatus: result.status,
        probeError: result.error ?? null,
      };
    }),
  );
}

async function getDesktopSnapshot({ probe = true } = {}) {
  const playerIndex = player.getIndexOrEmpty();
  const enginesStatus = {
    ok: false,
    instagram: await instagram.getStatus(),
    ffmpeg: await renderer.getFfmpegInfo(),
    ollama: await reelhook.pingOllama(),
    player: {
      indexed: Boolean(playerIndex.scannedAt),
      scannedAt: playerIndex.scannedAt,
      count: playerIndex.count,
      audioCount: playerIndex.audioCount,
      midiCount: playerIndex.midiCount,
      roots: playerIndex.roots,
    },
    log: {
      path: creationLog.LOG_PATH,
      entries: creationLog.readLog(5).length,
    },
  };
  enginesStatus.ok = Boolean(enginesStatus.ffmpeg?.ok);
  const pendingRaw = approvalEngine.getPendingQueue();
  const history = approvalEngine.getPublishHistory();
  const connections = approvalEngine.getConnectionHealth();
  const galleryIndex = gallery.getIndexOrEmpty();
  const ports = readJsonFile(PORTS_FILE, {});
  const services = await probeServices(flattenPorts(ports), probe);
  const watchlist = radar.loadWatchlist ? radar.loadWatchlist() : [];

  const onlineCount = services.filter((service) => service.online === true).length;
  const pending = pendingRaw.filter((item) => item.videoPath).map((item) => {
    const match = (galleryIndex.items ?? []).find(
      (media) => media.relativePath === item.videoPath || media.name === path.basename(item.videoPath ?? ''),
    );
    return {
      ...item,
      posterUrl: match?.thumb ?? (item.videoPath ? `/${item.videoPath}` : null),
      mediaId: match?.id ?? null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    title: 'ShiBass Desktop Hub',
    titleHe: 'שולחן העבודה של שיבאס',
    summary: {
      pending: pending.length,
      history: Array.isArray(history) ? history.length : 0,
      images: galleryIndex.imageCount,
      videos: galleryIndex.videoCount,
      tracks: playerIndex.count ?? 0,
      servicesOnline: onlineCount,
      servicesTotal: services.length,
      ffmpeg: Boolean(enginesStatus.ffmpeg?.ok),
      instagram: Boolean(enginesStatus.instagram?.ok),
      ollama: Boolean(enginesStatus.ollama?.ok),
      inboxWatching: Boolean(inbox.getStatus().running),
    },
    engines: enginesStatus,
    pending,
    history: Array.isArray(history) ? history.slice(0, 8) : [],
    connections,
    gallery: galleryIndex,
    player: {
      indexed: Boolean(playerIndex.scannedAt),
      scannedAt: playerIndex.scannedAt,
      count: playerIndex.count,
      audioCount: playerIndex.audioCount,
      midiCount: playerIndex.midiCount,
      tracks: (playerIndex.tracks ?? []).slice(0, 12),
    },
    log: creationLog.readLog(12),
    inbox: inbox.getStatus(),
    access: desktopShortcut.getAccessInfo(),
    services,
    watchlist,
    paths: {
      media: path.join(ROOT, 'media'),
      renders: path.join(ROOT, 'output', 'renders'),
      thumbs: path.join(ROOT, 'output', 'thumbs'),
      inbox: inbox.getStatus().roots,
    },
  };
}

module.exports = {
  getDesktopSnapshot,
  flattenPorts,
  probeHttp,
};
