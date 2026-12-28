"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { LocalFileServer, MediaTunnel, CLOUDFLARED_URL } = require("../lib/tunnel");
const { load } = require("../lib/config");
const { tempDir, cleanup } = require("./helpers");

let dir;
let file;

beforeEach(() => {
  dir = tempDir();
  file = path.join(dir, "reel.mp4");
  fs.writeFileSync(file, Buffer.alloc(4096, 7));
});

afterEach(() => cleanup(dir));

async function withServer(options, body) {
  const server = new LocalFileServer({ file, ...options });
  const { url } = await server.listen(0);
  try {
    return await body({ server, url });
  } finally {
    await server.close();
  }
}

describe("local media server", () => {
  test("serves the one approved file at its token path", async () => {
    await withServer({}, async ({ url }) => {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "video/mp4");
      assert.equal((await response.arrayBuffer()).byteLength, 4096);
    });
  });

  test("the token is long enough not to be guessable", async () => {
    await withServer({}, async ({ server }) => {
      assert.ok(server.token.length >= 32, `token was ${server.token.length} chars`);
    });
  });

  test("any other path is a 404", async () => {
    await withServer({}, async ({ server }) => {
      const base = `http://127.0.0.1:${server.port}`;
      for (const suffix of ["/", "/reel.mp4", "/wrong-token/reel.mp4", "/../reel.mp4"]) {
        const response = await fetch(`${base}${suffix}`);
        assert.equal(response.status, 404, `${suffix} should not be served`);
      }
    });
  });

  test("path traversal cannot reach a neighbouring file", async () => {
    fs.writeFileSync(path.join(dir, "secret.txt"), "private");
    await withServer({}, async ({ server }) => {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/${server.token}/..%2Fsecret.txt`
      );
      assert.equal(response.status, 404);
    });
  });

  test("range requests are honoured, because the platforms use them", async () => {
    await withServer({}, async ({ url }) => {
      const response = await fetch(url, { headers: { range: "bytes=0-99" } });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("content-range"), "bytes 0-99/4096");
      assert.equal((await response.arrayBuffer()).byteLength, 100);
    });
  });

  test("an unsatisfiable range is rejected", async () => {
    await withServer({}, async ({ url }) => {
      const response = await fetch(url, { headers: { range: "bytes=99999-" } });
      assert.equal(response.status, 416);
    });
  });

  test("HEAD returns the metadata with no body", async () => {
    await withServer({}, async ({ url }) => {
      const response = await fetch(url, { method: "HEAD" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-length"), "4096");
    });
  });

  test("the request budget closes the door", async () => {
    await withServer({ maxRequests: 2 }, async ({ url }) => {
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await fetch(url)).status, 404);
    });
  });

  test("range continuations do not spend the request budget", async () => {
    await withServer({ maxRequests: 1 }, async ({ url }) => {
      assert.equal((await fetch(url, { headers: { range: "bytes=0-99" } })).status, 206);
      assert.equal((await fetch(url, { headers: { range: "bytes=100-199" } })).status, 206);
      assert.equal((await fetch(url, { headers: { range: "bytes=200-299" } })).status, 206);
      assert.equal((await fetch(url)).status, 404);
    });
  });

  test("an expired window stops serving", async () => {
    await withServer({ lifetimeMs: -1 }, async ({ url }) => {
      assert.equal((await fetch(url)).status, 404);
    });
  });

  test("nothing is served after close", async () => {
    const server = new LocalFileServer({ file });
    const { url } = await server.listen(0);
    await server.close();
    await assert.rejects(() => fetch(url));
  });

  test("refuses to serve a file that does not exist", () => {
    assert.throws(() => new LocalFileServer({ file: path.join(dir, "nope.mp4") }), /missing file/);
  });
});

describe("media tunnel providers", () => {
  test("local provider hands back the loopback URL", async () => {
    const config = load({ home: dir });
    config.tunnel.provider = "local";
    const opened = await new MediaTunnel({ config }).open(file);

    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\//);
    assert.equal((await fetch(opened.url)).status, 200);
    await opened.close();
  });

  test("base-url provider rewrites the host but keeps the token path", async () => {
    const config = load({ home: dir });
    config.tunnel.provider = "base-url";
    config.tunnel.publicBaseUrl = "https://media.shibass.example/";

    const opened = await new MediaTunnel({ config }).open(file);
    assert.match(opened.url, /^https:\/\/media\.shibass\.example\/[\w-]{32,}\/reel\.mp4$/);
    await opened.close();
  });

  test("base-url provider without a hostname fails loudly and cleans up", async () => {
    const config = load({ home: dir });
    config.tunnel.provider = "base-url";
    config.tunnel.publicBaseUrl = null;

    await assert.rejects(() => new MediaTunnel({ config }).open(file), /publicBaseUrl is not set/);
  });

  test("a missing cloudflared binary explains the alternative", async () => {
    const config = load({ home: dir });
    config.tunnel.provider = "cloudflared";
    config.tunnel.binary = "definitely-not-cloudflared";
    config.tunnel.startTimeoutMs = 3000;

    await assert.rejects(
      () => new MediaTunnel({ config }).open(file),
      /Could not open a public tunnel.*base-url/s
    );
  });

  test("the quick tunnel hostname pattern matches what cloudflared prints", () => {
    const line = "INF |  https://random-words-here-1234.trycloudflare.com  |";
    assert.equal(CLOUDFLARED_URL.exec(line)[0], "https://random-words-here-1234.trycloudflare.com");
  });
});
