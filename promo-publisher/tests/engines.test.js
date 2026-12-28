const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');

const { parseHooksFromText, buildPrompt } = require('../modules/engines/ollama-hooks');
const { quoteDrawtext, probeFfmpeg, renderVerticalReel } = require('../modules/engines/ffmpeg-render');
const { classify, fileId, scanLibrary } = require('../modules/engines/library-index');
const { extractFilmstrip, sampleTimes, formatClock, filmstripForCampaign } = require('../modules/engines/filmstrip');
const { ensureDefaultCovers, writeGradientBmp, buildGallery } = require('../modules/engines/gallery');
const { getDeskSnapshot, bytesLabel } = require('../modules/desk-panel');
const { appendLog, getFormattedLog, clearLog, readLog } = require('../modules/creation-log');
const approval = require('../modules/approval-publisher');
const { createStudioApiServer } = require('../modules/api-server');
const { OUTPUT_DIR, ROOT, ensureDir, confineToRoot, safeToken, safeExternalUrl } = require('../modules/store');

function writeSilentWav(filePath, seconds = 1) {
  const sampleRate = 8000;
  const samples = sampleRate * seconds;
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(filePath, buffer);
}

test('parseHooksFromText keeps three unique lines', () => {
  const hooks = parseHooksFromText('1. first hook here\n2. second hook here\n3. third hook here\n2. second hook here');
  assert.equal(hooks.length, 3);
  assert.equal(hooks[0], 'first hook here');
});

test('buildPrompt includes title and bpm', () => {
  const prompt = buildPrompt({ title: 'Dextamine', bpm: 143, language: 'he' });
  assert.match(prompt, /Dextamine/);
  assert.match(prompt, /143/);
});

test('quoteDrawtext escapes ffmpeg specials', () => {
  assert.equal(quoteDrawtext("A:B'C"), "A\\:B\\'C");
});

test('confineToRoot rejects path traversal and unsafe tokens', () => {
  assert.equal(confineToRoot('/etc/passwd', ROOT), null);
  assert.equal(confineToRoot(path.join(ROOT, '..', 'etc', 'passwd'), ROOT), null);
  assert.ok(confineToRoot(path.join(OUTPUT_DIR, 'fixture.wav'), ROOT));
  assert.equal(safeToken('../etc/passwd'), null);
  assert.equal(safeToken('filmstrip_fixture'), 'filmstrip_fixture');
  assert.equal(safeExternalUrl('http://127.0.0.1:17891/'), 'http://127.0.0.1:17891/');
  assert.equal(safeExternalUrl('file:///etc/passwd'), null);
});

test('library classify and scan find fixture wav', () => {
  const libDir = path.join(OUTPUT_DIR, 'library-fixtures');
  ensureDir(libDir);
  const wav = path.join(libDir, 'fixture_scan.wav');
  writeSilentWav(wav);
  assert.equal(classify('.wav'), 'audio');
  assert.equal(classify('.bmp'), 'image');
  assert.equal(fileId(wav).length, 16);
  const result = scanLibrary([libDir]);
  assert.equal(result.live, true);
  assert.ok(result.items.some((item) => item.name === 'fixture_scan.wav'));
});

test('gallery writes cover images and indexes them', async () => {
  const covers = ensureDefaultCovers();
  assert.equal(covers.length, 4);
  covers.forEach((cover) => {
    assert.equal(cover.kind, 'image');
    assert.ok(fs.existsSync(cover.path));
    assert.ok(fs.statSync(cover.path).size > 1000);
  });
  const poster = path.join(OUTPUT_DIR, 'library-fixtures', 'panel-poster.bmp');
  writeGradientBmp(poster, 64, 80, [99, 102, 241], [15, 17, 23]);
  scanLibrary([path.join(OUTPUT_DIR, 'library-fixtures')]);
  const gallery = await buildGallery();
  assert.ok(gallery.items.some((item) => item.name === 'ShiBass-studio.bmp'));
  assert.ok(gallery.items.some((item) => item.kind === 'image' && item.previewUrl.includes('/api/library/file/')));
});

test('desk snapshot exposes health, facts and gallery', async () => {
  assert.equal(bytesLabel(2048), '2.0 KB');
  const desk = await getDeskSnapshot();
  assert.equal(desk.live, true);
  assert.ok(desk.facts.length >= 6);
  assert.ok(desk.gallery.count >= 4);
  assert.ok(desk.health.ffmpeg);
  assert.ok(desk.health.instagram);
  assert.match(desk.apiUrl, /17891/);
});

test('creation log appends live lines', () => {
  clearLog();
  appendLog('info', 'test', 'hello engine');
  const text = getFormattedLog();
  assert.match(text, /hello engine/);
  assert.equal(readLog().length, 1);
});

test('publishCampaign refuses missing video instead of mock', async () => {
  const result = await approval.publishCampaign({
    id: 'no_video',
    title: 'None',
    watched: true,
    videoPath: 'output/does-not-exist.mp4',
    platforms: ['instagram'],
  });
  assert.equal(result.success, false);
  assert.equal(result.mock, false);
  assert.match(result.error, /וידאו/);
});

test('health API reports real engine probes', async () => {
  const server = createStudioApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const payload = await new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${port}/api/health`, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
          } catch (error) {
            reject(error);
          }
        });
      })
      .on('error', reject);
  });
  server.close();
  assert.ok(payload.instagram);
  assert.ok(payload.ffmpeg);
  assert.ok(payload.ollama);
  assert.ok(payload.library);
  assert.equal(payload.instagram.engine, 'meta-graph');
});

test('desk and gallery HTTP routes return live panel data', async () => {
  const server = createStudioApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const getJson = (pathname) =>
    new Promise((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}${pathname}`, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf-8')) });
            } catch (error) {
              reject(error);
            }
          });
        })
        .on('error', reject);
    });

  const desk = await getJson('/api/desk');
  assert.equal(desk.status, 200);
  assert.equal(desk.body.live, true);
  assert.ok(desk.body.gallery.items.length >= 1);

  const firstImage = desk.body.gallery.items.find((item) => item.kind === 'image');
  assert.ok(firstImage);

  const image = await new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${port}${firstImage.previewUrl}`, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, bytes: Buffer.concat(chunks).length, type: res.headers['content-type'] }));
      })
      .on('error', reject);
  });
  server.close();
  assert.equal(image.status, 200);
  assert.ok(image.bytes > 500);
  assert.match(image.type, /image\//);
});

test('filmstrip samples clocks and returns empty strip without video', async () => {
  assert.equal(formatClock(75), '01:15');
  assert.equal(sampleTimes(8, 8).length, 8);
  const missing = await filmstripForCampaign({
    id: 'no_strip',
    videoPath: 'output/does-not-exist.mp4',
  });
  assert.equal(missing.live, false);
  assert.equal(missing.frames.length, 0);
});

test('ffmpeg render writes a real 9:16 mp4 when ffmpeg exists', async (t) => {
  const probe = await probeFfmpeg();
  if (!probe.live) {
    t.skip('ffmpeg is not installed in this environment');
    return;
  }
  const wav = path.join(OUTPUT_DIR, 'fixture_render.wav');
  ensureDir(OUTPUT_DIR);
  writeSilentWav(wav, 1);
  const rendered = await renderVerticalReel({
    audioPath: wav,
    hook: 'ShiBass test hook',
    title: 'Fixture',
  });
  assert.equal(rendered.live, true);
  assert.ok(fs.existsSync(rendered.outputPath));
  assert.ok(fs.statSync(rendered.outputPath).size > 1024);

  const strip = await extractFilmstrip({
    campaignId: 'filmstrip_fixture',
    videoPath: rendered.outputPath,
    frameCount: 4,
  });
  assert.equal(strip.live, true);
  assert.equal(strip.frames.length, 4);
  strip.frames.forEach((frame) => {
    assert.match(frame.url, /\/api\/filmstrip\/filmstrip_fixture\/frame\//);
    assert.ok(Number.isFinite(frame.seconds));
  });

  const server = createStudioApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const frameRes = await new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${port}${strip.frames[0].url}`, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            type: res.headers['content-type'],
            bytes: Buffer.concat(chunks).length,
          }),
        );
      })
      .on('error', reject);
  });
  server.close();
  assert.equal(frameRes.status, 200);
  assert.match(frameRes.type, /image\//);
  assert.ok(frameRes.bytes > 32);
});
