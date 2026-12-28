'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const http = require('http');
const { extraTargets } = require('../modules/ops-probe');
const { getDemucsStatus, runDemucs, processWatchDir, SKIP_LINE } = require('../modules/demucs-stage');
const { TOOLS, callTool } = require('../mcp-server');
const { attach } = require('../audio-worker-8015');

async function withRoot(fn) {
  const prevRoot = process.env.SHIBASS_ROOT;
  const prevVenv = process.env.SHIBASS_DEMUCS_VENV;
  const prevHook = process.env.SHIBASS_DEMUCS_HOOK;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demucs-stage-'));
  process.env.SHIBASS_ROOT = tmp;
  delete process.env.SHIBASS_DEMUCS_VENV;
  delete process.env.SHIBASS_DEMUCS_HOOK;
  try {
    return await fn(tmp);
  } finally {
    if (prevRoot === undefined) delete process.env.SHIBASS_ROOT;
    else process.env.SHIBASS_ROOT = prevRoot;
    if (prevVenv === undefined) delete process.env.SHIBASS_DEMUCS_VENV;
    else process.env.SHIBASS_DEMUCS_VENV = prevVenv;
    if (prevHook === undefined) delete process.env.SHIBASS_DEMUCS_HOOK;
    else process.env.SHIBASS_DEMUCS_HOOK = prevHook;
  }
}

describe('demucs audio stage', () => {
  it('reports unwired honestly and never skip-as-success', async () => {
    await withRoot((tmp) => {
      const status = getDemucsStatus();
      assert.equal(status.root, tmp);
      assert.equal(status.source, 'live-demucs-stage');
      assert.equal(status.simulator, false);
      assert.equal(status.skipped, false);
      assert.equal(status.wired, false);
      assert.match(status.message, /venv missing|hook missing/);
      assert.equal(status.log.includes(SKIP_LINE), false);
      assert.equal(fs.existsSync(path.join(tmp, 'config', 'demucs-audio-stage.json')), true);
    });
  });

  it('runDemucs never returns skipped:true', async () => {
    await withRoot((tmp) => {
      const missing = runDemucs({ filePath: path.join(tmp, 'missing.wav') });
      assert.equal(missing.skipped, false);
      assert.equal(missing.success, false);
      assert.equal(String(missing.error || missing.log || '').includes('skipping'), false);

      const venv = path.join(tmp, 'venv');
      fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(venv, 'Scripts'), { recursive: true });
      fs.writeFileSync(path.join(venv, 'bin', 'python'), '');
      fs.writeFileSync(path.join(venv, 'Scripts', 'python.exe'), '');
      const hook = path.join(tmp, 'hook.py');
      const wavDir = path.join(__dirname, '..', 'output', 'demucs-test');
      fs.mkdirSync(wavDir, { recursive: true });
      const wav = path.join(wavDir, 'clip.wav');
      fs.writeFileSync(hook, '');
      fs.writeFileSync(wav, 'RIFF');
      process.env.SHIBASS_DEMUCS_VENV = venv;
      process.env.SHIBASS_DEMUCS_HOOK = hook;

      const ok = runDemucs({
        filePath: wav,
        spawn: () => ({ status: 0, stdout: 'separated\n', stderr: '' }),
      });
      assert.equal(ok.success, true);
      assert.equal(ok.skipped, false);
      assert.equal(ok.source, 'live-demucs-stage');
      assert.match(String(ok.audioPath), /demucs-inbox/);
    });
  });

  it('exposes MCP tools and extra ops ports', async () => {
    assert.ok(TOOLS.some((t) => t.name === 'demucs_status'));
    assert.ok(TOOLS.some((t) => t.name === 'demucs_run'));
    const ids = extraTargets().map((t) => t.id);
    assert.ok(ids.includes('audio_worker'));
    assert.ok(ids.includes('music_brain'));
    const status = await callTool('demucs_status', {});
    assert.equal(status.skipped, false);
    assert.equal(status.source, 'live-demucs-stage');
  });

  it('watch dir and HTTP never skip WAV', async () => {
    await withRoot(async (tmp) => {
      const watch = path.join(tmp, '10_OUTPUTS', 'MIDI_EXPORT');
      fs.mkdirSync(watch, { recursive: true });
      fs.writeFileSync(path.join(watch, 'clip.wav'), 'RIFF');
      const watched = processWatchDir();
      assert.equal(watched.skipped, false);
      assert.equal(watched.success, false);
      assert.ok(watched.errors.length >= 1);

      const server = http.createServer((req, res) => {
        attach(req, res).catch((err) => {
          res.writeHead(500);
          res.end(String(err));
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      try {
        const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json());
        assert.equal(health.skipped, false);
        assert.equal(health.service, 'shibass-demucs-audio-stage');
        const posted = await fetch(`http://127.0.0.1:${port}/separate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: path.join(watch, 'clip.wav') }),
        }).then((r) => r.json());
        assert.equal(posted.skipped, false);
        assert.equal(posted.success, false);
        assert.match(String(posted.error || ''), /unwired/);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it('Studio API handleApi /api/demucs never skip', async () => {
    const { handleApi } = require('../api-server');
    await withRoot(async (tmp) => {
      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        try {
          await handleApi(req, res, url);
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
        }
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      try {
        const status = await fetch(`http://127.0.0.1:${port}/api/demucs`).then((r) => r.json());
        assert.equal(status.skipped, false);
        assert.equal(status.root, tmp);
        const posted = await fetch(`http://127.0.0.1:${port}/api/demucs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: path.join(tmp, 'clip.wav') }),
        }).then((r) => r.json());
        assert.equal(posted.skipped, false);
        assert.equal(posted.success, false);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
});
