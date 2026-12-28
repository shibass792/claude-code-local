#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const { Studio } = require("./lib/studio");
const { STATUS } = require("./lib/campaigns");
const demo = require("./scripts/demo-seed");

const USAGE = `ShiBass Social Studio - command line

  node cli.js doctor                       check FFmpeg, encoder, model and connections
  node cli.js demo                         write sample assets, seed the radar and fill the queue
  node cli.js ingest <file...> [--count N] analyse, render and queue for approval
  node cli.js queue                        list everything awaiting approval
  node cli.js show <id>                    print one campaign in full
  node cli.js approve <id> --platforms instagram,tiktok --watched [--schedule ISO] [--dry-run]
  node cli.js reject <id> [reason]
  node cli.js rerender <id> [--template ID] [--length 15]
  node cli.js radar scan                   collect posts for the watchlist
  node cli.js radar ideas                  show the winning structures found
  node cli.js radar add <name> [url]       add an artist to the watchlist
  node cli.js publish due                  publish everything approved or scheduled and due
  node cli.js history                      recent publish results
  node cli.js token <meta|tiktok> <token> [--ig ID] [--page ID]

Environment:
  SOCIAL_STUDIO_HOME        where campaigns, renders and tokens live
  SOCIAL_STUDIO_PASSPHRASE  encrypts the token vault (optional but recommended)
  FFMPEG_PATH / FFPROBE_PATH
`;

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return { flags, positional };
}

function print(value) {
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function shortCampaign(campaign) {
  return {
    id: campaign.id,
    title: campaign.title,
    status: campaign.status,
    template: campaign.templateId,
    bpm: campaign.analysis?.bpm ?? null,
    hook: campaign.content?.hook || "",
    renders: (campaign.renders || []).map((r) => `${r.format} ${r.width}x${r.height}`),
    watched: `${Math.round((campaign.preview?.watchedFraction || 0) * 100)}%`,
    platforms: campaign.platforms,
  };
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help") {
    print(USAGE);
    return 0;
  }

  const { flags, positional } = parseFlags(rest);
  const studio = new Studio({ home: flags.home || null });
  if (flags["dry-run"]) studio.config.publish.dryRun = true;

  try {
    switch (command) {
      case "doctor": {
        print(await studio.status());
        return 0;
      }

      case "demo": {
        const result = await demo.seed(studio, { count: Number(flags.count) || 3 });
        print({
          message: "Demo material ready. Start the desktop app to review the queue.",
          ...result,
        });
        return 0;
      }

      case "ingest": {
        if (positional.length === 0) {
          print("Give at least one audio file.");
          return 1;
        }
        const files = positional.map((file) => path.resolve(file));
        const result = await studio.ingestAndRender({
          files,
          title: flags.title || null,
          count: Number(flags.count) || 3,
          onProgress: ({ campaignId, fraction, format }) => {
            process.stdout.write(
              `\r${campaignId} ${format} ${String(Math.round((fraction || 0) * 100)).padStart(3)}%   `
            );
          },
        });
        process.stdout.write("\n");
        print({
          bpm: result.analysis.bpm,
          drop: result.analysis.drop.seconds,
          queued: result.rendered.map(shortCampaign),
          failed: result.failed,
        });
        return result.failed.length > 0 ? 1 : 0;
      }

      case "queue": {
        const pending = studio.queue.pending();
        if (pending.length === 0) {
          print("Nothing is waiting for approval.");
          return 0;
        }
        print(pending.map(shortCampaign));
        return 0;
      }

      case "show": {
        const campaign = studio.queue.get(positional[0]);
        if (!campaign) {
          print(`No campaign with id ${positional[0]}`);
          return 1;
        }
        print(campaign);
        return 0;
      }

      case "approve": {
        const id = positional[0];
        const platforms = String(flags.platforms || "")
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);

        // The desktop app unlocks approval by playing the clip. On the command
        // line the operator has to assert that explicitly with --watched.
        // A preview already recorded by the desktop player still counts.
        if (flags.watched === true) {
          const campaign = studio.queue.get(id);
          const duration = campaign?.renders?.[0]?.durationSeconds || 1;
          await studio.queue.recordPreviewProgress(id, {
            playedSeconds: duration,
            durationSeconds: duration,
          });
        }

        const approved = await studio.queue.approve(id, {
          actor: flags.actor || "cli",
          platforms,
          scheduleAt: flags.schedule || null,
        });
        if (flags.schedule) {
          print({ scheduled: approved.schedule.publishAt, platforms: approved.platforms });
          return 0;
        }

        const result = await studio.publisher.publish(approved.id, { actor: flags.actor || "cli" });
        print(result);
        return result.success ? 0 : 1;
      }

      case "reject": {
        const campaign = await studio.queue.reject(positional[0], {
          actor: "cli",
          reason: positional.slice(1).join(" ") || "rejected from the command line",
        });
        print({ id: campaign.id, status: campaign.status });
        return 0;
      }

      case "rerender": {
        const campaign = await studio.rerender(positional[0], {
          templateId: flags.template || null,
          lengthSeconds: flags.length ? Number(flags.length) : null,
        });
        print(shortCampaign(campaign));
        return 0;
      }

      case "radar": {
        const [action, ...args] = positional;
        if (action === "scan") {
          print(await studio.radar.scan());
          return 0;
        }
        if (action === "ideas") {
          const ideas = studio.radar.ideas({ limit: Number(flags.limit) || 12 });
          print(ideas.length === 0 ? "No winning structures yet - scan first." : ideas);
          return 0;
        }
        if (action === "add") {
          print(await studio.radar.addArtist({ name: args[0], url: args[1] || null }));
          return 0;
        }
        if (action === "watchlist") {
          print(studio.radar.watchlist());
          return 0;
        }
        print("radar: use scan, ideas, add or watchlist");
        return 1;
      }

      case "publish": {
        if (positional[0] === "due") {
          print(await studio.publisher.publishDue({ actor: "cli" }));
          return 0;
        }
        print("publish: use due");
        return 1;
      }

      case "history": {
        print(studio.publisher.history({ limit: Number(flags.limit) || 20 }));
        return 0;
      }

      case "token": {
        const [account, token] = positional;
        if (!account || !token) {
          print("token <meta|tiktok> <access-token> [--ig ID] [--page ID]");
          return 1;
        }
        const payload = { accessToken: token };
        if (flags.ig) payload.igUserId = flags.ig;
        if (flags.page) payload.pageId = flags.page;
        if (flags.refresh) payload.refreshToken = flags.refresh;
        studio.vault.merge(account, payload);
        print(studio.vault.status());
        return 0;
      }

      case "status": {
        const counts = {};
        for (const value of Object.values(STATUS)) {
          counts[value] = studio.queue.list({ status: value }).length;
        }
        print(counts);
        return 0;
      }

      default: {
        print(`Unknown command: ${command}\n\n${USAGE}`);
        return 1;
      }
    }
  } finally {
    studio.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`\n${err.message}`);
      if (process.env.SOCIAL_STUDIO_LOG_LEVEL === "debug") console.error(err.stack);
      process.exit(1);
    });
}

module.exports = { main, parseFlags };
