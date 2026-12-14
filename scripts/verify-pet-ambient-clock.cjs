// 直接编译内存中的共享时钟，不依赖dist或构建产物。 Virtual monotonic time, production thresholds, negative-origin display.
const assert = require('node:assert/strict')
const fs = require('node:fs') // 从当前源码读取共享时钟。
const ts = require('typescript') // 仅在内存转译，避免测试读取过期dist。
const vm = require('node:vm') // 沙箱导出当前源码，保持工作区无写入。
const compiled = { exports: {} } // CommonJS源码导出的隔离容器。
vm.runInThisContext('(function(exports) {' + ts.transpileModule(fs.readFileSync(require.resolve('../src/shared/pet-ambient.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText + '\n})')(compiled.exports)
const { AmbientClock, idleMotionAt, idleFrameCounts, idleFrameMs, walkMotionAt, walkCycleDip, walkCycleMs, walkTurnMs } = compiled.exports // 所有断言均针对本次源码。

assert.equal(idleFrameCounts.gentle, 100)
assert.equal(idleFrameMs, 40)
assert.deepEqual({ ...idleFrameCounts }, { gentle: 100, hairpin: 64, notebook: 99, peek: 98 })
for (const [key, start, end] of [['hairpin', 16000, 18560], ['notebook', 34560, 38520], ['peek', 54520, 58440]]) {
  assert.equal(idleMotionAt(start - 1).key, 'gentle')
  assert.deepEqual(idleMotionAt(start), { key, elapsed: 0 })
  assert.deepEqual(idleMotionAt(end - 1), { key, elapsed: end - start - 1 })
  assert.deepEqual(idleMotionAt(end), { key: 'gentle', elapsed: 0 })
}
assert.deepEqual(idleMotionAt(58440 + 16000), { key: 'hairpin', elapsed: 0 })

const clock = new AmbientClock(0, () => 0)
const area = {x:-1500, y:-50, width:1500, height:950}
const pet = {x:-830, y:280, width:180, height:220}
const at = (now, allow=true) => clock.sample(now, pet, area, allow)
assert.equal(at(54000).pose,'rest')
assert.equal(at(55000).pose,'affection')
assert.equal(at(57400).pose,'rest')
assert.equal(at(240000,false).pose,'affection')
assert.equal(at(243000).pose,'corner-walk')
const midway=at(246000); assert.ok(midway.position.y>pet.y && midway.position.y<664)
// 桌角路程走满周期并倒播转身后才进入压膝，时间按真实目标距离计算。
const distance = Math.hypot(-196 - pet.x, 664 - pet.y) // 当前负坐标屏幕的目标路程。
const arriveAt = 243000 + Math.ceil(distance / walkCycleDip) * walkCycleMs + 2 * walkTurnMs // 完整收步时刻。
assert.equal(at(arriveAt - 1).pose, 'corner-walk')
assert.ok(at(arriveAt - 1).turn < 1 / 8)
assert.deepEqual(at(arriveAt).position, { x: -196, y: 664 })
assert.equal(at(arriveAt + 919).pose, 'corner-settle')
assert.equal(at(arriveAt + 920).pose, 'corner-poke')
assert.equal(at(arriveAt + 12920).pose, 'rest')
// 1秒完整24相位共48 DIP；起收步各280ms且原地。
assert.equal(walkMotionAt(0, 48).turn, 0)
assert.equal(walkMotionAt(279, 48).travel, 0)
assert.equal(walkMotionAt(280, 48).turn, undefined)
for (let step = 0; step < 24; step++) {
  const sample = walkMotionAt(280 + step * 1000 / 24 + .001, 48) // 避开浮点边界验证每帧位移。
  assert.equal(sample.travel, step * 2)
  assert.equal(sample.phase, step / 24)
}
assert.deepEqual(walkMotionAt(1280, 48), { travel: 48, phase: 0, turn: 1, done: false })
assert.equal(walkMotionAt(1559, 48).done, false)
assert.deepEqual(walkMotionAt(1560, 48), { travel: 48, phase: 0, turn: 0, done: true })
clock.reset(300000)
assert.equal(at(354999).pose,'rest')
assert.equal(at(355000).pose,'affection')
clock.reset(355010); assert.equal(at(355020).pose,'rest')
console.log('PASS deterministic idle, recurring affection, corner travel on secondary display, poking, interruption')

// 连走两个周期的交界仍为侧面第0相位，没有中途转身。
assert.deepEqual(walkMotionAt(1280, 96), { travel: 48, phase: 0, turn: undefined, done: false })
assert.equal(walkMotionAt(2280, 96).travel, 96)
assert.equal(walkMotionAt(2560, 96).done, true)
console.log('PASS multi-cycle side contact continuity without a frontal turn between cycles')

// 按生产25ms活动采样验证全部24相位和起收步各8格都能出现。
const phases = new Set() // 记录移动段实际可见相位。
const turningOut = new Set() // 记录起步转身实际覆盖的8格。
const turningIn = new Set() // 记录收步转身实际覆盖的8格。
for (let time = 0; time < 1560; time += 25) {
  const sample = walkMotionAt(time, 48) // 模拟生产活动采样，不依赖逐毫秒理想时钟。
  if (sample.turn === undefined) phases.add(Math.floor(sample.phase * 24))
  else (time < 280 ? turningOut : turningIn).add(Math.min(7, Math.floor(sample.turn * 8)))
}
assert.equal(phases.size, 24)
assert.equal(turningOut.size, 8)
assert.equal(turningIn.size, 8)
console.log('PASS production 25ms sampling covers every walk and turn frame')
