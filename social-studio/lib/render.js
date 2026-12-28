"use strict";

const fs = require("fs");
const path = require("path");

const templates = require("./templates");
const { findFont } = require("./ffmpeg");

/** Graph labels are bare words; stream specifiers look like "2:a". */
function mapArg(label) {
  return String(label).includes(":") ? String(label) : `[${label}]`;
}

function formatSpec(config, formatKey) {
  const spec = config.render.formats[formatKey];
  if (!spec) throw new Error(`Unknown output format: ${formatKey}`);
  return { key: formatKey, ...spec };
}

/**
 * Turns a render request into a complete FFmpeg argv. Kept pure so the whole
 * filter graph can be asserted in tests without spawning anything.
 */
function buildArgs({
  templateId,
  assets,
  format,
  analysis = null,
  clip = null,
  text = {},
  config,
  encoder = "libx264",
  font = null,
  output,
  containerFormat = "mp4",
}) {
  const template = templates.get(templateId);
  const missing = templates.missingAssets(template, assets);
  if (missing.length > 0) {
    throw new Error(`Template ${templateId} needs missing asset(s): ${missing.join(", ")}`);
  }
  if (!template.formats.includes(format.key)) {
    throw new Error(`Template ${templateId} does not support the ${format.key} format`);
  }

  const fps = config.render.fps;
  const resolvedClip = clip || {
    startSeconds: 0,
    lengthSeconds: Math.min(30, analysis?.durationSeconds || 15),
  };

  let inputCount = 0;
  const ctx = {
    assets,
    format,
    analysis,
    clip: resolvedClip,
    text,
    fps,
    font,
    config,
    nextInput: () => inputCount++,
  };

  const built = template.build(ctx);
  const encoderArgs = ["-c:v", encoder];
  if (encoder === "h264_nvenc") {
    encoderArgs.push("-preset", "p5", "-rc", "vbr", "-cq", String(config.render.nvencCq), "-b:v", "0");
  } else if (encoder === "h264_qsv") {
    encoderArgs.push("-global_quality", String(config.render.crf));
  } else if (encoder === "h264_amf") {
    encoderArgs.push("-quality", "balanced", "-rc", "cqp", "-qp_i", String(config.render.crf));
  } else {
    encoderArgs.push("-preset", config.render.preset, "-crf", String(config.render.crf));
  }

  const args = [
    "-hide_banner",
    "-y",
    ...built.inputs,
    "-filter_complex",
    built.graph.toString(),
    "-map", mapArg(built.video),
    "-map", mapArg(built.audio),
    ...encoderArgs,
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", config.render.audioBitrate,
    "-ar", "48000",
    "-t", String(Number(built.durationSeconds.toFixed(3))),
    "-movflags", "+faststart",
    // Stated explicitly because renders are written to a staging filename whose
    // extension would otherwise leave the muxer undecidable.
    "-f", containerFormat,
    output,
  ];

  return { args, durationSeconds: built.durationSeconds, template, format };
}

class Renderer {
  constructor({ ffmpeg, config, logger = null } = {}) {
    if (!ffmpeg) throw new Error("Renderer requires an Ffmpeg instance");
    this.ffmpeg = ffmpeg;
    this.config = config;
    this.logger = logger;
    this._encoder = null;
    this._font = undefined;
  }

  async encoder() {
    if (!this._encoder) {
      this._encoder = await this.ffmpeg.pickEncoder(this.config.render.encoderPreference);
    }
    return this._encoder;
  }

  font() {
    if (this._font === undefined) {
      this._font = findFont(this.config.render.fontFile ? [this.config.render.fontFile] : []);
      if (!this._font && this.logger) {
        this.logger.warn("No TrueType font found; captions will use the FFmpeg default");
      }
    }
    return this._font;
  }

  /**
   * Renders one clip. Writes to a temp name and renames on success, so a failed
   * or interrupted render never leaves a playable-looking file in the queue.
   */
  async render({ templateId, assets, formatKey, analysis, clip, text, outputDir, basename, onProgress }) {
    const encoder = await this.encoder();
    const format = formatSpec(this.config, formatKey);
    const output = path.join(outputDir, `${basename}_${format.width}x${format.height}.mp4`);
    const staging = `${output}.part`;

    fs.mkdirSync(outputDir, { recursive: true });

    const plan = buildArgs({
      templateId,
      assets,
      format,
      analysis,
      clip,
      text,
      config: this.config,
      encoder: encoder.name,
      font: this.font(),
      output: staging,
    });

    if (this.logger) {
      this.logger.debug(`rendering ${templateId} ${format.key} with ${encoder.name}`);
    }

    const startedAt = Date.now();
    try {
      await this.ffmpeg.run(plan.args, {
        onProgress: onProgress
          ? ({ seconds }) =>
              onProgress({
                seconds,
                fraction: Math.min(1, seconds / plan.durationSeconds),
                format: format.key,
              })
          : null,
      });
    } catch (err) {
      fs.rmSync(staging, { force: true });
      throw err;
    }

    fs.renameSync(staging, output);
    const probe = await this.ffmpeg.probe(output);

    return {
      format: format.key,
      file: output,
      relativeFile: path.basename(output),
      width: probe.video?.width || format.width,
      height: probe.video?.height || format.height,
      durationSeconds: Number((probe.durationSeconds || plan.durationSeconds).toFixed(3)),
      encoder: encoder.name,
      hardware: encoder.hardware,
      renderMs: Date.now() - startedAt,
      sizeBytes: probe.sizeBytes,
    };
  }

  /** Renders the same edit into every requested aspect ratio. */
  async renderAll({ formats = ["reel"], ...spec }) {
    const template = templates.get(spec.templateId);
    const results = [];
    for (const formatKey of formats) {
      if (!template.formats.includes(formatKey)) {
        if (this.logger) {
          this.logger.warn(`skipping ${formatKey}: ${spec.templateId} does not support it`);
        }
        continue;
      }
      results.push(await this.render({ ...spec, formatKey }));
    }
    if (results.length === 0) {
      throw new Error(`Template ${spec.templateId} produced no renders for ${formats.join(", ")}`);
    }
    return results;
  }
}

module.exports = { Renderer, buildArgs, mapArg, formatSpec };
