"use strict";

const assert = require("node:assert/strict");
const { test, describe } = require("node:test");

const { planFromIdea, buildPlans, chooseTemplate, chooseClip } = require("../lib/remix");
const { analyzeBuffer } = require("../lib/audio");
const { clickTrack } = require("./helpers");

const AUDIO_ONLY = { audio: "/tmp/track.wav" };
const FULL_KIT = { audio: "/tmp/track.wav", audioB: "/tmp/dry.wav", video: "/tmp/daw.mp4", image: "/tmp/cover.png" };

const analysis = analyzeBuffer(
  clickTrack({ bpm: 140, seconds: 90, gainAt: (t) => (t < 30 ? 0.12 : 1) })
);

function idea(overrides = {}) {
  return {
    postId: "p1",
    artist: "Astrix",
    url: "https://example.com/p1",
    hookType: "tutorial",
    hookLabel: { he: "טיפ הפקה", en: "Production tip" },
    strategy: { he: "טריגר שמירות", en: "Save trigger" },
    cta: "save",
    pacing: "fast-cuts",
    outlierScore: 4.1,
    suggestedTemplateId: "kinetic-captions",
    ...overrides,
  };
}

describe("template choice", () => {
  test("honours the suggested template when the assets allow it", () => {
    assert.equal(chooseTemplate("kinetic-captions", AUDIO_ONLY), "kinetic-captions");
  });

  test("falls back when the suggested template needs assets that are missing", () => {
    // before-after needs a second audio file; audio-only material cannot run it.
    assert.equal(chooseTemplate("before-after", AUDIO_ONLY), "drop-visualizer");
  });

  test("uses the richer template once the assets exist", () => {
    assert.equal(chooseTemplate("before-after", FULL_KIT), "before-after");
  });

  test("refuses to plan with no audio at all", () => {
    assert.throws(() => chooseTemplate("beat-flash", {}), /audio file is the minimum/);
  });
});

describe("clip choice", () => {
  test("picks the analysed window matching the requested length", () => {
    const clip = chooseClip(analysis, 15);
    assert.equal(clip.lengthSeconds, 15);
    assert.ok(clip.dropOffsetSeconds >= 0 && clip.dropOffsetSeconds < 15);
  });

  test("picks the nearest available length when there is no exact match", () => {
    const clip = chooseClip(analysis, 45);
    assert.ok([30, 60].includes(clip.lengthSeconds), `got ${clip.lengthSeconds}`);
  });

  test("synthesises a window when there is no analysis", () => {
    const clip = chooseClip(null, 15);
    assert.equal(clip.lengthSeconds, 15);
    assert.equal(clip.startSeconds, 0);
  });

  test("never runs past the end of a short track", () => {
    const short = { durationSeconds: 9, drop: { seconds: 6 }, bpm: 140, clips: [] };
    const clip = chooseClip(short, 30);
    assert.ok(clip.endSeconds <= 9.01, `end ${clip.endSeconds}`);
  });
});

describe("planning from a radar idea", () => {
  test("borrows the structure and records where it came from", () => {
    const plan = planFromIdea({ idea: idea(), assets: AUDIO_ONLY, analysis, title: "Shiva Mangala" });

    assert.equal(plan.templateId, "kinetic-captions");
    assert.equal(plan.clip.lengthSeconds, 15, "fast-cuts structures get a short clip");
    assert.equal(plan.inspiration.artist, "Astrix");
    assert.equal(plan.inspiration.hookType, "tutorial");
    assert.equal(plan.inspiration.outlierScore, 4.1);
  });

  test("a mystery hook goes out as a single vertical clip", () => {
    const plan = planFromIdea({
      idea: idea({ hookType: "mystery", suggestedTemplateId: "hook-first", pacing: "medium" }),
      assets: AUDIO_ONLY,
      analysis,
    });
    assert.deepEqual(plan.formats, ["reel"]);
    assert.equal(plan.clip.lengthSeconds, 30);
  });

  test("a tutorial is also rendered landscape for YouTube", () => {
    const plan = planFromIdea({ idea: idea(), assets: AUDIO_ONLY, analysis });
    assert.deepEqual(plan.formats, ["reel", "feed", "landscape"]);
  });

  test("requested formats are filtered to what the template supports", () => {
    const plan = planFromIdea({
      idea: idea({ suggestedTemplateId: "studio-pip", hookType: "tutorial" }),
      assets: FULL_KIT,
      analysis,
      formats: ["reel", "landscape"],
    });
    // studio-pip has no landscape layout.
    assert.deepEqual(plan.formats, ["reel"]);
  });

  test("planning with no inspiration still produces a usable plan", () => {
    const plan = planFromIdea({ assets: AUDIO_ONLY, analysis, title: "Untitled" });
    assert.ok(plan.templateId);
    assert.equal(plan.inspiration, null);
    assert.ok(plan.formats.length > 0);
  });
});

describe("batch planning", () => {
  test("produces distinct edits rather than the same one repeatedly", () => {
    const plans = buildPlans({ assets: FULL_KIT, analysis, title: "T", ideas: [], count: 4 });

    assert.equal(plans.length, 4);
    const keys = plans.map((p) => `${p.templateId}:${p.clip.lengthSeconds}`);
    assert.equal(new Set(keys).size, 4);
  });

  test("each variant is a different structure, not one visual at three lengths", () => {
    const plans = buildPlans({ assets: FULL_KIT, analysis, title: "T", count: 3 });
    const structures = plans.map((p) => p.templateId);
    assert.equal(new Set(structures).size, 3, `got ${structures.join(", ")}`);
  });

  test("clip lengths also vary across the batch", () => {
    const plans = buildPlans({ assets: FULL_KIT, analysis, title: "T", count: 3 });
    const lengths = plans.map((p) => p.clip.lengthSeconds);
    assert.ok(new Set(lengths).size >= 2, `got ${lengths.join(", ")}`);
  });

  test("radar ideas lead, and the rest is filled from available templates", () => {
    const plans = buildPlans({
      assets: AUDIO_ONLY,
      analysis,
      title: "T",
      ideas: [idea(), idea({ postId: "p2", suggestedTemplateId: "hook-first", pacing: "medium" })],
      count: 4,
    });

    assert.equal(plans.length, 4);
    assert.equal(plans[0].inspiration.postId, "p1");
    assert.equal(plans[1].inspiration.postId, "p2");
    assert.equal(plans.at(-1).inspiration, null);
  });

  test("only offers templates the assets can actually drive", () => {
    const plans = buildPlans({ assets: AUDIO_ONLY, analysis, count: 6 });
    for (const plan of plans) {
      assert.ok(
        !["studio-pip", "before-after"].includes(plan.templateId),
        `${plan.templateId} needs assets that are not present`
      );
    }
  });

  test("a short track does not produce windows longer than itself", () => {
    const short = analyzeBuffer(clickTrack({ bpm: 140, seconds: 12 }));
    const plans = buildPlans({ assets: AUDIO_ONLY, analysis: short, count: 5 });
    for (const plan of plans) {
      assert.ok(plan.clip.endSeconds <= short.durationSeconds + 0.01);
      assert.ok(plan.clip.lengthSeconds >= 4);
    }
  });
});
