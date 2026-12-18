'use strict';

/**
 * Local SQLite layer. Data stays on this machine until remote hosting is bought.
 * Uses system `sqlite3` CLI when available; otherwise keeps JSON + schema.sql only.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SQL_DIR = path.join(ROOT, 'sql');
const SCHEMA_PATH = path.join(SQL_DIR, 'schema.sql');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'shibass-local.sqlite');
const DUMP_PATH = path.join(SQL_DIR, 'local-dump.sql');

function sqliteMissingResult() {
  const error = new Error('sqlite3 missing');
  error.code = 'ENOENT';
  return { status: 1, stdout: '', stderr: 'sqlite3 missing', error };
}

// Absolute binaries only — never search PATH (writable directories can shadow sqlite3).
function spawnSqlite(args, options = {}) {
  if (process.env.SHIBASS_SQLITE_BIN === '') return sqliteMissingResult();
  const spawnOptions = { ...options, shell: false };
  if (process.platform === 'win32') {
    if (fs.existsSync('C:\\Program Files\\sqlite\\sqlite3.exe')) {
      return spawnSync('C:\\Program Files\\sqlite\\sqlite3.exe', args, spawnOptions);
    }
    return spawnSync('C:\\Windows\\System32\\sqlite3.exe', args, spawnOptions);
  }
  if (fs.existsSync('/usr/local/bin/sqlite3')) {
    return spawnSync('/usr/local/bin/sqlite3', args, spawnOptions);
  }
  return spawnSync('/usr/bin/sqlite3', args, spawnOptions);
}

function sqliteAvailable() {
  try {
    const r = spawnSqlite(['-version'], { encoding: 'utf8', timeout: 3000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

function runSql(dbPath, sql) {
  const r = spawnSqlite(['-bail', dbPath], {
    input: `PRAGMA foreign_keys = ON;\n${sql}`,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (r.status !== 0) {
    throw new Error((r.stderr || r.stdout || 'sqlite3 failed').trim());
  }
  return (r.stdout || '').trim();
}

function assertSqliteIntegrity(src, name) {
  if (!sqliteAvailable()) return;
  const checked = spawnSqlite([src, 'PRAGMA integrity_check;'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  if (checked.status !== 0 || (checked.stdout || '').trim() !== 'ok') {
    throw new Error(`${name} נכשל בבדיקת שלמות SQLite`);
  }
}

function ensureLocalDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SQL_DIR, { recursive: true });
  if (!fs.existsSync(SCHEMA_PATH)) {
    throw new Error('חסר sql/schema.sql');
  }
  const available = sqliteAvailable();
  if (!available) {
    return {
      ok: true,
      mode: 'schema-only',
      dbPath: DB_PATH,
      schemaPath: SCHEMA_PATH,
      note: 'sqlite3 לא ב-PATH — נשמר רק schema.sql מקומית עד התקנה / אחסון בענן',
    };
  }
  // Idempotent: schema.sql uses IF NOT EXISTS, so re-applying is the same for a new or existing DB.
  runSql(DB_PATH, fs.readFileSync(SCHEMA_PATH, 'utf8'));
  return {
    ok: true,
    mode: 'sqlite',
    dbPath: DB_PATH,
    schemaPath: SCHEMA_PATH,
    note: 'DB מקומי מוכן — לא על שרת מרוחק עד שתקנה אחסון',
  };
}

function exportDump() {
  const init = ensureLocalDatabase();
  if (init.mode !== 'sqlite') {
    return {
      ...init,
      ok: false,
      dumpPath: null,
      error: 'sqlite3 לא ב-PATH — קובץ dump לא נכתב (schema-only אינו ייצוא שהצליח)',
    };
  }
  const dump = runSql(DB_PATH, '.dump');
  fs.writeFileSync(DUMP_PATH, dump, 'utf8');
  return { ok: true, mode: 'sqlite', dumpPath: DUMP_PATH, dbPath: DB_PATH };
}

function importJsonIntoSqlite() {
  const init = ensureLocalDatabase();
  if (init.mode !== 'sqlite') {
    return {
      ...init,
      ok: false,
      imported: false,
      error: 'sqlite3 לא ב-PATH — הייבוא לא רץ (schema-only אינו ייבוא שהצליח)',
    };
  }

  const watchlistResult = readJsonFile(path.join(DATA_DIR, 'watchlist.json'), []);
  const feedResult = readJsonFile(path.join(DATA_DIR, 'viral-feed.json'), []);
  const pendingResult = readJsonFile(path.join(ROOT, 'output', 'pending_campaigns.json'), []);
  const historyResult = readJsonFile(path.join(ROOT, 'output', 'publish_history.json'), []);

  const corrupt = [watchlistResult, feedResult, pendingResult, historyResult]
    .filter((r) => r.corrupt)
    .map((r) => r.path);
  if (corrupt.length) {
    return {
      ok: false,
      mode: 'sqlite',
      error: `קבצי JSON פגומים — הייבוא בוטל: ${corrupt.join(', ')}`,
      corrupt,
      dbPath: DB_PATH,
    };
  }

  const watchlist = watchlistResult.value;
  const feed = feedResult.value;
  const pending = pendingResult.value;
  const history = historyResult.value;
  const artistIds = new Set(watchlist.map((a) => a.id || a.handle || a.name).filter(Boolean));
  const campaignIds = new Set(pending.map((c) => c.id).filter(Boolean));

  const stmts = ['BEGIN;'];
  for (const a of watchlist) {
    stmts.push(
      `INSERT OR REPLACE INTO artists(id,name,handle,genre,avg_views,platforms_json,cover_image) VALUES (${sqlQuote(
        a.id || a.handle || a.name
      )},${sqlQuote(a.name)},${sqlQuote(a.handle || '')},${sqlQuote(a.genre || '')},${Number(a.avgViews) || 0},${sqlQuote(
        JSON.stringify(a.platforms || [])
      )},${sqlQuote(a.coverImage || '')});`
    );
  }
  for (const p of feed) {
    stmts.push(
      `INSERT OR REPLACE INTO viral_posts(id,artist_id,artist_name,platform,hook_text,style,views,outlier_score,raw_json) VALUES (${sqlQuote(
        p.id
      )},${sqlQuoteOrNull(artistIds.has(p.artistId) ? p.artistId : null)},${sqlQuote(p.artist || '')},${sqlQuote(p.platform || '')},${sqlQuote(
        p.hookText || ''
      )},${sqlQuote(p.style || '')},${Number(p.views) || 0},${Number(p.outlierScore) || 0},${sqlQuote(JSON.stringify(p))});`
    );
  }
  for (const c of pending) {
    stmts.push(
      `INSERT OR REPLACE INTO campaigns(id,title,status,style,duration,caption_he,caption_en,hashtags,platforms_json,video_path,watched_once,remix_from,created_at,published_at) VALUES (${sqlQuote(
        c.id
      )},${sqlQuote(c.title || '')},${sqlQuote(c.status || '')},${sqlQuote(c.style || '')},${sqlQuote(
        c.duration || ''
      )},${sqlQuote(c.captionHe || '')},${sqlQuote(c.captionEn || '')},${sqlQuote(c.hashtags || '')},${sqlQuote(
        JSON.stringify(c.platforms || [])
      )},${sqlQuote(c.videoPath || '')},${c.watchedOnce ? 1 : 0},${sqlQuoteOrNull(
        campaignIds.has(c.remixFrom) ? c.remixFrom : null
      )},${sqlQuote(
        c.createdAt || ''
      )},${sqlQuote(c.publishedAt || '')});`
    );
  }
  const historySkipped = appendHistoryInserts(stmts, history, campaignIds);
  stmts.push('COMMIT;');
  runSql(DB_PATH, stmts.join('\n'));
  return {
    ok: true,
    mode: 'sqlite',
    imported: {
      artists: watchlist.length,
      feed: feed.length,
      campaigns: pending.length,
      history: history.length - historySkipped,
      historySkipped,
    },
    dbPath: DB_PATH,
  };
}

function readJson(filePath, fallback) {
  return readJsonFile(filePath, fallback).value;
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) {
      return { value: fallback, missing: true, path: filePath };
    }
    return { value: JSON.parse(fs.readFileSync(filePath, 'utf8')), path: filePath };
  } catch (err) {
    // Distinguish corrupt/unreadable files from missing ones.
    return {
      value: fallback,
      corrupt: true,
      path: filePath,
      error: err.message || String(err),
    };
  }
}

function historyDryRunValue(entry) {
  if (entry.dryRun === false) return 0;
  return 1;
}

function appendHistoryInserts(stmts, history, campaignIds) {
  let historySkipped = 0;
  for (const entry of history) {
    const campaignId = entry.campaignId || entry.id || '';
    if (!campaignIds.has(campaignId)) {
      historySkipped += 1;
      continue;
    }
    const campaignIdSql = sqlQuote(campaignId);
    const titleSql = sqlQuote(entry.title || '');
    const platformsSql = sqlQuote(JSON.stringify(entry.platforms || []));
    const dryRunVal = historyDryRunValue(entry);
    const urlsSql = sqlQuote(JSON.stringify(entry.urls || {}));
    const publishedAtSql = sqlQuote(entry.publishedAt || '');
    const serverJobIdSql = sqlQuote(entry.serverJobId || '');
    stmts.push(
      `INSERT INTO publish_history(campaign_id,title,platforms_json,dry_run,urls_json,published_at,server_job_id) SELECT ${campaignIdSql},${titleSql},${platformsSql},${dryRunVal},${urlsSql},${publishedAtSql},${serverJobIdSql} WHERE NOT EXISTS (SELECT 1 FROM publish_history WHERE campaign_id = ${campaignIdSql} AND published_at = ${publishedAtSql} AND COALESCE(server_job_id, '') = ${serverJobIdSql} AND COALESCE(platforms_json, '') = ${platformsSql} AND dry_run = ${dryRunVal} AND COALESCE(urls_json, '') = ${urlsSql});`
    );
  }
  return historySkipped;
}

function sqlQuote(value) {
  return `'${String(value ?? '').replaceAll("'", "''")}'`;
}

function sqlQuoteOrNull(value) {
  if (value === null || value === undefined || value === '') return 'NULL';
  return sqlQuote(value);
}

function getLocalSqlStatus() {
  const available = sqliteAvailable();
  const dbExists = fs.existsSync(DB_PATH);
  return {
    sqliteCli: available,
    schemaPath: SCHEMA_PATH,
    schemaExists: fs.existsSync(SCHEMA_PATH),
    dbPath: DB_PATH,
    dbExists,
    dumpPath: DUMP_PATH,
    dumpExists: fs.existsSync(DUMP_PATH),
    storagePolicy: 'local_until_hosting',
    noteHe: 'SQL נשאר כאן במחשב עד שתקנה אחסון. אפשר גם לסנכרן לתיקיית Google Drive Desktop.',
  };
}

module.exports = {
  SCHEMA_PATH,
  DB_PATH,
  DUMP_PATH,
  SQL_DIR,
  ensureLocalDatabase,
  exportDump,
  importJsonIntoSqlite,
  getLocalSqlStatus,
  sqliteAvailable,
  assertSqliteIntegrity,
  readJsonFile,
  runSql,
};
