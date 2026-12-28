"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, before, beforeEach, afterEach, after, describe } = require("node:test");

const { Studio, assetsFromFiles, classifyAsset } = require("../lib/studio");
const { STATUS } = require("../lib/campaigns");
const scheduler = require("../lib/scheduler");
const { Ffmpeg } = require("../lib/ffmpeg");
const { tempDir, cleanup, clickTrack } = require("./helpers");

const ffmpeg = new Ffmpeg({});
let available = false;
let assetDir;
let assets;

before(async () => {
  available = await ffmpeg.available();
  if (!available) return;

  assetDir = tempDir("social-studio-assets-");
  const raw = path.join(assetDir, "t.raw");
  const track = clickTrack({ bpm: 142, seconds: 40, gainAt: (t) => (t < 12 ? 0.12 : 1) });
  fs.writeFileSync(raw, Buffer.from(track.buffer, track.byteOffset, track.byteLength));

  const audioFile = path.join(assetDir, "Shiva Mangala.wav");
  await ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", raw,
    "-c:a", "pcm_s16le", audioFile,
  ]);

  const cover = path.join(assetDir, "cover.png");
  await ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "lavfi", "-i", "testsrc=size=512x512:duration=1:rate=1",
    "-frames:v", "1", cover,
  ]);

  assets = { audio: audioFile, image: cover };
});

after(() => {
  if (assetDir) cleanup(assetDir);
});

let home;
let studio;

beforeEach(() => {
  home = tempDir("social-studio-home-");
  studio = new Studio({ home });
  studio.config.render.formats = {
    reel: { width: 180, height: 320, label: "test reel" },
    feed: { width: 180, height: 180, label: "test feed" },
    landscape: { width: 320, height: 180, label: "test landscape" },
  };
  studio.config.render.fps = 15;
  studio.config.render.preset = "ultrafast";
  studio.config.render.crf = 34;
  // No Ollama in a test run; the offline copy bank covers it.
  studio.creative.fetch = async () => {
    throw new Error("no model");
  };
});

afterEach(() => {
  studio.close();
  cleanup(home);
});

describe("asset sorting", () => {
  test("recognises audio, image and video by extension", () => {
    assert.equal(classifyAsset("/a/track.WAV"), "audio");
    assert.equal(classifyAsset("/a/cover.jpeg"), "image");
    assert.equal(classifyAsset("/a/screen.mov"), "video");
    assert.equal(classifyAsset("/a/notes.txt"), null);
  });

  test("a second audio file becomes the dry side of a before/after edit", () => {
    const { assets: sorted } = assetsFromFiles(["/a/master.wav", "/a/dry.wav", "/a/cover.png"]);
    assert.equal(sorted.audio, "/a/master.wav");
    assert.equal(sorted.audioB, "/a/dry.wav");
    assert.equal(sorted.image, "/a/cover.png");
  });

  test("unrecognised and surplus files are set aside, not dropped silently", () => {
    const { assets: sorted, extras } = assetsFromFiles([
      "/a/1.wav", "/a/2.wav", "/a/3.wav", "/a/notes.txt",
    ]);
    assert.equal(sorted.audio, "/a/1.wav");
    assert.deepEqual(extras, ["/a/3.wav"]);
  });
});

describe("ingest", () => {
  test("refuses a drop with no audio", async () => {
    await assert.rejects(() => studio.ingest({ files: ["/a/cover.png"] }), /at least one audio file/);
  });

  test("refuses a file that is not on disk", async () => {
    await assert.rejects(() => studio.ingest({ files: ["/a/missing.wav"] }), /not found/);
  });

  test("analyses the track and queues distinct draft campaigns", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const result = await studio.ingest({ files: [assets.audio, assets.image], count: 3 });

    assert.ok(Math.abs(result.analysis.bpm - 142) < 3, `bpm ${result.analysis.bpm}`);
    assert.ok(result.analysis.drop.seconds > 8, `drop at ${result.analysis.drop.seconds}`);
    assert.equal(result.campaigns.length, 3);

    const templateIds = result.campaigns.map((c) => c.templateId);
    assert.equal(new Set(templateIds).size >= 2, true, "plans should differ");

    for (const campaign of result.campaigns) {
      assert.equal(campaign.status, STATUS.DRAFT);
      assert.deepEqual(campaign.platforms, [], "platforms are the human's choice");
      assert.ok(campaign.content.hook.length > 0);
      assert.match(campaign.content.hashtags, /^#/);
      assert.equal(campaign.title, "Shiva Mangala");
    }
  });

  test("copy falls back to the offline bank when no model is running", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const result = await studio.ingest({ files: [assets.audio], count: 1 });
    assert.equal(result.campaigns[0].content.copySource, "offline");
  });

  test("a later ingest failure keeps the campaigns already queued", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const original = studio.creative.generate.bind(studio.creative);
    let calls = 0;
    studio.creative.generate = async (args) => {
      calls += 1;
      if (calls > 1) throw new Error("copy failed");
      return original(args);
    };
    try {
      const result = await studio.ingest({ files: [assets.audio], count: 2 });
      assert.equal(result.campaigns.length, 1);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /copy failed/);
      assert.equal(studio.queue.get(result.campaigns[0].id).status, STATUS.DRAFT);
    } finally {
      studio.creative.generate = original;
    }
  });
});

describe("render and approve", () => {
  test("a rendered campaign lands in the approval queue with playable files", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const { campaigns } = await studio.ingest({ files: [assets.audio, assets.image], count: 1 });
    const progress = [];
    const rendered = await studio.renderCampaign(campaigns[0].id, {
      onProgress: (p) => progress.push(p),
    });

    assert.equal(rendered.status, STATUS.PENDING_APPROVAL);
    assert.ok(rendered.renders.length >= 1);
    assert.ok(progress.length > 0);

    for (const render of rendered.renders) {
      assert.ok(fs.existsSync(render.file));
      const probe = await ffmpeg.probe(render.file);
      assert.ok(probe.video && probe.audio);
    }
  });

  test("approval is refused until the preview has been watched", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const { campaigns } = await studio.ingest({ files: [assets.audio], count: 1 });
    const rendered = await studio.renderCampaign(campaigns[0].id);

    await assert.rejects(
      () => studio.queue.approve(rendered.id, { platforms: ["instagram"] }),
      (err) => err.code === "PREVIEW_NOT_WATCHED"
    );

    await studio.queue.recordPreviewProgress(rendered.id, {
      playedSeconds: rendered.renders[0].durationSeconds,
      durationSeconds: rendered.renders[0].durationSeconds,
    });
    const approved = await studio.queue.approve(rendered.id, { platforms: ["instagram"] });
    assert.equal(approved.status, STATUS.APPROVED);
  });

  test("a failed render is recorded and does not poison the queue", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const { campaigns } = await studio.ingest({ files: [assets.audio], count: 1 });
    await studio.queue.patch(campaigns[0].id, {
      source: { ...campaigns[0].source, assets: { audio: path.join(home, "gone.wav") } },
    });

    await assert.rejects(() => studio.renderCampaign(campaigns[0].id));
    const failed = studio.queue.get(campaigns[0].id);
    assert.equal(failed.status, STATUS.RENDER_FAILED);
    assert.ok(failed.renderError.length > 0);
  });

  test("re-rendering with another structure replaces the render and the copy", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const { campaigns } = await studio.ingest({ files: [assets.audio, assets.image], count: 1 });
    const first = await studio.renderCampaign(campaigns[0].id);
    const firstHook = first.content.hook;

    const second = await studio.rerender(first.id, { templateId: "kinetic-captions", lengthSeconds: 15 });

    assert.equal(second.templateId, "kinetic-captions");
    assert.equal(second.status, STATUS.PENDING_APPROVAL);
    assert.equal(second.source.clip.lengthSeconds, 15);
    assert.notEqual(second.content.hook, firstHook);
  });

  test("patch refuses to move the status or forge an approval", async (t) => {
    if (!available) return t.skip("ffmpeg not available");
    const { campaigns } = await studio.ingest({ files: [assets.audio], count: 1 });

    await assert.rejects(
      () => studio.queue.patch(campaigns[0].id, { status: STATUS.APPROVED }),
      (err) => err.code === "FORBIDDEN_FIELD"
    );
    await assert.rejects(
      () => studio.queue.patch(campaigns[0].id, { approval: { approvedBy: "nobody" } }),
      (err) => err.code === "FORBIDDEN_FIELD"
    );
  });
});

describe("status report", () => {
  test("describes the tools, the encoder and the queue without throwing", async (t) => {
    if (!available) return t.skip("ffmpeg not available");

    const status = await studio.status();
    assert.equal(status.ffmpeg.available, true);
    assert.ok(status.ffmpeg.encoder.name.length > 0);
    assert.equal(status.creative.ok, false, "no Ollama in a test run");
    assert.equal(status.connections.meta.connected, false);
    assert.equal(status.queue.pending, 0);
    assert.ok(status.home.startsWith(home));
  });
});

describe("scheduling", () => {
  test("the next slot is the coming prime-time hour", () => {
    const slot = scheduler.nextPeakSlot(new Date("2026-03-01T15:00:00Z"), {
      peakHours: [19, 20, 21],
      timezoneOffsetMinutes: 0,
    });
    assert.equal(slot.toISOString(), "2026-03-01T19:00:00.000Z");
  });

  test("a slot already inside the lead time rolls to the next one", () => {
    const slot = scheduler.nextPeakSlot(new Date("2026-03-01T18:50:00Z"), {
      peakHours: [19, 20, 21],
      timezoneOffsetMinutes: 0,
      minLeadMinutes: 20,
    });
    assert.equal(slot.toISOString(), "2026-03-01T20:00:00.000Z");
  });

  test("past the last slot it rolls to tomorrow", () => {
    const slot = scheduler.nextPeakSlot(new Date("2026-03-01T23:30:00Z"), {
      peakHours: [19, 20, 21],
      timezoneOffsetMinutes: 0,
    });
    assert.equal(slot.toISOString(), "2026-03-02T19:00:00.000Z");
  });

  test("two campaigns do not land on the same slot", () => {
    const first = scheduler.nextFreeSlot(new Date("2026-03-01T15:00:00Z"), [], {
      peakHours: [19, 20],
      timezoneOffsetMinutes: 0,
    });
    const second = scheduler.nextFreeSlot(new Date("2026-03-01T15:00:00Z"), [first.toISOString()], {
      peakHours: [19, 20],
      timezoneOffsetMinutes: 0,
    });
    assert.notEqual(first.toISOString(), second.toISOString());
  });

  test("the daily cadence is a ceiling, and today's posts count against it", () => {
    const history = [
      {
        finishedAt: "2026-03-01T19:05:00Z",
        platforms: [
          { platform: "instagram", success: true },
          { platform: "tiktok", success: true },
        ],
      },
      { finishedAt: "2026-02-27T19:05:00Z", platforms: [{ platform: "instagram", success: true }] },
      { finishedAt: "2026-03-01T20:05:00Z", platforms: [{ platform: "tiktok", success: false }] },
    ];

    const budget = scheduler.remainingToday(history, {
      now: new Date("2026-03-01T21:00:00Z"),
      cadence: { instagram: 1, tiktok: 2 },
      timezoneOffsetMinutes: 0,
    });

    assert.equal(budget.remaining.instagram, 0, "today's reel used the allowance");
    assert.equal(budget.remaining.tiktok, 1, "a failed post does not count");
  });

  test("planQueue defers platforms that are out of allowance for today", () => {
    const campaigns = [{ id: "c1", title: "A", platforms: ["instagram", "tiktok"] }];
    const history = [
      { finishedAt: "2026-03-01T19:00:00Z", platforms: [{ platform: "instagram", success: true }] },
    ];

    const { plan } = scheduler.planQueue(campaigns, {
      now: new Date("2026-03-01T20:30:00Z"),
      config: { schedule: { peakHours: [19, 20, 21], timezoneOffsetMinutes: 0, cadencePerDay: { instagram: 1, tiktok: 2 } } },
      history,
    });

    assert.deepEqual(plan[0].platforms, ["tiktok"]);
    assert.deepEqual(plan[0].deferred, ["instagram"]);
  });
});
