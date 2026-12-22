'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('phoneLifeDesktop', {
  isDesktop: true,
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  resolveClose: (choice) => ipcRenderer.invoke('window:resolve-close', choice),
  quit: () => ipcRenderer.invoke('app:quit'),
  restartBackend: () => ipcRenderer.invoke('app:restart-backend'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window:toggle-top'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  getDesktopPrefs: () => ipcRenderer.invoke('desktop:get-prefs'),
  setDesktopPrefs: (patch) => ipcRenderer.invoke('desktop:set-prefs', patch),
  createShortcuts: (options) => ipcRenderer.invoke('desktop:create-shortcuts', options),
  openLogsFolder: () => ipcRenderer.invoke('desktop:open-logs'),
  togglePetOverlay: () => ipcRenderer.invoke('pet:toggle'),
  isPetOverlayOpen: () => ipcRenderer.invoke('pet:is-open'),
  openMainWindow: () => ipcRenderer.invoke('pet:open-main'),
  captureDesktopScreen: () => ipcRenderer.invoke('desktop:capture-screen'),
  onWindowState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('window:state', handler);
    return () => ipcRenderer.removeListener('window:state', handler);
  },
  onCloseRequested: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('window:close-requested', handler);
    return () => ipcRenderer.removeListener('window:close-requested', handler);
  },
});
