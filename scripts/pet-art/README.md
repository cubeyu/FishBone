# Registered FishBone desktop artwork

## 当前 H3 插画动作

静站、跟随视线、挥手、提起与回弹共用 `illustrated/h3-standing.png` 及同名眼层。以 420 × 720 原画为坐标系，按 210 × 360 格离线烘焙，显示高度 195 DIP。不根据单帧外接框裁切或缩放。原有晕眩、点头和伸手仍使用独立插画。

- 走路：使用 `h3-parts/` 中从工作区 `bone-media/references/fishbone-pet-pilot/turnaround-2d.png` 提取并补画的侧身部件，鞋底与正面注册在同一基线。向右时切换无额前十字夹的底图、互换远近腿袜纹。先转身，再交替支撑、屈膝、迈过另一腿；同侧手脚反向摆动。连走时保持侧面，结束才回正面。
- 挥手：`h3-parts/palm.png` 来自同目录的 `wave-peak.png`，以腕口对位。抬肘后掌心朝外，在脸旁轻摆两次，放下时回到站姿。不要把垂手整块翻上去。

在 `desktop-client/` 目录运行（Python 3、Pillow、NumPy、OpenCV）：

```sh
python3 -B scripts/pet-art/h3_actions.py
python3 -B scripts/pet-art/verify_h3.py
python3 -B scripts/pet-art/preview_h3.py /tmp/fishbone-h3-preview
node --experimental-strip-types scripts/verify-pet-pose-timeline.mjs
node scripts/verify-pet-stroll.cjs --pure
node scripts/verify-pet-ambient-clock.cjs
```

生成器可用 `--output <目录>` 输出试片，默认写入 `src/renderer/pet/art/production/`。验收脚本回读生产图集，检查正侧面相应的头宽、足底、左右相位、摆臂、两次张掌摆动、透明残片和中性帧。预览脚本按同一基线输出 GIF 和关键帧 PNG。支撑脚偏移按附近散步每相位 2 DIP 换算，不代表窗口调度和斜向移动的实测误差。

- `illustrated/h3-actions.webp`：12 列 × 11 行，按行从 0 开始；左行 0–23，右行 24–47，挥手 48–87，提起 88–100，压膝 101–106，左转 107–114，右转 115–122，末 9 格留空。附近散步每秒一个完整周期共 48 DIP，起收步各 280 ms；桌角行走将实际路程均摊到完整周期。
- `illustrated/h3-sockets.json`：123 组原画像素眼位。行走和转身自带眼睛，偏移为零，禁止再叠正面眼层。其余动作身体和眼层使用同一个全身变换。
- `ambient/idle-h3-atlas.webp`：10 列 × 10 行，40 ms 一帧，已包含眼睛和眨眼；循环 4 秒。

构建后运行 `node scripts/verify-pet-illustrated-build.cjs` 核对新旧素材；用 Electron 运行 `scripts/verify-pet-{final-wave,gestures,stroll,ambient-native}.cjs` 分别验证原生交互。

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
