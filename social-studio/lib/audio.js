"use strict";

/**
 * Tempo, beat grid and drop detection over a mono energy envelope.
 *
 * FFmpeg decodes the track; everything after that is plain arithmetic here, so
 * the analysis is unit-testable against synthesised click tracks instead of
 * needing a real song on disk.
 */

const DEFAULTS = {
  analysisSampleRate: 8000,
  envelopeHopMs: 10,
  bpmRange: [80, 200],
  dropMinPositionFraction: 0.08,
  // Tempo detectors love to lock onto half or double time; nudge toward the
  // range dance music actually lives in when the scores are close.
  preferredBpmRange: [110, 180],
  octaveTolerance: 0.85,
};

function rmsEnvelope(samples, { sampleRate, hopMs }) {
  const hop = Math.max(1, Math.round((sampleRate * hopMs) / 1000));
  const frames = Math.floor(samples.length / hop);
  const envelope = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i += 1) {
      const value = samples[i] / 32768;
      sum += value * value;
    }
    envelope[f] = Math.sqrt(sum / hop);
  }
  return { envelope, hop, rate: sampleRate / hop };
}

/**
 * Half-wave rectified rise in a power-compressed envelope.
 *
 * Compression (not a log) is deliberate. A log difference is amplitude
 * invariant, so a quiet offbeat hat following near-silence spikes exactly as
 * hard as the kick, and the beat itself disappears from the onset signal.
 * Raising the envelope to 0.5 keeps quiet onsets visible while preserving the
 * loud/quiet ordering the tempo grid depends on.
 */
function onsetFunction(envelope, compression = 0.5) {
  const onset = new Float64Array(envelope.length);
  let previous = envelope[0] ** compression;
  for (let i = 1; i < envelope.length; i += 1) {
    const current = envelope[i] ** compression;
    onset[i] = Math.max(0, current - previous);
    previous = current;
  }
  return onset;
}

function movingAverage(values, window) {
  const size = Math.max(1, Math.round(window));
  const out = new Float64Array(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= size) sum -= values[i - size];
    out[i] = sum / Math.min(i + 1, size);
  }
  return out;
}

function meanOf(values, from = 0, to = values.length) {
  const start = Math.max(0, Math.floor(from));
  const end = Math.min(values.length, Math.ceil(to));
  if (end <= start) return 0;
  let sum = 0;
  for (let i = start; i < end; i += 1) sum += values[i];
  return sum / (end - start);
}

function autocorrelation(signal, maxLag) {
  const mean = meanOf(signal);
  const centred = Float64Array.from(signal, (v) => v - mean);
  let energy = 0;
  for (const v of centred) energy += v * v;

  const scores = new Float64Array(maxLag + 1);
  if (energy <= 0) return scores;

  for (let lag = 1; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let i = 0; i + lag < centred.length; i += 1) sum += centred[i] * centred[i + lag];
    scores[lag] = sum / energy;
  }
  return scores;
}

/** Autocorrelation at a fractional lag - real beat periods are not whole frames. */
function lagAt(scores, lag) {
  if (lag < 1 || lag >= scores.length - 1) return 0;
  const low = Math.floor(lag);
  const weight = lag - low;
  return scores[low] * (1 - weight) + scores[low + 1] * weight;
}

const HARMONIC_WEIGHTS = [1, 0.5, 0.25];
const BEAT_WINDOW_FRAMES = 1;

function onsetAt(onset, index) {
  if (index < 0 || index >= onset.length - 1) return 0;
  const low = Math.floor(index);
  const weight = index - low;
  return onset[low] * (1 - weight) + onset[low + 1] * weight;
}

/**
 * Phase-aligned comb score for one candidate period.
 *
 * Autocorrelation cannot tell 174 BPM from 87 BPM: a periodic signal correlates
 * with itself at every multiple of its period. This measure can, because it is
 * phase aware and asymmetric:
 *
 *   recall    - how much of the track's onset energy sits on a beat of this grid
 *   precision - how concentrated the energy is at those beats versus everywhere
 *
 * Half time halves the recall (it explains only every other kick); double time
 * halves the precision (half its beats land on silence). Only the true tempo
 * scores well on both.
 */
function combScore(onset, period, totalOnset, phaseStep = 0.25) {
  if (!(period >= 2) || totalOnset <= 0) return { score: 0, phase: 0, recall: 0, precision: 0 };

  const window = BEAT_WINDOW_FRAMES;
  const framesPerBeat = 2 * window + 1;
  const density = totalOnset / onset.length;
  let best = { score: 0, phase: 0, recall: 0, precision: 0 };

  for (let phase = 0; phase < period; phase += phaseStep) {
    let sum = 0;
    let beats = 0;
    for (let index = phase; index < onset.length; index += period) {
      for (let offset = -window; offset <= window; offset += 1) {
        sum += onsetAt(onset, index + offset);
      }
      beats += 1;
    }
    if (beats === 0) continue;

    const recall = sum / totalOnset;
    const precision = sum / (beats * framesPerBeat) / density;
    const score = recall * precision;
    if (score > best.score) best = { score, phase, recall, precision };
  }
  return best;
}

/** Metrical relatives of a tempo: octaves plus the triplet/dotted readings. */
const METRICAL_FACTORS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 4 / 3, 3 / 2, 2, 3, 4];

/**
 * Picks the most rhythmically active window so analysis cost - and tempo drift
 * across the comb - stay bounded on a full-length track.
 */
function busiestWindow(onset, frames) {
  if (onset.length <= frames) return { onset, offset: 0 };
  const step = Math.max(1, Math.floor(frames / 4));
  let bestOffset = 0;
  let bestSum = -Infinity;
  for (let start = 0; start + frames <= onset.length; start += step) {
    let sum = 0;
    for (let i = start; i < start + frames; i += 1) sum += onset[i];
    if (sum > bestSum) {
      bestSum = sum;
      bestOffset = start;
    }
  }
  return { onset: onset.subarray(bestOffset, bestOffset + frames), offset: bestOffset };
}

/**
 * Tempo detection in three passes:
 *
 *  1. Autocorrelation with harmonic summation proposes candidate tempos. This
 *     stage is drift tolerant and cheap, but blind to the octave.
 *  2. Every proposal is expanded with its metrical relatives. Halves and
 *     doubles are not enough: a kick every other click of a 280 BPM grid reads
 *     as 93.3 BPM, which is 140 BPM times two thirds.
 *  3. Comb scoring picks the winner, with a local BPM refinement because the
 *     score is sharp - a few tenths of a BPM visibly drifts the grid.
 */
function detectTempo(onset, envelopeRate, options) {
  const [minBpm, maxBpm] = options.bpmRange;
  const maxAnalysisFrames = Math.round((options.maxTempoWindowSeconds || 60) * envelopeRate);
  const { onset: window } = busiestWindow(onset, maxAnalysisFrames);

  const totalOnset = window.reduce((sum, v) => sum + v, 0);
  const maxLag = Math.min(
    Math.floor(window.length / 2),
    Math.ceil((60 / minBpm) * envelopeRate * HARMONIC_WEIGHTS.length) + 2
  );
  if (maxLag <= (60 / maxBpm) * envelopeRate + 1 || totalOnset <= 0) {
    return { bpm: 0, confidence: 0, periodFrames: 0 };
  }

  const scores = autocorrelation(window, maxLag);
  const proposals = [];
  for (let bpm = minBpm; bpm <= maxBpm + 1e-9; bpm += 0.25) {
    const period = (60 / bpm) * envelopeRate;
    let salience = 0;
    let weightSum = 0;
    for (let k = 0; k < HARMONIC_WEIGHTS.length; k += 1) {
      const lag = period * (k + 1);
      if (lag >= scores.length - 1) break;
      salience += HARMONIC_WEIGHTS[k] * lagAt(scores, lag);
      weightSum += HARMONIC_WEIGHTS[k];
    }
    if (weightSum > 0) proposals.push({ bpm, salience: salience / weightSum });
  }
  if (proposals.length === 0) return { bpm: 0, confidence: 0, periodFrames: 0 };

  const saliences = proposals.map((c) => c.salience);
  const mean = meanOf(saliences);
  const std = Math.sqrt(meanOf(saliences.map((v) => (v - mean) ** 2))) || 1e-9;
  const topSalience = Math.max(...saliences);

  const shortlist = [];
  const addCandidate = (bpm) => {
    if (bpm < minBpm || bpm > maxBpm) return;
    if (shortlist.some((c) => Math.abs(c - bpm) / bpm < 0.02)) return;
    shortlist.push(bpm);
  };

  const ranked = [...proposals].sort((a, b) => b.salience - a.salience);
  for (const candidate of ranked) {
    if (shortlist.length >= 6) break;
    addCandidate(candidate.bpm);
  }
  for (const bpm of [...shortlist]) {
    for (const factor of METRICAL_FACTORS) addCandidate(bpm * factor);
  }

  const evaluate = (bpm, phaseStep) => ({
    bpm,
    comb: combScore(window, (60 / bpm) * envelopeRate, totalOnset, phaseStep),
  });

  let winner = null;
  for (const bpm of shortlist) {
    // Coarse sweep around the candidate, then a fine pass on its best point.
    let local = evaluate(bpm, 0.5);
    for (let delta = -2; delta <= 2; delta += 0.25) {
      const probe = evaluate(bpm * (1 + delta / 100), 0.5);
      if (probe.comb.score > local.comb.score) local = probe;
    }
    for (let delta = -0.3; delta <= 0.3; delta += 0.05) {
      const probe = evaluate(local.bpm * (1 + delta / 100), 0.25);
      if (probe.comb.score > local.comb.score) local = probe;
    }
    if (!winner || local.comb.score > winner.comb.score) winner = local;
  }
  if (!winner || winner.comb.score <= 0) return { bpm: 0, confidence: 0, periodFrames: 0 };

  return {
    bpm: Number(winner.bpm.toFixed(2)),
    confidence: Number(Math.max(0, (topSalience - mean) / std).toFixed(2)),
    periodFrames: (60 / winner.bpm) * envelopeRate,
    grid: winner.comb,
  };
}

/**
 * Aligns a pulse train to the onsets so cuts land on the kick, not near it.
 * The phase is searched at sub-frame resolution and reported in (-beat/2,
 * beat/2], because a grid one beat late is the same grid.
 */
function detectBeatGrid(onset, periodFrames, envelopeRate, durationSeconds) {
  if (!periodFrames || periodFrames < 2) return { offsetSeconds: 0, beatTimes: [] };

  let bestOffset = 0;
  let bestSum = -Infinity;
  for (let offset = 0; offset < periodFrames; offset += 0.25) {
    let sum = 0;
    for (let index = offset; index < onset.length; index += periodFrames) {
      sum += onsetAt(onset, index);
    }
    if (sum > bestSum) {
      bestSum = sum;
      bestOffset = offset;
    }
  }

  const phase = bestOffset > periodFrames / 2 ? bestOffset - periodFrames : bestOffset;
  const beatTimes = [];
  let index = phase;
  while (index < 0) index += periodFrames;
  for (; index < onset.length; index += periodFrames) {
    const time = index / envelopeRate;
    if (time > durationSeconds) break;
    beatTimes.push(Number(time.toFixed(3)));
  }

  return { offsetSeconds: Number((phase / envelopeRate).toFixed(3)), beatTimes };
}

/**
 * A drop is the largest sustained energy jump: quiet build-up behind it, full
 * energy in front of it. Returns the moment to cut to, snapped to a beat.
 */
function detectDrop(envelope, envelopeRate, { durationSeconds, minPositionFraction, beatTimes }) {
  const smooth = movingAverage(envelope, envelopeRate); // 1 second window
  const beforeFrames = Math.round(envelopeRate * 6);
  const afterFrames = Math.round(envelopeRate * 3);
  const start = Math.max(beforeFrames, Math.floor(smooth.length * minPositionFraction));
  const end = smooth.length - afterFrames;

  if (end <= start) {
    return { seconds: 0, confidence: 0, gain: 0 };
  }

  let bestIndex = start;
  let bestGain = -Infinity;
  for (let i = start; i < end; i += 1) {
    const before = meanOf(smooth, i - beforeFrames, i);
    const after = meanOf(smooth, i, i + afterFrames);
    const gain = after - before;
    if (gain > bestGain) {
      bestGain = gain;
      bestIndex = i;
    }
  }

  const rawSeconds = bestIndex / envelopeRate;
  const snapped = snapToBeat(rawSeconds, beatTimes);
  const peak = Math.max(...smooth);
  return {
    seconds: Number(snapped.toFixed(3)),
    rawSeconds: Number(rawSeconds.toFixed(3)),
    gain: Number(bestGain.toFixed(5)),
    confidence: peak > 0 ? Number(Math.min(1, bestGain / peak).toFixed(3)) : 0,
  };
}

function snapToBeat(seconds, beatTimes) {
  if (!beatTimes || beatTimes.length === 0) return seconds;
  let closest = beatTimes[0];
  for (const beat of beatTimes) {
    if (Math.abs(beat - seconds) < Math.abs(closest - seconds)) closest = beat;
  }
  // Only snap when a beat is genuinely nearby.
  return Math.abs(closest - seconds) <= 0.35 ? closest : seconds;
}

function detectPeaks(envelope, envelopeRate, { count = 4, minSpacingSeconds = 6 } = {}) {
  const smooth = movingAverage(envelope, envelopeRate / 2);
  const spacing = Math.round(minSpacingSeconds * envelopeRate);
  const indexed = Array.from(smooth, (value, index) => ({ value, index }))
    .sort((a, b) => b.value - a.value);

  const picked = [];
  for (const item of indexed) {
    if (picked.length >= count) break;
    if (picked.some((p) => Math.abs(p.index - item.index) < spacing)) continue;
    picked.push(item);
  }
  return picked
    .sort((a, b) => a.index - b.index)
    .map((p) => ({ seconds: Number((p.index / envelopeRate).toFixed(3)), energy: Number(p.value.toFixed(5)) }));
}

function loudnessDb(envelope) {
  const mean = meanOf(envelope);
  const peak = Math.max(...envelope, 0);
  return {
    averageDb: Number((20 * Math.log10(mean + 1e-9)).toFixed(2)),
    peakDb: Number((20 * Math.log10(peak + 1e-9)).toFixed(2)),
  };
}

/**
 * Suggested clip windows. Short-form retention lives or dies on the first
 * three seconds, so every window starts a beat before the drop.
 */
function suggestClips(analysis, lengths = [15, 30, 60]) {
  const { durationSeconds, drop, bpm } = analysis;
  const beatSeconds = bpm > 0 ? 60 / bpm : 0.5;
  return lengths
    .filter((length) => length <= Math.max(5, durationSeconds))
    .map((length) => {
      const lead = Math.min(4 * beatSeconds, length * 0.25);
      const start = Math.max(0, Math.min(drop.seconds - lead, Math.max(0, durationSeconds - length)));
      return {
        lengthSeconds: length,
        startSeconds: Number(start.toFixed(3)),
        endSeconds: Number(Math.min(durationSeconds, start + length).toFixed(3)),
        dropOffsetSeconds: Number(Math.max(0, drop.seconds - start).toFixed(3)),
      };
    });
}

function analyzeBuffer(samples, options = {}) {
  const config = { ...DEFAULTS, ...options };
  const sampleRate = config.analysisSampleRate;
  if (!samples || samples.length < sampleRate) {
    throw new Error("Audio is too short to analyse (need at least 1 second)");
  }

  const { envelope, rate } = rmsEnvelope(samples, { sampleRate, hopMs: config.envelopeHopMs });
  const durationSeconds = Number((samples.length / sampleRate).toFixed(3));
  const onset = onsetFunction(envelope);
  const tempo = detectTempo(onset, rate, config);
  const grid = detectBeatGrid(onset, tempo.periodFrames, rate, durationSeconds);
  const drop = detectDrop(envelope, rate, {
    durationSeconds,
    minPositionFraction: config.dropMinPositionFraction,
    beatTimes: grid.beatTimes,
  });

  const analysis = {
    durationSeconds,
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    beatOffsetSeconds: grid.offsetSeconds,
    beatTimes: grid.beatTimes,
    drop,
    peaks: detectPeaks(envelope, rate),
    loudness: loudnessDb(envelope),
    envelopeRate: Number(rate.toFixed(2)),
  };
  analysis.clips = suggestClips(analysis);
  return analysis;
}

async function analyzeFile(file, { ffmpeg, config = {} } = {}) {
  if (!ffmpeg) throw new Error("analyzeFile requires an Ffmpeg instance");
  const merged = { ...DEFAULTS, ...config };
  const probe = await ffmpeg.probe(file);
  const samples = await ffmpeg.decodePcm(file, { sampleRate: merged.analysisSampleRate });
  const analysis = analyzeBuffer(samples, merged);
  return {
    ...analysis,
    // The container duration is authoritative; the PCM read may be truncated.
    durationSeconds: probe.durationSeconds || analysis.durationSeconds,
    source: { file, probe: { audio: probe.audio, video: probe.video } },
  };
}

module.exports = {
  analyzeBuffer,
  analyzeFile,
  rmsEnvelope,
  onsetFunction,
  combScore,
  detectTempo,
  detectBeatGrid,
  detectDrop,
  detectPeaks,
  suggestClips,
  snapToBeat,
  movingAverage,
  DEFAULTS,
};
