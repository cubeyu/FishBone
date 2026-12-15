/* 使用与桌面端相同的编译产物，在 Electron Node 模式下验证；业务路径均在临时目录。 */
const assert = require('node:assert/strict') // 隔离验收断言。
const fs = require('node:fs') // 临时目录与 fixture 文件操作。
const os = require('node:os') // 系统临时目录位置。
const path = require('node:path') // 跨平台 fixture 路径。

/** 在 Electron 内用真实 SQLite、知识库和权限服务验收摘要；root 为一次性目录，无返回值。 */
async function verify(root) {
  const output = path.resolve(__dirname, '../dist') // 与其它 MCP 集成用例共用构建产物。
  const { getProjectContext } = require(path.join(output, 'main/mcp/mcp-project-context.js')) // 被测入口。
  const { ProjectDatabase } = require(path.join(output, 'main/db/project-database.js')) // 真实数据层。
  const { VaultService } = require(path.join(output, 'main/vault/vault-service.js')) // 真实元数据列表服务。
  const { VaultPermissionService } = require(path.join(output, 'main/vault/vault-permissions.js')) // 真实权限服务。
  const db = new ProjectDatabase(path.join(root, 'fixture.sqlite')) // 仅使用临时 SQLite。
  assert.equal(db.kind, 'sqlite', '禁止以内存兜底掩盖 Electron ABI 问题')
  const project = db.createProject({ name: '摘要验收', description: '项目背景', types: ['Web'], directory: root }, { seedSampleData: false }) // 主项目，不注入样例。
  const other = db.createProject({ name: '其它项目' }, { seedSampleData: false }) // 验证项目隔离。
  const vault = new VaultService(db) // 绑定临时库的真实服务。
  const permissions = new VaultPermissionService(db) // 同一临时数据库上的权限服务。
  const requirements = ['inbox', 'evaluating', 'planned', 'doing', 'verifying', 'done', 'dropped'] // 需求全部状态。
  const bugs = ['open', 'in_progress', 'pending_verify', 'verified', 'cannot_repro', 'wontfix'] // BUG 全部状态。
  for (const status of requirements) db.createRequirement(project.id, { title: status, status, description: 'PRIVATE_TASK_BODY' })
  for (const status of bugs) db.createBug(project.id, { title: status, status, description: 'PRIVATE_BUG_BODY' })
  db.createRequirement(other.id, { title: '不可计入', status: 'doing' })
  db.createBug(other.id, { title: '不可计入', status: 'open' })
  for (let index = 0; index < 5; index += 1) {
    const version = db.createVersionContainer(project.id, { version: `1.${index}.0`, notes: 'PRIVATE_VERSION_BODY', downloadUrl: root }) // 活跃版本 fixture。
    db.updateVersionContainer(version.id, { status: index % 2 ? 'testing' : 'developing' })
  }
  const oldRelease = db.createVersionContainer(project.id, { version: '9.0.0' }) // 版本号更大但发布时间更早。
  db.updateVersionContainer(oldRelease.id, { status: 'released', releaseAt: '2025-01-01T00:00:00Z' })
  const newRelease = db.createVersionContainer(project.id, { version: '2.0.0' }) // 按实际发布时间选中的最近版本。
  db.updateVersionContainer(newRelease.id, { status: 'released', releaseAt: '2026-12-01T00:00:00Z' })
  const obsolete = db.createVersionContainer(project.id, { version: '99.0.0' }) // 废弃版本不进入活跃摘要。
  db.updateVersionContainer(obsolete.id, { status: 'deprecated' })
  db.addVersionBuild({ versionId: oldRelease.id, kind: 'beta', status: 'testing', notes: 'PRIVATE_BUILD_BODY' })
  db.addVersionBuild({ versionId: obsolete.id, kind: 'internal', status: 'released', notes: 'PRIVATE_BUILD_BODY' })
  // 摘要使用分组统计，不能退化为逐状态分页或全量读取。
  db.pageTasks = db.listRequirements = db.listBugs = db.listVersions = () => { throw new Error('禁止全量或逐状态业务读取') }
  let result = await getProjectContext(db, db.getProject(project.id), vault, permissions) // 未绑定概况。
  assert.deepEqual(result.knowledge, { bound: false, status: 'unbound', readableFiles: 0 })
  assert.equal(result.requirements.total, 7)
  assert.equal(result.bugs.total, 6)
  for (const status of requirements) assert.equal(result.requirements.byStatus[status], 1)
  for (const status of bugs) assert.equal(result.bugs.byStatus[status], 1)
  assert.equal(result.versions.active.length, 3)
  assert.equal(result.versions.activeTotal, 5)
  assert.equal(result.versions.active[0].version, '1.4.0')
  assert.equal(result.versions.recentReleased[0].id, newRelease.id)
  assert.equal(result.versions.releasedTotal, 2)
  assert(!result.versions.active.some((item) => item.id === obsolete.id))
  assert.equal(result.project.description, '项目背景')
  assert.equal(result.requirements.other, 0)
  assert.equal(result.bugs.other, 0)

  const vaultRoot = path.join(root, 'vault') // 仅在临时目录建库。
  fs.mkdirSync(path.join(vaultRoot, 'secret'), { recursive: true })
  fs.writeFileSync(path.join(vaultRoot, 'visible.md'), 'PRIVATE_VAULT_BODY')
  fs.writeFileSync(path.join(vaultRoot, 'write-only.md'), 'PRIVATE_VAULT_BODY')
  fs.writeFileSync(path.join(vaultRoot, 'secret', 'hidden.md'), 'PRIVATE_VAULT_BODY')
  await vault.bind(project.id, vaultRoot)
  await permissions.set(project.id, 'secret', 'dir', { denyRead: true })
  await permissions.set(project.id, 'write-only.md', 'file', { denyWrite: true })
  assert.equal((await vault.countEntries(project.id)).docs, 3, '桌面端原有统计不受 MCP 锁影响')
  vault.listDocuments = () => { throw new Error('概览不能逐文件取元数据') }
  vault.read = () => { throw new Error('禁止读取正文') }
  result = await getProjectContext(db, db.getProject(project.id), vault, permissions)
  assert.deepEqual(result.knowledge, { bound: true, status: 'readable', readableFiles: 2 })
  const stalePermissions = { list: () => permissions.list(project.id).map((row) => ({ ...row, vaultRoot: path.join(root, 'old-vault') })) } // 旧绑定上的锁应失效。
  assert.equal((await getProjectContext(db, db.getProject(project.id), vault, stalePermissions)).knowledge.readableFiles, 3)
  const serialized = JSON.stringify(result) // 检查输出字段不夹带正文、路径、权限记录或自定义资料。
  for (const secret of [root, 'PRIVATE_', 'secret', 'hidden.md', 'denyRead', 'denyWrite', 'vaultRoot', 'downloadUrl', 'notes', 'directory']) assert(!serialized.includes(secret), secret)
  await permissions.set(project.id, 'visible.md', 'file', { denyRead: true })
  await permissions.set(project.id, 'write-only.md', 'file', { denyRead: true })
  result = await getProjectContext(db, db.getProject(project.id), vault, permissions)
  assert.deepEqual(result.knowledge, { bound: true, status: 'empty', readableFiles: 0 })
  fs.writeFileSync(path.join(vaultRoot, 'secret', 'another.md'), 'PRIVATE_VAULT_BODY')
  assert.deepEqual((await getProjectContext(db, db.getProject(project.id), vault, permissions)).knowledge, result.knowledge, '新增隐藏文件不改变概况')
  const count = vault.countEntries.bind(vault) // 保存真实目录扫描以构造异常和等待期间撤权。
  vault.countEntries = () => { throw new Error(`PRIVATE_ERROR ${root}`) }
  result = await getProjectContext(db, db.getProject(project.id), vault, permissions)
  assert.deepEqual(result.knowledge, { bound: true, status: 'unavailable', readableFiles: null })
  assert.equal(result.requirements.total, 7, '知识库异常不影响任务概况')
  result = await getProjectContext(db, db.getProject(project.id), vault, undefined)
  assert.equal(result.knowledge.status, 'unavailable', '无权限服务时必须关闭知识库读取')
  let deniedScans = 0 // 缺少权限服务时实际发生的扫描次数，避免降级 catch 掩盖断言。
  vault.countEntries = () => { deniedScans += 1; throw new Error('不应访问目录') }
  assert.equal((await getProjectContext(db, db.getProject(project.id), vault, undefined)).knowledge.status, 'unavailable')
  assert.equal(deniedScans, 0)
  vault.countEntries = count
  const brokenPermissions = { list() { throw new Error(`PRIVATE_PERMISSION ${root}`) } } // 权限存储异常也应降级。
  assert.equal((await getProjectContext(db, db.getProject(project.id), vault, brokenPermissions)).knowledge.status, 'unavailable')
  await permissions.set(project.id, 'visible.md', 'file', { denyRead: false })
  vault.countEntries = async (...args) => {
    const entries = await count(...args) // 等待扫描期间撤销可读权限。
    vault.countEntries = count
    await permissions.set(project.id, 'visible.md', 'file', { denyRead: true })
    return entries
  }
  assert.equal((await getProjectContext(db, db.getProject(project.id), vault, permissions)).knowledge.readableFiles, 0)
  vault.countEntries = async (...args) => {
    const entries = await count(...args) // 等待期间换绑知识库，旧扫描结果必须作废。
    db.setVaultRoot(project.id, path.join(root, 'changed'))
    return entries
  }
  assert.equal((await getProjectContext(db, db.getProject(project.id), vault, permissions)).knowledge.status, 'unavailable')
  const empty = await getProjectContext(db, db.getProject(other.id), vault, permissions) // 空项目必须完整返回零计数。
  assert.equal(empty.requirements.byStatus.done, 0)
  assert.equal(empty.versions.activeTotal, 0)
  assert.deepEqual(empty.versions.active, [])
  db.createRequirement(other.id, { title: '未来状态', status: 'future_state' })
  db.createRequirement(other.id, { title: '历史状态', status: '进行中' })
  const unknown = await getProjectContext(db, db.getProject(other.id), vault, permissions) // 未识别状态仍计入总数。
  assert.equal(unknown.requirements.total, 3)
  assert.equal(unknown.requirements.byStatus.doing, 2)
  assert.equal(unknown.requirements.other, 1)
  assert(!Object.hasOwn(unknown.requirements.byStatus, 'future_state'))
  db.updateProject(other.id, { name: '长'.repeat(200), description: '文'.repeat(1500), category: '类'.repeat(200) })
  const bounded = await getProjectContext(db, db.getProject(other.id), vault, permissions) // 用户文本也必须有界。
  assert.equal(bounded.project.name.length, 160)
  assert.equal(bounded.project.description.length, 1000)
  assert.equal(bounded.project.category.length, 160)
  console.log('PASS project context: SQLite counts, bounded versions, permission filtering, fail-closed errors and races, no content/path leaks')
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-project-context-')) // 本次验收唯一目录。
verify(root).catch(error => { console.error(error); process.exitCode = 1 })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }))
