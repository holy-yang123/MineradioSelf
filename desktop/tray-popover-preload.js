'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function bind(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload || {});
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('trayMiniApi', {
  onState: (callback) => bind('mineradio-tray-mini-state', callback),
  dispatch: (action, payload) => ipcRenderer.send(
    'mineradio-tray-mini-action',
    Object.assign({}, payload && typeof payload === 'object' ? payload : {}, { action })
  ),
  notifyReady: () => ipcRenderer.send('mineradio-tray-mini-ready'),
});
