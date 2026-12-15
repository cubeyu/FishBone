/* Native regression for click playback, repeated taps and a midway pickup. Run with the built Electron client. */
const { app, BrowserWindow, screen } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const run = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-final-wave-'))
const output = process.env.FISHBONE_ACTION_PROOF || run
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', run)
process.env.FISHBONE_USER_DATA = run
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(label, check) {
  const deadline = Date.now() + 10000
  do { const value = await check(); if (value) return value; await wait(22) } while (Date.now() < deadline)
  throw new Error('Timed out: ' + label)
}
const page = name => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/'+name+'.html'))
async function verify() {
  require(path.resolve(__dirname, '../dist/main/main.js'))
  await app.whenReady()
  const main = await until('main',() => page('index'))
  await until('main preload bridge', () => main.webContents.executeJavaScript('!!window.desktopApi?.pet'))
  await main.webContents.executeJavaScript('desktopApi.pet.set(true)')
  const pet = await until('pet',() => page('pet'))
  const js = code => pet.webContents.executeJavaScript(code)
  await until('registered artwork',() => js(`document.body.dataset.petInput==='ready' && document.body.dataset.pose==='rest'`))
  if (process.env.FISHBONE_ACTION_PROOF) fs.writeFileSync(path.join(output,'desktop-standing.png'),(await pet.webContents.capturePage()).toPNG())
  // 同一次绘制内采样全图集帧和眼层；点头闭眼期间瞳孔必须隐藏。
  await js(`window.reviewFrames=[];new MutationObserver(()=>{
    const {waveFrame,actionFrame,blink}=document.body.dataset
    if(waveFrame===undefined || reviewFrames.at(-1)?.frame===Number(waveFrame)) return
    const visible=name=>!!document.querySelector('[data-layer='+name+']:not([hidden])')
    const lid={open:'standingOpen',half:'standingHalf',closed:'standingClosed'}[blink]
    reviewFrames.push({frame:Number(waveFrame),at:performance.now(),index:Number(actionFrame),blink,surprise:visible('standingSurprise'),
      registered:visible('greetingWave') && visible(lid) && visible('standingEyes')===(blink!=='closed')})
  }).observe(document.body,{attributes:true,attributeFilter:['data-wave-frame']});true`)
  const input = (type, x, y, dragging = false, clickCount = 1) => {
    const b = pet.getBounds()
    pet.webContents.sendInputEvent({ type, x, y, globalX: b.x + x, globalY: b.y + y, button: 'left', clickCount,
      modifiers: dragging ? ['leftButtonDown'] : [] })
  }
  // 头顶与衣裙分别取样，验证真实命中区域，而非直接派发摸头事件。
  const tap = async (count = 1, y = 77) => {
    input('mouseMove', 90, y)
    await wait(25)
    input('mouseDown', 90, y, false, count)
    await wait(25)
    input('mouseUp', 90, y, false, count)
  }
  const pose=()=>js('document.body.dataset.pose');const frame=()=>js('Number(document.body.dataset.waveFrame ?? -1)')
  await tap();await until('actual wave frames',async()=>await frame()>=3);
  // 在同一浏览器任务内记录身体与眼皮变换，避免取样跨帧导致误报。
  const sockets = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/renderer/pet/art/production/illustrated/h3-sockets.json'), 'utf8'))
  const registration = await js(`(() => {
    const body = new DOMMatrix(document.querySelector('canvas[data-layer=greetingWave]').style.transform)
    const lid = new DOMMatrix(document.querySelector('[data-layer=standingOpen]:not([hidden]),[data-layer=standingHalf]:not([hidden]),[data-layer=standingClosed]:not([hidden])').style.transform)
    const root = document.querySelector('main')
    return { index: Number(document.body.dataset.actionFrame), a: body.a, b: body.b, c: body.c, d: body.d,
      dx: (lid.e - body.e) * 420 / root.clientWidth, dy: (lid.f - body.f) * 720 / root.clientHeight }
  })()`)
  // 眼皮只叠加当前帧逻辑眼位偏移，身体保持原有全身变换。
  const [dx, dy] = sockets[registration.index]
  assert.ok(Math.abs(registration.dx - registration.a * dx - registration.c * dy) < .01)
  assert.ok(Math.abs(registration.dy - registration.b * dx - registration.d * dy) < .01)
  const surprise = () => js(`!!document.querySelector('[data-layer=standingSurprise]:not([hidden])')`) // 当前绘制的独立表情层。
  await tap()
  await until('head tap opens eyes after blink', surprise)
  fs.writeFileSync(path.join(output,'desktop-surprise.png'),(await pet.webContents.capturePage()).toPNG())
  assert.ok(await surprise(), '截图须命中惊喜表情')
  await until('second tap keeps playing',async()=>await frame()>=14)
  fs.writeFileSync(path.join(output,'desktop-greeting.png'),(await pet.webContents.capturePage()).toPNG())
  await until('greeting settles',async()=>await pose()==='rest' && await frame()===-1)
  const records=await js('reviewFrames')
  assert.ok(records.length>=12)
  assert.equal(records[0].blink, 'half')
  assert.ok(records.some(sample => sample.blink === 'closed'))
  assert.ok(records.some(sample => sample.surprise))
  for (const sample of records) {
    assert.ok(sample.frame>=0 && sample.frame<40 && sample.index===48+sample.frame && sample.registered, JSON.stringify(sample))
    // 第5格横跨220ms眨眼终点；完整的第6至12格必须是睁眼惊喜。
    if (sample.frame !== 5) assert.equal(sample.surprise, sample.frame >= 6 && sample.frame <= 12)
    if (sample.surprise) assert.equal(sample.blink, 'open')
  }
  assert.ok(records.every((v,i)=>i===0 || v.frame>records[i-1].frame),'repeat tap restarted playback')
  const duration=records.at(-1).at-records[0].at
  assert.ok(duration>1200 && duration<2100,`actual playback ${duration}ms`)
  main.hide()
  await js('reviewFrames.length=0')
  await tap(1, 137)
  await until('body tap waves', async () => await frame() >= 14)
  await until('body tap settles', async () => await pose() === 'rest')
  assert.equal(await js('reviewFrames.some(sample => sample.surprise)'), false, '点衣裙不触发摸头表情')
  await tap();await until('next greeting',surprise);input('mouseDown',90,77);await wait(35);input('mouseMove',70,76,true)
  await until('drag interrupts wave',async()=>await pose()==='held' && await frame()===-1)
  assert.equal(await surprise(), false, '拖动时不残留摸头表情')
  await until('H3 fully lifted', () => js(`document.body.dataset.actionFrame === '100' && !!document.querySelector('[data-layer=standingEyes]:not([hidden])')`))
  app.emit('activate', {}, true)
  assert.ok(!main.isVisible(), 'App activation during a desktop pet drag must not reveal the main window')
  const getCursorScreenPoint = screen.getCursorScreenPoint
  const dropBounds = pet.getBounds()
  screen.getCursorScreenPoint = () => ({ x: dropBounds.x + 70, y: dropBounds.y + 76 })
  // 记录实际绘制的落地帧，避免短暂的压膝状态被主进程轮询跳过。
  await js(`window.dropFrames=[]; window.dropEvents=[];
    addEventListener('pet-gesture', event=>dropEvents.push(event.detail));
    addEventListener('pet-painted', ()=>{
      if(document.body.dataset.pose==='settle') dropFrames.push(Number(document.body.dataset.actionFrame))
    });true`)
  input('mouseUp',70,76)
  await until('drop starts', () => js('dropFrames.length>0')).catch(async error=>{
    console.error('Drop diagnostics', await js('({dropEvents,dropFrames,pose:document.body.dataset.pose,visibility:document.visibilityState})'))
    throw error
  })
  app.emit('activate', {}, true)
  assert.ok(!main.isVisible(), 'App activation at the pet drop point must not reveal the main window')
  screen.getCursorScreenPoint = () => ({ x: dropBounds.x + 220, y: dropBounds.y + 250 })
  app.emit('activate', {}, true)
  assert.ok(main.isVisible(), 'An app activation elsewhere keeps its normal behavior')
  main.hide()
  screen.getCursorScreenPoint = getCursorScreenPoint
  await until('release returns to rest',async()=>await pose()==='rest')
  assert.ok(await js(`dropFrames.some(index=>index>100 && index<=106)`), '松手后应经过压膝帧')
  await tap(2)
  await wait(150)
  assert.ok(!main.isVisible(), 'Single tap and drag keep the main window hidden')
  await tap(1)
  await tap(2)
  await until('double click reveals main window', () => main.isVisible())
  await main.webContents.executeJavaScript('desktopApi.pet.set(false)')
  console.log('PASS single tap, drag and drop activation guard, normal app activation, double-click open', records.length, 'frames seen,', duration.toFixed(0), 'ms;', output)
}
verify().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
