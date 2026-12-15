// Exercise version creation through the real GUI bridge in a disposable profile.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-version-sign-'))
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
  const project = await gui(`desktopApi.projects.create({name:'临时举牌验收',directory:${JSON.stringify(dir)}})`)
  const create = version => gui(`desktopApi.versions.createContainer(${JSON.stringify(project.id)}, {version:${JSON.stringify(version)}})`)
  await create('1.2.2')
  await gui('desktopApi.pet.set(true)')
  const pet = await until('pet', () => page('pet'))
  const js = s => pet.webContents.executeJavaScript(s)
  await until('pet input ready', () => js(`document.body.dataset.petInput==='ready'`))
  await js(`window.signFrames=[];window.signValues=[];new MutationObserver(()=>{const v=document.body.dataset.versionFrame;if(v!==undefined&&Number(v)!==signFrames.at(-1))signFrames.push(Number(v));const t=document.querySelector('.version-sign-label')?.textContent;if(t && signValues.at(-1)!==t)signValues.push(t)}).observe(document.body,{subtree:true,attributes:true,childList:true,characterData:true});true`)
  const reduced = await js(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
  const saved = await create('7.14.36')
  assert.equal(saved.version,'7.14.36')
  await until('landing label', () => js(`document.querySelector('.version-sign-label')?.textContent==='v7.14.36' && Number(getComputedStyle(document.querySelector('.version-sign-label')).opacity)>.85 && document.body.dataset.versionFrame==='26'`))
  const insideSign = () => js(`(() => {const label=document.querySelector('.version-sign-label');const a=label.getBoundingClientRect(), b=label.firstElementChild.getBoundingClientRect();return b.width>0 && b.left>=a.left-.1 && b.right<=a.right+.1 && b.top>=a.top-.1 && b.bottom<=a.bottom+.1})()`)
  assert.ok(await insideSign(), 'all digits fit inside the sign')
  const out = process.env.FISHBONE_SIGN_CAPTURE || path.join(dir,'version-sign.png');fs.writeFileSync(out,(await pet.webContents.capturePage()).toPNG())
  await until('reading finished',()=>js(`document.body.dataset.versionFrame===undefined`))
  assert.ok(await js(`document.querySelector('.version-sign-label').hidden`), 'closing sign has no floating label')
  if (!reduced) {
    // 收牌不写回倒退versionFrame；内部格仍应收至0再恢复站姿。
    await until('sign closes to standing',()=>js(`document.querySelector('[data-layer=versionCelebration]').hidden`))
    assert.equal(await js(`document.querySelector('[data-layer=versionCelebration]').dataset.frame`), '0')
  }
  const frames = await js('signFrames');assert.ok(reduced || (frames.length>8 && frames[0]<=5));assert.ok(frames.every((v,i)=>i===0||v>frames[i-1]));assert.deepEqual(await js('signValues'),['v7.14.36'])
  await assert.rejects(create('7.14.36'));await pause(650);assert.deepEqual(await js('signFrames'),frames)
  await create('2026.1203.12345')
  await until('long version fully displayed', () => js(`document.querySelector('.version-sign-label')?.textContent==='v2026.1203.12345' && Number(getComputedStyle(document.querySelector('.version-sign-label')).opacity)>.85`))
  assert.ok(await insideSign(), 'long version fits without clipping')
  await gui('desktopApi.pet.set(false)');console.log('PASS committed GUI create, sign label, no replay for old or duplicate versions; observed frames:',frames.length,'capture:',out)
}
verify().then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
