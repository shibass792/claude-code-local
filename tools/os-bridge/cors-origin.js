'use strict';

function safeCorsOrigin(originHeader, extraEnv) {
  if (!originHeader) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(String(originHeader));
  } catch {
    return null;
  }
  const protocol = parsed.protocol === 'https:' ? 'https:' : (parsed.protocol === 'http:' ? 'http:' : null);
  if (!protocol) {
    return null;
  }
  let host = null;
  if (parsed.hostname === '127.0.0.1') {
    host = '127.0.0.1';
  } else if (parsed.hostname === 'localhost') {
    host = 'localhost';
  } else if (parsed.hostname === '[::1]') {
    host = '[::1]';
  }
  if (host) {
    if (!parsed.port) {
      return `${protocol}//${host}`;
    }
    const portMatch = String(parsed.port).match(/^[0-9]{1,5}$/);
    if (!portMatch) {
      return null;
    }
    const port = Number(portMatch[0]);
    if (port < 1 || port > 65535) {
      return null;
    }
    return `${protocol}//${host}:${portMatch[0]}`;
  }
  const extra = String(extraEnv || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return extra.find((item) => item === parsed.origin) || null;
}

function isAllowedOrigin(origin, extraEnv) {
  return Boolean(safeCorsOrigin(origin, extraEnv));
}

function corsHeadersFor(req, extraEnv, extraAllowHeaders) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': extraAllowHeaders,
    Allow: 'GET,POST,PUT,DELETE,OPTIONS',
  };
  const allowed = safeCorsOrigin(req?.headers?.origin, extraEnv);
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers.Vary = 'Origin';
  }
  return headers;
}

module.exports = {
  safeCorsOrigin,
  isAllowedOrigin,
  corsHeadersFor,
};
