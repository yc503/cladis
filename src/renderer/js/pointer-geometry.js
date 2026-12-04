/**
 * 指针几何 —— 逐函数照搬 app.asar::out/renderer/assets/CeIsdKVD.js。
 * 上游原文：
 *   const v=4,$=.38,B=40,we=400;
 *   function me(t,n){const s=n.screenX-t.screenX,r=n.screenY-t.screenY;
 *     return Math.abs(s)<v&&Math.abs(r)<v?{accepted:!1,direction:null}
 *          :{accepted:!0,direction:s>=v?"right":s<=-v?"left":null}}
 *   function Se(t,n,s){const r=t.getBoundingClientRect(),u=r.left+r.width/2,l=r.top+r.height/2,
 *     h=Math.max(B,Math.min(r.width,r.height)*$); return H(n-u,s-l,m=>m>=h)}
 *   function be(t){const n=Math.min(t.bounds.width,t.bounds.height),
 *     s=t.bounds.x+t.bounds.width/2,r=t.bounds.y+n/2,u=we/2,l=Math.max(B,n*$);
 *     return {...H(t.screenX-s,t.screenY-r,(m,g,M)=>m>=l&&Math.abs(g)<=u&&Math.abs(M)<=u),
 *      hovering:t.screenX>=t.bounds.x&&t.screenX<=t.bounds.x+t.bounds.width
 *               &&t.screenY>=t.bounds.y&&t.screenY<=t.bounds.y+n}}
 *   function H(t,n,s){const u=(Math.atan2(t,-n)*180/Math.PI+360)%360,l=Math.hypot(t,n);
 *     return {direction:Math.round(u/22.5)%16,tracking:s(l,t,n)}}
 */

/** 拖拽判定阈值（v / ve） */
export const DRAG_THRESHOLD_PX = 4;
/** 注视半径比例（$） */
export const LOOK_RADIUS_RATIO = 0.38;
/** 注视半径下限（B） */
export const LOOK_RADIUS_MIN = 40;
/** 屏幕指针采样的垂直容差（we） */
export const LOOK_VERTICAL_TOLERANCE = 400;
/** 单个方向扇区角度（22.5°） */
export const LOOK_DIRECTION_STEP_DEG = 22.5;
/** look 方向帧数量 */
export const LOOK_DIRECTION_COUNT = 16;
/**
 * 注视方框的**半宽**（上游 u = we/2 = 200，也就是「左右各 200px 以内都转头」）。
 * profile.tolerance 用的是同一个语义：±tolerance px。
 */
export const LOOK_TOLERANCE_HALF_PX = 200;

/** 上游原样档位（任何字段缺省时用它兜底） */
export const LOOK_DEFAULT_PROFILE = {
  enabled: true,
  radiusRatio: LOOK_RADIUS_RATIO,
  radiusMin: LOOK_RADIUS_MIN,
  tolerance: LOOK_TOLERANCE_HALF_PX,
  debounce: 1,
};

function resolveProfile(profile) {
  return { ...LOOK_DEFAULT_PROFILE, ...(profile ?? {}) };
}

/** H：把相对位移换算成 0..15 的 16 方向索引 */
function directionFromOffset(dx, dy, isTracking) {
  const angle = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const distance = Math.hypot(dx, dy);
  return {
    direction: Math.round(angle / LOOK_DIRECTION_STEP_DEG) % LOOK_DIRECTION_COUNT,
    tracking: isTracking(distance, dx, dy),
  };
}

/** Se：窗口内指针事件 → look 方向（以元素矩形中心为圆心） */
export function lookFromElement(element, clientX, clientY, profile) {
  const p = resolveProfile(profile);
  if (!p.enabled) return { direction: 0, tracking: false };
  const rect = element.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const radius = Math.max(p.radiusMin, Math.min(rect.width, rect.height) * p.radiusRatio);
  return directionFromOffset(clientX - centerX, clientY - centerY, (distance) => distance >= radius);
}

/** be：主进程推送的屏幕指针采样 → look 方向 + 悬停判定 */
export function lookFromPointerSample(sample, profile) {
  const { bounds } = sample;
  const p = resolveProfile(profile);
  const minSide = Math.min(bounds.width, bounds.height);
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + minSide / 2;
  // tolerance 就是半宽（上游 u = we/2），方框是 ±tolerance
  const halfTolerance = p.tolerance;
  const radius = Math.max(p.radiusMin, minSide * p.radiusRatio);
  const result = p.enabled
    ? directionFromOffset(
        sample.screenX - centerX,
        sample.screenY - centerY,
        (distance, dx, dy) => distance >= radius && Math.abs(dx) <= halfTolerance && Math.abs(dy) <= halfTolerance
      )
    : { direction: 0, tracking: false };
  const hovering =
    sample.screenX >= bounds.x &&
    sample.screenX <= bounds.x + bounds.width &&
    sample.screenY >= bounds.y &&
    sample.screenY <= bounds.y + minSide;
  return { ...result, hovering };
}

/** me：拖拽过程中的方向判定（不足 4px 视为未移动） */
export function dragDirectionBetween(from, to) {
  const dx = to.screenX - from.screenX;
  const dy = to.screenY - from.screenY;
  if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) {
    return { accepted: false, direction: null };
  }
  return { accepted: true, direction: dx >= DRAG_THRESHOLD_PX ? 'right' : dx <= -DRAG_THRESHOLD_PX ? 'left' : null };
}

/** 上游 normalizeLookDirection / resolveAnimationKey */
export function normalizeLookDirection(value) {
  return Math.max(0, Math.min(15, Math.round(value)));
}

export function resolveAnimationKey(motion) {
  switch (motion) {
    case 'running':
      return 'running';
    case 'waiting':
      return 'waiting';
    case 'review':
      return 'review';
    case 'failed':
      return 'failed';
    case 'waving':
      return 'waving';
    case 'jumping':
      return 'jumping';
    case 'running-left':
      return 'runningLeft';
    case 'running-right':
      return 'runningRight';
    case 'look-left':
      return 'lookLeft';
    case 'look-right':
      return 'lookRight';
    case 'look':
      return 'idle';
    case 'idle':
    case 'quiet':
      return 'idle';
    default:
      // 上游此处无 default（依赖 items 一定落在已知状态）；这里回退到 idle 以免动画缺帧
      return 'idle';
  }
}

/** 上游 Pe：phase + 悬停 + 拖拽方向 + 注视 → motion */
export function resolveMotion(phase, hovering, dragDirection, tracking) {
  if (dragDirection) return `running-${dragDirection}`;
  if (tracking) return 'look';
  if (hovering) return 'jumping';
  return phase;
}
