// Run after the Vite build. Detect old baked 3D layers even if filenames change.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const art = path.join(root, 'src/renderer/pet/art/production')
const dist = path.join(root, 'dist/renderer/assets')
const baked = fs.readdirSync(art).filter(name => /\.(png|webp)$/.test(name))
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const legacy = new Set(baked.map(name => digest(fs.readFileSync(path.join(art, name)))))
const bundled = new Set()
for (const name of fs.readdirSync(dist)) {
  const bytes = fs.readFileSync(path.join(dist, name))
  const hash = digest(bytes)
  assert.ok(!legacy.has(hash), `Old pet artwork shipped in ${name}`)
  bundled.add(hash)
  if (name.endsWith('.js')) {
    for (const match of bytes.toString('utf8').matchAll(/data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)/g)) {
      const embedded = digest(Buffer.from(match[1], 'base64'))
      assert.ok(!legacy.has(embedded), `Old pet artwork embedded in ${name}`)
      bundled.add(embedded)
    }
  }
}
const illustrated = path.join(art, 'illustrated')
// 旧站姿、两张拉伸步态和旧挥手图仅用于历史回溯，不允许随新播放器再次打包。
const retired = new Set(['idle.png', 'step-l.png', 'step-r.png', 'greeting-0.webp', 'greeting-1.webp', 'dizzy-enter.png', 'dizzy-hold.png', 'nod.png', 'reach.png', 'eyes.png', 'lid-open.png', 'lid-half.png', 'lid-closed.png'])
for (const name of fs.readdirSync(illustrated).filter(name => /\.(png|webp)$/.test(name))) {
  const included = bundled.has(digest(fs.readFileSync(path.join(illustrated, name))))
  assert.equal(included, !retired.has(name), `Unexpected illustrated asset membership: ${name}`)
}
// 校验真正参与打包的动作内容，避免名称没变时意外打入旧画幅。
for (const file of ['ambient/requirement-atlas.webp', 'ambient/inspiration-atlas.webp', 'ambient/notebook-atlas.webp', 'ambient/idle-h3-atlas.webp', 'ambient/hairpin-atlas.webp', 'ambient/peek-atlas.webp', 'ambient/sleepy-atlas.webp', 'ambient/affection.webp', 'ambient/dizzy-atlas.webp', 'ambient/pickup.webp', 'ambient/ground-rub.webp',
  'knowledge-writing/pages.webp', 'version-celebration/atlas.webp']) {
  assert.ok(bundled.has(digest(fs.readFileSync(path.join(art, file)))), `Missing H3 ${file}`)
}
// 独立星层必须具备真实24帧元数据，避免只打包身体却漏掉接掌轨迹。
const stars = JSON.parse(fs.readFileSync(path.join(art, 'ambient/inspiration-star.json'), 'utf8')) // 美术成品坐标。
assert.equal(stars.length, 24)
for (const point of stars) {
  assert.ok(Array.isArray(point) && point.length === 3 && point.every(Number.isFinite))
  assert.ok(point[0] >= 0 && point[0] <= 210 && point[1] >= 0 && point[1] <= 360 && point[2] >= 0 && point[2] <= 1)
}
for (const frame of [13, 14, 15]) {
  assert.ok(Math.abs(stars[frame][0] - 37) <= 4 && Math.abs(stars[frame][1] - 187) <= 4 && stars[frame][2] > 0, 'star must meet palm during contact')
}
console.log(`PASS illustrated pet build, ${baked.length} legacy asset fingerprints excluded`)
