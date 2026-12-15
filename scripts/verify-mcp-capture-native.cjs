/* 构建候选快照后执行：electron scripts/verify-mcp-capture-native.cjs。只验证三窗口语言联动。 */
const { app, BrowserWindow } = require('electron') // 使用快照已有 Electron。
const assert = require('node:assert/strict') // 行为断言。
const fs = require('node:fs') // 仅写入测试临时目录。
const os = require('node:os') // 隔离配置根。
const path = require('node:path') // 临时路径及工程定位。
const { randomUUID } = require('node:crypto') // 每次运行独立凭证。
const { setTimeout: wait } = require('node:timers/promises') // 短轮询，不阻塞宿主。
const { Client } = require('@modelcontextprotocol/sdk/client/index.js') // 使用现有 MCP 客户端。
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js') // 仅连接测试端口。

const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-i18n-native-'))) // 避开 /var 路径别名。
const token = randomUUID() // 只用于本次隔离端点。
const port = 48100 + process.pid % 500 // 若端口冲突则验收失败，不复用已有实例。
app.setPath('userData', profile)
process.env.HOME = profile
process.env.USERPROFILE = profile
app.getAppPath = () => path.resolve(__dirname, '..')
app.getVersion = () => require('../package.json').version
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh-CN', captureAutoConfirm: false, defaultProjectDir: path.join(profile, 'projects') }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({
  enabled: true, allowWrite: true, http: { enabled: true, port, keys: [{ id: 'test', name: '语言联动测试', token, profile: 'full' }] },
}), { mode: 0o600 })
require('../dist/main/main.js')

/** 轮询指定窗口或页面条件，返回已满足的值；超时抛出可定位错误。 */
async function until(label, read) {
  const deadline = Date.now() + 15000 // 限制每步等待，不留下无限运行的验收。
  while (Date.now() < deadline) {
    const result = await read() // 读取真实窗口状态，不模拟业务响应。
    if (result) return result
    await wait(100)
  }
  throw new Error(`超时：${label}`)
}

/** 用基线提议接口创建一条待收录数据，验证语言切换不提交、不改草稿。 */
async function verify() {
  await app.whenReady()
  const windowFor = page => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(`/${page}.html`) && !win.webContents.isLoading()) // 仅查当前测试进程窗口。
  const main = await until('主窗口', () => windowFor('index')) // 主窗口承载设置语言桥。
  const ui = source => main.webContents.executeJavaScript(source) // 显式执行测试语句。
  await until('语言桥加载', () => ui('typeof window.desktopApi?.setLanguage === "function"'))
  const client = new Client({ name: 'capture-i18n-native', version: '1' }) // 无技能扫描或权限切换场景。
  const endpoint = new URL(`http://127.0.0.1:${port}/mcp`) // 只允许本次测试端点。
  try {
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args }) // 所有调用沿用基线公开工具。
      assert.notEqual(result.isError, true, result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    const { id: project } = await call('create_project', { name: '语言联动测试项目' }) // 只创建临时项目。
    const { proposalId } = await call('propose_capture', { project, kind: 'requirement', title: '用户标题保持原样', summary: '用户摘要保持原样' }) // 不使用新版回执工具。
    const card = await until('收录窗口', () => windowFor('capture')) // 实际收录窗口。
    await until('输入框加载', () => card.webContents.executeJavaScript('!!document.querySelector("textarea")'))
    await card.webContents.executeJavaScript(`{
      const input = document.querySelector('textarea'); window.originalInput = input;
      input.value = '用户编辑草稿'; input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(2, 5);
    }`)
    await ui('window.desktopApi.pet.set(true)')
    const pet = await until('桌宠窗口', () => windowFor('pet')) // H3 动作和反馈调度交给专属验收，不注入替代动作。
    for (const [locale, label] of [['en', 'Confirm capture'], ['zh-CN', '确认收录']]) {
      await ui(`window.desktopApi.setLanguage('${locale}')`)
      for (const win of [main, pet, card]) {
        await until(`语言同步 ${locale}`, () => win.webContents.executeJavaScript(`document.documentElement.lang === '${locale}'`))
      }
      assert.equal(await card.webContents.executeJavaScript(`document.querySelector('.actions .primary').textContent`), label)
      assert.equal(await card.webContents.executeJavaScript(`document.querySelector('.subject').textContent`), '用户标题保持原样')
      assert.equal(await card.webContents.executeJavaScript(`document.querySelector('textarea') === window.originalInput && window.originalInput.value === '用户编辑草稿'`), true)
      assert.deepEqual(await card.webContents.executeJavaScript(`[window.originalInput.selectionStart, window.originalInput.selectionEnd]`), [2, 5])
      assert.equal(await card.webContents.executeJavaScript('typeof window.desktopApi'), 'undefined')
      const pending = await card.webContents.executeJavaScript('window.fishboneCapture.get()') // 基线已公开的收录快照。
      assert.ok(pending.pending.some(item => item.id === proposalId && item.title === '用户标题保持原样' && item.summary === '用户摘要保持原样'))
      assert.equal((await call('list_tasks', { project })).total, 0)
    }
    console.log('PASS Electron：三窗口中英双向同步；原始提议、标题、编辑节点和选区保持不变；未写入任务')
  } finally { await client.close() }
}

app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }))
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
