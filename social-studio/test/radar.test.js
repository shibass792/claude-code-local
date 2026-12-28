"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { Radar, normalisePost } = require("../lib/radar");
const outliers = require("../lib/radar/outliers");
const reverse = require("../lib/radar/reverse");
const manual = require("../lib/radar/collectors/manual");
const ytdlp = require("../lib/radar/collectors/ytdlp");
const { load, ensureDirs } = require("../lib/config");
const { tempDir, cleanup, fixedClock } = require("./helpers");

let dir;
let config;
let clock;

beforeEach(() => {
  dir = tempDir();
  config = ensureDirs(load({ home: dir }));
  clock = fixedClock("2026-03-01T12:00:00.000Z");
});

afterEach(() => cleanup(dir));

function post(overrides) {
  return {
    id: overrides.id,
    artist: overrides.artist || "Astrix",
    views: overrides.views,
    publishedAt: overrides.publishedAt || "2026-02-20T12:00:00.000Z",
    caption: overrides.caption || "",
    title: overrides.title || "",
    likes: overrides.likes || 0,
    comments: overrides.comments || 0,
    shares: overrides.shares || 0,
    saves: overrides.saves || 0,
    durationSeconds: overrides.durationSeconds ?? 20,
    cutCount: overrides.cutCount ?? null,
  };
}

/** Steady artist plus one runaway post. */
function artistWithOneHit(hitViews = 200_000, baseline = 40_000) {
  const posts = Array.from({ length: 8 }, (_, i) =>
    post({ id: `steady-${i}`, views: baseline + i * 1000 })
  );
  posts.push(post({ id: "hit", views: hitViews, caption: "Unreleased track ID from last night" }));
  return posts;
}

describe("robust statistics", () => {
  test("median ignores order and handles even counts", () => {
    assert.equal(outliers.median([5, 1, 3]), 3);
    assert.equal(outliers.median([4, 1, 3, 2]), 2.5);
    assert.equal(outliers.median([]), 0);
  });

  test("one viral post does not drag the baseline up with it", () => {
    const posts = artistWithOneHit(2_000_000, 40_000);
    const baseline = outliers.artistBaseline(posts, { now: clock(), excludeId: "hit" });

    // A mean would land near 285k; the median stays where the artist really is.
    assert.ok(baseline.median >= 40_000 && baseline.median <= 48_000, `baseline ${baseline.median}`);
  });

  test("a post is excluded from its own baseline", () => {
    const posts = [
      post({ id: "a", views: 1000 }),
      post({ id: "b", views: 2000 }),
      post({ id: "hit", views: 100_000 }),
    ];
    const withSelf = outliers.artistBaseline(posts, { now: clock() });
    const withoutSelf = outliers.artistBaseline(posts, { now: clock(), excludeId: "hit" });

    assert.equal(withSelf.median, 2000);
    assert.equal(withoutSelf.median, 1000);
    assert.equal(withoutSelf.samples, 2);
  });

  test("recency weighting favours what is working now", () => {
    const fresh = post({ id: "fresh", views: 100, publishedAt: "2026-02-28T12:00:00.000Z" });
    const old = post({ id: "old", views: 100, publishedAt: "2024-01-01T12:00:00.000Z" });

    const freshWeight = outliers.recencyWeight(fresh, { now: clock(), halfLifeDays: 45 });
    const oldWeight = outliers.recencyWeight(old, { now: clock(), halfLifeDays: 45 });

    assert.ok(freshWeight > 0.9, `fresh weight ${freshWeight}`);
    assert.ok(oldWeight < 0.01, `old weight ${oldWeight}`);
  });

  test("engagement splits out the share and save rates", () => {
    const rates = outliers.engagement({ views: 1000, likes: 100, comments: 20, shares: 30, saves: 50 });
    assert.equal(rates.shareRate, 0.03);
    assert.equal(rates.saveRate, 0.05);
    assert.equal(rates.engagementRate, 0.2);
  });

  test("zero views cannot divide by zero", () => {
    const rates = outliers.engagement({ views: 0, likes: 5 });
    assert.equal(rates.engagementRate, 0);
    assert.equal(rates.likeRate, 0);
  });
});

describe("outlier detection", () => {
  test("flags the runaway post and leaves the steady ones alone", () => {
    const scored = outliers.findOutliers(artistWithOneHit(), { now: clock() });
    const winners = scored.filter((p) => p.isWinner);

    assert.deepEqual(winners.map((w) => w.id), ["hit"]);
    assert.ok(winners[0].outlierScore >= 4, `score ${winners[0].outlierScore}`);
  });

  test("an artist with too little history is never flagged", () => {
    const posts = [post({ id: "a", views: 1000 }), post({ id: "b", views: 90_000 })];
    const scored = outliers.findOutliers(posts, { now: clock(), minSamplesPerArtist: 5 });
    assert.equal(scored.filter((p) => p.isWinner).length, 0);
    assert.equal(scored.find((p) => p.id === "b").reasons.enoughHistory, false);
  });

  test("scores are computed per artist, not across the whole watchlist", () => {
    const small = Array.from({ length: 8 }, (_, i) =>
      post({ id: `small-${i}`, artist: "Small", views: 1000 + i })
    );
    small.push(post({ id: "small-hit", artist: "Small", views: 8000 }));
    const big = Array.from({ length: 8 }, (_, i) =>
      post({ id: `big-${i}`, artist: "Big", views: 500_000 + i })
    );

    const scored = outliers.findOutliers([...small, ...big], { now: clock() });
    const winners = scored.filter((p) => p.isWinner).map((p) => p.id);

    // 8k views is a hit for Small even though Big's floor is 500k.
    assert.deepEqual(winners, ["small-hit"]);
  });

  test("an erratic artist is not flagged on ratio alone", () => {
    // Wildly scattered reach: the ratio clears, the robust z-score does not.
    const posts = [10, 200, 3000, 40_000, 900_000, 15, 700, 25_000, 300_000].map((views, i) =>
      post({ id: `wild-${i}`, artist: "Erratic", views })
    );
    const scored = outliers.findOutliers(posts, { now: clock(), robustZThreshold: 3 });
    assert.equal(scored.filter((p) => p.isWinner).length, 0);
  });

  test("ranking prefers fresh winners with high share and save rates", () => {
    const base = Array.from({ length: 8 }, (_, i) => post({ id: `s-${i}`, views: 40_000 }));
    const shared = post({
      id: "shared",
      views: 200_000,
      shares: 20_000,
      saves: 20_000,
      publishedAt: "2026-02-27T12:00:00.000Z",
    });
    const stale = post({
      id: "stale",
      views: 210_000,
      shares: 10,
      publishedAt: "2025-06-01T12:00:00.000Z",
    });

    const ranked = outliers.rankIdeas(
      outliers.findOutliers([...base, shared, stale], { now: clock() }),
      { now: clock() }
    );
    assert.equal(ranked[0].id, "shared");
  });
});

describe("reverse engineering a winner", () => {
  const cases = [
    ["Unreleased track ID from last night", "mystery"],
    ["How I got this bass sound", "tutorial"],
    ["Kick and bass before vs after", "before-after"],
    ["Wait for the drop", "countdown"],
    ["When you finally fix the low end", "relatable"],
    ["Out now on Audix Records", "announcement"],
    ["מה הטראק הזה?", "mystery"],
    ["ככה בניתי את הבאס", "tutorial"],
    ["חכו לדרופ", "countdown"],
    ["משהו סתמי לגמרי", "unknown"],
  ];

  for (const [caption, expected] of cases) {
    test(`classifies "${caption}" as ${expected}`, () => {
      assert.equal(reverse.classifyHook(caption).type, expected);
    });
  }

  test("detects the call to action in both languages", () => {
    assert.equal(reverse.detectCta("Save this for later"), "save");
    assert.equal(reverse.detectCta("comment TRACK"), "comment");
    assert.equal(reverse.detectCta("שמרו את הפוסט"), "save");
    assert.equal(reverse.detectCta("just a caption"), "none");
  });

  test("pacing uses the measured cut rate when available", () => {
    assert.equal(reverse.estimatePacing({ durationSeconds: 10, cutCount: 12 }).pacing, "fast-cuts");
    assert.equal(reverse.estimatePacing({ durationSeconds: 30, cutCount: 10 }).pacing, "medium");
    assert.equal(reverse.estimatePacing({ durationSeconds: 30, cutCount: 1 }).pacing, "single-shot");
  });

  test("pacing falls back to duration when no cut count exists", () => {
    assert.equal(reverse.estimatePacing({ durationSeconds: 9 }).pacing, "fast-cuts");
    assert.equal(reverse.estimatePacing({ durationSeconds: 25 }).pacing, "medium");
    assert.equal(reverse.estimatePacing({ durationSeconds: 90 }).pacing, "single-shot");
    assert.equal(reverse.estimatePacing({}).pacing, "single-shot");
  });

  test("extracts hashtags including Hebrew ones, deduplicated", () => {
    assert.deepEqual(
      reverse.extractHashtags("track #Psytrance #psytrance #פסייטראנס done"),
      ["#psytrance", "#פסייטראנס"]
    );
  });

  test("maps a hook type to the template that reproduces it", () => {
    const structure = reverse.reverseEngineer(
      post({ id: "x", views: 100, caption: "How I got this kick", durationSeconds: 10, cutCount: 12 })
    );
    assert.equal(structure.hookType, "tutorial");
    assert.equal(structure.suggestedTemplateId, "kinetic-captions");
    assert.equal(structure.pacing, "fast-cuts");
  });
});

describe("collectors", () => {
  test("the manual collector reads both JSON arrays and JSONL", () => {
    const arrayFile = path.join(dir, "a.json");
    const linesFile = path.join(dir, "b.jsonl");
    fs.writeFileSync(arrayFile, JSON.stringify([{ id: "1" }, { id: "2" }]));
    fs.writeFileSync(linesFile, '{"id":"3"}\n// a comment\n\n{"id":"4"}\n');

    assert.equal(manual.collect({ file: arrayFile }).length, 2);
    assert.equal(manual.collect({ file: linesFile }).length, 2);
  });

  test("a missing or broken manual file yields nothing rather than throwing", () => {
    assert.deepEqual(manual.collect({ file: path.join(dir, "nope.json") }), []);
    const broken = path.join(dir, "broken.json");
    fs.writeFileSync(broken, "{{{");
    assert.deepEqual(manual.collect({ file: broken }), []);
  });

  test("yt-dlp entries are normalised into radar posts", () => {
    const normalised = ytdlp.normaliseEntry(
      {
        id: "abc123",
        title: "Live at Eilat",
        view_count: 185000,
        like_count: 9000,
        duration: 42,
        upload_date: "20260215",
        webpage_url: "https://youtube.com/watch?v=abc123",
      },
      { name: "Astrix", handle: "astrixofficial", platform: "youtube" }
    );

    assert.equal(normalised.id, "astrixofficial:abc123");
    assert.equal(normalised.views, 185000);
    assert.equal(normalised.publishedAt, "2026-02-15T12:00:00.000Z");
  });

  test("a missing yt-dlp binary is reported, not thrown", async () => {
    const probe = await ytdlp.available({ binary: "definitely-not-yt-dlp-here" });
    assert.equal(probe.ok, false);
    assert.match(probe.error, /not installed|ENOENT|not on PATH/i);
  });

  test("collectArtist surfaces the failure for one bad URL", async () => {
    const result = await ytdlp.collectArtist(
      { name: "X", handle: "x", url: "https://example.com/nope" },
      { runner: async () => ({ ok: false, error: "HTTP 404", stdout: "" }) }
    );
    assert.deepEqual(result.posts, []);
    assert.equal(result.error, "HTTP 404");
  });

  test("collectArtist skips one unparsable line and keeps the rest", async () => {
    const result = await ytdlp.collectArtist(
      { name: "X", handle: "x", url: "https://example.com/c" },
      {
        runner: async () => ({
          ok: true,
          error: null,
          stdout: '{"id":"a","view_count":10}\nNOT JSON\n{"id":"b","view_count":20}\n',
        }),
      }
    );
    assert.deepEqual(result.posts.map((p) => p.id), ["x:a", "x:b"]);
  });
});

describe("radar store", () => {
  test("ships a default watchlist that the user can extend", async () => {
    const radar = new Radar({ config, clock });
    assert.ok(radar.watchlist().length >= 5);

    await radar.addArtist({ name: "Captain Hook", url: "https://youtube.com/@captainhook" });
    assert.ok(radar.watchlist().some((a) => a.handle === "captainhook"));
  });

  test("adding the same handle twice updates rather than duplicates", async () => {
    const radar = new Radar({ config, clock });
    await radar.addArtist({ name: "Captain Hook", url: "https://a" });
    await radar.addArtist({ name: "Captain Hook", url: "https://b" });

    const matches = radar.watchlist().filter((a) => a.handle === "captainhook");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].url, "https://b");
  });

  test("ingest merges fresh metrics over stored posts", async () => {
    const radar = new Radar({ config, clock });
    await radar.ingest([post({ id: "p1", views: 100 })]);
    const second = await radar.ingest([post({ id: "p1", views: 950 }), post({ id: "p2", views: 10 })]);

    assert.equal(second.added, 1);
    assert.equal(second.updated, 1);
    assert.equal(radar.posts().find((p) => p.id === "p1").views, 950);
  });

  test("the store stays bounded per artist", async () => {
    const radar = new Radar({ config, clock });
    config.radar.maxPostsPerArtist = 5;
    await radar.ingest(
      Array.from({ length: 20 }, (_, i) =>
        post({ id: `p${i}`, views: 100, publishedAt: `2026-02-${String((i % 27) + 1).padStart(2, "0")}T12:00:00.000Z` })
      )
    );
    assert.equal(radar.posts().length, 5);
  });

  test("ideas expose the structure and the template that reproduces it", async () => {
    const radar = new Radar({ config, clock });
    await radar.ingest(artistWithOneHit());

    const ideas = radar.ideas();
    assert.equal(ideas.length, 1);
    assert.equal(ideas[0].hookType, "mystery");
    assert.equal(ideas[0].suggestedTemplateId, "hook-first");
    assert.ok(ideas[0].ideaScore > 0);
  });

  test("a scan with no yt-dlp still ingests the manual file and reports the error", async () => {
    const radar = new Radar({ config, clock });
    config.radar.ytdlpBinary = "definitely-not-yt-dlp-here";
    fs.writeFileSync(
      path.join(config.paths.radar, "manual-posts.json"),
      JSON.stringify([post({ id: "m1", views: 5000 })])
    );

    const result = await radar.scan();
    assert.equal(result.added, 1);
    assert.equal(result.errors.length, 1);
  });

  test("summary counts artists, posts and winners", async () => {
    const radar = new Radar({ config, clock });
    await radar.ingest(artistWithOneHit());
    const summary = radar.summary();

    assert.equal(summary.posts, 9);
    assert.equal(summary.winners, 1);
    assert.ok(summary.artists >= 5);
  });

  test("normalisePost rejects rows with no identity", () => {
    assert.equal(normalisePost({ views: 10 }), null);
    assert.equal(normalisePost(null), null);
    assert.equal(normalisePost({ url: "https://x/1", views: 10 }).id, "unknown:https://x/1");
  });

  test("normalisePost clamps negative counters", () => {
    const normalised = normalisePost({ id: "a", views: -5, likes: -1 });
    assert.equal(normalised.views, 0);
    assert.equal(normalised.likes, 0);
  });
});
