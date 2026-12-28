"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { main } = require("../cli");
const { CampaignQueue, STATUS } = require("../lib/campaigns");
const { tempDir, cleanup } = require("./helpers");

let dir;

beforeEach(() => {
  dir = tempDir();
});

afterEach(() => cleanup(dir));

async function pendingCampaign() {
  const file = path.join(dir, "campaigns.json");
  const queue = new CampaignQueue({ file, config: {} });
  const render = path.join(dir, "reel.mp4");
  fs.writeFileSync(render, "fake-mp4");
  const campaign = await queue.create({ title: "CLI gate" });
  await queue.transition(campaign.id, STATUS.RENDERING);
  await queue.attachRenders(campaign.id, [
    { format: "reel", file: render, width: 1080, height: 1920, durationSeconds: 15 },
  ]);
  await queue.transition(campaign.id, STATUS.PENDING_APPROVAL);
  return campaign.id;
}

describe("cli approve", () => {
  test("refuses to approve until --watched is passed", async () => {
    const id = await pendingCampaign();
    await assert.rejects(
      () => main(["approve", id, "--platforms", "instagram", "--home", dir, "--dry-run"]),
      /Watch the preview first/
    );
    const queue = new CampaignQueue({ file: path.join(dir, "campaigns.json"), config: {} });
    assert.equal(queue.get(id).status, STATUS.PENDING_APPROVAL);
  });

  test("--watched records the preview and allows a dry-run publish", async () => {
    const id = await pendingCampaign();
    const code = await main([
      "approve",
      id,
      "--platforms",
      "instagram",
      "--watched",
      "--home",
      dir,
      "--dry-run",
    ]);
    assert.equal(code, 0);
    const queue = new CampaignQueue({ file: path.join(dir, "campaigns.json"), config: {} });
    assert.equal(queue.get(id).status, STATUS.PUBLISHED);
  });
});
