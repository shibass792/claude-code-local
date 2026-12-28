"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FORMAT_VERSION = 1;
const KDF = { N: 16384, r: 8, p: 1, keyLength: 32 };

/**
 * AES-256-GCM store for the Meta / TikTok tokens. The key comes from
 * SOCIAL_STUDIO_PASSPHRASE when set, otherwise from a 0600 key file next to the
 * vault so tokens are still never written to disk in the clear.
 */
class Vault {
  constructor({ file, passphrase = process.env.SOCIAL_STUDIO_PASSPHRASE, keyFile } = {}) {
    if (!file) throw new Error("Vault requires a file path");
    this.file = file;
    this.keyFile = keyFile || path.join(path.dirname(file), "vault.key");
    this.passphrase = passphrase || null;
  }

  get usesPassphrase() {
    return Boolean(this.passphrase);
  }

  #secret() {
    if (this.passphrase) return Buffer.from(this.passphrase, "utf8");
    if (!fs.existsSync(this.keyFile)) {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      fs.writeFileSync(this.keyFile, crypto.randomBytes(48).toString("base64"), { mode: 0o600 });
    }
    return Buffer.from(fs.readFileSync(this.keyFile, "utf8").trim(), "base64");
  }

  #deriveKey(salt) {
    return crypto.scryptSync(this.#secret(), salt, KDF.keyLength, {
      N: KDF.N,
      r: KDF.r,
      p: KDF.p,
      maxmem: 64 * 1024 * 1024,
    });
  }

  exists() {
    return fs.existsSync(this.file);
  }

  all() {
    if (!this.exists()) return {};
    const envelope = JSON.parse(fs.readFileSync(this.file, "utf8"));
    if (envelope.v !== FORMAT_VERSION) {
      throw new Error(`Unsupported vault format v${envelope.v}`);
    }
    const key = this.#deriveKey(Buffer.from(envelope.salt, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    try {
      const plain = Buffer.concat([
        decipher.update(Buffer.from(envelope.data, "base64")),
        decipher.final(),
      ]);
      return JSON.parse(plain.toString("utf8"));
    } catch {
      throw new Error(
        "Cannot decrypt token vault. Wrong SOCIAL_STUDIO_PASSPHRASE, or vault.key was replaced."
      );
    }
  }

  #persist(payload) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.#deriveKey(salt), iv);
    const data = Buffer.concat([
      cipher.update(Buffer.from(JSON.stringify(payload), "utf8")),
      cipher.final(),
    ]);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const envelope = {
      v: FORMAT_VERSION,
      alg: "aes-256-gcm",
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    return payload;
  }

  get(key) {
    return this.all()[key];
  }

  set(key, value) {
    const current = this.all();
    current[key] = value;
    this.#persist(current);
    return value;
  }

  merge(key, patch) {
    const current = this.all();
    current[key] = { ...(current[key] || {}), ...patch };
    this.#persist(current);
    return current[key];
  }

  delete(key) {
    const current = this.all();
    if (!(key in current)) return false;
    delete current[key];
    this.#persist(current);
    return true;
  }

  /** Never returns secret material — safe to send to the renderer process. */
  status() {
    if (!this.exists()) return { exists: false, accounts: [], usesPassphrase: this.usesPassphrase };
    let accounts = [];
    let readable = true;
    try {
      accounts = Object.entries(this.all()).map(([name, entry]) => ({
        name,
        hasToken: Boolean(entry && (entry.accessToken || entry.access_token)),
        expiresAt: (entry && entry.expiresAt) || null,
        scopes: (entry && entry.scopes) || null,
      }));
    } catch {
      readable = false;
    }
    return { exists: true, readable, accounts, usesPassphrase: this.usesPassphrase };
  }
}

module.exports = { Vault, FORMAT_VERSION };
