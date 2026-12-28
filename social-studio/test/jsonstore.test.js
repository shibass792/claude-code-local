"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { JsonStore } = require("../lib/jsonstore");
const { load, deepMerge, DEFAULTS } = require("../lib/config");
const { tempDir, cleanup } = require("./helpers");

let dir;

beforeEach(() => {
  dir = tempDir();
});

afterEach(() => cleanup(dir));

describe("json store", () => {
  test("returns the fallback when the file is absent", () => {
    const store = new JsonStore(path.join(dir, "missing.json"), []);
    assert.deepEqual(store.read(), []);
  });

  test("quarantines a corrupt file instead of crashing the app", () => {
    const file = path.join(dir, "broken.json");
    fs.writeFileSync(file, "{not json");
    const store = new JsonStore(file, { ok: true });

    assert.deepEqual(store.read(), { ok: true });
    const quarantined = fs.readdirSync(dir).filter((f) => f.includes("corrupt"));
    assert.equal(quarantined.length, 1);
  });

  test("serialises interleaved updates", async () => {
    const store = new JsonStore(path.join(dir, "queue.json"), []);
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => store.update((items) => [...items, i]))
    );
    assert.equal(store.read().length, 25);
  });

  test("separate store instances do not overwrite each other", async () => {
    const file = path.join(dir, "shared.json");
    const first = new JsonStore(file, []);
    const second = new JsonStore(file, []);
    await Promise.all([
      first.update((items) => [...items, "a"]),
      second.update((items) => [...items, "b"]),
    ]);
    assert.deepEqual(first.read().sort(), ["a", "b"]);
  });

  test("a throwing mutator does not stall the queue", async () => {
    const store = new JsonStore(path.join(dir, "q.json"), []);
    await store.update((items) => [...items, "a"]);
    await assert.rejects(() => store.update(() => { throw new Error("boom"); }));
    await store.update((items) => [...items, "b"]);
    assert.deepEqual(store.read(), ["a", "b"]);
  });
});

describe("config", () => {
  test("deepMerge keeps untouched nested defaults", () => {
    const merged = deepMerge({ a: { b: 1, c: 2 } }, { a: { c: 9 } });
    assert.deepEqual(merged, { a: { b: 1, c: 9 } });
  });

  test("home override drives every derived path", () => {
    const config = load({ home: dir });
    assert.equal(config.paths.home, dir);
    assert.equal(config.paths.campaigns, path.join(dir, "campaigns"));
    assert.equal(config.paths.output, path.join(dir, "output"));
  });

  test("config.json in the home dir overrides defaults", () => {
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ radar: { outlierThreshold: 4 }, publish: { tiktokMode: "direct" } })
    );
    const config = load({ home: dir });

    assert.equal(config.radar.outlierThreshold, 4);
    assert.equal(config.publish.tiktokMode, "direct");
    // Untouched defaults survive the override.
    assert.equal(config.radar.minSamplesPerArtist, 5);
  });

  test("an invalid config.json is ignored rather than fatal", () => {
    fs.writeFileSync(path.join(dir, "config.json"), "nope");
    const config = load({ home: dir });
    assert.equal(config.radar.outlierThreshold, 2.5);
  });

  test("mutating a loaded config cannot leak into the next load", () => {
    const first = load({ home: dir });
    first.radar.maxPostsPerArtist = 5;
    first.render.formats.reel.width = 42;

    const second = load({ home: dir });
    assert.equal(second.radar.maxPostsPerArtist, 60);
    assert.equal(second.render.formats.reel.width, 1080);
  });

  test("the defaults themselves are frozen", () => {
    assert.throws(() => {
      DEFAULTS.radar.outlierThreshold = 99;
    });
  });
});
