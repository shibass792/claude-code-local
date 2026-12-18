'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getDashboard: () => ipcRenderer.invoke('dashboard:get'),
  getTrends: (options) => ipcRenderer.invoke('radar:get-trends', options),
  getRadarSummary: () => ipcRenderer.invoke('radar:summary'),
  getWatchlist: () => ipcRenderer.invoke('radar:watchlist'),
  getPendingApproval: () => ipcRenderer.invoke('approval:get-pending'),
  markWatched: (campaignId) => ipcRenderer.invoke('approval:mark-watched', campaignId),
  updateCampaign: (campaignId, patch) => ipcRenderer.invoke('approval:update', campaignId, patch),
  rejectCampaign: (campaignId) => ipcRenderer.invoke('approval:reject', campaignId),
  approveAndPublish: (campaignData) => ipcRenderer.invoke('approval:approve-and-publish', campaignData),
  getHistory: () => ipcRenderer.invoke('approval:history'),
  getConnections: () => ipcRenderer.invoke('system:connections'),
  getSystemHealth: () => ipcRenderer.invoke('system:health'),
  repairLocalSystems: () => ipcRenderer.invoke('system:repair'),
  initLocalSql: () => ipcRenderer.invoke('system:init-sql'),
  syncDrive: (direction) => ipcRenderer.invoke('system:sync-drive', direction),
  listTemplates: () => ipcRenderer.invoke('create:templates'),
  createFromTemplate: (options) => ipcRenderer.invoke('create:from-template', options),
  createFromRadar: (trend) => ipcRenderer.invoke('create:from-radar', trend),
  pickMedia: () => ipcRenderer.invoke('dialog:pick-media'),
});
