"""从成品动作图集生成双向步行、挥手 GIF 和同地面对照图；参数为预览输出目录。"""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw

from verify_h3 import ART, CELL, DIP


def preview(output):
    """固定镜头和足底基线，按桌面播放时间取样；不对单帧外接框做裁切缩放。"""
    base = ART / 'illustrated'
    atlas = Image.open(base / 'h3-actions.webp').convert('RGBA')
    offsets = json.loads((base / 'h3-sockets.json').read_text())
    eyes = Image.open(base / 'h3-standing-eyes.png').convert('RGBA')
    eyes.alpha_composite(Image.open(base / 'h3-standing-open.png').convert('RGBA'))

    def tile(index):
        """截取原始格；仅空眼轨道叠正面眼层，侧面和转身保持原样。"""
        x, y = index % 12 * CELL[0], index // 12 * CELL[1]
        frame = atlas.crop((x, y, x + CELL[0], y + CELL[1]))
        if 48 <= index < 107:
            overlay = Image.new('RGBA', eyes.size)
            overlay.alpha_composite(eyes, tuple(offsets[index]))
            frame.alpha_composite(overlay.resize(CELL, Image.Resampling.LANCZOS))
        return frame

    def stage(width):
        """浅色底与统一的水平线用于观察脚底滑移，背景不写入客户端素材。"""
        image = Image.new('RGB', (width, 360), '#e2edee')
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 328, width, 360), fill='#ccdede')
        draw.line((0, 328, width, 328), fill='#a9c5c7')
        return image

    # 横向各走两个完整周期。连续舍入时间边界，避免 GIF 的 10ms 精度引入累积误差。
    frames, durations = [], []
    elapsed = 0

    def add(index, offset, duration):
        """按相对桌面锚点的 DIP 位移放置动作，记录显示时长。"""
        nonlocal elapsed
        image, pose = stage(480), tile(index)
        image.paste(pose, (140 + round(offset / DIP), -26), pose)
        frames.append(image)
        durations.append(10 * (round((elapsed + duration) / 10) - round(elapsed / 10)))
        elapsed += duration

    add(48, 48, 300)
    for index in range(48, 88):
        add(index, 48, 40)
    for direction, turn, walk in ((-1, 107, 0), (1, 115, 24)):
        add(48, -48 * direction, 400)
        for index in range(8):
            add(turn + index, -48 * direction, 35)
        for phase in range(48):
            add(walk + phase % 24, (2 * phase - 48) * direction, 1000 / 24)
        for index in reversed(range(8)):
            add(turn + index, 48 * direction, 35)
    add(48, 48, 350)
    # 共用同一张调色表，保证背景和角色颜色不随 GIF 帧变化。
    poses = (48, 54, 60, 65, 0, 6, 12, 18, 24, 30, 36, 42)
    sheet = Image.new('RGB', (6 * 210, 720))
    for row in range(2):
        strip = stage(sheet.width)
        for col in range(6):
            frame = tile(poses[row * 6 + col])
            strip.paste(frame, (col * 210, -26), frame)
        sheet.paste(strip, (0, 360 * row))
    output.mkdir(parents=True, exist_ok=True)
    sheet.save(output / 'fishbone-h3-profile.png')
    palette = sheet.quantize(256)
    encoded = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]
    encoded[0].save(output / 'fishbone-h3-profile.gif', save_all=True, append_images=encoded[1:],
                    duration=durations, loop=0, optimize=False, disposal=1)


if __name__ == '__main__':
    # 明确指定目录，避免把验收图放入生产资源树。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    preview(parser.parse_args().output)
