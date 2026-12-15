// 仅内存转译源码和隔离 Chromium；不构建、不读取用户配置、不连接真实客户端。
const assert = require('node:assert/strict') // 验收断言。
const fs = require('node:fs') // 只读源码。
const path = require('node:path') // 模块定位。
const vm = require('node:vm') // 隔离主进程。
const ts = require('typescript') // 复用现有转译器，不写 dist。
const root = path.resolve(__dirname, '..') // 工程根目录。
/** 从项目相对路径获取内存 CommonJS，返回源码字符串。 */
function source(file) {
  return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
}
/** 隔离装载宿主类；imports 替换 Electron 和文件写入，不接触用户状态。 */
function load(file, imports = {}) {
  const exports = {} // 本次模块的独立导出。
  vm.runInNewContext(source(file), { exports, require: name => imports[name] ?? require(name),
    process, console, __dirname: path.dirname(path.join(root, file)), performance, setTimeout, clearTimeout })
  return exports
}
/** 校验词表完整性与插值一致性，避免漏译或把参数名显示给用户。 */
function catalog() {
  for (const [key, pair] of Object.entries(load('src/renderer/messages/companions.ts').companionMessages)) {
    assert.equal(pair.length, 2, key); assert.ok(pair.every(text => text.trim()), key)
    assert.deepEqual(pair[0].match(/\{\w+\}/g)?.sort() ?? [], pair[1].match(/\{\w+\}/g)?.sort() ?? [], key)
  }
}
/** 无浏览器的最小节点模型；只模拟入口显式使用的操作，不提供全局文字替换。 */
class UnitNode {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; this.events = {}; this.textContent = ''; this.value = ''; this.scrollHeight = 100 }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  setAttribute(key, value) { this[key] = value }
  addEventListener(key, listener) { this.events[key] = listener }
  all() { return this.children.flatMap(node => [node, ...node.all()]) }
  querySelector(selector) { return this.all().find(node => selector.startsWith('.') ? node.className?.split(' ').includes(selector.slice(1)) : node.tag === selector) ?? null }
  getBoundingClientRect() { return { height: 300 } }
}
/** 构造无 Electron 的源码模块环境，注入合成桥、DOM 和计时器并返回可控上下文。 */
function unitContext(nodes, api = {}) {
  let notify, revision = 0, serial = 0 // 当前隔离快照、版本和计时句柄。
  const listeners = new Map(), timers = new Map(), intervals = new Map() // 页面监听及可控时钟。
  const document = { documentElement: new UnitNode('html'), body: new UnitNode('body'),
    getElementById: id => nodes[id], createElement: tag => new UnitNode(tag), querySelector: selector => nodes[selector] ?? nodes.app?.querySelector(selector) } // 仅合成节点。
  const window = { ...api, fishboneLanguage: { read: () => ({ locale: 'en', preference: 'en', revision }),
    onChange: listener => { notify = listener; return () => { notify = undefined } } },
    addEventListener: (key, listener) => listeners.set(key, listener), dispatchEvent() {},
    requestAnimationFrame: () => ++serial, cancelAnimationFrame() {},
    setTimeout: (fn, delay) => { timers.set(++serial, { fn, delay }); return serial }, clearTimeout: id => timers.delete(id),
    setInterval: fn => { intervals.set(++serial, fn); return serial }, clearInterval: id => intervals.delete(id) } // 不接触真实时钟。
  const cache = new Map() // 每个场景的模块缓存。
  const context = vm.createContext({ window, document, console, process,
    setTimeout: window.setTimeout, clearTimeout: window.clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} }, Event: class { constructor(type) { this.type = type } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail } } }) // 普通入口运行所需的隔离环境。
  function module(file) {
    if (cache.has(file)) return cache.get(file)
    const exports = {} // 模块独立导出。
    cache.set(file, exports)
    const wrapper = vm.runInContext(`(function(exports, require) { ${source(file)}\n})`, context) // 不产生构建产物。
    wrapper(exports, name => name.startsWith('.') ? module(path.posix.normalize(path.posix.join(path.posix.dirname(file), name)) + '.ts') : require(name))
    return exports
  }
  return { module, window, document, timers, intervals, listeners,
    change: locale => notify({ locale, preference: locale, revision: ++revision }) }
}
/** 排空合成 IPC 微任务；不推进计时器、不读取真实时间。 */
async function settle() { for (let index = 0; index < 8; index++) await Promise.resolve() }
async function units() {
  const app = new UnitNode('div'), calls = [] // 隔离收录根和审批记录。
  const row = { id: 'unit', action: 'capture', kind: 'requirement', title: '用户标题', summary: '用户原文', projectName: '项目活动' } // 合成用户内容不参与翻译。
  const state = { pending: [row], theme: 'light', autoConfirm: { enabled: true, seconds: 5 } } // 合成初始卡。
  const capture = unitContext({ app }, { fishboneCapture: { get: async () => state, onState() {}, resize() {},
    approve: async (id, patch) => { calls.push({ id, patch }); return { ok: true } } } }) // 审批不写磁盘。
  capture.module('src/renderer/capture/main.ts'); await settle()
  assert.equal(capture.document.title, 'FishBone Capture Confirmation')
  const input = app.querySelector('textarea'), button = app.querySelector('.primary') // 后续确认同一节点仍在。
  assert.equal(button.textContent, 'Confirm capture')
  input.value = '编辑草稿'; input.events.input(); input.events.focus()
  const handles = [...capture.intervals.keys()] // 切换语言不能新建倒计时。
  capture.change('zh-CN')
  assert.equal(app.querySelector('textarea'), input); assert.equal(input.value, '编辑草稿')
  assert.equal(button.textContent, '确认收录'); assert.equal(app.querySelector('.project').textContent, '项目活动')
  assert.equal(app.querySelector('.auto').textContent, '编辑中 · 暂停自动确认')
  assert.deepEqual([...capture.intervals.keys()], handles)
  input.events.blur()
  for (let index = 0; index < 2; index++) for (const tick of capture.intervals.values()) tick()
  capture.change('en'); assert.equal(app.querySelector('.auto').textContent, 'Auto-confirm in 3s')
  for (let index = 0; index < 3; index++) for (const tick of [...capture.intervals.values()]) tick()
  await settle(); assert.equal(calls.length, 1); assert.equal(calls[0].patch.summary, '编辑草稿')

  const bookmark = new UnitNode('button'), message = new UnitNode('span'), main = new UnitNode('main') // 合成桌宠提示节点。
  bookmark.append(message)
  let accept // 合成活动推送。
  const pet = unitContext({ '.activity-bookmark': bookmark, main }, { petActivity: {
    get: async () => ({ cursor: 0, active: [], recent: [] }), onChange: fn => { accept = fn; return () => {} } } })
  pet.module('src/renderer/pet/activity-bookmark.ts'); await settle()
  accept({ cursor: 1, active: [{ action: 'update', domain: 'knowledge', subject: 'document', startedAt: 0 }], recent: [] })
  assert.equal(message.textContent, 'Updating knowledge base')
  const timers = [...pet.timers.keys()] // 语言切换只刷新提示。
  pet.change('zh-CN'); assert.equal(message.textContent, '知识库正在更新'); assert.deepEqual([...pet.timers.keys()], timers)

  const settings = unitContext({}, { desktopApi: { pet: { get: async () => true } } }) // 设置使用真实 React 服务端渲染，不触发用户 API。
  const React = require('react'), { renderToStaticMarkup } = require('react-dom/server') // 已有依赖。
  const { PetSetting } = settings.module('src/renderer/pet/PetSetting.tsx') // 实际设置组件。
  const render = () => renderToStaticMarkup(React.createElement(PetSetting)) // 每次使用当前快照。
  assert.match(render(), /Show desktop companion/); assert.match(render(), /Stroll nearby/)
  settings.change('zh-CN'); assert.match(render(), /显示桌宠/); assert.match(render(), /附近散步/)
  delete settings.window.desktopApi; settings.change('en'); assert.match(render(), /Enable this in the FishBone desktop app/)
  console.log('companions unit: catalog, capture node/draft/countdown, activity timers and PetSetting bilingual rendering passed (no Puppeteer)')
}

/** 直接运行本脚本即可，无需其他任务的新测试脚本或 Puppeteer。 */
/** 向隔离浏览器注入入口与语言桥；计时器受测试控制，不访问客户端。 */
async function install(page, entry, bridge = true) {
  const files = ['src/renderer/i18n.ts', 'src/shared/i18n/locale.ts', 'src/shared/task-enums.ts', 'src/renderer/messages/companions.ts', entry] // 必需模块。
  const modules = Object.fromEntries(files.map(file => [file, source(file)])) // 内存源码集合。
  await page.evaluate(({ modules, entry, bridge }) => {
    let revision = 0, notify // 合成桥的版本与订阅。
    window.changeLocale = locale => notify?.({ preference: locale, locale, revision: ++revision })
    if (bridge) window.fishboneLanguage = { read: () => ({ preference: 'en', locale: 'en', revision }), onChange: fn => { notify = fn; return () => { notify = undefined } } }
    window.now = 10000; Date.now = () => window.now
    window.intervals = new Map(); window.timeouts = new Map(); window.frames = new Map()
    let serial = 0 // 句柄可检测计时重建。
    window.setInterval = fn => { window.intervals.set(++serial, fn); return serial }
    window.clearInterval = id => window.intervals.delete(id)
    window.setTimeout = (fn, delay) => { window.timeouts.set(++serial, { fn, delay }); return serial }
    window.clearTimeout = id => window.timeouts.delete(id)
    window.requestAnimationFrame = fn => { window.frames.set(++serial, fn); return serial }
    window.cancelAnimationFrame = id => window.frames.delete(id)
    const cache = {} // 页面独立模块缓存。
    function requireFile(file) {
      if (cache[file]) return cache[file]
      const exports = {}; cache[file] = exports // 仅执行被选入口。
      new Function('exports', 'require', modules[file])(exports, name => {
        const parts = file.split('/').slice(0, -1) // 解析相对路径，不访问网络。
        for (const part of name.split('/')) { if (part === '..') parts.pop(); else if (part !== '.') parts.push(part) }
        return requireFile(parts.join('/') + '.ts')
      })
      return exports
    }
    requireFile(entry)
  }, { modules, entry, bridge })
}

/** 实际输入节点验证：首帧、选区、滚动、计时、状态校验与失败后阻止自动重试。 */
async function capturePage(browser) {
  const page = await browser.newPage() // 独立测试页面。
  await page.setViewport({ width: 380, height: 480 })
  await page.setContent(`<style>${fs.readFileSync(path.join(root, 'src/renderer/capture/style.css'), 'utf8')}</style><div id="app"></div>`)
  await page.evaluate(() => {
    window.pending = [{ id: 'a', action: 'capture', kind: 'requirement', title: '需求已记下', summary: '中文原文', project: 'p', projectName: '项目活动' }]
    window.calls = []; window.fail = false
    const state = () => ({ pending: window.pending, theme: 'light', collapsed: false, autoConfirm: { enabled: true, seconds: 5 } }) // 合成队列快照。
    window.push = rows => { window.pending = rows; window.onCapture(state()) }
    window.fishboneCapture = { get: async () => state(), onState: fn => { window.onCapture = fn }, resize() {},
      approve: async (id, patch) => {
        window.calls.push({ id, patch })
        if (window.reject) throw new Error('合成后台错误')
        if (window.advance) window.push(window.pending.filter(row => row.id !== id))
        return { ok: !window.fail }
      }, dismiss: async id => { if (!window.advance) return false; window.push(window.pending.filter(row => row.id !== id)); return true } }
  })
  await install(page, 'src/renderer/capture/main.ts')
  assert.equal(await page.title(), 'FishBone Capture Confirmation')
  assert.equal(await page.$eval('html', el => el.lang), 'en')
  assert.equal(await page.$eval('.primary', el => el.textContent), 'Confirm capture')
  assert.equal(await page.$eval('.kind', el => el.textContent), 'Requirement')
  assert.equal(await page.$eval('.project', el => el.textContent), '项目活动')
  assert.equal(await page.$eval('.subject', el => el.textContent), '需求已记下')
  await page.evaluate(() => { for (const tick of window.intervals.values()) tick(); window.inputBefore = document.querySelector('textarea'); window.intervalBefore = [...window.intervals.keys()] })
  assert.equal(await page.$eval('.auto', el => el.textContent), 'Auto-confirm in 4s')
  await page.focus('textarea')
  await page.evaluate(() => {
    const input = window.inputBefore // 合成输入并设置选区及滚动。
    input.value = '草稿\n'.repeat(100); input.dispatchEvent(new Event('input')); input.setSelectionRange(2, 5); input.scrollTop = 30
    window.scrollBefore = input.scrollTop; window.changeLocale('zh-CN')
  })
  assert.deepEqual(await page.evaluate(() => ({ same: window.inputBefore === document.querySelector('textarea'), focused: document.activeElement === window.inputBefore,
    selection: [window.inputBefore.selectionStart, window.inputBefore.selectionEnd], scroll: window.inputBefore.scrollTop === window.scrollBefore,
    timers: JSON.stringify([...window.intervals.keys()]) === JSON.stringify(window.intervalBefore), paused: document.querySelector('.auto').textContent })),
  { same: true, focused: true, selection: [2, 5], scroll: true, timers: true, paused: '编辑中 · 暂停自动确认' })
  await page.evaluate(() => { for (const tick of window.intervals.values()) tick(); window.changeLocale('en') })
  assert.equal(await page.$eval('.auto', el => el.textContent), 'Editing · Auto-confirm paused')
  await page.evaluate(() => { window.inputBefore.blur(); for (let i = 0; i < 2; i++) for (const tick of window.intervals.values()) tick(); window.changeLocale('zh-CN') })
  assert.equal(await page.$eval('.auto', el => el.textContent), '3 秒后自动确认')
  await page.evaluate(() => { for (let i = 0; i < 3; i++) for (const tick of [...window.intervals.values()]) tick() })
  assert.equal(await page.evaluate(() => window.calls.length), 1)
  assert.equal(await page.evaluate(() => window.calls[0].patch.summary), '草稿\n'.repeat(100))
  await page.evaluate(() => { window.push([{ id: 'close', action: 'close', project: 'p', projectName: '中文项目', title: '真实任务', taskId: 't', taskKind: 'bug', expectedStatus: 'pending_verify', targetStatus: 'verified' }]); window.changeLocale('en') })
  assert.equal(await page.$eval('.transition', el => el.textContent), 'Pending verification → Verified')
  await page.click('.primary')
  assert.equal(await page.evaluate(() => window.calls.at(-1).id), 'close'); assert.equal(await page.evaluate(() => window.calls.at(-1).patch), undefined)
  await page.evaluate(() => window.push([{ id: 'invalid', action: 'close', taskKind: 'bug', expectedStatus: 'evil', targetStatus: 'verified' }]))
  assert.equal(await page.$eval('.primary', el => el.disabled), true); assert.match(await page.$eval('.error', el => el.textContent), /missing/)
  await page.evaluate(() => window.push([{ id: 'interrupted', action: 'capture', interrupted: true, kind: 'inspiration', title: '原文', summary: '原文' }]))
  assert.equal(await page.$eval('textarea', el => el.readOnly), true); assert.match(await page.$eval('.error', el => el.textContent), /interrupted/)
  assert.equal(await page.evaluate(() => window.intervals.size), 0)
  await page.evaluate(() => { window.changeLocale('zh-CN'); window.push([{ id: 'fail', action: 'capture', kind: 'inspiration', title: '原文', summary: '原文' }]); window.fail = true })
  await page.click('.primary'); await page.evaluate(() => window.changeLocale('en'))
  assert.equal(await page.$eval('.error', el => el.textContent), 'Could not save'); assert.equal(await page.evaluate(() => window.intervals.size), 0)
  await page.evaluate(() => {
    window.fail = false; window.advance = true
    window.queue = ['next-a', 'next-b', 'next-c'].map(id => ({ id, action: 'capture', kind: 'document', title: id, summary: '原文', projectName: '中文项目' }))
    window.push(window.queue)
  })
  assert.equal(await page.$eval('.nav-button', el => el.getAttribute('aria-label')), 'Previous item')
  await page.click('.primary')
  assert.equal(await page.$eval('.subject', el => el.textContent), 'next-b', '审批推送先于返回仍显示下一条')
  assert.equal(await page.$eval('.primary', el => el.disabled), false)
  assert.equal(await page.evaluate(() => window.intervals.size), 1)
  await page.click('.ghost')
  assert.equal(await page.$eval('.subject', el => el.textContent), 'next-c', '忽略后下一条恢复编辑与计时')
  await page.evaluate(() => { window.advance = false; window.reject = true })
  await page.click('.primary')
  assert.equal(await page.$eval('.primary', el => el.disabled), false)
  assert.equal(await page.$eval('.error', el => el.textContent), '合成后台错误', '原始诊断信息保持原文')
  await page.evaluate(() => window.changeLocale('zh-CN'))
  assert.equal(await page.$eval('.error', el => el.textContent), '合成后台错误')
  assert.equal(await page.evaluate(() => window.intervals.size), 0)
  await page.close()
  const fallback = await browser.newPage() // 无桥场景验证静态简中兜底。
  await fallback.setContent('<div id="app"></div>'); await install(fallback, 'src/renderer/capture/main.ts', false)
  assert.equal(await fallback.title(), 'FishBone 收录确认'); assert.equal(await fallback.$eval('html', el => el.lang), 'zh-CN')
  assert.match(await fallback.$eval('.error', el => el.textContent), /没有连上/); await fallback.close()
}
/** 浏览器覆盖显式开启，普通单测不加载 Puppeteer，也不依赖其他测试脚本。 */
async function browserUnits() {
  const puppeteer = require('puppeteer') // 复用本机已有依赖。
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' // 缓存缺失时的本机回退。
  const executablePath = process.env.CAPTURE_BROWSER_EXECUTABLE || (fs.existsSync(puppeteer.executablePath()) ? undefined : fs.existsSync(chrome) ? chrome : undefined)
  const browser = await puppeteer.launch({ headless: true, executablePath }) // 使用隔离浏览器上下文。
  try { await capturePage(browser) } finally { await browser.close() }
  console.log('companions browser: actual DOM focus/selection/scroll, draft and countdown preserved')
}

async function main() { catalog(); await units(); if (process.argv.includes('--browser')) await browserUnits() }
main().catch(error => { console.error(error); process.exitCode = 1 })
