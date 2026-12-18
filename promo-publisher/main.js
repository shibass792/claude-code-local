require('dotenv').config({ path: require('path').join(__dirname, 'config/.env') });

const { app, BrowserWindow, ipcMain, Notification, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const radar = require('./modules/radar');
const approvalEngine = require('./modules/approval-publisher');
const { resolveFromRoot, confineToRoots, safeExternalUrl } = require('./modules/store');
const { defaultRoots } = require('./modules/engines/library-index');
const { startStudioApiServer } = require('./modules/api-server');
const { readLog, getFormattedLog, clearLog } = require('./modules/creation-log');
const { generateViralHooks } = require('./modules/engines/ollama-hooks');
const { renderVerticalReel } = require('./modules/engines/ffmpeg-render');
const { scanLibrary, getLibrary } = require('./modules/engines/library-index');
const { buildGallery, ensureDefaultCovers } = require('./modules/engines/gallery');
const { enrichQueueWithFilmstrips } = require('./modules/engines/filmstrip');
const { getDeskSnapshot } = require('./modules/desk-panel');

function configureElectronStorage() {
  const userDataPath = path.join(__dirname, '.electron-user-data');
  const cachePath = path.join(userDataPath, 'cache');
  const gpuCachePath = path.join(userDataPath, 'gpu-cache');

  fs.mkdirSync(cachePath, { recursive: true });
  fs.mkdirSync(gpuCachePath, { recursive: true });

  app.setPath('userData', userDataPath);
  app.commandLine.appendSwitch('disk-cache-dir', cachePath);
  app.commandLine.appendSwitch('gpu-disk-cache-dir', gpuCachePath);
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  app.commandLine.appendSwitch('disable-http-cache');
}

configureElectronStorage();

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('no-sandbox');

process.on('uncaughtException', (err) => {
  console.error('[fatal]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandled]', err);
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

let mainWindow;
let studioApiUrl = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1180,
    minHeight: 760,
    backgroundColor: '#0f1117',
    title: 'ShiBass Desktop Panel',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
    autoHideMenuBar: true,
  });

  if (studioApiUrl) {
    mainWindow.loadURL(studioApiUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, 'ui/index.html'));
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  try {
    const started = await startStudioApiServer();
    studioApiUrl = started.url;
  } catch (error) {
    console.error('[studio-api]', error.message);
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

ipcMain.handle('radar:get-trends', async () => radar.getTopTrendingContent());

ipcMain.handle('radar:scan', async () => radar.scanWatchlist());

ipcMain.handle('radar:get-template', async (_event, templateId) =>
  radar.getTemplateById(templateId),
);

ipcMain.handle('approval:get-pending', async () =>
  enrichQueueWithFilmstrips(approvalEngine.getPendingQueue()),
);

ipcMain.handle('approval:reject', async (_event, campaignId) =>
  approvalEngine.rejectCampaign(campaignId),
);

ipcMain.handle('approval:mark-watched', async (_event, campaignId) =>
  approvalEngine.markWatched(campaignId),
);

ipcMain.handle('approval:get-history', async () => approvalEngine.getPublishHistory());

ipcMain.handle('connections:get-health', async () => approvalEngine.getConnectionHealth());

ipcMain.handle('log:get', async () => ({ entries: readLog(), text: getFormattedLog() }));
ipcMain.handle('log:clear', async () => clearLog());
ipcMain.handle('hooks:generate', async (_event, payload) => generateViralHooks(payload ?? {}));
ipcMain.handle('library:get', async () => getLibrary());
ipcMain.handle('library:scan', async () => {
  ensureDefaultCovers();
  return scanLibrary();
});
ipcMain.handle('desk:get', async () => getDeskSnapshot());
ipcMain.handle('gallery:get', async () => buildGallery());
ipcMain.handle('shell:open-path', async (_event, target) => {
  const safePath = confineToRoots(target, [path.join(__dirname), ...defaultRoots()]);
  if (!safePath) {
    return false;
  }
  await shell.openPath(safePath);
  return true;
});
ipcMain.handle('render:audio', async (_event, payload) => {
  const rendered = await renderVerticalReel(payload);
  const campaign = approvalEngine.enqueueRenderedCampaign({
    id: `camp_${Date.now()}`,
    title: payload.title || require('path').basename(payload.audioPath),
    videoPath: rendered.relativePath,
    duration: 'render',
    captionEn: payload.hook ?? '',
    captionHe: payload.captionHe ?? '',
    hashtags: payload.hashtags ?? '#Psytrance #ShiBass',
  });
  return { ...rendered, campaign };
});

ipcMain.handle('media:resolve-path', async (_event, relativePath) => {
  const absolute = resolveFromRoot(relativePath);
  if (!absolute) {
    return { exists: false, path: null };
  }
  if (!fs.existsSync(absolute)) {
    return { exists: false, path: absolute };
  }
  return { exists: true, path: `file://${absolute.replace(/\\/g, '/')}` };
});

ipcMain.handle('approval:approve-and-publish', async (_event, campaignData) => {
  const result = await approvalEngine.publishCampaign(campaignData);

  if (result.success && Notification.isSupported()) {
    new Notification({
      title: result.mock ? 'פרסום סימולציה הושלם' : 'הפרסום הושלם בהצלחה! 🚀',
      body: `הסרטון ${campaignData.title} — ${(campaignData.platforms ?? []).join(', ')}`,
    }).show();
  }

  return result;
});

ipcMain.handle('shell:open-external', async (_event, url) => {
  const safeUrl = safeExternalUrl(url);
  if (!safeUrl) {
    return false;
  }
  await shell.openExternal(safeUrl);
  return true;
});
