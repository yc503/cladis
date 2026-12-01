'use strict';
/**
 * cladis —— Qoder 桌面宠物「克莱迪斯」独立复刻版
 *
 * 主进程：对照 app.asar::out/main/electronMain.js 的 CompanionOverlayMainService（nTe 类 @5929834）
 * 逐项还原：窗口几何、80ms 指针采样、拖拽/吸附、phase 状态机、surface 恢复退避、
 * 以及与渲染器的 IPC 通道命名。
 *
 * 同屏桌宠数量由启动参数决定（见 tools/launch.mjs）：
 *   npm start -- --pets 3          或   CLADIS_PET_COUNT=3 npm start
 * 每只宠物是一个独立的浮动 surface（独立窗口、独立动画、独立位置与拖拽），
 * 会话状态 / 宠物大小 / 气泡宽度等设置对全部实例生效。
 */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, globalShortcut, screen, protocol, net } = require('electron');

/**
 * 诊断日志（CLADIS_DIAG=1 时启用）。
 * Electron 在 Windows GUI 模式下主进程的 console 输出不一定能回到父进程的管道，
 * 单实例交接 / --cladis-quit 握手这类过程只能落盘排查。
 */
const DIAG_LOG = path.join(__dirname, '..', '..', 'cladis-diag.log');
function diag(msg) {
  if (process.env.CLADIS_DIAG !== '1') return;
  try {
    require('node:fs').appendFileSync(DIAG_LOG, `${new Date().toISOString()} [pid ${process.pid}] ${msg}\n`);
  } catch {
    /* 诊断失败不影响运行 */
  }
}
diag(`start argv=${JSON.stringify(process.argv)}`);

const { SettingsStore, isValidActivityWidth, isValidSizePercent } = require('./settings');
const { PetCatalog } = require('./pet-catalog');
const { SessionActivitySource, buildPresentationState } = require('./session-activity');
const { PetSurfaceController } = require('./pet-surface');
const { ActivitySurfaceController } = require('./activity-surface');
const {
  VOICE_RESUME_DELAY_MS,
  PET_ID_KLEIDIS,
  MAX_PET_INSTANCES,
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  SURFACE_DESKTOP_PET_ACTIVITY,
  petSurfaceId,
  LOOK_PROFILES,
  LOOK_SENSITIVITY_DEFAULT,
  isValidLookSensitivity,
  lookProfileFor,
} = require('./constants');
const geometry = require('./geometry');

const ROOT = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const ASSETS_DIR = path.join(ROOT, 'assets');
const PETS_DIR = path.join(ASSETS_DIR, 'pets');
const PRELOAD = path.join(ROOT, 'src', 'preload', 'preload.js');

// 特权协议必须在 app ready 之前登记：standard + secure + corsEnabled 让 ES module 与 CSP 'self' 正常工作
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

/** app://cladis/<项目内相对路径> → 磁盘文件 */
function registerAppProtocol() {
  protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response('not found', { status: 404 });
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const target = path.resolve(ROOT, relative);
    const rootWithSep = path.resolve(ROOT) + path.sep;
    if (target !== path.resolve(ROOT) && !target.startsWith(rootWithSep)) {
      return new Response('forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(target).toString());
  });
}

/** 渲染器页面地址（上游 content.rendererUrl 的等价物） */
function rendererUrl(file, query) {
  const url = new URL(`${APP_ORIGIN}/src/renderer/${file}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

// -------------------------------------------------- 同屏桌宠数量（启动配置）

const clampPetCount = (value) => Math.max(1, Math.min(MAX_PET_INSTANCES, Math.floor(value)));

/** 解析 --pets <n> / --pets=<n> / CLADIS_PET_COUNT，默认 1 只 */
function resolvePetCount() {
  const fromEnv = Number(process.env.CLADIS_PET_COUNT);
  if (Number.isFinite(fromEnv) && fromEnv >= 1) return clampPetCount(fromEnv);
  for (const arg of process.argv) {
    const match = /^--pets=(\d+)$/.exec(arg);
    if (match) return clampPetCount(Number(match[1]));
  }
  const index = process.argv.indexOf('--pets');
  if (index >= 0) {
    const value = Number(process.argv[index + 1]);
    if (Number.isFinite(value) && value >= 1) return clampPetCount(value);
  }
  return 1;
}

const PET_COUNT = resolvePetCount();

/** 注视灵敏度：--look <off|calm|normal|eager> 或 CLADIS_LOOK；未指定时用已保存的设置 */
function resolveLookSensitivity() {
  const fromEnv = process.env.CLADIS_LOOK;
  if (isValidLookSensitivity(fromEnv)) return fromEnv;
  for (const arg of process.argv) {
    const inline = /^--look=(.+)$/.exec(arg);
    if (inline && isValidLookSensitivity(inline[1])) return inline[1];
  }
  const index = process.argv.indexOf('--look');
  if (index >= 0) {
    const value = process.argv[index + 1];
    if (isValidLookSensitivity(value)) return value;
  }
  return null;
}

const LOOK_FROM_ARGV = resolveLookSensitivity();

/** IPC 通道名 —— 与 Qoder 完全一致（app.asar::out/main/chunks/OXDXgggE.js @45345） */
const CHANNELS = {
  desktopPetGetEnabled: 'desktop-pet:get-enabled',
  desktopPetSetEnabled: 'desktop-pet:set-enabled',
  desktopPetEnabledChanged: 'desktop-pet:enabled-changed',
  desktopPetGetActivityWidth: 'desktop-pet:get-activity-width',
  desktopPetSetActivityWidth: 'desktop-pet:set-activity-width',
  desktopPetGetSizePercent: 'desktop-pet:get-size-percent',
  desktopPetSetSizePercent: 'desktop-pet:set-size-percent',
  desktopPetGetLookSensitivity: 'desktop-pet:get-look-sensitivity',
  desktopPetSetLookSensitivity: 'desktop-pet:set-look-sensitivity',
  desktopPetGetCatalog: 'desktop-pet:get-catalog',
  desktopPetSetActivePet: 'desktop-pet:set-active-pet',
  desktopPetCatalogChanged: 'desktop-pet:catalog-changed',
  desktopPetBootstrap: 'desktop-pet:bootstrap',
  desktopPetAppearanceGet: 'desktop-pet:appearance-get',
  desktopPetAppearanceChanged: 'desktop-pet:appearance-changed',
  desktopPetAction: 'desktop-pet:action',
  desktopPetState: 'desktop-pet:state',
  desktopPetPointerSample: 'desktop-pet:pointer-sample',
  companionActivityBootstrap: 'companion-activity:bootstrap',
  companionActivityAction: 'companion-activity:action',
  companionActivityState: 'companion-activity:state',
  openWorkbench: 'cladis:open-workbench',
};

const logger = {
  info: (msg) => console.log(`[cladis] ${msg}`),
  warn: (msg) => console.warn(`[cladis] ${msg}`),
};

/** 上游 petState 字段全同 */
let petState = { intentVisible: false, visibility: 'closed', suspendedByVoice: false, placement: 'anchored' };
let activeVoiceSessionId = undefined;
let voiceResumeTimer = null;

let settings;
let catalog;
let activity;
/** 桌宠实例集合（长度 = PET_COUNT） */
const petSurfaces = [];
let activitySurface;
let workbenchWindow = null;

/** 按渲染器 webContents id 找到对应的桌宠实例 */
function findSurfaceBySender(senderId) {
  return petSurfaces.find((surface) => surface.getWebContentsId() === senderId);
}

/** 向所有桌宠实例广播 */
function broadcastPet(channel, payload) {
  let sent = 0;
  for (const surface of petSurfaces) {
    if (surface.sendToRenderer(channel, payload)) sent += 1;
  }
  return sent;
}

// ---------------------------------------------------------------- 状态推送

function currentPresentationState() {
  return buildPresentationState({
    items: activity.snapshot(),
    locale: app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en',
    intentVisible: petState.intentVisible,
    placement: petState.placement,
    suspendedByVoice: petState.suspendedByVoice,
    collapsed: activitySurface.collapsed,
    sizePercent: settings.read('sizePercent'),
    // 注视灵敏度：渲染器据此决定 look 追踪的触发范围与去抖次数
    lookProfile: lookProfileFor(settings.read('lookSensitivity')),
  });
}

function publishPresentationState() {
  const state = currentPresentationState();
  for (const surface of petSurfaces) {
    surface.sendToRenderer(CHANNELS.desktopPetState, {
      ...state,
      petIndex: surface.index,
      petCount: petSurfaces.length,
      petSurfaceId: surface.surfaceId,
    });
  }
  publishActivityState();
  return state;
}

function updatePetState(patch) {
  const next = { ...petState, ...patch };
  const changed =
    next.intentVisible !== petState.intentVisible ||
    next.visibility !== petState.visibility ||
    next.suspendedByVoice !== petState.suspendedByVoice ||
    next.placement !== petState.placement;
  petState = next;
  if (changed) publishPresentationState();
}

function publishActivityState() {
  const items = activity.snapshot();
  const anchorSurface = petSurfaces[0];
  const state = {
    items: items.map((item) => ({
      sessionId: item.sessionId,
      title: item.title ?? '',
      detail: item.detail ?? '',
      status: item.status,
      canReply: false,
    })),
    collapsed: activitySurface.collapsed,
    locale: app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en',
    width: settings.read('activityWidth'),
    updatedAt: new Date().toISOString(),
  };
  activitySurface.setWidth(state.width);
  activitySurface.setCollapsed(state.collapsed || items.length === 0);
  activitySurface.setAnchor(anchorSurface?.getBounds());
  activitySurface.send(CHANNELS.companionActivityState, state);
  return state;
}

// ---------------------------------------------------------------- 语音模拟

/**
 * 上游真实接的是 LiveVoiceService；本复刻版用一个短会话模拟同样的状态迁移：
 * 语音开始 → suspendedByVoice=true + 所有 surface.suspend() → 结束 → 延迟 200ms(pmr) 恢复。
 */
function simulateVoiceSession() {
  activeVoiceSessionId = 'local-voice-session';
  clearTimeout(voiceResumeTimer);
  voiceResumeTimer = null;
  updatePetState({ suspendedByVoice: true });
  for (const surface of petSurfaces) surface.suspend();
  voiceResumeTimer = setTimeout(() => {
    activeVoiceSessionId = undefined;
    voiceResumeTimer = null;
    updatePetState({ suspendedByVoice: false });
    if (petState.intentVisible) showPet().catch((error) => logger.warn(error.message));
    setTimeout(() => publishPresentationState(), VOICE_RESUME_DELAY_MS);
  }, 1800);
}

function clearVoiceResumeTimer() {
  if (voiceResumeTimer) {
    clearTimeout(voiceResumeTimer);
    voiceResumeTimer = null;
  }
}

// ---------------------------------------------------------------- 桌宠窗口

function createPetSurfaces() {
  for (let index = 0; index < PET_COUNT; index += 1) {
    const surfaceId = petSurfaceId(index);
    const surface = new PetSurfaceController({
      surfaceId,
      index,
      preloadPath: PRELOAD,
      rendererUrl: rendererUrl('index.html', { surface: surfaceId, index: String(index) }),
      getSizePercent: () => settings.read('sizePercent'),
      getStoredPosition: () => settings.read(`bounds:${surfaceId}`),
      onStorePosition: (position) => {
        // 上游把 bounds 存在内存里；这里落盘以便重启后仍在原位置，故做 8px 级去抖
        const key = `bounds:${surfaceId}`;
        const last = settings.read(key);
        if (last && Math.abs(last.x - position.x) < 8 && Math.abs(last.y - position.y) < 8) return;
        settings.write(key, position);
      },
      onVisibilityChange: (visibility) => {
        updatePetState({
          visibility,
          suspendedByVoice: petState.intentVisible && !!activeVoiceSessionId,
        });
        const anyVisible = petSurfaces.some((item) => item.ready);
        if (anyVisible) {
          activitySurface.setSuspended(false);
        } else {
          activitySurface.setSuspended(true);
          activitySurface.setDragging(false);
        }
      },
      onPointerSample: (sample) => surface.sendToRenderer(CHANNELS.desktopPetPointerSample, sample),
      onBoundsChanged: (bounds) => {
        const resized = geometry.withSize(bounds, settings.read('sizePercent'));
        if (resized.width !== bounds.width || resized.height !== bounds.height) {
          surface.setBounds(resized);
        }
        if (surface.index === 0) activitySurface.setAnchor(surface.getBounds());
      },
      onMenuAction: (actionId) => handleMenuAction(actionId, surface),
      logger,
    });
    petSurfaces.push(surface);
  }
}

function createActivitySurface() {
  activitySurface = new ActivitySurfaceController({
    preloadPath: PRELOAD,
    rendererUrl: rendererUrl('activity.html', { surface: SURFACE_DESKTOP_PET_ACTIVITY }),
    logger,
  });
}

async function showPet() {
  updatePetState({ intentVisible: true });
  if (activeVoiceSessionId) {
    activitySurface.setSuspended(true);
    updatePetState({ visibility: 'suspended', suspendedByVoice: true });
    return;
  }
  activitySurface.setSuspended(false);
  await Promise.all(petSurfaces.map((surface) => surface.show()));
  publishActivityState();
}

function hidePet() {
  clearVoiceResumeTimer();
  for (const surface of petSurfaces) surface.hide();
  updatePetState({ intentVisible: false, visibility: 'closed', suspendedByVoice: false });
  activitySurface.hide();
  activitySurface.setSuspended(true);
}

/** 只隐藏指定的那一只（右键菜单"隐藏这只"） */
function hideOneSurface(surface) {
  surface.hide();
  if (petSurfaces.every((item) => !item.ready)) {
    updatePetState({ intentVisible: false, visibility: 'closed', suspendedByVoice: false });
    activitySurface.hide();
    activitySurface.setSuspended(true);
  }
}

async function setPetEnabled(enabled, trigger = 'unknown') {
  const current = settings.read('enabled');
  if (enabled === current) {
    if (enabled && (!petState.intentVisible || petState.visibility === 'closed')) await showPet();
    if (!enabled && petState.intentVisible) hidePet();
    return;
  }
  if (enabled) {
    await showPet();
    settings.write('enabled', true);
  } else {
    hidePet();
    settings.write('enabled', false);
  }
  broadcastPet(CHANNELS.desktopPetEnabledChanged, enabled);
  logger.info(`桌宠显示状态: ${enabled ? '开启' : '关闭'} (${trigger})`);
}

function setPetSizePercent(percent) {
  if (!isValidSizePercent(percent)) throw new Error('Desktop Pet 尺寸值无效。');
  settings.write('sizePercent', percent);
  for (const surface of petSurfaces) surface.resizeFor(percent);
  publishPresentationState();
}

function setActivityWidth(width) {
  if (!isValidActivityWidth(width)) throw new Error('Desktop Pet 气泡宽度无效。');
  settings.write('activityWidth', width);
  activitySurface.setWidth(width);
  publishActivityState();
}

/** 注视灵敏度：off / calm / normal / eager */
function setLookSensitivity(mode) {
  if (!isValidLookSensitivity(mode)) throw new Error('注视灵敏度取值无效。');
  settings.write('lookSensitivity', mode);
  publishPresentationState();
  logger.info(`注视灵敏度: ${mode}`);
  return mode;
}

function setActivePet(petId) {
  const next = catalog.setActivePet(petId);
  broadcastPet(CHANNELS.desktopPetAppearanceChanged, catalog.getActiveAppearance());
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CHANNELS.desktopPetCatalogChanged, next);
  }
  publishActivityState();
  logger.info(`当前宠物: ${petId}`);
  return next;
}

// ---------------------------------------------------------------- 菜单与快捷键

function handleMenuAction(actionId, surface) {
  switch (actionId) {
    case 'openWorkbench':
      openWorkbench();
      break;
    case 'demoSession':
      activity.startDemo({});
      publishPresentationState();
      break;
    case 'demoFail':
      activity.startDemo({ failAtEnd: true });
      publishPresentationState();
      break;
    case 'clearActivity':
      activity.stopDemo();
      activity.clear();
      publishPresentationState();
      break;
    case 'expandActivity':
      activitySurface.setCollapsed(!activitySurface.collapsed);
      if (!activitySurface.collapsed) activitySurface.show();
      publishActivityState();
      break;
    case 'hideOne':
      if (surface) hideOneSurface(surface);
      else setPetEnabled(false, 'pet_surface').catch(() => {});
      break;
    case 'hide':
      setPetEnabled(false, 'pet_surface').catch(() => {});
      break;
    case 'quit':
      quitApp();
      break;
    default:
      if (actionId.startsWith('size:')) setPetSizePercent(Number(actionId.slice(5)));
      else if (actionId.startsWith('width:')) setActivityWidth(Number(actionId.slice(6)));
      else if (actionId.startsWith('look:')) setLookSensitivity(actionId.slice(5));
      else if (actionId.startsWith('pet:')) setActivePet(actionId.slice(4));
      break;
  }
}

function buildMenuItems(surface) {
  const catalogState = catalog.getCatalog();
  const petItems = catalogState.pets.map((pet) => ({
    id: `pet:${pet.petId}`,
    label: `${pet.displayName}${pet.displayNameEn && pet.displayNameEn !== pet.displayName ? `（${pet.displayNameEn}）` : ''}`,
    checked: catalogState.activePetId === pet.petId,
  }));
  const items = [];
  if (surface) {
    items.push({ label: `第 ${surface.index + 1} 只 · 共 ${petSurfaces.length} 只`, enabled: false });
    items.push({ type: 'separator' });
  }
  items.push(
    { id: 'openWorkbench', label: '打开宠物工作台…' },
    { type: 'separator' },
    ...petItems,
    { type: 'separator' },
    { id: 'size:90', label: '宠物大小 90%', checked: settings.read('sizePercent') === 90 },
    { id: 'size:100', label: '宠物大小 100%', checked: settings.read('sizePercent') === 100 },
    { id: 'size:125', label: '宠物大小 125%', checked: settings.read('sizePercent') === 125 },
    { id: 'size:150', label: '宠物大小 150%', checked: settings.read('sizePercent') === 150 },
    { type: 'separator' },
    { id: 'width:240', label: '气泡宽度 240px', checked: settings.read('activityWidth') === 240 },
    { id: 'width:280', label: '气泡宽度 280px', checked: settings.read('activityWidth') === 280 },
    { id: 'width:320', label: '气泡宽度 320px', checked: settings.read('activityWidth') === 320 },
    { id: 'width:400', label: '气泡宽度 400px', checked: settings.read('activityWidth') === 400 },
    { id: 'width:480', label: '气泡宽度 480px', checked: settings.read('activityWidth') === 480 },
    { type: 'separator' },
    { id: 'look:off', label: '注视追踪：关闭', checked: settings.read('lookSensitivity') === 'off' },
    { id: 'look:calm', label: '注视追踪：安静（默认）', checked: settings.read('lookSensitivity') === 'calm' },
    { id: 'look:normal', label: '注视追踪：原版 Qoder', checked: settings.read('lookSensitivity') === 'normal' },
    { id: 'look:eager', label: '注视追踪：敏感', checked: settings.read('lookSensitivity') === 'eager' },
    { type: 'separator' },
    { id: 'demoSession', label: '演示：模拟一次会话流程' },
    { id: 'demoFail', label: '演示：模拟失败会话' },
    { id: 'expandActivity', label: '展开 / 收起会话气泡' },
    { id: 'clearActivity', label: '清除会话活动' },
    { type: 'separator' }
  );
  if (surface && petSurfaces.length > 1) {
    items.push({ id: 'hideOne', label: '隐藏这只宠物' });
  }
  items.push(
    { id: 'hide', label: '隐藏全部宠物' },
    { id: 'quit', label: '退出 cladis' }
  );
  return items;
}

/** 快捷键：与 Qoder 无关，仅用于在复刻版里触发上游那套状态机 */
function registerShortcuts() {
  const register = (accelerator, handler) => {
    try {
      const ok = globalShortcut.register(accelerator, handler);
      if (!ok) logger.warn(`快捷键注册失败: ${accelerator}`);
    } catch (error) {
      logger.warn(`快捷键注册异常: ${accelerator} ${error.message}`);
    }
  };
  register('Control+Alt+D', () => { activity.startDemo({}); publishPresentationState(); });
  register('Control+Alt+F', () => { activity.startDemo({ failAtEnd: true }); publishPresentationState(); });
  register('Control+Alt+A', () => handleMenuAction('expandActivity'));
  register('Control+Alt+H', () => setPetEnabled(!settings.read('enabled'), 'shortcut').catch(() => {}));
  register('Control+Alt+W', () => openWorkbench());
  register('Control+Alt+1', () => { activity.stopDemo(); activity.clear(); publishPresentationState(); });
  register('Control+Alt+2', () => activity.setStatus('manual', 'running', { title: '克莱迪斯正在写代码', detail: '手动触发 · running' }) && publishPresentationState());
  register('Control+Alt+3', () => activity.setStatus('manual', 'waiting', { title: '需要你的确认', detail: '手动触发 · waiting' }) && publishPresentationState());
  register('Control+Alt+4', () => activity.setStatus('manual', 'completed', { title: '任务已完成', detail: '手动触发 · review' }) && publishPresentationState());
  register('Control+Alt+5', () => activity.setStatus('manual', 'failed', { title: '构建失败', detail: '手动触发 · failed' }) && publishPresentationState());
}

// ------------------------------------------------------------ 宠物工作台

function openWorkbench() {
  if (workbenchWindow && !workbenchWindow.isDestroyed()) {
    workbenchWindow.focus();
    return;
  }
  workbenchWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: 'cladis · 宠物工作台',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: process.argv.includes('--dev'),
    },
  });
  workbenchWindow.setMenuBarVisibility(false);
  workbenchWindow.on('closed', () => { workbenchWindow = null; });
  workbenchWindow.loadURL(rendererUrl('workbench.html')).catch((error) => {
    logger.warn(`工作台加载失败: ${error.message}`);
  });
}

// ---------------------------------------------------------------- IPC 注册

function registerIpc() {
  ipcMain.handle(CHANNELS.desktopPetBootstrap, (event) => {
    const surface = findSurfaceBySender(event.sender.id);
    const state = currentPresentationState();
    return surface ? { ...state, petIndex: surface.index, petCount: petSurfaces.length, petSurfaceId: surface.surfaceId } : state;
  });

  ipcMain.handle(CHANNELS.desktopPetAppearanceGet, (event) => {
    const appearance = catalog.getActiveAppearance();
    const surface = findSurfaceBySender(event.sender.id);
    // 上游用渲染器回填的 supportsLookTracking 决定是否开启指针追踪
    if (surface) surface.supportsLookTracking = appearance.supportsLookTracking;
    return appearance;
  });

  ipcMain.handle(CHANNELS.desktopPetGetEnabled, () => settings.read('enabled'));
  ipcMain.handle(CHANNELS.desktopPetSetEnabled, async (_event, enabled) => {
    await setPetEnabled(!!enabled, 'settings');
    return settings.read('enabled');
  });
  ipcMain.handle(CHANNELS.desktopPetGetSizePercent, () => settings.read('sizePercent'));
  ipcMain.handle(CHANNELS.desktopPetSetSizePercent, (_event, percent) => {
    setPetSizePercent(Number(percent));
    return settings.read('sizePercent');
  });
  ipcMain.handle(CHANNELS.desktopPetGetActivityWidth, () => settings.read('activityWidth'));
  ipcMain.handle(CHANNELS.desktopPetSetActivityWidth, (_event, width) => {
    setActivityWidth(Number(width));
    return settings.read('activityWidth');
  });
  ipcMain.handle(CHANNELS.desktopPetGetLookSensitivity, () => settings.read('lookSensitivity'));
  ipcMain.handle(CHANNELS.desktopPetSetLookSensitivity, (_event, mode) => setLookSensitivity(String(mode)));
  ipcMain.handle(CHANNELS.desktopPetGetCatalog, () => catalog.getCatalog());
  ipcMain.handle(CHANNELS.desktopPetSetActivePet, (_event, petId) => setActivePet(String(petId)));
  ipcMain.handle(CHANNELS.openWorkbench, () => { openWorkbench(); return true; });

  ipcMain.handle(CHANNELS.desktopPetAction, (event, payload = {}) => {
    const senderId = event.sender.id;
    const surface = findSurfaceBySender(senderId);
    if (!surface) throw new Error('Desktop Pet renderer 不可用。');

    switch (payload.action) {
      case 'ready': {
        if (!surface.markReady(senderId)) throw new Error('Desktop Pet renderer 不可用。');
        logger.info(`桌宠 #${surface.index + 1} 已就绪（${surface.surfaceId}）`);
        publishPresentationState();
        return true;
      }
      case 'openWorkbench':
        openWorkbench();
        return true;
      case 'contextMenu': {
        if (surface.dragOrigin) surface.settleDrag(senderId);
        return surface.showContextMenu(senderId, buildMenuItems(surface));
      }
      case 'startVoice':
        simulateVoiceSession();
        return true;
      case 'toggleActivity':
        activitySurface.setCollapsed(!activitySurface.collapsed);
        if (!activitySurface.collapsed) activitySurface.show();
        publishActivityState();
        return true;
      case 'dragStart': {
        const ok = surface.startDrag(senderId, Number(payload.screenX), Number(payload.screenY));
        if (ok) {
          updatePetState({ placement: 'detached' });
          activitySurface.setDragging(true);
        }
        return ok;
      }
      case 'dragMove':
        return surface.moveDrag(senderId, Number(payload.screenX), Number(payload.screenY));
      case 'dragEnd': {
        const ok = surface.settleDrag(senderId);
        activitySurface.setDragging(false);
        activitySurface.setAnchor(petSurfaces[0]?.getBounds());
        publishActivityState();
        return ok;
      }
      case 'hide':
        hideOneSurface(surface);
        return true;
      default:
        return false;
    }
  });

  ipcMain.handle(CHANNELS.companionActivityBootstrap, () => publishActivityState());
  ipcMain.handle(CHANNELS.companionActivityAction, (event, payload = {}) => {
    switch (payload.action) {
      case 'ready':
        return activitySurface.markReady(event.sender.id);
      case 'toggleCollapsed':
        activitySurface.setCollapsed(!activitySurface.collapsed);
        publishActivityState();
        return true;
      case 'stop':
        activity.stopDemo();
        activity.clear();
        publishPresentationState();
        return true;
      default:
        return false;
    }
  });
}

// ---------------------------------------------------------------- 生命周期

function quitApp() {
  globalShortcut.unregisterAll();
  for (const surface of petSurfaces) surface.close();
  activitySurface?.close();
  if (workbenchWindow && !workbenchWindow.isDestroyed()) workbenchWindow.destroy();
  app.quit();
}

function init() {
  registerAppProtocol();
  settings = new SettingsStore(path.join(app.getPath('userData'), 'cladis-settings.json'));
  if (LOOK_FROM_ARGV && LOOK_FROM_ARGV !== settings.read('lookSensitivity')) {
    settings.write('lookSensitivity', LOOK_FROM_ARGV);
  }
  catalog = new PetCatalog({
    catalogPath: path.join(PETS_DIR, 'catalog.json'),
    petsDir: PETS_DIR,
    getActivePetId: () => settings.read('activePetId') ?? PET_ID_KLEIDIS,
    setActivePetId: (petId) => settings.write('activePetId', petId),
  });
  activity = new SessionActivitySource({ onChange: () => publishPresentationState() });

  createActivitySurface();
  createPetSurfaces();
  registerIpc();
  registerShortcuts();

  const clampAll = () => {
    for (const surface of petSurfaces) surface.clampToCurrentDisplay();
  };
  screen.on('display-metrics-changed', clampAll);
  screen.on('display-removed', clampAll);
  screen.on('display-added', clampAll);

  if (settings.read('enabled')) {
    showPet().catch((error) => logger.warn(`桌宠启动失败: ${error.message}`));
  }

  logger.info(`cladis 已启动：同屏 ${PET_COUNT} 只桌宠（可用 --pets N 调整，1–${MAX_PET_INSTANCES}）`);
  logger.info(`注视灵敏度: ${settings.read('lookSensitivity')}（--look off|calm|normal|eager 可调）`);
  logger.info('右键宠物或按 Ctrl+Alt+W 打开工作台');
}

// 单实例：同一用户数据目录下只运行一份（多开请用不同的 --user-data-dir）
// --cladis-quit 是启动器 --restart 用的握手参数：本进程只负责把"请退出"转达给已有实例，自己不开窗口。
const QUIT_HANDSHAKE = process.argv.includes('--cladis-quit');
diag(`QUIT_HANDSHAKE=${QUIT_HANDSHAKE}`);
if (QUIT_HANDSHAKE) {
  const acquired = app.requestSingleInstanceLock();
  diag(`handshake process: requestSingleInstanceLock=${acquired}，随即退出`);
  app.quit();
} else if (!app.requestSingleInstanceLock()) {
  diag('拿不到单实例锁：本次启动将退出，参数已转交给已有实例');
  app.quit();
} else {
  diag('拿到单实例锁，成为主实例');
  app.on('second-instance', (_event, argv) => {
    diag(`收到 second-instance，argv=${JSON.stringify(argv)}`);
    if (Array.isArray(argv) && argv.includes('--cladis-quit')) {
      logger.info('收到 --cladis-quit：退出已有实例，交给启动器重新拉起');
      diag('收到 quit 握手，开始退出');
      // 桌宠窗口带 alwaysOnTop / transparent / 无边框等特性，只靠 app.quit() 有时会卡在清理阶段
      // （实测 12 只时会超过 2.5 秒都退不干净，导致新实例拿不到单实例锁）。
      // 先正常关窗，再用 app.exit(0) 兜底，保证锁能及时释放。
      for (const surface of petSurfaces) {
        try {
          surface.close();
        } catch {
          /* 关窗失败也要走到下面的兜底 */
        }
      }
      app.quit();
      setTimeout(() => {
        diag('quit 未在 1.2s 内完成，改用 app.exit(0)');
        app.exit(0);
      }, 1200);
      return;
    }
    if (settings?.read('enabled') === false) setPetEnabled(true, 'second_instance').catch(() => {});
    petSurfaces[0]?.focusPet();
  });

  app.whenReady().then(init);

  app.on('window-all-closed', () => {
    // 桌宠窗口被关闭不应退出应用
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
}

module.exports = { CHANNELS, PET_COUNT };
