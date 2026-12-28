"use strict";

const templates = require("./templates");

/**
 * Turns "this structure worked for someone else" into "render this edit from my
 * own material". Structure is borrowed - the hook type, the cut rate, the call
 * to action - and every frame and word is the artist's own.
 */

const FALLBACK_ORDER = ["drop-visualizer", "beat-flash", "kinetic-captions", "hook-first"];

/** Cut rate maps to clip length: fast structures need a short clip to hold up. */
const LENGTH_FOR_PACING = {
  "fast-cuts": 15,
  medium: 30,
  "single-shot": 30,
};

const FORMATS_FOR_HOOK = {
  tutorial: ["reel", "feed", "landscape"],
  "before-after": ["reel", "feed"],
  mystery: ["reel"],
  countdown: ["reel", "feed"],
  default: ["reel", "feed"],
};

function chooseTemplate(preferred, assets) {
  const usable = templates.usableFor(assets);
  if (usable.length === 0) {
    throw new Error("No template can run with these assets - an audio file is the minimum");
  }
  if (preferred && usable.includes(preferred)) return preferred;
  return FALLBACK_ORDER.find((id) => usable.includes(id)) || usable[0];
}

/**
 * Picks the clip window. suggestClips() already anchors each window just before
 * the drop; this only chooses which length the structure calls for.
 */
function chooseClip(analysis, lengthSeconds) {
  const clips = analysis?.clips || [];
  const exact = clips.find((c) => c.lengthSeconds === lengthSeconds);
  if (exact) return exact;

  const sorted = [...clips].sort(
    (a, b) => Math.abs(a.lengthSeconds - lengthSeconds) - Math.abs(b.lengthSeconds - lengthSeconds)
  );
  if (sorted.length > 0) return sorted[0];

  const duration = analysis?.durationSeconds || lengthSeconds;
  const length = Math.min(lengthSeconds, Math.max(4, duration));
  const dropAt = analysis?.drop?.seconds || 0;
  const start = Math.max(0, Math.min(dropAt - length * 0.25, duration - length));
  return {
    lengthSeconds: length,
    startSeconds: Number(start.toFixed(3)),
    endSeconds: Number((start + length).toFixed(3)),
    dropOffsetSeconds: Number(Math.max(0, dropAt - start).toFixed(3)),
  };
}

/** A plan is everything the renderer and the approval queue need, and nothing more. */
function planFromIdea({ idea = null, assets, analysis = null, title = "", formats = null } = {}) {
  const templateId = chooseTemplate(idea?.suggestedTemplateId, assets);
  const template = templates.get(templateId);
  const pacing = idea?.pacing || "medium";
  const lengthSeconds = LENGTH_FOR_PACING[pacing] || 30;
  const clip = chooseClip(analysis, lengthSeconds);

  const requested = formats || FORMATS_FOR_HOOK[idea?.hookType] || FORMATS_FOR_HOOK.default;
  const supported = requested.filter((format) => template.formats.includes(format));

  return {
    templateId,
    clip,
    formats: supported.length > 0 ? supported : [template.formats[0]],
    title,
    pacing,
    inspiration: idea
      ? {
          postId: idea.postId,
          artist: idea.artist,
          url: idea.url,
          hookType: idea.hookType,
          hookLabel: idea.hookLabel,
          strategy: idea.strategy,
          cta: idea.cta,
          outlierScore: idea.outlierScore,
          pacing: idea.pacing,
        }
      : null,
  };
}

/**
 * A batch of distinct plans for one track: different structures and lengths, so
 * the approval queue offers a real choice instead of the same edit four times.
 */
function buildPlans({ assets, analysis = null, title = "", ideas = [], count = 3, formats = null } = {}) {
  const plans = [];
  const usedTemplates = new Set();

  for (const idea of ideas) {
    if (plans.length >= count) break;
    const plan = planFromIdea({ idea, assets, analysis, title, formats });
    if (usedTemplates.has(`${plan.templateId}:${plan.clip.lengthSeconds}`)) continue;
    usedTemplates.add(`${plan.templateId}:${plan.clip.lengthSeconds}`);
    plans.push(plan);
  }

  // Fill the rest from the templates the assets allow, so a first run with an
  // empty radar still produces a varied queue. Pairing each template with a
  // different length first means three variants are three different edits, not
  // the same visual at three durations.
  const usable = templates.usableFor(assets);
  const lengths = [15, 30, 60];
  const combos = usable.map((templateId, index) => [templateId, lengths[index % lengths.length]]);
  for (const templateId of usable) {
    for (const lengthSeconds of lengths) combos.push([templateId, lengthSeconds]);
  }

  for (const [templateId, lengthSeconds] of combos) {
    if (plans.length >= count) break;
    const key = `${templateId}:${lengthSeconds}`;
    if (usedTemplates.has(key)) continue;
    const clip = chooseClip(analysis, lengthSeconds);
    if (clip.lengthSeconds < 4) continue;
    usedTemplates.add(key);
    const template = templates.get(templateId);
    const requested = (formats || FORMATS_FOR_HOOK.default).filter((f) => template.formats.includes(f));
    plans.push({
      templateId,
      clip,
      formats: requested.length > 0 ? requested : [template.formats[0]],
      title,
      pacing: clip.lengthSeconds <= 15 ? "fast-cuts" : "medium",
      inspiration: null,
    });
  }

  return plans;
}

module.exports = { planFromIdea, buildPlans, chooseTemplate, chooseClip, LENGTH_FOR_PACING };
