const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./store');
const { statIfFile } = require('./safe-path');

const DEFAULT_PORT = 17890;

function waitForHealth(url, timeoutMs = 15000) {
  const started = Date.now();

  return new Promise((resolve, reject) => {
    const tick = () => {
      http
        .get(url, (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            resolve(true);
            return;
          }
          retry();
        })
        .on('error', retry);
    };

    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Tunnel health check timed out: ${url}`));
        return;
      }
      setTimeout(tick, 400);
    };

    tick();
  });
}

function resolveCloudflaredBin() {
  const candidates = process.platform === 'win32'
    ? [
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    ]
    : ['/usr/local/bin/cloudflared', '/opt/homebrew/bin/cloudflared', '/usr/bin/cloudflared'];
  const fromEnv = process.env.CLOUDFLARED_PATH;
  if (fromEnv && candidates.includes(fromEnv) && statIfFile(fromEnv)) {
    return fromEnv;
  }
  return candidates.find((bin) => statIfFile(bin)) || null;
}

function closeHttpServer(server) {
  return new Promise((closeResolve) => {
    server.close(() => closeResolve());
  });
}

function extractTryCloudflareUrl(blob) {
  const match = String(blob || '').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return match ? match[0] : null;
}

function startStaticServer(filePath, port = DEFAULT_PORT) {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    throw new Error('Media file not found or path not allowed');
  }
  const resolved = path.resolve(path.normalize(filePath));
  const pubRoot = path.resolve(ROOT);
  if (resolved !== pubRoot && !resolved.startsWith(pubRoot + path.sep)) {
    throw new Error('Media file not found or path not allowed');
  }

  const fileName = path.basename(resolved);
  const server = http.createServer((req, res) => {
    if (!req.url || !req.url.includes(fileName)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    if (resolved !== pubRoot && !resolved.startsWith(pubRoot + path.sep)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const stream = fs.createReadStream(resolved);
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    stream.pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        localUrl: `http://127.0.0.1:${port}/${fileName}`,
        close: () => closeHttpServer(server),
      });
    });
  });
}

async function startCloudflared(localUrl) {
  const token = process.env.CLOUDFLARE_TUNNEL_TOKEN;
  if (!token) {
    return null;
  }

  const bin = resolveCloudflaredBin();
  let parsed;
  try {
    parsed = new URL(String(localUrl || ''));
  } catch {
    return null;
  }
  const host = parsed.hostname;
  if (parsed.protocol !== 'http:' || (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1')) {
    return null;
  }
  const safeUrl = parsed.toString();
  if (!bin || !path.isAbsolute(bin)) {
    return null;
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      ['tunnel', '--url', safeUrl, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('cloudflared did not return a public URL in time'));
    }, 20000);

    const tryResolve = () => {
      const publicUrl = extractTryCloudflareUrl(`${stdout}\n${stderr}`);
      if (publicUrl) {
        clearTimeout(timer);
        resolve({
          publicUrl,
          close: () => {
            child.kill();
            return Promise.resolve();
          },
        });
      }
    };

    child.stdout.on('data', tryResolve);
    child.stderr.on('data', tryResolve);
    child.on('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(`cloudflared exited with code ${code}`));
      }
    });
  });
}

async function createTemporaryPublicUrl(filePath) {
  const local = await startStaticServer(filePath);
  const tunnel = await startCloudflared(local.localUrl);

  if (tunnel?.publicUrl) {
    return {
      url: `${tunnel.publicUrl}/${path.basename(filePath)}`,
      mode: 'cloudflared',
      close: async () => {
        await tunnel.close();
        await local.close();
      },
    };
  }

  // Meta requires HTTPS; without cloudflared we still return local URL for dev/testing.
  return {
    url: local.localUrl,
    mode: 'local-only',
    close: local.close,
  };
}

module.exports = {
  DEFAULT_PORT,
  waitForHealth,
  startStaticServer,
  startCloudflared,
  createTemporaryPublicUrl,
};
