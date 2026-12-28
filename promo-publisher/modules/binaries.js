const path = require('path');

const FFMPEG_BIN =
  process.platform === 'win32' ? path.join('C:', 'ffmpeg', 'bin', 'ffmpeg.exe') : '/usr/bin/ffmpeg';
const FFPROBE_BIN =
  process.platform === 'win32' ? path.join('C:', 'ffmpeg', 'bin', 'ffprobe.exe') : '/usr/bin/ffprobe';
const CLOUDFLARED_BIN =
  process.platform === 'win32'
    ? path.join('C:', 'Program Files', 'cloudflared', 'cloudflared.exe')
    : '/usr/bin/cloudflared';

module.exports = {
  FFMPEG_BIN,
  FFPROBE_BIN,
  CLOUDFLARED_BIN,
};
