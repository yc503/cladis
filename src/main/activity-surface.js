'use strict';
/**
 * 会话气泡 surface —— 对应上游 CompanionActivity 浮窗（surface id 由 `la` 常量持有）。
 * 位置由 geometry.activityBounds（上游 Wtt）从桌宠窗口 bounds 推导，始终贴在宠物正上方并水平居中。
 */
const { BrowserWindow, screen } = require('electron');
const {
  SURFACE_DESKTOP_PET_ACTIVITY,
  ACTIVITY_WIDTH_DEFAULT,
  ACTIVITY_HEIGHT_COLLAPSED,
  ACTIVITY_HEIGHT_EXPANDED,
  ACTIVITY_BOTTOM_PAD,
} = require('./constants');
const geometry = require('./geometry');

class ActivitySurfaceController {
  constructor({ preloadPath, rendererUrl, logger }) {
    this.preloadPath = preloadPath;
    this.rendererUrl = rendererUrl;
    this.logger = logger;
    this.window = null;
    this.anchor = null;
    this.width = ACTIVITY_WIDTH_DEFAULT;
    this.collapsed = true;
    this.dragging = false;
    this.suspended = false;
    this.ready = false;
  }

  getWebContentsId() {
    if (!this.window || this.window.isDestroyed()) return undefined;
    return this.window.webContents.id;
  }

  #ensure() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const win = new BrowserWindow({
      width: this.width,
      height: ACTIVITY_HEIGHT_COLLAPSED,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      acceptFirstMouse: true,
      alwaysOnTop: true,
      focusable: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: false,
        zoomFactor: 1,
        devTools: process.argv.includes('--dev'),
      },
    });
    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(true, process.platform === 'darwin' ? 'floating' : 'normal');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      this.window = null;
      this.ready = false;
    });
    this.window = win;
    win.loadURL(this.rendererUrl).catch((error) => {
      this.logger?.warn(`气泡页面加载失败: ${error.message}`);
    });
    return win;
  }

  setWidth(width) {
    if (width === this.width) return;
    this.width = width;
    this.reposition();
  }

  setAnchor(petBounds) {
    this.anchor = petBounds;
    this.reposition();
  }

  setCollapsed(collapsed) {
    this.collapsed = collapsed;
    this.reposition();
  }

  setDragging(dragging) {
    this.dragging = dragging;
    if (dragging) this.hide();
    else this.reposition();
  }

  setSuspended(suspended) {
    this.suspended = suspended;
    if (suspended) this.hide();
  }

  /** 上游 CompanionActivity.reposition：按锚点算出气泡 bounds 并跟随移动 */
  reposition() {
    if (!this.anchor || !this.window || this.window.isDestroyed()) return;
    if (this.collapsed) {
      this.hide();
      return;
    }
    const size = {
      width: this.width,
      height: ACTIVITY_HEIGHT_EXPANDED,
    };
    // EXTRA_HEIGHT 压到 0 之后窗口底边就是宠物脚底了，补回上游那 48px，
    // 气泡才不会整体下移、盖住宠物。
    const anchorBounds = { ...this.anchor, height: this.anchor.height + ACTIVITY_BOTTOM_PAD };
    const target = geometry.activityBounds(anchorBounds, size);
    const workArea = geometry.workAreaFor(screen, target);
    const clamped = geometry.clampToWorkArea(target, workArea);
    if (!geometry.sameBounds(this.window.getBounds(), clamped)) this.window.setBounds(clamped);
    this.window.showInactive();
    this.window.moveTop();
  }

  show() {
    this.collapsed = false;
    this.reposition();
  }

  hide() {
    if (this.window && !this.window.isDestroyed()) this.window.hide();
  }

  close() {
    const win = this.window;
    this.window = null;
    this.ready = false;
    if (win && !win.isDestroyed()) win.destroy();
  }

  markReady(webContentsId) {
    if (this.getWebContentsId() !== webContentsId) return false;
    this.ready = true;
    this.reposition();
    return true;
  }

  send(channel, payload) {
    const win = this.window;
    if (!win || win.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  }
}

module.exports = { ActivitySurfaceController, ACTIVITY_HEIGHT_COLLAPSED, ACTIVITY_HEIGHT_EXPANDED };
