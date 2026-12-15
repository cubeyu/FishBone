"""从正式图集生成表情对照与桌面尺寸预览；可附带同轮 Electron 透明窗口截图。"""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from verify_h3 import ART, CELL, check_expressions

# 标题按实际图集顺序，峰值从第 0 格计。四个动作分别只播一次。
TITLES = ('整理发夹', '探身偷看', '撒娇', '晕眩扶额')
PEAKS = (31, 38, 24, 15)


def backdrop(width, floor, labels):
    """以每列宽度、固定地面和列名生成不随角色移动的背景。"""
    image = Image.new('RGB', (width * len(labels), floor + 46), '#e6eff0')
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, floor, image.width, image.height), fill='#d3e3e4')
    draw.line((0, floor, image.width, floor), fill='#a0bfc0')
    font = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 17, index=1)
    for col, text in enumerate(labels):
        draw.text(((col + .5) * width, floor + 23), text, font=font, fill='#304749', anchor='mm')
    return image


def native_proof(output, captures):
    """把两次原生探针的截图等比例并排，不对单个动作裁切；返回真实星星图层。"""
    paths = [captures / 'native-idle' / f'ambient-{key}.png' for key in ('gentle', 'hairpin', 'peek', 'affection')]
    paths.append(captures / 'native-dizzy/dizzy.png')
    shots = [Image.open(path).convert('RGBA') for path in paths]
    # 180 × 220 DIP 透明窗口，角色所在的 114 × 195 DIP 画布居中靠下。
    sheet = backdrop(256, 430, ('待机', *TITLES))
    for i, shot in enumerate(shots):
        assert shot.width * 220 == shot.height * 180
        shot = shot.resize((360, 440), Image.Resampling.LANCZOS)
        sheet.paste(shot, (256 * i - 52, 0), shot)
    sheet.save(output / 'fishbone-h3-native.png')
    # 截图中的星星属于独立 DOM，仅在预览闭眼段叠回，生产图集不带星星。
    return shot.crop((66, 46, 294, 100)).resize((210, 50), Image.Resampling.LANCZOS)


def preview(output, captures):
    """在统一时间轴上对齐动作峰值，GIF 只对累计时间取整，不丢中间姿势。"""
    output.mkdir(parents=True, exist_ok=True)
    stars = native_proof(output, captures) if captures else None
    with Image.open(ART / 'ambient/idle-h3-atlas.webp') as idle:
        standing = idle.crop((0, 0, *CELL)).convert('RGBA')
    tracks = [[Image.fromarray(tile) for tile in seq] for seq in check_expressions(np.asarray(standing))]
    timings = ([40] * 64, [40] * 98, [50] * 48, [36] * 5 + [40] * 25 + [36, 37, 37] * 2)
    # GIF 不使用浏览器可能钳制为 100ms 的 10ms 单格；相邻事件至少相隔 20ms。
    events = {0: {}}
    for col, (track, times, peak) in enumerate(zip(tracks, timings, PEAKS)):
        assert len(track) == len(times)
        time = 1800 - sum(times[:peak])
        for index, (frame, duration) in enumerate(zip(track, times)):
            if stars and col == 3 and 5 <= index < 30:
                frame.alpha_composite(stars)
            events.setdefault(round(time / 20) * 20, {})[col] = frame
            time += duration
    # 以待机、抬手和接触姿共同取色，整条 GIF 使用同一调色板。
    base = backdrop(220, 354, TITLES)
    current = [standing] * 4
    points = sorted(events)
    shots, durations = [], []
    for start, end in zip(points, points[1:] + [points[-1] + 500]):
        image = base.copy()
        for col, frame in events[start].items():
            current[col] = frame
        for col, frame in enumerate(current):
            image.paste(frame, (9 + col * 220, 0), frame)
        shots.append(image)
        durations.append(end - start)
    sample = Image.new('RGB', (base.width, 3 * base.height))
    for i, time in enumerate((0, 1400, 1800)):
        sample.paste(shots[points.index(time)], (0, i * base.height))
    palette = sample.quantize(256)
    encoded = [image.quantize(palette=palette, dither=Image.Dither.NONE) for image in shots]
    encoded[0].save(output / 'fishbone-h3-expressions.gif', save_all=True, append_images=encoded[1:],
                    duration=durations, loop=0, optimize=False, disposal=1)
    # 深浅背景核对客户端默认尺寸下的手指、眼皮和轮廓。
    proof = Image.new('RGB', (620, 410), '#e6eff0')
    ImageDraw.Draw(proof).rectangle((0, 205, proof.width, proof.height), fill='#293038')
    for col, frame in enumerate([standing, *(track[i] for track, i in zip(tracks, PEAKS))]):
        small = frame.resize((114, 195), Image.Resampling.LANCZOS)
        for y in (5, 210):
            proof.paste(small, (124 * col + 5, y), small)
    proof.save(output / 'fishbone-h3-expressions.png')


if __name__ == '__main__':
    # 预览和原生截图始终留在客户端生产目录外。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--captures', type=Path)
    args = parser.parse_args()
    preview(args.output, args.captures)
