"use strict";

const { escapeDrawtext, escapeFontPath } = require("./ffmpeg");
const { toVisualOrder } = require("./bidi");

/**
 * Builds an FFmpeg -filter_complex string out of labelled chains, so templates
 * can compose overlays without hand-tracking [v0]/[v1] labels.
 */
class FilterGraph {
  constructor() {
    this.chains = [];
    this.counter = 0;
  }

  label(prefix = "v") {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  /** chain(["0:v"], ["scale=1080:1920", "setsar=1"]) -> returns the new label */
  chain(inputs, filters, outputLabel = null) {
    const list = (Array.isArray(filters) ? filters : [filters]).filter(Boolean);
    const out = outputLabel || this.label();
    const head = inputs.map((i) => `[${i}]`).join("");
    this.chains.push(`${head}${list.join(",")}[${out}]`);
    return out;
  }

  /** Terminal chain with an explicit label, e.g. the final video output. */
  raw(text) {
    this.chains.push(text);
    return this;
  }

  isEmpty() {
    return this.chains.length === 0;
  }

  toString() {
    return this.chains.join(";");
  }
}

const PALETTE = {
  primary: "0x6366f1",
  accent: "0x10b981",
  white: "white",
  black: "black",
  shadow: "black@0.55",
};

/**
 * A drawtext filter. Values are single-quoted, and Hebrew is reordered to
 * visual order first because drawtext has no bidi pass of its own.
 */
function drawtext({
  text,
  font,
  fontSize = 64,
  color = PALETTE.white,
  x = "(w-text_w)/2",
  y = "h*0.12",
  box = true,
  boxColor = PALETTE.shadow,
  boxBorder = 24,
  borderWidth = 0,
  borderColor = PALETTE.black,
  enable = null,
  alpha = null,
  lineSpacing = 12,
}) {
  const prepared = escapeDrawtext(toVisualOrder(text));
  if (!prepared.trim()) return null;

  const options = [
    `text='${prepared}'`,
    `fontsize=${fontSize}`,
    `fontcolor=${color}`,
    `x=${x}`,
    `y=${y}`,
    `line_spacing=${lineSpacing}`,
  ];
  if (font) options.push(`fontfile=${escapeFontPath(font)}`);
  if (box) options.push("box=1", `boxcolor=${boxColor}`, `boxborderw=${boxBorder}`);
  if (borderWidth > 0) options.push(`borderw=${borderWidth}`, `bordercolor=${borderColor}`);
  if (enable) options.push(`enable='${enable}'`);
  if (alpha !== null) options.push(`alpha='${alpha}'`);

  return `drawtext=${options.join(":")}`;
}

/**
 * A wrapped caption, one drawtext per line.
 *
 * drawtext cannot be handed a newline through the filtergraph without escaping
 * that varies by platform, and collapsing the lines into one instead scrambles
 * RTL text: the second line ends up to the left of the first, so a Hebrew
 * reader hits it first. Stacking separate filters keeps the reading order and
 * the vertical layout both correct.
 */
function drawtextBlock({ lines, fontSize = 64, y = "h*0.12", lineHeight = 1.28, ...rest }) {
  const list = (Array.isArray(lines) ? lines : String(lines || "").split("\n"))
    .map((line) => String(line).trim())
    .filter(Boolean);

  const step = Math.round(fontSize * lineHeight);
  return list
    .map((line, index) =>
      drawtext({ ...rest, text: line, fontSize, y: index === 0 ? y : `${y}+${index * step}` })
    )
    .filter(Boolean);
}

/** Fills the target frame from any source aspect ratio without letterboxing. */
function fillFrame(width, height, { fps = 30 } = {}) {
  return [
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    `fps=${fps}`,
    "setsar=1",
    "format=yuv420p",
  ];
}

/** Slow push-in that gives a still cover a sense of motion. */
function slowZoom(width, height, { fps = 30, rate = 0.0008, max = 1.18 } = {}) {
  return [
    `scale=${Math.round(width * 1.5)}:${Math.round(height * 1.5)}:force_original_aspect_ratio=increase`,
    `crop=${Math.round(width * 1.5)}:${Math.round(height * 1.5)}`,
    `zoompan=z='min(zoom+${rate},${max})':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${fps}`,
    "setsar=1",
  ];
}

/**
 * Brightness pulse locked to the beat grid. A decaying exponential on each beat
 * reads as a flash on the kick, and unlike a per-frame overlay it costs nothing.
 */
function beatPulse({ bpm, offsetSeconds = 0, strength = 0.12, decay = 11 }) {
  if (!bpm || bpm <= 0) return null;
  const period = 60 / bpm;
  // Beat phase is reported in (-beat/2, beat/2]; fold it into [0, beat) so the
  // expression never ends up with a double negative.
  const offset = ((Number(offsetSeconds || 0) % period) + period) % period;
  // eval=frame is required: eq evaluates its expressions once at init otherwise,
  // which freezes the pulse at whatever brightness frame zero happened to have.
  return `eq=eval=frame:brightness='${strength}*exp(-${decay}*mod(t+${period.toFixed(6)}-${offset.toFixed(4)},${period.toFixed(6)}))'`;
}

function progressBar({ width, height, durationSeconds, color = PALETTE.accent, thickness = 8 }) {
  const seconds = Math.max(0.1, durationSeconds);
  return `drawbox=x=0:y=${height - thickness}:w='${width}*t/${seconds.toFixed(3)}':h=${thickness}:color=${color}:t=fill`;
}

module.exports = {
  FilterGraph,
  drawtext,
  drawtextBlock,
  fillFrame,
  slowZoom,
  beatPulse,
  progressBar,
  PALETTE,
};
