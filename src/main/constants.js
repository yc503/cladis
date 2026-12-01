'use strict';
/**
 * 逆向得到的所有常量 —— 数值与 Qoder CN 安装包内完全一致。
 *
 * 来源（app.asar）：
 *   out/main/electronMain.js
 *     @5806249  const w2r=128, yBt=48; function y2r(t){...} function A2r(t){ return Math.max(2,Math.round(t/2)*2) }
 *     @5807160  const Ktt=24
 *     @5924836  const Rn="desktop-pet"
 *     @5924950  const cmr=[250,1e3,4e3], lmr=6e4
 *     @5929721  const xmr=1e4, pmr=200, gmr=80
 *     @26417    const vQ="qoduck", ewt="kleidisDog", PW=280, dWe=240, Y3t=480, Z3t=20
 *     @5922028  const vit={pending:0,running:1,failed:2,interrupted:2,completed:3}
 *   out/renderer/assets/CeIsdKVD.js
 *     const ge=128, fe=48; function ke(t){...} function he(t){ return Math.max(2,Math.round(t/2)*2) }
 *     const v=4, $=.38, B=40, we=400; const ve=4, Me=2600, Ae=160, Ee=2734, Le=2;
 */

/** 桌宠窗口 sprite 基础边长（渲染器 ge / 主进程 w2r） */
const BASE_SPRITE_SIZE = 128;
/** 窗口比 sprite 多出的高度（底部 toolbar 区，渲染器 fe / 主进程 yBt） */
const EXTRA_HEIGHT = 48;
/** 首次显示时距工作区右下边缘的留白（Ktt） */
const PET_MARGIN = 24;
/** 主进程向渲染器推送屏幕指针采样的间隔（gmr，毫秒） */
const POINTER_SAMPLE_INTERVAL_MS = 80;
/** 桌宠窗口就绪超时（xmr） */
const PET_READY_TIMEOUT_MS = 10000;
/** surface 崩溃后的重试退避（cmr） */
const PET_RECOVERY_BACKOFF_MS = [250, 1000, 4000];
/** 存活超过该时长才重置重试计数（lmr） */
const PET_RECOVERY_RESET_MS = 60000;
/** 透明窗口兜底清屏间隔：定期强制整窗重绘，杜绝宠物下方残留半帧图像 */
const PET_KEEP_CLEAN_INTERVAL_MS = 1000;
/** 语音结束后恢复桌宠的延迟（pmr） */
const VOICE_RESUME_DELAY_MS = 200;
/** 切换语音时的收起动画时长（Ae） */
const VOICE_SWITCH_DURATION_MS = 160;

/** 内置宠物 petId */
const PET_ID_QODUCK = 'qoduck';
const PET_ID_KLEIDIS = 'kleidisDog';

/** 桌宠气泡宽度（PW / dWe / Y3t / Z3t） */
const ACTIVITY_WIDTH_DEFAULT = 280;
const ACTIVITY_WIDTH_MIN = 240;
const ACTIVITY_WIDTH_MAX = 480;
const ACTIVITY_WIDTH_STEP = 20;
/** 气泡展开/折叠高度（DesktopPetActivityBubble: h-[68px] / h-[188px]） */
const ACTIVITY_HEIGHT_COLLAPSED = 68;
const ACTIVITY_HEIGHT_EXPANDED = 188;

/** surface id（Rn） */
const SURFACE_DESKTOP_PET = 'desktop-pet';
const SURFACE_DESKTOP_PET_ACTIVITY = 'desktop-pet-activity';

/** 同屏桌宠数量的上限，以及多只宠物之间的初始摆放间距 */
const MAX_PET_INSTANCES = 12;
const PET_INSTANCE_GAP = 16;

/** 第 index 只桌宠的 surface id（第一只沿用上游的 "desktop-pet"） */
function petSurfaceId(index) {
  return index === 0 ? SURFACE_DESKTOP_PET : `${SURFACE_DESKTOP_PET}-${index + 1}`;
}

/**
 * 注视（look）灵敏度档位。
 *
 * 上游判定（CeIsdKVD.js 的 be/H）：光标到宠物中心的距离 >= max(40, min(w,h)*0.38)，
 * 且 |dx|、|dy| 都 <= 200 时才进入 look —— 也就是「贴身不算、周围 400x400 方框内都算」，
 * 且没有任何去抖，80ms 一次采样，方向在 16 档之间反复跳动，观感就是一直摇头晃脑。
 *
 * 默认 = normal，也就是上游原样的跟随鼠标行为（触发范围、容差、无去抖全部照抄）：
 *   normal 上游原样（默认）：半径 max(40, min(w,h)*0.38)，|dx|/|dy| ≤ 200，80ms 一采样，无去抖
 *   calm   安静些：半径 72（贴身不追）+ 方框 ±110 + 连续 3 次采样同向才换帧
 *   off    完全不转头
 *   eager  更敏感：半径 32 + 方框 ±320
 */
const LOOK_PROFILES = {
  off: { enabled: false, radiusRatio: 0.38, radiusMin: 40, tolerance: 200, debounce: 0 },
  calm: { enabled: true, radiusRatio: 0.62, radiusMin: 72, tolerance: 110, debounce: 3 },
  normal: { enabled: true, radiusRatio: 0.38, radiusMin: 40, tolerance: 200, debounce: 1 },
  eager: { enabled: true, radiusRatio: 0.28, radiusMin: 32, tolerance: 320, debounce: 1 },
};
const LOOK_SENSITIVITY_DEFAULT = 'normal';
function isValidLookSensitivity(value) {
  return Object.prototype.hasOwnProperty.call(LOOK_PROFILES, value);
}
function lookProfileFor(value) {
  return LOOK_PROFILES[value] ?? LOOK_PROFILES[LOOK_SENSITIVITY_DEFAULT];
}



/**
 * 渲染器加载协议。
 * 上游渲染器从 http://localhost:port 或自定义协议加载（content.rendererUrl）；
 * 这里注册一个特权 scheme，避免 file:// 下 ES module 被 CORS 拦截、并让 CSP 'self' 正常工作。
 */
const APP_SCHEME = 'app';
const APP_HOST = 'cladis';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;


/** 气泡锚点尺寸（Vtt / Xke），用于把气泡摆到桌宠上方 */
const ACTIVITY_ANCHOR = { width: 180, height: 180 };

/** 渲染器里的跟踪半径参数（v / $ / B / we） */
const DRAG_DIRECTION_THRESHOLD_PX = 4; // 渲染器 ve
const LOOK_RADIUS_RATIO = 0.38; // $
const LOOK_RADIUS_MIN = 40; // B
const LOOK_VERTICAL_TOLERANCE = 400; // we
const LOOK_DIRECTION_STEP_DEG = 22.5;
/** 初次挂载后的打招呼时长（Me） */
const BOOT_WAVING_MS = 2600;
/** idle 切换为 idleEye 的倍率（Le） */
const IDLE_EYE_MULTIPLIER = 2;

/** 尺寸偶数化（A2r / he） */
function evenize(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** 由戴宠物大小百分比算出窗口尺寸（y2r） */
function resolveWindowSize(sizePercent) {
  const spriteSize = evenize((BASE_SPRITE_SIZE * sizePercent) / 100);
  return { spriteSize, width: spriteSize, height: spriteSize + EXTRA_HEIGHT };
}

const STATUS_ORDER = { pending: 0, running: 1, failed: 2, interrupted: 2, completed: 3 };

module.exports = {
  BASE_SPRITE_SIZE,
  EXTRA_HEIGHT,
  PET_MARGIN,
  POINTER_SAMPLE_INTERVAL_MS,
  PET_READY_TIMEOUT_MS,
  PET_RECOVERY_BACKOFF_MS,
  PET_RECOVERY_RESET_MS,
  PET_KEEP_CLEAN_INTERVAL_MS,
  VOICE_RESUME_DELAY_MS,
  VOICE_SWITCH_DURATION_MS,
  PET_ID_QODUCK,
  PET_ID_KLEIDIS,
  ACTIVITY_WIDTH_DEFAULT,
  ACTIVITY_WIDTH_MIN,
  ACTIVITY_WIDTH_MAX,
  ACTIVITY_WIDTH_STEP,
  ACTIVITY_HEIGHT_COLLAPSED,
  ACTIVITY_HEIGHT_EXPANDED,
  SURFACE_DESKTOP_PET,
  SURFACE_DESKTOP_PET_ACTIVITY,
  MAX_PET_INSTANCES,
  PET_INSTANCE_GAP,
  petSurfaceId,
  LOOK_PROFILES,
  LOOK_SENSITIVITY_DEFAULT,
  isValidLookSensitivity,
  lookProfileFor,
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  ACTIVITY_ANCHOR,
  DRAG_DIRECTION_THRESHOLD_PX,
  LOOK_RADIUS_RATIO,
  LOOK_RADIUS_MIN,
  LOOK_VERTICAL_TOLERANCE,
  LOOK_DIRECTION_STEP_DEG,
  BOOT_WAVING_MS,
  IDLE_EYE_MULTIPLIER,
  STATUS_ORDER,
  evenize,
  resolveWindowSize,
};
