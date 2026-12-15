"""把翻书、举牌与桌角拾枝烘焙到同一 H3 站姿；只使用仓库内的透明部件。"""
import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from h3_actions import ART, CELL, PARTS, SIZE, TAU, X, Y, Puppet, pack, premul, smooth, warp

# 落稳牌面中避开双手和鱼骨标志的留白，中心与宽高均为成品格像素。
SIGN = dict(x=100.5, y=218, width=65, height=17)


def place(canvas, layer, pivot, target, matrix):
    """将局部原画的支点映射到目标坐标；预乘采样后叠在指定画布上。"""
    affine = np.column_stack((matrix, target - matrix @ pivot))
    patch = cv2.warpAffine(layer, affine, SIZE)
    canvas.alpha_composite(Image.fromarray(patch, 'RGBa').convert('RGBA'))


def forearm(canvas, shoulder, elbow, wrist, *, raised=False):
    """按原画坐标绘制手臂；省略肩点时只在道具前补带圆肘的前臂，不带袖口投影。"""
    # 局部三倍采样，避免浅肤色的细轮廓随肘部移动而断裂。
    joints = np.array([elbow, wrist] if shoulder is None else [shoulder, elbow, wrist])
    start = np.floor(joints.min(axis=0)).astype(int) - 15
    width, height = np.ceil(joints.max(axis=0)).astype(int) - start + 15
    layer = np.zeros((height * 3, width * 3, 4), 'uint8')
    points = (joints - start) * 3
    for border, color in ((0, (106, 68, 65, 255)), (1.6, (251, 222, 206, 255))):
        # 各段共享同一肘轴，向腕口收窄。
        discs = []
        for pt, radius in zip(points, (11.5, 11, 8.5)[-len(points):]):
            discs.append(cv2.ellipse2Poly(tuple(np.rint(pt).astype(int)), (round((radius-border)*3),)*2, 0, 0, 360, 12))
        for a, b in zip(discs, discs[1:]):
            cv2.fillConvexPoly(layer, cv2.convexHull(np.vstack((a, b))), color)
    # 袖口的投影限定在上臂，不让前臂出现突兀的色带。
    if shoulder is None:
        # 前臂越过书边时沿用同样的轮廓投影，不能把袖口附近的阴影投到书面上。
        edge = cv2.distanceTransform(layer[:, :, 3], cv2.DIST_L2, 3)
        shade = .55 * smooth((10 - edge) / 5)
    elif raised:
        # 抬过肩的手臂只在袖口附近投影，不能把整条向上的前臂染成暗红。
        y, x = np.indices(layer.shape[:2])
        shade = smooth((56 - np.hypot(x - points[0, 0], y - points[0, 1])) / 36)
        edge = cv2.distanceTransform(layer[:, :, 3], cv2.DIST_L2, 3)
        shade += .55 * smooth((10 - edge) / 5)
        # 让袖边遮住上臂圆头；手臂抬起时，截面跟随上臂方向转动。
        axis = points[1] - points[0]
        along = ((x - points[0, 0]) * axis[0] + (y - points[0, 1]) * axis[1]) / np.linalg.norm(axis)
        # 小臂折回胸前时会重新穿过袖边；保留肘到腕的整段，不能裁掉贴身的手腕。
        exposed = np.zeros_like(edge, 'uint8')
        cv2.fillConvexPoly(exposed, cv2.convexHull(np.vstack(discs[1:])), 1)
        cv2.dilate(exposed, np.ones((11, 11), 'uint8'), dst=exposed)
        layer[(along < -3) & (exposed == 0)] = 0
    else:
        shade = smooth((points[0, 1] + 39 - np.arange(height * 3)) / 35)[:, None]
    layer[:, :, :3] = layer[:, :, :3] * (1 - shade[:, :, None] * [.09, .19, .18])
    canvas.alpha_composite(Image.fromarray(layer).resize((width, height), Image.Resampling.LANCZOS), tuple(start))


class StandingLayers:
    """分离同一站姿的头发和衣裙，供低头、偏头和蹲姿共用。"""

    def __init__(self):
        # 沿颈根和袖侧透明缝分离两条垂发。保留少量颈部重叠以防旋转时露底。
        self.p = Puppet()
        self.head_mask = (Y < 333) | ((np.abs(X - 201) >= 67) & (Y < 438))
        self.dress = self.p.body.copy()
        self.dress[(Y < 326) | ((np.abs(X - 201) > 19) & (Y < 334)) |
                   ((np.abs(X - 201) >= 67) & (Y < 438))] = 0


class Props(StandingLayers):
    """装载一次手持原画，按动作关键点对齐道具、手腕、目光和衣裙。"""

    def __init__(self):
        # 固定原画，不从已压缩的旧成品或任一上帧累积采样。
        super().__init__()
        self.parts = {key: premul(np.array(Image.open(PARTS / f'{key}.png')))
                      for key in ('book', 'leaf', 'placard', 'grip')}
        # 按原画指节外沿取局部手掌。抬起/收回时手掌朝镜头，不被一起压成薄片。
        self.fingers = {}
        for key, contours in {
            'book': [[(37, 136), (43, 121), (63, 117), (83, 121), (86, 135), (100, 139), (105, 163), (99, 175), (71, 190), (53, 187), (37, 164)],
                     [(293, 153), (308, 143), (309, 131), (330, 125), (350, 126), (369, 137), (366, 175), (353, 197), (327, 195), (302, 183)]],
            'placard': [[(27, 98), (36, 70), (50, 65), (77, 74), (84, 85), (82, 115), (68, 129), (48, 136), (29, 122)],
                        [(351, 84), (363, 72), (391, 65), (402, 76), (405, 110), (393, 130), (378, 136), (356, 125), (347, 103)]]
        }.items():
            self.fingers[key] = []
            for contour in contours:
                mask = np.zeros(self.parts[key].shape[:2], 'uint8')
                cv2.fillPoly(mask, [np.int32(contour)], 1)
                self.fingers[key].append(self.parts[key] * mask[:, :, None])

    def held(self, book, index):
        """前 6 格举起道具，然后翻过一页或小跳庆祝。两段末姿复用第 6 格供反向收手。"""
        if index == 0:
            return self.p.idle(0)
        if index == (23 if book else 25):
            index = 6
        # 肘先弯，手里的道具由近水平转到正面；跳跃只抬脚，不缩放躯干。
        lift = smooth(index / 6)
        turn = smooth((index - 7) / 14) if book else 0
        arch = math.sin(math.pi * turn)
        jump = 0 if book else max(0, 1 - ((index - 15) / 5) ** 2)
        bend = 0 if book else 25 * math.sin(math.pi * smooth((index - 6) / 4)) ** 2 + 17 * math.sin(math.pi * smooth((index - 20) / 5)) ** 2
        # 垂眸随单页从右扫向左，纸面落平后回中。跃起一刻闭眼，落地睁开。
        gaze = round(5 * arch * math.cos(math.pi * turn))
        head = (round(-3 * arch + 3 * jump), round(6 * lift * book + 4 * arch + bend))
        feet = [(-8 * jump, 0), (17 * jump, -32 * jump)]
        frame = self.p.pose(hip=(0, bend), head=head, feet=feet, swing=(),
                            wag=12 * jump - .25 * bend + 5 * arch, hair=5 * arch - 10 * jump)
        lid = 'closed' if jump > .94 else 'half' if jump > .8 else 'open'
        if lid != 'closed':
            frame.alpha_composite(self.p.eyes['eyes'], (head[0] + gaze, head[1] + round(3 * lift * book)))
        frame.alpha_composite(self.p.eyes[lid], head)
        # 书脊与鱼骨牌的中心、两侧握点均来自各自的局部原画。
        if book:
            pivot, scale = np.array([191, 122]), .47
            hands = [(46, 161), (346, 165)]
            center = np.array([201 - 5 * arch, 481 - 72 * lift - 6 * arch])
        else:
            pivot, scale = np.array([216, 110]), .51
            hands = [(40, 110), (392, 110)]
            center = np.array([201, 481 - 56 * lift - 44 * jump + 1.5 * bend])
        # 道具只绕横轴翻起，从边缘逐步露出正面；手臂终点随两个握点移动。
        matrix = scale * np.array([[1, 0], [-.08 * jump, .2 + .8 * lift]])
        for side, hand in zip((-1, 1), hands):
            shoulder = (201 + 50 * side, 404 + bend)
            elbow = (201 + side * (78 + 12 * lift + 10 * jump), 443 + bend - 19 * jump)
            forearm(frame, shoulder, elbow, center + matrix @ (hand - pivot))
        if 0 < turn < 1:
            # 纸张绕装订线起落；根部藏在书内，单页和封面共享书脊锚点。
            hinge = center + matrix @ (np.array([176, 99]) - pivot)
            page = np.array([[.52 * arch, -.57 * math.cos(math.pi * turn)], [0, .23 + .21 * arch]])
            place(frame, self.parts['leaf'], [94, 151], hinge, page)
        key = 'book' if book else 'placard'
        place(frame, self.parts[key], pivot, center, matrix)
        if lift < 1:
            for hand, fingers in zip(hands, self.fingers[key]):
                place(frame, fingers, hand, center + matrix @ (hand - pivot), scale * np.eye(2))
        if jump:
            # 整身平移保持头宽，避免翻动道具时眼睛、头饰和手臂滞留原位。
            airborne = Image.new('RGBA', SIZE)
            airborne.paste(frame, (0, -round(68 * jump)))
            return airborne
        return frame

    def bent_legs(self, frame, sit, hem):
        """膝头沿屈膝弧线探出裙摆，将袜纹投影到膝踝之间；靴口以下保持站姿原图。"""
        # 从最初露膝到双手够地，膝盖前移而踝骨不动。
        fold = smooth((sit - .18) / .68)
        for side, layer in zip((-1, 1), self.p.legs):
            ankle = 201 + side * 34
            knee = ankle + (9 + side * 12) * sit
            cap = 538 + 30 * sit + 10 * math.sin(math.pi * sit)
            # 膝盖帽沿腿轴收窄，顶端圆弧同膝下的袜子连成一块。
            t = np.clip((Y - cap) / (623 - cap), 0, 1)
            center = knee + (ankle - knee) * t
            radius = 25 - 5 * t
            u = (X - center) / radius
            top = cap - 21 * np.sqrt(np.maximum(0, 1 - u ** 2))
            edge = np.minimum(radius - np.abs(X - center), Y - top)
            # 袜带随弯曲略拱起，左右袜纹与原画一致。小腿取原稿，避免压扁靴筒。
            band = cap - 3 + 6 * (1 - u ** 2)
            source_y = 533 + 89 * np.clip((Y - band) / np.maximum(1, 622 - band), 0, 1)
            source_x = np.interp(source_y, [533, 560, 601], [201 + side*30, 201 + side*29, ankle])
            sock = np.array(warp(layer, source_x + np.clip(u, -.94, .94) * 19, source_y))
            # 上缘暖色投影，膝头受光；深色细线隔开袜口和皮肤。
            skin = Y < band
            shade = np.clip((Y - cap + 22) / 19 - u * u * .24, 0, 1)
            sock[skin, :3] = ([185, 136, 130] + shade[skin, None] * [67, 82, 74]).astype('uint8')
            sock[(edge < 1.8) | (np.abs(Y - band) < 1), :3] = [81, 52, 53]
            # 裙边在膝盖前遮到膝下，随后向两侧让开；不叠化衣料和皮肤。
            reveal = hem - 2 - 116 * fold + 7 * u ** 2
            sock[:, :, 3] = 255 * np.clip(np.minimum(edge, Y - reveal), 0, 1) * (Y < 624)
            frame.alpha_composite(Image.fromarray(sock))
            # 靴筒将小腿底部压住，保留原鞋底的可见边界和落地位置。
            boot = layer.copy()
            boot[Y < 622] = 0
            frame.alpha_composite(Image.fromarray(boot, 'RGBa').convert('RGBA'))

    def squat(self, index, phase=0):
        """先低头再屈髋，拾枝后腕部沿短弧往返。第 19 格和搓地第 0 格使用相同采样。"""
        if index == 0:
            return self.p.idle(0)
        # 目光、下蹲、指尖落地和抬起枝柄分开计时；枝尖接触平面不动。
        look = smooth(index / 5)
        sit = smooth((index - 2) / 13)
        reach = smooth((index - 5) / 10)
        grip = smooth((index - 15) / 4)
        sweep = math.sin(TAU * phase / 18)
        # 脸随颈根向前倾，裙摆向后坐。每一段沿原画高度插值，靴筒以下不参与。
        drop = 179 * sit + 7 * look - 9 * grip
        tilt = .045 * look + .07 * sit
        neck = 333 + drop
        sleeve = 401 + 161 * sit
        hem = 519 + 125 * sit
        # 眼睛与眉睫先合成在脸内，再随发饰绕同一颈根旋转。
        body = Image.fromarray(self.p.body, 'RGBa').convert('RGBA')
        body.alpha_composite(self.p.eyes['eyes'], (round(look * 3 + 2 * sweep), round(look * 3)))
        body.alpha_composite(self.p.eyes['open'])
        head = premul(np.asarray(body)) * self.head_mask[:, :, None]
        waist = smooth((Y - neck) / (hem - neck))
        torso_y = np.interp(Y, [neck - 10, neck, sleeve, hem, hem + 1], [323, 333, 401, 519, 520])
        torso_x = 201 + (X - 201 + (47 * waist - 21) * sit) / (1 + .08 * sit * waist)
        torso = warp(self.dress, torso_x, torso_y)
        # 尾巴从裙后伸出，蹲下时稍微上翘，给树枝与靴子让出空间。
        frame = Image.new('RGBA', SIZE)
        place(frame, self.p.tail, [253, 519], [253 - 22 * sit, hem - 5 * sit],
              cv2.getRotationMatrix2D((0, 0), 23 * sit, 1)[:, :2])
        for layer in self.p.legs:
            # 原站姿只在裙摆以下露出；屈膝后由前景小腿接手。
            back = layer.copy()
            back[(Y < hem - 2) | ((Y >= 622) & (sit > .18))] = 0
            frame.alpha_composite(Image.fromarray(back, 'RGBa').convert('RGBA'))
        frame.alpha_composite(torso)
        place(frame, head, [201, 333], [201 + 21 * sit, neck],
              cv2.getRotationMatrix2D((0, 0), -math.degrees(tilt), 1)[:, :2])
        if sit > .18:
            self.bent_legs(frame, sit, hem)
        # 扶膝手沿原袖口向内收；持枝手在接触前保持摊开，落地后改为包住枝干。
        rest = np.array([117 + 34 * sit, 460 + 96 * sit])
        handle = np.array([303 + 13 * sweep, 694 - 29 * grip + 2 * sweep])
        touch = handle - [18, 21]
        moving = np.array([285 + 17 * sit, 460 + 154 * sit])
        wrist = moving + (touch - moving) * reach
        # 在靴边露出树枝，分叉随腕部转动，末端轻擦支撑线。
        twig = np.zeros((720, 420, 4), 'uint8')
        tip = np.array([382 + 21 * sweep, 702])
        axis = tip - handle
        for a, b, width in ((handle - .23 * axis, tip, 9),
                            (handle + .46 * axis, handle + .75 * axis + [0, -13], 6),
                            (handle + .31 * axis, handle + .58 * axis + [0, 4 + 4 * grip], 6)):
            for size, color in ((width, (76, 49, 45, 255)), (width - 3, (147, 94, 64, 255))):
                cv2.line(twig, tuple(np.rint(a).astype(int)), tuple(np.rint(b).astype(int)), color, size, cv2.LINE_AA)
        twig[:, :, 3] = twig[:, :, 3] * look
        frame.alpha_composite(Image.fromarray(twig))
        for side, layer, end in zip((-1, 1), self.p.arms, (rest, wrist)):
            start = (201 + 50 * side + 7 * sit, sleeve + 3)
            elbow = (201 + 71 * side + (11 * side - 1) * sit + 5 * sweep * (side > 0), 437 + 160 * sit)
            forearm(frame, start, elbow, end)
            if side > 0 and index >= 14:
                place(frame, self.parts['grip'], [21, 23], end, np.eye(2) * .54)
            else:
                hand = layer.copy()
                hand[Y < 453] = 0
                rotation = 70 * sit if side < 0 else -15 * reach
                place(frame, hand, [201 + 82 * side, 460], end,
                      cv2.getRotationMatrix2D((0, 0), rotation, 1)[:, :2])
        return frame


def bake(output):
    """将分轨图集和播放器使用的时长、文字框写入指定的生产或试片目录。"""
    props = Props()
    pages, sign = output / 'knowledge-writing', output / 'version-celebration'
    pack([props.held(True, i) for i in range(24)], 6, pages / 'pages.webp')
    # 快速写入的可见窗口为 1800ms，给定时调度与落页留出余量。
    (pages / 'pages.json').write_text(json.dumps([55] * 6 + [70] * 18) + '\n')
    pack([props.held(False, i) for i in range(26)], 6, sign / 'atlas.webp')
    # 25 格起跳与落稳，最后一格阅读时长在播放器中另计。
    times = [60] * 10 + [45] * 10 + [65] * 5 + [500]
    timing = dict(size=CELL, cols=6, rows=5, count=len(times), loop=False, durationMs=times,
                  totalMs=sum(times), sign=SIGN)
    (sign / 'timing.json').write_text(json.dumps(timing, indent=2) + '\n')
    pack([props.squat(i) for i in range(20)], 5, output / 'ambient/pickup.webp')
    pack([props.squat(19, i) for i in range(18)], 6, output / 'ambient/ground-rub.webp')


if __name__ == '__main__':
    # 先在临时目录导出试片，默认回写客户端。
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ART)
    bake(parser.parse_args().output)
