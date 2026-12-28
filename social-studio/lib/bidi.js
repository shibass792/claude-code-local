"use strict";

/**
 * FFmpeg's drawtext filter draws glyphs in logical order with no bidi pass, so
 * Hebrew burned into a clip comes out mirrored. This module reorders a string
 * into visual order before it reaches the filter graph.
 *
 * The HTML UI does not need any of this - the browser does bidi itself. This is
 * only for text rendered into pixels.
 */

const RTL_RANGE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\uFB1D-\uFDFD\uFE70-\uFEFF]/;
const LTR_RANGE = /[A-Za-z0-9\u00C0-\u024F]/;

const MIRRORED = new Map([
  ["(", ")"], [")", "("],
  ["[", "]"], ["]", "["],
  ["{", "}"], ["}", "{"],
  ["<", ">"], [">", "<"],
]);

function classify(char) {
  if (RTL_RANGE.test(char)) return "R";
  if (LTR_RANGE.test(char)) return "L";
  return "N";
}

/**
 * Paragraph direction comes from the first strong *letter*. Digits are numbers,
 * not a direction: "142 BPM בפסייטראנס" is still a Hebrew line.
 */
function isRtl(text) {
  for (const char of String(text)) {
    if (RTL_RANGE.test(char)) return true;
    if (/[A-Za-z\u00C0-\u024F]/.test(char)) return false;
  }
  return false;
}

/**
 * Resolves neutral characters the way the Unicode bidi algorithm does: a run of
 * neutrals between two strong characters of the same direction joins them,
 * otherwise it takes the paragraph direction. Getting this wrong is what
 * swallows the space between a Hebrew word and a BPM number.
 */
function toRuns(line, paragraphDirection) {
  const chars = [...line];
  const classes = chars.map(classify);

  for (let i = 0; i < classes.length; i += 1) {
    if (classes[i] !== "N") continue;
    let end = i;
    while (end + 1 < classes.length && classes[end + 1] === "N") end += 1;

    const before = i > 0 ? classes[i - 1] : null;
    const after = end + 1 < classes.length ? classes[end + 1] : null;
    const resolved = before && after && before === after ? before : paragraphDirection;

    for (let j = i; j <= end; j += 1) classes[j] = resolved;
    i = end;
  }

  const runs = [];
  for (let i = 0; i < chars.length; i += 1) {
    const last = runs.at(-1);
    if (last && last.dir === classes[i]) last.text += chars[i];
    else runs.push({ dir: classes[i], text: chars[i] });
  }
  return runs;
}

function reverseRtlRun(text) {
  return [...text].reverse().map((char) => MIRRORED.get(char) || char).join("");
}

/**
 * Returns the string in the order drawtext should paint it left to right.
 * Latin and digit runs keep their internal order; Hebrew runs are reversed and
 * the run sequence itself is flipped for an RTL paragraph.
 */
function toVisualOrder(text) {
  if (text === null || text === undefined) return "";
  return String(text)
    .split(/\r?\n/)
    .map((line) => {
      if (!RTL_RANGE.test(line)) return line;
      const paragraphDirection = isRtl(line) ? "R" : "L";
      const runs = toRuns(line, paragraphDirection);
      const ordered = paragraphDirection === "R" ? runs.reverse() : runs;
      return ordered.map((run) => (run.dir === "R" ? reverseRtlRun(run.text) : run.text)).join("");
    })
    .join("\n");
}

/** Splits a caption into short lines that fit a 9:16 frame. */
function wrap(text, maxChars = 22) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (!line) {
      line = word;
    } else if (`${line} ${word}`.length <= maxChars) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

module.exports = { toVisualOrder, isRtl, wrap, classify };
