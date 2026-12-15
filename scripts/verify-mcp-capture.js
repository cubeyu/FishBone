/* Capture inbox 端到端验证：ELECTRON_RUN_AS_NODE=1 electron scripts/verify-mcp-capture.js */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { VaultService } = require('../dist/main/vault/vault-service.js')
const { VaultPermissionService } = require('../dist/main/vault/vault-permissions.js')
const { createFishboneMcpServer, setMcpRuntime } = require('../dist/main/mcp/mcp-server.js')
const { CaptureInbox } = require('../dist/main/capture/capture-inbox.js')
const { createCapturedItem } = require('../dist/main/capture/capture-actions.js')

const text = (result) => result.content.filter((item) => item.type === 'text').map((item) => item.text).join('\n')
const payload = (result) => JSON.parse(text(result))

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fishbone-capture-'))
  // 测试凭证只在隔离目录使用，模拟用户在提议排队期间收回写权限。
  const config = { enabled: true, allowWrite: true, http: { enabled: true, keys: [
    { id: 'key-a', token: 'fixture' }, { id: 'key-b', token: 'fixture-b', profile: 'core' },
  ] } }
  const saveConfig = () => fs.writeFile(path.join(root, 'mcp.json'), JSON.stringify(config), { mode: 0o600 })
  await saveConfig()
  setMcpRuntime({ version: 'verify', userDataDir: root, exit: (code) => process.exit(code) })

  const projectDir = path.join(root, '项目')
  await fs.mkdir(projectDir, { recursive: true })
  const db = new ProjectDatabase(path.join(root, 'fishbone.sqlite'))
  const project = db.createProject({ name: '收录验证项目', directory: projectDir }, { seedSampleData: false })
  const vault = new VaultService(db)
  const permissions = new VaultPermissionService(db)
  await vault.createInProject(project.id)
  const projectWithVault = db.getProject(project.id)
  assert.ok(projectWithVault && projectWithVault.vaultRoot, '项目应绑定知识库')

  const inbox = new CaptureInbox(root, (item) => createCapturedItem(db, vault, item))
  const server = createFishboneMcpServer(db, vault, permissions, { clientName: 'verify-agent', clientId: 'key-a' }, inbox)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'capture-verification', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const call = (name, args) => client.callTool({ name, arguments: args })

  // 1. 需求提议：提交后不写库，确认后才创建
  const proposed = payload(await call('propose_capture', {
    kind: 'requirement',
    title: '会话收尾自动收录',
    summary: '讨论确认后弹卡片，用户确认才写入 FishBone。',
    project: project.id,
    priority: 'P1',
  }))
  assert.equal(proposed.status, 'pending', '提交后应为 pending')
  assert.equal(inbox.count(), 1, '待确认队列应有 1 条')
  assert.equal(db.listRequirements(project.id).length, 0, '用户确认前不应写库')

  const duplicate = payload(await call('propose_capture', {
    kind: 'requirement',
    title: '会话收尾自动收录',
    summary: '讨论确认后弹卡片，用户确认才写入 FishBone。',
    project: project.id,
  }))
  assert.equal(duplicate.duplicate, true, '重复提议应被去重')
  assert.equal(inbox.count(), 1, '去重后队列仍为 1 条')

  const approved = await inbox.approve(proposed.proposalId)
  assert.equal(approved.ok, true, `确认应成功：${approved.message}`)
  assert.equal(inbox.count(), 0, '确认后队列应清空')
  const requirements = db.listRequirements(project.id)
  assert.equal(requirements.length, 1, '确认后应创建 1 条需求')
  assert.equal(requirements[0].status, 'inbox', '需求应进入收集箱')
  assert.match(requirements[0].description, /## 背景/, '需求描述应带背景段')
  assert.match(requirements[0].description, /Agent 讨论 · verify-agent/, '需求描述应带来源')

  // 2. 关闭提议：确认后把需求置为已完成
  const closeProposed = payload(await call('propose_close', {
    taskId: approved.taskId,
    status: 'auto',
    title: requirements[0].title,
  }))
  const closed = await inbox.approve(closeProposed.proposalId)
  assert.equal(closed.ok, true, `关闭应成功：${closed.message}`)
  assert.equal(db.listRequirements(project.id)[0].status, 'done', '需求应变为已完成')

  // 3. BUG：确认后写 BUG 字段
  const bugProposed = payload(await call('propose_capture', {
    kind: 'bug',
    title: '启动时偶发白屏',
    summary: '冷启动后窗口 2 秒白屏，期望直接显示列表。',
    project: project.id,
    severity: 'major',
    repro: '1. 退出应用\n2. 重新打开',
  }))
  const bugApproved = await inbox.approve(bugProposed.proposalId)
  assert.equal(bugApproved.ok, true, `BUG 确认应成功：${bugApproved.message}`)
  const bugs = db.listBugs(project.id)
  assert.equal(bugs.length, 1, '应创建 1 条 BUG')
  assert.equal(bugs[0].severity, 'major', 'BUG 严重程度应落库')
  assert.match(bugs[0].reproSteps ?? '', /重新打开/, '复现步骤应落库')

  // 4. 知识库文档：按分组写入 Markdown
  const docProposed = payload(await call('propose_capture', {
    kind: 'document',
    title: '收录确认交互',
    summary: '左上角浮层展示待确认提议，确认后写库。',
    project: project.id,
    docGroup: '技术方案',
  }))
  const docApproved = await inbox.approve(docProposed.proposalId)
  assert.equal(docApproved.ok, true, `文档确认应成功：${docApproved.message}`)
  const doc = await fs.readFile(path.join(projectWithVault.vaultRoot, '技术方案', '收录确认交互.md'), 'utf8')
  assert.match(doc, /适用范围：/, '文档应有适用范围')
  assert.match(doc, /左上角浮层/, '文档应包含摘要')

  // 5. 忽略：不写库，只移除待确认
  const ignored = payload(await call('propose_capture', {
    kind: 'inspiration',
    title: '一个暂时不做的想法',
    summary: '只是先记一下。',
    project: project.id,
  }))
  assert.equal(inbox.dismiss(ignored.proposalId), true, '忽略应移除提议')
  assert.equal(inbox.count(), 0, '忽略后队列应为空')
  assert.equal(db.listInspirations().length, 0, '忽略不应写灵感')

  // 6. 同名不猜、ID 优先；即使另一个项目没有 Vault，也不能按同名把写入送到第一个库。
  const other = db.createProject({ name: project.name }, { seedSampleData: false })
  for (const [name, args] of [
    ['create_task', { project: project.name, title: '重名测试', kind: 'requirement' }],
    ['update_project', { project: project.name, description: '不能写入' }],
    ['create_document', { project: project.name, path: '误写.md' }],
    ['propose_capture', { project: project.name, kind: 'requirement', title: '重名', summary: '测试' }],
  ]) {
    const result = await call(name, args)
    assert.ok(result.isError && /同名/.test(text(result)), `${name} 应拒绝同名项目：${text(result)}`)
  }
  assert.ok((await call('create_document', { path: '误写.md' })).isError, '多项目写入不能隐式决定项目')
  assert.match(text(await call('search_knowledge', { project: project.name, query: '项目' })), /同名/, '搜索歧义须提示使用 ID')
  assert.ok((await call('update_project', { project: '  ', description: '误写' })).isError)
  assert.equal(db.listRequirements(other.id).length, 0)
  assert.equal(db.listRequirements(project.id).length, 1)

  // 7. 名称和 ID 指向同一项目时去重；同样的内容投给两个项目必须保留两份。
  db.updateProject(other.id, { name: '第二项目' })
  const draft = { title: '跨项目', summary: '相同摘要', kind: 'requirement' }
  const first = payload(await call('propose_capture', { ...draft, project: project.id }))
  const second = payload(await call('propose_capture', { ...draft, project: other.id }))
  assert.notEqual(first.proposalId, second.proposalId)
  assert.equal(payload(await call('propose_capture', { ...draft, project: project.name })).proposalId, first.proposalId)
  assert.ok((await call('propose_capture', draft)).isError)
  const status = async proposalId => payload(await call('get_proposal_status', { proposalId }))
  assert.equal((await status(first.proposalId)).status, 'pending')
  assert.equal((await status(ignored.proposalId)).status, 'dismissed')
  assert.equal((await status(proposed.proposalId)).taskId, approved.taskId)
  assert.equal((await status(closeProposed.proposalId)).taskStatus, 'done')
  assert.ok((await call('get_proposal_status', { proposalId: 'missing' })).isError)
  inbox.dismiss(first.proposalId)
  await Promise.all([inbox.approve(second.proposalId), inbox.approve(second.proposalId)])
  assert.equal(db.listRequirements(other.id).length, 1, '同一张卡重复确认只能写一条')
  assert.equal((await status(second.proposalId)).status, 'approved')

  // 8. 确认前插入另一条相似标题，不能改变卡片的真实对象；只按关键词时多候选必须报错。
  const original = db.createRequirement(project.id, { title: '登录白屏', status: 'doing' })
  const closeArgs = { project: project.id, taskQuery: '登录', title: 'Agent 猜测的标题' }
  const pending = payload(await call('propose_close', closeArgs))
  const item = inbox.snapshot().find(row => row.id === pending.proposalId)
  assert.deepEqual([item.taskId, item.title, item.projectName, item.taskKind, item.expectedStatus, item.targetStatus],
    [original.id, original.title, project.name, 'requirement', 'doing', 'done'])
  const another = db.createBug(project.id, { title: '登录日志丢失', status: 'open' })
  assert.ok((await call('propose_close', closeArgs)).isError)
  assert.ok((await call('propose_close', { taskId: original.id, project: other.id })).isError)
  assert.equal((await inbox.approve(pending.proposalId)).taskId, original.id)
  assert.equal(db.listBugs(project.id).find(row => row.id === another.id).status, 'open')
  const change = payload(await call('propose_close', { taskId: another.id }))
  db.updateBug(another.id, { ...another, status: 'in_progress' })
  assert.equal((await inbox.approve(change.proposalId)).ok, false, '已变更的状态不能被旧卡覆盖')
  assert.equal((await status(change.proposalId)).status, 'failed')
  assert.equal(db.listBugs(project.id).find(row => row.id === another.id).status, 'in_progress')

  // 9. 原上限为 12；持久化后首项、末项、失败信息和已完成回执都能按原凭证找回。
  const queue = []
  for (let i = 0; i < 13; i++) {
    queue.push(payload(await call('propose_capture', { ...draft, project: project.id, title: `排队 ${i}` })).proposalId)
  }
  const restored = new CaptureInbox(root, (entry) => createCapturedItem(db, vault, entry))
  assert.deepEqual(restored.snapshot().slice(-13).map(row => row.id), queue)
  assert.equal(restored.status(change.proposalId, 'key-a').status, 'failed')
  assert.equal(restored.status(second.proposalId, 'key-a').status, 'approved')
  assert.equal(restored.status(second.proposalId, 'key-b'), undefined, '不同凭证不能互查回执')
  assert.equal(restored.status(queue[0], 'key-b'), undefined, '不同凭证不能互查待办')

  // 10. 核心档必须独立完成安装、自检、收录、关闭与回执查询。
  const core = createFishboneMcpServer(db, vault, permissions, { toolProfile: 'core', clientId: 'key-b' }, inbox)
  const coreClient = new Client({ name: 'core-verification', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([core.connect(b), coreClient.connect(a)])
  const names = (await coreClient.listTools()).tools.map(tool => tool.name)
  for (const name of ['get_skill_manifest', 'add_attachment', 'propose_capture', 'propose_close', 'get_proposal_status']) assert.ok(names.includes(name), name)
  assert.ok(!names.includes('remove_attachment'))
  assert.ok((await coreClient.callTool({ name: 'get_proposal_status', arguments: { proposalId: second.proposalId } })).isError)
  assert.ok(!(await coreClient.callTool({ name: 'get_skill_manifest', arguments: {} })).isError)
  assert.doesNotMatch(coreClient.getInstructions(), /附件不在此列|create_version|sync_database_design/)
  await coreClient.close()
  await core.close()

  // 11. 确认时以最新目录权限为准。撤销全局写入后仍可查询既有回执。
  const locked = payload(await call('propose_capture', { ...draft, kind: 'document', project: project.id, docGroup: '技术方案' }))
  await permissions.set(project.id, '技术方案', 'dir', { denyWrite: true })
  assert.equal((await inbox.approve(locked.proposalId)).ok, false)
  await assert.rejects(fs.stat(path.join(projectWithVault.vaultRoot, '技术方案', '跨项目.md')), { code: 'ENOENT' })
  config.allowWrite = false
  await saveConfig()
  assert.match((await inbox.approve(queue[0])).message, /只读/)
  assert.equal((await status(locked.proposalId)).status, 'failed')
  assert.ok((await call('propose_capture', { ...draft, project: project.id })).isError)
  config.allowWrite = true
  config.http.keys[0].allowWrite = false
  await saveConfig()
  assert.match((await inbox.approve(queue[1])).message, /凭证.*只读/)
  assert.equal((await status(queue[1])).status, 'failed')
  config.http.keys = []
  await saveConfig()
  assert.match((await call('get_skill_manifest', {})).content[0].text, /撤销/, '旧连接不能用已撤销的凭证继续读取')
  assert.match((await inbox.approve(queue[2])).message, /撤销/)
  assert.equal(db.listRequirements(project.id).length, 2, '权限收回后旧卡不能落库')

  // 12. 队列满时重试已有提议仍能拿回原 ID；不能删除旧卡为新卡腾位。
  const bounded = new CaptureInbox(path.join(root, 'bounded'), async () => ({ ok: true }))
  const head = bounded.submitCapture(draft, project).item.id
  for (let i = 1; i < 100; i++) bounded.submitCapture({ ...draft, title: `待办 ${i}` }, project)
  assert.equal(bounded.submitCapture(draft, project).item.id, head)
  assert.throws(() => bounded.submitCapture({ ...draft, title: '第 101 条' }, project), /已满/)
  assert.equal(bounded.snapshot()[0].id, head)
  assert.equal(bounded.count(), 100)

  // 13. 模拟写入时退出和升级前的无快照卡；恢复后只能忽略，不能重放到业务库。
  const recoveryDir = path.join(root, 'recovery')
  await fs.mkdir(recoveryDir)
  for (const version of [1, 2]) {
    const saved = { version, items: bounded.snapshot().slice(0, 1), processing: version === 2 ? [head] : [] }
    await fs.writeFile(path.join(recoveryDir, 'capture-inbox.json'), JSON.stringify(saved))
    const recovered = new CaptureInbox(recoveryDir, async () => ({ ok: true }))
    assert.equal(recovered.status(head).status, 'failed')
    assert.equal((await recovered.approve(head)).ok, false)
    assert.equal(recovered.dismiss(head), true)
    assert.equal(recovered.status(head).status, 'failed', '中断后忽略不等于业务未写入')
  }

  // 14. 存储故障不返回虚假成功，也不能覆盖无法解析的原文件。
  const damaged = path.join(recoveryDir, 'capture-inbox.json')
  await fs.writeFile(damaged, '{')
  const invalid = new CaptureInbox(recoveryDir, async () => ({ ok: true }))
  assert.throws(() => invalid.submitCapture(draft, project), /读取失败/)
  assert.equal(await fs.readFile(damaged, 'utf8'), '{')
  const blockedDir = path.join(root, 'blocked')
  const unwritable = new CaptureInbox(blockedDir, async () => ({ ok: true }))
  await fs.writeFile(blockedDir, 'not a directory')
  assert.throws(() => unwritable.submitCapture(draft, project), /无法保存/)
  assert.equal(unwritable.count(), 0)

  await client.close()
  await server.close()
  await fs.rm(root, { recursive: true, force: true })
  console.log('capture verification passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
