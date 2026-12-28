'use strict'

// 构建后运行。仅使用临时目录，复用真实主进程、preload、渲染层和目录监听。
const { app, BrowserWindow, session, shell } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-material-native-'))
const profile = path.join(tmp, 'profile')
const projects = path.join(tmp, 'projects')
const root = path.join(projects, 'Asset', 'Collect')
fs.mkdirSync(profile)
fs.mkdirSync(root, { recursive: true })
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ defaultProjectDir: projects, language: 'zh-CN' }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({ enabled: false, http: { enabled: false } }))
app.setPath('userData', profile)
Object.assign(process.env, { HOME: profile, USERPROFILE: profile, FISHBONE_USER_DATA: profile, FISHBONE_ALLOW_MULTI: '1', FISHBONE_TELEMETRY: 'off' })
delete process.env.VITE_DEV_SERVER_URL
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
let revealed
shell.showItemInFolder = (target) => { revealed = target }
app.on('browser-window-created', (_event, win) => {
  win.hide()
  win.show = win.focus = win.moveTop = () => {}
  win.webContents.setBackgroundThrottling(false)
})
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_details, done) => done({ cancel: true }))
})

const mainReady = new Promise((resolve) => {
  app.on('browser-window-created', (_event, win) => {
    win.webContents.once('did-finish-load', () => {
      if (win.webContents.getURL().endsWith('/index.html')) resolve(win)
    })
  })
})
require('../dist/main/main.js')

async function verifyExternalDrop(main, ui, until) {
  // 让 Chromium 持有真实 File，只拒绝主进程按路径读取，模拟从微信等受保护目录拖入。
  const inputs = ['普通', '受限', '复制失败'].map(dir => path.join(tmp, dir, '同名.jpg'))
  const contents = [Buffer.from('normal'), Buffer.alloc(2 * 1024 * 1024 + 3, 0xab), Buffer.from('copy denied')]
  for (const [i, file] of inputs.entries()) {
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, contents[i])
  }
  const debug = main.webContents.debugger
  const { lstat, copyFile } = fs.promises
  debug.attach()
  try {
    await ui(`document.body.insertAdjacentHTML('beforeend', '<input type="file" multiple hidden id="drop-test">')`)
    const { root: doc } = await debug.sendCommand('DOM.getDocument')
    const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: doc.nodeId, selector: '#drop-test' })
    await debug.sendCommand('DOM.setFileInputFiles', { nodeId, files: inputs })
    assert.deepEqual(await ui(`Array.from(document.querySelector('#drop-test').files, f => window.desktopApi.file.pathFor(f))`), inputs)
    fs.promises.lstat = async (file, ...args) => {
      if (file === inputs[1]) throw Object.assign(new Error('EPERM: denied'), { code: 'EPERM' })
      return lstat(file, ...args)
    }
    fs.promises.copyFile = async (file, ...args) => {
      if (file === inputs[2]) throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' })
      return copyFile(file, ...args)
    }
    await ui(`(() => {
      const dataTransfer = new DataTransfer()
      const input = document.querySelector('#drop-test')
      for (const file of input.files) dataTransfer.items.add(file)
      input.remove()
      document.querySelector('.collections').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
      dataTransfer.items.clear()
    })()`)
    await until(`[...document.querySelectorAll('.toast-item')].some(el => el.textContent.includes('导入'))`)
    assert.deepEqual(fs.readdirSync(root).filter(name => name.endsWith('.jpg')).sort(), ['同名-2.jpg', '同名-3.jpg', '同名.jpg'])
    for (const [i, name] of ['同名.jpg', '同名-2.jpg', '同名-3.jpg'].entries()) {
      assert.deepEqual(fs.readFileSync(path.join(root, name)), contents[i])
    }
    await until(`document.querySelectorAll('[data-material-id]').length === 3`)
    console.log('PASS Electron: mixed file drop, denied stat/copy, exact bytes and same-name collisions')

    await ui(`window.desktopApi.materials.foldersCreate('微信拖入')`)
    await ui(`window.dispatchEvent(new Event('fb:materials-changed'))`)
    await until(`document.querySelector('.mat-tree .kb-dir-name') && [...document.querySelectorAll('.mat-tree .kb-dir-name')].some(el => el.textContent === '微信拖入')`)
    await ui(`(() => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([], '无法读取.jpg'))
      dataTransfer.items.add(new File(['drop contents'], '没有路径.txt'))
      const row = [...document.querySelectorAll('.mat-tree .kb-dir')].find(el => el.querySelector('.kb-dir-name')?.textContent === '微信拖入')
      row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    })()`)
    await until(`[...document.querySelectorAll('.toast-item')].some(el => el.textContent.includes('另存到本地'))`)
    const target = path.join(root, '微信拖入')
    assert.deepEqual(fs.readdirSync(target), ['没有路径.txt'])
    assert.equal(fs.readFileSync(path.join(target, '没有路径.txt'), 'utf8'), 'drop contents')
    assert.equal((await ui(`window.desktopApi.materials.list()`)).length, 4)
    console.log('PASS Electron: pathless file drop into sidebar, actionable read error, no empty placeholder')
  } finally {
    fs.promises.lstat = lstat
    fs.promises.copyFile = copyFile
    debug.detach()
  }
}

async function exercise() {
  const main = await mainReady
  const ui = (script) => main.webContents.executeJavaScript(script)
  // 等待 React 提交 DOM 变化，不靠固定延迟放行。
  const until = (expr) => ui(`new Promise((resolve, reject) => {
    const observer = new MutationObserver(check)
    const timeout = setTimeout(() => { observer.disconnect(); reject(new Error(${JSON.stringify(expr)})) }, 8000)
    function check() { if (${expr}) { clearTimeout(timeout); observer.disconnect(); resolve(true) } }
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
    check()
  })`)
  const click = async (selector) => {
    const node = `document.querySelector(${JSON.stringify(selector)})`
    await until(`${node} && !${node}.disabled`)
    await ui(`${node}.click()`)
  }
  if (process.argv.includes('--bench-drag')) {
    return require('./bench-material-drag.cjs')({ root, ui, click, until })
  }
  await click('.fn-collections')
  // 筛选条本身必须透明，只有搜索框和按钮保留底色；滚动容器与筛选条分离。
  await until(`document.querySelector('.collections > .calls-head .collections-search')`)
  const toolbar = await ui(`(() => {
    const header = document.querySelector('.collections > .calls-head')
    const search = header.querySelector('.collections-search')
    const button = header.querySelector('.set-btn')
    return {
      headerBg: getComputedStyle(header).backgroundColor,
      headerPosition: getComputedStyle(header).position,
      searchBg: getComputedStyle(search).backgroundColor,
      buttonBg: getComputedStyle(button).backgroundColor,
      scrollerInsideHeader: Boolean(header.querySelector('.collections-grid-scroll')),
      scrollerExists: Boolean(document.querySelector('.collections > .collections-grid-scroll')),
    }
  })()`)
  assert.equal(toolbar.headerBg, 'rgba(0, 0, 0, 0)', '筛选条整行不应铺底色')
  assert.equal(toolbar.headerPosition, 'static', '素材页筛选条不再 sticky 遮挡内容')
  assert.notEqual(toolbar.searchBg, 'rgba(0, 0, 0, 0)', '搜索框保留自己的底色')
  assert.notEqual(toolbar.buttonBg, 'rgba(0, 0, 0, 0)', '按钮保留自己的底色')
  assert.equal(toolbar.scrollerInsideHeader, false, '滚动区不在筛选条内部')
  assert.equal(toolbar.scrollerExists, true, '网格滚动区独立存在于筛选条下方')
  console.log('PASS Electron: toolbar background is transparent; controls keep their own fill')
  await click('.collections-new-btn')
  await click('.dropdown-menu .menu-item')
  await until(`document.querySelector('.modal .field input')`)
  await ui(`(() => {
    const input = document.querySelector('.modal .field input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '新建的目录')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await click('.modal-actions .btn-primary')
  await until(`document.querySelector('.mat-tree .kb-dir.active .kb-dir-name')?.textContent === '新建的目录'`)
  const folder = path.join(root, '新建的目录')
  assert.ok(fs.statSync(folder).isDirectory())
  await ui(`document.querySelector('.mat-tree .kb-dir.active').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 220, clientY: 110 }))`)
  const reveal = `[...document.querySelectorAll('.kb-node-menu .menu-item')].find(b => b.textContent.includes('打开文件位置'))`
  await until(reveal)
  await ui(`${reveal}.click()`)
  // 同一 IPC 队列上的下一请求返回时，定位入口已经完成。这里不触发额外扫描。
  const id = await ui(`window.desktopApi.materials.folders().then(rows => rows.find(row => row.name === '新建的目录').id)`)
  // 应用自身的写盘会触发监听回声；主进程应吞掉这次回声，避免每次操作都全库重扫。
  await ui(`(() => { window.__fbEcho = 0; window.desktopApi.materials.onLibraryChanged(() => { window.__fbEcho++ }); return true })()`)
  await ui(`window.desktopApi.materials.foldersCreate('子目录', ${JSON.stringify(id)})`)
  assert.equal(revealed, folder)
  assert.ok(fs.statSync(path.join(folder, '子目录')).isDirectory())
  await new Promise((resolve) => setTimeout(resolve, 700)) // 等回声窗口（500ms）过去再读计数
  assert.equal(await ui(`window.__fbEcho`), 0, '自操作的监听回声不应触发刷新')
  console.log('PASS Electron: create dialog, physical directory, reveal path, nested IPC, self-echo suppressed')

  const renamed = path.join(root, '磁盘改名')
  fs.renameSync(folder, renamed)
  fs.writeFileSync(path.join(renamed, '外部.txt'), 'from Finder')
  await until(`document.querySelector('.mat-tree .kb-dir.active .kb-dir-name')?.textContent === '磁盘改名'`)
  await until(`document.querySelector('.mat-name')?.textContent === '外部.txt'`)
  assert.ok((await ui(`window.__fbEcho`)) >= 1, '外部改动仍应通过监听触发刷新')
  fs.renameSync(path.join(renamed, '外部.txt'), path.join(renamed, '子目录', '移动后.txt'))
  // 「全部显示」包含子目录：文件移入子目录后，在父目录里仍能看到
  await until(`document.querySelector('.mat-folder-title')?.textContent === '子目录' && document.querySelector('.mat-name')?.textContent === '移动后.txt'`)
  await click('.mat-folder-card')
  await until(`document.querySelector('.mat-name')?.textContent === '移动后.txt'`)
  // 视图开关：回到根目录，默认「全部显示」能看到子目录里的素材；开启「仅显示当前目录」后只看根层。
  await click('.mat-tree-root')
  await until(`document.querySelector('.mat-folder-title')?.textContent === '磁盘改名' && document.querySelector('.mat-name')?.textContent === '移动后.txt'`)
  await ui(`localStorage.setItem('fb.materialViewPrefs', JSON.stringify({ currentFolderOnly: true }))`)
  await main.webContents.reload()
  await click('.fn-collections')
  await until(`document.querySelector('.mat-folder-title')?.textContent === '磁盘改名' && document.querySelector('.mat-tree-root.active')`)
  assert.equal(await ui(`document.querySelectorAll('.mat-name').length`), 0, '仅显示当前目录时，根目录不展示子目录内的素材')
  await ui(`localStorage.setItem('fb.materialViewPrefs', JSON.stringify({ currentFolderOnly: false }))`)
  await main.webContents.reload()
  await click('.fn-collections')
  await until(`document.querySelector('.mat-name')?.textContent === '移动后.txt'`)
  console.log('PASS Electron: current-folder-only switch hides nested assets at root and restores them when off')
  // 折叠目录上悬停拖动应自动展开（spring-loaded）
  await ui(`(() => {
    const row = [...document.querySelectorAll('.mat-tree .kb-dir')].find((b) => b.querySelector('.kb-dir-name')?.textContent === '磁盘改名')
    row.querySelector('.kb-caret-svg').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await until(`![...document.querySelectorAll('.mat-tree .kb-dir-name')].some((n) => n.textContent === '子目录')`)
  await ui(`(() => {
    const row = [...document.querySelectorAll('.mat-tree .kb-dir')].find((b) => b.querySelector('.kb-dir-name')?.textContent === '磁盘改名')
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('application/x-fishbone-material', 'dragging')
    row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
  })()`)
  await until(`[...document.querySelectorAll('.mat-tree .kb-dir-name')].some((n) => n.textContent === '子目录')`)
  console.log('PASS Electron: hovering a collapsed folder while dragging expands it')
  const highlights = await ui(`(() => {
    const root = document.querySelector('.mat-tree-root')
    const folder = document.querySelector('.mat-folder-card')
    const panel = document.querySelector('.collections')
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('application/x-fishbone-material', 'dragging')
    const send = (node, type, relatedTarget = null) => node.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer, relatedTarget,
    }))
    const active = () => [...document.querySelectorAll('.drop-target, .collections.drag-over')]
    const only = node => active().length === 1 && active()[0] === node
    send(root, 'dragover')
    const changed = only(root)
    const attrs = new MutationObserver(() => {})
    attrs.observe(root, { attributes: true, attributeFilter: ['class'] })
    send(root, 'dragover')
    send(root, 'dragleave', root.querySelector('.kb-dir-name'))
    const stable = attrs.takeRecords().length === 0 && only(root)
    attrs.disconnect()
    send(root, 'dragend')
    const canceled = !active().length
    dataTransfer.clearData()
    dataTransfer.items.add(new File(['test'], 'test.txt', { type: 'text/plain' }))
    send(panel, 'dragover')
    const panelReady = only(panel)
    send(folder, 'dragover')
    const folderReady = only(folder)
    send(panel, 'dragover')
    send(folder, 'dragleave', panel)
    const back = only(panel)
    send(panel, 'dragleave')
    return { changed, stable, canceled, panelReady, folderReady, back, cleared: !active().length }
  })()`)
  assert.deepEqual(highlights, { changed: true, stable: true, canceled: true, panelReady: true, folderReady: true, back: true, cleared: true })
  console.log('PASS Electron: drop target changes, no redundant writes, dragend cleanup and external file overlay')
  // 右键「移动到」：不靠拖动也能把素材移到别的目录（移到父目录「磁盘改名」）
  await ui(`(() => {
    const card = [...document.querySelectorAll('.mat-card')].find((b) => b.querySelector('.mat-name')?.textContent === '移动后.txt')
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
  })()`)
  const moveToItem = `[...document.querySelectorAll('.mat-context-menu .menu-item')].find((b) => b.textContent.includes('移动到'))`
  await until(moveToItem)
  await ui(`${moveToItem}.click()`)
  await until(`document.querySelectorAll('.modal .kb-dir-option').length >= 2`)
  await ui(`document.querySelectorAll('.modal .kb-dir-option')[1].click()`)
  await click('.modal-actions .btn-primary')
  for (let i = 0; i < 50 && !fs.existsSync(path.join(renamed, '移动后.txt')); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(fs.existsSync(path.join(renamed, '移动后.txt')), '素材文件应移到所选目录')
  assert.ok(!fs.existsSync(path.join(renamed, '子目录', '移动后.txt')), '原目录不再保留该文件')
  console.log('PASS Electron: context-menu move relocates the file without dragging')
  await new Promise((resolve) => setTimeout(resolve, 700)) // 让自操作回声窗口结束，后续外部改动才会触发刷新
  // 多选：⌘ 点选两张卡片后通过「移动到」批量移进「子目录」
  fs.writeFileSync(path.join(renamed, '第二个.txt'), 'second')
  const card = (name) => `[...document.querySelectorAll('.mat-card')].find((b) => b.querySelector('.mat-name')?.textContent === ${JSON.stringify(name)})`
  await until(`${card('第二个.txt')}`)
  await ui(`${card('移动后.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
  await ui(`${card('第二个.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 2 && [...document.querySelectorAll('.mat-section-title')].some((n) => n.textContent.includes('已选 2'))`)
  await click('.mat-grid')
  await until(`!document.querySelector('.mat-card.selected') && !document.querySelector('.collections').textContent.includes('已选 2')`)
  await ui(`${card('第二个.txt')}.querySelector('.mat-name').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 1 && ${card('第二个.txt')}.classList.contains('selected')`)
  await ui(`${card('移动后.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 2`)
  console.log('PASS Electron: grid background clears selection and count, next Shift click starts a fresh range')
  await ui(`${card('移动后.txt')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))`)
  await until(moveToItem)
  await ui(`${moveToItem}.click()`)
  await until(`[...document.querySelectorAll('.modal .kb-dir-option')].some((b) => b.textContent.includes('子目录'))`)
  await ui(`[...document.querySelectorAll('.modal .kb-dir-option')].find((b) => b.textContent.includes('子目录')).click()`)
  await click('.modal-actions .btn-primary')
  for (let i = 0; i < 50 && !(fs.existsSync(path.join(renamed, '子目录', '移动后.txt')) && fs.existsSync(path.join(renamed, '子目录', '第二个.txt'))); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(fs.existsSync(path.join(renamed, '子目录', '移动后.txt')) && fs.existsSync(path.join(renamed, '子目录', '第二个.txt')), '两个素材应一起移入子目录')
  assert.ok(!fs.existsSync(path.join(renamed, '移动后.txt')) && !fs.existsSync(path.join(renamed, '第二个.txt')), '原位置不再保留')
  await until(`document.querySelectorAll('.mat-card.selected').length === 0`)
  console.log('PASS Electron: modifier-click multi-select and batch move into a subfolder')
  // 拖拽路径：多选后 dragstart → drop 到侧栏「磁盘改名」，整组应一起移过去
  await ui(`${card('移动后.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
  await ui(`${card('第二个.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 2`)
  await ui(`(() => {
    const dataTransfer = new DataTransfer()
    const source = [...document.querySelectorAll('.mat-card')].find((b) => b.querySelector('.mat-name')?.textContent === '移动后.txt')
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
    const row = [...document.querySelectorAll('.mat-tree .kb-dir')].find((b) => b.querySelector('.kb-dir-name')?.textContent === '磁盘改名')
    row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
  })()`)
  for (let i = 0; i < 50 && !(fs.existsSync(path.join(renamed, '移动后.txt')) && fs.existsSync(path.join(renamed, '第二个.txt'))); i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(fs.existsSync(path.join(renamed, '移动后.txt')) && fs.existsSync(path.join(renamed, '第二个.txt')), '拖拽应整组移入目标目录')
  assert.ok(!fs.existsSync(path.join(renamed, '子目录', '移动后.txt')) && !fs.existsSync(path.join(renamed, '子目录', '第二个.txt')), '子目录应已清空')
  await until(`document.querySelectorAll('.mat-card.selected').length === 0`)
  console.log('PASS Electron: dragging a multi-selection moves the whole group')
  await new Promise((resolve) => setTimeout(resolve, 700))
  // 使用真实加载的两张图片，检查交给 setDragImage 的快照及前后顺序。
  for (const name of ['app-icon.png', 'empty-state.png']) {
    fs.copyFileSync(path.join(__dirname, '../src/renderer/public/branding', name), path.join(renamed, name))
  }
  await until(`document.querySelectorAll('[data-material-id] img').length === 2`)
  const inspectDrag = async (frontIndex, capture = false) => ui(`(async () => {
    const images = [...document.querySelectorAll('[data-material-id] img')]
    await Promise.all(images.map(image => image.decode()))
    const source = ${frontIndex} === -1
      ? document.querySelector('[data-material-id]:not(.selected)')
      : images[${frontIndex}].closest('[data-material-id]')
    const transfer = new DataTransfer()
    let ghost = null
    // Reused canvases still belong to the URL drawn on the first drag, even after switching views.
    const inputs = window.__dragInputs ??= new WeakMap()
    let draws = 0
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (media, ...args) {
      if (media instanceof HTMLCanvasElement) inputs.set(this.canvas, inputs.get(media))
      else { inputs.set(this.canvas, media.currentSrc); draws++ }
      return draw.call(this, media, ...args)
    }
    transfer.setDragImage = node => { ghost = node }
    try {
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    } finally { CanvasRenderingContext2D.prototype.drawImage = draw }
    if (!ghost) throw new Error('Missing custom drag preview')
    const tiles = [...ghost.querySelectorAll('.mat-drag-tile')]
    const single = tiles.length === 1
    const [first, second] = tiles.map(node => node.getBoundingClientRect())
    const style = getComputedStyle(tiles[0])
    const bounds = ghost.getBoundingClientRect()
    if (bounds.width !== 122 || bounds.height !== 116 || getComputedStyle(ghost).opacity !== '1') throw new Error('Drag preview is not visible or has changed size')
    const payload = transfer.getData('application/x-fishbone-material')
    const result = {
      order: tiles.map(tile => tile.querySelector('svg') ? 'icon' : images.findIndex(img => img.currentSrc === inputs.get(tile.querySelector('canvas')))),
      draws,
      badge: ghost.querySelector('.mat-drag-count')?.textContent ?? null,
      overlap: !single && first.left < second.left && first.top < second.top && first.right > second.left && first.bottom > second.top,
      items: payload === source.dataset.materialId ? 1 : JSON.parse(payload).length,
      shape: [style.width, style.height, style.borderRadius, style.borderWidth, style.boxShadow !== 'none'],
      upright: style.transform === 'none',
    }
    if (${Boolean(capture && process.env.FISHBONE_DRAG_SCREENSHOT)}) {
      const snapshot = ghost.cloneNode(true)
      const canvases = ghost.querySelectorAll('canvas')
      snapshot.querySelectorAll('canvas').forEach((c, i) => c.getContext('2d').drawImage(canvases[i], 0, 0))
      Object.assign(snapshot.style, { position: 'fixed', inset: '80px auto auto 500px', width: '122px', height: '116px', zIndex: '9999', background: 'var(--panel)' })
      document.body.append(snapshot)
    }
    await new Promise(resolve => requestAnimationFrame(resolve))
    result.cleaned = getComputedStyle(ghost).opacity === '0' && !ghost.querySelector('svg')
    if (${Boolean(capture && process.env.FISHBONE_DRAG_SCREENSHOT)}) await new Promise(resolve => requestAnimationFrame(resolve))
    return result
  })()`)
  const capturePreview = async (single) => {
    const output = process.env.FISHBONE_DRAG_SCREENSHOT
    if (!output) return
    const snapshot = await main.webContents.capturePage({ x: 500, y: 80, width: 122, height: 116 })
    const file = single ? path.join(path.dirname(output), `single-${path.basename(output)}`) : output
    fs.writeFileSync(file, snapshot.toPNG(), { flag: 'wx' })
    await ui(`document.querySelector('body > .mat-drag-ghost').remove()`)
  }
  const shape = ['78px', '78px', '10px', '2px', true]
  const single = { order: [0], draws: 0, badge: null, overlap: false, items: 1, shape, upright: true, cleaned: true }
  const stacked = { overlap: true, shape, upright: false, cleaned: true, draws: 0 }
  assert.deepEqual(await inspectDrag(0, true), { ...single, draws: 1 }, '单张图片使用相同的圆角方形，无旋转和数量角标')
  await capturePreview(true)
  assert.deepEqual(await inspectDrag(0), single, '重复拖动相同图片不再绘制新画布')
  await ui(`document.querySelectorAll('[data-material-id] img')[0].click()`)
  await ui(`document.querySelectorAll('[data-material-id] img')[1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 2`)
  assert.deepEqual(await inspectDrag(1, true), { ...stacked, order: [0, 1], badge: '2', items: 2, draws: 1 })
  await capturePreview(false)
  assert.deepEqual(await inspectDrag(1), { ...stacked, order: [0, 1], badge: '2', items: 2 })
  await ui(`${card('第二个.txt')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`)
  await until(`document.querySelectorAll('.mat-card.selected').length === 3`)
  await click('.collections-toolbar button[title="视图与筛选偏好"]')
  await click('.mat-pref-row:first-child .mat-pref-seg:nth-child(2)')
  await until(`document.querySelectorAll('.mat-list-row.selected img').length === 2`)
  assert.deepEqual(await inspectDrag(0), { ...stacked, order: [1, 0], badge: '3', items: 3 })
  assert.deepEqual(await inspectDrag(-1), { ...single, order: ['icon'] }, '拖未选中的文档不应带上已有多选')
  await click('.mat-list')
  await until(`!document.querySelector('.mat-list-row.selected')`)
  await ui(`document.querySelector('[data-material-id] .mat-list-name-text').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`)
  await until(`document.querySelectorAll('.mat-list-row.selected').length === 1`)
  console.log('PASS Electron: list background clears the group without interfering with row selection')
  await ui(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await until(`!document.querySelector('.mat-list-row.selected')`)
  assert.deepEqual(await inspectDrag(0), single, '列表单张预览与网格一致')
  console.log('PASS Electron: rounded single image and file previews, stacked selection, count and cleanup in grid/list')
  const icon = `([...document.querySelectorAll('.mat-list-row[data-material-id]')].find(row => row.querySelector('.mat-list-name-text')?.textContent === 'app-icon.png')?.querySelector('img'))`
  const before = await ui(`${icon}.src`)
  fs.copyFileSync(path.join(__dirname, '../src/renderer/public/branding/app-icon-small.png'), path.join(renamed, 'app-icon.png'))
  await until(`${icon} && ${icon}.src !== ${JSON.stringify(before)}`)
  const changedIndex = await ui(`[...document.querySelectorAll('[data-material-id] img')].indexOf(${icon})`)
  assert.ok(changedIndex >= 0)
  assert.deepEqual(await inspectDrag(changedIndex), { ...single, order: [changedIndex], draws: 1 }, '原位覆盖必须刷新缩略图')
  assert.deepEqual(await inspectDrag(changedIndex), { ...single, order: [changedIndex] }, '刷新后可再次命中缓存')
  console.log('PASS Electron: same-path file replacement invalidates the cached thumbnail')
  fs.renameSync(renamed, path.join(tmp, 'outside'))
  await until(`document.querySelector('.mat-tree-root.active') && !document.querySelector('.mat-tree .kb-dir-group') && !document.querySelector('[data-material-id]')`)
  console.log('PASS Electron: automatic external rename, file discovery, move and removal reflected in both panels')
  await verifyExternalDrop(main, ui, until)
}

app.on('quit', () => {
  assert.equal(path.dirname(tmp), path.resolve(os.tmpdir()))
  assert.match(path.basename(tmp), /^fishbone-material-native-[a-zA-Z0-9]+$/)
  fs.rmSync(tmp, { recursive: true, force: true })
})
const timeout = setTimeout(() => { console.error('Electron material verification timed out'); app.exit(1) }, 90000)
exercise().then(() => { clearTimeout(timeout); app.exit(0) }).catch((error) => { console.error(error); app.exit(1) })
