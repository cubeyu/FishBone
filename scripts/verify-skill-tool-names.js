'use strict'

/*
 * 技能漂移检查：技能文档里写的 FishBone 工具名，是否还存在于当前 MCP。
 * 用法：node scripts/verify-skill-tool-names.js（需先 build）
 *       FISHBONE_SKILLS_DIR=/path/to/skills node scripts/verify-skill-tool-names.js
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MCP_TOOLS } = require('../dist/main/mcp/mcp-server.js')

/* 默认扫两处：仓库内置技能（随 App 发布）与用户目录（个人工作流），都查才能防漂移 */
const repoSkills = path.resolve(__dirname, '..', 'skills')
const roots = [...new Set([repoSkills, path.resolve(process.env.FISHBONE_SKILLS_DIR || path.join(os.homedir(), '.agents', 'skills'))])]
const known = new Set(MCP_TOOLS.map((tool) => tool.name))
const PREFIXES = ['mcp__fishbone__', 'mcp_fishbone_']
/* 只把「动词_宾语」形态的裸词当工具名，避免把 status / path / file_name 这类参数名误判 */
const TOOL_SHAPE = /^(?:list|get|create|update|batch|delete|move|reorder|add|remove|link|unlink|adopt|transfer|generate|audit|write|append|read|search|sync|propose|outline|knowledge)_[a-z0-9_]+$/
/**
 * 否定句里的工具名不算漂移：技能经常写「没有 delete_project」来说明边界，
 * 或在排障章节复述失效的旧写法（「`--mcp-stdio` 已移除」「查不到 `mcp_fishbone_*`」）。
 * 这些是在描述「不能用」，不是真的在调用。
 */
const NEGATIVE = /没有|不存在|不支持|已下线|不再|已删除|已移除|移除|不要|别用|别调|未提供|查不到|找不到|不可用|失效|超时|exited/

const OBSOLETE = [
  { pattern: /--mcp-stdio/, message: 'stdio 入口已下线，改为本地 HTTP 端点' },
  { pattern: /mcp-entry\.js/, message: 'mcp-entry.js 已删除，不再有 Node 独立入口' },
]

function skillFiles() {
  const files = []
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const file = path.join(root, entry.name, 'SKILL.md')
      if (fs.existsSync(file)) files.push(file)
      // 仓库的专题也是对外分发的工具说明，不能因为安装时只复制入口而漏检。
      if (root === repoSkills && entry.name === 'fishbone-skills') {
        const directory = path.join(root, entry.name, 'references')
        for (const topic of fs.readdirSync(directory, { withFileTypes: true })) {
          if (topic.isFile() && topic.name.endsWith('.md')) files.push(path.join(directory, topic.name))
        }
      }
    }
  }
  return files
}

function firstToken(span) {
  return span.trim().split(/[\s({[]/)[0].replace(/[.,;:)]+$/, '')
}

function scan(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const unknown = []
  const obsolete = []
  const used = new Set()
  let mentions = 0
  lines.forEach((line, index) => {
    const at = index + 1
    for (const match of line.matchAll(/`([^`]+)`/g)) {
      const token = firstToken(match[1])
      let name = token
      const prefix = PREFIXES.find((value) => token.startsWith(value))
      if (prefix) name = token.slice(prefix.length)
      if (!prefix && !known.has(name) && !TOOL_SHAPE.test(token)) continue
      mentions += 1
      if (known.has(name)) used.add(name)
      else if (!NEGATIVE.test(line)) unknown.push({ at, token, name })
    }
    if (!NEGATIVE.test(line)) {
      for (const rule of OBSOLETE) {
        if (rule.pattern.test(line)) obsolete.push({ at, message: rule.message })
      }
    }
  })
  return { unknown, obsolete, used, mentions }
}

function main() {
  const files = skillFiles()
  if (files.length === 0) {
    console.error(`未找到技能目录：${roots.join(', ')}`)
    process.exitCode = 1
    return
  }

  let totalMentions = 0
  let unknownCount = 0
  let obsoleteCount = 0
  const used = new Set()
  const scanned = []

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    /* 只检查与 FishBone 相关的技能，避免把其它 MCP 的技能算进来 */
    if (path.basename(path.dirname(file)) !== 'references' && !/fishbone/i.test(text) && !PREFIXES.some((prefix) => text.includes(prefix))) continue
    const rel = roots.map((root) => path.relative(root, file)).find((value) => !value.startsWith('..')) ?? file
    const result = scan(file)
    scanned.push(rel)
    totalMentions += result.mentions
    result.used.forEach((name) => used.add(name))
    for (const item of result.unknown) {
      unknownCount += 1
      console.error(`✗ ${rel}:${item.at} 未知工具 \`${item.token}\` → 当前没有 ${item.name}`)
    }
    for (const item of result.obsolete) {
      obsoleteCount += 1
      console.error(`⚠ ${rel}:${item.at} ${item.message}`)
    }
  }

  const uncovered = [...known].filter((name) => !used.has(name)).sort()
  console.log(`扫描 ${scanned.length} 份 FishBone 技能与专题，${totalMentions} 处工具引用：未知 ${unknownCount}，过时写法 ${obsoleteCount}。`)
  if (uncovered.length > 0) {
    console.log(`未被任何技能提及（${uncovered.length}/${known.size}）：${uncovered.join('、')}`)
  }
  if (unknownCount > 0 || obsoleteCount > 0) {
    console.error('技能与 MCP 已漂移：先修上面的引用，再提交。')
    process.exitCode = 1
    return
  }
  console.log('技能中的工具名与当前 MCP 完全一致。')
}

main()
