'use strict';

/**
 * Single source of truth: where each Social Studio piece runs,
 * what it contains, what can move to a publish server, what stays local.
 * Approval always stays on the desktop panel.
 */

const RUNS = Object.freeze({
  PANEL: 'panel',
  LOCAL_TOOL: 'local_tool',
  PUBLISH_SERVER: 'publish_server',
  EXTERNAL_API: 'external_api',
});

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

const ARCHITECTURE = deepFreeze({
  summaryHe:
    'HTML/CMD/PS1 מהשרת. אישור בפאנל. SQL מקומי או Google Drive Desktop עד שתקנה אחסון.',
  rules: [
    {
      id: 'keep-approval-local',
      titleHe: 'אישור נשאר בפאנל',
      detailHe: 'צפייה + אשר/דחה רצים רק ב-Electron. השרת לא מאשר בשבילך.',
    },
    {
      id: 'server-html-scripts',
      titleHe: 'שרת מגיש HTML + CMD/PS1',
      detailHe: 'פורטל, הורדות סקריפטים, ותצוגת סטודיו לקריאה. פרסום רק אחרי אישור.',
    },
    {
      id: 'sql-local-or-drive',
      titleHe: 'SQL נשאר פה',
      detailHe: 'schema + sqlite במחשב. אפשר לסנכרן לתיקיית Google Drive Desktop בלי לקנות אחסון עדיין.',
    },
    {
      id: 'tokens-on-server-optional',
      titleHe: 'טוקנים',
      detailHe: 'אפשר להשאיר טוקנים במחשב, או להעביר רק לשרת פרסום מוגן — לא לפאנל ציבורי.',
    },
  ],
  components: {
    desktop: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מקומי',
      contents: [
        'חלון Electron',
        'ניווט טאבים',
        'CSP וטעינת UI',
        'main.js + preload.js',
      ],
    },
    localEngine: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מקומי (חובה)',
      contents: [
        'תור PENDING_APPROVAL',
        'סימון נצפה',
        'אשר / דחה',
        'output/pending_campaigns.json',
      ],
    },
    radarData: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'optional',
      moveHintHe: 'אפשר לסנכרן לשרת בהמשך',
      contents: [
        'watchlist.json',
        'viral-feed.json',
        'חישוב outlier מקומי',
      ],
    },
    visuals: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מקומי',
      contents: [
        'SVG covers',
        'פוסטרים 9:16',
        'ui/assets/',
      ],
    },
    templates: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מקומי',
      contents: [
        '5 תבניות הפקה',
        'campaign-factory.js',
        'יצירת טיוטה לתור',
      ],
    },
    dryRunPublisher: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מקומי לבדיקות',
      contents: [
        'רישום כוונת פרסום',
        'URL מדומה',
        'בלי שליחה לרשת',
      ],
    },
    ffmpeg: {
      runsOn: RUNS.LOCAL_TOOL,
      runsOnHe: 'כלי מקומי / אפשר ענן',
      moveHint: 'optional',
      moveHintHe: 'אפשר להעביר עיבוד כבד לשרת',
      contents: [
        'בינארי ffmpeg ב-PATH',
        'רנדור/קידוד וידאו',
        'NVENC או CPU',
      ],
    },
    ollama: {
      runsOn: RUNS.LOCAL_TOOL,
      runsOnHe: 'כלי מקומי (אופציונלי)',
      moveHint: 'optional',
      moveHintHe: 'אפשר LLM בענן; ברירת מחדל מקומית',
      contents: [
        'http://127.0.0.1:11434',
        'כיתובי AI',
        'לא חובה לפרסום',
      ],
    },
    instagram: {
      runsOn: RUNS.EXTERNAL_API,
      runsOnHe: 'API חיצוני → דרך שרת פרסום',
      moveHint: 'move',
      moveHintHe: 'להעביר לשרת פרסום',
      contents: [
        'Meta Graph API',
        'accessToken + page/ig id',
        'פרסום Reels אחרי אישור',
      ],
    },
    facebook: {
      runsOn: RUNS.EXTERNAL_API,
      runsOnHe: 'API חיצוני → דרך שרת פרסום',
      moveHint: 'move',
      moveHintHe: 'להעביר לשרת פרסום',
      contents: [
        'Meta Graph API',
        'עמוד פייסבוק / Reels',
        'אותו טוקן משפחתי כמו IG',
      ],
    },
    tiktok: {
      runsOn: RUNS.EXTERNAL_API,
      runsOnHe: 'API חיצוני → דרך שרת פרסום',
      moveHint: 'move',
      moveHintHe: 'להעביר לשרת פרסום',
      contents: [
        'Content Posting API',
        'accessToken + openId',
        'מומלץ draft-inbox',
      ],
    },
    tunnel: {
      runsOn: RUNS.LOCAL_TOOL,
      runsOnHe: 'מקומי זמני / מוחלף בשרת',
      moveHint: 'move',
      moveHintHe: 'בשרת: אחסון מדיה ציבורי במקום tunnel',
      contents: [
        'cloudflared / ngrok',
        'URL HTTPS זמני לווידאו',
        'Meta מושך את הקובץ',
      ],
    },
    config: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'פאנל מקומי (+ העתק בשרת)',
      moveHint: 'keep',
      moveHintHe: 'להשאיר מפתח מקומי; סודות שרת בנפרד',
      contents: [
        'connections.json',
        'הפעלה/כיבוי רכיבים',
        'בלי commit של טוקנים',
      ],
    },
    publishServer: {
      runsOn: RUNS.PUBLISH_SERVER,
      runsOnHe: 'שרת מקומי (פורטל + פרסום)',
      moveHint: 'server',
      moveHintHe: 'HTML/CMD/PS1 + publish API + live Meta/TikTok',
      contents: [
        'GET / פורטל HTML',
        'GET /downloads/*.cmd|ps1',
        'GET /studio/ תצוגה',
        'GET /media/:token/:file',
        'POST /v1/publish (dry-run או חי)',
        'Meta Reels + TikTok inbox',
      ],
    },
    localSql: {
      runsOn: RUNS.PANEL,
      runsOnHe: 'מקומי במחשב',
      moveHint: 'keep',
      moveHintHe: 'להשאיר פה עד אחסון',
      contents: [
        'sql/schema.sql',
        'data/shibass-local.sqlite',
        'sql/local-dump.sql',
        'לא נחשף ב-HTTP',
      ],
    },
    driveSync: {
      runsOn: RUNS.LOCAL_TOOL,
      runsOnHe: 'Google Drive Desktop',
      moveHint: 'optional',
      moveHintHe: 'עבודה משותפת בלי אחסון DB',
      contents: [
        'driveSync.folderPath',
        'SYNC-DRIVE.cmd / .ps1',
        'העתקת SQL+JSON',
        'בלי Drive API חובה',
      ],
    },
  },
});

function enrichComponent(component) {
  const meta = ARCHITECTURE.components[component.id] || {
    runsOn: RUNS.PANEL,
    runsOnHe: 'פאנל מקומי',
    moveHint: 'keep',
    moveHintHe: 'לבדוק',
    contents: [],
  };
  return {
    ...component,
    runsOn: meta.runsOn,
    runsOnHe: meta.runsOnHe,
    moveHint: meta.moveHint,
    moveHintHe: meta.moveHintHe,
    contents: [...meta.contents],
  };
}

function getArchitectureBoard() {
  const byMove = { keep: [], move: [], optional: [], server: [] };
  for (const [id, meta] of Object.entries(ARCHITECTURE.components)) {
    const bucket = byMove[meta.moveHint] || byMove.keep;
    bucket.push({
      id,
      runsOn: meta.runsOn,
      runsOnHe: meta.runsOnHe,
      moveHintHe: meta.moveHintHe,
      contents: [...meta.contents],
    });
  }
  return {
    summaryHe: ARCHITECTURE.summaryHe,
    rules: ARCHITECTURE.rules.map((rule) => ({ ...rule })),
    byMove,
    runsLabels: {
      panel: 'פאנל מקומי',
      local_tool: 'כלי על המחשב',
      publish_server: 'שרת פרסום',
      external_api: 'API חיצוני',
    },
  };
}

module.exports = {
  RUNS,
  ARCHITECTURE,
  enrichComponent,
  getArchitectureBoard,
};
