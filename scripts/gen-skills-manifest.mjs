/*
 * 生成 skills/manifest.json：内置技能版本号与内容指纹的单一来源，随安装包一起分发。
 * 用法：node scripts/gen-skills-manifest.mjs [--check]
 *   --check 只校验不写入：manifest 与技能文件不一致、版本倒退、改了内容没 bump version 时退出码 1。
 * 约定：
 *   - 每个随 App 发布的技能必须在 SKILL.md frontmatter 声明整数 version，内容一改就 +1；
 *   - manifest 记录 sha256，用于判断已安装副本是否落后或被人改过；
 *   - 内容没变时不重写文件，避免 generatedAt 让工作区长期处于脏状态。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const skillsRoot = path.resolve(here, '..', 'skills')
const manifestPath = path.join(skillsRoot, 'manifest.json')
const checkOnly = process.argv.includes('--check')

/** 技能文件开头的 --- 块；没有 frontmatter 时返回 null */
function frontmatter(text) {
  const matched = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!matched) return null
  const fields = {}
  for (const line of matched[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (pair) fields[pair[1]] = pair[2].trim()
  }
  return fields
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 读仓库内置技能：目录 + SKILL.md，version 缺失直接报错（内置技能必须有版本） */
function readSkills() {
  if (!fs.existsSync(skillsRoot)) return []
  const skills = []
  const problems = []
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = path.join(skillsRoot, entry.name, 'SKILL.md')
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    const fields = frontmatter(text)
    if (!fields) {
      problems.push(`${entry.name}：SKILL.md 缺少 frontmatter`)
      continue
    }
    const version = Number.parseInt(fields.version ?? '', 10)
    if (!Number.isInteger(version) || version < 1) {
      problems.push(`${entry.name}：frontmatter 缺少 version（需为 ≥1 的整数）`)
      continue
    }
    // 专题单列指纹：入口 sha256 与安装侧车保持原语义，不要求本地安装专题。
    const references = []
    const names = [...new Set([...text.matchAll(/fishbone:\/\/skills\/[a-z0-9-]+\/references\/([a-z0-9-]+\.md)/g)]
      .map((match) => match[1]))].sort()
    for (const name of names) {
      const reference = path.join(skillsRoot, entry.name, 'references', name)
      try {
        if (!fs.lstatSync(reference).isFile() || fs.lstatSync(reference).isSymbolicLink()) throw new Error('不是普通文件')
        references.push({ file: `references/${name}`, sha256: sha256(fs.readFileSync(reference, 'utf8')) })
      } catch {
        problems.push(`${entry.name}：专题 references/${name} 缺失或不是普通文件`)
      }
    }
    skills.push({ name: entry.name, version, sha256: sha256(text), ...(references.length ? { references } : {}) })
  }
  return { skills: skills.sort((a, b) => a.name.localeCompare(b.name)), problems }
}

/** 读已有 manifest；读不到或结构不对时当作没有 */
function readManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!Array.isArray(parsed?.skills)) return null
    return parsed
  } catch {
    return null
  }
}

function sameSkills(left, right) {
  if (!Array.isArray(left) || left.length !== right.length) return false
  return left.every((item, index) => {
    const other = right[index]
    return item.name === other.name && item.version === other.version && item.sha256 === other.sha256
      && JSON.stringify(item.references ?? []) === JSON.stringify(other.references ?? [])
  })
}

const { skills, problems } = readSkills()
if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`)
  console.error('内置技能必须声明 frontmatter version；修好后重新执行 pnpm skills:manifest')
  process.exitCode = 1
} else if (checkOnly) {
  const manifest = readManifest()
  if (!manifest) {
    console.error('✗ 没有 skills/manifest.json：执行 pnpm skills:manifest 生成')
    process.exitCode = 1
  } else {
    const previous = new Map(manifest.skills.map((skill) => [skill.name, skill]))
    const failures = []
    const stale = []
    for (const skill of skills) {
      const before = previous.get(skill.name)
      previous.delete(skill.name)
      if (!before) {
        stale.push(`${skill.name}：manifest 里没有这个技能`)
        continue
      }
      if (skill.version < before.version) {
        failures.push(`${skill.name}：版本倒退（v${before.version} → v${skill.version}）`)
        continue
      }
      if (skill.sha256 !== before.sha256 && skill.version === before.version) {
        failures.push(`${skill.name}：内容已改但没有递增 version（仍是 v${skill.version}）`)
        continue
      }
      if (skill.sha256 !== before.sha256 || skill.version !== before.version) {
        stale.push(`${skill.name}：已到 v${skill.version}，manifest 还记着 v${before.version}`)
      }
      if (JSON.stringify(skill.references ?? []) !== JSON.stringify(before.references ?? [])) {
        stale.push(`${skill.name}：专题指纹与 manifest 不一致`)
      }
    }
    for (const name of previous.keys()) stale.push(`${name}：manifest 里有但技能文件已不存在`)

    for (const failure of failures) console.error(`✗ ${failure}`)
    if (failures.length > 0) {
      console.error('技能版本约束被破坏：内容变更必须同时递增 frontmatter version')
      process.exitCode = 1
    } else if (stale.length > 0) {
      for (const item of stale) console.error(`⚠ ${item}`)
      console.error('skills/manifest.json 与技能文件不一致：执行 pnpm skills:manifest 后提交')
      process.exitCode = 1
    } else {
      console.log(`技能清单一致：${skills.map((skill) => `${skill.name}@v${skill.version}`).join('、')}`)
    }
  }
} else {
  const manifest = readManifest()
  if (manifest && sameSkills(manifest.skills, skills)) {
    console.log(`技能清单已是最新：${skills.map((skill) => `${skill.name}@v${skill.version}`).join('、')}`)
  } else {
    const payload = { generatedAt: new Date().toISOString(), skills }
    fs.writeFileSync(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    console.log(`已生成 ${path.relative(process.cwd(), manifestPath)}：${skills.map((skill) => `${skill.name}@v${skill.version}`).join('、')}`)
  }
}
