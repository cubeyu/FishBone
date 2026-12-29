'use strict'

// Opt-in live smoke test. The Electron app and all saved records use a disposable profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, dialog, session } = require('electron')

const root = fs.realpathSync(os.tmpdir())
const home = fs.mkdtempSync(path.join(root, 'fishbone-play-native-'))
const profile = path.join(home, 'profile')
fs.mkdirSync(profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
Object.assign(process.env, { HOME: home, USERPROFILE: home, FISHBONE_USER_DATA: profile, FISHBONE_ALLOW_MULTI: '1', FISHBONE_TELEMETRY: 'off' })
delete process.env.VITE_DEV_SERVER_URL
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh-CN', defaultProjectDir: path.join(home, 'projects') }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({ enabled: false, http: { enabled: false } }))
const approvals = []
dialog.showMessageBox = async (...args) => {
  const { detail } = args.at(-1)
  approvals.push(detail)
  return { response: detail === 'https://play.google.com' ? 1 : 0 }
}
require('../dist/main/main.js')

async function until(name, check, ms = 28000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await wait(100)
  }
  throw Error('Timeout: ' + name)
}

let win
async function main() {
  await app.whenReady()
  const play = session.fromPartition('discovery-play-screens', { cache: false })
  const imageStats = { loaded: 0, failed: 0 }
  play.webRequest.onCompleted({ urls: ['https://*.googleusercontent.com/*'] }, event => {
    if (event.statusCode === 200) imageStats.loaded++
    else imageStats.failed++
  })
  play.webRequest.onErrorOccurred({ urls: ['https://*.googleusercontent.com/*'] }, event => {
    if (++imageStats.failed <= 3) console.log('Image transport:', event.error)
  })
  win = await until('main window', () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html') && !w.webContents.isLoading()))
  const ui = expr => win.webContents.executeJavaScript(expr)
  const check = (name, expr) => until(name, async () => {
    const error = await ui('document.querySelector(".db-error, .dd-alert, .dr-import [role=alert]")?.innerText')
    if (error) throw Error(name + ': ' + error)
    return ui(expr)
  })
  const click = async selector => {
    const el = `document.querySelector(${JSON.stringify(selector)})`
    await check(selector, `!!${el} && !${el}.disabled`)
    await ui(`${el}.click()`)
  }
  const snapshot = async name => {
    if (!process.env.FISHBONE_DISCOVERY_SCREENSHOTS) return
    const dir = path.resolve(process.env.FISHBONE_DISCOVERY_SCREENSHOTS)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `google-play-${name}.png`), (await win.webContents.capturePage()).toPNG())
  }
  await click('.fn-discovery')
  await click('.db-nav-foot button')
  assert.deepEqual(await ui('window.desktopApi.discovery.state().then(s => s.rules.map(r => r.id))'), ['apple'])
  const source = fs.readFileSync(path.join(__dirname, '../sources/google-play.fbs'), 'utf8')
  await check('file picker', '!!document.querySelector(".dr-manager input[type=file]")')
  await ui(`(() => {
    const input = document.querySelector('.dr-manager input[type=file]'), dt = new DataTransfer()
    dt.items.add(new File([${JSON.stringify(source)}], 'google-play.fbs', {type: 'application/octet-stream'}))
    input.files = dt.files; input.dispatchEvent(new Event('change', {bubbles: true}))
  })()`)
  await click('.dr-import-confirm')
  await check('installed', '!document.querySelector(".dr-import") && !!document.querySelector(".db-nav[title=\\"Google Play\\"]")')
  assert.deepEqual(approvals, [])
  await click('.db-nav[title="Google Play"]')
  const results = 'document.querySelectorAll(".source-results article")'
  const listed = name => check(name, `${results}.length > 0 && document.querySelector('.db-scroller')?.getAttribute('aria-busy') === 'false'`)
  await listed('free chart')
  assert.deepEqual(approvals, ['https://play.google.com'])
  assert.equal(await ui('document.querySelectorAll(".sa-chart-tabs [role=tab]").length'), 3)
  assert.equal(await ui('document.querySelector(".source-results article [data-page-column=rank]").textContent.trim()'), '1')
  await check('application icons', '[...document.querySelectorAll(".source-results article .db-item-icon img")].filter(img=>img.naturalWidth > 0).length >= 6')
  console.log('PASS clean install, consent and free chart:', await ui(`${results}.length`))
  await snapshot('ranking')
  await click('.db-more')
  await check('chart next', `${results}.length > 20`)
  await click('.sa-chart-tabs [title="付费榜"]')
  await listed('paid chart')
  await click('.source-choice-menu')
  await check('categories', '!!document.querySelector(".dropdown-menu .menu-item")')
  await ui('[...document.querySelectorAll(".dropdown-menu .menu-item")].find(b=>b.innerText.trim()==="效率").click()')
  await listed('productivity')
  await check('paid app prices', '!!document.querySelector(".source-results article [data-page-column=price]")?.innerText.includes("$")')
  await click('.sa-chart-tabs [title="畅销榜"]')
  await listed('grossing chart')
  for (const [param, label] of [['country', '日本'], ['lang', '日语']]) {
    await click(`[data-param=${param}] .set-select`)
    const el = `[...document.querySelectorAll('.set-select-options .menu-item')].find(b=>b.innerText.includes('${label}'))`
    await check(param, `!!${el}`)
    await ui(`${el}.click()`)
    await listed(param)
  }
  console.log('PASS paid and grossing charts, categories, Japan and Japanese')
  await ui(`(() => {
    const input = document.querySelector('.db-search input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Duolingo')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await click('.db-search button[type=submit]')
  await listed('online search')
  assert.equal(await ui('!!document.querySelector(".source-results [data-page-column=rank]")'), false)
  await click('.source-results .db-open')
  await check('overview', 'document.querySelector(".dd-play-overview")?.innerText.includes("com.duolingo")')
  assert.match(await ui('document.querySelector(".dd-hero").innerText'), /JP · ja/)
  await snapshot('overview')
  await click('.dd-tabs [data-tab=gallery]')
  await check('screenshot records', '!!document.querySelector(".dd-play-gallery button")')
  const readyImage = `[...document.querySelectorAll('.dd-play-gallery button img')].find(img=>img.naturalWidth > 0)`
  await check('screenshots', `!!${readyImage}`)
  console.log('PASS screenshot gallery:', await ui('document.querySelectorAll(".dd-play-gallery button").length'), imageStats)
  await snapshot('gallery')
  await ui(`${readyImage}.click()`)
  await check('screenshot preview', 'document.querySelector(".dd-play-preview[open] img")?.naturalWidth > 0')
  const first = await ui('document.querySelector(".dd-play-preview img").src')
  await click('.dd-play-preview [data-step="1"]')
  await check('next screenshot', `document.querySelector('.dd-play-preview img')?.naturalWidth > 0 && document.querySelector('.dd-play-preview img').src !== ${JSON.stringify(first)}`)
  await click('.dd-play-preview .sa-lightbox-close')
  await click('.dd-tabs [data-tab=reviews]')
  await check('reviews', 'document.querySelectorAll(".dd-play-review").length > 0')
  const count = await ui('document.querySelectorAll(".dd-play-review").length')
  await click('.dd-next')
  await check('next reviews', `document.querySelectorAll('.dd-play-review').length > ${count}`)
  await click('.dd-tabs [data-tab=versions]')
  await check('version or update date', '!!document.querySelector(".dd-play-version")')
  await click('.dd-foot .btn-primary')
  await check('save', 'window.desktopApi.discovery.state().then(s=>s.items.some(i=>i.uid==="play:app:com.duolingo"&&i.country==="jp"&&i.lang==="ja"&&!i.linkOnly))')
  assert.equal((await session.fromPartition('discovery-google-play').cookies.get({})).length, 0)
  console.log('PASS live search, overview, screenshots, review pagination, version and save')
}

main().then(() => app.exit(0)).catch(async e => {
  console.error(e.message)
  if (win && !win.isDestroyed()) {
    console.error(await win.webContents.executeJavaScript(`({
      page:document.querySelector('.db-page, .dr-import')?.innerText.slice(0,140),
      active:document.querySelector('.dd-tabs [aria-pressed=true]')?.textContent,
      error: document.querySelector('.dd-alert, .dd-play-image-error, .dd-content .dd-meta')?.innerText,
      gallery:[...document.querySelectorAll('.dd-play-gallery img')].slice(0,3).map(img=>[img.src.slice(0,32),img.complete,img.naturalWidth]),
      failed: document.querySelectorAll('.dd-play-image-error').length
    })`).catch(() => ''))
  }
  app.exit(1)
})
app.on('quit', () => {
  if (path.dirname(fs.realpathSync(home)) === root && path.basename(home).startsWith('fishbone-play-native-')) fs.rmSync(home, { recursive: true, force: true })
})
