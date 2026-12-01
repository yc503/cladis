/**
 * 宠物工作台 —— 把逆向得到的全部动画资产与调度参数摆出来，便于逐项核对"是否完全还原"。
 */
const api = window.qoderDesktopPet;

const STATE_LABELS = {
  idle: ['空闲', '默认姿态，无会话活动时循环播放'],
  running: ['运行中', '会话 phase=running（agent 正在工作）'],
  waiting: ['等待确认', '会话 status=waiting，需要用户介入'],
  review: ['回顾', '会话 status=completed → phase=review'],
  failed: ['失败', '会话 status=failed / interrupted'],
  waving: ['打招呼', '窗口就绪后播放 2600ms（Me）'],
  jumping: ['跳跃', '指针悬停在宠物窗口内（hovering）'],
  runningLeft: ['拖拽向左', '拖拽中水平位移 ≤ -4px（ve）'],
  runningRight: ['拖拽向右', '拖拽中水平位移 ≥ +4px'],
  lookLeft: ['注视左侧', 'look 方向落在 180°~337.5° 区间时的合成分支'],
  lookRight: ['注视右侧', 'look 方向落在 0°~157.5° 区间时的合成分支'],
};

const IDLE_EYE_LABEL = ['怜眼/眨眼变体', 'idle 连续播放 2 个循环（2 × idle 时长）后替换 idle 动画'];

const PARAM_ROWS = [
  ['基础 sprite 边长', '<code>128</code> px（ge / w2r）', '动画画布 256×277，渲染时按 128×128 区域 object-fit: contain'],
  ['窗口额外高度', '<code>48</code> px（fe / yBt）', '底部工具栏区：窗口高 = spriteSize + 48'],
  ['尺寸换算', '<code>spriteSize = max(2, round(128 × pct/100 / 2) × 2)</code>', 'he / A2r：偶数化，避免半像素抖动'],
  ['尺寸调整保持底边', '<code>x = round(x + (w − w′)/2), y = y + h − h′</code>', 'k2r：水平居中 + 底边不动'],
  ['首次显示位置', '工作区右下角，内缩 <code>24</code> px（Ktt）', 'b2r'],
  ['指针采样间隔', '<code>80</code> ms（gmr）', '主进程 getCursorScreenPoint 轮询，值未变化不重复推送'],
  ['注视半径', '<code>max(40, min(w,h) × 0.38)</code>', '$=0.38，B=40；垂直容差 ±200px（we=400）'],
  ['方向量化', '<code>round(((atan2(dx,−dy)×180/π)+360) mod 360 / 22.5) mod 16</code>', 'H：16 方向，每档 22.5°'],
  ['拖拽判定阈值', '<code>4</code> px（v / ve）', 'me：不足 4px 视为未移动'],
  ['打招呼时长', '<code>2600</code> ms（Me）', 'ready 后播放 waving，悬停或拖拽会立即中断'],
  ['怜眼切换', 'idle 时长 × <code>2</code>（Le）', '克莱迪斯 2867ms × 2 = 5734ms；Qoduck 2734ms × 2 = 5468ms'],
  ['语音收起动画', '<code>160</code> ms（Ae）', '切换语音时 opacity→0、scale→0.72；prefers-reduced-motion 下为 0'],
  ['surface 就绪超时', '<code>10000</code> ms（xmr）', '超时仅告警，不重启'],
  ['surface 恢复退避', '<code>[250, 1000, 4000]</code> ms（cmr）', '稳定存活 60s（lmr）后重试计数清零'],
  ['语音后恢复延迟', '<code>200</code> ms（pmr）', '语音会话结束后延迟恢复桌宠'],
  ['气泡宽度', '默认 <code>280</code> px，范围 240–480，步进 20（PW/dWe/Y3t/Z3t）', 'aGe 校验：整数且符合步进'],
  ['气泡高度', '折叠 <code>68</code> px / 展开 <code>188</code> px', '圆角 20px，corner-shape: squircle'],
  ['窗口参数', "<code>frame:false transparent:true backgroundColor:'#00000000' hasShadow:false resizable:false skipTaskbar:true acceptFirstMouse:true alwaysOnTop:true</code>", 'alwaysOnTop 级别 win32 用 normal，darwin 用 floating'],
  ['关键渲染偏好', '<code>backgroundThrottling:false</code> · <code>contextIsolation:true</code> · <code>sandbox:true</code>', 'backgroundThrottling:false 保证窗口失焦时动画仍按 30fps 播放'],
  ['phase 优先级', '<code>{pending:0, running:1, failed:2, interrupted:2, completed:3}</code>（vit）', '取优先级最高者；同级取 updatedAt 最新'],
  ['状态映射', '<code>waiting→waiting · failed/interrupted→failed · completed→review · running→running</code>（rmr）', '无活动项 → phase=idle；intentVisible=false → phase=quiet'],
];

function card(stageHtml, name, meta) {
  return `<div class="wb-card">
    <div class="wb-card-stage">${stageHtml}</div>
    <div class="wb-card-name">${name}</div>
    <div class="wb-card-meta">${meta}</div>
  </div>`;
}

function renderPets(catalog, activePetId) {
  const host = document.getElementById('wb-pets');
  host.innerHTML = catalog.pets
    .map(
      (pet) =>
        `<button class="wb-pet-button" type="button" data-pet="${pet.petId}" data-active="${pet.petId === activePetId}">${pet.displayName}${pet.displayNameEn && pet.displayNameEn !== pet.displayName ? ` · ${pet.displayNameEn}` : ''}</button>`
    )
    .join('');
  for (const button of host.querySelectorAll('.wb-pet-button')) {
    button.addEventListener('click', async () => {
      const next = await api.setActivePet(button.dataset.pet);
      const appearance = await api.getAppearance();
      renderPets(next, next.activePetId);
      renderAnimations(appearance);
      renderLook(appearance);
    });
  }
}

function renderAnimations(appearance) {
  const host = document.getElementById('wb-animations');
  const base = appearance.baseUrl;
  const entries = Object.entries(appearance.animationSet).map(([key, value]) => ({
    key,
    value,
    label: STATE_LABELS[key]?.[0] ?? key,
    note: STATE_LABELS[key]?.[1] ?? '',
  }));
  entries.push({
    key: 'idle-eye',
    value: appearance.idleEye,
    label: IDLE_EYE_LABEL[0],
    note: IDLE_EYE_LABEL[1],
  });

  host.innerHTML = entries
    .map(({ key, value, label, note }) =>
      card(
        `<img src="${base + value.animatedSrc}" alt="${label}" title="${label}" />`,
        label,
        `${value.frames} 帧 · ${value.durationMs} ms · ${(value.durationMs / Math.max(1, value.frames)).toFixed(1)} ms/帧<br /><code>${value.animatedSrc}</code><br />${note}`
      )
    )
    .join('');
}

function renderLook(appearance) {
  const host = document.getElementById('wb-look');
  const base = appearance.baseUrl;
  host.innerHTML = appearance.lookFrameSet
    .map((src, index) => {
      const degrees = index * 22.5;
      return card(
        `<img src="${base + src}" alt="look-${index}" />`,
        `#${String(index).padStart(2, '0')} · ${degrees}°`,
        `<code>${src.split('/').pop()}</code>`
      );
    })
    .join('');
}

function renderParams() {
  const host = document.getElementById('wb-params');
  host.innerHTML = PARAM_ROWS.map(([name, value, note]) => `<tr><th>${name}</th><td>${value}<br /><span style="color:var(--muted)">${note}</span></td></tr>`).join('');
}

(async () => {
  renderParams();
  try {
    const [catalog, appearance] = await Promise.all([api.getCatalog(), api.getAppearance()]);
    renderPets(catalog, catalog.activePetId);
    renderAnimations(appearance);
    renderLook(appearance);
  } catch (error) {
    console.error('[cladis] 工作台初始化失败', error);
  }
})();
