"""回读成品而非生成时的中间帧，核对动作衔接、头部注册及双脚接触。"""
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

# 逻辑画布缩半保存，客户端实际按 195 DIP 高显示。
ART = Path(__file__).resolve().parents[2] / 'src/renderer/pet/art/production'
CELL = (210, 360)
DIP = 195 / CELL[1]


def frames(path, columns, rows, count):
    """按运行时的行优先格序返回有效帧，并拒绝空格污染、越界或鞋边残片。"""
    atlas = Image.open(path).convert('RGBA')
    assert atlas.size == (columns * CELL[0], rows * CELL[1]), (path, atlas.size)
    result = []
    for index in range(columns * rows):
        # 当前帧矩形与前景二值图；忽略缩采样带来的微弱透明毛边。
        x, y = index % columns * CELL[0], index // columns * CELL[1]
        tile = np.asarray(atlas.crop((x, y, x + CELL[0], y + CELL[1])))
        if index >= count:
            assert not tile[:, :, 3].any(), (path, index, 'unused')
            continue
        mask = (tile[:, :, 3] >= 128).astype(np.uint8)
        left, top, width, height = cv2.boundingRect(mask)
        assert left >= 4 and top >= 4 and left + width <= 206 and top + height <= 356, (path, index)
        # 检查整个人物的非主连通域，不能靠清空脚底区域绕过。
        areas = cv2.connectedComponentsWithStats(mask)[2][1:, 4]
        assert np.count_nonzero(areas > 4) == 1, (path, index, areas)
        result.append(tile)
    return result


def shoes(tile):
    """在尾巴以下取两靴的中心横坐标、鞋底纵坐标，按画面从左到右排序。"""
    mask = (tile[310:, :, 3] >= 128).astype(np.uint8)
    boxes = cv2.connectedComponentsWithStats(mask)[2][1:]
    feet = sorted((x + w / 2, y + h + 310) for x, y, w, h, area in boxes if area > 100)
    assert len(feet) == 2, feet
    return np.array(feet)


def skin_x(region):
    """在指定手部区域排除裙纹、头发和背景，返回掌心横向重心及最高指尖。"""
    red, green, _, alpha = region.astype(int).transpose(2, 0, 1)
    y, x = np.nonzero((red > 232) & (red - green > 15) & (alpha >= 128))
    assert len(x) > 140, '手掌未清晰出现'
    return x.mean(), y.min()


def check_stride(cycle, direction):
    """把两方向统一看作向左，实测每个支撑半周期鞋尖在桌面坐标中的漂移。"""
    facing = [tile if direction < 0 else tile[:, ::-1] for tile in cycle]
    toes = []
    for phase, tile in enumerate(facing):
        # 承重靴底有连续的前掌色块；即使另一只鞋刚要落地，也能与露出的小段鞋尖区分。
        sole = np.flatnonzero(tile[352, :, 3] >= 128)
        runs = np.split(sole, np.flatnonzero(np.diff(sole) > 1) + 1)
        contacts = [run[0] for run in runs if len(run) >= 23]
        assert contacts and len(sole) >= 34, (phase, contacts)
        toes.append(contacts[0])
        if phase % 12 == 0:
            assert np.ptp(sole) >= 84, (phase, '前后脚未展开')
        if phase % 12 == 6:
            assert np.ptp(sole) <= 45, (phase, '交叉时应只有一脚着地')
        # 侧眼必须留在面部，不能切回正面或用空眼层替代。
        eye = tile[124:157, 70:87] if direction < 0 else tile[124:157, 78:95]
        assert np.count_nonzero((eye[:, :, 0] < 75) & (eye[:, :, 3] >= 128)) >= 28, phase
    # 近侧腿向前时近侧手退后；后半拍近侧鞋的暗色鞋底随脚抬起。
    arm = [skin_x(facing[i][217:255, 48:154])[0] for i in (0, 12)]
    assert arm[0] - arm[1] > 20, (direction, arm)
    raised = facing[18][331:344, 78:131]
    assert np.count_nonzero((raised[:, :, 0] < 100) & (raised[:, :, 3] >= 128)) > 180
    # 两次接触相差12帧，每相位窗口位移2 DIP；以每个半周期的接触帧为基准。
    track = np.array(toes).reshape((2, 12)) * DIP
    return track - track[:, :1] - 2 * np.arange(12)


def check_turn(standing, turns, contact):
    """覆盖站姿到第一步的九个衔接点，防止正面直接跳到侧面，收步按相反顺序复用。"""
    # 半透明边缘不计；同时限制单帧轮廓突变与头部单独跳变，不能靠调整步幅过关。
    masks = np.stack([tile[:, :, 3] >= 128 for tile in [standing, *turns, contact]])
    changes = masks[1:] ^ masks[:-1]
    total = changes.sum(axis=(1, 2))
    heads = changes[:, :169].sum(axis=(1, 2))
    assert total.max() < 4500 and heads.max() < 1800, (total, heads)
    # 将两侧都看作向左。近眼要随转头向前移，远眼逐渐收窄后再被遮挡。
    widths = []
    for tile in turns[:5]:
        # 眼眶内深色瞳孔及睫毛的连通域，过滤发饰与头发上的零星暗点。
        band = tile[137:155]
        mask = ((band[:, :, 0] < 80) & (band[:, :, 3] >= 128)).astype('uint8')
        boxes = cv2.connectedComponentsWithStats(mask)[2][1:]
        eyes = sorted((x + w / 2, w) for x, _, w, _, area in boxes if area > 30)
        widths.append(eyes)
    assert [len(pair) for pair in widths] == [2, 2, 2, 2, 1], widths
    # 转至四分之三时，两眼仍清晰分开，透视差能与正面缩放区分。
    near = int(widths[3][0][1] < widths[3][1][1])
    assert widths[3][near][1] > 2 * widths[3][1-near][1], widths
    assert abs(widths[0][near][0] - widths[3][near][0]) >= 12, widths
    return total.max()


def verify():
    """用站姿作基准；把步态换到桌面坐标检查支撑脚与左右镜像误差。"""
    base = ART / 'illustrated'
    actions = frames(base / 'h3-actions.webp', 12, 11, 123)
    idle = frames(ART / 'ambient/idle-h3-atlas.webp', 10, 10, 100)
    sockets = np.array(json.loads((base / 'h3-sockets.json').read_text()))
    assert sockets.shape == (123, 2) and np.isfinite(sockets).all()
    assert not sockets[:48].any() and not sockets[107:].any()
    # 空眼母图与挥手首末、提起原点必须一致。侧身接触姿不能复用正面站姿。
    neutral = Image.open(base / 'h3-standing.png').convert('RGBA')
    reference = np.asarray(neutral.resize(CELL, Image.Resampling.LANCZOS))

    def identical(actual, expected):
        """WebP 允许改写全透明区的隐藏 RGB；逐像素检查所有 alpha 和可见颜色。"""
        visible = expected[:, :, 3] > 0
        return np.array_equal(actual[:, :, 3], expected[:, :, 3]) and np.array_equal(actual[visible], expected[visible])

    for index in (48, 87, 88):
        assert not sockets[index].any()
        assert identical(actions[index], reference), index
    for layer in ('eyes', 'open'):
        neutral.alpha_composite(Image.open(base / f'h3-standing-{layer}.png'))
    assert identical(idle[0], np.asarray(neutral.resize(CELL, Image.Resampling.LANCZOS)))
    # 包含两端站姿和接触姿，防止将突变挪到图集分段的边界。
    peaks = [check_turn(idle[0], actions[start:start+8], actions[contact])
             for start, contact in ((107, 0), (115, 24))]
    # 固定头顶至眉眼的宽度，衣袖、鱼尾与手臂不参与人物尺度估算。
    head = lambda tile: cv2.boundingRect((tile[:148, :, 3] >= 128).astype('uint8'))[2]
    assert max(abs(head(tile) / head(reference) - 1) for tile in actions[48:107] + idle) < .01
    assert max(abs(head(tile) / head(actions[0]) - 1) for tile in actions[:48]) < .01
    assert .72 < head(actions[0]) / head(reference) < .84
    # 转身会改变可见宽度，改测头顶、鞋底与正面站姿的纵向距离。
    for tile in actions[:48] + actions[107:]:
        top, bottom = np.flatnonzero((tile[:, :, 3] >= 128).any(axis=1))[[0, -1]]
        assert 55 <= top <= 64 and bottom == 353, (top, bottom)
    assert max(abs(shoes(tile)[:, 1] - 354).max() for tile in idle + actions[48:88]) <= 1
    left, right = check_stride(actions[:24], -1), check_stride(actions[24:48], 1)
    drift = max(abs(left).max(), abs(right).max())
    assert drift <= .6 and abs(left - right).max() <= .6, (left, right)
    # 脸颊外的掌心：两次内摆与外摆的重心差必须肉眼可读，整个动作手指都高于下巴。
    palm = [skin_x(tile[145:185, :61]) for tile in actions[58:78]]
    assert max(top for _, top in palm) <= 11
    for start in (0, 10):
        assert palm[start + 2][0] - palm[start + 7][0] > 12, palm
    assert np.all(shoes(actions[100])[:, 1] < 350)
    assert len({tile.tobytes() for tile in actions[48:88]}) >= 28
    print(f'PASS 123 action + 100 idle frames, two palm swings; maximum planted drift {drift:.3f} DIP; '
          f'peak silhouette change per turn: {peaks[0]} / {peaks[1]} px')


if __name__ == '__main__':
    verify()
