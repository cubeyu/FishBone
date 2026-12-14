// Desktop-only integration probe. Host clock offsets exist exclusively in this test process.
const { app, BrowserWindow, nativeImage, screen } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'fishbone-ambient-'))
const output = process.env.FISHBONE_AMBIENT_CAPTURE || path.join(profile,'captures')
fs.mkdirSync(output,{recursive:true})
app.setPath('userData',profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
let advance = 0
// 先单独观察渲染端完整的三段待机；主进程随机撒娇最快 55 秒，可能抢占最后一段。
let hostStart = Infinity
const { AmbientClock } = require('../dist/shared/pet-ambient.js')
for (const name of ['sample','reset']) {
  const fn = AmbientClock.prototype[name]
  AmbientClock.prototype[name] = function(now,...args) { return fn.call(this, Math.max(0, now - hostStart) + advance,...args) }
}
require('../dist/main/main.js')
const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(name, check) {
  // 四轮 4 秒呼吸之后才开始小动作，额外留出 20 帧和宿主调度时间。
  const deadline=Date.now()+22000
  do {
    const value = await check()
    if (value) return value
    await wait(35)
  } while (Date.now() < deadline)
  throw Error('Timed out: '+name)
}
const page = filename=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith(filename+'.html'))
async function verify() {
  await app.whenReady()
  await until('main',()=>page('index'))
  await page('index').webContents.executeJavaScript('desktopApi.pet.set(true)')
  await until('pet',()=>page('pet'))
  const pet=page('pet'), js=source=>pet.webContents.executeJavaScript(source)
  pet.webContents.on('console-message', (_e,level,message)=>{if(level>=2) console.error('[pet]',message)})
  const at=name=>js(`document.body.dataset.pose===${JSON.stringify(name)}`)
  const area=screen.getDisplayMatching(pet.getBounds()).workArea
  const outOfReach = { x: area.x + area.width / 2, y: area.y + area.height / 2 }
  let cursor = outOfReach
  screen.getCursorScreenPoint = () => cursor
  const dbg = pet.webContents.debugger
  dbg.attach('1.3')
  await dbg.sendCommand('Input.setIgnoreInputEvents', { ignore: true })
  const x=cursor.x>area.x+area.width/2 ? area.x+30 : area.x+area.width-210
  pet.setPosition(x,area.y+45)
  async function capture(name) {
    await until(name,()=>at(name))
    const pixels=(await js(`(()=>{const c=document.querySelector('canvas[data-layer=ambient]');return c && !c.hidden && c.getContext('2d').getImageData(0,0,c.width,c.height).data.filter((v,i)=>i%4===3&&v>150).length})()`))
    assert.ok(pixels>2000, name+' must paint character pixels')
    const shot=await pet.webContents.capturePage()
    fs.writeFileSync(path.join(output,name+'.png'),shot.toPNG())
  }
  await capture('ambient-gentle').catch(async error => {
    console.error('Ambient startup', await js(`({pose:document.body.dataset.pose,visibility:document.visibilityState,reduced:matchMedia('(prefers-reduced-motion:reduce)').matches,canvas:!!document.querySelector('[data-layer=ambient]')})`))
    throw error
  })
  const first=await js(`document.querySelector('[data-layer=ambient]').dataset.frame`)
  await until('gentle advances',()=>js(`document.querySelector('[data-layer=ambient]').dataset.frame!==${JSON.stringify(first)}`))
  const stillBounds = pet.getBounds()
  await js(`(() => {
    const trace = []
    const stats = { paints: 0, nearby: 0, firstAt: performance.now(), lastAt: 0, trace }
    window.__petIdleProbe = stats
    window.fishbonePet.onNearbyPointer(point => { if (point) stats.nearby++ })
    window.addEventListener('pet-painted', () => {
      const pose = document.body.dataset.pose
      const frame = Number(document.querySelector('[data-layer=ambient]').dataset.frame)
      stats.paints++
      stats.lastAt = performance.now()
      if (trace.at(-1)?.pose !== pose) trace.push({ pose, frame })
    })
  })()`)
  try {
    for (const key of ['hairpin', 'notebook', 'peek']) {
      const pose = `ambient-${key}`
      await until(pose, () => js(`document.body.dataset.pose === '${pose}' && Number(document.querySelector('[data-layer=ambient]').dataset.frame) >= 20`))
      await capture(pose)
      await until(`${pose} returns to H3`, () => at('ambient-gentle'))
    }
  } catch (error) {
    console.error('Idle motion trace', await js(`({ ...window.__petIdleProbe, now: performance.now(), visibility: document.visibilityState, work: document.body.dataset.workState, pose: document.body.dataset.pose, frame: document.querySelector('[data-layer=ambient]').dataset.frame })`))
    throw error
  }
  const { trace } = await js('window.__petIdleProbe')
  assert.deepEqual(trace.slice(1), ['hairpin', 'gentle', 'notebook', 'gentle', 'peek', 'gentle']
    .map(key => ({ pose: `ambient-${key}`, frame: 0 })))
  assert.deepEqual(pet.getBounds(), stillBounds, 'Idle fidgets keep the native window anchored')
  console.log('PASS native H3 idle and all three one-shots return to frame zero')
  function footprint(image, display) {
    const { width, height } = image.getSize()
    const pixels = image.toBitmap()
    let left = width, right = 0, top = height, sole = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] <= 128) continue
        left = Math.min(left, x); right = Math.max(right, x + 1)
        top = Math.min(top, y); sole = Math.max(sole, y + 1)
      }
    }
    assert.ok(right > left && sole > top)
    return { width: (right - left) * display.width / width, sole: display.top + sole * display.height / height }
  }
  async function idleFootprint() {
    // Reading the canvas in the same turn as the frame check avoids sampling an animated pose later.
    const sample = await until('H3 neutral frame footprint', () => js(`(() => {
      const canvas = document.querySelector('canvas[data-layer=ambient]')
      if (document.body.dataset.pose !== 'ambient-gentle' || canvas?.dataset.frame !== '0' || canvas.hidden) return false
      const { width, height, top } = canvas.getBoundingClientRect()
      return { pixels: canvas.toDataURL(), width, height, top }
    })()`))
    return footprint(nativeImage.createFromDataURL(sample.pixels), sample)
  }
  const standby = await idleFootprint()
  cursor = { x: stillBounds.x + 105, y: stillBounds.y + 120 }
  await until('pointer switches to interactive standing', () => at('rest'))
  const standingImage = nativeImage.createFromBuffer((await pet.webContents.capturePage()).toPNG())
  const interactive = footprint(standingImage, { width: stillBounds.width, height: stillBounds.height, top: 0 })
  assert.ok(Math.abs(standby.width - interactive.width) <= 1 && Math.abs(standby.sole - interactive.sole) <= 1,
    `Pointer changed the character footprint: ${JSON.stringify({ standby, interactive })}`)
  assert.deepEqual(pet.getBounds(), stillBounds)
  await until('visible H3 gaze layer', () => js(`!!document.querySelector('[data-layer=standingEyes]:not([hidden])')`))
  cursor = outOfReach
  const returned = await idleFootprint()
  assert.ok(Math.abs(returned.width - interactive.width) <= 1 && Math.abs(returned.sole - interactive.sole) <= 1,
    `Return to idle changed the character footprint: ${JSON.stringify({ interactive, returned })}`)
  console.log('PASS pointer entry and exit retain character registration', { standby, interactive, returned })
  // 恢复按真实时间推进，独立验证撒娇、角落移动和工作打断。
  hostStart=performance.now()
  advance+=91_000
  await capture('ambient-affection')
  advance+=310_000
  await until('corner walk',()=>at('ambient-corner-walk'))
  const anchor=pet.getBounds()
  // 用绘制事件验收实际播出的帧序；慢速截图或写盘不应决定测试采到哪些帧。
  await js(`window.cornerFrames=[]; addEventListener('pet-painted',()=>{
    const name=document.body.dataset.pose
    if(name!=='ambient-settle' && name!=='ambient-twig') return
    const frame=Number(document.querySelector('[data-layer=ambient]').dataset.frame)
    cornerFrames.push({name,frame})
  }); true`)
  const recording=[]
  async function record() {
    if(!process.env.FISHBONE_AMBIENT_CAPTURE) return
    const pose=await js(`({name:document.body.dataset.pose,frame:Number(document.querySelector('[data-layer=ambient]').dataset.frame)})`)
    const filename=`transition-${String(recording.length).padStart(3,'0')}.png`
    const time=Date.now(); fs.writeFileSync(path.join(output,filename),(await pet.webContents.capturePage()).toPNG())
    recording.push({...pose,time,filename})
  }
  for(let i=0;i<5;i++){await record();await wait(35)}
  advance+=45_000
  await until('corner settle',()=>at('ambient-settle'))
  while(await at('ambient-settle')) {await record();await wait(25)}
  const observed=await js(`cornerFrames.filter(f=>f.name==='ambient-settle').map(f=>f.frame)`)
  assert.ok(new Set(observed).size>=6 && observed.every((v,i)=>i===0 || v>=observed[i-1]),`settling pose advances once: ${observed}`)
  await capture('ambient-twig')
  for(let i=0;i<42;i++){await record();await wait(40)}
  const rubFrames=await js(`cornerFrames.filter(f=>f.name==='ambient-twig').map(f=>f.frame)`)
  assert.equal(new Set(rubFrames).size,6)
  assert.ok(rubFrames.some((v,i)=>i>0 && v===0 && rubFrames[i-1]===5),'rub loops without standing')
  if (recording.length) fs.writeFileSync(path.join(output,'transition.json'),JSON.stringify(recording))
  const corner=pet.getBounds()
  assert.ok(corner.y>anchor.y && corner.y+corner.height<=area.y+area.height)
  assert.ok(Math.min(corner.x-area.x,area.x+area.width-corner.x-corner.width)<=16)
  const { ActivityFeed }=require('../dist/main/activity-feed.js')
  const feed=new ActivityFeed(profile,'mcp')
  const op=feed.start({domain:'knowledge',subject:'document',action:'append'})
  await until('writing interrupts twig',()=>at('knowledge-writing'))
  advance+=320_000;await wait(240);assert.deepEqual(pet.getBounds(),corner)
  feed.finish(op,'succeeded'); feed.close()
  await until('receipt ends',()=>js(`document.body.dataset.workState==='idle'`))
  await dbg.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await until('reduced',()=>js(`matchMedia('(prefers-reduced-motion:reduce)').matches && document.querySelector('canvas[data-layer=ambient]').hidden`))
  advance+=320_000;await wait(250);assert.deepEqual(pet.getBounds(),corner);assert.ok(await at('rest'))
  dbg.detach();console.log('PASS ambient native movement, artwork, work priority, reduced motion',{anchor,corner,output})
}
verify().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
