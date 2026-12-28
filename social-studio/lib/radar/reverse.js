"use strict";

/**
 * Takes a post that over-performed apart and describes *why* it worked, in
 * terms the remix engine can act on: what kind of hook opened it, how fast it
 * was cut, and what it asked the viewer to do.
 *
 * Structure is reusable. Wording is not, and is deliberately never copied.
 */

const HOOK_PATTERNS = [
  {
    type: "mystery",
    weight: 3,
    label: { he: "הוק מסתורין", en: "Mystery hook" },
    note: {
      he: "מסתיר את הזיהוי כדי לייצר הצפת תגובות",
      en: "Withholds the ID to farm comments",
    },
    patterns: [/track id/i, /unreleased/i, /what is this/i, /id\?/i, /מה הטראק/, /לא יצא/, /טראק חדש/],
  },
  {
    type: "tutorial",
    weight: 3,
    label: { he: "טיפ הפקה", en: "Production tip" },
    note: {
      he: "טריגר שמירות - מפיקים שומרים לסשן הבא",
      en: "Save trigger - producers keep it for the next session",
    },
    patterns: [/how i /i, /secret/i, /trick/i, /you need to know/i, /tutorial/i, /tip/i, /איך /, /סוד/, /טריק/, /ככה /],
  },
  {
    type: "before-after",
    weight: 2,
    label: { he: "לפני ואחרי", en: "Before and after" },
    note: {
      he: "השוואה שמחזיקה צפייה עד השנייה השנייה",
      en: "A comparison that holds attention to the second half",
    },
    patterns: [/before/i, /after/i, /vs\.?/i, /dry/i, /לפני/, /אחרי/, /מול/],
  },
  {
    type: "countdown",
    weight: 2,
    label: { he: "מתח עד הדרופ", en: "Wait for the drop" },
    note: { he: "בונה מתח ומעלה שימור צפייה", en: "Builds tension and lifts retention" },
    patterns: [/wait for/i, /wait until/i, /hold on/i, /חכו/, /רגע/, /תחזיקו/],
  },
  {
    type: "question",
    weight: 1,
    label: { he: "שאלה לקהל", en: "Question to the audience" },
    note: { he: "שאלה ישירה מזמינה תגובות", en: "A direct question invites replies" },
    patterns: [/\?$/, /which/i, /would you/i, /איזה/, /מה אתם/],
  },
  {
    type: "relatable",
    weight: 1,
    label: { he: "הזדהות", en: "Relatable" },
    note: { he: "מפיקים משתפים כי זה מדויק להם", en: "Producers share it because it is accurate" },
    patterns: [/when you/i, /every producer/i, /me when/i, /כשאתה/, /כל מפיק/, /כשסוף סוף/],
  },
  {
    type: "announcement",
    weight: 1,
    label: { he: "הכרזה", en: "Announcement" },
    note: { he: "יציאה לאוויר, הופעה או לייבל", en: "A release, a show or a label" },
    patterns: [/out now/i, /released/i, /tonight/i, /this friday/i, /יוצא/, /הופעה/, /הערב/],
  },
];

const CTA_PATTERNS = [
  { type: "comment", patterns: [/comment/i, /drop a /i, /tell me/i, /תגיבו/, /כתבו/] },
  { type: "save", patterns: [/save (this|it)/i, /keep this/i, /שמרו/] },
  { type: "share", patterns: [/share/i, /send this to/i, /tag a/i, /שתפו/, /תשלחו/] },
  { type: "follow", patterns: [/follow/i, /עוקבים/, /עקבו/] },
  { type: "link", patterns: [/link in bio/i, /out now on/i, /קישור/, /בביו/] },
];

function classifyHook(text) {
  const value = String(text || "");
  let best = null;
  for (const candidate of HOOK_PATTERNS) {
    if (candidate.patterns.some((pattern) => pattern.test(value))) {
      if (!best || candidate.weight > best.weight) best = candidate;
    }
  }
  if (!best) {
    return { type: "unknown", label: { he: "לא מזוהה", en: "Unclassified" }, note: null };
  }
  return { type: best.type, label: best.label, note: best.note };
}

function detectCta(text) {
  const value = String(text || "");
  for (const candidate of CTA_PATTERNS) {
    if (candidate.patterns.some((pattern) => pattern.test(value))) return candidate.type;
  }
  return "none";
}

/**
 * Cut rate, from a measured cut count when the collector has one, otherwise
 * inferred from length: short-form clips that survive are cut fast.
 */
function estimatePacing({ durationSeconds = 0, cutCount = null } = {}) {
  if (cutCount !== null && durationSeconds > 0) {
    const perSecond = cutCount / durationSeconds;
    if (perSecond >= 0.8) return { pacing: "fast-cuts", cutsPerSecond: Number(perSecond.toFixed(2)) };
    if (perSecond >= 0.25) return { pacing: "medium", cutsPerSecond: Number(perSecond.toFixed(2)) };
    return { pacing: "single-shot", cutsPerSecond: Number(perSecond.toFixed(2)) };
  }
  if (durationSeconds > 0 && durationSeconds <= 12) return { pacing: "fast-cuts", cutsPerSecond: null };
  if (durationSeconds > 0 && durationSeconds <= 35) return { pacing: "medium", cutsPerSecond: null };
  return { pacing: "single-shot", cutsPerSecond: null };
}

function extractHashtags(text) {
  const matches = String(text || "").match(/#[\p{L}\p{N}_]+/gu) || [];
  return [...new Set(matches.map((tag) => tag.toLowerCase()))];
}

/** Which of our edit templates reproduces this structure. */
const TEMPLATE_FOR_HOOK = {
  mystery: "hook-first",
  tutorial: "kinetic-captions",
  "before-after": "before-after",
  countdown: "drop-visualizer",
  question: "kinetic-captions",
  relatable: "kinetic-captions",
  announcement: "beat-flash",
  unknown: "drop-visualizer",
};

function reverseEngineer(post) {
  const text = [post.title, post.caption, post.hookText].filter(Boolean).join(" ");
  const hook = classifyHook(text);
  const pacing = estimatePacing(post);

  return {
    postId: post.id,
    artist: post.artist,
    url: post.url || null,
    platform: post.platform || null,
    views: post.views || 0,
    outlierScore: post.outlierScore || 0,
    hookType: hook.type,
    hookLabel: hook.label,
    strategy: hook.note,
    cta: detectCta(text),
    ...pacing,
    durationSeconds: post.durationSeconds || null,
    hashtags: extractHashtags(text),
    suggestedTemplateId: TEMPLATE_FOR_HOOK[hook.type] || "drop-visualizer",
  };
}

module.exports = {
  classifyHook,
  detectCta,
  estimatePacing,
  extractHashtags,
  reverseEngineer,
  HOOK_PATTERNS,
  TEMPLATE_FOR_HOOK,
};
