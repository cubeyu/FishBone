// 使用合成 DOM、队列和 IPC 验证确认卡，不启动应用或读取用户数据。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

/** 内存转译确认卡的真实依赖；Node 与浏览器执行相同源码，不启动 Vite 或构建。 */
function compileCapture() {
  const modules = {} // 当前入口的源码依赖闭包，运行状态由各隔离窗口保存。
  /** 按源码路径递归转译运行时依赖；relative 为项目相对路径，无文件输出。 */
  function collect(relative) {
    if (Object.hasOwn(modules, relative)) return
    const source = fs.readFileSync(path.join(__dirname, '..', relative), 'utf8') // 不读取用户配置或 dist。
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText // 只转译实际源码。
    modules[relative] = code
    for (const [, name] of code.matchAll(/require\("([^"]+)"\)/g)) {
      assert.ok(name.startsWith('.'), `独立收录入口出现未隔离的外部依赖：${name}`)
      collect(path.posix.normalize(path.posix.join(path.posix.dirname(relative), name)) + '.ts')
    }
  }
  collect('src/renderer/capture/main.ts')
  return `(() => {
    const modules = ${JSON.stringify(modules)}; // 实际源码表。
    const cache = {}; // 每次执行产生独立语言状态与订阅。
    function module(file) {
      if (cache[file]) return cache[file];
      const exports = {}; cache[file] = exports; // 缓存模块导出，避免重复初始化。
      new Function('exports', 'require', modules[file])(exports, name => {
        const parts = file.split('/').slice(0, -1); // 浏览器内相对路径解析。
        for (const part of name.split('/')) { if (part === '..') parts.pop(); else if (part !== '.') parts.push(part); }
        return module(parts.join('/') + '.ts');
      });
      return exports;
    }
    module('src/renderer/capture/main.ts');
  })()`
}

let captureCode // 在用例开始前只编译一次，合成窗口无语言桥时沿用静态预览的中文。

/** 将指定源码转为内存 CommonJS；入参是项目相对路径，返回导出对象。 */
function load(relative, globals = {}, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', relative), 'utf8') // 只读取仓库源码。
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText // 不产生 dist。
  const exports = {} // VM 的模块导出。
  vm.runInNewContext(code, { exports, require: (name) => imports[name] ?? require(name), console, process, __dirname, setTimeout, clearTimeout, Error, ...globals })
  return exports
}

/** 最小 DOM 实现；仅模拟生产代码用到的节点操作与事件。 */
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; this.events = {}; this.scrollHeight = 100; this.disabled = false; this.value = ''; this.textContent = '' }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  setAttribute(name, value) { this[name] = value }
  addEventListener(name, callback) { this.events[name] = callback }
  querySelector(selector) { return this.all().find((node) => selector.startsWith('.') ? node.className?.split(' ').includes(selector.slice(1)) : node.tag === selector) ?? null }
  all() { return this.children.flatMap((child) => [child, ...child.all()]) }
  getBoundingClientRect() { return { height: 300 } }
  click() { if (!this.disabled) this.events.click?.() }
  text() { return [this.textContent, ...this.children.map((child) => child.text())].join(' ') }
}

/** 构造纯内存卡片运行环境；返回查找、推送队列及推进时钟接口。 */
async function renderer(items, approveResult = { ok: true }) {
  const root = new Node('app') // 独立卡片根节点。
  const timers = new Map() // 可控的自动确认计时器。
  const frames = [] // 延后执行布局回调。
  const calls = [] // 记录 renderer 实际提交字段。
  let serial = 0 // 模拟计时器句柄。
  let listener // 主进程状态订阅。
  let pending = items // 合成待办队列。
  let resolveApprove // 模拟推送先于 IPC 返回。
  const state = () => ({ pending, collapsed: false, theme: 'light', autoConfirm: { enabled: true, seconds: 5 } }) // 当前合成状态。
  const api = {
    get: async () => state(), onState: (callback) => { listener = callback }, resize() {},
    approve: async (id, patch) => {
      calls.push({ id, patch })
      if (approveResult instanceof Error) throw approveResult
      if (approveResult.ok) { pending = pending.filter((item) => item.id !== id); listener(state()) }
      if (approveResult.defer) return new Promise((resolve) => { resolveApprove = resolve })
      return approveResult
    },
    dismiss: async (id) => { pending = pending.filter((item) => item.id !== id); listener(state()); return true },
  } // 模拟 preload，只允许测试观察明确的 IPC 调用。
  vm.runInNewContext(captureCode, {
    console, Error,
    document: { getElementById: () => root, createElement: (tag) => new Node(tag), documentElement: new Node('html'), querySelector: (selector) => root.querySelector(selector) },
    window: { fishboneCapture: api, addEventListener() {}, requestAnimationFrame: (callback) => { frames.push(callback); return frames.length }, setInterval: (callback) => { timers.set(++serial, callback); return serial }, clearInterval: (id) => timers.delete(id) },
  })
  await settle()
  return {
    root, calls, timers,
    button: (text) => root.all().find((node) => node.tag === 'button' && node.textContent === text),
    push: (next) => { pending = next; listener(state()) },
    finish: () => resolveApprove?.({ ok: true }),
    tick: async (seconds) => { for (let index = 0; index < seconds; index++) { for (const callback of [...timers.values()]) callback(); await settle() } },
  }
}

/** 排空 IPC Promise 的微任务；无输入输出，不推进真实时间。 */
async function settle() { for (let index = 0; index < 8; index++) await Promise.resolve() }

/** 合成收录项；入参 id 决定唯一身份，返回无真实数据的提议。 */
const capture = (id) => ({ id, action: 'capture', kind: 'requirement', title: `测试标题${id}`, summary: '测试摘要', project: 'project-id', projectName: '示例项目', createdAt: 0 })
/** 合成已绑定关闭项；返回完整的状态转换元数据。 */
const close = () => ({ id: 'close', action: 'close', project: 'project-id', projectName: '示例项目', taskId: 'task-id', taskKind: 'bug', title: '真实任务标题', expectedStatus: 'pending_verify', targetStatus: 'verified', summary: '关闭说明', createdAt: 0 })

/** 验证原生窗口审批后的可见性；只模拟 Electron，不创建窗口。 */
async function verifyWindow() {
  const handlers = new Map() // 捕获实际生产 IPC 回调。
  let count = 2 // 合成队列大小。
  let visible = false // 合成原生窗口可见状态。
  let changed // inbox 订阅者。
  const webContents = { on() {}, setWindowOpenHandler() {}, send() {} } // 合法发送方身份。
  class BrowserWindow {
    constructor() { this.webContents = webContents }
    on() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadURL() {} setBounds() {} moveTop() {}
    getBounds() { return { height: 220 } } isDestroyed() { return false } isVisible() { return visible }
    showInactive() { visible = true } hide() { visible = false }
  }
  const { CaptureWindow } = load('src/main/capture/capture-window.ts', {}, {
    '../language': { currentLocale: () => 'zh-CN' },
    electron: { BrowserWindow, ipcMain: { handle: (name, callback) => handlers.set(name, callback), on() {} }, nativeTheme: { on() {} }, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) } },
  }) // 真实主进程类。
  const inbox = { count: () => count, subscribe: (callback) => { changed = callback; return () => {} }, snapshot: () => [], result: () => undefined, update() {}, approve: async () => { count--; changed(); return { ok: true } }, dismiss: () => { count--; changed(); return true } } // 先同步推送再返回结果。
  const window = new CaptureWindow(inbox, () => {}, () => ({ enabled: true, seconds: 5 })) // 仅实例化模拟宿主。
  window.start()
  await handlers.get('capture:approve')({ sender: webContents }, 'a')
  assert.equal(visible, true, '审批后仍有卡片时不能隐藏窗口')
  await handlers.get('capture:dismiss')({ sender: webContents }, 'b')
  assert.equal(visible, false, '最后一条忽略后隐藏窗口')
}

/** 可选真实 Chromium 布局验证；使用临时空白配置，只注入合成卡片与内存脚本。 */
async function verifyBrowser() {
  const puppeteer = require('puppeteer') // 使用本机已有工具，不添加工程依赖。
  const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' // macOS 已安装的浏览器，无需下载或修改配置。
  const executablePath = process.env.CAPTURE_BROWSER_EXECUTABLE || (fs.existsSync(puppeteer.executablePath()) ? undefined : fs.existsSync(systemChrome) ? systemChrome : undefined) // 显式路径优先，其次缓存或系统程序。
  const browser = await puppeteer.launch({ headless: true, executablePath }) // Puppeteer 自动创建临时独立用户目录。
  try {
    const page = await browser.newPage() // 不连接运行中的 FishBone。
    const css = fs.readFileSync(path.join(__dirname, '../src/renderer/capture/style.css'), 'utf8') // 实际卡片样式。
    const items = [{ ...close(), source: '测试凭证'.repeat(20), title: '长标题'.repeat(100), summary: '长内容说明\n'.repeat(100), projectName: '真实项目名称'.repeat(30) }, { ...capture('next'), title: '收录标题'.repeat(100), summary: '可编辑长摘要\n'.repeat(100) }] // 所有内容均为合成数据。
    await page.setViewport({ width: 380, height: 220 })
    await page.setContent(`<style>${css}</style><div id="app"></div>`)
    await page.evaluate((pending) => {
      let listener // 页面内 IPC 订阅者。
      window.captureCalls = [] // 记录合成审批。
      window.resizeRequests = [] // 记录自然高度测量。
      const state = () => ({ pending, collapsed: false, theme: 'light', autoConfirm: { enabled: true, seconds: 300 } }) // 避免真实时钟干扰布局。
      window.fishboneCapture = {
        get: async () => state(), onState: (callback) => { listener = callback }, resize: (height) => window.resizeRequests.push(height),
        approve: async (id, patch) => { window.captureCalls.push({ id, patch }); pending = pending.filter((item) => item.id !== id); listener(state()); return { ok: true } },
        dismiss: async (id) => { pending = pending.filter((item) => item.id !== id); listener(state()); return true },
      }
      window.pushCapture = (next) => { pending = next; listener(state()) } // 供布局用例推送合成失败项。
    }, items)
    await page.addScriptTag({ content: captureCode })
    await page.waitForSelector('.actions .primary')
    /** 对各个窗口高度验证按钮命中、内容滚动与无横向溢出，返回测量数据。 */
    const geometry = async () => page.evaluate(() => {
      const details = document.querySelector('.details') // 可滚动正文。
      const buttons = [...document.querySelectorAll('.actions button')] // 页码与业务操作均需可点。
      return {
        buttonsVisible: buttons.length >= 2 && buttons.every((button) => { const rect = button.getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button }),
        scrollable: details.scrollHeight > details.clientHeight,
        widthFits: document.querySelector('.card').scrollWidth <= document.querySelector('.card').clientWidth,
        state: document.querySelector('.transition')?.textContent,
        project: document.querySelector('.project')?.title,
        request: window.resizeRequests.at(-1),
      }
    })
    for (const height of [220, 160, 480]) {
      await page.setViewport({ width: 380, height })
      const measured = await geometry() // 强制实际布局后检查命中区域。
      assert.equal(measured.buttonsVisible, true, `高度 ${height} 的按钮必须完整可点击`)
      assert.equal(measured.scrollable, true, '长内容可滚动')
      assert.equal(measured.widthFits, true, '操作栏不得横向溢出')
      assert.equal(measured.state, '待验证 → 已验证关闭')
      assert.equal(measured.project, items[0].projectName)
    }
    assert.ok((await geometry()).request > 220, '自然高度不受初始窗口高度锁死')
    await page.click('.actions .primary')
    await page.waitForSelector('textarea')
    for (const height of [160, 220, 480]) {
      await page.setViewport({ width: 380, height })
      assert.equal((await geometry()).buttonsVisible, true, `下一条高度 ${height} 仍可操作`)
    }
    await page.focus('textarea')
    await page.keyboard.type('补充')
    await page.click('.actions .primary')
    await page.waitForFunction(() => window.captureCalls.length === 2)
    const calls = await page.evaluate(() => window.captureCalls) // 只读取合成请求。
    assert.equal(calls[0].patch, undefined)
    assert.deepEqual(Object.keys(calls[1].patch), ['summary'])
    assert.ok(calls[1].patch.summary.includes('补充'))
    await page.setViewport({ width: 380, height: 160 })
    await page.evaluate((items) => window.pushCapture(items), [{ ...items[0], failure: '测试失败信息'.repeat(100) }, items[1]])
    await page.click('[aria-label="上一条"]')
    assert.equal((await geometry()).buttonsVisible, true, '短窗口长错误不能挤出按钮')
    await page.evaluate((items) => window.pushCapture(items), [{ ...items[0], taskKind: undefined, failure: '测试失败信息'.repeat(100) }, items[1]])
    const legacyText = await page.evaluate(() => document.body.textContent) // 证明检查的确是旧关闭卡，避免沿用上一帧。
    assert.ok(legacyText.includes('重新提交'), `旧关闭提示未渲染：${legacyText.slice(-300)}`)
    assert.equal((await geometry()).buttonsVisible, true, '旧关闭项的元数据提示与失败信息不能挤出按钮')
    await page.evaluate((items) => window.pushCapture(items), [{ ...capture('interrupted'), interrupted: true }, capture('normal-after')])
    assert.equal(await page.$eval('textarea', (node) => node.readOnly), true, '中断卡摘要只读')
    await page.focus('textarea')
    await page.keyboard.type('不应写入')
    assert.equal(await page.$eval('textarea', (node) => node.value), '测试摘要')
    assert.equal(await page.$eval('.primary', (node) => node.disabled), true)
    assert.equal((await geometry()).buttonsVisible, true)
    await page.click('.ghost')
    await page.waitForFunction(() => document.querySelector('textarea')?.readOnly === false)
    assert.equal(await page.$eval('.primary', (node) => node.disabled), false, '忽略中断卡后恢复正常卡')
  } finally {
    await browser.close()
  }
}

/** 顺序执行互不共享状态的回归场景，失败时收集所有问题。 */
async function main() {
  captureCode = compileCapture()
  const tests = [
    ['窗口队列连续可见', verifyWindow],
    ['审批推送早于返回时恢复操作', async () => {
      const ui = await renderer([capture('a'), capture('b')], { ok: true, defer: true }) // 在 busy 期间推送下一条。
      ui.button('确认收录').click(); await settle(); ui.finish(); await settle()
      assert.equal(ui.button('确认收录')?.disabled, false)
      assert.equal(ui.button('忽略')?.disabled, false)
      assert.equal(ui.timers.size, 1)
      assert.deepEqual(Object.keys(ui.calls[0].patch), ['summary'], '仅提交可编辑摘要')
    }],
    ['忽略后下一条可继续操作', async () => {
      const ui = await renderer([capture('a'), capture('b')])
      ui.button('忽略').click(); await settle()
      assert.equal(ui.button('确认收录')?.disabled, false)
      assert.equal(ui.timers.size, 1)
    }],
    ['失败不自动重试且不污染下一条计时', async () => {
      const ui = await renderer([capture('a'), capture('b')], { ok: false, message: '合成失败' })
      ui.button('确认收录').click(); await settle(); await ui.tick(8)
      assert.equal(ui.calls.length, 1)
      ui.root.all().find((node) => node['aria-label'] === '下一条').click()
      assert.equal(ui.root.text().includes('合成失败'), false)
      await ui.tick(4); assert.equal(ui.calls.length, 1)
      await ui.tick(1); assert.equal(ui.calls[1]?.id, 'b')
      ui.root.all().find((node) => node['aria-label'] === '上一条').click()
      await ui.tick(8); assert.equal(ui.calls.length, 2, '返回失败卡不重启自动审批')
    }],
    ['持久失败与关闭卡不自动确认', async () => {
      const ui = await renderer([{ ...capture('a'), failure: '已失败' }, close()])
      assert.ok(ui.root.text().includes('已失败')); await ui.tick(8); assert.equal(ui.calls.length, 0)
      ui.root.all().find((node) => node['aria-label'] === '下一条').click()
      await ui.tick(8); assert.equal(ui.calls.length, 0)
      assert.ok(ui.root.text().includes('示例项目'))
      assert.ok(ui.root.text().includes('BUG'))
      assert.ok(ui.root.text().includes('真实任务标题'))
      assert.ok(ui.root.text().includes('待验证 → 已验证关闭'))
      ui.button('确认关闭').click(); await settle()
      assert.equal(ui.calls[0].patch, undefined, '关闭不回传目标状态或任务元数据')
    }],
    ['旧关闭元数据缺失时阻止确认', async () => {
      for (const field of ['taskKind', 'expectedStatus', 'targetStatus', 'taskId', 'projectName', 'title', 'project']) {
        const item = close() // 每个字段独立缺失，避免组合掩盖问题。
        delete item[field]
        const ui = await renderer([item])
        assert.equal(ui.button('确认关闭')?.disabled, true, field)
        assert.ok(ui.root.text().includes('重新提交'))
      }
    }],
    ['IPC 拒绝后解除 busy', async () => {
      const ui = await renderer([capture('a')], new Error('连接失败'))
      ui.button('确认收录').click(); await settle()
      assert.equal(ui.button('忽略')?.disabled, false)
      assert.ok(ui.root.text().includes('连接失败'))
      assert.equal(ui.timers.size, 0)
    }],
    ['中断提议只能忽略，下一条恢复编辑与计时', async () => {
      for (const item of [capture('interrupted'), close()]) {
        const ui = await renderer([{ ...item, interrupted: true }, capture('next')]) // 两种动作均验证没有 failure 时的中断保护。
        const confirm = ui.button(item.action === 'close' ? '确认关闭' : '确认收录') // 当前动作按钮。
        assert.equal(confirm.disabled, true)
        confirm.events.click(); await settle(); await ui.tick(8)
        assert.equal(ui.calls.length, 0, '绕过 disabled 事件仍不能审批')
        assert.ok(ui.root.text().includes('核对'))
        if (item.action === 'capture') assert.equal(ui.root.querySelector('textarea').readOnly, true)
        ui.button('忽略').click(); await settle()
        assert.equal(ui.button('确认收录').disabled, false)
        assert.equal(ui.root.querySelector('textarea').readOnly, false)
        await ui.tick(4); assert.equal(ui.calls.length, 0)
        await ui.tick(1); assert.equal(ui.calls[0]?.id, 'next')
      }
    }],
  ] // 回归项目仅覆盖当前批准范围。
  if (process.argv.includes('--browser')) tests.push(['真实 Chromium 长内容布局与连续审批', verifyBrowser])
  let failures = 0 // 最终退出码计数。
  for (const [name, run] of tests) {
    try { await run(); console.log(`PASS ${name}`) } catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`) }
  }
  process.exitCode = failures ? 1 : 0
}
void main()
