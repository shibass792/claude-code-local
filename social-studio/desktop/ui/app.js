"use strict";

const api = window.studio;

const state = {
  pending: [],
  current: null,
  currentRender: 0,
  watchedFraction: 0,
  files: [],
  minWatched: 0.9,
};

const el = (id) => document.getElementById(id);

function toast(message, kind = "") {
  const node = el("toast");
  node.textContent = message;
  node.className = `toast ${kind ? `is-${kind}` : ""}`;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    node.hidden = true;
  }, 4600);
}

async function guard(promise, { success = null } = {}) {
  try {
    const result = await promise;
    if (success) toast(success, "ok");
    return result;
  } catch (err) {
    toast(err.message || String(err), "error");
    return null;
  }
}

function formatSeconds(value) {
  const total = Math.max(0, Math.round(Number(value) || 0));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function relativeTime(iso) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "עכשיו";
  if (minutes < 60) return `לפני ${minutes} דק׳`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `לפני ${hours} שעות`;
  return `לפני ${Math.round(hours / 24)} ימים`;
}

/* ---------------- tabs ---------------- */

const TAB_LOADERS = {
  approval: loadQueue,
  radar: loadRadar,
  create: loadTemplates,
  connections: loadStatus,
  history: loadHistory,
};

function switchTab(name) {
  for (const button of document.querySelectorAll(".nav-item")) {
    button.classList.toggle("is-active", button.dataset.tab === name);
  }
  for (const section of document.querySelectorAll(".tab")) {
    section.classList.toggle("is-active", section.id === `tab-${name}`);
  }
  TAB_LOADERS[name]?.();
}

/* ---------------- approval queue ---------------- */

async function loadQueue() {
  const pending = await guard(api.queue.pending());
  if (!pending) return;

  state.pending = pending;
  const badge = el("pending-count");
  badge.textContent = String(pending.length);
  badge.dataset.zero = pending.length === 0;

  el("approval-empty").hidden = pending.length > 0;
  el("approval-body").hidden = pending.length === 0;
  if (pending.length === 0) {
    state.current = null;
    return;
  }

  renderQueueStrip();
  const stillThere = pending.find((c) => c.id === state.current?.id);
  selectCampaign(stillThere || pending[0]);
}

function renderQueueStrip() {
  const strip = el("queue-strip");
  strip.replaceChildren();

  for (const campaign of state.pending) {
    const chip = document.createElement("button");
    chip.className = `queue-chip ${campaign.id === state.current?.id ? "is-active" : ""}`;
    chip.type = "button";

    const title = document.createElement("strong");
    title.textContent = campaign.title;
    const meta = document.createElement("span");
    const duration = campaign.renders[0]?.durationSeconds || 0;
    meta.textContent = `${campaign.templateId} · ${formatSeconds(duration)}`;

    chip.append(title, meta);
    chip.addEventListener("click", () => selectCampaign(campaign));
    strip.append(chip);
  }
}

function selectCampaign(campaign) {
  state.current = campaign;
  state.currentRender = 0;
  state.watchedFraction = campaign.preview?.watchedFraction || 0;

  el("campaign-title").textContent = campaign.title;
  el("campaign-hook").textContent = campaign.content.hook || "—";
  el("caption-he").value = campaign.content.captionHe || "";
  el("caption-en").value = campaign.content.captionEn || "";
  el("hashtags").value = campaign.content.hashtags || "";

  for (const box of document.querySelectorAll("#platforms input")) {
    box.checked = (campaign.platforms || []).includes(box.value);
  }

  renderInspiration(campaign);
  renderAnalysis(campaign);
  renderRenderTabs(campaign);
  loadRender(0);
  renderQueueStrip();
  updateGate();
}

function renderInspiration(campaign) {
  const node = el("inspiration");
  const source = campaign.inspiration;
  if (!source) {
    node.hidden = true;
    return;
  }

  node.hidden = false;
  node.replaceChildren();
  const line = document.createElement("div");
  const label = source.hookLabel?.he || source.hookType || "מבנה";
  const strong = document.createElement("strong");
  strong.textContent = `מבוסס על מבנה מצליח של ${source.artist}`;
  line.append(strong);
  node.append(line);

  const detail = document.createElement("div");
  detail.textContent = `סוג הוק: ${label} · קצב: ${source.pacing || "—"} · חריגת חשיפה: ${source.outlierScore || "—"}x`;
  node.append(detail);

  if (source.strategy?.he) {
    const strategy = document.createElement("div");
    strategy.textContent = source.strategy.he;
    node.append(strategy);
  }
}

function renderAnalysis(campaign) {
  const node = el("analysis");
  node.replaceChildren();
  const analysis = campaign.analysis || {};
  const clip = campaign.source?.clip || {};

  const rows = [
    ["טמפו", analysis.bpm ? `${Math.round(analysis.bpm)} BPM` : "—"],
    ["דרופ", analysis.drop?.seconds !== undefined ? formatSeconds(analysis.drop.seconds) : "—"],
    ["חלון החיתוך", clip.startSeconds !== undefined ? `${formatSeconds(clip.startSeconds)} → ${formatSeconds(clip.endSeconds)}` : "—"],
    ["מקודד", campaign.renders[0]?.encoder || "—"],
    ["זמן רינדור", campaign.renders[0]?.renderMs ? `${(campaign.renders[0].renderMs / 1000).toFixed(1)}s` : "—"],
    ["מקור הקופי", campaign.content.copySource === "ollama" ? "מודל מקומי" : "בנק מקומי"],
  ];

  for (const [key, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = key;
    const dd = document.createElement("dd");
    dd.textContent = value;
    node.append(dt, dd);
  }
}

function renderRenderTabs(campaign) {
  const node = el("render-tabs");
  node.replaceChildren();

  campaign.renders.forEach((render, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `render-tab ${index === state.currentRender ? "is-active" : ""}`;
    button.textContent = `${render.format} · ${render.width}×${render.height}`;
    button.addEventListener("click", () => {
      state.currentRender = index;
      renderRenderTabs(campaign);
      loadRender(index);
    });
    node.append(button);
  });
}

function loadRender(index) {
  const render = state.current?.renders?.[index];
  const player = el("player");
  if (!render) {
    player.removeAttribute("src");
    return;
  }

  player.src = render.mediaUrl || "";
  el("player-format").textContent = `${render.format} · ${render.width}×${render.height}`;
  el("player-template").textContent = `${state.current.templateId} · ${formatSeconds(render.durationSeconds)}`;
  el("player-frame").style.aspectRatio = `${render.width} / ${render.height}`;
}

/**
 * The approval button unlocks only once the clip has genuinely played through.
 * Progress comes from timeupdate on the real player, and the high-water mark is
 * persisted so the state survives switching campaigns or restarting the app.
 */
function trackPlayback() {
  const player = el("player");
  let lastSent = 0;
  let lastClock = 0;
  let stalledSince = 0;

  // A missing audio device makes Chromium stall the whole preview, including
  // the picture. The approval gate only moves when the clip actually plays, so
  // a stalled player would lock every campaign. If the clock stops, continue
  // muted and say so — the user can unmute once an output device is available.
  player.addEventListener("play", () => {
    lastClock = player.currentTime;
    stalledSince = Date.now();
  });
  player.addEventListener("timeupdate", () => {
    lastClock = player.currentTime;
    stalledSince = Date.now();
  });
  setInterval(() => {
    if (player.paused || player.ended || !player.src) return;
    if (player.currentTime > lastClock + 0.05) {
      lastClock = player.currentTime;
      stalledSince = Date.now();
      return;
    }
    if (!stalledSince) stalledSince = Date.now();
    if (Date.now() - stalledSince < 1600 || player.muted) return;
    player.muted = true;
    player.play().catch(() => {});
    toast("אין התקן שמע זמין — התצוגה ממשיכה בלי קול כדי שאפשר יהיה לאשר", "error");
    stalledSince = Date.now();
  }, 500);

  player.addEventListener("timeupdate", () => {
    if (!state.current || !player.duration || Number.isNaN(player.duration)) return;
    const fraction = Math.min(1, player.currentTime / player.duration);
    if (fraction <= state.watchedFraction) return;

    state.watchedFraction = fraction;
    updateGate();

    // Persist at most twice a second: this fires on every frame otherwise.
    if (Date.now() - lastSent > 500) {
      lastSent = Date.now();
      api.preview
        .progress(state.current.id, {
          playedSeconds: player.currentTime,
          durationSeconds: player.duration,
        })
        .catch(() => {});
    }
  });

  player.addEventListener("ended", () => {
    if (!state.current || !player.duration) return;
    state.watchedFraction = 1;
    updateGate();
    api.preview
      .progress(state.current.id, { playedSeconds: player.duration, durationSeconds: player.duration })
      .catch(() => {});
  });
}

function selectedPlatforms() {
  return [...document.querySelectorAll("#platforms input:checked")].map((box) => box.value);
}

function updateGate() {
  const gate = el("gate");
  const approve = el("btn-approve");
  const schedule = el("btn-schedule");
  if (!state.current) {
    approve.disabled = true;
    schedule.disabled = true;
    return;
  }

  const watched = state.watchedFraction;
  const platforms = selectedPlatforms();
  const blockers = [];

  if (watched < state.minWatched) {
    blockers.push(`צפה בסרטון עד הסוף (${Math.round(watched * 100)}% מתוך ${Math.round(state.minWatched * 100)}%)`);
  }
  if (platforms.length === 0) blockers.push("בחר לפחות פלטפורמה אחת");

  if (blockers.length === 0) {
    gate.className = "gate is-ready";
    gate.textContent = `מוכן לפרסום ל: ${platforms.join(", ")}`;
    approve.disabled = false;
    schedule.disabled = false;
  } else {
    gate.className = "gate";
    gate.textContent = blockers.join(" · ");
    approve.disabled = true;
    schedule.disabled = true;
  }

  el("watch-fill").style.width = `${Math.round(watched * 100)}%`;
  el("watch-text").textContent = `נצפה ${Math.round(watched * 100)}%`;
}

function currentContent() {
  return {
    captionHe: el("caption-he").value,
    captionEn: el("caption-en").value,
    hashtags: el("hashtags").value,
  };
}

async function approveCurrent({ scheduleAt = null } = {}) {
  if (!state.current) return;
  const button = el("btn-approve");
  button.disabled = true;

  const response = await guard(
    api.campaign.approve(state.current.id, {
      platforms: selectedPlatforms(),
      content: currentContent(),
      scheduleAt,
      actor: "shibass",
    })
  );

  if (!response) {
    updateGate();
    return;
  }
  if (scheduleAt) {
    toast(`נשמר לפרסום ב-${new Date(scheduleAt).toLocaleString("he-IL")}`, "ok");
  } else if (response.result?.success) {
    const targets = Object.keys(response.result.urls || {});
    toast(`פורסם${targets.length ? ` ל-${targets.join(", ")}` : ""}`, "ok");
  } else {
    toast(response.result?.error || "הפרסום נכשל, בדוק את מסך החיבורים", "error");
  }
  await loadQueue();
}

/* ---------------- radar ---------------- */

async function loadRadar() {
  const [summary, ideas, watchlist] = await Promise.all([
    guard(api.radar.summary()),
    guard(api.radar.ideas(12)),
    guard(api.radar.watchlist()),
  ]);

  if (summary) {
    const node = el("radar-summary");
    node.replaceChildren();
    const stats = [
      [summary.artists, "אמנים במעקב"],
      [summary.posts, "פוסטים שנאספו"],
      [summary.winners, "מבנים מנצחים"],
      [summary.lastCollectedAt ? relativeTime(summary.lastCollectedAt) : "—", "סריקה אחרונה"],
    ];
    for (const [value, label] of stats) {
      const stat = document.createElement("div");
      stat.className = "stat";
      const b = document.createElement("b");
      b.textContent = String(value);
      const span = document.createElement("span");
      span.textContent = label;
      stat.append(b, span);
      node.append(stat);
    }
  }

  if (watchlist) renderWatchlist(watchlist);
  if (ideas) renderIdeas(ideas);
}

function renderWatchlist(watchlist) {
  const node = el("watchlist");
  node.replaceChildren();

  for (const artist of watchlist) {
    const chip = document.createElement("span");
    chip.className = `artist-chip ${artist.url ? "has-url" : ""}`;
    chip.title = artist.url || "אין כתובת - הוסף כדי לאפשר סריקה אוטומטית";

    const label = document.createElement("span");
    label.textContent = artist.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.addEventListener("click", async () => {
      await guard(api.radar.removeArtist(artist.handle));
      await loadRadar();
    });

    chip.append(label, remove);
    node.append(chip);
  }
}

function renderIdeas(ideas) {
  const badge = el("ideas-count");
  badge.textContent = String(ideas.length);
  badge.dataset.zero = ideas.length === 0;

  const node = el("ideas");
  node.replaceChildren();

  if (ideas.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const heading = document.createElement("h3");
    heading.textContent = "אין עדיין מבנים מנצחים";
    const text = document.createElement("p");
    text.textContent =
      "הוסף כתובות ערוץ לרשימת המעקב ולחץ 'סרוק עכשיו', או הוסף פוסטים ידנית לקובץ radar/manual-posts.json";
    empty.append(heading, text);
    node.append(empty);
    return;
  }

  for (const idea of ideas) {
    const card = document.createElement("article");
    card.className = "idea-card";

    const top = document.createElement("div");
    top.className = "idea-top";
    const artist = document.createElement("h4");
    artist.textContent = idea.artist;
    const score = document.createElement("span");
    score.className = "score";
    score.textContent = `${idea.outlierScore}x`;
    top.append(artist, score);

    const label = document.createElement("div");
    label.className = "chip";
    label.textContent = idea.hookLabel?.he || idea.hookType;

    const strategy = document.createElement("p");
    strategy.className = "idea-strategy";
    strategy.textContent = idea.strategy?.he || "מבנה שהניב חשיפה חריגה";

    const facts = document.createElement("div");
    facts.className = "idea-facts";
    for (const text of [
      `${(idea.views || 0).toLocaleString("he-IL")} צפיות`,
      `בסיס ${(idea.baselineViews || 0).toLocaleString("he-IL")}`,
      `קצב: ${idea.pacing}`,
      `CTA: ${idea.cta}`,
      `תבנית: ${idea.suggestedTemplateId}`,
    ]) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = text;
      facts.append(tag);
    }

    card.append(top, label, strategy, facts);

    if (idea.url) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "btn btn-ghost";
      open.textContent = "פתח את הפוסט המקורי";
      open.addEventListener("click", async () => {
        await guard(api.openExternal(idea.url));
      });
      card.append(open);
    }

    node.append(card);
  }
}

/* ---------------- create ---------------- */

const KIND_LABELS = { audio: "אודיו", image: "קאבר", video: "וידאו" };

function classify(file) {
  const extension = file.split(".").pop().toLowerCase();
  if (["wav", "mp3", "flac", "aiff", "aif", "m4a", "ogg"].includes(extension)) return "audio";
  if (["png", "jpg", "jpeg", "webp"].includes(extension)) return "image";
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(extension)) return "video";
  return null;
}

function renderFileList() {
  const node = el("file-list");
  node.replaceChildren();

  for (const file of state.files) {
    const row = document.createElement("div");
    row.className = "file-row";
    const kind = document.createElement("span");
    kind.className = "file-kind";
    kind.textContent = KIND_LABELS[classify(file)] || "לא נתמך";
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = file;
    row.append(kind, name);
    node.append(row);
  }

  el("btn-ingest").disabled = !state.files.some((file) => classify(file) === "audio");
}

function addFiles(paths) {
  for (const file of paths) {
    if (file && !state.files.includes(file)) state.files.push(file);
  }
  renderFileList();
}

async function loadTemplates() {
  const templates = await guard(api.templates());
  if (!templates) return;

  const node = el("template-grid");
  node.replaceChildren();
  for (const template of templates) {
    const card = document.createElement("div");
    card.className = "template-card";
    const title = document.createElement("h5");
    title.textContent = template.name.he;
    const description = document.createElement("p");
    description.textContent = template.description.he;
    const formats = document.createElement("div");
    formats.className = "formats";
    formats.textContent = template.formats.join(" · ");
    card.append(title, description, formats);
    node.append(card);
  }
}

function trackRenderProgress() {
  const rows = new Map();

  const rowFor = (id, title) => {
    if (rows.has(id)) return rows.get(id);
    const row = document.createElement("div");
    row.className = "progress-row";
    const label = document.createElement("div");
    label.textContent = title || id;
    const bar = document.createElement("div");
    bar.className = "watch-bar";
    const fill = document.createElement("span");
    bar.append(fill);
    row.append(label, bar);
    el("progress-list").append(row);
    const entry = { row, label, fill };
    rows.set(id, entry);
    return entry;
  };

  api.on.renderStarted(() => {
    el("progress-list").replaceChildren();
    rows.clear();
  });

  api.on.renderProgress(({ campaignId, title, fraction, format }) => {
    const entry = rowFor(campaignId, title);
    entry.fill.style.width = `${Math.round((fraction || 0) * 100)}%`;
    entry.label.textContent = `${title || campaignId} · ${format} · ${Math.round((fraction || 0) * 100)}%`;
  });

  api.on.renderDone(({ campaignId }) => {
    const entry = rows.get(campaignId);
    if (entry) entry.fill.style.width = "100%";
  });

  api.on.renderFailed(({ campaignId, error }) => {
    const entry = rowFor(campaignId);
    entry.label.textContent = `נכשל: ${error}`;
  });
}

async function runIngest() {
  const button = el("btn-ingest");
  button.disabled = true;

  const result = await guard(
    api.ingest.run({
      files: state.files,
      title: el("ingest-title").value.trim() || null,
      count: Number(el("ingest-count").value) || 3,
    })
  );

  button.disabled = false;
  if (!result) return;

  toast(
    `${result.rendered.length} סרטונים מוכנים לאישור${result.failed.length ? `, ${result.failed.length} נכשלו` : ""}`,
    "ok"
  );
  state.files = [];
  renderFileList();
  switchTab("approval");
}

/* ---------------- status ---------------- */

function setHealth(id, ok, warn = false) {
  const node = el(id);
  node.classList.toggle("is-ok", Boolean(ok) && !warn);
  node.classList.toggle("is-warn", Boolean(warn));
  node.classList.toggle("is-bad", !ok && !warn);
}

async function loadStatus() {
  const status = await guard(api.status());
  if (!status) return;

  state.minWatched = status.approval?.minWatchedFraction ?? state.minWatched;
  el("home-path").textContent = status.home;

  setHealth("health-encoder", status.ffmpeg.available);
  setHealth("health-model", status.creative.ok, !status.creative.ok);
  setHealth("health-meta", status.connections.meta.connected);
  setHealth("health-tiktok", status.connections.tiktok.connected);

  const grid = el("status-grid");
  grid.replaceChildren();

  const cards = [
    [
      "מנוע רינדור מקומי",
      status.ffmpeg.available
        ? `FFmpeg זמין · מקודד: ${status.ffmpeg.encoder?.name} ${status.ffmpeg.encoder?.hardware ? "(האצת חומרה)" : "(תוכנה)"}`
        : "FFmpeg לא נמצא. התקן אותו או הגדר FFMPEG_PATH.",
      status.ffmpeg.available,
    ],
    [
      "מודל קופי מקומי",
      status.creative.ok
        ? `Ollama מחובר · מודל ${status.creative.model}${status.creative.hasConfiguredModel ? "" : " (לא מותקן - נעשה שימוש בבנק המקומי)"}`
        : `Ollama לא זמין (${status.creative.reason}). הקופי נלקח מהבנק המקומי הדטרמיניסטי.`,
      status.creative.ok,
    ],
    [
      "Instagram / Facebook",
      status.connections.meta.connected
        ? `מחובר כ-${status.connections.meta.account} · תוקף הטוקן: ${status.connections.meta.expiresAt || "לא ידוע"}`
        : `לא מחובר: ${status.connections.meta.reason}`,
      status.connections.meta.connected,
    ],
    [
      "TikTok",
      status.connections.tiktok.connected
        ? `מחובר · מצב פרסום: ${status.connections.tiktok.mode}`
        : `לא מחובר: ${status.connections.tiktok.reason}`,
      status.connections.tiktok.connected,
    ],
    [
      "מנהרת מדיה זמנית",
      `ספק: ${status.connections.tunnel.provider} · הקובץ נחשף רק בזמן ההעלאה ולכתובת אקראית`,
      true,
    ],
    [
      "כספת טוקנים",
      status.vault.exists
        ? `${status.vault.accounts.length} חיבורים מוצפנים (AES-256-GCM)`
        : "אין עדיין טוקנים שמורים",
      status.vault.exists,
    ],
    [
      "תור העבודה",
      `ממתינים: ${status.queue.pending} · אושרו: ${status.queue.approved} · מתוזמנים: ${status.queue.scheduled} · פורסמו: ${status.queue.published} · נכשלו: ${status.queue.failed}`,
      true,
    ],
    [
      "רדאר",
      `${status.radar.artists} אמנים · ${status.radar.posts} פוסטים · ${status.radar.winners} מבנים מנצחים`,
      true,
    ],
  ];

  for (const [title, text, ok] of cards) {
    const card = document.createElement("div");
    card.className = "status-card";
    const heading = document.createElement("h4");
    const dot = document.createElement("i");
    dot.className = "dot";
    dot.style.background = ok ? "var(--success)" : "var(--danger)";
    heading.append(dot, document.createTextNode(title));
    const body = document.createElement("p");
    body.textContent = text;
    card.append(heading, body);
    grid.append(card);
  }
}

/* ---------------- history ---------------- */

async function loadHistory() {
  const history = await guard(api.publish.history(50));
  if (!history) return;

  const node = el("history");
  node.replaceChildren();

  if (history.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const heading = document.createElement("h3");
    heading.textContent = "עוד לא פורסם כלום";
    empty.append(heading);
    node.append(empty);
    return;
  }

  for (const record of history) {
    const row = document.createElement("div");
    row.className = "history-row";

    const top = document.createElement("div");
    top.className = "history-top";
    const title = document.createElement("strong");
    title.textContent = record.title || record.campaignId;
    const pill = document.createElement("span");
    pill.className = `pill ${record.dryRun ? "dry" : record.success ? "ok" : "bad"}`;
    pill.textContent = record.dryRun ? "הרצה יבשה" : record.success ? "פורסם" : record.partial ? "חלקי" : "נכשל";
    top.append(title, pill);

    const meta = document.createElement("span");
    meta.style.fontSize = "0.79rem";
    meta.style.color = "var(--muted)";
    meta.textContent = `אושר על ידי ${record.approvedBy || "—"} · ${relativeTime(record.finishedAt)}${
      record.error ? ` · ${record.error}` : ""
    }`;

    row.append(top, meta);

    const urls = Object.entries(record.urls || {});
    if (urls.length > 0) {
      const links = document.createElement("div");
      links.className = "links";
      for (const [platform, url] of urls) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = platform;
        button.addEventListener("click", async () => {
          await guard(api.openExternal(url));
        });
        links.append(button);
      }
      row.append(links);
    }

    node.append(row);
  }
}

/* ---------------- wiring ---------------- */

function wire() {
  for (const button of document.querySelectorAll(".nav-item")) {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  }

  el("refresh-queue").addEventListener("click", loadQueue);
  el("btn-approve").addEventListener("click", () => approveCurrent());
  el("btn-reject").addEventListener("click", async () => {
    if (!state.current) return;
    await guard(api.campaign.reject(state.current.id, "נדחה בסטודיו"), { success: "הסרטון הוסר מהתור" });
    await loadQueue();
  });
  el("btn-rerender").addEventListener("click", async () => {
    if (!state.current) return;
    toast("מרנדר מחדש...");
    await guard(api.campaign.rerender(state.current.id, {}), { success: "רינדור מחדש הושלם" });
    await loadQueue();
  });
  el("btn-schedule").addEventListener("click", async () => {
    if (!state.current) return;
    if (state.watchedFraction < state.minWatched || selectedPlatforms().length === 0) {
      updateGate();
      return toast(el("gate").textContent, "error");
    }
    const suggestion = await guard(api.schedule.suggest());
    const slot = suggestion?.plan?.find((entry) => entry.campaignId === state.current?.id);
    const publishAt = slot?.publishAt || new Date(Date.now() + 3600000).toISOString();
    await approveCurrent({ scheduleAt: publishAt });
  });

  const persistContent = () => {
    if (!state.current) return;
    const campaignId = state.current.id;
    api.campaign
      .saveContent(campaignId, { content: currentContent(), platforms: selectedPlatforms() })
      .then((updated) => {
        if (updated && state.current?.id === campaignId) {
          state.current = { ...state.current, ...updated, renders: state.current.renders };
        }
      })
      .catch((err) => toast(err.message, "error"));
  };

  for (const box of document.querySelectorAll("#platforms input")) {
    // Persisted immediately: switching tabs re-reads the campaign, so an
    // unsaved tick would silently disappear and re-lock the gate.
    box.addEventListener("change", () => {
      updateGate();
      persistContent();
    });
  }
  for (const id of ["caption-he", "caption-en", "hashtags"]) {
    el(id).addEventListener("blur", persistContent);
  }

  el("btn-scan").addEventListener("click", async () => {
    toast("סורק את רשימת המעקב...");
    const result = await guard(api.radar.scan());
    if (result) {
      const errors = result.errors.length ? ` · ${result.errors.length} שגיאות` : "";
      toast(`נאספו ${result.collected} פוסטים, ${result.added} חדשים${errors}`, "ok");
      await loadRadar();
    }
  });

  el("btn-add-artist").addEventListener("click", async () => {
    const name = el("artist-name").value.trim();
    if (!name) return toast("הזן שם אמן", "error");
    await guard(api.radar.addArtist({ name, url: el("artist-url").value.trim() || null }), {
      success: `${name} נוסף לרשימת המעקב`,
    });
    el("artist-name").value = "";
    el("artist-url").value = "";
    await loadRadar();
  });

  el("btn-pick").addEventListener("click", async () => {
    const picked = await guard(api.ingest.pick());
    if (picked) addFiles(picked);
  });
  el("btn-ingest").addEventListener("click", runIngest);

  const dropzone = el("dropzone");
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("is-over");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-over"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-over");
    const paths = [...event.dataTransfer.files].map((file) => api.ingest.pathForFile(file));
    addFiles(paths.filter(Boolean));
  });

  el("btn-refresh-status").addEventListener("click", async () => {
    await loadStatus();
  });
  el("btn-refresh-history").addEventListener("click", async () => {
    await loadHistory();
  });

  el("token-account").addEventListener("change", (event) => {
    el("meta-extra").hidden = event.target.value !== "meta";
  });
  el("btn-save-token").addEventListener("click", async () => {
    const account = el("token-account").value;
    const token = el("token-value").value.trim();
    if (!token) return toast("הדבק טוקן", "error");

    const payload = { accessToken: token };
    if (account === "meta") {
      const ig = el("token-ig").value.trim();
      const page = el("token-page").value.trim();
      if (ig) payload.igUserId = ig;
      if (page) payload.pageId = page;
    }
    await guard(api.vault.set(account, payload), { success: "נשמר מוצפן מקומית" });
    el("token-value").value = "";
    await loadStatus();
  });

  trackPlayback();
  trackRenderProgress();
}

document.addEventListener("DOMContentLoaded", async () => {
  wire();
  await loadStatus();
  await loadQueue();
});
