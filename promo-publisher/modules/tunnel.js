const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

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

function startStaticServer(filePath, port = DEFAULT_PORT) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`Media file not found: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Media file not found: ${filePath}`);
  }

  const fileName = path.basename(filePath);
  const server = http.createServer((req, res) => {
    let pathname = '';
    try {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      res.writeHead(400);
      res.end('Invalid URL');
      return;
    }

    if (path.posix.basename(pathname) !== fileName) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.once('open', () => {
      if (res.writableEnded || res.destroyed) {
        stream.destroy();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
      });
      stream.pipe(res);
    });
    stream.on('error', (err) => {
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(500);
        res.end(err.message);
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!res.writableEnded && !stream.destroyed) {
        stream.destroy();
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        localUrl: `http://127.0.0.1:${address.port}/${encodeURIComponent(fileName)}`,
        close: () =>
          new Promise((closeResolve) => {
            server.close(() => closeResolve());
          }),
      });
    });
  });
}

async function startCloudflared(localUrl, { bin = 'cloudflared' } = {}) {
  const token = process.env.CLOUDFLARE_TUNNEL_TOKEN;
  if (!token) {
    return null;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      fn(value);
    };

    const child = spawn(
      bin,
      ['tunnel', '--url', localUrl, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    timer = setTimeout(() => {
      child.kill();
      finish(reject, new Error('cloudflared did not return a public URL in time'));
    }, 20000);

    const tryResolve = () => {
      const blob = `${stdout}\n${stderr}`;
      const match = blob.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match) {
        finish(resolve, {
          publicUrl: match[0],
          close: () => {
            child.kill();
            return Promise.resolve();
          },
        });
      }
    };

    child.stdout.on('data', tryResolve);
    child.stderr.on('data', tryResolve);
    child.on('error', (err) => {
      finish(reject, err);
    });
    child.on('exit', (code) => {
      if (code !== 0) {
        finish(reject, new Error(`cloudflared exited with code ${code}`));
      } else if (!settled) {
        finish(reject, new Error('cloudflared exited before publishing a public URL'));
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
