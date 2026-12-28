"use strict";

/**
 * Zero-budget growth comes down to posting the right amount at the right hour,
 * so this works out the next prime-time slot and keeps the daily cadence from
 * turning into a burst.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_CADENCE = { instagram: 1, tiktok: 2, facebook: 1, youtube: 1 };

/** Local wall-clock parts, honouring an explicit offset when configured. */
function localParts(date, offsetMinutes) {
  if (offsetMinutes === null || offsetMinutes === undefined) {
    return { hour: date.getHours(), day: date.toDateString() };
  }
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return { hour: shifted.getUTCHours(), day: shifted.toISOString().slice(0, 10) };
}

function atHour(date, hour, offsetMinutes) {
  if (offsetMinutes === null || offsetMinutes === undefined) {
    const slot = new Date(date);
    slot.setHours(hour, 0, 0, 0);
    return slot;
  }
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  shifted.setUTCHours(hour, 0, 0, 0);
  return new Date(shifted.getTime() - offsetMinutes * 60 * 1000);
}

/**
 * The next peak hour at least minLeadMinutes away. A slot that is already
 * within the lead time is skipped rather than scheduled into the past.
 */
function nextPeakSlot(from, { peakHours = [19, 20, 21], timezoneOffsetMinutes = null, minLeadMinutes = 20 } = {}) {
  const start = new Date(from);
  const earliest = new Date(start.getTime() + minLeadMinutes * 60 * 1000);
  const hours = [...new Set(peakHours)].sort((a, b) => a - b);
  if (hours.length === 0) return earliest;

  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const day = new Date(start.getTime() + dayOffset * DAY_MS);
    for (const hour of hours) {
      const slot = atHour(day, hour, timezoneOffsetMinutes);
      if (slot >= earliest) return slot;
    }
  }
  return earliest;
}

/** Spreads posts across distinct slots instead of stacking them on one hour. */
function nextFreeSlot(from, takenIso = [], options = {}) {
  const taken = new Set(takenIso.map((iso) => new Date(iso).getTime()));
  let cursor = new Date(from);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const slot = nextPeakSlot(cursor, options);
    if (!taken.has(slot.getTime())) return slot;
    cursor = new Date(slot.getTime() + 60 * 1000);
  }
  return nextPeakSlot(cursor, options);
}

/**
 * How much room is left today per platform. Over-posting suppresses reach as
 * surely as under-posting, so the cadence is a ceiling, not a target.
 */
function remainingToday(publishedRecords, { now = new Date(), cadence = DEFAULT_CADENCE, timezoneOffsetMinutes = null } = {}) {
  const today = localParts(new Date(now), timezoneOffsetMinutes).day;
  const counts = {};

  for (const record of publishedRecords || []) {
    const at = record.finishedAt || record.publishedAt || record.startedAt;
    if (!at) continue;
    if (localParts(new Date(at), timezoneOffsetMinutes).day !== today) continue;
    for (const entry of record.platforms || []) {
      if (!entry.success) continue;
      counts[entry.platform] = (counts[entry.platform] || 0) + 1;
    }
  }

  const remaining = {};
  for (const [platform, limit] of Object.entries(cadence)) {
    remaining[platform] = Math.max(0, limit - (counts[platform] || 0));
  }
  return { day: today, published: counts, remaining };
}

/** Builds a publishing plan: which campaign goes out when, and where. */
function planQueue(campaigns, { now = new Date(), config = {}, history = [] } = {}) {
  const schedule = config.schedule || {};
  const options = {
    peakHours: schedule.peakHours || [19, 20, 21],
    timezoneOffsetMinutes: schedule.timezoneOffsetMinutes ?? null,
  };
  const budget = remainingToday(history, {
    now,
    cadence: schedule.cadencePerDay || DEFAULT_CADENCE,
    timezoneOffsetMinutes: options.timezoneOffsetMinutes,
  });

  const taken = campaigns.map((c) => c.schedule?.publishAt).filter(Boolean);
  const plan = [];

  for (const campaign of campaigns) {
    const platforms = (campaign.platforms || []).filter(
      (platform) => (budget.remaining[platform] ?? 1) > 0
    );
    const slot = nextFreeSlot(now, taken, options);
    taken.push(slot.toISOString());
    for (const platform of platforms) {
      budget.remaining[platform] -= 1;
    }
    plan.push({
      campaignId: campaign.id,
      title: campaign.title,
      publishAt: slot.toISOString(),
      platforms,
      deferred: (campaign.platforms || []).filter((p) => !platforms.includes(p)),
    });
  }

  return { plan, budget };
}

module.exports = { nextPeakSlot, nextFreeSlot, remainingToday, planQueue, DEFAULT_CADENCE };
