'use strict';

let currentCampaign = null;
let selectedMediaPath = null;
let cachedTemplates = [];

function $(id) {
  return document.getElementById(id);
}

function setMessage(el, text, kind) {
  el.textContent = text || '';
  el.classList.remove('error', 'ok');
  if (kind) {
    el.classList.add(kind);
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('he-IL');
}

function switchTab(tabId, navBtn) {
  document.querySelectorAll('.tab').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((el) => el.classList.remove('active'));
  $(tabId).classList.add('active');
  if (navBtn) {
    navBtn.classList.add('active');
  } else {
    const match = document.querySelector(`[data-tab="${tabId}"]`);
    if (match) match.classList.add('active');
  }

  if (tabId === 'dashboard-tab') {
    loadDashboard();
  } else if (tabId === 'radar-tab') {
    loadRadar();
  } else if (tabId === 'approval-tab') {
    loadApprovalQueue();
  } else if (tabId === 'create-tab') {
    loadTemplates();
  } else if (tabId === 'connections-tab') {
    loadConnections();
  }
}

function selectedPlatforms() {
  const platforms = [];
  if ($('chk-ig').checked) platforms.push('instagram');
  if ($('chk-tt').checked) platforms.push('tiktok');
  if ($('chk-fb').checked) platforms.push('facebook');
  return platforms;
}

function syncApproveButton() {
  const btn = $('btn-approve');
  const markBtn = $('btn-mark-watched');
  const canPublish = Boolean(currentCampaign && currentCampaign.watchedOnce);
  btn.disabled = !canPublish;
  if (markBtn) {
    markBtn.disabled = !currentCampaign || canPublish;
  }
  $('watch-hint').textContent = canPublish
    ? 'הצפייה אושרה — אפשר לפרסם.'
    : 'נגן את הסרטון לפחות פעם אחת (או סמן צפייה) כדי לפתוח פרסום.';
}

async function markCurrentWatched() {
  if (!currentCampaign || currentCampaign.watchedOnce || !window.api) return;
  const res = await window.api.markWatched(currentCampaign.id);
  if (res.success) {
    currentCampaign = res.campaign;
    syncApproveButton();
    setMessage($('action-message'), 'אושרה צפייה בתצוגה המקדימה.', 'ok');
  }
}

function toFileUrl(filePath) {
  const normalized = String(filePath || '').replaceAll('\\', '/');
  const encoded = normalized
    .split('/')
    .map((part, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(part) ? part : encodeURIComponent(part)))
    .join('/');
  return normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

function fillCampaignForm(campaign) {
  currentCampaign = campaign;
  $('video-title').textContent = campaign.title;
  $('video-meta').textContent = `${campaign.duration || '—'} · ${campaign.format || '9:16'} · ${campaign.style || ''}`;
  $('caption-he').value = campaign.captionHe || '';
  $('caption-en').value = campaign.captionEn || '';
  $('post-hashtags').value = campaign.hashtags || '';
  $('chk-ig').checked = campaign.platforms.includes('instagram');
  $('chk-tt').checked = campaign.platforms.includes('tiktok');
  $('chk-fb').checked = campaign.platforms.includes('facebook');

  const player = $('main-player');
  const poster = $('preview-poster');
  if (campaign.videoPath) {
    poster.classList.add('hidden');
    player.classList.remove('hidden');
    player.src = toFileUrl(campaign.videoPath);
  } else {
    player.removeAttribute('src');
    player.load();
    player.classList.add('hidden');
    poster.src = campaign.posterImage || 'assets/posters/drop_reaction.svg';
    poster.alt = campaign.title || 'תצוגה מקדימה';
    poster.classList.remove('hidden');
  }
  syncApproveButton();
}

async function loadApprovalQueue() {
  if (!window.api) return;
  const queue = await window.api.getPendingApproval();
  $('queue-count').textContent = `${queue.length} בתור`;

  const empty = $('approval-empty');
  const workspace = $('approval-workspace');

  if (!queue.length) {
    empty.classList.remove('hidden');
    workspace.classList.add('hidden');
    currentCampaign = null;
    return;
  }

  empty.classList.add('hidden');
  workspace.classList.remove('hidden');
  fillCampaignForm(queue[0]);
  setMessage($('action-message'), '');
}

function renderStatCards(stats) {
  const items = [
    { label: 'ממתינים לאישור', value: stats.pendingApprovals, tone: 'cyan' },
    { label: 'אמנים במעקב', value: stats.watchedArtists, tone: 'cyan' },
    { label: 'תבניות מנצחות', value: stats.winningTemplates, tone: 'amber' },
    { label: 'עובדים', value: `${stats.connectionsReady}/${stats.connectionsTotal}`, tone: 'ok' },
    { label: 'חסומים לפרסום חי', value: stats.connectionsBlocked || 0, tone: 'amber' },
    { label: 'פורסמו (dry-run)', value: stats.publishedTotal, tone: stats.publishReady ? 'ok' : 'cyan' },
  ];

  $('dash-stats').innerHTML = items
    .map(
      (item) => `
      <article class="stat-card tone-${item.tone}">
        <span class="stat-label">${escapeHtml(item.label)}</span>
        <strong class="stat-value">${escapeHtml(String(item.value))}</strong>
      </article>`
    )
    .join('');
}

function statusLabel(status) {
  if (status === 'ok') return 'עובד';
  if (status === 'warn') return 'חלקי';
  if (status === 'down') return 'לא עובד';
  if (status === 'blocked') return 'חסום';
  return status || '—';
}

function renderContentsList(contents) {
  if (!Array.isArray(contents) || !contents.length) return '';
  return `<ul class="health-contents">${contents
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join('')}</ul>`;
}

function renderHealthCards(components, targetId) {
  const el = $(targetId);
  if (!el) return;
  if (!components?.length) {
    el.innerHTML = '<p class="muted empty-inline">אין נתוני בריאות.</p>';
    return;
  }

  el.innerHTML = components
    .map(
      (c) => `
      <article class="health-card status-${escapeHtml(c.status)} move-${escapeHtml(c.moveHint || 'keep')}">
        <div class="health-top">
          <strong>${escapeHtml(c.nameHe || c.labelHe || c.id)}</strong>
          <span class="status-pill">${escapeHtml(c.summary || statusLabel(c.status))}</span>
        </div>
        <p class="health-en muted" dir="ltr">${escapeHtml(c.nameEn || c.label || '')}</p>
        <p class="health-detail">${escapeHtml(c.detail || '')}</p>
        <p class="health-meta"><span>רץ ב:</span> ${escapeHtml(c.runsOnHe || '—')}</p>
        <p class="health-meta"><span>העברה:</span> ${escapeHtml(c.moveHintHe || '—')}</p>
        <p class="health-meta"><span>מה בפנים:</span></p>
        ${renderContentsList(c.contents)}
        <p class="health-meta"><span>מיקום קבצים:</span> <code dir="ltr">${escapeHtml(c.location || '')}</code></p>
        <p class="health-fix"><span>תיקון:</span> ${escapeHtml(c.fix || '—')}</p>
      </article>`
    )
    .join('');
}

function renderArchitecture(architecture) {
  const el = $('architecture-board');
  if (!el || !architecture) return;
  const rules = (architecture.rules || [])
    .map(
      (r) => `
      <article class="arch-rule">
        <strong>${escapeHtml(r.titleHe)}</strong>
        <p>${escapeHtml(r.detailHe)}</p>
      </article>`
    )
    .join('');

  const sections = [
    { key: 'keep', title: 'להשאיר בפאנל' },
    { key: 'move', title: 'להעביר לשרת פרסום' },
    { key: 'optional', title: 'אופציונלי להעברה' },
    { key: 'server', title: 'רץ בשרת' },
  ]
    .map((sec) => {
      const items = architecture.byMove?.[sec.key] || [];
      if (!items.length) return '';
      return `
        <div class="arch-group">
          <h4>${escapeHtml(sec.title)}</h4>
          <div class="arch-items">
            ${items
              .map(
                (it) => `
              <article class="arch-item">
                <strong dir="ltr">${escapeHtml(it.id)}</strong>
                <p class="muted">${escapeHtml(it.runsOnHe)} · ${escapeHtml(it.moveHintHe)}</p>
                ${renderContentsList(it.contents)}
              </article>`
              )
              .join('')}
          </div>
        </div>`;
    })
    .join('');

  el.innerHTML = `
    <p class="arch-summary">${escapeHtml(architecture.summaryHe || '')}</p>
    <div class="arch-rules">${rules}</div>
    ${sections}`;
}

function renderHealthOverview(health) {
  const el = $('health-overview');
  if (!el || !health?.overview) return;
  const o = health.overview;
  el.textContent = `עובדים ${o.working} · חלקי ${o.warn} · לא עובד ${o.down} · חסום לפרסום חי ${o.blocked} · מוכן מקומית: ${o.localReady ? 'כן' : 'לא'} · מוכן לפרסום חי: ${o.publishReady ? 'כן' : 'לא'}`;
}

function renderLegend(legend) {
  const el = $('health-legend');
  if (!el) return;
  el.innerHTML = (legend || [])
    .map(
      (l) => `
      <div class="legend-item status-${escapeHtml(l.status)}">
        <strong>${escapeHtml(l.labelHe)}</strong>
        <span>${escapeHtml(l.meaning)}</span>
      </div>`
    )
    .join('');
}

async function runRepair(messageEl) {
  if (!window.api?.repairLocalSystems) return;
  const res = await window.api.repairLocalSystems();
  const okCount = (res.actions || []).filter((a) => a.ok).length;
  const lines = (res.actions || []).map((a) => `${a.ok ? '✓' : '!'} ${a.message}`).join(' · ');
  setMessage(messageEl, `תוקן מקומית (${okCount}): ${lines}`, res.success ? 'ok' : 'error');
  await loadDashboard();
  if ($('connections-tab')?.classList.contains('active')) {
    await loadConnections();
  }
}

function renderPendingRail(items) {
  const el = $('dash-pending');
  if (!items.length) {
    el.innerHTML = '<p class="muted empty-inline">אין קמפיינים ממתינים — צור או משוך מהרדאר.</p>';
    return;
  }
  el.innerHTML = items
    .map(
      (c) => `
      <article class="media-card" data-goto="approval-tab">
        <div class="media-thumb">
          <img src="${escapeHtml(c.posterImage || 'assets/posters/drop_reaction.svg')}" alt="" />
        </div>
        <div class="media-body">
          <h4>${escapeHtml(c.title)}</h4>
          <p>${escapeHtml(c.style || '')} · ${escapeHtml(c.duration || '')}</p>
          <span class="chip ${c.watchedOnce ? 'ok' : 'warn'}">${c.watchedOnce ? 'נצפה' : 'ממתין לצפייה'}</span>
        </div>
      </article>`
    )
    .join('');
}

function renderWinnerRail(items) {
  const el = $('dash-winners');
  if (!items.length) {
    el.innerHTML = '<p class="muted empty-inline">אין עדיין חריגות מעל הסף.</p>';
    return;
  }
  el.innerHTML = items
    .map(
      (t) => `
      <article class="media-card winner" data-trend-id="${escapeHtml(t.id)}">
        <div class="media-thumb tall">
          <img src="${escapeHtml(t.posterImage)}" alt="" />
          <img class="cover-badge" src="${escapeHtml(t.coverImage)}" alt="" />
        </div>
        <div class="media-body">
          <div class="badge">${escapeHtml(t.outlierLabel)} · ${formatNumber(t.views)} views</div>
          <h4>${escapeHtml(t.artist)}</h4>
          <p>${escapeHtml(t.hookText)}</p>
          <button type="button" class="btn primary tiny" data-remix="${escapeHtml(t.id)}">השתמש במבנה</button>
        </div>
      </article>`
    )
    .join('');

  el.querySelectorAll('[data-remix]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const trend = items.find((x) => x.id === btn.dataset.remix);
      if (!trend || !window.api) return;
      await window.api.createFromRadar(trend);
      switchTab('approval-tab');
      await loadApprovalQueue();
    });
  });
}

function renderArtists(artists) {
  const el = $('dash-artists');
  el.innerHTML = artists
    .map(
      (a) => `
      <article class="artist-card">
        <img class="artist-cover" src="${escapeHtml(a.coverImage)}" alt="${escapeHtml(a.name)}" />
        <div class="artist-info">
          <h4>${escapeHtml(a.name)}</h4>
          <p dir="ltr">@${escapeHtml(a.handle)}</p>
          <p class="muted">${escapeHtml(a.genre)} · ממוצע ${formatNumber(a.avgViews)} צפיות</p>
          <div class="platform-row">
            ${(a.platforms || [])
              .map((p) => `<span class="plat">${escapeHtml(p)}</span>`)
              .join('')}
          </div>
        </div>
      </article>`
    )
    .join('');
}

function renderHistoryVisual(history) {
  const el = $('dash-history');
  if (!history.length) {
    el.innerHTML = '<p class="muted empty-inline">עדיין אין פרסומים. אחרי dry-run הם יופיעו כאן עם תמונה.</p>';
    return;
  }
  el.innerHTML = history
    .map(
      (h) => `
      <article class="history-card">
        <img src="${escapeHtml(h.posterImage || h.coverImage)}" alt="" />
        <div>
          <strong>${escapeHtml(h.title || h.id)}</strong>
          <p class="muted">${escapeHtml((h.platforms || []).join(' · '))} · ${escapeHtml(h.publishedAt || '')}</p>
        </div>
      </article>`
    )
    .join('');
}

function renderTemplates(templates) {
  const el = $('dash-templates');
  el.innerHTML = templates
    .map(
      (t) => `
      <article class="template-card" data-template="${escapeHtml(t.id)}">
        <img src="${escapeHtml(t.posterImage)}" alt="" />
        <div>
          <strong>${escapeHtml(t.label)}</strong>
          <p class="muted">${escapeHtml(t.duration)} · ${escapeHtml(t.format)}</p>
        </div>
      </article>`
    )
    .join('');

  el.querySelectorAll('[data-template]').forEach((card) => {
    card.addEventListener('click', () => {
      switchTab('create-tab');
      loadTemplates().then(() => {
        $('template-select').value = card.dataset.template;
        updateCreatePoster();
      });
    });
  });
}

async function loadDashboard() {
  if (!window.api) return;
  const data = await window.api.getDashboard();
  $('dash-tagline').textContent = data.brand?.tagline || '';
  $('queue-count').textContent = `${data.stats.pendingApprovals} בתור`;
  renderStatCards(data.stats);
  renderHealthOverview(data.health);
  renderHealthCards(data.health?.components || data.connections || [], 'dash-health');
  renderArchitecture(data.health?.architecture);
  renderPendingRail(data.pending);
  renderWinnerRail(data.winners);
  renderArtists(data.artists);
  renderHistoryVisual(data.history);
  renderTemplates(data.templates);

  const engine = $('engine-status');
  if (engine) {
    engine.textContent = data.stats.localReady
      ? 'מנוע מקומי מוכן'
      : 'מנוע מקומי — יש רכיבים לתיקון';
  }
}

async function loadRadar() {
  if (!window.api) return;
  const [trends, summary] = await Promise.all([
    window.api.getTrends({ winnersOnly: false }),
    window.api.getRadarSummary(),
  ]);

  $('radar-summary').innerHTML = `
    <span>אמנים במעקב: <strong>${summary.watchedArtists}</strong></span>
    <span>פוסטים שנסרקו: <strong>${summary.scannedPosts}</strong></span>
    <span>תבניות מנצחות (≥${summary.threshold}x): <strong>${summary.winningTemplates}</strong></span>
  `;

  const container = $('radar-list');
  container.innerHTML = '';

  trends.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'radar-card visual';
    card.innerHTML = `
      <div class="radar-visual">
        <img class="radar-poster" src="${escapeHtml(item.posterImage)}" alt="" />
        <img class="radar-cover" src="${escapeHtml(item.coverImage)}" alt="${escapeHtml(item.artist)}" />
      </div>
      <div class="badge">${item.isWinningTemplate ? 'WINNING' : 'BASELINE'} · ${item.outlierLabel} · ${formatNumber(item.views)} views</div>
      <h3>${escapeHtml(item.artist)}</h3>
      <p><strong style="color:#fff">הוק:</strong> ${escapeHtml(item.hookText)}</p>
      <p>סגנון: ${escapeHtml(item.style)} · ${escapeHtml(item.platform || '')}</p>
      <p class="muted metrics">❤ ${formatNumber(item.likes)} · 💬 ${formatNumber(item.comments)} · ↗ ${formatNumber(item.shares)}</p>
      <div class="strategy">אסטרטגיה: ${escapeHtml(item.keyStrategy || '')}</div>
      <button type="button" class="btn primary" data-trend-id="${escapeHtml(item.id)}">השתמש במבנה הזה</button>
    `;
    card.querySelector('button').addEventListener('click', async () => {
      await window.api.createFromRadar(item);
      switchTab('approval-tab');
      await loadApprovalQueue();
    });
    container.appendChild(card);
  });
}

function updateCreatePoster() {
  const selected = cachedTemplates.find((t) => t.id === $('template-select').value);
  const img = $('create-poster-preview');
  if (img && selected?.posterImage) {
    img.src = selected.posterImage;
  }
}

async function loadTemplates() {
  if (!window.api) return;
  const templates = await window.api.listTemplates();
  cachedTemplates = templates;
  const select = $('template-select');
  select.innerHTML = '';
  templates.forEach((t) => {
    const opt = document.createElement('option');
    opt.value = t.id;
    opt.textContent = t.label;
    select.appendChild(opt);
  });
  updateCreatePoster();
}

async function loadConnections() {
  if (!window.api) return;
  const report = window.api.getSystemHealth
    ? await window.api.getSystemHealth()
    : (await window.api.getConnections())._report;
  const history = await window.api.getHistory();

  renderLegend(report?.legend || []);
  renderArchitecture(report?.architecture);
  renderHealthCards(report?.components || [], 'connections-list');

  const historyList = $('history-list');
  if (!history.length) {
    historyList.innerHTML = '<p class="muted">עדיין אין פרסומים.</p>';
    return;
  }
  historyList.innerHTML = history
    .slice(0, 12)
    .map(
      (h) => `
      <div class="history-item visual-row">
        <img src="${escapeHtml(h.posterImage || h.coverImage || 'assets/covers/shibass.svg')}" alt="" />
        <span>${escapeHtml(h.title || h.id)}</span>
        <span class="muted">${escapeHtml((h.platforms || []).join(', '))} · ${escapeHtml(h.publishedAt || '')}</span>
      </div>`
    )
    .join('');
}

let approveInFlight = false;

async function approveCurrent() {
  if (!currentCampaign || !window.api || approveInFlight) return;
  const payload = {
    ...currentCampaign,
    captionHe: $('caption-he').value,
    captionEn: $('caption-en').value,
    hashtags: $('post-hashtags').value,
    platforms: selectedPlatforms(),
  };
  const approveBtn = $('btn-approve');
  approveInFlight = true;
  if (approveBtn) approveBtn.disabled = true;
  try {
    const res = await window.api.approveAndPublish(payload);
    if (res.success) {
      const msg =
        res.dryRun === false
          ? res.serverForward?.body?.note || 'פורסם בחי בהצלחה.'
          : 'נרשם לפרסום (dry-run). מנהרת HTTPS + API יחוברו בשלב הבא.';
      setMessage($('action-message'), msg, 'ok');
      await loadApprovalQueue();
      await loadDashboard();
    } else {
      setMessage($('action-message'), res.error || 'פרסום נכשל', 'error');
    }
  } finally {
    approveInFlight = false;
    if (approveBtn) approveBtn.disabled = false;
  }
}

async function rejectCurrent() {
  if (!currentCampaign || !window.api) return;
  const ok = window.confirm('לדחות את הסרטון הנוכחי מתור האישורים?');
  if (!ok) return;
  await window.api.rejectCampaign(currentCampaign.id);
  setMessage($('action-message'), 'הסרטון נדחה.', 'ok');
  await loadApprovalQueue();
  await loadDashboard();
}

function sqlInitErrorDetail(res) {
  if (res.imported?.ok === false) {
    return ` · ${res.imported.error || 'ייבוא נכשל'}`;
  }
  if (res.dump?.ok === false) {
    return ` · ${res.dump.error || 'ייצוא dump נכשל'}`;
  }
  return '';
}

function wireEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab, btn));
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goto));
  });

  $('btn-refresh-dash').addEventListener('click', () => loadDashboard());
  $('btn-repair-local')?.addEventListener('click', () => runRepair($('repair-message')));
  $('btn-repair-connections')?.addEventListener('click', () => runRepair($('repair-message') || $('engine-status')));
  $('btn-init-sql')?.addEventListener('click', async () => {
    if (!window.api?.initLocalSql) return;
    const res = await window.api.initLocalSql();
    const mode = res.ensure?.mode || '?';
    const ok = Boolean(
      res.ensure?.ok && (mode !== 'sqlite' || (res.imported?.ok && res.dump?.ok))
    );
    const errDetail = sqlInitErrorDetail(res);
    setMessage(
      $('storage-message'),
      `SQL מקומי: ${mode} · נשאר במחשב עד אחסון · ${res.status?.dbPath || ''}${errDetail}`,
      ok ? 'ok' : 'error'
    );
    await loadConnections();
  });
  $('btn-sync-drive')?.addEventListener('click', async () => {
    if (!window.api?.syncDrive) return;
    const res = await window.api.syncDrive('to');
    setMessage(
      $('storage-message'),
      res.ok
        ? `סונכרן ל-Drive (${(res.copied || []).length} קבצים): ${res.folderPath}`
        : res.error || 'סנכרון נכשל — הגדר driveSync.folderPath',
      res.ok ? 'ok' : 'error'
    );
    await loadConnections();
  });
  $('btn-approve').addEventListener('click', approveCurrent);
  $('btn-reject').addEventListener('click', rejectCurrent);
  $('btn-mark-watched').addEventListener('click', markCurrentWatched);

  $('main-player').addEventListener('play', async () => {
    await markCurrentWatched();
  });

  $('main-player').addEventListener('click', async () => {
    if (!currentCampaign || currentCampaign.videoPath) return;
    await markCurrentWatched();
  });

  $('preview-poster').addEventListener('click', async () => {
    await markCurrentWatched();
  });

  $('btn-pick').addEventListener('click', async () => {
    const file = await window.api.pickMedia();
    if (!file) return;
    selectedMediaPath = file;
    $('picked-file').textContent = file;
  });

  $('template-select').addEventListener('change', updateCreatePoster);

  $('btn-create').addEventListener('click', async () => {
    const campaign = await window.api.createFromTemplate({
      templateId: $('template-select').value,
      title: $('campaign-title').value || undefined,
      sourceFile: selectedMediaPath || undefined,
    });
    setMessage($('create-message'), `נוסף לתור: ${campaign.title}`, 'ok');
    switchTab('approval-tab');
    await loadApprovalQueue();
  });
}

window.addEventListener('DOMContentLoaded', async () => {
  wireEvents();
  if (!window.api) {
    $('engine-status').textContent = 'API לא זמין (הרץ ב-Electron)';
    return;
  }
  await loadDashboard();
  await loadTemplates();
});
