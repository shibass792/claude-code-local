"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { Publisher, composeCaption } = require("../lib/publisher");
const { CampaignQueue, STATUS } = require("../lib/campaigns");
const { Vault } = require("../lib/vault");
const { load, ensureDirs } = require("../lib/config");
const { requestJson, ApiError, redactUrl } = require("../lib/publishers/http");
const { tempDir, cleanup, fixedClock } = require("./helpers");

let dir;
let config;
let queue;
let vault;
let clock;
let calls;

/** Minimal stand-in for the platform APIs: routes on URL, records every call. */
function fakeApi(routes) {
  return async (url, options = {}) => {
    const target = String(url);
    let body = null;
    if (typeof options.body === "string") {
      body = options.body.startsWith("{")
        ? JSON.parse(options.body)
        : Object.fromEntries(new URLSearchParams(options.body));
    }
    calls.push({ url: target, method: options.method || "GET", body, headers: options.headers || {} });

    for (const [pattern, handler] of routes) {
      if (pattern.test(target)) {
        const result = await handler({ url: target, body, call: calls.length });
        const status = result.status || 200;
        return {
          ok: status >= 200 && status < 300,
          status,
          text: async () => JSON.stringify(result.data ?? {}),
        };
      }
    }
    throw new Error(`unexpected request to ${target}`);
  };
}

const META_ROUTES = [
  [/\/media_publish/, () => ({ data: { id: "ig_post_1" } })],
  [/\/media(\?|$)/, () => ({ data: { id: "container_1" } })],
  [/\/container_1\?/, () => ({ data: { status_code: "FINISHED" } })],
  [/\/videos(\?|$)/, () => ({ data: { id: "fb_video_1" } })],
  // POST /videos returns an id before encoding finishes; success waits on this.
  [/\/fb_video_1\?/, () => ({ data: { status: { video_status: "ready" } } })],
  [/\/oauth\/access_token/, () => ({ data: { access_token: "refreshed-token", expires_in: 5184000 } })],
  [/\/me\?/, () => ({ data: { id: "1", name: "ShiBass" } })],
];

const TIKTOK_ROUTES = [
  [/inbox\/video\/init/, () => ({ data: { data: { publish_id: "tt_draft_1" } } })],
  [/publish\/video\/init/, () => ({ data: { data: { publish_id: "tt_direct_1" } } })],
  [/status\/fetch/, () => ({ data: { data: { status: "SEND_TO_USER_INBOX" } } })],
  [/oauth\/token/, () =>
    ({ data: { access_token: "tt-new", refresh_token: "tt-new-refresh", expires_in: 86400 } })],
];

function makePublisher(overrides = {}) {
  return new Publisher({
    config,
    queue,
    vault,
    clock,
    sleep: async () => {},
    fetchImpl: fakeApi([...META_ROUTES, ...TIKTOK_ROUTES]),
    ...overrides,
  });
}

async function approvedCampaign({ platforms = ["instagram"], renders = null } = {}) {
  const reel = path.join(config.paths.output, "reel.mp4");
  const feed = path.join(config.paths.output, "feed.mp4");
  fs.writeFileSync(reel, Buffer.alloc(2048, 1));
  fs.writeFileSync(feed, Buffer.alloc(2048, 2));

  const campaign = await queue.create({
    title: "Shiva Mangala (ShiBass Edit)",
    content: {
      captionHe: "כשסוף סוף פיצחת את הלואו-אנד",
      captionEn: "When the low end finally sits right",
      hashtags: "#psytrance #cubase",
    },
  });
  await queue.transition(campaign.id, STATUS.RENDERING);
  await queue.attachRenders(
    campaign.id,
    renders || [
      { format: "reel", file: reel, width: 1080, height: 1920, durationSeconds: 15 },
      { format: "feed", file: feed, width: 1080, height: 1080, durationSeconds: 15 },
    ]
  );
  await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);
  await queue.recordPreviewProgress(campaign.id, { playedSeconds: 15, durationSeconds: 15 });
  return queue.approve(campaign.id, { actor: "shibass", platforms });
}

beforeEach(() => {
  dir = tempDir();
  config = ensureDirs(load({ home: dir }));
  config.tunnel.provider = "local";
  config.publish.statusPollIntervalMs = 1;
  clock = fixedClock();
  calls = [];
  queue = new CampaignQueue({ file: path.join(dir, "campaigns.json"), config, clock });
  vault = new Vault({ file: path.join(config.paths.config, "tokens.enc"), passphrase: "test" });
  vault.set("meta", {
    accessToken: "meta-token",
    igUserId: "ig_1",
    pageId: "page_1",
    expiresAt: "2026-12-01T00:00:00.000Z",
  });
  vault.set("tiktok", { accessToken: "tt-token", expiresAt: "2026-12-01T00:00:00.000Z" });
});

afterEach(() => cleanup(dir));

describe("the approval guard is the last line of defence", () => {
  test("a campaign awaiting approval is never sent anywhere", async () => {
    const campaign = await queue.create({ title: "Not approved" });
    await queue.transition(campaign.id, STATUS.RENDERING);
    await queue.attachRenders(campaign.id, [{ format: "reel", file: "/tmp/x.mp4" }]);
    await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);

    const publisher = makePublisher();
    await assert.rejects(() => publisher.publish(campaign.id), (err) => err.code === "NOT_APPROVED");
    assert.deepEqual(calls, [], "no network call should have been attempted");
    assert.equal(queue.get(campaign.id).status, STATUS.PENDING_APPROVAL);
  });

  test("a campaign whose caption changed after approval is refused", async () => {
    const campaign = await approvedCampaign();
    const tampered = { ...campaign, content: { ...campaign.content, captionHe: "swapped" } };

    await assert.rejects(
      () => makePublisher().publish(tampered),
      (err) => err.code === "CONTENT_CHANGED"
    );
    assert.deepEqual(calls, []);
  });

  test("a rejected campaign cannot be published", async () => {
    const campaign = await approvedCampaign();
    await queue.transition(campaign.id, STATUS.PENDING_APPROVAL, { note: "revoked" });
    await queue.reject(campaign.id, { reason: "bad hook" });

    await assert.rejects(() => makePublisher().publish(campaign.id));
    assert.deepEqual(calls, []);
  });
});

describe("Instagram", () => {
  test("creates a container, waits for it, then publishes", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, true);
    assert.equal(result.urls.instagram, "https://www.instagram.com/reel/ig_post_1/");

    const sequence = calls.map((c) => `${c.method} ${c.url.replace(/https:\/\/[^/]+/, "")}`);
    assert.ok(sequence.some((s) => s.includes("POST /v21.0/ig_1/media")));
    assert.ok(sequence.some((s) => s.includes("GET /v21.0/container_1")));
    assert.ok(sequence.some((s) => s.includes("POST /v21.0/ig_1/media_publish")));
    assert.equal(queue.get(campaign.id).status, STATUS.PUBLISHED);
  });

  test("hands Meta a public URL for the reel render, not a local path", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    await makePublisher().publish(campaign.id);

    const create = calls.find((c) => c.url.includes("/media") && c.method === "POST");
    assert.match(create.body.video_url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32,}\/reel\.mp4$/);
    assert.equal(create.body.media_type, "REELS");
  });

  test("a container that errors during processing fails the publish", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([
        [/\/media(\?|$)/, () => ({ data: { id: "container_1" } })],
        [/\/container_1\?/, () => ({ data: { status_code: "ERROR", status: "Video format unsupported" } })],
      ]),
    });

    const result = await publisher.publish(campaign.id);
    assert.equal(result.success, false);
    assert.match(result.error, /Video format unsupported/);
    assert.equal(queue.get(campaign.id).status, STATUS.PUBLISH_FAILED);
  });

  test("a Graph API error envelope becomes a readable message", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([
        [
          /\/media/,
          () => ({
            status: 400,
            data: { error: { message: "The video file is too long", code: 352, type: "OAuthException" } },
          }),
        ],
      ]),
    });

    const result = await publisher.publish(campaign.id);
    assert.match(result.error, /The video file is too long/);
  });
});

describe("Facebook", () => {
  test("posts the square render to the page", async () => {
    const campaign = await approvedCampaign({ platforms: ["facebook"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, true);
    const post = calls.find((c) => c.url.includes("/videos") && c.method === "POST");
    assert.match(post.body.file_url, /feed\.mp4$/);
    assert.equal(post.body.description.includes("#psytrance"), true);
    assert.ok(
      calls.some((c) => c.method === "GET" && c.url.includes("/fb_video_1")),
      "must poll video_status before claiming success"
    );
  });

  test("a video that Graph reports as error fails the publish", async () => {
    const campaign = await approvedCampaign({ platforms: ["facebook"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([
        [/\/videos(\?|$)/, () => ({ data: { id: "fb_video_1" } })],
        [/\/fb_video_1\?/, () => ({ data: { status: { video_status: "error" } } })],
      ]),
    });

    const result = await publisher.publish(campaign.id);
    assert.equal(result.success, false);
    assert.match(result.error, /error/);
    assert.equal(queue.get(campaign.id).status, STATUS.PUBLISH_FAILED);
  });
});

describe("TikTok", () => {
  test("defaults to a draft in the inbox so a trending sound can be added", async () => {
    const campaign = await approvedCampaign({ platforms: ["tiktok"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, true);
    const init = calls.find((c) => c.url.includes("init"));
    assert.match(init.url, /inbox\/video\/init/);
    assert.equal(init.body.post_info, undefined);
    assert.match(result.platforms[0].note, /trending sound/);
  });

  test("direct mode sends post_info and targets the publish endpoint", async () => {
    config.publish.tiktokMode = "direct";
    const campaign = await approvedCampaign({ platforms: ["tiktok"] });
    await makePublisher().publish(campaign.id);

    const init = calls.find((c) => c.url.includes("init"));
    assert.match(init.url, /v2\/post\/publish\/video\/init/);
    assert.ok(init.body.post_info.title.length > 0);
    assert.equal(init.body.source_info.source, "PULL_FROM_URL");
  });

  test("the bearer token is sent in the header, never in the body", async () => {
    const campaign = await approvedCampaign({ platforms: ["tiktok"] });
    await makePublisher().publish(campaign.id);

    const init = calls.find((c) => c.url.includes("init"));
    assert.equal(init.headers.authorization, "Bearer tt-token");
    assert.ok(!JSON.stringify(init.body).includes("tt-token"));
  });

  test("an upload that TikTok reports as FAILED is surfaced", async () => {
    const campaign = await approvedCampaign({ platforms: ["tiktok"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([
        [/inbox\/video\/init/, () => ({ data: { data: { publish_id: "tt_1" } } })],
        [/status\/fetch/, () => ({ data: { data: { status: "FAILED", fail_reason: "video_too_short" } } })],
      ]),
    });

    const result = await publisher.publish(campaign.id);
    assert.equal(result.success, false);
    assert.match(result.error, /video_too_short/);
  });
});

describe("token refresh", () => {
  test("a Meta token near expiry is exchanged before uploading", async () => {
    vault.merge("meta", {
      expiresAt: new Date(clock().getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      appId: "app",
      appSecret: "secret",
    });
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    await makePublisher().publish(campaign.id);

    assert.ok(calls.some((c) => c.url.includes("fb_exchange_token")), "should have refreshed");
    assert.equal(vault.get("meta").accessToken, "refreshed-token");
  });

  test("a Meta token with plenty of life left is left alone", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    await makePublisher().publish(campaign.id);
    assert.ok(!calls.some((c) => c.url.includes("fb_exchange_token")));
  });

  test("an expiring TikTok token is refreshed and the new one stored", async () => {
    vault.merge("tiktok", {
      expiresAt: new Date(clock().getTime() + 60 * 1000).toISOString(),
      refreshToken: "tt-refresh",
      clientKey: "key",
      clientSecret: "secret",
    });
    const campaign = await approvedCampaign({ platforms: ["tiktok"] });
    await makePublisher().publish(campaign.id);

    assert.ok(calls.some((c) => c.url.includes("oauth/token")));
    assert.equal(vault.get("tiktok").accessToken, "tt-new");
    assert.equal(vault.get("tiktok").refreshToken, "tt-new-refresh");
  });

  test("a missing connection is reported as such, not as a crash", async () => {
    vault.delete("meta");
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, false);
    assert.match(result.error, /not connected/);
  });
});

describe("multi-platform behaviour", () => {
  test("one platform failing still records the one that worked", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram", "tiktok"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([
        ...META_ROUTES,
        [/inbox\/video\/init/, () => ({ status: 403, data: { error: { message: "scope missing" } } })],
      ]),
    });

    const result = await publisher.publish(campaign.id);
    assert.equal(result.success, false);
    assert.equal(result.partial, true);
    assert.equal(result.urls.instagram, "https://www.instagram.com/reel/ig_post_1/");
    assert.equal(queue.get(campaign.id).status, STATUS.PUBLISH_FAILED);
  });

  test("every tunnel is closed even when a publish throws", async () => {
    const opened = [];
    const campaign = await approvedCampaign({ platforms: ["instagram", "facebook"] });
    const publisher = makePublisher({
      fetchImpl: fakeApi([[/./, () => ({ status: 500, data: { error: { message: "down" } } })]]),
      tunnel: {
        open: async (file) => {
          const entry = { url: `https://fake.invalid/${path.basename(file)}`, closed: false };
          entry.close = async () => {
            entry.closed = true;
          };
          opened.push(entry);
          return entry;
        },
      },
    });

    await publisher.publish(campaign.id);
    assert.equal(opened.length, 2);
    assert.ok(opened.every((t) => t.closed), "tunnels must not be left open");
  });

  test("YouTube is exported for manual upload rather than pretending to post", async () => {
    const campaign = await approvedCampaign({ platforms: ["youtube"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, true);
    const entry = result.platforms[0];
    assert.equal(entry.manual, true);
    assert.ok(fs.existsSync(entry.file));
    assert.deepEqual(calls, [], "no API exists for this path");
  });

  test("an approved campaign whose render disappeared is refused", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    await queue.attachRenders(campaign.id, []);

    assert.equal(queue.get(campaign.id).status, STATUS.PENDING_APPROVAL);
    await assert.rejects(
      () => makePublisher().publish(queue.get(campaign.id)),
      (err) => err.code === "NOT_APPROVED"
    );
    assert.deepEqual(calls, []);
  });

  test("a square-only campaign still publishes to Instagram using what exists", async () => {
    const feed = path.join(config.paths.output, "only-feed.mp4");
    fs.writeFileSync(feed, Buffer.alloc(1024, 3));
    const campaign = await approvedCampaign({
      platforms: ["instagram"],
      renders: [{ format: "feed", file: feed, width: 1080, height: 1080, durationSeconds: 15 }],
    });

    const result = await makePublisher().publish(campaign.id);
    assert.equal(result.success, true);
    const create = calls.find((c) => c.method === "POST" && c.url.includes("/media"));
    assert.match(create.body.video_url, /only-feed\.mp4$/);
  });
});

describe("dry run", () => {
  test("records what would be sent and touches no network or tunnel", async () => {
    config.publish.dryRun = true;
    const campaign = await approvedCampaign({ platforms: ["instagram", "tiktok"] });
    const result = await makePublisher().publish(campaign.id);

    assert.equal(result.success, true);
    assert.equal(result.dryRun, true);
    assert.deepEqual(calls, []);
    assert.equal(result.platforms.length, 2);
    assert.ok(result.platforms[0].caption.includes("#psytrance"));
    assert.equal(queue.get(campaign.id).status, STATUS.PUBLISHED);
  });
});

describe("captions", () => {
  const content = {
    captionHe: "שורה בעברית",
    captionEn: "An English line",
    hashtags: "#psytrance #cubase",
  };

  test("Instagram and Facebook get both languages", () => {
    const caption = composeCaption(content, "instagram");
    assert.match(caption, /שורה בעברית/);
    assert.match(caption, /An English line/);
    assert.match(caption, /#psytrance/);
  });

  test("TikTok leads with English for its international audience", () => {
    const caption = composeCaption(content, "tiktok");
    assert.ok(caption.startsWith("An English line"));
    assert.ok(!caption.includes("שורה בעברית"));
  });

  test("Hebrew is used when there is no English text", () => {
    const caption = composeCaption({ captionHe: "רק עברית", hashtags: "#a" }, "tiktok");
    assert.match(caption, /רק עברית/);
  });

  test("over-long captions are truncated to the platform limit", () => {
    const caption = composeCaption({ captionEn: "x".repeat(5000) }, "tiktok");
    assert.equal(caption.length, 2200);
    assert.ok(caption.endsWith("…"));
  });

  test("empty content produces an empty caption rather than 'undefined'", () => {
    assert.equal(composeCaption({}, "instagram"), "");
    assert.equal(composeCaption(null, "instagram"), "");
  });
});

describe("results log", () => {
  test("each publish appends an auditable record", async () => {
    const campaign = await approvedCampaign({ platforms: ["instagram"] });
    const publisher = makePublisher();
    await publisher.publish(campaign.id);

    const history = publisher.history();
    assert.equal(history.length, 1);
    assert.equal(history[0].campaignId, campaign.id);
    assert.equal(history[0].approvedBy, "shibass");
    assert.ok(history[0].startedAt && history[0].finishedAt);
  });

  test("publishDue only touches campaigns whose slot has arrived", async () => {
    const now = await approvedCampaign({ platforms: ["youtube"] });
    const later = await approvedCampaign({ platforms: ["youtube"] });
    await queue.transition(later.id, STATUS.SCHEDULED, {
      patch: { schedule: { publishAt: "2026-03-01T21:00:00.000Z" } },
    });

    const results = await makePublisher().publishDue();
    assert.deepEqual(results.map((r) => r.campaignId), [now.id]);
  });
});

describe("http retry policy", () => {
  test("a 429 is retried and then succeeds", async () => {
    let attempts = 0;
    const fetchImpl = async () => {
      attempts += 1;
      if (attempts < 3) return { ok: false, status: 429, text: async () => "{}" };
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "ok" }) };
    };

    const { data } = await requestJson(fetchImpl, "https://example.invalid/x", { sleep: async () => {} });
    assert.equal(data.id, "ok");
    assert.equal(attempts, 3);
  });

  test("a 400 is not retried, because the request itself is wrong", async () => {
    let attempts = 0;
    const fetchImpl = async () => {
      attempts += 1;
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: "bad" } }) };
    };

    await assert.rejects(
      () => requestJson(fetchImpl, "https://example.invalid/x", { sleep: async () => {} }),
      (err) => err instanceof ApiError && err.status === 400
    );
    assert.equal(attempts, 1);
  });

  test("retry warnings redact tokens and secrets from the URL", async () => {
    const warnings = [];
    const fetchImpl = async () => ({ ok: false, status: 503, text: async () => "{}" });
    const url =
      "https://graph.example/oauth/access_token?grant_type=fb_exchange_token&client_secret=super-secret&fb_exchange_token=live-token";

    await assert.rejects(() =>
      requestJson(fetchImpl, url, {
        retries: 1,
        sleep: async () => {},
        logger: { warn: (message) => warnings.push(message) },
      })
    );

    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /REDACTED/);
    assert.equal(warnings[0].includes("super-secret"), false);
    assert.equal(warnings[0].includes("live-token"), false);
    assert.equal(redactUrl(url).includes("super-secret"), false);
  });

  test("a non-JSON body is still reported usefully", async () => {
    const fetchImpl = async () => ({ ok: false, status: 502, text: async () => "<html>bad gateway" });
    await assert.rejects(
      () => requestJson(fetchImpl, "https://example.invalid/x", { retries: 0, sleep: async () => {} }),
      /HTTP 502/
    );
  });
});
