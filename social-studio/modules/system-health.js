'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const http = require('http');
const { enrichComponent, getArchitectureBoard } = require('./architecture-map');
const { probePublishServer } = require('./publish-client');
const localSql = require('./local-sql');
const driveSync = require('./drive-sync');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const UI_ASSETS = path.join(ROOT, 'ui', 'assets');
const OUTPUT_DIR = path.join(ROOT, 'output');
const CONFIG_DIR = path.join(ROOT, 'config');
const CONNECTIONS_FILE = path.join(CONFIG_DIR, 'connections.json');
const TOKENS_STUB = path.join(CONFIG_DIR, 'tokens.example.json');
const PUBLISH_SERVER_DIR = path.join(ROOT, 'publish-server');

const STATUS = Object.freeze({
  OK: 'ok',
  WARN: 'warn',
  DOWN: 'down',
  BLOCKED: 'blocked',
});

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function commandExists(bin) {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
      encoding: 'utf8',
      timeout: 3000,
    });
    return result.status === 0 && Boolean((result.stdout || '').trim());
  } catch {
    return false;
  }
}

function commandVersion(bin, args = ['-version']) {
  try {
    const out = execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return String(out || '')
      .split('\n')[0]
      .trim()
      .slice(0, 120);
  } catch {
    return null;
  }
}

function probeOllama(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:11434/api/tags', (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const models = Array.isArray(parsed.models) ? parsed.models.length : 0;
          resolve({ online: res.statusCode === 200, models });
        } catch {
          resolve({ online: res.statusCode === 200, models: 0 });
        }
      });
    });
    req.on('error', () => resolve({ online: false, models: 0 }));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ online: false, models: 0 });
    });
  });
}

function defaultConnectionsConfig() {
  return {
    instagram: {
      enabled: false,
      accessToken: '',
      pageId: '',
      igUserId: '',
      note: 'Meta Graph API — Instagram Reels publish',
    },
    facebook: {
      enabled: false,
      accessToken: '',
      pageId: '',
      note: 'Meta Graph API — Facebook Page/Reels',
    },
    tiktok: {
      enabled: false,
      accessToken: '',
      openId: '',
      note: 'TikTok Content Posting API (draft inbox)',
    },
    tunnel: {
      provider: 'cloudflare',
      enabled: false,
      binary: '',
      note: 'Temporary HTTPS URL for Meta media fetch',
    },
    ollama: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434',
      model: '',
      note: 'Local captions (optional)',
    },
    publishServer: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:8787',
      sharedToken: 'change-me-local-only',
      note: 'Serves HTML + CMD/PS1 + publish API. Approval stays on desktop.',
    },
    driveSync: {
      enabled: false,
      folderPath: '',
      note: 'Google Drive Desktop folder for local SQL/JSON mirror until hosting.',
    },
  };
}

function countFiles(dir, ext) {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).length;
}

function item({
  id,
  nameHe,
  nameEn,
  category,
  status,
  working,
  summary,
  detail,
  location,
  fix,
  autoFixable = false,
  requiredForPublish = false,
}) {
  return enrichComponent({
    id,
    nameHe,
    nameEn,
    category,
    status,
    working: Boolean(working),
    summary,
    detail,
    location,
    fix,
    autoFixable,
    requiredForPublish,
  });
}

function label(condition, whenTrue, whenFalse) {
  if (condition) return whenTrue;
  return whenFalse;
}

function countsPresent(left, right) {
  return left > 0 && right > 0;
}

function seedConnectionsFile(defaults) {
  const examplePath = path.join(CONFIG_DIR, 'connections.example.json');
  if (!fs.existsSync(examplePath)) return defaults;
  return { ...defaults, ...readJson(examplePath, {}) };
}

function readMergedConnections(defaults) {
  let current;
  try {
    current = JSON.parse(fs.readFileSync(CONNECTIONS_FILE, 'utf8'));
  } catch {
    return null;
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    return null;
  }
  let changed = false;
  for (const [key, value] of Object.entries(defaults)) {
    if (current[key] === undefined) {
      current[key] = value;
      changed = true;
    }
  }
  if (changed) writeJson(CONNECTIONS_FILE, current);
  return current;
}

function writeTokensStub() {
  if (fs.existsSync(TOKENS_STUB)) return;
  writeJson(TOKENS_STUB, {
    _readme: 'Copy values into connections.json. Never commit real tokens.',
    META_ACCESS_TOKEN: '',
    META_PAGE_ID: '',
    TIKTOK_ACCESS_TOKEN: '',
    TIKTOK_OPEN_ID: '',
  });
}

function ensureConnectionsConfig() {
  const defaults = defaultConnectionsConfig();
  if (!fs.existsSync(CONNECTIONS_FILE)) {
    writeJson(CONNECTIONS_FILE, seedConnectionsFile(defaults));
    writeTokensStub();
    return readJson(CONNECTIONS_FILE, defaults);
  }
  const current = readMergedConnections(defaults);
  if (!current) return defaults;
  return current;
}

function localStudioItems({ pending, history, watchlist, feed, covers, posters }) {
  const pendingCount = pending.filter((campaign) => campaign.status === 'PENDING_APPROVAL').length;
  const radarOk = countsPresent(watchlist.length, feed.length);
  const visualsFull = covers >= 7 && posters >= 5;
  const visualsSome = covers >= 1 && posters >= 1;
  const configExists = fs.existsSync(CONNECTIONS_FILE);
  return [
    item({
      id: 'desktop',
      nameHe: 'אפליקציית שולחן עבודה',
      nameEn: 'Electron desktop shell',
      category: 'local',
      status: STATUS.OK,
      working: true,
      summary: 'עובד',
      detail: 'החלון המקומי רץ. אין צורך בדפדפן.',
      location: 'social-studio/main.js',
      fix: 'הרץ START-DESKTOP.cmd או npm start',
    }),
    item({
      id: 'localEngine',
      nameHe: 'מנוע אישור מקומי',
      nameEn: 'Approval engine',
      category: 'local',
      status: STATUS.OK,
      working: true,
      summary: 'עובד',
      detail: `תור ממתינים: ${pendingCount} · היסטוריה: ${history.length}`,
      location: 'social-studio/output/',
      fix: 'אין — המנוע המקומי פעיל גם בלי טוקנים',
      autoFixable: true,
    }),
    item({
      id: 'radarData',
      nameHe: 'רדאר אמנים ונתונים',
      nameEn: 'Radar data files',
      category: 'local',
      status: label(radarOk, STATUS.OK, STATUS.DOWN),
      working: radarOk,
      summary: label(radarOk, 'עובד', 'חסרים קבצים'),
      detail: `אמנים: ${watchlist.length} · פוסטים בפיד: ${feed.length}`,
      location: 'social-studio/data/watchlist.json + viral-feed.json',
      fix: 'הרץ תיקון מקומי או שחזר את קבצי ה-JSON',
      autoFixable: true,
    }),
    item({
      id: 'visuals',
      nameHe: 'תמונות ופוסטרים',
      nameEn: 'Local visual assets',
      category: 'local',
      status: label(visualsFull, STATUS.OK, STATUS.WARN),
      working: visualsSome,
      summary: label(visualsFull, 'עובד', 'חלקי'),
      detail: `קאברים: ${covers} · פוסטרים: ${posters}`,
      location: 'social-studio/ui/assets/',
      fix: 'הרץ תיקון מקומי ליצירת נכסי SVG חסרים',
      autoFixable: true,
    }),
    item({
      id: 'templates',
      nameHe: 'תבניות הפקה',
      nameEn: 'Campaign templates',
      category: 'local',
      status: STATUS.OK,
      working: true,
      summary: 'עובד',
      detail: '5 תבניות מקומיות זמינות ליצירת טיוטה',
      location: 'social-studio/modules/campaign-factory.js',
      fix: 'אין',
    }),
    item({
      id: 'dryRunPublisher',
      nameHe: 'פרסום dry-run',
      nameEn: 'Local dry-run publisher',
      category: 'local',
      status: STATUS.OK,
      working: true,
      summary: 'עובד',
      detail: 'רושם כוונת פרסום מקומית בלי שליחה לרשת. לא דורש קבלת טוקן.',
      location: 'social-studio/output/publish_*.json',
      fix: 'אין — זה המצב הבטוח עד חיבור API',
    }),
    item({
      id: 'config',
      nameHe: 'קובץ חיבורים',
      nameEn: 'Connections config',
      category: 'local',
      status: label(configExists, STATUS.OK, STATUS.WARN),
      working: configExists,
      summary: label(configExists, 'עובד', 'נוצר אוטומטית'),
      detail: 'סטטוס מוצג מקומית — בלי לחכות לתשובה מהרשת.',
      location: 'social-studio/config/connections.json',
      fix: 'לחץ תיקון מקומי ליצירת קובץ ברירת מחדל',
      autoFixable: true,
    }),
  ];
}

function toolItems({ ffmpegOk, ffmpegVer, ollamaProbe, cfg, driveStatus }) {
  const ollamaOnline = Boolean(ollamaProbe.online);
  const driveReady = Boolean(driveStatus.folderExists);
  return [
    item({
      id: 'ffmpeg',
      nameHe: 'FFmpeg (עריכה מקומית)',
      nameEn: 'FFmpeg renderer',
      category: 'tools',
      status: label(ffmpegOk, STATUS.OK, STATUS.WARN),
      working: ffmpegOk,
      summary: label(ffmpegOk, 'עובד', 'לא מותקן'),
      detail: ffmpegVer || 'נדרש לעיבוד וידאו אמיתי (NVENC/CPU). האפליקציה עדיין עובדת בלי זה לטיוטות.',
      location: 'PATH / ffmpeg',
      fix: 'התקן FFmpeg והוסף ל-PATH (Windows: winget install FFmpeg)',
      requiredForPublish: false,
    }),
    item({
      id: 'ollama',
      nameHe: 'Ollama (כיתובי AI מקומי)',
      nameEn: 'Ollama local LLM',
      category: 'tools',
      status: label(ollamaOnline, STATUS.OK, STATUS.WARN),
      working: ollamaOnline,
      summary: label(ollamaOnline, 'עובד', 'לא מחובר'),
      detail: ollamaDetail(ollamaProbe, cfg),
      location: cfg.ollama?.baseUrl || 'http://127.0.0.1:11434',
      fix: 'התקן Ollama והרץ ollama serve (אופציונלי)',
    }),
    item({
      id: 'driveSync',
      nameHe: 'סנכרון Google Drive',
      nameEn: 'Google Drive Desktop sync',
      category: 'tools',
      status: label(driveReady, STATUS.OK, STATUS.WARN),
      working: driveReady,
      summary: label(driveReady, 'תיקייה מוכנה', 'אופציונלי'),
      detail: driveSyncDetail(driveStatus),
      location: 'config/connections.json → driveSync',
      fix: 'מלא folderPath ואז SYNC-DRIVE.cmd',
    }),
  ];
}

function ollamaDetail(ollamaProbe, cfg) {
  if (ollamaProbe.online) {
    return `שרת מקומי זמין · מודלים: ${ollamaProbe.models}`;
  }
  return `לא חובה. בדיקה ל-${cfg.ollama?.baseUrl || '127.0.0.1:11434'} נכשלה. כיתובי ברירת מחדל עובדים בלעדיו.`;
}

function driveSyncDetail(driveStatus) {
  if (driveStatus.folderExists) {
    return `${driveStatus.noteHe} · קבצים: ${driveStatus.fileCount}`;
  }
  return 'הגדר driveSync.folderPath לתיקיית Google Drive Desktop, או קנה אחסון בהמשך';
}

function networkItems({ igToken, fbToken, ttToken, tunnelReady, cloudflaredOk, ngrokOk, cfg }) {
  return [
    tokenItem({
      id: 'instagram',
      nameHe: 'Instagram Reels',
      nameEn: 'Meta Graph — Instagram',
      hasToken: igToken,
      presentDetail: 'נמצא accessToken ב-config. פרסום חי עדיין לא מופעל (dry-run בלבד).',
      missingDetail: 'אין טוקן. אפשר לראות סטטוס ולעבוד מקומית בלי לקבל שום דבר מרשת.',
      location: 'social-studio/config/connections.json → instagram',
      fix: 'הדבק META access token + page/ig user id בקובץ החיבורים, ואז הפעל tunnel',
    }),
    tokenItem({
      id: 'facebook',
      nameHe: 'Facebook',
      nameEn: 'Meta Graph — Facebook',
      hasToken: fbToken,
      presentDetail: 'נמצא accessToken ב-config. פרסום חי עדיין dry-run.',
      missingDetail: 'אין טוקן Meta. הסטודיו ממשיך לעבוד מקומית.',
      location: 'social-studio/config/connections.json → facebook',
      fix: 'הוסף accessToken ו-pageId של עמוד הפייסבוק',
    }),
    tokenItem({
      id: 'tiktok',
      nameHe: 'TikTok',
      nameEn: 'TikTok Content Posting API',
      hasToken: ttToken,
      presentDetail: 'נמצא accessToken. מומלץ מצב draft-inbox לפני פרסום אוטומטי.',
      missingDetail: 'אין טוקן TikTok. dry-run מקומי זמין.',
      location: 'social-studio/config/connections.json → tiktok',
      fix: 'הוסף TikTok accessToken + openId',
    }),
    item({
      id: 'tunnel',
      nameHe: 'מנהרת HTTPS זמנית',
      nameEn: 'Temp HTTPS tunnel',
      category: 'network',
      status: label(tunnelReady, STATUS.WARN, STATUS.BLOCKED),
      working: false,
      summary: label(tunnelReady, 'כלי מנהרה זמין — לא הופעל', 'לא מוכן'),
      detail: `cloudflared: ${label(cloudflaredOk, 'כן', 'לא')} · ngrok: ${label(ngrokOk, 'כן', 'לא')} · enabled: ${Boolean(cfg.tunnel?.enabled)}`,
      location: 'social-studio/config/connections.json → tunnel',
      fix: 'התקן cloudflared או ngrok; Meta צריך URL ציבורי לקובץ הווידאו',
      requiredForPublish: true,
    }),
  ];
}

function tokenItem({ id, nameHe, nameEn, hasToken, presentDetail, missingDetail, location, fix }) {
  return item({
    id,
    nameHe,
    nameEn,
    category: 'network',
    status: label(hasToken, STATUS.WARN, STATUS.BLOCKED),
    working: false,
    summary: label(hasToken, 'טוקן קיים — ממתין לחיבור חי', 'לא מחובר'),
    detail: label(hasToken, presentDetail, missingDetail),
    location,
    fix,
    requiredForPublish: true,
  });
}

function tunnelIsReady(cfg, cloudflaredOk, ngrokOk) {
  if (!cfg.tunnel?.enabled) return false;
  if (cloudflaredOk) return true;
  if (ngrokOk) return true;
  return Boolean(cfg.tunnel?.binary);
}

function publishServerStatus(online, enabled, scaffold) {
  if (online) return STATUS.OK;
  if (enabled) return STATUS.WARN;
  if (scaffold) return STATUS.WARN;
  return STATUS.BLOCKED;
}

function publishServerSummary(online, enabled, portalHtml) {
  if (online) return 'עובד — HTML/CMD/PS1 מהשרת';
  if (enabled) return 'מופעל בקונפיג — לא מגיב';
  if (portalHtml) return 'מוכן — הרץ START-SERVER';
  return 'חסר פורטל';
}

function publishServerDetail(publishProbe, portalHtml, enabled) {
  if (publishProbe.online) {
    return `פורטל ${publishProbe.baseUrl}/ · הורדות /downloads · סטודיו /studio · אישור רק בפאנל`;
  }
  const portalLabel = label(portalHtml, 'כן', 'לא');
  return `START-SERVER.cmd/.ps1 · פורטל HTML=${portalLabel} · enabled=${Boolean(enabled)}`;
}

function publishServerItem(publishProbe, cfg, publishServerScaffold, portalHtml) {
  const enabled = Boolean(cfg.publishServer?.enabled);
  const online = Boolean(publishProbe.online);
  return item({
    id: 'publishServer',
    nameHe: 'שרת פורטל + פרסום',
    nameEn: 'Portal + publish server',
    category: 'network',
    status: publishServerStatus(online, enabled, publishServerScaffold),
    working: online,
    summary: publishServerSummary(online, enabled, portalHtml),
    detail: publishServerDetail(publishProbe, portalHtml, enabled),
    location: 'social-studio/publish-server/',
    fix: 'הרץ START-SERVER.cmd או npm run publish-server ואז OPEN-PORTAL.cmd',
    requiredForPublish: false,
  });
}

function localSqlLevel(sqlStatus) {
  if (sqlStatus.schemaExists && (sqlStatus.dbExists || sqlStatus.sqliteCli)) return STATUS.OK;
  if (sqlStatus.schemaExists) return STATUS.WARN;
  return STATUS.DOWN;
}

function localSqlSummary(sqlStatus) {
  if (sqlStatus.dbExists) return 'עובד מקומית';
  if (sqlStatus.schemaExists) return 'schema מוכן';
  return 'חסר schema';
}

function localSqlItem(sqlStatus) {
  return item({
    id: 'localSql',
    nameHe: 'SQL מקומי',
    nameEn: 'Local SQLite',
    category: 'local',
    status: localSqlLevel(sqlStatus),
    working: Boolean(sqlStatus.schemaExists),
    summary: localSqlSummary(sqlStatus),
    detail: `${sqlStatus.noteHe} · sqlite3 CLI: ${label(sqlStatus.sqliteCli, 'כן', 'לא')} · DB: ${label(sqlStatus.dbExists, 'קיים', 'עדיין לא')}`,
    location: 'social-studio/sql/ + data/shibass-local.sqlite',
    fix: 'הרץ INIT-LOCAL-SQL.cmd — לא מעלה DB לשרת עד שתקנה אחסון',
    autoFixable: true,
  });
}

function publishBaseUrl(cfg) {
  return cfg.publishServer?.baseUrl || 'http://127.0.0.1:8787';
}

async function buildHealthReport(options = {}) {
  const cfg = ensureConnectionsConfig();
  const watchlist = readJson(path.join(DATA_DIR, 'watchlist.json'), []);
  const feed = readJson(path.join(DATA_DIR, 'viral-feed.json'), []);
  const pendingPath = path.join(OUTPUT_DIR, 'pending_campaigns.json');
  const historyPath = path.join(OUTPUT_DIR, 'publish_history.json');
  const pending = readJson(pendingPath, []);
  const history = readJson(historyPath, []);

  const covers = countFiles(path.join(UI_ASSETS, 'covers'), '.svg');
  const posters = countFiles(path.join(UI_ASSETS, 'posters'), '.svg');
  const ffmpegOk = commandExists('ffmpeg');
  let ffmpegVer = null;
  if (ffmpegOk) ffmpegVer = commandVersion('ffmpeg', ['-version']);
  const cloudflaredOk = commandExists('cloudflared');
  const ngrokOk = commandExists('ngrok');
  let ollamaProbe = { online: false, models: 0 };
  if (!options.skipOllama) ollamaProbe = await probeOllama();
  let publishProbe = { online: false, baseUrl: publishBaseUrl(cfg), health: null };
  if (!options.skipPublishServer) publishProbe = await probePublishServer(cfg.publishServer || {});

  const igToken = Boolean(cfg.instagram?.accessToken);
  const fbToken = Boolean(cfg.facebook?.accessToken);
  const ttToken = Boolean(cfg.tiktok?.accessToken);
  const tunnelReady = tunnelIsReady(cfg, cloudflaredOk, ngrokOk);
  const publishServerScaffold = fs.existsSync(path.join(PUBLISH_SERVER_DIR, 'server.js'));
  const portalHtml = fs.existsSync(path.join(PUBLISH_SERVER_DIR, 'public', 'index.html'));
  const sqlStatus = localSql.getLocalSqlStatus();
  const driveStatus = driveSync.getDriveStatus();

  const studio = localStudioItems({ pending, history, watchlist, feed, covers, posters });
  const configItem = studio.pop();
  const tools = toolItems({ ffmpegOk, ffmpegVer, ollamaProbe, cfg, driveStatus });
  const driveItem = tools.pop();
  const components = [
    ...studio,
    ...tools,
    ...networkItems({ igToken, fbToken, ttToken, tunnelReady, cloudflaredOk, ngrokOk, cfg }),
    configItem,
    publishServerItem(publishProbe, cfg, publishServerScaffold, portalHtml),
    localSqlItem(sqlStatus),
    driveItem,
  ];

  const working = components.filter((c) => c.status === STATUS.OK).length;
  const warn = components.filter((c) => c.status === STATUS.WARN).length;
  const down = components.filter((c) => c.status === STATUS.DOWN).length;
  const blocked = components.filter((c) => c.status === STATUS.BLOCKED).length;
  const broken = components.filter((c) => !c.working);
  const architecture = getArchitectureBoard();

  return {
    generatedAt: new Date().toISOString(),
    overview: {
      total: components.length,
      working,
      warn,
      down,
      blocked,
      broken: broken.length,
      publishReady: igToken && fbToken && ttToken && tunnelReady && ffmpegOk,
      localReady: working >= 5,
      publishServerOnline: publishProbe.online,
    },
    components,
    broken,
    architecture,
    configPath: CONNECTIONS_FILE,
    legend: [
      { status: STATUS.OK, labelHe: 'עובד', meaning: 'רכיב מקומי פעיל או כלי זמין' },
      { status: STATUS.WARN, labelHe: 'חלקי / אופציונלי', meaning: 'אפשר להמשיך; חסר כלי או טוקן לפרסום חי' },
      { status: STATUS.DOWN, labelHe: 'לא עובד', meaning: 'חסר קובץ/נתונים מקומיים — ניתן לתיקון' },
      { status: STATUS.BLOCKED, labelHe: 'חסום לפרסום חי', meaning: 'צריך טוקן/מנהרה — הסטודיו המקומי עדיין עובד' },
    ],
  };
}

/**
 * Repair everything that can be fixed without remote credentials.
 */
function repairLocalSystems() {
  const actions = [];

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  actions.push({ id: 'output-dir', ok: true, message: 'תיקיית output מוכנה' });

  ensureConnectionsConfig();
  actions.push({ id: 'connections-config', ok: true, message: 'config/connections.json קיים' });

  const watchlistPath = path.join(DATA_DIR, 'watchlist.json');
  const feedPath = path.join(DATA_DIR, 'viral-feed.json');
  if (!fs.existsSync(watchlistPath) || !readJson(watchlistPath, []).length) {
    actions.push({ id: 'watchlist', ok: false, message: 'watchlist חסר — לא נדרס אוטומטית אם ריק בכוונה' });
  } else {
    actions.push({ id: 'watchlist', ok: true, message: `watchlist תקין (${readJson(watchlistPath, []).length} אמנים)` });
  }
  if (!fs.existsSync(feedPath) || !readJson(feedPath, []).length) {
    actions.push({ id: 'feed', ok: false, message: 'viral-feed חסר' });
  } else {
    actions.push({ id: 'feed', ok: true, message: `viral-feed תקין (${readJson(feedPath, []).length} פוסטים)` });
  }

  const pendingPath = path.join(OUTPUT_DIR, 'pending_campaigns.json');
  if (!fs.existsSync(pendingPath)) {
    writeJson(pendingPath, []);
    actions.push({ id: 'pending-db', ok: true, message: 'נוצר pending_campaigns.json ריק' });
  } else {
    actions.push({ id: 'pending-db', ok: true, message: 'תור קמפיינים קיים' });
  }

  const historyPath = path.join(OUTPUT_DIR, 'publish_history.json');
  if (!fs.existsSync(historyPath)) {
    writeJson(historyPath, []);
    actions.push({ id: 'history-db', ok: true, message: 'נוצר publish_history.json' });
  }

  const coversDir = path.join(UI_ASSETS, 'covers');
  const postersDir = path.join(UI_ASSETS, 'posters');
  const covers = countFiles(coversDir, '.svg');
  const posters = countFiles(postersDir, '.svg');
  actions.push({
    id: 'visuals',
    ok: covers >= 1 && posters >= 1,
    message: `נכסי תמונה: ${covers} covers / ${posters} posters`,
  });

  try {
    const sqlInit = localSql.ensureLocalDatabase();
    actions.push({
      id: 'local-sql',
      ok: true,
      message: `SQL מקומי: ${sqlInit.mode} (${path.basename(sqlInit.dbPath || 'schema')})`,
    });
    if (sqlInit.mode === 'sqlite') {
      const imported = localSql.importJsonIntoSqlite();
      const dumped = localSql.exportDump();
      const importOk = Boolean(imported.ok && dumped.ok);
      actions.push({
        id: 'local-sql-import',
        ok: importOk,
        message: importOk
          ? 'ייבוא JSON→SQLite + dump'
          : imported.error || dumped.error || 'ייבוא JSON→SQLite או dump נכשל',
      });
    }
  } catch (err) {
    actions.push({ id: 'local-sql', ok: false, message: err.message || 'שגיאת SQL מקומי' });
  }

  const portal = path.join(PUBLISH_SERVER_DIR, 'public', 'index.html');
  actions.push({
    id: 'portal-html',
    ok: fs.existsSync(portal),
    message: fs.existsSync(portal) ? 'פורטל HTML בשרת מוכן' : 'חסר publish-server/public/index.html',
  });

  return {
    success: actions.every((a) => a.ok !== false || a.id === 'watchlist' || a.id === 'feed'),
    repairedAt: new Date().toISOString(),
    actions,
    note: 'SQL נשאר מקומי/Drive. טוקני Meta/TikTok לא נוצרים אוטומטית.',
  };
}

/**
 * Legacy shape for older UI callers + rich list.
 */
async function getConnectionHealth() {
  const report = await buildHealthReport();
  const byId = Object.fromEntries(report.components.map((c) => [c.id, c]));

  const legacy = {};
  for (const c of report.components) {
    legacy[c.id] = {
      connected: c.working && c.status === STATUS.OK,
      working: c.working,
      status: c.status,
      mode: c.category,
      label: c.nameEn,
      labelHe: c.nameHe,
      summary: c.summary,
      detail: c.detail,
      location: c.location,
      fix: c.fix,
      autoFixable: c.autoFixable,
      requiredForPublish: c.requiredForPublish,
    };
  }

  return {
    ...legacy,
    _report: report,
    _byId: byId,
  };
}

module.exports = {
  STATUS,
  CONNECTIONS_FILE,
  buildHealthReport,
  repairLocalSystems,
  getConnectionHealth,
  ensureConnectionsConfig,
  probeOllama,
};
