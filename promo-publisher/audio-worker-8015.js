'use strict';

/**
 * If Full Audio Worker :8015 is down, serve a live Demucs stage on that port
 * so MIDI Forge / other tools have somewhere real to POST a WAV.
 * Does nothing if :8015 is already bound.
 */

const http = require('http');
const net = require('net');
const { URL } = require('url');
const { getDemucsStatus, runDemucs, processWatchDir, listRecentStems } = require('./modules/demucs-stage');

const HOST = '127.0.0.1';
const PORT = Number(process.env.SHIBASS_AUDIO_WORKER_PORT || 8015);

function send(res, code, payload) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(payload, null, 2));
}

function portFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', () => resolve(false))
      .once('listening', () => tester.close(() => resolve(true)))
      .listen(port, HOST);
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

async function attach(req, res) {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (req.method === 'OPTIONS') {
    send(res, 204, {});
    return;
  }
  if (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/api/health') {
    const status = getDemucsStatus();
    send(res, 200, {
      ok: status.wired,
      service: 'shibass-demucs-audio-stage',
      note: 'Full Audio Worker was offline. This is the Demucs stage bridge. Prefer Studio API :4051 /api/demucs',
      skipped: false,
      ...status,
    });
    return;
  }
  if ((url.pathname === '/api/demucs' || url.pathname === '/api/demucs/status') && req.method === 'GET') {
    send(res, 200, getDemucsStatus());
    return;
  }
  if (
    (url.pathname === '/api/demucs' || url.pathname === '/separate' || url.pathname === '/process')
    && req.method === 'POST'
  ) {
    const body = await readBody(req);
    send(res, 200, runDemucs(body));
    return;
  }
  if (url.pathname === '/api/demucs/watch' && req.method === 'POST') {
    send(res, 200, processWatchDir());
    return;
  }
  if (url.pathname === '/api/demucs/stems' && req.method === 'GET') {
    send(res, 200, listRecentStems());
    return;
  }
  send(res, 404, { error: 'not_found', hint: 'POST /separate { filePath } or use http://127.0.0.1:4051/api/demucs' });
}

async function startIfIdle() {
  const free = await portFree(PORT);
  if (!free) {
    console.log(`:8015 already in use (Full Audio Worker). Demucs bridge not started.`);
    return null;
  }
  const server = http.createServer((req, res) => {
    attach(req, res).catch((err) => send(res, 500, { error: String(err.message || err) }));
  });
  return new Promise((resolve) => {
    server.listen(PORT, HOST, () => {
      console.log(`Demucs audio stage on http://${HOST}:${PORT} (worker was offline)`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startIfIdle().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { startIfIdle, attach };
