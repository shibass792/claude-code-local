"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, before, after, describe } = require("node:test");

const { Ffmpeg } = require("../lib/ffmpeg");
const { Renderer, buildArgs, mapArg } = require("../lib/render");
const templates = require("../lib/templates");
const { load } = require("../lib/config");
const { analyzeBuffer } = require("../lib/audio");
const { tempDir, cleanup, clickTrack } = require("./helpers");

const ffmpeg = new Ffmpeg({});
let dir;
let config;
let assets;
let analysis;
let available = false;

/** Small frames keep a full six-template render sweep down to a few seconds. */
function testConfig(home) {
  const base = load({ home });
  base.render.formats = {
    reel: { width: 180, height: 320, label: "test reel" },
    feed: { width: 180, height: 180, label: "test feed" },
    landscape: { width: 320, height: 180, label: "test landscape" },
  };
  base.render.preset = "ultrafast";
  base.render.crf = 32;
  base.render.fps = 15;
  return base;
}

async function writeWav(file, samples, sampleRate = 8000) {
  const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const raw = path.join(path.dirname(file), `${path.basename(file)}.raw`);
  fs.writeFileSync(raw, pcm);
  await ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", raw,
    "-c:a", "pcm_s16le",
    file,
  ]);
  fs.rmSync(raw);
}

before(async () => {
  available = await ffmpeg.available();
  if (!available) return;

  dir = tempDir("social-studio-render-");
  config = testConfig(dir);

  const track = clickTrack({ bpm: 140, seconds: 24, gainAt: (t) => (t < 8 ? 0.15 : 1) });
  analysis = analyzeBuffer(track);

  const audio = path.join(dir, "track.wav");
  const audioDry = path.join(dir, "track-dry.wav");
  const cover = path.join(dir, "cover.png");
  const daw = path.join(dir, "daw.mp4");

  await writeWav(audio, track);
  await writeWav(audioDry, clickTrack({ bpm: 140, seconds: 24, gainAt: () => 0.35 }));

  // Stand-ins for a real cover and a DAW screen recording.
  await ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "lavfi", "-i", "testsrc=size=640x640:duration=1:rate=1",
    "-frames:v", "1", cover,
  ]);
  await ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:duration=6:rate=15",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", daw,
  ]);

  assets = { audio, audioB: audioDry, image: cover, video: daw };
});

after(() => {
  if (dir) cleanup(dir);
});

describe("argv assembly", () => {
  test("graph labels are bracketed for -map, stream specifiers are not", () => {
    assert.equal(mapArg("v3"), "[v3]");
    assert.equal(mapArg("2:a"), "2:a");
  });

  test("a plan maps one video and one audio stream and bounds the duration", (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const plan = buildArgs({
      templateId: "beat-flash",
      assets: { audio: assets.audio, image: assets.image },
      format: { key: "reel", width: 180, height: 320 },
      analysis,
      clip: { startSeconds: 2, lengthSeconds: 6 },
      text: { hook: "חכו לדרופ 142 BPM" },
      config,
      output: "/tmp/out.mp4",
    });

    const maps = plan.args.filter((a, i) => plan.args[i - 1] === "-map");
    assert.equal(maps.length, 2);
    assert.equal(plan.args[plan.args.indexOf("-t") + 1], "6");
    assert.ok(plan.args.includes("-filter_complex"));
  });

  test("refuses a template whose required asset is missing", () => {
    assert.throws(
      () =>
        buildArgs({
          templateId: "studio-pip",
          assets: { audio: "/tmp/a.wav" },
          format: { key: "reel", width: 180, height: 320 },
          config: load({ home: "/tmp" }),
          output: "/tmp/out.mp4",
        }),
      /needs missing asset\(s\): video/
    );
  });

  test("refuses an aspect ratio the template does not support", () => {
    assert.throws(
      () =>
        buildArgs({
          templateId: "studio-pip",
          assets: { audio: "/tmp/a.wav", video: "/tmp/v.mp4" },
          format: { key: "landscape", width: 320, height: 180 },
          config: load({ home: "/tmp" }),
          output: "/tmp/out.mp4",
        }),
      /does not support the landscape format/
    );
  });

  test("the beat pulse is evaluated per frame, not frozen at init", (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const plan = buildArgs({
      templateId: "beat-flash",
      assets: { audio: assets.audio, image: assets.image },
      format: { key: "reel", width: 180, height: 320 },
      analysis,
      clip: { startSeconds: 0, lengthSeconds: 4 },
      text: { hook: "drop" },
      config,
      output: "/tmp/out.mp4",
    });
    const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
    assert.match(graph, /eq=eval=frame:brightness=/);
  });
});

describe("every template renders a playable clip", () => {
  for (const template of templates.TEMPLATES) {
    test(`${template.id} produces valid video and audio`, async (t) => {
      if (!available) return t.skip("ffmpeg not available");

      const renderer = new Renderer({ ffmpeg, config });
      const progress = [];
      const result = await renderer.render({
        templateId: template.id,
        assets,
        formatKey: template.formats[0],
        analysis,
        clip: { startSeconds: 8, lengthSeconds: 6 },
        text: {
          hook: "חכו לדרופ 142 BPM",
          title: "Shiva Mangala (ShiBass Edit)",
          labelBefore: "DRY",
          labelAfter: "ShiBass MASTER",
        },
        outputDir: path.join(dir, "out", template.id),
        basename: template.id,
        onProgress: (p) => progress.push(p),
      });

      assert.ok(fs.existsSync(result.file), "output file exists");
      assert.ok(result.sizeBytes > 1000, `file looks empty: ${result.sizeBytes} bytes`);
      assert.equal(result.width, 180);
      assert.ok(result.durationSeconds > 1, `duration ${result.durationSeconds}`);

      const probe = await ffmpeg.probe(result.file);
      assert.ok(probe.video, "has a video stream");
      assert.ok(probe.audio, "has an audio stream");
      assert.equal(probe.audio.channels >= 1, true);
      assert.ok(progress.length > 0, "progress was reported");

      // Nothing partial is left behind.
      assert.equal(fs.existsSync(`${result.file}.part`), false);
    });
  }

  test("the same edit renders into every supported aspect ratio", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const renderer = new Renderer({ ffmpeg, config });
    const results = await renderer.renderAll({
      templateId: "drop-visualizer",
      assets,
      formats: ["reel", "feed", "landscape"],
      analysis,
      clip: { startSeconds: 8, lengthSeconds: 4 },
      text: { hook: "New track ID" },
      outputDir: path.join(dir, "out", "multi"),
      basename: "multi",
    });

    assert.deepEqual(results.map((r) => r.format), ["reel", "feed", "landscape"]);
    assert.deepEqual(
      results.map((r) => `${r.width}x${r.height}`),
      ["180x320", "180x180", "320x180"]
    );
  });

  test("unsupported formats are skipped rather than failing the batch", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const renderer = new Renderer({ ffmpeg, config });
    const results = await renderer.renderAll({
      templateId: "studio-pip",
      assets,
      formats: ["landscape", "reel"],
      analysis,
      clip: { startSeconds: 8, lengthSeconds: 4 },
      text: { hook: "Studio" },
      outputDir: path.join(dir, "out", "skip"),
      basename: "skip",
    });

    assert.deepEqual(results.map((r) => r.format), ["reel"]);
  });

  test("a failed render leaves no playable file behind", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const renderer = new Renderer({ ffmpeg, config });
    const outputDir = path.join(dir, "out", "broken");
    await assert.rejects(() =>
      renderer.render({
        templateId: "beat-flash",
        assets: { audio: path.join(dir, "does-not-exist.wav"), image: assets.image },
        formatKey: "reel",
        analysis,
        clip: { startSeconds: 0, lengthSeconds: 4 },
        text: { hook: "nope" },
        outputDir,
        basename: "broken",
      })
    );
    const leftovers = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
    assert.deepEqual(leftovers, []);
  });
});

describe("template registry", () => {
  test("lists templates with bilingual names and declared requirements", () => {
    const list = templates.list();
    assert.ok(list.length >= 6);
    for (const entry of list) {
      assert.ok(entry.name.he && entry.name.en, `${entry.id} is missing a name`);
      assert.ok(entry.description.he && entry.description.en);
      assert.ok(entry.formats.length > 0);
    }
  });

  test("usableFor only offers templates whose assets are present", () => {
    const audioOnly = templates.usableFor({ audio: "a.wav" });
    assert.ok(audioOnly.includes("beat-flash"));
    assert.ok(!audioOnly.includes("studio-pip"));
    assert.ok(!audioOnly.includes("before-after"));

    const everything = templates.usableFor({ audio: "a.wav", audioB: "b.wav", video: "v.mp4" });
    assert.ok(everything.includes("studio-pip"));
    assert.ok(everything.includes("before-after"));
  });

  test("get throws on an unknown id", () => {
    assert.throws(() => templates.get("nope"), /Unknown template/);
  });
});
