// node scripts/verify-pet-stroll.cjs --pure：内存转译真实主进程，虚拟时钟验证步幅与转身。
if (process.argv.includes('--pure')) {
  const assert = require('node:assert/strict') // 验证真实散步控制器的事件与位移。
  const fs = require('node:fs') // 只读取本次源码。
  const ts = require('typescript') // 不写dist的内存转译器。
  const vm = require('node:vm') // 注入虚拟Electron和单调时钟。
  let now = 0 // 测试驱动的毫秒时钟。
  const events = [] // 保留主进程实际发送的步态事件。
  const bounds = { x: 500, y: 100, width: 180, height: 220 } // 窗口原生DIP边界。
  const random = Object.create(Math) // 保留数学函数，仅固定方向与周期选择。
  random.random = () => 0
  /** 在隔离容器中加载指定源码，依赖由调用方提供；返回CommonJS导出。 */
  function loadSource(file, dependencies = require) {
    const exports = {} // 当前模块独立的导出对象。
    const source = ts.transpileModule(fs.readFileSync(require.resolve(file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText // 只转译指定文件。
    vm.runInNewContext(source, { exports, require: dependencies, performance: { now: () => now }, Math: random, process })
    return exports
  }
  const shared = loadSource('../src/shared/pet-ambient.ts') // 使用与生产相同的共享时钟。
  // 仅运行步态控制器，不启动 Electron 或初始化托盘语言服务。
  const { DesktopPet } = loadSource('../src/main/desktop-pet.ts', name => {
    if (name === '../shared/pet-ambient') return shared
    if (['electron', '../shared/pet-input', './language'].includes(name)) return {}
    return require(name)
  })
  const pet = Object.create(DesktopPet.prototype) // 跳过磁盘偏好和托盘构造，仅运行散步链路。
  const win = { isDestroyed: () => false, setPosition: (x, y) => Object.assign(bounds, { x, y }), webContents: { send: (channel, event) => events.push({ channel, ...event, x: bounds.x, now }) } } // 可观测窗口替身。
  Object.assign(pet, { dock: { x: 500, y: 100 }, stroll: true, nextWalkAt: 0, window: win, clampDock: point => point })
  /** 将虚拟时钟推进到指定毫秒，并调用真实附近散步控制器。 */
  const at = time => { now = time; pet.strollNearby(win, bounds); return events.at(-1) }
  assert.equal(at(0).turn, 0)
  assert.equal(at(279).x, 500)
  assert.equal(at(280).turn, undefined)
  assert.equal(at(322).x, 498)
  assert.equal(events.at(-1).phase, 1 / 24)
  assert.equal(at(1280).x, 452)
  assert.equal(events.at(-1).turn, 1)
  assert.equal(at(1559).active, true)
  assert.equal(at(1560).active, false)
  assert.equal(bounds.x, 452)
  assert.equal(pet.walk, undefined)
  assert.ok(events.every(event => event.channel === 'pet:walk' && Math.abs(event.x - 500) <= 64))
  assert.ok(events.filter(event => event.turn !== undefined).every(event => event.x === 500 || event.x === 452))
  // 用户按住等高优先级中断立即停步，不等待自然收步结束。
  pet.nextWalkAt = now
  at(1561)
  pet.pauseWalk()
  assert.equal(events.at(-1).active, false)
  assert.equal(pet.walk, undefined)
  // 同一个控制器向右启动，必须复用右侧步态并完整收步。
  random.random = () => .75
  pet.nextWalkAt = now
  assert.equal(at(2000).direction, 1)
  assert.equal(at(2322).x, 454)
  assert.equal(at(3280).x, 500)
  assert.equal(events.at(-1).turn, undefined)
  assert.equal(at(4280).x, 548)
  assert.equal(at(4560).active, false)
  assert.equal(bounds.x, 548)
  console.log('PASS real stroll controller: 48 DIP cycle, 2 DIP/frame, 280ms turns, full-cycle stop and interruption')
} else {
// pnpm build && pnpm exec electron scripts/verify-pet-stroll.cjs (requires desktop session)
const { app, screen, BrowserWindow, Tray } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-pet-stroll-'))
app.setPath('userData', profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
// Retain the actual native menu so this test can exercise the application's checkbox callbacks.
let trayMenu
const originalSetMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (menu) { trayMenu = menu; return originalSetMenu.call(this, menu) }
require(path.join(__dirname, '../dist/main/main.js'))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(name, check, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await wait(30)
  }
  throw Error('Timed out: ' + name)
}
function toggle(label) {
  const item = trayMenu.items.find(it => it.label === label)
  assert.ok(item?.enabled, label)
  item.click(undefined, undefined, {})
}
const page = name => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(name + '.html'))
async function verify() {
  await app.whenReady()
  const main = await until('main', () => page('index'))
  await main.webContents.executeJavaScript('desktopApi.pet.set(true)')
  const pet = await until('pet', () => page('pet'))
  const js = script => pet.webContents.executeJavaScript(script)
  await until('standing', () => js(`document.body.dataset.rig==='stand' && document.body.dataset.petInput==='ready'`))
  const anchor = pet.getBounds()
  await js(`window.seen = new Set(); new MutationObserver(() => {seen.add(document.body.dataset.blink); seen.add(document.body.dataset.pose)}).observe(document.body,{attributes:true}); true`)
  assert.equal(trayMenu.items.find(it => it.label === '附近散步').checked, false)
  await until('half and closed lids', () => js(`seen.has('half') && seen.has('closed')`), 15000)
  assert.deepEqual(pet.getBounds(), anchor)
  if (process.env.FISHBONE_PET_PREVIEW) fs.writeFileSync(process.env.FISHBONE_PET_PREVIEW, (await pet.webContents.capturePage()).toPNG())
  // 观察实际绘制的起步与行走，侧视图在任何眨眼状态下均不能叠加正脸眼层。
  await js(`window.walkTrace=[]; addEventListener('pet-painted', () => {
    const { pose, actionFrame } = document.body.dataset
    if (pose !== 'walk' && pose !== 'glance') return
    const overlay = ['standingEyes','standingOpen','standingHalf','standingClosed','standingSurprise'].some(name =>
      document.querySelector('[data-layer='+name+']:not([hidden])'))
    walkTrace.push({ pose, frame: Number(actionFrame), overlay })
  }); true`)
  toggle('附近散步')
  const prefs = () => JSON.parse(fs.readFileSync(path.join(profile, 'desktop-pet.json'), 'utf8'))
  assert.equal(prefs().stroll, true)
  await until('walk with native movement', async () => pet.getBounds().x !== anchor.x && await js(`seen.has('walk') && seen.has('glance')`), 24000).catch(async error => {
    console.error('Walk diagnostics', { anchor, bounds: pet.getBounds(), prefs: prefs(), cursor: screen.getCursorScreenPoint(), states: await js(`({seen:[...seen], walk:typeof fishbonePet.onWalk, visibility:document.visibilityState, pose:document.body.dataset.pose})`) })
    throw error
  })
  const before = pet.getBounds(); assert.ok(Math.abs(before.x - anchor.x) <= 64)
  const samples = await js('walkTrace') // 只检查本次自然起步，不依赖截图时刻。
  const left = before.x < anchor.x // 按窗口的真实移动方向判定应出现的图集行。
  assert.ok(samples.some(sample => sample.pose === 'glance') && samples.some(sample => sample.pose === 'walk'))
  for (const { pose, frame, overlay } of samples) {
    const start = pose === 'glance' ? (left ? 107 : 115) : (left ? 0 : 24) // 转身或行走的第一格。
    assert.ok(!overlay && frame >= start && frame < start + (pose === 'glance' ? 8 : 24), JSON.stringify(samples))
  }
  const send = (type, x, y) => pet.webContents.sendInputEvent({ type, x, y, globalX: pet.getBounds().x+x, globalY: pet.getBounds().y+y, button: 'left', clickCount: 1 })
  send('mouseMove', 90, 92); await wait(80); send('mouseDown', 90, 92); await wait(80)
  const held = pet.getBounds(); await wait(500); assert.deepEqual(pet.getBounds(), held)
  send('mouseUp', 90, 92)
  assert.deepEqual(prefs().position, { x:anchor.x, y:anchor.y })
  toggle('跟随鼠标'); assert.equal(prefs().follow,true); assert.equal(prefs().stroll,false)
  await main.webContents.executeJavaScript('desktopApi.pet.set(false)')
  console.log('PASS standing, blinking, opt-in stroll, glance, real travel, pause on press, saved anchor and exclusive follow mode', { anchor, before, display:screen.getPrimaryDisplay().id })
}
verify().then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)})

}
