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
const { InputActivityMonitor, INPUT_PHASE_IDLE } = require('./input-monitor');
const {
  VOICE_RESUME_DELAY_MS,
  PET_ID_KLEIDIS,
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  SURFACE_DESKTOP_PET,
  SURFACE_DESKTOP_PET_ACTIVITY,
  petSurfaceId,
  LOOK_PROFILES,
  LOOK_PROFILE_MENU,
  LOOK_SENSITIVITY_DEFAULT,
  isValidLookSensitivity,
  lookProfileFor,
  SIZE_PERCENT_DEFAULT,
  SIZE_PERCENT_PRESETS,
  ROTATION_STEPS,
  FLIP_MODES,
  isValidFlip,
  ACCESSORIES,
  RANDOM_ACCESSORIES,
  accessoryFor,
  isValidAccessory,
  isValidRotation,
  MANUAL_PHASES,
  isValidManualPhase,
  manualPhaseById,
  NEIGHBOR_DISTANCE_PX,
  NEIGHBOR_POLL_MS,
  INTERACTION_DURATION_MS,
  INTERACTION_INTERVAL_MS,
  INTERACTION_TICK_MS,
  INTERACTION_EMOTES,
  CHATTER_LINES,
  CHATTER_DURATION_MS,
  CHATTER_INTERVAL_MS,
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

/** 数量不设上限，只要求至少 1 只；启动后还能随时右键「复制这只宠物」继续加 */
const clampPetCount = (value) => Math.max(1, Math.floor(value));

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
/** 桌宠实例集合 —— 启动时建 PET_COUNT 只，之后可以随时复制/移除 */
const petSurfaces = [];
let activitySurface;
let workbenchWindow = null;
/** 输入感知（键盘 → 运行中 / 点击 → 回顾 / 空闲 5 分钟 → 等待确认） */
let inputMonitor = null;
/** 邻居关系：surfaceId → [{ side, distance, otherId }]，每 NEIGHBOR_POLL_MS 重算 */
const neighborMap = new Map();
let neighborTimer = null;
/** 正在播放的互动：surfaceId → { id, emoji, side, peerId, expiresAt, look } */
const interactionFeed = new Map();
let interactionSeq = 0;
let nextInteractionAt = 0;
let interactionTimer = null;

/**
 * 气泡闲聊：没活干的时候隔一阵子在气泡里冒一句小话，停留 30 秒。
 * 它不参与会话状态的推导（不会把 phase 带偏），只是气泡窗里多出来的一段文字；
 * 一旦真的有会话活动进来就先安静，别跟正经进度抢位置。
 */
const chatter = {
  text: null,
  expiresAt: 0,
  timer: null,
  gapTimer: null,

  get active() {
    return this.text !== null && Date.now() < this.expiresAt;
  },

  /** 排下一次开口（每次都是 60–180 秒之间的随机点） */
  schedule() {
    this.clearGap();
    if (settings.read('chatterEnabled') === false) return;
    const [min, max] = CHATTER_INTERVAL_MS;
    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      this.say();
      this.schedule();
    }, min + Math.random() * (max - min));
  },

  say() {
    // 有真实会话活动时不插嘴
    if (activity.snapshot().length > 0) return;
    this.text = CHATTER_LINES[Math.floor(Math.random() * CHATTER_LINES.length)];
    this.expiresAt = Date.now() + CHATTER_DURATION_MS;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.text = null;
      this.expiresAt = 0;
      publishActivityState();
    }, CHATTER_DURATION_MS);
    publishActivityState();
  },

  stop() {
    this.clearGap();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.text = null;
    this.expiresAt = 0;
  },

  clearGap() {
    if (this.gapTimer) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
    }
  },
};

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

/** 每只宠物自己的配置（品种 / 大小 / 旋转 / 饰品），存在 settings.pets[surfaceId] */
const petConfigOf = (surface) => settings.readPetConfig(surface.surfaceId);

/** 分配一个新的 surfaceId：第一只沿用上游的 "desktop-pet"，其后依次 -2 / -3 … */
function nextSurfaceId() {
  if (!petSurfaces.some((surface) => surface.surfaceId === SURFACE_DESKTOP_PET)) return SURFACE_DESKTOP_PET;
  let n = 2;
  while (petSurfaces.some((surface) => surface.surfaceId === `${SURFACE_DESKTOP_PET}-${n}`)) n += 1;
  return `${SURFACE_DESKTOP_PET}-${n}`;
}

/** 当前这只宠物与谁挨在一起（≤ NEIGHBOR_DISTANCE_PX） */
function neighborInfoFor(surface) {
  return neighborMap.get(surface.surfaceId) ?? [];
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
    sizePercent: SIZE_PERCENT_DEFAULT,
    // 注视灵敏度：渲染器据此决定 look 追踪的触发范围与去抖次数
    lookProfile: lookProfileFor(settings.read('lookSensitivity')),
  });
}

/**
 * 某一只宠物完整的 state：公共部分 + 它自己的品种/大小/旋转/饰品 + 邻居 + 输入相位。
 * 从「全局一份」改成「每只一份」是为了支持单只调大小、单只旋转、复制同款。
 */
function presentationStateFor(surface) {
  const config = petConfigOf(surface);
  return {
    ...currentPresentationState(),
    sizePercent: config.sizePercent,
    rotation: config.rotation,
    flip: config.flip,
    // 直接把饰品的 emoji 与定位一并下发，渲染器不用再维护一份表
    accessory: accessoryFor(config.accessory),
    /** 'auto' 时由渲染器自己决定什么时候冒出来；'none' 就是不戴 */
    accessoryMode: config.accessory,
    /** 「随机出现」模式挑饰品用的池子 */
    accessoryPool: RANDOM_ACCESSORIES,
    /** 'auto' = 跟随实际状态；否则把手动钉住的那个 motion 交给渲染器 */
    manualPhase: config.manualPhase,
    petId: config.petId,
    toolbarVisible: settings.read('toolbarVisible') === true,
    inputPhase: inputMonitor ? inputMonitor.phase : INPUT_PHASE_IDLE,
    neighbors: neighborInfoFor(surface),
    /** 正在和邻居一起播的互动；null 表示没有 */
    interaction: interactionFeed.get(surface.surfaceId) ?? null,
    petIndex: petSurfaces.indexOf(surface),
    petCount: petSurfaces.length,
    petSurfaceId: surface.surfaceId,
  };
}

function publishPresentationState() {
  for (const surface of petSurfaces) {
    surface.sendToRenderer(CHANNELS.desktopPetState, presentationStateFor(surface));
  }
  publishActivityState();
  return currentPresentationState();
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
  const chatterText = chatter.active ? chatter.text : null;
  const state = {
    items: items.map((item) => ({
      sessionId: item.sessionId,
      title: item.title ?? '',
      detail: item.detail ?? '',
      status: item.status,
      canReply: false,
    })),
    /** 随机闲聊的内容；null 表示当前不说话 */
    chatter: chatterText,
    collapsed: activitySurface.collapsed,
    locale: app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en',
    width: settings.read('activityWidth'),
    updatedAt: new Date().toISOString(),
  };
  activitySurface.setWidth(state.width);
  // 没有会话活动、但有闲聊时，气泡也得露出来
  activitySurface.setCollapsed(state.collapsed || (items.length === 0 && !chatterText));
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

/**
 * 建一只桌宠。启动时按 PET_COUNT 建一批，之后右键「复制这只宠物」还会继续调用它。
 *   config      —— 初始的 { petId, sizePercent, rotation, accessory }
 *   startBounds —— 初始位置（复制出来的那只摆在源宠物旁边）
 */
function createPetSurface({ surfaceId, config, startBounds } = {}) {
  const id = surfaceId ?? nextSurfaceId();
  if (config) settings.writePetConfig(id, config);
  if (startBounds) settings.write(`bounds:${id}`, startBounds);

  let surface;
  surface = new PetSurfaceController({
    surfaceId: id,
    index: petSurfaces.length,
    preloadPath: PRELOAD,
    rendererUrl: rendererUrl('index.html', { surface: id, index: String(petSurfaces.length) }),
    getConfig: () => settings.readPetConfig(id),
    getStoredPosition: () => settings.read(`bounds:${id}`),
    onStorePosition: (position) => {
      // 上游把 bounds 存在内存里；这里落盘以便重启后仍在原位置，故做 8px 级去抖
      const key = `bounds:${id}`;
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
      const resized = geometry.withSize(bounds, settings.readPetConfig(id).sizePercent);
      if (resized.width !== bounds.width || resized.height !== bounds.height) {
        surface.setBounds(resized);
      }
      if (petSurfaces[0] === surface) activitySurface.setAnchor(surface.getBounds());
    },
    onMenuAction: (actionId) => handleMenuAction(actionId, surface),
    startBounds,
    logger,
  });
  petSurfaces.push(surface);
  return surface;
}

/** 启动时的批量创建：按 --pets N 建好，位置沿用各自的历史记录 */
function createInitialPetSurfaces() {
  for (let index = 0; index < PET_COUNT; index += 1) {
    createPetSurface({ surfaceId: petSurfaceId(index) });
  }
}

/** 复制一只：品种 / 大小 / 旋转 / 饰品全部照抄，摆在源宠物旁边 */
function duplicatePetSurface(source) {
  const config = petConfigOf(source);
  const sourceBounds = source.getBounds();
  const size = geometry.sizeFor(config.sizePercent);
  const workArea = sourceBounds ? geometry.workAreaFor(screen, sourceBounds) : screen.getPrimaryDisplay().workArea;
  const gap = 12;
  let x = (sourceBounds?.x ?? workArea.x) + size.width + gap;
  // 右边放不下就改放左边
  if (x + size.width > workArea.x + workArea.width) x = (sourceBounds?.x ?? workArea.x) - size.width - gap;
  const startBounds = geometry.clampToWorkArea(
    { x: Math.round(x), y: sourceBounds?.y ?? workArea.y, ...size },
    workArea
  );

  const surface = createPetSurface({ config, startBounds });
  logger.info(`已复制桌宠 ${source.surfaceId} → ${surface.surfaceId}（共 ${petSurfaces.length} 只）`);
  if (petState.intentVisible) {
    surface.show().catch((error) => logger.warn(`复制出的桌宠启动失败: ${error.message}`));
  }
  publishPresentationState();
  return surface;
}

/** 移除一只：关窗 + 忘掉它的专属配置 */
function removePetSurface(surface) {
  const index = petSurfaces.indexOf(surface);
  if (index < 0) return false;
  petSurfaces.splice(index, 1);
  neighborMap.delete(surface.surfaceId);
  interactionFeed.delete(surface.surfaceId);
  surface.close();
  settings.removePetConfig(surface.surfaceId);
  logger.info(`已移除桌宠 ${surface.surfaceId}（还剩 ${petSurfaces.length} 只）`);
  if (petSurfaces.length === 0) {
    updatePetState({ intentVisible: false, visibility: 'closed', suspendedByVoice: false });
    activitySurface.hide();
    activitySurface.setSuspended(true);
  } else {
    // 气泡是挂在第 0 只身上的，换人了要重新对锚
    activitySurface.setAnchor(petSurfaces[0].getBounds());
  }
  publishPresentationState();
  return true;
}

// ---------------------------------------------------------------- 邻居互动

/**
 * 每 NEIGHBOR_POLL_MS 重算一次「谁和谁挨在一起」（矩形间最短距离 ≤ NEIGHBOR_DISTANCE_PX）。
 * 只有邻居集合真的变了才广播 —— 否则每 600ms 一次全量推送太吵。
 */
function startNeighborTracking() {
  if (neighborTimer) return;
  neighborTimer = setInterval(computeNeighbors, NEIGHBOR_POLL_MS);
  nextInteractionAt = Date.now() + randomDelay(INTERACTION_INTERVAL_MS);
  interactionTimer = setInterval(interactionTick, INTERACTION_TICK_MS);
}

function randomDelay([min, max]) {
  return min + Math.random() * (max - min);
}

/**
 * 互动由**主进程**统一发牌：同一时刻给配对的两只发同一个事件（同一个 emoji、同一个 id），
 * 它们才会一起转头对视、再一起冒出同一个符号。各只自己随机的话就会错拍。
 */
function interactionTick() {
  const now = Date.now();
  let changed = false;
  for (const [surfaceId, entry] of interactionFeed) {
    if (entry.expiresAt <= now) {
      interactionFeed.delete(surfaceId);
      changed = true;
    }
  }
  if (now >= nextInteractionAt) {
    nextInteractionAt = now + randomDelay(INTERACTION_INTERVAL_MS);
    if (emitInteractions()) changed = true;
  }
  if (changed) publishPresentationState();
}

function emitInteractions() {
  const pairs = new Set();
  for (const [selfId, list] of neighborMap) {
    for (const entry of list) {
      pairs.add([selfId, entry.otherId].sort().join('\u0000'));
    }
  }
  if (pairs.size === 0) return false;

  let emitted = false;
  for (const key of pairs) {
    const [a, b] = key.split('\u0000');
    if (!petSurfaces.some((s) => s.surfaceId === a) || !petSurfaces.some((s) => s.surfaceId === b)) continue;
    const emoji = INTERACTION_EMOTES[Math.floor(Math.random() * INTERACTION_EMOTES.length)];
    const id = (interactionSeq += 1);
    const expiresAt = Date.now() + INTERACTION_DURATION_MS;
    const sideOf = (selfId, otherId) =>
      (neighborMap.get(selfId) ?? []).find((entry) => entry.otherId === otherId)?.side ?? 'right';
    interactionFeed.set(a, { id, emoji, side: sideOf(a, b), peerId: b, expiresAt, look: true });
    interactionFeed.set(b, { id, emoji, side: sideOf(b, a), peerId: a, expiresAt, look: true });
    emitted = true;
  }
  return emitted;
}

function computeNeighbors() {
  const next = new Map();
  const visible = petSurfaces.filter((surface) => surface.ready && surface.getBounds());
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i];
      const b = visible[j];
      const aBounds = a.getBounds();
      const bBounds = b.getBounds();
      const distance = geometry.rectDistance(aBounds, bBounds);
      if (distance > NEIGHBOR_DISTANCE_PX) continue;
      pushNeighbor(next, a.surfaceId, b.surfaceId, geometry.relativeSide(aBounds, bBounds), distance);
      pushNeighbor(next, b.surfaceId, a.surfaceId, geometry.relativeSide(bBounds, aBounds), distance);
    }
  }
  if (!neighborsChanged(next)) return;
  neighborMap.clear();
  for (const [key, value] of next) neighborMap.set(key, value);
  publishPresentationState();
}

function pushNeighbor(map, selfId, otherId, side, distance) {
  const entry = { otherId, side, distance: Math.round(distance) };
  const list = map.get(selfId);
  if (list) list.push(entry);
  else map.set(selfId, [entry]);
}

function neighborsChanged(next) {
  const keys = new Set([...neighborMap.keys(), ...next.keys()]);
  for (const key of keys) {
    const before = neighborMap.get(key) ?? [];
    const after = next.get(key) ?? [];
    if (before.length !== after.length) return true;
    for (let i = 0; i < before.length; i += 1) {
      if (before[i].otherId !== after[i].otherId || before[i].side !== after[i].side) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- 输入感知

function initInputMonitor() {
  inputMonitor = new InputActivityMonitor({ logger });
  inputMonitor.setOnChange(() => publishPresentationState());
  if (settings.read('inputAware') !== false) inputMonitor.start();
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

/**
 * 调整宠物大小。传 surface 就只改那一只，不传就批量改全部（10% ~ 150%）。
 * 批量改的时候顺手把它记成「以后新增宠物的默认大小」。
 */
function setPetSizePercent(percent, surface = null) {
  if (!isValidSizePercent(percent)) throw new Error('Desktop Pet 尺寸值无效。');
  const targets = surface ? [surface] : [...petSurfaces];
  for (const target of targets) {
    settings.writePetConfig(target.surfaceId, { sizePercent: percent });
    target.resizeFor(percent);
  }
  if (!surface) settings.write('sizePercent', percent);
  publishPresentationState();
}

/**
 * 旋转：0° / 90° / 180° / 270°。传 surface 只转那一只，不传就全部。
 * 旋转和翻转在菜单里是同一组互斥选项，所以这里顺手把翻转清掉。
 */
function setPetRotation(degrees, surface = null) {
  if (!isValidRotation(degrees)) throw new Error('旋转角度无效。');
  const targets = surface ? [surface] : [...petSurfaces];
  if (surface && !petSurfaces.includes(surface)) return;
  for (const target of targets) settings.writePetConfig(target.surfaceId, { rotation: Number(degrees), flip: 'none' });
  publishPresentationState();
  logger.info(`${surface ? `桌宠 ${surface.surfaceId}` : '全部桌宠'} 旋转 ${Number(degrees)}°`);
}

/** 水平 / 垂直翻转。同样互斥于旋转角度 */
function setPetFlip(mode, surface = null) {
  if (!isValidFlip(mode)) throw new Error('翻转取值无效。');
  const targets = surface ? [surface] : [...petSurfaces];
  if (surface && !petSurfaces.includes(surface)) return;
  for (const target of targets) settings.writePetConfig(target.surfaceId, { rotation: 0, flip: mode });
  publishPresentationState();
  logger.info(`${surface ? `桌宠 ${surface.surfaceId}` : '全部桌宠'} ${mode === 'horizontal' ? '水平' : '垂直'}翻转`);
}

/** 给宠物挂上/摘掉小饰品（'auto' = 随机出现，'none' = 不戴）。不传 surface 就是全部 */
function setPetAccessory(accessoryId, surface = null) {
  if (!isValidAccessory(accessoryId)) throw new Error('饰品取值无效。');
  const targets = surface ? [surface] : [...petSurfaces];
  if (surface && !petSurfaces.includes(surface)) return;
  for (const target of targets) settings.writePetConfig(target.surfaceId, { accessory: accessoryId });
  publishPresentationState();
}

/** 手动钉住宠物的状态（'auto' = 跟随实际会话 / 键鼠活动）。不传 surface 就是全部 */
function setPetPhase(phaseId, surface = null) {
  if (!isValidManualPhase(phaseId)) throw new Error('状态取值无效。');
  const targets = surface ? [surface] : [...petSurfaces];
  if (surface && !petSurfaces.includes(surface)) return;
  for (const target of targets) settings.writePetConfig(target.surfaceId, { manualPhase: phaseId });
  publishPresentationState();
  logger.info(`${surface ? `桌宠 ${surface.surfaceId}` : '全部桌宠'} 状态 → ${manualPhaseById(phaseId).label}`);
}

/** 给某一只换品种 */
function setPetSpecies(petId, surface) {
  if (!surface || !petSurfaces.includes(surface)) return setActivePet(petId);
  const appearance = catalog.getAppearanceFor(petId);
  settings.writePetConfig(surface.surfaceId, { petId: appearance.petId });
  surface.supportsLookTracking = appearance.supportsLookTracking;
  surface.sendToRenderer(CHANNELS.desktopPetAppearanceChanged, appearance);
  broadcastCatalog();
  publishPresentationState();
  logger.info(`桌宠 ${surface.surfaceId} 换成 ${petId}`);
  return catalog.getCatalog();
}

/** 把最新的宠物目录广播给所有窗口（工作台、气泡也各有一份） */
function broadcastCatalog() {
  const next = catalog.getCatalog();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CHANNELS.desktopPetCatalogChanged, next);
  }
  return next;
}

function setActivityWidth(width) {
  if (!isValidActivityWidth(width)) throw new Error('Desktop Pet 气泡宽度无效。');
  settings.write('activityWidth', width);
  activitySurface.setWidth(width);
  publishActivityState();
}

/** 注视灵敏度：off / calm / normal / eager / wide / huge */
function setLookSensitivity(mode) {
  if (!isValidLookSensitivity(mode)) throw new Error('注视灵敏度取值无效。');
  settings.write('lookSensitivity', mode);
  publishPresentationState();
  logger.info(`注视灵敏度: ${mode}`);
  return mode;
}

/** 全局默认宠物（工作台切换用；也会成为之后新增宠物的品种） */
function setActivePet(petId) {
  const next = catalog.setActivePet(petId);
  broadcastPet(CHANNELS.desktopPetAppearanceChanged, catalog.getActiveAppearance());
  broadcastCatalog();
  publishActivityState();
  logger.info(`当前宠物: ${petId}`);
  return next;
}

// ---------------------------------------------------------------- 菜单与快捷键

function handleMenuAction(actionId, surface) {
  if (typeof actionId !== 'string') return;
  // 菜单项 id 的前缀直接决定作用范围：带 :all: 的是「全部」，否则只作用于点开菜单的那一只
  const scope = (prefix) => (actionId.startsWith(`${prefix}:all:`) ? { value: actionId.slice(prefix.length + 5), target: null } : null);
  const rest = (prefix) => actionId.slice(prefix.length + 1);

  let scoped;
  if ((scoped = scope('size')) !== null) return setPetSizePercent(Number(scoped.value));
  if (actionId.startsWith('size:')) return setPetSizePercent(Number(rest('size')), surface);

  if ((scoped = scope('accessory')) !== null) return setPetAccessory(scoped.value, null);
  if (actionId.startsWith('accessory:')) return setPetAccessory(rest('accessory'), surface);

  if ((scoped = scope('rotate')) !== null) {
    if (scoped.value === 'flip-h' || scoped.value === 'flip-v') return setPetFlip(scoped.value === 'flip-h' ? 'horizontal' : 'vertical', null);
    return setPetRotation(Number(scoped.value), null);
  }
  if (actionId.startsWith('rotate:')) {
    const value = rest('rotate');
    if (value === 'flip-h' || value === 'flip-v') return setPetFlip(value === 'flip-h' ? 'horizontal' : 'vertical', surface);
    return setPetRotation(Number(value), surface);
  }

  if ((scoped = scope('phase')) !== null) return setPetPhase(scoped.value, null);
  if (actionId.startsWith('phase:')) return setPetPhase(rest('phase'), surface);

  if (actionId.startsWith('pet:')) return setPetSpecies(rest('pet'), surface);
  if (actionId.startsWith('width:')) return setActivityWidth(Number(rest('width')));
  if (actionId.startsWith('look:')) return setLookSensitivity(rest('look'));

  switch (actionId) {
    case 'openWorkbench':
      openWorkbench();
      break;
    case 'duplicate':
      if (surface) duplicatePetSurface(surface);
      break;
    case 'remove':
      if (surface) removePetSurface(surface);
      else setPetEnabled(false, 'pet_surface').catch(() => {});
      break;
    case 'toggleToolbar': {
      const next = !(settings.read('toolbarVisible') === true);
      settings.write('toolbarVisible', next);
      publishPresentationState();
      break;
    }
    case 'toggleInputAware': {
      const next = !(settings.read('inputAware') !== false);
      settings.write('inputAware', next);
      inputMonitor?.setEnabled(next);
      publishPresentationState();
      logger.info(`键鼠活动感应: ${next ? '开启' : '关闭'}`);
      break;
    }
    case 'toggleChatter': {
      const next = !(settings.read('chatterEnabled') !== false);
      settings.write('chatterEnabled', next);
      if (!next) chatter.stop();
      else chatter.schedule();
      publishActivityState();
      logger.info(`气泡随机闲聊: ${next ? '开启' : '关闭'}`);
      break;
    }
    case 'demoSession':
      chatter.stop();
      activity.startDemo({});
      publishPresentationState();
      break;
    case 'demoFail':
      chatter.stop();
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
      break;
  }
}

// ---------------------------------------------------------------- 菜单构造

/** 尺寸子菜单：按 SIZE_PERCENT_PRESETS 列出的档位（10 / 20 / 50 / 90 / 100 / 150） */
function buildSizeMenuItems({ prefix, current }) {
  return SIZE_PERCENT_PRESETS.map((pct) => ({
    id: `${prefix}:${pct}`,
    label: pct === SIZE_PERCENT_DEFAULT ? `大小 ${pct}%（默认）` : `大小 ${pct}%`,
    checked: current === pct,
  }));
}

function buildAccessoryMenuItems({ prefix, current }) {
  return ACCESSORIES.map((accessory) => ({
    id: `${prefix}:${accessory.id}`,
    label: accessory.emoji ? `${accessory.emoji} ${accessory.label}` : accessory.label,
    checked: current === accessory.id,
  }));
}

/** 旋转角度与水平/垂直翻转合成一组互斥选项（选了一个，另一个自动归零） */
function buildRotationMenuItems({ prefix, currentRotation, currentFlip }) {
  const items = ROTATION_STEPS.map((deg) => ({
    id: `${prefix}:${deg}`,
    label: deg === 0 ? '不旋转' : `旋转 ${deg}°`,
    checked: currentFlip === 'none' && currentRotation === deg,
  }));
  items.push({ type: 'separator' });
  for (const mode of FLIP_MODES) {
    if (mode.id === 'none') continue; // 「不旋转」已经代表不翻转了
    items.push({
      id: `${prefix}:flip-${mode.id === 'horizontal' ? 'h' : 'v'}`,
      label: mode.label,
      checked: currentFlip === mode.id,
    });
  }
  return items;
}

function buildPhaseMenuItems({ prefix, current }) {
  return MANUAL_PHASES.map((phase) => ({
    id: `${prefix}:${phase.id}`,
    label: phase.label,
    checked: current === phase.id,
  }));
}

function buildSpeciesMenuItems({ prefix, current }) {
  return catalog.getCatalog().pets.map((pet) => ({
    id: `${prefix}:${pet.petId}`,
    label: `${pet.displayName}${pet.displayNameEn && pet.displayNameEn !== pet.displayName ? `（${pet.displayNameEn}）` : ''}`,
    checked: current === pet.petId,
  }));
}

function buildMenuItems(surface) {
  const catalogState = catalog.getCatalog();
  const config = surface ? petConfigOf(surface) : null;
  const items = [];

  if (surface) {
    items.push({ label: `第 ${petSurfaces.indexOf(surface) + 1} 只 · 共 ${petSurfaces.length} 只`, enabled: false });
    items.push({ type: 'separator' });
  }

  items.push({ id: 'openWorkbench', label: '打开宠物工作台…' });
  items.push({ type: 'separator' });

  // ---- 单只：只作用于点开菜单的这一只
  if (surface) {
    items.push({
      label: '单只',
      submenu: [
        { label: '尺寸', submenu: buildSizeMenuItems({ prefix: 'size', current: config.sizePercent }) },
        { label: '饰品', submenu: buildAccessoryMenuItems({ prefix: 'accessory', current: config.accessory }) },
        { label: '旋转 / 翻转', submenu: buildRotationMenuItems({ prefix: 'rotate', currentRotation: config.rotation, currentFlip: config.flip }) },
        { label: '状态', submenu: buildPhaseMenuItems({ prefix: 'phase', current: config.manualPhase }) },
        { label: '品种', submenu: buildSpeciesMenuItems({ prefix: 'pet', current: config.petId }) },
        { type: 'separator' },
        { id: 'duplicate', label: '复制这只（同款）' },
        { id: 'hideOne', label: '隐藏这只' },
        { id: 'remove', label: '移除这只' },
      ],
    });
  }

  // ---- 全部：作用于屏幕上所有宠物
  items.push({
    label: '全部',
    submenu: [
      { label: '尺寸', submenu: buildSizeMenuItems({ prefix: 'size:all', current: null }) },
      { label: '饰品', submenu: buildAccessoryMenuItems({ prefix: 'accessory:all', current: null }) },
      { label: '旋转 / 翻转', submenu: buildRotationMenuItems({ prefix: 'rotate:all', currentRotation: null, currentFlip: null }) },
      { label: '状态', submenu: buildPhaseMenuItems({ prefix: 'phase:all', current: null }) },
      { type: 'separator' },
      { id: 'hide', label: '隐藏全部' },
    ],
  });

  items.push({ type: 'separator' });
  items.push({
    label: '气泡宽度',
    submenu: [240, 280, 320, 400, 480].map((width) => ({
      id: `width:${width}`,
      label: `${width}px`,
      checked: settings.read('activityWidth') === width,
    })),
  });
  items.push({
    label: `注视追踪（${LOOK_PROFILES[settings.read('lookSensitivity')]?.enabled === false ? '已关闭' : '已开启'}）`,
    submenu: LOOK_PROFILE_MENU.map((profile) => ({
      id: `look:${profile.id}`,
      label: profile.label,
      checked: settings.read('lookSensitivity') === profile.id,
    })),
  });

  items.push({ type: 'separator' });
  items.push({ id: 'toggleToolbar', label: '显示宠物浮动工具栏', checked: settings.read('toolbarVisible') === true });
  items.push({ id: 'toggleInputAware', label: '键鼠活动感应（键盘→运行中 / 点击→回顾 / 空闲→等待确认）', checked: settings.read('inputAware') !== false });
  items.push({ id: 'toggleChatter', label: '气泡随机说点什么', checked: settings.read('chatterEnabled') !== false });

  items.push({ type: 'separator' });
  items.push({ id: 'demoSession', label: '演示：模拟一次会话流程' });
  items.push({ id: 'demoFail', label: '演示：模拟失败会话' });
  items.push({ id: 'expandActivity', label: '展开 / 收起会话气泡' });
  items.push({ id: 'clearActivity', label: '清除会话活动' });

  items.push({ type: 'separator' });
  items.push({ id: 'quit', label: '退出 cladis' });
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
    return surface ? presentationStateFor(surface) : currentPresentationState();
  });

  ipcMain.handle(CHANNELS.desktopPetAppearanceGet, (event) => {
    const surface = findSurfaceBySender(event.sender.id);
    // 每只宠物可以是不同的品种；工作台那边没有 surface，取全局默认
    const petId = surface ? petConfigOf(surface).petId : catalog.getCatalog().activePetId;
    const appearance = catalog.getAppearanceFor(petId);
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
        logger.info(`桌宠 #${petSurfaces.indexOf(surface) + 1} 已就绪（${surface.surfaceId}）`);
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
  inputMonitor?.stop();
  chatter.stop();
  if (neighborTimer) {
    clearInterval(neighborTimer);
    neighborTimer = null;
  }
  if (interactionTimer) {
    clearInterval(interactionTimer);
    interactionTimer = null;
  }
  interactionFeed.clear();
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
  createInitialPetSurfaces();
  registerIpc();
  registerShortcuts();
  initInputMonitor();
  startNeighborTracking();

  diag(
    `init 完成：PET_COUNT=${PET_COUNT} 实例=${petSurfaces.length} ` +
      `ids=${petSurfaces.map((surface) => surface.surfaceId).join(',')} ` +
      `enabled=${settings.read('enabled')}`
  );

  // 排查用：把右键菜单真正交给 Electron 的模板结构写进诊断日志（--dump-menu）
  if (process.argv.includes('--dump-menu')) {
    try {
      const template = petSurfaces[0].toTemplate(buildMenuItems(petSurfaces[0]));
      diag(`MENU_DUMP ${JSON.stringify(template)}`);
    } catch (error) {
      diag(`MENU_DUMP 失败：${error.message}`);
    }
  }

  const clampAll = () => {
    for (const surface of petSurfaces) surface.clampToCurrentDisplay();
  };
  screen.on('display-metrics-changed', clampAll);
  screen.on('display-removed', clampAll);
  screen.on('display-added', clampAll);

  if (settings.read('enabled')) {
    showPet().catch((error) => logger.warn(`桌宠启动失败: ${error.message}`));
  }
  chatter.schedule();

  logger.info(`cladis 已启动：同屏 ${PET_COUNT} 只桌宠（--pets N 可调，数量不设上限；右键「单只 → 复制这只」可以继续加）`);
  logger.info(`注视灵敏度: ${settings.read('lookSensitivity')}（--look off|calm|normal|eager|wide|huge 可调）`);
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
