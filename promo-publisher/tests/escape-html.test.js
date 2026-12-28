'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { escapeHtml } = require('../ui/escape-html');

test('escapeHtml neutralizes markup and attribute breakouts', () => {
  assert.equal(
    escapeHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;',
  );
  assert.equal(
    escapeHtml('" onclick="alert(1)'),
    '&quot; onclick=&quot;alert(1)',
  );
  assert.equal(escapeHtml("O'Reilly & Sons"), 'O&#39;Reilly &amp; Sons');
  assert.equal(escapeHtml(null), '');
});

test('studio UI escapes untrusted fields before writing innerHTML', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'app.js'), 'utf8');
  assert.match(source, /escapeHtml\(hook\.he \|\| hook\.en\)/);
  assert.match(source, /escapeHtml\(item\.hookText\)/);
  assert.match(source, /data-open="\$\{escapeHtml\(item\.url\)\}"/);
  assert.match(source, /escapeHtml\(track\.displayName\)/);
  assert.match(source, /escapeHtml\(f\.error\)/);
  assert.doesNotMatch(source, /\$\{hook\.he/);
  assert.doesNotMatch(source, /\$\{item\.hookText\}/);
  assert.doesNotMatch(source, /data-open="\$\{item\.url\}"/);
  assert.match(source, /librarySearchSeq/);
  assert.match(source, /probeSeq/);
  assert.match(source, /finally \{\s*renderBtn\.disabled/);
  assert.match(source, /finally \{\s*updatePublishButtonState/);
  assert.match(source, /openSafeExternal/);
});

test('desktop publish IPC uses the pending queue instead of caller-supplied campaign data', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(source, /publishApprovedCampaign/);
  assert.doesNotMatch(source, /publishCampaign\(campaignData/);
});
