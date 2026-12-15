"""从成品动作图集生成双向步行、挥手 GIF 和同地面对照图；参数为预览输出目录。"""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from verify_h3 import ART, CELL, DIP, frames


def compare_idle(output, before):
    """输入预览目录和旧待机图集路径；按生产时钟并排展示同一基线上的两轮同步呼吸。"""
    # 直接取两张成品的含眼格，不按每帧的可见范围缩放。
    tracks = [frames(path, 10, 10, 100) for path in (before, ART / 'ambient/idle-h3-atlas.webp')]
    stage = Image.new('RGB', (480, 388), '#e6eff0')  # 角色原格顶边在 y=6，脚底统一落在 y=360。
    draw = ImageDraw.Draw(stage)
    draw.rectangle((0, 360, 479, 387), fill='#d3e3e4')
    draw.line((0, 360, 479, 360), fill='#a0bfc0')
    draw.line((240, 18, 240, 343), fill='#cbdcdd')
    font = ImageFont.truetype('/System/Library/Fonts/Hiragino Sans GB.ttc', 16)  # 仅对照图使用中文标签。
    for x, caption in ((120, '调整前'), (360, '调整后')):
        draw.text((x, 30), caption, anchor='mm', font=font, fill='#305658')
    sequence = []  # 统一调色板，避免 GIF 编码让发色随帧变化。
    for pair in zip(*tracks):
        image = stage.copy()
        for col, tile in enumerate(pair):
            pose = Image.fromarray(tile)
            image.paste(pose, (19 + 240 * col, 6), pose)
        sequence.append(image)
    palette = sequence[0].quantize(256)
    encoded = [image.quantize(palette=palette, dither=Image.Dither.NONE) for image in sequence]
    encoded[0].save(output / 'fishbone-h3-follow.gif', save_all=True, append_images=encoded[1:],
                    duration=40, loop=0, optimize=False, disposal=1)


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

    # 左右并排放慢四倍，站姿和首步接触姿额外停留，方便检查转头与收步。
    pairs = [(48, 48)] + [(107 + i, 115 + i) for i in range(8)] + [(0, 24)]
    turns = []
    for pair in pairs:
        image = stage(440)
        for col, index in enumerate(pair):
            frame = tile(index)
            image.paste(frame, (10 + 220 * col, -26), frame)
        turns.append(image.quantize(palette=palette, dither=Image.Dither.NONE))
    # 接触姿和站姿各留一格，不在折返处重复头尾帧。
    turns[0].save(output / 'fishbone-h3-turn.gif', save_all=True,
                  append_images=turns[1:] + turns[-2:0:-1], duration=[600] + [140] * 8 + [600] + [140] * 8,
                  loop=0, optimize=False, disposal=1)
    # 逐帧图使用与动图一致的基线，标出正面、中间角度和侧面接触姿。
    for row in range(2):
        strip = stage(sheet.width)
        for col, step in enumerate((0, 2, 3, 4, 5, 9)):
            frame = tile(pairs[step][row])
            strip.paste(frame, (col * 210, -26), frame)
        sheet.paste(strip, (0, 360 * row))
    sheet.save(output / 'fishbone-h3-turn.png')
    # 左右各一行，放大第 2 至 5 格的同一片区域，便于检查新原画两端的衔接。
    detail = Image.new('RGB', (4 * 156, 2 * 124), '#c5dadd')
    for row, start in enumerate((108, 116)):
        for col in range(4):
            # 从成品图集取含头饰、眼睛及下颌的固定矩形，不对单张脸重新对齐。
            face = tile(start + col).crop((22, 53, 178, 177))
            detail.paste(face, (col * face.width, row * face.height), face)
    detail.resize((detail.width * 2, detail.height * 2), Image.Resampling.LANCZOS).save(
        output / 'fishbone-h3-turn-detail.png')


if __name__ == '__main__':
    # 明确指定目录，避免把验收图放入生产资源树。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--before-idle', type=Path, help='旧版 10×10 待机图集；指定后追加常速对照 GIF')
    args = parser.parse_args()  # 不传旧图时仍只导出原来的走路、转身和挥手预览。
    preview(args.output)
    if args.before_idle:
        compare_idle(args.output, args.before_idle)
