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

function resolveExistingMediaFile(filePath) {
  if (typeof filePath === 'string' && path.isAbsolute(filePath)) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new Error(`Media file not found: ${filePath}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Media file not found: ${filePath}`);
    }
    return { resolvedPath: filePath, stat };
  }

  const resolvedPath = resolveTrustedRelativeVideoPath(filePath);
  return { resolvedPath, stat: fs.statSync(resolvedPath) };
}

function startStaticServer(filePath, port = DEFAULT_PORT) {
  const { resolvedPath, stat } = resolveExistingMediaFile(filePath);
  const fileName = path.basename(resolvedPath);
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

    const stream = fs.createReadStream(resolvedPath);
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

function resolveCloudflaredBin(explicitBin) {
  if (typeof explicitBin === 'string' && explicitBin) {
    return explicitBin;
  }
  if (typeof process.env.CLOUDFLARED_PATH === 'string' && process.env.CLOUDFLARED_PATH) {
    return process.env.CLOUDFLARED_PATH;
  }
  return 'cloudflared';
}

async function startCloudflared(localUrl, { bin } = {}) {
  const token = process.env.CLOUDFLARE_TUNNEL_TOKEN;
  if (!token) {
    return null;
  }

  const safeUrl = assertLoopbackHttpUrl(localUrl);
  const cloudflaredBin = resolveCloudflaredBin(bin);

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (err, result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      if (err) {
        reject(err);
      } else {
        resolve(result);
      }
    };

    const child = spawn(
      cloudflaredBin,
      ['tunnel', '--url', safeUrl, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );

    let stdout = '';
    let stderr = '';

    timer = setTimeout(() => {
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
    child.on('error', (err) => {
      finish(err);
    });
    child.on('exit', (code) => {
      if (code !== 0) {
        finish(new Error(`cloudflared exited with code ${code}`));
      } else if (!settled) {
        finish(new Error('cloudflared exited before publishing a public URL'));
      }
    });
  });
}

async function createTemporaryPublicUrl(relativeVideoPath) {
  const resolvedPath = resolveTrustedRelativeVideoPath(relativeVideoPath);
  const fileName = path.basename(resolvedPath);
  const local = await startStaticServer(resolvedPath);
  try {
    const tunnel = await startCloudflared(local.localUrl);

    if (tunnel?.publicUrl) {
      return {
        url: `${tunnel.publicUrl}/${encodeURIComponent(fileName)}`,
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
  } catch (err) {
    // cloudflared spawn/timeout/exit used to leave :17890 bound with no close handle,
    // so every later publish failed with EADDRINUSE until process restart.
    await local.close().catch(() => {});
    throw err;
  }
}

module.exports = {
  DEFAULT_PORT,
  waitForHealth,
  startStaticServer,
  startCloudflared,
  createTemporaryPublicUrl,
};
