const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { resolveTrustedRelativeVideoPath, assertLoopbackHttpUrl } = require('./safe-io');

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

function closeHttpServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function startStaticServer(relativeVideoPath, port = DEFAULT_PORT) {
  const resolvedPath = resolveTrustedRelativeVideoPath(relativeVideoPath);
  const fileName = path.basename(resolvedPath);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    fs.createReadStream(resolvedPath).pipe(res);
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

function parseCloudflaredUrl(stdout, stderr) {
  const blob = `${stdout}\n${stderr}`;
  const match = blob.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return match ? match[0] : null;
}

function startCloudflared(localUrl) {
  const token = process.env.CLOUDFLARE_TUNNEL_TOKEN;
  if (!token) {
    return Promise.resolve(null);
  }

  const safeUrl = assertLoopbackHttpUrl(localUrl);
  const cloudflaredBin =
    typeof process.env.CLOUDFLARED_PATH === 'string' && process.env.CLOUDFLARED_PATH
      ? process.env.CLOUDFLARED_PATH
      : 'cloudflared';

  return new Promise((resolve, reject) => {
    const child = spawn(
      cloudflaredBin,
      ['tunnel', '--url', safeUrl, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (err, result) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (err) {
        reject(err);
      } else {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('cloudflared did not return a public URL in time'));
    }, 20000);

    const onChunk = (chunk, isErr) => {
      if (isErr) {
        stderr += chunk.toString();
      } else {
        stdout += chunk.toString();
      }
      const publicUrl = parseCloudflaredUrl(stdout, stderr);
      if (publicUrl) {
        finish(null, {
          publicUrl,
          close: () => {
            child.kill();
            return Promise.resolve();
          },
        });
      }
    };

    child.stdout.on('data', (chunk) => onChunk(chunk, false));
    child.stderr.on('data', (chunk) => onChunk(chunk, true));
    child.on('exit', (code) => {
      if (code !== 0 && !settled) {
        finish(new Error(`cloudflared exited with code ${code}`));
      }
    });
  });
}

async function createTemporaryPublicUrl(relativeVideoPath) {
  const resolvedPath = resolveTrustedRelativeVideoPath(relativeVideoPath);
  const fileName = path.basename(resolvedPath);
  const local = await startStaticServer(relativeVideoPath);
  const tunnel = await startCloudflared(local.localUrl);

  if (tunnel?.publicUrl) {
    return {
      url: `${tunnel.publicUrl}/${fileName}`,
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