const os = require('os');
const { getLibrary, countByKind, defaultRoots } = require('./engines/library-index');
const { buildGallery, ensureDefaultCovers } = require('./engines/gallery');
const { readLog, getFormattedLog } = require('./creation-log');
const approval = require('./approval-publisher');
const radar = require('./radar');
const { ROOT } = require('./store');

function bytesLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function engineFacts(health, library, pending, history, gallery) {
  const kinds = countByKind(library.items ?? []);
  const liveCount = Object.values(health).filter((item) => item.live === true || item.cloudflared === true).length;
  return [
    {
      title: 'מנועים חיים',
      value: `${liveCount}/${Object.keys(health).length}`,
      detail: 'Instagram Graph · TikTok · Ollama · FFmpeg · ספרייה · Tunnel',
    },
    {
      title: 'קבצים באינדקס',
      value: String(library.count ?? 0),
      detail: `אודיו ${kinds.audio} · וידאו ${kinds.video} · תמונות ${kinds.image} · MIDI ${kinds.midi}`,
    },
    {
      title: 'גלריה',
      value: String(gallery.count ?? 0),
      detail: `${gallery.images ?? 0} תמונות · ${gallery.videos ?? 0} פוסטרים מרילסים`,
    },
    {
      title: 'תור אישורים',
      value: String(pending.length),
      detail: pending[0] ? pending[0].title : 'אין סרטונים ממתינים',
    },
    {
      title: 'היסטוריית פרסום',
      value: String(history.length),
      detail: history[0]
        ? new Date(history[0].publishedAt).toLocaleString('he-IL')
        : 'עדיין לא פורסם דרך Graph API',
    },
    {
      title: 'שורש סטודיו',
      value: os.hostname(),
      detail: ROOT,
    },
  ];
}

async function getDeskSnapshot() {
  ensureDefaultCovers();
  const library = getLibrary();
  const [health, gallery, trends] = await Promise.all([
    approval.getConnectionHealth(),
    buildGallery(library),
    radar.getTopTrendingContent().catch(() => []),
  ]);
  const pending = approval.getPendingQueue();
  const history = approval.getPublishHistory();
  const logEntries = readLog().slice(-18).reverse();
  const kinds = countByKind(library.items ?? []);
  const totalBytes = (library.items ?? []).reduce((sum, item) => sum + (item.bytes ?? 0), 0);

  return {
    generatedAt: new Date().toISOString(),
    live: true,
    title: 'ShiBass Desktop Panel',
    apiUrl: `http://127.0.0.1:${process.env.SHIBASS_STUDIO_API_PORT ?? 17891}`,
    health,
    stats: {
      files: library.count ?? 0,
      kinds,
      totalBytes,
      totalBytesLabel: bytesLabel(totalBytes),
      pending: pending.length,
      history: history.length,
      gallery: gallery.count,
      scannedAt: library.scannedAt ?? null,
      roots: library.roots ?? [],
      missingRoots: library.missingRoots ?? [],
      configuredRoots: defaultRoots(),
    },
    facts: engineFacts(health, library, pending, history, gallery),
    pending: pending.slice(0, 8),
    history: history.slice(0, 8),
    log: { entries: logEntries, text: getFormattedLog() },
    gallery,
    radar: (trends ?? []).slice(0, 6),
  };
}

module.exports = {
  bytesLabel,
  getDeskSnapshot,
};
