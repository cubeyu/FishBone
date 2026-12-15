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
async function until(name, check, timeoutMs = 22000) { // timeoutMs允许完整睡眠往返使用更长观察窗口；返回首个真值。
  // 四轮 4 秒呼吸之后才开始小动作，额外留出 20 帧和宿主调度时间。
  const deadline=Date.now()+timeoutMs
  do {
    const value = await check()
    if (value) return value
    await wait(15)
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
  await until('decoded pet layers', () => js(`document.body.dataset.engine === 'layers'`))
  // 冷启动解码时间不属于静置。通过正常的移入、移出消息开始一个完整可见周期。
  pet.webContents.send('pet:nearby-pointer', { x: 150, y: 100 })
  pet.webContents.send('pet:nearby-pointer', null)
  await until('interactive before idle', () => at('rest'))
  async function capture(name, peak) { // 可选峰值格；从实际绘制事件取样，避免多次IPC让截图错过接触帧。
    await until(name,()=>at(name))
    const pixels=(await js(`(()=>{const c=document.querySelector('canvas[data-layer=ambient]');return c && !c.hidden && c.getContext('2d').getImageData(0,0,c.width,c.height).data.filter((v,i)=>i%4===3&&v>150).length})()`))
    assert.ok(pixels>2000, name+' must paint character pixels')
    if (peak !== undefined) await js(`new Promise((resolve, reject) => {
      const canvas = document.querySelector('[data-layer=ambient]') // 同一画布在姿势切换后复用，须同时核对格号与动作。
      const finish = () => { removeEventListener('pet-painted', read); clearTimeout(limit) }
      const limit = setTimeout(() => { finish(); reject(Error('missed ${name} peak')) }, 5000)
      function read() {
        if (document.body.dataset.pose !== '${name}' || Math.abs(Number(canvas.dataset.frame) - ${peak}) > 1) return
        finish(); resolve(Number(canvas.dataset.frame))
      }
      addEventListener('pet-painted', read); read()
    })`)
    const shot=await pet.webContents.capturePage()
    // 峰值已由上面的绘制事件核实。合成器返回截图耗时不定，不能拿返回时的格号冒充截图格号。
    assert.ok(await at(name), name + ' changed during native capture')
    fs.writeFileSync(path.join(output,name+'.png'),shot.toPNG())
  }
  // 在首张截图前监听，否则首段等待会被截屏和IPC耗时截短。
  await js(`(() => {
    const trace = [] // 实际绘制的姿势切换，不预设随机顺序。
    const ends = { 'ambient-hairpin': 63, 'ambient-notebook': 98, 'ambient-peek': 97, 'ambient-sleepy': 49 } // 既有图集的收尾格。
    const stats = { paints: 0, nearby: 0, firstAt: performance.now(), lastAt: 0, trace, shots: {}, sleepFrames: [], wakeTrace: [], watchWake: false, gazeAt: null } // 仅保存端点图片与轻量帧序。
    window.__petIdleProbe = stats
    window.fishbonePet.onNearbyPointer(point => { if (point) stats.nearby++ })
    window.addEventListener('pet-painted', () => {
      const { pose, blink } = document.body.dataset // 以产品最终提交的数据为准。
      if (!trace.length && pose !== 'ambient-gentle') return
      const canvas = document.querySelector('[data-layer=ambient]') // 只在端点导出实际绘制画布。
      const frame = Number(canvas.dataset.frame) // 每次绘制实际使用的图集格号。
      const time = performance.now() // 同一渲染单调时钟用于间隔和眨眼时序。
      stats.paints++
      stats.lastAt = time
      if (trace.at(-1)?.pose !== pose) trace.push({ pose, frame, time })
      if (ends[pose] !== undefined && (frame === 0 || frame === ends[pose])) {
        const key = pose + (frame === 0 ? '-first' : '-last') // 首尾只存一次，避免重复编码。
        if (!stats.shots[key]) stats.shots[key] = canvas.toDataURL()
      }
      if (pose === 'ambient-sleep' && stats.sleepFrames.at(-1)?.frame !== frame) stats.sleepFrames.push({ frame, time })
      if (stats.watchWake && (pose === 'ambient-wake' || pose === 'rest')) {
        const last = stats.wakeTrace.at(-1) // 合并连续相同状态，保留精确切换时间。
        if (!last || last.pose !== pose || last.blink !== blink) stats.wakeTrace.push({ pose, blink, time })
        if (pose === 'rest' && blink === 'open' && stats.gazeAt === null) {
          const eyes = document.querySelector('[data-layer=standingEyes]') // 读取实际瞳孔图层，不能只把恢复可见当作跟随。
          const body = document.querySelector('[data-layer=standing]') // 消除身体自身旋转对眼睛偏移的影响。
          if (eyes && body && !eyes.hidden) {
            const eyeMatrix = new DOMMatrix(eyes.style.transform) // 当前可见眼睛的绘制矩阵。
            const bodyMatrix = new DOMMatrix(body.style.transform) // 当前站姿身体的绘制矩阵。
            if ((eyeMatrix.e - bodyMatrix.e) * bodyMatrix.a + (eyeMatrix.f - bodyMatrix.f) * bodyMatrix.b > 0.05) stats.gazeAt = time
          }
        }
      }
    })
  })()`)
  await capture('ambient-gentle').catch(async error => {
    console.error('Ambient startup', await js(`({pose:document.body.dataset.pose,visibility:document.visibilityState,reduced:matchMedia('(prefers-reduced-motion:reduce)').matches,canvas:!!document.querySelector('[data-layer=ambient]')})`))
    throw error
  })
  const first=await js(`document.querySelector('[data-layer=ambient]').dataset.frame`)
  await until('gentle advances',()=>js(`document.querySelector('[data-layer=ambient]').dataset.frame!==${JSON.stringify(first)}`))
  const stillBounds = pet.getBounds()
  const peaks = { 'ambient-hairpin': 31, 'ambient-notebook': 49, 'ambient-peek': 38, 'ambient-sleepy': 27 } // 每种动作的已知接触峰值。
  const seen = new Set() // 一轮必须恰好消费三种随机小动作及一次短打盹。
  try {
    while (seen.size < 4) {
      const pose = await until('next random idle motion', () => js(`(() => {
        const pose = document.body.dataset.pose
        return ${JSON.stringify(Object.keys(peaks))}.includes(pose) && pose
      })()`)) // 读取实际次序，不能依固定顺序等待。
      assert.ok(!seen.has(pose), 'motion repeated before completing the round: ' + pose)
      seen.add(pose)
      await capture(pose, peaks[pose])
      await until(`${pose} returns to H3`, () => at('ambient-gentle'))
    }
  } catch (error) {
    console.error('Idle motion trace', await js(`({ ...window.__petIdleProbe, shots: Object.keys(window.__petIdleProbe.shots), now: performance.now(), visibility: document.visibilityState, work: document.body.dataset.workState, pose: document.body.dataset.pose, frame: document.querySelector('[data-layer=ambient]').dataset.frame })`))
    throw error
  }
  const { trace, shots } = await js('window.__petIdleProbe') // 端点图片由绘制事件当帧采集，避免原生截图耗时漏掉40ms端点。
  fs.writeFileSync(path.join(output, 'idle-trace.json'), JSON.stringify(trace, null, 2))
  const motions = trace.filter(item => Object.hasOwn(peaks, item.pose)) // 保留真实随机排列。
  assert.equal(motions.length, 4)
  assert.deepEqual(motions.filter(item => item.pose !== 'ambient-sleepy').map(item => item.pose).sort(),
    ['ambient-hairpin', 'ambient-notebook', 'ambient-peek'])
  assert.equal(motions[2].pose, 'ambient-sleepy', 'short sleepy belongs to the third quiet interval')
  assert.deepEqual(trace.map(item => item.pose), ['ambient-gentle', ...motions.flatMap(item => [item.pose, 'ambient-gentle'])],
    'one round must have no extra pose transitions')
  for (const [index, motion] of motions.entries()) { // 所有起手、收尾、回呼吸逐项验收。
    assert.equal(motion.frame, 0, motion.pose + ' starts at frame zero')
    const next = trace[trace.indexOf(motion) + 1] // 自然完成后必须回呼吸第0格。
    assert.equal(next?.pose, 'ambient-gentle')
    assert.equal(next.frame, 0)
    const previous = trace[trace.indexOf(motion) - 1] // 首次整张呼吸图集上传到画布有时晚于帧钟起点。
    const quiet = motion.time - previous.time + (index === 0 ? previous.frame * 40 : 0) // 仅首个观测点按实际格号还原；后续切换仍须命中第0格。
    const expectedQuiet = [16000, 16000, 8000, 4000][index] // 第三段16秒由两轮呼吸、4秒打盹、一轮呼吸组成。
    assert.ok(Math.abs(quiet - expectedQuiet) <= 400,
      'quiet interval changed: ' + JSON.stringify({ pose: motion.pose, quiet, expectedQuiet }))
    for (const edge of ['first', 'last']) { // 每种动作导出实际首尾图，不拿峰值代替。
      const key = motion.pose + '-' + edge // 与现有峰值截图共享名称前缀。
      assert.ok(shots[key], 'missing painted endpoint: ' + key)
      fs.writeFileSync(path.join(output, key + '.png'), nativeImage.createFromDataURL(shots[key]).toPNG())
    }
  }
  assert.ok(Math.abs(motions[3].time - motions[2].time - 8000) <= 400, 'sleepy must replace one breath without extending the third interval')
  assert.deepEqual(pet.getBounds(), stillBounds, 'Idle fidgets keep the native window anchored')
  console.log('PASS native H3 random idle order, painted endpoints and peaks', motions)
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
  await capture('ambient-affection', 24)
  await until('affection finishes before sleep', () => at('rest'))
  advance+=35_000
  await capture('ambient-sleep', 27)
  await until('sleep slowly rocks down and back up', () => js(`(() => {
    const frames = window.__petIdleProbe.sleepFrames
    const peak = frames.findIndex(item => item.frame === 27)
    const low = frames.findIndex((item, index) => index > peak && item.frame === 23)
    return peak >= 0 && low > peak && frames.some((item, index) => index > low && item.frame === 27 && item.time - frames[0].time >= 5000)
  })()`), 30000)
  const sleeping = await js('window.__petIdleProbe.sleepFrames') // 检查完整入睡和慢速往返，超过4秒短打盹时长。
  const sleepPeak = sleeping.findIndex(item => item.frame === 27) // 首次闭眼终点之后只能停留23..27。
  assert.deepEqual(sleeping.slice(0, sleepPeak + 1).map(item => item.frame), Array.from({ length: 28 }, (_, index) => index))
  assert.ok(sleeping.slice(sleepPeak + 1).every(item => item.frame >= 23 && item.frame <= 27))
  assert.ok(sleeping.slice(sleepPeak + 1).some((item, index, frames) => index > 0 && item.time - frames[index - 1].time >= 100), 'sleep hold must advance slowly')
  assert.ok(await at('ambient-sleep'))
  assert.deepEqual(pet.getBounds(), stillBounds, 'long sleep keeps the native window anchored')
  await js('window.__petIdleProbe.watchWake = true')
  cursor = { x: stillBounds.x + 150, y: stillBounds.y + 100 }
  await capture('ambient-wake', 35)
  await until('wake returns to interactive standing', () => at('rest'))
  await until('wake blink finishes', () => js(`window.__petIdleProbe.wakeTrace.filter(item => item.pose === 'rest').map(item => item.blink).join(',') === 'open,half,closed,half,open'`), 2000)
  const waking = await js('window.__petIdleProbe.wakeTrace') // 同一页面时钟消除主进程轮询与IPC延迟。
  const lids = waking.filter(item => item.pose === 'rest') // 唤醒完成后的第一轮眨眼。
  assert.equal(waking[0]?.pose, 'ambient-wake')
  assert.ok(lids[1].time - lids[0].time >= 200 && lids[1].time - lids[0].time <= 520,
    'wake blink should start about 260ms after interactive rest: ' + JSON.stringify(lids))
  const gazeAt = await js('window.__petIdleProbe.gazeAt') // 右侧指针对应的瞳孔偏移必须先于半闭眼首帧。
  assert.ok(gazeAt !== null && gazeAt < lids[1].time, 'standing gaze must follow the pointer before the wake blink')
  assert.ok(await js(`!!document.querySelector('[data-layer=standingEyes]:not([hidden])')`), 'wake restores the standing gaze layer')
  fs.writeFileSync(path.join(output, 'ambient-awake.png'), (await pet.webContents.capturePage()).toPNG())
  fs.writeFileSync(path.join(output, 'sleep-wake-trace.json'), JSON.stringify({ sleeping, waking, gazeAt }, null, 2))
  await js('window.__petIdleProbe.watchWake = false')
  cursor = outOfReach
  await until('wake returns to idle', () => at('ambient-gentle'))
  console.log('PASS long sleep, pointer wake and delayed blink', { sleeping, waking })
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
  assert.ok(new Set(observed).size>=18 && observed.every((v,i)=>i===0 || v>=observed[i-1]),`settling pose advances once: ${observed}`)
  await capture('ambient-twig')
  for(let i=0;i<42;i++){await record();await wait(40)}
  const rubFrames=await js(`cornerFrames.filter(f=>f.name==='ambient-twig').map(f=>f.frame)`)
  assert.equal(new Set(rubFrames).size,18)
  assert.ok(rubFrames.some((v,i)=>i>0 && v===0 && rubFrames[i-1]===17),'rub loops without standing')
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
