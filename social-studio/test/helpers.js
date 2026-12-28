"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

function tempDir(prefix = "social-studio-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Controllable clock so scheduling and history assertions stay deterministic. */
function fixedClock(iso = "2026-03-01T18:00:00.000Z") {
  let current = new Date(iso);
  const clock = () => new Date(current);
  clock.advance = (ms) => {
    current = new Date(current.getTime() + ms);
    return clock;
  };
  clock.set = (next) => {
    current = new Date(next);
    return clock;
  };
  return clock;
}

/**
 * Synthesises a percussive click track at a known tempo so tempo/drop
 * detection can be asserted without shipping an audio fixture.
 */
function clickTrack({
  bpm = 140,
  seconds = 20,
  sampleRate = 8000,
  toneHz = 220,
  decay = 30,
  gainAt = () => 1,
} = {}) {
  const total = Math.floor(seconds * sampleRate);
  const samples = new Int16Array(total);
  const beatSeconds = 60 / bpm;
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    const beatIndex = Math.floor(t / beatSeconds);
    const phase = t - beatIndex * beatSeconds;
    const attack = Math.exp(-decay * phase);
    // Gain is fixed per click: changing it mid-decay would fake an extra onset.
    const value = Math.sin(2 * Math.PI * toneHz * t) * attack * gainAt(beatIndex * beatSeconds, beatIndex);
    samples[i] = Math.max(-32768, Math.min(32767, Math.round(value * 30000)));
  }
  return samples;
}

module.exports = { tempDir, cleanup, fixedClock, clickTrack };
