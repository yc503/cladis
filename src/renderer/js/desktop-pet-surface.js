/**
 * DesktopPetSurface —— 对应上游 app.asar::out/renderer/assets/CeIsdKVD.js。
 * 这里用原生 DOM 重建同一棵组件树与同一套状态机（无 React 依赖）。
 *
 * 上游关键逻辑（保留原始变量名的对照关系）：
 *   ge=128, fe=48; ke(pct) → { spriteSize, width, height: spriteSize+fe }; he(t)=Math.max(2,Math.round(t/2)*2)
 *   const v=4, $=.38, B=40, we=400, ve=4, Me=2600, Ae=160, Ee=2734, Le=2;
 *   I = M && !l && !V ? "waving" : Pe(X, l, V, U)          // motion
 *   X = state?.mode === "agent" ? state.phase : "idle"      // phase
 *   K = state?.mode === "agent" && state.activityAvailable
 *   N = appearance.source === "builtin" && T ? { ...q, idle: Q } : q
 *   O = state?.mode === "agent" ? state.sizePercent/100 : 1
 *   J = ke(state?.mode === "agent" ? state.sizePercent : 100)
 */
import { createAnimationSets } from './animation-set.js';
import {
  DRAG_THRESHOLD_PX,
  lookFromElement,
  lookFromPointerSample,
  dragDirectionBetween,
  normalizeLookDirection,
  resolveAnimationKey,
  resolveMotion,
} from './pointer-geometry.js';

const api = window.qoderDesktopPet;

// ---------------------------------------------------------------- 常量

const BASE_SPRITE_SIZE = 128; // ge
// 上游是 48（fe），留给底部工具栏；本项目默认不显示工具栏，窗口就贴着宠物本身
const EXTRA_HEIGHT = 0;
const BOOT_WAVING_MS = 2600; // Me
const VOICE_SWITCH_MS = 160; // Ae
const IDLE_EYE_MULTIPLIER = 2; // Le
const FALLBACK_IDLE_DURATION_MS = 2734; // Ee

/** 邻居方位 → 16 方向 look 帧索引（atan2(dx,−dy) 量化，每档 22.5°） */
const SIDE_LOOK_DIRECTION = { above: 0, right: 4, below: 8, left: 12 };

/** 对视多久之后两只才一起冒出共同符号（与主进程的 EYE_CONTACT_MS 对齐） */
const EYE_CONTACT_MS = 1800;

/**
 * 饰品要跟着本体动，但每个状态下宠物的姿态差别很大（waiting 时会低头 10% 左右），
 * 位置不能一套用到死。下面的偏移来自动画帧分析：以「眼睛在框里的高度」为准，
 * idle 53.1%、running 54.9%、review 54.0%、waiting 63.5%（低头等确认，差得最多）。
 * 数据见 tools/analyze_frames.py 的输出。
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

/** 「随机出现」模式：两次尝试之间的间隔、单次佩戴时长（毫秒）、到点时真的戴上的概率 */
const AUTO_ACCESSORY_GAP_MS = [30000, 120000];
const AUTO_ACCESSORY_HOLD_MS = [20000, 70000];
const AUTO_ACCESSORY_CHANCE = 0.55;

const evenize = (value) => Math.max(2, Math.round(value / 2) * 2); // he

/** ke：由 sizePercent 推出 sprite 尺寸与窗口尺寸 */
function resolveSurfaceSize(sizePercent) {
  const spriteSize = evenize((BASE_SPRITE_SIZE * sizePercent) / 100);
  return { spriteSize, width: spriteSize, height: spriteSize + EXTRA_HEIGHT };
}

const DEFAULT_APPEARANCE = {
  petId: 'qoduck',
  displayName: 'Qoduck',
  source: 'builtin',
  supportsLookTracking: true,
  animationSet: {},
  idleEye: { animatedSrc: '', stillSrc: '' },
  lookFrameSet: [],
  baseUrl: '',
};

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

/** 饰品缺省值（主进程会下发完整的 { id, emoji, top, left, size }） */
const DEFAULT_ACCESSORY = { id: 'none', emoji: '', label: '无', top: 0, left: 50, size: 0 };

// ---------------------------------------------------------------- 视图

const ICONS = {
  // 语音按钮图标：逐字取自上游 cBoztZkN.js 的 Q（四根长短不一的竖线，音频波形）
  voice:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.75 9H17.75V14.5H19.75V9ZM15.25 6.5H13.25V17.35H15.25V6.5ZM10.75 3.5H8.75V20H10.75V3.5ZM6.25 7.5H4.25V16.5H6.25V7.5Z"/></svg>',
  // 活动气泡开关图标：上游用的是 QoderArrowDownSLine（collapsed 时旋转 180°）
  chevron:
    '<svg class="dp-icon-expand" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.9999 13.1714L16.9497 8.22168L18.3639 9.63589L11.9999 15.9999L5.63599 9.63589L7.0502 8.22168L11.9999 13.1714Z"/></svg>',
};

function createView(root) {
  root.innerHTML = `
    <div id="desktop-pet-root">
      <main class="dp-main" data-phase="idle" data-motion="idle" data-placement="anchored">
        <button id="desktop-pet-hit-target" class="dp-hit-target" type="button" aria-label="克莱迪斯">
          <span class="dp-sprite-host" aria-hidden="true">
            <span class="dp-sprite" id="desktop-pet-sprite">
              <span class="dp-rotor" id="desktop-pet-rotor">
                <picture id="desktop-pet-picture">
                  <source id="desktop-pet-still-source" media="(prefers-reduced-motion: reduce)" />
                  <img id="desktop-pet-character" class="dp-character" alt="" draggable="false" />
                </picture>
                <img id="desktop-pet-look" class="dp-character" alt="" draggable="false" hidden />
                <span class="dp-accessory" id="desktop-pet-accessory" hidden></span>
              </span>
            </span>
          </span>
          <span class="dp-emote" id="desktop-pet-emote" hidden></span>
        </button>
        <div id="desktop-pet-toolbar" class="dp-toolbar" role="toolbar" hidden></div>
      </main>
    </div>
  `;

  const surfaceRoot = root.querySelector('#desktop-pet-root');
  const main = root.querySelector('.dp-main');
  const hitTarget = root.querySelector('#desktop-pet-hit-target');
  const spriteHost = root.querySelector('.dp-sprite-host');
  const sprite = root.querySelector('#desktop-pet-sprite');
  const rotor = root.querySelector('#desktop-pet-rotor');
  const picture = root.querySelector('#desktop-pet-picture');
  const stillSource = root.querySelector('#desktop-pet-still-source');
  const character = root.querySelector('#desktop-pet-character');
  const lookImage = root.querySelector('#desktop-pet-look');
  const accessoryNode = root.querySelector('#desktop-pet-accessory');
  const emoteNode = root.querySelector('#desktop-pet-emote');
  const toolbar = root.querySelector('#desktop-pet-toolbar');

  const buttons = {};

  function ensureButton(id, { label, icon, onClick }) {
    if (buttons[id]) return buttons[id];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dp-toolbar-button';
    button.id = id;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick(event);
    });
    toolbar.appendChild(button);
    buttons[id] = button;
    return button;
  }

  return {
    root: surfaceRoot,
    main,
    hitTarget,
    spriteHost,
    sprite,
    rotor,
    picture,
    stillSource,
    character,
    lookImage,
    accessoryNode,
    emoteNode,
    toolbar,
    buttons,
    ensureButton,
    setToolbarVisible(visible) {
      toolbar.hidden = !visible;
    },
    removeButton(id) {
      const button = buttons[id];
      if (!button) return;
      button.remove();
      delete buttons[id];
    },
  };
}

// ---------------------------------------------------------------- 主体

function boot() {
  const root = document.getElementById('root');
  const view = createView(root);

  // ---- 状态（与上游同名逻辑）
  let state = null; // n
  let appearance = DEFAULT_APPEARANCE; // r
  let sets = null; // 由 appearance 派生的动画表
  let hovering = false; // l
  // 上游工具栏是常驻的（hover / focus 只用于加强显示）。是否真的画出来由主进程下发的
  // state.toolbarVisible 决定 —— 默认关掉，因为一排桌宠时下方会拖出一串重复图标。
  let controlsVisible = true; // m
  let bootWaving = false; // M
  let lookDirection = 0; // G
  let tracking = false; // U
  // 注视灵敏度：由主进程 state.lookProfile 下发（默认为上游原样：无去抖，逐次采样立即生效）
  let lookProfile = { enabled: true, radiusRatio: 0.38, radiusMin: 40, tolerance: 200, debounce: 1 };
  // 方向去抖状态：debounce=1（原版）时第一次采样就直接生效，等同无去抖
  let pendingLookTarget = null;
  let pendingLookCount = 0;
  let dragDirection = null; // V
  let switchingToVoice = false; // z
  let idleEyeOn = false; // T
  let supportsLookTracking = true; // Y

  // ---- 本复刻版新增的外观 / 互动状态
  /** 旋转角度：0 / 90 / 180 / 270 */
  let rotation = 0;
  /** 翻转：'none' / 'horizontal' / 'vertical'（菜单里和旋转是同一组互斥选项） */
  let flip = 'none';
  /** 手动钉住的状态：'auto' 就跟随实际会话 / 键鼠活动 */
  let manualPhase = 'auto';
  /** 饰品模式：'auto' 随机出现 / 'none' 不戴 / 具体饰品 id */
  let accessoryMode = 'auto';
  /** 主进程下发的当前饰品定义，以及「随机出现」可以挑的池子 */
  let accessory = { id: 'none', emoji: '', label: '不戴', top: 0, left: 50, size: 0 };
  let accessoryPool = [];
  /** 「随机出现」模式此刻戴着的那一个 */
  let wornAccessory = null;
  let accessoryGapTimer = null;
  let accessoryHoldTimer = null;
  /** 键鼠活动推出来的相位：idle / running / review / waiting */
  let inputPhase = 'idle';
  /** 挨在一起的邻居：[{ otherId, side, distance }] */
  let neighbors = [];
  /** 正在播放的互动 —— 由主进程下发，配对的两只拿到的是同一个 id 与同一个 emoji */
  let interaction = null;
  let interactionToken = 0;
  let lastInteractionId = 0;
  let emoteTimer = null;
  let interactionLook = null; // 互动时强行转头看邻居，覆盖指针采样

  const drag = { pointerId: null, startX: 0, startY: 0, lastX: 0, lastY: 0, dragging: false };
  let bootTimer = null;
  let idleEyeTimer = null;
  let voiceSwitchTimer = null;
  let voiceResumeTimer = null;
  let readySent = false;
  const pendingDragMoves = [];
  let dragMoveFrame = null;

  // ---- 派生量
  const sessionPhase = () => (state?.mode === 'agent' ? state.phase : 'idle'); // X
  /**
   * 会话优先：有真实会话活动（running / waiting / review / failed）时一律听会话的；
   * 只有在空闲（idle / quiet）时才让键鼠活动顶上来 ——
   * 键盘 → running（运行中）、鼠标点击 → review（回顾）、空闲 5 分钟 → waiting（等待确认）。
   */
  const phase = () => {
    const base = sessionPhase();
    if ((base === 'idle' || base === 'quiet') && inputPhase !== 'idle') return inputPhase;
    return base;
  };
  const activityAvailable = () => !!(state?.mode === 'agent' && state.activityAvailable); // K
  const activityExpanded = () => !!(state?.mode === 'agent' && state.activityExpanded);
  /** 互动时强制看向邻居 */
  const trackingNow = () => interactionLook !== null || tracking;
  const lookDirectionNow = () => (interactionLook !== null ? interactionLook : lookDirection);
  /**
   * motion 的最终来源，优先级：
   *   1) 正在和邻居互动 —— 两只一起转头对上眼是互动的重点，压过其它一切
   *   2) 手动钉住的状态（右键「单只 → 状态」，'auto' 表示不干预）
   *   3) 刚启动时的打招呼
   *   4) 拖拽 → 注视 → 悬停 → 相位
   * 'thinking' 没有独立动画，走 idle 但强制切到怜眼变体（见 currentAsset）。
   */
  const motion = () => {
    if (interactionLook !== null) return 'look';
    if (manualPhase === 'thinking') return 'idle';
    if (manualPhase !== 'auto') return manualPhase;
    if (bootWaving && !hovering && !dragDirection) return 'waving';
    return resolveMotion(phase(), hovering, dragDirection, trackingNow()); // I
  };
  const sizePercent = () => (state?.mode === 'agent' ? state.sizePercent : 100);

  /** 手动钉住「思考」时，也走怜眼那套动画 */
  const idleEyeActive = () => idleEyeOn || manualPhase === 'thinking';

  function currentAsset() {
    if (!sets) return null;
    const key = resolveAnimationKey(motion());
    const table = appearance.source === 'builtin' && idleEyeActive() ? { ...sets.animationSet, idle: sets.idleEye } : sets.animationSet;
    return table[key] ?? table.idle ?? null;
  }

  /** idle 持续 2 个循环后换成怜眼动画（上游 Le=2） */
  function syncIdleEye() {
    const isBuiltin = appearance.source === 'builtin';
    const isIdleMotion = motion() === 'idle';
    if (!isBuiltin || !isIdleMotion) {
      if (idleEyeOn) {
        idleEyeOn = false;
        render();
      }
      if (idleEyeTimer) {
        clearTimeout(idleEyeTimer);
        idleEyeTimer = null;
      }
      return;
    }
    if (idleEyeOn || idleEyeTimer) return;
    const base = sets?.animationSet?.idle?.durationMs || FALLBACK_IDLE_DURATION_MS;
    idleEyeTimer = setTimeout(() => {
      idleEyeTimer = null;
      idleEyeOn = true;
      render();
    }, base * IDLE_EYE_MULTIPLIER);
  }

  function resetIdleEye() {
    if (idleEyeTimer) {
      clearTimeout(idleEyeTimer);
      idleEyeTimer = null;
    }
    idleEyeOn = false;
  }

  /** 旋转 + 翻转合成一个 CSS transform —— 旋转在外、翻转在内 */
  function orientationTransform() {
    const parts = [];
    if (rotation) parts.push(`rotate(${rotation}deg)`);
    if (flip === 'horizontal') parts.push('scaleX(-1)');
    else if (flip === 'vertical') parts.push('scaleY(-1)');
    return parts.join(' ');
  }

  // ---- 渲染
  let lastFrameSignature = '';
  let lastAccessorySignature = '';
  function render() {
    const currentMotion = motion();
    const currentPhase = phase();
    const isLook = currentMotion === 'look';
    const size = resolveSurfaceSize(sizePercent());
    const scale = sizePercent() / 100;
    const lookIndex = normalizeLookDirection(lookDirectionNow());

    view.root.dataset.switchingToVoice = String(switchingToVoice);
    view.root.dataset.suspendedByVoice = String(!!state?.suspendedByVoice);
    view.root.dataset.controlsVisible = String(controlsVisible);

    view.main.dataset.phase = currentPhase ?? 'idle';
    view.main.dataset.motion = currentMotion ?? 'idle';
    view.main.dataset.placement = state?.placement ?? 'anchored';
    view.main.dataset.inputPhase = inputPhase;
    view.main.dataset.rotated = String(rotation !== 0 || flip !== 'none');
    view.main.dataset.rotor = String(rotation);
    view.main.dataset.flip = flip;
    view.main.dataset.neighbors = String(neighbors.length);
    if (isLook) view.main.dataset.lookDirection = String(lookIndex);
    else delete view.main.dataset.lookDirection;

    view.hitTarget.style.height = `${size.spriteSize}px`;
    view.spriteHost.style.width = `${BASE_SPRITE_SIZE}px`;
    view.spriteHost.style.height = `${BASE_SPRITE_SIZE}px`;
    // 状态符号 / 互动符号按宠物实际大小等比缩放
    view.root.style.setProperty('--dp-sprite-size', `${size.spriteSize}px`);
    // 缩放挂在外层（沿用上游的 origin: center top），旋转挂在内层（绕中心）——
    // 两个变换分开，90°/180°/270° 时宠物才不会甩出窗口
    view.sprite.style.transform = `scale(${scale})`;
    view.rotor.style.transform = orientationTransform();
    syncAccessory(currentMotion);

    if (isLook) {
      const frame = sets?.lookFrameSet?.[lookIndex];
      view.picture.hidden = true;
      view.lookImage.hidden = false;
      if (frame && view.lookImage.src !== frame) view.lookImage.src = frame;
    } else {
      const asset = currentAsset();
      view.picture.hidden = false;
      view.lookImage.hidden = true;
      const signature = asset ? `${asset.animatedSrc}|${asset.stillSrc}` : '';
      if (asset && signature !== lastFrameSignature) {
        lastFrameSignature = signature;
        view.stillSource.srcset = asset.stillSrc;
        view.character.src = asset.animatedSrc;
      }
    }

    syncEmote();

    // 工具栏：上游常驻；这里要 state.toolbarVisible 打开之后才画出来
    const toolbarEnabled = state?.toolbarVisible === true;
    const showControls = toolbarEnabled && (controlsVisible || activityAvailable());
    view.setToolbarVisible(showControls);
    if (showControls) {
      view.ensureButton('desktop-pet-start-voice', {
        label: '和克莱迪斯说话',
        icon: ICONS.voice,
        onClick: startVoice,
      });
      if (activityAvailable()) {
        const button = view.ensureButton('desktop-pet-toggle-activity', {
          label: activityExpanded() ? '收起会话气泡' : '展开会话气泡',
          icon: ICONS.chevron,
          onClick: toggleActivity,
        });
        button.dataset.expanded = String(activityExpanded());
        button.title = activityExpanded() ? '收起会话气泡' : '展开会话气泡';
      } else {
        view.removeButton('desktop-pet-toggle-activity');
      }
      logToolbarState();
    }
  }

  /** 当前实际要显示的饰品：随机模式看此刻戴着什么，否则看手动选的那一个 */
  function activeAccessory() {
    if (accessoryMode === 'auto') return wornAccessory;
    if (accessoryMode === 'none') return null;
    return accessory && accessory.emoji ? accessory : null;
  }

  /**
   * 小饰品：emoji 叠加层，跟着宠物一起旋转（它在 .dp-rotor 里）。
   * 位置还要按状态做补偿 —— 宠物低头时帽子也得跟着下去，否则会浮在半空。
   */
  function syncAccessory(currentMotion) {
    const item = activeAccessory();
    view.accessoryNode.hidden = !item;
    if (!item) return;
    if (lastAccessorySignature !== item.id) {
      lastAccessorySignature = item.id;
      view.accessoryNode.textContent = item.emoji;
    }
    const offset = ACCESSORY_STATE_OFFSET[currentMotion] ?? { top: 0, left: 0 };
    view.accessoryNode.style.top = `${item.top + offset.top}%`;
    view.accessoryNode.style.left = `${item.left + offset.left}%`;
    view.accessoryNode.style.fontSize = `${item.size}px`;
  }

  /** 共同符号：对视结束之后两只一起冒出来的那个图案 */
  function syncEmote() {
    const visible = !!interaction && interaction.stage === 'emote';
    view.emoteNode.hidden = !visible;
    if (!visible) return;
    if (view.emoteNode.dataset.token !== String(interaction.token)) {
      view.emoteNode.dataset.token = String(interaction.token);
      view.emoteNode.textContent = interaction.emote;
      // 重启 CSS 动画：同一个元素上，光换文字动画不会重播，得摘掉 animation 再强制回流一次
      view.emoteNode.style.animation = 'none';
      void view.emoteNode.offsetWidth;
      view.emoteNode.style.animation = '';
    }
    view.emoteNode.dataset.side = interaction.side;
  }

  // ---- 饰品的「随机出现」模式
  /** 模式变化时管理定时器：只有 auto 模式才排队 */
  function syncAutoAccessory() {
    if (accessoryMode !== 'auto' || REDUCED_MOTION.matches) {
      clearAutoAccessoryTimers();
      if (wornAccessory) wornAccessory = null;
      return;
    }
    if (accessoryGapTimer || accessoryHoldTimer) return; // 已经在排队了
    scheduleAutoAccessory();
  }

  function clearAutoAccessoryTimers() {
    if (accessoryGapTimer) {
      clearTimeout(accessoryGapTimer);
      accessoryGapTimer = null;
    }
    if (accessoryHoldTimer) {
      clearTimeout(accessoryHoldTimer);
      accessoryHoldTimer = null;
    }
  }

  function scheduleAutoAccessory() {
    accessoryGapTimer = setTimeout(() => {
      accessoryGapTimer = null;
      maybeWearAccessory();
      if (accessoryMode === 'auto') scheduleAutoAccessory();
    }, randomBetween(AUTO_ACCESSORY_GAP_MS));
  }

  function maybeWearAccessory() {
    // 不是每次都会戴上、也不是每只都戴 —— 这里就是那个「随机」
    if (accessoryPool.length === 0 || Math.random() > AUTO_ACCESSORY_CHANCE) return;
    wornAccessory = accessoryPool[Math.floor(Math.random() * accessoryPool.length)];
    render();
    if (accessoryHoldTimer) clearTimeout(accessoryHoldTimer);
    accessoryHoldTimer = setTimeout(() => {
      accessoryHoldTimer = null;
      wornAccessory = null;
      render();
    }, randomBetween(AUTO_ACCESSORY_HOLD_MS));
  }

  function randomBetween([min, max]) {
    return min + Math.random() * (max - min);
  }

  /** 工具栏按钮集合变化时打一条日志，便于核对与原版的按钮数量 */
  let lastToolbarSignature = '';
  function logToolbarState() {
    const signature = Array.from(view.toolbar.children)
      .map((node) => node.id)
      .join(',');
    if (signature === lastToolbarSignature) return;
    lastToolbarSignature = signature;
    console.log(`[cladis] 工具栏按钮: [${signature}] 共 ${view.toolbar.children.length} 个`);
  }

  // ---- 状态写入器（对应上游各 setState）
  function setHovering(next) {
    if (hovering === next) return;
    hovering = next;
    render();
  }

  function setControlsVisible(next) {
    if (controlsVisible === next) return;
    controlsVisible = next;
    render();
  }

  function setTracking(next) {
    if (tracking === next) return;
    tracking = next;
    render();
  }

  /** 把一次采样的 (方向, 是否追踪) 经过去抖后写入状态 */
  function applyLookSample(result) {
    const debounce = Math.max(1, Number(lookProfile.debounce) || 1);
    const target = result.tracking ? normalizeLookDirection(result.direction) : null;
    const current = tracking ? lookDirection : null;
    if (target === current) {
      pendingLookTarget = null;
      pendingLookCount = 0;
      return;
    }
    if (pendingLookTarget === target) pendingLookCount += 1;
    else {
      pendingLookTarget = target;
      pendingLookCount = 1;
    }
    if (pendingLookCount < debounce) return;
    pendingLookTarget = null;
    pendingLookCount = 0;
    setTracking(target !== null);
    if (target !== null) setLookDirection(target);
  }

  /** 应用主进程下发的注视灵敏度档位 */
  function applyLookProfile(next) {
    if (!next || typeof next !== 'object') return;
    lookProfile = { ...lookProfile, ...next };
    if (!lookProfile.enabled) {
      pendingLookTarget = null;
      pendingLookCount = 0;
      setTracking(false);
    }
  }

  function setLookDirection(next) {
    if (lookDirection === next) return;
    lookDirection = next;
    render();
  }

  function setDragDirection(next) {
    if (dragDirection === next) return;
    dragDirection = next;
    render();
  }

  function setSwitchingToVoice(next) {
    if (switchingToVoice === next) return;
    switchingToVoice = next;
    render();
  }

  function cancelBootWaving() {
    if (bootTimer) {
      clearTimeout(bootTimer);
      bootTimer = null;
    }
    if (bootWaving) {
      bootWaving = false;
      render();
    }
  }

  function startBootWaving() {
    cancelBootWaving();
    bootWaving = true;
    bootTimer = setTimeout(() => {
      bootTimer = null;
      bootWaving = false;
      render();
    }, BOOT_WAVING_MS);
    render();
  }

  // ---- 邻居互动
  /**
   * 互动由**主进程**统一发牌：挨在一起（矩形间距 ≤ 50px）的两只会在同一时刻收到
   * 同一个 id、同一个 emoji，所以它们会一起转头对视、停顿一秒多、再一起冒出同一个符号。
   * 渲染器这边只负责按 id 去重后播放，不自己掷骰子 —— 否则两边会错拍。
   */
  function applyInteraction(next) {
    if (!next || typeof next !== 'object') {
      if (interaction) clearInteraction();
      return;
    }
    if (next.id === lastInteractionId) return;
    lastInteractionId = next.id;
    playInteraction(next);
  }

  function playInteraction(evt) {
    const side = evt.side ?? 'right';
    // 第一段：两只一起转头对上眼
    interaction = { token: (interactionToken += 1), side, emote: evt.emoji || '✨', stage: 'look' };
    interactionLook = SIDE_LOOK_DIRECTION[side] ?? null;
    if (emoteTimer) clearTimeout(emoteTimer);
    // 第二段：对视 EYE_CONTACT_MS 之后，一起冒出共同符号
    emoteTimer = setTimeout(() => {
      emoteTimer = null;
      if (!interaction) return;
      interaction = { ...interaction, stage: 'emote', token: (interactionToken += 1) };
      render();
    }, EYE_CONTACT_MS);
    render();
  }

  function clearInteraction() {
    if (emoteTimer) {
      clearTimeout(emoteTimer);
      emoteTimer = null;
    }
    interaction = null;
    interactionLook = null;
    render();
  }

  // ---- 动作
  function startVoice() {
    if (switchingToVoice) return;
    cancelBootWaving();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setControlsVisible(false);
    setSwitchingToVoice(true);
    const switchDelay = REDUCED_MOTION.matches ? 0 : VOICE_SWITCH_MS;
    voiceSwitchTimer = setTimeout(() => {
      voiceSwitchTimer = null;
      Promise.resolve(api.action({ action: 'startVoice' })).catch(() => setSwitchingToVoice(false));
      voiceResumeTimer = setTimeout(() => {
        voiceResumeTimer = null;
        setSwitchingToVoice(false);
      }, switchDelay + 500);
    }, switchDelay);
  }

  function toggleActivity() {
    cancelBootWaving();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    Promise.resolve(api.action({ action: 'toggleActivity' })).catch(() => {});
  }

  function updateLookFromEvent(event) {
    const result = lookFromElement(view.hitTarget, event.clientX, event.clientY);
    setLookDirection(result.direction);
    setTracking(result.tracking);
  }

  // ---- 指针 / 拖拽
  view.hitTarget.addEventListener('pointerenter', (event) => {
    cancelBootWaving();
    updateLookFromEvent(event);
    setHovering(true);
  });

  view.hitTarget.addEventListener('pointerleave', () => {
    setHovering(false);
    setTracking(false);
  });

  view.hitTarget.addEventListener('pointermove', (event) => {
    updateLookFromEvent(event);
    if (drag.pointerId !== event.pointerId) return;

    if (!drag.dragging) {
      const dx = event.screenX - drag.startX;
      const dy = event.screenY - drag.startY;
      if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      drag.dragging = true;
      Promise.resolve(api.action({ action: 'dragStart', screenX: drag.startX, screenY: drag.startY })).catch(() => {});
    }

    const step = dragDirectionBetween({ screenX: drag.lastX, screenY: drag.lastY }, { screenX: event.screenX, screenY: event.screenY });
    if (!step.accepted) return;
    drag.lastX = event.screenX;
    drag.lastY = event.screenY;
    if (step.direction) setDragDirection(step.direction);

    // 上游按 80ms 采样节流；这里同样合并到每帧最多一次
    pendingDragMoves.push({ screenX: event.screenX, screenY: event.screenY });
    if (dragMoveFrame === null) {
      dragMoveFrame = requestAnimationFrame(() => {
        dragMoveFrame = null;
        const last = pendingDragMoves.pop();
        pendingDragMoves.length = 0;
        if (last) Promise.resolve(api.action({ action: 'dragMove', screenX: last.screenX, screenY: last.screenY })).catch(() => {});
      });
    }
  });

  function endDrag(event) {
    if (drag.pointerId !== event.pointerId) return;
    const wasDragging = drag.dragging;
    drag.pointerId = null;
    drag.dragging = false;
    setDragDirection(null);
    setTracking(false);
    setHovering(false);
    if (dragMoveFrame !== null) {
      cancelAnimationFrame(dragMoveFrame);
      dragMoveFrame = null;
    }
    pendingDragMoves.length = 0;
    if (wasDragging) Promise.resolve(api.action({ action: 'dragEnd' })).catch(() => {});
  }

  view.hitTarget.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    cancelBootWaving();
    updateLookFromEvent(event);
    setDragDirection(null);
    drag.pointerId = event.pointerId;
    drag.startX = event.screenX;
    drag.startY = event.screenY;
    drag.lastX = event.screenX;
    drag.lastY = event.screenY;
    drag.dragging = false;
    try {
      view.hitTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 指针已被释放，忽略 */
    }
  });

  view.hitTarget.addEventListener('pointerup', endDrag);
  view.hitTarget.addEventListener('pointercancel', endDrag);
  view.hitTarget.addEventListener('lostpointercapture', (event) => {
    if (drag.pointerId === event.pointerId) endDrag(event);
  });

  view.hitTarget.addEventListener('dblclick', (event) => {
    event.preventDefault();
    cancelBootWaving();
    Promise.resolve(api.action({ action: 'openWorkbench' })).catch(() => {});
  });

  view.hitTarget.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    cancelBootWaving();
    drag.pointerId = null;
    drag.dragging = false;
    setDragDirection(null);
    Promise.resolve(api.action({ action: 'contextMenu' })).catch(() => {});
  });

  view.hitTarget.addEventListener('focus', () => setControlsVisible(true));
  view.hitTarget.addEventListener('blur', () => setControlsVisible(false));

  // 工具栏可见性挂在整窗上，鼠标移到工具栏按钮时才不会立刻消失
  // 工具栏常驻（与原版一致）：鼠标进入只是把显示状态再确认一次，离开不隐藏
  view.root.addEventListener('pointerenter', () => setControlsVisible(true));

  // ---- 主进程推送
  /** 把主进程下发的 state 应用到本地视图（bootstrap 与增量推送共用同一条路径） */
  function applyState(next) {
    const previousPetId = appearance.petId;
    state = next;
    applyLookProfile(state?.lookProfile);
    rotation = Number(state?.rotation) || 0;
    flip = typeof state?.flip === 'string' ? state.flip : 'none';
    manualPhase = typeof state?.manualPhase === 'string' ? state.manualPhase : 'auto';
    accessoryMode = typeof state?.accessoryMode === 'string' ? state.accessoryMode : 'auto';
    accessory = state?.accessory && typeof state.accessory === 'object' ? state.accessory : DEFAULT_ACCESSORY;
    accessoryPool = Array.isArray(state?.accessoryPool) ? state.accessoryPool : [];
    inputPhase = state?.inputPhase ?? 'idle';
    neighbors = Array.isArray(state?.neighbors) ? state.neighbors : [];
    syncAutoAccessory();
    render();
    syncIdleEye();
    if (previousPetId !== appearance.petId) resetIdleEye();
    applyInteraction(state?.interaction ?? null);
  }

  api.onState(applyState);

  api.onAppearance((next) => {
    appearance = next ?? DEFAULT_APPEARANCE;
    supportsLookTracking = appearance.supportsLookTracking !== false;
    sets = createAnimationSets(appearance);
    resetIdleEye();
    lastFrameSignature = '';
    render();
    syncIdleEye();
  });

  api.onPointerSample((sample) => {
    if (!supportsLookTracking || !lookProfile.enabled || !sample) {
      applyLookSample({ tracking: false, direction: lookDirection });
      setHovering(false);
      return;
    }
    const result = lookFromPointerSample(sample, lookProfile);
    applyLookSample(result);
    setHovering(result.hovering);
  });

  // ---- 启动
  (async () => {
    render();
    startBootWaving();
    try {
      const appearanceResult = await api.getAppearance();
      appearance = appearanceResult ?? DEFAULT_APPEARANCE;
      supportsLookTracking = appearance.supportsLookTracking !== false;
      sets = createAnimationSets(appearance);
      render();
    } catch (error) {
      console.error('[cladis] 宠物外观加载失败', error);
    }
    try {
      applyState(await api.bootstrap());
    } catch (error) {
      console.error('[cladis] 桌宠状态加载失败', error);
    }
    if (!readySent) {
      readySent = true;
      requestAnimationFrame(() => {
        Promise.resolve(api.action({ action: 'ready' })).catch((error) => console.error('[cladis] ready 上报失败', error));
      });
    }
  })();

  // 便于工作台/调试读取当前 motion
  window.__cladisPet = {
    getMotion: motion,
    getPhase: phase,
    getLookDirection: () => lookDirection,
    getTracking: () => tracking,
    getAppearance: () => appearance,
  };
}

boot();
