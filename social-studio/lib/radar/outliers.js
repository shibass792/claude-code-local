"use strict";

/**
 * Finding the posts an algorithm actually pushed.
 *
 * View counts are heavily skewed - one festival clip can be fifty times an
 * artist's normal reach - so a mean and a standard deviation are useless here.
 * The baseline is a recency-weighted *median*, and the dispersion is a median
 * absolute deviation computed in log space, where view counts are roughly
 * symmetric. That keeps a single viral post from redefining "normal" for the
 * artist it belongs to.
 */

const MAD_TO_SIGMA = 1.4826;
const DAY_MS = 24 * 60 * 60 * 1000;

function median(values) {
  const sorted = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function weightedMedian(pairs) {
  const items = pairs
    .filter(([value, weight]) => Number.isFinite(value) && weight > 0)
    .sort((a, b) => a[0] - b[0]);
  if (items.length === 0) return 0;

  const total = items.reduce((sum, [, weight]) => sum + weight, 0);
  let accumulated = 0;
  for (const [value, weight] of items) {
    accumulated += weight;
    if (accumulated >= total / 2) return value;
  }
  return items.at(-1)[0];
}

function medianAbsoluteDeviation(values, centre = median(values)) {
  if (values.length === 0) return 0;
  return median(values.map((v) => Math.abs(v - centre)));
}

function ageDays(post, now) {
  const at = post.publishedAt ? new Date(post.publishedAt).getTime() : NaN;
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, (new Date(now).getTime() - at) / DAY_MS);
}

function recencyWeight(post, { now, halfLifeDays }) {
  if (!halfLifeDays || halfLifeDays <= 0) return 1;
  return 0.5 ** (ageDays(post, now) / halfLifeDays);
}

function engagement(post) {
  const views = Math.max(0, Number(post.views) || 0);
  const likes = Math.max(0, Number(post.likes) || 0);
  const comments = Math.max(0, Number(post.comments) || 0);
  const shares = Math.max(0, Number(post.shares) || 0);
  const saves = Math.max(0, Number(post.saves) || 0);
  const rate = (value) => (views > 0 ? Number((value / views).toFixed(5)) : 0);

  return {
    engagementRate: rate(likes + comments + shares + saves),
    likeRate: rate(likes),
    commentRate: rate(comments),
    // Shares and saves are the signals that push a reel into Explore, so they
    // are tracked separately rather than folded into one engagement number.
    shareRate: rate(shares),
    saveRate: rate(saves),
  };
}

/**
 * Baseline reach for one artist. The post under test is excluded from its own
 * baseline; otherwise a channel with few posts scores every post as average.
 */
function artistBaseline(posts, { now = new Date(), halfLifeDays = 45, excludeId = null } = {}) {
  const sample = posts.filter((p) => p.id !== excludeId && Number(p.views) > 0);
  if (sample.length === 0) return { median: 0, logMedian: 0, logMad: 0, samples: 0 };

  const weighted = sample.map((p) => [Number(p.views), recencyWeight(p, { now, halfLifeDays })]);
  const logs = sample.map((p) => Math.log(Math.max(1, Number(p.views))));
  const logMedian = median(logs);

  return {
    median: weightedMedian(weighted),
    logMedian,
    logMad: medianAbsoluteDeviation(logs, logMedian),
    samples: sample.length,
  };
}

function scorePost(post, posts, options = {}) {
  const { now = new Date(), halfLifeDays = 45 } = options;
  const baseline = artistBaseline(posts, { now, halfLifeDays, excludeId: post.id });
  const views = Math.max(0, Number(post.views) || 0);

  const outlierScore = baseline.median > 0 ? Number((views / baseline.median).toFixed(2)) : 0;
  const sigma = baseline.logMad * MAD_TO_SIGMA;
  const robustZ =
    sigma > 0 ? Number(((Math.log(Math.max(1, views)) - baseline.logMedian) / sigma).toFixed(2)) : 0;

  return {
    ...post,
    ...engagement(post),
    outlierScore,
    robustZ,
    baselineViews: Math.round(baseline.median),
    baselineSamples: baseline.samples,
    ageDays: Number(ageDays(post, now).toFixed(1)),
  };
}

/**
 * Scores every post per artist and flags the winners.
 *
 * A winner needs both a large ratio against its own artist's baseline and
 * enough sibling posts for that baseline to mean anything. Where dispersion is
 * measurable the robust z-score has to clear its threshold too, which filters
 * out artists whose reach is simply erratic.
 */
function findOutliers(posts, options = {}) {
  const {
    now = new Date(),
    halfLifeDays = 45,
    outlierThreshold = 2.5,
    minSamplesPerArtist = 5,
    robustZThreshold = 3,
  } = options;

  const byArtist = new Map();
  for (const post of posts) {
    const key = post.artist || post.handle || "unknown";
    if (!byArtist.has(key)) byArtist.set(key, []);
    byArtist.get(key).push(post);
  }

  const scored = [];
  for (const artistPosts of byArtist.values()) {
    for (const post of artistPosts) {
      const result = scorePost(post, artistPosts, { now, halfLifeDays });
      const enoughHistory = result.baselineSamples >= minSamplesPerArtist - 1;
      const bigRatio = result.outlierScore >= outlierThreshold;
      const significant = result.robustZ === 0 || result.robustZ >= robustZThreshold;
      result.isWinner = Boolean(enoughHistory && bigRatio && significant);
      result.reasons = {
        enoughHistory,
        bigRatio,
        significant,
      };
      scored.push(result);
    }
  }

  return scored.sort((a, b) => b.outlierScore - a.outlierScore);
}

/**
 * Ranks winners for the inspiration tab. Reach ratio leads, then the share and
 * save rates that actually drive distribution, then freshness - a format that
 * worked eight months ago is not the format working now.
 */
function rankIdeas(scored, { limit = 12, now = new Date() } = {}) {
  return scored
    .filter((post) => post.isWinner)
    .map((post) => {
      const freshness = 1 / (1 + (post.ageDays ?? ageDays(post, now)) / 30);
      const distribution = post.shareRate * 3 + post.saveRate * 3 + post.commentRate;
      return { ...post, ideaScore: Number((post.outlierScore * (1 + distribution) * freshness).toFixed(3)) };
    })
    .sort((a, b) => b.ideaScore - a.ideaScore)
    .slice(0, limit);
}

module.exports = {
  median,
  weightedMedian,
  medianAbsoluteDeviation,
  recencyWeight,
  engagement,
  artistBaseline,
  scorePost,
  findOutliers,
  rankIdeas,
  MAD_TO_SIGMA,
};
