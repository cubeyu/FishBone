/** 随 App 打包的 Agent 技能：以 MCP resources 暴露，客户端读取后自行写入技能目录 */
/** 每个技能都带版本号与内容指纹：已安装副本据此判断是否落后、是否被人改过 */

import { readFileSync, readdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { ListResourcesRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpToolProfile } from './mcp-config'
import type { DataChangeDomain } from '../../shared/data-change'

/** 工具目录与校验器只依赖静态 schema：缓存一次，供每个 HTTP 会话复用 */
export interface FishboneMcpOptions {
  /** 随 App 打包的技能目录：通过 MCP resources 暴露，供 Agent 自行取用安装 */
  skillsDir?: string
  /** 这次请求用的凭证名：写进调用记录，便于按客户端筛选 */
  clientName?: string
  /** 本机凭证稳定 ID：用于隔离不同凭证的提议回执。 */
  clientId?: string
  /** 凭证级写权限：只能进一步限制写入，不能越过全局写开关。 */
  allowWrite?: boolean
  /** 这条凭证的工具档位：core 只暴露高频工具，缺省 full */
  toolProfile?: McpToolProfile
  /** 每次创建项目时读取客户端当前的默认存储目录。 */
  defaultProjectDir?: () => string
  /**
   * 写工具成功后通知宿主界面刷新对应数据。
   * 只在结果无错时调用；宿主负责合并短时间内的多次调用再广播。
   */
  onDataChanged?: (domain: DataChangeDomain) => void
}

/** 一个内置技能：name/version/sha256 是副本比对的三个锚点 */
export interface BundledSkill {
  name: string
  /** SKILL.md frontmatter 的 version；缺省为 0（未标版本的历史技能） */
  version: number
  /** SKILL.md 全文 sha256：判断安装副本是否为同一份内容 */
  sha256: string
  description: string
  file: string
}

/** 安装凭据文件名：与 SKILL.md 同目录，FishBone 据此认领副本（有它才允许自动覆盖） */
export const SKILL_SIDECAR_FILE = '.fishbone-skill.json'

/** 只读专题资源白名单：新增文件必须显式登记，不能通过任意路径读取磁盘。 */
const SKILL_REFERENCE_FILES = [
  'connection.md', 'workflows.md', 'tasks.md', 'knowledge.md', 'versions.md', 'maintenance.md', 'appstore-copy.md',
] as const

/** 按目录及可选文件名取得只读专题；拒绝符号链接，返回 URI、正文与内容指纹。 */
async function listSkillReferences(skillsDir: string | undefined, requestedName?: string) {
  if (!skillsDir) return []
  if (requestedName && !SKILL_REFERENCE_FILES.some((name) => name === requestedName)) return []
  const directory = path.join(skillsDir, 'fishbone-skills', 'references')
  for (const dir of [path.dirname(directory), directory]) {
    const stat = await fs.lstat(dir).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return []
  }
  const references = []
  for (const name of SKILL_REFERENCE_FILES) {
    if (requestedName && name !== requestedName) continue
    const file = path.join(directory, name)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.isSymbolicLink()) continue
    const text = await fs.readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    references.push({ name, text, uri: `fishbone://skills/fishbone-skills/references/${name}`, sha256: sha256(text) })
  }
  return references
}

/** 侧车字段约定：技能把副本写到本机时按这个结构落盘，后续据此判断落后还是被手改 */
export function skillSidecarSpec() {
  return {
    fileName: SKILL_SIDECAR_FILE,
    required: ['skill', 'version', 'sha256', 'installedAt', 'appVersion'],
    example: {
      skill: 'fishbone-skills',
      version: 1,
      sha256: 'SKILL.md 全文的 sha256，取 get_skill_manifest 里同名同版本的值',
      installedAt: 'ISO 8601 时间',
      appVersion: '安装时的 FishBone 版本',
    },
    note: '没有侧车视为用户手装或手改，只提示不覆盖；覆盖技能时一并重写侧车。',
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** frontmatter 块（--- 之间的内容）；没有 frontmatter 时返回 null */
function frontmatterBlock(text: string): string | null {
  const matched = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  return matched ? matched[1] : null
}

/** 取 frontmatter 里的一个字段：只在前导块里匹配，避免正文里同名文字被当成元信息 */
function frontmatterValue(text: string, key: string): string | null {
  const block = frontmatterBlock(text)
  if (block === null) return null
  const matched = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(block)
  return matched ? matched[1].trim() : null
}

/** 把一个 SKILL.md 解析成技能记录；description 缺失时退回全文扫描（兼容没有 frontmatter 的历史技能） */
export function readSkill(name: string, file: string, text: string): BundledSkill {
  const rawVersion = Number.parseInt(frontmatterValue(text, 'version') ?? '', 10)
  const version = Number.isFinite(rawVersion) && rawVersion > 0 ? rawVersion : 0
  const description = frontmatterValue(text, 'description')
    ?? (/^description:\s*(.+)$/m.exec(text)?.[1].trim() ?? '')
  return { name, version, sha256: sha256(text), description: description.slice(0, 200), file }
}

/** 技能目录里可用的技能（子目录 + SKILL.md） */
export async function listBundledSkills(skillsDir: string | undefined): Promise<BundledSkill[]> {
  if (!skillsDir) return []
  const entries = await fs.readdir(skillsDir, { withFileTypes: true }).catch(() => [])
  const skills: BundledSkill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = path.join(skillsDir, entry.name, 'SKILL.md')
    const text = await fs.readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    skills.push(readSkill(entry.name, file, text))
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/** 资源的一行描述：版本在前，客户端不需要额外字段就能看出新旧 */
export function describeSkill(skill: BundledSkill): string {
  const summary = skill.description || 'FishBone MCP 技能'
  return `v${skill.version} · ${summary}`
}

/**
 * instructions 里要写的「内置技能名@版本」：拼 instructions 是同步的，这里同步读。
 * 优先读构建期生成的 manifest.json；开发态没有时退回扫描目录。按目录缓存一次（技能随安装包变化，重启即刷新）。
 */
export function skillManifestLine(skillsDir: string | undefined): string {
  if (!skillsDir) return ''
  if (manifestLineCache?.dir !== skillsDir) {
    manifestLineCache = { dir: skillsDir, line: buildManifestLine(skillsDir) }
  }
  return manifestLineCache.line
}

let manifestLineCache: { dir: string; line: string } | null = null

function buildManifestLine(skillsDir: string): string {
  try {
    const parsed = JSON.parse(readFileSync(path.join(skillsDir, 'manifest.json'), 'utf8')) as {
      skills?: Array<{ name?: unknown; version?: unknown }>
    }
    const items: string[] = []
    for (const item of parsed.skills ?? []) {
      if (typeof item?.name === 'string' && typeof item?.version === 'number') {
        items.push(`${item.name}@v${item.version}`)
      }
    }
    if (items.length > 0) return items.sort().join('、')
  } catch { /* 没有 manifest：退回扫描目录 */ }
  try {
    const items: string[] = []
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const file = path.join(skillsDir, entry.name, 'SKILL.md')
      try {
        const skill = readSkill(entry.name, file, readFileSync(file, 'utf8'))
        items.push(`${skill.name}@v${skill.version}`)
      } catch { /* 没有 SKILL.md 的目录不算技能 */ }
    }
    return items.sort().join('、')
  } catch {
    return ''
  }
}

/** 把内置技能注册成 fishbone://skills/<name> 资源；无目录时返回空列表 */
export function registerSkillResources(server: Server, skillsDir: string | undefined): void {
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const skills = await listBundledSkills(skillsDir)
    const references = await listSkillReferences(skillsDir)
    return {
      resources: [...skills.map((skill) => ({
        uri: `fishbone://skills/${skill.name}`,
        name: skill.name,
        description: describeSkill(skill),
        mimeType: 'text/markdown',
        // 版本与指纹同时给出：副本据此判断「落后」还是「被本地改过」
        _meta: { version: skill.version, sha256: skill.sha256 },
      })), ...references.map((reference) => ({
        uri: reference.uri,
        name: `fishbone-skills/references/${reference.name}`,
        description: 'FishBone 按需只读专题；无需安装到本地',
        mimeType: 'text/markdown',
        _meta: { sha256: reference.sha256 },
      }))],
    }
  })

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = String(request.params.uri ?? '')
    if (uri.startsWith('fishbone://skills/fishbone-skills/references/')) {
      const name = uri.slice('fishbone://skills/fishbone-skills/references/'.length)
      const reference = (await listSkillReferences(skillsDir, name)).find((item) => item.uri === uri)
      if (!reference) return { contents: [] }
      return { contents: [{ uri, mimeType: 'text/markdown', text: reference.text }] }
    }
    const matched = /^fishbone:\/\/skills\/([a-z0-9-]+)$/i.exec(uri)
    if (!matched) return { contents: [] }
    const skill = (await listBundledSkills(skillsDir)).find((item) => item.name === matched[1])
    if (!skill) return { contents: [] }
    const text = await fs.readFile(skill.file, 'utf8')
    return { contents: [{ uri, mimeType: 'text/markdown', text }] }
  })
}
