'use strict'

// 构建后执行 node scripts/verify-cli-native.cjs。由 Node 在启动 Electron 前隔离 HOME 和浏览器数据。
const assert = require('node:assert/strict')
const { execFile, spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { promisify } = require('node:util')

if (!process.versions.electron) {
  const tmp = fs.realpathSync(os.tmpdir())
  const home = fs.mkdtempSync(path.join(tmp, 'fishbone-cli-native-'))
  try {
    const env = { ...process.env }
    for (const name of Object.keys(env)) {
      if (/^(?:FISHBONE_|VITE_DEV_SERVER_URL$|ELECTRON_RUN_AS_NODE$|APPIMAGE$|APPDIR$)/i.test(name)) delete env[name]
    }
    Object.assign(env, {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(home, '.cache'),
      FISHBONE_USER_DATA: path.join(home, 'profile'), FISHBONE_ALLOW_MULTI: '1', FISHBONE_TELEMETRY: 'off',
    })
    const child = spawnSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 90000 })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally {
    assert.equal(path.dirname(fs.realpathSync(home)), tmp)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
} else {
  const { app, BrowserWindow, clipboard } = require('electron')
  verify(app, BrowserWindow, clipboard).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
}

async function until(label, read) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const result = await read()
    if (result) return result
    await wait(60)
  }
  throw new Error(`Timeout: ${label}`)
}

async function verify(app, BrowserWindow, clipboard) {
  const home = os.homedir()
  const profile = path.join(home, 'profile')
  assert.match(path.basename(home), /^fishbone-cli-native-[a-zA-Z0-9]{6}$/, 'Launch with node, not electron')
  assert.equal(path.dirname(home), fs.realpathSync(os.tmpdir()))
  assert.equal(process.env.FISHBONE_USER_DATA, profile)
  fs.mkdirSync(profile)
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.getAppPath = () => path.resolve(__dirname, '..')
  app.getVersion = () => require('../package.json').version
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  const copied = []
  clipboard.writeText = value => copied.push(value) // 截获主进程调用，不读写系统剪贴板。
  const keys = [
    { id: 'writer', name: 'Writer', profile: 'full', allowWrite: true, token: randomUUID() },
    { id: 'reader', name: 'Reader', profile: 'core', allowWrite: false, token: randomUUID() },
  ]
  const port = 49100 + process.pid % 500
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh-CN', defaultProjectDir: path.join(home, 'projects') }))
  fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({ enabled: true, allowWrite: false, http: { enabled: true, port, keys } }), { mode: 0o600 })
  require('../dist/main/main.js')
  await app.whenReady()
  const main = await until('main window', () => BrowserWindow.getAllWindows().find(win =>
    win.webContents.getURL() === 'app://bundle/index.html' && !win.webContents.isLoading()))
  const ui = source => main.webContents.executeJavaScript(source)
  const check = (label, expr) => until(label, () => ui(expr))
  const click = async selector => {
    const button = `document.querySelector(${JSON.stringify(selector)})`
    await check(selector, `!!${button} && !${button}.disabled`)
    await ui(`${button}.click()`)
  }
  const status = () => ui('window.desktopApi.cli.status()')
  const assertNoSecrets = async () => {
    const text = await ui('document.body.innerHTML')
    const content = text + JSON.stringify(await status()) + copied.join(' ')
    for (const key of keys) assert.ok(!content.includes(key.token.slice(0, 16)), 'Credential or preview exposed')
  }
  const initial = await status()
  const config = path.join(home, '.config', 'fishbone', 'cli.json')
  assert.equal(initial.path, path.join(home, '.local', 'bin', process.platform === 'win32' ? 'fishbone.cmd' : 'fishbone'))
  assert.equal(initial.aliasPath, path.join(home, '.local', 'bin', process.platform === 'win32' ? 'fb.cmd' : 'fb'))
  assert.equal(initial.binDir, path.dirname(initial.path))
  assert.ok(initial.supported && !initial.installed && !initial.conflict && !initial.hasBinding, initial.reason)
  await check('isolated server', `window.desktopApi.mcp.status().then(s => s.http.running && s.http.port === ${port})`)
  await click('.fn-settings')
  const integration = `Array.from(document.querySelectorAll('.rail-nav-item')).find(x => x.textContent.includes('MCP 与技能'))`
  await check('MCP settings', `!!${integration}`)
  await ui(`${integration}.click()`)
  await click('#cli-check')
  await check('not installed', '!!document.querySelector("#cli-install:not(:disabled)")')
  assert.equal(fs.existsSync(initial.path) || fs.existsSync(config), false)
  assert.equal(await ui('document.querySelectorAll(".set-tab").length'), 3)
  await click('#cli-copy-path')
  await click('#cli-copy-dir')
  await until('copy controls', () => copied.length === 2)
  assert.deepEqual(copied, [initial.path, initial.binDir])
  await click('#cli-install')
  await check('installed without a default credential', 'document.querySelector("#cli-bind")?.disabled && document.querySelector("#cli-key")?.classList.contains("is-empty")')
  assert.ok((await status()).aliasInstalled)
  await click('#cli-copy-alias')
  await until('copy alias', () => copied.at(-1) === initial.aliasPath)
  assert.equal(fs.existsSync(config), false)
  await click('#cli-key')
  await click('.cli-key-menu .menu-item:nth-child(2)')
  await click('#cli-bind')
  await check('read-only confirmation', 'document.querySelector(".cli-confirm")?.innerText.includes("Reader · 核心 · 只读")')
  await assertNoSecrets()
  await click('#cli-cancel')
  assert.equal(fs.existsSync(config), false)
  await click('#cli-bind')
  await click('#cli-confirm')
  await check('bound', 'document.querySelector("#cli-binding")?.innerText.includes("Reader")')
  assert.equal((await status()).boundKeyId, 'reader')
  assert.equal(await ui('window.desktopApi.mcp.status().then(s => s.allowWrite)'), false)
  await click('#cli-copy-command')
  await until('copy command', () => copied.at(-1) === 'fishbone capabilities --json')
  await assertNoSecrets()
  if (process.platform !== 'win32') {
    // 不能同步阻塞 Electron 主线程，CLI 需要向同进程中的隔离 MCP 服务发请求。
    const { stdout } = await promisify(execFile)(initial.path, ['capabilities', '--json'], { timeout: 15000 })
    const aliasResult = await promisify(execFile)(initial.aliasPath, ['capabilities', '--json'], { timeout: 15000 })
    assert.equal(aliasResult.stdout, stdout)
    assert.ok(keys.every(key => !stdout.includes(key.token)))
    const result = JSON.parse(stdout)
    assert.equal(result.cliVersion, app.getVersion())
    assert.equal(result.appVersion, app.getVersion())
    assert.equal(result.profile, 'core')
    assert.equal(result.allowWrite, false)
    const core = await ui('window.desktopApi.mcp.status().then(s => s.coreToolNames)')
    assert.deepEqual(result.tools.map(tool => tool.name).sort(), core.sort())
    assert.ok(result.tools.every(tool => tool.description && tool.inputSchema && typeof tool.annotations.readOnlyHint === 'boolean' && Array.isArray(tool.commands)))
    assert.ok(result.local.source.includes('validate'))
  }
  await ui('window.desktopApi.setLanguage("en")')
  await check('English CLI settings', 'document.querySelector("#cli-binding")?.innerText.includes("Read only")')
  assert.doesNotMatch(await ui('document.querySelector(".cli-settings").innerText'), /\p{Script=Han}/u)
  main.setMinimumSize(800, 600)
  main.setSize(800, 600)
  await check('narrow layout', 'innerWidth <= 800')
  assert.ok(await ui(`Array.from(document.querySelectorAll('.cli-settings, .cli-settings .set-item, .cli-settings button')).every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)`))
  await ui('window.desktopApi.mcp.rotateKey("reader").then(() => undefined)')
  await click('#cli-check')
  await check('stale binding', 'document.querySelector("#cli-notice")?.innerText.includes("changed")')
  assert.equal((await status()).boundKeyId, undefined)
  await click('#cli-uninstall')
  await click('#cli-cancel')
  assert.ok(fs.existsSync(config) && fs.existsSync(initial.path))
  await click('#cli-uninstall')
  await click('#cli-confirm')
  await check('uninstalled', '!!document.querySelector("#cli-install:not(:disabled)")')
  assert.equal(fs.existsSync(initial.path) || fs.existsSync(initial.aliasPath) || fs.existsSync(config), false)
  assert.equal(await ui('window.desktopApi.mcp.status().then(s => s.http.keys.length)'), keys.length)
  fs.writeFileSync(initial.path, 'foreign', { flag: 'wx' })
  await click('#cli-check')
  await check('conflict', '!!document.querySelector("#cli-notice") && !document.querySelector("#cli-install, #cli-uninstall")')
  assert.equal(fs.readFileSync(initial.path, 'utf8'), 'foreign')
  console.log('PASS CLI settings: isolated install, explicit read-only binding, copy, locale, rotation, uninstall, conflict')
}
