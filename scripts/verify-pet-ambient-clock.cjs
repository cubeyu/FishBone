// 直接编译内存中的共享时钟，不依赖dist或构建产物。 Virtual monotonic time, production thresholds, negative-origin display.
const assert = require('node:assert/strict')
const fs = require('node:fs') // 从当前源码读取共享时钟。
const ts = require('typescript') // 仅在内存转译，避免测试读取过期dist。
const vm = require('node:vm') // 沙箱导出当前源码，保持工作区无写入。
const compiled = { exports: {} } // CommonJS源码导出的隔离容器。
vm.runInThisContext('(function(exports) {' + ts.transpileModule(fs.readFileSync(require.resolve('../src/shared/pet-ambient.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText + '\n})')(compiled.exports)
const { affectionDurationMs, AmbientClock, idleMotionAt, idleFrameCounts, idleFrameMs, sleepyFrameMs, walkMotionAt, walkCycleDip, walkCycleMs, walkTurnMs, pickupFrameTimes, settleDurationMs, rubFrameMs, rubRepeatMs, rubPauseMs } = compiled.exports // 所有断言均针对本次源码。

assert.equal(idleFrameCounts.gentle, 100)
assert.equal(idleFrameMs, 40)
assert.deepEqual({ ...idleFrameCounts }, { gentle: 100, hairpin: 64, notebook: 99, peek: 98, sleepy: 50 })
for (const [key, start, end] of [['hairpin', 16000, 18560], ['notebook', 34560, 38520], ['peek', 54520, 58440]]) {
  assert.equal(idleMotionAt(start - 1).key, 'gentle')
  assert.deepEqual(idleMotionAt(start), { key, elapsed: 0 })
  assert.deepEqual(idleMotionAt(end - 1), { key, elapsed: end - start - 1 })
  assert.deepEqual(idleMotionAt(end), { key: 'gentle', elapsed: 0 })
}
assert.deepEqual(idleMotionAt(58440 + 16000), { key: 'hairpin', elapsed: 0 })
assert.equal(sleepyFrameMs, 80)
// 逐毫秒对照原序列，仅第三段等待中的一个完整呼吸周期允许替换。
for (let elapsed = 0; elapsed < 58440 * 2; elapsed++) {
  const phase = elapsed % 58440 // 每次idle序列均只打盹一次。
  const expected = phase < 16000 ? { key: 'gentle', elapsed: phase }
    : phase < 18560 ? { key: 'hairpin', elapsed: phase - 16000 }
    : phase < 34560 ? { key: 'gentle', elapsed: phase - 18560 }
    : phase < 38520 ? { key: 'notebook', elapsed: phase - 34560 }
    : phase < 46520 ? { key: 'gentle', elapsed: phase - 38520 }
    : phase < 50520 ? { key: 'sleepy', elapsed: phase - 46520 }
    : phase < 54520 ? { key: 'gentle', elapsed: phase - 50520 }
    : { key: 'peek', elapsed: phase - 54520 } // 独立契约表，不能跟随生产计算误移窗口。
  assert.deepEqual(idleMotionAt(elapsed), expected)
}
assert.deepEqual(idleMotionAt(-1), { key: 'gentle', elapsed: 0 })
console.log('PASS sleepy 46520..50519ms, breathing restarts at zero, unchanged fidgets and 58440ms sequence')

// 六种首轮排列都可到达，逐毫秒走两轮：同轮不重新抽签，换轮不接着做上一个动作。
const { IdleSequence, sleepMotionAt } = compiled.exports // 与生产渲染器共用的动作采样器。
const permutations = new Set() // 不假定某一种固定排序。
for (const first of [.1, .5, .9]) for (const second of [.1, .9]) {
  let draws = 0 // 连续反复抽到同一顺序也应有确定的去重结果。
  const idle = new IdleSequence(() => draws++ % 2 ? second : first) // 固定两次洗牌输入。
  const rounds = [] // 每轮记录实际动作起点，包含等候中的短打盹。
  for (let round = 0; round < 2; round++) {
    const poses = [] // 不以生产全局时长表生成预期结果。
    for (let ms = 0; ms < 58440; ms++) {
      const motion = idle.at(round * 58440 + ms) // 抽帧与实时时钟应得到同一结果。
      if (motion.elapsed === 0 && motion.key !== 'gentle') poses.push(motion.key)
    }
    assert.equal(draws, (round + 1) * 2)
    assert.equal(poses.splice(2, 1)[0], 'sleepy')
    assert.deepEqual([...poses].sort(), ['hairpin', 'notebook', 'peek'])
    rounds.push(poses)
  }
  permutations.add(rounds[0].join(','))
  assert.notDeepEqual(rounds[0], rounds[1]); assert.notEqual(rounds[0][2], rounds[1][0])
  idle.reset(); assert.notEqual(idle.at(16000).key, rounds[1][2])
}
assert.equal(permutations.size, 6)
// 闭眼段缓慢往复，醒来从当前格接回，不会因鼠标刚出现而直接跳到站姿。
assert.equal(sleepMotionAt(2159).index, 26)
assert.deepEqual(Array.from({ length: 9 }, (_, i) => sleepMotionAt(2160 + i * 450).index), [27, 26, 25, 24, 23, 24, 25, 26, 27])
for (let i = 0; i <= 27; i++) {
  const count = i < 20 ? i + 1 : 50 - i // 没闭眼原路退出，否则正播抬头。
  assert.equal(sleepMotionAt(0, i).index, i)
  assert.equal(sleepMotionAt(count * 40 - 1, i).index, i < 20 ? 0 : 49)
  assert.equal(sleepMotionAt(count * 40, i), undefined)
}
console.log('PASS all six idle orders, no repeats across interruption or rounds, slow sleep cycle and all wake starts')

const clock = new AmbientClock(0, () => 0)
const area = {x:-1500, y:-50, width:1500, height:950}
const pet = {x:-830, y:280, width:180, height:220}
const longIdle = new AmbientClock(0, () => .5) // 撒娇、睡眠和桌角共用一条不受自动动作干扰的时钟。
const quietAt = (time, settled = true) => longIdle.sample(time, pet, area, settled).pose // 未收步时禁止原地入睡。
assert.equal(quietAt(72500), 'affection'); assert.equal(quietAt(74900), 'rest')
assert.equal(quietAt(119999), 'rest'); assert.equal(quietAt(120000, false), 'rest')
assert.equal(quietAt(121000), 'sleep'); assert.equal(quietAt(160999), 'sleep')
assert.equal(quietAt(161000), 'rest'); assert.equal(quietAt(233500), 'affection')
assert.equal(quietAt(270000), 'corner-walk')
longIdle.reset(280000); assert.equal(quietAt(400000), 'sleep')
longIdle.reset(400001); assert.equal(quietAt(400002), 'rest')
console.log('PASS long sleep after affection and stroll, wake, interaction reset and original corner deadline')
const at = (now, allow=true) => clock.sample(now, pet, area, allow)
assert.equal(at(54000).pose,'rest')
assert.equal(at(55000).pose,'affection')
assert.equal(affectionDurationMs, 2400)
assert.equal(at(55000 + affectionDurationMs - 1).pose, 'affection')
assert.equal(at(55000 + affectionDurationMs).pose, 'rest')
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

// H3压膝和12轮搓地复用既有阶段，结束前完成短停与起身。
assert.equal(pickupFrameTimes.length, 20)
assert.ok(Math.abs(settleDurationMs - 920) < 1e-9)
assert.equal(rubFrameMs, 50)
assert.equal(rubRepeatMs, 10800)
assert.equal(rubPauseMs, 280)
assert.ok(Math.abs(rubRepeatMs + rubPauseMs + settleDurationMs - 12000) < 1e-9)
console.log('PASS H3 20-frame pickup and 12-loop rub/pause/rise timeline')
