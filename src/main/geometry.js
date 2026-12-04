'use strict';
/**
 * 桌宠窗口几何 —— 逐函数照搬 app.asar::out/main/electronMain.js @5806249 起的实现。
 * 注释里的 `@<byte>` 是提取出的 electronMain.js 中的字节偏移，便于回溯核对。
 */
const { PET_MARGIN, ACTIVITY_ANCHOR, PET_INSTANCE_GAP, resolveWindowSize } = require('./constants');

/** xHe：由百分比得到窗口宽高（@5806800） */
function sizeFor(sizePercent) {
  const { width, height } = resolveWindowSize(sizePercent);
  return { width, height };
}

/** b2r：首次显示时的位置（工作区右下角，留 PET_MARGIN 边距）（@5807430） */
function bottomRightBounds(workArea, sizePercent) {
  const size = sizeFor(sizePercent);
  return {
    x: workArea.x + workArea.width - size.width - PET_MARGIN,
    y: workArea.y + workArea.height - size.height - PET_MARGIN,
    ...size,
  };
}

/** y$：只替换尺寸，保留坐标（@5807530） */
function withSize(bounds, sizePercent) {
  return { ...bounds, ...sizeFor(sizePercent) };
}

/**
 * 多只桌宠的初始摆放：第 0 只在右下角（与上游一致），其余向左依次排开，排满一行后向上换行。
 * 摆放间距 = 宠物宽度 + PET_INSTANCE_GAP，最终统一夹回工作区。
 */
function initialBoundsFor(index, sizePercent, workArea, gap = PET_INSTANCE_GAP) {
  const size = sizeFor(sizePercent);
  const base = bottomRightBounds(workArea, sizePercent);
  const step = size.width + gap;
  const perRow = Math.max(1, Math.floor((workArea.width - PET_MARGIN * 2) / step));
  const row = Math.floor(index / perRow);
  const column = index % perRow;
  return clampToWorkArea(
    {
      x: base.x - column * step,
      y: base.y - row * (size.height + gap),
      ...size,
    },
    workArea
  );
}

/** k2r：改变尺寸时保持底边不变、水平居中（@5807570） */
function resizeKeepingBottom(bounds, sizePercent) {
  const size = sizeFor(sizePercent);
  return {
    x: Math.round(bounds.x + (bounds.width - size.width) / 2),
    y: bounds.y + bounds.height - size.height,
    ...size,
  };
}

/** fpe：把窗口夹回显示器工作区（@5807747） */
function clampToWorkArea(bounds, workArea) {
  const maxX = workArea.x + Math.max(0, workArea.width - bounds.width);
  const maxY = workArea.y + Math.max(0, workArea.height - bounds.height);
  return {
    ...bounds,
    x: Math.min(Math.max(bounds.x, workArea.x), maxX),
    y: Math.min(Math.max(bounds.y, workArea.y), maxY),
  };
}

/** Wtt：把气泡窗口摆在桌宠正上方并水平居中（@5806190 附近） */
function activityBounds(petBounds, bubbleSize, anchor = ACTIVITY_ANCHOR) {
  const centerX = petBounds.x + (petBounds.width - anchor.width) / 2;
  const bottomY = petBounds.y + petBounds.height - anchor.height;
  return {
    x: Math.round(centerX - (bubbleSize.width - anchor.width) / 2),
    y: Math.round(bottomY - (bubbleSize.height - anchor.height)),
    width: bubbleSize.width,
    height: bubbleSize.height,
  };
}

/** q2r：矩形是否完全相等（用于跳过多余的 setBounds）（@5817888） */
function sameBounds(a, b) {
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * 两个矩形之间的最短距离（像素）。相交或相切 → 0。
 * 用来判断两只桌宠是不是「挨在一起」（≤ NEIGHBOR_DISTANCE_PX 就可以互动）。
 */
function rectDistance(a, b) {
  if (!a || !b) return Number.POSITIVE_INFINITY;
  const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), 0);
  const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height), 0);
  return Math.hypot(dx, dy);
}

/** 判断 b 落在 a 的哪一侧：'left' | 'right' | 'above' | 'below'（先比水平，再看垂直） */
function relativeSide(a, b) {
  if (!a || !b) return 'right';
  const acx = a.x + a.width / 2;
  const bcx = b.x + b.width / 2;
  if (Math.abs(bcx - acx) >= 1) return bcx < acx ? 'left' : 'right';
  const acy = a.y + a.height / 2;
  const bcy = b.y + b.height / 2;
  return bcy < acy ? 'above' : 'below';
}

/** hk：把 bounds 规范化（四舍五入、拒绝非法值）（@5818069） */
function normalizeBounds(input) {
  const values = [input.x, input.y, input.width, input.height];
  if (values.some((v) => !Number.isFinite(v))) throw new Error('浮动 Surface 边界必须是有限数值。');
  const width = Math.round(input.width);
  const height = Math.round(input.height);
  if (width <= 0 || height <= 0) throw new Error('浮动 Surface 宽高必须大于 0。');
  return { x: Math.round(input.x), y: Math.round(input.y), width, height };
}

/** 找到包含给定矩形中心的显示器（等价于主进程 getDisplayWorkArea） */
function workAreaFor(screen, bounds) {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const display = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) });
  return display.workArea;
}

module.exports = {
  sizeFor,
  bottomRightBounds,
  withSize,
  initialBoundsFor,
  resizeKeepingBottom,
  clampToWorkArea,
  activityBounds,
  sameBounds,
  rectDistance,
  relativeSide,
  normalizeBounds,
  workAreaFor,
};
