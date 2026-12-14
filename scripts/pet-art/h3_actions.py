"""离线绑定 H3 正面、侧面和问候掌心。输出固定在 420×720 逻辑画布，左右按画面方向。"""
import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

# 只依赖随代码保存的 H3 图层；旧版动作、外部视频和 3D 模型均不参与。
ART = Path(__file__).resolve().parents[2] / 'src/renderer/pet/art/production'
PARTS = Path(__file__).with_name('h3-parts')
SIZE = (420, 720)
CELL = (210, 360)
Y, X = np.indices(SIZE[::-1], dtype='float32')
TAU = math.tau


def smooth(t):
    """将归一化进度钳制到 0..1，起止速度为零。"""
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def polygon(points):
    """沿画稿描出的顶点生成布尔遮罩，不使用整个人物的包围盒。"""
    mask = np.zeros(SIZE[::-1], np.uint8)
    cv2.fillPoly(mask, [np.int32(points)], 1)
    return mask.astype(bool)


def premul(image):
    """在预乘颜色空间插值，避免透明区域的黑色渗到轮廓。"""
    return np.asarray(Image.fromarray(image).convert('RGBa'))


def warp(layer, x, y):
    """按源坐标场反向采样一个已隔离的图层，返回直通透明度的 PIL 图像。"""
    pixels = cv2.remap(layer, np.float32(x), np.float32(y), cv2.INTER_LINEAR,
                       borderMode=cv2.BORDER_CONSTANT)
    return Image.fromarray(pixels, 'RGBa').convert('RGBA')


def split(image):
    """将空眼站姿拆成身体、双臂、双腿、鱼尾，补足手指原本挡住的裙边。"""
    source = np.asarray(image)
    body = source.copy()

    def take(mask):
        """从身体取出一块可驱动部件，同时清掉原位以免留下双影。"""
        layer = np.zeros_like(source)
        layer[mask] = body[mask]
        body[mask] = 0
        return premul(layer)

    # 从裙摆底边往下分开腿和尾骨；分界走两靴间的透明缝隙。
    tail = take(polygon([(251, 516), (281, 507), (317, 492), (397, 492),
                         (397, 606), (257, 606), (253, 550), (255, 530)]))
    legs = [take((Y >= 519) & half) for half in (X < 201, X >= 201)]
    # 两手并非镜像贴图，手背和指尖分别沿原画轮廓裁开。
    left = polygon([(121, 385), (141, 392), (165, 401), (160, 413), (154, 424),
                    (128, 458), (130, 463), (124, 472), (115, 483), (108, 488),
                    (99, 486), (76, 492), (76, 466), (115, 440), (121, 416)])
    right = polygon([(281, 385), (262, 392), (238, 401), (244, 414), (251, 425),
                     (274, 457), (274, 463), (280, 473), (291, 484), (297, 486),
                     (326, 492), (326, 467), (288, 438), (281, 416)])
    arms = [take(left), take(right)]
    # 沿袖口留出两像素压边，关节旋转时避免透出背景。
    for start, end in ((138, 166), (237, 265)):
        seam = body[386:406, start:end]
        cover = cv2.dilate(seam[:, :, 3], np.ones((4, 1), np.uint8))
        seam[(cover > 180) & (seam[:, :, 3] == 0)] = [47, 40, 42, 255]
    # 用相邻的裙面颜色补内侧，外侧保持透明，不在整张立绘上拉扯袖口。
    skirt = polygon([(166, 409), (235, 409), (250, 423), (297, 488),
                     (260, 510), (141, 510), (105, 488), (151, 423)])
    hidden = skirt & (left | right)
    body[hidden, :3] = cv2.inpaint(body[:, :, :3], hidden.astype('uint8'), 4, cv2.INPAINT_TELEA)[hidden]
    body[hidden, 3] = 255
    return premul(body), arms, legs, tail


def leg(layer, side, hip, foot):
    """按髋、膝、踝的相对位移驱动单腿；靴子刚性平移，着地时不缩放。"""
    hx, hy = hip
    fx, fy = foot
    # 从目标坐标反求小腿原画位置；抬脚时膝盖略向外屈。
    src_y = np.interp(Y, [519 + hy, 566 + .65 * fy + .35 * hy, 622 + fy, 730 + fy],
                      [519, 566, 622, 730]).astype('float32')
    src_y[Y < 519 + hy] = -1
    # 让腿轴在膝盖两侧尽量保持直线，避免弧形拉伸造成橡皮腿。
    weight = np.clip((src_y - 519) / 115, 0, 1)
    knee = side * max(0, -fy) * .21 * 4 * weight * (1 - weight)
    return warp(layer, X - hx - (fx - hx) * weight - knee, src_y)


def rotate(vector, angle):
    """在画面坐标中旋转一个骨段，角度为弧度。"""
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c, -s], [s, c]]) @ vector


def arm(layer, side, offset, angles):
    """袖口固定，连续驱动上臂、前臂、手掌；参数为三段相对原画的角度。"""
    # 左右保留各自的轴心。网格按骨长分段，肘腕附近对相邻骨骼的旋转加权。
    root = np.array([153 if side < 0 else 249, 397])
    axis = np.array([side * .61, .793])
    normal = np.array([axis[1], -axis[0]])
    joints = [0, 32, 69, 132]
    radians = np.radians(angles)
    tips = [root + offset]
    for i, theta in enumerate(radians):
        tips.append(tips[-1] + rotate(axis * (joints[i + 1] - joints[i]), theta))

    def section(distance):
        """取骨轴横截面的两个端点，返回变形前和变形后的坐标对。"""
        i = 0 if distance < 32 else 1 if distance < 69 else 2
        center = tips[i] + rotate(axis * (distance - joints[i]), radians[i])
        angle = (radians[0] * smooth(distance / 23) + (radians[1] - radians[0]) * smooth((distance - 14) / 36)
                 + (radians[2] - radians[1]) * smooth((distance - 56) / 26))
        edges = np.array([-28., 28.])[:, None]
        return (root + axis * distance + normal * edges, center + rotate(normal, angle) * edges)

    # 同一张透明手臂网格局部仿射采样，弯曲时前臂自然挡在上臂前。
    painted = np.zeros_like(layer)
    prev_src, prev_dst = section(-18)
    for distance in (0, 8, 14, 20, 26, 32, 38, 44, 50, 56, 63, 69, 76, 82, 120):
        src, dst = section(distance)
        for indices in ([0, 1, 2], [1, 2, 3]):
            a, b = np.float32([np.vstack(pair)[indices] for pair in ((prev_src, src), (prev_dst, dst))])
            x, y, w, h = cv2.boundingRect(b)
            assert 0 <= x < x + w <= SIZE[0] and 0 <= y < y + h <= SIZE[1]
            local = b - np.float32([x, y])
            block = cv2.warpAffine(layer, cv2.getAffineTransform(a, local), (w, h))
            mask = np.zeros((h, w), np.uint8)
            cv2.fillConvexPoly(mask, np.int32(np.rint(local * 16)), 1, shift=4)
            visible = (mask != 0) & (block[:, :, 3] > 0)
            painted[y:y+h, x:x+w][visible] = block[visible]
        prev_src, prev_dst = src, dst
    return Image.fromarray(painted, 'RGBa').convert('RGBA')


def greeting_arm(palm, hip, lift, reach, beat, flick):
    """从肩、肘到腕画出连续手臂；原画掌心绕腕独立转动，返回透明前景。"""
    # 肘先外展，小臂随后折起；两次招手时上臂保持稳定，手指始终朝上。
    shoulder = np.array([153, 397]) + hip
    elbow = shoulder + [-18 - 14 * lift, 30 - 18 * lift]
    angle = math.radians(124 + 118 * reach + 10 * beat)
    wrist = elbow + rotate([35 + 12 * reach, 0], angle)
    # 局部高分辨率描边，末端逐渐收细；上臂在黑色袖口斜线下方出袖。
    origin = np.array([16, 288])
    patch = np.zeros((216 * 3, 160 * 3, 4), np.uint8)

    def stroke(start, end, r1, r2, color):
        """连接两个带半径的关节，轮廓在弯肘处仍保持圆润。"""
        axis = end - start
        normal = np.array([-axis[1], axis[0]]) / np.linalg.norm(axis)
        corners = [start - normal * r1, start + normal * r1, end + normal * r2, end - normal * r2]
        cv2.fillConvexPoly(patch, np.int32(np.rint((corners - origin) * 3)), color)
        for center, radius in ((start, r1), (end, r2)):
            cv2.circle(patch, np.int32(np.rint((center - origin) * 3)), round(radius * 3), color, -1)

    # 使用与原画相同的暖色轮廓、内侧阴影和掌心高光。
    for inset, color in ((0, (74, 49, 51, 255)), (1.5, (235, 184, 174, 255)), (3, (255, 228, 216, 255))):
        stroke(shoulder, elbow, 12 - inset, 11.5 - inset, color)
        stroke(elbow, wrist, 11.5 - inset, 8.6 - inset, color)
    # 袖口遮住肩头，肘和前臂可自由移到袖口外侧。
    py, px = np.indices(patch.shape[:2]) / 3
    # 袖口向下约八像素有一段粉灰色投影，在袖外的胳膊不受影响。
    gap = py + origin[1] - shoulder[1] - .39 * (px + origin[0] - shoulder[0])
    shade = smooth(1 - gap / 10) * smooth((px + origin[0] - shoulder[0] + 21) / 10)
    patch[:, :, :3] = np.clip(patch[:, :, :3] * (1 - shade[:, :, None] * [.11, .23, .21]), 0, 255)
    patch[(px + origin[0] > shoulder[0] - 13) & (gap < 0)] = 0
    layer = Image.new('RGBA', SIZE)
    layer.alpha_composite(Image.fromarray(patch).resize((160, 216), Image.Resampling.LANCZOS), tuple(origin))
    # 手指从侧缘转向镜头，手腕比前臂略迟到达摆动峰值。
    scale = .56 + .27 * smooth((reach - .12) / .7)
    transform = cv2.getRotationMatrix2D((60, 62), 96 - 118 * reach - 10 * beat - 15 * flick, scale)
    transform[:, 2] += wrist - [60, 62]
    # 腕口交叠在小臂中段，沿腕轴收掉原画切面外露的两个角。
    hand = cv2.warpAffine(palm, transform, SIZE)
    along = (X - wrist[0]) * math.cos(angle) + (Y - wrist[1]) * math.sin(angle)
    across = (X - wrist[0]) * math.sin(angle) - (Y - wrist[1]) * math.cos(angle)
    hand[(along < 1) & (np.abs(across) > 6)] = 0
    layer.alpha_composite(Image.fromarray(hand, 'RGBa').convert('RGBA'))
    return layer


class Profile:
    """侧面原画只绑定一次，左右切换可见的发夹和袜纹；靴底在画布 y=707。"""

    def __init__(self):
        # 背身侧用同一运动轨迹，交换有骨纹和无骨纹的两条腿。
        self.parts = {}
        for name in ('body', 'body-other', 'tail', 'arm', 'leg', 'leg-plain'):
            source = np.array(Image.open(PARTS / f'{name}.png').convert('RGBA'))
            if name.startswith('leg'):
                # 让大腿伸进裙下，摆腿时不漏底；不拉长袜口和靴子。
                source[307:324] = source[326]
            self.parts[name] = premul(source)

    def walk(self, direction, phase, stride=1, crouch=0, tail_width=1):
        """按方向、相位、步幅、下沉量和尾巴露出比例，返回带侧眼的全身帧及零眼位。"""
        # 向右时围绕站姿轴翻转坐标；固定倍率由正、侧原图的头顶和鞋底标定。
        scale = 1.30
        x, y = 90 - direction * (X - 201) / scale, 461 + (Y - 707) / scale
        cycle = TAU * phase / 24
        # 每次接触后下沉，经过支撑腿时抬高。发梢和尾骨滞后于身体。
        drop = (3.5 * math.cos(2 * cycle - .85) - 2.3) * stride + crouch
        sway = math.cos(cycle - .18) * stride
        body_y = y - drop
        hair = smooth((x - 117) / 14) * smooth((body_y - 145) / 92)
        body = warp(self.parts['body' if direction < 0 else 'body-other'],
                    x - hair * (4 + 3 * math.sin(2 * cycle - 1)) * stride,
                    body_y - hair * 3 * math.sin(2 * cycle - 1.4) * stride)
        # 尾骨随每一步上下摆，尾根固定在裙后。
        tail_angle = math.radians((8 + 6 * math.sin(2 * cycle - .5)) * stride)
        c, s = math.cos(tail_angle), math.sin(tail_angle)
        # 转向右侧时尾尖从腿后逐步露出；正常行走保持原画宽度。
        tail_x = (x - 128) / tail_width
        result = warp(self.parts['tail'], 128 + c * tail_x - s * (body_y - 312),
                      312 + s * tail_x + c * (body_y - 312))

        def limb(far):
            """手臂与同侧腿反向摆动，肘略向前收；远手在躯干背后。"""
            # 远手摆到身前时露出裙边一点，避免侧面看起来只有一只手。
            angle = math.radians((39 if far else -31) * sway + 3 * stride)
            c, s = math.cos(angle), math.sin(angle)
            dx, dy = x - (73 if far else 94), body_y - 233
            along = -s * dx + c * dy
            return warp(self.parts['arm'], 94 + c * dx + s * dy + 8 * stride * smooth((along - 27) / 44),
                        233 + along)

        result.alpha_composite(limb(True))
        for far in (True, False):
            # 前半拍支撑脚相对窗口匀速退，后半拍抬脚向前越过另一腿。落地瞬间速度连续。
            t = (phase / 24 + .5 * far) % 1
            u = max(0, 2 * t - 1)
            travel = (t - .25 - smooth(u)) * 48 * SIZE[1] / (195 * scale) * stride
            rise = 24 * math.sin(math.pi * u) ** 2 * stride
            # 膝盖向前弯，踝以下保持刚性；只在离地时让鞋尖稍向下。
            ankle = 402 - rise
            angle = math.radians(.52 * rise * math.cos(math.pi * (u - .25)))
            c, s = math.cos(angle), math.sin(angle)
            dx, dy = x - 98 - travel, y - ankle
            weight = np.clip((y - 314 - drop) / (ankle - 314 - drop), 0, 1)
            # 单精度 sin(π) 有时略小于零，钳制后再取分数次幂，避免踝以下出现空像素。
            bend = .74 * rise * np.maximum(0, np.sin(math.pi * weight)) ** 1.45
            leg_x = x - travel * weight + bend
            leg_y = y - drop + (rise + drop) * weight
            boot = smooth((y - ankle + 15) / 16)
            pattern = 'leg' if far == (direction > 0) else 'leg-plain'
            foot = warp(self.parts[pattern], leg_x + boot * (98 + c * dx - s * dy - leg_x),
                        leg_y + boot * (402 + s * dx + c * dy - leg_y))
            if far:
                # 明暗区分近腿和远腿，交叉时鞋头依然可读。
                foot = foot.point([round(i * .82) for i in range(256)] * 3 + list(range(256)))
            result.alpha_composite(foot)
        result.alpha_composite(body)
        result.alpha_composite(limb(False))
        return result, (0, 0)


def turn_columns(x, source, target, progress):
    """把一排原画锚点按转向进度推向目标位置，返回每列所需的采样坐标。"""
    # 同一行的水平透视一致，只插值一次；两方向共用左向坐标。
    columns = np.asarray(source) + progress * np.subtract(target, source)
    # 锚点以外继续映射到透明区，不重复边缘列。
    row = np.interp(x[0], [-40, *columns, 440], [-40, *source, 440]).astype('float32')
    return np.broadcast_to(row, x.shape)


class Puppet:
    """同一 H3 母版上的各动作只改变关节、承重和发尾随动参数。"""

    def __init__(self):
        # 工作副本分层一次，所有动作共享眼窝及原画坐标。
        base = ART / 'illustrated'
        self.neutral = Image.open(base / 'h3-standing.png').convert('RGBA')
        self.eyes = {key: Image.open(base / f'h3-standing-{key}.png').convert('RGBA')
                     for key in ('eyes', 'open', 'half', 'closed')}
        self.body, self.arms, self.legs, self.tail = split(self.neutral)
        # 正面问候只替换抬起的那只手，步行则切到同一角色的侧面设定。
        self.palm = premul(np.asarray(Image.open(PARTS / 'palm.png').convert('RGBA')))
        self.profile = Profile()

    def pose(self, hip=(0, 0), head=(0, 0), feet=((0, 0), (0, 0)), swing=(0, 0), wave=None, wag=0, hair=0):
        """用髋及头位移、足端目标、摆臂与尾发角度生成一张不含眼睛的动作图。"""
        hx, hy = hip
        dx, dy = head
        # 躯干连接头与髋；面部始终是同一张刚性图层，只有两侧长发允许滞后。
        torso = smooth((Y - 334) / 72)
        strands = smooth((Y - 283) / 110) * smooth((np.abs(X - 201) - 77) / 14) * (Y < 440)
        body = warp(self.body, X - dx - (hx - dx) * torso - strands * hair,
                    Y - dy - (hy - dy) * smooth((Y - 330) / 60))
        # 尾根在裙下，尾尖以根为轴转动，先于双腿绘制。
        transform = cv2.getRotationMatrix2D((253, 519), wag, 1)
        transform[:, 2] += hip
        result = Image.fromarray(cv2.warpAffine(self.tail, transform, SIZE), 'RGBa').convert('RGBA')
        for layer, side, foot in zip(self.legs, (-1, 1), feet):
            result.alpha_composite(leg(layer, side, hip, foot))
        result.alpha_composite(body)
        for layer, side, angle in zip(self.arms, (-1, 1), swing):
            # 问候时用张掌替换下垂手，其他三条轨道仍按原网格取样。
            if wave is not None and side < 0:
                result.alpha_composite(greeting_arm(self.palm, hip, *wave))
                continue
            angles = (angle, angle * 1.25, angle * 1.6)
            result.alpha_composite(arm(layer, side, hip, angles))
        return result

    def quarter_head(self, direction, x, pivot, dip):
        """按方向、左向坐标、转头进度和下沉量，返回肩后的远侧发辫与含眼的头部。"""
        # 眼球先看向目的地，眼睑和皮肤在同一坐标场内投影。保留左右原有发夹。
        plate = Image.fromarray(self.body, 'RGBa').convert('RGBA')
        plate.alpha_composite(self.eyes['eyes'], (direction * 4, 0))
        plate.alpha_composite(self.eyes['open'])
        head = premul(np.asarray(plate)).copy()
        # 沿两条发辫和袖子间的留白取出头部，保留颈部的原画压边。
        head[(Y >= 438) | ((Y >= 329) & (np.abs(X - 201) < 67))] = 0
        # 远侧马尾绕至肩后，发梢比发根晚半拍消失。近侧马尾随耳朵移向后脑。
        braid = (x < 136) & (Y > 280) & (x < 117 + (Y - 280) * .55)
        back = np.zeros_like(head)
        back[braid], head[braid] = head[braid], 0
        trail = smooth((Y - 280) / 150)
        layer = warp(back, X + direction * (114 - 17 * trail) * pivot, Y - dip - 5 * pivot)
        # 耳后露出的发底取自侧面原画，遮在前发和卷发下，避免下颌转开后后脑出现空洞。
        if pivot > .4:
            rear = self.profile.parts['body']
            rear_x = x - 38 * (1 - pivot)
            underside = warp(rear, 90 + (rear_x - 201) / 1.3, 461 + (Y - 707 - dip) / 1.3)
            underside.paste((0, 0, 0, 0), mask=Image.fromarray((rear_x < 217) | (rear_x > 285)
                                                             | (Y < 251) | (Y > 332 + dip)))
            layer.alpha_composite(underside)
        # 骨饰、眉眼、下颌分区插值；不能把整张脸连同头饰一起压扁。
        # 鱼头在正面原画左边。向右时先把高点收向中轴，再从另一面露出。
        crest = [80, 139, 179, 223, 267, 347] if direction < 0 else [71, 130, 171, 212, 259, 347]
        crown = turn_columns(x, [40, 100, 160, 240, 296, 360], crest, pivot)
        face = turn_columns(x, [40, 72, 120, 146, 170, 191, 202, 233, 258, 277, 304, 337, 360],
                            [88, 115, 116, 122, 128, 137, 146, 172, 204, 235, 277, 317, 348], pivot)
        # 颈根留在躯干中心，耳下的卷发随头部转动。
        jaw = turn_columns(x, [40, 120, 168, 202, 236, 269, 310, 360],
                           [96, 120, 138, 163, 199, 247, 291, 351], pivot)
        sample = crown + (face - crown) * smooth((Y - 171) / 92)
        sample += (jaw - sample) * smooth((Y - 310) / 39)
        # 垂下巴时脸颊和眼睛跟随，头饰与发根不下坠。
        nod = smooth((Y - 216) / 112) * 8 * pivot
        return layer, warp(head, 201 - direction * (sample - 201), Y - dip - nod - 4 * pivot * trail)

    def turn(self, direction, index):
        """起步先转眼和脸，肩膀随后，最后打开步幅；收步反向取样。"""
        # 以站姿中轴为原点，左向的远侧在小坐标一端。下沉只影响髋以上，鞋底不动。
        x = 201 - direction * (X - 201)
        dip = 4 * math.sin(math.pi * (index + 1) / 9) ** 2
        if index >= 5:
            # 侧身后才迈步，留出足够时间让两脚从中线展开到接触姿。
            reach = (.43, .78, .97)[index - 5] if direction > 0 else 1
            return self.profile.walk(direction, 0, (.18, .52, .86)[index - 5], dip / 1.3, reach)

        # 肩、髋依次收向中线；裙摆保持展开，裙边不会随着肩宽一起收缩。
        twist = (.09, .255, .49, .75, 1)[index]
        shoulder = turn_columns(x, [100, 135, 153, 169, 201, 232, 249, 268, 302],
                                [116, 151, 156, 161, 174, 189, 217, 242, 276], twist)
        torso = self.body.copy()
        torso[(Y < 336) | ((Y < 438) & (np.abs(X - 201) >= 67))] = 0
        # 留足下颌压住的颈部，剔除原画中贴在颈侧的碎发。
        torso[310:336, 187:217] = self.body[331, 187:217]
        # 领口向前转，腰带到裙边逐渐恢复原宽。
        weight = (.52 + .48 * smooth((Y - 343) / 35)) * smooth((493 - Y) / 81)
        hip = dip + 8 * twist
        dress = warp(torso, X - direction * (shoulder - x) * weight, Y - hip)
        # 右转时鱼尾绕过身后；保持尾根藏在裙下，不横穿腿面。
        reach = (.87, .675, .39, .14, -.19)[index] if direction > 0 else 1 + .06 * twist
        result = warp(self.tail, 250 + (X - 201 - 49 * reach) / reach, Y - hip)
        if index < 4:
            braid, head = self.quarter_head(direction, x, (.17, .35, .56, .82)[index], dip)
            result.alpha_composite(braid)
        else:
            # 在肩膀转完前先换到侧脸；拓宽近眼和脸颊，随后才进入纯侧面。
            sample = turn_columns(x, [100, 134, 158, 185, 223, 275, 350],
                                  [97, 125, 173, 197, 231, 280, 350], 1)
            source = self.profile.parts['body' if direction < 0 else 'body-other']
            # 侧面额饰的高点先靠近头顶，颈根与正面领口同轴。
            sample = sample + (x - sample) * smooth((Y - 301) / 35)
            crest = x if direction < 0 else x + 6
            sample += (crest - sample) * smooth((245 - Y) / 44)
            # 与右转前一格的近侧发髻对齐，再让发梢跟上。
            if direction > 0:
                sample += 8 * smooth((Y - 193) / 52) * smooth((362 - Y) / 42)
            head = warp(source, 90 + (sample - 201) / 1.3, 461 + (Y - 707 - dip) / 1.3)
            mask = (Y > 456) | ((Y > 347) & (x < 246)) | ((Y > 404) & (x < 248 + (Y - 404) * .63))
            head.paste((0, 0, 0, 0), mask=Image.fromarray(mask))
        for far in (True, False):
            # 远手先隐到裙后；近侧手从侧缘回收到身前。
            side = direction if far else -direction
            part = int(side > 0)
            pivot = (-18 if far else 32) * direction * twist
            angle = side * (35 if far else 31) * twist
            sleeve = arm(self.arms[part], side, (pivot, hip - 3 * twist), (angle,) * 3)
            # 两脚先并向承重轴，鞋尖随转向偏移；鞋底保持同一水平线。
            shift = -side * 25 * twist
            result.alpha_composite(leg(self.legs[part], side, (shift, hip),
                                       (shift + direction * 8 * twist, 0)))
            # 裙摆同时遮住双腿和远手，近侧手在裙前。
            if not far:
                result.alpha_composite(dress)
            result.alpha_composite(sleeve)
        result.alpha_composite(head)
        return result, (0, 0)

    def greet(self, index):
        """40 帧一次问候，肩肘抬起后挥两次，首尾使用未经变形的母图。"""
        if index in (0, 39):
            return self.neutral, (0, 0)
        # 肘先起、掌后到，挥两次后手指先收，肘最后落回原位。
        lift = smooth(index / 9) * smooth((39 - index) / 10)
        reach = smooth((index - 1) / 9) * smooth((38 - index) / 10)
        beat = math.sin(TAU * 2 * np.clip((index - 9) / 20, 0, 1))
        flick = math.sin(TAU * 2 * np.clip((index - 10) / 20, 0, 1))
        head = (round(4 * lift), round(-3 * lift + 2 * beat))
        wave = (lift, reach, beat, flick) if reach > .08 else None
        return self.pose((2 * lift, -lift), head, swing=(22 * lift, -5 * lift), wave=wave,
                         wag=lift * (6 + 2 * beat), hair=-3 * lift), head

    def lift(self, amount):
        """正值提起双腿、展开双臂，负值只屈膝缓冲；可反向取样以支持快速松手。"""
        if amount == 0:
            return self.neutral, (0, 0)
        up = max(0, amount)
        head = (0, round(-10 * amount))
        feet = [(side * 13 * up, -31 * up) for side in (-1, 1)]
        spread = 22 * up + 6 * max(0, -amount)
        return self.pose((0, -13 * amount), head, feet, (spread, -spread),
                         wag=-9 * amount, hair=4 * amount), head

    def idle(self, index):
        """四秒呼吸循环；脚底固定，头肩轻移，发梢与鱼尾错开回位，并眨眼一次。"""
        phase = TAU * index / 100
        sway = math.sin(phase)
        breath = math.sin(phase / 2) ** 2
        head = (round(5 * sway), round(-6 * breath))
        follow = math.sin(phase - .5) + math.sin(.5) * math.cos(phase * 2)
        frame = self.pose((4 * sway, -2 * breath), head, swing=(3 * breath, -3 * breath),
                          wag=7 * follow, hair=-4 * follow) if index else self.neutral.copy()
        lid = 'closed' if 57 <= index <= 58 else 'half' if index in (56, 59) else 'open'
        if lid != 'closed':
            frame.alpha_composite(self.eyes['eyes'], head)
        frame.alpha_composite(self.eyes[lid], head)
        return frame


def pack(frames, columns, path):
    """保持统一格距写入无损 WebP，尾部未使用格保持透明。"""
    atlas = Image.new('RGBA', (columns * CELL[0], math.ceil(len(frames) / columns) * CELL[1]))
    for i, frame in enumerate(frames):
        atlas.paste(frame.resize(CELL, Image.Resampling.LANCZOS), (i % columns * CELL[0], i // columns * CELL[1]))
    path.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(path, lossless=True, method=4, exact=True)


def bake(output):
    """按播放器固定轨道顺序导出动作、逻辑眼位和自带眨眼的闲置循环。"""
    puppet = Puppet()
    poses = [puppet.profile.walk(direction, i) for direction in (-1, 1) for i in range(24)]
    poses += [puppet.greet(i) for i in range(40)]
    poses += [puppet.lift(i / 12) for i in range(13)]
    poses += [puppet.lift(-i / 6) for i in range(1, 7)]
    poses += [puppet.turn(direction, i) for direction in (-1, 1) for i in range(8)]
    frames, offsets = zip(*poses)
    pack(frames, 12, output / 'illustrated/h3-actions.webp')
    (output / 'illustrated/h3-sockets.json').write_text(json.dumps(offsets, separators=(',', ':')) + '\n')
    pack([puppet.idle(i) for i in range(100)], 10, output / 'ambient/idle-h3-atlas.webp')


if __name__ == '__main__':
    # 可用 --output 单独烘焙试片，不覆盖现有生产图集。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ART)
    bake(parser.parse_args().output)
