"use strict";

const fs = require("fs");
const path = require("path");

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function redactSecrets(message) {
  return message.replace(
    /([?&][^=\s]*(?:token|secret|password|authorization|credential)[^=\s]*=)[^&\s]*/gi,
    "$1REDACTED"
  );
}

function create({ level = process.env.SOCIAL_STUDIO_LOG_LEVEL || "info", file = null, scope = "studio" } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  let stream = null;
  let streamFailed = false;

  /**
   * Opened on the first write rather than at construction: a Studio that never
   * logs should not create an empty file, and should not leave an open handle
   * behind. Any failure here degrades to console only - losing a log line must
   * never take down a render or a publish.
   */
  function fileStream() {
    if (stream || streamFailed || !file) return stream;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      stream = fs.createWriteStream(file, { flags: "a" });
      stream.on("error", () => {
        streamFailed = true;
        stream = null;
      });
    } catch {
      streamFailed = true;
    }
    return stream;
  }

  function emit(levelName, message, meta) {
    if (LEVELS[levelName] < threshold) return;
    const line = {
      at: new Date().toISOString(),
      level: levelName,
      scope,
      message: redactSecrets(String(message)),
      ...(meta ? { meta } : {}),
    };
    const text = `[${line.at}] ${levelName.toUpperCase().padEnd(5)} ${scope}: ${line.message}`;
    if (levelName === "error") console.error(text);
    else if (levelName === "warn") console.warn(text);
    else console.log(text);

    const sink = fileStream();
    if (sink) sink.write(`${JSON.stringify(line)}\n`);
  }

  return {
    debug: (m, meta) => emit("debug", m, meta),
    info: (m, meta) => emit("info", m, meta),
    warn: (m, meta) => emit("warn", m, meta),
    error: (m, meta) => emit("error", m, meta),
    child: (childScope) => create({ level, file, scope: `${scope}:${childScope}` }),
    close: () => {
      if (stream) stream.end();
      stream = null;
    },
  };
}

module.exports = { create, LEVELS };
