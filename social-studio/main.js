'use strict';

const { app, BrowserWindow, ipcMain, Notification, dialog } = require('electron');
const path = require('path');
const radar = require('./modules/radar');
const approvalEngine = require('./modules/approval-publisher');
const campaignFactory = require('./modules/campaign-factory');
const dashboard = require('./modules/dashboard');
const systemHealth = require('./modules/system-health');
const localSql = require('./modules/local-sql');
const driveSync = require('./modules/drive-sync');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 900,
    minWidth: 1180,
    minHeight: 740,
    backgroundColor: '#03101c',
    title: 'ShiBass Social Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
    autoHideMenuBar: true,
    show: false,
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function notify(title, body) {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
}

app.whenReady().then(() => {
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

ipcMain.handle('dashboard:get', async () => {
  return dashboard.getDeskPanel();
});

ipcMain.handle('system:health', async () => {
  return systemHealth.buildHealthReport();
});

ipcMain.handle('system:repair', async () => {
  const result = systemHealth.repairLocalSystems();
  const health = await systemHealth.buildHealthReport();
  notify('ShiBass — תיקון מקומי', `${result.actions.filter((a) => a.ok).length} פעולות הושלמו`);
  return { ...result, health };
});

ipcMain.handle('system:init-sql', async () => {
  const ensure = localSql.ensureLocalDatabase();
  const imported = localSql.importJsonIntoSqlite();
  const dump = localSql.exportDump();
  return { ensure, imported, dump, status: localSql.getLocalSqlStatus() };
});

ipcMain.handle('system:sync-drive', async (_event, direction = 'to') => {
  const result = direction === 'from' ? driveSync.syncFromDrive() : driveSync.syncToDrive();
  if (result.ok) {
    notify('ShiBass — Drive', direction === 'from' ? 'יובא מ-Drive' : 'סונכרן ל-Drive');
  }
  return result;
});

ipcMain.handle('radar:get-trends', async (_event, options) => {
  return radar.getTopTrendingContent(options || {});
});

ipcMain.handle('radar:summary', async () => {
  return radar.summarizeRadar();
});

ipcMain.handle('radar:watchlist', async () => {
  return radar.getWatchlist();
});

ipcMain.handle('approval:get-pending', async () => {
  return approvalEngine.getPendingQueue();
});

ipcMain.handle('approval:mark-watched', async (_event, campaignId) => {
  return approvalEngine.markWatched(campaignId);
});

ipcMain.handle('approval:update', async (_event, campaignId, patch) => {
  return approvalEngine.updateCampaign(campaignId, patch);
});

ipcMain.handle('approval:reject', async (_event, campaignId) => {
  return approvalEngine.rejectCampaign(campaignId);
});

ipcMain.handle('approval:approve-and-publish', async (_event, campaignData) => {
  try {
    // dryRun auto: live when publish-server reports liveReady, else local dry-run
    const result = await approvalEngine.publishCampaign(campaignData, {});
    const label = result.dryRun === false ? 'פרסום חי' : 'נרשם (dry-run)';
    notify(`ShiBass — ${label}`, `קמפיין ${campaignData.id} · ${campaignData.platforms.join(', ')}`);
    return result;
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('approval:history', async () => {
  return approvalEngine.getPublishHistory();
});

ipcMain.handle('system:connections', async () => {
  return approvalEngine.getConnectionHealth();
});

ipcMain.handle('create:templates', async () => {
  return campaignFactory.listTemplates();
});

ipcMain.handle('create:from-template', async (_event, options) => {
  const campaign = campaignFactory.createCampaignFromTemplate(options || {});
  notify('סרטון חדש בתור', campaign.title);
  return campaign;
});

ipcMain.handle('create:from-radar', async (_event, trend) => {
  const campaign = campaignFactory.createFromRadarIdea(trend);
  notify('מיקסוס מרדאר', campaign.title);
  return campaign;
});

ipcMain.handle('dialog:pick-media', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'בחר אודיו / וידאו מהמחשב',
    properties: ['openFile'],
    filters: [
      { name: 'Media', extensions: ['wav', 'mp3', 'flac', 'aiff', 'mp4', 'mov', 'mkv'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) {
    return null;
  }
  return result.filePaths[0];
});
