/*
 * 已安装技能副本的探测与更新：node scripts/verify-skill-installations.js（内存转译源码，无需 build）
 * 覆盖四类副本：装过且最新、装过但落后、装后被手改、没有侧车；再验证覆盖后能自证为最新。
 */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadSource } = require('./verify-mcp-skills-resources')
const { listBundledSkills } = loadSource('src/main/mcp/mcp-skills.ts')
const { skillInstallRoots, inspectSkillInstallations, applySkillUpdate, repairSkillReceipt } = loadSource('src/main/skills/skill-installations.ts')

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

async function main() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-skill-installs-'))) // 解析系统临时目录别名。
  try {
  const bundled = await listBundledSkills(path.resolve(__dirname, '../skills'))
  const target = bundled.find((skill) => skill.name === 'fishbone-skills')
  assert.ok(target, '仓库里应该有 fishbone-skills')
  const latest = fs.readFileSync(target.file, 'utf8')
  // 「旧版」内容：版本号降一级并加一行，保证 sha 与内置不同
  const older = latest.replace(/^version: \d+$/m, `version: ${target.version - 1}`).replace(/\n## 0\.1/, '\n旧内容占位\n\n## 0.1')
  assert.notEqual(sha(older), target.sha256, '旧内容必须与内置不同')

  const writeSkill = (relative, text, sidecar) => {
    const dir = path.join(home, relative)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), text, 'utf8')
    if (sidecar) fs.writeFileSync(path.join(dir, '.fishbone-skill.json'), JSON.stringify(sidecar), 'utf8')
    return dir
  }

  // 1) 装过且最新：内容与侧车都对得上
  writeSkill('.codex/skills/fishbone-skills', latest, {
    skill: 'fishbone-skills', version: target.version, sha256: target.sha256,
    installedAt: '2026-12-06T00:00:00.000Z', appVersion: '0.7.0',
  })
  // 2) 装过但落后：侧车记录旧内容 → 允许一键更新
  writeSkill('.agents/skills/fishbone-skills', older, {
    skill: 'fishbone-skills', version: target.version - 1, sha256: sha(older),
    installedAt: '2026-12-01T00:00:00.000Z', appVersion: '0.6.0',
  })
  // 3) 装后被手改：内容与内置不同，侧车还记着内置的 sha
  writeSkill('.cursor/skills/fishbone-skills', older, {
    skill: 'fishbone-skills', version: target.version, sha256: target.sha256,
    installedAt: '2026-12-02T00:00:00.000Z', appVersion: '0.7.0',
  })
  // 4) 没有侧车：来源未知
  writeSkill('.claude/skills/fishbone-skills', older, null)
  // 5) 内置没有的同名技能只展示
  writeSkill('.agents/skills/demo-skill', '---\nname: demo-skill\nversion: 1\ndescription: 演示\n---\n', null)
  // 6) 只有目录没有 SKILL.md 的忽略
  fs.mkdirSync(path.join(home, '.agents/skills/empty-dir'), { recursive: true })

  const roots = skillInstallRoots(home)
  assert.deepEqual(roots.map((root) => root.id), ['claude-code', 'codex', 'agents', 'cursor'], '默认扫描四个客户端目录')

  const items = inspectSkillInstallations({ roots, bundled })
  const find = (rootId, name) => items.find((item) => item.rootId === rootId && item.name === name)
  const cases = [
    ['codex', 'fishbone-skills', 'managed', 'current', false],
    ['agents', 'fishbone-skills', 'managed', 'outdated', true],
    ['cursor', 'fishbone-skills', 'modified', 'outdated', false],
    ['claude-code', 'fishbone-skills', 'foreign', 'outdated', false],
  ]
  for (const [rootId, name, ownership, state, updatable] of cases) {
    const item = find(rootId, name)
    assert.ok(item, `应扫到 ${rootId}/${name}`)
    assert.equal(item.ownership, ownership, `${rootId}/${name} 归属`)
    assert.equal(item.state, state, `${rootId}/${name} 状态`)
    assert.equal(item.updatable, updatable, `${rootId}/${name} 是否可一键更新`)
  }
  assert.equal(items.filter((item) => item.name === 'empty-dir').length, 0, '没有 SKILL.md 的目录不算副本')
  // 用户自己的技能（无内置版本、无侧车）默认不列出来，否则设置页会被上百个无关技能刷屏
  assert.equal(find('agents', 'demo-skill'), undefined, '无关技能默认不展示')
  const all = inspectSkillInstallations({ roots, bundled, includeUnrelated: true })
  const demo = all.find((item) => item.name === 'demo-skill')
  assert.equal(demo.bundledVersion, null)
  assert.equal(demo.state, 'no-bundled')

  // 定点探测不得枚举宿主目录；默认扫描仍保留带记录的历史技能。
  writeSkill('.agents/skills/history-skill', '---\nversion: 1\n---\n', {
    skill: 'history-skill', version: 1, sha256: sha('---\nversion: 1\n---\n'),
  })
  assert.ok(inspectSkillInstallations({ roots, bundled }).some((item) => item.name === 'history-skill'))
  const originalReaddir = fs.readdirSync // 临时拦截枚举，确保 bundledOnly 真正定点读取。
  try {
    fs.readdirSync = () => { throw new Error('定点检查不得枚举目录') }
    assert.equal(inspectSkillInstallations({ roots, bundled: [target], bundledOnly: true }).length, 4)
    assert.deepEqual(inspectSkillInstallations({ roots, bundled: [], bundledOnly: true }), [])
  } finally { fs.readdirSync = originalReaddir }
  const originalLstat = fs.lstatSync // 单份目录读失败不得中断其它宿主的扫描。
  try {
    fs.lstatSync = (file, ...args) => {
      if (file === path.join(home, '.cursor/skills/fishbone-skills')) throw new Error('模拟目录访问失败')
      return originalLstat(file, ...args)
    }
    const skipped = new Set() // 仅报告无法核验的宿主，不暴露路径或技能内容。
    assert.equal(inspectSkillInstallations({ roots, bundled: [target], bundledOnly: true, onSkipped: root => skipped.add(root.id) }).length, 3)
    assert.deepEqual([...skipped], ['cursor'])
  } finally { fs.lstatSync = originalLstat }

  // 独立临时宿主用于修复矩阵，不影响下方既有更新回归用例。
  const repairDir = writeSkill('repair/skills/fishbone-skills', latest, null)
  const repairRoot = { id: 'repair', label: 'Repair', path: path.dirname(repairDir) } // 合成根目录。
  const repairFile = path.join(repairDir, '.fishbone-skill.json') // 待修复的既有侧车。
  const oldReceipt = { skill: target.name, version: target.version - 1, sha256: sha(older),
    installedAt: '2026-12-01T00:00:00.000Z', appVersion: 'old', extension: { keep: true } } // 保留未知字段。
  /** 重置侧车并扫描真实快照；参数是侧车内容，返回扫描项。 */
  const resetRepair = (receipt = JSON.stringify(oldReceipt)) => {
    fs.writeFileSync(path.join(repairDir, 'SKILL.md'), latest)
    fs.writeFileSync(repairFile, receipt)
    return inspectSkillInstallations({ roots: [repairRoot], bundled: [target], bundledOnly: true })[0]
  }
  /** 以扫描摘要授权修复；overrides 用于模拟失效确认，返回底层结果。 */
  const repair = (item, overrides = {}) => repairSkillReceipt({ target: item, bundled: target,
    appVersion: 'receipt-verify', confirmedSha256: item.sha256,
    confirmedReceiptSha256: item.repairReceiptSha256, now: '2026-12-15T00:00:00.000Z', ...overrides })
  const repairable = resetRepair() // 正文已最新但安装记录仍旧。
  assert.equal(repairable.repairReceiptSha256, sha(fs.readFileSync(repairFile)), '确认摘要绑定原始侧车字节')
  for (const item of items) assert.equal(item.repairReceiptSha256, null, '不满足修复条件的副本无修复摘要')
  for (const overrides of [{ confirmedSha256: undefined }, { confirmedReceiptSha256: undefined },
    { confirmedSha256: '' }, { confirmedReceiptSha256: '' }, { confirmedReceiptSha256: 'stale' }]) {
    assert.equal(repair(repairable, overrides).ok, false, '两个摘要均须显式确认')
  }
  const originalBodyStat = fs.statSync(repairable.file) // 修复不得改正文或修改时间。
  const repaired = repair(repairable)
  assert.equal(repaired.ok, true, repaired.error)
  assert.equal(fs.readFileSync(repairable.file, 'utf8'), latest)
  assert.equal(fs.statSync(repairable.file).mtimeMs, originalBodyStat.mtimeMs)
  assert.deepEqual(JSON.parse(fs.readFileSync(repairFile, 'utf8')), { ...oldReceipt,
    version: target.version, sha256: target.sha256, appVersion: 'receipt-verify' })
  assert.deepEqual(repaired.item, inspectSkillInstallations({ roots: [repairRoot], bundled: [target] })[0])
  assert.equal(repair(repairable).ok, false, '修复完成后的旧快照不可重复使用')
  const invalidDate = resetRepair(JSON.stringify({ ...oldReceipt, installedAt: 'invalid' })) // 无效日期回退校验时间。
  assert.equal(repair(invalidDate).item.installedAt, '2026-12-15T00:00:00.000Z')
  for (const receipt of ['null', '[]', '{', JSON.stringify({ ...oldReceipt, skill: 'unknown' }), JSON.stringify({ ...oldReceipt, sha256: 'invalid' }),
    JSON.stringify({ ...oldReceipt, version: undefined }), JSON.stringify({ ...oldReceipt, sha256: undefined })]) {
    const item = resetRepair(receipt) // 来源不明或无法解析不能补造安装记录。
    assert.equal(item.repairReceiptSha256, null)
    assert.equal(repair(item).ok, false)
    assert.equal(fs.readFileSync(repairFile, 'utf8'), receipt)
  }
  for (const changed of ['body', 'receipt', 'missing', 'bundle', 'version']) {
    const item = resetRepair() // 每种变动均从有效快照开始。
    if (changed === 'body') fs.appendFileSync(item.file, '\nchanged')
    if (changed === 'receipt') fs.appendFileSync(repairFile, '\n ')
    if (changed === 'missing') fs.unlinkSync(repairFile)
    const overrides = changed === 'bundle' ? { bundled: { ...target, sha256: 'changed' } }
      : changed === 'version' ? { bundled: { ...target, version: target.version + 1 } } : {} // 模拟清单过期。
    const before = fs.existsSync(repairFile) ? fs.readFileSync(repairFile, 'utf8') : null // 拒绝时不能写入。
    assert.equal(repair(item, overrides).ok, false, changed)
    assert.equal(fs.existsSync(repairFile) ? fs.readFileSync(repairFile, 'utf8') : null, before)
  }
  for (const file of [repairable.file, repairFile]) {
    for (const link of [fs.symlinkSync, fs.linkSync]) {
      const item = resetRepair() // 扫描后再将独立文件替换为共享文件。
      const external = path.join(home, 'repair-external') // 仅临时宿主内的共享目标。
      fs.renameSync(file, external)
      link(external, file)
      const before = fs.readFileSync(external) // 链接目标必须原样保留。
      assert.equal(repair(item).ok, false)
      assert.deepEqual(fs.readFileSync(external), before)
      fs.unlinkSync(file)
      fs.renameSync(external, file)
    }
  }
  const linkedItem = resetRepair() // 技能目录和宿主根目录都不能穿过链接。
  for (const dir of [repairDir, repairRoot.path]) {
    const moved = `${dir}-moved` // 将真实目录移到临时路径，再建立软链接。
    fs.renameSync(dir, moved)
    fs.symlinkSync(moved, dir, 'dir')
    assert.equal(repair(linkedItem).ok, false)
    assert.deepEqual(inspectSkillInstallations({ roots: [repairRoot], bundled: [target], bundledOnly: true }), [])
    fs.unlinkSync(dir)
    fs.renameSync(moved, dir)
  }
  // 模拟通过首轮校验后、打开写句柄时的并发变动，不改仓库内置技能。
  const bundleDir = writeSkill('repair-bundle', latest, null) // 内置入口也使用临时副本。
  const temporaryBundle = { ...target, file: path.join(bundleDir, 'SKILL.md') } // 与当前清单相同的文件。
  for (const changed of ['body', 'receipt', 'bundle', 'receipt-link']) {
    const item = resetRepair() // 有效的待修复快照。
    fs.writeFileSync(temporaryBundle.file, latest)
    const open = fs.openSync // 打开写句柄时才注入变动，验证第二次检查。
    try {
      fs.openSync = (file, flags, ...args) => {
        const fd = open(file, flags, ...args) // 保留真实打开行为。
        if (file === repairFile && typeof flags === 'number' && (flags & fs.constants.O_RDWR)) {
          if (changed === 'body') fs.appendFileSync(item.file, '\nchanged-before-write')
          if (changed === 'receipt') fs.appendFileSync(repairFile, '\n ')
          if (changed === 'bundle') fs.appendFileSync(temporaryBundle.file, '\nchanged-before-write')
          if (changed === 'receipt-link') fs.linkSync(repairFile, path.join(home, 'late-shared-receipt'))
        }
        return fd
      }
      assert.equal(repair(item, { bundled: temporaryBundle }).ok, false, `写前变化 ${changed}`)
      assert.notEqual(JSON.parse(fs.readFileSync(repairFile, 'utf8')).appVersion, 'receipt-verify')
    } finally {
      fs.openSync = open
      fs.rmSync(path.join(home, 'late-shared-receipt'), { force: true })
    }
  }
  for (const changed of ['body', 'receipt']) {
    const item = resetRepair() // 回读异常必须报告失败，不能返回 managed。
    const truncate = fs.ftruncateSync // 写完侧车后注入变动，覆盖回读校验分支。
    try {
      fs.ftruncateSync = (...args) => {
        truncate(...args)
        fs.appendFileSync(changed === 'body' ? item.file : repairFile, '\nchanged-after-write')
      }
      assert.equal(repair(item).ok, false, `回读变化 ${changed}`)
    } finally { fs.ftruncateSync = truncate }
  }
  for (const changed of ['shared', 'receipt']) {
    const item = resetRepair() // 最后一轮内置读取期间发生的侧车变化也要在写前拒绝。
    fs.writeFileSync(temporaryBundle.file, latest)
    const read = fs.readFileSync // 用读取边界模拟另一进程修改文件。
    let bundleReads = 0 // 第二次读取代表写入前的最终内置复核。
    let expectedReceipt = fs.readFileSync(repairFile, 'utf8') // 拒绝写入后应保留的记录。
    try {
      fs.readFileSync = (file, ...args) => {
        const content = read(file, ...args) // 读取仍返回真实文件数据。
        if (file === temporaryBundle.file && ++bundleReads === 2) {
          if (changed === 'shared') fs.linkSync(repairFile, path.join(home, 'late-shared-receipt'))
          else { fs.appendFileSync(repairFile, '\n '); expectedReceipt += '\n ' }
        }
        return content
      }
      assert.equal(repair(item, { bundled: temporaryBundle }).ok, false)
      assert.equal(read(repairFile, 'utf8'), expectedReceipt, '最后读取期间变化的侧车不得覆盖')
    } finally {
      fs.readFileSync = read
      fs.rmSync(path.join(home, 'late-shared-receipt'), { force: true })
    }
  }

  // 覆盖落后的那一份：写完必须自证为最新，且侧车指向内置 sha
  const stale = find('agents', 'fishbone-skills')
  // 版本和指纹都必须匹配，不能凭一份过期的安装记录自动接管文件。
  const receiptFile = path.join(stale.dir, '.fishbone-skill.json') // 原始安装凭据，供恢复验证。
  const savedReceipt = fs.readFileSync(receiptFile, 'utf8') // 保留旧版副本对应的真实测试凭据。
  fs.writeFileSync(receiptFile, JSON.stringify({ ...JSON.parse(savedReceipt), version: target.version - 2 }))
  const drift = inspectSkillInstallations({ roots, bundled }).find(item => item.rootId === 'agents') // 再扫不能放行，旧快照也不能放行。
  assert.equal(drift.ownership, 'modified')
  assert.equal(drift.updatable, false)
  assert.equal(applySkillUpdate({ target: stale, bundled: target, appVersion: 'verify' }).ok, false)
  assert.equal(fs.readFileSync(stale.file, 'utf8'), older)
  fs.writeFileSync(receiptFile, savedReceipt)

  // 把入口或记录替换成相同内容的链接，即使用户授权过旧文件，也不能覆盖另一份文件。
  for (const file of [stale.file, receiptFile]) {
    const external = path.join(home, 'other-copy') // 独立合成目标，模拟其他宿主共享的一份内容。
    fs.renameSync(file, external)
    const original = fs.readFileSync(external, 'utf8') // 拦截失败时会读到被覆盖的内容。
    for (const link of [fs.symlinkSync, fs.linkSync]) {
      link(external, file)
      for (const confirmedSha256 of [undefined, stale.sha256]) {
        assert.equal(applySkillUpdate({ target: stale, bundled: target, appVersion: 'verify', confirmedSha256 }).ok, false)
        assert.equal(fs.readFileSync(external, 'utf8'), original)
        assert.equal(fs.readFileSync(stale.file, 'utf8'), older)
      }
      fs.unlinkSync(file)
    }
    fs.renameSync(external, file)
  }
  const updated = applySkillUpdate({ target: stale, bundled: target, appVersion: '0.7.0', now: '2026-12-06T01:00:00.000Z' })
  assert.equal(updated.ok, true, updated.error)
  assert.equal(updated.item.repairReceiptSha256, null, '正文更新结果不遗留修复摘要')
  assert.equal(fs.readFileSync(path.join(stale.dir, 'SKILL.md'), 'utf8'), latest, '覆盖后内容与内置一致')
  const sidecar = JSON.parse(fs.readFileSync(path.join(stale.dir, '.fishbone-skill.json'), 'utf8'))
  assert.equal(sidecar.version, target.version)
  assert.equal(sidecar.sha256, target.sha256)
  assert.equal(sidecar.installedAt, '2026-12-06T01:00:00.000Z')
  assert.equal(sidecar.appVersion, '0.7.0')
  const after = inspectSkillInstallations({ roots, bundled }).find((item) => item.rootId === 'agents' && item.name === 'fishbone-skills')
  assert.equal(after.ownership, 'managed', '覆盖后归属回到 managed')
  assert.equal(after.state, 'current', '覆盖后不再落后')
  assert.equal(after.updatable, false, '一致之后不再提示更新')

  // 独立安装入口不依赖本地 references，仍可通过 MCP 按需获取专题。
  assert.deepEqual(fs.readdirSync(stale.dir).sort(), ['.fishbone-skill.json', 'SKILL.md'])
  // 探测之后用户又手改或移除了侧车：旧快照不能授权覆盖当前文件。
  fs.writeFileSync(path.join(stale.dir, 'SKILL.md'), `${latest}\n用户手改`, 'utf8')
  const modified = fs.readFileSync(path.join(stale.dir, 'SKILL.md'), 'utf8')
  assert.equal(applySkillUpdate({ target: stale, bundled: target, appVersion: 'verify' }).ok, false)
  assert.equal(fs.readFileSync(path.join(stale.dir, 'SKILL.md'), 'utf8'), modified)

  // 用户在设置页确认覆盖只能授权看到的版本；随后又发生手改则必须重新确认。
  const manual = find('claude-code', 'fishbone-skills')
  const explicit = { target: manual, bundled: target, appVersion: 'verify', confirmedSha256: manual.sha256 }
  assert.equal(applySkillUpdate({ ...explicit, confirmedSha256: undefined }).ok, false)
  assert.equal(applySkillUpdate(explicit).ok, true)
  assert.equal(fs.readFileSync(manual.file, 'utf8'), latest)
  assert.equal(applySkillUpdate(explicit).ok, false)

  // 同步脚本只能补未安装入口；已有副本即使有侧车，也不得自动覆盖。
  const { execFileSync } = require('node:child_process')
  execFileSync(process.execPath, [path.join(__dirname, 'sync-skills.js')], {
    env: { ...process.env, FISHBONE_SKILLS_DIR: path.join(home, '.agents/skills') },
  })
  assert.equal(fs.readFileSync(path.join(stale.dir, 'SKILL.md'), 'utf8'), modified)
  assert.deepEqual(fs.readdirSync(stale.dir).sort(), ['.fishbone-skill.json', 'SKILL.md'])
  fs.unlinkSync(path.join(stale.dir, '.fishbone-skill.json'))
  assert.equal(applySkillUpdate({ target: stale, bundled: target, appVersion: 'verify' }).ok, false)
  assert.equal(fs.readFileSync(path.join(stale.dir, 'SKILL.md'), 'utf8'), modified)

  // 新安装仍只复制入口，不强制写入参考资料或补造侧车。
  const freshRoot = path.join(home, 'fresh-skills')
  execFileSync(process.execPath, [path.join(__dirname, 'sync-skills.js')], {
    env: { ...process.env, FISHBONE_SKILLS_DIR: freshRoot },
  })
  assert.deepEqual(fs.readdirSync(path.join(freshRoot, 'fishbone-skills')), ['SKILL.md'])

  // 未安装时也不能穿过技能目录的软链接写到另一宿主。
  const linkedRoot = path.join(home, 'linked-skills') // 仅技能子目录是链接。
  const elsewhere = path.join(home, 'elsewhere') // 模拟不应被更新的外部目录。
  fs.mkdirSync(linkedRoot)
  fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, path.join(linkedRoot, 'fishbone-skills'), 'dir')
  const refused = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, 'sync-skills.js')], {
    env: { ...process.env, FISHBONE_SKILLS_DIR: linkedRoot },
  }) // 脚本应报出跳过的原因，而不是声称同步成功。
  assert.equal(refused.status, 1)
  assert.deepEqual(fs.readdirSync(elsewhere), [])

  console.log('skill installations verified: 4 类归属、定点扫描、安装记录修复及双摘要复核、共享文件拒绝、正文更新回归')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
