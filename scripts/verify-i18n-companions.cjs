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
  const row = { id: 'unit', action: 'capture', kind: 'requirement', title: '用户标题', summary: '用户原文', project: '项目活动' } // 合成用户内容不参与翻译。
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

  assert.equal(app.querySelector('.subject').textContent, '用户标题')
  assert.equal(calls[0].patch.kind, 'requirement'); assert.equal(calls[0].patch.title, '用户标题')
  assert.equal(calls[0].patch.project, '项目活动'); assert.equal(calls[0].patch.docGroup, '')
  // 独立场景验证默认项目、空内容与主进程失败原文；不借用新版提议协议。
  async function scenario(item, response = { ok: true }) {
    const node = new UnitNode('div'), writes = [] // 每个场景隔离 DOM 与提交记录。
    const context = unitContext({ app: node }, { fishboneCapture: {
      get: async () => ({ pending: [item], theme: 'light', autoConfirm: { enabled: true, seconds: 5 } }),
      onState() {}, resize() {}, approve: async (id, patch) => { writes.push({ id, patch }); return response },
    } }) // 桥仅返回基线 CaptureState 和 CaptureApproveResult。
    context.module('src/renderer/capture/main.ts'); await settle()
    return { node, writes, context }
  }
  const empty = await scenario({ ...row, summary: '' }) // 输入校验应随语言刷新。
  assert.equal(empty.node.querySelector('.project').textContent, '项目活动')
  empty.node.querySelector('.primary').events.click(); await settle()
  assert.equal(empty.writes.length, 0); assert.equal(empty.node.querySelector('.error').textContent, 'Content cannot be empty')
  const errorNode = empty.node.querySelector('.error') // 错误翻译仍保留同一节点。
  empty.context.change('zh-CN'); assert.equal(empty.node.querySelector('.error'), errorNode)
  assert.equal(errorNode.textContent, '内容不能为空')
  const failed = await scenario({ ...row, project: '' }, { ok: false }) // 无服务端文案时使用展示回退。
  assert.equal(failed.node.querySelector('.project').textContent, 'Default project')
  failed.node.querySelector('.primary').events.click(); await settle()
  assert.equal(failed.node.querySelector('.error').textContent, 'Could not save'); assert.equal(failed.context.intervals.size, 0)
  failed.context.change('zh-CN'); assert.equal(failed.node.querySelector('.error').textContent, '写入失败')
  assert.equal(failed.node.querySelector('.project').textContent, '默认项目'); assert.equal(failed.context.intervals.size, 0)
  const backend = await scenario(row, { ok: false, message: '原始服务错误' }) // 原始服务错误不得被译文覆盖。
  backend.node.querySelector('.primary').events.click(); await settle(); backend.context.change('zh-CN')
  assert.equal(backend.node.querySelector('.error').textContent, '原始服务错误')
  const closed = await scenario({ id: 'close', action: 'close', taskId: 'task', status: 'dropped', title: '用户任务', summary: '关闭说明' }) // 基线关闭字段。
  assert.equal(closed.node.querySelector('.primary').textContent, 'Confirm close'); assert.equal(closed.context.intervals.size, 0)
  closed.context.change('zh-CN'); assert.equal(closed.node.querySelector('.primary').textContent, '确认关闭')
  assert.equal(closed.node.querySelector('.subject').textContent, '用户任务')
  closed.node.querySelector('.primary').events.click(); await settle()
  assert.equal(closed.writes[0].patch.status, 'dropped'); assert.equal(Object.keys(closed.writes[0].patch).length, 1)
  const missing = await scenario({ id: 'missing', action: 'close' }) // 保留基线缺任务展示，不引入新版关闭校验。
  assert.equal(missing.node.querySelector('.subject').textContent, 'No task provided')
  missing.context.change('zh-CN'); assert.equal(missing.node.querySelector('.subject').textContent, '未提供任务')
  const disconnectedNode = new UnitNode('div'), disconnected = unitContext({ app: disconnectedNode }) // 缺桥入口。
  disconnected.module('src/renderer/capture/main.ts'); assert.match(disconnectedNode.querySelector('.error').textContent, /disconnected/)
  disconnected.change('zh-CN'); assert.match(disconnectedNode.querySelector('.error').textContent, /没有连上主进程/)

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
  console.log('companions unit: catalog, capture node/draft/countdown/errors/base close contract, activity timers and PetSetting bilingual rendering passed (no Puppeteer)')
}

/** 直接运行本脚本即可，无需其他任务的新测试脚本或 Puppeteer。 */
/** 向隔离浏览器注入入口与语言桥；计时器受测试控制，不访问客户端。 */
async function install(page, entry, bridge = true) {
  const files = ['src/renderer/i18n.ts', 'src/shared/i18n/locale.ts', 'src/renderer/messages/companions.ts', entry] // 必需模块。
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

/** 真实 DOM 验证焦点、选区和滚动；输入为基线 CaptureProposal，无审批扩展字段。 */
async function capturePage(browser) {
  const page = await browser.newPage() // 使用自动清理的临时浏览器配置。
  try {
    await page.setContent('<div id="app"></div>')
    await page.evaluate(() => {
      window.calls = []
      const item = { id: 'capture', action: 'capture', kind: 'requirement', title: '用户标题', summary: '用户原文', project: '原始项目' } // 用户数据。
      window.fishboneCapture = {
        get: async () => ({ pending: [item], collapsed: false, theme: 'light', autoConfirm: { enabled: true, seconds: 5 } }),
        onState() {}, resize() {}, approve: async (id, patch) => { window.calls.push({ id, patch }); return { ok: true } },
      }
    })
    await install(page, 'src/renderer/capture/main.ts')
    await page.waitForSelector('textarea')
    assert.equal(await page.title(), 'FishBone Capture Confirmation')
    await page.evaluate(() => {
      const input = document.querySelector('textarea') // 保留原节点，用于验证就地切换。
      window.inputBefore = input
      input.value = '编辑草稿\n'.repeat(100)
      input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(2, 6); input.scrollTop = 30
      window.selectionBefore = [input.selectionStart, input.selectionEnd, input.scrollTop]
      window.handlesBefore = [...window.intervals.keys()]
      window.changeLocale('zh-CN')
    })
    assert.equal(await page.evaluate(() => document.querySelector('textarea') === window.inputBefore && document.activeElement === window.inputBefore), true)
    assert.deepEqual(await page.evaluate(() => { const input = document.querySelector('textarea'); return [input.selectionStart, input.selectionEnd, input.scrollTop] }), await page.evaluate(() => window.selectionBefore))
    assert.deepEqual(await page.evaluate(() => [...window.intervals.keys()]), await page.evaluate(() => window.handlesBefore))
    assert.equal(await page.$eval('.auto', node => node.textContent), '编辑中 · 暂停自动确认')
    assert.equal(await page.$eval('.subject', node => node.textContent), '用户标题')
    assert.equal(await page.$eval('.project', node => node.textContent), '原始项目')
    await page.evaluate(() => {
      document.querySelector('textarea').blur()
      for (let index = 0; index < 2; index++) for (const tick of window.intervals.values()) tick()
      window.changeLocale('en')
    })
    assert.equal(await page.$eval('.auto', node => node.textContent), 'Auto-confirm in 3s')
    await page.evaluate(() => { for (let index = 0; index < 3; index++) for (const tick of [...window.intervals.values()]) tick() })
    assert.equal(await page.evaluate(() => window.calls.length), 1)
    assert.equal(await page.evaluate(() => window.calls[0].patch.summary), '编辑草稿\n'.repeat(100))
  } finally { await page.close() }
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
