"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Fills a fresh studio home with material so the app can be tried before any
 * real track or account exists: a synthesised psytrance-tempo stem with a clear
 * drop, a cover image, a radar history whose shape is realistic, and a rendered
 * approval queue.
 *
 * Everything here is generated locally by FFmpeg. Nothing is downloaded and no
 * real artist data is included.
 */

const DEMO_ARTISTS = [
  { name: "Astrix", handle: "astrixofficial", baseline: 45000 },
  { name: "Vini Vici", handle: "vinivicimusic", baseline: 85000 },
  { name: "Ace Ventura", handle: "aceventuramusic", baseline: 35000 },
];

/** A steady run of posts per artist plus one runaway, so the radar has signal. */
function demoPosts(now = new Date()) {
  const posts = [];
  const dayMs = 24 * 60 * 60 * 1000;
  const at = (daysAgo) => new Date(now.getTime() - daysAgo * dayMs).toISOString();

  for (const artist of DEMO_ARTISTS) {
    for (let i = 0; i < 9; i += 1) {
      posts.push({
        id: `${artist.handle}:steady-${i}`,
        artist: artist.name,
        handle: artist.handle,
        platform: "instagram",
        url: `https://www.instagram.com/reel/demo-${artist.handle}-${i}/`,
        title: "",
        caption: ["Studio session", "New loop", "Weekend set", "Rehearsal"][i % 4],
        views: Math.round(artist.baseline * (0.8 + (i % 5) * 0.1)),
        likes: Math.round(artist.baseline * 0.05),
        comments: Math.round(artist.baseline * 0.004),
        shares: Math.round(artist.baseline * 0.006),
        saves: Math.round(artist.baseline * 0.008),
        durationSeconds: 28,
        publishedAt: at(6 + i * 5),
        collector: "demo",
      });
    }
  }

  posts.push(
    {
      id: "astrixofficial:winner",
      artist: "Astrix",
      handle: "astrixofficial",
      platform: "instagram",
      url: "https://www.instagram.com/reel/demo-winner-1/",
      caption: "Unreleased track ID from last night. Wait for the second drop #psytrance",
      views: 198_000,
      likes: 21_000,
      comments: 3_100,
      shares: 5_400,
      saves: 6_800,
      durationSeconds: 11,
      cutCount: 12,
      publishedAt: at(3),
      collector: "demo",
    },
    {
      id: "aceventuramusic:winner",
      artist: "Ace Ventura",
      handle: "aceventuramusic",
      platform: "instagram",
      url: "https://www.instagram.com/reel/demo-winner-2/",
      caption: "How I align kick and bass. Save this for your next session #mixing",
      views: 121_000,
      likes: 9_400,
      comments: 780,
      shares: 2_100,
      saves: 7_900,
      durationSeconds: 24,
      cutCount: 9,
      publishedAt: at(5),
      collector: "demo",
    },
    {
      id: "vinivicimusic:winner",
      artist: "Vini Vici",
      handle: "vinivicimusic",
      platform: "instagram",
      url: "https://www.instagram.com/reel/demo-winner-3/",
      caption: "Before vs after the master on this one",
      views: 305_000,
      likes: 28_000,
      comments: 1_900,
      shares: 3_300,
      saves: 4_100,
      durationSeconds: 18,
      cutCount: 4,
      publishedAt: at(9),
      collector: "demo",
    }
  );

  return posts;
}

/**
 * A 40 second stem: quiet build-up, then a drop at 0:14, at 142 BPM. Written as
 * raw PCM and converted, so the tempo and drop are exactly known.
 */
async function writeDemoTrack(studio, file) {
  const sampleRate = 44100;
  const seconds = 40;
  const bpm = 142;
  const beat = 60 / bpm;
  const dropAt = 14;
  const total = seconds * sampleRate;
  const pcm = Buffer.alloc(total * 2);

  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    const beatIndex = Math.floor(t / beat);
    const phase = t - beatIndex * beat;
    const loud = t >= dropAt;

    // Kick: short pitched-down thump on every beat.
    const kick = Math.sin(2 * Math.PI * (55 - 25 * phase) * phase) * Math.exp(-22 * phase);
    // Offbeat hat: quieter, halfway between kicks.
    const hatPhase = Math.abs(phase - beat / 2);
    const hat = (Math.random() * 2 - 1) * Math.exp(-90 * hatPhase) * 0.25;
    // Rolling bassline under the drop.
    const bass = loud ? Math.sin(2 * Math.PI * 55 * t) * 0.35 * Math.exp(-3 * phase) : 0;

    const gain = loud ? 1 : 0.18;
    const value = Math.max(-1, Math.min(1, (kick + hat + bass) * gain));
    pcm.writeInt16LE(Math.round(value * 26000), i * 2);
  }

  const raw = `${file}.raw`;
  fs.writeFileSync(raw, pcm);
  await studio.ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", raw,
    "-c:a", "pcm_s16le", file,
  ]);
  fs.rmSync(raw);
  return { bpm, dropAt };
}

async function writeDemoCover(studio, file) {
  await studio.ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "lavfi",
    "-i", "gradients=size=1080x1080:duration=1:rate=1:c0=0x1b1035:c1=0x0c0e14:speed=0.1",
    "-frames:v", "1",
    file,
  ]);
  return file;
}

async function writeDemoScreenRecording(studio, file) {
  await studio.ffmpeg.run([
    "-hide_banner", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:duration=8:rate=25",
    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    file,
  ]);
  return file;
}

async function seed(studio, { count = 3, render = true } = {}) {
  const assetsDir = studio.config.paths.assets;
  fs.mkdirSync(assetsDir, { recursive: true });

  const audio = path.join(assetsDir, "Demo Track 142.wav");
  const cover = path.join(assetsDir, "Demo Cover.png");
  const screen = path.join(assetsDir, "Demo DAW.mp4");

  const track = await writeDemoTrack(studio, audio);
  await writeDemoCover(studio, cover);
  await writeDemoScreenRecording(studio, screen);

  const posts = demoPosts();
  fs.writeFileSync(
    path.join(studio.config.paths.radar, "manual-posts.json"),
    `${JSON.stringify(posts, null, 2)}\n`
  );
  const ingestedPosts = await studio.radar.ingest(posts);

  if (!render) {
    return { assets: { audio, cover, screen }, radar: ingestedPosts, campaigns: [] };
  }

  const result = await studio.ingestAndRender({
    files: [audio, cover, screen],
    title: "Demo Track 142",
    count,
  });

  return {
    assets: { audio, cover, screen },
    track,
    radar: { ...ingestedPosts, ideas: studio.radar.ideas().length },
    analysis: { bpm: result.analysis.bpm, dropSeconds: result.analysis.drop.seconds },
    campaigns: result.rendered.map((campaign) => ({
      id: campaign.id,
      template: campaign.templateId,
      status: campaign.status,
      renders: campaign.renders.map((r) => `${r.format} ${r.width}x${r.height}`),
      encoder: campaign.renders[0]?.encoder,
      renderMs: campaign.renders[0]?.renderMs,
    })),
    failed: result.failed,
  };
}

module.exports = { seed, demoPosts, writeDemoTrack, DEMO_ARTISTS };
