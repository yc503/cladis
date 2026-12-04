# cladis — Qoder 桌面宠物「克莱迪斯」独立复刻版

把 Qoder CN 内置的桌面宠物 **克莱迪斯**（内部 petId `kleidisDog`，英文名 `CreditsGo`）从安装包里逆向出来，
做成一个可以直接运行的独立 Electron 项目：**动画素材、状态机、几何与调度参数 1:1 还原**。

## 装起来跑

```bash
git clone https://github.com/yc503/cladis.git
cd cladis
npm install
npm start
```

Windows 上也可以直接双击 `start.cmd`：缺依赖它会先 `npm install`，装完再启动。

**两个前置条件**

| 需要 | 说明 |
| --- | --- |
| Node.js ≥ 18 | 用来 `npm install` 和跑 Electron |
| Python ≥ 3.10 | 只有启动器 [tools/launch.py](tools/launch.py) 用，**只用标准库，不用 pip 装任何东西**。没装 Python 也能跑：`npm run start:electron`（或 `npx electron .`），只是少掉 `--pets` / `--look` / `--restart` 这几个参数 |

**国内下载慢**：仓库里带了 [.npmrc](.npmrc)，`npm install` 会自动走 npmmirror 镜像 —— Electron 二进制约 100 MB，走镜像快很多。想用官方源就删掉这个文件，功能不受影响。

**首次启动的回退提示**：某些 Windows 环境下 Electron 的沙箱初始化会失败，启动器发现进程没存活会自动改用 `--no-sandbox` 重试。日志里那句「默认参数下 Electron 没能存活，改用 --no-sandbox」是预期行为，不是报错。

启动器是 **Python 脚本** `tools/launch.py`（`npm start` 就是调用 `python -u tools/launch.py`），
也可以直接手动跑：

```bash
python tools/launch.py
python tools/launch.py --pets 3
```

启动后宠物出现在屏幕右下角，先播放 2600 ms 的打招呼动画，然后进入空闲；鼠标靠近时它会用 16 个方向帧盯着你的光标（与 Qoder 原版行为一致）。

### 启动参数

| 参数 | 说明 |
| --- | --- |
| `--pets <n>` / `--pets=<n>` | **同屏显示几只桌宠**（≥1，**不设上限**，默认 12）。也可以直接改 [tools/launch.py](tools/launch.py) 顶部的 `DEFAULT_PETS`，或用环境变量 `CLADIS_PET_COUNT=n`。启动之后还能右键「单只 → 复制这只」继续加，不用重启 |
| `--look normal\|calm\|off\|eager\|wide\|huge` | 注视追踪灵敏度。**`normal` 为默认 = 上游 Qoder 原样**（半径 `max(40, min(w,h)×0.38)`、±200 方框、80 ms 一采样、无去抖）；`calm` 安静些（贴身 72 px 不追、方框 ±110、3 次采样去抖）；`off` 完全不转头；`eager` ±320；`wide` ±700（半个屏幕）；`huge` ±2400（几乎全屏都在追） |
| `--restart` | 先让已经在跑的那只自己退出，再按当前参数重新拉起（改完 `DEFAULT_PETS` 后用它让新数量生效） |

```bash
npm start -- --pets 3                # 桌面上一排 3 只桌宠
npm start -- --look calm             # 如果嫌它转头太频繁，切到安静档
npm start -- --look huge             # 反过来，屏幕上任何位置它都盯着
npm start -- --look off              # 关掉注视追踪，只留动画状态机
```

多只桌宠各自是独立窗口：**动画、位置、拖拽、注视、品种、大小、旋转、饰品全部各管各的**，互不干扰；
气泡宽度、注视灵敏度这类全局设置对全部实例生效。

每只宠物记住自己的位置（`userData/cladis-settings.json` 里的 `bounds:desktop-pet-N`）和自己的外观配置
（同一份文件里的 `pets.desktop-pet-N`），重启后回到原样。


---

## 它复刻了什么

| 维度 | 还原内容 |
| --- | --- |
| 动画素材 | 克莱迪斯全部 11 个状态动画（animated WebP）+ 怜眼变体 + 16 张注视方向帧 + 每个状态对应的静态帧，共 41 个文件，**逐字节**从 `app.asar` 提取 |
| 播放方式 | 与上游一致：`<img>` 直接播放 animated WebP（30 fps、33/34 ms 一帧、256×277 画布），不做 JS 逐帧绘制 |
| 动画调度 | 上下文的 motion 决策链：打招呼 → 拖拽方向 → 注视 → 悬停 → 会话 phase，与上游 `Pe()` 完全一致 |
| 注视追踪 | 主进程每 80 ms 推送屏幕光标采样，渲染器按 `atan2(dx, −dy)` 量化为 16 方向、22.5° 一档；半径 `max(40, min(w,h)×0.38)`、垂直容差 ±200 px |
| 怜眼切换 | idle 连续播放 2 个循环后，用怜眼动画替换 idle（克莱迪斯 2867 ms × 2） |
| 窗口几何 | 128 px 基础 sprite、`+48` px 底部工具栏区、`spriteSize = max(2, round(128×pct/100/2)×2)`、改尺寸保持底边居中、首现在右下角内缩 24 px |
| 窗口属性 | 透明、无边框、置顶、不占任务栏、可拖拽、不可缩放；`backgroundThrottling:false` 保证失焦也不掉帧 |
| 交互 | 悬停跳跃、拖拽左右跑、拖拽结束吸附到当前显示器工作区、双击打开工作台、右键菜单、语音按钮（收起动画 opacity→0 / scale→0.72，160 ms） |
| 会话状态 | `phase` 由活动项优先级推导（pending < running < failed < completed），并驱动 running / waiting / review / failed 四套动画；会话气泡宽度 240–480（步进 20）、高 68/188 |

## 目录结构

```
cladis/
├─ assets/pets/
│   ├─ catalog.json           # 动画表（含每个状态的帧数/时长），由构建脚本生成
│   ├─ sources.json           # 原始 hash 文件名清单，便于比对上游版本
│   ├─ kleidisDog/            # 克莱迪斯：11 状态 + 怜眼 + look/00..15（16 方向帧）
│   └─ qoduck/                # Q 达鸭（Qoder 的另一只内置宠物，可切换）
├─ src/main/
│   ├─ main.js                # 应用装配、IPC、快捷键、菜单、演示会话、邻居互动、气泡闲聊
│   ├─ constants.js           # 逆向常量（附字节偏移出处）+ 本复刻版新增的档位表
│   ├─ geometry.js            # 窗口几何：y2r / b2r / k2r / fpe / Wtt / hk
│   ├─ pet-surface.js         # 桌宠窗口（含 80ms 指针采样、拖拽、恢复退避）
│   ├─ activity-surface.js    # 会话气泡窗口
│   ├─ pet-catalog.js         # 宠物目录与外观解析
│   ├─ session-activity.js    # 会话活动模型 + tmr/rmr/imr 状态推导
│   ├─ input-monitor.js       # 键鼠活动感应（键盘→运行中 / 点击→回顾 / 空闲 5 分钟→等待确认）
│   └─ settings.js            # 设置持久化（含每只宠物各自的品种 / 大小 / 旋转 / 饰品）
├─ src/preload/preload.js     # contextBridge：window.qoderDesktopPet / window.qoderCompanionActivity
├─ src/renderer/
│   ├─ index.html             # 桌宠 surface（html[data-surface=desktop-pet]）
│   ├─ activity.html          # 气泡 surface
│   ├─ workbench.html         # 宠物工作台（逐项核对动画与参数）
│   ├─ styles/                # surface.css 逐条对应上游 DesktopPetSurface 样式
│   └─ js/
│       ├─ desktop-pet-surface.js  # 渲染器状态机（对应上游 CeIsdKVD.js）
│       ├─ pointer-geometry.js     # H / be / Se / me 的等价实现
│       ├─ animation-set.js        # 动画表构建
│       ├─ activity.js             # 气泡渲染（含随机闲聊）
│       └─ workbench.js            # 工作台渲染
├─ tools/
│   ├─ launch.py              # 启动器（Python）：桌宠数量、--restart 实例交接、沙箱降级重试、固定 userData
│   ├─ input-watcher.ps1      # 键鼠钩子（WH_KEYBOARD_LL / WH_MOUSE_LL），给 input-monitor 用
│   └─ build_assets.mjs       # 素材归档脚本（可重跑）
├─ docs/
│   ├─ REVERSE-NOTES.md       # 逆向记录：文件、字节偏移、参数表、证据链
│   └─ PET-STATES.md          # 状态对照表：你做什么动作 → 它会是什么状态
├─ .npmrc                     # npm 与 Electron 二进制走 npmmirror 镜像（可删）
├─ start.cmd                  # Windows 双击启动：缺依赖先装再跑
└─ .gitignore
```

## 操作方式

| 操作 | 效果 |
| --- | --- |
| 鼠标靠近 / 悬停 | 注视（16 方向帧） / 跳跃；灵敏度见 `--look` |
| 按住拖拽 | 左右跑动动画，松手后吸附在工作区内 |
| 双击宠物 | 打开宠物工作台 |
| 右键宠物 | 右键菜单，见下 |
| **敲键盘 / 点鼠标 / 长时间不动** | **运行中 / 回顾 / 等待确认** —— 完整对照表见 [docs/PET-STATES.md](docs/PET-STATES.md) |
| **两只挨在一起（≤ 50px）** | **对视 1.8 秒 → 两只一起冒出同一个符号** |
| 悬停工具栏 · 麦克风 | 模拟语音会话（收起宠物 → 结束后 200 ms 恢复）。工具栏默认隐藏，右键可打开 |
| 悬停工具栏 · 箭头 | 展开 / 收起会话气泡 |

### 右键菜单

```
打开宠物工作台…
──────────────────────────────
单只 ▸   尺寸 / 饰品 / 旋转·翻转 / 状态 / 品种 / 复制这只 / 隐藏这只 / 移除这只
全部 ▸   尺寸 / 饰品 / 旋转·翻转 / 状态 / 隐藏全部
──────────────────────────────
气泡宽度 ▸    240 / 280 / 320 / 400 / 480 px
注视追踪 ▸    关闭 / 安静 / 原版 Qoder / 敏感 / 广域 ±700 / 全屏 ±2400
──────────────────────────────
显示宠物浮动工具栏          （默认关 —— 一排桌宠时下方会拖出一串重复的小图标）
键鼠活动感应               （默认开）
气泡随机说点什么            （默认开）
──────────────────────────────
演示：模拟一次会话流程 / 模拟失败会话 / 展开收起气泡 / 清除会话活动
退出 cladis
```

* **单只**下的每一项只作用于你右键的那一只；**全部**作用于屏幕上所有宠物。
* **尺寸**给了 10% / 20% / 50% / 90% / 100% / 150% 六档
  （想加别的档位改 [constants.js](src/main/constants.js) 里的 `SIZE_PERCENT_PRESETS`；
  校验本身仍接受 10~150 的任意整数，手改配置文件不会被拒）。
  10% 就是很小一只，想抓它得瞄准点。
* **旋转 / 翻转**是一组互斥选项：不旋转 / 90° / 180° / 270° / 水平翻转（左右镜像）/ 垂直翻转（上下颠倒）。
  选了角度就自动取消翻转，反之亦然。
* **饰品**只做**头部装饰**（帽子 / 发饰 / 停在头上的小家伙）。另有「随机出现」——
  它会隔一阵子自己挑一个戴上，戴一会儿再摘，而且**不是每只都有**。
* **状态**可以把它钉在任意一个动画上，方便看它长什么样。
* **复制这只**会把品种、大小、旋转、饰品一起复制过去，摆在它旁边 —— 数量想加多少加多少。

快捷键（本地复刻版加的，用来触发上游那套状态机）：

| 快捷键 | 效果 |
| --- | --- |
| `Ctrl+Alt+D` | 演示一次完整会话：pending → running → waiting → completed |
| `Ctrl+Alt+F` | 演示失败会话（触发 failed 动画） |
| `Ctrl+Alt+A` | 展开 / 收起会话气泡 |
| `Ctrl+Alt+H` | 显示 / 隐藏宠物 |
| `Ctrl+Alt+W` | 打开宠物工作台 |
| `Ctrl+Alt+1..5` | 手动切到 idle / running / waiting / review / failed |

## 常见问题

**改了 `DEFAULT_PETS` 再启动，桌面上还是原来的数量？**

宠物数量只在应用启动时生效。`.userdata` 里有 Chromium 的单实例锁：**已经有一只在跑时，新启动的进程会被它接管并立刻退出**（exit 0），
这是正常行为而不是崩溃（`0xc0000005` / `2147483651` 这类非 0 退出码才是真的起不来）。让新数量生效：

```bash
python tools/launch.py --restart
```

`--restart` 不发杀进程命令，而是用 `--cladis-quit` 参数让已有实例自己退出（所以不会误伤 Qoder CN 自带的那只桌宠），
等它的窗口真的收掉之后再拉起新实例。

**启动输出里出现「启动进程干净退出（exit 0）」或「被已有实例接管」？**

同上，说明桌面上已经有一只了。只有非 0 退出码才会被当成启动失败并触发 `--no-sandbox` 降级重试。

**排查启动问题**

`CLADIS_DIAG=1` 会把主进程的启动、单实例交接、退出握手过程写进项目根的 `cladis-diag.log`
（Electron 在 Windows GUI 模式下主进程的 console 输出不一定能回到父进程管道，只能落盘看）：

```bash
CLADIS_DIAG=1 python tools/launch.py --restart
```

同一个日志还能用来核对**右键菜单到底长什么样** —— 加 `--dump-menu` 会把真正交给 Electron 的
菜单模板（含全部子菜单层级）写进去，不用真去点：

```bash
CLADIS_DIAG=1 python tools/launch.py --restart --dump-menu
```

## 本复刻版加的东西（超出上游的部分）

上游只有「一只宠物 + 三档大小 + 四档注视」，下面这些是这里额外做的，默认都开，右键菜单可关：

| 功能 | 说明 |
| --- | --- |
| **数量不设上限** | `--pets N` 想开多少开多少；运行中还能「单只 → 复制这只」继续加，不用重启 |
| **每只各管各的** | 品种 / 大小（10%~150%）/ 旋转（90°/180°/270°）/ 饰品全部按只存，互不影响 |
| **头部小饰品** | 18 种 emoji 头饰。除了手动指定，还有「随机出现」：每 30–120 秒掷一次骰子，55% 概率给自己戴一个，戴 20–70 秒再摘 —— 所以同一时刻通常只有部分宠物戴着东西 |
| **键鼠活动感应** | 键盘 → 运行中、点击 → 回顾、空闲 5 分钟 → 等待确认。见 [docs/PET-STATES.md](docs/PET-STATES.md) |
| **挨在一起就互动** | 两只间距 ≤ 50px 时，按随机间隔（9–26 秒）一起转对视 1.8 秒，然后一起冒出同一个符号 |
| **外观与本体绑定** | 饰品的位置不是固定值，是按动画帧量出来的部件坐标，并且跟着状态补偿 —— 宠物低头时帽子也下去 |
| **气泡随机闲聊** | 没活干时每 60–180 秒冒一句可爱 / 治愈 / AI 科普 / 表情包的小话，停留 30 秒 |
| **注视档位加两档** | `wide`（±700，半个屏幕）和 `huge`（±2400，几乎全屏都在追） |
| **工具栏默认关** | 上游是常驻的悬浮按钮，一排桌宠时下方会拖出一串重复图标，这里改成默认隐藏 |

其中**键鼠活动感应**要单独说一句：Electron 只能拿到「系统空闲了多少秒」，分不出输入类型，
所以 Windows 下额外起了一个 PowerShell 子进程（[tools/input-watcher.ps1](tools/input-watcher.ps1)），
用 `WH_KEYBOARD_LL` / `WH_MOUSE_LL` 两个低层钩子区分键盘和鼠标。钩子回调里只改一个标志位
（低层钩子有 300 ms 超时限制，回调里绝不能做 I/O），真正的打印放在消息泵的空闲间隙。
拿不到钩子（非 Windows、或者执行策略拦住脚本）时会自动降级成「只做空闲检测」，不影响其它功能。

> 顺带记一笔踩过的坑：最早是用 `GetAsyncKeyState` 轮询的，实测在中文输入法和后台程序干扰下
> 会把退格键之类的键反复报成「刚按下」，桌宠会一直卡在「运行中」。换成钩子之后干净了。
>
> 另一个坑是编码：`Add-Type -TypeDefinition` 把 C# 源码写成临时 `.cs` 时用的是系统 ANSI 编码，
> 而 csc 按 UTF-8 读 —— 所以 `input-watcher.ps1` 里**一个非 ASCII 字符都不能有**，
> 否则编译直接失败。这个文件的说明因此全部写成英文，中文解释放在这里。

## 与上游的取舍

* **会话数据源**：上游接 Qoder 的 `chatSessionService`；复刻版用 `session-activity.js` 里的活动模型 + 演示发生器，接口与状态推导完全相同。
* **语音**：上游接 `liveVoiceService`（独立 overlay 窗口）；复刻版用一个 1.8 s 的模拟会话产生同样的 `suspendedByVoice` 状态迁移。
* **气泡**：上游是独立浮动 surface（本复刻版同样是独立窗口，位置算法一致）。
* **位置持久化**：上游把 bounds 存在内存；复刻版落盘到 `userData/cladis-settings.json`，重启后仍在原位置（便利性增强）。
* **注视追踪**：与上游逐字一致 —— 上游的条件是「到宠物中心距离 ≥ `max(40, min(w,h)×0.38)`，且 |dx|、|dy| ≤ 200」就切到 look，本项目默认行为完全相同（`--look normal`，无去抖、80 ms 一采样、16 档方向）。另外提供 `calm` / `off` / `eager` 三个可选档位，仅在使用时偏离上游。
* **残影修复**：**真因是布局而不是脏区** —— 上游的 look 精灵与主精灵是 React 条件渲染，本项目两个元素共存，
  `.dp-character` 少了 `position:absolute`，look 帧就被按块级流排在主精灵**下方**（y=128），
  转头时在窗口底部露出一截被裁切的小狗头部（这就是"桌宠下方半截残留"）。已把两个精灵都改成
  `absolute left-0 top-0 size-full`（与上游一致）并补 `[hidden]{display:none!important}`。
  另外做了透明窗口兜底：整窗 1/255 底色、去掉工具栏 `backdrop-filter`、`setBounds/show/markReady` 后
  以及可见期间每秒各 `invalidate()` 一次。验证：窗口底部非黑像素 1429 → 648。

## 素材来源与再生成

素材全部来自本机安装的 Qoder CN：

```
D:\Qoder CN\resources\app.asar
  out/renderer/assets/amkOvibw.js     → 克莱迪斯的动画表（N/Z/z 三个导出）
  out/renderer/assets/DA28LYDl.js     → Qoduck 的动画表
  out/renderer/assets/*.webp          → 动画与静态帧本体
```

`tools/build_assets.mjs` 记录了「原始文件 → 目标文件」的完整映射，重跑即可从提取目录重新归档：

```
node tools/build_assets.mjs <app.asar 提取出的 renderer/assets 目录>
```

细节见 [docs/REVERSE-NOTES.md](docs/REVERSE-NOTES.md)。
