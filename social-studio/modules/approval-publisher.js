'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const visuals = require('./visuals');
const { forwardApprovedCampaign, probePublishServer } = require('./publish-client');

const CONNECTIONS_FILE = path.join(__dirname, '..', 'config', 'connections.json');

function readPublishServerConfig() {
  try {
    if (!fs.existsSync(CONNECTIONS_FILE)) return { enabled: false };
    const cfg = JSON.parse(fs.readFileSync(CONNECTIONS_FILE, 'utf8'));
    return cfg.publishServer || { enabled: false };
  } catch {
    return { enabled: false };
  }
}

async function resolvePublishMode(options = {}) {
  const overrideCfg = options.publishServerCfg;
  if (options.dryRun === false) {
    return {
      dryRun: false,
      preferLive: true,
      reason: 'options.dryRun=false',
      ...(overrideCfg ? { publishServerCfg: overrideCfg } : {}),
    };
  }
  if (options.dryRun === true) {
    return {
      dryRun: true,
      preferLive: false,
      reason: 'options.dryRun=true',
      ...(overrideCfg ? { publishServerCfg: overrideCfg } : {}),
    };
  }
  const publishServerCfg = overrideCfg || readPublishServerConfig();
  if (!publishServerCfg.enabled) {
    return { dryRun: true, preferLive: false, reason: 'publishServer disabled' };
  }
  const probe = await probePublishServer(publishServerCfg);
  // Server dryRun===false means POST /v1/publish will hit live Meta/TikTok.
  // Prefer the live client timeout whenever that is true — even if liveReady
  // is false (missing tokens / mediaBaseUrl) or the probe briefly flaked —
  // so an 8s dry-run timeout cannot abort while the server keeps publishing.
  if (probe.online && probe.health?.dryRun === false) {
    return {
      dryRun: false,
      preferLive: true,
      reason: probe.health?.liveReady ? 'publish-server liveReady' : 'publish-server dryRun=false',
      publishServerCfg,
      probe,
    };
  }
  return {
    dryRun: true,
    preferLive: false,
    reason: probe.online ? 'server dry-run / not liveReady' : 'server offline',
    publishServerCfg,
    probe,
  };
}

const OUTPUT_DIR = path.join(__dirname, '..', 'output');
const PENDING_DB = path.join(OUTPUT_DIR, 'pending_campaigns.json');
const RESULTS_DB = path.join(OUTPUT_DIR, 'publish_results.json');
const HISTORY_DB = path.join(OUTPUT_DIR, 'publish_history.json');

const STATUS = Object.freeze({
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  REJECTED: 'REJECTED',
  PUBLISHED: 'PUBLISHED',
  FAILED: 'FAILED',
});

/** Campaign ids with an in-flight publish — prevents double-submit duplicate posts. */
const publishingIds = new Set();

function ensureOutputDir() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  ensureOutputDir();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function createSampleQueue() {
  return [
    {
      id: 'camp_001',
      title: 'Shiva Mangala (ShiBass Edit)',
      videoPath: '',
      duration: '00:15',
      format: 'Reels / TikTok (9:16)',
      style: 'Drop Reaction',
      captionHe: 'כשסוף סוף פיצחת את הלואו-אנד המושלם באולפן 🔊 חכו לדרופ...',
      captionEn: 'When the kick & bass finally sit right in the mix. Wait for the drop! #ShiBass #Psytrance',
      hashtags: '#Psytrance #ElectronicMusic #ProducerLife #Cubase #AudixRecords #ShiBass',
      platforms: ['instagram', 'tiktok', 'facebook'],
      status: STATUS.PENDING_APPROVAL,
      watchedOnce: false,
      createdAt: new Date().toISOString(),
      remixFrom: null,
    },
  ];
}

function getPendingQueue() {
  ensureOutputDir();
  if (!fs.existsSync(PENDING_DB)) {
    const sample = createSampleQueue();
    writeJson(PENDING_DB, sample);
    return sample
      .filter((c) => c.status === STATUS.PENDING_APPROVAL)
      .map((c) => visuals.enrichCampaignVisuals(c));
  }
  const all = readJson(PENDING_DB, []);
  return all
    .filter((c) => c.status === STATUS.PENDING_APPROVAL)
    .map((c) => visuals.enrichCampaignVisuals(c));
}

function saveQueue(campaigns) {
  writeJson(PENDING_DB, campaigns);
}

function loadAllCampaigns() {
  ensureOutputDir();
  if (!fs.existsSync(PENDING_DB)) {
    const sample = createSampleQueue();
    writeJson(PENDING_DB, sample);
    return sample;
  }
  return readJson(PENDING_DB, []);
}

function markWatched(campaignId) {
  const all = loadAllCampaigns();
  const idx = all.findIndex((c) => c.id === campaignId);
  if (idx < 0) {
    return { success: false, error: 'Campaign not found' };
  }
  all[idx].watchedOnce = true;
  saveQueue(all);
  return { success: true, campaign: visuals.enrichCampaignVisuals(all[idx]) };
}

function updateCampaign(campaignId, patch) {
  const all = loadAllCampaigns();
  const idx = all.findIndex((c) => c.id === campaignId);
  if (idx < 0) {
    return { success: false, error: 'Campaign not found' };
  }
  // HITL fields are owned by markWatched / reject / publish — ignore forged patches.
  const {
    id: _id,
    status: _status,
    watchedOnce: _watchedOnce,
    publishedAt: _publishedAt,
    rejectedAt: _rejectedAt,
    publishResult: _publishResult,
    ...safePatch
  } = patch || {};
  all[idx] = { ...all[idx], ...safePatch, id: all[idx].id };
  saveQueue(all);
  return { success: true, campaign: all[idx] };
}

function rejectCampaign(campaignId) {
  const all = loadAllCampaigns();
  const idx = all.findIndex((c) => c.id === campaignId);
  if (idx < 0) {
    return { success: false, error: 'Campaign not found' };
  }
  all[idx].status = STATUS.REJECTED;
  all[idx].rejectedAt = new Date().toISOString();
  saveQueue(all);
  return { success: true, campaign: all[idx] };
}

/**
 * Human-in-the-loop gate: never publish unless watchedOnce is true on disk.
 * Renderer overlays cannot forge status / watchedOnce — see mergeForPublish.
 */
function assertCanPublish(campaign) {
  if (!campaign) {
    throw new Error('No campaign selected');
  }
  if (campaign.status !== STATUS.PENDING_APPROVAL) {
    throw new Error(`Campaign is not pending approval (status=${campaign.status})`);
  }
  if (!campaign.watchedOnce) {
    throw new Error('Watch the preview at least once before publishing');
  }
  if (!Array.isArray(campaign.platforms) || campaign.platforms.length === 0) {
    throw new Error('Select at least one platform');
  }
}

/**
 * Merge UI edits onto the stored campaign while keeping HITL fields authoritative.
 */
function mergeForPublish(stored, campaignData) {
  if (!stored) {
    return { ...campaignData };
  }
  return {
    ...stored,
    ...campaignData,
    id: stored.id,
    status: stored.status,
    watchedOnce: Boolean(stored.watchedOnce),
  };
}

function persistPublishOutcome(campaign, result, publishedAt) {
  const fresh = loadAllCampaigns();
  const freshIdx = fresh.findIndex((c) => c.id === campaign.id);
  if (freshIdx < 0) {
    return;
  }
  fresh[freshIdx] = {
    ...fresh[freshIdx],
    captionHe: campaign.captionHe,
    captionEn: campaign.captionEn,
    hashtags: campaign.hashtags,
    platforms: campaign.platforms,
    status: result.success ? STATUS.PUBLISHED : STATUS.FAILED,
    publishedAt,
    publishResult: result,
  };
  saveQueue(fresh);
}

function previewMediaUrl(campaign, dryRun) {
  if (!dryRun) return null;
  const tunnelId = crypto.randomBytes(6).toString('hex');
  return `https://local-tunnel.example/${tunnelId}/${path.basename(campaign.videoPath || 'preview.mp4')}`;
}

function buildPublishUrls(campaign, dryRun) {
  const urls = {};
  for (const platform of campaign.platforms) {
    urls[platform] = dryRun ? `https://${platform}.com/shibass/mock/${campaign.id}` : null;
  }
  return urls;
}

function applyLiveServerUrls(result, remote) {
  result.serverUrls = remote.body.urls;
  if (remote.body.dryRun === false) {
    Object.assign(result.urls, remote.body.urls);
    result.dryRun = false;
    result.mediaUrl = remote.body.mediaUrl;
  }
}

function applySuccessfulForward(result, remote) {
  result.serverJobId = remote.body.jobId;
  result.serverDryRun = remote.body.dryRun;
  if (remote.body.urls) applyLiveServerUrls(result, remote);
  if (remote.body.ok === false) {
    result.success = false;
    result.error = remote.body.error || 'פרסום חי בשרת נכשל';
  }
}

function applyFailedForward(result, remote) {
  result.success = false;
  result.error = remote.body?.error || remote.error || remote.reason || 'שליחה לשרת הפרסום נכשלה';
  if (remote.body?.jobId) result.serverJobId = remote.body.jobId;
  if (remote.body?.dryRun === false) {
    result.dryRun = false;
    result.serverDryRun = false;
  }
  if (remote.body?.urls) result.serverUrls = remote.body.urls;
}

function applyServerForward(result, remote) {
  result.serverForward = remote;
  if (remote.forwarded && remote.body) {
    applySuccessfulForward(result, remote);
    return;
  }
  applyFailedForward(result, remote);
}

/**
 * Human-approved publisher. Local dry-run by default; when publish-server
 * reports dryRun=false, forwards with preferLive and uses server URLs.
 */
async function publishCampaign(campaignData, options = {}) {
  if (!campaignData?.id) {
    throw new Error('No campaign selected');
  }
  if (publishingIds.has(campaignData.id)) {
    throw new Error('Publish already in progress for this campaign');
  }
  publishingIds.add(campaignData.id);

  try {
    const mode = await resolvePublishMode(options);
    const dryRun = mode.dryRun;
    const all = loadAllCampaigns();
    const idx = all.findIndex((c) => c.id === campaignData.id);
    const stored = idx >= 0 ? all[idx] : null;
    const campaign = mergeForPublish(stored, campaignData);

    assertCanPublish(campaign);

    const publishedAt = new Date().toISOString();
    const temporaryMediaUrl = previewMediaUrl(campaign, dryRun);
    const urls = buildPublishUrls(campaign, dryRun);

    const result = {
      success: true,
      dryRun,
      publishMode: mode.reason,
      publishedAt,
      campaignId: campaign.id,
      platforms: campaign.platforms,
      temporaryMediaUrl,
      urls,
      captionHe: campaign.captionHe,
      captionEn: campaign.captionEn,
      hashtags: campaign.hashtags,
    };

    // Forward to publish server after local approval gate — only when enabled.
    const publishServerCfg =
      options.publishServerCfg || mode.publishServerCfg || readPublishServerConfig();
    if (publishServerCfg.enabled) {
      const remote = await forwardApprovedCampaign(campaign, campaign.platforms, {
        ...publishServerCfg,
        preferLive: mode.preferLive,
      });
      applyServerForward(result, remote);
    } else {
      result.serverForward = { forwarded: false, reason: 'publishServer.enabled=false' };
    }

    // Re-load after the await so concurrent create/reject/watch writes survive.
    if (stored) {
      persistPublishOutcome(campaign, result, publishedAt);
    }

    const results = readJson(RESULTS_DB, []);
    results.unshift(result);
    writeJson(RESULTS_DB, results.slice(0, 200));

    if (result.success) {
      const history = readJson(HISTORY_DB, []);
      history.unshift({
        id: campaign.id,
        title: campaign.title,
        platforms: campaign.platforms,
        publishedAt,
        dryRun: result.dryRun,
        urls: result.urls,
        serverJobId: result.serverJobId,
      });
      writeJson(HISTORY_DB, history.slice(0, 200));
    }

    return result;
  } finally {
    publishingIds.delete(campaignData.id);
  }
}

function getPublishHistory() {
  return readJson(HISTORY_DB, []).map((item) => ({
    ...item,
    coverImage: visuals.artistCover('ShiBass'),
    posterImage: visuals.stylePoster(item.style || item.title),
  }));
}

async function getConnectionHealth() {
  const systemHealth = require('./system-health');
  return systemHealth.getConnectionHealth();
}

module.exports = {
  STATUS,
  getPendingQueue,
  loadAllCampaigns,
  markWatched,
  updateCampaign,
  rejectCampaign,
  publishCampaign,
  getPublishHistory,
  getConnectionHealth,
  assertCanPublish,
  mergeForPublish,
  resolvePublishMode,
  PENDING_DB,
  RESULTS_DB,
  HISTORY_DB,
  OUTPUT_DIR,
};
