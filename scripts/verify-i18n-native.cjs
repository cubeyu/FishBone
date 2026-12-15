/** 构建后运行。只操作临时用户目录，阻止外部请求，不占用正式应用的单实例锁。 */
const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: wait } = require('node:timers/promises')
const started = Date.now()
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-language-native-'))
const profile = path.join(root, 'profile')
fs.mkdirSync(profile)
app.setPath('userData', profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
process.env.FISHBONE_TELEMETRY = 'off'
delete process.env.VITE_DEV_SERVER_URL
const settings = path.join(profile, 'settings.json')
fs.writeFileSync(settings, JSON.stringify({ language: 'en', defaultProjectDir: path.join(profile, 'projects'), captureAutoConfirm: false }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({ enabled: false, http: { enabled: false } }))
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_details, done) => done({ cancel: true }))
})
require('../dist/main/main.js')

/** 窗口和 React 提交都是异步的，等待可观察的状态而非固定睡眠时间。 */
async function until(label, read) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await wait(60)
  }
  throw new Error(`超时：${label}`)
}

/** 核对首屏、两个方向的切换、选区、数据和窗口重载。 */
async function verify() {
  await app.whenReady()
  const page = name => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(`/${name}.html`) && !win.webContents.isLoading())
  const main = await until('主窗口', () => page('index'))
  const ui = script => main.webContents.executeJavaScript(script)
  const visible = selector => ui(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    if (!node) return false
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })()`)
  const click = selector => ui(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const screenshot = async name => {
    const dir = process.env.FISHBONE_I18N_SCREENSHOTS
    if (!dir) return
    await ui('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    // 仅截图等待原生合成和窗口过渡，不把等待时间计入首屏耗时。
    await wait(350)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.png`), (await main.webContents.capturePage()).toPNG())
  }
  await until('英文首屏', () => ui(`document.documentElement.lang === 'en' && !!document.querySelector('.start-project')`))
  const launch = Date.now() - started
  assert.ok(launch < 30000, `首次可操作耗时 ${launch} ms`)
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  assert.equal(await ui('document.querySelectorAll(".cockpit-focus-add").length'), 0)
  await screenshot('home-en')
  main.setMinimumSize(800, 600)
  main.setSize(800, 600)
  await until('小屏新建项目', () => visible('.start-project'))
  assert.ok(await visible('.fn-settings'))
  await screenshot('home-small-en')
  await click('.start-project')
  await until('新建弹窗', () => visible('.project-modal .btn-primary'))
  await screenshot('project-en')
  const draft = '未保存 {count} $&'
  await ui(`(() => {
    const input = document.querySelector('.project-modal .form-row input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(draft)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus(); input.setSelectionRange(1, 3)
  })()`)
  await ui(`window.desktopApi.setLanguage('zh-CN')`)
  await until('新建弹窗切中文', () => ui(`document.querySelector('.project-modal .btn-primary').innerText.includes('创建项目')`))
  assert.deepEqual(await ui(`[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]`), [draft, 1, 3])
  assert.equal(JSON.parse(fs.readFileSync(settings)).language, 'zh-CN')
  await click('.project-modal .modal-close')
  await click('.fn-settings')
  await until('语言菜单', () => visible('#app-language'))
  await click('#app-language')
  const option = `Array.from(document.querySelectorAll('.menu-item')).find(node => node.innerText.trim() === 'English')`
  await until('英文选项', () => ui(`!!${option}`))
  await screenshot('language-small-zh')
  assert.ok(await ui(`Array.from(document.querySelectorAll('.set-select-popover .set-select-option')).every(node => node.scrollWidth <= node.clientWidth)`), '语言选项应完整可读')
  await ui(`${option}.click()`)
  await until('设置切英文', () => ui(`document.querySelector('#app-language').innerText.includes('English') && document.documentElement.lang === 'en'`))
  await screenshot('settings-small-en')
  await assert.rejects(ui(`window.desktopApi.setLanguage('invalid')`))
  await ui('window.desktopApi.pet.set(true)')
  const pet = await until('桌宠', () => page('pet'))
  assert.equal(await pet.webContents.executeJavaScript('typeof window.desktopApi'), 'undefined')
  await ui(`Promise.all(Array.from({length: 10}, (_, i) => window.desktopApi.setLanguage(i % 2 ? 'en' : 'zh-CN')))`)
  await until('多窗口同步', () => pet.webContents.executeJavaScript(`document.documentElement.lang === 'en'`))
  assert.equal(await ui(`window.fishboneLanguage.read().preference`), 'en')
  assert.equal(JSON.parse(fs.readFileSync(settings)).captureAutoConfirm, false)
  await ui(`window.desktopApi.setLanguage('zh-CN')`)
  await until('桌宠切中文', () => pet.webContents.executeJavaScript(`document.documentElement.lang === 'zh-CN'`))
  await ui('window.desktopApi.pet.set(false)')
  main.reload()
  await until('重新加载页面', () => page('index'))
  await until('重新读取中文', () => ui(`document.querySelector('.start-project')?.innerText.includes('新建项目')`))
  await screenshot('home-small-zh')
  assert.deepEqual(await ui('window.desktopApi.projects.list()'), [])

  // 真实 GUI 创建路径必须在隔离目录内；验证示例通过进程边界按创建语种生成。
  await ui(`window.desktopApi.setLanguage('en')`)
  await until('英文新建入口', () => ui(`document.querySelector('.start-project')?.innerText.includes('New project')`))
  await click('.start-project')
  await until('项目目录回填', () => ui(`document.querySelector('.project-modal .dir-row input')?.value === ${JSON.stringify(path.join(profile, 'projects'))}`))
  await ui(`(() => {
    const input = document.querySelector('.project-modal .form-row input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Northstar')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const device = document.querySelector('.project-types button[title="Web"]')
    device.scrollIntoView({ block: 'center' }); device.click()
  })()`)
  await until('设备可选', () => visible('.project-types button[aria-pressed="true"]'))
  await click('.project-modal .btn-primary')
  await until('进入项目', () => ui(`!!document.querySelector('.home.dash')`))
  const [project] = await ui('window.desktopApi.projects.list()')
  assert.equal(project.directory, path.join(profile, 'projects', 'Northstar'))
  assert.deepEqual(project.types, ['Web'])
  const records = () => ui(`Promise.all(['requirements','bugs','versions','inspirations'].map(k => window.desktopApi[k].list(k === 'inspirations' ? undefined : ${JSON.stringify(project.id)})))`)
  const snapshot = await records()
  assert.ok(snapshot[0].some(item => item.title === 'Connect an Obsidian knowledge base'))
  assert.ok(snapshot[1].length && snapshot[2].length && snapshot[3].length)
  // 优先级与严重度可使用历史中文值，只有生成的可编辑文案和显示层需要英文。
  const copy = snapshot.flat().map(({ title, source, description, notes, content, tags }) => [title, source, description, notes, content, tags])
  assert.doesNotMatch(JSON.stringify(copy), /\p{Script=Han}/u)
  await screenshot('overview-small-en')
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  await until('窄屏图例', () => ui(`!!document.querySelector('.dash-main .dash-chart-legend')`))
  assert.ok(await ui(`(() => {
    const [created, completed] = document.querySelectorAll('.dash-main > .dash-panel')
    return created.querySelector('.dash-chart-legend').getBoundingClientRect().bottom <= completed.getBoundingClientRect().top
  })()`), '双行趋势图不能重叠')
  // 在项目侧栏打开已有样例，逐页检查旧优先级、状态和版本标签。
  const openTab = name => ui(`Array.from(document.querySelectorAll('.tree-row')).find(node => node.innerText.trim() === ${JSON.stringify(name)}).click()`)
  await openTab('Tasks')
  await until('需求列表', () => ui(`document.body.innerText.includes('Connect an Obsidian knowledge base')`))
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  await click('.task-bar .task-tabs button:nth-child(2)')
  await until('Bug 列表', () => ui(`document.body.innerText.includes('Project list sometimes fails to refresh')`))
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  await openTab('Releases')
  await until('版本列表', () => ui(`document.body.innerText.includes('0.1.0')`))
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  await click('.fn-cockpit')
  await until('聚焦筛选器', () => visible('.cockpit-focus-add'))
  main.setSize(1280, 800)
  await until('驾驶舱示例加载', () => ui(`document.querySelectorAll('.cockpit-pri').length === 5`))
  assert.equal(await ui(`document.querySelector('.cockpit-health .stale').innerText`), 'Today')
  assert.ok(await ui(`Array.from(document.querySelectorAll('.cockpit-pri')).every(node => node.scrollWidth <= node.clientWidth)`), '英文优先级标签不能溢出')
  await screenshot('dashboard-en')
  assert.doesNotMatch(await ui('document.body.innerText'), /\p{Script=Han}/u)
  await ui(`window.desktopApi.setLanguage('zh-CN')`)
  await until('项目切回中文', () => ui(`document.querySelector('.cockpit-focus-add')?.innerText.includes('筛选项目')`))
  assert.deepEqual(await records(), snapshot, '语言切换不能改写业务数据')
  console.log(`PASS: isolated Electron first screen ${launch} ms, 800×600 controls, live switching, selected draft, preferences, companion, reload, GUI creation and unchanged records`)
}
app.on('quit', () => fs.rmSync(root, { recursive: true, force: true }))
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
