'use strict';

const http = require('node:http');
const { sendJson, sendCors204, tryHandleOsBridge, isAllowedOrigin } = require('./proxy');
const { pathnameOf } = require('./routes');

const DEFAULT_PORT = Number(process.env.OS_PORT || 4000);
const BIND_HOST = process.env.OS_BIND_HOST || '127.0.0.1';

function createOsServer() {
  return http.createServer((req, res) => {
    if (tryHandleOsBridge(req, res)) {
      return;
    }

    const origin = req.headers?.origin;
    if (origin && !isAllowedOrigin(origin)) {
      sendJson(res, 403, { ok: false, mock: false, error: 'Forbidden origin' }, req);
      return;
    }

    const pathname = pathnameOf(req.url);
    const method = String(req.method || 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      sendCors204(res, req);
      return;
    }

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        mock: false,
        service: 'shibass-os',
        port: DEFAULT_PORT,
        note: 'Standalone OS listener. Studio /api prefixes proxy to 4052.',
      }, req);
      return;
    }

    sendJson(res, 404, {
      ok: false,
      mock: false,
      error: 'Unknown route',
    }, req);
  });
}

function listenOsBridge(port = DEFAULT_PORT) {
  const server = createOsServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, BIND_HOST, () => {
      const address = server.address();
      console.log(`[os-bridge] listening on http://${BIND_HOST}:${address.port}`);
      resolve(server);
    });
  });
}

module.exports = {
  BIND_HOST,
  DEFAULT_PORT,
  createOsServer,
  listenOsBridge,
};

async function runCli() {
  try {
    await listenOsBridge();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

if (require.main === module) {
  void runCli();
}
