/* 把仓库 skills/ 的未安装入口补到本机技能目录：已有副本只报告，绝不自动覆盖
 * 用法：pnpm skills:sync [--check]（--check 只比对不写入，退出码 1 表示有差异）
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const repoSkills = path.resolve(__dirname, '..', 'skills')
const targetRoot = process.env.FISHBONE_SKILLS_DIR || path.join(os.homedir(), '.agents', 'skills')
const checkOnly = process.argv.includes('--check')

function listSkillDirs(root) {
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(root, name, 'SKILL.md')))
}

function sameFile(left, right) {
  return fs.existsSync(right) && fs.readFileSync(left).equals(fs.readFileSync(right))
}

const changed = []
const added = []
const skipped = [] // 链接、共享或非普通文件只能报出，不能写入或误报同步成功。
for (const name of listSkillDirs(repoSkills)) {
  const source = path.join(repoSkills, name, 'SKILL.md')
  const targetDir = path.join(targetRoot, name)
  const target = path.join(targetDir, 'SKILL.md')
  // 逐层检查宿主技能根与技能目录；即使入口还不存在也不能沿目录链接创建文件。
  if ([targetRoot, targetDir].some(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === false)) {
    skipped.push(name)
    continue
  }
  const existing = fs.lstatSync(target, { throwIfNoEntry: false }) // 断开的链接也视为已有入口。
  // 已有副本可能含用户工作流，连带侧车也不构成脚本自动覆盖的授权。
  if (existing) {
    if (!existing.isFile() || existing.nlink !== 1) skipped.push(name)
    else if (!sameFile(source, target)) changed.push(name)
    continue
  }
  added.push(name)
  if (checkOnly) continue
  fs.mkdirSync(targetDir, { recursive: true })
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
}

if (skipped.length) {
  console.error(`技能目录或文件为链接、共享文件或类型异常，已跳过：${skipped.join(', ')}`)
  process.exitCode = 1
} else if (checkOnly && !fs.existsSync(targetRoot)) {
  console.log(`本机没有技能目录（${targetRoot}），跳过一致性检查`)
  process.exitCode = 0
} else if (checkOnly) {
  if (added.length || changed.length) {
    console.error(`技能目录与仓库不一致：新增 ${added.join(', ') || '无'}；有改动 ${changed.join(', ') || '无'}`)
    console.error('已有副本不会自动覆盖；请审阅差异后显式更新，未安装入口可用 pnpm skills:sync 补齐')
    process.exitCode = 1
  } else {
    console.log(`技能已同步：${repoSkills} → ${targetRoot}`)
  }
} else {
  console.log(`同步完成：新增 ${added.length} 个（${added.join(', ') || '无'}），保留已有差异副本 ${changed.length} 个（${changed.join(', ') || '无'}）`)
  console.log(`目标：${targetRoot}`)
}
