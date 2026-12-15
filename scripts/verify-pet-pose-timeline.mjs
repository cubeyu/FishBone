// node --experimental-strip-types scripts/verify-pet-pose-timeline.mjs
import assert from 'node:assert/strict'
import { gesturePlateAt, motionTime, nextGestureBoundary, greetingFrameAt, greetingFrameCount, headTapFaceAt, walkFrameAt, turnFrameAt, hasEmbeddedEyes, liftFrameAt, liftAt } from '../src/renderer/pet/motion.ts'

function expectPhases(action, duration, expected) {
  const observed = []
  for (let ms = 0; ms <= duration; ms++) {
    const plate = gesturePlateAt(action, ms)
    if (plate !== observed.at(-1)) observed.push(plate)
    const next = nextGestureBoundary(action, ms)
    if (next !== undefined) {
      assert.ok(next > ms)
      assert.equal(gesturePlateAt(action, next - 1), plate)
      assert.notEqual(gesturePlateAt(action, next), plate)
    } else assert.equal(plate, 'idle')
  }
  assert.deepEqual(observed, expected)
}
expectPhases('dizzy', motionTime.dizzy, ['dizzyEnter', 'dizzyHold', 'dizzyEnter', 'idle'])
assert.equal(greetingFrameAt(-1), undefined)
const indices = new Set()
for (let ms = 0; ms < motionTime.wave; ms++) {
  const index = greetingFrameAt(ms)
  indices.add(index)
  const next = nextGestureBoundary('wave', ms)
  assert.ok(next > ms)
  assert.equal(greetingFrameAt(next - 1), index)
  assert.equal(greetingFrameAt(next), index === greetingFrameCount - 1 ? undefined : index + 1)
}
assert.equal(greetingFrameAt(motionTime.wave), undefined)
// 摸头先眨眼再短暂惊喜，520ms 后交给普通眨眼；时间从第一格可见挥手起算。
assert.deepEqual([-1, 0, 47, 48, 150, 151, 219, 220, 519, 520, Infinity].map(headTapFaceAt),
  [undefined, 'half', 'half', 'closed', 'closed', 'half', 'half', 'surprise', 'surprise', undefined, undefined])
assert.equal(nextGestureBoundary('wave', motionTime.wave), undefined)
assert.deepEqual([...indices], Array.from({ length: 40 }, (_, i) => i))
assert.equal(motionTime.wave, 1600)
assert.equal(motionTime.dizzyEnter, 180)
assert.equal(motionTime.dizzyRelease, 1180)
assert.equal(motionTime.dizzy, 1400)
for (const interrupt of ['work-read', 'work-write', 'attention', 'held', 'settle', 'rest', 'inspiration']) {
  assert.equal(gesturePlateAt(interrupt, 500), 'idle')
  assert.equal(nextGestureBoundary(interrupt, 500), undefined)
}
console.log('PASS three-phase forehead hold and palm greeting, dwell duration and interruption')

// H3 图集映射必须穷尽步态、提起和压膝格，禁止落入末尾空格。
for (const direction of [-1, 1]) {
  // 每方向24相位；以已完成相位切帧，禁止提前回到第0格。
  const base = direction === -1 ? 0 : 24
  for (let phase = 0; phase < 24; phase++) assert.equal(walkFrameAt(phase / 24, direction), base + phase)
  assert.equal(walkFrameAt(.5 / 24, direction), base)
  assert.equal(walkFrameAt(23.5 / 24, direction), base + 23)
  assert.equal(walkFrameAt(1, direction), base)
}
assert.equal(liftFrameAt(0), 88)
for (let frame = 1; frame <= 12; frame++) assert.equal(liftFrameAt(frame / 12), 88 + frame)
for (let frame = 1; frame <= 6; frame++) assert.equal(liftFrameAt(-frame / 6), 100 + frame)
assert.equal(liftFrameAt(2), 100)
assert.equal(liftFrameAt(-2), 106)
for (const elapsed of [0, 15, 70, 179, 180]) {
  // 中途松开、回落中再提起，都从上一时刻的实际提起量接续。
  const lifted = liftAt(true, 0, elapsed)
  assert.equal(liftAt(false, lifted, 0), lifted)
  const dropped = liftAt(false, lifted, 140)
  assert.equal(liftAt(true, dropped, 0) + 0, dropped + 0)
}
assert.equal(liftAt(false, 1, motionTime.drop), 0)
console.log('PASS H3 24-phase walk, 40-frame wave, lift/compression and interrupt continuity')

// 转身顺播和倒播穷尽8格；左右步态与转身全程禁止正面眼层。
for (const direction of [-1, 1]) {
  const base = direction === -1 ? 107 : 115 // 左右转身各占8个中间帧。
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => turnFrameAt(i / 8, direction)), Array.from({ length: 8 }, (_, i) => base + i))
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => turnFrameAt((7 - i) / 8, direction)), Array.from({ length: 8 }, (_, i) => base + 7 - i))
  assert.equal(turnFrameAt(1, direction), base + 7)
}
for (let index = 0; index < 123; index++) assert.equal(hasEmbeddedEyes(index), index < 48 || index >= 107)
assert.equal(hasEmbeddedEyes(undefined), false)
console.log('PASS eight-frame turn/reverse and embedded side eyes across all 123 frames')

// 内存转译真实rig，验证有侧身眼睛时绘制与命中均只保留身体。
const { createRequire } = await import('node:module') // 从脚本目录解析本地TypeScript工具。
const require = createRequire(import.meta.url) // 仅测试加载器使用，不影响产品模块。
const fs = require('node:fs') // 读取当前rig和转身图集元数据。
const ts = require('typescript') // 转译TS并用虚拟资源地址替代图片导入。
const rigExports = {} // 保存实际rig导出，避免DOM与图片解码依赖。
const rigSource = ts.transpileModule(fs.readFileSync(new URL('../src/renderer/pet/rig.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText // 当前待验源码。
new Function('exports', 'require', 'window', rigSource)(rigExports, name => name, { dispatchEvent() {} })
// 眼位带偏移且身体有旋转时，惊喜必须锁在眼眶上，不能跟着鼠标漂移或叠在闭眼上。
const headTap = { pose: { y: 1, lean: -3, eyeX: 4, eyeY: 2 }, eyeMatrix: { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: -4 }, lid: 'open', surprised: true }
const surprised = rigExports.rigFrame(headTap) // 读取实际参与绘制和命中的矩阵。
assert.ok(surprised.standingSurprise)
assert.deepEqual(surprised.standingSurprise, surprised.standingOpen)
assert.deepEqual(surprised.standingSurprise, surprised.standingEyes)
for (const interrupt of [{ surprised: false }, { lid: 'closed' }, { lid: 'half' }, { embeddedEyes: true }]) {
  assert.equal(rigExports.rigFrame({ ...headTap, ...interrupt }).standingSurprise, undefined)
}
for (const index of [0, 23, 24, 47, 107, 114, 115, 122]) {
  const state = rigExports.rigFrame({ pose: { y: 0, lean: 0, eyeX: 0, eyeY: 0 }, lid: 'closed', embeddedEyes: hasEmbeddedEyes(index) }) // 同时覆盖闭眼时眼皮不得叠加。
  assert.deepEqual(Object.keys(state), ['standing'])
}
// 晕眩缺图时使用H3站姿，禁止恢复旧PNG图层。
for (const lid of ['half', 'closed']) {
  const fallback = rigExports.rigFrame({ pose: { y: 0, lean: 0, eyeX: 0, eyeY: 0 }, lid }) // 缺图回退仍使用同组H3眼皮。
  assert.deepEqual(Object.keys(fallback), lid === 'closed' ? ['standing', 'standingClosed'] : ['standing', 'standingEyes', 'standingHalf'])
}
assert.ok(!rigExports.names.some(name => /^(dizzy|nod|reach|eyes|open|half|closed)$/.test(name)))
assert.ok(!/illustrated\/(?:nod|reach|eyes|lid-)/.test(rigSource), 'retired feedback and eye imports must disappear')
// 删除旧反馈图片后，当前图集遮罩仍使用同一420×720命中坐标和矩阵。
const feedbackMask = new Uint8Array(210 * 360) // 只在指定原格像素设置实体命中。
feedbackMask[50 * 210 + 30] = 255
rigExports.setHitFrame({ standing: { a: 1, b: 0, c: 0, d: 1, tx: 20, ty: 0 } }, feedbackMask)
assert.equal(rigExports.hitCharacter(81, 101), true)
assert.equal(rigExports.hitCharacter(61, 101), false)
assert.equal(rigExports.hitCharacter(-1, -1), false)
rigExports.setHitFrame({})
assert.equal(rigExports.hitCharacter(81, 101), false, 'hidden or interrupted poses discard old feedback mask')
console.log('PASS feedback atlas hit mask registration/translation/transparent margin/interruption')
const sockets = JSON.parse(fs.readFileSync(new URL('../src/renderer/pet/art/production/illustrated/h3-sockets.json', import.meta.url), 'utf8')) // 生产图集的逐帧眼位。
assert.equal(sockets.length, 123)
assert.ok(sockets.every(row => row.length === 2 && row.every(Number.isFinite)))
console.log('PASS actual rig suppresses side-eye overlays and accepts 123 socket groups')

// 加载真实绘制器，验证图集尺寸、有效格边界和转身帧命中遮罩。
const greetingExports = {} // 当前素材加载器的导出容器。
const greetingSource = ts.transpileModule(fs.readFileSync(new URL('../src/renderer/pet/greeting.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText // 直接读取本次加载器源码。
let atlasHeight = 3960 // 可改变高度以覆盖旧图集拒绝路径。
let socketRows = sockets // 可改变组数以覆盖元数据拒绝路径。
const draws = [] // 记录真实绘制器的裁切参数。
const context = { clearRect() {}, drawImage: (...args) => draws.push(args), getImageData: () => ({ data: new Uint8ClampedArray(210 * 360 * 4).fill(255) }) } // 模拟半分辨率alpha数据。
class AtlasImage {
  naturalWidth = 2520 // 12列，每格210像素。
  naturalHeight = atlasHeight // 11行，每格360像素。
  async decode() {} // 素材实际解码由 Electron 原生测试覆盖。
}
new Function('exports', 'require', 'Image', greetingSource)(greetingExports, name => name === './rig' ? rigExports : { default: name.includes('sockets') ? JSON.stringify(socketRows) : 'h3-actions.webp' }, AtlasImage)
const canvas = { getContext: () => context } // 可观察尺寸设置的绘制画布。
const greeting = await greetingExports.loadGreeting(canvas) // 运行真实尺寸与socket校验。
assert.equal(canvas.width, 210)
assert.equal(canvas.height, 360)
assert.equal(greeting.eyeMatrices.length, 123)
const mask = greeting.draw(122) // 最后一格右转身仍是合法素材。
assert.equal(mask.length, 210 * 360)
assert.deepEqual(draws.at(-1).slice(1, 5), [420, 3600, 210, 360])
assert.equal(greeting.draw(122), mask)
assert.equal(draws.length, 1)
for (const invalid of [-1, 123, 131, .5]) assert.throws(() => greeting.draw(invalid), /帧越界/)
atlasHeight = 3240
await assert.rejects(greetingExports.loadGreeting(canvas), /2520×3960/)
atlasHeight = 3960
socketRows = sockets.slice(0, 107)
// 每次重新加载模块以提供当前元数据，验证107组旧socket被明确拒绝。
new Function('exports', 'require', 'Image', greetingSource)(greetingExports, name => name === './rig' ? rigExports : { default: name.includes('sockets') ? JSON.stringify(socketRows) : 'h3-actions.webp' }, AtlasImage)
await assert.rejects(greetingExports.loadGreeting(canvas), /123组/)
console.log('PASS real atlas loader: 12×11 cells, 123 sockets, final turn mask cache and invalid-grid rejection')
