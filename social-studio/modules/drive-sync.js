'use strict';

/**
 * Google Drive Desktop folder sync (no Drive API required).
 * Point driveSync.folderPath at a folder inside Google Drive for desktop,
 * then copy local SQL + JSON data there — or pull back.
 */

const fs = require('fs');
const path = require('path');
const localSql = require('./local-sql');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const OUTPUT_DIR = path.join(ROOT, 'output');
const CONFIG_FILE = path.join(ROOT, 'config', 'connections.json');

function readConnections() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function defaultDriveConfig() {
  return {
    enabled: false,
    folderPath: '',
    note: 'Set folderPath to a Google Drive Desktop synced folder, e.g. C:\\Users\\YOU\\Google Drive\\ShiBass-Local',
  };
}

function getDriveConfig() {
  const cfg = readConnections();
  return { ...defaultDriveConfig(), ...(cfg.driveSync || {}) };
}

function listSyncFiles() {
  const files = [
    { src: localSql.SCHEMA_PATH, name: 'schema.sql' },
    { src: localSql.DB_PATH, name: 'shibass-local.sqlite' },
    { src: localSql.DUMP_PATH, name: 'local-dump.sql' },
    { src: path.join(DATA_DIR, 'watchlist.json'), name: 'watchlist.json' },
    { src: path.join(DATA_DIR, 'viral-feed.json'), name: 'viral-feed.json' },
    { src: path.join(OUTPUT_DIR, 'pending_campaigns.json'), name: 'pending_campaigns.json' },
    { src: path.join(OUTPUT_DIR, 'publish_history.json'), name: 'publish_history.json' },
  ];
  return files.filter((f) => fs.existsSync(f.src));
}

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function syncToDrive(options = {}) {
  const cfg = { ...getDriveConfig(), ...options };
  if (!cfg.folderPath) {
    return {
      ok: false,
      error: 'חסר driveSync.folderPath — הגדר נתיב לתיקיית Google Drive Desktop ב-connections.json',
    };
  }
  if (!fs.existsSync(cfg.folderPath)) {
    return {
      ok: false,
      error:
        'תיקיית Drive לא קיימת — ודא ש-Google Drive Desktop רץ ושהנתיב ב-connections.json מצביע על תיקייה קיימת (לא נוצרת אוטומטית)',
    };
  }
  if (!fs.statSync(cfg.folderPath).isDirectory()) {
    return { ok: false, error: 'driveSync.folderPath אינו תיקייה' };
  }

  // Refresh local SQL before push — surface failures instead of pushing stale data quietly.
  let refresh = null;
  try {
    const ensured = localSql.ensureLocalDatabase();
    const imported = localSql.importJsonIntoSqlite();
    const dumped = localSql.exportDump();
    refresh = { ensured, imported, dumped };
    if (imported?.ok === false) {
      return {
        ok: false,
        error: imported.error || 'ייבוא JSON→SQLite נכשל — הסנכרון בוטל',
        refresh,
      };
    }
  } catch (err) {
    return {
      ok: false,
      error: `רענון SQL לפני סנכרון נכשל: ${err.message || String(err)}`,
    };
  }

  const copied = [];
  for (const file of listSyncFiles()) {
    const dest = path.join(cfg.folderPath, file.name);
    copyFile(file.src, dest);
    copied.push(file.name);
  }

  const manifest = {
    syncedAt: new Date().toISOString(),
    direction: 'to_drive',
    files: copied,
    note: 'Local SQL + JSON mirrored into Google Drive Desktop folder. Hosting DB not required yet.',
  };
  fs.writeFileSync(path.join(cfg.folderPath, 'sync-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  return { ok: true, direction: 'to_drive', folderPath: cfg.folderPath, copied, manifest, refresh };
}

function syncFromDrive(options = {}) {
  const cfg = { ...getDriveConfig(), ...options };
  if (!cfg.folderPath || !fs.existsSync(cfg.folderPath)) {
    return { ok: false, error: 'תיקיית Drive לא קיימת' };
  }

  const map = [
    { name: 'watchlist.json', dest: path.join(DATA_DIR, 'watchlist.json') },
    { name: 'viral-feed.json', dest: path.join(DATA_DIR, 'viral-feed.json') },
    { name: 'pending_campaigns.json', dest: path.join(OUTPUT_DIR, 'pending_campaigns.json') },
    { name: 'publish_history.json', dest: path.join(OUTPUT_DIR, 'publish_history.json') },
    { name: 'shibass-local.sqlite', dest: localSql.DB_PATH },
    { name: 'local-dump.sql', dest: localSql.DUMP_PATH },
    { name: 'schema.sql', dest: localSql.SCHEMA_PATH },
  ];

  const copied = [];
  for (const item of map) {
    const src = path.join(cfg.folderPath, item.name);
    if (!fs.existsSync(src)) continue;
    copyFile(src, item.dest);
    copied.push(item.name);
  }

  return {
    ok: true,
    direction: 'from_drive',
    folderPath: cfg.folderPath,
    copied,
  };
}

function getDriveStatus() {
  const cfg = getDriveConfig();
  const exists = Boolean(cfg.folderPath && fs.existsSync(cfg.folderPath));
  let fileCount = 0;
  if (exists) {
    try {
      fileCount = fs.readdirSync(cfg.folderPath).length;
    } catch {
      fileCount = 0;
    }
  }
  return {
    ...cfg,
    folderExists: exists,
    fileCount,
    noteHe: exists
      ? 'תיקיית Drive מוכנה לסנכרון מקומי'
      : 'הגדר folderPath לתיקיית Google Drive Desktop, או קנה אחסון DB בהמשך',
  };
}

module.exports = {
  getDriveConfig,
  getDriveStatus,
  syncToDrive,
  syncFromDrive,
  listSyncFiles,
  defaultDriveConfig,
};
