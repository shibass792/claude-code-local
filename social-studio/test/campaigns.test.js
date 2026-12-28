"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const {
  CampaignQueue,
  ApprovalError,
  STATUS,
  TRANSITIONS,
  canTransition,
} = require("../lib/campaigns");
const { tempDir, cleanup, fixedClock } = require("./helpers");

let dir;
let clock;

function makeQueue(approval = {}) {
  return new CampaignQueue({
    file: path.join(dir, "campaigns.json"),
    config: { approval: { requirePreviewWatched: true, minWatchedFraction: 0.9, ...approval } },
    clock,
  });
}

const RENDER = [
  { format: "reel", file: "/tmp/reel.mp4", width: 1080, height: 1920, durationSeconds: 15 },
];

async function readyForApproval(queue, overrides = {}) {
  const campaign = await queue.create({ title: "Shiva Mangala (ShiBass Edit)", ...overrides });
  await queue.transition(campaign.id, STATUS.RENDERING);
  await queue.attachRenders(campaign.id, RENDER);
  await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);
  await queue.recordPreviewProgress(campaign.id, { playedSeconds: 15, durationSeconds: 15 });
  return campaign.id;
}

beforeEach(() => {
  dir = tempDir();
  clock = fixedClock();
});

afterEach(() => cleanup(dir));

describe("transition graph", () => {
  test("no state can jump straight from PENDING_APPROVAL to PUBLISHING", () => {
    assert.equal(canTransition(STATUS.PENDING_APPROVAL, STATUS.PUBLISHING), false);
  });

  test("PUBLISHING is only reachable from APPROVED, SCHEDULED or a failed publish", () => {
    const sources = Object.entries(TRANSITIONS)
      .filter(([, targets]) => targets.includes(STATUS.PUBLISHING))
      .map(([from]) => from)
      .sort();
    assert.deepEqual(sources, [STATUS.APPROVED, STATUS.PUBLISH_FAILED, STATUS.SCHEDULED].sort());
  });

  test("every declared target status exists in the graph", () => {
    for (const [from, targets] of Object.entries(TRANSITIONS)) {
      for (const to of targets) {
        assert.ok(TRANSITIONS[to], `${from} -> ${to} points at an unknown status`);
      }
    }
  });
});

describe("approval gate", () => {
  test("approve moves PENDING_APPROVAL to APPROVED and records who signed off", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);

    const approved = await queue.approve(id, { actor: "shibass", platforms: ["instagram", "tiktok"] });

    assert.equal(approved.status, STATUS.APPROVED);
    assert.equal(approved.approval.approvedBy, "shibass");
    assert.deepEqual(approved.platforms, ["instagram", "tiktok"]);
    assert.equal(queue.assertPublishable(approved), true);
  });

  test("approve is refused until the preview has actually been watched", async () => {
    const queue = makeQueue();
    const campaign = await queue.create({ title: "Unwatched" });
    await queue.transition(campaign.id, STATUS.RENDERING);
    await queue.attachRenders(campaign.id, RENDER);
    await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);
    await queue.recordPreviewProgress(campaign.id, { playedSeconds: 3, durationSeconds: 15 });

    await assert.rejects(
      () => queue.approve(campaign.id, { platforms: ["instagram"] }),
      (err) => err instanceof ApprovalError && err.code === "PREVIEW_NOT_WATCHED"
    );
    assert.equal(queue.get(campaign.id).status, STATUS.PENDING_APPROVAL);
  });

  test("approve is refused with no platform selected", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await assert.rejects(
      () => queue.approve(id, { platforms: [] }),
      (err) => err.code === "NO_PLATFORM"
    );
  });

  test("approve is refused when nothing has been rendered", async () => {
    const queue = makeQueue({ requirePreviewWatched: false });
    const campaign = await queue.create({ title: "No render" });
    await queue.transition(campaign.id, STATUS.RENDERING);
    await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);
    await assert.rejects(
      () => queue.approve(campaign.id, { platforms: ["tiktok"] }),
      (err) => err.code === "NO_RENDER"
    );
  });

  test("unknown platforms are rejected outright", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await assert.rejects(
      () => queue.approve(id, { platforms: ["myspace"] }),
      (err) => err.code === "UNKNOWN_PLATFORM"
    );
  });
});

describe("assertPublishable", () => {
  test("refuses a campaign that is merely pending approval", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    assert.throws(
      () => queue.assertPublishable(queue.get(id)),
      (err) => err.code === "NOT_APPROVED"
    );
  });

  test("refuses a forged approval status with no approval record", () => {
    const queue = makeQueue();
    assert.throws(
      () =>
        queue.assertPublishable({
          id: "forged",
          status: STATUS.APPROVED,
          platforms: ["instagram"],
          renders: RENDER,
          approval: null,
        }),
      (err) => err.code === "NO_APPROVAL_RECORD"
    );
  });

  test("refuses when the caption changed after approval", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    const approved = await queue.approve(id, { platforms: ["instagram"] });

    const tampered = { ...approved, content: { ...approved.content, captionHe: "swapped out" } };
    assert.throws(
      () => queue.assertPublishable(tampered),
      (err) => err.code === "CONTENT_CHANGED"
    );
  });

  test("refuses a scheduled campaign before its slot", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    const scheduled = await queue.approve(id, {
      platforms: ["instagram"],
      scheduleAt: "2026-03-01T19:00:00.000Z",
    });

    assert.equal(scheduled.status, STATUS.SCHEDULED);
    assert.throws(
      () => queue.assertPublishable(scheduled),
      (err) => err.code === "NOT_DUE"
    );

    clock.advance(60 * 60 * 1000);
    assert.equal(queue.assertPublishable(queue.get(id)), true);
  });
});

describe("editing after approval", () => {
  test("changing the caption revokes the approval", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await queue.approve(id, { platforms: ["instagram"] });

    const edited = await queue.editContent(id, { content: { captionHe: "טקסט חדש" } });

    assert.equal(edited.status, STATUS.PENDING_APPROVAL);
    assert.equal(edited.approval, null);
    assert.throws(() => queue.assertPublishable(edited), (err) => err.code === "NOT_APPROVED");
  });

  test("re-saving identical content keeps the approval intact", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    const approved = await queue.approve(id, { platforms: ["instagram"] });

    const same = await queue.editContent(id, { content: { captionHe: approved.content.captionHe } });
    assert.equal(same.status, STATUS.APPROVED);
  });

  test("replacing the render after approval revokes the approval", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await queue.approve(id, { platforms: ["instagram"] });

    const swapped = await queue.attachRenders(id, [
      { format: "reel", file: "/tmp/other.mp4", width: 1080, height: 1920, durationSeconds: 15 },
    ]);

    assert.equal(swapped.status, STATUS.PENDING_APPROVAL);
    assert.equal(swapped.approval, null);
    assert.throws(() => queue.assertPublishable(swapped), (err) => err.code === "NOT_APPROVED");
  });

  test("a swapped render fails the publish fingerprint even if status was left approved", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    const approved = await queue.approve(id, { platforms: ["instagram"] });
    const tampered = {
      ...approved,
      renders: [{ format: "reel", file: "/tmp/other.mp4", relativeFile: "other.mp4" }],
    };
    assert.throws(() => queue.assertPublishable(tampered), (err) => err.code === "CONTENT_CHANGED");
  });

  test("patch refuses schedule and content changes", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await queue.approve(id, { platforms: ["instagram"] });
    await assert.rejects(
      () => queue.patch(id, { schedule: { publishAt: "2026-03-01T21:00:00.000Z" } }),
      (err) => err.code === "FORBIDDEN_FIELD"
    );
    await assert.rejects(
      () => queue.patch(id, { content: { captionHe: "nope" } }),
      (err) => err.code === "FORBIDDEN_FIELD"
    );
    assert.equal(queue.get(id).status, STATUS.APPROVED);
  });
});

describe("queue mechanics", () => {
  test("illegal transitions throw and leave the status untouched", async () => {
    const queue = makeQueue();
    const campaign = await queue.create({ title: "Illegal" });
    await assert.rejects(
      () => queue.transition(campaign.id, STATUS.PUBLISHED),
      (err) => err.code === "ILLEGAL_TRANSITION"
    );
    assert.equal(queue.get(campaign.id).status, STATUS.DRAFT);
  });

  test("dueForPublish returns approved plus scheduled slots that have arrived", async () => {
    const queue = makeQueue();
    const nowId = await readyForApproval(queue, { title: "Now" });
    await queue.approve(nowId, { platforms: ["tiktok"] });
    const laterId = await readyForApproval(queue, { title: "Later" });
    await queue.approve(laterId, { platforms: ["tiktok"], scheduleAt: "2026-03-01T21:00:00.000Z" });

    assert.deepEqual(queue.dueForPublish().map((c) => c.id), [nowId]);
    clock.set("2026-03-01T21:30:00.000Z");
    assert.equal(queue.dueForPublish().length, 2);
  });

  test("history records every hop with an actor", async () => {
    const queue = makeQueue();
    const id = await readyForApproval(queue);
    await queue.approve(id, { platforms: ["facebook"], actor: "shibass" });
    const history = queue.get(id).history;
    const transitions = history.filter((h) => h.to);

    assert.deepEqual(
      transitions.map((h) => h.to),
      [STATUS.DRAFT, STATUS.RENDERING, STATUS.PENDING_APPROVAL, STATUS.APPROVED]
    );
    assert.equal(transitions.at(-1).actor, "shibass");
    assert.ok(history.some((h) => h.event === "renders_attached"));
  });

  test("renderFor falls back to the closest usable aspect ratio", () => {
    const queue = makeQueue();
    const campaign = { renders: [{ format: "feed", file: "a.mp4" }, { format: "reel", file: "b.mp4" }] };
    assert.equal(queue.renderFor(campaign, "reel").file, "b.mp4");
    assert.equal(queue.renderFor(campaign, "facebook").file, "a.mp4");
    assert.equal(queue.renderFor(campaign, "landscape").file, "b.mp4");
  });

  test("concurrent updates do not lose writes", async () => {
    const queue = makeQueue();
    const ids = [];
    await Promise.all(
      Array.from({ length: 12 }, async (_, i) => {
        const c = await queue.create({ title: `Concurrent ${i}` });
        ids.push(c.id);
      })
    );
    assert.equal(queue.list().length, 12);
    assert.equal(new Set(ids).size, 12);
  });
});
