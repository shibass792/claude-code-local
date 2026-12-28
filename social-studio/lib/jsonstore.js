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
      const current = this.read();
      const next = await mutator(current);
      return this.writeSync(next === undefined ? current : next);
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}

module.exports = { JsonStore };
