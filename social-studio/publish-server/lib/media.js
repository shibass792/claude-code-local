'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STAGING_DIR = path.join(__dirname, '..', 'media-staging');

function ensureStaging() {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  return STAGING_DIR;
}

function stageLocalVideo(videoPath, jobId) {
  ensureStaging();
  if (!videoPath) {
    return { ok: false, error: 'חסר videoPath או publicMediaUrl' };
  }
  const absolute = path.resolve(videoPath);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
    return { ok: false, error: `קובץ וידאו לא נמצא בשרת: ${absolute}` };
  }
  const ext = path.extname(absolute) || '.mp4';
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
  ensureStaging,
  stageLocalVideo,
  resolvePublicMediaUrl,
  resolveMediaFile,
};
