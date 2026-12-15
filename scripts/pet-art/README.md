# Registered FishBone desktop artwork

## 当前 H3 插画动作

静站、跟随视线、挥手、提起与回弹、整理发夹、偷看、撒娇、晕眩、按卡点头、接星与闲置翻本共用 `illustrated/h3-standing.png` 及同名眼层。以 420 × 720 原画为坐标系，按 210 × 360 格离线烘焙，显示高度 195 DIP。不根据单帧外接框裁切或缩放。

- 走路：使用 `h3-parts/` 中从工作区 `bone-media/references/fishbone-pet-pilot/turnaround-2d.png` 提取并补画的侧身部件，鞋底与正面注册在同一基线。向右时切换无额前十字夹的底图、互换远近腿袜纹。先转身，再交替支撑、屈膝、迈过另一腿；同侧手脚反向摆动。连走时保持侧面，结束才回正面。
- 转身：每侧 8 格，每格 35 ms，收步逆播。前 2 格从站姿转动视线和脸；第 3、4 格换成 45° 和 60° 独立原画，依次收窄远眼、露出鼻尖；第 5 格侧脸接上仍在转动的肩膀，末 3 格展开侧身步幅。保持鞋底基线，不用整图缩放或两张脸叠化。右转时鱼尾先藏到腿后，再由另一侧露出。
- 斜侧头部：`h3-parts/turn-{left,right}-{45,60}.png` 是以站姿画布和颈根为准的透明前景，沿用原画眼睛与卷发，分别描绘脸颊、耳廓、刘海、发夹和头饰。已含下沉和近侧辫，不能重复下移、镜像或叠正面眼层。远辫单独合成在肩后。四张原画仅供离线烘焙，对应图集 109、110、117、118 格（从 0 计）。
- 鱼骨头饰：右转时带圆孔的鱼头始终在尾骨左侧，随转头逐渐变窄。`turn-right-60.png` 按成品方向绘制；`body-other.png` 是朝左的侧面底图，烘焙右行时会反向采样，所以底图的鱼头须画在右侧。圆孔保留透明，不能填成底色。第 5 格起直接用走路的头饰坐标。
- 挥手：`h3-parts/palm.png` 来自同目录的 `wave-peak.png`，以腕口对位。抬肘后掌心朝外，在脸旁轻摆两次，放下时回到站姿。不要把垂手整块翻上去。
- 翻页和举牌：`h3_props.py` 按握点绑定绿书、纸页和鱼骨牌。第 0 格与睁眼站姿相同，第 6 格与末格相同，结束后倒播 5 至 0 格收手。书页只翻一次，长时间写入保持托书；举牌先屈膝再小跳，落稳后才显示实际版本号。文字框使用 `version-celebration/timing.json` 的成品格中心及宽高，不能写进原画。
- 桌角拾枝：头、双辫与头饰绕颈根一起转动，裙摆和小腿分层，靴底不动。`ambient/pickup.webp` 为 5 × 4 格，前 19 格占 920 ms，末格与 `ambient/ground-rub.webp` 首格相同。搓地每轮 18 格、900 ms，12 轮后停 280 ms，再用 920 ms 反向起身。主进程仍用 12 秒的 `corner-poke` 阶段，工作与拖动可立即打断。
- 道具原画：`h3-parts/book.png`、`placard.png`、`leaf.png`、`grip.png` 分别取自工作区的 `01-research/pet-activity-qa/knowledge-writing-cutout.png`、`design/desktop-pet-2d/jimeng-reference/FishBone-version-key.png`、旧 `reference_leaf` 和 `design/desktop-pet-2d/ambient/user-crouch/atlas-pickup-v4/grip-ref.png`。烘焙只读取仓库中保存的部件。旧 `writing_pages.py` 仅向调研目录输出历史试片。

在 `desktop-client/` 目录运行（Python 3、Pillow、NumPy、OpenCV）：

```sh
python3 -B scripts/pet-art/h3_actions.py
python3 -B scripts/pet-art/h3_props.py
python3 -B scripts/pet-art/h3_expressions.py
python3 -B scripts/pet-art/h3_feedback.py
python3 -B scripts/pet-art/verify_h3.py
python3 -B scripts/pet-art/preview_h3.py /tmp/fishbone-h3-preview
python3 -B scripts/pet-art/preview_h3_props.py /tmp/fishbone-h3-preview
python3 -B scripts/pet-art/preview_h3_expressions.py /tmp/fishbone-h3-preview
python3 -B scripts/pet-art/preview_h3_feedback.py /tmp/fishbone-h3-preview/h3-feedback
node scripts/verify-pet-h3-playback.cjs
node --experimental-strip-types scripts/verify-pet-pose-timeline.mjs
node scripts/verify-pet-stroll.cjs --pure
node scripts/verify-pet-ambient-clock.cjs
```

生成器可用 `--output <目录>` 输出试片，默认写入 `src/renderer/pet/art/production/`。验收脚本回读生产图集，检查正侧面相应的头宽、足底、左右相位、摆臂、两次张掌摆动、透明残片和中性帧。预览脚本按同一基线输出 GIF 和关键帧 PNG。支撑脚偏移按附近散步每相位 2 DIP 换算，不代表窗口调度和斜向移动的实测误差。

`fishbone-h3-profile.gif` 是常速完整动作，`fishbone-h3-turn.gif` 是两侧并排的四倍慢放，`fishbone-h3-turn.png` 用于静态核对，`fishbone-h3-turn-detail.png` 放大成品的第 2 至 5 格。复验转身时把站姿、转身和第一步接触姿连起来看，检查近眼朝行进方向移动、远眼收窄后再隐藏。`check_turn` 在 210 × 360 格内比较相邻帧的轮廓（alpha ≥ 128），全身变化应小于 4500 像素，头部小于 1800 像素；换图格尺寸时需重新标定。

`check_right_crest` 从站姿追踪鱼头圆孔，覆盖右转、右行整轮和循环接点。圆孔中心每格向右最多移动 9 个图集像素，向左回退最多 0.5 像素；转至侧面后横向总跨度不超过 1 像素。这样即使整头轮廓差合格，也能发现头饰突然翻面或回跳。

- `illustrated/h3-actions.webp`：12 列 × 11 行，按行从 0 开始；左行 0–23，右行 24–47，挥手 48–87，提起 88–100，压膝 101–106，左转 107–114，右转 115–122，末 9 格留空。附近散步每秒一个完整周期共 48 DIP，起收步各 280 ms；桌角行走将实际路程均摊到完整周期。
- `illustrated/h3-sockets.json`：123 组原画像素眼位。行走和转身自带眼睛，偏移为零，禁止再叠正面眼层。其余动作身体和眼层使用同一个全身变换。
- `ambient/idle-h3-atlas.webp`：10 列 × 10 行，40 ms 一帧，已包含侧看和眨眼；循环 4 秒。

### 视线与动作跟随

待机先向画面右侧看一眼，第 26 格回中，第 56 至 59 格眨眼。眼层先与脸合成，再一起做亚像素移动；逐格取整会造成停顿。以髋部为参照，裙边、卷发和尾鳍各自晚一点回摆。侧身行走时后辫和后裙角沿透明缝分开，裙摆随近腿换向，落脚后回弹。右转时尾骨压窄，露出八成后才逐渐加入尾鳍的独立摆动，避免细刺断开。两张大图只在离线阶段增加无损压缩强度，客户端仍按原格序取图。

`verify_h3.py` 回读待机首尾接点、头部每格横移（小于 0.35 成品像素）、发梢和尾鳍峰值先后，扣除头部位移后再判断双眼侧看。对照两次单脚支撑时的前裙角，确认左右行走都有换向。挥手看最大连续肤色块，防止耳缘高光被当作指尖。保留上一版的待机 WebP 后，在 macOS 用 `python3 -B scripts/pet-art/preview_h3.py /tmp/fishbone-h3-preview --before-idle <旧待机图集路径>` 额外导出同基线、同帧率的 `fishbone-h3-follow.gif`。

`verify_h3.py` 还对照待机首格检查 88 格道具动作的头宽、靴底、纸页移动、牌面留白和拾枝衔接。`preview_h3_props.py` 使用 macOS 的黑体与 Arial 字体，输出 `fishbone-h3-props.gif`（搓地简演 3 轮）和 `fishbone-h3-props.png`（195 DIP 对照）。正式播放时长、抢占和命中由 `verify-pet-h3-playback.cjs` 按虚拟时钟验收。

### 表情与闲置小动作

`h3_expressions.py` 以颈根 (201, 333) 为轴转动脸、双发髻和眼睛。指尖绑定发夹与额头，手势单独绘制；只有前臂投影和衣袖随抬手改变。五张全身图集均在 `src/renderer/pet/art/production/ambient/`，透明 RGBA 无损 WebP，按行从左至右排满，每格 210 × 360，靴底末像素 y=353。每条只播一次，首末格与睁眼待机第 0 格相同，播放器不再叠加眼层或缩放。

| 图集 | 列 × 行 | 有效格与节奏 | 验收重点（从 0 计） |
| --- | --- | --- | --- |
| `hairpin-atlas.webp` | 8 × 8 | 64 格，25 fps，2.56 秒 | 第 22 至 41 格，两次轻拨左侧十字夹 |
| `peek-atlas.webp` | 14 × 7 | 98 格，25 fps，3.92 秒 | 先移视线，第 38 格探身，收回少许再探 |
| `sleepy-atlas.webp` | 10 × 5 | 50 格，12.5 fps，4 秒 | 半睁后短暂撑眼，第 20 至 32 格闭眼，第 27 格垂头，醒来轻微回弹 |
| `affection.webp` | 8 × 6 | 48 格，20 fps，2.4 秒 | 双手收至胸前，第 20 至 26 格闭眼偏头；与主进程共用时长，结束不重播 |
| `dizzy-atlas.webp` | 6 × 6 | 36 格，180 + 1000 + 220 ms | 前 5 格各 36 ms，第 5 至 29 格各 40 ms，最后 6 格为 (36, 37, 37) ms 两轮。闭眼扶额时的星星由 DOM 绘制 |

连续静置 6 秒后开始呼吸。每个完整的 58.44 秒周期把整理发夹、翻本、偷看洗牌，各播一次；新一轮首项避开上一次播到的动作。每项前等候 16 秒，最后一段等待为呼吸 8 秒、短打盹 4 秒、呼吸 4 秒。指针、工作、拖动和主进程撒娇可打断，缺图回退呼吸。

长睡眠由宿主按桌宠交互计时，不监控系统全局空闲。约 120 秒无打扰，等散步落脚或手中动作收尾再入睡；自动撒娇不清零。复用打盹图集 0 至 27 格，随后在 27 至 23 格间以每格 450 ms 往返。宿主约 40 秒后自然结束，保留桌角计划。指针靠近会提早唤醒：从最后绘制格每格 40 ms 抬头，未闭眼则原路退回。点击、拖动、工作、减弱动态或隐藏可直接打断，不等抬头。

轻靠近只在本次进入时回应：回到交互站姿，眼睛先跟随指针，约 260 ms 后眨一次眼。移出取消尚未触发的眨眼，持续移动不重新计时。`verify-pet-ambient-native.cjs` 保存实际动作顺序 `idle-trace.json` 和慢呼吸、唤醒、视线及眨眼时间 `sleep-wake-trace.json`；长等待只在测试宿主内快进，渲染按原速。

摸头与普通点击共用挥手身体。仅摸头从首个可见挥手帧起眨眼 220 ms，随后 300 ms 用 `illustrated/h3-standing-surprise.png` 正视、睁大眼睛和张口。表情跟随眼眶，不跟随鼠标；腮红必须裁在原画实色区，不能填满发丝与脸颊间的透明缝。缺图保留眨眼和挥手。

`verify_h3.py` 回读 296 格，核对靴底、发髻宽度、鱼头镂空、相邻轮廓、指尖与眼睛，另检查摸头表情的轮廓与眼口变化。`preview_h3_expressions.py` 输出四列手势的 `fishbone-h3-expressions.gif` 与深浅底的 `fishbone-h3-expressions.png`。打盹和摸头见下方连续播放预览。生产播放以 `src/shared/pet-ambient.ts` 为准，旧的 `ambient/timing.json` 不再被播放器读取。

构建后运行 `node scripts/verify-pet-illustrated-build.cjs` 核对新旧素材；用 Electron 运行 `scripts/verify-pet-{final-wave,gestures,stroll,ambient-native,dizzy-wave,writing,version-sign}.cjs` 分别验证原生交互。要把原生截图并排对比，在桌面环境串行执行：

```sh
env -u ELECTRON_RUN_AS_NODE FISHBONE_AMBIENT_CAPTURE=/tmp/fishbone-h3-preview/native-idle node_modules/.bin/electron scripts/verify-pet-ambient-native.cjs
env -u ELECTRON_RUN_AS_NODE FISHBONE_ACTION_PROOF=/tmp/fishbone-h3-preview/native-dizzy node_modules/.bin/electron scripts/verify-pet-dizzy-wave.cjs
python3 -B scripts/pet-art/preview_h3_expressions.py /tmp/fishbone-h3-preview --captures /tmp/fishbone-h3-preview
```

带 `--captures` 时额外生成 `fishbone-h3-native.png`，并将截图中的星星合成到预览闭眼段；不会写回生产图集。

### 保存反馈与闲置翻本

`h3_feedback.py` 输出三条 25 fps 的单次动作，共 141 格。均自带眼睛，首末格与睁眼待机第 0 格一致，双靴全程着地。格号从 0 开始。

| 图集 | 列 × 行 | 时长 | 核对点 |
| --- | --- | --- | --- |
| `requirement-atlas.webp` | 6 × 3 | 720 ms | 一手承托暖白任务卡，第 9 格另一手按卡、闭眼点头，随后抬头收卡 |
| `inspiration-atlas.webp` | 6 × 4 | 960 ms | 先看星星再摊掌，第 13 至 15 格接掌下沉，随收腕消隐 |
| `notebook-atlas.webp` | 11 × 9 | 3960 ms | 灰蓝硬封翻开后扫读，第 49 格单页过书脊，黄笔保持夹在封底；区别于知识库写入的绿色书册 |

读者是桌宠，观众看见灰蓝外封、凸起的书脊和右侧鱼骨压印，内页只在上沿露出。远封向身体一侧打开，卷页在硬封后越过书脊。不能把摊开的两整面白纸画给观众看，也不能镜像整本书纠正朝向。`verify_h3.py` 检查摊开期间左右外封面积、中脊连续、纸角过脊和铅笔位置。

灰蓝本用独立握持手型。画面右手固定下角，左手第 38 格从左下沿上移，第 43 格挑页，第 49 格在书脊松指，纸自己落到右侧，手用 9 格收回。上臂留在书后，书面只补圆肘到腕口的前臂，不用直线遮罩切肘。回读全部 99 格，检查两条手臂的肤色连通域、相邻格重心位移和指尖范围。`preview_h3_feedback.py` 加 `--before-notebook <旧图集路径>` 可生成同速同位置的 `notebook-compare.gif`。

翻本时先垂睑扫读，再回看挑起的纸角。第 43 至 55 格目光跟着纸角向右，纸过书脊也不抬眼；落页眨眼后换行。调整目光只重采样眼周，整张脸重复预乘会改动发梢。反过来，调整书与握点时应保留眼神和靴底。

`inspiration-star.json` 每格为 `[中心 x, 中心 y, 透明度]`，使用 210 × 360 成品格坐标。播放器在角色上方另绘 11 DIP 的星星，星层不参与命中。确认文字显示 1200 ms，同类反馈在起手后 650 ms 内只延长提示。拖拽、工作或减弱动态可打断动作，不从半途续播，缺图保留文字和站姿。

构建后用两个独立的临时配置串行实测，`native-feedback` 必须是新目录或空目录。成品动图按图集原速错峰展示；`--captures` 另外输出真实窗口的待机、点头、接星与翻本截图对照。

```sh
env -u ELECTRON_RUN_AS_NODE FISHBONE_PET_OUTPUT=/tmp/fishbone-h3-preview/h3-feedback/native-feedback node_modules/.bin/electron scripts/verify-pet-runtime.cjs
env -u ELECTRON_RUN_AS_NODE FISHBONE_AMBIENT_CAPTURE=/tmp/fishbone-h3-preview/h3-feedback/native-idle node_modules/.bin/electron scripts/verify-pet-ambient-native.cjs
python3 -B scripts/pet-art/preview_h3_feedback.py /tmp/fishbone-h3-preview/h3-feedback --captures /tmp/fishbone-h3-preview/h3-feedback
```

### 单角色连续播放验收

先看同一位置、同一比例的动作衔接，再用隔离的真实窗口检查事件时序。两者不能互相替代。以下命令从 `desktop-client/` 运行，离线导出使用 macOS 字体及带 libx264 的 ffmpeg；Electron 测试需要先构建、开启正常动态效果，与其他窗口测试串行运行。

```sh
node scripts/verify-pet-h3-playback.cjs
env -u ELECTRON_RUN_AS_NODE FISHBONE_CONTINUITY_CAPTURE=/tmp/fishbone-h3-preview/h3-continuity/native node_modules/.bin/electron scripts/verify-pet-continuity.cjs --notebook
env -u ELECTRON_RUN_AS_NODE FISHBONE_ACTION_PROOF=/tmp/fishbone-h3-preview/native-wave node_modules/.bin/electron scripts/verify-pet-final-wave.cjs
env -u ELECTRON_RUN_AS_NODE FISHBONE_AMBIENT_CAPTURE=/tmp/fishbone-h3-preview/native-idle node_modules/.bin/electron scripts/verify-pet-ambient-native.cjs
python3 -B scripts/pet-art/preview_h3_continuity.py /tmp/fishbone-h3-preview/h3-continuity --captures /tmp/fishbone-h3-preview
```

- `fishbone-h3-mood.gif` 是 5.36 秒翻本、摸头、打盹错峰对照。`--captures` 可省略；指定时另导出三个真实窗口截图的拼版 `fishbone-h3-native.png`。
- `fishbone-h3-core.gif` 是 10.6 秒往返、普通挥手、点头和接星；`fishbone-h3-continuity.mp4` 是约 66 秒的全套编排。动图与长片均由成品图集离线合成，不是录屏。长片选取一种闲置顺序，三段等待各保留 4 秒呼吸，第三段另保留完整打盹；搓地 12 轮简演为 3 轮，提起后停 600 ms，工作绿书示例为 1.8 秒。片尾保留一次慢呼吸再抬头。提供同轮睡醒截图时另生成 `fishbone-h3-behavior-native.png`。
- 长片中摸头从 6.22 秒开始，灰蓝本在 24.30 至 28.26 秒，打盹在 28.26 至 32.26 秒，工作绿书从 43.18 秒开始。片尾入睡、闭眼呼吸、抬头分别从 58.42、60.58、64.18 秒开始。改手势后同时重导全套长片和 `preview_h3_feedback.py` 三列对照。
- `verify-pet-h3-playback.cjs` 检查翻本第 49 格与打盹第 27 格被指针靠近、提起、减弱动态、隐藏、保存灵感或知识库写入打断。另模拟 RAF 时间戳早于入睡消息或待机定时器截止点的情形，确保从第 0 格起播，不依赖下次眨眼才开始动作。
- 原生探针加 `--notebook` 时，仅冻结测试宿主的自动行为，等待随机翻本出现。翻页中通过 Electron 向头部发送鼠标输入，验收「灰蓝本 → 挥手第 0 格与半睁眼 → 站姿 → 呼吸第 0 格」，不允许中间闪回站姿或续播旧页。指定截图目录后留存 `notebook.png` 和 `notebook-wave.png`；不加该参数可跑原快速流程。
- `verify-pet-continuity.cjs` 通过生产 IPC 和 DOM 事件控制同一个窗口，使用 `MutationObserver` 检查两个绘制任务之间是否始终恰有一层可见身体。只监听 `pet-painted` 会漏掉旧图层已经隐藏、新姿势还没绘制的空档。收书计时结束保留末格及命中遮罩，下一次绘制才撤；写入中收到保存提示不能重启翻书。举牌被拖拽打断时在同一次绘制换成提起姿势。
- 收书、落地时点头部，等身体可用于挥手再起算 1600 ms，第一格应与普通点击相同（挥手第 0 格、半睁眼）。更高优先级事件取消待播问候。晕眩首帧的 RAF 时间戳可能略早于事件，需钳制到零，不能因此错过下次唤醒。双向走路只许按转身、侧步、收步、站姿的顺序切换，侧脸不叠正面眼层。实际点击、重复点击和中途拖拽另用 `verify-pet-final-wave.cjs` 验证。

## 历史 3D 流程（不用于 H3）

The host displays a 420 × 720 transparent canvas at approximately 114 × 195 DIP. `art/production` contains nine body poses, an iris plate and three eyelid plates. Each PNG has the same registration. Composite body → iris → eyelids. The selected eyelid masks iris movement at the edge of each eye socket.

| Gesture | Body plate | Eye/lid Y offset in source pixels |
| --- | --- | --- |
| Standing | `idle.png` | 0 |
| Greeting | `wave-1.png`, `wave-2.png` | 0 |
| Recovering from dizziness | `dizzy-enter.png`, `dizzy-hold.png` | 0 |
| Catching a thought | `reach.png` | 0 |
| Acknowledging a requirement | `nod.png` | +2 |
| Stepping | `step-l.png`, `step-r.png` | 0 |

Eye apertures sit at source pixels (147–183, 206–232) and (226–261, 203–231). Keep iris travel within ±4 horizontal and ±2 vertical source pixels. `lid-open.png` provides aperture occlusion. `lid-half.png` and `lid-closed.png` supply the mid-blink and closed lashes. The reach frame places its outermost fingertip at (44, 381). Position the spark just above the fingertip at (45, 369), approximately (10.7%, 51.3%) within the painting area.

### Legacy GreetingWave atlas

The full tap greeting uses `greeting-0.webp`, `greeting-1.webp` and `greeting.json` from `art/production`. The camera, lighting, blank eye surfaces and logical 420 × 720 registration are shared with the original plates. The 2.6-second GLB action yields 52 frames at 20 fps. Each sheet packs 26 frames in row-major order across 8 columns and 4 rows, with 210 × 360 RGBA cells (1680 × 1440 per sheet). The last six cells are transparent. The first and last cells use the registered standing pose; three boundary samples transition to/from the newer hand/arm geometry.

For each frame the six `eyeMatrices` coefficients are a Canvas 2D transform `[a,b,c,d,e,f]` in logical source pixels. They fit the projected posed eye-surface vertices to the neutral eye apertures; the iris and lid sprites compose in their original space before applying this transform. The maximum residual across the approved clip was 0.011 source pixels. Both WebP sheets use lossless alpha with high-quality RGB and together occupy 995,336 bytes.

Regenerate from the `desktop-client` directory:

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b -t 6 --python-exit-code 1 \
  --python scripts/pet-art/render_greeting.py -- \
  ../design/desktop-pet-3d/FishBone-pet-chibi-wide-wave.glb /tmp/fishbone-greeting
python3 scripts/pet-art/pack_greeting.py /tmp/fishbone-greeting src/renderer/pet/art/production
```

### Regenerating the legacy standing and single-pose plates

Run these commands from the workspace root with a writable staging directory. The rendering stage takes a 3D master with `EyeSurface.L` and `EyeSurface.R` materials, FishBone's named limb bones and the front-facing registration of the reference model. Composition uses Python 3 with Pillow, OpenCV, SciPy and NumPy.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b -t 6 --python-exit-code 1 \
  --python desktop-client/scripts/pet-art/render.py -- \
  design/desktop-pet-3d/FishBone-tail-wag.glb /tmp/fishbone-pet-bake
python3 desktop-client/scripts/pet-art/compose.py \
  /tmp/fishbone-pet-bake desktop-client/src/renderer/pet/art/production
```

`proof.png` in staging shows the composite at 195 DIP over a neutral background. Hand, forearm, step and tail motion come from the skinned model. For greeting, the right elbow bends, the forearm rolls and the index and little fingers spread. Both wave poses face the camera (palm normal dot view direction 0.998; projected index-to-little-finger knuckle span 5.01 DIP). Dizziness raises the right hand to the temple, with the head and eye registration fixed in both frames. For catching a thought, the palm turns upward and outward. The greeting and dizziness poses use local shoulder, elbow and wrist rotation, with an elbow target and forearm roll in `gesture_poses.py`. The reach frame retains its 80% forearm axial turn. Each body plate uses the pose’s full RGBA Cycles render. The eye mask comes directly from material IDs. Half and closed lids follow the projected aperture and sample the surrounding facial color. Composition clears RGB in fully transparent pixels before lossless PNG encoding.

Master SHA-256 `cf6cf57375a5e1e692770cd2a74b2274e010da68889407c005515732ef9bc06f`.
