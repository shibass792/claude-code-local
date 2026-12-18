'use strict';

const radar = require('./radar');
const approval = require('./approval-publisher');
const campaignFactory = require('./campaign-factory');
const visuals = require('./visuals');

/**
 * Aggregated desk command-center payload: stats, images, and recent activity.
 */
function getDeskPanel() {
  const summary = radar.summarizeRadar();
  const trends = radar.getTopTrendingContent({ winnersOnly: false });
  const winners = trends.filter((t) => t.isWinningTemplate);
  const watchlist = radar.getWatchlist();
  const pending = approval.getPendingQueue();
  const history = approval.getPublishHistory();
  const connections = approval.getConnectionHealth();
  const templates = campaignFactory.listTemplates();

  const readyConnections = Object.values(connections).filter((c) => c.connected).length;
  const totalConnections = Object.keys(connections).length;

  return {
    generatedAt: new Date().toISOString(),
    brand: {
      name: 'ShiBass',
      product: 'Social Studio',
      coverImage: visuals.artistCover('ShiBass'),
      tagline: 'פאנל שולחן עבודה — מידע, תמונות ורדאר במקום אחד',
    },
    stats: {
      pendingApprovals: pending.length,
      watchedArtists: summary.watchedArtists,
      scannedPosts: summary.scannedPosts,
      winningTemplates: summary.winningTemplates,
      publishedTotal: history.length,
      connectionsReady: readyConnections,
      connectionsTotal: totalConnections,
      outlierThreshold: summary.threshold,
      topHook: summary.topHook,
    },
    pending: pending.slice(0, 6),
    winners: winners.slice(0, 6),
    trends: trends.slice(0, 8),
    artists: watchlist,
    history: history.slice(0, 8),
    templates,
    connections,
  };
}

module.exports = {
  getDeskPanel,
};
