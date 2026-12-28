"use strict";

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

/**
 * Meta and TikTok both fetch the video themselves over HTTPS - neither will
 * read a file off this machine. So one approved clip is exposed, at a random
 * path, for as long as the upload takes and not a second longer.
 *
 * Guarantees this module is responsible for:
 *   - exactly one file is reachable, chosen by the caller
 *   - the path carries 192 bits of randomness and cannot be guessed or walked
 *   - the door closes on a timer, on a request cap, and on close()
 */

const CLOUDFLARED_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

class LocalFileServer {
  constructor({ file, maxRequests = 25, lifetimeMs = 15 * 60 * 1000, logger = null } = {}) {
    if (!file || !fs.existsSync(file)) throw new Error(`Cannot serve a missing file: ${file}`);
    this.file = file;
    this.token = crypto.randomBytes(24).toString("base64url");
    this.name = path.basename(file);
    this.maxRequests = maxRequests;
    this.lifetimeMs = lifetimeMs;
    this.logger = logger;
    this.requests = 0;
    this.expiresAt = null;
    this.server = null;
    this.port = null;
  }

  get pathname() {
    return `/${this.token}/${encodeURIComponent(this.name)}`;
  }

  get expired() {
    return this.expiresAt !== null && Date.now() > this.expiresAt;
  }

  #handle(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    const authorised = url.pathname === this.pathname;

    const range = req.headers.range;
    const rangeMatch = range ? /bytes=(\d*)-(\d*)/.exec(range) : null;
    const continuation = Boolean(rangeMatch && rangeMatch[1] && Number(rangeMatch[1]) > 0);
    if (!authorised || this.expired || (!continuation && this.requests >= this.maxRequests)) {
      // Same response for a wrong token, an expired window and a used-up
      // budget: nothing here confirms what does exist.
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      if (this.logger && !authorised) this.logger.debug(`tunnel: rejected ${url.pathname}`);
      return;
    }

    if (!continuation) this.requests += 1;
    const stat = fs.statSync(this.file);

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      const start = match && match[1] ? Number(match[1]) : 0;
      const end = match && match[2] ? Number(match[2]) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        res.writeHead(416, { "content-range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "content-type": "video/mp4",
        "content-length": end - start + 1,
        "content-range": `bytes ${start}-${end}/${stat.size}`,
        "accept-ranges": "bytes",
      });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(this.file, { start, end }).pipe(res);
    }

    res.writeHead(200, {
      "content-type": "video/mp4",
      "content-length": stat.size,
      "accept-ranges": "bytes",
    });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(this.file).pipe(res);
  }

  listen(port = 0) {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        try {
          this.#handle(req, res);
        } catch (err) {
          res.writeHead(500);
          res.end();
          if (this.logger) this.logger.error(`tunnel serve failed: ${err.message}`);
        }
      });
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => {
        this.port = this.server.address().port;
        this.expiresAt = Date.now() + this.lifetimeMs;
        resolve({ port: this.port, url: `http://127.0.0.1:${this.port}${this.pathname}` });
      });
    });
  }

  close() {
    this.expiresAt = 0;
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
    });
  }
}

/** Starts a cloudflared quick tunnel and waits for it to report its URL. */
function startCloudflared({ port, binary = "cloudflared", timeoutMs = 45000, logger = null } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, error: err.message, child: null, url: null });
      return;
    }

    let output = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: `cloudflared did not report a URL in ${timeoutMs}ms`, child, url: null }),
      timeoutMs
    );

    const scan = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-16000);
      const match = CLOUDFLARED_URL.exec(output);
      if (match) finish({ ok: true, error: null, child, url: match[0] });
    };
    child.stdout.on("data", scan);
    child.stderr.on("data", scan);
    child.on("error", (err) =>
      finish({
        ok: false,
        error:
          err.code === "ENOENT"
            ? "cloudflared is not installed or not on PATH"
            : err.message,
        child: null,
        url: null,
      })
    );
    child.on("close", (code) =>
      finish({ ok: false, error: `cloudflared exited with ${code}`, child: null, url: null })
    );
    if (logger) logger.debug(`cloudflared starting for port ${port}`);
  });
}

class MediaTunnel {
  constructor({ config, logger = null } = {}) {
    this.config = config;
    this.logger = logger;
  }

  /**
   * Opens public access to one file. Providers:
   *   cloudflared - spawns a quick tunnel (no account needed)
   *   base-url    - the user already has a public hostname pointed here
   *   local       - returns the loopback URL, for dry runs and tests
   */
  async open(file) {
    const settings = this.config.tunnel;
    const server = new LocalFileServer({
      file,
      lifetimeMs: settings.maxLifetimeMs,
      logger: this.logger,
    });
    const local = await server.listen(settings.localPort || 0);

    const close = async () => {
      await server.close();
      if (this.logger) this.logger.debug(`tunnel closed after ${server.requests} request(s)`);
    };

    if (settings.provider === "local") {
      return { url: local.url, provider: "local", close, server };
    }

    if (settings.provider === "base-url") {
      if (!settings.publicBaseUrl) {
        await close();
        throw new Error("tunnel.provider is base-url but tunnel.publicBaseUrl is not set");
      }
      return {
        url: `${settings.publicBaseUrl.replace(/\/$/, "")}${server.pathname}`,
        provider: "base-url",
        close,
        server,
      };
    }

    const tunnel = await startCloudflared({
      port: server.port,
      binary: settings.binary,
      timeoutMs: settings.startTimeoutMs,
      logger: this.logger,
    });

    if (!tunnel.ok) {
      if (tunnel.child) tunnel.child.kill();
      await close();
      throw new Error(
        `Could not open a public tunnel: ${tunnel.error}. Install cloudflared, or set tunnel.provider to "base-url" with your own hostname.`
      );
    }

    return {
      url: `${tunnel.url}${server.pathname}`,
      provider: "cloudflared",
      server,
      close: async () => {
        tunnel.child.kill();
        await close();
      },
    };
  }
}

module.exports = { MediaTunnel, LocalFileServer, startCloudflared, CLOUDFLARED_URL };
