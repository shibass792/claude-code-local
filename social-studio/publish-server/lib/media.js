'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STAGING_DIR = path.join(__dirname, '..', 'media-staging');

/** Only real video containers — blocks staging .env / config.json / sqlite into public /media. */
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);

const MAX_STAGE_BYTES = Number(process.env.SHIBASS_MAX_STAGE_BYTES || 512 * 1024 * 1024);

function ensureStaging() {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  return STAGING_DIR;
}

function stageLocalVideo(videoPath, jobId) {
  ensureStaging();
  if (!videoPath) {
    return { ok: false, error: 'חסר videoPath או publicMediaUrl' };
  }
  if (typeof videoPath !== 'string' || videoPath.includes('\0')) {
    return { ok: false, error: 'videoPath לא תקין' };
  }

  const absolute = path.resolve(videoPath);
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return { ok: false, error: `קובץ וידאו לא נמצא בשרת: ${absolute}` };
  }
  if (!stat.isFile()) {
    return { ok: false, error: `קובץ וידאו לא נמצא בשרת: ${absolute}` };
  }

  const ext = path.extname(absolute).toLowerCase() || '';
  if (!VIDEO_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `רק קובצי וידאו מותרים ל-staging (${[...VIDEO_EXTENSIONS].join(', ')}) — נדחה: ${ext || '(ללא סיומת)'}`,
    };
  }

  if (stat.size <= 0) {
    return { ok: false, error: 'קובץ הווידאו ריק' };
  }
  if (stat.size > MAX_STAGE_BYTES) {
    return {
      ok: false,
      error: `קובץ הווידאו גדול מדי ל-staging (${stat.size} > ${MAX_STAGE_BYTES} בתים)`,
    };
  }

  const token = crypto.randomBytes(8).toString('hex');
  const fileName = `${jobId}${ext}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  const destDir = path.join(STAGING_DIR, token);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, fileName);
  fs.copyFileSync(absolute, dest);
  return {
    ok: true,
    token,
    fileName,
    localPath: dest,
    relativeUrl: `/media/${token}/${fileName}`,
  };
}

function resolvePublicMediaUrl({ publicMediaUrl, staged, mediaBaseUrl }) {
  if (publicMediaUrl && /^https:\/\//i.test(publicMediaUrl)) {
    return { ok: true, url: publicMediaUrl, source: 'provided' };
  }
  if (!staged?.ok) {
    return { ok: false, error: staged?.error || 'אין מדיה מוכנה' };
  }
  const base = String(mediaBaseUrl || '').replace(/\/$/, '');
  if (!base || !/^https:\/\//i.test(base)) {
    return {
      ok: false,
      error:
        'לפרסום חי נדרש mediaBaseUrl ציבורי (HTTPS) — למשל URL של cloudflared/ngrok שמצביע לשרת, או קישור Drive ציבורי ב-publicMediaUrl',
      stagedRelative: staged.relativeUrl,
    };
  }
  return {
    ok: true,
    url: `${base}${staged.relativeUrl}`,
    source: 'mediaBaseUrl',
    localPath: staged.localPath,
  };
}

function resolveMediaFile(token, fileName) {
  if (!token || !fileName) return null;
  if (!/^[a-f0-9]+$/i.test(token)) return null;
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return null;
  const filePath = path.join(STAGING_DIR, token, fileName);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  return filePath;
}

module.exports = {
  STAGING_DIR,
  VIDEO_EXTENSIONS,
  MAX_STAGE_BYTES,
  ensureStaging,
  stageLocalVideo,
  resolvePublicMediaUrl,
  resolveMediaFile,
};
