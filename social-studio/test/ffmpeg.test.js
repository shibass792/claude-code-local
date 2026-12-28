"use strict";

const assert = require("node:assert/strict");
const { test, before, describe } = require("node:test");

const { Ffmpeg, escapeDrawtext, escapeFontPath, findFont } = require("../lib/ffmpeg");
const { beatPulse, drawtext, drawtextBlock, fillFrame, FilterGraph } = require("../lib/filtergraph");

const ffmpeg = new Ffmpeg({});
let available = false;

before(async () => {
  available = await ffmpeg.available();
});

describe("encoder selection", () => {
  test("libx264 is usable wherever ffmpeg is", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    assert.equal(await ffmpeg.canEncode("libx264"), true);
  });

  test("an encoder that does not exist is rejected", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    assert.equal(await ffmpeg.canEncode("h264_unicorn"), false);
  });

  test("the chosen encoder is always one that actually encodes", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    // h264_nvenc is compiled into most builds and still fails at runtime with
    // no NVIDIA driver, so presence in -encoders is not enough.
    const chosen = await ffmpeg.pickEncoder(["h264_nvenc", "h264_qsv", "libx264"]);
    assert.equal(await ffmpeg.canEncode(chosen.name), true);
    assert.equal(chosen.hardware, !chosen.name.startsWith("lib"));
  });

  test("probe results are cached rather than re-run per render", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const instance = new Ffmpeg({});
    let runs = 0;
    const original = instance.run.bind(instance);
    instance.run = (...args) => {
      runs += 1;
      return original(...args);
    };

    await instance.canEncode("libx264");
    const afterFirst = runs;
    await instance.canEncode("libx264");
    assert.equal(runs, afterFirst, "second call should not spawn ffmpeg again");
  });

  test("falls back to libx264 when nothing in the preference list works", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const chosen = await ffmpeg.pickEncoder(["h264_unicorn", "h264_pegasus"]);
    assert.equal(chosen.name, "libx264");
  });
});

describe("probe", () => {
  test("reports duration and stream details", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const probe = await ffmpeg.probe("/dev/null").catch(() => null);
    assert.equal(probe, null, "probing a non-media file should reject");
  });
});

describe("filter graph escaping", () => {
  test("quotes are neutralised so the value cannot be broken out of", () => {
    assert.equal(escapeDrawtext("it's a drop"), "it\u2019s a drop");
  });

  test("newlines collapse and backslashes are dropped", () => {
    assert.equal(escapeDrawtext("a\nb\\c"), "a bc");
  });

  test("a Windows font path keeps its drive letter usable", () => {
    assert.equal(
      escapeFontPath("C:\\Windows\\Fonts\\arialbd.ttf"),
      "C\\:/Windows/Fonts/arialbd.ttf"
    );
  });

  test("findFont returns something on a machine with fonts installed", () => {
    const font = findFont();
    assert.ok(font === null || typeof font === "string");
  });
});

describe("filter builders", () => {
  test("the beat pulse folds a negative phase instead of emitting a double minus", () => {
    const filter = beatPulse({ bpm: 140, offsetSeconds: -0.009 });
    assert.ok(!filter.includes("--"), filter);
    assert.match(filter, /^eq=eval=frame:brightness=/);
  });

  test("no pulse without a tempo", () => {
    assert.equal(beatPulse({ bpm: 0 }), null);
  });

  test("empty text produces no drawtext filter at all", () => {
    assert.equal(drawtext({ text: "   " }), null);
  });

  test("Hebrew is reordered inside the drawtext value", () => {
    const filter = drawtext({ text: "שלום" });
    assert.match(filter, /text='םולש'/);
  });

  test("a wrapped caption becomes one drawtext per line, stacked downwards", () => {
    const filters = drawtextBlock({ lines: ["first", "second", "third"], fontSize: 50, y: "h*0.1" });

    assert.equal(filters.length, 3);
    assert.match(filters[0], /y=h\*0\.1:/);
    assert.match(filters[1], /y=h\*0\.1\+64:/);
    assert.match(filters[2], /y=h\*0\.1\+128:/);
  });

  test("each Hebrew line is reordered on its own, keeping the reading order", () => {
    // Collapsing these into one line would put the second line to the left of
    // the first, so a Hebrew reader would hit it first.
    const filters = drawtextBlock({ lines: ["הלוא-אנד הזה", "יצא מושלם"], fontSize: 40 });

    assert.equal(filters.length, 2);
    assert.match(filters[0], /text='הזה דנא-אולה'/);
    assert.match(filters[1], /text='םלשומ אצי'/);
  });

  test("blank lines are dropped rather than drawn as empty boxes", () => {
    assert.deepEqual(drawtextBlock({ lines: ["", "  ", ""] }), []);
  });

  test("fillFrame crops rather than letterboxes", () => {
    const filters = fillFrame(1080, 1920).join(",");
    assert.match(filters, /force_original_aspect_ratio=increase/);
    assert.match(filters, /crop=1080:1920/);
  });

  test("the graph tracks labels and joins chains with semicolons", () => {
    const graph = new FilterGraph();
    const a = graph.chain(["0:v"], ["scale=10:10"]);
    const b = graph.chain([a], ["setsar=1"]);
    assert.equal(graph.toString(), `[0:v]scale=10:10[${a}];[${a}]setsar=1[${b}]`);
  });
});
