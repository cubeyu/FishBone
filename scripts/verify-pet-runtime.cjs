// After building the app, run in a desktop session (Electron 39):
// FISHBONE_PET_OUTPUT="$(mktemp -d)" env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/verify-pet-runtime.cjs
// Reports and native screenshots are retained. A new isolated temp profile is created on every run.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { app, BrowserWindow, nativeImage, session } = require('electron')

const root = path.resolve(__dirname, '..')
const output = process.env.FISHBONE_PET_OUTPUT ? path.resolve(process.env.FISHBONE_PET_OUTPUT) : fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-pet-proof-'))
fs.mkdirSync(output, { recursive: true })
assert.equal(fs.readdirSync(output).length, 0, 'Choose an empty output directory for this run')
const profileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-pet-runtime-'))
const profile = path.join(profileRoot, 'profile')
fs.mkdirSync(profile)
app.setPath('userData', profile)
process.env.FISHBONE_USER_DATA = profile
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
const idleSeconds = Number(process.env.FISHBONE_PET_IDLE_SECONDS || 26)
assert.ok(Number.isInteger(idleSeconds) && idleSeconds >= 24 && idleSeconds <= 120, 'Use 24–120 seconds for passive idle sampling')
const report = { pass: false, profile, output, electron: process.versions.electron, platform: `${process.platform}-${process.arch}`, osRelease: os.release(), logicalCpus: os.cpus().length, startedAt: new Date().toISOString() }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const page = name => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(`/${name}.html`))
const read = (win, expression) => win.webContents.executeJavaScript(expression)
async function until(label, check, timeout = 15000, interval = 25) {
  const end = performance.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await pause(interval)
  } while (performance.now() < end)
  throw new Error(`Timeout: ${label}`)
}

// Listen for the production renderer's completed-paint event. Counting frame submissions
// keeps the observer passive between blinks, with no renderer polling during idle samples.
function installPaintObserver() {
  const state = { paints: 0, transitions: [], gaze: 0, feedback: [] }
  function observe() {
    const { blink, pose } = document.body.dataset
    const last = state.transitions.at(-1)
    if (!last || last.blink !== blink || last.pose !== pose) state.transitions.push({ at: performance.now(), blink, pose })
  }
  observe()
  window.addEventListener('pet-painted', () => { state.paints++; observe() })
  window.fishbonePet.onGaze(() => { state.gaze++ })
  window.fishbonePet.onFeedback(kind => state.feedback.push(kind))
  window.__fishboneRuntimeProbe = state
  return true
}

async function capture(win, file) {
  const image = await win.webContents.capturePage()
  const png = image.toPNG()
  fs.writeFileSync(path.join(output, file), png)
  // Decode the exported PNG at scale factor 1 so pixel dimensions unambiguously match this buffer.
  const decoded = nativeImage.createFromBuffer(png)
  const { width, height } = decoded.getSize()
  const pixels = decoded.toBitmap()
  assert.equal(width * height * 4, pixels.length)
  return { pixels, width, height }
}

function countVisible(image) {
  let opaque = 0, clear = 0
  for (let i = 3; i < image.pixels.length; i += 4) {
    if (image.pixels[i] > 128) opaque++
    if (image.pixels[i] < 10) clear++
  }
  assert.ok(opaque > 500 && clear > 500, 'Expected both the visible character and transparent desktop margin')
  return { opaque, clear, width: image.width, height: image.height }
}

async function gazeCapture(win, x, file) {
  // Restrict comparisons to static, eyes-open frames. Observer checks exclude mixed blink/idle frames.
  const stable = () => read(win, `document.body.dataset.pose === 'rest' && document.body.dataset.blink === 'open'`)
  for (let attempt = 0; attempt < 5; attempt++) {
    await until('open resting eyes', stable)
    win.webContents.send('pet:gaze', { x, y: 0 })
    await pause(450)
    if (!(await stable())) continue
    const image = await capture(win, file)
    if (await stable()) return image
  }
  throw new Error(`Could not capture stable open eyes for ${file}`)
}
function gazeDifference(left, right) {
  assert.deepEqual([left.width, left.height], [right.width, right.height])
  let changed = 0, examined = 0
  for (let y = Math.floor(left.height * .15); y < left.height * .52; y++) {
    for (let x = Math.floor(left.width * .16); x < left.width * .84; x++) {
      const i = 4 * (y * left.width + x)
      if (Math.min(left.pixels[i + 3], right.pixels[i + 3]) < 200) continue
      examined++
      if ([0, 1, 2].some(c => Math.abs(left.pixels[i + c] - right.pixels[i + c]) >= 8)) changed++
    }
  }
  assert.ok(changed >= Math.max(16, Math.ceil(examined * .001)), `No visible gaze response (${changed}/${examined} opaque upper-character pixels changed)`)
  return { changed, examined, perChannelThreshold: 8, region: 'upper character; visible gaze response includes both head and eyes' }
}

async function sampleProcesses(seconds, petPid) {
  const samples = []
  const start = performance.now()
  let previous = app.getAppMetrics()
  let prevTime = start
  for (let i = 0; i < seconds; i++) {
    await pause(1000)
    const metrics = app.getAppMetrics()
    const now = performance.now()
    const group = list => {
      let cpu = 0, kb = 0
      for (const m of list) {
        const prev = previous.find(p => p.pid === m.pid && p.creationTime === m.creationTime)
        const delta = m.cpu.cumulativeCPUUsage - prev?.cpu.cumulativeCPUUsage
        cpu += Number.isFinite(delta) ? Math.max(0, delta) * 100000 / (now - prevTime) : m.cpu.percentCPUUsage * os.availableParallelism()
        kb += m.memory.workingSetSize
      }
      return { cpuOneCorePct: +cpu.toFixed(2), workingSetMiB: +(kb / 1024).toFixed(2) }
    }
    const pet = metrics.filter(m => m.pid === petPid)
    if (petPid) assert.equal(pet.length, 1, 'Pet renderer disappeared during idle sampling')
    samples.push({ elapsedMs: Math.round(now - start), app: group(metrics), pet: petPid ? group(pet) : null })
    prevTime = now; previous = metrics
  }
  function summarize(key) {
    const rows = samples.map(s => s[key]).filter(Boolean)
    if (!rows.length) return null
    const mean = field => +(rows.reduce((sum, r) => sum + r[field], 0) / rows.length).toFixed(2)
    return { meanCpuOneCorePct: mean('cpuOneCorePct'), meanWorkingSetMiB: mean('workingSetMiB'), peakWorkingSetMiB: Math.max(...rows.map(r => r.workingSetMiB)) }
  }
  return { durationMs: Math.round(prevTime - start), app: summarize('app'), pet: summarize('pet'), samples }
}

function observeBlink(transitions) {
  const sequence = transitions.filter((t, i, a) => !i || t.blink !== a[i - 1].blink)
  const cycles = []
  for (let i = 0; i + 4 < sequence.length; i++) {
    const blink = sequence.slice(i, i + 5)
    if (blink.map(t => t.blink).join(',') === 'open,half,closed,half,open') cycles.push(blink[1].at)
  }
  const intervalsMs = cycles.slice(1).map((t, i) => Math.round(t - cycles[i]))
  // Intervals are observational evidence; randomness cannot be proven from a short run.
  return { completeCycles: cycles.length, intervalsMs, transitions: sequence }
}

async function exerciseSave(main, win, kind, save, list) {
  const result = await read(main, save)
  assert.ok(result?.id)
  assert.ok((await read(main, list)).some(item => item.id === result.id), `${kind} fixture missing after save`)
  await until(`${kind} feedback`, () => read(win, `document.body.dataset.feedback === '${kind}' && document.body.dataset.pose === '${kind}' && !!document.querySelector('.response')?.textContent`))
  // 真实落库触发后等到本轮反馈峰值，不能在刚收到消息的站姿截取证据。
  const peak = kind === 'requirement' ? 9 : 13 // 灵感接掌窗口13..15格。
  const sample = () => read(win, `(() => {
    const canvas = document.querySelector('canvas[data-layer=ambient]')
    const spark = document.querySelector('.spark'), main = document.querySelector('main')
    const frame = Number(canvas?.dataset.frame)
    if (document.body.dataset.pose !== '${kind}' || !canvas || canvas.hidden) return false
    const visible = [...document.querySelectorAll('.layers img, main canvas')].filter(node => !node.hidden).map(node => node.dataset.layer)
    const box = spark.getBoundingClientRect(), origin = main.getBoundingClientRect()
    return { frame, visible, opacity: Number(getComputedStyle(spark).opacity),
      x: (box.x + box.width / 2 - origin.x) * 210 / origin.width,
      y: (box.y + box.height / 2 - origin.y) * 360 / origin.height,
      width: box.width, height: box.height }
  })()`)
  const before = await until(`${kind} peak frame`, async () => {
    const current = await sample() // 读取当前帧与单层状态，10ms采样避免漏掉40ms峰值。
    return current && current.frame === peak ? current : false
  }, 3000, 10)
  assert.deepEqual(before.visible, ['ambient'], 'feedback must have one body and embedded eyes only')
  if (kind === 'inspiration') {
    const stars = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/pet/art/production/ambient/inspiration-star.json'), 'utf8')) // 以美术实际元数据核对星心。
    assert.ok(Math.abs(before.x - stars[peak][0]) < .1 && Math.abs(before.y - stars[peak][1]) < .1)
    assert.ok(Math.abs(before.x - 37) <= 4 && Math.abs(before.y - 187) <= 4, 'contact star must meet palm')
    assert.ok(before.opacity > 0 && Math.abs(before.opacity - stars[peak][2]) < .01)
    assert.ok(Math.abs(before.width - 11) < .1 && Math.abs(before.height - 11) < .1, 'star stays 11 DIP')
  } else assert.equal(before.opacity, 0)
  const screenshot = countVisible(await capture(win, `${kind}.png`)) // 保存原生截图与透明边界证据。
  const after = await sample() // 截图耗时不得跨出接掌窗口或需求峰值附近。
  assert.ok(after && after.frame >= peak && after.frame <= (kind === 'inspiration' ? 15 : 11), `${kind} screenshot missed peak`)
  assert.deepEqual(after.visible, ['ambient'])
  if (kind === 'inspiration') assert.ok(after.opacity > 0)
  report[kind + 'Peak'] = { before, after, screenshot }

  await until(`${kind} recovery`, () => read(win, `!document.body.dataset.feedback && document.body.dataset.pose === 'rest'`))
}

function resourceSummary(urls) {
  const unique = [...new Set(urls)]
  assert.ok(unique.some(u => u.endsWith('/pet.html')), 'Missing pet navigation in request observation')
  assert.deepEqual(unique.filter(u => /\.(glb|gltf)(?:[?#]|$)|^data:model\/gltf/i.test(u)), [], 'The production pet requested a 3D model')
  const dir = path.resolve(root, 'dist/renderer')
  const assets = unique.filter(u => u.startsWith('app://bundle/')).map(u => {
    const name = decodeURIComponent(new URL(u).pathname).replace(/^\/+/, '')
    const file = path.resolve(dir, name)
    assert.ok(file.startsWith(dir + path.sep))
    return { name, bytes: fs.statSync(file).size }
  })
  assert.ok(assets.some(a => /\.(png|webp|avif)$/i.test(a.name)), 'Missing local 2D art requests')
  return { distinctRequests: unique.length, assets, totalLocalBytes: assets.reduce((sum, a) => sum + a.bytes, 0) }
}

async function verify() {
  require(path.join(root, 'dist/main/main.js'))
  await app.whenReady()
  const main = await until('main window', () => page('index'))
  await until('main preload', () => read(main, '!!window.desktopApi?.pet'))
  assert.equal(await read(main, 'desktopApi.pet.get()'), false)
  assert.equal(await read(main, 'desktopApi.storageMode()'), 'sqlite')
  const requests = []
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    requests.push({ id: details.webContentsId, url: details.url })
    done({})
  })
  report.method = { startup: 'One enable via desktopApi.pet.set(true), warm main app with fresh profile, to first visible painted/input-ready frame.', idle: 'Main window visible. Sample the app with the pet disabled and then with its production idle sequence active. Observe blinks and gaze separately while the pointer is nearby.', cpu: 'CPU time delta / wall time ×100, normalized to one core (Electron percentCPUUsage fallback). Working set MiB as reported by Electron. App sum includes shared pages in multiple processes.', size: 'Unique requested app:// resources, local dist/renderer file bytes. Pet resource timing supplements native webRequest.', paint: 'pet-painted events emitted by the renderer after render submission.' }
  await pause(1000)
  report.disabledIdle = await sampleProcesses(4)
  const start = performance.now()
  await read(main, 'desktopApi.pet.set(true)')
  const pet = await until('pet window', () => page('pet'))
  await until('visible rendered input-ready pet', () => pet.isVisible() && read(pet, `!!document.body.dataset.engine && document.body.dataset.petInput === 'ready'`))
  report.enableToUsableMs = +(performance.now() - start).toFixed(1)
  assert.equal(pet.isFocusable(), false)
  assert.equal(await read(main, 'desktopApi.pet.get()'), true)
  report.window = { dip: pet.getContentBounds(), engine: await read(pet, 'document.body.dataset.engine'), art: await read(pet, 'document.body.dataset.art || null'), devicePixelRatio: await read(pet, 'devicePixelRatio'), pid: pet.webContents.getOSProcessId(), readyFrame: countVisible(await capture(pet, 'ready.png')) }
  if (process.env.FISHBONE_PET_EXPECT_ART) assert.equal(report.window.art, process.env.FISHBONE_PET_EXPECT_ART)
  if (process.env.FISHBONE_PET_EXPECT_ENGINE) assert.equal(report.window.engine, process.env.FISHBONE_PET_EXPECT_ENGINE)
  await read(pet, `(${installPaintObserver.toString()})()`)
  // Honor OS accessibility: animation assertions need a normal-motion session; report an explicit failure if reduced.
  assert.equal(await read(pet, `matchMedia('(prefers-reduced-motion: reduce)').matches`), false, 'Run this animated probe in a desktop session with reduced motion off')
  await pause(1000)
  const observation = () => read(pet, 'structuredClone(window.__fishboneRuntimeProbe)')
  const beforeIdle = await observation()
  report.enabledIdle = await sampleProcesses(idleSeconds, report.window.pid)
  const afterIdle = await observation()
  report.enabledIdle.paintEvents = afterIdle.paints - beforeIdle.paints
  report.enabledIdle.paintEventsPerSecond = +(report.enabledIdle.paintEvents * 1000 / report.enabledIdle.durationMs).toFixed(2)
  report.enabledIdle.gazeMessages = afterIdle.gaze - beforeIdle.gaze
  const nearSince = await read(pet, 'performance.now()')
  const keepPointerNear = () => pet.webContents.send('pet:nearby-pointer', { x: 0, y: 0 })
  keepPointerNear()
  const nearTimer = setInterval(keepPointerNear, 3000)
  try {
    report.blink = await until('two spontaneous interaction-rig blinks', async () => {
      const { transitions } = await observation()
      const blink = observeBlink(transitions.filter(t => t.at >= nearSince && t.pose === 'rest'))
      return blink.completeCycles >= 2 ? blink : false
    }, 18_000, 250)
    const left = await gazeCapture(pet, -1, 'gaze-left.png')
    const right = await gazeCapture(pet, 1, 'gaze-right.png')
    report.gaze = gazeDifference(left, right)
  } finally {
    clearInterval(nearTimer)
  }
  const project = await read(main, `desktopApi.projects.create({name:'Pet runtime probe'})`)
  const id = JSON.stringify(project.id)
  await exerciseSave(main, pet, 'requirement', `desktopApi.requirements.create(${id},{title:'Runtime probe requirement',description:'Fixture'})`, `desktopApi.requirements.list(${id})`)
  await exerciseSave(main, pet, 'inspiration', `desktopApi.inspirations.create({content:'Runtime probe inspiration',projectId:${id},status:'storage'})`, `desktopApi.inspirations.list(${id})`)
  const failedSave = await read(main, `desktopApi.inspirations.create(null).then(() => false, () => true)`)
  assert.ok(failedSave, 'Invalid inspiration fixture must fail to persist')
  await pause(100)
  report.savedFeedback = (await observation()).feedback
  assert.deepEqual(report.savedFeedback, ['requirement', 'inspiration'])
  const observed = requests.filter(r => r.id === pet.webContents.id).map(r => r.url)
  const timing = await read(pet, `performance.getEntriesByType('resource').map(e=>e.name)`)
  report.resources = resourceSummary([...observed, ...timing])
  await read(main, 'desktopApi.pet.set(false)')
  await until('dispose pet window and WebContents', () => pet.isDestroyed() && !page('pet'))
  assert.equal(await read(main, 'desktopApi.pet.get()'), false)
  report.pass = true
}

const watchdog = setTimeout(() => finish(new Error('Probe exceeded global timeout')), (idleSeconds + 100) * 1000)
function finish(error) {
  clearTimeout(watchdog)
  if (error) { report.error = error.stack || String(error); console.error(report.error) }
  report.finishedAt = new Date().toISOString()
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`${report.pass ? 'PASS' : 'FAIL'} pet runtime: ${path.join(output, 'report.json')}`)
  app.exit(error ? 1 : 0)
}
verify().then(() => finish()).catch(finish)
