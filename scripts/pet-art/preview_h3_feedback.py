"""回读 H3 正式图集，按 40ms 原速生成三列对照、桌面尺寸和原生截图拼版。"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from preview_h3_expressions import backdrop
from verify_h3 import ART, CELL, DIP, check_feedback, frames

# 两次反馈错峰，翻本完整播放；三个动作均含同一个站姿首尾。
TITLES = ('按卡点头', '掌心接星', '闲置翻本')
STARTS = (8, 44, 3)
PEAKS = (9, 14, 49)


def native_proof(output, captures):
    """只统一原生窗口尺寸，不单独裁切、平移角色；保留原生文案和星层。"""
    paths = [captures / 'native-feedback' / f'{name}.png' for name in ('ready', 'requirement', 'inspiration')]
    paths.append(captures / 'native-idle/ambient-notebook.png')
    sheet = backdrop(256, 430, ('待机', *TITLES))
    for col, path in enumerate(paths):
        shot = Image.open(path).convert('RGBA')
        assert shot.width * 220 == shot.height * 180
        shot = shot.resize((360, 440), Image.Resampling.LANCZOS)
        sheet.paste(shot, (col * 256 - 52, 0), shot)
    sheet.save(output / 'fishbone-h3-native.png')


def add_star(frame, point):
    """按 CSS 四角星形状、11 DIP 尺寸与生产星轨，在预览副本叠加透明前景。"""
    x, y, opacity = point
    if not opacity:
        return
    star = Image.new('RGBA', (96, 96))
    shape = [(0, -1), (.26, -.26), (1, 0), (.26, .26), (0, 1), (-.26, .26), (-1, 0), (-.26, -.26)]
    points = [(48 + u * 22 / DIP, 48 + v * 22 / DIP) for u, v in shape]
    ImageDraw.Draw(star).polygon(points, fill=(238, 191, 85, round(255 * opacity)))
    frame.alpha_composite(star.resize((24, 24), Image.Resampling.LANCZOS), (round(x) - 12, round(y) - 12))


def compare_notebook(output, before, current):
    """给定旧图集和本轮成品格，在同一基线、同一时刻对照封面及挑页手。"""
    original = frames(before, 11, 9, 99)  # 旧版也必须符合统一格距和透明边缘。
    base = backdrop(240, 354, ('调整前', '现在'))  # 相同留白，避免两列看起来大小不同。
    shots = []  # 按原速保留开合全过程。
    for old, new in zip(original, current):
        shot = base.copy()  # 只叠加全身透明图，不按外接框重新排版。
        for col, tile in enumerate((Image.fromarray(old), new)):
            shot.paste(tile, (15 + 240 * col, 0), tile)
        shots.append(shot)
    sample = Image.new('RGB', (base.width, 3 * base.height))  # 站姿、摊开外封和卷页共用一套颜色。
    for row, i in enumerate((0, 35, 50)):
        sample.paste(shots[i], (0, row * base.height))
    palette = sample.quantize(256)  # 不允许逐帧重新取色导致头发闪烁。
    encoded = [shot.quantize(palette=palette, dither=Image.Dither.NONE) for shot in shots]
    encoded[0].save(output / 'notebook-compare.gif', save_all=True, append_images=encoded[1:],
                    loop=0, duration=40, optimize=False, disposal=1)
    shots[35].save(output / 'notebook-compare.png')


def preview(output, captures, before=None):
    """从成品还原三条时间线，生成单一调色板的循环动图和两种背景的桌面预览。"""
    output.mkdir(parents=True, exist_ok=True)
    with Image.open(ART / 'ambient/idle-h3-atlas.webp') as idle:
        standing = idle.crop((0, 0, *CELL)).convert('RGBA')
    tracks = [[Image.fromarray(tile) for tile in seq] for seq in check_feedback(np.asarray(standing))]
    if before:
        compare_notebook(output, before, tracks[2])
    stars = json.loads((ART / 'ambient/inspiration-star.json').read_text())
    for frame, point in zip(tracks[1], stars):
        add_star(frame, point)
    base = backdrop(220, 354, TITLES)
    font = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 19, index=1)
    shots = []
    for tick in range(112):
        shot = base.copy()
        draw = ImageDraw.Draw(shot)
        for col, (track, start) in enumerate(zip(tracks, STARTS)):
            i = tick - start
            frame = track[i] if 0 <= i < len(track) else standing
            center = 110 + col * 220
            shot.paste(frame, (center - 105, 0), frame)
            if col < 2 and 0 <= i < 30:
                draw.rounded_rectangle((center - 66, 9, center + 66, 48), radius=20, fill='#fffaf2', outline='#cec4b7', width=2)
                draw.text((center, 28), ('需求已记下', '接住灵感了')[col], font=font, anchor='mm', fill='#282428')
        shots.append(shot)
    # 静止、接触、合本和金星都参与取色，避免每帧独立量化带来的裙面闪烁。
    sample = Image.new('RGB', (base.width, 4 * base.height))
    for row, tick in enumerate((0, 17, 24, 58)):
        sample.paste(shots[tick], (0, row * base.height))
    # 星星面积很小，不能让统一量化将其归到掌心肤色或发丝棕色。
    palette = sample.quantize(255)
    palette.putpalette(palette.getpalette()[:255 * 3] + [238, 191, 85])
    encoded = [shot.quantize(palette=palette, dither=Image.Dither.NONE) for shot in shots]
    encoded[0].save(output / 'fishbone-h3-feedback.gif', save_all=True, append_images=encoded[1:],
                    loop=0, duration=40, optimize=False, disposal=1)
    proof = Image.new('RGB', (496, 410), '#e6eff0')
    ImageDraw.Draw(proof).rectangle((0, 205, proof.width, proof.height), fill='#293038')
    for col, frame in enumerate([standing, *(track[i] for track, i in zip(tracks, PEAKS))]):
        small = frame.resize((114, 195), Image.Resampling.LANCZOS)
        for y in (5, 210):
            proof.paste(small, (124 * col + 5, y), small)
    proof.save(output / 'fishbone-h3-feedback.png')
    if captures:
        native_proof(output, captures)


if __name__ == '__main__':
    # 原生截图可选；不依赖测试环境即可复现美术预览。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--captures', type=Path)
    parser.add_argument('--before-notebook', type=Path, help='对比用的旧版11×9灰蓝本图集')
    args = parser.parse_args()
    preview(args.output, args.captures, args.before_notebook)
