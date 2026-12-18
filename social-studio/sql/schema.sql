-- ShiBass Social Studio — local SQLite schema
-- Stays on this machine (or Google Drive Desktop folder) until remote hosting is purchased.
-- Do NOT put secrets (access tokens) in SQL dumps you share.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS artists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT,
  genre TEXT,
  avg_views INTEGER DEFAULT 0,
  platforms_json TEXT DEFAULT '[]',
  cover_image TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS viral_posts (
  id TEXT PRIMARY KEY,
  artist_id TEXT,
  artist_name TEXT,
  platform TEXT,
  hook_text TEXT,
  style TEXT,
  views INTEGER DEFAULT 0,
  outlier_score REAL,
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (artist_id) REFERENCES artists(id)
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  style TEXT,
  duration TEXT,
  caption_he TEXT,
  caption_en TEXT,
  hashtags TEXT,
  platforms_json TEXT DEFAULT '[]',
  video_path TEXT,
  watched_once INTEGER DEFAULT 0,
  remix_from TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  published_at TEXT,
  FOREIGN KEY (remix_from) REFERENCES campaigns(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS publish_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL,
  title TEXT,
  platforms_json TEXT,
  dry_run INTEGER DEFAULT 1,
  urls_json TEXT,
  published_at TEXT NOT NULL,
  server_job_id TEXT,
  FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL CHECK (direction IN ('to_drive', 'from_drive', 'local_only')),
  path TEXT,
  note TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TRIGGER IF NOT EXISTS meta_touch
AFTER UPDATE ON meta
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE meta SET updated_at = datetime('now') WHERE key = NEW.key;
END;

CREATE TRIGGER IF NOT EXISTS artists_touch
AFTER UPDATE ON artists
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE artists SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS campaigns_touch
AFTER UPDATE ON campaigns
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE campaigns SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status);
CREATE INDEX IF NOT EXISTS idx_campaigns_remix_from ON campaigns(remix_from);
CREATE INDEX IF NOT EXISTS idx_viral_artist ON viral_posts(artist_id);
CREATE INDEX IF NOT EXISTS idx_history_campaign ON publish_history(campaign_id);

INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1');
INSERT OR IGNORE INTO meta(key, value) VALUES ('storage', 'local_until_hosting');
