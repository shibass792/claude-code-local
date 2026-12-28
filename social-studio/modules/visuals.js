'use strict';

/**
 * Local visual assets for the desktop command-center panel.
 * Paths are relative to social-studio/ui/ so the renderer can load them
 * as same-origin assets under Electron file://.
 */

const ARTIST_COVERS = Object.freeze({
  Astrix: 'assets/covers/astrix.svg',
  'Vini Vici': 'assets/covers/vinivici.svg',
  'Infected Mushroom': 'assets/covers/infected.svg',
  'Ace Ventura': 'assets/covers/aceventura.svg',
  'Morten Granau': 'assets/covers/morten.svg',
  Ranji: 'assets/covers/ranji.svg',
  Bliss: 'assets/covers/bliss.svg',
  ShiBass: 'assets/covers/shibass.svg',
});

const STYLE_POSTERS = Object.freeze([
  { match: /daw|screen/i, poster: 'assets/posters/daw_screen.svg' },
  { match: /crowd|stage|festival|live/i, poster: 'assets/posters/crowd.svg' },
  { match: /educat|tip|secret|sound design|phase/i, poster: 'assets/posters/edu.svg' },
  { match: /spectrum|visualizer|kinetic/i, poster: 'assets/posters/visualizer.svg' },
  { match: /plugin|serum|preset/i, poster: 'assets/posters/sound_design.svg' },
  { match: /before|after|mix/i, poster: 'assets/posters/before_after.svg' },
  { match: /meme|relatable|humor/i, poster: 'assets/posters/meme.svg' },
  { match: /drop|reaction|bass/i, poster: 'assets/posters/drop_reaction.svg' },
]);

const TEMPLATE_POSTERS = Object.freeze({
  drop_reaction: 'assets/posters/drop_reaction.svg',
  sound_design: 'assets/posters/sound_design.svg',
  before_after: 'assets/posters/before_after.svg',
  visualizer: 'assets/posters/visualizer.svg',
  meme: 'assets/posters/meme.svg',
});

const PLATFORM_ACCENTS = Object.freeze({
  instagram: '#E1306C',
  tiktok: '#69C9D0',
  facebook: '#1877F2',
  youtube: '#FF0000',
});

function artistCover(artistName) {
  if (!artistName) {
    return ARTIST_COVERS.ShiBass;
  }
  return ARTIST_COVERS[artistName] || ARTIST_COVERS.ShiBass;
}

function stylePoster(styleText, templateId) {
  if (templateId && TEMPLATE_POSTERS[templateId]) {
    return TEMPLATE_POSTERS[templateId];
  }
  const text = String(styleText || '');
  for (const rule of STYLE_POSTERS) {
    if (rule.match.test(text)) {
      return rule.poster;
    }
  }
  return 'assets/posters/drop_reaction.svg';
}

function platformAccent(platform) {
  return PLATFORM_ACCENTS[String(platform || '').toLowerCase()] || '#3de7ff';
}

function enrichTrendVisuals(post) {
  return {
    ...post,
    coverImage: artistCover(post.artist),
    posterImage: stylePoster(post.style),
    platformAccent: platformAccent(post.platform),
  };
}

function enrichArtistVisuals(artist) {
  return {
    ...artist,
    coverImage: artistCover(artist.name),
  };
}

function enrichCampaignVisuals(campaign) {
  return {
    ...campaign,
    posterImage: stylePoster(campaign.style || campaign.remixFrom?.style, campaign.templateId),
    coverImage: artistCover(campaign.remixFrom?.artist || 'ShiBass'),
  };
}

module.exports = {
  ARTIST_COVERS,
  TEMPLATE_POSTERS,
  artistCover,
  stylePoster,
  platformAccent,
  enrichTrendVisuals,
  enrichArtistVisuals,
  enrichCampaignVisuals,
};
