// 直接转译本次播放源码，以虚拟DOM/时钟验证时序；无需构建或启动Electron。
const assert = require('node:assert/strict') // 本地断言。
const fs = require('node:fs') // 读取当前工作区源码。
const path = require('node:path') // 解析模块路径。
const vm = require('node:vm') // 隔离浏览器全局变量。
const ts = require('typescript') // 仅在内存转译TypeScript。

/** 创建可控DOM与单调时钟；返回加载器、画布记录和推进方法。 */
function fixture(unavailable = []) { // 可指定缺失或布局失配的轨，验证其余轨仍可用。
  let now = 0, sequence = 0 // 当前毫秒与定时器编号。
  const timers = new Map(), canvases = [], errors = [] // 待执行任务、实际绘制记录与预期解码错误。
  const body = { dataset: {} } // 保留生产DOM版本标记语义。
  class Element {
    // 模拟尺寸、可见性、文字与命中像素，所有格拥有可区分的alpha值。
    constructor(tag) { this.tag = tag; this.dataset = {}; this.style = {}; this.hidden = false; this.children = []; this.width = 210; this.height = 360; this.alpha = 0; this.draws = []; if (tag === 'canvas') canvases.push(this) }
    setAttribute() {}
    append(...nodes) { this.children.push(...nodes) }
    remove() { this.removed = true }
    get offsetWidth() { return (this.textContent || '').length * 65 }
    get offsetHeight() { return 100 }
    getBoundingClientRect() { return { width: 56, height: 16 } }
    getContext() {
      return {
        clearRect: () => { this.alpha = 0 },
        drawImage: (image, ...args) => {
          this.draws.push(args)
          this.alpha = image.tag === 'canvas' ? image.alpha : (args[1] / args[3] * image.columns + args[0] / args[2]) + 1
        },
        getImageData: () => { const data = new Uint8Array(this.width * this.height * 4); for (let i = 3; i < data.length; i += 4) data[i] = this.alpha; return { data } },
      }
    }
  }
  class Image {
    // H3 各轨共用 210×360 格，列数按成品布局独立校验。
    set src(value) {
      this.columns = /pickup/.test(value) ? 5 : /idle-h3|sleepy/.test(value) ? 10 : /hairpin|affection/.test(value) ? 8 : /peek/.test(value) ? 14 : /notebook/.test(value) ? 11 : 6
      const count = /sleepy/.test(value) ? 50 : /idle-h3/.test(value) ? 100 : /hairpin/.test(value) ? 64 : /notebook/.test(value) ? 99 : /peek/.test(value) ? 98 : /affection/.test(value) ? 48 : /dizzy/.test(value) ? 36 : /requirement/.test(value) ? 18 : /inspiration/.test(value) ? 24 : /pickup/.test(value) ? 20 : /ground-rub/.test(value) ? 18 : /version-celebration/.test(value) ? 26 : 24 // 各素材有效帧数。
      this.naturalWidth = this.columns * 210
      this.failed = unavailable.some(key => value.includes(key)) // 模拟缺图或损坏，不能污染其他轨。
      if (unavailable.some(key => key === 'layout:' + value.split('/').at(-1))) this.naturalWidth++
      this.naturalHeight = Math.ceil(count / this.columns) * 360
    }
    async decode() { if (this.failed) throw Error('fixture missing atlas') }
  }
  const window = { // 定时器取消与事件通知均使用隔离环境。
    setTimeout(fn, delay) { const id = ++sequence; timers.set(id, { at: now + delay, fn }); return id },
    dispatchEvent() {},
  }
  const context = vm.createContext({ Image, window, document: { body, createElement: tag => new Element(tag) }, Event: class {}, console: { ...console, error: (...args) => errors.push(args) }, clearTimeout: id => timers.delete(id), Uint8Array }) // 模块共享同一个浏览器上下文。
  const cache = new Map() // 保持共享模块身份。
  function load(filename) {
    filename = path.resolve(__dirname, '../src', filename)
    if (cache.has(filename)) return cache.get(filename)
    const module = { exports: {} } // 当前模块导出容器。
    cache.set(filename, module.exports)
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText // 执行当前源码，禁止读取dist。
    const localRequire = specifier => { // 模拟 Vite 的原始文本导入，时长与牌面坐标必须来自实际图集。
      if (specifier.endsWith('.webp')) return { default: specifier }
      if (specifier === './rig') return { WIDTH: 420, HEIGHT: 720 }
      // 正常路径读生产星轨；仅损坏测试模拟非法坐标表。
      if (specifier.includes('inspiration-star.json') && unavailable.includes('star')) return { default: '[[37,187,2]]' }
      if (specifier.endsWith('?raw')) return { default: fs.readFileSync(path.resolve(path.dirname(filename), specifier.slice(0, -4)), 'utf8') }
      return load(path.relative(path.resolve(__dirname, '../src'), path.resolve(path.dirname(filename), specifier + '.ts')))
    }
    vm.runInContext('(function(require,module,exports){' + source + '\n})', context)(localRequire, module, module.exports)
    return module.exports
  }
  function advance(ms) { // 依截止时刻依次执行，允许回调继续安排后续格。
    const end = now + ms // 本轮目标时刻。
    while (true) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0] // 最早的待执行任务。
      if (!next || next[1].at > end) break
      timers.delete(next[0]); now = next[1].at; next[1].fn()
    }
    now = end
  }
  return { load, root: new Element('main'), timers, canvases, body, advance, errors }
}

/** 执行真实scene姿势仲裁；仅替换DOM、宿主回调与素材加载，禁止触发GUI或读取dist。 */
function sceneFixture(art, writingPose) { // 可选传入真实的绿书播放器，联验跨画布切换。
  let now = 0, sequence = 0 // 可推进的渲染时钟和任务编号。
  const timers = new Map() // 真实提示寿命与反馈合并规则所需的定时器。
  let hitMask, painted, writingHides = 0 // 观察当前命中、眼睛矩阵与抢占收书。
  const body = { dataset: {} }, handlers = {} // 当前姿势与跨进程事件入口。
  const element = () => ({ hidden: true, dataset: {}, style: {}, setAttribute() {}, append() {}, prepend() {}, remove() {} }) // 仅模拟scene使用的DOM能力。
  const main = element(), layers = element(), caption = element(), spark = element() // 宿主节点。
  main.querySelector = selector => selector === '.layers' ? layers : selector === '.spark' ? spark : caption
  const reduced = { matches: false, addEventListener() {}, removeEventListener() {} } // 模拟减弱动态切换。
  class CustomEvent { constructor(type, options) { this.detail = options.detail } } // 保留instanceof事件约束。
  const window = { setTimeout(fn, delay) { const id = ++sequence; timers.set(id, { at: now + delay, fn }); return id }, addEventListener() {}, removeEventListener() {}, fishbonePet: {
    setAmbientBusy() {}, onGaze(handler) { handlers.gaze = handler }, onFeedback(handler) { handlers.feedback = handler }, onWalk() {},
    onNearbyPointer(handler) { handlers.nearby = handler }, // 对应主进程鼠标进入及离开通知。
    onAmbient(handler) { handlers.ambient = handler },
  } } // 接入真实scene注册的ambient回调。
  const document = { body, hidden: false, querySelector: selector => selector === '.response' ? caption : main, createElement: element, addEventListener() {}, removeEventListener() {} } // 可模拟隐藏状态。
  const context = vm.createContext({ window, document, Image: class { constructor() { Object.assign(this, element()) } }, matchMedia: () => reduced, performance: { now: () => now }, CustomEvent, console,
    clearTimeout: id => timers.delete(id), requestAnimationFrame: () => 1, cancelAnimationFrame() {} }) // 不自动运行raf或定时器。
  vm.runInContext('Math.random = () => .99', context) // 固定首轮为发夹、翻本、偷看，六种排列另由共享时钟验证。
  function transpile(file) { // 只在内存转译工作区当前源码，返回CommonJS文本。
    return ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  }
  function moduleOf(file, require) { // 为真实motion、shared和rig提供隔离导出。
    const exports = {} // 模块导出容器。
    vm.runInContext('(function(exports,require){' + transpile(file) + '\n})', context)(exports, require)
    return exports
  }
  const rig = moduleOf('renderer/pet/rig.ts', name => name) // 实际站姿回退与命中接口；图片只替换为地址。
  rig.setHitFrame = (_frame, mask) => { hitMask = mask } // 记录scene发布的同格遮罩。
  const motion = moduleOf('renderer/pet/motion.ts') // 实际动作优先级和边界。
  const shared = moduleOf('shared/pet-ambient.ts') // 实际闲置序列。
  const locale = moduleOf('shared/i18n/locale.ts') // 国际化格式化沿用当前源码，兼容并行的scene展示改动。
  const i18n = moduleOf('renderer/i18n.ts', () => locale) // 没有语言桥时使用生产默认中文。
  const companions = moduleOf('renderer/messages/companions.ts') // 提示词表不参与动作时钟。
  const source = transpile('renderer/pet/scene.ts').replace(/void init\(\)\.catch\([^\n]+/, `exports.probe = {
    draw, gesture, visibilityChanged, motionChanged, workChanged,
    configure(art, book) { ambientArt = art; paint = recordPose; writing = book ?? { hide() { writingHides() }, finish() { return false } } },
    allowTap() { greeting = { eyeMatrices: [] } },
    get flourishHidden() { return flourish.hidden }
  };`) // 测试内跳过异步素材初始化，暴露原函数；产品源码无测试入口。
  context.writingHides = () => writingHides++
  context.recordPose = pose => { painted = pose } // 用真实站姿和眼皮的相对偏移判断视线，不以事件抵达代替。
  const exports = {} // scene测试导出。
  vm.runInContext('(function(exports,require){' + source + '\n})', context)(exports, name => name === './rig' ? rig : name === './motion' ? motion : name.includes('pet-ambient') ? shared : name === '../i18n' ? i18n : name === '../messages/companions' ? companions : {})
  exports.probe.configure(art, writingPose)
  return { body, document, reduced, get mask() { return hitMask }, get writingHides() { return writingHides }, get flourishHidden() { return exports.probe.flourishHidden },
    draw(time, frameTime = time) { // 定时器按真实经过时间触发，允许 RAF 带入更早的帧时间戳。
      while (true) { // 按截止时间执行生产回调；不自动运行RAF。
        const next = [...timers].filter(([, task]) => task.at <= time).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        now = next[1].at; timers.delete(next[0]); next[1].fn()
      }
      now = time; exports.probe.draw(frameTime)
    },
    spark, caption, feedback(kind) { handlers.feedback(kind) },
    nearby(point) { handlers.nearby(point) }, // 局部坐标代表移入，null 代表移出。
    gaze(x, y) { handlers.gaze({ x, y }) }, get painted() { return painted }, allowTap: exports.probe.allowTap,
    gesture(detail) { exports.probe.gesture(new CustomEvent('pet-gesture', { detail })) },
    ambient(pose) { handlers.ambient({ pose, direction: 1, phase: 0 }) },
    work() { exports.probe.workChanged() }, hide() { document.hidden = true; exports.probe.visibilityChanged() },
    show() { document.hidden = false; exports.probe.visibilityChanged() }, // 恢复可见后重新静置，不续播旧动作。
    reduce(enabled = true) { reduced.matches = enabled; exports.probe.motionChanged() },
  }
}

/** 使用真实渲染仲裁检查快速掠过、停留、被叫醒和业务抢占；传入图集与唯一闲置画布。 */
function verifySleepAndPointer(art, canvas) {
  const resumed = sceneFixture(art) // 翻页中摸头后，6 秒定时器已触发，但当前帧的时间戳仍早于截止点。
  resumed.allowTap(); resumed.draw(0); resumed.draw(42520); resumed.gesture('tap'); resumed.draw(42520)
  resumed.draw(44120); resumed.draw(50119); assert.equal(resumed.body.dataset.pose, 'rest')
  resumed.draw(50121, 50115)
  assert.equal(resumed.body.dataset.pose, 'ambient-gentle', 'early RAF after wave must not lose the idle timer')
  assert.equal(canvas.dataset.frame, '0'); resumed.draw(50160); assert.equal(canvas.dataset.frame, '1')
  const scene = sceneFixture(art) // 从右侧靠近，连续移动不能重启眨眼。
  const point = { x: 190, y: 85 } // 距桌宠中心约100 DIP。
  scene.draw(0); scene.nearby(point); scene.gaze(1, 0); scene.draw(10); scene.draw(90)
  assert.ok(scene.painted.standingEyes.tx > 2); assert.equal(scene.painted.standing.tx, 0)
  scene.nearby({ ...point, x: 170 }); scene.draw(269); assert.equal(scene.body.dataset.blink, 'open')
  for (const [time, lid] of [[270, 'half'], [315, 'closed'], [380, 'half'], [435, 'open']]) {
    scene.draw(time); assert.equal(scene.body.dataset.blink, lid)
  }
  scene.nearby(point); scene.draw(735); assert.equal(scene.body.dataset.blink, 'open')
  scene.nearby(null); scene.nearby(point); scene.draw(750); scene.nearby(null)
  scene.draw(1060); assert.equal(scene.body.dataset.blink, 'open', 'pointer already left')

  const reading = sceneFixture(art) // 正在过脊时收到入睡事件，应先把书收好。
  reading.draw(0); reading.draw(42520); reading.ambient('sleep'); reading.draw(42521)
  assert.equal(reading.body.dataset.pose, 'ambient-notebook'); assert.equal(canvas.dataset.frame, '49')
  reading.draw(44519); assert.equal(canvas.dataset.frame, '98')
  reading.draw(44520); assert.equal(reading.body.dataset.pose, 'ambient-sleep'); assert.equal(canvas.dataset.frame, '0')
  reading.draw(46680); assert.equal(canvas.dataset.frame, '27')
  reading.draw(48480); assert.equal(canvas.dataset.frame, '23'); assert.equal(reading.mask[0], 24)
  reading.nearby(point); reading.ambient('rest'); reading.gaze(-1, 0); reading.draw(48481)
  assert.equal(reading.body.dataset.pose, 'ambient-wake'); assert.equal(canvas.dataset.frame, '23')
  reading.draw(48880); reading.nearby(point); reading.draw(49559); assert.equal(canvas.dataset.frame, '49')
  reading.draw(49560); assert.equal(reading.body.dataset.pose, 'rest'); assert.ok(reading.painted.standingEyes.tx < 0)
  reading.draw(49880); assert.equal(reading.body.dataset.blink, 'closed')
  const natural = sceneFixture(art) // 宿主自然结束睡眠时也要完整抬头。
  natural.draw(0); natural.ambient('sleep'); natural.draw(-2)
  assert.equal(natural.body.dataset.pose, 'ambient-sleep', 'early RAF must schedule the first sleep frame')
  assert.equal(canvas.dataset.frame, '0'); natural.draw(80); assert.equal(canvas.dataset.frame, '1')
  natural.draw(39999)
  const last = Number(canvas.dataset.frame) // 不假定最后格正好是最深点。
  natural.ambient('rest'); natural.draw(40000); assert.equal(canvas.dataset.frame, String(last))
  natural.draw(41200); assert.equal(natural.body.dataset.pose, 'rest')
  for (const action of ['tap', 'lift', 'work', 'feedback', 'reduce', 'hide']) {
    const active = sceneFixture(art) // 每个分支从同一闭眼姿势起步。
    active.allowTap(); active.draw(0); active.ambient('sleep'); active.draw(2160)
    if (action === 'work') { active.body.dataset.workState = 'read'; active.work() }
    else if (action === 'feedback') active.feedback('inspiration')
    else if (action === 'reduce') active.reduce()
    else if (action === 'hide') { active.hide(); active.show() }
    else active.gesture(action)
    active.draw(2161)
    assert.equal(active.body.dataset.pose, ({ tap: 'wave', lift: 'held', work: 'work-read', feedback: 'inspiration', reduce: 'rest', hide: 'rest' })[action])
    assert.equal(canvas.hidden, action !== 'feedback')
  }
  console.log('PASS gaze before one blink, brief entry cancellation, book finish, sleep, uninterrupted wake, immediate priority handoffs')
}

/** 传入播放器、画布及闲置轨；验证首尾、峰值抢占与回待机，无返回值。 */
async function verifyIdlePlayback(art, canvas, key = 'notebook') { // 同一仲裁链路覆盖翻本与打盹。
  const sleepy = key === 'sleepy' // 打盹沿用相同的中断与重启契约。
  const start = 6000 + (sleepy ? 46520 : 34560) // 生产静置6秒后的动作起点。
  const duration = sleepy ? 4000 : 3960 // 轨道单次总长。
  const peak = sleepy ? 27 : 49 // 打断时取动作峰值。
  const turn = start + peak * (sleepy ? 80 : 40) // 从动作帧钟推导峰值时刻。
  const scene = sceneFixture(art) // 自然播放不发送业务事件。
  scene.draw(0)
  for (const [time, pose, frame] of [[start - 1, 'gentle', 99], [start, key, 0],
    [start + duration - 1, key, sleepy ? 49 : 98], [start + duration, 'gentle', 0]]) {
    scene.draw(time)
    assert.equal(scene.body.dataset.pose, `ambient-${pose}`)
    assert.equal(canvas.dataset.frame, String(frame)); assert.equal(scene.mask[0], frame + 1)
  }
  const work = fixture() // 工作绿书独立画布与步进计时器，不复用闲置画布的遮罩。
  const writing = await work.load('renderer/pet/knowledge-writing.ts').loadWritingPose(work.root, () => {})
  for (const action of ['nearby', 'lift', 'reduce', 'hidden', 'inspiration', 'write']) {
    const active = sceneFixture(art, writing) // 各场景从同一翻页姿势出发。
    active.draw(0); active.draw(turn)
    assert.equal(active.body.dataset.pose, `ambient-${key}`); assert.equal(canvas.hidden, false)
    assert.equal(canvas.dataset.frame, String(peak)); assert.equal(active.mask[0], peak + 1)
    if (action === 'nearby') active.nearby({ x: 90, y: 77 })
    if (action === 'lift') active.gesture('lift')
    if (action === 'reduce') active.reduce()
    if (action === 'hidden') active.hide()
    if (action === 'inspiration') active.feedback('inspiration')
    if (action === 'write') {
      Object.assign(active.body.dataset, { workState: 'write', workDomain: 'knowledge' }); active.work()
    }
    active.draw(turn + 1)
    assert.equal(canvas.hidden, action !== 'inspiration', action)
    assert.equal(work.canvases[0].hidden, action !== 'write', action)
    if (action === 'write') {
      assert.equal(active.body.dataset.pose, 'knowledge-writing'); assert.equal(active.mask, writing.mask)
      assert.equal(active.mask[0], 1); work.advance(1800); assert.equal(active.mask[0], 24)
      active.body.dataset.workState = 'idle'; active.work(); active.draw(turn + 1801); work.advance(270)
    } else if (action === 'inspiration') {
      assert.equal(active.body.dataset.pose, 'inspiration'); assert.equal(active.mask[0], 1)
      active.draw(turn + 560); assert.equal(active.mask[0], 15)
    } else {
      assert.equal(active.body.dataset.pose, action === 'lift' ? 'held' : action === 'hidden' ? `ambient-${key}` : 'rest')
      if (action === 'lift') active.gesture('drop')
      if (action === 'reduce') active.reduce(false)
      if (action === 'hidden') active.show()
      if (action === 'nearby') active.nearby(null)
    }
    // 结束后先回交互站姿，6 秒从最后一次解除忙碌或指针靠近时算起。
    const end = turn + 2100 // 对慢帧统一取样，确保收书、落地和提示均结束。
    active.draw(end); assert.equal(active.body.dataset.pose, 'rest', action)
    assert.ok(canvas.hidden && work.canvases[0].hidden, action)
    const resume = (action === 'nearby' ? turn : action === 'write' ? turn + 1801 : end) + 6000
    active.draw(resume - 1); assert.equal(active.body.dataset.pose, 'rest', action)
    active.draw(resume); assert.equal(active.body.dataset.pose, 'ambient-gentle', action)
    assert.equal(canvas.dataset.frame, '0'); assert.equal(active.mask[0], 1)
  }
  writing.dispose()
  console.log(`PASS ${key} endpoints, pointer/lift/reduced/hidden/feedback/writing handoffs, current masks and idle restart`)
}

async function verify() {
  const book = fixture() // 独立翻页生命周期。
  let finished = 0 // 收书结束只通知一次。
  const writing = await book.load('renderer/pet/knowledge-writing.ts').loadWritingPose(book.root, () => finished++) // 当前源码的播放实例。
  const sprite = book.canvases[0] // 当前翻页画布。
  writing.show(false); book.advance(1800)
  assert.equal(sprite.dataset.frame, '23'); assert.equal(book.timers.size, 0)
  assert.equal(writing.mask[0], 24, 'held mask belongs to frame23')
  assert.equal(writing.finish(false), true)
  for (let frame = 5; frame >= 0; frame--) { assert.equal(sprite.dataset.frame, String(frame)); assert.equal(writing.mask[0], frame + 1); book.advance(45) }
  // 定时器与下一次场景绘制之间，末格仍须可见、可命中；由场景在同一帧换回站姿。
  assert.equal(finished, 1); assert.equal(sprite.hidden, false, 'book must stay visible until replacement paint')
  assert.equal(writing.mask[0], 1); assert.equal(book.timers.size, 0)
  assert.equal(writing.finish(false), false, 'completion must not start closing again')
  writing.hide(); assert.equal(sprite.hidden, true); assert.equal(writing.mask[0], 0)
  writing.show(true); assert.equal(sprite.dataset.frame, '23'); assert.equal(book.timers.size, 0)
  writing.finish(true); assert.equal(sprite.hidden, true); assert.equal(book.timers.size, 0)
  writing.show(false); book.advance(40); writing.finish(false); writing.hide(); book.advance(1000)
  assert.equal(finished, 1); assert.equal(book.timers.size, 0); assert.equal(writing.mask[0], 0)
  writing.show(false); writing.hide(); book.advance(1000); assert.equal(sprite.hidden, true)
  writing.show(false); book.advance(170); writing.finish(false)
  assert.equal(sprite.dataset.frame, '3', 'interrupted opening must not jump to frame 5')
  book.advance(90); writing.show(false)
  assert.equal(sprite.dataset.frame, '1', 'new batch resumes without jumping to standing')
  book.advance(55); assert.equal(sprite.dataset.frame, '2')
  writing.dispose(); assert.equal(book.timers.size, 0)
  assert.ok(sprite.draws.every(args => args.slice(4).join(',') === '0,0,210,360'), 'book uses original cells')

  const sign = fixture() // 独立举牌生命周期。
  const version = sign.load('renderer/pet/version-celebration.ts') // 时长与播放实现共用同一元数据。
  const celebration = await version.loadVersionCelebration(sign.root) // 举牌图层。
  const frames = [] // 模拟原生脚本观察的单调标记。
  for (let time = 0; time < version.versionDurationMs; time += 15) {
    const result = celebration.draw(time, 'v2026.1203.12345', false) // 逐格记录动态版本号。
    const frame = sign.body.dataset.versionFrame // 收牌时该标记应被移除。
    if (frame !== undefined && frames.at(-1) !== Number(frame)) frames.push(Number(frame))
    assert.equal(result.mask[0], Number(sign.canvases[0].dataset.frame) + 1)
    assert.ok(result.untilNext > 0)
  }
  assert.deepEqual(frames, Array.from({ length: 26 }, (_, i) => i + 1))
  const label = sign.root.children[1] // 文字框必须读取图集坐标。
  const { sign: area } = require('../src/renderer/pet/art/production/version-celebration/timing.json') // 成品格内文字留白。
  assert.equal(label.style.left, `${100 * area.x / 210}%`)
  assert.equal(label.style.top, `${100 * area.y / 360}%`)
  assert.equal(label.style.width, `${100 * area.width / 210}%`)
  assert.equal(label.style.height, `${100 * area.height / 360}%`)
  assert.equal(label.hidden, true); assert.equal(sign.body.dataset.versionFrame, undefined)
  for (let frame = 5; frame >= 0; frame--) {
    celebration.draw(version.versionDurationMs - 270 + (5 - frame) * 45, 'v1.2.3', false)
    assert.equal(sign.canvases[0].dataset.frame, String(frame)); assert.equal(label.hidden, true)
  }
  celebration.draw(version.versionDurationMs - 271, 'v7.14.36', false)
  assert.equal(sign.body.dataset.versionFrame, '26'); assert.equal(label.children[0].textContent, 'v7.14.36'); assert.equal(label.hidden, false)
  celebration.draw(0, 'v1.2.3', true); assert.equal(sign.body.dataset.versionFrame, '26'); assert.equal(label.children[0].textContent, 'v1.2.3')
  celebration.hide(); assert.equal(sign.body.dataset.versionFrame, undefined)
  celebration.draw(0, 'v2026.1203.12345', true)
  assert.ok(Number(label.children[0].style.transform.match(/scale\(([^)]+)\)/)[1]) * label.children[0].offsetWidth <= 56 + 1e-8)
  celebration.dispose()
  assert.ok(sign.canvases[0].draws.every(args => args.slice(4).join(',') === '0,0,210,360'), 'sign uses original cells')

  const reactions = fixture() // 四轨共用单画布，跨轨同格也必须重绘并更新命中。
  const reactionArt = await reactions.load('renderer/pet/ambient.ts').loadAmbient(reactions.root) // 直接执行生产加载器。
  const reactionCanvas = reactions.canvases[0] // 唯一的显示与命中来源。
  const timing = reactions.load('shared/pet-ambient.ts') // 时长与主进程使用同一契约。
  const tracks = { sleepy: Array(50).fill(80), requirement: Array(18).fill(40), inspiration: Array(24).fill(40), notebook: Array(99).fill(40), hairpin: Array(64).fill(40), peek: Array(98).fill(40), affection: Array(48).fill(50), dizzy: [...Array(5).fill(36), ...Array(25).fill(40), 36, 37, 37, 36, 37, 37] } // 独立预期，避免测试复述生产表。
  assert.equal(reactions.canvases.length, 1)
  assert.equal(timing.affectionDurationMs, 2400)
  assert.deepEqual(Array.from(timing.affectionFrameTimes), tracks.affection)
  assert.deepEqual(Array.from(timing.dizzyFrameTimes), tracks.dizzy)
  for (const [key, times] of Object.entries(tracks)) {
    assert.ok(reactionArt.supports(key))
    let elapsed = 0 // 累加真实边界，覆盖每格首尾与单次播放收尾。
    for (let index = 0; index < times.length; index++) {
      for (const offset of [0, times[index] - 1]) {
        const result = reactionArt.draw(key, elapsed + offset) // 真实绘制结果及下一次唤醒间隔。
        assert.equal(reactionCanvas.dataset.frame, String(index), `${key} at ${elapsed + offset}`)
        assert.equal(result.mask[0], index + 1)
        assert.ok(result.next > 0)
        assert.equal(result.index, index)
        assert.equal(result.next, times[index] - offset)
      }
      elapsed += times[index]
    }
    assert.equal(elapsed, key === 'dizzy' ? 1400 : times.length * times[0])
    reactionArt.draw(key, elapsed); assert.equal(reactionCanvas.dataset.frame, String(times.length - 1))
    reactionArt.draw(key, elapsed * 2); assert.equal(reactionCanvas.dataset.frame, String(times.length - 1), 'one-shot must not repeat')
    reactionArt.hide(); assert.equal(reactionCanvas.hidden, true)
    reactionArt.draw('gentle', 0); assert.equal(reactionCanvas.hidden, false); assert.equal(reactionCanvas.dataset.frame, '0')
  }
  assert.ok(reactionCanvas.draws.every(args => args[2] === 210 && args[3] === 360 && args.slice(4).join(',') === '0,0,210,360'))
  await verifyIdlePlayback(reactionArt, reactionCanvas)
  await verifyIdlePlayback(reactionArt, reactionCanvas, 'sleepy')
  verifySleepAndPointer(reactionArt, reactionCanvas)
  // 联验新反馈、单次收尾和中断；从原始成品表独立核对每帧星心与透明度。
  const stars = require('../src/renderer/pet/art/production/ambient/inspiration-star.json')
  for (const [key, peak, duration] of [['requirement', 9, 720], ['inspiration', 13, 960]]) {
    const feedbackScene = sceneFixture(reactionArt) // 每类反馈独立时钟。
    feedbackScene.draw(0); feedbackScene.feedback(key)
    feedbackScene.draw(-2); assert.equal(reactionCanvas.dataset.frame, '0'); assert.equal(reactionCanvas.hidden, false)
    feedbackScene.draw(peak * 40)
    assert.equal(feedbackScene.body.dataset.pose, key)
    assert.equal(reactionCanvas.dataset.frame, String(peak))
    assert.equal(feedbackScene.mask[0], peak + 1)
    if (key === 'inspiration') {
      for (const contact of [13, 14, 15, 16, 17, 18, 19, 20]) {
        feedbackScene.draw(contact * 40)
        const [x, y, opacity] = stars[contact] // 实际逐帧挂点。
        assert.equal(feedbackScene.spark.style.left, `${100 * x / 210}%`)
        assert.equal(feedbackScene.spark.style.top, `${100 * y / 360}%`)
        assert.equal(feedbackScene.spark.style.opacity, String(opacity))
      }
    } else assert.equal(feedbackScene.spark.style.opacity, '0')
    feedbackScene.draw(duration); assert.equal(reactionCanvas.hidden, true)
    assert.equal(feedbackScene.spark.style.opacity, '0'); assert.ok(feedbackScene.caption.textContent)
    feedbackScene.draw(1199); assert.equal(feedbackScene.body.dataset.feedback, key)
    feedbackScene.draw(1200); assert.equal(feedbackScene.body.dataset.feedback, undefined)
    assert.equal(feedbackScene.caption.textContent, '')
  }
  const burst = sceneFixture(reactionArt) // 650ms内合并，超过阈值或换类型才重新起手。
  burst.draw(0); burst.feedback('inspiration'); burst.draw(400); burst.feedback('inspiration'); burst.draw(560)
  assert.equal(reactionCanvas.dataset.frame, '14')
  burst.draw(1000); assert.equal(reactionCanvas.hidden, true)
  burst.draw(1500); assert.equal(burst.body.dataset.feedback, 'inspiration')
  burst.draw(1600); assert.equal(burst.body.dataset.feedback, undefined)
  burst.feedback('requirement'); burst.draw(1900); burst.feedback('inspiration'); burst.draw(1900)
  assert.equal(reactionCanvas.dataset.frame, '0')
  burst.draw(2600); burst.feedback('inspiration'); burst.draw(2600); assert.equal(reactionCanvas.dataset.frame, '0')
  for (const interrupt of ['lift', 'work', 'reduce', 'hide']) {
    const interrupted = sceneFixture(reactionArt) // 抢占后不得在原动作中途恢复星星或图集。
    interrupted.draw(0); interrupted.feedback('inspiration'); interrupted.draw(560)
    if (interrupt === 'lift') interrupted.gesture('lift')
    if (interrupt === 'work') { interrupted.body.dataset.workState = 'read'; interrupted.work() }
    if (interrupt === 'reduce') interrupted.reduce()
    if (interrupt === 'hide') interrupted.hide()
    interrupted.draw(561); assert.equal(reactionCanvas.hidden, true)
    assert.equal(interrupted.spark.style.opacity, '0')
    if (interrupt === 'lift') { assert.equal(interrupted.body.dataset.pose, 'held'); interrupted.gesture('drop') }
    if (interrupt === 'work') { assert.equal(interrupted.body.dataset.pose, 'work-read'); interrupted.body.dataset.workState = 'idle'; interrupted.work() }
    interrupted.reduced.matches = false; interrupted.document.hidden = false
    interrupted.feedback('inspiration'); interrupted.draw(610); assert.equal(reactionCanvas.hidden, true)
    interrupted.draw(1100)
    assert.equal(reactionCanvas.hidden, true)
  }
  const missingFeedback = sceneFixture({ supports: () => false, hide() {} }) // 缺图时仍可显示提示并安全回退。
  missingFeedback.draw(0); missingFeedback.feedback('inspiration'); missingFeedback.draw(560)
  assert.equal(missingFeedback.spark.style.opacity, '0'); assert.equal(missingFeedback.body.dataset.pose, 'inspiration')
  const reducedFeedback = sceneFixture(reactionArt) // 无动态偏好时提示仍完整显示，但星层和图集保持关闭。
  reducedFeedback.reduce(); reducedFeedback.draw(0); reducedFeedback.feedback('inspiration'); reducedFeedback.draw(560)
  assert.equal(reactionCanvas.hidden, true); assert.equal(reducedFeedback.spark.style.opacity, '0')
  assert.equal(reducedFeedback.caption.textContent, '接住灵感了')
  reducedFeedback.draw(1200); assert.equal(reducedFeedback.caption.textContent, '')
  const invalidStar = fixture(['star']) // 非24项或越界透明度均不进入星层。
  const starless = await invalidStar.load('renderer/pet/ambient.ts').loadAmbient(invalidStar.root)
  assert.equal(starless.draw('inspiration', 560).star, undefined); assert.equal(invalidStar.errors.length, 1); starless.dispose()
  console.log('PASS feedback peaks/star coordinates/1200ms caption/burst/restart/one-shot/drag/work/reduced/hidden/fallback')
  const scene = sceneFixture(reactionArt) // 联验真实scene仲裁与真实ambient绘制器。
  scene.draw(0); scene.gesture('dizzy'); scene.draw(-2)
  assert.equal(scene.body.dataset.pose, 'dizzy', 'early RAF timestamp must still start the dizzy track')
  assert.equal(reactionCanvas.dataset.frame, '0'); scene.draw(580)
  assert.equal(scene.body.dataset.pose, 'dizzy'); assert.equal(reactionCanvas.dataset.frame, '15')
  assert.equal(scene.mask[0], 16); assert.equal(scene.flourishHidden, false); assert.ok(scene.writingHides > 0)
  assert.equal(scene.body.dataset.blink, 'closed')
  scene.draw(1400); assert.equal(scene.body.dataset.pose, 'rest'); assert.equal(reactionCanvas.hidden, true); assert.equal(scene.flourishHidden, true)
  scene.draw(16000); scene.gesture('dizzy'); scene.draw(16580); scene.gesture('lift'); scene.draw(16581)
  assert.equal(scene.body.dataset.pose, 'held'); assert.equal(reactionCanvas.hidden, true)
  scene.gesture('drop'); scene.draw(17000)
  scene.draw(32000); scene.gesture('dizzy'); scene.draw(32580)
  scene.body.dataset.workState = 'read'; scene.work(); scene.draw(32581)
  assert.equal(scene.body.dataset.pose, 'work-read'); assert.equal(reactionCanvas.hidden, true)
  scene.body.dataset.workState = 'idle'; scene.draw(34000); scene.ambient('affection'); scene.draw(35200)
  assert.equal(scene.body.dataset.pose, 'ambient-affection'); assert.equal(reactionCanvas.dataset.frame, '24')
  scene.draw(36400); assert.equal(reactionCanvas.dataset.frame, '47', 'late host phase must hold last affection cell')
  scene.ambient('rest'); scene.draw(36401); assert.equal(reactionCanvas.hidden, true)
  scene.draw(48000); scene.gesture('dizzy'); scene.draw(48580); scene.reduce(); scene.draw(48581)
  assert.equal(scene.body.dataset.pose, 'rest'); assert.equal(reactionCanvas.hidden, true); assert.equal(scene.flourishHidden, true)
  scene.reduced.matches = false; scene.draw(64000); scene.gesture('dizzy'); scene.draw(64580); scene.hide()
  assert.equal(reactionCanvas.hidden, true); assert.equal(scene.mask, undefined)
  const fallbackScene = sceneFixture({ supports: () => false, hide() {} }) // 缺图仍保留晕眩状态与星星，但显示H3站姿。
  fallbackScene.draw(0); fallbackScene.gesture('dizzy'); fallbackScene.draw(580)
  assert.equal(fallbackScene.body.dataset.pose, 'dizzy'); assert.equal(fallbackScene.flourishHidden, false)
  fallbackScene.draw(1400); assert.equal(fallbackScene.body.dataset.pose, 'rest')
  console.log('PASS real scene: dizzy peak/current mask/stars/end; hold/work/reduced/hidden interruption; affection return; missing atlas fallback')
  reactionArt.dispose()
  for (const key of ['sleepy', 'requirement', 'inspiration', 'notebook', 'hairpin', 'peek', 'affection', 'dizzy', ...['sleepy-atlas.webp', 'requirement-atlas.webp', 'inspiration-atlas.webp', 'notebook-atlas.webp', 'hairpin-atlas.webp', 'peek-atlas.webp', 'affection.webp', 'dizzy-atlas.webp'].map(name => 'layout:' + name)]) {
    const missing = fixture([key]) // 缺失与布局错误均只禁用当前轨。
    const art = await missing.load('renderer/pet/ambient.ts').loadAmbient(missing.root) // 模拟生产解码失败。
    assert.equal(art.supports(key.startsWith('layout:') ? key.slice(7).split(/[-.]/)[0] : key), false)
    assert.equal(missing.errors.length, 1)
    assert.equal(art.supports('gentle'), true)
    art.draw('gentle', 0); assert.equal(missing.canvases[0].dataset.frame, '0')
    if (key.includes('sleepy')) {
      const fallback = sceneFixture(art) // 缺图或布局错误时由真实scene沿用gentle回退。
      fallback.draw(0)
      for (const elapsed of [46520, 46520 + 27 * 80, 50519, 50520]) {
        fallback.draw(6000 + elapsed)
        assert.equal(fallback.body.dataset.pose, 'ambient-gentle')
        const frame = elapsed < 50520 ? Math.floor((elapsed - 46520) / 40) % 100 : 0 // 原呼吸帧钟。
        assert.equal(missing.canvases[0].dataset.frame, String(frame))
        assert.equal(fallback.mask[0], frame + 1)
      }
      fallback.ambient('sleep'); fallback.draw(6000 + 50520 + 2160)
      assert.equal(fallback.body.dataset.pose, 'ambient-gentle'); assert.equal(fallback.mask[0], 55)
    }
    art.dispose()
  }
  console.log('PASS H3 sleepy/requirement/inspiration/notebook/hairpin/peek/affection/dizzy: every boundary/current mask/1:1 cells/one-shot/single canvas/missing and invalid atlas fallback')

  const idle = fixture() // 独立蹲姿与搓地时钟。
  const ambient = await idle.load('renderer/pet/ambient.ts').loadAmbient(idle.root) // 生产绘制入口。
  const canvas = idle.canvases[0] // 当前格与命中均从此读取。
  let pickupTime = 0 // 依实际整数帧长推进，验证920ms精确进入搓地。
  for (let frame = 0; frame < 19; frame++) { const result = ambient.draw('settle', pickupTime); assert.equal(canvas.dataset.frame, String(frame)); assert.equal(result.mask[0], frame + 1); pickupTime += frame < 8 ? 49 : 48 }
  assert.equal(pickupTime, 920)
  for (let loop = 0; loop < 12; loop++) for (let frame = 0; frame < 18; frame++) { ambient.draw('twig', loop * 900 + frame * 50); assert.equal(canvas.dataset.frame, String(frame)) }
  assert.equal(ambient.draw('twig', 10800).next, 280); assert.equal(canvas.dataset.frame, '0')
  assert.equal(ambient.draw('twig', 11079).next, 1); assert.equal(canvas.dataset.frame, '0')
  for (let frame = 19; frame >= 0; frame--) {
    const result = ambient.draw('twig', 11080 + (19 - frame) * 46 + .001) // 920ms起身20格，每格46ms。
    assert.equal(canvas.dataset.frame, String(frame)); assert.equal(result.mask[0], frame + 1); assert.ok(result.next > 0)
  }
  assert.ok(canvas.draws.every(args => args.slice(4).join(',') === '0,0,210,360'), 'crouch and rub use original cells')
  ambient.hide(); assert.equal(canvas.hidden, true); ambient.dispose()
  console.log('PASS H3 1:1 cells/current masks; book hold/reduced/close/cancel/restart; monotonic version marker/sign bounds/close; 12 rub loops/pause/reverse rise')
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
