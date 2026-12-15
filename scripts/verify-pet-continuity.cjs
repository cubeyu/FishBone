// 隔离客户端中用生产 IPC 控制动作顺序，观察绘制之间的 DOM 交接，不改用户偏好。
const { app, BrowserWindow, screen } = require('electron') // 原生窗口和鼠标采样。
const assert = require('node:assert/strict') // 验收断言。
const fs = require('node:fs'), os = require('node:os'), path = require('node:path') // 临时配置和可选截图。
const { AmbientClock, walkMotionAt, walkCycleDip } = require('../dist/shared/pet-ambient.js') // 复用构建后的真实步态时钟。
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-continuity-')) // 本次独立配置。
const output = process.env.FISHBONE_CONTINUITY_CAPTURE // 仅在指定目录时导出窗口截图。
const checkNotebook = process.argv.includes('--notebook') // 可选等待真实闲置序列，日常快速验收不增加等待。
if (checkNotebook) {
  // 仅隔离翻本测试冻结宿主时钟，避免55秒起的撒娇抢占随机排到末尾的翻本；渲染时钟正常推进。
  for (const name of ['sample', 'reset']) {
    const original = AmbientClock.prototype[name] // 保留生产阶段逻辑，仅将传入时间固定为零。
    AmbientClock.prototype[name] = function(_now, ...args) { return original.call(this, 0, ...args) }
  }
}
if (output) fs.mkdirSync(output, { recursive: true })
app.setPath('userData', profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
require('../dist/main/main.js')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms)) // 让出主进程等待渲染。
/** 等到指定条件满足，返回第一个真值；超时指出未完成的动作。 */
async function until(label, read, timeoutMs = 10000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs // 长闲置等待可降低轮询频率，短动作仍逐帧采样。
  do {
    const value = await read() // 本轮实测值。
    if (value) return value
    await wait(intervalMs)
  } while (Date.now() < deadline)
  throw Error('Timeout: ' + label)
}

/** 在页面中记录每次图层变更后的最终状态，避免只在 pet-painted 之后采样而遗漏交接空档。 */
function observe() {
  const layers = [...document.querySelectorAll('main canvas, [data-layer=standing]')] // 只计全身层，眼皮和文字不计。
  const ambient = document.querySelector('canvas[data-layer=ambient]') // 闲置与反馈共用画布，须在切换时读取格号。
  const stats = window.continuity = { checks: 0, errors: [], poses: [], steps: [], waveStarts: [] } // 仅此测试窗口可见。
  function sample() {
    const { pose, actionFrame } = document.body.dataset // 场景最终提交的姿势。
    const visible = layers.filter(layer => !layer.hidden) // 可见角色不能为零或重复。
    stats.checks++
    if (stats.poses.at(-1) !== pose) {
      if (pose === 'wave') stats.waveStarts.push([Number(document.body.dataset.waveFrame), document.body.dataset.blink])
      if (pose === 'ambient-gentle') stats.idleStart = Number(ambient.dataset.frame)
      stats.poses.push(pose)
    }
    if (pose === 'ambient-notebook') stats.notebookFrame = Number(ambient.dataset.frame)
    if (visible.length !== 1) stats.errors.push({ pose, bodies: visible.map(layer => layer.dataset.layer || layer.className) })
    if (pose === 'walk' || pose === 'glance') {
      if (document.querySelector('.layers img:not([hidden])')) stats.errors.push({ pose, extraEyes: true })
      if (stats.steps.at(-1) !== Number(actionFrame)) stats.steps.push(Number(actionFrame))
    }
  }
  new MutationObserver(sample).observe(document.body, { subtree: true, attributes: true,
    attributeFilter: ['hidden', 'data-pose', 'data-frame', 'data-action-frame'] })
  sample()
}

/** 让同一个真实桌宠连续切换动作，验证自然结束及高优先级打断。 */
async function verify() {
  await app.whenReady()
  const page = name => until(name, () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(`/${name}.html`))) // 按页面定位窗口。
  const main = await page('index') // 只使用隔离配置的设置入口。
  screen.getCursorScreenPoint = () => ({ x: -100000, y: -100000 }) // 排除本机移动鼠标造成的随机中断。
  await main.webContents.executeJavaScript('desktopApi.pet.set(true)')
  const pet = await page('pet'), wc = pet.webContents // 同一个窗口贯穿全场。
  const js = source => wc.executeJavaScript(source) // 在产品页面读取或发送测试事件。
  const pose = name => until(name, () => js(`document.body.dataset.pose === '${name}'`)) // 等待实际绘制。
  const gesture = detail => js(`dispatchEvent(new CustomEvent('pet-gesture',{detail:'${detail}'}))`) // 复用交互事件入口。
  const tapHead = () => js(`dispatchEvent(new CustomEvent('pet-gesture',{detail:'tap'})); dispatchEvent(new Event('pet-head-tap'))`) // 与真实点头部的事件顺序一致。
  const work = state => js(`document.body.dataset.workDomain='knowledge'; document.body.dataset.workState='${state}'; dispatchEvent(new Event('pet-work-state'))`) // 只模拟工作通知，不写入知识库。
  const shot = async name => { // 可选导出实际窗口，保持原生分辨率和透明边缘。
    if (output) fs.writeFileSync(path.join(output, name + '.png'), (await wc.capturePage()).toPNG())
  }
  await until('ready', () => js(`document.body.dataset.pose==='rest' && document.body.dataset.petInput==='ready'`))
  assert.equal(await js(`matchMedia('(prefers-reduced-motion:reduce)').matches`), false, 'requires normal motion')
  await js(`(${observe.toString()})()`)
  await shot('standing')
  await work('write'); await pose('knowledge-writing')
  const book = `Number(document.querySelector('.knowledge-writing').dataset.frame)` // 记录工作图集实际页码。
  await until('open book', () => js(`${book} === 23`))
  wc.send('pet:feedback', 'requirement')
  await until('caption', () => js(`document.body.dataset.feedback === 'requirement'`))
  await wait(100)
  const pageAfterSave = await js(book) // 保存提示与持续翻书可共存，不得重播抬手。
  await shot('book'); await work('idle'); await pose('rest')
  await until('caption ends', () => js(`!document.body.dataset.feedback`))
  // 收书与落地都要先让手回到身侧，再从第零格开始挥手，不能消耗被遮挡的起手时间。
  await work('write'); await until('second book', () => js(`document.body.dataset.pose==='knowledge-writing' && ${book} >= 6`))
  await work('idle'); await until('book closing', () => js(`${book} >= 2 && ${book} <= 5`))
  await tapHead(); await pose('wave'); await pose('rest')
  wc.send('pet:version-created', { id: 'interrupted', version: 'v1.2.3' })
  await pose('version-celebration'); await wait(420); await gesture('lift'); await pose('held')
  await wait(200); await shot('held'); await gesture('drop'); await pose('settle')
  await tapHead(); await pose('wave'); await pose('rest')
  wc.send('pet:version-created', { id: 'complete', version: 'v1.2.4' })
  await until('sign', () => js(`document.body.dataset.versionFrame === '26'`))
  await wait(250); await shot('sign'); await pose('rest')
  const anchor = pet.getBounds() // 原生窗口原点，向屏幕内走一个周期再返回。
  const area = screen.getDisplayMatching(anchor).workArea // 依据显示器工作区选择第一步方向。
  const first = anchor.x < area.x + area.width / 2 ? 1 : -1 // 避免从边缘走出屏幕。
  for (const direction of [first, -first]) {
    const from = pet.getBounds().x, start = performance.now() // 本次起点及单调时钟。
    const poseCount = await js('continuity.steps.length=0; continuity.poses.length') // 此轮之前的姿势数。
    for (;;) {
      const motion = walkMotionAt(performance.now() - start, walkCycleDip) // 转身原地，位移和相位同拍。
      pet.setPosition(from + direction * motion.travel, anchor.y)
      wc.send('pet:walk', { direction, phase: motion.phase, turn: motion.turn, active: !motion.done })
      if (motion.done) break
      await wait(24)
    }
    await pose('rest')
    assert.deepEqual(await js(`continuity.poses.slice(${poseCount})`), ['glance', 'walk', 'glance', 'rest'], 'unexpected mid-stride return')
    const steps = await js('continuity.steps') // 分别检查正转、迈步、逆转，不依赖每次采样都命中。
    const turn = direction < 0 ? 107 : 115, walk = direction < 0 ? 0 : 24 // 对应左右独立的转身与侧面格。
    const indices = [...Array(8).keys()].map(i => turn + i) // 转身格的正确先后顺序。
    const expected = [...indices, ...Array.from({ length: 24 }, (_, i) => walk + i), ...indices.reverse()] // 收步镜头倒播。
    let cursor = -1 // 按顺序消费，允许慢机器漏格，不允许错方向或中途回正。
    for (const frame of steps) {
      cursor = expected.indexOf(frame, cursor + 1)
      assert.ok(cursor >= 0, `unexpected walk order: ${steps}`)
    }
    assert.ok(steps.length >= 32 && steps[0] >= turn && steps.at(-1) >= turn, `incomplete turns: ${steps}`)
    assert.equal(pet.getBounds().x, from + direction * walkCycleDip)
  }
  await tapHead(); await pose('wave')
  const palm = () => js(`Number(document.body.dataset.waveFrame ?? -1)`) // 以实际手掌格为准，不凭截图延时猜测姿势。
  await until('raised palm', async () => {
    const frame = await palm() // 取样必须落在挥手中段。
    return frame >= 16 && frame <= 25
  })
  const waveShot = shot('wave') // 立即核对截图请求时的实际格号，不把等待编码的耗时算成动作时间。
  const captured = await palm()
  await waveShot
  assert.ok(captured >= 16 && captured <= 30, `missed raised palm: ${captured}`)
  await pose('rest')
  for (const kind of ['requirement', 'inspiration']) {
    wc.send('pet:feedback', kind)
    await pose(kind); await wait(kind === 'requirement' ? 360 : 560); await shot(kind); await pose('rest')
  }
  await gesture('dizzy'); await pose('dizzy'); await wait(600); await shot('dizzy'); await pose('rest')
  await pose('ambient-gentle'); await shot('idle')
  if (checkNotebook) {
    // 翻本可能随机排在第三项；保留6秒进入待机、每项原等待和前两项动作的完整余量。
    await until('idle notebook in random order', () => js(`document.body.dataset.pose === 'ambient-notebook'`), 75000, 100)
    await until('turning page', () => js('continuity.notebookFrame >= 47 && continuity.notebookFrame <= 50'))
    const pageShot = shot('notebook') // 输入与截图同轮派发；异步读回不能拖延翻页中的点击。
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) {
      wc.sendInputEvent({ type, x: 90, y: 77, globalX: anchor.x + 90, globalY: anchor.y + 77, button: 'left', clickCount: 1 })
    }
    await pageShot
    await pose('wave')
    const interrupted = await js('continuity.notebookFrame') // 最后一帧必须仍在翻页，不能将播完后的普通点击当作打断。
    assert.ok(interrupted >= 47 && interrupted <= 56, `missed page turn: ${interrupted}`)
    await until('notebook to raised palm', () => js('Number(document.body.dataset.waveFrame) >= 16'))
    await shot('notebook-wave'); await pose('rest'); await pose('ambient-gentle')
    assert.deepEqual(await js('continuity.poses.slice(-4)'), ['ambient-notebook', 'wave', 'rest', 'ambient-gentle'])
    assert.equal(await js('continuity.idleStart'), 0, 'interrupted notebook must restart at gentle frame 0')
    console.log('PASS native tap interrupts notebook at frame', interrupted, 'and returns to gentle frame 0')
  }
  assert.deepEqual(pet.getBounds(), anchor)
  const stats = await js('continuity') // 特别检查最后一次绘制之前的中间任务。
  console.log({ checks: stats.checks, poses: stats.poses, errors: stats.errors, waveStarts: stats.waveStarts, pageAfterSave })
  assert.deepEqual(stats.errors, [], 'every handoff must retain exactly one visible body')
  assert.equal(pageAfterSave, 23, 'saving while writing must not reopen the book')
  assert.deepEqual(stats.waveStarts, Array(checkNotebook ? 4 : 3).fill([0, 'half']), 'each head tap must start together with the first palm frame')
  await main.webContents.executeJavaScript('desktopApi.pet.set(false)')
  console.log('PASS native handoffs, uninterrupted reading, both walk directions and return to idle')
}
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
