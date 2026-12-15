"""在 H3 站姿上离线绘制按卡点头、掌心接星和闲置翻本；星星只输出挂点。"""
import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from h3_actions import ART, SIZE, arm, pack, premul, smooth
from h3_expressions import Expressions, WRIST, blink, envelope, rotation
from h3_props import forearm, place

# 道具在独立的四倍精度局部画布绘制；原点在卡片下沿或书脊底端，纵轴朝下。
ORIGIN = np.array([88, 125])
INK = '#48373b'
# 翻本专用手型以腕口为原点，局部横轴指向指尖。取食指指腹而非外轮廓作接触点。
CUFF = np.array([8, 21])
PAD = np.array([32, -10])
# 挑页时食指比平握多伸出的原画像素，手型和腕部定位共用。
FLICK = np.array([5, 0])


def between(a, b, t):
    """按已缓动的进度插值两个点，返回原画浮点坐标。"""
    return np.array(a) * (1 - t) + np.array(b) * t


def cup():
    """以腕为支点，描出朝画面左侧微弯的掌心、拇指和分层指尖。"""
    # 指尖略高于掌心，保留掌根开口与前臂衔接；掌心正上方留给接住的星星。
    edge = [(3, -7), (-3, -10), (-9, -17), (-14, -19), (-17, -17), (-15, -13),
            (-12, -10), (-19, -10), (-31, -14), (-39, -21), (-42, -21), (-43, -18),
            (-47, -19), (-49, -16), (-46, -11), (-47, -9), (-39, -2), (-30, 2),
            (-21, 6), (-11, 7), (-4, 6), (3, 7)]
    wrist = np.array([54, 27]) * 4
    color = np.zeros((42 * 4, 64 * 4, 4), 'uint8')
    points = np.int32(edge) * 4 + wrist
    cv2.fillPoly(color, [points], (252, 224, 209, 255))
    rim = cv2.distanceTransform(color[:, :, 3], cv2.DIST_L2, 3)
    color[(rim > 0) & (rim < 9)] = (234, 182, 169, 255)
    cv2.polylines(color, [points], False, (99, 60, 60, 255), 7)
    for line in [[(-43, -18), (-35, -10), (-28, -8)], [(-46, -11), (-37, -5), (-30, -3)],
                 [(-12, -10), (-16, -7), (-17, -4)]]:
        cv2.polylines(color, [np.int32(line) * 4 + wrist], False, (163, 99, 92, 255), 4)
    return cv2.GaussianBlur(color, (7, 7), 1.45), wrist


def notebook_hand(grip, flick):
    """按握紧、挑页两种权重描出四指，拇指收在书后；返回腕口对齐的四倍手背图。"""
    # 从垂手的舒展轮廓过渡到圆握。挑页时仅食指向前探，其余三指顺势内收。
    loose = 1 - grip
    index = PAD[0] + FLICK[0] * flick + 5 * loose
    middle = 35 - 4 * flick + 5 * loose
    ring = 32 - 4 * flick + 5 * loose
    pinky = 26 - 3 * flick + 6 * loose
    edge = [(-3, -7), (5, -8), (13, -13), (21, -14 - 6 * loose), (24, -14 - 5 * loose),
            (22, -14 + 5 * loose), (index - 7, -14 - 2 * flick), (index - 2, -14 - flick),
            (index + 1, -12), (index + 2, -9), (index + 1, -7), (index - 2, -6.5),
            (middle - 3, -6.5), (middle, -5), (middle + 1, -2.5), (middle, 0), (middle - 3, 1),
            (ring, 2), (ring + 1, 4), (ring, 6), (ring - 3, 8), (pinky, 8), (pinky + 1, 10),
            (pinky - 1, 12), (pinky - 6, 13), (12, 12), (5, 8), (-3, 7)]
    # 和垂臂原画同色，掌根开口盖在前臂末端，不画切断手腕的横线。
    layer = np.zeros((42 * 4, 60 * 4, 4), 'uint8')
    outline = np.rint((CUFF + edge) * 4).astype('int32')
    cv2.fillPoly(layer, [outline], (252, 224, 209, 255))
    rim = cv2.distanceTransform(layer[:, :, 3], cv2.DIST_L2, 3)
    layer[(rim > 0) & (rim < 8) & (np.arange(layer.shape[1]) >= CUFF[0] * 4)] = (234, 182, 169, 255)
    cv2.polylines(layer, [outline], False, (99, 60, 60, 255), 6)
    for x, y in ((middle - 3, -6.5), (ring, 1), (pinky, 8)):
        # 指缝止于第二指节，缩到桌面尺寸仍保留连贯的手背。
        crease = [(x, y), (x - 5, y - .4), (x - 12, y + 1)]
        cv2.polylines(layer, [np.int32((CUFF + crease) * 4)], False, (155, 90, 83, 255), 4)
    return cv2.GaussianBlur(layer, (7, 7), 1.48)


def prop(opening=None, turn=0):
    """绘制任务卡或绕固定书脊开合的手账，返回预乘图层和指尖要跟随的纸角。"""
    layer = Image.new('RGBA', (176 * 4, 148 * 4))
    draw = ImageDraw.Draw(layer)

    def xy(points):
        """把局部原画点列换算到四倍画布。"""
        return [tuple(p) for p in np.rint((ORIGIN + points) * 4).astype(int)]

    def stroke(points, color, width=1.5):
        """按原画线宽绘制折线，圆角连接处不留白缝。"""
        draw.line(xy(points), fill=color, width=round(4 * width), joint='curve')

    def shape(points, fill, outline=INK, width=2):
        """填色后描边，使纸张折过垂直位置时仍有可见厚度。"""
        draw.polygon(xy(points), fill=fill)
        stroke([*points, points[0]], outline, width)

    if opening is None:
        # 双层圆角厚卡纸，只在远离按压点的外角折起一小片。
        for y, fill in [(0, '#c29a75'), (-4, '#fff7e5')]:
            draw.rounded_rectangle(xy([(-69, -58 + y), (28, y)]), radius=20, fill=fill, outline=INK, width=9)
        shape([(12, -61), (26, -48), (14, -47)], '#e5c394', '#996f51', 1.45)
        stroke([(-63, -12), (-63, -54), (5, -54)], '#edd7af', 1.6)
        target = (-55, -42)
    else:
        # 读者在书后。远封绕脊向角色一侧打开，近封始终朝镜头，页叠只露上沿。
        width = 56 * math.cos(math.pi * opening)  # 远封外边到脊线的水平投影。
        arc = 17 * math.sin(math.pi * opening)  # 外边向后转动时的透视抬升。

        def cover(x, rise, color):
            """按带方向的投影宽度、抬升和底色画外封，中央书脊比两侧更靠近观众。"""
            edge = x * .94  # 圆角起点随投影一起收窄，侧立时不翻折。
            shape([(0, -60), (edge, -69 - rise), (x, -66 - rise), (x, -10 - rise),
                   (edge, -7 - rise), (0, 2)], color, '#303645', 2.5)
            stroke([(.12 * x, -58), (edge, -66 - rise)], '#a4bfd2', 1.7)
            stroke([(.12 * x, -3), (edge, -10 - rise)], '#344862', 2)

        def pages(x, rise):
            """输入封面投影，沿其上边叠出略微鼓起的米色纸口。"""
            shape([(0, -63), (.31 * x, -72 - .31 * rise), (.66 * x, -76 - .66 * rise),
                   (.92 * x, -76 - rise), (.95 * x, -64 - rise), (0, -54)], '#fff2d6', '#624c43', 2)
            stroke([(0, -61), (.41 * x, -70 - .41 * rise), (.92 * x, -72 - rise)], '#c6a787', 1.4)

        # 仅翻起的单页高出纸口。送到书脊后手与纸分开计时，不追着纸扫过右页。
        target = (.54 * width - 8 + .7 * arc, -29 - .55 * arc)
        if 0 < turn < 1:
            bend = math.sin(math.pi * turn)  # 过脊时拱起最高，落页时归零。
            x = -50 * math.cos(math.pi * turn)  # 纸角由画面左向右运动。
            y = -75 - 26 * bend  # 纸角高度与左手起挑点共用纸口基线。
            if turn <= .5:
                target = (x - 3 * bend, y + 5 + 11 * bend)
            # 纸角从指腹上方露出，卷起的那一侧顺着折弯渐渐展开。
            shape([(0, -61), (.38 * x - 10 * bend, -73 - 13 * bend), (.7 * x - 9 * bend, y + 3), (x, y),
                   (x + 14 * bend, y + 10), (.95 * x + 19 * bend, -53), (0, -50)],
                  '#fffcf0', '#865d46', 1.8)
            stroke([(x, y + 2), (x + 14 * bend, y + 10), (.95 * x + 19 * bend, -53)], '#dfba86', 2)
        pages(width, arc)
        cover(width, arc, '#496482')
        pages(56, 0)
        cover(56, 0, '#6386a4')
        # 圆脊的暗面与高光、正封的烫金鱼骨，缩到桌面尺寸也能分清外封与内页。
        shape([(-4, -60), (0, -62), (5, -61), (5, 1), (0, 3), (-4, 1)], '#3f5670', '#303645', 1.6)
        stroke([(1, -58), (1, 0)], '#9ebad0', 2)
        gold = '#ffe3a6'  # 与黄铅笔同色系的封面压印。
        shape([(13, -42), (21, -50), (24, -49), (24, -36), (21, -35)], gold, gold, 1)
        draw.ellipse(xy([(18, -44), (21, -41)]), fill='#496482')
        stroke([(23, -42), (42, -45)], gold, 2.5)
        for rib in (29, 35):
            stroke([(rib - 1, -49), (rib + 1, -39)], gold, 2.3)
        stroke([(47, -52), (42, -45), (48, -40)], gold, 3.5)
        stroke([(59, -60), (59, -22)], '#503d39', 9)
        stroke([(59, -59), (59, -23)], '#f0af48', 5.2)
        stroke([(59, -61), (59, -55)], '#ed8c73', 5)
        shape([(55, -23), (63, -23), (59, -13)], '#ffdeb4', '#56403c', 1.5)
        stroke([(53, -43), (64, -43)], '#344256', 6)
    return premul(np.asarray(layer)), np.array(target)


class Feedback(Expressions):
    """复用站姿的颈髋、眼层与靴底，额外驱动掌心和纸张。"""

    def __init__(self):
        super().__init__()
        # 接星和托卡使用摊掌，灰蓝本另用握住封边的手型。
        self.cup, self.pivot = cup()

    def catch(self, i):
        """视线先追星，再随手掌承重下沉；返回无星角色和独立星心坐标。"""
        lift = envelope(i, 1, 10, 16, 23)
        dip = envelope(i, 11, 14, 14, 18)
        look = envelope(i, 0, 4, 15, 20)
        down = envelope(i, 5, 12, 15, 20)
        offset = (-7 * lift, -4 * look + 8 * down + 3 * dip)
        hip = (3 * lift, 2 * dip)
        frame = self.pose(offset, hip, -4 * lift, (-4 * look, 5 * down - 2 * look),
                          'open', -8 * envelope(i, 3, 13, 15, 23), swing=())
        # 闲手随身体向外让开，接星手从下垂经过侧伸转成向上摊掌。
        shift = np.array(offset) * .72 + np.array(hip) * .28
        frame.alpha_composite(arm(self.p.arms[1], 1, shift, (-5 * lift, -7 * lift, -9 * lift)))
        shoulder = shift + [153 - 3 * lift, 397 - 6 * lift]
        elbow = shoulder + between((-18, 30), (-29, 10 + 4 * dip), lift)
        wrist = between((117, 460), (95, 388 + 10 * dip), lift) - [18 * math.sin(math.pi * lift), 0]
        matrix = rotation(-54 * (1 - lift) + 4 * dip) @ np.diag([.7 + .3 * lift, 1])
        if lift < .025:
            frame.alpha_composite(arm(self.p.arms[0], -1, shift, (0, 0, 0)))
        else:
            forearm(frame, shoulder, elbow, wrist, raised=True)
            place(frame, self.cup, self.pivot, wrist, matrix / 4)
        # 落星先沿外侧下滑，抵达掌心后共用手腕变换，收腕时一起消隐。
        fall = smooth((i - 2) / 10)
        palm = wrist + matrix @ [-24, -27]
        star = between((34, 237), palm, fall) - [15 * math.sin(math.pi * fall), 0]
        opacity = envelope(i, 1, 4, 16, 20)
        return frame, [round(float(v), 3) for v in (*(.5 * star), opacity)]

    def held(self, i, notebook):
        """画面右掌承重，左手按卡或带动封面和纸角；仅道具绕腕做透视投影。"""
        if notebook:
            lift = envelope(i, 2, 19, 80, 96)
            reach = envelope(i, 7, 21, 76, 91)
            opening = envelope(i, 21, 32, 65, 76)
            turn = smooth((i - 43) / 12)
            # 先读一行，再看向挑页的手；纸角过脊时眼神仍然向下，落页眨眼后换行。
            scan = envelope(i, 32, 38, 39, 43) + turn * (1 - smooth((i - 57) / 4))
            scan += .75 * smooth((i - 61) / 5)
            look = envelope(i, 0, 10, 80, 92)
            gaze = (4 * look + opening * (8 * scan - 8), 3 * look)
            lid = blink(i, 59, 60)
            nod = envelope(i, 11, 31, 71, 88) + .28 * envelope(i, 36, 40, 41, 46)
            layer, corner = prop(opening, turn)
            # 先沿左边缘挑起纸页，松指后顺弧回到左下角，前臂不追着纸扫过右页。
            if i <= 43:
                corner = between(corner, (-50, -70), smooth((i - 38) / 5))
            elif 49 < i < 58:
                corner = between((-3, -85), corner, smooth((i - 49) / 9))
        else:
            lift = envelope(i, 0, 6, 11, 17)
            reach = envelope(i, 1, 7, 10, 16)
            look = envelope(i, 0, 4, 9, 13)
            gaze = (look, 3 * look)
            lid = blink(i, 9, 10)
            nod = envelope(i, 5, 9, 9, 14)
            support = (230, 437 + 4 * nod)
            layer, corner = prop()
            corner = corner - np.array([14, 11]) * (1 - nod)
        # 手臂沿腰侧抬起；纸面先以侧缘露出，再转向屏幕，收势完全反向。
        offset = (4 * (lift - reach), 13 * nod - 3 * lift)
        hip = (-3 * lift, 3 * nod)
        frame = self.pose(offset, hip, 3 * lift - 2 * nod, gaze, lid, 7 * lift - 5 * nod, swing=(),
                          focus=opening if notebook else 0)
        shift = np.array(offset) * .72 + np.array(hip) * .28
        if notebook:
            return self.read(frame, i, shift, layer, corner, lift, reach)
        anchor = between((290, 468), support, lift) + [7 * math.sin(math.pi * lift), 0]
        face = rotation(33 * (1 - lift) - 3 * lift) @ np.diag([smooth(lift * 1.35), .62 + .38 * lift])
        # 先画承重臂，再叠道具与指腹，掌根始终贴住纸张下缘。
        grip = smooth(lift * 2.65)
        palm = rotation(-144 * (1 - grip) - 3 * grip) @ np.diag([.69 + .31 * grip, 1])
        wrist = between((285, 460), anchor + palm @ [26, 5], grip)
        elbow = shift + [269 + 8 * math.sin(math.pi * lift), 428 + 10 * lift]
        if lift < .025:
            frame.alpha_composite(arm(self.p.arms[1], 1, shift, (0, 0, 0)))
        else:
            forearm(frame, shift + [249, 397], elbow, wrist, raised=True)
        paper = Image.new('RGBA', SIZE)
        if lift > .09:
            # 道具在裙侧由遮挡区滑出，不以整张图片淡入。
            inset = round(4 * (ORIGIN[1] - 100 * smooth((lift - .09) * 2.6)))
            if lift < .48:
                layer = layer.copy()
                layer[:inset] = 0
            place(paper, layer, ORIGIN * 4, anchor, face / 4)
        if reach < .025:
            frame.alpha_composite(arm(self.p.arms[0], -1, shift, (0, 0, 0)))
        else:
            self.touch(frame, paper, anchor + face @ corner, shift, reach)
        frame.alpha_composite(paper)
        if lift >= .025:
            place(frame, self.cup, self.pivot, wrist, palm / 4)
        return frame

    def read(self, frame, i, shift, layer, corner, lift, reach):
        """按格号将封底固定于右掌，再按纸边坐标驱动画面左手，返回合成后的站姿。"""
        # 右腕先向侧面让位，随后朝内翻起；书从手背后露出，不会和手掌分开移动。
        grip = envelope(i, 2, 15, 84, 96)
        right = np.diag([-1, 1]) @ rotation(143 - 158 * grip)
        wrist = between(shift + [285, 458], (264, 434), grip) + [13 * math.sin(math.pi * grip), 0]
        elbow = between(shift + [268, 426], (285, 448), grip)
        if grip < .015:
            frame.alpha_composite(arm(self.p.arms[1], 1, shift, (0, 0, 0)))
        else:
            forearm(frame, shift + [249, 397], elbow, wrist, raised=True)
        # 书和黄笔一起绕右下角转正，手掌本身不跟着书压缩。
        reveal = smooth((lift - .24) / .62)
        face = rotation(20 - 23 * reveal) @ np.diag([reveal, .55 + .45 * reveal])
        anchor = wrist + right @ PAD - face @ [34, -24]
        paper = Image.new('RGBA', SIZE)
        if reveal > 0:
            place(paper, layer, ORIGIN * 4, anchor, face / 4)
        if grip >= .015:
            place(paper, notebook_hand(grip, 0), CUFF * 4, wrist, right / 4)
        if reach < .015:
            frame.alpha_composite(arm(self.p.arms[0], -1, shift, (0, 0, 0)))
            frame.alpha_composite(paper)
            return frame
        # 食指伸出时掌心跟着转，腕口由指腹反推；肘随腕内收，整段轮廓放在书边前。
        flick = envelope(i, 38, 43, 49, 56)
        angle = -18 - 26 * flick + 11 * envelope(i, 46, 49, 50, 55)
        left = rotation(143 + (angle - 143) * reach)
        end = anchor + face @ corner - rotation(angle) @ (PAD + FLICK * flick)
        wrist = between(shift + [117, 458], end, reach) - [9 * math.sin(math.pi * reach), 0]
        elbow = between(shift + [134, 426], (115 + .59 * (end[0] - 138), 447 + .49 * (end[1] - 434)), reach)
        forearm(frame, shift + [153, 397], elbow, wrist, raised=True)
        # 仅补书面覆盖的前臂，袖口和上臂仍在纸后；原来的矩形裁切会削掉肘尖。
        coverage = paper.getchannel('A')
        forearm(paper, None, elbow, wrist)
        paper.putalpha(coverage)
        frame.alpha_composite(paper)
        place(frame, notebook_hand(reach, flick), CUFF * 4, wrist, left / 4)
        return frame

    def touch(self, frame, paper, target, shift, reach):
        """短按时先悬指再触纸，只把前臂和伸出的食指叠到任务卡前方。"""
        angle = np.clip(45 + (target[0] - 171) * .27 + (target[1] - 395) * .28, 24, 84)
        point = rotation(-143 + (angle - 217) * reach) @ np.diag([.81 + .19 * reach, .65 + .35 * reach])
        end = target - rotation(angle) @ [5, -44]
        wrist = between((117, 460), end, reach) - np.array([8, 13]) * math.sin(math.pi * reach)
        elbow = between(shift + [134, 428], (135 + .22 * (end[0] - 135), 432 + .18 * (end[1] - 410)), reach)
        limb = Image.new('RGBA', SIZE)
        forearm(limb, shift + [153, 397], elbow, wrist, raised=True)
        frame.alpha_composite(limb)
        # 只把肘至腕的可见部分提到前景，避免袖子在翻页中线处穿过书封。
        mask = Image.new('L', SIZE)
        ImageDraw.Draw(mask).line([tuple(elbow), tuple(wrist)], fill=255, width=25)
        limb.putalpha(Image.composite(limb.getchannel('A'), Image.new('L', SIZE), mask))
        paper.alpha_composite(limb)
        place(paper, self.hands['pin'], WRIST * 4, wrist, point / 4)


def bake(output):
    """按播放器格序导出三条动作和 24 个星心，不把反馈文字或星光烘进角色。"""
    actor = Feedback()
    root = output / 'ambient'
    standing = actor.p.idle(0)
    caught, stars = zip(*(actor.catch(i) for i in range(24)))
    pack([standing, *caught[1:-1], standing], 6, root / 'inspiration-atlas.webp')
    (root / 'inspiration-star.json').write_text(json.dumps(stars, separators=(',', ':')) + '\n')
    for name, count, columns in [('requirement', 18, 6), ('notebook', 99, 11)]:
        poses = [actor.held(i, name == 'notebook') for i in range(1, count - 1)]
        pack([standing, *poses, standing], columns, root / f'{name}-atlas.webp')


if __name__ == '__main__':
    # 指定输出目录可先审阅试片，不影响生产图集。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ART)
    bake(parser.parse_args().output)
