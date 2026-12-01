/**
 * build_assets.mjs — 从 Qoder 安装包提取的桌宠素材，归档进本项目 assets/pets。
 *
 * 源目录: <RE_SRC>/out/renderer/assets  (由 _re_cladis/extract_many.mjs 从 app.asar 提取)
 * 目标:   assets/pets/<petId>/**.webp + assets/pets/catalog.json
 *
 * 映射关系来自逆向结论（见 docs/REVERSE-NOTES.md）：
 *   - 克莱迪斯 (kleidisDog) 的动画表定义在 app.asar: out/renderer/assets/amkOvibw.js
 *   - Qoduck 的动画表定义在 app.asar: out/renderer/assets/DA28LYDl.js
 *     (defaultDesktopPetAnimationSet / defaultDesktopPetLookFrameSet)
 */
import fs from 'node:fs';
import path from 'node:path';

const SRC = process.argv[2] || path.resolve(process.cwd(), '..', '_re_cladis', 'extracted', 'out', 'renderer', 'assets');
const DST = path.resolve(process.cwd(), 'assets', 'pets');

/** 解析 animated WebP 的帧数与总时长（与逆向时使用的探针一致） */
function probeWebp(buf) {
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  let off = 12;
  const out = { frames: 0, durationMs: 0, canvas: null, animated: false, alpha: false };
  while (off + 8 <= buf.length) {
    const fourcc = buf.subarray(off, off + 4).toString('ascii');
    const size = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + size);
    if (fourcc === 'VP8X') {
      const flags = data[0];
      out.animated = !!(flags & 0x02);
      out.alpha = !!(flags & 0x10);
      out.canvas = {
        w: 1 + (data[4] | (data[5] << 8) | (data[6] << 16)),
        h: 1 + (data[7] | (data[8] << 8) | (data[9] << 16)),
      };
    } else if (fourcc === 'ANMF') {
      out.frames += 1;
      out.durationMs += data[12] | (data[13] << 8) | (data[14] << 16);
    }
    off += 8 + size + (size % 2);
  }
  return out;
}

const KLEIDIS = {
  petId: 'kleidisDog',
  displayName: '克莱迪斯',
  displayNameEn: 'CreditsGo',
  tooltip: '希望你 Credits 管够',
  // 键名与逆向到的 animationSet 结构一致（camelCase，含 runningLeft/lookLeft 等）
  animationSet: {
    idle: ['idle-d24xaeJo.webp', 'idle-still-pQaYwoLe.webp'],
    running: ['running-BqtGFDyu.webp', 'running-still-z2tKxgpY.webp'],
    waiting: ['waiting-DO1hEa_Y.webp', 'waiting-still-FcYseAfq.webp'],
    review: ['review-Dc0cR2By.webp', 'review-still-C6Z_UYWw.webp'],
    failed: ['failed-D9fMMBN9.webp', 'failed-still-COqCfv4i.webp'],
    waving: ['waving-C4roHosk.webp', 'waving-still-daqnDblY.webp'],
    jumping: ['jumping-C-Axy96W.webp', 'jumping-still-DuMEqiyI.webp'],
    runningLeft: ['running-left-BNO92l2O.webp', 'running-left-still-DOppAM-H.webp'],
    runningRight: ['running-right-Dg_BLfBW.webp', 'running-right-still-CwOK1xQv.webp'],
    lookLeft: ['look-180-337.5-BxPy1LC5.webp', 'look15-BpYMIYnz.webp'],
    lookRight: ['look-000-157.5-DcBoRRyp.webp', 'look0-1eFf1bS7.webp'],
  },
  idleEye: ['idleEye-B1EAAvTB.webp', 'idleEye-still-DovN0jYy.webp'],
  lookFrameSet: [
    'look0-1eFf1bS7.webp', 'look1-D9fn7muv.webp', 'look2-DYv4uHSk.webp', 'look3-EcCNorVH.webp',
    'look4-CftPeIZs.webp', 'look5-Bkai2Zhr.webp', 'look6-BcsDIoS6.webp', 'look7-BVHNIIib.webp',
    'look8-CI4RMFpe.webp', 'look9-CUOj-dMs.webp', 'look10-Be16Vb8b.webp', 'look11-BO06YhXg.webp',
    'look12-kZLJ0mOM.webp', 'look13-BztODZdV.webp', 'look14-BAg01gFU.webp', 'look15-BpYMIYnz.webp',
  ],
};

const QODUCK = {
  petId: 'qoduck',
  displayName: 'Q 达鸭',
  displayNameEn: 'Qoduck',
  tooltip: 'Q 达鸭',
  animationSet: {
    idle: ['idle-CQ1kV_ci.webp', 'idle-still-CxxUmdSF.webp'],
    running: ['running-DhjlRvpK.webp', 'running-still-D3n27TA5.webp'],
    waiting: ['waiting-GFVosEcH.webp', 'waiting-still-CHI67WZK.webp'],
    review: ['review-DUTVSCZ_.webp', 'review-still-D8bWXUHD.webp'],
    failed: ['failed-6XD83GqD.webp', 'failed-still-Dx6RREsS.webp'],
    waving: ['waving-ChdOCf1G.webp', 'waving-still-ljqEf9-B.webp'],
    jumping: ['jumping-CuNkPdHT.webp', 'jumping-still-CsbPO5pS.webp'],
    runningLeft: ['running-left-WVjl70Pb.webp', 'running-left-still-7G_3Mjpr.webp'],
    runningRight: ['running-right-B7NDFL_2.webp', 'running-right-still-D0TEj3RN.webp'],
    lookLeft: ['look-180-337.5-C9w30RKB.webp', 'look15-BpYMIYnz.webp'],
    lookRight: ['look-000-157.5-Eh-Xz3s-.webp', 'look0-1eFf1bS7.webp'],
  },
  idleEye: ['idle-eye-CQQYqhz4.webp', 'idle-eye-still-DlGv4qwp.webp'],
  lookFrameSet: [
    'look-000-BGn6ODEf.webp', 'look-022.5-CrmhUbxF.webp', 'look-045-CLXmwhkN.webp', 'look-067.5-BhoHtLvM.webp',
    'look-090-CScf-1Pc.webp', 'look-112.5-C5yHKo3p.webp', 'look-135-C_JWoGXK.webp', 'look-157.5-CSSR_Rkz.webp',
    'look-180-BLeUlvOz.webp', 'look-202.5-6UGe7Pxx.webp', 'look-225-CIeDDTlD.webp', 'look-247.5-CGEjvOGO.webp',
    'look-270-DQG1goRK.webp', 'look-292.5-DDq8wZbz.webp', 'look-315-CndOvkTS.webp', 'look-337.5-DZmABGx4.webp',
  ],
};

const stateFileName = (key) =>
  key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`); // runningLeft -> running-left

function writeAsset(srcName, destAbs, stats) {
  const srcPath = path.join(SRC, srcName);
  if (!fs.existsSync(srcPath)) throw new Error(`缺少源素材: ${srcPath}`);
  const buf = fs.readFileSync(srcPath);
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.writeFileSync(destAbs, buf);
  const p = probeWebp(buf);
  stats.push({ srcName, bytes: buf.length, ...(p || {}) });
  return p;
}

function buildPet(spec) {
  const dir = path.join(DST, spec.petId);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const stats = [];
  const rel = (p) => p.split(path.sep).join('/');

  const animationSet = {};
  for (const [key, [animated, still]] of Object.entries(spec.animationSet)) {
    const base = stateFileName(key);
    const animatedAbs = path.join(dir, `${base}.webp`);
    const stillAbs = path.join(dir, `${base}.still.webp`);
    const ap = writeAsset(animated, animatedAbs, stats);
    writeAsset(still, stillAbs, stats);
    animationSet[key] = {
      animatedSrc: `${base}.webp`,
      stillSrc: `${base}.still.webp`,
      durationMs: ap?.durationMs ?? 0,
      frames: ap?.frames ?? 0,
      width: ap?.canvas?.w ?? 0,
      height: ap?.canvas?.h ?? 0,
    };
  }

  const idleEyeAbs = path.join(dir, 'idle-eye.webp');
  const idleEyeStillAbs = path.join(dir, 'idle-eye.still.webp');
  const ep = writeAsset(spec.idleEye[0], idleEyeAbs, stats);
  writeAsset(spec.idleEye[1], idleEyeStillAbs, stats);
  const idleEye = {
    animatedSrc: 'idle-eye.webp',
    stillSrc: 'idle-eye.still.webp',
    durationMs: ep?.durationMs ?? 0,
    frames: ep?.frames ?? 0,
  };

  const lookFrameSet = spec.lookFrameSet.map((srcName, i) => {
    const name = `look/${String(i).padStart(2, '0')}.webp`;
    const p = writeAsset(srcName, path.join(dir, 'look', `${String(i).padStart(2, '0')}.webp`), stats);
    return { src: name, bytes: p?.bytes ?? 0 };
  });

  return {
    petId: spec.petId,
    displayName: spec.displayName,
    displayNameEn: spec.displayNameEn,
    tooltip: spec.tooltip,
    source: 'builtin',
    supportsLookTracking: true,
    dir: spec.petId,
    animationSet,
    idleEye,
    lookFrameSet: lookFrameSet.map((f) => f.src),
    _stats: stats,
  };
}

const kleidis = buildPet(KLEIDIS);
const qoduck = buildPet(QODUCK);

fs.writeFileSync(
  path.join(DST, 'catalog.json'),
  JSON.stringify(
    {
      version: 1,
      note: '自动生成：由 tools/build_assets.mjs 从 Qoder app.asar 提取的桌宠素材归档。请勿手改。',
      pets: [kleidis, qoduck].map(({ _stats, ...rest }) => rest),
    },
    null,
    2
  ) + '\n'
);
// 单独的素材来源清单（保留原始 hash 文件名，便于比对上游版本）
fs.writeFileSync(
  path.join(DST, 'sources.json'),
  JSON.stringify(
    {
      petdex: {
        sourceArchive: 'app.asar :: out/renderer/assets/',
        pets: { [kleidis.petId]: kleidis._stats, [qoduck.petId]: qoduck._stats },
      },
    },
    null,
    2
  ) + '\n'
);

const total = [kleidis, qoduck].reduce((n, p) => n + p._stats.length, 0);
console.log(`已归档 ${total} 个素材文件到 ${DST}`);
for (const p of [kleidis, qoduck]) {
  const frames = Object.values(p.animationSet).reduce((n, a) => n + a.frames, 0) + p.idleEye.frames;
  console.log(`  ${p.petId.padEnd(12)} 动画状态=${Object.keys(p.animationSet).length} 动图总帧=${frames} look 方向=${p.lookFrameSet.length}`);
}
