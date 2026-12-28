"use strict";

const { app, BrowserWindow, ipcMain, dialog, Notification, protocol, net, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const { Studio } = require("../lib/studio");
const { STATUS } = require("../lib/campaigns");

const MEDIA_SCHEME = "studio-media";
const MEDIA_HOST = "render";

let mainWindow = null;
let studio = null;

/**
 * Must run before app ready. Without `stream`, Chromium's media stack cannot
 * range-request the response and the player shows a black frame; without
 * `standard` the URL is not parsed as an origin at all.
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

/**
 * Renders are served over a custom scheme rather than file://, so the renderer
 * can only ever read files that live under the campaigns directory.
 */
function registerMediaProtocol() {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const url = new URL(request.url);
    // The campaign id lives in the path, not the host: privileged schemes
    // lowercase the hostname, which would corrupt a case-sensitive id.
    const requested = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const root = path.resolve(studio.config.paths.campaigns);
    const resolved = path.resolve(root, requested);

    if (!resolved.startsWith(root + path.sep) || !fs.existsSync(resolved)) {
      studio.logger.warn(`media request refused: ${url.pathname}`);
      return new Response("not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(resolved).toString());
  });
}

function mediaUrl(file) {
  const relative = path.relative(studio.config.paths.campaigns, file);
  if (relative.startsWith("..")) return null;
  const encoded = relative.split(path.sep).map(encodeURIComponent).join("/");
  return `${MEDIA_SCHEME}://${MEDIA_HOST}/${encoded}`;
}

/** Adds a playable URL to each render so the UI never sees a raw disk path. */
function decorate(campaign) {
  if (!campaign) return null;
  return {
    ...campaign,
    renders: (campaign.renders || []).map((render) => ({
      ...render,
      mediaUrl: mediaUrl(render.file),
    })),
  };
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  new Notification({ title, body }).show();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#0c0e14",
    title: "ShiBass Social Studio",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "ui", "index.html"));

  // Renderer failures are otherwise invisible in a packaged app.
  mainWindow.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === "warning") {
      studio.logger.warn(`renderer: ${event.message}`);
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/** Wraps a handler so a thrown error reaches the UI as a message, not a crash. */
function handle(channel, handler) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await handler(...args) };
    } catch (err) {
      if (studio) studio.logger.error(`${channel} failed: ${err.message}`);
      return { ok: false, error: err.message, code: err.code || null };
    }
  });
}

function registerHandlers() {
  handle("studio:status", () => studio.status());
  handle("studio:templates", () => studio.templates());
  handle("studio:paths", () => studio.config.paths);

  handle("queue:pending", () => studio.queue.pending().map(decorate));
  handle("queue:list", (filter) => studio.queue.list(filter || {}).map(decorate));
  handle("queue:get", (id) => decorate(studio.queue.get(id)));

  handle("preview:progress", (id, progress) => studio.queue.recordPreviewProgress(id, progress));
  handle("content:save", (id, payload) =>
    studio.queue.editContent(id, { content: payload.content, platforms: payload.platforms })
  );

  handle("campaign:approve", async (id, payload) => {
    const approved = await studio.queue.approve(id, {
      actor: payload.actor || "user",
      platforms: payload.platforms,
      content: payload.content,
      scheduleAt: payload.scheduleAt || null,
    });
    if (payload.scheduleAt) {
      notify("נשמר לתזמון", `${approved.title} יפורסם ב-${new Date(payload.scheduleAt).toLocaleString("he-IL")}`);
      return { campaign: decorate(approved), result: null };
    }

    const result = await studio.publisher.publish(approved.id, { actor: payload.actor || "user" });
    notify(
      result.success ? "הפרסום הושלם" : "הפרסום נכשל",
      result.success
        ? `${approved.title} → ${Object.keys(result.urls).join(", ") || "הועלה"}`
        : result.error || "בדוק את מסך החיבורים"
    );
    return { campaign: decorate(studio.queue.get(id)), result };
  });

  handle("campaign:reject", (id, reason) => studio.queue.reject(id, { reason }));

  handle("campaign:rerender", async (id, options) => {
    send("render:started", { campaignId: id });
    const campaign = await studio.rerender(id, options || {});
    notify("רינדור מחדש הושלם", campaign.title);
    return decorate(campaign);
  });

  handle("radar:ideas", (limit) => studio.radar.ideas({ limit: limit || 12 }));
  handle("radar:summary", () => studio.radar.summary());
  handle("radar:watchlist", () => studio.radar.watchlist());
  handle("radar:add-artist", (artist) => studio.radar.addArtist(artist));
  handle("radar:remove-artist", (handleName) => studio.radar.removeArtist(handleName));
  handle("radar:scan", async () => {
    const result = await studio.radar.scan();
    notify("סריקת רדאר הושלמה", `${result.added} פוסטים חדשים, ${result.updated} עודכנו`);
    return result;
  });

  handle("ingest:pick", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "בחר טראק, קאבר או הקלטת מסך",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "מדיה", extensions: ["wav", "mp3", "flac", "aiff", "aif", "m4a", "ogg", "png", "jpg", "jpeg", "webp", "mp4", "mov", "mkv"] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  handle("ingest:run", async (payload) => {
    const files = payload.files || [];
    send("render:started", { files });

    const ingested = await studio.ingest({
      files,
      title: payload.title || null,
      count: payload.count || 3,
      formats: payload.formats || null,
    });

    const rendered = [];
    const failed = (ingested.errors || []).map((entry) => ({
      templateId: entry.templateId,
      error: entry.error,
    }));
    for (const campaign of ingested.campaigns) {
      try {
        rendered.push(
          decorate(
            await studio.renderCampaign(campaign.id, {
              onProgress: (progress) =>
                send("render:progress", { campaignId: campaign.id, title: campaign.title, ...progress }),
            })
          )
        );
        send("render:done", { campaignId: campaign.id });
      } catch (err) {
        failed.push({ campaignId: campaign.id, error: err.message });
        send("render:failed", { campaignId: campaign.id, error: err.message });
      }
    }

    notify(
      "סרטונים חדשים ממתינים לאישור",
      `${rendered.length} מוכנים${failed.length ? `, ${failed.length} נכשלו` : ""}`
    );
    return { analysis: ingested.analysis, rendered, failed };
  });

  handle("publish:due", () => studio.publisher.publishDue());
  handle("publish:history", (limit) => studio.publisher.history({ limit: limit || 50 }));
  handle("publish:connections", () => studio.publisher.connections());
  handle("schedule:suggest", () => studio.suggestSchedule());

  handle("vault:set", (account, payload) => {
    studio.vault.merge(account, payload);
    return studio.vault.status();
  });
  handle("vault:status", () => studio.vault.status());

  handle("shell:open-external", (url) => {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new Error("Refusing to open an invalid URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Refusing to open a non-web URL");
    }
    if (parsed.username || parsed.password) {
      throw new Error("Refusing to open a URL with credentials");
    }
    return shell.openExternal(parsed.href);
  });
  handle("shell:reveal", (target) => {
    const root = path.resolve(studio.config.paths.home);
    const resolved = path.resolve(target);
    const insideHome = resolved === root || resolved.startsWith(root + path.sep);
    if (!insideHome) throw new Error("Refusing to reveal a path outside the studio home");
    shell.showItemInFolder(resolved);
    return true;
  });
}

app.whenReady().then(() => {
  studio = new Studio({});
  registerMediaProtocol();
  registerHandlers();
  createWindow();

  studio.logger.info(`studio home: ${studio.config.paths.home}`);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (studio) studio.close();
});

module.exports = { STATUS, MEDIA_SCHEME };
