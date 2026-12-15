"""用 H3 站姿、独立手势和固定的靴底烘焙一次性表情动作和摸头表情层。"""
import argparse
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from h3_actions import ART, SIZE, TAU, X, Y, arm, leg, pack, premul, smooth, warp
from h3_props import StandingLayers, forearm, place

# 支点均为原画坐标；两个手型共用腕口，画面左手为手背朝外。
NECK = np.array([201, 333])
WRIST = np.array([22, 50])


def rotation(degrees):
    """输入画面顺时针角度，返回不改变长度的二维旋转矩阵。"""
    return cv2.getRotationMatrix2D((0, 0), -degrees, 1)[:, :2]


def hand(point):
    """以腕为原点描绘伸食指或并指手背，返回四倍精度的预乘透明部件。"""
    # 轮廓沿小指、无名指、中指、食指、拇指绘制，指缝不贯穿手背。
    if point:
        outline = [(-7, 4), (-9, -4), (-14, -10), (-15, -17), (-13, -21), (-10, -22),
                   (-9, -25), (-5, -26), (-3, -29), (1, -29), (2, -41), (4, -45),
                   (7, -45), (9, -43), (9, -23), (13, -21), (15, -16), (14, -11),
                   (11, -6), (7, -2), (7, 4)]
        seams = [[(-10, -22), (-8, -18), (-8, -14)], [(-5, -26), (-3, -22), (-3, -17)],
                 [(1, -29), (3, -25), (3, -19)], [(9, -23), (10, -18), (8, -15)]]
    else:
        outline = [(-7, 4), (-9, -4), (-13, -15), (-14, -30), (-13, -33), (-11, -34),
                   (-9, -33), (-8, -38), (-6, -41), (-3, -41), (-2, -39), (-1, -43),
                   (1, -45), (4, -44), (5, -42), (5, -37), (7, -40), (10, -40),
                   (12, -38), (11, -20), (15, -25), (18, -26), (20, -24), (19, -20),
                   (14, -10), (8, -3), (7, 4)]
        seams = [[(-9, -33), (-8, -25), (-7, -20)], [(-2, -39), (-2, -23)],
                 [(5, -37), (4, -23)], [(11, -20), (10, -15)]]
    # 掌根不画横线，在前臂内部收口。保持指尖圆润，手背高光和原裙旁的肤色一致。
    pixels = np.zeros((58 * 4, 45 * 4, 4), 'uint8')
    contour = np.int32((WRIST + outline) * 4)
    cv2.fillPoly(pixels, [contour], (252, 224, 209, 255))
    rim = cv2.distanceTransform(pixels[:, :, 3], cv2.DIST_L2, 3)
    pixels[(rim > 0) & (rim < 8)] = (234, 182, 169, 255)
    cv2.polylines(pixels, [contour], False, (99, 60, 60, 255), 6)
    for line in seams:
        cv2.polylines(pixels, [np.int32((WRIST + line) * 4)], False, (148, 86, 81, 255), 4)
    cv2.ellipse(pixels, (80, 164), (13, 6), 32, 0, 360, (255, 237, 224, 255), -1)
    # 预滤波保留亚像素描边，避免腕部转动时指缝在相邻格闪烁。
    return cv2.GaussianBlur(pixels, (7, 7), 1.48)


def envelope(i, start, up, down, end):
    """用四个帧号定义起、到位、离开、复位，返回当前动作的权重。"""
    return smooth((i - start) / (up - start)) * smooth((end - i) / (end - down))


def blink(i, first, last):
    """输入首末闭眼格，前后一格半睁，其余睁眼。"""
    return 'closed' if first <= i <= last else 'half' if i in (first - 1, last + 1) else 'open'


class Expressions(StandingLayers):
    """共享角色图层，表情只驱动颈、肩、肘、腕与目光，不缩放全身。"""

    def __init__(self):
        super().__init__()
        # 撒娇和惊喜共用两颊淡红；上睑位移从睫毛向额头与下眼缘平滑衰减。
        self.hands = {'pin': hand(True), 'open': hand(False)}
        self.cheeks = np.exp(-((np.abs(X - 201) - 36) / 14) ** 2 - ((Y - 304) / 6) ** 2)
        self.upper = smooth((24 - np.abs(np.abs(X - 202) - 34)) / 10) * smooth((Y - 255) / 14) * smooth((299 - Y) / 24)

    def surprise(self):
        """从正视原画抬起上睑、微张嘴，返回仅覆盖眼颊和嘴的透明图层。"""
        # 两眼用同一张原画取样，保留反光和原有眼线；鼻梁、下颌和刘海不动。
        neutral = np.asarray(self.p.idle(0))  # 原画实色区限定腮红外缘，不能填上脸颊与头发的透明缝。
        rgb = neutral[:, :, :3]
        face = cv2.remap(rgb, X, Y + 5 * self.upper, cv2.INTER_LINEAR)
        # 原笑纹在嘴角两侧留下痕迹，先用邻近肤色修复再画出深色口腔与舌尖。
        mouth = np.zeros(X.shape, 'uint8')
        mouth[306:315, 191:214] = 255
        face = cv2.inpaint(face, mouth, 4, cv2.INPAINT_TELEA)
        cv2.ellipse(face, (202, 311), (6, 7), 0, 0, 360, (123, 68, 67), -1, cv2.LINE_AA)
        cv2.ellipse(face, (202, 313), (4, 3), 0, 0, 360, (246, 147, 138), -1, cv2.LINE_AA)
        # 覆盖整块眼白，防止视线跟随鼠标时在眼尾漏出第二重瞳孔。
        eyes = smooth((26 - np.abs(np.abs(X - 202) - 34)) / 5) * smooth((27 - np.abs(Y - 281)) / 5)
        alpha = np.maximum(eyes, smooth((15 - np.hypot(X - 202, Y - 311)) / 3))
        layer = Image.fromarray(np.dstack((np.where(alpha[..., None] > 0, face, 0), np.uint8(255 * alpha))))
        blush = Image.new('RGBA', SIZE, '#ff7276')
        blush.putalpha(Image.fromarray(np.uint8(95 * self.cheeks * (neutral[:, :, 3] == 255))))
        layer.alpha_composite(blush)
        return layer

    def gesture(self, frame, side, shoulder, target, angle, lift, *, pin=False, inward=False):
        """肩先抬起，肘带腕走圆弧，最后把指尖锁在发饰、额头或领口目标上。"""
        # 两边向胸前收拢时只反射手部，左右袜纹、头饰和鱼尾不变。
        mirror = np.diag([-side, 1])
        final = rotation(angle) @ mirror
        tip = (5, -44) if pin else (1, -43)
        end = target - final @ tip
        # 同侧肘部先于前臂展开，起止位置沿用垂臂原画的关节。
        lead = lift + .28 * lift * (1 - lift)
        raised = np.array([side * 17, 33]) if inward else np.array([-43, -5])
        bend = np.array([side * 18, 30]) * (1 - lead) + lead * raised
        elbow = shoulder + bend
        if inward:
            # 前臂向镜头折起时投影缩短，双腕先上提、再在胸前相遇。
            rest = shoulder + [side * 37, 61]
            control = shoulder + [side * 19, -8]
            wrist = rest * (1 - lift) ** 2 + 2 * control * lift * (1 - lift) + end * lift ** 2
            elbow += [side * 11 * math.sin(math.pi * lift), 0]
        else:
            # 沿肘轴向外绕到头侧，再延伸至发夹或额头，避免中途穿过面部。
            delta = end - shoulder - raised
            phase = math.degrees(math.atan2(delta[1], delta[0])) % 360
            axis = 124 + (phase - 124) * lift
            length = 37 + (np.linalg.norm(delta) - 37) * smooth((lift - .47) / .53)
            wrist = elbow + rotation(axis) @ [length, 0]
        forearm(frame, shoulder, elbow, wrist, raised=True)
        turn = -137 + (-side * angle + 137 - 360 * inward) * lift
        # 掌心由侧缘转向正面，食指接近发髻时才伸直；只有手的透视发生变化。
        spread = smooth((lift - .42) / .39)
        projection = np.diag([.78 + .22 * spread, 1 - (.38 if pin else .19) * (1 - spread)])
        place(frame, self.hands['pin' if pin else 'open'], WRIST * 4, wrist, mirror @ rotation(turn) @ projection / 4)

    def pose(self, offset, hip, tilt, gaze, lid, wag, *, swing=(0, 0), reach=0, gesture='', adjust=0, focus=0):
        """用颈髋位移、头尾角度、视线、垂睑量 focus 和手势进度合成一格；双靴固定。"""
        neck = NECK + offset
        matrix = rotation(tilt)
        # 过肩长发随头部转向，卷尾受重力下垂；眼睛、睫毛及发夹保持刚性注册。
        face = Image.fromarray(self.p.body, 'RGBa').convert('RGBA')
        if gesture == 'heart':
            blush = Image.new('RGBA', SIZE, '#ff7276')
            blush.putalpha(Image.fromarray(np.uint8(111 * self.cheeks * reach)))
            face.alpha_composite(blush)
        if lid != 'closed':
            face.alpha_composite(self.p.eyes['eyes'], tuple(map(round, gaze)))
        face.alpha_composite(self.p.eyes[lid])
        if lid == 'open' and focus:
            # 只重采样不透明的眼周；全图往返预乘会改动半透明发丝的颜色。
            eye = np.s_[255:299, 144:260]
            patch = cv2.remap(np.asarray(face), X[eye], Y[eye] - np.float32(4 * focus) * self.upper[eye], cv2.INTER_LINEAR)
            face.paste(Image.fromarray(patch), (144, 255))
        head = premul(np.asarray(face)) * self.head_mask[:, :, None]
        # 颈部带肩，裙摆跟髋；举手时只提对应泡袖，双手合拢时微微耸肩。
        weight = smooth((Y - neck[1]) / (519 + hip[1] - neck[1]))
        dx = offset[0] + (hip[0] - offset[0]) * weight
        dy = offset[1] + (hip[1] - offset[1]) * weight
        lift = (6 if gesture == 'heart' else 25) * reach
        arm_side = np.abs(X - 201) if gesture == 'heart' else 201 - X
        sleeve = smooth((arm_side - 16) / 26) * smooth((Y - 328) / 27) * smooth((439 - Y) / 40)
        dress = warp(self.dress, X - dx - np.sign(X - 201) * sleeve * lift * .32, Y - dy + sleeve * lift)
        frame = Image.new('RGBA', SIZE)
        place(frame, self.p.tail, [253, 519], np.array([253, 519]) + hip, rotation(wag))
        for side, layer in zip((-1, 1), self.p.legs):
            frame.alpha_composite(leg(layer, side, hip, (0, 0)))
        frame.alpha_composite(dress)
        # 从目标像素反推头部原画坐标，发梢回摆与偏头共用一次取样。
        x, y = X - neck[0], Y - neck[1]
        trail = smooth((y + 54) / 120) * smooth((np.abs(x) - 55) / 24)
        x += (offset[0] * .43 - tilt * .93) * trail
        frame.alpha_composite(warp(head, 201 + matrix[0, 0] * x + matrix[1, 0] * y,
                                   333 + matrix[0, 1] * x + matrix[1, 1] * y))
        # 垂臂与手势都从同一个袖口出发，肩膀跟随所在高度的躯干偏移。
        for side, layer, sway in zip((-1, 1), self.p.arms, swing):
            shoulder = np.array(offset) * .72 + np.array(hip) * .28
            if reach < .015 or (side == 1 and gesture != 'heart'):
                frame.alpha_composite(arm(layer, side, shoulder, (sway, sway * 1.25, sway * 1.6)))
                continue
            shoulder += [201 + side * (48 + .14 * lift), 398 - 1.15 * lift]
            if gesture == 'heart':
                target = neck + [side * (2 + adjust), 23 + 3 * side + adjust]
                self.gesture(frame, side, shoulder, target, -side * 56, reach, inward=True)
            elif gesture == 'pin':
                target = neck + matrix @ [-90 + adjust, -84 - adjust]
                self.gesture(frame, side, shoulder, target, 12 + adjust, reach, pin=True)
            else:
                target = neck + matrix @ [-37, -84]
                self.gesture(frame, side, shoulder, target, 49 + tilt, reach)
        return frame

    def hairpin(self, i):
        """看向左发髻，食指抵住十字夹，两次小幅拨正后松手。"""
        look = envelope(i, 0, 6, 37, 45)
        lean = envelope(i, 3, 21, 41, 60)
        reach = envelope(i, 4, 22, 41, 58)
        tap = 5 * envelope(i, 22, 26, 27, 31) + 3 * envelope(i, 31, 35, 36, 41)
        wag = 8 * envelope(i, 8, 29, 43, 63)
        return self.pose((-5 * lean, 5 * lean - tap * .4), (6 * lean, 2 * lean), -9 * lean - .24 * tap,
                         (-4 * look, -2 * look), blink(i, 43, 44), -wag, swing=(0, -6 * lean),
                         gesture='pin', reach=reach, adjust=tap)

    def peek(self, i):
        """眼神先行，右探、微收、再探，最后眼神与身体依次回正。"""
        look = envelope(i, 0, 7, 69, 78)
        lean = envelope(i, 7, 36, 42, 91) - .28 * envelope(i, 42, 53, 54, 64)
        lean += .36 * envelope(i, 54, 65, 68, 89)
        weight = envelope(i, 4, 29, 65, 94)
        tail = envelope(i, 13, 41, 66, 97)
        return self.pose((25 * lean, 7 * lean), (-9 * weight, 5 * weight), 9 * lean,
                         (4 * look, -2 * look + 4 * envelope(i, 43, 51, 58, 69)), blink(i, 52, 53),
                         -12 * tail + 5 * lean, swing=(20 * weight, 13 * lean))

    def sleepy(self, i):
        """输入 80ms 格号；先困倦地撑开一次眼睛，再垂头打盹，醒来轻轻回弹。"""
        # 眼神和眼皮领先，颈部随后下沉；髋部只略微屈膝，保持两只靴子着地。
        heavy = envelope(i, 0, 7, 9, 14) + envelope(i, 13, 19, 32, 39)
        nod = .25 * envelope(i, 3, 10, 11, 16) + envelope(i, 14, 27, 30, 41)
        wake = envelope(i, 35, 41, 42, 49)
        tail = envelope(i, 16, 30, 32, 47)
        lid = 'closed' if 20 <= i <= 32 else 'half' if 7 <= i <= 10 or 17 <= i <= 34 else 'open'
        return self.pose((-5 * nod, 16 * nod - 3 * wake), (2 * nod, 3 * nod), 6 * nod - wake,
                         (0, 3 * heavy), lid, 7 * tail - 2 * wake, swing=(-4 * nod, 4 * nod), focus=heavy)

    def affection(self, i):
        """双手收到胸前，闭眼偏头蹭肩一次，睁眼后再放下手。"""
        reach = envelope(i, 0, 13, 33, 47)
        nuzzle = envelope(i, 6, 23, 26, 43)
        press = envelope(i, 14, 22, 25, 34)
        tail = envelope(i, 6, 17, 31, 47) * math.sin(TAU * (i - 7) / 24)
        return self.pose((7 * nuzzle, -5 * reach + 10 * press), (-6 * nuzzle, 4 * press),
                         13 * nuzzle - 3 * reach, (-2 * nuzzle, -2 * reach), blink(i, 20, 26),
                         11 * tail, gesture='heart', reach=reach, adjust=5 * (1 - press))

    def dizzy(self, i):
        """目光滞后，闭眼扶额；左右摆幅逐步衰减，落手并站稳。"""
        reach = envelope(i, 0, 6, 28, 35)
        dip = envelope(i, 0, 7, 25, 35)
        sway = math.sin(TAU * (i - 3) / 16) * math.exp(-i / 19) * dip
        return self.pose((-5 * dip + 14 * sway, 10 * dip), (-8 * sway, 7 * dip),
                         -6 * dip + 9 * sway, (-4 * reach, 2 * reach), blink(i, 5, 29),
                         13 * sway, swing=(0, -12 * dip + 10 * sway), gesture='temple', reach=reach)


def bake(output):
    """逐条写入完整的行优先图集，首末格直接复用睁眼站姿。"""
    actor = Expressions()
    standing = actor.p.idle(0)
    (output / 'illustrated').mkdir(parents=True, exist_ok=True)
    actor.surprise().save(output / 'illustrated/h3-standing-surprise.png', optimize=True)
    for name, action, columns, count in [('hairpin-atlas', actor.hairpin, 8, 64), ('peek-atlas', actor.peek, 14, 98),
                                         ('sleepy-atlas', actor.sleepy, 10, 50),
                                         ('affection', actor.affection, 8, 48), ('dizzy-atlas', actor.dizzy, 6, 36)]:
        frames = [standing, *(action(i) for i in range(1, count - 1)), standing]
        pack(frames, columns, output / 'ambient' / f'{name}.webp')


if __name__ == '__main__':
    # 默认写入生产目录，可指定试片目录逐格复核。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ART)
    bake(parser.parse_args().output)
