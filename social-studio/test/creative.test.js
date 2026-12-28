"use strict";

const assert = require("node:assert/strict");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { Creative, extractJson, hashtagsFor, buildPrompt } = require("../lib/creative");
const { load } = require("../lib/config");
const { tempDir, cleanup } = require("./helpers");

let dir;
let config;

beforeEach(() => {
  dir = tempDir();
  config = load({ home: dir });
});

afterEach(() => cleanup(dir));

function creativeWith(responder) {
  return new Creative({ config, fetchImpl: responder });
}

function jsonResponse(body, ok = true, status = 200) {
  return async () => ({ ok, status, json: async () => body });
}

describe("offline copy bank", () => {
  test("produces Hebrew, English and hashtags without any model", () => {
    const copy = creativeWith(null).offline({
      templateId: "drop-visualizer",
      analysis: { bpm: 142.4 },
      title: "Shiva Mangala",
    });

    assert.match(copy.hook, /\S/);
    assert.match(copy.captionHe, /[\u0590-\u05FF]/, "Hebrew caption should contain Hebrew");
    assert.match(copy.captionEn, /[A-Za-z]/);
    assert.match(copy.hashtags, /#psytrance/);
    assert.equal(copy.source, "offline");
  });

  test("is deterministic, so a re-render cannot change approved copy", () => {
    const input = { templateId: "hook-first", analysis: { bpm: 140 }, title: "Same Track" };
    const first = creativeWith(null).offline(input);
    const second = creativeWith(null).offline(input);
    assert.deepEqual(first, second);
  });

  test("different tracks get different copy", () => {
    const a = creativeWith(null).offline({ templateId: "beat-flash", title: "Track A" });
    const b = creativeWith(null).offline({ templateId: "beat-flash", title: "Track B" });
    assert.notEqual(`${a.hook}${a.captionHe}`, `${b.hook}${b.captionHe}`);
  });

  test("the tempo is written into the hook when the template asks for it", () => {
    const copy = creativeWith(null).offline({
      templateId: "beat-flash",
      analysis: { bpm: 138.6 },
      title: "T",
    });
    assert.ok(
      /139|138/.test(`${copy.hook}${copy.captionHe}`) || !/\{bpm\}/.test(copy.hook),
      `placeholder left unfilled: ${copy.hook}`
    );
    assert.ok(!/\{\w+\}/.test(copy.captionHe), `unfilled placeholder in ${copy.captionHe}`);
  });

  test("an unknown template still yields copy", () => {
    const copy = creativeWith(null).offline({ templateId: "does-not-exist" });
    assert.ok(copy.hook.length > 0);
  });

  test("hashtags are unique and hash-prefixed", () => {
    const tags = hashtagsFor("psytrance", "seed", 8);
    assert.equal(new Set(tags).size, tags.length);
    assert.ok(tags.every((t) => t.startsWith("#")));
  });
});

describe("model-backed copy", () => {
  test("uses the model response when it returns usable JSON", async () => {
    const creative = creativeWith(
      jsonResponse({
        response: `Sure! {"hook":"Wait for the drop","captionHe":"שורה\\nעוד שורה","captionEn":"Line\\nAnother","hashtags":["psytrance","cubase"]}`,
      })
    );
    const copy = await creative.generate({ templateId: "drop-visualizer", title: "T" });

    assert.equal(copy.source, "ollama");
    assert.equal(copy.hook, "Wait for the drop");
    assert.equal(copy.hashtags, "#psytrance #cubase");
  });

  test("falls back to the offline bank when the model is unreachable", async () => {
    const creative = creativeWith(async () => {
      throw new Error("ECONNREFUSED");
    });
    const copy = await creative.generate({ templateId: "beat-flash", title: "T" });
    assert.equal(copy.source, "offline");
    assert.ok(copy.hook.length > 0);
  });

  test("falls back when the model replies with prose instead of JSON", async () => {
    const creative = creativeWith(jsonResponse({ response: "I cannot do that." }));
    const copy = await creative.generate({ templateId: "beat-flash", title: "T" });
    assert.equal(copy.source, "offline");
  });

  test("falls back on a non-200 response", async () => {
    const creative = creativeWith(jsonResponse({}, false, 500));
    const copy = await creative.generate({ templateId: "beat-flash", title: "T" });
    assert.equal(copy.source, "offline");
  });

  test("individually missing fields are filled from the offline bank", async () => {
    const creative = creativeWith(
      jsonResponse({ response: `{"hook":"Only a hook","hashtags":[]}` })
    );
    const copy = await creative.generate({ templateId: "beat-flash", title: "T" });

    assert.equal(copy.hook, "Only a hook");
    assert.match(copy.captionHe, /[\u0590-\u05FF]/);
    assert.match(copy.hashtags, /^#/);
  });

  test("an absurdly long hook is rejected in favour of the bank", async () => {
    const creative = creativeWith(
      jsonResponse({ response: JSON.stringify({ hook: "x".repeat(400) }) })
    );
    const copy = await creative.generate({ templateId: "beat-flash", title: "T" });
    assert.ok(copy.hook.length < 100);
  });

  test("availability reports the reason when Ollama is not running", async () => {
    const creative = creativeWith(async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
    });
    const status = await creative.available();
    assert.equal(status.ok, false);
    assert.match(status.reason, /ECONNREFUSED/);
  });

  test("availability reports whether the configured model is installed", async () => {
    const creative = creativeWith(jsonResponse({ models: [{ name: "myllama:latest" }] }));
    const status = await creative.available();
    assert.equal(status.ok, true);
    assert.equal(status.hasConfiguredModel, true);
  });
});

describe("prompt construction", () => {
  test("passes the borrowed structure but asks for original wording", () => {
    const prompt = buildPrompt({
      templateId: "hook-first",
      analysis: { bpm: 142 },
      title: "Shiva Mangala",
      genre: "psytrance",
      inspiration: { hookType: "mystery", pacing: "fast-cuts", cta: "comment" },
    });

    assert.match(prompt, /142 BPM/);
    assert.match(prompt, /hook type: mystery/);
    assert.match(prompt, /never the wording/);
  });

  test("omits the inspiration block when there is none", () => {
    const prompt = buildPrompt({ templateId: "beat-flash", genre: "techno" });
    assert.ok(!prompt.includes("hook type"));
  });
});

describe("json extraction", () => {
  test("finds an object embedded in chatter", () => {
    assert.deepEqual(extractJson('blah {"a":1} trailing'), { a: 1 });
  });

  test("returns null when there is nothing parsable", () => {
    assert.equal(extractJson("no json here"), null);
    assert.equal(extractJson("{broken"), null);
    assert.equal(extractJson(""), null);
  });
});
