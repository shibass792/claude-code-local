"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

/** Unwraps the {ok, data, error} envelope from main into a promise. */
function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then((response) => {
    if (!response || response.ok) return response ? response.data : undefined;
    const error = new Error(response.error);
    error.code = response.code;
    throw error;
  });
}

function subscribe(channel, listener) {
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld("studio", {
  status: () => invoke("studio:status"),
  templates: () => invoke("studio:templates"),
  paths: () => invoke("studio:paths"),

  queue: {
    pending: () => invoke("queue:pending"),
    list: (filter) => invoke("queue:list", filter),
    get: (id) => invoke("queue:get", id),
  },

  preview: {
    progress: (id, progress) => invoke("preview:progress", id, progress),
  },

  campaign: {
    saveContent: (id, payload) => invoke("content:save", id, payload),
    approve: (id, payload) => invoke("campaign:approve", id, payload),
    reject: (id, reason) => invoke("campaign:reject", id, reason),
    rerender: (id, options) => invoke("campaign:rerender", id, options),
  },

  radar: {
    ideas: (limit) => invoke("radar:ideas", limit),
    summary: () => invoke("radar:summary"),
    watchlist: () => invoke("radar:watchlist"),
    addArtist: (artist) => invoke("radar:add-artist", artist),
    removeArtist: (handle) => invoke("radar:remove-artist", handle),
    scan: () => invoke("radar:scan"),
  },

  ingest: {
    pick: () => invoke("ingest:pick"),
    run: (payload) => invoke("ingest:run", payload),
    // File.path was removed from Electron; this is the supported replacement.
    pathForFile: (file) => webUtils.getPathForFile(file),
  },

  publish: {
    due: () => invoke("publish:due"),
    history: (limit) => invoke("publish:history", limit),
    connections: () => invoke("publish:connections"),
  },

  schedule: {
    suggest: () => invoke("schedule:suggest"),
  },

  vault: {
    set: (account, payload) => invoke("vault:set", account, payload),
    status: () => invoke("vault:status"),
  },

  openExternal: (url) => invoke("shell:open-external", url),
  reveal: (target) => invoke("shell:reveal", target),

  on: {
    renderStarted: (fn) => subscribe("render:started", fn),
    renderProgress: (fn) => subscribe("render:progress", fn),
    renderDone: (fn) => subscribe("render:done", fn),
    renderFailed: (fn) => subscribe("render:failed", fn),
  },
});
