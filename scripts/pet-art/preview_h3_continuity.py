"""离线串联单个 H3 角色；另输出摸头、翻本和打盹的同屏常速对照。"""
import argparse
from bisect import bisect_right
import json
import math
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

from preview_h3_feedback import add_star
from preview_h3_expressions import backdrop
from verify_h3 import ART, CELL, DIP, frames

# 整条预览共用原始格、固定镜头和基线；一输出像素对应 13/24 DIP。
SIZE = (600, 400)
ORIGIN = (195, 16)
FPS = 60


def load_tracks():
    """无入参；复用成品切帧校验，返回带眼层、星层的动作字典。"""
    # 图集布局与生产播放器相同，不从原画重新生成或按轮廓重新对齐。
    layouts = {
        'actions': ('illustrated/h3-actions.webp', 12, 11, 123),
        'gentle': ('ambient/idle-h3-atlas.webp', 10, 10, 100),
        'hairpin': ('ambient/hairpin-atlas.webp', 8, 8, 64),
        'peek': ('ambient/peek-atlas.webp', 14, 7, 98),
        'affection': ('ambient/affection.webp', 8, 6, 48),
        'dizzy': ('ambient/dizzy-atlas.webp', 6, 6, 36),
        'requirement': ('ambient/requirement-atlas.webp', 6, 3, 18),
        'inspiration': ('ambient/inspiration-atlas.webp', 6, 4, 24),
        'notebook': ('ambient/notebook-atlas.webp', 11, 9, 99),
        'sleepy': ('ambient/sleepy-atlas.webp', 10, 5, 50),
        'book': ('knowledge-writing/pages.webp', 6, 4, 24),
        'sign': ('version-celebration/atlas.webp', 6, 5, 26),
        'pickup': ('ambient/pickup.webp', 5, 4, 20),
        'rub': ('ambient/ground-rub.webp', 6, 3, 18),
    }
    tracks = {key: [Image.fromarray(tile) for tile in frames(ART / path, cols, rows, count,
               pickup=key == 'pickup')] for key, (path, cols, rows, count) in layouts.items()}
    offsets = json.loads((ART / 'illustrated/h3-sockets.json').read_text())
    # 原生挥手身体每格40ms，摸头表情另按20ms采样，保留220ms睁眼的半格边界。
    layers = {key: Image.open(ART / f'illustrated/h3-standing-{key}.png').convert('RGBA')
              for key in ('eyes', 'open', 'half', 'closed', 'surprise')}
    eyes = {key: Image.alpha_composite(layers['eyes'], layers[key]) for key in ('open', 'half')}
    eyes['closed'] = layers['closed']
    eyes['surprise'] = Image.alpha_composite(eyes['open'], layers['surprise'])

    def registered(index, lid):
        """按原画眼位叠加指定表情，返回保持原始身体位置的成品格。"""
        overlay = Image.new('RGBA', eyes[lid].size)
        overlay.alpha_composite(eyes[lid], tuple(offsets[index]))
        return Image.alpha_composite(tracks['actions'][index], overlay.resize(CELL, Image.Resampling.LANCZOS))

    tracks['head'] = []  # 普通挥手仍用原轨，不覆盖身体点击的验收样本。
    for ms in range(0, 1600, 20):
        lid = 'half' if ms < 40 else 'closed' if ms < 160 else 'half' if ms < 220 else 'surprise' if ms < 520 else 'open'
        tracks['head'].append(registered(48 + ms // 40, lid))
    for index in range(48, 107):
        tracks['actions'][index] = registered(index, 'open')
    for tile, point in zip(tracks['inspiration'], json.loads((ART / 'ambient/inspiration-star.json').read_text())):
        add_star(tile, point)
    # 生产晕眩前景为“✧ · ✦”；用矢量还原，避免离线字体缺字变成方框。
    for tile in tracks['dizzy'][5:30]:
        draw = ImageDraw.Draw(tile)
        for center, radius in ((59, 8), (93, 9)):
            points = [(center, 23 - radius), (center + 2, 21), (center + radius, 23),
                      (center + 2, 25), (center, 23 + radius), (center - 2, 25),
                      (center - radius, 23), (center - 2, 21)]
            draw.polygon(points, fill='#e5b55c', outline='#735b37')
        draw.ellipse((75, 22, 77, 24), fill='#e5b55c')
    return tracks


def make_timeline(tracks, full):
    """输入图集和长片开关；返回逐事件画面、时长、DIP 位移及分段名称。"""
    events = []  # 单事件仅有一个角色格；同一动作间不插过渡缩放或跨动作溶解。
    x = 0.0  # 相对初始锚点的桌面 DIP 位移，连续传给后续所有动作。
    standing = tracks['gentle'][0]

    def add(tile, duration, label):
        """输入原格、毫秒和段名；以当前锚点追加单角色事件，无返回值。"""
        assert duration > 0 and tile.size == CELL
        events.append((tile, float(duration), x, label))

    def play(key, durations, label=None):
        """输入轨名、逐格毫秒与可选段名；完整追加该轨，无返回值。"""
        assert len(tracks[key]) == len(durations), key
        for tile, duration in zip(tracks[key], durations):
            add(tile, duration, label or key)

    def pause(duration=300):
        """输入停顿毫秒；在当前落脚位置保持共用站姿，无返回值。"""
        add(standing, duration, '停顿')

    def tilted(index, amount):
        """输入动作格号与提起量；将已合成眼睛的身体绕画布中心旋转并返回原尺寸图。"""
        # CSS负角为逆时针视觉，PIL正角为逆时针；身体与眼睛共用同一旋转。
        tile = tracks['actions'][index]
        angle = 2.4 * amount  # 对应生产pose.lean=-2.4*lift，负回弹时同步反向。
        padding = 32  # 临时透明边框只用于验证旋转后鞋底和发丝均未越过原画布。
        padded = Image.new('RGBA', (CELL[0] + padding * 2, CELL[1] + padding * 2))
        padded.alpha_composite(tile, (padding, padding))
        rotated = padded.rotate(angle, Image.Resampling.BICUBIC,
                                center=(CELL[0] / 2 + padding, CELL[1] / 2 + padding))
        bounds = rotated.getbbox()
        assert bounds and padding <= bounds[0] and padding <= bounds[1]
        assert bounds[2] <= CELL[0] + padding and bounds[3] <= CELL[1] + padding, '旋转裁切角色'
        return rotated.crop((padding, padding, CELL[0] + padding, CELL[1] + padding))

    def walk(direction, cycles):
        """输入左右方向及整周期数；先转头，逐相位移动 2 DIP，再原地收步。"""
        nonlocal x
        start = x  # 整段行走的起始桌面锚点，转头期间保持不动。
        turn = 107 if direction < 0 else 115
        base = 0 if direction < 0 else 24
        label = '左行' if direction < 0 else '右行'
        for index in range(8):
            add(tracks['actions'][turn + index], 35, label + '·转头')
        for step in range(cycles * 24):
            x = start + direction * step * 2
            add(tracks['actions'][base + step % 24], 1000 / 24, label + '·迈步')
        x = start + direction * cycles * 48
        # 完成最后一个相位后抵达完整周期终点；收步不再平移。
        for index in reversed(range(8)):
            add(tracks['actions'][turn + index], 35, label + '·收步')
        pause()

    pause(500)
    walk(-1, 2)
    walk(1, 2)
    if full:
        play('head', [20] * 80, '摸头惊喜与挥手')
    else:
        for tile in tracks['actions'][48:88]:
            add(tile, 40, '挥手')
    pause()
    play('requirement', [40] * 18, '按卡点头')
    pause()
    play('inspiration', [40] * 24, '掌心接星')
    pause(500)
    if not full:
        return events

    # 提起180ms、握持600ms、落地360ms；沿用 motion.ts 的平滑量和阻尼回弹。
    for elapsed in range(0, 180, 10):
        t = elapsed / 180
        amount = t * t * (3 - 2 * t)
        add(tilted(88 + math.floor(amount * 12 + .5), amount), 10, '提起')
    add(tilted(100, 1), 600, '握持')
    for elapsed in range(0, 360, 10):
        t = elapsed / 360
        amount = (1 - t * t * (3 - 2 * t)) * math.cos(t * math.pi * 2.5)
        compression = math.floor(-amount * 6 + .5)  # 负回弹对应压膝量，接近零时回中性格。
        index = 88 + math.floor(amount * 12 + .5) if amount >= 0 else 100 + compression if compression else 88
        add(tilted(index, amount), 10, '落地回弹')
    pause()
    play('dizzy', [36] * 5 + [40] * 25 + [36, 37, 37] * 2, '晕眩扶额')
    pause()
    # 取一种合法排列供历次编排对比，实际顺序由播放器抽签。
    for key, label in (('hairpin', '整理发夹'), ('notebook', '闲置灰蓝本'), ('peek', '探身偷看')):
        if key == 'peek':
            play('sleepy', [80] * 50, '久闲打盹')
        play('gentle', [40] * 100, '呼吸')
        play(key, [40] * len(tracks[key]), label)
    pause()
    play('affection', [50] * 48, '撒娇')
    pause()
    pages = json.loads((ART / 'knowledge-writing/pages.json').read_text())
    play('book', pages[:-1] + [1800 - sum(pages[:-1])], '工作绿书')
    for tile in reversed(tracks['book'][:6]):
        add(tile, 45, '收书')
    pause()
    timing = json.loads((ART / 'version-celebration/timing.json').read_text())
    for tile, duration in zip(tracks['sign'][:-1], timing['durationMs'][:-1]):
        add(tile, duration, '起跳举牌')
    area = timing['sign']  # 成品牌面的逻辑文本框，文字随图集而非固定屏幕坐标。
    label = Image.new('RGBA', (area['width'] * 4, area['height'] * 4))
    font = ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Bold.ttf', 59)
    ImageDraw.Draw(label).text((label.width / 2, label.height / 2), 'v7.14.36', font=font, anchor='mm', fill='#3b3333')
    labeled = tracks['sign'][-1].copy()
    labeled.alpha_composite(label.resize((area['width'], area['height']), Image.Resampling.LANCZOS),
                            (round(area['x'] - area['width'] / 2), round(area['y'] - area['height'] / 2)))
    for step in range(9):
        add(Image.blend(tracks['sign'][-1], labeled, step / 9), 20, '牌字淡入')
    add(labeled, 1900, '阅读版本号')
    for tile in reversed(tracks['sign'][:6]):
        add(tile, 45, '收牌')
    pause()
    walk(1, 1)
    for tile, duration in zip(tracks['pickup'][:-1], [49] * 8 + [48] * 11):
        add(tile, duration, '蹲下拾枝')
    # 产品12轮简演为3轮，保留每轮900ms、280ms停顿和完整920ms起身。
    for _ in range(3):
        play('rub', [50] * 18, '搓地（3轮简演）')
    add(tracks['rub'][0], 280, '握枝短停')
    for tile in reversed(tracks['pickup']):
        add(tile, 920 / 20, '起身')
    pause()
    walk(-1, 1)
    # 省略两分钟等待，用一次完整慢呼吸展示长睡眠，再模拟指针靠近后的唤醒。
    for tile in tracks['sleepy'][:27]:
        add(tile, 80, '入睡')
    for index in (27, 26, 25, 24, 23, 24, 25, 26):
        add(tracks['sleepy'][index], 450, '闭眼呼吸')
    for tile in tracks['sleepy'][27:]:
        add(tile, 40, '抬头醒来')
    pause(500)
    assert x == 0, '末尾必须回到初始桌面锚点'
    return events


def render(event):
    """输入单个事件；返回固定600×400背景上的单角色RGB画面。"""
    tile, _, x, _ = event
    image = Image.new('RGB', SIZE, '#e6eff0')
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, ORIGIN[1] + 354, SIZE[0], SIZE[1]), fill='#d3e3e4')
    draw.line((0, ORIGIN[1] + 354, SIZE[0], ORIGIN[1] + 354), fill='#a0bfc0')
    position = (ORIGIN[0] + round(x / DIP), ORIGIN[1])
    assert 0 <= position[0] <= SIZE[0] - CELL[0], position
    image.paste(tile, position, tile)
    return image


def mood_preview(output, tracks, captures):
    """错开三种表情的峰值，导出常速对照；提供原生截图时额外生成同基线拼版。"""
    titles = ('专注翻书', '摸头惊喜', '久闲打盹')
    timing = (('notebook', 120, 40), ('head', 400, 20), ('sleepy', 1040, 80))  # 轨名、开始毫秒和格长。
    base = backdrop(220, 354, titles)

    def pose(ms):
        """按同一毫秒时刻抽取三列原格；各自表演结束后回到相同站姿。"""
        shot = base.copy()
        for col, (key, start, step) in enumerate(timing):
            index = (ms - start) // step
            tile = tracks[key][index] if 0 <= index < len(tracks[key]) else tracks['gentle'][0]
            shot.paste(tile, (col * 220 + 5, 0), tile)
        return shot

    # 只在某一列切帧时重绘，使用同一张调色板保留微小腮红及口型。
    points = sorted({0, *(start + i * step for key, start, step in timing for i in range(len(tracks[key])))})
    sample = Image.new('RGB', (base.width, 4 * base.height))
    for row, ms in enumerate((0, 720, 2080, 3200)):
        sample.paste(pose(ms), (0, row * base.height))
    palette = sample.quantize(256)
    encoded = [pose(ms).quantize(palette=palette, dither=Image.Dither.NONE) for ms in points]
    durations = [end - start for start, end in zip(points, points[1:] + [5360])]
    encoded[0].save(output / 'fishbone-h3-mood.gif', save_all=True, append_images=encoded[1:],
                    duration=durations, loop=0, disposal=1, optimize=False)
    if captures:
        paths = ('native-idle/ambient-notebook.png', 'native-wave/desktop-surprise.png', 'native-idle/ambient-sleepy.png')
        sheet = backdrop(256, 430, titles)  # 全窗口等比归一到两倍桌面尺寸，不根据人物外框重定位。
        for col, path in enumerate(paths):
            shot = Image.open(captures / path).convert('RGBA')
            assert shot.width * 220 == shot.height * 180
            shot = shot.resize((360, 440), Image.Resampling.LANCZOS)
            sheet.paste(shot, (256 * col - 52, 0), shot)
        sheet.save(output / 'fishbone-h3-native.png')
        # 保留旧探针兼容性；仅当同轮产出完整睡醒窗口时，才拼入额外的原生对照。
        native = [captures / 'native-idle' / f'ambient-{key}.png' for key in ('notebook', 'sleep', 'wake', 'awake')]
        if all(path.is_file() for path in native):
            proof = backdrop(256, 430, ('专注翻书', '闭眼慢呼吸', '抬头', '看向鼠标'))
            for col, path in enumerate(native):
                shot = Image.open(path).convert('RGBA')
                assert shot.width * 220 == shot.height * 180
                shot = shot.resize((360, 440), Image.Resampling.LANCZOS)
                proof.paste(shot, (256 * col - 52, 0), shot)
            proof.save(output / 'fishbone-h3-behavior-native.png')


def export(output, captures=None):
    """输入预览目录和可选原生截图目录，输出预览及可核对的分段时刻表。"""
    output.mkdir(parents=True, exist_ok=True)
    tracks = load_tracks()
    mood_preview(output, tracks, captures)
    core = make_timeline(tracks, False)
    timeline = make_timeline(tracks, True)
    # GIF使用同一个调色板，累计边界舍入至10ms以保持1秒步态周期。
    sample = Image.new('RGB', (SIZE[0], SIZE[1] * 5))
    for row, index in enumerate((0, 12, 60, 155, len(core) - 8)):
        sample.paste(render(core[index]), (0, row * SIZE[1]))
    palette = sample.quantize(255)
    palette.putpalette(palette.getpalette()[:765] + [238, 191, 85])
    encoded, durations = [], []
    elapsed = 0.0
    for event in core:
        encoded.append(render(event).quantize(palette=palette, dither=Image.Dither.NONE))
        durations.append(10 * (round((elapsed + event[1]) / 10) - round(elapsed / 10)))
        elapsed += event[1]
    assert min(durations) >= 30
    encoded[0].save(output / 'fishbone-h3-core.gif', save_all=True, append_images=encoded[1:],
                    duration=durations, loop=0, disposal=1, optimize=False)
    # 原始RGB通过管道编码，无临时帧文件；60fps取样误差不超过半帧（8.34ms）。
    ends, elapsed = [], 0.0
    for event in timeline:
        elapsed += event[1]
        ends.append(elapsed)
    command = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo',
               '-pix_fmt', 'rgb24', '-s', f'{SIZE[0]}x{SIZE[1]}', '-r', str(FPS), '-i', '-',
               '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
               '-movflags', '+faststart', str(output / 'fishbone-h3-continuity.mp4')]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
        previous, data = -1, None
        for tick in range(math.ceil(elapsed * FPS / 1000)):
            # 在曝光中心取样，减少不整除60fps的35ms和41.67ms事件边界误差。
            index = min(len(timeline) - 1, bisect_right(ends, (tick + .5) * 1000 / FPS))
            if index != previous:
                data = render(timeline[index]).tobytes()
                previous = index
            encoder.stdin.write(data)
        encoder.stdin.close()
        assert encoder.wait() == 0, 'MP4编码失败'
    # 封面同样只显示一个角色，避免把动作拼版误当作连续播放。
    render(timeline[0]).save(output / 'fishbone-h3-continuity.png')
    elapsed, current = 0.0, None
    for event in timeline:
        if event[3] != current:
            print(f'{elapsed / 1000:6.3f}s  {event[3]}')
            current = event[3]
        elapsed += event[1]
    print(f'MP4 {elapsed / 1000:.3f}s; GIF {sum(durations) / 1000:.3f}s; {SIZE}; {FPS}fps')
    print('简演：三段闲置等待各保留4秒呼吸，第三段另保留完整打盹；搓地12轮改3轮；工作绿书示例1.8秒。')
    print('所有动作按产品原速；示例握持600ms；不展示无关UI，版本牌使用示例v7.14.36。')


if __name__ == '__main__':
    # 只接受显式输出目录，防止预览媒体进入生产素材目录。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--captures', type=Path)
    args = parser.parse_args()
    export(args.output, args.captures)
