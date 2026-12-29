/** MCP 工具目录：分组、工具定义、参数 schema 与校验器缓存 */

import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation/types.js'
import { PROJECT_MEMORY_MAX_CHARS, PROJECT_TYPES } from '../../shared/models'
import { PROJECT_META_STANDARD_HINT } from '../../shared/project-meta-standard'
import { CLI_META, cliCommands } from '../../shared/cli-commands'
import { attachmentTools } from './mcp-attachments'
import { inspirationTools } from './mcp-inspirations'
import { versionTools } from './mcp-versions'
import { DOCUMENT_GUIDE_TYPES } from './mcp-document-guide'

/** 工具分类：新增能力（任务、版本、画布等）时在这里追加分组即可 */
export const MCP_TOOL_GROUPS = [
  { id: 'basic', label: '基础' },
  { id: 'knowledge', label: '知识库' },
  { id: 'tasks', label: '需求 / BUG' },
  { id: 'inspirations', label: '灵感' },
  { id: 'versions', label: '版本迭代' },
  { id: 'capture', label: '收录确认' },
] as const

type McpToolGroupId = (typeof MCP_TOOL_GROUPS)[number]['id']

/**
 * 「核心」档：新建凭证默认只看得到这些工具。
 * 知识库直写、版本、附件移除和灵感管理在「全部」档；核心档独立完成接入和收录。
 * create_task 的描述里引用 get_task_field_guide，所以指南必须留在核心档。
 */
export const CORE_TOOL_NAMES: ReadonlyArray<string> = [
  'list_projects',
  'get_project_context',
  'get_skill_manifest',
  'list_tasks',
  'get_task',
  'get_task_field_guide',
  'create_task',
  'update_task',
  'search_knowledge',
  'read_document',
  'create_inspiration',
  'propose_capture',
  'propose_close',
  'get_proposal_status',
  // 有图就要能存：附件写入与建记录同属默认链路，否则核心档拿到的图片无处安放
  'add_attachment',
]

export const CORE_TOOL_SET: ReadonlySet<string> = new Set(CORE_TOOL_NAMES)

const KNOWLEDGE_PROJECT = { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S', description: '项目名称或 ID，只查询该项目。省略时使用第一个已绑定知识库的项目' }
const KNOWLEDGE_PATH = { type: 'string', minLength: 1, maxLength: 4096, description: '相对该项目知识库根目录的文档路径' }

const TASK_PROJECT = { type: 'string', minLength: 1, description: '项目名称或 ID（list_projects 可查；列表省略时取第一个项目）' }
const TASK_KIND = { type: 'string', description: '任务类型：requirement（需求）或 bug（BUG）；兼容复数和中文' }
const TASK_ID = { type: 'string', minLength: 1, description: '任务 ID（可用 list_tasks 查询）' }
const TASK_STATUS = { type: 'string', description: '需求：inbox/evaluating/planned/doing/verifying/done/dropped；BUG：open/in_progress/pending_verify/verified/cannot_repro/wontfix（兼容中文名）' }
const TASK_VERSION_ID = { type: ['string', 'null'], description: '同项目版本容器 ID（list_versions 可查），null 或空串表示无版本' }
const TASK_BUILD_ID = { type: ['string', 'null'], description: '同项目版本发布记录 ID（list_versions 可查），null 或空串表示无测试包' }
const TASK_PRIORITY = { type: 'string', description: '优先级（仅需求）：P0/P1/P2/P3；兼容 紧急/高/中/低' }
const TASK_SEVERITY = { type: 'string', description: '严重程度（仅 BUG）：blocker/critical/major/minor；兼容 致命/严重/一般/轻微' }
const TASK_CATEGORY = { type: 'string', description: '项目任务分类（自由文本）' }
const TASK_RAW = { type: 'string', description: '仅新建可用。未传 description 时，原始反馈全文原样存入 description；仍需提供标题' }
const TASK_WRITE_SCHEMA = {
  title: { type: 'string', minLength: 1, description: '标题（必填），建议不超过 30 字；BUG 写条件与现象，需求写能力' },
  description: { type: 'string', description: '详细描述（Markdown）；字段拆分与格式见 get_task_field_guide' },
  status: TASK_STATUS,
  category: TASK_CATEGORY,
  tags: { type: 'array', items: { type: 'string' }, description: '标签数组；传 [] 清空' },
  source: { type: 'string', description: '来源渠道（如 App Store 评论、用户访谈、自测）' },
  contact: { type: 'string', description: '可直接联络的帐号或邮件地址；有昵称可用「昵称+帐号」' },
  priority: TASK_PRIORITY,
  severity: TASK_SEVERITY,
  projectTypes: { type: 'array', items: { type: 'string', enum: [...PROJECT_TYPES] }, description: '设备类型子集（创建项目时的「支持设备」）；传 [] 清空' },
  version: { type: 'string', description: '同项目版本号，如 v0.2.0；空串清空；不能与 versionId 同传' },
  versionId: TASK_VERSION_ID,
  buildId: { ...TASK_BUILD_ID, description: `${TASK_BUILD_ID.description}；单传 ID 时自动归属对应版本，单传 null 时保留版本` },
  inspirationIds: { type: 'array', items: { type: 'string', minLength: 1 }, description: '仅需求：完整灵感 ID 列表（list_inspirations 可查）；绑定会标记为已采纳，传 [] 取消关联，省略保留' },
  acceptance: { type: 'string', description: '可独立验证的验收条件' },
  fixVersion: { type: 'string', description: '修复版本文本（仅 BUG）；与版本容器和测试包关系独立' },
  reproRate: { type: 'string', description: '复现概率（仅 BUG）：always/high/low/once，兼容中文名；空串清空' },
  environment: { type: 'string', description: '运行环境或综合复现信息（仅 BUG），建议分行记录设备、系统、版本与网络' },
  reproSteps: { type: 'string', description: '复现步骤（仅 BUG），编号一行一步' },
  expected: { type: 'string', description: '期望结果（仅 BUG）' },
  actual: { type: 'string', description: '实际结果（仅 BUG）' },
  closeReason: { type: 'string', description: '关闭原因（仅 BUG）' },
}
const TASK_LIST_SCHEMA = {
  project: TASK_PROJECT,
  kind: TASK_KIND,
  query: { type: 'string', description: '搜索任务标题（不区分大小写）' },
  status: TASK_STATUS,
  category: TASK_CATEGORY,
  tag: { type: 'string', description: '按单个标签精确筛选' },
  projectType: { type: 'string', enum: [...PROJECT_TYPES], description: '按设备类型筛选' },
  version: { type: 'string', description: '按所属版本或 BUG 修复版本筛选（兼容 v 前缀）' },
  versionId: TASK_VERSION_ID,
  buildId: TASK_BUILD_ID,
  priority: TASK_PRIORITY,
  severity: TASK_SEVERITY,
  hasInspiration: { type: 'boolean', description: '仅筛选需求：是否有关联灵感' },
  sort: { type: 'string', enum: ['updated_desc', 'updated_asc'], description: '按更新时间排序，默认 updated_desc' },
  limit: { type: 'integer', minimum: 1, maximum: 200, description: '本页最大总条数，省略时返回全部匹配项' },
  offset: { type: 'integer', minimum: 0, description: '排序后跳过的条数，默认 0' },
}

/** 工具参数说明（设置页展开详情用；直接从 inputSchema 推导，避免与校验 schema 漂移） */
export interface McpToolParam {
  name: string
  description: string
  required?: boolean
}

export interface McpToolEntry {
  name: string
  description: string
  write: boolean
  group: McpToolGroupId
  params?: ReadonlyArray<McpToolParam>
}

function schemaParams(schema: {
  properties?: Record<string, unknown>
  required?: readonly string[]
}): McpToolParam[] {
  return Object.entries(schema.properties ?? {}).map(([name, value]) => {
    const field = (value ?? {}) as { description?: unknown }
    return {
      name,
      description: typeof field.description === 'string' ? field.description : name,
      required: schema.required?.includes(name) || undefined,
    }
  })
}

const domainTools = [...inspirationTools, ...versionTools, ...attachmentTools]
export const domainByName = new Map(domainTools.map(tool => [tool.name, tool]))

/** 非领域工具：知识库 + 项目 + 任务。参数说明统一由 inputSchemaFor 生成 */
const LITERAL_TOOLS: ReadonlyArray<Omit<McpToolEntry, 'params'>> = [
  { name: 'list_projects', description: '用户问「有哪些项目 / 某个项目是做什么的」，或任何操作前需要确定项目时使用。返回 id、名称、分类、类型、支持语言（languages，Apple App Store locale shortcode）、项目资料（meta）与简介；不返回本机路径，知识库操作用项目名/ID + 相对路径。', write: false, group: 'basic' },
  {
    name: 'get_project_context',
    description: '快速了解一个项目：只读返回项目背景（含支持语言与项目资料 meta）、项目记忆（memory，Markdown 约定/知识库索引）、需求与 BUG 状态统计、版本摘要及可读知识库概况。不包含任务或文档正文；明细用 list_tasks、search_knowledge。',
    write: false, group: 'basic',
  },
  {
    name: 'create_project',
    description: '用户要新建项目时使用。省略 directory 时使用 FishBone 当前的默认存储目录创建项目文件夹。可带简介、分类、支持设备、支持语言（languages，Apple App Store locale shortcode 数组，如 zh-Hans / en-US / ja）与项目资料（meta）。不写入示例数据，知识库创建与绑定在客户端操作。',
    write: true, group: 'basic',
  },
  {
    name: 'update_project',
    description: '用户要改项目名称、简介、分类、支持设备、支持语言、图标、项目资料或项目记忆时使用。只更新传入的字段；languages 为支持语言 shortcode 数组（Apple App Store 本地化语言，如 zh-Hans / en-US / ja；省略则不改，[] 清空），它决定版本内容语言下拉与要翻译的目标语言（zh-Hans 是原文，其余为目标语言，空值兜底 en-US）；icon 传 data URL 设置图标、传空串清除；meta 传键值对对象整体替换项目资料（先 list_projects 读现有 meta 再合并；字符串键值对象表示一层分组，传 {} 清空，空值键自动忽略）；memory 为项目级 Markdown 记忆，整段替换，空串清空。项目目录与知识库绑定仍归客户端。资料标准：' + PROJECT_META_STANDARD_HINT,
    write: true, group: 'basic',
  },
  {
    name: 'get_skill_manifest',
    description: '安装或升级内置技能前调用：返回 FishBone 版本与内置技能的版本、内容指纹，以及安装侧车的写法，用来判断本地技能副本是否落后或被人改过。',
    write: false, group: 'basic',
  },
  {
    name: 'get_organization_rules',
    description: '整理或新建知识库文档前先调用。返回放置决策步骤、新建分组政策与当前可见分组列表（读锁分组不会列出）。',
    write: false, group: 'knowledge',
  },
  {
    name: 'get_document_guide',
    description: '写知识库文档前先调用。返回通用写作规范，以及 database（数据库设计，DBML + 设计原则，含 JSON 结构字段与外键 `→ 表.列` 的写法）、api（接口约定，结构走 OpenAPI、Markdown 只记跨接口约定）模板；省略 type 只返回通用规范。',
    write: false, group: 'knowledge',
  },
  {
    name: 'audit_documents',
    description: '用户说「知识库检查一下 / 有没有重复 / 文档规范吗 / 有没有断链」时使用。只读扫描：缺元信息、缺表格、空壳、过期、重复标题或开头、wiki 断链；不修改任何文件。',
    write: false, group: 'knowledge',
  },
  {
    name: 'list_documents',
    description: '用户问知识库里有什么、或写文档前确认目录时使用。受知识库权限限制，writable=false 表示 MCP 不可写。',
    write: false, group: 'knowledge',
  },
  {
    name: 'read_document',
    description: '读当前文档。省略 offset 和 limit 时返回全文，也可按 search_knowledge 的原始行区间回读，传 expectedRevision 校验版本。读锁文件按不存在处理。',
    write: false, group: 'knowledge',
  },
  {
    name: 'search_documents',
    description: '在当前项目可读的 Markdown 正文中按不区分大小写的连续字面串查找，最多返回 30 篇。按主题找段落、标题链和行号请用 search_knowledge。',
    write: false, group: 'knowledge',
  },
  {
    name: 'search_knowledge',
    description: '按主题在当前项目可读的知识库正文中检索段落。返回相对路径、标题链、原文行区间（从 1 起，含首尾）、片段和 revision，可直接交给 read_document 回读。',
    write: false, group: 'knowledge',
  },
  {
    name: 'knowledge_index_status',
    description: '查看当前项目的索引模式、已索引的可读文档数与段落数。mode=scan 表示本次检索按需扫描正文。',
    write: false, group: 'knowledge',
  },
  {
    name: 'outline_document',
    description: '读取当前项目指定文档的 Markdown 标题大纲。返回标题层级、标题文本、锚点、从 1 起的原文行号和文档 revision，可据此按行回读。',
    write: false, group: 'knowledge',
  },
  {
    name: 'create_folder',
    description: '用户要在知识库新建分组时使用。支持多级路径，目标分组写锁会拒绝；新建前先按 get_organization_rules 决策。',
    write: true, group: 'knowledge',
  },
  {
    name: 'create_document',
    description: '在用户要求保存为知识库文档时使用。先用 get_organization_rules 与 list_documents 确定目录。仅整理开发进度或列出需求模块时只读查询。',
    write: true, group: 'knowledge',
  },
  {
    name: 'write_document',
    description: '整篇覆盖已有文档时使用。写锁会拒绝；想保留原文改用 append_to_document。',
    write: true, group: 'knowledge',
  },
  {
    name: 'append_to_document',
    description: '在文档末尾追加内容时使用（自动补空行）；写锁会拒绝。',
    write: true, group: 'knowledge',
  },
  {
    name: 'move_document',
    description: '整理知识库、把文档或文件夹挪到合适分组时使用。源或目标写锁会拒绝；批量收拢先出移动计划再逐条执行。',
    write: true, group: 'knowledge',
  },
  {
    name: 'delete_document',
    description: '用户明确要删文档或文件夹时使用。移入 Vault 的 .trash 可在 Finder 恢复；目标或文件夹内有受限文件时拒绝。',
    write: true, group: 'knowledge',
  },
  {
    name: 'sync_database_design',
    description: '用户说「同步表结构 / 更新数据库设计 / 把 schema 同步到知识库」时使用。先在代码仓库读迁移脚本 / ORM 模型 / 建表 SQL，整理成 tables 推送；FishBone 写成知识库里的 .dbml 文件（结构真相，含字段 note 与 Ref），知识库点开可看表结构与 ER 关系图。字段 note 里的 `→ 表.列` 会渲染成可点链接、JSON 结构（`- 键: 类型 // 说明`，缩进更深的子弹点是嵌套子键，字段值是对象时把子键逐层写全 / `{a,b}`）会渲染成可逐级展开的字段表，写 note 时按这个约定写。同路径幂等覆盖，已有 .dbml 直接传 dbml 全文可保留手写内容。',
    write: true, group: 'knowledge',
  },
  {
    name: 'sync_api_design',
    description: '用户说「同步接口 / 更新接口文档 / 把 API 同步到知识库」时使用。二选一：openapi 传 OpenAPI 3.x / Swagger 2.0 文档全文（JSON 或 YAML）；或 endpoints 传整理好的接口数组。FishBone 落成知识库里的 openapi.yaml，知识库点开可按分组看接口、参数与响应。同路径幂等覆盖。',
    write: true, group: 'knowledge',
  },
  { name: 'get_task_field_guide', description: '建需求或 BUG 前先调用。返回字段拆分规则、任务关系与反馈采集模板。', write: false, group: 'tasks' },
  {
    name: 'list_tasks',
    description: '用户问某个需求/BUG 做到哪了、或建任务前查重时使用。支持关键词、状态、版本、标签筛选；详情用 get_task。',
    write: false, group: 'tasks',
  },
  {
    name: 'get_task',
    description: '读取单个需求或 BUG 的全部字段、版本与测试包、关联灵感与附件元数据；写完任务后回读核验。',
    write: false, group: 'tasks',
  },
  {
    name: 'create_task',
    description: '在 FishBone「需求 / BUG」中登记任务。用户要求「写入需求 / 加到需求池 / 逐条登记功能 / 提 BUG」时使用；先读 get_task_field_guide 并用 list_tasks 查重，写完用 get_task 回读。用户给了截图/录屏时，建完用 add_attachment 挂上去。',
    write: true, group: 'tasks',
  },
  {
    name: 'update_task',
    description: '推进状态、补字段或改优先级时使用。只改传入字段；状态推进要有依据（用户确认验收、构建已发布或测试结果）。',
    write: true, group: 'tasks',
  },
  {
    name: 'batch_update_tasks',
    description: '同项目批量修改状态、分类、需求优先级或 BUG 严重程度。默认仅预览，先展示差异与依据，用户确认后用同一凭证和原参数附 mode=commit、previewToken 提交。冲突整批取消，切勿盲重试。',
    write: true, group: 'tasks',
  },
  {
    name: 'delete_task',
    description: '用户明确要删除需求或 BUG 时使用；删除需求会解除灵感关联。',
    write: true, group: 'tasks',
  },
  {
    name: 'propose_capture',
    description: '提交需求、BUG、灵感或知识库结论到确认浮窗。按设置自动确认（默认 5 秒），可编辑摘要或忽略。用 proposalId 调 get_proposal_status 查结果，不重复提交。',
    write: true, group: 'capture',
  },
  {
    name: 'propose_close',
    description: '提议关闭已完成或放弃的任务，用户手动确认后才改状态。优先带 taskId，关键词必须唯一；用 get_proposal_status 查结果。',
    write: true, group: 'capture',
  },
  {
    name: 'get_proposal_status',
    description: '按原凭证和 proposalId 查 pending / approved / dismissed / failed。仅 approved 表示已写入，taskId 是实际记录 ID 或文档相对路径。保留最近 200 条已处理回执。',
    write: false, group: 'capture',
  },
]

/** 对外暴露的工具清单（设置页展示；params 与 inputSchema 同源） */
export const MCP_TOOLS: ReadonlyArray<McpToolEntry> = [
  ...domainTools.map(({ name, description, write, group, inputSchema }) => ({
    name, description, write, group,
    params: schemaParams(inputSchema),
  })),
  ...LITERAL_TOOLS.map((tool) => ({
    ...tool,
    params: schemaParams(inputSchemaFor(tool.name)),
  })),
]

function buildToolCatalog() {
  const validator = new AjvJsonSchemaValidator()
  const tools = MCP_TOOLS.map(tool => {
    const inputSchema = domainByName.get(tool.name)?.inputSchema ?? inputSchemaFor(tool.name)
    return { name: tool.name, description: tool.description, inputSchema,
      _meta: { [CLI_META]: cliCommands(tool.name) },
      annotations: { readOnlyHint: !tool.write, openWorldHint: false } }
  })
  const validators = new Map(tools.map(tool => [tool.name, validator.getValidator(tool.inputSchema as JsonSchemaType)]))
  return { tools, validators }
}

let catalogCache: ReturnType<typeof buildToolCatalog> | undefined

export function toolCatalog(): ReturnType<typeof buildToolCatalog> {
  catalogCache ??= buildToolCatalog()
  return catalogCache
}

/**
 * 构建一份 FishBone MCP 服务实例（不含传输层）。
 * stdio 与 HTTP 共用；HTTP 每个会话使用独立实例，服务本体不持有连接状态。
 */
function inputSchemaFor(name: string) {
  const projectProp = { type: 'string', pattern: '\\S', description: '项目 ID 或唯一名称；多项目写入必填，读取省略时取首个已绑定知识库的项目' }
  switch (name) {
    case 'list_projects':
    case 'get_skill_manifest':
      return { type: 'object', properties: {}, additionalProperties: false }
    case 'get_project_context':
      return { type: 'object', additionalProperties: false, required: ['project'],
        properties: { project: { ...TASK_PROJECT, maxLength: 256, pattern: '\\S', description: '项目 ID 或唯一名称，不自动选择默认项目' } } }
    case 'create_project':
      return {
        type: 'object',
        properties: {
          name: { type: 'string', description: '项目名称（必填）' },
          description: { type: 'string', description: '项目简介' },
          category: { type: 'string', description: '项目分类（自由文本；不存在时自动创建）' },
          directory: { type: 'string', description: '仅在用户明确指定项目文件夹时填写。省略则使用 FishBone 当前默认存储目录下的项目文件夹。' },
          types: { type: 'array', items: { type: 'string', enum: [...PROJECT_TYPES] }, description: '支持设备（设备类型）子集；建议至少一项，版本迭代的设备类型只能从项目里选' },
          languages: { type: 'array', items: { type: 'string' }, description: 'App Store 支持语言（Apple App Store 本地化语言 shortcode 子集，如 zh-Hans / en-US / ja / zh-Hant）；版本内容语言下拉与译文目标语言按它来' },
          meta: {
            type: 'object',
            description: `项目资料（扩展信息），新建时可选。${PROJECT_META_STANDARD_HINT} 字符串值为普通资料，字符串键值对象为一层分组；空键 / 空值自动忽略`,
            additionalProperties: {
              anyOf: [
                { type: 'string' },
                { type: 'object', additionalProperties: { type: 'string' } },
              ],
            },
          },
        },
        required: ['name'],
        additionalProperties: false,
      }
    case 'update_project':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          name: { type: 'string', minLength: 1, description: '新的项目名称（省略则不改）' },
          description: { type: 'string', description: '新的项目简介（省略则不改）' },
          category: { type: 'string', description: '新的项目分类（省略则不改；空串表示清空）' },
          types: { type: 'array', items: { type: 'string', enum: [...PROJECT_TYPES] }, description: '新的支持设备子集（省略则不改；[] 清空）' },
          languages: { type: 'array', items: { type: 'string' }, description: '新的支持语言子集（Apple App Store 本地化语言 shortcode；省略则不改；[] 清空）。用于 iOS 版本的 App Store「版本新增内容」译文：zh-Hans 是原文，其余为目标语言，空值兜底 en-US' },
          icon: { type: 'string', description: '项目图标：data:image/...;base64,... 形式的图片数据；空串表示清除图标' },
          meta: {
            type: 'object',
            description: `项目资料，整体替换（先 list_projects 读现有 meta 再合并）。${PROJECT_META_STANDARD_HINT} 普通项如 {"官网": "https://…", "Bundle ID": "com.x.y"}；分组为字符串键值对象，如 {"服务器信息": {"服务器 IP": "10.0.0.1", "账号": "root"}}；只支持一层分组，传 {} 清空。空键 / 空值自动忽略`,
            additionalProperties: {
              anyOf: [
                { type: 'string' },
                { type: 'object', additionalProperties: { type: 'string' } },
              ],
            },
          },
          memory: { type: 'string', maxLength: PROJECT_MEMORY_MAX_CHARS, description: '项目记忆（Markdown）：代码规范、知识库索引等；整段替换，空串清空' },
        },
        required: ['project'],
        additionalProperties: false,
      }
    case 'get_document_guide':
      return {
        type: 'object',
        properties: {
          type: { type: 'string', enum: [...DOCUMENT_GUIDE_TYPES], description: '文档类型：general 通用、database 数据库设计、api 接口文档；省略按 general' },
        },
        additionalProperties: false,
      }
    case 'audit_documents':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          staleDays: { type: 'integer', minimum: 30, maximum: 3650, description: '「最后核验」超过多少天算过期，默认 180' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: '最多扫描多少篇文档，默认 200' },
        },
        additionalProperties: false,
      }
    case 'list_documents':
      return { type: 'object', properties: { project: projectProp }, additionalProperties: false }
    case 'read_document':
      return {
        type: 'object', properties: {
          project: { ...projectProp, maxLength: 256 },
          path: KNOWLEDGE_PATH,
          offset: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: '原文起始行号（从 1 起，含该行），仅传 limit 时从第 1 行开始' },
          limit: { type: 'integer', minimum: 1, maximum: 2000, description: '最多读取的行数，仅传 offset 时读取最多 200 行' },
          expectedRevision: { type: 'string', minLength: 1, maxLength: 64, description: '可选的文档 revision，版本已变时返回 revision_conflict，请重新定位' },
        }, required: ['path'], additionalProperties: false,
      }
    case 'outline_document':
      return { type: 'object', properties: { project: KNOWLEDGE_PROJECT, path: KNOWLEDGE_PATH }, required: ['path'], additionalProperties: false }
    case 'knowledge_index_status':
      return { type: 'object', properties: { project: KNOWLEDGE_PROJECT }, additionalProperties: false }
    case 'search_knowledge':
      return {
        type: 'object', properties: {
          project: KNOWLEDGE_PROJECT,
          query: { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S', description: '查找的主题、问题或关键词（最多 256 字符）' },
          limit: { type: 'integer', minimum: 1, maximum: 30, description: '最多返回的命中段落数，默认 8' },
        }, required: ['query'], additionalProperties: false,
      }
    case 'search_documents':
      return { type: 'object', properties: { project: projectProp, query: { type: 'string', description: '关键词' } }, required: ['query'], additionalProperties: false }
    case 'create_folder':
      return { type: 'object', properties: { project: projectProp, path: { type: 'string', description: '相对知识库根目录的文件夹路径，可多级，如 "02 设计/组件"' } }, required: ['path'], additionalProperties: false }
    case 'create_document':
      return { type: 'object', properties: { project: projectProp, path: { type: 'string', description: '相对知识库根目录的路径，分组文件夹遵循整理规则' }, content: { type: 'string' } }, required: ['path'], additionalProperties: false }
    case 'get_organization_rules':
      return { type: 'object', properties: { project: projectProp }, additionalProperties: false }
    case 'move_document':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          from: { type: 'string', description: '源路径（文档或文件夹）' },
          to: { type: 'string', description: '目标路径：可以是目标分组文件夹（保留原文件名）或完整目标路径' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      }
    case 'delete_document':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          path: { type: 'string', description: '相对知识库根目录的路径（文档或文件夹）' },
        },
        required: ['path'],
        additionalProperties: false,
      }
    case 'write_document':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          path: { type: 'string' },
          content: { type: 'string' },
          expectedRevision: { type: 'string', minLength: 6, maxLength: 64, description: '可选：read_document 返回的 revision；与磁盘内容不一致时拒绝写入，避免并发覆盖' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      }
    case 'append_to_document':
      return { type: 'object', properties: { project: projectProp, path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false }
    case 'sync_database_design':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          name: { type: 'string', description: '库名，也是文件名（不含扩展名）；省略时为 schema。一个库一个 .dbml 文件，多库用不同 name' },
          path: { type: 'string', description: '可选：相对知识库根目录的 .dbml 文件路径（如 "02 技术/schema.dbml"）；省略时按 get_organization_rules 定目录、文件名用 name' },
          dbml: { type: 'string', description: 'DBML 全文。已有 .dbml 文件时优先传这个：先 read_document 读原文、改 Table/Ref 后整份传回，手写 note 不会丢' },
          tables: { type: 'array', description: 'dbml 省略时必填：[{ schema?, name, alias?, note?, columns: [{ name, type, primaryKey?, notNull?, unique?, increment?, default?, note? }]（note 里用 `→ 表.列` 标外键映射、用 `- 键: 类型 // 说明` 或 `{a,b}` 写 JSON 结构，缩进更深的子弹点是嵌套子键，字段值是对象时把子键逐层写全，知识库视图会渲染成链接与可逐级展开的字段表）, indexes?: [{ name?, columns: string[], unique? }], foreignKeys?: [{ column|columns, refTable, refColumn|refColumns, onDelete?, onUpdate? }] }] }。schema 可选 = 所属库（一个文件可装多个库，如 main / cache），省略为 public。类型按方言原样保留，不跨方言归一', items: { type: 'object' } },
          dialect: { type: 'string', description: '可选：sqlite / mysql / postgresql 等，写进 Project.database_type 仅作展示' },
          note: { type: 'string', description: '可选：整库说明，写进 Project.Note' },
          tableGroups: { type: 'array', description: '可选：[{ name, color?, tables: string[] }]，表组名含中文时自动加引号', items: { type: 'object' } },
        },
        required: [],
        additionalProperties: false,
      }
    case 'sync_api_design':
      return {
        type: 'object',
        properties: {
          project: projectProp,
          name: { type: 'string', description: '可选：文件名前缀，默认 openapi；落盘为 <name>.openapi.yaml' },
          path: { type: 'string', description: '可选：相对知识库根目录的目标路径（.yaml / .yml / .json）；省略时按 get_organization_rules 定目录' },
          openapi: { type: 'string', description: 'OpenAPI 3.x / Swagger 2.0 文档全文（JSON 或 YAML）。二选一；传这个时文件内容就是它本身（JSON 时序列化，YAML 时原样）' },
          endpoints: { type: 'array', description: '没有 OpenAPI 文件时二选一：[{ method, path, summary?, description?, tags?, params?, body?, responses? }]，FishBone 转成 OpenAPI 3.0 落盘。body.fields / responses[].fields 每项 { name, type?, required?, description?, children? }；object / array<object> 字段可用 children 传子字段（同结构递归），接口视图里渲染成可逐级展开的层级', items: { type: 'object' } },
          title: { type: 'string', description: 'endpoints 方式时的文档标题，默认项目名' },
          version: { type: 'string', description: 'endpoints 方式时的文档版本，默认 1.0.0' },
          baseUrl: { type: 'string', description: 'endpoints 方式时的 servers[0].url' },
        },
        required: [],
        additionalProperties: false,
      }
    case 'get_task_field_guide':
      return { type: 'object', properties: {}, additionalProperties: false }
    case 'list_tasks':
      return { type: 'object', properties: TASK_LIST_SCHEMA, additionalProperties: false }
    case 'get_task':
    case 'delete_task':
      return { type: 'object', properties: { id: TASK_ID }, required: ['id'], additionalProperties: false }
    case 'create_task':
      return {
        type: 'object', properties: { project: TASK_PROJECT, kind: TASK_KIND, ...TASK_WRITE_SCHEMA, raw: TASK_RAW },
        required: ['project', 'kind', 'title'], additionalProperties: false,
      }
    case 'update_task':
      return {
        type: 'object',
        properties: {
          id: TASK_ID,
          ...TASK_WRITE_SCHEMA,
          expectedStatus: { type: 'string', description: '可选：get_task 拿到的当前状态；不一致时拒绝更新，避免覆盖别人的状态迁移' },
        },
        required: ['id'], minProperties: 2, additionalProperties: false,
      }
    case 'batch_update_tasks':
      return {
        type: 'object', required: ['project', 'items'], additionalProperties: false,
        properties: {
          project: { type: 'string', pattern: '\\S', maxLength: 256, description: '必须传 list_projects 返回的项目 ID，不接受项目名' },
          mode: { type: 'string', enum: ['preview', 'commit'], description: '省略即预览（只读亦可）；用户确认后显式传 commit 才会写入' },
          previewToken: { type: 'string', minLength: 1, maxLength: 80, description: '仅提交时传，预览返回的一次性凭据，10 分钟有效' },
          items: {
            type: 'array', minItems: 1, maxItems: 20, description: '1–20 条，任务 ID 不重复。每条至少指定一个修改字段，建议附 expectedStatus。',
            items: {
              type: 'object', required: ['id'], additionalProperties: false, minProperties: 2,
              properties: {
                id: { ...TASK_ID, maxLength: 256, pattern: '\\S' },
                expectedStatus: { type: 'string', maxLength: 64, pattern: '\\S', description: '已知的原状态，不一致则整批拒绝' },
                status: { ...TASK_STATUS, maxLength: 64 }, category: { ...TASK_CATEGORY, maxLength: 128 },
                priority: { ...TASK_PRIORITY, maxLength: 64 }, severity: { ...TASK_SEVERITY, maxLength: 64 },
              },
            },
          },
        },
      }
    case 'get_proposal_status':
      return {
        type: 'object', additionalProperties: false, required: ['proposalId'],
        properties: { proposalId: { type: 'string', pattern: '\\S', maxLength: 80, description: '提交收录或关闭提议返回的 proposalId' } },
      }
    case 'propose_capture':
      return {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['requirement', 'bug', 'inspiration', 'document'], description: '收录类型：需求 / BUG / 灵感 / 知识库文档' },
          title: { type: 'string', minLength: 1, description: '标题；需求写动词+能力，BUG 写条件+现象，建议不超过 30 字' },
          summary: { type: 'string', minLength: 1, description: '2-5 句摘要：背景、结论、验收标准；BUG 写现象、复现、期望' },
          project: { type: 'string', description: '目标项目 ID 或唯一名称；只有一个项目时可省略' },
          docGroup: { type: 'string', description: '仅 document：知识库分组名，留空用「需求说明」' },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '仅 requirement：优先级' },
          severity: { type: 'string', enum: ['blocker', 'critical', 'major', 'minor'], description: '仅 bug：严重程度' },
          repro: { type: 'string', description: '仅 bug：复现步骤，编号一行一步' },
          environment: { type: 'string', description: '仅 bug：运行环境，建议分行记录设备、系统、版本与网络' },
          acceptance: { type: 'string', description: '仅 requirement：可独立验证的验收条件' },
          source: { type: 'string', description: '提交方名称；有 MCP 凭证名时以凭证名为准，这里只作无凭证时的兜底' },
          sessionKey: { type: 'string', description: '提交方会话标识' },
        },
        required: ['kind', 'title', 'summary'],
        additionalProperties: false,
      }
    case 'propose_close':
      return {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '已收录任务的 ID，优先使用' },
          taskQuery: { type: 'string', description: '没记住 taskId 时用任务标题关键词查找' },
          project: { type: 'string', description: 'FishBone 项目名或 ID，用于缩小查找范围' },
          status: { type: 'string', enum: ['auto', 'done', 'verified', 'dropped'], description: 'auto：需求→已完成、BUG→已验证；也可显式指定' },
          title: { type: 'string', description: '兼容旧客户端；确认卡始终显示实际任务标题' },
          summary: { type: 'string', description: '关闭原因或完成说明，可选' },
          source: { type: 'string', description: '提交方名称（如 DSH、Claude Code）' },
          sessionKey: { type: 'string', description: '提交方会话标识' },
        },
        additionalProperties: false,
      }
    default:
      return { type: 'object', properties: {}, additionalProperties: false }
  }
}
