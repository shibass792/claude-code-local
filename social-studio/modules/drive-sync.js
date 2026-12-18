'use strict';

/**
 * Google Drive Desktop folder sync (no Drive API required).
 * Point driveSync.folderPath at a folder inside Google Drive for desktop,
 * then copy local SQL + JSON data there — or pull back.
 */

const fs = require('node:fs');
const path = require('node:path');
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
    note: String.raw`Set folderPath to a Google Drive Desktop synced folder, e.g. C:\Users\YOU\Google Drive\ShiBass-Local`,
  };
}

function getDriveConfig() {
  const cfg = readConnections();
  return { ...defaultDriveConfig(), ...cfg.driveSync };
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
    if (imported?.ok === false && imported.mode !== 'schema-only') {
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
  let failedFile = null;
  let manifest;
  try {
    for (const file of listSyncFiles()) {
      failedFile = file.name;
      const dest = path.join(cfg.folderPath, file.name);
      copyFile(file.src, dest);
      copied.push(file.name);
    }

    manifest = {
      syncedAt: new Date().toISOString(),
      direction: 'to_drive',
      files: copied,
      note: 'Local SQL + JSON mirrored into Google Drive Desktop folder. Hosting DB not required yet.',
    };
    failedFile = 'sync-manifest.json';
    fs.writeFileSync(path.join(cfg.folderPath, 'sync-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  } catch (err) {
    return {
      ok: false,
      direction: 'to_drive',
      folderPath: cfg.folderPath,
      copied,
      failedFile,
      refresh,
      error: `העתקת ${failedFile || 'קובץ'} ל-Drive נכשלה: ${err.message || String(err)}`,
    };
  }

  return { ok: true, direction: 'to_drive', folderPath: cfg.folderPath, copied, manifest, refresh };
}

function assertPullSource(src, name) {
  const stat = fs.statSync(src);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`${name} ריק או אינו קובץ`);
  }
  if (name.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error(`${name} אינו JSON של אובייקט או מערך`);
    }
  }
  if (name.endsWith('.sqlite')) {
    localSql.assertSqliteIntegrity(src, name);
  }
}

function uniqueBackupPath(dest, stamp) {
  let candidate = `${dest}.${stamp}.bak`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${dest}.${stamp}-${counter}.bak`;
    counter += 1;
  }
  return candidate;
}

function drivePullMap() {
  return [
    { name: 'watchlist.json', dest: path.join(DATA_DIR, 'watchlist.json') },
    { name: 'viral-feed.json', dest: path.join(DATA_DIR, 'viral-feed.json') },
    { name: 'pending_campaigns.json', dest: path.join(OUTPUT_DIR, 'pending_campaigns.json') },
    { name: 'publish_history.json', dest: path.join(OUTPUT_DIR, 'publish_history.json') },
    { name: 'shibass-local.sqlite', dest: localSql.DB_PATH },
    { name: 'local-dump.sql', dest: localSql.DUMP_PATH },
    { name: 'schema.sql', dest: localSql.SCHEMA_PATH },
  ];
}

function planDrivePull(folderPath, map) {
  const planned = [];
  for (const item of map) {
    const src = path.join(folderPath, item.name);
    if (!fs.existsSync(src)) continue;
    assertPullSource(src, item.name);
    planned.push({ ...item, src });
  }
  return planned;
}

function copyPlannedFiles(planned, runStamp, backups, created) {
  for (const item of planned) {
    if (fs.existsSync(item.dest)) {
      const bak = uniqueBackupPath(item.dest, runStamp);
      fs.copyFileSync(item.dest, bak);
      backups.push({ dest: item.dest, bak });
    } else {
      created.push(item.dest);
    }
    copyFile(item.src, item.dest);
  }
}

function restoreFailedPull(backups, created) {
  for (const backup of backups) {
    try {
      fs.copyFileSync(backup.bak, backup.dest);
    } catch {
      // best-effort restore
    }
  }
  for (const dest of created) {
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch {
      // best-effort cleanup
    }
  }
}

function syncFromDrive(options = {}) {
  const cfg = { ...getDriveConfig(), ...options };
  if (!cfg.folderPath || !fs.existsSync(cfg.folderPath)) {
    return { ok: false, error: 'תיקיית Drive לא קיימת' };
  }

  let planned;
  try {
    planned = planDrivePull(cfg.folderPath, drivePullMap());
  } catch (err) {
    return {
      ok: false,
      error: `קובץ מ-Drive לא תקין — הנתונים המקומיים לא הוחלפו: ${err.message || String(err)}`,
    };
  }

  const backups = [];
  const created = [];
  const runStamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  try {
    copyPlannedFiles(planned, runStamp, backups, created);
  } catch (err) {
    restoreFailedPull(backups, created);
    return {
      ok: false,
      error: `משיכה מ-Drive נכשלה והנתונים המקומיים שוחזרו מהגיבוי: ${err.message || String(err)}`,
    };
  }

  return {
    ok: true,
    direction: 'from_drive',
    folderPath: cfg.folderPath,
    copied: planned.map((item) => item.name),
    backups: backups.map((backup) => backup.bak),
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
