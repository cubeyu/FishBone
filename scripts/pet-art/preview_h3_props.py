"""回读成品图集生成同地面动作预览。输入为预览目录，演示时仅减少搓地循环次数。"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from verify_h3 import ART, CELL, check_props


def preview(output):
    """按帧切换事件合并三条时间线，避免 GIF 独立舍入每格时长导致节奏漂移。"""
    # 只有首格校验需要待机图，不重新拼接原画。
    with Image.open(ART / 'ambient/idle-h3-atlas.webp') as idle:
        standing = idle.crop((0, 0, *CELL)).convert('RGBA')
    book, sign, pickup, rub = [[Image.fromarray(tile) for tile in track] for track in check_props(np.asarray(standing))]
    pages = json.loads((ART / 'knowledge-writing/pages.json').read_text())
    timing = json.loads((ART / 'version-celebration/timing.json').read_text())
    area = timing['sign']
    # 仅在预览合成示例版本号。客户端由 DOM 根据实际版本动态排字。
    label = Image.new('RGBA', (area['width'] * 4, area['height'] * 4))
    font = ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Bold.ttf', 59)
    ImageDraw.Draw(label).text((label.width / 2, label.height / 2), 'v7.14.36', fill='#3b3333', font=font, anchor='mm')
    labeled = sign[-1].copy()
    labeled.alpha_composite(label.resize((area['width'], area['height']), Image.Resampling.LANCZOS),
                            (round(area['x'] - area['width']/2), round(area['y'] - area['height']/2)))

    # 快速保存回执为 1.8 秒；亮牌 180ms 淡入、1.9 秒阅读。两者均在原地收手。
    reading = list(zip(book[:-1], pages[:-1])) + [(book[-1], 1800 - sum(pages[:-1]))]
    celebrating = list(zip(sign[:-1], timing['durationMs'][:-1]))
    celebrating += [(Image.blend(sign[-1], labeled, i / 9), 20) for i in range(9)] + [(labeled, 1900)]
    for sequence, source in ((reading, book), (celebrating, sign)):
        sequence.extend((source[i], 45) for i in reversed(range(6)))
    # 拾枝最后一格即循环第一格；起身走同一条路径，不重复计时。
    corner = list(zip(pickup[:-1], [49] * 8 + [48] * 11))
    corner += [(tile, 50) for tile in rub] * 3 + [(rub[0], 280)] + [(tile, 46) for tile in reversed(pickup)]
    events = {}
    for col, sequence in enumerate((reading, celebrating, corner)):
        t = 0
        for tile, duration in [(standing, 300), *sequence]:
            events.setdefault(round(t / 10) * 10, {})[col] = tile
            t += duration
    # 固定镜头，鞋底参考线与各列标题不跟随人物运动。
    background = Image.new('RGB', (660, 400), '#e6eff0')
    draw = ImageDraw.Draw(background)
    draw.rectangle((0, 354, 660, 400), fill='#d3e3e4')
    draw.line((0, 354, 660, 354), fill='#a0bfc0')
    title = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 16, index=1)
    for col, text in enumerate(('托书翻页', '起跳举牌', '蹲下拾枝')):
        draw.text((110 + 220 * col, 377), text, font=title, fill='#304749', anchor='mm')
    shots, times = [], []
    current = [standing] * 3
    points = sorted(events)
    for start, end in zip(points, points[1:] + [points[-1] + 500]):
        shot = background.copy()
        for col, tile in events[start].items():
            current[col] = tile
        for col, tile in enumerate(current):
            shot.paste(tile, (9 + 220 * col, 0), tile)
        shots.append(shot)
        times.append(end - start)
    # 配色固定，防止 GIF 在单页掠过、举牌和起身时改变肤色。
    output.mkdir(parents=True, exist_ok=True)
    palette = Image.new('RGB', (660, 1200))
    for i, moment in enumerate((1200, 1950, 3300)):
        palette.paste(shots[max(j for j, t in enumerate(points) if t <= moment)], (0, i * 400))
    palette = palette.quantize(256)
    encoded = [im.quantize(palette=palette, dither=Image.Dither.NONE) for im in shots]
    encoded[0].save(output / 'fishbone-h3-props.gif', save_all=True, append_images=encoded[1:],
                    duration=times, loop=0, optimize=False, disposal=1)
    # 桌面实际尺寸，明暗底检查白边与发丝、指尖、树枝的可读性。
    proof = Image.new('RGB', (6 * 124, 410), '#e6eff0')
    ImageDraw.Draw(proof).rectangle((0, 205, proof.width, 410), fill='#293038')
    for col, tile in enumerate((standing, book[14], sign[15], labeled, pickup[10], rub[4])):
        reduced = tile.resize((114, 195), Image.Resampling.LANCZOS)
        for y in (5, 210):
            proof.paste(reduced, (124 * col + 5, y), reduced)
    proof.save(output / 'fishbone-h3-props.png')


if __name__ == '__main__':
    # 明确指定目录，避免把预览文件打进客户端。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    preview(parser.parse_args().output)
