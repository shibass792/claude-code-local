'use strict';

function resolveProtocol(rawProtocol) {
  if (rawProtocol === 'https:') {
    return 'https:';
  }
  if (rawProtocol === 'http:') {
    return 'http:';
  }
  return null;
}

function loopbackHostLiteral(hostname) {
  if (hostname === '127.0.0.1') {
    return '127.0.0.1';
  }
  if (hostname === 'localhost') {
    return 'localhost';
  }
  if (hostname === '[::1]') {
    return '[::1]';
  }
  return null;
}

function formatLoopbackOrigin(protocol, hostLiteral, rawPort) {
  if (!rawPort) {
    return `${protocol}//${hostLiteral}`;
  }
  const portMatch = /^\d{1,5}$/.exec(String(rawPort));
  if (!portMatch) {
    return null;
  }
  const port = Number(portMatch[0]);
  if (port < 1 || port > 65535) {
    return null;
  }
  return `${protocol}//${hostLiteral}:${port}`;
}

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
  const protocol = resolveProtocol(parsed.protocol);
  if (!protocol) {
    return null;
  }
  const hostLiteral = loopbackHostLiteral(parsed.hostname);
  if (hostLiteral) {
    return formatLoopbackOrigin(protocol, hostLiteral, parsed.port);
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

function extractBearerToken(authorizationHeader) {
  const trimmed = String(authorizationHeader || '').trim();
  const prefix = 'bearer ';
  if (trimmed.length <= prefix.length) {
    return '';
  }
  if (trimmed.slice(0, prefix.length).toLowerCase() !== prefix) {
    return '';
  }
  return trimmed.slice(prefix.length).trim();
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
  extractBearerToken,
  corsHeadersFor,
};
