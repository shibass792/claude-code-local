"use strict";

const crypto = require("crypto");

/**
 * Hooks, captions and hashtags.
 *
 * A local Ollama model writes them when one is running. When it is not - and on
 * a studio machine it often is not - the offline bank takes over. The fallback
 * is deterministic: the same campaign always gets the same copy, so a re-render
 * does not silently change what the human already read and approved.
 */

const HASHTAG_PACKS = {
  psytrance: [
    "#psytrance", "#psy", "#trance", "#progressivepsytrance", "#fullon",
    "#electronicmusic", "#producerlife", "#musicproduction", "#studiolife", "#bassmusic",
  ],
  techno: ["#techno", "#technomusic", "#electronicmusic", "#producerlife", "#studiolife", "#basslines"],
  dnb: ["#dnb", "#drumandbass", "#neurofunk", "#electronicmusic", "#producerlife", "#studiolife"],
  house: ["#house", "#housemusic", "#techhouse", "#electronicmusic", "#producerlife", "#studiolife"],
};

const CRAFT_TAGS = ["#cubase", "#abletonlive", "#serum", "#mixingandmastering", "#sounddesign", "#lowend"];

/** Hook banks per template. Placeholders: {bpm} {title} {genre} */
const HOOKS = {
  "drop-visualizer": {
    he: [
      "חכו לדרופ ב-{bpm} BPM",
      "הלואו-אנד הזה יצא בדיוק כמו שרציתי",
      "הסאב הזה מזיז את החדר",
      "תשמעו מה קורה בשנייה ה-8",
    ],
    en: [
      "Wait for the drop at {bpm} BPM",
      "This low end finally sits right",
      "The sub moves the whole room",
      "Listen to what happens at 0:08",
    ],
  },
  "beat-flash": {
    he: ["הקיק הזה ב-{bpm} BPM", "{bpm} BPM של אנרגיה נקייה", "הגרוב הזה לא מרפה"],
    en: ["This kick at {bpm} BPM", "{bpm} BPM of clean energy", "This groove does not let go"],
  },
  "kinetic-captions": {
    he: ["3 שכבות בלואו-אנד", "ככה בניתי את הבאס הזה", "הטריק שפתר לי את המיקס"],
    en: ["3 layers in the low end", "How I built this bass", "The trick that fixed my mix"],
  },
  "hook-first": {
    he: ["קודם הדרופ, אחר כך ההסבר", "מהסוף להתחלה: {title}", "הדרופ ראשון כי אין זמן"],
    en: ["Drop first, explanation after", "End to start: {title}", "Drop first, no time to waste"],
  },
  "studio-pip": {
    he: ["איך בניתי את הסאונד הזה", "מבט לתוך הפרויקט", "ככה זה נראה מבפנים"],
    en: ["How I built this sound", "Inside the project", "This is what it looks like from the inside"],
  },
  "before-after": {
    he: ["לפני ואחרי המאסטר", "אותם ברים, מיקס אחר", "יבש מול ShiBass Master"],
    en: ["Before and after the master", "Same bars, different mix", "Dry vs ShiBass Master"],
  },
};

const CTAS = {
  he: [
    "שמרו את זה לסשן הבא",
    "תגיבו TRACK ואשלח את הקישור",
    "שתפו למי שחייב לשמוע את זה",
    "עוקבים לעוד טריקים מהאולפן",
  ],
  en: [
    "Save this for your next session",
    "Comment TRACK and I will send the link",
    "Share it with whoever needs to hear this",
    "Follow for more from the studio",
  ],
};

const CONTEXT = {
  he: ["נכתב ונמקסס אצלי באולפן", "הכל מקומי, בלי תוספים בענן", "{genre} כמו שאני אוהב"],
  en: ["Written and mixed in my studio", "All local, no cloud plugins", "{genre} the way I like it"],
};

/** Stable index into a bank, so the same campaign always gets the same copy. */
function pick(bank, seed, salt = "") {
  if (!bank || bank.length === 0) return "";
  const digest = crypto.createHash("sha256").update(`${seed}:${salt}`).digest();
  return bank[digest.readUInt32BE(0) % bank.length];
}

function fill(template, vars) {
  return String(template || "").replace(/\{(\w+)\}/g, (_match, key) =>
    vars[key] === undefined || vars[key] === null ? "" : String(vars[key])
  );
}

function hashtagsFor(genre, seed, count = 8) {
  const pack = HASHTAG_PACKS[genre] || HASHTAG_PACKS.psytrance;
  const pool = [...pack, ...CRAFT_TAGS];
  const digest = crypto.createHash("sha256").update(`tags:${seed}`).digest();
  const chosen = [];
  for (let i = 0; chosen.length < Math.min(count, pool.length) && i < pool.length * 4; i += 1) {
    const tag = pool[digest[i % digest.length] % pool.length];
    if (!chosen.includes(tag)) chosen.push(tag);
  }
  return chosen;
}

function extractJson(text) {
  const start = String(text).indexOf("{");
  const end = String(text).lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(String(text).slice(start, end + 1));
  } catch {
    return null;
  }
}

function buildPrompt({ templateId, analysis, title, genre, inspiration, artistName }) {
  const inspirationBlock = inspiration
    ? `A post in the same genre that recently over-performed used this structure:
- hook type: ${inspiration.hookType || "unknown"}
- pacing: ${inspiration.pacing || "unknown"}
- call to action: ${inspiration.cta || "none"}
Reuse the structure, never the wording.`
    : "";

  return `You write short-form social copy for ${artistName || "an electronic music producer"}.

Track: ${title || "untitled"}
Genre: ${genre}
Tempo: ${analysis?.bpm ? `${Math.round(analysis.bpm)} BPM` : "unknown"}
Edit style: ${templateId}
${inspirationBlock}

Return ONLY a JSON object with these keys and nothing else:
{
  "hook": "under 42 characters, burned into the first frames, no hashtags",
  "captionHe": "2 short lines in natural Hebrew, ending with a call to action",
  "captionEn": "2 short lines in English, ending with a call to action",
  "hashtags": ["8", "lowercase", "hashtags", "with", "the", "hash", "sign"]
}`;
}

class Creative {
  constructor({ config, logger = null, fetchImpl = null } = {}) {
    this.config = config;
    this.logger = logger;
    this.fetch = fetchImpl || globalThis.fetch;
  }

  /** Deterministic copy that needs no model and never fails. */
  offline({ templateId = "beat-flash", analysis = null, title = "", genre = null, seed = null } = {}) {
    const resolvedGenre = genre || this.config?.creative?.genre || "psytrance";
    const key = seed || `${templateId}|${title}|${Math.round(analysis?.bpm || 0)}`;
    const vars = {
      bpm: analysis?.bpm ? Math.round(analysis.bpm) : 140,
      title: title || "ShiBass",
      genre: resolvedGenre,
    };

    const bank = HOOKS[templateId] || HOOKS["beat-flash"];
    const hook = fill(pick(bank.he, key, "hook-he"), vars);
    const hookEn = fill(pick(bank.en, key, "hook-en"), vars);
    const tags = hashtagsFor(resolvedGenre, key);

    return {
      hook,
      hookEn,
      captionHe: [
        `${hook} 🔊`,
        fill(pick(CONTEXT.he, key, "ctx-he"), vars),
        pick(CTAS.he, key, "cta-he"),
      ].join("\n"),
      captionEn: [
        `${hookEn} 🔊`,
        fill(pick(CONTEXT.en, key, "ctx-en"), vars),
        pick(CTAS.en, key, "cta-en"),
      ].join("\n"),
      hashtags: tags.join(" "),
      source: "offline",
    };
  }

  async #askOllama(prompt) {
    const { ollamaUrl, model, timeoutMs } = this.config.creative;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetch(`${ollamaUrl.replace(/\/$/, "")}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0.8 } }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
      const payload = await response.json();
      return extractJson(payload.response || "");
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Model copy when a model answers, offline copy otherwise. Any field the
   * model leaves out or returns malformed is filled from the offline bank, so
   * the caller always receives a complete, publishable set.
   */
  async generate(input = {}) {
    const fallback = this.offline(input);
    if (!this.config?.creative?.allowOfflineFallback && !this.fetch) {
      throw new Error("No fetch implementation and offline fallback disabled");
    }

    let generated = null;
    try {
      generated = await this.#askOllama(
        buildPrompt({
          templateId: input.templateId,
          analysis: input.analysis,
          title: input.title,
          genre: input.genre || this.config?.creative?.genre || "psytrance",
          inspiration: input.inspiration,
          artistName: input.artistName,
        })
      );
    } catch (err) {
      if (this.logger) this.logger.debug(`creative model unavailable, using offline bank: ${err.message}`);
    }

    if (!generated) return fallback;

    const hashtags = Array.isArray(generated.hashtags)
      ? generated.hashtags
          .map((tag) => String(tag).trim())
          .filter(Boolean)
          .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
          .join(" ")
      : String(generated.hashtags || "").trim();

    const clean = (value, max) => {
      const text = String(value || "").trim();
      return text && text.length <= max ? text : "";
    };

    return {
      hook: clean(generated.hook, 60) || fallback.hook,
      hookEn: clean(generated.hookEn, 60) || fallback.hookEn,
      captionHe: clean(generated.captionHe, 1200) || fallback.captionHe,
      captionEn: clean(generated.captionEn, 1200) || fallback.captionEn,
      hashtags: hashtags || fallback.hashtags,
      source: "ollama",
    };
  }

  async available() {
    try {
      const url = `${this.config.creative.ollamaUrl.replace(/\/$/, "")}/api/tags`;
      const response = await this.fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
      const payload = await response.json();
      const models = (payload.models || []).map((m) => m.name);
      return {
        ok: true,
        models,
        hasConfiguredModel: models.some((name) => name.startsWith(this.config.creative.model)),
      };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }
}

module.exports = { Creative, HASHTAG_PACKS, HOOKS, CTAS, extractJson, hashtagsFor, buildPrompt };
