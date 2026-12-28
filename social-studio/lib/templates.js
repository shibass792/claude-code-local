"use strict";

const {
  FilterGraph,
  drawtext,
  drawtextBlock,
  fillFrame,
  slowZoom,
  beatPulse,
  progressBar,
  PALETTE,
} = require("./filtergraph");
const { wrap } = require("./bidi");

const BACKDROP = "0x0c0e14";

function round(value, digits = 3) {
  return Number(Number(value).toFixed(digits));
}

/**
 * The visual bed: a supplied video, a cover still with a slow push-in, or a
 * flat backdrop. Every template starts from one of these so a missing asset
 * degrades instead of failing.
 */
function background(ctx, graph, { durationSeconds, pulse = true, pulseStrength = null }) {
  const { assets, format, fps, analysis } = ctx;
  const inputs = [];
  let label;

  if (assets.video) {
    // Loop the footage: a short studio clip should fill the whole edit.
    inputs.push("-stream_loop", "-1", "-t", String(durationSeconds), "-i", assets.video);
    const index = ctx.nextInput();
    label = graph.chain([`${index}:v`], fillFrame(format.width, format.height, { fps }));
  } else if (assets.image) {
    inputs.push("-loop", "1", "-t", String(durationSeconds), "-i", assets.image);
    const index = ctx.nextInput();
    label = graph.chain([`${index}:v`], [
      ...slowZoom(format.width, format.height, { fps }),
      "format=yuv420p",
    ]);
  } else {
    inputs.push(
      "-f", "lavfi",
      "-t", String(durationSeconds),
      "-i", `color=c=${BACKDROP}:s=${format.width}x${format.height}:r=${fps}`
    );
    const index = ctx.nextInput();
    label = graph.chain([`${index}:v`], ["format=yuv420p"]);
  }

  if (pulse) {
    const filter = beatPulse({
      bpm: analysis?.bpm,
      offsetSeconds: analysis?.beatOffsetSeconds,
      // Footage already moves, so it needs less help than a still cover.
      strength: pulseStrength ?? (assets.video ? 0.08 : 0.14),
    });
    if (filter) label = graph.chain([label], [filter]);
  }

  return { inputs, label };
}

/** Audio input trimmed with a fast input seek, split when a filter also needs it. */
function trimmedAudio(ctx, { file, startSeconds, durationSeconds }) {
  const inputs = [];
  if (startSeconds > 0) inputs.push("-ss", String(round(startSeconds)));
  inputs.push("-t", String(round(durationSeconds)), "-i", file);
  return { inputs, index: null };
}

function hookLines(text, format) {
  const maxChars = format.width >= format.height ? 34 : 20;
  return wrap(text, maxChars).slice(0, 3);
}

function titleOverlay(ctx, graph, label, { text, lines, fontSize, y, enable = null, color = PALETTE.white }) {
  const filters = drawtextBlock({
    lines: lines || [text],
    font: ctx.font,
    fontSize,
    color,
    y,
    enable,
    boxBorder: Math.round(fontSize * 0.35),
  });
  return filters.length > 0 ? graph.chain([label], filters) : label;
}

/**
 * Spectrum + cover. The bars react to the actual mix, so the visual lands on
 * the drop without any manual keyframing.
 */
const dropVisualizer = {
  id: "drop-visualizer",
  name: { he: "ויזואלייזר דרופ", en: "Drop visualizer" },
  description: {
    he: "קאבר עם זום איטי, ספקטרום שמגיב לתדרים והבזק על כל קיק",
    en: "Cover with a slow push-in, a frequency spectrum and a flash on every kick",
  },
  requires: { audio: true },
  formats: ["reel", "feed", "landscape"],
  build(ctx) {
    const graph = new FilterGraph();
    const duration = ctx.clip.lengthSeconds;
    const { format, fps } = ctx;

    const bed = background(ctx, graph, { durationSeconds: duration });
    const audio = trimmedAudio(ctx, {
      file: ctx.assets.audio,
      startSeconds: ctx.clip.startSeconds,
      durationSeconds: duration,
    });
    const audioIndex = ctx.nextInput();

    // The spectrum consumes the audio, so it has to be split first.
    const outAudio = graph.label("a");
    const vizAudio = graph.label("a");
    graph.raw(`[${audioIndex}:a]asplit=2[${outAudio}][${vizAudio}]`);

    // Even dimensions keep yuv420p and the overlay maths happy.
    const spectrumHeight = Math.round((format.height * 0.26) / 2) * 2;
    const spectrum = graph.chain([vizAudio], [
      `showfreqs=mode=bar:ascale=log:fscale=log:win_size=1024:size=${format.width}x${spectrumHeight}:colors=${PALETTE.primary}|${PALETTE.accent}:rate=${fps}`,
      "format=rgba",
      "colorchannelmixer=aa=0.85",
    ]);

    let video = graph.chain(
      [bed.label, spectrum],
      [`overlay=x=0:y=${format.height - spectrumHeight}:shortest=0`]
    );
    video = titleOverlay(ctx, graph, video, {
      text: hookLines(ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.062),
      y: "h*0.09",
    });
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return {
      inputs: [...bed.inputs, ...audio.inputs],
      graph,
      video,
      audio: outAudio,
      durationSeconds: duration,
    };
  },
};

/** Split screen: the DAW on top, the artwork underneath. */
const studioPip = {
  id: "studio-pip",
  name: { he: "מסך מפוצל אולפן", en: "Studio split screen" },
  description: {
    he: "הקלטת מסך מהדאו בחלק העליון וקאבר מונפש בתחתון",
    en: "A DAW screen recording on top with the animated cover below",
  },
  requires: { audio: true, video: true },
  formats: ["reel", "feed"],
  build(ctx) {
    const graph = new FilterGraph();
    const duration = ctx.clip.lengthSeconds;
    const { format, fps } = ctx;
    const topHeight = Math.round((format.height * 0.55) / 2) * 2;
    const bottomHeight = format.height - topHeight;

    const inputs = ["-stream_loop", "-1", "-t", String(duration), "-i", ctx.assets.video];
    const videoIndex = ctx.nextInput();
    const top = graph.chain([`${videoIndex}:v`], fillFrame(format.width, topHeight, { fps }));

    let bottom;
    if (ctx.assets.image) {
      inputs.push("-loop", "1", "-t", String(duration), "-i", ctx.assets.image);
      const imageIndex = ctx.nextInput();
      bottom = graph.chain([`${imageIndex}:v`], [
        ...slowZoom(format.width, bottomHeight, { fps, rate: 0.0005, max: 1.12 }),
        "format=yuv420p",
      ]);
    } else {
      inputs.push(
        "-f", "lavfi",
        "-t", String(duration),
        "-i", `color=c=${BACKDROP}:s=${format.width}x${bottomHeight}:r=${fps}`
      );
      const colorIndex = ctx.nextInput();
      bottom = graph.chain([`${colorIndex}:v`], ["format=yuv420p"]);
    }

    const audio = trimmedAudio(ctx, {
      file: ctx.assets.audio,
      startSeconds: ctx.clip.startSeconds,
      durationSeconds: duration,
    });
    const audioIndex = ctx.nextInput();

    let video = graph.chain([top, bottom], ["vstack=inputs=2", "setsar=1"]);
    video = titleOverlay(ctx, graph, video, {
      text: hookLines(ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.055),
      y: `h*0.5-${Math.round(format.width * 0.055)}`,
    });
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return {
      inputs: [...inputs, ...audio.inputs],
      graph,
      video,
      audio: `${audioIndex}:a`,
      durationSeconds: duration,
    };
  },
};

/**
 * Word-by-word captions. Timings come from the beat grid when none are
 * supplied, so the words land on the rhythm rather than at a fixed rate.
 */
const kineticCaptions = {
  id: "kinetic-captions",
  name: { he: "כתוביות קינטיות", en: "Kinetic captions" },
  description: {
    he: "מילה-אחר-מילה בסנכרון לביט, עם הדגשת מילות מפתח",
    en: "Word by word in time with the beat, with keywords highlighted",
  },
  requires: { audio: true },
  formats: ["reel", "feed", "landscape"],
  build(ctx) {
    const graph = new FilterGraph();
    const duration = ctx.clip.lengthSeconds;
    const { format } = ctx;

    const bed = background(ctx, graph, { durationSeconds: duration });
    const audio = trimmedAudio(ctx, {
      file: ctx.assets.audio,
      startSeconds: ctx.clip.startSeconds,
      durationSeconds: duration,
    });
    const audioIndex = ctx.nextInput();

    let video = bed.label;
    for (const word of wordTimings(ctx, duration)) {
      const filter = drawtext({
        text: word.text,
        font: ctx.font,
        fontSize: Math.round(format.width * (word.emphasis ? 0.085 : 0.068)),
        color: word.emphasis ? PALETTE.accent : PALETTE.white,
        y: "h*0.62",
        boxBorder: Math.round(format.width * 0.03),
        enable: `between(t,${round(word.start)},${round(word.end)})`,
      });
      if (filter) video = graph.chain([video], [filter]);
    }
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return {
      inputs: [...bed.inputs, ...audio.inputs],
      graph,
      video,
      audio: `${audioIndex}:a`,
      durationSeconds: duration,
    };
  },
};

const EMPHASIS_WORDS = /^(drop|bass|wait|new|free|secret|סוד|דרופ|באס|חינם|חכו|טריק)/i;

function wordTimings(ctx, duration) {
  if (Array.isArray(ctx.text.words) && ctx.text.words.length > 0) {
    return ctx.text.words
      .filter((w) => w && w.text)
      .map((w) => ({
        text: w.text,
        start: Math.max(0, Number(w.start) || 0),
        end: Math.min(duration, Number(w.end) || duration),
        emphasis: Boolean(w.emphasis) || EMPHASIS_WORDS.test(w.text),
      }));
  }

  const words = String(ctx.text.hook || "").trim().split(/\s+/).filter(Boolean).slice(0, 12);
  if (words.length === 0) return [];

  // Two beats per word keeps captions readable at dance tempo.
  const bpm = ctx.analysis?.bpm || 140;
  const perWord = Math.max(0.35, Math.min((60 / bpm) * 2, duration / words.length));
  return words.map((text, index) => ({
    text,
    start: index * perWord,
    end: Math.min(duration, (index + 1) * perWord),
    emphasis: EMPHASIS_WORDS.test(text),
  }));
}

/**
 * Teaser of the drop, then the track from the top. Short-form retention is
 * decided in the first three seconds, so the payoff goes first.
 */
const hookFirst = {
  id: "hook-first",
  name: { he: "הוק לפני הכל", en: "Hook first" },
  description: {
    he: "טיזר של הדרופ בפתיחה ואז הטראק מההתחלה",
    en: "A teaser of the drop up front, then the track from the start",
  },
  requires: { audio: true },
  formats: ["reel", "feed", "landscape"],
  build(ctx) {
    const graph = new FilterGraph();
    const { format, analysis } = ctx;
    const teaser = Math.min(3, Math.max(1.5, (60 / (analysis?.bpm || 140)) * 4));
    const body = ctx.clip.lengthSeconds;
    const duration = round(teaser + body);

    const bed = background(ctx, graph, { durationSeconds: duration });
    const inputs = ["-i", ctx.assets.audio];
    const audioIndex = ctx.nextInput();

    const dropAt = Math.max(0, analysis?.drop?.seconds || ctx.clip.startSeconds);
    const teaseSource = graph.label("a");
    const bodySource = graph.label("a");
    graph.raw(`[${audioIndex}:a]asplit=2[${teaseSource}][${bodySource}]`);

    const tease = graph.chain([teaseSource], [
      `atrim=start=${round(dropAt)}:duration=${round(teaser)}`,
      "asetpts=N/SR/TB",
      `afade=t=out:st=${round(teaser - 0.25)}:d=0.25`,
    ]);
    const main = graph.chain([bodySource], [
      `atrim=start=${round(ctx.clip.startSeconds)}:duration=${round(body)}`,
      "asetpts=N/SR/TB",
    ]);
    const audio = graph.label("a");
    graph.raw(`[${tease}][${main}]concat=n=2:v=0:a=1[${audio}]`);

    let video = titleOverlay(ctx, graph, bed.label, {
      text: hookLines(ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.07),
      y: "h*0.4",
      enable: `lt(t,${round(teaser)})`,
      color: PALETTE.accent,
    });
    video = titleOverlay(ctx, graph, video, {
      text: hookLines(ctx.text.title || ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.055),
      y: "h*0.09",
      enable: `gte(t,${round(teaser)})`,
    });
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return { inputs: [...bed.inputs, ...inputs], graph, video, audio, durationSeconds: duration };
  },
};

/** Dry versus mastered, same bars, with the label switching at the halfway point. */
const beforeAfter = {
  id: "before-after",
  name: { he: "לפני ואחרי מיקס", en: "Before vs after" },
  description: {
    he: "אותם ברים פעמיים - קודם יבש ואז אחרי המיקס והמאסטר",
    en: "The same bars twice - dry first, then after the mix and master",
  },
  requires: { audio: true, audioB: true },
  formats: ["reel", "feed", "landscape"],
  build(ctx) {
    const graph = new FilterGraph();
    const { format } = ctx;
    const half = round(ctx.clip.lengthSeconds / 2);
    const duration = round(half * 2);

    const bed = background(ctx, graph, { durationSeconds: duration });
    const inputs = ["-i", ctx.assets.audio, "-i", ctx.assets.audioB];
    const dryIndex = ctx.nextInput();
    const wetIndex = ctx.nextInput();

    const dry = graph.chain([`${dryIndex}:a`], [
      `atrim=start=${round(ctx.clip.startSeconds)}:duration=${half}`,
      "asetpts=N/SR/TB",
    ]);
    const wet = graph.chain([`${wetIndex}:a`], [
      `atrim=start=${round(ctx.clip.startSeconds)}:duration=${half}`,
      "asetpts=N/SR/TB",
    ]);
    const audio = graph.label("a");
    graph.raw(`[${dry}][${wet}]concat=n=2:v=0:a=1[${audio}]`);

    let video = titleOverlay(ctx, graph, bed.label, {
      text: ctx.text.labelBefore || "DRY",
      fontSize: Math.round(format.width * 0.11),
      y: "h*0.42",
      enable: `lt(t,${half})`,
    });
    video = titleOverlay(ctx, graph, video, {
      text: ctx.text.labelAfter || "ShiBass MASTER",
      fontSize: Math.round(format.width * 0.085),
      y: "h*0.42",
      enable: `gte(t,${half})`,
      color: PALETTE.accent,
    });
    video = titleOverlay(ctx, graph, video, {
      text: hookLines(ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.05),
      y: "h*0.09",
    });
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return { inputs: [...bed.inputs, ...inputs], graph, video, audio, durationSeconds: duration };
  },
};

/** Cheapest template and the safe fallback: cover, hook, beat flash. */
const beatFlash = {
  id: "beat-flash",
  name: { he: "הבזקי ביט", en: "Beat flash" },
  description: {
    he: "קאבר עם הבזק חזק על כל קיק וכיתוב הוק גדול",
    en: "Cover with a hard flash on every kick and a big hook line",
  },
  requires: { audio: true },
  formats: ["reel", "feed", "landscape"],
  build(ctx) {
    const graph = new FilterGraph();
    const duration = ctx.clip.lengthSeconds;
    const { format } = ctx;

    const bed = background(ctx, graph, { durationSeconds: duration, pulseStrength: 0.22 });
    const audio = trimmedAudio(ctx, {
      file: ctx.assets.audio,
      startSeconds: ctx.clip.startSeconds,
      durationSeconds: duration,
    });
    const audioIndex = ctx.nextInput();

    let video = titleOverlay(ctx, graph, bed.label, {
      text: hookLines(ctx.text.hook, format),
      fontSize: Math.round(format.width * 0.075),
      y: "h*0.38",
    });
    video = graph.chain([video], [
      progressBar({ width: format.width, height: format.height, durationSeconds: duration }),
    ]);

    return {
      inputs: [...bed.inputs, ...audio.inputs],
      graph,
      video,
      audio: `${audioIndex}:a`,
      durationSeconds: duration,
    };
  },
};

const TEMPLATES = [dropVisualizer, beatFlash, kineticCaptions, hookFirst, studioPip, beforeAfter];
const BY_ID = new Map(TEMPLATES.map((t) => [t.id, t]));

function list() {
  return TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    requires: t.requires,
    formats: t.formats,
  }));
}

function get(id) {
  const template = BY_ID.get(id);
  if (!template) throw new Error(`Unknown template: ${id}`);
  return template;
}

function missingAssets(template, assets = {}) {
  return Object.entries(template.requires || {})
    .filter(([name, required]) => required && !assets[name])
    .map(([name]) => name);
}

/** Templates usable with the assets actually on hand, best first. */
function usableFor(assets = {}) {
  return TEMPLATES.filter((t) => missingAssets(t, assets).length === 0).map((t) => t.id);
}

module.exports = { TEMPLATES, list, get, missingAssets, usableFor };
