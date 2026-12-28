"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\arialbd.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
  "C:\\Windows\\Fonts\\segoeuib.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
];

const PROGRESS_RE = /time=(\d+):(\d\d):(\d\d\.\d+)/g;

class FfmpegError extends Error {
  constructor(message, { code, stderr, args } = {}) {
    super(message);
    this.name = "FfmpegError";
    this.code = code;
    this.stderr = stderr;
    this.args = args;
  }
}

class Ffmpeg {
  constructor({ ffmpeg = "ffmpeg", ffprobe = "ffprobe", logger = null } = {}) {
    this.bin = ffmpeg;
    this.probeBin = ffprobe;
    this.logger = logger;
    this._encoders = null;
    this._filters = null;
  }

  /** Runs ffmpeg to completion, streaming `time=` progress back to the caller. */
  run(args, { timeoutMs = 20 * 60 * 1000, onProgress = null, bin = this.bin, capture = false } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { windowsHide: true });
      let stderr = "";
      const stdout = [];
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        reject(new FfmpegError(`${bin} timed out after ${timeoutMs}ms`, { stderr, args }));
      }, timeoutMs);

      if (capture) child.stdout.on("data", (chunk) => stdout.push(chunk));
      else child.stdout.resume();

      child.stderr.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        // Cap retained stderr: a long render otherwise accumulates megabytes.
        stderr = (stderr + text).slice(-64_000);
        if (!onProgress) return;
        for (const match of text.matchAll(PROGRESS_RE)) {
          const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          onProgress({ seconds });
        }
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(
          new FfmpegError(
            err.code === "ENOENT" ? `${bin} not found on PATH. Install FFmpeg or set FFMPEG_PATH.` : err.message,
            { stderr, args }
          )
        );
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve({ code, stderr, stdout: capture ? Buffer.concat(stdout) : null });
        } else {
          reject(
            new FfmpegError(`${path.basename(bin)} exited with ${code}: ${lastError(stderr)}`, {
              code,
              stderr,
              args,
            })
          );
        }
      });
    });
  }

  async available() {
    try {
      await this.run(["-hide_banner", "-version"], { timeoutMs: 15000 });
      return true;
    } catch {
      return false;
    }
  }

  async probe(file) {
    const { stdout } = await this.run(
      [
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        file,
      ],
      { bin: this.probeBin, capture: true, timeoutMs: 60000 }
    );
    const parsed = JSON.parse(stdout.toString("utf8"));
    const audio = (parsed.streams || []).find((s) => s.codec_type === "audio") || null;
    const video = (parsed.streams || []).find((s) => s.codec_type === "video") || null;
    return {
      durationSeconds: Number(parsed.format?.duration) || Number(audio?.duration) || 0,
      sizeBytes: Number(parsed.format?.size) || 0,
      formatName: parsed.format?.format_name || null,
      audio: audio && {
        codec: audio.codec_name,
        sampleRate: Number(audio.sample_rate) || 0,
        channels: Number(audio.channels) || 0,
      },
      video: video && {
        codec: video.codec_name,
        width: Number(video.width) || 0,
        height: Number(video.height) || 0,
        frameRate: parseRate(video.r_frame_rate),
      },
      raw: parsed,
    };
  }

  async encoders() {
    if (this._encoders) return this._encoders;
    const { stdout } = await this.run(["-hide_banner", "-encoders"], { capture: true, timeoutMs: 30000 });
    this._encoders = new Set(
      stdout
        .toString("utf8")
        .split(/\r?\n/)
        .map((line) => line.trim().match(/^[A-Z.]{6}\s+(\S+)/))
        .filter(Boolean)
        .map((m) => m[1])
    );
    return this._encoders;
  }

  async filters() {
    if (this._filters) return this._filters;
    const { stdout } = await this.run(["-hide_banner", "-filters"], { capture: true, timeoutMs: 30000 });
    this._filters = new Set(
      stdout
        .toString("utf8")
        .split(/\r?\n/)
        .map((line) => line.trim().match(/^[TSC.]{3}\s+(\S+)/))
        .filter(Boolean)
        .map((m) => m[1])
    );
    return this._filters;
  }

  /**
   * Tries to encode two frames with the given encoder.
   *
   * Being listed by `ffmpeg -encoders` proves nothing: h264_nvenc is compiled
   * into most builds and still fails at runtime with "Cannot load libcuda.so.1"
   * on any machine without the NVIDIA driver loaded. Without this probe the
   * studio picks NVENC, every render dies, and the failure looks like a broken
   * filter graph rather than a missing driver.
   */
  async canEncode(name) {
    if (this._probed && this._probed.has(name)) return this._probed.get(name);
    if (!this._probed) this._probed = new Map();

    const available = await this.encoders();
    let ok = available.has(name);
    if (ok) {
      try {
        await this.run(
          [
            "-hide_banner", "-v", "error",
            "-f", "lavfi", "-i", "color=c=black:s=128x128:r=5:d=0.5",
            "-c:v", name,
            "-pix_fmt", "yuv420p",
            "-frames:v", "2",
            "-f", "null", "-",
          ],
          { timeoutMs: 30000 }
        );
      } catch (err) {
        ok = false;
        if (this.logger) this.logger.debug(`${name} is listed but unusable: ${err.message}`);
      }
    }
    this._probed.set(name, ok);
    return ok;
  }

  /**
   * Hardware first, software last. NVENC on the studio machine turns a 30s
   * reel render from a minute into a couple of seconds; libx264 keeps the app
   * working on a laptop with no usable GPU encoder.
   */
  async pickEncoder(preference = ["h264_nvenc", "h264_qsv", "h264_amf", "libx264"]) {
    for (const name of preference) {
      if (await this.canEncode(name)) {
        const hardware = !name.startsWith("lib");
        if (this.logger) {
          this.logger.info(`encoder: ${name}${hardware ? " (hardware accelerated)" : " (software)"}`);
        }
        return { name, hardware };
      }
    }
    if (this.logger) this.logger.warn("no probed encoder worked; falling back to libx264");
    return { name: "libx264", hardware: false };
  }

  /** Quality flags differ per encoder family; keep the mapping in one place. */
  encoderArgs(encoder, { crf = 20, nvencCq = 23, preset = "medium" } = {}) {
    if (encoder === "h264_nvenc") {
      return ["-c:v", encoder, "-preset", "p5", "-rc", "vbr", "-cq", String(nvencCq), "-b:v", "0"];
    }
    if (encoder === "h264_qsv") {
      return ["-c:v", encoder, "-global_quality", String(crf), "-look_ahead", "1"];
    }
    if (encoder === "h264_amf") {
      return ["-c:v", encoder, "-quality", "balanced", "-rc", "cqp", "-qp_i", String(crf), "-qp_p", String(crf)];
    }
    return ["-c:v", "libx264", "-preset", preset, "-crf", String(crf)];
  }

  /** Decodes any input to mono PCM for analysis, without touching the disk. */
  async decodePcm(file, { sampleRate = 8000, maxSeconds = 900 } = {}) {
    const { stdout } = await this.run(
      [
        "-hide_banner", "-v", "error",
        "-i", file,
        "-t", String(maxSeconds),
        "-vn",
        "-ac", "1",
        "-ar", String(sampleRate),
        "-f", "s16le",
        "-",
      ],
      { capture: true, timeoutMs: 10 * 60 * 1000 }
    );
    return new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2));
  }
}

function parseRate(rate) {
  if (!rate) return 0;
  const [num, den] = String(rate).split("/").map(Number);
  if (!den) return num || 0;
  return Number((num / den).toFixed(3));
}

function lastError(stderr) {
  const lines = String(stderr).trim().split(/\r?\n/).filter(Boolean);
  return lines.slice(-3).join(" | ") || "no stderr";
}

function findFont(extra = []) {
  for (const candidate of [...extra, ...FONT_CANDIDATES]) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Prepares text for a *single-quoted* drawtext value. Inside quotes the
 * filtergraph parser treats colons, commas and brackets literally, so only the
 * quote and backslash need handling - which also keeps captions readable
 * instead of littered with escapes.
 */
function escapeDrawtext(text) {
  return String(text)
    .replace(/\r?\n/g, " ")
    .replace(/\\/g, "")
    .replace(/'/g, "\u2019")
    .replace(/%/g, "");
}

function escapeFontPath(fontFile) {
  // Windows paths carry a drive colon and backslashes, both filter-graph syntax.
  return String(fontFile).replace(/\\/g, "/").replace(/:/g, "\\:");
}

function tmpFile(extension, dir = os.tmpdir()) {
  return path.join(dir, `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}${extension}`);
}

module.exports = {
  Ffmpeg,
  FfmpegError,
  findFont,
  escapeDrawtext,
  escapeFontPath,
  tmpFile,
  parseRate,
  FONT_CANDIDATES,
};
