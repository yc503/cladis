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
const EXTRA_HEIGHT = 48; // fe
const BOOT_WAVING_MS = 2600; // Me
const VOICE_SWITCH_MS = 160; // Ae
const IDLE_EYE_MULTIPLIER = 2; // Le
const FALLBACK_IDLE_DURATION_MS = 2734; // Ee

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
              <picture id="desktop-pet-picture">
                <source id="desktop-pet-still-source" media="(prefers-reduced-motion: reduce)" />
                <img id="desktop-pet-character" class="dp-character" alt="" draggable="false" />
              </picture>
              <img id="desktop-pet-look" class="dp-character" alt="" draggable="false" hidden />
            </span>
          </span>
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
  const picture = root.querySelector('#desktop-pet-picture');
  const stillSource = root.querySelector('#desktop-pet-still-source');
  const character = root.querySelector('#desktop-pet-character');
  const lookImage = root.querySelector('#desktop-pet-look');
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
    picture,
    stillSource,
    character,
    lookImage,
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
  // 上游工具栏是常驻的：原版 Qoder 桌宠窗口截图里，宠物正下方一直有那个圆形按钮。
  // hover / focus 只用于加强显示（CSS 里 data-controls-visible="true" 时 opacity 1）。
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

  const drag = { pointerId: null, startX: 0, startY: 0, lastX: 0, lastY: 0, dragging: false };
  let bootTimer = null;
  let idleEyeTimer = null;
  let voiceSwitchTimer = null;
  let voiceResumeTimer = null;
  let readySent = false;
  const pendingDragMoves = [];
  let dragMoveFrame = null;

  // ---- 派生量
  const phase = () => (state?.mode === 'agent' ? state.phase : 'idle'); // X
  const activityAvailable = () => !!(state?.mode === 'agent' && state.activityAvailable); // K
  const activityExpanded = () => !!(state?.mode === 'agent' && state.activityExpanded);
  const motion = () => (bootWaving && !hovering && !dragDirection ? 'waving' : resolveMotion(phase(), hovering, dragDirection, tracking)); // I
  const sizePercent = () => (state?.mode === 'agent' ? state.sizePercent : 100);

  function currentAsset() {
    if (!sets) return null;
    const key = resolveAnimationKey(motion());
    const table = appearance.source === 'builtin' && idleEyeOn ? { ...sets.animationSet, idle: sets.idleEye } : sets.animationSet;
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

  // ---- 渲染
  let lastFrameSignature = '';
  function render() {
    const currentMotion = motion();
    const currentPhase = phase();
    const isLook = currentMotion === 'look';
    const size = resolveSurfaceSize(sizePercent());
    const scale = sizePercent() / 100;

    view.root.dataset.switchingToVoice = String(switchingToVoice);
    view.root.dataset.suspendedByVoice = String(!!state?.suspendedByVoice);
    view.root.dataset.controlsVisible = String(controlsVisible);

    view.main.dataset.phase = currentPhase ?? 'idle';
    view.main.dataset.motion = currentMotion ?? 'idle';
    view.main.dataset.placement = state?.placement ?? 'anchored';
    if (isLook) view.main.dataset.lookDirection = String(normalizeLookDirection(lookDirection));
    else delete view.main.dataset.lookDirection;

    view.hitTarget.style.height = `${size.spriteSize}px`;
    view.spriteHost.style.width = `${BASE_SPRITE_SIZE}px`;
    view.spriteHost.style.height = `${BASE_SPRITE_SIZE}px`;
    view.sprite.style.transform = `scale(${scale})`;

    if (isLook) {
      const frame = sets?.lookFrameSet?.[normalizeLookDirection(lookDirection)];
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

    // 工具栏：与原版一致常驻显示（data-controls-visible 语义）
    const showControls = controlsVisible || activityAvailable();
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
  api.onState((next) => {
    const previousPetId = appearance.petId;
    state = next;
    applyLookProfile(state?.lookProfile);
    render();
    syncIdleEye();
    if (previousPetId !== appearance.petId) resetIdleEye();
  });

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
      state = await api.bootstrap();
      applyLookProfile(state?.lookProfile);
      render();
      syncIdleEye();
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
