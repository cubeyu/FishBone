/* 构建后执行：electron scripts/verify-mcp-capture-native.cjs。使用独立客户端，不接触正式端点。 */
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')

// 每次使用全新的凭证与目录，端口占用时直接失败，不复用其它实例。
const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-capture-native-'))) // 避开 macOS /var 系统别名。
const token = randomUUID()
const port = 48100 + process.pid % 500
app.setPath('userData', profile)
// 设置页通过 os.homedir 扫技能，必须和 Electron 的 userData 一样隔离。
process.env.HOME = profile
process.env.USERPROFILE = profile
assert.equal(os.homedir(), profile, '技能验收必须使用临时 HOME')
// Electron 从单脚本启动时 appPath 指向 scripts；开发态内置技能位于工程根目录。
app.getAppPath = () => path.resolve(__dirname, '..')
app.getVersion = () => require('../package.json').version // 脚本启动的 Electron 默认返回运行时版本。
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
// 该组断言以中文按钮为定位锚点，不能受运行机器的系统语言影响。
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh-CN', captureAutoConfirm: false, defaultProjectDir: path.join(profile, 'projects') }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({
  enabled: true, allowWrite: true, http: { enabled: true, port, keys: [{ id: 'test', name: '隔离验证', token, profile: 'full' }] },
}), { mode: 0o600 })
const bundledSkill = fs.readFileSync(path.join(app.getAppPath(), 'skills/fishbone-skills/SKILL.md'), 'utf8') // 仅读仓库内置入口。
const version = Number(bundledSkill.match(/^version: (\d+)$/m)[1]) // 不硬编码当前版本号。

/** 生成三个宿主的临时入口与安装记录；返回文件路径，用于验证 UI 实际写入。 */
function installFixture(host, installed, recorded = installed) {
  const dir = path.join(profile, host, 'skills/fishbone-skills') // 每份测试副本都在临时 HOME 内。
  const text = bundledSkill.replace(/^version: \d+$/m, `version: ${installed}`) // 只改版本，不依赖旧版正文。
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text)
  fs.writeFileSync(path.join(dir, '.fishbone-skill.json'), JSON.stringify({
    skill: 'fishbone-skills', version: recorded, sha256: createHash('sha256').update(text).digest('hex'),
    installedAt: new Date().toISOString(), appVersion: '0.0.1',
  }))
  return path.join(dir, 'SKILL.md')
}
const staleFile = installFixture('.codex', version - 1) // 打开设置后由另一宿主替换，旧快照须作废。
const eligibleFile = installFixture('.claude', version - 1) // 正常更新的对照组。
const mismatchFile = installFixture('.agents', version, version - 2) // 正文与内置完全相同，安装记录落后。
const receiptFile = path.join(path.dirname(mismatchFile), '.fishbone-skill.json') // 只允许修复这份既有记录。
const originalReceipt = fs.readFileSync(receiptFile, 'utf8') // 首次检查、批量更新与取消均不得写入。
const originalEntry = fs.statSync(mismatchFile, { bigint: true }) // 正文相同也不能重写入口。
require('../dist/main/main.js')

/** 等待指定窗口或 UI 条件，超时显示未完成的步骤。 */
async function until(label, read) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const result = await read()
    if (result) return result
    await wait(100)
  }
  throw new Error(`超时：${label}`)
}

/** 从真实渲染进程切换凭证权限，核对同一提议在 HTTP 和弹窗中的结果。 */
async function verify() {
  await app.whenReady()
  const windowFor = page => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(`/${page}.html`) && !win.webContents.isLoading())
  const main = await until('主窗口', () => windowFor('index'))
  const ui = source => main.webContents.executeJavaScript(source)
  await until('主界面加载', () => ui('!!document.querySelector(".fn-settings")'))
  assert.equal(await ui('typeof window.desktopApi.mcp.repairSkillReceipt'), 'function', '独立的安装记录修复通道')
  await until('升级后只读提示', () => ui('!!document.querySelector(".fn-settings .skill-notice-dot")'))
  assert.equal(fs.readFileSync(receiptFile, 'utf8'), originalReceipt)
  assert.notEqual(fs.readFileSync(eligibleFile, 'utf8'), bundledSkill)
  // 同一版本重载不重复提醒。模拟旧版的检查标记后，应重新检查。
  const stamp = await ui(`localStorage.getItem('fb.skillCompatibility')`)
  assert.ok(stamp.includes(app.getVersion()))
  const reload = async () => {
    const loaded = new Promise(resolve => main.webContents.once('did-finish-load', resolve)) // 等待新文档而非旧 DOM。
    main.reload()
    await loaded
    await until('重载后主界面', () => ui('!!document.querySelector(".fn-settings")'))
  }
  await reload()
  await ui('window.desktopApi.mcp.status()')
  assert.equal(await ui('!!document.querySelector(".fn-settings .skill-notice-dot")'), false)
  await ui(`localStorage.setItem('fb.skillCompatibility', 'previous')`)
  await reload()
  await until('版本变化重新检查', () => ui('!!document.querySelector(".fn-settings .skill-notice-dot")'))
  await ui('document.querySelector(".fn-settings").click()')
  const integration = `Array.from(document.querySelectorAll('.rail-nav-item')).find(x=>x.textContent.includes('MCP 与技能'))`
  await until('集成设置', () => ui(`!!${integration}`))
  await ui(`${integration}.click()`)
  await until('凭证页签', () => ui(`Array.from(document.querySelectorAll('.set-tab')).some(x=>x.textContent.startsWith('凭证'))`))
  await until('测试端点', () => ui('window.desktopApi.mcp.status().then(s => s.http.running && s.http.keys[0]?.id === "test")'))
  const updateAll = `Array.from(document.querySelectorAll('.set-btn')).find(x=>x.textContent==='全部更新')` // 真实设置页批量按钮。
  await until('安装记录异常提示和批量入口', () => ui(`document.body.innerText.includes('安装记录不符') && !!${updateAll}`))
  assert.equal(await ui('!!document.querySelector(".fn-settings .skill-notice-dot")'), false)
  assert.ok((await ui('document.querySelector(".skill-compatibility").innerText')).includes(app.getVersion()))
  // 可选的人工验收截图，仅包含临时路径与隔离实例的设置界面。
  const snapshot = async label => {
    if (!process.env.FISHBONE_SKILL_SCREENSHOTS) return
    await until('等待启动提示自然消失', () => ui('!document.querySelector(".toast-stack")'))
    await wait(260)
    fs.mkdirSync(process.env.FISHBONE_SKILL_SCREENSHOTS, { recursive: true })
    fs.writeFileSync(path.join(process.env.FISHBONE_SKILL_SCREENSHOTS, `${label}.png`), (await main.webContents.capturePage()).toPNG())
  }
  await snapshot('skills')
  const scanned = await ui('window.desktopApi.mcp.installedSkills().then(s=>s.items)') // 操作前再次验证没有真实用户路径。
  assert.deepEqual(scanned.map(item => item.file).sort(), [staleFile, eligibleFile, mismatchFile].sort())
  assert.equal(scanned.filter(item => item.updatable).length, 2)
  installFixture('.codex', version - 2)
  const replacement = fs.readFileSync(staleFile, 'utf8') // 替换后的入口与新记录匹配，但与页面快照不同。
  await ui(`${updateAll}.click()`)
  await until('全部更新完成', () => ui(`document.body.innerText.includes('更新 1/2 份')`))
  assert.equal(fs.readFileSync(eligibleFile, 'utf8'), bundledSkill)
  assert.equal(fs.readFileSync(staleFile, 'utf8'), replacement)
  assert.equal(fs.readFileSync(receiptFile, 'utf8'), originalReceipt)
  await until('只有实际更新的宿主需要重连', () => ui(`document.querySelector('.skill-reconnect')?.textContent.includes('Claude Code')`))
  assert.doesNotMatch(await ui(`document.querySelector('.skill-reconnect').textContent`), /Codex|DSH/)
  assert.match(await ui(`document.querySelector('.skill-failures').textContent`), /Codex/)
  console.log('PASS Electron：安装记录不符单独提示，批量更新跳过已变化入口，只写入已核对副本')
  // 用真实按钮覆盖取消、快照冲突和成功三条路径。操作开始后直到复扫完成都禁止连点。
  const clickButton = async (label, scope = '.skill-compatibility') => {
    const button = `Array.from(document.querySelectorAll('${scope} button')).find(x=>x.textContent.trim()===${JSON.stringify(label)} && !x.disabled)` // 只点击可用操作。
    await until(label, () => ui(`!!${button}`))
    await ui(`${button}.click()`)
  }
  await clickButton('修复记录')
  await clickButton('取消', '.modal')
  assert.equal(fs.readFileSync(receiptFile, 'utf8'), originalReceipt)
  await clickButton('修复记录')
  const changedReceipt = `${originalReceipt}\n` // 解析后相同也要拒绝旧授权。
  fs.writeFileSync(receiptFile, changedReceipt)
  await clickButton('修复记录', '.modal')
  await until('拒绝变化后的安装记录', () => ui(`document.querySelector('.skill-failures')?.textContent.includes('DSH')`))
  assert.equal(fs.readFileSync(receiptFile, 'utf8'), changedReceipt)
  await clickButton('检查兼容性')
  await clickButton('修复记录')
  await snapshot('repair')
  await clickButton('修复记录', '.modal')
  await until('修复记录完成', () => ui(`document.querySelector('.skill-compatibility')?.textContent.includes('已修复')`))
  assert.equal(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).version, version)
  assert.equal(fs.statSync(mismatchFile, { bigint: true }).mtimeNs, originalEntry.mtimeNs)
  assert.equal(fs.statSync(mismatchFile, { bigint: true }).ino, originalEntry.ino)
  assert.equal(fs.readFileSync(mismatchFile, 'utf8'), bundledSkill)
  assert.doesNotMatch(await ui(`document.querySelector('.skill-reconnect').textContent`), /DSH/)
  await clickButton('更新')
  await until('单份更新后合并重连提醒', () => ui(`['Claude Code', 'Codex'].every(name=>document.querySelector('.skill-reconnect')?.textContent.includes(name))`))
  assert.equal(fs.readFileSync(staleFile, 'utf8'), bundledSkill)
  await snapshot('updated')
  // 不可安全访问的目录与未安装必须区分；其它三份副本仍能核对。
  const shared = path.join(profile, '.cursor', 'skills') // 临时目录链接模拟共享安装。
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.symlinkSync(path.dirname(path.dirname(staleFile)), shared, 'dir')
  await clickButton('检查兼容性')
  await until('跳过共享目录', () => ui(`document.querySelector('.skill-skipped')?.innerText.includes('Cursor')`))
  assert.equal(await ui(`document.querySelectorAll('.skill-compatibility .set-item-path').length`), 3)
  fs.unlinkSync(shared)
  await clickButton('检查兼容性')
  await until('复查后解除目录提示', () => ui(`!document.querySelector('.skill-skipped')`))
  await ui(`window.desktopApi.setLanguage('en')`)
  await until('英文检查入口', () => ui(`document.querySelector('.skill-compatibility')?.innerText.includes('Check compatibility')`))
  assert.doesNotMatch(await ui(`document.querySelector('.skill-compatibility').innerText`), /\p{Script=Han}/u)
  const bounds = main.getBounds() // 复原后继续执行凭证和收录卡验收。
  main.setMinimumSize(800, 600)
  main.setSize(800, 600)
  await until('窄屏布局', () => ui(`innerWidth === 800`))
  assert.ok(await ui(`Array.from(document.querySelectorAll('.skill-compatibility, .skill-compatibility button, .skill-compatibility .set-item')).every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)`), '窄屏按钮及列表不能横向溢出')
  await snapshot('compact-en')
  main.setBounds(bounds)
  await ui(`window.desktopApi.setLanguage('zh-CN')`)
  await until('中文凭证页签', () => ui(`Array.from(document.querySelectorAll('.set-tab')).some(x=>x.textContent.startsWith('凭证'))`))
  console.log('PASS Electron：版本检查去重、修复取消与冲突、仅修记录、按成功宿主提醒重连及中英文切换')
  await ui(`Array.from(document.querySelectorAll('.set-tab')).find(x=>x.textContent.startsWith('凭证')).click()`)
  const toggle = 'document.querySelector(\'[aria-labelledby="readonly-test"]\')'
  await until('凭证只读开关', () => ui(`!!${toggle}`))
  const client = new Client({ name: 'capture-native', version: '1' })
  const endpoint = new URL(`http://127.0.0.1:${port}/mcp`)
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  try {
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args })
      assert.notEqual(result.isError, true, result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    const { id: project } = await call('create_project', { name: '测试项目' })
    const { proposalId } = await call('propose_capture', { project, kind: 'requirement', title: '授权回归', summary: '确认只应写入一次。' })
    const card = await until('确认卡', () => windowFor('capture'))
    const confirm = () => card.webContents.executeJavaScript(`document.querySelector('.actions .primary').click()`)
    const readStatus = async () => (await call('get_proposal_status', { proposalId })).status
    const setReadOnly = async value => {
      await ui(`${toggle}.click()`)
      await until('等待权限生效', () => ui(`${toggle}?.getAttribute('aria-checked') === '${value}'`))
    }
    await until('卡片渲染', () => card.webContents.executeJavaScript(`!!document.querySelector('.actions .primary')`))
    assert.equal(await readStatus(), 'pending')
    // 保留同一个待确认对象，验证主窗口、桌宠和收录卡片切换时既不重建也不写入。
    await ui('window.desktopApi.pet.set(true)')
    const pet = await until('桌宠窗口', () => windowFor('pet'))
    for (const [locale, label] of [['en', 'Confirm capture'], ['zh-CN', '确认收录']]) {
      await ui(`window.desktopApi.setLanguage('${locale}')`)
      for (const win of [main, pet, card]) {
        await until(`同步 ${locale}`, () => win.webContents.executeJavaScript(`document.documentElement.lang === '${locale}'`))
      }
      assert.equal(await card.webContents.executeJavaScript(`document.querySelector('.actions .primary').textContent`), label)
      assert.equal(await card.webContents.executeJavaScript(`document.querySelector('.subject').textContent`), '授权回归')
      assert.equal(await card.webContents.executeJavaScript('typeof window.desktopApi'), 'undefined')
      assert.equal(await readStatus(), 'pending')
      assert.equal((await call('list_tasks', { project })).total, 0)
    }
    await ui('window.desktopApi.pet.set(false)')
    console.log('PASS Electron：主窗口、桌宠、收录卡片双向切换，提议和用户标题保持原样')
    await setReadOnly(true)
    await confirm()
    await until('确认被拒', async () => await readStatus() === 'failed')
    assert.equal((await call('list_tasks', { project })).total, 0)
    await setReadOnly(false)
    await confirm()
    await until('恢复权限后手动确认', async () => await readStatus() === 'approved')
    assert.equal((await call('list_tasks', { project })).total, 1)
    assert.equal(card.isVisible(), false)
    console.log('PASS Electron：设置页只读切换、待办拒写、原凭证查回执、恢复后仅写一次')
  } finally {
    await client.close()
  }
}

app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }))
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
