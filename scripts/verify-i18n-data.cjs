/* 隔离数据回归：ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/verify-i18n-data.cjs
 * --legacy-only 先锁定修改前的兼容行为；直接转译当前源码，不读取 dist、不执行全量构建。 */
const assert = require('node:assert/strict') // 使用严格断言，差异直接使脚本失败。
const fs = require('node:fs') // 所有持久化夹具仅写入本脚本创建的临时目录。
const os = require('node:os') // 获取系统临时目录，不读取用户工作区设置。
const path = require('node:path') // 构造隔离目录与源码入口。
const Module = require('node:module') // 为当前进程注册源码转译及内存降级故障注入。
const ts = require('typescript') // 复用已有编译器，不安装额外依赖。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-i18n-data-')) // 本轮唯一可写根目录。
const databases = new Set() // 跟踪打开的数据库，清理前关闭原生句柄。
const originalTs = require.extensions['.ts'] // 退出时恢复原有源码加载器。
const originalLoad = Module._load // 内存模式仅临时屏蔽 SQLite 模块加载。
const sourceRoot = path.resolve(__dirname, '../src') // 限制转译到项目源码。
require.extensions['.ts'] = (module, filename) => {
  assert.ok(filename.startsWith(`${sourceRoot}${path.sep}`), '只能转译项目源码')
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
}
const { ProjectDatabase } = require('../src/main/db/project-database.ts') // 检查工作区源码而非上次构建产物。

/** 按传入存储模式与临时文件名创建数据库，返回实例；内存模式只注入模块加载失败。 */
function open(kind, filename) {
  Module._load = function (request, ...args) {
    if (kind === 'memory' && request === 'better-sqlite3') throw new Error('isolated memory fixture')
    return originalLoad.call(this, request, ...args)
  }
  try {
    const db = new ProjectDatabase(path.join(root, filename)) // 每个场景独占临时库。
    assert.equal(db.kind, kind, 'SQLite 回归不得静默降级；请用 Electron 的 Node 模式运行')
    databases.add(db)
    return db
  } finally {
    Module._load = originalLoad
  }
}

/** 关闭测试实例并移出跟踪集合；仅访问转译后仍存在的内部句柄，不修改产品 API。 */
function close(db) {
  db.storage.db?.close()
  databases.delete(db)
}

/** 返回项目业务数据快照，用于验证切换创建语言不影响用户内容与历史记录。 */
function snapshot(db, id) {
  return { project: db.getProject(id), requirements: db.listRequirements(id), bugs: db.listBugs(id), versions: db.listVersions(id), inspirations: db.listInspirations() }
}

/** 验证指定实例的新建默认样例：保留两种存储各自数量、状态、优先与版本计算值。 */
function checkLegacy(db) {
  const project = db.createProject({ name: '用户 English 中文', category: '历史分类', types: ['Mac 桌面端', '安卓 APP'] }) // 用户输入原样保留。
  const reqs = db.listRequirements(project.id) // 需求状态与优先级用于排序，不能翻译。
  const bugs = db.listBugs(project.id) // 内存与 SQLite 的既有差异应保留。
  assert.equal(reqs.length, db.kind === 'sqlite' ? 3 : 1)
  assert.equal(bugs.length, db.kind === 'sqlite' ? 2 : 1)
  assert.equal(reqs.find(row => row.title === '接入 Obsidian 知识库').status, 'planned')
  assert.deepEqual(reqs.map(row => row.priority).sort(), db.kind === 'sqlite' ? ['中', '低', '高'] : ['P1'])
  assert.deepEqual(bugs.map(row => row.severity).sort(), db.kind === 'sqlite' ? ['中', '低'] : ['major'])
  assert.ok(bugs.every(row => row.status === (db.kind === 'sqlite' ? 'in_progress' : 'open')))
  assert.equal(db.listVersions(project.id).length, db.kind === 'sqlite' ? 1 : 2)
  const released = db.listVersions(project.id).find(row => row.version === '0.1.0') // 相对发布时间仍为七天前。
  assert.equal(released.status, 'released')
  assert.ok(Math.abs(Date.now() - Date.parse(released.releaseAt) - 7 * 86400000) < 10000)
  assert.equal(released.builds[0].kind, 'internal')
  assert.equal(String(released.builds[0].buildNumber), '1')
  assert.equal(db.listInspirations().length, 1)
  assert.equal(db.listInspirations()[0].projectId, '')
  assert.equal(db.listInspirations()[0].status, 'storage')
  assert.deepEqual(db.listInspirations()[0].tags, ['想法管理'])
  return project
}

/** 在传入模式中验证禁用示例、导入与真实目录契约；目录均位于本轮临时根目录。 */
async function checkPaths(kind) {
  const db = open(kind, `${kind}-paths.sqlite`) // 新库必须在未注入状态下验证全局池。
  const { createProjectInDefaultFolder, ensureProjectFolder, projectManifestContents } = require('../src/main/project-folder.ts') // 复用真实目录创建逻辑。
  const { materialLibraryRoot, importMaterialFiles } = require('../src/main/materials.ts') // 素材路径必须继续用固定中文目录名。
  const empty = db.createProject({ name: 'MCP 空项目' }, { seedSampleData: false, sampleLocale: 'en' }) // 即使带语言也不能绕过禁用开关。
  const imported = db.importProject({ id: `${kind}-import`, name: '用户导入', types: ['Windows 桌面端'] }) // 导入不能种示例。
  const folder = await createProjectInDefaultFolder(db, path.join(root, kind), { name: '中文项目' }) // 与 MCP 默认目录分支使用相同入口。
  const { importProjectFolder } = require('../src/main/project-import.ts') // 实际拖入导入也必须不种示例、不重写已有 manifest。
  const importDirectory = path.join(root, `${kind}-拖入目录`) // 所有扫描仅指向临时夹具。
  const importManifest = projectManifestContents({ id: `${kind}-folder-import`, name: '中文导入', types: ['鸿蒙 APP'] }) // 既有目录与设备名不可本地化。
  fs.mkdirSync(path.join(importDirectory, '.fishbone'), { recursive: true })
  fs.writeFileSync(path.join(importDirectory, '.fishbone/project.json'), importManifest)
  const folderImport = await importProjectFolder({ directory: importDirectory }, db, {
    bind: async () => { throw new Error('未请求知识库绑定') },
  }, async () => { throw new Error('有效 manifest 不得重写') }) // 不注入语言参数或伪造业务结果。
  assert.equal(folderImport.ok, true, JSON.stringify(folderImport))
  assert.equal(folderImport.result.project.id, `${kind}-folder-import`)
  assert.deepEqual(folderImport.result.project.types, ['鸿蒙 APP'])
  assert.equal(fs.readFileSync(path.join(importDirectory, '.fishbone/project.json'), 'utf8'), importManifest)
  for (const project of [empty, imported, folder, folderImport.result.project]) {
    assert.equal(db.listRequirements(project.id).length, 0)
    assert.equal(db.listBugs(project.id).length, 0)
    assert.equal(db.listVersions(project.id).length, 0)
  }
  assert.equal(db.listInspirations().length, 0)
  const manifest = JSON.parse(fs.readFileSync(path.join(folder.directory, '.fishbone/project.json'), 'utf8')) // 检查磁盘真实写入，不能仅检查常量。
  assert.equal(manifest.app, 'FishBone')
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.name, '中文项目')
  assert.equal('sampleLocale' in manifest, false)
  assert.equal('sampleLocale' in JSON.parse(projectManifestContents({ id: 'fixture' })), false)
  assert.equal(materialLibraryRoot(db, folder.id), path.join(folder.directory, '素材库'))
  const input = path.join(root, `${kind}-用户原文.txt`) // 测试素材原文不受语言影响。
  fs.writeFileSync(input, 'English 原文')
  await importMaterialFiles(db, folder.id, [input])
  assert.equal(fs.readFileSync(path.join(folder.directory, '素材库', path.basename(input)), 'utf8'), 'English 原文')
  assert.equal(fs.existsSync(path.join(folder.directory, 'Materials')), false)
  assert.equal((await ensureProjectFolder(path.join(root, kind), '真实中文目录')).path, path.join(root, kind, '真实中文目录'))
}

/** 构造已有中文设备、分类与用户任务的 SQLite 夹具，验证重启与一次性补例保持原行为。 */
function checkHistory() {
  let db = open('sqlite', 'history.sqlite') // 首次初始化先建立原有 schema 和补例标记。
  const project = db.createProject({ name: '历史用户项目', category: '用户中文分类', types: ['安卓 APP', 'Mac 桌面端'] }, { seedSampleData: false }) // 保留用户的自由文本。
  db.createRequirement(project.id, { title: '用户标题 English 中文', description: '接入 Obsidian 知识库', category: '历史需求分类', priority: '高', status: 'doing', projectTypes: ['安卓 APP'] })
  db.createBug(project.id, { title: '用户 BUG', severity: '低', status: 'in_progress', projectTypes: ['Mac 桌面端'] })
  const version = db.createVersionContainer(project.id, { version: '1.0.0', deviceTypes: ['安卓 APP'], channelType: '用户中文渠道', notes: '用户版本原文' }) // 使用老库的单值设备列覆盖，检验读取兼容。
  db.storage.db.prepare('UPDATE db_versions SET deviceType = ? WHERE id = ?').run('Mac 桌面端', version.id)
  db.storage.db.prepare('UPDATE db_requirements SET priorityRank = 9 WHERE projectId = ?').run(project.id)
  db.storage.db.prepare('UPDATE db_bugs SET priorityRank = 9 WHERE projectId = ?').run(project.id)
  const empty = db.createProject({ name: '待补例' }, { seedSampleData: false }) // 原算法按无需求选择存量项目。
  db.storage.db.prepare("DELETE FROM db_meta WHERE key = 'sample_backfill_done'").run()
  close(db)
  db = open('sqlite', 'history.sqlite')
  assert.deepEqual(db.getProject(project.id).types, ['安卓 APP', 'Mac 桌面端'])
  assert.equal(db.getProject(project.id).category, '用户中文分类')
  assert.ok(db.listProjectCategories().includes('用户中文分类'))
  assert.equal(db.listRequirements(project.id).length, 1)
  assert.equal(db.listRequirements(project.id)[0].title, '用户标题 English 中文')
  assert.equal(db.listRequirements(project.id)[0].description, '接入 Obsidian 知识库')
  assert.equal(db.listRequirements(project.id)[0].category, '历史需求分类')
  assert.equal(db.listRequirements(project.id)[0].priority, '高')
  assert.equal(db.listRequirements(project.id)[0].status, 'doing')
  assert.deepEqual(db.listRequirements(project.id)[0].projectTypes, ['安卓 APP'])
  assert.equal(db.listBugs(project.id)[0].severity, '低')
  assert.equal(db.listBugs(project.id)[0].status, 'in_progress')
  assert.equal(db.storage.db.prepare('SELECT priorityRank FROM db_requirements WHERE projectId = ?').get(project.id).priorityRank, 1)
  assert.equal(db.storage.db.prepare('SELECT priorityRank FROM db_bugs WHERE projectId = ?').get(project.id).priorityRank, 3)
  assert.deepEqual(db.listVersions(project.id)[0].deviceTypes, ['Mac 桌面端'])
  assert.equal(db.listVersions(project.id)[0].channelType, '用户中文渠道')
  assert.equal(db.listVersions(project.id)[0].notes, '用户版本原文')
  assert.equal(db.listRequirements(empty.id).length, 3)
  assert.ok(db.listRequirements(empty.id).some(row => row.title === '接入 Obsidian 知识库'))
  assert.equal(db.listInspirations()[0].source, '随手记')
  const marker = db.storage.db.prepare("SELECT value FROM db_meta WHERE key = 'sample_backfill_done'").get() // 英文新建不能重置补例标记。
  db.createProject({ name: 'English creation' }, { sampleLocale: 'en' })
  assert.deepEqual(db.storage.db.prepare("SELECT value FROM db_meta WHERE key = 'sample_backfill_done'").get(), marker)
  const before = snapshot(db, project.id) // 标记完成后反复重启不得修改内容或重复补例。
  db.storage.db.prepare('DELETE FROM db_requirements WHERE projectId = ?').run(empty.id)
  close(db)
  db = open('sqlite', 'history.sqlite')
  assert.deepEqual(snapshot(db, project.id), before)
  assert.equal(db.listRequirements(empty.id).length, 0)
  assert.ok(db.storage.db.prepare("SELECT value FROM db_meta WHERE key = 'sample_backfill_done'").get())
}

/** 去掉语言文案和随机标识、时刻后返回业务字段，比较两种语言的排序与计算输入。 */
function businessValues(value) {
  if (Array.isArray(value)) return value.map(businessValues).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => ![
    'id', 'projectId', 'versionId', 'title', 'source', 'description', 'notes', 'content', 'tags',
    'createdAt', 'updatedAt', 'createTime', 'updateTime', 'releaseAt', 'releasedAt',
  ].includes(key)).map(([key, item]) => [key, businessValues(item)]))
}

/** 验证指定存储两种语言的全部示例文字、全局池条件、业务值与用户内容；返回值为空。 */
function checkLocales(kind) {
  const copies = require('../src/shared/i18n/samples.ts') // 文案表不承载任何业务状态。
  const fixtures = [] // 记录两种语言的业务快照，末尾交叉比较。
  for (const locale of ['en', 'zh-CN']) {
    const db = open(kind, `${kind}-${locale}.sqlite`) // 首次示例必须在独立空池中验证。
    const project = db.createProject({ name: '用户 English 中文', description: '用户描述', category: '用户分类', types: ['安卓 APP', 'Mac 桌面端'] }, { sampleLocale: locale }) // 语言只传选项，不写入项目。
    const copy = copies.projectSampleCopy(locale) // 字段逐项检查，避免漏译描述、来源、标签或版本说明。
    const reqs = db.listRequirements(project.id) // 已有查询顺序可能同时间戳，不依赖顺序断言。
    const bugs = db.listBugs(project.id) // SQLite 与内存保留各自的简化样例。
    for (const [title, source, description] of copy.requirements.slice(0, kind === 'sqlite' ? 3 : 1)) {
      const row = reqs.find(item => item.title === title) // 通过独立标题查找该条样例。
      assert.ok(row, title)
      assert.equal(row.source, source)
      assert.equal(row.description, kind === 'sqlite' ? description : copy.memoryRequirementDescription)
    }
    for (const [title, source, description] of copy.bugs.slice(0, kind === 'sqlite' ? 2 : 1)) {
      const row = bugs.find(item => item.title === (kind === 'sqlite' ? title : copy.memoryBugTitle)) // 内存标题保持单独文案。
      assert.ok(row, title)
      assert.equal(row.source, source)
      assert.equal(row.description, kind === 'sqlite' ? description : copy.memoryBugDescription)
    }
    const versions = db.listVersions(project.id) // 版本号和构建号必须继续使用原业务值。
    assert.equal(versions.find(row => row.version === '0.1.0').notes, kind === 'sqlite' ? copy.releasedNotes : copy.memoryReleasedNotes)
    if (kind === 'memory') assert.equal(versions.find(row => row.version === '0.2.0').notes, copy.memoryPlannedNotes)
    assert.equal(db.listInspirations().length, 1)
    assert.equal(db.listInspirations()[0].content, copy.inspirationContent)
    assert.equal(db.listInspirations()[0].source, copy.inspirationSource)
    assert.deepEqual(db.listInspirations()[0].tags, [...copy.inspirationTags])
    if (locale === 'en') {
      assert.equal(reqs[0].title, 'Connect an Obsidian knowledge base')
      assert.equal(/[\u3400-\u9fff]/u.test(JSON.stringify([reqs.map(({ title, source, description }) => ({ title, source, description })), bugs.map(({ title, source, description }) => ({ title, source, description })), versions.map(row => row.notes), db.listInspirations().map(({ content, source, tags }) => ({ content, source, tags }))])), false, '英文样例的所有自然语言字段均应译出')
    }
    assert.equal(project.name, '用户 English 中文')
    assert.equal(project.description, '用户描述')
    assert.equal(project.category, '用户分类')
    assert.deepEqual(project.types, ['安卓 APP', 'Mac 桌面端'])
    assert.equal('sampleLocale' in project, false)
    fixtures.push(businessValues(snapshot(db, project.id)))
    if (kind === 'sqlite') {
      // 原有种例 INSERT 不写排序列，初始为 9；下次打开由既有 backfillPriorityRank 补算。
      assert.deepEqual(db.storage.db.prepare('SELECT priority, priorityRank FROM db_requirements WHERE projectId = ? ORDER BY rowid').all(project.id), [
        { priority: '高', priorityRank: 9 }, { priority: '中', priorityRank: 9 }, { priority: '低', priorityRank: 9 },
      ])
      assert.deepEqual(db.storage.db.prepare('SELECT severity, priorityRank FROM db_bugs WHERE projectId = ? ORDER BY rowid').all(project.id), [
        { severity: '中', priorityRank: 9 }, { severity: '低', priorityRank: 9 },
      ])
    }
    const original = snapshot(db, project.id) // 交叉语言新建不得翻译或覆盖已经生成的样例。
    db.createProject({ name: '另一语言' }, { sampleLocale: locale === 'en' ? 'zh-CN' : 'en' })
    assert.deepEqual(snapshot(db, project.id), original)
    db.createRequirement(project.id, { title: '接入 Obsidian 知识库', description: 'English 用户正文', source: '随手记', priority: 'P2', status: 'inbox', tags: ['想法管理'] })
    db.createInspiration({ content: '随手记下产品与功能的点子', source: '用户来源', tags: ['用户标签'] })
    const userContent = snapshot(db, project.id) // 即使用户文字与样例相似也不能按内容重译。
    db.createProject({ name: '第三项目' }, { sampleLocale: locale === 'en' ? 'zh-CN' : 'en' })
    assert.deepEqual(snapshot(db, project.id), userContent)
    for (const idea of db.listInspirations()) db.deleteInspiration(idea.id)
    db.createProject({ name: '禁止补全局示例' }, { seedSampleData: false, sampleLocale: locale })
    assert.equal(db.listInspirations().length, 0)
    db.createProject({ name: '空池再生成' }, { sampleLocale: locale })
    assert.equal(db.listInspirations()[0].content, copy.inspirationContent, '空池触发条件保留，按本次创建语言生成')
    if (kind === 'sqlite') {
      const persisted = snapshot(db, project.id) // 重开数据库时英文旧样例及用户内容不应被补例或迁移改写。
      // 仅接受原有启动补算排序键的变化，其他字段（包括优先级原文）仍逐项一致。
      for (const row of [...persisted.requirements, ...persisted.bugs]) {
        if (row.priorityRank === 9) row.priorityRank = ({ 高: 1, 中: 2, 低: 3 })[row.priority ?? row.severity] ?? 9
      }
      close(db)
      assert.deepEqual(snapshot(open(kind, `${kind}-${locale}.sqlite`), project.id), persisted)
    }
  }
  assert.deepEqual(fixtures[0], fixtures[1], '语言不能影响任务、版本、构建等计算输入')
  const db = open(kind, `${kind}-user-pool.sqlite`) // 已有全局用户灵感时连首次项目也不得添加示例灵感。
  db.createInspiration({ content: '用户 English 中文', source: '用户来源', tags: ['想法管理'] })
  const existing = db.listInspirations() // 保留时间戳、ID 及内容一起比较。
  db.createProject({ name: 'English' }, { sampleLocale: 'en' })
  assert.deepEqual(db.listInspirations(), existing)
}

/** 通过内存传输调用真实 MCP 服务；配置、项目与活动记录全部限制在临时目录。 */
async function checkMcpCreation(kind) {
  const { setMcpRuntime, writeMcpConfig } = require('../src/main/mcp/mcp-config.ts') // 显式注入，禁止读取真实用户配置。
  const directory = path.join(root, `mcp-${kind}`) // 服务仅持有本轮临时配置目录。
  fs.mkdirSync(directory)
  setMcpRuntime({ version: '0.0.0-test', userDataDir: directory, exit: code => { throw new Error(`unexpected exit ${code}`) } })
  await writeMcpConfig({ enabled: true, allowWrite: true })
  const { createFishboneMcpServer } = require('../src/main/mcp/mcp-server.ts') // 使用真实工具路由，不模拟 create_project 分支。
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js') // 无端口、无网络传输。
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js') // 两端在本进程连接。
  const { VaultService } = require('../src/main/vault/vault-service.ts') // 项目创建不触发知识库读写。
  const { VaultPermissionService } = require('../src/main/vault/vault-permissions.ts') // 使用同一个隔离库。
  const db = open(kind, `mcp-${kind}.sqlite`) // MCP 独占空库以检查全局灵感不被注入。
  const server = createFishboneMcpServer(db, new VaultService(db), new VaultPermissionService(db), { allowWrite: true, defaultProjectDir: () => directory, skillsDir: path.join(directory, 'skills') }) // 禁止访问真实技能目录。
  const client = new Client({ name: 'i18n-fixture', version: '1' }) // 仅测试进程身份。
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair() // 不监听本机或外部端口。
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    for (const args of [{ name: '默认目录项目', types: ['安卓 APP'] }, { name: '指定目录项目', directory: path.join(directory, '用户目录'), category: '历史中文分类', types: ['Mac 桌面端'] }]) {
      const result = await client.callTool({ name: 'create_project', arguments: args }) // 两条创建分支均不能写示例。
      assert.equal(result.isError, undefined, JSON.stringify(result))
      const data = JSON.parse(result.content[0].text) // MCP 字段名与中文历史值保持原协议。
      assert.equal(data.created, true)
      assert.equal(data.name, args.name)
      assert.deepEqual(data.types, args.types)
      assert.equal(db.listRequirements(data.id).length, 0)
      assert.equal(db.listBugs(data.id).length, 0)
      assert.equal(db.listVersions(data.id).length, 0)
    }
    assert.equal(db.listInspirations().length, 0)
    const listed = JSON.parse((await client.callTool({ name: 'list_projects', arguments: {} })).content[0].text) // 对外列表不得因语言暴露真实路径。
    assert.equal(listed.length, 2)
    assert.ok(listed.every(row => !('directory' in row) && !('vaultRoot' in row)))
  } finally {
    await client.close()
    await server.close()
  }
}

/** 检查真实 MCP schema 与任务别名合约；返回值与 UI 语言解耦。 */
function checkMcpContract() {
  const { toolCatalog } = require('../src/main/mcp/mcp-tools.ts') // 读取真实工具目录与校验器。
  const { tools, validators } = toolCatalog() // schema 应禁止额外语言选项泄漏到 MCP。
  const create = tools.find(tool => tool.name === 'create_project') // 工具名不可本地化。
  assert.deepEqual(Object.keys(create.inputSchema.properties).sort(), ['category', 'description', 'directory', 'languages', 'name', 'types'])
  assert.ok(create.inputSchema.properties.types.items.enum.includes('安卓 APP'))
  assert.equal(validators.get('create_project')({ name: 'MCP', types: ['安卓 APP'] }).valid, true)
  assert.equal(validators.get('create_project')({ name: 'MCP', sampleLocale: 'en' }).valid, false)
  const { parseTaskPatch } = require('../src/main/tasks/task-fields.ts') // 中文别名仍解析为稳定协议值。
  assert.equal(parseTaskPatch({ title: '兼容', priority: '高', status: '进行中' }, 'requirements', { partial: false }).patch.priority, 'P1')
  assert.equal(parseTaskPatch({ title: '兼容', priority: '高', status: '进行中' }, 'requirements', { partial: false }).patch.status, 'doing')
  assert.equal(parseTaskPatch({ title: '兼容', severity: '一般', status: '待验证' }, 'bugs', { partial: false }).patch.severity, 'major')
  const { KNOWLEDGE_DEFAULT_GROUPS } = require('../src/main/mcp/mcp-rules.ts') // 知识库默认真实分组不随界面语言变化。
  assert.deepEqual([...KNOWLEDGE_DEFAULT_GROUPS], ['产品规划', '用户研究', '需求说明', '技术方案', '设计文档', '发布记录', '复盘总结'])
}

/** 执行兼容回归并清理所有临时库；失败通过非零退出码反馈。 */
async function main() {
  try {
    for (const kind of ['sqlite', 'memory']) {
      checkLegacy(open(kind, `${kind}-legacy.sqlite`))
      await checkPaths(kind)
      await checkMcpCreation(kind)
      if (!process.argv.includes('--legacy-only')) checkLocales(kind)
      console.log(`PASS ${kind}: 默认示例、禁用示例、导入、真实目录、MCP 实际调用${process.argv.includes('--legacy-only') ? '' : '、中英创建/业务值/用户内容'}`)
    }
    checkHistory()
    checkMcpContract()
    console.log('PASS 历史设备/分类/任务、一次性补例、用户原文、MCP 合约')
  } finally {
    for (const db of databases) close(db)
    Module._load = originalLoad
    if (originalTs) require.extensions['.ts'] = originalTs
    else delete require.extensions['.ts']
    fs.rmSync(root, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
