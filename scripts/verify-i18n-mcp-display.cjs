/** 定向核验 MCP 展示文案：读取真实目录，只加载纯数据，不调用工具或启动 Electron。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

/** 项目根路径及可读取的纯数据模块白名单，阻止意外加载业务服务。 */
const root = path.resolve(__dirname, '..')
const allowedFiles = new Set([
  'src/main/mcp/mcp-tools.ts',
  'src/main/mcp/mcp-inspirations.ts',
  'src/main/mcp/mcp-versions.ts',
  'src/main/mcp/mcp-attachments.ts',
  'src/main/mcp/mcp-document-guide.ts',
  'src/shared/models.ts',
  'src/shared/cli-commands.ts',
  'src/shared/appstore-copy.ts',
  'src/shared/project-meta-standard.ts',
  'src/shared/i18n/locale.ts',
  'src/renderer/i18n.ts',
  'src/renderer/messages/mcp-display.ts',
].map(file => path.resolve(root, file)))
/** 每个模块仅初始化一次，确保展示函数和测试共享同一语言快照。 */
const modules = new Map()

/** 业务依赖仅提供占位函数；任何误调用都立即失败，不访问数据库或写文件。 */
function forbiddenCall() { throw new Error('Display verification must not invoke business services') }

/** 入参为白名单中的绝对 TS 路径，返回转译后的模块导出；不写出编译文件。 */
function loadModule(file) {
  assert.ok(allowedFiles.has(file), `Unexpected module: ${file}`)
  if (modules.has(file)) return modules.get(file)
  // 模块导出对象保留在缓存中，供同步 require 和后续断言复用。
  const exports = {}
  modules.set(file, exports)
  // 仅在内存转译，既不安装依赖，也不运行构建或目录中的工具处理器。
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
    fileName: file,
  })
  assert.equal((compiled.diagnostics ?? []).length, 0, `Transpile diagnostics: ${file}`)
  vm.runInNewContext(compiled.outputText, {
    exports,
    require(id) {
      if (id === '@modelcontextprotocol/sdk/validation/ajv-provider.js') {
        return { AjvJsonSchemaValidator: forbiddenCall }
      }
      if (id === './mcp-domain') return { resolveDomainProject: forbiddenCall }
      if (id === '../appstore-copy') return { buildVersionAppStoreCopyView: forbiddenCall, listVersionAppStoreCopyTasks: forbiddenCall, saveVersionAppStoreCopy: forbiddenCall }
      if (id === '../attachment-storage') return { storeAttachment: forbiddenCall }
      if (id === 'node:fs/promises') return { default: {} }
      if (id === 'node:path') return path
      assert.ok(id.startsWith('.'), `Unexpected dependency: ${id}`)
      return loadModule(path.resolve(path.dirname(file), `${id}.ts`))
    },
  }, { filename: file, timeout: 10000 })
  return exports
}

/** 当前源代码导出的设置页目录，包含三个领域模块合并出的全部工具。 */
const catalog = loadModule(path.resolve(root, 'src/main/mcp/mcp-tools.ts'))
/** 实际 renderer 语言模块，直接切换快照验证展示函数不缓存语种。 */
const language = loadModule(path.resolve(root, 'src/renderer/i18n.ts'))
/** 待验证的三个公共展示函数。 */
const display = loadModule(path.resolve(root, 'src/renderer/messages/mcp-display.ts'))
/** 原目录快照，用于确认展示调用没有修改协议文案或参数列表。 */
const originalCatalog = JSON.stringify(catalog.MCP_TOOLS)
/** 不可能作为有效原文的哨兵，区分英文表命中和原文兜底。 */
const missing = '__missing_translation__'
/** 全量参数数量，用于给出明确的覆盖证据。 */
const paramCount = catalog.MCP_TOOLS.reduce((count, tool) => count + tool.params.length, 0)

/** 入参为展示结果和定位信息；要求非空英文，且不能通过原文兜底伪装成已翻译。 */
function assertEnglish(text, location) {
  assert.equal(typeof text, 'string', location)
  assert.notEqual(text, missing, `Missing translation: ${location}`)
  assert.match(text, /[A-Za-z]/, location)
  assert.doesNotMatch(text, /\p{Script=Han}/u, `Untranslated text: ${location}`)
}

// 中文、英文、再切回中文，验证真实语言快照以及全部工具和参数的覆盖。
for (const [revision, locale] of ['zh-CN', 'en', 'zh-CN'].entries()) {
  language.acceptLanguage({ preference: locale, locale, revision })
  assert.equal(language.getLocale(), locale)
  for (const group of catalog.MCP_TOOL_GROUPS) {
    if (locale === 'en') assertEnglish(display.mcpGroupLabel(group.id, missing), group.id)
    else assert.equal(display.mcpGroupLabel(group.id, group.label), group.label)
  }
  for (const tool of catalog.MCP_TOOLS) {
    if (locale === 'en') assertEnglish(display.mcpToolSummary(tool.name, missing), tool.name)
    else assert.equal(display.mcpToolSummary(tool.name, tool.description), tool.description)
    for (const param of tool.params) {
      if (locale === 'en') assertEnglish(display.mcpParamHelp(tool.name, param.name, missing), `${tool.name}.${param.name}`)
      else assert.equal(display.mcpParamHelp(tool.name, param.name, param.description), param.description)
    }
  }
  for (const unknown of ['unknown', '', '__proto__', 'constructor', 'toString']) {
    assert.equal(display.mcpGroupLabel(unknown, missing), missing)
    assert.equal(display.mcpToolSummary(unknown, missing), missing)
    assert.equal(display.mcpParamHelp(unknown, 'project', missing), missing)
    assert.equal(display.mcpParamHelp('list_tasks', unknown, missing), missing)
    assert.equal(display.mcpParamHelp('list_tasks', unknown, ''), '')
  }
  assert.equal(display.mcpParamHelp('list_projects', 'status', missing), missing)
  assert.equal(display.mcpParamHelp('list_tasks', 'previewToken', missing), missing)
}

// 关键条件需保留在英文中：同名字段差异、预览提交、并发保护及复杂结构说明。
language.acceptLanguage({ preference: 'en', locale: 'en', revision: 3 })
assert.match(display.mcpParamHelp('list_inspirations', 'status', missing), /storage/)
assert.match(display.mcpParamHelp('list_tasks', 'status', missing), /pending_verify/)
assert.match(display.mcpParamHelp('list_versions', 'status', missing), /planning/)
assert.match(display.mcpParamHelp('propose_close', 'status', missing), /auto/)
assert.match(display.mcpParamHelp('read_document', 'offset', missing), /line.*1/)
assert.match(display.mcpParamHelp('list_tasks', 'offset', missing), /skip.*0/)
assert.match(display.mcpParamHelp('batch_update_tasks', 'mode', missing), /preview.*commit/)
assert.match(display.mcpParamHelp('batch_update_tasks', 'previewToken', missing), /single-use.*10 minutes/)
assert.match(display.mcpParamHelp('update_task', 'expectedStatus', missing), /reject.*no longer matches/)
assert.match(display.mcpParamHelp('link_build_items', 'buildId', missing), /null.*both/)
assert.match(display.mcpParamHelp('sync_database_design', 'tables', missing), /foreignKeys.*nested object key/)
assert.match(display.mcpParamHelp('sync_api_design', 'endpoints', missing), /recursive children/)
assert.match(display.mcpToolSummary('propose_close', missing), /manual confirmation/)
assert.match(display.mcpToolSummary('get_proposal_status', missing), /Only approved/)
assert.equal(JSON.stringify(catalog.MCP_TOOLS), originalCatalog)
console.log(`PASS: ${catalog.MCP_TOOL_GROUPS.length} groups, ${catalog.MCP_TOOLS.length} tools, ${paramCount} parameters; locale switching, fallback, key conditions, and catalog immutability`)
