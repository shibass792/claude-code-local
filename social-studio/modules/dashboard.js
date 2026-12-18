'use strict';

const radar = require('./radar');
const approval = require('./approval-publisher');
const campaignFactory = require('./campaign-factory');
const visuals = require('./visuals');
const systemHealth = require('./system-health');

/**
 * Aggregated desk command-center payload: stats, images, health, and activity.
 */
async function getDeskPanel() {
  const summary = radar.summarizeRadar();
  const trends = radar.getTopTrendingContent({ winnersOnly: false });
  const winners = trends.filter((t) => t.isWinningTemplate);
  const watchlist = radar.getWatchlist();
  const pending = approval.getPendingQueue();
  const history = approval.getPublishHistory();
  const health = await systemHealth.buildHealthReport();
  const templates = campaignFactory.listTemplates();

  return {
    generatedAt: new Date().toISOString(),
    brand: {
      name: 'ShiBass',
      product: 'Social Studio',
      coverImage: visuals.artistCover('ShiBass'),
      tagline: 'כל החיבורים והסטטוסים — עובד / לא עובד — בלי לחכות לרשת',
    },
    stats: {
      pendingApprovals: pending.length,
      watchedArtists: summary.watchedArtists,
      scannedPosts: summary.scannedPosts,
      winningTemplates: summary.winningTemplates,
      publishedTotal: history.length,
      connectionsReady: health.overview.working,
      connectionsTotal: health.overview.total,
      connectionsWarn: health.overview.warn,
      connectionsBlocked: health.overview.blocked,
      localReady: health.overview.localReady,
      publishReady: health.overview.publishReady,
      outlierThreshold: summary.threshold,
      topHook: summary.topHook,
    },
    health,
    pending: pending.slice(0, 6),
    winners: winners.slice(0, 6),
    trends: trends.slice(0, 8),
    artists: watchlist,
    history: history.slice(0, 8),
    templates,
    connections: health.components,
  };
}

module.exports = {
  getDeskPanel,
};
