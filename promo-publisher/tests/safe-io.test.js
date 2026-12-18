const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {
  resolveTrustedRelativeVideoPath,
  assertLoopbackHttpUrl,
  assertAllowedExternalUrl,
  toPermittedExternalUrl,
} = require('../modules/safe-io');
const { sanitizeRelativePath } = require('../modules/store');

test('sanitizeRelativePath rejects traversal segments', () => {
  assert.equal(sanitizeRelativePath('../evil.mp4'), null);
  assert.equal(sanitizeRelativePath('output/ok.mp4'), path.join('output', 'ok.mp4'));
});

test('resolveTrustedRelativeVideoPath allows files under promo-publisher root', () => {
  const rel = 'package.json';
  const resolved = resolveTrustedRelativeVideoPath(rel);
  assert.equal(resolved, path.resolve(path.join(__dirname, '..'), rel));
  assert.equal(fs.existsSync(resolved), true);
});

test('resolveTrustedRelativeVideoPath rejects paths outside allowed roots', () => {
  assert.throws(() => resolveTrustedRelativeVideoPath('../../../etc/passwd'), /Invalid media/);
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