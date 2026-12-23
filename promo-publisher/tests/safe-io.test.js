const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {
  resolveTrustedRelativeVideoPath,
  resolveTrustedVideoFile,
  assertLoopbackHttpUrl,
  assertAllowedExternalUrl,
  toPermittedExternalUrl,
} = require('../modules/safe-io');
const { sanitizeRelativePath, ROOT, OUTPUT_DIR } = require('../modules/store');

test('sanitizeRelativePath rejects traversal segments', () => {
  assert.equal(sanitizeRelativePath('../evil.mp4'), null);
  assert.equal(sanitizeRelativePath('output/ok.mp4'), path.join('output', 'ok.mp4'));
});

test('resolveTrustedRelativeVideoPath allows a real mp4 under allowed roots', () => {
  const rel = path.join('output', 'renders', 'trusted-clip.mp4');
  const absolute = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, Buffer.from('mp4'));
  try {
    const resolved = resolveTrustedRelativeVideoPath(rel);
    assert.equal(resolved, fs.realpathSync(absolute));
  } finally {
    fs.rmSync(absolute, { force: true });
  }
});

test('resolveTrustedRelativeVideoPath rejects non-video files under the root', () => {
  assert.throws(() => resolveTrustedRelativeVideoPath('package.json'), /not found|Invalid media/);
});

test('resolveTrustedRelativeVideoPath rejects paths outside allowed roots', () => {
  assert.throws(() => resolveTrustedRelativeVideoPath('../../../etc/passwd'), /Invalid media/);
});

test('resolveTrustedRelativeVideoPath rejects a video-named symlink that escapes allowed roots', () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shibass-safe-io-out-'));
  const secretPath = path.join(outsideDir, 'secret.env');
  fs.writeFileSync(secretPath, 'META_ACCESS_TOKEN=leak\n');

  const linkRel = path.join('output', 'renders', 'escape-secret.mp4');
  const linkPath = path.join(ROOT, linkRel);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    fs.unlinkSync(linkPath);
  } catch {
    // ignore
  }
  fs.symlinkSync(secretPath, linkPath);

  try {
    assert.throws(() => resolveTrustedRelativeVideoPath(linkRel), /not found|Invalid media/);
  } finally {
    fs.rmSync(linkPath, { force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('resolveTrustedVideoFile rejects absolute non-video and out-of-root paths', () => {
  assert.throws(() => resolveTrustedVideoFile(path.join(ROOT, 'package.json')), /not found/);
  assert.throws(() => resolveTrustedVideoFile('/etc/passwd'), /not found|Invalid media/);

  const ok = path.join(OUTPUT_DIR, 'ok-clip.mp4');
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(ok, Buffer.from('mp4'));
  try {
    assert.equal(resolveTrustedVideoFile(ok), fs.realpathSync(ok));
  } finally {
    fs.rmSync(ok, { force: true });
  }
});

test('assertLoopbackHttpUrl accepts local static server URL', () => {
  const url = assertLoopbackHttpUrl('http://127.0.0.1:4050/video.mp4');
  assert.equal(url, 'http://127.0.0.1:4050/video.mp4');
});

test('assertLoopbackHttpUrl accepts a root path and percent-encoded filenames', () => {
  assert.equal(
    assertLoopbackHttpUrl('http://127.0.0.1:1234'),
    'http://127.0.0.1:1234/',
  );
  assert.equal(
    assertLoopbackHttpUrl('http://127.0.0.1:4050/My%20Clip%20Test.mp4'),
    'http://127.0.0.1:4050/My%20Clip%20Test.mp4',
  );
});

test('assertLoopbackHttpUrl rejects non-loopback hosts', () => {
  assert.throws(() => assertLoopbackHttpUrl('http://evil.example/video.mp4'));
});

test('assertAllowedExternalUrl allows https and local http', () => {
  assert.equal(assertAllowedExternalUrl('https://instagram.com/p/abc'), true);
  assert.equal(assertAllowedExternalUrl('http://127.0.0.1:4050/x'), true);
  assert.equal(assertAllowedExternalUrl('ftp://files.example'), false);
});

test('toPermittedExternalUrl rebuilds only https permalinks on known hosts', () => {
  assert.equal(
    toPermittedExternalUrl('https://www.instagram.com/reel/abc?igsh=1'),
    'https://www.instagram.com/reel/abc?igsh=1',
  );
  assert.equal(toPermittedExternalUrl('https://youtu.be/abc'), 'https://youtu.be/abc');
  assert.equal(toPermittedExternalUrl('https://evil.example/reel/abc'), null);
  assert.equal(toPermittedExternalUrl('http://instagram.com/reel/abc'), null);
  assert.equal(toPermittedExternalUrl('https://user:pass@instagram.com/reel/abc'), null);
  assert.equal(toPermittedExternalUrl('not a url'), null);
});
