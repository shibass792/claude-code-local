'use strict';

/**
 * Local SQLite layer. Data stays on this machine until remote hosting is bought.
 * Uses system `sqlite3` CLI when available; otherwise keeps JSON + schema.sql only.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SQL_DIR = path.join(ROOT, 'sql');
const SCHEMA_PATH = path.join(SQL_DIR, 'schema.sql');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'shibass-local.sqlite');
const DUMP_PATH = path.join(SQL_DIR, 'local-dump.sql');

function sqliteAvailable() {
  try {
    const r = spawnSync('sqlite3', ['-version'], { encoding: 'utf8', timeout: 3000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

function runSql(dbPath, sql) {
  const r = spawnSync('sqlite3', ['-bail', dbPath], {
    input: `PRAGMA foreign_keys = ON;\n${sql}`,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (r.status !== 0) {
    throw new Error((r.stderr || r.stdout || 'sqlite3 failed').trim());
  }
  return (r.stdout || '').trim();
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
  if (!fs.existsSync(DB_PATH)) {
    runSql(DB_PATH, fs.readFileSync(SCHEMA_PATH, 'utf8'));
  } else {
    // idempotent apply
    runSql(DB_PATH, fs.readFileSync(SCHEMA_PATH, 'utf8'));
  }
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
  let historySkipped = 0;
  for (const h of history) {
    const campaignId = h.campaignId || h.id || '';
    if (!campaignIds.has(campaignId)) {
      historySkipped += 1;
      continue;
    }
    const campaignIdSql = sqlQuote(campaignId);
    const titleSql = sqlQuote(h.title || '');
    const platformsSql = sqlQuote(JSON.stringify(h.platforms || []));
    const dryRunVal = h.dryRun === false ? 0 : 1;
    const urlsSql = sqlQuote(JSON.stringify(h.urls || {}));
    const publishedAtSql = sqlQuote(h.publishedAt || '');
    const serverJobIdSql = sqlQuote(h.serverJobId || '');
    stmts.push(
      `INSERT INTO publish_history(campaign_id,title,platforms_json,dry_run,urls_json,published_at,server_job_id) SELECT ${campaignIdSql},${titleSql},${platformsSql},${dryRunVal},${urlsSql},${publishedAtSql},${serverJobIdSql} WHERE NOT EXISTS (SELECT 1 FROM publish_history WHERE campaign_id = ${campaignIdSql} AND published_at = ${publishedAtSql} AND COALESCE(server_job_id, '') = ${serverJobIdSql} AND COALESCE(platforms_json, '') = ${platformsSql} AND dry_run = ${dryRunVal} AND COALESCE(urls_json, '') = ${urlsSql});`
    );
  }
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

function sqlQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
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
  readJsonFile,
  runSql,
};
