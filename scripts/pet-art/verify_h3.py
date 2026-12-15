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


def frames(path, columns, rows, count, *, pickup=False):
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
        regions = cv2.connectedComponentsWithStats(mask)[2][1:]
        visible = regions[regions[:, 4] > 4]
        if pickup and 3 <= index <= 12:
            # 伸手前只有右下角的树枝应当与角色分离，不能放行鞋边残片。
            assert len(visible) == 2, (path, index, visible)
            x, y, w, h, area = visible[visible[:, 4].argmin()]
            assert 139 <= x <= 142 and y >= 340 and 50 <= w <= 55 and 9 <= h <= 14 and area > 250
        else:
            assert len(visible) == 1, (path, index, visible)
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
    """在指定区域内取最大的连续肤色块，返回掌心横向重心及最高指尖。"""
    red, green, _, alpha = region.astype(int).transpose(2, 0, 1)
    # 发丝摆动会露出几像素的耳缘，不能把这些与手掌分离的肤色点当作最高指尖。
    skin = ((red > 232) & (red - green > 15) & (alpha >= 128)).astype('uint8')
    _, _, boxes, centers = cv2.connectedComponentsWithStats(skin)
    assert len(boxes) > 1, '未检测到手掌'
    hand = 1 + boxes[1:, cv2.CC_STAT_AREA].argmax()  # 第零项为背景。
    assert boxes[hand, cv2.CC_STAT_AREA] > 140, '手掌未清晰出现'
    return centers[hand, 0], boxes[hand, cv2.CC_STAT_TOP]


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
    # 两次单脚支撑的躯干同高，前裙角应随近腿换向；只比较手掌下方的外轮廓。
    hems = [facing[i][239:259, 47:77, 3].astype(int) for i in (6, 18)]
    assert np.count_nonzero(abs(hems[0] - hems[1]) >= 128) >= 25, (direction, '裙摆未随步伐换向')
    raised = facing[18][331:344, 78:131]
    assert np.count_nonzero((raised[:, :, 0] < 100) & (raised[:, :, 3] >= 128)) > 180
    # 两次接触相差12帧，每相位窗口位移2 DIP；以每个半周期的接触帧为基准。
    track = np.array(toes).reshape((2, 12)) * DIP
    return track - track[:, :1] - 2 * np.arange(12)


def check_follow(idle):
    """从待机成品回读视线与轮廓轨迹，验证先移眼、后转头、发尾依次跟随及首尾衔接。"""
    def center_x(region):
        """以局部透明度作权重，返回亚像素横向重心。"""
        return np.average(np.arange(region.shape[1]), weights=region[:, :, 3].sum(axis=0))

    # 只取发髻、左侧卷发末梢与右侧尾鳍，避免眨眼及手臂改变测量结果。
    head = np.array([center_x(tile[96:125]) for tile in idle])
    hair = np.array([center_x(tile[193:213, :60]) for tile in idle])
    tail = np.array([np.nonzero(tile[236:, 163:, 3] >= 128)[0].mean() for tile in idle])
    step = abs(np.diff(head, append=head[0])).max()  # 包含第 99 格到第 0 格。
    peaks = (head.argmax(), hair.argmax(), tail.argmin())  # 头和发梢最靠右、尾鳍最高的时刻。
    assert 4 < np.ptp(head) < 6 and step < .35, ('头部跳动或静止', step)
    assert 18 <= peaks[0] < peaks[1] < peaks[2] < 50 and peaks[1] - peaks[0] >= 5, peaks
    assert np.ptp(hair) > 5 and np.ptp(tail) > 8, ('发梢或尾鳍僵直', peaks)
    for x in (74, 109):
        # 蓝灰色虹膜不含棕色睫毛；减去脸的平移，避免把整头右移当作侧看。
        gaze = []
        for i in (0, 6, 26, 57, 58, 99):
            red, _, blue, alpha = idle[i][136:149, x:x+23].transpose(2, 0, 1)
            iris = np.nonzero((red < 130) & (blue > red) & (alpha >= 128))[1]
            if i in (57, 58):
                assert not iris.size, (i, x, '闭眼时露出瞳孔')
            else:
                assert iris.size > 45, (i, x, '虹膜缺失')
                gaze.append(iris.mean() - head[i])
        assert 1.4 < gaze[1] - gaze[0] < 2.6 and np.ptp([gaze[0], *gaze[2:]]) < .5, (x, gaze)
    print(f'PASS idle glance, blink and follow-through; peak frames {tuple(map(int, peaks))}, max head step {step:.3f} px')


def check_turn(standing, turns, contact, direction):
    """覆盖站姿到第一步的九个衔接点，防止正面直接跳到侧面，收步按相反顺序复用。"""
    # 半透明边缘不计；同时限制单帧轮廓突变与头部单独跳变，不能靠调整步幅过关。
    masks = np.stack([tile[:, :, 3] >= 128 for tile in [standing, *turns, contact]])
    changes = masks[1:] ^ masks[:-1]
    total = changes.sum(axis=(1, 2))
    heads = changes[:, :169].sum(axis=(1, 2))
    assert total.max() < 4500 and heads.max() < 1800, (total, heads)
    # 将两侧都看作向左。近眼要随转头向前移，远眼逐渐收窄后再被遮挡。
    eye_track = []
    for tile in turns[:5]:
        # 眼眶内深色瞳孔及睫毛的连通域，过滤发饰与头发上的零星暗点。
        band = tile[137:155, ::-direction]
        mask = ((band[:, :, 0] < 80) & (band[:, :, 3] >= 128)).astype('uint8')
        boxes = cv2.connectedComponentsWithStats(mask)[2][1:]
        eyes = sorted((x + w / 2, w) for x, _, w, _, area in boxes if area > 30)
        eye_track.append(eyes)
    assert [len(pair) for pair in eye_track] == [2, 2, 2, 2, 1], eye_track
    # 转至四分之三时，两眼仍清晰分开，透视差能与正面缩放区分。
    assert eye_track[3][1][1] > 2 * eye_track[3][0][1], eye_track
    assert eye_track[0][1][0] - eye_track[3][1][0] >= 12, eye_track
    assert np.all(np.diff([pair[-1][0] for pair in eye_track]) < 0), eye_track
    return total.max()


def check_right_crest(sequence):
    """沿站姿、右转及右行追踪鱼头镂空，返回相邻格最大的水平位移（图集像素）。"""
    # 头骨在发箍左端。只选完整包围的圆孔，排除鱼刺之间的小缝和外部背景。
    centers = []
    for step, tile in enumerate(sequence):
        band = (tile[54:95, :, 3] < 128).astype('uint8')
        boxes = cv2.connectedComponentsWithStats(band)[2][1:]
        holes = [x + w / 2 for x, y, w, h, area in boxes
                 if y > 0 and y + h < len(band) and 4 <= w <= 11 and 5 <= h <= 12 and area >= 15]
        assert len(holes) == 1 and holes[0] < 100, (step, '右转鱼头镂空缺失或翻面', holes)
        centers.append(holes[0])
    # 从站姿到第 5 格只向中轴移动；侧身后允许半像素取整差，不能先越过再回跳。
    shifts = np.diff(centers)
    assert shifts.min() >= -.5 and shifts.max() <= 9, centers
    assert np.ptp(centers[5:]) <= 1, centers
    return np.abs(shifts).max()


def check_props(standing):
    """从成品格回读举起、落稳、拾枝与循环接点，返回用于预览的四条帧轨。"""
    book = frames(ART / 'knowledge-writing/pages.webp', 6, 4, 24)
    sign = frames(ART / 'version-celebration/atlas.webp', 6, 5, 26)
    pickup = frames(ART / 'ambient/pickup.webp', 5, 4, 20, pickup=True)
    rub = frames(ART / 'ambient/ground-rub.webp', 6, 3, 18)
    for track in (book, sign, pickup):
        assert np.array_equal(track[0], standing), '起始姿势与待机不符'
    for track in (book, sign):
        assert np.array_equal(track[6], track[-1]), '收手前必须回到刚举起的姿势'
    assert np.array_equal(pickup[-1], rub[0]), '拾枝与搓地接点跳变'
    # 对齐头顶后测发髻宽度与头饰镂空；跳跃、低头不应改变角色尺度。
    widths, tops = [], []
    for track in (book, sign, pickup, rub):
        for i, tile in enumerate(track):
            mask = (tile[:, :, 3] >= 128).astype('uint8')
            top = cv2.boundingRect(mask)[1]
            widths.append(cv2.boundingRect(mask[top:top + 90])[2])
            holes = cv2.connectedComponentsWithStats(1 - mask[top:top + 38])[2][1:]
            assert sum(x < 100 and 7 <= w <= 10 and 7 <= h <= 10 and area > 35
                       for x, _, w, h, area in holes) == 1, (i, '头饰缺失或翻面')
            if track is pickup:
                tops.append(top)
            if track is sign and 11 <= i <= 19:
                # 双脚必须一起离地，最高处离地 34 个成品像素。
                sole = np.flatnonzero(mask.any(axis=1))[-1]
                assert sole < 353 and (i != 15 or sole == 319), (i, sole)
            else:
                assert np.array_equal(tile[341:, 70:130, 3], standing[341:, 70:130, 3]), (i, '靴底偏移')
    assert np.ptp(widths) <= 1, widths
    assert tops[15] - tops[0] >= 85 and np.diff(tops[:16]).min() >= 0 and max(np.diff(tops)) <= 11, tops
    # 从领口前方追踪暖色纸页的重心，排除白领和绿色封面。
    paper = []
    for tile in book[11:17]:
        r, g, b, a = tile[169:188, 70:124].astype(int).transpose(2, 0, 1)
        px = np.nonzero((r - b > 26) & (r > 155) & (g > 125) & (a > 125))[1]
        assert len(px) > 100
        paper.append(px.mean() + 70)
    assert paper[0] > 105 and paper[-1] < 94 and np.all(np.diff(paper) < 0), paper
    # 向外取整检查整个版本文字框，而非只看数字中心是否压在白纸上。
    area = json.loads((ART / 'version-celebration/timing.json').read_text())['sign']
    x, y, w, h = (area[k] for k in ('x', 'y', 'width', 'height'))
    blank = sign[-1][int(y-h/2):int(np.ceil(y+h/2)), int(x-w/2):int(np.ceil(x+w/2))]
    assert w >= 60 and h >= 16 and np.all(blank.min(axis=(0, 1)) >= [235, 230, 220, 255]), '版本号遮住手指或鱼骨'
    # 控制枝尖的往返幅度与闭环速度，避免接点顿挫或全身跟着滑动。
    tips = [np.flatnonzero((tile[347:, :, 3] >= 128).any(axis=0))[-1] for tile in rub]
    assert np.ptp(tips) >= 19 and np.abs(np.diff(tips + tips[:1])).max() <= 4, tips
    assert all(np.array_equal(tile[:205], rub[0][:205]) for tile in rub)
    print(f'PASS 88 prop frames, head width {min(widths)}–{max(widths)} px, planted soles identical, '
          f'page crosses spine, sign clear, twig travel {np.ptp(tips)} px')
    return book, sign, pickup, rub


def check_expressions(standing):
    """复核五组表情的注册、接触和动作意图，返回原四列手势预览所需的成品格。"""
    root = ART / 'ambient'
    pin = frames(root / 'hairpin-atlas.webp', 8, 8, 64)
    peek = frames(root / 'peek-atlas.webp', 14, 7, 98)
    heart = frames(root / 'affection.webp', 8, 6, 48)
    dizzy = frames(root / 'dizzy-atlas.webp', 6, 6, 36)
    sleepy = frames(root / 'sleepy-atlas.webp', 10, 5, 50)  # 久闲点头不改变靴底和角色比例。
    # 发髻外缘随倾头而略收窄；另查鱼头圆孔，防止通过改装饰宽度掩盖缩放。
    widths, centers = [], []
    for track in (pin, peek, heart, dizzy, sleepy):
        assert np.array_equal(track[0], standing) and np.array_equal(track[-1], standing), '首末格未接回待机'
        masks = np.stack([tile[:, :, 3] >= 128 for tile in track]).astype('uint8')
        changes = masks[1:] ^ masks[:-1]
        # 突发晕眩的起落时间较短，正常探头与抬手按更小的单格变化量验收。
        assert changes.sum(axis=(1, 2)).max() < (2800 if track is dizzy else 1500)
        assert changes[:, :148].sum(axis=(1, 2)).max() < (1200 if track is dizzy else 650)
        centers.append([])
        for i, (tile, mask) in enumerate(zip(track, masks)):
            assert np.array_equal(tile[341:, 70:130, 3], standing[341:, 70:130, 3]), (i, '靴底偏移')
            left, _, width, _ = cv2.boundingRect(mask[:148])
            centers[-1].append(left + width / 2)
            widths.append(width)
            holes = cv2.connectedComponentsWithStats(1 - mask[:106])[2][1:]
            assert sum(x < 100 and 7 <= w <= 10 and 7 <= h <= 10 and area > 35
                       for x, _, w, h, area in holes) == 1, (i, '头饰孔缺失或翻转')
    assert min(widths) >= 129 and max(widths) <= 134, widths

    def skin(tile):
        """分离亮暖肤色，排除深色裙面、浅色领口和卷发。"""
        r, g, _, a = tile.astype(int).transpose(2, 0, 1)
        return (r > 231) & (r - g > 16) & (a >= 128)

    # 发夹处两次指尖上拨，中间应有回落。
    tips = [np.nonzero(skin(pin[i])[120:158, 33:50])[0].min() + 120 for i in (22, 26, 31, 35, 41)]
    assert tips[0] > tips[1] < tips[2] > tips[3] < tips[4] and max(tips) <= 136, tips
    # 视线先移，头再探出；中途微收、二探，不能仅把整个人向右平移。
    eyes = [np.nonzero(peek[i][139:150, 76:94, 0] < 86)[1].mean() for i in (0, 7)]
    look = centers[1]
    assert eyes[1] - eyes[0] > .6 and look[0] == look[7] and look[38] - look[0] >= 17, eyes
    assert min(look[38], look[65]) - look[52] >= 5, look
    # 两手分别抵在胸前；完整闭眼段只剩睫毛，眼区不应出现一整对黑瞳。
    chest = skin(heart[24])[174:194]
    assert min(chest[:, 80:101].sum(), chest[:, 103:126].sum()) > 130
    for tile in heart[20:27] + dizzy[5:30]:
        eye = tile[132:160, 70:138]
        assert np.count_nonzero((eye[:, :, 0] < 90) & (eye[:, :, 3] >= 128)) < 115, '未闭眼'
    assert skin(dizzy[15])[132:163, 46:66].sum() > 180, '未扶额'
    assert centers[3][7] - centers[3][15] > centers[3][23] - centers[3][15] > 6, '摆幅未收敛'
    # 先半睁、撑眼，再闭眼点头，最后轻微回弹；不能以整个人物下移代替。
    tops = [np.nonzero(tile[:, :, 3] >= 128)[0].min() for tile in sleepy]
    assert tops[27] == max(tops) and 5 <= tops[27] - tops[0] <= 9 and tops[41] < tops[0], tops
    pupils = []  # 蓝灰虹膜面积，排除倾头后进入眼区的深棕睫毛和发夹。
    for tile in sleepy:
        r, _, b, a = tile[134:163, 72:132].transpose(2, 0, 1)
        pupils.append(np.count_nonzero((r < 130) & (b > r) & (a >= 128)))
    assert 45 < pupils[9] < 105 and min(pupils[14], pupils[42]) > 125
    assert np.flatnonzero(np.array(pupils) == 0).tolist() == list(range(20, 33)), pupils
    print(f'PASS 296 expression frames; identical neutral endpoints and soles, sleepy nod and blink, head span {min(widths)}–{max(widths)} px, '
          'two pin touches, gaze leads peek, hands to chest and closed-eye forehead hold')
    return pin, peek, heart, dizzy


def check_notebook_hands(notebook):
    """从 99 格成品中跟踪两条手臂，检查握书、挑页、松手的可见位置和相邻格位移。"""
    # 只看袖口到指尖所在高度；用绿蓝差排除卷页的暖金色边线。
    centers, tips = [], []
    for i, tile in enumerate(notebook):
        r, g, b, a = tile[171:254].astype(int).transpose(2, 0, 1)
        skin = (r > 224) & (r - g > 16) & (g - b < 23) & (b > 160) & (a > 160)
        # 去掉孤立的纸边高光；腕口断开或两手粘在一起都会改变主要连通域数。
        _, _, boxes, points = cv2.connectedComponentsWithStats(skin.astype('uint8'))
        visible = boxes[1:, 4] > 55
        assert visible.sum() == 2, (i, '双手重叠或手腕断开', boxes[1:][visible])
        centers.append(sorted(points[1:][visible].tolist()))
        if 32 <= i <= 65:
            # 左手把纸送至脊线就松开；右手始终握住下角，不允许在书下悬空。
            left, right = sorted(boxes[1:][visible].tolist())
            tips.append(left[0] + left[2] - 1)
            assert tips[-1] <= 106 and right[0] > 110, (i, '翻页手伸过书脊', left, right)
            assert skin[33:47, 119:131].sum() > 38, (i, '右手没有握住封底下角')
    # 第 38、49、60 格从左页到书脊再回左页。两手重心按成品像素测量。
    assert max(tips[38 - 32], tips[60 - 32]) < 90 and tips[49 - 32] >= 96, tips
    motion = np.linalg.norm(np.diff(centers, axis=0), axis=2)
    assert np.all(motion.max(axis=0) < [8, 4]), ('手臂跳帧', motion.argmax(axis=0) + 1)


def check_feedback(standing):
    """从实际出货像素核对任务卡、星心与掌心、单页翻动和动作首尾。"""
    root = ART / 'ambient'
    card = frames(root / 'requirement-atlas.webp', 6, 3, 18)
    catch = frames(root / 'inspiration-atlas.webp', 6, 4, 24)
    notebook = frames(root / 'notebook-atlas.webp', 11, 9, 99)
    widths = []
    for track in (card, catch, notebook):
        assert np.array_equal(track[0], standing) and np.array_equal(track[-1], standing), '接回站姿时发生跳变'
        masks = np.stack([tile[:, :, 3] >= 128 for tile in track]).astype('uint8')
        changes = masks[1:] ^ masks[:-1]
        assert changes.sum(axis=(1, 2)).max() < 1900 and changes[:, :148].sum(axis=(1, 2)).max() < 650
        for i, (tile, mask) in enumerate(zip(track, masks)):
            assert np.array_equal(tile[341:, 70:130, 3], standing[341:, 70:130, 3]), (i, '鞋底偏移')
            widths.append(cv2.boundingRect(mask[:148])[2])
    assert min(widths) >= 130 and max(widths) <= 133 and np.ptp(widths) <= 2, widths

    def skin(region):
        """从纸面或卷发附近提取暖色手指，不将米白纸张当作手。"""
        r, g, _, a = region.astype(int).transpose(2, 0, 1)
        return (r > 231) & (r - g > 16) & (a >= 128)

    # 指尖伸进左上角，头在按压时下沉闭眼，之后抬起；卡片中心必须有完整的暖白留空。
    tops = [np.nonzero(tile[:, :, 3] >= 128)[0].min() for tile in card]
    assert tops[9] == max(tops) and tops[9] - max(tops[5], tops[14]) >= 5, tops
    assert [skin(card[i][195:205, 85:91]).any() for i in range(7, 12)] == [False, True, True, True, False]
    assert (card[9][137:159, 73:130, 0] < 87).sum() < 90
    assert np.all(card[9][196:211, 96:118].min(axis=(0, 1)) >= [235, 225, 207, 255])
    # 星心到皮肤的垂直距离应接近 11 DIP 星星的半径，接住后随掌下沉、再随腕淡出。
    stars = np.array(json.loads((root / 'inspiration-star.json').read_text()))
    assert stars.shape == (24, 3) and np.isfinite(stars).all()
    assert stars[0, 2] == stars[-1, 2] == 0 and np.all(stars[12:17, 2] == 1)
    assert np.all(np.diff(stars[2:15, 1]) > 0) and stars[14, 1] > stars[12, 1] + 2
    assert np.all(np.diff(stars[16:21, 2]) < 0)
    for i in range(12, 19):
        x, y = np.rint(stars[i, :2]).astype(int)
        palm = skin(catch[i][y:y+22, x-2:x+3])
        assert palm.sum() >= 18 and 6 <= np.nonzero(palm)[0].min() <= 11, (i, '星星未对准掌心')
    check_notebook_hands(notebook)
    # 取头部姿态相同的帧核对双眼扫读。跨脊时虹膜只向右移，不抬起看向观众。
    for x in (74, 109):
        gaze = []  # 左右眼独立测量，避免其中一眼反向或漏画。
        for i in (32, 46, 49, 52, 55, 62, 65):
            r, _, b, a = notebook[i][136:159, x:x+23].transpose(2, 0, 1)
            rows, cols = np.nonzero((r < 130) & (b > r) & (a >= 128))
            assert len(rows) > 40 and rows.mean() > 12.8, (i, x, '视线抬离书页')
            gaze.append(cols.mean())
        assert np.all(np.diff(gaze[:5]) > 0) and gaze[4] - gaze[0] > 2.5, gaze
        assert gaze[4] - gaze[5] > 2 and gaze[6] - gaze[5] > 1, gaze
    # 观众看见两扇外封和中脊，不是两整面白纸；即使手挡住部分封面也要保留两侧蓝色。
    for i in (21, *range(32, 66), 76):
        r, g, b, a = notebook[i].astype(int).transpose(2, 0, 1)
        cover = (b - r > 35) & (g - r > 14) & (a > 180)
        if i in (21, 76):
            assert 400 < cover[180:227, 60:142].sum() < 560 and not cover[188:220, 72:97].any(), i
        else:
            assert cover[188:220, 72:97].sum() > 380 and cover[188:220, 103:128].sum() > 480, (i, '外封反向')
            assert cover[196:218, 97:104].sum() > 105, (i, '书脊断开')
        assert ((r > 190) & (g > 116) & (g < 207) & (b < 120) & (a > 210))[184:224, 127:136].sum() > 20
    page = []  # 只测高出纸口的卷页，起挑时左手会遮住下半部。
    for i in range(43, 56):
        r, g, b, a = notebook[i][166:183, 72:128].transpose(2, 0, 1)
        y, x = np.nonzero((r >= 250) & (g >= 248) & (b >= 229) & (a >= 240))
        if len(x) >= 15:
            page.append((i, x.mean() + 72, y.min() + 166))
    assert [p[0] for p in page] == list(range(48, 53)), page
    assert page[0][1] < 96 and page[-1][1] > 110 and np.all(np.diff([p[1] for p in page]) > 0), page
    assert page[0][2] > page[1][2] == page[2][2] < page[-1][2], page
    print(f'PASS 141 feedback/notebook frames; identical endpoints and soles, head span {min(widths)}–{max(widths)} px, '
          'one nod, star follows palm, two continuous hands, one leaf released at the spine')
    return card, catch, notebook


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
    # 惊喜只能覆盖眼颊和嘴；复合后轮廓不变、双眼上睑抬高，原笑痕变成张口。
    surprise = Image.open(base / 'h3-standing-surprise.png').convert('RGBA')
    assert surprise.size == neutral.size
    left, top, right, bottom = surprise.getbbox()
    # getbbox 的右、下界不包含在实际像素内。
    assert 130 <= left <= right - 1 <= 275 and 250 <= top <= bottom - 1 <= 325, surprise.getbbox()
    face = np.asarray(Image.alpha_composite(neutral, surprise))
    assert np.array_equal(face[:, :, 3], np.asarray(neutral)[:, :, 3])
    assert np.count_nonzero(face[303:320, 193:212, 1] < 170) > 90, '惊喜缺少张口'
    for x in (160, 228):
        lashes = [np.nonzero(rgb[260:290, x:x+16, 0] < 90)[0].min() for rgb in (np.asarray(neutral), face)]
        assert 3 <= lashes[0] - lashes[1] <= 6, lashes
    assert identical(idle[0], np.asarray(neutral.resize(CELL, Image.Resampling.LANCZOS)))
    check_follow(idle)
    check_props(idle[0])
    check_expressions(idle[0])
    check_feedback(idle[0])
    # 四张斜侧头部原画在远辫起点以上无遮挡；对照成品，避免错序、翻面或退回正脸投影。
    for side, start in (('left', 109), ('right', 117)):
        for index, angle in enumerate((45, 60), start):
            # 原画含眼睛和近辫，必须与站姿共用画布，不能按可见范围重新居中。
            path = Path(__file__).with_name('h3-parts') / f'turn-{side}-{angle}.png'
            with Image.open(path) as key:
                assert key.mode == 'RGBA' and key.size == neutral.size, path
                expected = np.asarray(key.resize(CELL, Image.Resampling.LANCZOS))
                assert identical(actions[index][:137], expected[:137]), (index, path)
    # 包含两端站姿和接触姿，防止将突变挪到图集分段的边界。
    peaks = [check_turn(idle[0], actions[start:start+8], actions[contact], direction)
             for start, contact, direction in ((107, 0, -1), (115, 24, 1))]
    # 右行接触姿在末尾再采一次，覆盖循环和逆播收步的接点。
    crest_shift = check_right_crest([idle[0], *actions[115:123], *actions[24:48], actions[24]])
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
    # 取完整掌宽；两次摆动都要符合已验收张掌的指尖弧线，抗锯齿最多允许一像素差。
    palm = [skin_x(tile[140:185, :66]) for tile in actions[58:78]]
    tips = np.array([top + 140 for _, top in palm]).reshape(2, 10)  # 换回图集格内纵坐标。
    assert abs(tips - [156, 154, 156, 156, 157, 160, 162, 163, 162, 158]).max() <= 1, tips
    for start in (0, 10):
        assert palm[start + 2][0] - palm[start + 7][0] > 12, palm
    assert np.all(shoes(actions[100])[:, 1] < 350)
    assert len({tile.tobytes() for tile in actions[48:88]}) >= 28
    print(f'PASS 123 action + 100 idle frames, two palm swings; maximum planted drift {drift:.3f} DIP; '
          f'peak silhouette change per turn: {peaks[0]} / {peaks[1]} px; right crest shift {crest_shift:g} px')


if __name__ == '__main__':
    verify()
