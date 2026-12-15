// Exercise the desktop activity reader and writing sprite using a disposable MCP feed.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-writing-'))
app.setPath('userData', dir)
process.env.FISHBONE_USER_DATA = dir
process.env.FISHBONE_ALLOW_MULTI = '1'
delete process.env.VITE_DEV_SERVER_URL
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(label, read) {
  const end = Date.now() + 12000
  do { const result = await read(); if (result) return result; await pause(30) } while (Date.now() < end)
  throw new Error('Timeout: ' + label)
}
const page = title => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(`/${title}.html`))
async function verify() {
  require(path.resolve(__dirname, '../dist/main/main.js'))
  await app.whenReady()
  const main = await until('main', () => page('index'))
  const gui = script => main.webContents.executeJavaScript(script)
  await until('main bridge', () => gui('!!window.desktopApi?.versions'))
  const project = await gui(`desktopApi.projects.create({name:'临时翻书验收',directory:${JSON.stringify(dir)}})`)
 
  await gui('desktopApi.pet.set(true)')
  const pet = await until('pet', () => page('pet'))
  const js = s => pet.webContents.executeJavaScript(s)
  await until('pet input ready', () => js(`document.body.dataset.petInput==='ready'`))
  const { ActivityFeed } = require('../dist/main/activity-feed.js')
  const feed = new ActivityFeed(dir, 'mcp')
  const start = action => feed.start({projectId:project.id,domain:'knowledge',subject:'document',action})
  const showing = () => js(`document.body.dataset.pose==='knowledge-writing' && document.querySelector('canvas.knowledge-writing')?.hidden===false`)
  const vault = path.join(dir,'vault'); fs.mkdirSync(vault); await gui(`desktopApi.vault.bind(${JSON.stringify(project.id)},${JSON.stringify(vault)})`)
  await pause(2400); await gui(`desktopApi.vault.createDoc(${JSON.stringify(project.id)},'快速保存.md','测试正文')`)
  await until('quick save visibly draws book',showing)
  await until('book is turning pages',()=>js(`Number(document.querySelector('.knowledge-writing').dataset.frame)>0`))
  const shot = await pet.webContents.capturePage(); const {width,height}=shot.getSize(); const character = shot.crop({x:0,y:Math.floor(height*.25),width,height:Math.floor(height*.65)}).toBitmap(); let visible=0
  for(let i=3;i<character.length;i+=4) if(character[i]>80) visible++
  assert.ok(visible>1000,`only ${visible} opaque pixels above bookmark`)
  if(process.env.FISHBONE_BOOK_CAPTURE) fs.writeFileSync(process.env.FISHBONE_BOOK_CAPTURE,shot.toPNG())
  await until('receipt ends',async()=>!(await showing()))
  const a = start('create'), b = start('append')
  await until('overlapping writes show book',showing)
  await until('animated or reduced pose',()=>js(`document.querySelector('.knowledge-writing').dataset.frame!==undefined`))
  const captureDir = process.env.FISHBONE_BOOK_FRAMES
  assert.ok(await js(`document.querySelector('.activity-bookmark').getBoundingClientRect().bottom <= document.querySelector('main').getBoundingClientRect().top`),'status text must clear character')
  if (captureDir && !await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    fs.mkdirSync(captureDir, {recursive:true})
    const times = []
    for (let i = 0; i < 52; i++) {
      times.push(Date.now()); const frame = await pet.webContents.capturePage()
      fs.writeFileSync(path.join(captureDir, `native-${String(i).padStart(2,'0')}.png`), frame.toPNG())
      await pause(25)
    }
    fs.writeFileSync(path.join(captureDir,'capture-times.json'),JSON.stringify(times))
  }
  if (!await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    await until('one full page lands',()=>js(`document.querySelector('.knowledge-writing').dataset.frame==='23'`))
    await pause(280)
    assert.equal(await js(`document.querySelector('.knowledge-writing').dataset.frame`),'23','page must stay down for this batch')
  }
  feed.finish(a,'succeeded'); await pause(650); assert.ok(await showing())
  // 通过DOM观察收书，既有重叠写入/失败业务链仍照常验收。
  await js(`window.bookClosingFrames=[];new MutationObserver(()=>{const c=document.querySelector('.knowledge-writing');const f=Number(c.dataset.frame);if(!c.hidden&&bookClosingFrames.at(-1)!==f)bookClosingFrames.push(f)}).observe(document.querySelector('.knowledge-writing'),{attributes:true});true`)
  feed.finish(b,'failed'); await until('book closes',async()=>!(await showing()))
  if (!await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    assert.deepEqual(await js('bookClosingFrames'), [5,4,3,2,1,0], 'completion closes book without replaying page turn')
  } else assert.equal(await js(`document.querySelector('.knowledge-writing').dataset.frame`), '23')
  const r = start('read'); await until('reading',()=>js(`document.body.dataset.workState==='read'`)); assert.ok(!(await showing()));feed.finish(r,'succeeded');feed.close()
  await gui('desktopApi.pet.set(false)'); console.log('PASS book entered for two writes, remained after first completion, closed after failure, read stayed distinct')
}
verify().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
