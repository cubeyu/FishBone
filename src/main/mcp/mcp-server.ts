import { ActivityRecorder, type ActivityOutcome } from '../activity-feed'
import { classifyTool, dataChangeDomain } from './mcp-activity'
import { ProjectSelectionError, resolveDomainProject } from './mcp-domain'
import { batchUpdateTasks } from './mcp-task-batch'
import { getProjectContext } from './mcp-project-context'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import path from 'node:path'
import fs from 'node:fs/promises'
import { currentRuntime, mcpWriteDenial, readMcpConfig } from './mcp-config'
import { CLI_META } from '../../shared/cli-commands'
import { MCP_TOOLS, domainByName, toolCatalog } from './mcp-tools'
import { listBundledSkills, registerSkillResources, skillManifestLine, skillSidecarSpec, type FishboneMcpOptions } from './mcp-skills'
import { CORE_TOOL_NAMES, CORE_TOOL_SET } from './mcp-tools'

export { CORE_TOOL_NAMES, MCP_TOOL_GROUPS, MCP_TOOLS } from './mcp-tools'
export type { McpToolEntry, McpToolParam } from './mcp-tools'
import type { Bug, Project, Requirement } from '../../shared/models'
import { PROJECT_TYPES } from '../../shared/models'
import { collectMarkdownHeadingsWithLines } from '../../shared/markdown-outline'
import { validateProjectMeta } from '../../shared/project-meta-standard'
import { normalizeVaultPath, resolveVaultAccess } from '../../shared/vault-permissions'
import type { ProjectDatabase, ProjectInput } from '../db/project-database'
import { createProjectInDefaultFolder } from '../project-folder'
import { contentRevision, VaultConflictError, type VaultService } from '../vault/vault-service'
import type { VaultPermissionService } from '../vault/vault-permissions'
import { getKnowledgeSearch } from '../search/knowledge-search'
import { TaskService } from '../tasks/task-service'
import { findTaskRow, taskDetail, taskKindName, taskListRow, taskProject, taskTimes } from '../tasks/task-presenter'
import {
  normalizeTaskKind, parseTaskPatch, validateProjectTypes, validateProjectLanguages, matchesTaskFilters,
  resolveStatus, type TaskKind,
} from '../tasks/task-fields'
import { resolveCloseTarget } from '../capture/capture-actions'
import { ORGANIZATION_RULES_TEXT, ORGANIZATION_RULES } from './mcp-rules'
import { TASK_FIELD_GUIDE_TEXT, BUG_COLLECT_TEMPLATE, REQUIREMENT_COLLECT_TEMPLATE, TASK_FIELD_NOTES } from './mcp-task-guide'
import { DOCUMENT_GUIDE_TYPES, documentGuide } from './mcp-document-guide'
import { auditDocuments, type AuditDocumentInput } from './mcp-document-audit'
import type { CaptureInbox } from '../capture/capture-inbox'
import * as dbmlParse from '@dbml/parse'
import { createDbmlCompiler, parseDbmlWith, serializeDbml } from '../../shared/dbml-model'
import { normalizeDbmlSchema } from '../knowledge-design/dbml-normalize'
import { apiDesignFromOpenApi, normalizeApiDesign, parseOpenApiText } from '../knowledge-design/api-design-normalize'
import { designFileName, designTargetPath, endpointsToOpenApi, normalizeDbmlText, stringifyYaml } from '../knowledge-design/design-files'

export {
  DEFAULT_MCP_HTTP_PORT, createMcpAccessKey, createMcpAccessToken, currentRuntime, mcpConfigPath,
  readMcpConfig, setMcpRuntime, writeMcpConfig,
} from './mcp-config'
export type { McpAccessKey, McpConfig, McpHttpConfig, McpRuntime } from './mcp-config'

/** DBML 编译器无状态，复用一个实例 */
const dbmlCompiler = createDbmlCompiler(dbmlParse)

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
})

const fail = (message: string) => ({
  isError: true,
  content: [{ type: 'text' as const, text: message }],
})

/** 知识库权限话术：读锁与"文件不存在"保持同一句，避免 Agent 确认被隐藏文件的存在 */
const HIDDEN_DOCUMENT = '找不到该文档，请先调用 list_documents 查看当前可访问的路径'
const WRITE_LOCKED = '该文件已设置「MCP 禁止写入」，请在 FishBone → 设置 → 集成 → 知识库权限 中解除后重试'
const CREATE_LOCKED = '目标分组已设置「MCP 禁止写入」，无法在其中新建文档'
const CREATE_FOLDER_LOCKED = '目标分组已设置「MCP 禁止写入」，无法在其中新建文件夹'
const MOVE_SOURCE_LOCKED = '该文件已设置「MCP 禁止写入」，无法移动'
const MOVE_TARGET_LOCKED = '目标位置已设置「MCP 禁止写入」，无法移动到该分组'
const DELETE_LOCKED = '该文件已设置「MCP 禁止写入」，无法删除'
const DELETE_TREE_LOCKED = '该文件夹内有受 MCP 限制的文件，无法删除'

/** 归一化 MCP 传入的知识库路径；create 时按 VaultService 规则补 .md */
function knowledgePath(value: unknown, options: { addMarkdownExtension?: boolean } = {}): string {
  const raw = String(value ?? '').trim()
  if (/^(?:[A-Za-z]:|[\\/])/.test(raw)) {
    throw new Error('path 必须是相对知识库根目录的路径')
  }
  let clean = normalizeVaultPath(raw)
  if (options.addMarkdownExtension && clean && !/\.(md|dbml)$/i.test(clean)) clean = `${clean}.md`
  return clean
}

/** 图标 data URL 的图片类型 → 文件后缀 */
const PROJECT_ICON_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
}

/**
 * 同步项目图标文件：与桌面端「编辑项目」一致，把 data URL 落到 `<项目目录>/.fishbone/icon.<ext>`。
 * 只写数据库会让目录侧图标与列表不一致，所以 MCP 写入时一并处理。
 * @returns written（已写入）/ removed（已清除）/ skipped（目录或数据格式不满足）/ failed（写盘失败）
 */
async function syncProjectIconFile(directory: string | undefined, icon: string): Promise<'written' | 'removed' | 'skipped' | 'failed'> {
  if (!directory) return 'skipped'
  const iconDir = path.join(directory, '.fishbone')
  const removeAll = async () => {
    await Promise.all(Object.values(PROJECT_ICON_EXT).map((ext) =>
      fs.rm(path.join(iconDir, `icon.${ext}`), { force: true }).catch(() => undefined)))
  }
  try {
    if (!icon) {
      await removeAll()
      return 'removed'
    }
    const matched = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(icon)
    if (!matched) return 'skipped'
    const ext = PROJECT_ICON_EXT[matched[1].toLowerCase()] ?? 'png'
    await fs.mkdir(iconDir, { recursive: true })
    await removeAll()
    await fs.writeFile(path.join(iconDir, `icon.${ext}`), Buffer.from(matched[2], 'base64'))
    return 'written'
  } catch (error) {
    process.stderr.write(`[mcp] 项目图标文件同步失败：${(error as Error).message}\n`)
    return 'failed'
  }
}

/** 单次工具调用内的权限视图：读锁隐藏、写锁只挡写入 */
function knowledgeAccess(permissions: VaultPermissionService, project: Project) {
  const rows = permissions.list(project.id)
  const root = project.vaultRoot ?? ''
  return {
    readDenied: (target: string) => resolveVaultAccess(rows, root, target).denyRead,
    writeDenied: (target: string) => resolveVaultAccess(rows, root, target).denyWrite,
  }
}

async function readAccessibleDocument(
  database: ProjectDatabase, vault: VaultService, permissions: VaultPermissionService, project: Project, target: string,
) {
  if (knowledgeAccess(permissions, project).readDenied(target)) return null
  const root = await vault.root(project.id)
  if (root !== project.vaultRoot) return null
  // 与 Vault 列表一致，只接受库内的真实路径，文件或父目录的符号链接不能成为另一条读取入口。
  const fullPath = path.join(root, target)
  const [realRoot, realFile, entry] = await Promise.all([fs.realpath(root), fs.realpath(fullPath), fs.lstat(fullPath)])
  const relative = path.relative(realRoot, realFile).split(path.sep).join('/')
  if (!entry.isFile() || relative.normalize('NFC') !== target.normalize('NFC')) return null
  const doc = await vault.read(project.id, target)
  // 等待读盘期间路径、绑定或读锁都可能改变。
  if (doc.path !== target || await fs.realpath(fullPath) !== realFile) return null
  if (database.getProject(project.id)?.vaultRoot !== root || knowledgeAccess(permissions, project).readDenied(target)) return null
  return doc
}

export function createFishboneMcpServer(
  database: ProjectDatabase,
  vault: VaultService,
  vaultPermissions: VaultPermissionService,
  options: FishboneMcpOptions = {},
  capture?: CaptureInbox,
): Server {
  // 版本自检放在 instructions 第一行：客户端连上就能看到 App 与内置技能的版本，不必再调工具
  const appVersion = currentRuntime().version
  /* 档位只在服务端裁剪：tools/list 与调用校验共用同一份集合，避免「看得到调不通」 */
  const profile = options.toolProfile ?? 'full'
  const skillVersions = skillManifestLine(options.skillsDir)
  const versionLine = `当前 FishBone ${appVersion}${skillVersions ? `，内置技能 ${skillVersions}` : ''}。版本一致时无需反复自检。升级前调用 get_skill_manifest，仅当侧车存在且指纹匹配时，才可用 fishbone://skills/<name> 覆盖本地副本。`
  const server = new Server(
    { name: 'fishbone', version: appVersion },
    { capabilities: { tools: {}, resources: {} }, instructions: [
      versionLine,
      ...(options.allowWrite === false ? ['当前凭证仅限只读，不能提交提议或直接写入。'] : []),
      '复杂请求先读 fishbone-skills。整理开发进度、列出需求模块或汇总时，应只读查询。明确登记需求或 BUG 用 create_task：先 get_task_field_guide、list_tasks 查重，写后 get_task 核对。',
      '用 list_projects 确认目标，优先复用项目 ID。单项目概览用 get_project_context。项目同名或多项目写入时不要猜测。同一意图只选直写或提议之一。',
      '项目记忆是每个项目独立的 Markdown 规范/索引（get_project_context 的 memory 字段）：处理项目问题前先读；有知识库索引就先按索引定位，再 search_knowledge / read_document；用户要求更新时才用 update_project 传 memory（整段覆盖）。',
      '只在用户明确要求收录，或用户拍板的新功能 / 重要方案 / 可复现功能 BUG 时用 propose_capture；普通代码修改、样式微调、重构和实现细节不要自动建需求，同一需求只记一条。关闭用 propose_close，优先 taskId，需手动确认。用原凭证和 proposalId 调 get_proposal_status，只有 approved 表示已写入。',
      '知识库主题用 search_knowledge，按命中行号和 revision 回读。粘贴 project=<ID> path=<路径> 直接 read_document；读锁按不存在处理。',
      '项目资料（meta）用 get_project_context / list_projects 读；App 对外发布至少「英文名称」「下载地址」（多条渠道建同名分组），有 Git 仓库就填，并补 Bundle ID / 包名；Web 用「访问地址」、SDK 用「包名」「文档」。规范见 fishbone-skills 的 project-meta 专题。update_project 的 meta 是整对象替换，先读再合并。',
      '版本勾选了 iOS 且写了中文「内容介绍」后，要为这版做 App Store「版本新增内容」的多语言译文：目标语言 = 项目「支持语言」(languages) 去掉中文原文（未配置支持语言时兜底 en-US）。create_version / update_version 返回的 appStoreCopy.translations 里 pending / needs-update 的，按 fishbone-skills 的 appstore-copy 规则逐语言翻译（纯文本、≤4000 字符、不编造），用 save_version_copy 带 locale + sourceHash 交稿；GUI 里建的版本用 list_version_copy_tasks 领取。不要用 update_version 改 notes 来放译文；项目支持语言可用 update_project 的 languages 设置。',
      profile === 'core'
        ? `「核心」档共 ${CORE_TOOL_NAMES.length} 个工具，支持 add_attachment。目录引用可按主题搜索；需要完整目录、知识库直写、版本管理或移除附件，请切换「全部」档重连。`
        : '「全部」档：批量维护用 batch_update_tasks，先预览，用户确认后才提交。dir=<路径>/ 用 list_documents 筛选前缀。仅用户要求归档才写知识库，先查 get_document_guide、get_organization_rules 及目录。改文档先读取，带 expectedRevision 防止覆盖；发版先查 list_versions 和 list_version_scope。',
    ].join('\n\n') },
  )

  const taskService = new TaskService(database)
  const { tools, validators } = toolCatalog()
  const visibleTools = profile === 'core' ? tools.filter((tool) => CORE_TOOL_SET.has(tool.name)) : tools
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const config = await readMcpConfig()
    const allowWrite = !mcpWriteDenial(config, options.clientId, options.allowWrite)
    return { tools: visibleTools, _meta: { [CLI_META]: { version: 1, appVersion, profile, allowWrite } } }
  })

  const activities = new ActivityRecorder(currentRuntime().userDataDir, 'mcp')
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const args = (request.params.arguments ?? {}) as Record<string, unknown>
    const tool = MCP_TOOLS.find((item) => item.name === name)
    if (!tool) return fail(`未知工具：${name}`)
    if (profile === 'core' && !CORE_TOOL_SET.has(name)) {
      return fail(`工具 ${name} 不在当前凭证的「核心」档里。需要时提示用户到 FishBone → 设置 → 集成 → MCP 与技能 → 凭证切到「全部」档，不要用其它工具替代；核心档可用：${CORE_TOOL_NAMES.join('、')}`)
    }
    // 批量工具只有显式 commit 才能写；预览按读操作记活动，不广播刷新。
    const isWrite = tool.write && (name !== 'batch_update_tasks' || args.mode === 'commit')
    const descriptor = classifyTool(name, tool.group, isWrite)
    const knowledgeOperation = name === 'search_knowledge' ? 'search_documents'
      : name === 'read_document' || name === 'list_documents' || name === 'search_documents' ? name : undefined
    let documentPath: string | undefined
    let resource: string | undefined
    let projectId: string | undefined
    let committedVersion: unknown
    let committed = false
    let finish: ReturnType<ActivityRecorder['begin']> | undefined
    const begin = () => {
      if (!finish) finish = activities.begin({ ...descriptor, projectId, client: options.clientName ?? null })
    }
    const rejected = (message: string) => {
      begin()
      finish!('failed', undefined, undefined, undefined, knowledgeOperation && { knowledgeOperation })
      return fail(message)
    }
    const permissions = await readMcpConfig()
    if (!permissions.enabled) return rejected('MCP 服务已关闭，请在 FishBone 设置中启用')
    // 鉴权和执行之间凭证可能已被收回或降档，不能只依赖创建 server 时的快照。
    if (options.clientId) {
      const liveKey = permissions.http.keys.find(key => key.id === options.clientId)
      if (!permissions.http.enabled || !liveKey) return rejected('HTTP 服务已关闭或凭证已撤销')
      if (liveKey.profile === 'core' && !CORE_TOOL_SET.has(name)) return rejected('凭证已切换到核心档，请重连后查看可用工具')
    }
    if (isWrite) {
      const denial = mcpWriteDenial(permissions, options.clientId, options.allowWrite)
      if (denial) return rejected(denial)
    }
    const execute = async () => {
    try {
      const validation = validators.get(name)!(args)
      if (!validation.valid) return fail(`${name} 参数不符合要求：${validation.errorMessage}`)
      const domain = domainByName.get(name)
      if (domain) {
        if (args.project !== undefined || domain.group === 'versions') {
          try { projectId = resolveDomainProject(database, args.project).id } catch { /* handler returns its normal error */ }
        }
        begin()
        const result = await domain.run(database, args, currentRuntime().userDataDir)
        if (result && typeof result === 'object') {
          const row = result as Record<string, unknown>
          if (typeof row.projectId === 'string') projectId = row.projectId
          if (typeof row.id === 'string') resource = row.id
          if (name === 'create_version') committedVersion = row.version
        }
        return text(result)
      }
      switch (name) {
        case 'get_proposal_status': {
          if (!capture) return fail('需要 FishBone 桌面端运行才能查询提议')
          const receipt = capture.status(String(args.proposalId).trim(), options.clientId)
          if (!receipt) return fail('找不到该提议，请检查提交凭证和 proposalId，或回执已过期')
          resource = receipt.proposalId
          projectId = receipt.projectId
          return text(receipt)
        }
        case 'propose_capture':
        case 'propose_close': {
          if (!capture) return fail('需要 FishBone 桌面端运行，才能弹出收录确认')
          const meta = { source: options.clientName, clientId: options.clientId }
          const submitted = name === 'propose_close'
            ? capture.submitClose(args, resolveCloseTarget(database, args), meta)
            : capture.submitCapture(args, resolveDomainProject(database, args.project, { write: true }), meta)
          resource = submitted.item.id
          projectId = submitted.item.project
          return text({
            ...capture.status(resource, options.clientId),
            duplicate: submitted.duplicate,
            message: submitted.duplicate
              ? '该提议已存在，请用 get_proposal_status 查询结果'
              : name === 'propose_close' ? '仅在用户手动确认后才会改状态' : '已提交收录卡片，按设置自动或手动确认',
          })
        }
        case 'get_project_context': {
          const project = resolveDomainProject(database, args.project)
          projectId = resource = project.id
          begin()
          return text(await getProjectContext(database, project, vault, vaultPermissions))
        }
        case 'list_projects': {
          begin()
          const projects = database.listProjects()
          /* 不返回 directory / vaultRoot：Agent 只需要项目 ID 与相对路径，绝对路径不离开 MCP */
          return text(projects.map((project) => ({
            id: project.id,
            name: project.name,
            category: project.category || null,
            types: project.types ?? [],
            languages: project.languages ?? [],
            intro: project.description ?? null,
            /* 项目资料（官网 / Bundle ID / 包名 / 仓库……）：Agent 读项目常量不用再问用户 */
            meta: project.meta ?? null,
          })))
        }
        case 'create_project': {
          const name = String(args.name ?? '').trim()
          if (!name) return fail('请提供 name（项目名称）')
          const typesCheck = validateProjectTypes(args.types)
          if (!typesCheck.ok) return fail(typesCheck.error)
          const languagesCheck = validateProjectLanguages(args.languages)
          if (!languagesCheck.ok) return fail(languagesCheck.error)
          const metaCheck = args.meta === undefined ? null : validateProjectMeta(args.meta)
          if (metaCheck && !metaCheck.ok) return fail(metaCheck.error)
          const directory = typeof args.directory === 'string' ? args.directory.trim() : ''
          const category = typeof args.category === 'string' ? args.category.trim() : ''
          begin()
          const input = {
            name,
            description: typeof args.description === 'string' ? args.description : undefined,
            category: category || undefined,
            types: typesCheck.types.length > 0 ? typesCheck.types : undefined,
            languages: languagesCheck.languages.length > 0 ? languagesCheck.languages : undefined,
            meta: metaCheck?.ok ? metaCheck.meta : undefined,
          }
          let project: Project
          if (directory) {
            project = database.createProject({ ...input, directory }, { seedSampleData: false })
          } else {
            if (!options.defaultProjectDir) return fail('当前服务未连接 FishBone 的默认存储设置')
            project = await createProjectInDefaultFolder(database, options.defaultProjectDir(), input)
          }
          projectId = resource = project.id
          return text({
            created: true,
            id: project.id,
            name: project.name,
            category: project.category || null,
            directory: project.directory ?? null,
            types: project.types ?? [],
            languages: project.languages ?? [],
            meta: project.meta ?? null,
            note: '新项目尚未绑定知识库：文档类工具暂不可用于该项目，绑定 Vault 请在客户端中操作',
          })
        }
        case 'update_project': {
          const target = resolveDomainProject(database, args.project, { write: true })
          const patch: ProjectInput = {}
          if (args.name !== undefined) {
            const value = String(args.name).trim()
            if (!value) return fail('name 不能为空')
            patch.name = value
          }
          if (args.description !== undefined) patch.description = String(args.description)
          if (args.category !== undefined) patch.category = String(args.category).trim()
          if (args.types !== undefined) {
            const typesCheck = validateProjectTypes(args.types)
            if (!typesCheck.ok) return fail(typesCheck.error)
            patch.types = typesCheck.types
          }
          if (args.languages !== undefined) {
            const languagesCheck = validateProjectLanguages(args.languages)
            if (!languagesCheck.ok) return fail(languagesCheck.error)
            patch.languages = languagesCheck.languages
          }
          if (args.icon !== undefined) {
            const icon = String(args.icon).trim()
            if (icon && !/^data:image\/[a-z0-9.+-]+;base64,/i.test(icon)) {
              return fail('icon 需为 data:image/...;base64,... 形式的图片数据，或传空串清除')
            }
            patch.icon = icon
          }
          if (args.meta !== undefined) {
            const metaCheck = validateProjectMeta(args.meta)
            if (!metaCheck.ok) return fail(metaCheck.error)
            patch.meta = metaCheck.meta
          }
          if (args.memory !== undefined) patch.memory = String(args.memory)
          if (Object.keys(patch).length === 0) return fail('没有要修改的字段：name、description、category、types、languages、icon、meta、memory 至少提供一个')
          begin()
          const updated = database.updateProject(target.id, patch)
          if (!updated) return fail('找不到该项目，请先调用 list_projects 确认项目名称或 ID')
          /* 图标是双写结构：数据库 data URL + 项目目录下的图标文件 */
          const iconFile = patch.icon === undefined ? null : await syncProjectIconFile(updated.directory, patch.icon)
          projectId = resource = updated.id
          /* 图标数据较长，回执只报状态，不回显内容 */
          return text({
            updated: true,
            id: updated.id,
            name: updated.name,
            category: updated.category || null,
            description: updated.description,
            types: updated.types ?? [],
            languages: updated.languages ?? [],
            icon: updated.icon ? '已设置' : null,
            iconFile,
            meta: updated.meta ?? null,
            memoryLength: updated.memory?.length ?? 0,
          })
        }
        case 'get_document_guide': {
          const type = typeof args.type === 'string' ? args.type : 'general'
          const guide = documentGuide(type)
          if (!guide) return fail(`不支持的文档类型：${type}（可选：${DOCUMENT_GUIDE_TYPES.join('、')}）`)
          begin()
          return text({ type, guide })
        }
        case 'audit_documents': {
          const project = resolveProject(database, args)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          projectId = project.id
          begin()
          const access = knowledgeAccess(vaultPermissions, project)
          const limit = typeof args.limit === 'number' ? Math.min(args.limit, 500) : 200
          const staleDays = typeof args.staleDays === 'number' ? args.staleDays : 180
          const allMarkdown = (await vault.listDocuments(project.id)).filter((entry) => (entry.ext ?? '.md') === '.md')
          const readable = allMarkdown.filter((entry) => !access.readDenied(entry.path))
          const picked = readable.slice(0, limit)
          const docs: AuditDocumentInput[] = []
          let unreadable = 0
          for (const entry of picked) {
            try {
              const file = await vault.read(project.id, entry.path)
              docs.push({ path: entry.path, title: entry.title, content: file.content })
            } catch {
              unreadable += 1
            }
          }
          const report = auditDocuments(docs, { staleDays, today: new Date() })
          return text({
            project: project.name,
            scanned: report.scanned,
            skipped: {
              byPermission: allMarkdown.length - readable.length,
              byLimit: readable.length - picked.length,
              unreadable,
            },
            summary: report.counts,
            duplicates: report.duplicates,
            brokenLinks: report.brokenLinks,
            documents: report.documents.slice(0, 50),
            documentsTruncated: report.documents.length > 50,
            note: '只读检查，未修改任何文件；documents 只列有问题的文档',
          })
        }
        case 'list_documents': {
          const project = resolveProject(database, args)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const access = knowledgeAccess(vaultPermissions, project)
          projectId = project.id
          begin()
          const [entries, folders] = await Promise.all([
            vault.listDocuments(project.id),
            vault.listFolders(project.id),
          ])
          const documents = entries
            .filter((entry) => !access.readDenied(entry.path))
            .map((entry) => ({ ...entry, writable: !access.writeDenied(entry.path) }))
          return text({
            folders: folders.filter((folder) => !access.readDenied(folder)),
            documents,
          })
        }
        case 'get_organization_rules': {
          // 新用户还没有绑定库时也能读取通用规范，显式传入的项目仍必须唯一。
          const project = args.project === undefined ? database.listProjects().find(row => row.vaultRoot) : resolveProject(database, args)
          projectId = project?.id
          begin()
          const folders = project ? await vault.listFolders(project.id).catch(() => []) : []
          const access = project ? knowledgeAccess(vaultPermissions, project) : null
          const visibleFolders = access ? folders.filter((folder) => !access.readDenied(folder)) : folders
          return text({
            rules: ORGANIZATION_RULES,
            rulesText: ORGANIZATION_RULES_TEXT,
            currentFolders: visibleFolders,
            note: folders.length === 0
              ? '该项目尚未绑定知识库：规则仍适用，绑定后可再用 list_documents 查看实际分组'
              : visibleFolders.length !== folders.length
                ? '以上 currentFolders 是该知识库当前可见的分组文件夹；部分分组因知识库权限不可见，放置时不要落在不可见分组'
                : '以上 currentFolders 是该知识库当前的分组文件夹；放置/收拢时以它为准',
          })
        }
        case 'move_document': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const from = knowledgePath(args.from)
          const to = knowledgePath(args.to)
          if (!from || !to) return fail('请提供 from 与 to')
          const trailingSlash = /[\\/]\s*$/.test(String(args.to ?? ''))
          const destination = trailingSlash ? `${to}/` : to
          const access = knowledgeAccess(vaultPermissions, project)
          if (access.writeDenied(from)) return fail(MOVE_SOURCE_LOCKED)
          if (access.writeDenied(to)) return fail(MOVE_TARGET_LOCKED)
          projectId = project.id
          begin()
          const result = await vault.moveDocument(project.id, from, destination)
          committed = true
          resource = result.path
          vaultPermissions.moved(project.id, from, result.path)
          return text({ moved: true, from, to: result.path })
        }
        case 'delete_document': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path)
          if (!target) return fail('请提供 path')
          const access = knowledgeAccess(vaultPermissions, project)
          /* 读锁按「不存在」处理，避免删除接口确认隐藏文件的存在 */
          if (access.readDenied(target)) return fail(HIDDEN_DOCUMENT)
          if (access.writeDenied(target)) return fail(DELETE_LOCKED)
          /* 文件夹递归删除前先看内部：任何一个受读/写限制的子项都拒绝整个删除 */
          projectId = project.id
          begin()
          const [entries, folders] = await Promise.all([
            vault.listDocuments(project.id),
            vault.listFolders(project.id),
          ])
          const isFolder = folders.includes(target)
          if (isFolder) {
            const prefix = `${target}/`
            const descendants = [
              ...folders.filter((folder) => folder.startsWith(prefix)),
              ...entries.filter((entry) => entry.path.startsWith(prefix)).map((entry) => entry.path),
            ]
            if (descendants.some((child) => access.readDenied(child) || access.writeDenied(child))) {
              return fail(DELETE_TREE_LOCKED)
            }
          }
          /* 与桌面端删除一致：权限记录留在原路径，不跟随进 .trash（恢复后锁仍然生效） */
          descriptor.subject = isFolder ? 'folder' : 'document'
          projectId = project.id
          begin()
          const result = await vault.trashPath(project.id, target)
          resource = target
          return text({ deleted: target, kind: isFolder ? 'folder' : 'file', movedTo: result.movedTo })
        }
        case 'outline_document':
        case 'read_document': {
          const project = resolveProject(database, args)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path)
          if (!target) return fail('请提供 path')
          projectId = project.id
          begin()
          const doc = await readAccessibleDocument(database, vault, vaultPermissions, project, target).catch(() => null)
          if (!doc) return fail(HIDDEN_DOCUMENT)
          documentPath = doc.path
          if (name === 'outline_document') {
            return text({ path: doc.path, title: doc.title, updatedAt: doc.updatedAt, revision: doc.revision, headings: collectMarkdownHeadingsWithLines(doc.content) })
          }
          if (args.expectedRevision !== undefined && args.expectedRevision !== doc.revision) {
            return fail(JSON.stringify({ code: 'revision_conflict', currentRevision: doc.revision, message: '文档版本已变，请重新定位后再按行读取' }))
          }
          const metadata = { path: doc.path, updatedAt: doc.updatedAt, size: doc.size }
          if (args.offset === undefined && args.limit === undefined) return text({ ...metadata, content: doc.content, revision: doc.revision })
          // 偶数下标是原文行，奇数下标是换行符。保留区间内部的 CRLF 和空行。
          const parts = doc.content.split(/(\r\n|\n|\r)/)
          const totalLines = (parts.length + 1) / 2
          const offset = typeof args.offset === 'number' ? args.offset : 1
          const limit = typeof args.limit === 'number' ? args.limit : 200
          if (offset > totalLines) return fail(`offset 超出文档范围（共 ${totalLines} 行）`)
          const end = Math.min(totalLines, offset + limit - 1)
          const content = parts.slice((offset - 1) * 2, end * 2 - 1).join('')
          return text({ ...metadata, content, revision: doc.revision, lineRange: [offset, end], totalLines })
        }
        case 'search_knowledge':
        case 'knowledge_index_status': {
          const project = resolveProject(database, args)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          projectId = project.id
          begin()
          const svc = getKnowledgeSearch(database, vault, vaultPermissions, currentRuntime().userDataDir)
          const sameVault = () => database.getProject(project.id)?.vaultRoot === project.vaultRoot
          if (name === 'knowledge_index_status') {
            const { mode, docs, chunks, lastIndexedAt } = await svc.status(project.id)
            if (!sameVault()) return fail('知识库绑定已变更，请重试')
            return text({ mode, docs, chunks, lastIndexedAt })
          }
          const query = (args.query as string).trim()
          const limit = typeof args.limit === 'number' ? args.limit : 8
          const result = await svc.search(project.id, query, { audience: 'mcp', limit })
          if (!sameVault()) return fail('知识库绑定已变更，请重试')
          const access = knowledgeAccess(vaultPermissions, project)
          const hits = result.hits
            .filter((hit) => hit.projectId === project.id && hit.path && knowledgePath(hit.path) === hit.path && !access.readDenied(hit.path))
            .map(({ projectId, path, title, headingId, headingPath, lineRange, matchLine, snippet, revision, score }) => ({
              projectId, path, title, headingId, headingPath, lineRange, matchLine, snippet, revision, score,
            }))
          return text({ query: result.query, count: hits.length, hits, mode: result.mode })
        }
        case 'search_documents': {
          const project = resolveProject(database, args)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const keyword = String(args.query ?? '').trim().toLowerCase()
          if (!keyword) return fail('请提供 query 关键词')
          const access = knowledgeAccess(vaultPermissions, project)
          projectId = project.id
          begin()
          const entries = await vault.listDocuments(project.id)
          const hits: Array<{ path: string; title: string; snippet: string }> = []
          for (const entry of entries) {
            if (entry.ext !== '.md') continue
            if (access.readDenied(entry.path)) continue
            const content = await vault.read(project.id, entry.path).then((doc) => doc.content).catch(() => '')
            const index = content.toLowerCase().indexOf(keyword)
            if (index >= 0) {
              hits.push({
                path: entry.path,
                title: entry.title,
                snippet: content.slice(Math.max(0, index - 60), index + 120).replace(/\s+/g, ' '),
              })
            }
            if (hits.length >= 30) break
          }
          if (database.getProject(project.id)?.vaultRoot !== project.vaultRoot) return fail('知识库绑定已变更，请重试')
          const currentAccess = knowledgeAccess(vaultPermissions, project)
          const readableHits = hits.filter((hit) => !currentAccess.readDenied(hit.path))
          return text({ query: keyword, count: readableHits.length, hits: readableHits })
        }
        case 'create_folder': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path)
          if (!target) return fail('请提供 path（相对知识库根目录，如 "02 设计/组件"）')
          if (knowledgeAccess(vaultPermissions, project).writeDenied(target)) return fail(CREATE_FOLDER_LOCKED)
          projectId = project.id
          begin()
          const folder = await vault.createFolder(project.id, target)
          resource = folder
          return text({ created: folder })
        }
        case 'create_document': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path, { addMarkdownExtension: true })
          if (!target) return fail('请提供 path（相对知识库根目录，如 "01 需求/登录.md"）')
          if (knowledgeAccess(vaultPermissions, project).writeDenied(target)) return fail(CREATE_LOCKED)
          projectId = project.id
          begin()
          const entry = await vault.createDocument(project.id, target)
          resource = entry.path
          committed = true
          const content = typeof args.content === 'string' ? args.content : ''
          if (content) await vault.writeDocument(project.id, entry.path, content)
          return text({ created: entry.path })
        }
        case 'write_document': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path)
          if (!target) return fail('请提供 path')
          if (typeof args.content !== 'string') return fail('请提供 content')
          if (knowledgeAccess(vaultPermissions, project).writeDenied(target)) return fail(WRITE_LOCKED)
          const expectedRevision = typeof args.expectedRevision === 'string' && args.expectedRevision.trim()
            ? args.expectedRevision.trim()
            : undefined
          projectId = project.id
          begin()
          try {
            const result = await vault.writeDocument(project.id, target, args.content, expectedRevision)
            resource = result.path
            return text({ path: result.path, updatedAt: result.updatedAt, size: result.size, revision: await vault.revisionOf(project.id, target) })
          } catch (error) {
            if (error instanceof VaultConflictError) {
              return fail(JSON.stringify({
                code: 'revision_conflict',
                message: '文档已被其他会话修改，请重新 read_document 后再写',
                currentRevision: error.currentRevision,
              }))
            }
            throw error
          }
        }
        case 'append_to_document': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const target = knowledgePath(args.path)
          if (!target) return fail('请提供 path')
          if (knowledgeAccess(vaultPermissions, project).writeDenied(target)) return fail(WRITE_LOCKED)
          projectId = project.id
          begin()
          const existing = await vault.read(project.id, target)
          const addition = String(args.content ?? '')
          const next = `${existing.content.replace(/\s*$/, '')}\n\n${addition}\n`
          /* 以刚读到的内容指纹做比较交换：读与写之间若有人写入，这里会冲突而不是覆盖 */
          let result
          try {
            result = await vault.writeDocument(project.id, target, next, contentRevision(existing.content))
          } catch (error) {
            if (error instanceof VaultConflictError) {
              return fail(JSON.stringify({
                code: 'revision_conflict',
                message: '追加前文档已被其他会话修改，请重新 read_document 后再追加',
                currentRevision: error.currentRevision,
              }))
            }
            throw error
          }
          resource = result.path
          return text({ path: result.path, updatedAt: result.updatedAt })
        }
        case 'sync_database_design': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const dbmlText = typeof args.dbml === 'string' ? args.dbml : ''
          const hasTables = Array.isArray(args.tables) && args.tables.length > 0
          if (!dbmlText.trim() && !hasTables) return fail('需要 dbml 全文或 tables 数组（二选一）')
          const target = await designTargetPath(vault, project, knowledgeAccess(vaultPermissions, project), args, 'database', '.dbml', '数据库设计')
          if (target.locked) return fail(CREATE_LOCKED)
          if (!target.path) return fail('无法确定目标路径，请传 path（如 "数据库设计/schema.dbml"）')
          projectId = project.id
          begin()
          const existing = await fs.readFile(path.join(project.vaultRoot!, target.path), 'utf8').catch(() => null)
          let content: string
          try {
            if (dbmlText.trim()) {
              content = normalizeDbmlText(dbmlText)
            } else {
              const incoming = normalizeDbmlSchema({ ...args, tables: args.tables })
              /* 已有同名 .dbml 且这次只推某个库（tables 带 schema）：合并进去，不整份覆盖 */
              const incomingSchemas = new Set(incoming.tables.map((table) => table.schema))
              if (existing !== null && incomingSchemas.size === 1 && !incomingSchemas.has('public')) {
                const current = parseDbmlWith(dbmlCompiler, existing)
                const only = [...incomingSchemas][0]
                const keptTables = current.tables.filter((table) => table.schema !== only)
                const incomingGroupNames = new Set(incoming.tableGroups.map((group) => group.name))
                content = serializeDbml({
                  ...current,
                  name: current.name ?? incoming.name,
                  dialect: current.dialect ?? incoming.dialect,
                  tables: [...keptTables, ...incoming.tables],
                  refs: [...current.refs.filter((ref) => ref.from.schema !== only && ref.to.schema !== only), ...incoming.refs],
                  /* 原有表组：重名被 incoming 覆盖，其余只留仍有表在用的 */
                  tableGroups: [
                    ...current.tableGroups.filter((group) => !incomingGroupNames.has(group.name) && keptTables.some((table) => table.group === group.name)),
                    ...incoming.tableGroups,
                  ],
                }, { fileName: designFileName(args, 'schema') })
              } else {
                content = serializeDbml(incoming, { fileName: designFileName(args, 'schema') })
              }
            }
            /* 落盘前自检：序列化结果必须能被再次解析 */
            parseDbmlWith(dbmlCompiler, content)
          } catch (error) {
            return fail(`DBML 无效：${(error as Error).message}`)
          }
          const entry = await vault.writeDocument(project.id, target.path, content, existing === null ? undefined : contentRevision(existing))
          resource = entry.path
          committed = true
          const tables = parseDbmlWith(dbmlCompiler, content).tables.length
          return text({ path: entry.path, tables, updatedAt: entry.updatedAt, note: existing === null ? '已新建' : '已覆盖' })
        }
        case 'sync_api_design': {
          const project = resolveProject(database, args, tool.write)
          if (!project) return fail('找不到该项目，或该项目未绑定知识库')
          const openapiText = typeof args.openapi === 'string' ? args.openapi.trim() : ''
          const hasEndpoints = Array.isArray(args.endpoints) && args.endpoints.length > 0
          if (!openapiText && !hasEndpoints) return fail('需要 openapi 全文或 endpoints 数组（二选一）')
          let content: string
          let ext: string
          try {
            if (openapiText) {
              const doc = parseOpenApiText(openapiText)
              /* 校验能识别 */
              apiDesignFromOpenApi(doc)
              if (openapiText.trim().startsWith('{')) { content = JSON.stringify(doc, null, 2) + '\n'; ext = '.json' }
              else { content = openapiText.endsWith('\n') ? openapiText : `${openapiText}\n`; ext = '.yaml' }
            } else {
              const design = normalizeApiDesign(args)
              content = stringifyYaml(endpointsToOpenApi(design, { title: args.title, version: args.version, baseUrl: args.baseUrl, projectName: project.name }))
              ext = '.yaml'
            }
          } catch (error) {
            return fail(`接口文档无效：${(error as Error).message}`)
          }
          const target = await designTargetPath(vault, project, knowledgeAccess(vaultPermissions, project), args, 'api', ext, '接口设计')
          if (target.locked) return fail(CREATE_LOCKED)
          if (!target.path) return fail('无法确定目标路径，请传 path（如 "技术方案/openapi.yaml"）')
          projectId = project.id
          begin()
          const existing = await fs.readFile(path.join(project.vaultRoot!, target.path), 'utf8').catch(() => null)
          const entry = await vault.writeDocument(project.id, target.path, content, existing === null ? undefined : contentRevision(existing))
          resource = entry.path
          committed = true
          return text({ path: entry.path, updatedAt: entry.updatedAt, note: existing === null ? '已新建' : '已覆盖' })
        }
        case 'get_task_field_guide':
          begin()
          return text({ guide: TASK_FIELD_GUIDE_TEXT, fields: TASK_FIELD_NOTES, templates: { requirement: REQUIREMENT_COLLECT_TEMPLATE, bug: BUG_COLLECT_TEMPLATE } })
        case 'list_tasks': {
          const project = resolveDomainProject(database, args.project)
          projectId = project.id
          begin()
          return listTaskResults(database, args, project)
        }
        case 'get_task':
        case 'delete_task': {
          const id = (args.id as string).trim()
          const found = findTaskRow(database, id)
          if (!found) return fail('找不到该任务，请先用 list_tasks 获取任务 ID')
          const { kind, project, row } = found
          projectId = found.project.id
          resource = found.row.id
          begin()
          if (name === 'get_task') return text({ project: taskProject(project), task: taskDetail(database, project, kind, row) })
          if (kind === 'requirements') database.deleteRequirement(id)
          else database.deleteBug(id)
          return text({ deleted: true, id, kind: taskKindName(kind), title: row.title, project: taskProject(project) })
        }
        case 'batch_update_tasks': {
          projectId = (args.project as string).trim()
          begin()
          const batch = batchUpdateTasks(database, projectId, args, options.clientId)
          committed = batch.updatedCount > 0
          return batch.ok ? text(batch) : fail(JSON.stringify(batch))
        }
        case 'update_task': {
          const found = findTaskRow(database, (args.id as string).trim())
          if (!found) return fail('找不到该任务，请先用 list_tasks 获取任务 ID')
          if (args.expectedStatus !== undefined) {
            const currentStatus = resolveStatus(found.kind, found.row.status) ?? found.row.status
            const expectedStatus = resolveStatus(found.kind, String(args.expectedStatus)) ?? String(args.expectedStatus)
            if (currentStatus !== expectedStatus) {
              return fail(JSON.stringify({
                code: 'status_conflict',
                message: '任务状态已被其他会话修改，请重新 get_task 后再更新',
                currentStatus,
              }))
            }
          }
          projectId = found.project.id
          resource = found.row.id
          begin()
          return writeTask(database, taskService, found.project, found.kind, args, found.row, (id) => { resource = id })
        }
        case 'create_task': {
          const kind = normalizeTaskKind(args.kind)
          if (!kind) return fail('请提供 kind：requirement 或 bug')
          if (typeof args.project !== 'string' || !args.project.trim()) return fail('请提供 project（项目名称或 ID）')
          const fields = args.description === undefined && typeof args.raw === 'string' && args.raw.trim()
            ? { ...args, description: args.raw }
            : args
          const project = resolveDomainProject(database, args.project, { write: true })
          projectId = project.id
          begin()
          return writeTask(database, taskService, project, kind, fields, undefined, (id) => { resource = id })
        }
        case 'get_skill_manifest': {
          begin()
          const skills = await listBundledSkills(options.skillsDir)
          return text({
            appVersion: currentRuntime().version,
            skills: skills.map((skill) => ({ name: skill.name, version: skill.version, sha256: skill.sha256 })),
            sidecar: skillSidecarSpec(),
            refresh: '仅版本落后且侧车与本地指纹匹配时，用 fishbone://skills/<name> 更新 SKILL.md 并重写侧车；无侧车或手改只提示。',
          })
        }
        default:
          return fail(`工具未实现：${name}`)
      }
    } catch (error) {
      if (error instanceof ProjectSelectionError) return fail(error.message)
      if (name === 'search_knowledge' || name === 'knowledge_index_status' || name === 'search_documents' || name === 'get_project_context') {
        // 文件系统和 SQLite 异常可能含本机绝对路径。
        return fail(`${name} 执行失败，请确认项目知识库可访问后重试`)
      }
      return fail(`${name} 执行失败：${(error as Error).message}`)
    }
    }
    const result = await execute()
    begin()
    const outcome: ActivityOutcome = 'isError' in result && result.isError ? (committed ? 'partial' : 'failed') : 'succeeded'
    finish!(outcome, outcome === 'failed' ? undefined : resource, projectId, committedVersion,
      knowledgeOperation && { knowledgeOperation, documentPath })
    /* 写成功才通知界面重拉：用户正看着 FishBone 时 Agent 写入，不能等到切窗口才看到 */
    if (outcome === 'succeeded' && isWrite && (name !== 'batch_update_tasks' || committed)) {
      const changed = dataChangeDomain(descriptor.domain)
      if (changed) options.onDataChanged?.(changed)
    }
    return result
  })

  registerSkillResources(server, options.skillsDir)

  return server
}

/** 知识库查找沿用只读默认库；写入由工具定义决定是否必须显式指定项目。 */
function resolveProject(database: ProjectDatabase, args: Record<string, unknown>, write = false) {
  const project = resolveDomainProject(database, args.project, { requireVault: true, write })
  return project.vaultRoot ? project : undefined
}

function listTaskResults(database: ProjectDatabase, args: Record<string, unknown>, project: Project) {
  const kind = args.kind === undefined ? undefined : normalizeTaskKind(args.kind)
  if (kind === null) return fail('kind 只支持 requirement 或 bug')
  if (args.priority !== undefined) {
    const parsed = parseTaskPatch({ priority: args.priority }, kind ?? 'requirements', { partial: true })
    if (!parsed.ok) return fail(parsed.error)
  }
  if (args.severity !== undefined) {
    const parsed = parseTaskPatch({ severity: args.severity }, kind ?? 'bugs', { partial: true })
    if (!parsed.ok) return fail(parsed.error)
  }
  if (args.priority !== undefined && args.severity !== undefined) return fail('priority 和 severity 分别用于不同类型，不能组合筛选')
  if (kind === 'bugs' && args.hasInspiration !== undefined) return fail('hasInspiration 仅用于筛选需求')
  const rows = [
    ...(kind !== 'bugs' ? database.listRequirements(project.id).map((row) => ({ row, kind: 'requirements' as const })) : []),
    ...(kind !== 'requirements' ? database.listBugs(project.id).map((row) => ({ row, kind: 'bugs' as const })) : []),
  ]
  if (typeof args.status === 'string') {
    const status = args.status.trim()
    const supported = (kind !== 'bugs' && resolveStatus('requirements', status)) ||
      (kind !== 'requirements' && resolveStatus('bugs', status)) || rows.some(({ row }) => row.status === status)
    if (!supported) return fail('status 与所选类型不符，可用 get_task_field_guide 查看状态')
  }
  const versionNames = new Map(database.listVersions(project.id).map(({ id, version }) => [id, version]))
  const inspirationCounts = new Map<string, number>()
  if (typeof args.hasInspiration === 'boolean') {
    for (const { requirementId } of database.listInspirations()) {
      if (requirementId) inspirationCounts.set(requirementId, (inspirationCounts.get(requirementId) ?? 0) + 1)
    }
  }
  const matching = rows
    .map(({ row, kind }) => ({ row, kind, version: versionNames.get(row.versionId ?? '') ?? row.version }))
    .filter(({ row, kind, version }) => matchesTaskFilters(row, kind, args, inspirationCounts.get(row.id) ?? 0, version))
    .sort((left, right) => {
      const order = taskTimes(left.row).updatedAt.localeCompare(taskTimes(right.row).updatedAt)
      return (args.sort === 'updated_asc' ? order : -order) || left.row.id.localeCompare(right.row.id)
    })
  const offset = typeof args.offset === 'number' ? args.offset : 0
  const limit = typeof args.limit === 'number' ? args.limit : undefined
  const page = matching.slice(offset, limit === undefined ? undefined : offset + limit)
  const requirements = page.filter((item) => item.kind === 'requirements').map(({ row, kind, version }) => taskListRow(kind, row, version))
  const bugs = page.filter((item) => item.kind === 'bugs').map(({ row, kind, version }) => taskListRow(kind, row, version))
  const requirementCount = matching.filter((item) => item.kind === 'requirements').length
  const hasMore = offset + page.length < matching.length
  return text({
    project: taskProject(project), counts: { requirements: requirementCount, bugs: matching.length - requirementCount },
    total: matching.length, offset, limit: limit ?? null, hasMore, nextOffset: hasMore ? offset + page.length : null,
    requirements, bugs,
  })
}

function writeTask(
  database: ProjectDatabase,
  taskService: TaskService,
  project: Project,
  kind: TaskKind,
  args: Record<string, unknown>,
  current?: Requirement | Bug,
  onSaved?: (id: string) => void,
) {
  try {
    const { row: saved } = taskService.saveFromArgs(project, kind, args, current)
    onSaved?.(saved.id)
    return text({
      ...(current ? { updated: true } : { created: true, project: project.name }),
      id: saved.id, kind: taskKindName(kind), title: saved.title, status: saved.status,
      task: taskDetail(database, project, kind, saved),
    })
  } catch (error) {
    return fail((error as Error).message)
  }
}
