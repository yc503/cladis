/**
 * 动画表构建 —— 对应上游 app.asar 里的两处动画资源表：
 *   out/renderer/assets/amkOvibw.js   （克莱迪斯：N=11 状态 + Z=idleEye + z=16 look 帧）
 *   out/renderer/assets/DA28LYDl.js   （Qoduck：defaultDesktopPetAnimationSet / defaultDesktopPetLookFrameSet）
 *
 * 每个状态都有一对资源：
 *   animatedSrc — animated WebP（30fps、33ms/帧、256×277 画布），浏览器原生播放
 *   stillSrc    — 同姿态静态帧，供 prefers-reduced-motion 使用
 */

/** 上游 DesktopPetSprite 的结构 */
export function createAnimationSets(appearance) {
  const base = appearance.baseUrl;
  const animationSet = {};
  for (const [key, value] of Object.entries(appearance.animationSet)) {
    animationSet[key] = {
      animatedSrc: base + value.animatedSrc,
      stillSrc: base + value.stillSrc,
      durationMs: value.durationMs ?? 0,
      frames: value.frames ?? 0,
    };
  }
  const idleEye = {
    animatedSrc: base + appearance.idleEye.animatedSrc,
    stillSrc: base + appearance.idleEye.stillSrc,
    durationMs: appearance.idleEye.durationMs ?? 0,
    frames: appearance.idleEye.frames ?? 0,
  };
  const lookFrameSet = appearance.lookFrameSet.map((src) => base + src);
  return { animationSet, idleEye, lookFrameSet };
}
