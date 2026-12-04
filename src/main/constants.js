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
/**
 * 窗口比 sprite 多出的高度。
 *
 * 上游是 48（fe / yBt），留给底部那颗常驻的浮动工具栏。本复刻版默认不显示工具栏
 * （见 constants.TOOLBAR_VISIBLE_DEFAULT），那 48px 就成了一块透明的死区 —— 鼠标点上去
 * 仍然会被桌宠窗口吃掉，小尺寸宠物尤其碍事。所以这里压到 0：窗口就是宠物本身。
 * 需要原版那种「宠物下方还能点工具栏」的布局时，把它改回 48 即可。
 */
const EXTRA_HEIGHT = 0;
/**
 * 气泡锚点补偿：气泡底边对齐桌宠窗口底边，而上游的窗口底边比 sprite 低 48px。
 * 窗口高度压到 0 之后，用它把气泡撑回原来的高度，避免气泡整体下移 48px 盖住宠物。
 */
const ACTIVITY_BOTTOM_PAD = 48;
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
/**
 * 是否默认显示宠物下方那颗浮动工具栏（语音按钮 / 会话气泡开关）。
 * 上游是常驻显示；这里默认关闭 —— 一排桌宠时下方会拖出一串重复的小图标。
 * 右键菜单里可以随时打开。
 */
const TOOLBAR_VISIBLE_DEFAULT = false;

/** 同屏桌宠数量不设上限（只要求 ≥ 1），以及多只宠物之间的初始摆放间距 */
const MAX_PET_INSTANCES = Number.POSITIVE_INFINITY;
const PET_INSTANCE_GAP = 16;

/** 第 index 只桌宠的 surface id（第一只沿用上游的 "desktop-pet"） */
function petSurfaceId(index) {
  return index === 0 ? SURFACE_DESKTOP_PET : `${SURFACE_DESKTOP_PET}-${index + 1}`;
}

// ------------------------------------------------------------ 每只宠物的外观档位

/** 宠物大小百分比：10% ~ 150% */
const SIZE_PERCENT_MIN = 10;
const SIZE_PERCENT_MAX = 150;
const SIZE_PERCENT_STEP = 10;
const SIZE_PERCENT_DEFAULT = 100;
/**
 * 右键菜单「尺寸」里直接列出来的档位。
 * 不是每 10% 都列（15 个太长），只给最常用的这几档；
 * 需要别的值时改这里即可，校验函数 isValidSizePercent 仍然接受 10~150 的任意整数。
 */
const SIZE_PERCENT_PRESETS = [10, 20, 50, 90, 100, 150];

/** 可旋转的角度（顺时针） */
const ROTATION_STEPS = [0, 90, 180, 270];
const ROTATION_DEFAULT = 0;
function isValidRotation(value) {
  return ROTATION_STEPS.includes(Number(value));
}

/**
 * 翻转。菜单里和旋转放在同一组（互斥）：选中角度就把翻转归零，选中翻转就把角度归零 ——
 * 「旋转 90° 再垂直翻转」这类组合得改代码才能拼，菜单上只给最常用的六选一。
 */
const FLIP_MODES = [
  { id: 'none', label: '不翻转' },
  { id: 'horizontal', label: '水平翻转（左右镜像）' },
  { id: 'vertical', label: '垂直翻转（上下颠倒）' },
];
const FLIP_DEFAULT = 'none';
function isValidFlip(value) {
  return FLIP_MODES.some((item) => item.id === value);
}
/** 由 rotation + flip 拼出 CSS transform（旋转在外、翻转在内，两者不会同时非默认） */
function orientationTransform(rotation, flip) {
  const parts = [];
  if (Number(rotation)) parts.push(`rotate(${Number(rotation)}deg)`);
  if (flip === 'horizontal') parts.push('scaleX(-1)');
  else if (flip === 'vertical') parts.push('scaleY(-1)');
  return parts.join(' ');
}

/**
 * 右键菜单「状态」里可以手动钉住的状态，覆盖自动推导出来的 phase。
 * id 用渲染器的 motion 名称（会被 resolveAnimationKey 映射到动画 key），
 * thinking 是唯一的特例：它没有独立动画，渲染器会切到怜眼变体（idle-eye）。
 */
const MANUAL_PHASES = [
  { id: 'auto', label: '自动（跟随实际状态）' },
  { id: 'idle', label: '空闲' },
  { id: 'thinking', label: '思考（怜眼）' },
  { id: 'running', label: '运行中' },
  { id: 'waiting', label: '等待确认' },
  { id: 'review', label: '回顾' },
  { id: 'failed', label: '失败' },
  { id: 'waving', label: '打招呼' },
  { id: 'jumping', label: '跳跃' },
  { id: 'look-left', label: '向左看' },
  { id: 'look-right', label: '向右看' },
];
const MANUAL_PHASE_DEFAULT = 'auto';
function isValidManualPhase(value) {
  return MANUAL_PHASES.some((item) => item.id === value);
}
function manualPhaseById(id) {
  return MANUAL_PHASES.find((item) => item.id === id) ?? MANUAL_PHASES[0];
}

/**
 * 小饰品 —— 类似 Steam「Congo Cat」那类可以给宠物挂上去的装饰件。
 *
 * **只做头部装饰**：帽子、发饰、停在头上的小东西。眼睛位（墨镜）、身体位（围巾、手持物）
 * 一律不做 —— 素材本身没有分层，眼睛和身体是画死在帧里的，硬盖上去只会显得脏。
 *
 * 坐标不是拍脑袋定的，是从动画帧里量出来的（见 tools/analyze_frames.py）：以 256×277 的画布
 * 按 object-fit: contain 放进 128×128 方框换算成百分比后，
 *   左耳中心 (17.4%, 41.0%)   右耳中心 (77.7%, 30.1%)   身体顶部 14.4%
 *
 * 定位语义：`top` 是饰品**顶边**的百分比（CSS 里是 translate(-50%, 0)），`left` 是水平中心。
 * 用顶边而不是中心，是因为窗口紧贴精灵、越过上沿的部分会被裁掉 —— 贴着头顶往下戴才看得见。
 * `size` 是字号（同样以 128 为基准，会被外层 scale 一起放大）。
 */
const ACCESSORIES = [
  { id: 'auto', label: '随机出现', emoji: '', top: 0, left: 50, size: 0 },
  { id: 'none', label: '不戴', emoji: '', top: 0, left: 50, size: 0 },
  // ---- 帽子：戴在两耳之间的头顶上（耳朵在 y 14%~48% 之间，帽子压在这个高度才不悬空）
  { id: 'tophat', label: '礼帽', emoji: '🎩', top: 12, left: 50, size: 22 },
  { id: 'cap', label: '棒球帽', emoji: '🧢', top: 13, left: 50, size: 22 },
  { id: 'sunhat', label: '遮阳帽', emoji: '👒', top: 13, left: 50, size: 22 },
  { id: 'grad', label: '学士帽', emoji: '🎓', top: 12, left: 50, size: 22 },
  { id: 'crown', label: '皇冠', emoji: '👑', top: 12, left: 50, size: 21 },
  // ---- 发饰：别在耳朵上
  { id: 'bow', label: '蝴蝶结', emoji: '🎀', top: 22, left: 72, size: 20 },
  { id: 'flower', label: '小花', emoji: '🌸', top: 20, left: 26, size: 20 },
  { id: 'daisy', label: '雏菊', emoji: '🌼', top: 18, left: 74, size: 20 },
  { id: 'clover', label: '四叶草', emoji: '🍀', top: 20, left: 26, size: 20 },
  { id: 'star', label: '星星', emoji: '⭐', top: 17, left: 74, size: 20 },
  { id: 'sparkle', label: '一闪', emoji: '✨', top: 22, left: 25, size: 20 },
  // ---- 停在耳朵上的小家伙 / 戴在耳朵上的东西
  { id: 'bee', label: '小蜜蜂', emoji: '🐝', top: 18, left: 78, size: 19 },
  { id: 'butterfly', label: '蝴蝶', emoji: '🦋', top: 18, left: 22, size: 19 },
  { id: 'chick', label: '小鸡', emoji: '🐤', top: 13, left: 50, size: 20 },
  { id: 'mushroom', label: '蘑菇', emoji: '🍄', top: 17, left: 72, size: 19 },
  { id: 'headset', label: '耳机', emoji: '🎧', top: 24, left: 50, size: 40 },
];
/** 可以随机出现的那一批（排除 auto / none）—— 下发给渲染器，供「随机出现」模式挑选 */
const RANDOM_ACCESSORIES = ACCESSORIES.filter((item) => item.id !== 'auto' && item.id !== 'none');
const ACCESSORY_DEFAULT = 'auto';

/**
 * 饰品要跟着本体动：宠物在不同状态下姿态差别很大，位置不能一套用到死。
 * 下面是逐状态量出来的眼睛高度（动画帧分析结果），换算成相对 idle 的位移。
 *   idle 53.1% · running 54.9% · review 54.0% · waiting 63.5%（低头等确认，差得最多）
 * 渲染器把它加到饰品的 top 上，宠物低头时帽子也跟着下去。
 */
const ACCESSORY_STATE_OFFSET = {
  idle: { top: 0, left: 0 },
  thinking: { top: 0, left: 0 },
  running: { top: 1.8, left: 0 },
  review: { top: 0.9, left: 0 },
  waiting: { top: 10.4, left: 0 },
  failed: { top: 4, left: 0 },
  waving: { top: 0, left: 0 },
  jumping: { top: -2, left: 0 },
  'look-left': { top: 0, left: -1 },
  'look-right': { top: 0, left: 1 },
};

function accessoryFor(id) {
  return ACCESSORIES.find((item) => item.id === id) ?? ACCESSORIES[1];
}
function isValidAccessory(value) {
  return ACCESSORIES.some((item) => item.id === value);
}

// ------------------------------------------------------------ 输入感知（键鼠 / 空闲）

/**
 * 输入感知：把「用户正在用键鼠」这件事映射成宠物动画。
 *   键盘输入   → running（运行中）
 *   鼠标点击   → review（回顾）
 *   空闲 ≥5 分钟 → waiting（等待确认）
 * 只能在没有真实会话状态时生效（有会话就以会话为准），见渲染器的 effectivePhase()。
 */
const INPUT_IDLE_WAITING_MS = 5 * 60 * 1000;
/** 一次键鼠输入后，对应动画保持多久 */
const INPUT_PHASE_HOLD_MS = 2500;
/** 空闲检测的采样间隔 */
const INPUT_IDLE_POLL_MS = 1000;

// ------------------------------------------------------------ 邻居互动

/** 两只桌宠最小间距 ≤ 该值就算「挨在一起」，可以互动 */
const NEIGHBOR_DISTANCE_PX = 50;
/** 邻居关系重算间隔 */
const NEIGHBOR_POLL_MS = 600;
/** 互动动画的单次时长 */
const INTERACTION_DURATION_MS = 2600;
/** 两次互动之间随机等待的区间 */
const INTERACTION_INTERVAL_MS = [9000, 26000];
/** 两只对视多久，之后才一起冒共同符号（需求：对视时停顿 1–2 秒） */
const EYE_CONTACT_MS = 1800;
/** 互动循环的心跳间隔 */
const INTERACTION_TICK_MS = 500;
/**
 * 两只挨在一起时**共同**冒出来的符号。
 * 由主进程统一挑选、同一时刻发给配对的两只，所以两边看到的是同一个图案、同一个节奏。
 */
const INTERACTION_EMOTES = ['💗', '✨', '🎵', '💬', '👋', '⭐', '🌈', '🍀', '💡', '🎉', '🍡', '🌸'];

/** 「随机出现」模式：两次出现之间 / 单次佩戴时长的随机区间 */
const AUTO_ACCESSORY_GAP_MS = [30000, 120000];
const AUTO_ACCESSORY_HOLD_MS = [20000, 70000];
/** 每次到点时真的戴上饰品的概率（不是每次都会出现，也不是每只都有） */
const AUTO_ACCESSORY_CHANCE = 0.55;

// ------------------------------------------------------------ 气泡随机闲聊

/**
 * 会话气泡的随机闲聊：参考 Qoder「运行中」那个气泡的观感，在没活干的时候隔一阵子
 * 冒一句可爱 / 治愈 / 科普的小话。规格来自需求：1–30 字、大多数不超过 10 字、每条停留 30 秒。
 */
const CHATTER_DURATION_MS = 30000;
/** 两次闲聊之间的随机等待区间 */
const CHATTER_INTERVAL_MS = [60000, 180000];
const CHATTER_LINES = [
  // 陪伴 / 可爱
  '我在这儿呢',
  '摸摸头 ✨',
  '今天也很努力呀',
  '陪你一起写',
  '汪汪！',
  '我打个盹……',
  '你喝水了吗？',
  '记得眨眨眼',
  '伸个懒腰～',
  '我盯着光标发呆',
  '要不要歇一会儿？',
  '爪子有点酸',
  '好安静呀',
  '你专注的样子真好看',
  '我一直都在',
  '累了就靠一会儿',
  '刚打了个小呼噜',
  '偷偷看了你一眼',
  '窗外天气好像不错',
  '在想下一行写什么',
  // 治愈
  '慢一点也没关系',
  '今天已经做得很好了',
  '深呼吸，再来一次',
  '报错只是路标',
  '你不需要一直有用',
  '休息也是工作的一部分',
  '做不完的明天再说',
  '你已经比昨天熟练了',
  '难的部分会过去的',
  // AI 小科普
  '我读的是 token，不是字',
  '上下文窗口 = 我的短期记忆',
  '我在猜下一个词',
  '温度决定我多大胆',
  '聊天结束我就忘了',
  '注意力机制让我看懂长句',
  '回答一次要过几十层',
  '提示词越具体我越靠谱',
  '我不是在搜索，是在回忆',
  '幻觉 = 我编得太顺了',
  '我不理解，只预测',
  '同一个问题我可能答两次不一样',
  // 表情包腔调
  '？？？',
  '我觉得可以',
  '这个我熟',
  '让我康康',
  '啊这',
  '已阅 ✓',
  '在写了在写了',
  '别催，在跑',
  '这需求有点意思',
  '我先冲了',
];

/**
 * 注视（look）灵敏度档位。
 *
 * 上游判定（CeIsdKVD.js 的 be/H）：光标到宠物中心的距离 >= max(40, min(w,h)*0.38)，
 * 且 |dx|、|dy| 都 <= 200 时才进入 look —— 也就是「贴身不算、周围 400x400 方框内都算」，
 * 且没有任何去抖，80ms 一次采样，方向在 16 档之间反复跳动，观感就是一直摇头晃脑。
 *
 * `tolerance` 是**半宽**（等价于上游的 u = we/2），也就是 ±tolerance px 的方框：
 *   off    完全不转头
 *   calm   安静些：贴身 72px 不追 + 方框 ±110 + 连续 3 次采样同向才换帧
 *   normal 上游原样（默认）：贴身 40px + 方框 ±200（we=400），80ms 一采样，无去抖
 *   eager  更敏感：贴身 32px + 方框 ±320
 *   wide   广域：贴身 20px + 方框 ±700，半个屏幕都在追
 *   huge   几乎全屏：贴身 8px + 方框 ±2400，屏幕上任何位置都会转头看
 */
const LOOK_PROFILES = {
  off: { enabled: false, radiusRatio: 0.38, radiusMin: 40, tolerance: 200, debounce: 0 },
  calm: { enabled: true, radiusRatio: 0.62, radiusMin: 72, tolerance: 110, debounce: 3 },
  normal: { enabled: true, radiusRatio: 0.38, radiusMin: 40, tolerance: 200, debounce: 1 },
  eager: { enabled: true, radiusRatio: 0.28, radiusMin: 32, tolerance: 320, debounce: 1 },
  wide: { enabled: true, radiusRatio: 0.16, radiusMin: 20, tolerance: 700, debounce: 1 },
  huge: { enabled: true, radiusRatio: 0.06, radiusMin: 8, tolerance: 2400, debounce: 1 },
};
/** 右键菜单里的档位顺序与文案 */
const LOOK_PROFILE_MENU = [
  { id: 'off', label: '注视追踪：关闭' },
  { id: 'calm', label: '注视追踪：安静' },
  { id: 'normal', label: '注视追踪：原版 Qoder' },
  { id: 'eager', label: '注视追踪：敏感' },
  { id: 'wide', label: '注视追踪：广域（半个屏幕）' },
  { id: 'huge', label: '注视追踪：全屏' },
];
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
  ACTIVITY_BOTTOM_PAD,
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
  TOOLBAR_VISIBLE_DEFAULT,
  MAX_PET_INSTANCES,
  PET_INSTANCE_GAP,
  petSurfaceId,
  SIZE_PERCENT_MIN,
  SIZE_PERCENT_MAX,
  SIZE_PERCENT_STEP,
  SIZE_PERCENT_DEFAULT,
  SIZE_PERCENT_PRESETS,
  ROTATION_STEPS,
  ROTATION_DEFAULT,
  isValidRotation,
  FLIP_MODES,
  FLIP_DEFAULT,
  isValidFlip,
  orientationTransform,
  MANUAL_PHASES,
  MANUAL_PHASE_DEFAULT,
  isValidManualPhase,
  manualPhaseById,
  ACCESSORIES,
  RANDOM_ACCESSORIES,
  ACCESSORY_DEFAULT,
  ACCESSORY_STATE_OFFSET,
  accessoryFor,
  isValidAccessory,
  INPUT_IDLE_WAITING_MS,
  INPUT_PHASE_HOLD_MS,
  INPUT_IDLE_POLL_MS,
  NEIGHBOR_DISTANCE_PX,
  NEIGHBOR_POLL_MS,
  INTERACTION_DURATION_MS,
  INTERACTION_INTERVAL_MS,
  INTERACTION_TICK_MS,
  INTERACTION_EMOTES,
  EYE_CONTACT_MS,
  AUTO_ACCESSORY_GAP_MS,
  AUTO_ACCESSORY_HOLD_MS,
  AUTO_ACCESSORY_CHANCE,
  CHATTER_DURATION_MS,
  CHATTER_INTERVAL_MS,
  CHATTER_LINES,
  LOOK_PROFILES,
  LOOK_PROFILE_MENU,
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
