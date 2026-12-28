"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach, afterEach, describe } = require("node:test");

const { Vault } = require("../lib/vault");
const { tempDir, cleanup } = require("./helpers");

let dir;

beforeEach(() => {
  dir = tempDir();
});

afterEach(() => cleanup(dir));

describe("token vault", () => {
  test("round-trips a token with a passphrase", () => {
    const file = path.join(dir, "tokens.enc");
    const vault = new Vault({ file, passphrase: "psytrance-142" });

    vault.set("meta", { accessToken: "EAAG-secret", expiresAt: "2026-06-01T00:00:00.000Z" });

    const reopened = new Vault({ file, passphrase: "psytrance-142" });
    assert.equal(reopened.get("meta").accessToken, "EAAG-secret");
  });

  test("the token never appears in the file on disk", () => {
    const file = path.join(dir, "tokens.enc");
    new Vault({ file, passphrase: "pw" }).set("tiktok", { accessToken: "act.SUPER-SECRET" });

    const raw = fs.readFileSync(file, "utf8");
    assert.ok(!raw.includes("SUPER-SECRET"));
    assert.ok(!raw.includes("accessToken"));
    assert.equal(JSON.parse(raw).alg, "aes-256-gcm");
  });

  test("the wrong passphrase fails loudly instead of returning junk", () => {
    const file = path.join(dir, "tokens.enc");
    new Vault({ file, passphrase: "right" }).set("meta", { accessToken: "x" });

    assert.throws(
      () => new Vault({ file, passphrase: "wrong" }).all(),
      /Cannot decrypt token vault/
    );
  });

  test("tampering with the ciphertext is detected by the auth tag", () => {
    const file = path.join(dir, "tokens.enc");
    new Vault({ file, passphrase: "pw" }).set("meta", { accessToken: "x" });

    const envelope = JSON.parse(fs.readFileSync(file, "utf8"));
    const bytes = Buffer.from(envelope.data, "base64");
    bytes[0] ^= 0xff;
    envelope.data = bytes.toString("base64");
    fs.writeFileSync(file, JSON.stringify(envelope));

    assert.throws(() => new Vault({ file, passphrase: "pw" }).all(), /Cannot decrypt/);
  });

  test("without a passphrase it generates a 0600 key file", () => {
    const file = path.join(dir, "tokens.enc");
    const vault = new Vault({ file, passphrase: undefined });
    vault.set("meta", { accessToken: "keyfile-token" });

    const keyFile = path.join(dir, "vault.key");
    assert.ok(fs.existsSync(keyFile));
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
    }
    assert.equal(new Vault({ file }).get("meta").accessToken, "keyfile-token");
  });

  test("merge patches one account without touching the others", () => {
    const file = path.join(dir, "tokens.enc");
    const vault = new Vault({ file, passphrase: "pw" });
    vault.set("meta", { accessToken: "a", pageId: "123" });
    vault.set("tiktok", { accessToken: "b" });

    vault.merge("meta", { accessToken: "a2" });

    assert.deepEqual(vault.get("meta"), { accessToken: "a2", pageId: "123" });
    assert.equal(vault.get("tiktok").accessToken, "b");
  });

  test("status reports connections without leaking secrets", () => {
    const file = path.join(dir, "tokens.enc");
    const vault = new Vault({ file, passphrase: "pw" });
    vault.set("meta", { accessToken: "secret", expiresAt: "2026-06-01T00:00:00.000Z" });

    const status = vault.status();
    assert.equal(status.exists, true);
    assert.equal(status.accounts[0].name, "meta");
    assert.equal(status.accounts[0].hasToken, true);
    assert.ok(!JSON.stringify(status).includes("secret"));
  });

  test("status on a missing vault does not throw", () => {
    const status = new Vault({ file: path.join(dir, "nope.enc") }).status();
    assert.equal(status.exists, false);
    assert.deepEqual(status.accounts, []);
  });
});
