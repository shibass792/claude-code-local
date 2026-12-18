const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const { OUTPUT_DIR, ROOT, ensureDir, readJson, writeJson, resolveFromRoot, confineToRoot, safeToken } = require('../store');
const { probeFfmpeg } = require('./ffmpeg-render');
const { FFMPEG_BIN, FFPROBE_BIN } = require('../binaries');

const execFileAsync = promisify(execFile);
const FILMSTRIP_DIR = path.join(OUTPUT_DIR, 'filmstrips');
const DEFAULT_FRAMES = 8;

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stderr });
        return;
      }
      reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-400)}`));
    });
  });
}

function safeCampaignId(campaignId) {
  return safeToken(campaignId) ?? 'unknown';
}

function stripDir(campaignId) {
  return path.join(FILMSTRIP_DIR, safeCampaignId(campaignId));
}

function frameFile(campaignId, index) {
  return path.join(stripDir(campaignId), `frame-${String(index).padStart(2, '0')}.jpg`);
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function sampleTimes(duration, count) {
  const n = Math.max(4, Math.min(count, DEFAULT_FRAMES));
  const span = Math.max(duration, 0.2);
  const times = [];
  for (let i = 0; i < n; i += 1) {
    const t = span * ((i + 0.5) / n);
    times.push(Number(Math.max(0.04, Math.min(span - 0.04, t)).toFixed(2)));
  }
  return times;
}

async function probeDuration(videoPath) {
  try {
    const { stdout } = await execFileAsync(FFPROBE_BIN, [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ]);
    const duration = Number(String(stdout).trim());
    if (Number.isFinite(duration) && duration > 0) {
      return duration;
    }
  } catch {
    // Fall through to a 1s default used by short test renders.
  }
  return 1;
}

function emptyStrip(campaignId, error) {
  return {
    campaignId,
    live: false,
    duration: 0,
    frames: [],
    error: error ?? 'video missing',
  };
}

function publicFrames(campaignId, frames) {
  return frames.map((frame) => ({
    ...frame,
    url: `/api/filmstrip/${encodeURIComponent(campaignId)}/frame/${frame.index}`,
  }));
}

async function extractFilmstrip({ campaignId, videoPath, frameCount = DEFAULT_FRAMES }) {
  const id = safeCampaignId(campaignId);
  const mediaPath = confineToRoot(videoPath, ROOT);
  if (!mediaPath || !fs.existsSync(mediaPath)) {
    return emptyStrip(id, 'video missing');
  }

  const ffmpeg = await probeFfmpeg();
  if (!ffmpeg.live) {
    return emptyStrip(id, 'FFmpeg is not installed');
  }

  const stat = fs.statSync(mediaPath);
  const dir = stripDir(id);
  ensureDir(dir);
  const manifestPath = path.join(dir, 'manifest.json');
  const cached = readJson(manifestPath, null);
  if (
    cached?.mtime === stat.mtime.toISOString() &&
    cached?.videoPath === mediaPath &&
    Array.isArray(cached.frames) &&
    cached.frames.length &&
    cached.frames.every((frame) => fs.existsSync(frameFile(id, frame.index)))
  ) {
    return {
      campaignId: id,
      live: true,
      cached: true,
      duration: cached.duration,
      frames: publicFrames(id, cached.frames),
    };
  }

  const duration = await probeDuration(mediaPath);
  const times = sampleTimes(duration, frameCount);
  const frames = [];

  for (let index = 0; index < times.length; index += 1) {
    const seconds = times[index];
    const dest = frameFile(id, index);
    await runFfmpeg([
      '-y',
      '-ss',
      String(seconds),
      '-i',
      mediaPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=180:-2,eq=brightness=0.12:saturation=1.15',
      dest,
    ]);
    if (!fs.existsSync(dest) || fs.statSync(dest).size < 32) {
      continue;
    }
    frames.push({
      index,
      seconds,
      clock: formatClock(seconds),
      bytes: fs.statSync(dest).size,
    });
  }

  const payload = {
    campaignId: id,
    videoPath: mediaPath,
    mtime: stat.mtime.toISOString(),
    duration,
    frames,
  };
  writeJson(manifestPath, payload);

  return {
    campaignId: id,
    live: frames.length > 0,
    cached: false,
    duration,
    frames: publicFrames(id, frames),
  };
}

async function filmstripForCampaign(campaign) {
  if (!campaign?.id) {
    return emptyStrip('unknown', 'campaign missing');
  }
  const absolute = path.isAbsolute(campaign.videoPath ?? '')
    ? campaign.videoPath
    : resolveFromRoot(campaign.videoPath);
  if (!confineToRoot(absolute, ROOT)) {
    return emptyStrip(safeCampaignId(campaign.id), 'video missing');
  }
  return extractFilmstrip({
    campaignId: campaign.id,
    videoPath: absolute,
  });
}

async function enrichQueueWithFilmstrips(queue) {
  const items = [];
  for (const campaign of queue ?? []) {
    items.push({
      ...campaign,
      filmstrip: await filmstripForCampaign(campaign),
    });
  }
  return items;
}

function getFilmstripFramePath(campaignId, index) {
  const id = safeToken(campaignId);
  const frameIndex = Number.parseInt(String(index), 10);
  if (!id || !Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex > 31) {
    return null;
  }
  const dest = confineToRoot(frameFile(id, frameIndex), FILMSTRIP_DIR);
  if (!dest || !fs.existsSync(dest)) {
    return null;
  }
  return dest;
}

module.exports = {
  DEFAULT_FRAMES,
  FILMSTRIP_DIR,
  formatClock,
  sampleTimes,
  extractFilmstrip,
  filmstripForCampaign,
  enrichQueueWithFilmstrips,
  getFilmstripFramePath,
};
