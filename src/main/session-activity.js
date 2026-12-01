'use strict';
/**
 * 会话活动模型 + phase 推导 —— 逐行照搬 app.asar::out/main/electronMain.js @5922028 起的实现。
 *
 *   const vit = { pending:0, running:1, failed:2, interrupted:2, completed:3 };
 *   function tmr(t) {                        // 选出"最需要展示"的活动项
 *     const e = [...t].sort((i, r) => {
 *       const n = vit[i.status] - vit[r.status];
 *       return n === 0 ? r.updatedAt - i.updatedAt : n;
 *     })[0];
 *     return e ? { phase: rmr(e.status), activeChatSessionId: e.sessionId, activityAttention: imr(t) } : { phase: "idle" };
 *   }
 *   function imr(t) {                        // 气泡注意力：pending 优先于 error
 *     if (t.some(e => e.status === "waiting")) return "pending";
 *     if (t.some(e => e.status === "failed")) return "error";
 *   }
 *   function rmr(t) {                        // 状态 → 宠物动画 phase
 *     switch (t) {
 *       case "waiting": return "waiting";
 *       case "failed": case "interrupted": return "failed";
 *       case "completed": return "review";
 *       case "running": return "running";
 *     }
 *   }
 *
 * 本模块另外提供一个"演示会话"发生器，让没有 Qoder 会话的情况下也能触发全部动画分支。
 */
const { STATUS_ORDER } = require('./constants');

/** 与上游 rmr 完全一致；对上游未覆盖的 "pending" 补一个安全回退到 waiting */
function phaseForStatus(status) {
  switch (status) {
    case 'waiting':
      return 'waiting';
    case 'failed':
    case 'interrupted':
      return 'failed';
    case 'completed':
      return 'review';
    case 'running':
      return 'running';
    case 'pending':
      // 上游此分支无返回值（依赖 items 里不出现 pending）；这里保守落在 waiting，保持与 imr 的 "pending" 注意力一致
      return 'waiting';
    default:
      return 'idle';
  }
}

/** imr */
function activityAttention(items) {
  if (items.some((item) => item.status === 'waiting')) return 'pending';
  if (items.some((item) => item.status === 'failed')) return 'error';
  return undefined;
}

/** tmr */
function selectActivity(items) {
  const top = [...items].sort((a, b) => {
    const diff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    return diff === 0 ? b.updatedAt - a.updatedAt : diff;
  })[0];
  if (!top) return { phase: 'idle' };
  return {
    phase: phaseForStatus(top.status),
    activeChatSessionId: top.sessionId,
    activityAttention: activityAttention(items),
  };
}

/** 上游 smr：装配成推送给渲染器的 presentation state */
function buildPresentationState({ items, locale, intentVisible, placement, suspendedByVoice, collapsed, sizePercent }) {
  const derived = selectActivity(items);
  return {
    mode: 'agent',
    locale,
    phase: intentVisible ? derived.phase : 'quiet',
    placement,
    suspendedByVoice,
    activityAvailable: items.length > 0,
    activityExpanded: items.length > 0 && !collapsed,
    activityAttention: derived.activityAttention,
    sizePercent,
    activeChatSessionId: derived.activeChatSessionId,
  };
}

const DEMO_SESSION_ID = 'demo-session';
const DEMO_STEP_MS = 4000;

let demoSeq = 0;

class SessionActivitySource {
  constructor({ onChange }) {
    this.items = [];
    this.onChange = onChange;
    this.demoTimer = null;
    this.demoStep = 0;
  }

  snapshot() {
    return this.items.map((item) => ({ ...item }));
  }

  #emit() {
    this.onChange?.(this.snapshot());
  }

  #upsert(item) {
    const index = this.items.findIndex((existing) => existing.sessionId === item.sessionId);
    if (index >= 0) this.items[index] = { ...this.items[index], ...item, updatedAt: Date.now() };
    else this.items.push({ updatedAt: Date.now(), ...item });
    this.#emit();
  }

  setStatus(sessionId, status, patch = {}) {
    this.#upsert({ sessionId, status, ...patch });
    return this.snapshot();
  }

  remove(sessionId) {
    this.items = this.items.filter((item) => item.sessionId !== sessionId);
    this.#emit();
    return this.snapshot();
  }

  clear() {
    this.items = [];
    this.#emit();
    return this.snapshot();
  }

  /**
   * 演示会话：pending → running → waiting → completed（可选 failed 收尾）。
   * 每一步之间间隔 DEMO_STEP_MS，可通过 stopDemo 或再次调用打断。
   */
  startDemo({ failAtEnd = false } = {}) {
    this.stopDemo();
    const sessionId = `${DEMO_SESSION_ID}-${++demoSeq}`;
    const steps = [
      { status: 'pending', title: '正在准备会话', detail: '等待工作区就绪' },
      { status: 'running', title: '克莱迪斯正在写代码', detail: '正在编辑 src/app.ts' },
      { status: 'waiting', title: '需要你的确认', detail: '是否允许执行 npm run build？' },
      failAtEnd
        ? { status: 'failed', title: '构建失败', detail: 'exit code 1 · 3 个错误' }
        : { status: 'completed', title: '任务已完成', detail: '共修改 4 个文件' },
    ];
    let index = 0;
    const advance = () => {
      const step = steps[index++];
      this.setStatus(sessionId, step.status, step);
      if (index >= steps.length) {
        this.demoTimer = setTimeout(() => {
          this.demoTimer = null;
          this.remove(sessionId);
          this.demoStep = 0;
        }, DEMO_STEP_MS);
        return;
      }
      this.demoStep = index;
      this.demoTimer = setTimeout(advance, DEMO_STEP_MS);
    };
    advance();
    return { sessionId, steps: steps.length, stepMs: DEMO_STEP_MS };
  }

  stopDemo() {
    if (this.demoTimer) {
      clearTimeout(this.demoTimer);
      this.demoTimer = null;
    }
    this.demoStep = 0;
  }
}

module.exports = {
  phaseForStatus,
  activityAttention,
  selectActivity,
  buildPresentationState,
  SessionActivitySource,
  DEMO_SESSION_ID,
  DEMO_STEP_MS,
};
