#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""cladis 动画帧拆解分析 —— 量出每只宠物「哪些部位真的在动、动到哪」。

素材是整张 animated WebP 逐帧动画（没有分层），所以只能靠帧间差异反推可动部位。
这个脚本做三件事：

  1. 身体轮廓：取所有帧 alpha 的并集，得到宠物实际占用的矩形
  2. 运动掩膜：逐帧与首帧做差，累加成一张「哪里一直在变」的热力图
  3. 深色部件：在 alpha > 100 的区域内找近黑像素，连通域分割出耳朵 / 眼睛 / 鼻子

输出的百分比坐标是直接给 CSS 用的：以 256×277 的画布按 object-fit: contain
放进 128×128 方框换算（宽度会缩到 118.3 并水平居中）。

只依赖 Pillow：`pip install pillow`，然后

    py tools/analyze_frames.py                # 分析全部状态
    py tools/analyze_frames.py idle running   # 只分析指定状态
    py tools/analyze_frames.py --json out.json

结果就是 README / docs/PET-STATES.md 里那张「部位坐标表」的来源，
也是 constants.js 里 ACCESSORIES 定位和 ACCESSORY_STATE_OFFSET 的依据。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

try:
    from PIL import Image, ImageSequence, ImageChops
except ImportError:  # pragma: no cover
    print('need Pillow: pip install pillow', file=sys.stderr)
    raise SystemExit(1)

ROOT = Path(__file__).resolve().parent.parent
PETS_DIR = ROOT / 'assets' / 'pets'
OUT_DIR = ROOT / '.analysis'

# 渲染时素材是按 object-fit: contain 放进 128x128 方框的
SPRITE = 128.0


def load_frames(path: Path):
    im = Image.open(path)
    return [frame.convert('RGBA').copy() for frame in ImageSequence.Iterator(im)]


def px_to_pct(x: float, y: float, canvas_w: int, canvas_h: int):
    scale = SPRITE / max(canvas_w, canvas_h)
    offset_x = (SPRITE - canvas_w * scale) / 2
    offset_y = (SPRITE - canvas_h * scale) / 2
    return round((x * scale + offset_x) / SPRITE * 100, 1), round((y * scale + offset_y) / SPRITE * 100, 1)


def blobs(mask, min_area: int = 15):
    """连通域分割（8 邻接），返回按面积降序的部件列表"""
    w, h = mask.size
    px = mask.load()
    seen = [[False] * w for _ in range(h)]
    out = []
    for y0 in range(h):
        for x0 in range(w):
            if seen[y0][x0] or px[x0, y0] == 0:
                continue
            stack = [(x0, y0)]
            seen[y0][x0] = True
            xs, ys = [], []
            while stack:
                x, y = stack.pop()
                xs.append(x)
                ys.append(y)
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx] and px[nx, ny]:
                            seen[ny][nx] = True
                            stack.append((nx, ny))
            if len(xs) < min_area:
                continue
            out.append({
                'bbox': [min(xs), min(ys), max(xs), max(ys)],
                'area': len(xs),
                'centroid': [round(sum(xs) / len(xs), 1), round(sum(ys) / len(ys), 1)],
            })
    out.sort(key=lambda b: (-b['area'], b['bbox'][0]))
    return out


def dark_mask(img, body_mask, threshold: int = 90):
    """身体范围内的近黑像素 —— 耳朵 / 眼睛 / 鼻子 / 嘴都落在这里"""
    r, g, b = img.convert('RGB').split()
    f = lambda v: 255 if v < threshold else 0
    m = ImageChops.darker(ImageChops.darker(r.point(f), g.point(f)), b.point(f))
    return ImageChops.multiply(m, body_mask)


def analyse(pet: str, state: str, out_dir: Path):
    path = PETS_DIR / pet / f'{state}.webp'
    if not path.is_file():
        print(f'  ! missing {path}', file=sys.stderr)
        return None

    frames = load_frames(path)
    w, h = frames[0].size
    base = frames[0]

    # 身体掩膜：透明像素的 RGB 是纯黑，必须先按 alpha 排掉，否则整张画布都会被当成部件
    union = Image.new('L', (w, h), 0)
    for frame in frames:
        union = ImageChops.lighter(union, frame.getchannel('A'))
    body_mask = union.point(lambda v: 255 if v > 100 else 0)
    body_bbox = body_mask.getbbox()

    # 帧间真的在变的像素（只看身体内，且两边都不透明）
    motion = Image.new('L', (w, h), 0)
    for frame in frames[1:]:
        both = ImageChops.darker(base.getchannel('A'), frame.getchannel('A')).point(lambda v: 255 if v > 100 else 0)
        diff = ImageChops.difference(base.convert('RGB'), frame.convert('RGB')).convert('L').point(lambda v: 255 if v > 24 else 0)
        motion = ImageChops.add(motion, ImageChops.multiply(ImageChops.multiply(diff, both), body_mask))
    motion_mask = motion.point(lambda v: 255 if v > 40 else 0)

    parts = blobs(dark_mask(base, body_mask))

    print(f'== {pet}/{state} ({len(frames)} frames, {w}x{h}) ==')
    if body_bbox:
        print(f'   body   {body_bbox}  ->  css {px_to_pct(body_bbox[0], body_bbox[1], w, h)} .. {px_to_pct(body_bbox[2], body_bbox[3], w, h)}')
    mb = motion_mask.getbbox()
    print(f'   motion {mb}  (帧间在动的范围)')
    for i, part in enumerate(parts):
        x0, y0, x1, y1 = part['bbox']
        cx, cy = part['centroid']
        print(f'   part {i}: {x1 - x0 + 1}x{y1 - y0 + 1} area={part["area"]} '
              f'center={px_to_pct(cx, cy, w, h)}')

    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        motion_mask.save(out_dir / f'{pet}-{state}-motion.png')

    return {
        'pet': pet,
        'state': state,
        'frames': len(frames),
        'canvas': [w, h],
        'body_bbox': body_bbox,
        'motion_bbox': mb,
        'dark_parts': parts,
        'dark_parts_css': [
            {
                'bbox_pct': [*px_to_pct(p['bbox'][0], p['bbox'][1], w, h), *px_to_pct(p['bbox'][2], p['bbox'][3], w, h)],
                'center_pct': px_to_pct(p['centroid'][0], p['centroid'][1], w, h),
                'area': p['area'],
            }
            for p in parts
        ],
    }


def main(argv):
    parser = argparse.ArgumentParser(description='拆解 cladis 的逐帧动画，量出可动部件')
    parser.add_argument('states', nargs='*', help='要分析的动画名，默认 idle running waiting review')
    parser.add_argument('--pet', default='kleidisDog', help='宠物目录名')
    parser.add_argument('--json', dest='json_path', help='把结果写成 JSON')
    parser.add_argument('--no-png', action='store_true', help='不导出运动掩膜图')
    args = parser.parse_args(argv)

    states = args.states or ['idle', 'running', 'waiting', 'review']
    out_dir = None if args.no_png else OUT_DIR
    results = [r for r in (analyse(args.pet, s, out_dir) for s in states) if r]

    if args.json_path:
        Path(args.json_path).write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'\nsaved -> {args.json_path}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
