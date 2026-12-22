'use strict';

/**
 * Escape text before it is interpolated into HTML.
 * Radar titles, library tags, and model output are untrusted.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { escapeHtml };
}

if (typeof window !== 'undefined') {
  window.escapeHtml = escapeHtml;
}
