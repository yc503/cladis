# 逆向记录：Qoder 桌面宠物「克莱迪斯」

本文记录 `cladis` 的全部逆向依据，便于复核「是否完全还原」。所有偏移均为提取出来的文件内
**字节偏移**（不是字符偏移），可用 `node tools/…` 里的切片脚本复现。

## 1. 目标环境

| 项 | 值 |
| --- | --- |
| 应用 | Qoder CN（Electron / VS Code fork） |
| 版本 | `0.5.21`（`%LOCALAPPDATA%\Qoder CN\Qoder CN Launcher\state.ini` → `targetVersion`） |
| 安装目录 | `D:\Qoder CN` |
| 主资源包 | `D:\Qoder CN\resources\app.asar` — 180,154,630 字节，6,308 条目，headerSize 1,652,928 |
| 主进程包 | `out/main/electronMain.js`（12,605,130 字符 / 13,151,226 字节） |
| 渲染进程 | `out/renderer/assets/*.js`、`*.css`、`*.webp` |
| preload | `out/preload/index.cjs` |

asar 解析方式：header pickle 中 `u32@4 = headerSize`、`u32@12 = jsonLen`，数据区起点 = `8 + headerSize`；
每个条目含 `offset` / `size` / `unpacked`。

宠物是**内置**的，不是 Petdex 安装的：`~/.petdex` 不存在，`~/.codex/pets` 为空，
内置 Skills 目录 `resources/extensions/qoder.desktop-pet-skill/` 只是提供 `petdex install` 的说明。

## 2. 身份定位

| 事实 | 证据 |
| --- | --- |
| petId = `kleidisDog` | `out/main/electronMain.js` @26417：`const vQ="qoduck", ewt="kleidisDog", …` |
| 内置宠物表 | @5922163：`[{petId:"qoduck",displayName:"Qoduck",source:"builtin",supportsLookTracking:!0},{petId:"kleidisDog",displayName:"CreditsGo",source:"builtin",supportsLookTracking:!0}]` |
| 简体中文名 = 克莱迪斯 | `out/renderer/assets/D8IC8era.js`：`kleidisDog:"克莱迪斯"`（en: `CreditsGo`，zh-TW: `克萊迪斯`） |
| 提示语 | 同文件：`kleidisTooltip:"希望你 Credits 管够"` |
| 默认宠物是 Qoduck | @5922201：`const wit=pK[0]`（`pK[0]` 即 qoduck） |

> 注意：`克莱迪斯`（kleidisDog）与 `Q 达鸭`（qoduck）是**两套不同的动画**，本项目的
> `assets/pets/` 同时归档了两套，默认选中克莱迪斯。

## 3. 动画素材表

克莱迪斯（`out/renderer/assets/amkOvibw.js` 的 `N` / `Z` / `z` 三个导出）：

| 状态 | 帧数 | 时长 (ms) | 帧间隔 | 归档文件名（动画 / 静态帧） |
| --- | --- | --- | --- | --- |
| idle | 86 | 2867 | 33.3 | `idle.webp` / `idle.still.webp` |
| running | 135 | 4500 | 33.3 | `running.webp` / `running.still.webp` |
| waiting | 96 | 3200 | 33.3 | `waiting.webp` / `waiting.still.webp` |
| review | 110 | 3667 | 33.3 | `review.webp` / `review.still.webp` |
| failed | 62 | 2067 | 33.3 | `failed.webp` / `failed.still.webp` |
| waving | 60 | 2000 | 33.3 | `waving.webp` / `waving.still.webp` |
| jumping | 66 | 2200 | 33.3 | `jumping.webp` / `jumping.still.webp` |
| runningLeft | 34 | 1133 | 33.3 | `running-left.webp` / `running-left.still.webp` |
| runningRight | 34 | 1133 | 33.3 | `running-right.webp` / `running-right.still.webp` |
| lookLeft | 38 | 1267 | 33.3 | `look-left.webp` / `look-left.still.webp`（静态帧复用 `look15`） |
| lookRight | 38 | 1267 | 33.3 | `look-right.webp` / `look-right.still.webp`（静态帧复用 `look0`） |
| idleEye | 75 | 2500 | 33.3 | `idle-eye.webp` / `idle-eye.still.webp` |
| look 方向帧 | 16 张 | — | — | `look/00.webp` … `look/15.webp` |

合计 **41 个文件**（11 状态 ×2 + 怜眼 ×2 + 16 方向 + …），全部为 animated WebP，
画布 256×277、30 fps、循环播放（`ANMF` 时基 33/34 ms，`alpha = y`）。

上游原文（`amkOvibw.js`，2,911 字节）：

```js
const N = {
  idle:        { animatedSrc: "idle-d24xaeJo.webp",        stillSrc: "idle-still-pQaYwoLe.webp" },
  running:     { animatedSrc: "running-BqtGFDyu.webp",     stillSrc: "running-still-z2tKxgpY.webp" },
  waiting:     { animatedSrc: "waiting-DO1hEa_Y.webp",     stillSrc: "waiting-still-FcYseAfq.webp" },
  review:      { animatedSrc: "review-Dc0cR2By.webp",      stillSrc: "review-still-C6Z_UYWw.webp" },
  failed:      { animatedSrc: "failed-D9fMMBN9.webp",      stillSrc: "failed-still-COqCfv4i.webp" },
  waving:      { animatedSrc: "waving-C4roHosk.webp",      stillSrc: "waving-still-daqnDblY.webp" },
  jumping:     { animatedSrc: "jumping-C-Axy96W.webp",     stillSrc: "jumping-still-DuMEqiyI.webp" },
  runningLeft: { animatedSrc: "running-left-BNO92l2O.webp",stillSrc: "running-left-still-DOppAM-H.webp" },
  runningRight:{ animatedSrc: "running-right-Dg_BLfBW.webp",stillSrc:"running-right-still-CwOK1xQv.webp" },
  lookLeft:    { animatedSrc: "look-180-337.5-BxPy1LC5.webp", stillSrc: "look15-BpYMIYnz.webp" },
  lookRight:   { animatedSrc: "look-000-157.5-DcBoRRyp.webp", stillSrc: "look0-1eFf1bS7.webp" },
};
const Z = { animatedSrc: "idleEye-B1EAAvTB.webp", stillSrc: "idleEye-still-DovN0jYy.webp" };
const z = [ "look0-1eFf1bS7", "look1-D9fn7muv", … , "look15-BpYMIYnz" ]; // 16 帧
export { Z as a, z as b, N as k };
```

Qoduck 一套定义在 `DA28LYDl.js` 的 `defaultDesktopPetAnimationSet` / `defaultDesktopPetLookFrameSet`，
帧数明显更少（idle 82 帧、waving 34 帧），本仓库一并归档到 `assets/pets/qoduck/`。

## 4. 渲染结构

上游渲染器（`out/renderer/assets/CeIsdKVD.js`，7,406 字节）里，宠物的 DOM 就是一层 `<img>`：

```jsx
<span className="absolute left-0 top-0 size-full origin-bottom" {…spriteProps}>
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcSet={asset.stillSrc} />
    <img src={asset.animatedSrc} draggable={false}
         className="block size-full object-contain pointer-events-none [-webkit-user-drag:none]" />
  </picture>
</span>
```

**动画不是 JS 逐帧绘制的**，而是浏览器原生播放 animated WebP —— 所以只要拿到同一批 `.webp`
文件，帧序、帧时长、循环方式就自动 100% 一致。本项目的 `js/desktop-pet-surface.js` 用的是同一结构。

组件树（`DA28LYDl.js` 的 `DesktopPet`）：

```
<main class="relative h-full min-h-44 w-full min-w-32 select-none"
      data-phase data-motion data-placement [data-look-direction]>
  <button class="relative h-32 w-full cursor-pointer border-0 bg-transparent p-0 outline-none active:cursor-grabbing">
    <span class="absolute left-1/2 top-0 size-32 -translate-x-1/2 overflow-visible">
       （look 模式 → 方向帧；否则 → 状态动画）
    </span>
  </button>
  <DesktopPetToolbar class="absolute bottom-1 left-1/2 -translate-x-1/2" />
</main>
```

`data-*` 属性带着 phase / motion / placement / lookDirection，transparent surface 的样式靠它们驱动。

## 5. 状态机

### 5.1 会话状态 → phase

`out/main/electronMain.js` @5922028：

```js
const vit = { pending: 0, running: 1, failed: 2, interrupted: 2, completed: 3 };
function tmr(t) {                       // 取"最需要展示"的活动项
  const e = [...t].sort((a, b) => {
    const n = vit[a.status] - vit[b.status];
    return n === 0 ? b.updatedAt - a.updatedAt : n;
  })[0];
  return e ? { phase: rmr(e.status), activeChatSessionId: e.sessionId, activityAttention: imr(t) }
           : { phase: "idle" };
}
function imr(t) {                       // 气泡注意力
  if (t.some(e => e.status === "waiting")) return "pending";
  if (t.some(e => e.status === "failed")) return "error";
}
function rmr(t) {
  switch (t) {
    case "waiting": return "waiting";
    case "failed": case "interrupted": return "failed";
    case "completed": return "review";
    case "running": return "running";
  }
}
```

推给渲染器的 presentation state（@5921xxx 的 `smr`）：

```js
{ mode: "agent", locale, phase: intentVisible ? phase : "quiet", placement, suspendedByVoice,
  activityAvailable: items.length > 0, activityExpanded: items.length > 0 && !collapsed,
  activityAttention, sizePercent, activeChatSessionId }
```

### 5.2 motion（渲染器决策链）

`CeIsdKVD.js`：

```js
const I = M && !l && !V ? "waving" : Pe(X, l, V, U);
// M = 刚启动(打招呼窗口)  l = hovering  V = 拖拽方向  U = 注视中  X = phase
function Pe(state, hovering, dragDirection, tracking) {
  return dragDirection ? `running-${dragDirection}`
       : tracking      ? "look"
       : hovering      ? "jumping"
       : state;
}
```

含义：**打招呼 > 拖拽 > 注视 > 悬停 > 会话状态**。任一时刻只有一条分支生效。

### 5.3 动画键映射与怜眼

```js
function resolveAnimationKey(motion) {   // 上游同名单函数
  running/waiting/review/failed/waving/jumping → 同名
  "running-left" → runningLeft   "running-right" → runningRight
  "look-left"    → lookLeft      "look-right"    → lookRight
  "look"         → idle          "idle"/"quiet"  → idle
}
const N = (pet.source === "builtin" && idleEyeOn) ? { ...animationSet, idle: idleEye } : animationSet;
```

怜眼触发（`Ee = 2734`、`Le = 2`；克莱迪斯走 `b ? 2867 : Ee` 分支）：

```js
setTimeout(() => setIdleEye(true), (petId === "kleidisDog" ? 2867 : 2734) * 2);
```

→ 克莱迪斯 **5734 ms** 后把 idle 换成怜眼动画；`petId` 变化或 motion 离开 idle 时立即复位。

### 5.4 拖拽方向

```js
const v = 4;
function me(from, to) {
  const dx = to.screenX - from.screenX, dy = to.screenY - from.screenY;
  return Math.abs(dx) < v && Math.abs(dy) < v
    ? { accepted: false, direction: null }
    : { accepted: true, direction: dx >= v ? "right" : dx <= -v ? "left" : null };
}
```

## 6. 注视追踪

`CeIsdKVD.js`：

```js
// 窗口内指针事件
function Se(element, clientX, clientY) {
  const r = element.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const radius = Math.max(40, Math.min(r.width, r.height) * 0.38);
  return H(clientX - cx, clientY - cy, dist => dist >= radius);
}
// 主进程推来的屏幕指针采样
function be(sample) {
  const n = Math.min(sample.bounds.width, sample.bounds.height);
  const cx = sample.bounds.x + sample.bounds.width / 2;
  const cy = sample.bounds.y + n / 2;
  const tol = 400 / 2;
  const radius = Math.max(40, n * 0.38);
  return { ...H(sample.screenX - cx, sample.screenY - cy,
                (d, dx, dy) => d >= radius && Math.abs(dx) <= tol && Math.abs(dy) <= tol),
           hovering: sample.screenX >= bounds.x && sample.screenX <= bounds.x + bounds.width &&
                     sample.screenY >= bounds.y && sample.screenY <= bounds.y + n };
}
function H(dx, dy, isTracking) {
  const deg = ((Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360;
  const dist = Math.hypot(dx, dy);
  return { direction: Math.round(deg / 22.5) % 16, tracking: isTracking(dist, dx, dy) };
}
```

主进程侧（@5930xxx 的 `CompanionOverlayMainService`）：

```js
const gmr = 80;   // 采样间隔
startPointerTracking() {
  if (this.timer || !this.petSupportsLookTracking || this.visibility !== "visible") return;
  this.lastPointerSample = undefined;
  this.publishPointerSample();
  this.timer = setInterval(() => this.publishPointerSample(), gmr);
}
publishPointerSample() {
  const cursor = screen.getCursorScreenPoint();
  const sample = { screenX: cursor.x, screenY: cursor.y, bounds: this.getBounds() };
  if (dedupe(C2r)(this.lastPointerSample, sample)) return;   // 值没变就不发
  this.lastPointerSample = sample;
  this.pointerSampleEmitter.fire(sample);
}
```

## 7. 窗口几何与属性

`out/main/electronMain.js` @5806249 / @5807430 / @5807570 / @5807747：

```js
const w2r = 128, yBt = 48;
function y2r(t) { const e = A2r(128 * t / 100); return { spriteSize: e, width: e, height: e + yBt }; }
function A2r(t) { return Math.max(2, Math.round(t / 2) * 2); }         // 偶数化
function b2r(t, e) { const i = xHe(e); return { x: t.x + t.width - i.width - 24,
                                               y: t.y + t.height - i.height - 24, ...i }; }  // 右下角内缩 24
function y$(t, e) { return { ...t, ...xHe(e) }; }                      // 只换尺寸
function k2r(t, e) { const i = xHe(e);                                  // 换尺寸保持底边 + 居中
  return { x: Math.round(t.x + (t.width - i.width) / 2), y: t.y + t.height - i.height, ...i }; }
function fpe(t, e) { /* 夹回工作区 */ }
```

窗口创建参数（浮动 Surface 平台适配器 @1618950，桌宠走的正是这条路径）：

```js
new BrowserWindow({
  ...bounds, title, show: false, frame: false, transparent: true, backgroundColor: "#00000000",
  hasShadow: false, resizable: false, movable: placement !== "screen-top",
  enableLargerThanScreen: placement === "screen-top",
  minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
  acceptFirstMouse: true, alwaysOnTop: true, focusable: spec.focusable ?? false,
  ...(platform === "darwin" ? { type: "panel" } : {}),
  webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
                    backgroundThrottling: false, webSecurity: true,
                    allowRunningInsecureContent: false, spellcheck: false, zoomFactor: 1,
                    devTools: developerToolsEnabled },
});
win.setMenuBarVisibility(false);
win.setAlwaysOnTop(true, platform === "darwin" ? (level ?? "floating") : "normal");
win.webContents.setIgnoreMenuShortcuts(true);
win.webContents.setVisualZoomLevelLimits(1, 1);
```

桌宠 surface 的注册参数（@5930xxx）：`surfaceId = "desktop-pet"`（`const Rn`，@5924836）、
`title = "Qoder Desktop Pet"`、`focusable: true`、`backgroundPolicy: "throttle-when-hidden"`。

surface 生命周期常量：`cmr = [250, 1000, 4000]`（恢复退避）、`lmr = 60000`（稳定 60 s 后清零重试计数）、
`xmr = 10000`（就绪超时）、`pmr = 200`（语音后恢复延迟）。

## 8. IPC 通道

`out/main/chunks/OXDXgggE.js`（51,484 字节）里的完整表，本项目逐字沿用：

| 通道 | 方向 |
| --- | --- |
| `desktop-pet:bootstrap` | 渲染器 → 主进程（invoke） |
| `desktop-pet:appearance-get` | 渲染器 → 主进程 |
| `desktop-pet:get-enabled` / `set-enabled` / `enabled-changed` | 双向 |
| `desktop-pet:get-size-percent` / `set-size-percent` | 双向 |
| `desktop-pet:get-activity-width` / `set-activity-width` | 双向 |
| `desktop-pet:get-catalog` / `set-active-pet` / `catalog-changed` | 双向 |
| `desktop-pet:action` | 渲染器 → 主进程 |
| `desktop-pet:state` | 主进程 → 渲染器 |
| `desktop-pet:pointer-sample` | 主进程 → 渲染器 |
| `desktop-pet:appearance-changed` | 主进程 → 渲染器 |
| `desktop-pet:voice-requested` | 主进程 → 渲染器 |
| `companion-activity:bootstrap` / `action` / `state` | 气泡窗口 |

渲染器侧 `action` 的取值（`CeIsdKVD.js`）：`ready`、`startVoice`、`toggleActivity`、
`dragStart` / `dragMove` / `dragEnd`、`openWorkbench`、`contextMenu`、`hide`。

## 9. 气泡

* 宽度：`PW = 280` 默认；合法值 `240 … 480`、步进 20（`dWe = 240, Y3t = 480, Z3t = 20`，
  校验函数 `aGe(t) = t >= 240 && t <= 480 && (t - 240) % 20 === 0`）
* 高度：折叠 68 px / 展开 188 px；圆角 20 px、`corner-shape: squircle`
* 宽度变量：`w-[var(--q60f6e4,280px)]`
* 位置：由桌宠窗口 bounds 推导（`Wtt`，锚点 180×180），贴在宠物正上方并水平居中

## 10. 常量总表

| 名称 | 上游符号 | 值 | 出处 |
| --- | --- | --- | --- |
| 基础 sprite | `ge` / `w2r` | 128 px | 渲染器 / @5806249 |
| 额外高度 | `fe` / `yBt` | 48 px | 同上 |
| 偶数化 | `he` / `A2r` | `max(2, round(v/2)*2)` | 同上 |
| 右下内缩 | `Ktt` | 24 px | @5807160 |
| 指针采样 | `gmr` | 80 ms | @5929721 |
| 就绪超时 | `xmr` | 10000 ms | @5929721 |
| 恢复退避 | `cmr` | 250 / 1000 / 4000 ms | @5924950 |
| 恢复清零窗口 | `lmr` | 60000 ms | @5924950 |
| 语音恢复延迟 | `pmr` | 200 ms | @5929721 |
| 打招呼时长 | `Me` | 2600 ms | `CeIsdKVD.js` |
| 语音收起动画 | `Ae` | 160 ms | `CeIsdKVD.js` |
| 怜眼倍率 | `Le` | 2 | `CeIsdKVD.js` |
| Qoduck idle 时长 | `Ee` | 2734 ms | `CeIsdKVD.js` |
| 拖拽阈值 | `v` / `ve` | 4 px | `CeIsdKVD.js` |
| 注视半径比例 | `$` | 0.38 | `CeIsdKVD.js` |
| 注视半径下限 | `B` | 40 px | `CeIsdKVD.js` |
| 垂直容差 | `we` | 400（半宽 200） | `CeIsdKVD.js` |
| 方向档位 | — | 22.5° × 16 | `H()` |
| 会话优先级 | `vit` | pending 0 / running 1 / failed 2 / interrupted 2 / completed 3 | @5922028 |

## 11. 存疑与已知差异

1. **`rmr("pending")` 无返回值**：上游 switch 未覆盖 `pending`，若活动项里出现该状态，
   `phase` 会是 `undefined`。本复刻版将其回退为 `waiting`（与 `imr` 的 `"pending"` 注意力一致），
   并在 `resolveAnimationKey` 加了 default 分支，避免动画缺帧。
2. **怜眼在 Qoduck 上复用同样时长**：上游 `idle-eye-CQQYqhz4` 与克莱迪斯的 `idleEye` 都是 75 帧 / 2500 ms，
   但怜眼触发用的是各自动作集的 idle 时长（2734 或 2867），本项目按各自目录的 `idle.durationMs` 计算。
3. **`supportsExactWindowSize`**：上游在部分平台用 CSS `scale()` 代替改窗口尺寸。本项目两条路都实现
   （窗口尺寸随 `sizePercent` 变、内层 sprite 同步 `scale`），与上游 Windows 行为一致。
4. **语音会话**：上游由 `liveVoiceService` 驱动；本复刻版用 1.8 s 模拟会话产生同样的状态迁移，
   仅此一处是模拟而非还原。
5. **位置持久化**：上游把 bounds 放在内存；本项目落盘（`userData/cladis-settings.json`），属便利性增强。
6. **「桌宠下方半截残留」的真实成因（已修复）**：`.dp-character` 缺 `position:absolute`。
   上游的 look 精灵与主精灵是 React 条件渲染（同一时刻只挂载一个元素），本项目两个元素共存、用 `hidden` 切换，
   于是 `<img id="desktop-pet-look">` 作为**块级元素被排在 `<picture>` 下方**（y=128），
   一旦转头就会在窗口底部露出一截被下边缘裁切的小狗头部 —— 实测落在 y=143..173、横向 x=21..103（宽约 82 px），
   肉眼就是"桌宠下面还有半截身体"。静止时 look 帧 `src` 为空所以看不见，**所以这个残影是间歇出现的**，
   早期把它误判成"透明窗口脏区"。
   修复：`.dp-character` 与 `.dp-sprite picture` 都改成 `absolute left-0 top-0 size-full`（与上游 `DesktopPetLookSprite`
   的 `absolute left-0 top-0 size-full origin-bottom` 一致），并补 `[hidden] { display: none !important }`
   （否则 `.dp-character{display:block}` 会压掉 `hidden` 属性，两个精灵会同时可见）。
   客观验证：窗口底部区域非黑像素 1429 → **648**（只剩下 toolbar 那个直径 28 px 的语音按钮）。
7. **透明窗口兜底（保险，不是上述残影的根因）**：① 整窗铺 `rgba(0,0,0,0.004)` 近乎不可见的底色；
   ② 去掉 `.dp-toolbar` 的 `backdrop-filter`（它要采样窗口背后的像素）；③ `setBounds` / `show` / `markReady`
   后调用 `webContents.invalidate()`；④ 可见期间每秒 `invalidate()` 一次（`PET_KEEP_CLEAN_INTERVAL_MS`）。
   对照用原版 Qoder 桌宠窗口截图逐像素比对过。
7. **注视灵敏度可调**：上游判定是「到宠物中心距离 ≥ `max(40, min(w,h)*0.38)`，且 |dx|、|dy| ≤ 200」
   即进入 `look`，**没有任何去抖**，80 ms 一采样、16 档方向反复跳 → 观感是一直摇头晃脑。
   本项目保留 `--look normal` 复现原样，默认 `calm`（贴身不追、方框 ±110、连续 3 次采样同向才换帧），
   另有 `off` / `eager`；右键菜单可切换，档位存 `lookSensitivity`。
8. **同屏多只桌宠**：上游只服务一只。本项目按 `--pets N`（1–12）创建 N 个独立 surface
   （独立窗口 / 动画 / 位置 / 拖拽 / 注视），首只沿用上游的 `desktop-pet` id，其余为 `desktop-pet-2…N`；
   摆放算法见 `geometry.initialBoundsFor`（首只仍是右下角内缩 24 px，其余向左依次排开、排满换行）。
   会话状态、宠物大小、气泡宽度等设置对所有实例共同生效。
9. **工具栏（逐项对齐原版）**：
   * 结构/样式取自上游 `FloatingIconToolbar`（`DA28LYDl.js`）：`h-7`（28 px）圆胶囊、
     `border border-border-tertiary` + `bg-bg-container`、`px-px py-0.5`、`gap-0.5`、
     `contain:layout paint`、宽度随按钮数过渡；按钮是 `size-6`（24 px）圆钮、neutral 态
     `bg-transparent text-text-secondary`（hover 才出 `bg-fill-secondary`）、图标 `size-3.5`（14 px）。
   * 语音按钮图标：**逐字取自** `cBoztZkN.js` 导出的 `Q` —— 四根长短不一的竖线（音频波形）：
     `M19.75 9H17.75V14.5H19.75V9ZM15.25 6.5H13.25V17.35H15.25V6.5ZM10.75 3.5H8.75V20H10.75V3.5ZM6.25 7.5H4.25V16.5H6.25V7.5Z`
   * 气泡开关按钮图标：`QoderArrowDownSLine`（`DA28LYDl.js` @758253），`rotateWhenCollapsed` →
     收起时 `rotate-180`；且只有存在会话活动时才出现（原版窗口截图里同样只有一个按钮，与此吻合）。
   * 两种按钮都常驻（原版 `data-controls-visible` 生效时即显示，宠物正下方一直看得到）。
   * 主题：上游 toolbar 走主题变量，浅色主题下就是"白胶囊 + 灰图标"（与原版窗口截图一致）；
     复刻版默认用浅色以对齐原版，需要深色时给 `#desktop-pet-root` 加 `data-theme="dark"`。
10. **精灵缩放锚点**：`spriteProps.style` 内联了 `transformOrigin:"center top"`（`CeIsdKVD.js`），
    它覆盖了 `DesktopPetSprite` className 上的 `origin-bottom`，所以本项目用 `center top`。
11. **用户数据目录固定为项目内 `.userdata`**：Electron 的单实例锁是按用户数据目录分配的，
   如果每次启动失败就换一个目录，就会出现「同一个桌面上跑出好几只桌宠」。固定目录后单实例锁才真正生效。
