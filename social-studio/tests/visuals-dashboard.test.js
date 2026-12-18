'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const visuals = require('../modules/visuals');
const radar = require('../modules/radar');
const dashboard = require('../modules/dashboard');
const campaignFactory = require('../modules/campaign-factory');

describe('visuals', () => {
  it('maps known artists to local cover assets that exist', () => {
    const cover = visuals.artistCover('Astrix');
    assert.equal(cover, 'assets/covers/astrix.svg');
    const abs = path.join(__dirname, '..', 'ui', cover);
    assert.ok(fs.existsSync(abs), `missing cover file ${abs}`);
  });

  it('falls back to ShiBass cover for unknown artists', () => {
    assert.equal(visuals.artistCover('Unknown DJ'), 'assets/covers/shibass.svg');
  });

  it('picks style posters from keywords and templates', () => {
    assert.equal(visuals.stylePoster('Crowd Reaction + Live Stage Drop'), 'assets/posters/crowd.svg');
    assert.equal(visuals.stylePoster('anything', 'visualizer'), 'assets/posters/visualizer.svg');
  });

  it('enriches trends with cover + poster + accent', () => {
    const enriched = visuals.enrichTrendVisuals({
      artist: 'Vini Vici',
      style: 'DAW Screen + Drop Reaction',
      platform: 'instagram',
    });
    assert.equal(enriched.coverImage, 'assets/covers/vinivici.svg');
    assert.ok(enriched.posterImage.includes('assets/posters/'));
    assert.equal(enriched.platformAccent, '#E1306C');
  });
});

describe('radar visuals wiring', () => {
  it('returns coverImage and posterImage on trending posts', () => {
    const trends = radar.getTopTrendingContent({ winnersOnly: false });
    assert.ok(trends.length > 0);
    for (const t of trends) {
      assert.ok(t.coverImage, `missing cover for ${t.id}`);
      assert.ok(t.posterImage, `missing poster for ${t.id}`);
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'ui', t.coverImage)));
      assert.ok(fs.existsSync(path.join(__dirname, '..', 'ui', t.posterImage)));
    }
  });

  it('returns cover images on watchlist artists', () => {
    const list = radar.getWatchlist();
    assert.ok(list.length >= 5);
    assert.ok(list.every((a) => a.coverImage && a.coverImage.startsWith('assets/covers/')));
  });
});

describe('dashboard desk panel', () => {
  it('aggregates stats, artists with images, winners and templates', async () => {
    const panel = await dashboard.getDeskPanel();
    assert.equal(panel.brand.name, 'ShiBass');
    assert.ok(panel.stats.watchedArtists >= 1);
    assert.ok(panel.stats.scannedPosts >= 1);
    assert.ok(Array.isArray(panel.artists) && panel.artists.length > 0);
    assert.ok(panel.artists[0].coverImage);
    assert.ok(Array.isArray(panel.templates) && panel.templates.length >= 5);
    assert.ok(panel.templates[0].posterImage);
    assert.ok(panel.generatedAt);
    assert.ok(panel.health?.components?.length >= 10);
  });

  it('templates from factory include poster images on disk', () => {
    const templates = campaignFactory.listTemplates();
    for (const t of templates) {
      const abs = path.join(__dirname, '..', 'ui', t.posterImage);
      assert.ok(fs.existsSync(abs), `missing poster ${abs}`);
    }
  });
});
