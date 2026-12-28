'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const DEFAULT_KIRO_PORT = 5476;
const DEFAULT_KIRO_AGENT = 'lite';

function resolveKiroConfig() {
  const port = Number(process.env.KIROCREW_PORT || DEFAULT_KIRO_PORT);
  const origin = process.env.KIROCREW_ORIGIN || `http://127.0.0.1:${port}`;
  const agent = String(process.env.KIROCREW_AGENT || DEFAULT_KIRO_AGENT).trim() || DEFAULT_KIRO_AGENT;
  return { port, origin, agent };
}

function transportFor(url) {
  return url.protocol === 'https:' ? https : http;
}

function probeKiroCrew(timeoutMs = 800) {
  const { port, origin, agent } = resolveKiroConfig();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    let target;
    try {
      target = new URL('/', origin);
    } catch (error) {
      finish({
        ok: false,
        mock: false,
        up: false,
        status: 0,
        port,
        origin,
        agent,
        error: error.message,
      });
      return;
    }

    const req = transportFor(target).request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || port,
      path: '/',
      method: 'GET',
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      finish({
        ok: true,
        mock: false,
        up: res.statusCode !== 404 && res.statusCode < 500,
        status: res.statusCode,
        port,
        origin,
        agent,
        error: null,
      });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({
        ok: false,
        mock: false,
        up: false,
        status: 0,
        port,
        origin,
        agent,
        error: 'timeout',
      });
    });
    req.on('error', (error) => {
      finish({
        ok: false,
        mock: false,
        up: false,
        status: 0,
        port,
        origin,
        agent,
        error: error.message,
      });
    });
    req.end();
  });
}

async function kiroConnectionCard() {
  const { port, origin } = resolveKiroConfig();
  const probe = await probeKiroCrew();
  let displayPort = port;
  try {
    const parsed = new URL(origin);
    if (parsed.port) {
      displayPort = Number(parsed.port);
    }
  } catch {
    displayPort = port;
  }
  return {
    label: 'Kiro Crew dashboard',
    configured: probe.up,
    available: probe.up,
    mock: false,
    url: origin,
    port: displayPort,
    statusText: probe.up
      ? `Running on ${displayPort}`
      : 'Down — run START-KIRO-CREW.ps1',
    error: probe.error,
  };
}

function readLocalKiroSecret() {
  const fromEnv = String(process.env.KIROCREW_LOCAL_SECRET || '').trim();
  if (fromEnv) {
    return fromEnv;
  }
  const file = path.join(os.homedir(), '.kiro', 'crew', '.local_secret');
  try {
    return String(fs.readFileSync(file, 'utf8')).trim();
  } catch {
    return '';
  }
}

function kiroAuthHeaders(token) {
  const headers = { Accept: 'application/json' };
  const bearer = token || process.env.KIROCREW_API_TOKEN || process.env.KIROCREW_TOKEN;
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  const internal = process.env.KIROCREW_INTERNAL_SECRET;
  if (internal) {
    headers['X-Internal-Secret'] = internal;
  }
  return headers;
}

function httpJson({ method, origin, pathname, headers = {}, body, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(pathname, origin);
    } catch (error) {
      reject(error);
      return;
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const requestHeaders = { ...headers };
    if (payload) {
      requestHeaders['Content-Type'] = 'application/json';
      requestHeaders['Content-Length'] = String(payload.length);
    }
    const req = transportFor(target).request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method,
      timeout: timeoutMs,
      headers: requestHeaders,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.on('error', reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

async function mintKiroSessionToken(origin) {
  const secret = readLocalKiroSecret();
  if (!secret) {
    return { ok: false, error: 'no local Kiro secret' };
  }
  const res = await httpJson({
    method: 'GET',
    origin,
    pathname: '/api/token/local?kind=session',
    headers: { 'X-Local-Secret': secret, Accept: 'application/json' },
    timeoutMs: 4000,
  });
  const token = res.json?.token;
  if (res.status >= 200 && res.status < 300 && token) {
    return { ok: true, token };
  }
  const code = res.json?.code ? ` (${res.json.code})` : '';
  const message = res.json?.error || res.text || `HTTP ${res.status}`;
  return { ok: false, error: `Kiro token mint failed: ${message}${code}`, status: res.status };
}

function buildHookPrompt({ title, bpm, key, language }) {
  return [
    'You write viral Instagram Reel hooks for a psytrance producer named ShiBass.',
    `Track: ${title || 'untitled'}`,
    bpm ? `BPM: ${bpm}` : '',
    key ? `Key: ${key}` : '',
    `Language mix: ${language || 'Hebrew + English'}`,
    'Return exactly 3 hooks, one per line, no numbering preamble.',
    'Each hook must be under 90 characters and mention a concrete musical detail.',
  ]
    .filter(Boolean)
    .join('\n');
}

function extractCompletionText(payload) {
  const choice = payload?.choices?.[0];
  const message = choice?.message?.content;
  if (typeof message === 'string') {
    return message;
  }
  if (Array.isArray(message)) {
    return message.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n');
  }
  if (typeof choice?.text === 'string') {
    return choice.text;
  }
  return '';
}

function parseHookList(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+[\).:\-]\s*/, '').trim())
    .filter((line) => line.length > 8)
    .slice(0, 5);
}

async function generateHooksViaKiro(input = {}) {
  const { origin, agent } = resolveKiroConfig();
  const probe = await probeKiroCrew();
  if (!probe.up) {
    return {
      ok: false,
      mock: false,
      engine: 'kiro',
      error: probe.error ? `Kiro Crew is down (${probe.error})` : 'Kiro Crew is down',
    };
  }

  let token = process.env.KIROCREW_API_TOKEN || process.env.KIROCREW_TOKEN || '';
  if (!token && !process.env.KIROCREW_INTERNAL_SECRET) {
    const minted = await mintKiroSessionToken(origin).catch((error) => ({
      ok: false,
      error: error.message,
    }));
    if (minted.ok) {
      token = minted.token;
    }
  }

  const headers = kiroAuthHeaders(token);
  const model = agent;
  const res = await httpJson({
    method: 'POST',
    origin,
    pathname: '/v1/chat/completions',
    headers,
    timeoutMs: 45000,
    body: {
      model,
      stream: false,
      messages: [
        {
          role: 'system',
          content: 'Write exactly 3 viral Instagram Reel hooks. One per line.',
        },
        {
          role: 'user',
          content: buildHookPrompt(input),
        },
      ],
    },
  });

  if (res.status === 401 || res.status === 403) {
    const detail = res.json?.error?.message || res.json?.error || res.text || `HTTP ${res.status}`;
    return {
      ok: false,
      mock: false,
      engine: 'kiro',
      status: res.status,
      error: `Kiro Crew refused auth (${res.status}): ${detail}`,
    };
  }
  if (res.status < 200 || res.status >= 300 || !res.json) {
    const detail = res.json?.error?.message || res.json?.error || res.text || `HTTP ${res.status}`;
    return {
      ok: false,
      mock: false,
      engine: 'kiro',
      status: res.status,
      error: `Kiro Crew chat failed: ${detail}`,
    };
  }

  const content = extractCompletionText(res.json);
  const hooks = parseHookList(content);
  if (hooks.length < 2) {
    return {
      ok: false,
      mock: false,
      engine: 'kiro',
      model,
      error: 'Kiro Crew returned too few hooks',
    };
  }
  return {
    ok: true,
    mock: false,
    engine: 'kiro',
    model,
    hooks,
  };
}

module.exports = {
  DEFAULT_KIRO_PORT,
  DEFAULT_KIRO_AGENT,
  resolveKiroConfig,
  get KIRO_PORT() {
    return resolveKiroConfig().port;
  },
  get KIRO_ORIGIN() {
    return resolveKiroConfig().origin;
  },
  probeKiroCrew,
  kiroConnectionCard,
  readLocalKiroSecret,
  generateHooksViaKiro,
};
