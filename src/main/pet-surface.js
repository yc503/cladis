'use strict';
/**
 * 桌宠 surface 控制器 —— 对应上游 app.asar::out/main/electronMain.js 的
 *   dmr 类（petSurfaceController，@5925544）
 *   浮动 Surface 平台适配器 create()（@1618950）
 *   以及 CompanionOverlayMainService 中的几何/指针/拖拽逻辑（@5930xxx~5942xxx）
 *
 * 窗口创建参数与上游逐项一致（含 backgroundThrottling:false —— 保证失焦时动画不掉帧）。
 */
const { BrowserWindow, screen, Menu } = require('electron');
const path = require('node:path');
const {
  SURFACE_DESKTOP_PET,
  POINTER_SAMPLE_INTERVAL_MS,
  PET_READY_TIMEOUT_MS,
  PET_RECOVERY_BACKOFF_MS,
  PET_RECOVERY_RESET_MS,
  PET_KEEP_CLEAN_INTERVAL_MS,
} = require('./constants');
const geometry = require('./geometry');

class PetSurfaceController {
  constructor({ surfaceId, index = 0, preloadPath, rendererUrl, getConfig, getStoredPosition, onStorePosition, onVisibilityChange, onPointerSample, onBoundsChanged, onMenuAction, startBounds, logger }) {
    this.surfaceId = surfaceId;
    this.index = index;
    this.preloadPath = preloadPath;
    this.rendererUrl = rendererUrl;
    /** () => { petId, sizePercent, rotation, accessory } —— 每只宠物独立 */
    this.getConfig = getConfig;
    this.getStoredPosition = getStoredPosition;
    this.onStorePosition = onStorePosition;
    this.onVisibilityChange = onVisibilityChange;
    this.onPointerSample = onPointerSample;
    this.onBoundsChanged = onBoundsChanged;
    this.onMenuAction = onMenuAction;
    this.logger = logger;
    /** 复制出来的宠物用它摆放：优先于历史位置 */
    this.startBounds = startBounds;

    this.window = null;
    this.wanted = false;
    this.suspended = false;
    this.ready = false;
    this.readyAt = undefined;
    this.readyTimer = null;
    this.recoveryTimer = null;
    this.recoveryAttempt = 0;
    this.pointerTimer = null;
    this.cleanTimer = null;
    this.lastPointerSample = undefined;
    this.dragOrigin = undefined;
    /** 上游由渲染器 onAppearance 回调回填；本复刻版由主进程直接维护 */
    this.supportsLookTracking = true;
  }

  /** 当前这只宠物自己的大小百分比 */
  get sizePercent() {
    return this.getConfig?.().sizePercent ?? 100;
  }

  /** 当前这只宠物自己的配置 */
  get config() {
    return this.getConfig?.() ?? { petId: 'qoduck', sizePercent: 100, rotation: 0, accessory: 'none' };
  }

  getWebContentsId() {
    if (!this.window || this.window.isDestroyed()) return undefined;
    return this.window.webContents.id;
  }

  getBounds() {
    if (!this.window || this.window.isDestroyed()) return undefined;
    return this.window.getBounds();
  }

  /** 向桌宠渲染器推送消息（上游 Fg.fromId(webContentsId).send 的等价物） */
  sendToRenderer(channel, payload) {
    const win = this.window;
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  }

  setBounds(next) {
    if (!this.window || this.window.isDestroyed()) return false;
    const normalized = geometry.normalizeBounds(next);
    if (geometry.sameBounds(this.window.getBounds(), normalized)) return true;
    this.window.setBounds(normalized);
    // 位置/尺寸变了以后强制整窗重绘：透明窗口不会自动清掉旧位置的像素，
    // 否则宠物正下方会留下一截上一帧的残影
    this.window.webContents.invalidate();
    this.onBoundsChanged?.(this.getBounds());
    return true;
  }

  /** 上游 ensureSurface：创建或恢复 surface */
  ensure() {
    if (this.window && !this.window.isDestroyed()) return this.window;

    const sizePercent = this.sizePercent;
    const stored = this.getStoredPosition();
    const size = geometry.sizeFor(sizePercent);
    const primaryArea = screen.getPrimaryDisplay().workArea;

    // 上游：首次 b2r(工作区右下角)；有历史位置时用 y$ 保留坐标、只替换尺寸
    let bounds = geometry.initialBoundsFor(this.index, sizePercent, primaryArea);
    const origin = this.startBounds ?? stored;
    if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
      bounds = geometry.clampToWorkArea({ x: origin.x, y: origin.y, ...size }, primaryArea);
    }

    const win = new BrowserWindow({
      ...bounds,
      title: 'Qoder Desktop Pet',
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: true,
      enableLargerThanScreen: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      acceptFirstMouse: true,
      alwaysOnTop: true,
      focusable: true, // 上游 petSurfaceController 传 focusable:!0
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        zoomFactor: 1,
        devTools: process.argv.includes('--dev'),
      },
    });

    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(true, process.platform === 'darwin' ? 'floating' : 'normal');
    win.webContents.setIgnoreMenuShortcuts(true);
    win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('close', (event) => {
      // 桌宠窗口由我们管理生命周期，用户不能直接关闭
      if (!this.window || this.window.isDestroyed()) return;
      event.preventDefault();
      this.onMenuAction?.('hide');
    });
    win.on('closed', () => {
      this.clearReadyTimer();
      this.window = null;
      this.ready = false;
      this.readyAt = undefined;
      this.onVisibilityChange?.(this.suspended ? 'suspended' : 'closed');
      this.scheduleRecovery();
    });
    win.on('moved', () => {
      const b = this.getBounds();
      if (b) {
        this.onStorePosition?.({ x: b.x, y: b.y });
        this.onBoundsChanged?.(b);
      }
    });

    this.window = win;
    if (this.index === 0 || process.argv.includes('--debug-bounds')) {
      const display = screen.getPrimaryDisplay();
      this.logger?.info(
        `surface ${this.surfaceId} 初始 bounds=${JSON.stringify(bounds)} 工作区=${JSON.stringify(primaryArea)} scaleFactor=${display.scaleFactor}`
      );
    }
    win.loadURL(this.rendererUrl).catch((error) => {
      this.logger?.warn(`桌宠页面加载失败: ${error.message}`);
    });

    this.clearReadyTimer();
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (!this.ready) this.logger?.warn('桌宠窗口未在超时时间内就绪');
    }, PET_READY_TIMEOUT_MS);

    return win;
  }

  async show() {
    if (!this.wanted) this.recoveryAttempt = 0;
    this.wanted = true;
    this.suspended = false;
    this.clearRecoveryTimer();
    const win = this.ensure();
    const sizePercent = this.sizePercent;
    this.setBounds(geometry.withSize(win.getBounds(), sizePercent));
    win.showInactive();
    win.webContents.invalidate();
    return win;
  }

  hide() {
    this.clearReadyTimer();
    this.stopPointerTracking();
    this.stopKeepClean();
    this.dragOrigin = undefined;
    if (this.window && !this.window.isDestroyed()) this.window.hide();
    this.onVisibilityChange?.('closed');
  }

  suspend() {
    this.suspended = true;
    this.clearRecoveryTimer();
    if (this.window && !this.window.isDestroyed()) this.window.hide();
    this.stopPointerTracking();
    this.stopKeepClean();
    this.onVisibilityChange?.('suspended');
  }

  close() {
    this.wanted = false;
    this.suspended = false;
    this.clearReadyTimer();
    this.clearRecoveryTimer();
    this.stopPointerTracking();
    this.stopKeepClean();
    this.ready = false;
    this.readyAt = undefined;
    this.dragOrigin = undefined;
    const win = this.window;
    this.window = null;
    if (win && !win.isDestroyed()) win.destroy();
  }

  markReady(webContentsId) {
    if (this.getWebContentsId() !== webContentsId || !this.wanted) return false;
    this.clearReadyTimer();
    this.ready = true;
    this.readyAt = Date.now();
    this.recoveryAttempt = 0;
    this.window.showInactive();
    // 首帧渲染完成时再刷一次整窗，消掉创建窗口时可能留下的残留
    this.window.webContents.invalidate();
    this.startPointerTracking();
    this.startKeepClean();
    this.onVisibilityChange?.('visible');
    return true;
  }

  clearReadyTimer() {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  clearRecoveryTimer() {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  /** 上游 dmr.scheduleRecovery：按 [250,1000,4000] 退避重启；60s 内稳定则重置计数 */
  scheduleRecovery() {
    if (!this.wanted || this.suspended) return;
    if (this.readyAt !== undefined && Date.now() - this.readyAt >= PET_RECOVERY_RESET_MS) {
      this.recoveryAttempt = 0;
    }
    const delay = PET_RECOVERY_BACKOFF_MS[Math.min(this.recoveryAttempt, PET_RECOVERY_BACKOFF_MS.length - 1)];
    this.recoveryAttempt += 1;
    this.clearRecoveryTimer();
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (!this.wanted || this.suspended) return;
      this.logger?.info(`正在恢复桌宠 surface（第 ${this.recoveryAttempt} 次尝试）`);
      this.show().catch((error) => this.logger?.warn(`桌宠恢复失败: ${error.message}`));
    }, delay);
  }

  resizeFor(sizePercent) {
    const bounds = this.getBounds();
    if (!bounds) return;
    this.dragOrigin = undefined;
    const resized = geometry.resizeKeepingBottom(bounds, sizePercent);
    const workArea = geometry.workAreaFor(screen, resized);
    this.setBounds(geometry.clampToWorkArea(resized, workArea));
  }

  clampToCurrentDisplay() {
    const bounds = this.getBounds();
    if (!bounds) return false;
    const sized = geometry.withSize(bounds, this.sizePercent);
    const workArea = geometry.workAreaFor(screen, sized);
    return this.setBounds(geometry.clampToWorkArea(sized, workArea));
  }

  /** 与另一个 bounds 的最短距离（像素，相交为 0）—— 用于「两只挨在一起就互动」 */
  distanceTo(otherBounds) {
    return geometry.rectDistance(this.getBounds(), otherBounds);
  }

  // ---------------------------------------------------------------- 拖拽

  startDrag(webContentsId, screenX, screenY) {
    if (this.getWebContentsId() !== webContentsId) return false;
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return false;
    const bounds = this.getBounds();
    if (!bounds) return false;
    this.dragOrigin = { screenX, screenY, bounds };
    return true;
  }

  moveDrag(webContentsId, screenX, screenY) {
    if (this.getWebContentsId() !== webContentsId) return false;
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return false;
    const origin = this.dragOrigin;
    if (!origin) return false;
    return this.setBounds({
      ...origin.bounds,
      x: Math.round(origin.bounds.x + screenX - origin.screenX),
      y: Math.round(origin.bounds.y + screenY - origin.screenY),
    });
  }

  settleDrag(webContentsId) {
    if (this.getWebContentsId() !== webContentsId) return false;
    this.dragOrigin = undefined;
    return this.clampToCurrentDisplay();
  }

  // ------------------------------------------------------- 屏幕指针采样

  /** 上游 CompanionOverlayMainService.startPointerTracking：80ms 轮询（gmr） */
  startPointerTracking() {
    if (this.pointerTimer) return;
    if (!this.supportsLookTracking) return;
    if (!this.ready) return;
    this.lastPointerSample = undefined;
    this.publishPointerSample();
    this.pointerTimer = setInterval(() => this.publishPointerSample(), POINTER_SAMPLE_INTERVAL_MS);
  }

  stopPointerTracking() {
    if (this.pointerTimer) {
      clearInterval(this.pointerTimer);
      this.pointerTimer = null;
    }
    this.lastPointerSample = undefined;
  }

  /**
   * Windows 透明窗口兜底清屏。
   * 透明窗口里"没有内容的区域"可能被合成器跳过重绘，换帧/移动后就会把上一帧的半截图像
   * 留在窗口下沿（原版 Qoder 桌宠同样结构但没有这个兜底，所以偶发）。这里每秒强制整窗
   * 重绘一次，代价极低，保证宠物下方永远不会留下残影。
   */
  startKeepClean() {
    if (this.cleanTimer) return;
    this.cleanTimer = setInterval(() => {
      const win = this.window;
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      win.webContents.invalidate();
    }, PET_KEEP_CLEAN_INTERVAL_MS);
  }

  stopKeepClean() {
    if (this.cleanTimer) {
      clearInterval(this.cleanTimer);
      this.cleanTimer = null;
    }
  }

  /** 上游 publishPointerSample：发送 { screenX, screenY, bounds }，相同值不重复发送（C2r） */
  publishPointerSample() {
    const bounds = this.getBounds();
    if (!bounds || !this.ready || !this.supportsLookTracking) return;
    const point = screen.getCursorScreenPoint();
    const sample = { screenX: point.x, screenY: point.y, bounds };
    const previous = this.lastPointerSample;
    if (
      previous &&
      previous.screenX === sample.screenX &&
      previous.screenY === sample.screenY &&
      geometry.sameBounds(previous.bounds, sample.bounds)
    ) {
      return;
    }
    this.lastPointerSample = sample;
    this.onPointerSample?.(sample);
  }

  // ------------------------------------------------------------ 右键菜单

  /**
   * 把菜单描述转成 Electron 模板（支持子菜单，顶层项带 id 的挂 onMenuAction）。
   * 保持 public 是为了配合 `--dump-menu`：那个开关会把这里的输出写进诊断日志，
   * 用来核对「右键菜单到底长什么样」，不用真的去点。
   */
  toTemplate(items) {
    return items.map((item) => {
      if (!item) return { type: 'separator' };
      if (item.type === 'separator') return { type: 'separator' };
      const template = {
        label: item.label,
        type: item.type ?? 'normal',
        enabled: item.enabled !== false,
      };
      if (Array.isArray(item.submenu)) {
        template.submenu = this.toTemplate(item.submenu);
      } else {
        if (item.checked !== undefined) template.checked = item.checked;
        if (item.id) template.click = () => this.onMenuAction?.(item.id);
      }
      return template;
    });
  }

  showContextMenu(webContentsId, items, locale = 'zh') {
    if (this.getWebContentsId() !== webContentsId) return false;
    const win = this.window;
    if (!win || win.isDestroyed()) return false;
    const menu = Menu.buildFromTemplate(this.toTemplate(items));
    menu.popup({ window: win });
    return true;
  }

  focusPet() {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

module.exports = { PetSurfaceController };
