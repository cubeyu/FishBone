/* Native artist review: use the real desktop pet with an isolated profile. */
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const run = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-dizzy-wave-'))
const output = path.resolve(process.env.FISHBONE_ACTION_PROOF || run)
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', run)
process.env.FISHBONE_USER_DATA = run
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(label, read) {
  const limit = Date.now() + 10000
  do { const value = await read(); if (value) return value; await wait(20) } while (Date.now() < limit)
  throw Error('Timeout: ' + label)
}
const page = name => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/' + name + '.html'))
async function verify() {
  require(path.resolve(__dirname, '../dist/main/main.js'))
  await app.whenReady()
  const main = await until('main', () => page('index'))
  await main.webContents.executeJavaScript('desktopApi.pet.set(true)')
  const pet = await until('pet', () => page('pet'))
  const js = text => pet.webContents.executeJavaScript(text)
  const dizzyFrame = () => js(`document.body.dataset.pose === 'dizzy' && !document.querySelector('[data-layer=ambient]').hidden ? Number(document.querySelector('[data-layer=ambient]').dataset.frame) : -1`) // 实际图集帧号。
  async function snap(name) { fs.writeFileSync(path.join(output, name+'.png'), (await pet.webContents.capturePage()).toPNG()) }
  await until('standing, input ready', () => js(`document.body.dataset.pose==='rest' && document.body.dataset.petInput==='ready'`))
  assert.equal(await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`),false,'Requires normal system motion setting')
  await wait(250)
  await snap('idle')
  const b=pet.getBounds()
  for (const type of ['mouseMove','mouseDown','mouseUp']) {
    pet.webContents.sendInputEvent({ type, x:90, y:77, globalX:b.x+90, globalY:b.y+77, button:'left', clickCount:1 })
    await wait(25)
  }
  await until('peak palm visible', () => js(`document.body.dataset.pose === 'wave' && Number(document.body.dataset.waveFrame) >= 18 && Number(document.body.dataset.waveFrame) <= 35 && document.querySelector('canvas[data-layer="greetingWave"]')?.hidden === false`))
  await snap('greeting')
  await until('wave recovers',() => js(`document.body.dataset.pose==='rest'`))
  pet.webContents.send('pet:nearby-pointer',null)
  for (const x of [42,112,42,112,42,112,42,112]) { pet.webContents.send('pet:nearby-pointer',{x,y:75}); await wait(55) }
  await until('forehead contact peak frame 15', async () => Math.abs(await dizzyFrame() - 15) <= 1)
  const start=Date.now();await snap('dizzy')
  assert.ok(Math.abs(await dizzyFrame() - 15) <= 3, 'native screenshot must retain the forehead peak')
  await wait(210);assert.ok((await dizzyFrame()) >= 5 && (await dizzyFrame()) <= 29,'contact must be visibly held')
  assert.equal(await js(`document.body.dataset.blink`),'closed')
  assert.equal(await js(`Array.from(document.querySelectorAll('.layers img')).filter(image => !image.hidden).length`), 0, 'baked dizzy eyes must not receive extra image layers')
  assert.equal(await js(`Array.from(document.querySelectorAll('canvas[data-layer]')).filter(canvas => !canvas.hidden).length`), 1, 'dizzy shares the existing ambient canvas')
  assert.deepEqual(pet.getBounds(),b,'dizziness must not move the window')
  await until('dizziness recovers',()=>js(`document.body.dataset.pose==='rest'`))
  await main.webContents.executeJavaScript('desktopApi.pet.set(false)')
  console.log('PASS click → broad palm, nearby reversals → closed-eye forehead hold → rest; fixed window. Captures:',output,'observed recovery ms:',Date.now()-start)
}
verify().then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)})
