'use strict';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function resolveProtocol(rawProtocol) {
  if (rawProtocol === 'https:') {
    return 'https:';
  }
  if (rawProtocol === 'http:') {
    return 'http:';
  }
  return null;
}

function formatLoopbackOrigin(protocol, hostname, rawPort) {
  if (!rawPort) {
    return `${protocol}//${hostname}`;
  }
  const portMatch = /^\d{1,5}$/.exec(String(rawPort));
  if (!portMatch) {
    return null;
  }
  const port = Number(portMatch[0]);
  if (port < 1 || port > 65535) {
    return null;
  }
  return `${protocol}//${hostname}:${portMatch[0]}`;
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
  if (LOOPBACK_HOSTS.has(parsed.hostname)) {
    return formatLoopbackOrigin(protocol, parsed.hostname, parsed.port);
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
