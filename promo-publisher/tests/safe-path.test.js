'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const mediaLibrary = require('../modules/media-library');
const {
  sanitizeUnderRoots,
  assertBrowserUrl,
  assertLoopbackHttpUrl,
  isSafeSpawnArg,
} = require('../modules/safe-path');
const { generatePsyPack } = require('../modules/psy-pack');
const transcriber = require('../modules/transcriber');
const { scanQuality } = require('../modules/quality-scan');
const { OUTPUT_DIR } = require('../modules/store');

describe('safe-path', () => {
  it('does not allow a whole Windows drive as an extra root', () => {
    const roots = mediaLibrary.extraAllowedRoots();
    assert.equal(
      roots.some((p) => /^[A-Za-z]:\\?$/.test(String(p)) || String(p) === 'H:\\' || String(p) === 'H:'),
      false,
    );
    const home = process.env.HOME || process.env.USERPROFILE;
    if (home) {
      assert.equal(roots.includes(home), false);
    }
  });

  it('rejects path traversal outside allowed roots', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-path-'));
    const inside = path.join(tmp, 'ok.txt');
    fs.writeFileSync(inside, 'ok');
    assert.equal(sanitizeUnderRoots(inside, [tmp]), inside);
    assert.equal(sanitizeUnderRoots(path.join(tmp, '..', 'etc', 'passwd'), [tmp]), null);
    assert.equal(mediaLibrary.resolveSafePath('/etc/passwd'), null);
    assert.equal(mediaLibrary.resolveSafePath('C:\\Windows\\System32\\cmd.exe'), null);
  });

  it('allows only http(s) browser URLs and loopback tunnel URLs', () => {
    assert.equal(assertBrowserUrl('file:///etc/passwd'), null);
    assert.equal(assertBrowserUrl('javascript:alert(1)'), null);
    assert.ok(assertBrowserUrl('https://beatport.com/'));
    assert.equal(assertLoopbackHttpUrl('http://evil.example/'), null);
    assert.ok(assertLoopbackHttpUrl('http://127.0.0.1:17890/clip.mp4'));
    assert.equal(isSafeSpawnArg('a\0b'), false);
  });
});

describe('path-constrained modules', () => {
  it('rejects transcriber ingest outside allowed roots', () => {
    const result = transcriber.ingestFile({ filePath: '/etc/passwd', title: 'nope' });
    assert.equal(result.success, false);
    assert.match(String(result.error), /not allowed|not found/);
  });

  it('keeps psy pack files under output even with a hostile date', () => {
    const result = generatePsyPack({ count: 5, date: '../../../tmp', seed: 1 });
    assert.equal(result.success, true);
    assert.match(result.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(result.dirs.local.startsWith(OUTPUT_DIR));
    assert.equal(result.dirs.local.includes('..'), false);
    for (const file of result.files) {
      assert.ok(file.path.startsWith(OUTPUT_DIR));
      assert.equal(fs.existsSync(file.path), true);
    }
  });

  it('does not walk / when quality scan is given a foreign root', () => {
    const result = scanQuality({ root: '/etc', maxWalk: 20, jsLimit: 1, pyLimit: 1 });
    assert.equal(result.success, true);
    assert.notEqual(result.root, '/etc');
    assert.equal(String(result.root).startsWith('/etc'), false);
  });
});
