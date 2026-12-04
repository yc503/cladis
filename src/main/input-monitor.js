'use strict';
/**
 * 输入感知 —— 把「用户此刻在干什么」映射成宠物动画。
 *
 *   keyboard → running（运行中）
 *   mouse    → review（回顾）
 *   空闲 ≥ 5 分钟 → waiting（等待确认）
 *
 * 两条腿：
 *   1. 空闲检测 —— Electron 自带的 powerMonitor.getSystemIdleTime()，跨平台、零依赖。
 *      「5 分钟没有任何输入」就是它的返回值 ≥ 300。
 *   2. 键鼠区分 —— Electron / Node 都没有全局输入钩子，Windows 上起一个 PowerShell
 *      子进程轮询 GetAsyncKeyState（tools/input-watcher.ps1）。拿不到就降级：
 *      只剩空闲检测，phase 只会在 idle / waiting 之间走。
 *
 * 这里只管「输入相位」，不碰会话状态；两边的优先级由渲染器的 effectivePhase() 决定 ——
 * 有真实会话时以会话为准，输入相位只在空闲时露头。
 */
const path = require('node:path');
const { spawn } = require('node:child_process');
const { powerMonitor } = require('electron');
const { INPUT_IDLE_WAITING_MS, INPUT_PHASE_HOLD_MS, INPUT_IDLE_POLL_MS } = require('./constants');

/** 输入相位取值 */
const INPUT_PHASE_IDLE = 'idle';
const INPUT_PHASE_RUNNING = 'running';
const INPUT_PHASE_REVIEW = 'review';
const INPUT_PHASE_WAITING = 'waiting';

class InputActivityMonitor {
  constructor({ scriptPath, logger, enabled = true }) {
    this.scriptPath = scriptPath ?? path.join(__dirname, '..', '..', 'tools', 'input-watcher.ps1');
    this.logger = logger;
    this.enabled = enabled;
    this.onChange = null;

    this.child = null;
    this.childReady = false;
    this.childAvailable = process.platform === 'win32';
    this.stdoutBuffer = '';

    this.idleTimer = null;
    this.holdTimer = null;

    this.lastInputKind = null;
    this.lastInputAt = 0;
    this.systemIdleSeconds = 0;
    this.phase = INPUT_PHASE_IDLE;
  }

  setOnChange(handler) {
    this.onChange = handler;
  }

  start() {
    if (!this.enabled) return;
    this.startIdlePolling();
    this.startWatcher();
    this.#recompute();
  }

  stop() {
    this.stopIdlePolling();
    this.stopWatcher();
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    this.lastInputKind = null;
    this.lastInputAt = 0;
    this.#setPhase(INPUT_PHASE_IDLE);
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) this.start();
    else this.stop();
  }

  // ------------------------------------------------------------ 空闲检测

  startIdlePolling() {
    if (this.idleTimer) return;
    this.pollIdle();
    this.idleTimer = setInterval(() => this.pollIdle(), INPUT_IDLE_POLL_MS);
  }

  stopIdlePolling() {
    if (!this.idleTimer) return;
    clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  pollIdle() {
    try {
      this.systemIdleSeconds = powerMonitor.getSystemIdleTime();
    } catch {
      this.systemIdleSeconds = 0;
    }
    this.#recompute();
  }

  // ------------------------------------------------------------ 键鼠监听

  startWatcher() {
    if (this.child || !this.childAvailable) return;
    // 脚本自己装 WH_KEYBOARD_LL / WH_MOUSE_LL 低层钩子，不需要轮询间隔参数
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.scriptPath,
    ];
    let child;
    try {
      child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      this.childAvailable = false;
      this.logger?.warn(`键鼠监听不可用（${error.message}），只做空闲检测`);
      return;
    }
    this.child = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.#consumeStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) this.logger?.warn(`键鼠监听输出：${text.split('\n')[0]}`);
    });
    child.on('error', (error) => {
      this.childAvailable = false;
      this.logger?.warn(`键鼠监听启动失败（${error.message}），只做空闲检测`);
      this.child = null;
    });
    child.on('exit', (code) => {
      this.child = null;
      this.childReady = false;
      if (code !== 0 && code !== null) {
        this.childAvailable = false;
        this.logger?.warn(`键鼠监听退出（code ${code}），只做空闲检测`);
      }
    });
  }

  stopWatcher() {
    const child = this.child;
    this.child = null;
    this.childReady = false;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        /* 进程可能已经自己退了 */
      }
    }
  }

  #consumeStdout(chunk) {
    this.stdoutBuffer += chunk;
    let index = this.stdoutBuffer.indexOf('\n');
    while (index >= 0) {
      const line = this.stdoutBuffer.slice(0, index).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1);
      if (line === 'mouse') this.#noteInput('mouse');
      else if (line === 'key') this.#noteInput('keyboard');
      else if (line === 'ready') {
        this.childReady = true;
        this.logger?.info('键鼠监听已就绪：键盘 → 运行中，鼠标点击 → 回顾');
      } else if (line === 'failed') {
        this.childAvailable = false;
        this.logger?.warn('键鼠钩子没装上，只做空闲检测（键盘/鼠标不会切换动画）');
      }
      index = this.stdoutBuffer.indexOf('\n');
    }
    // 防止异常情况下缓冲区无限增长
    if (this.stdoutBuffer.length > 4096) this.stdoutBuffer = '';
  }

  #noteInput(kind) {
    this.lastInputKind = kind;
    this.lastInputAt = Date.now();
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.#recompute();
    }, INPUT_PHASE_HOLD_MS);
    this.#recompute();
  }

  // ------------------------------------------------------------ 相位计算

  #recompute() {
    if (!this.enabled) {
      this.#setPhase(INPUT_PHASE_IDLE);
      return;
    }
    const idleWaiting = this.systemIdleSeconds >= Math.round(INPUT_IDLE_WAITING_MS / 1000);
    if (idleWaiting) {
      this.#setPhase(INPUT_PHASE_WAITING);
      return;
    }
    if (this.lastInputKind && Date.now() - this.lastInputAt < INPUT_PHASE_HOLD_MS) {
      this.#setPhase(this.lastInputKind === 'mouse' ? INPUT_PHASE_REVIEW : INPUT_PHASE_RUNNING);
      return;
    }
    this.#setPhase(INPUT_PHASE_IDLE);
  }

  #setPhase(next) {
    if (this.phase === next) return;
    this.phase = next;
    this.onChange?.(next);
  }
}

module.exports = {
  InputActivityMonitor,
  INPUT_PHASE_IDLE,
  INPUT_PHASE_RUNNING,
  INPUT_PHASE_REVIEW,
  INPUT_PHASE_WAITING,
};
