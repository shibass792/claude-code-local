const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  resolveTrustedMediaPath,
  assertLoopbackHttpUrl,
  assertAllowedExternalUrl,
} = require('../modules/safe-io');

test('resolveTrustedMediaPath allows files under promo-publisher root', () => {
  const pkg = path.join(__dirname, '..', 'package.json');
  assert.equal(resolveTrustedMediaPath(pkg), path.resolve(pkg));
});

test('resolveTrustedMediaPath rejects paths outside allowed roots', () => {
  assert.throws(() => resolveTrustedMediaPath('/etc/passwd'), /outside allowed/);
});

test('assertLoopbackHttpUrl accepts local static server URL', () => {
  const url = assertLoopbackHttpUrl('http://127.0.0.1:4050/video.mp4');
  assert.equal(url, 'http://127.0.0.1:4050/video.mp4');
});

test('assertLoopbackHttpUrl rejects non-loopback hosts', () => {
  assert.throws(() => assertLoopbackHttpUrl('http://evil.example/video.mp4'));
});

test('assertAllowedExternalUrl allows https and local http', () => {
  assert.equal(assertAllowedExternalUrl('https://instagram.com/p/abc'), true);
  assert.equal(assertAllowedExternalUrl('http://127.0.0.1:4050/x'), true);
  assert.equal(assertAllowedExternalUrl('ftp://files.example'), false);
});