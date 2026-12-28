"use strict";

const assert = require("node:assert/strict");
const { test, describe } = require("node:test");

const {
  analyzeBuffer,
  suggestClips,
  snapToBeat,
  movingAverage,
  combScore,
  rmsEnvelope,
  onsetFunction,
} = require("../lib/audio");
const { clickTrack } = require("./helpers");

describe("tempo detection", () => {
  for (const bpm of [128, 140, 150, 174]) {
    test(`locks onto a ${bpm} BPM click track`, () => {
      const analysis = analyzeBuffer(clickTrack({ bpm, seconds: 24 }));
      assert.ok(
        Math.abs(analysis.bpm - bpm) <= 2.5,
        `expected ~${bpm} BPM, measured ${analysis.bpm}`
      );
      assert.ok(analysis.bpmConfidence > 1, `confidence too low: ${analysis.bpmConfidence}`);
    });
  }

  test("does not double a genuine 90 BPM track just because it is slow", () => {
    const analysis = analyzeBuffer(clickTrack({ bpm: 90, seconds: 24 }));
    assert.ok(Math.abs(analysis.bpm - 90) <= 3, `measured ${analysis.bpm}`);
  });

  test("reads the kick as the beat when an offbeat hat sits between kicks", () => {
    // Clicks land every eighth note; only every other one is the kick. A plain
    // autocorrelation peak reads this as 93.3 BPM (140 x 2/3), not 140.
    const samples = clickTrack({
      bpm: 280,
      seconds: 24,
      gainAt: (_t, index) => (index % 2 === 0 ? 1 : 0.3),
    });
    const analysis = analyzeBuffer(samples);
    assert.ok(Math.abs(analysis.bpm - 140) <= 2.5, `measured ${analysis.bpm}`);
  });

  test("tempo is unaffected by where the busy section sits in a long track", () => {
    // Four quiet minutes then the real music: analysis must find the section
    // that actually has a beat rather than averaging over the silence.
    const samples = clickTrack({
      bpm: 145,
      seconds: 180,
      gainAt: (t) => (t < 120 ? 0.02 : 1),
    });
    const analysis = analyzeBuffer(samples);
    assert.ok(Math.abs(analysis.bpm - 145) <= 2.5, `measured ${analysis.bpm}`);
  });

  test("rejects audio that is too short to analyse", () => {
    assert.throws(() => analyzeBuffer(new Int16Array(100)), /too short/);
  });

  test("silence produces no tempo instead of a crash", () => {
    const analysis = analyzeBuffer(new Int16Array(8000 * 5));
    assert.equal(analysis.bpmConfidence, 0);
    assert.equal(analysis.drop.seconds, 0);
  });
});

describe("beat grid", () => {
  test("beats are spaced by one period and land on the clicks", () => {
    const bpm = 140;
    const analysis = analyzeBuffer(clickTrack({ bpm, seconds: 20 }));
    const beats = analysis.beatTimes;

    assert.ok(beats.length > 30, `expected a full grid, got ${beats.length}`);
    const gaps = beats.slice(1).map((b, i) => b - beats[i]);
    const expected = 60 / bpm;
    for (const gap of gaps) {
      assert.ok(Math.abs(gap - expected) < 0.02, `gap ${gap} differs from ${expected}`);
    }
    // Clicks start at t=0, so the grid should too.
    assert.ok(analysis.beatOffsetSeconds < 0.05, `offset ${analysis.beatOffsetSeconds}`);
  });
});

describe("drop detection", () => {
  test("finds the moment a quiet build-up turns into full energy", () => {
    const dropAt = 12;
    const samples = clickTrack({
      bpm: 140,
      seconds: 30,
      gainAt: (t) => (t < dropAt ? 0.12 : 1),
    });
    const analysis = analyzeBuffer(samples);

    assert.ok(
      Math.abs(analysis.drop.seconds - dropAt) <= 1.2,
      `expected drop near ${dropAt}s, got ${analysis.drop.seconds}s`
    );
    assert.ok(analysis.drop.gain > 0, "drop gain should be positive");
  });

  test("ignores a loud opening bar and reports the real drop later", () => {
    const samples = clickTrack({
      bpm: 140,
      seconds: 40,
      gainAt: (t) => {
        if (t < 1) return 1;
        if (t < 20) return 0.1;
        return 1;
      },
    });
    const analysis = analyzeBuffer(samples);
    assert.ok(analysis.drop.seconds > 15, `drop landed too early at ${analysis.drop.seconds}s`);
  });

  test("a flat track still returns a usable position", () => {
    const analysis = analyzeBuffer(clickTrack({ bpm: 140, seconds: 20 }));
    assert.ok(analysis.drop.seconds >= 0 && analysis.drop.seconds <= analysis.durationSeconds);
  });
});

describe("clip suggestions", () => {
  test("every window starts before the drop and stays inside the track", () => {
    const analysis = analyzeBuffer(
      clickTrack({ bpm: 140, seconds: 90, gainAt: (t) => (t < 30 ? 0.12 : 1) })
    );

    assert.deepEqual(analysis.clips.map((c) => c.lengthSeconds), [15, 30, 60]);
    for (const clip of analysis.clips) {
      assert.ok(clip.startSeconds >= 0);
      assert.ok(clip.endSeconds <= analysis.durationSeconds + 0.01);
      assert.ok(clip.dropOffsetSeconds >= 0, "the drop must fall inside the window");
      assert.ok(clip.dropOffsetSeconds < clip.lengthSeconds, "the drop must not be past the end");
    }
  });

  test("windows longer than the track are dropped", () => {
    const clips = suggestClips({ durationSeconds: 20, drop: { seconds: 8 }, bpm: 140 });
    assert.deepEqual(clips.map((c) => c.lengthSeconds), [15]);
  });
});

describe("comb score", () => {
  function onsetOf(samples) {
    const { envelope } = rmsEnvelope(samples, { sampleRate: 8000, hopMs: 10 });
    const onset = onsetFunction(envelope);
    return { onset, total: onset.reduce((s, v) => s + v, 0) };
  }

  test("the true period beats both half and double time", () => {
    const { onset, total } = onsetOf(clickTrack({ bpm: 140, seconds: 20 }));
    const truePeriod = (60 / 140) * 100;

    const atTrue = combScore(onset, truePeriod, total).score;
    const atHalf = combScore(onset, truePeriod * 2, total).score;
    const atDouble = combScore(onset, truePeriod / 2, total).score;

    assert.ok(atTrue > atHalf, `true ${atTrue} should beat half-time ${atHalf}`);
    assert.ok(atTrue > atDouble, `true ${atTrue} should beat double-time ${atDouble}`);
  });

  test("half time loses recall and double time loses precision", () => {
    const { onset, total } = onsetOf(clickTrack({ bpm: 140, seconds: 20 }));
    const truePeriod = (60 / 140) * 100;

    const half = combScore(onset, truePeriod * 2, total);
    const double = combScore(onset, truePeriod / 2, total);
    const truth = combScore(onset, truePeriod, total);

    assert.ok(half.recall < truth.recall * 0.75, "half time explains fewer onsets");
    assert.ok(double.precision < truth.precision * 0.75, "double time hits silence");
  });

  test("silence scores zero rather than dividing by zero", () => {
    const onset = new Float64Array(500);
    assert.deepEqual(combScore(onset, 40, 0), { score: 0, phase: 0, recall: 0, precision: 0 });
  });
});

describe("helpers", () => {
  test("snapToBeat only snaps when a beat is close by", () => {
    assert.equal(snapToBeat(10.05, [9.9, 10.4]), 9.9);
    assert.equal(snapToBeat(10.0, [5, 15]), 10.0);
    assert.equal(snapToBeat(3, []), 3);
  });

  test("movingAverage smooths without shifting the level", () => {
    const flat = movingAverage(new Float64Array(50).fill(4), 10);
    assert.ok(flat.every((v) => Math.abs(v - 4) < 1e-9));
  });
});
