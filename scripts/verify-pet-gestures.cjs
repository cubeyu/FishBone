// Run after pnpm build, from desktop-client: pnpm exec electron scripts/verify-pet-gestures.cjs
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-pet-gestures-'))
app.setPath('userData', profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
require(path.join(root, 'dist/main/main.js'))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(label, check, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await pause(40)
  }
  throw new Error(`Timed out: ${label}`)
}
const page = name => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(`/${name}.html`))
async function verify() {
  await app.whenReady()
  const main = await until('main page', () => page('index'))
  const js = (win, script) => win.webContents.executeJavaScript(script)
  await until('main bridge', () => js(main, '!!window.desktopApi?.pet'))
  await js(main, 'desktopApi.pet.set(true)')
  const pet = await until('pet window', () => page('pet'))
  await until('pet art and input', () => js(pet, `!!document.body.dataset.engine && document.body.dataset.petInput === 'ready'`))
  await js(pet, `window.gestures = []; addEventListener('pet-gesture', e => gestures.push(e.detail)); true`)
  const start = pet.getBounds()
  const input = (type, x, y) => pet.webContents.sendInputEvent({ type, x, y, globalX: pet.getBounds().x + x, globalY: pet.getBounds().y + y, button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: [] } : {}) })
  const at = { x: 90, y: 92 } // center of the character's face
  async function tap(x, y) {
    input('mouseMove', x, y); await pause(120)
    input('mouseDown', x, y); await pause(40)
    input('mouseUp', x, y); await pause(120)
  }
  await tap(3, 4)
  assert.deepEqual(await js(pet, 'gestures.slice()'), [])
  await tap(at.x, at.y)
  await until('tap', () => js(pet, `gestures.includes('tap')`))
  const reduced = await js(pet, `matchMedia('(prefers-reduced-motion: reduce)').matches`)
  const pose = name => until(`pose ${name}`, () => js(pet, `document.body.dataset.pose === ${JSON.stringify(name)}`))
  if (!reduced) await pose('wave')
  assert.deepEqual(pet.getBounds(), start)
  input('mouseDown', at.x, at.y); await pause(50)
  pet.webContents.sendInputEvent({ type: 'mouseMove', x: at.x - 45, y: at.y - 20, globalX: start.x + at.x - 45, globalY: start.y + at.y - 20, modifiers: ['leftButtonDown'] })
  await until('lift pose', () => js(pet, `gestures.includes('lift')`))
  await until('native window moved', () => pet.getBounds().x !== start.x)
  if (!reduced) {
    await pose('held'); await pause(450); await pose('held')
    // 提起不能复用旧reach/step，40帧挥手的调试字段也必须清空。
    assert.ok(await js(pet, `document.body.dataset.actionFrame === '100' && document.body.dataset.waveFrame === undefined && !!document.querySelector('[data-layer=standingEyes]:not([hidden])') && !document.querySelector('[data-layer=reach]:not([hidden])')`))
  }
  input('mouseUp', at.x, at.y)
  await until('drop', () => js(pet, `gestures.includes('drop')`))
  if (!reduced) await pose('settle')
  assert.deepEqual(await js(pet, 'gestures.slice()'), ['tap', 'lift', 'drop'])
  const placed = pet.getBounds()
  await js(main, 'desktopApi.pet.set(false)')
  await js(main, 'desktopApi.pet.set(true)')
  const restored = await until('reopened window', () => page('pet'))
  assert.deepEqual(restored.getBounds(), placed)
  assert.equal(restored.isFocusable(), false)
  if (!reduced) await until('idle pose', () => js(restored, `document.body.dataset.pose === 'ambient-gentle'`), 26000)
  await js(main, 'desktopApi.pet.set(false)')
  console.log('PASS transparent margin, tap, lift, native drag, drop and restored placement', start, placed)
}
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
