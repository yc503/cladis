'use strict';
/** 桌宠窗口的 preload：暴露与 Qoder 同名的 window.qoderDesktopPet API */
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = {
  bootstrap: 'desktop-pet:bootstrap',
  appearanceGet: 'desktop-pet:appearance-get',
  appearanceChanged: 'desktop-pet:appearance-changed',
  state: 'desktop-pet:state',
  pointerSample: 'desktop-pet:pointer-sample',
  action: 'desktop-pet:action',
  getEnabled: 'desktop-pet:get-enabled',
  setEnabled: 'desktop-pet:set-enabled',
  enabledChanged: 'desktop-pet:enabled-changed',
  getCatalog: 'desktop-pet:get-catalog',
  setActivePet: 'desktop-pet:set-active-pet',
  catalogChanged: 'desktop-pet:catalog-changed',
  getSizePercent: 'desktop-pet:get-size-percent',
  setSizePercent: 'desktop-pet:set-size-percent',
  getActivityWidth: 'desktop-pet:get-activity-width',
  setActivityWidth: 'desktop-pet:set-activity-width',
  activityBootstrap: 'companion-activity:bootstrap',
  activityAction: 'companion-activity:action',
  activityState: 'companion-activity:state',
  openWorkbench: 'cladis:open-workbench',
};

/** 把 ipcRenderer.on 包装成"返回退订函数"的形式，与上游渲染器用法一致 */
function subscribe(channel, listener) {
  const handler = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('qoderDesktopPet', {
  bootstrap: () => ipcRenderer.invoke(CHANNELS.bootstrap),
  getAppearance: () => ipcRenderer.invoke(CHANNELS.appearanceGet),
  getCatalog: () => ipcRenderer.invoke(CHANNELS.getCatalog),
  setActivePet: (petId) => ipcRenderer.invoke(CHANNELS.setActivePet, petId),
  getEnabled: () => ipcRenderer.invoke(CHANNELS.getEnabled),
  setEnabled: (enabled) => ipcRenderer.invoke(CHANNELS.setEnabled, enabled),
  getSizePercent: () => ipcRenderer.invoke(CHANNELS.getSizePercent),
  setSizePercent: (percent) => ipcRenderer.invoke(CHANNELS.setSizePercent, percent),
  getActivityWidth: () => ipcRenderer.invoke(CHANNELS.getActivityWidth),
  setActivityWidth: (width) => ipcRenderer.invoke(CHANNELS.setActivityWidth, width),
  action: (payload) => ipcRenderer.invoke(CHANNELS.action, payload),
  onState: (listener) => subscribe(CHANNELS.state, listener),
  onAppearance: (listener) => subscribe(CHANNELS.appearanceChanged, listener),
  onPointerSample: (listener) => subscribe(CHANNELS.pointerSample, listener),
  onEnabledChanged: (listener) => subscribe(CHANNELS.enabledChanged, listener),
  onCatalogChanged: (listener) => subscribe(CHANNELS.catalogChanged, listener),
  openWorkbench: () => ipcRenderer.invoke(CHANNELS.openWorkbench),
});

contextBridge.exposeInMainWorld('qoderCompanionActivity', {
  bootstrap: () => ipcRenderer.invoke(CHANNELS.activityBootstrap),
  action: (payload) => ipcRenderer.invoke(CHANNELS.activityAction, payload),
  onState: (listener) => subscribe(CHANNELS.activityState, listener),
});
