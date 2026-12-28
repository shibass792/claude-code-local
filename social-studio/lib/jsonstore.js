"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Small JSON document store. Writes go to a temp file and are renamed, so a
 * crash mid-render can never leave a half-written campaign queue behind.
 */
class JsonStore {
  constructor(file, fallback = []) {
    this.file = file;
    this.fallback = fallback;
    this.queue = Promise.resolve();
  }

  read() {
    if (!fs.existsSync(this.file)) return structuredClone(this.fallback);
    const raw = fs.readFileSync(this.file, "utf8").trim();
    if (!raw) return structuredClone(this.fallback);
    try {
      return JSON.parse(raw);
    } catch (err) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      fs.renameSync(this.file, backup);
      process.emitWarning(`social-studio: ${this.file} was invalid JSON (${err.message}); moved to ${backup}`);
      return structuredClone(this.fallback);
    }
  }

  writeSync(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.file);
    return data;
  }

  /**
   * Serialised read-modify-write. Concurrent callers are chained rather than
   * interleaved, which keeps the approval queue consistent when the UI and a
   * background render both touch it.
   */
  update(mutator) {
    const run = async () => {
      const release = await acquireLock(this.file);
      try {
        const current = this.read();
        const next = await mutator(current);
        return this.writeSync(next === undefined ? current : next);
      } finally {
        release();
      }
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}

const LOCK_STALE_MS = 15000;
const LOCK_WAIT_MS = 10000;

async function acquireLock(file) {
  const lock = `${file}.lock`;
  const started = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      return () => {
        try {
          fs.closeSync(fd);
        } catch {
          // The descriptor may already be closed if the process is shutting down.
        }
        try {
          fs.unlinkSync(lock);
        } catch {
          // Another waiter may have treated a stale lock as abandoned.
        }
      };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > LOCK_STALE_MS) fs.unlinkSync(lock);
      } catch {
        // The lock disappeared between the failed open and the stat.
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new Error(`Timed out waiting for the store lock: ${lock}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

module.exports = { JsonStore };
