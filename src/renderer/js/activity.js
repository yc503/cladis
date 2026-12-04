/**
 * 会话气泡渲染器 —— 对应上游 CompanionActivity 渲染端。
 * 数据来自主进程 companion-activity:state；展示顺序沿用上游 vit 优先级
 * （pending < running < failed < completed，同级取更新时间最新）。
 */
const api = window.qoderCompanionActivity;

const root = document.getElementById('activity-root');
const STATUS_ORDER = { pending: 0, running: 1, failed: 2, interrupted: 2, completed: 3 };
const STATUS_LABEL = {
  pending: '排队中',
  running: '进行中',
  waiting: '等待确认',
  completed: '已完成',
  failed: '失败',
  interrupted: '已中断',
};

let state = { items: [], collapsed: true, width: 280, locale: 'zh' };

function topItem() {
  return [...state.items].sort((a, b) => {
    const diff = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
    return diff === 0 ? 0 : diff;
  })[0];
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function render() {
  const items = state.items;
  const chatterText = state.chatter || '';
  // 没有会话活动、只有闲聊时，「说话」的就是克莱迪斯自己
  const isChatter = items.length === 0 && !!chatterText;
  const collapsed = state.collapsed || (items.length === 0 && !chatterText);
  const top = topItem();
  document.documentElement.style.setProperty('--activity-width', `${state.width}px`);
  document.documentElement.style.setProperty('--activity-height', collapsed ? '68px' : '188px');

  const head = isChatter
    ? `<span class="activity-dot" data-status="chatter"></span>
       <span class="activity-title">克莱迪斯</span>`
    : top
      ? `<span class="activity-dot" data-status="${top.status === 'waiting' ? 'waiting' : top.status}"></span>
       <span class="activity-title">${escapeHtml(top.title || STATUS_LABEL[top.status] || '会话')}</span>
       <span class="activity-count">${items.length > 1 ? `${items.length} 项` : ''}</span>`
      : '<span class="activity-dot"></span><span class="activity-title">暂无会话</span>';

  root.innerHTML = `
    <div class="activity-bubble" data-collapsed="${collapsed}" data-chatter="${isChatter}">
      <div class="activity-header">
        ${head}
        <button class="activity-toggle" type="button" title="${collapsed ? '展开' : '收起'}" aria-label="${collapsed ? '展开' : '收起'}" ${isChatter ? 'hidden' : ''}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 15l6-6 6 6" />
          </svg>
        </button>
      </div>
      ${
        isChatter
          ? `<div class="activity-collapsed-line activity-chatter">${escapeHtml(chatterText)}</div>`
          : collapsed
            ? `<div class="activity-collapsed-line">${escapeHtml(top?.detail || '')}</div>`
            : `<div class="activity-list">
              ${
                items.length === 0
                  ? '<div class="activity-empty">暂无进行中的会话活动</div>'
                  : items
                      .map(
                        (item) => `
                <div class="activity-item" data-status="${item.status}">
                  <div class="activity-item-title">${escapeHtml(item.title || STATUS_LABEL[item.status] || '')}</div>
                  <div class="activity-item-detail">${escapeHtml(item.detail || '')}</div>
                </div>`
                      )
                      .join('')
              }
            </div>`
      }
    </div>
  `;

  root.querySelector('.activity-toggle')?.addEventListener('click', () => {
    Promise.resolve(api.action({ action: 'toggleCollapsed' })).catch(() => {});
  });
}

api.onState((next) => {
  state = { ...state, ...next };
  render();
});

(async () => {
  try {
    const initial = await api.bootstrap();
    state = { ...state, ...initial };
    render();
  } catch (error) {
    console.error('[cladis] 气泡初始化失败', error);
  }
  Promise.resolve(api.action({ action: 'ready' })).catch(() => {});
})();
