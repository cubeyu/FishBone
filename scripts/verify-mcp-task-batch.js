'use strict'

/* 仅用临时库和配置，验证同一批操作在 SQLite 和内存回退模式下都不会部分写入。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Sqlite = require('better-sqlite3')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { VaultService } = require('../dist/main/vault/vault-service.js')
const { VaultPermissionService } = require('../dist/main/vault/vault-permissions.js')
const { createFishboneMcpServer, setMcpRuntime, writeMcpConfig, createMcpAccessKey } = require('../dist/main/mcp/mcp-server.js')

/** 每种存储各跑一次真实协议；缺失父目录触发已支持的内存回退。 */
async function verify(kind) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-batch-'))
  setMcpRuntime({ userDataDir: root, version: 'verify' })
  const file = path.join(root, kind === 'memory' ? 'missing/data.sqlite' : 'data.sqlite')
  const db = new ProjectDatabase(file)
  assert.equal(db.kind, kind)
  const project = db.createProject({ name: '批量验证' }, { seedSampleData: false })
  const other = db.createProject({ name: '其他项目' }, { seedSampleData: false })
  const foreign = db.createBug(other.id, { title: '不可跨项目返回' })
  const req = db.createRequirement(project.id, { title: '需求', status: 'doing', description: '不要回传正文', tags: ['保留'], priority: 'P2' })
  const bug = db.createBug(project.id, { title: 'BUG', status: 'open', category: '旧分类', severity: 'minor', fixVersion: '0.1.0' })
  const keys = [createMcpAccessKey('甲', 'full'), createMcpAccessKey('乙', 'full')]
  const changes = []
  const connections = []
  /** 重写测试凭证以模拟预览之后收紧权限。 */
  const configure = () => writeMcpConfig({ enabled: true, allowWrite: true, http: { enabled: true, keys } })
  /** 独立的 MCP 实例共享数据库，但不能互用预览凭证。 */
  async function connect(key) {
    const server = createFishboneMcpServer(db, new VaultService(db), new VaultPermissionService(db), {
      clientId: key.id, toolProfile: key.profile, onDataChanged: domain => changes.push(domain),
    })
    const client = new Client({ name: 'batch-verify', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    connections.push(client, server)
    await Promise.all([server.connect(b), client.connect(a)])
    return async (args, error = false) => {
      const result = await client.callTool({ name: 'batch_update_tasks', arguments: args })
      const text = result.content[0].text
      assert.equal(Boolean(result.isError), error, text)
      assert.doesNotMatch(text, /不要回传正文|不可跨项目返回|SQLITE|注入故障/)
      return text.startsWith('{') ? JSON.parse(text) : text
    }
  }
  try {
    await configure()
    const call = await connect(keys[0])
    const otherCall = await connect(keys[1])
    const items = [
      { id: req.id, expectedStatus: '进行中', status: '待验证', priority: '高' },
      { id: bug.id, expectedStatus: 'open', status: '待验证', severity: '致命', category: '' },
    ]
    const args = { project: project.id, items }
    const commit = previewToken => ({ ...args, mode: 'commit', previewToken })
    const snapshot = () => JSON.stringify([db.listRequirements(project.id), db.listBugs(project.id)])
    const before = snapshot()
    const preview = await call(args)
    assert.ok(preview.previewToken)
    assert.equal(preview.updatedCount, 0)
    assert.deepEqual(preview.results.map(row => row.after.status), ['verifying', 'pending_verify'])
    assert.equal(preview.results[0].before.priority, 'P2')
    assert.equal(preview.results[1].after.category, '')
    for (const bad of [
      { ...args, project: project.name }, { ...args, mode: 'commit' }, { ...args, previewToken: preview.previewToken },
      { ...args, items: [] }, { ...args, items: Array(21).fill(items[0]) },
      { ...args, items: [{ id: req.id, expectedStatus: 'doing' }] },
      { ...args, items: [{ id: req.id, title: '禁止修改' }] },
      { ...args, items: [{ id: req.id, priority: 'constructor' }] },
      { ...args, items: [items[0], { ...items[0], id: ` ${req.id} ` }] },
    ]) await call(bad, true)
    for (const invalid of [{ id: foreign.id, status: 'verified' }, { id: bug.id, priority: 'P1' }, { id: bug.id, status: 'done' }]) {
      const refusal = await call({ ...args, items: [items[0], invalid] }, true)
      assert.deepEqual(refusal.results.map(row => row.result), ['skipped', 'invalid'])
      assert.ok(!refusal.previewToken)
    }
    await otherCall(commit(preview.previewToken), true)
    keys[0].allowWrite = false
    await configure()
    await call(args)
    assert.match(await call(commit(preview.previewToken), true), /只读/)
    keys[0].allowWrite = true
    keys[0].profile = 'core'
    await configure()
    assert.match(await call(commit(preview.previewToken), true), /核心/)
    keys[0].profile = 'full'
    await configure()
    await call({ ...commit(preview.previewToken), items: [items[0], { ...items[1], severity: 'major' }] }, true)
    // 到达服务端声明的过期时刻即拒绝提交，不用真实等待十分钟。
    const expiring = await call(args)
    const realNow = Date.now // 锁定测试进程的时间源，退出本场景时恢复。
    try {
      Date.now = () => Date.parse(expiring.expiresAt)
      const expired = await call(commit(expiring.previewToken), true)
      assert.match(expired.message, /预览已失效/)
      assert.equal(expired.updatedCount, 0)
    } finally { Date.now = realNow }
    assert.equal(snapshot(), before)
    const stale = await call(args)
    db.updateBug(bug.id, { ...bug, description: '其他会话改了正文' })
    const conflict = await call(commit(stale.previewToken), true)
    assert.deepEqual(conflict.results.map(row => row.result), ['skipped', 'conflict'])
    const baseline = snapshot()
    const pending = await call(args)
    // 在最后一条写入时制造失败，验证首条也不会留下；内存路径用缺失的第二条模拟。
    if (kind === 'sqlite') {
      const sql = new Sqlite(file)
      sql.exec("CREATE TRIGGER fail_batch BEFORE UPDATE ON db_bugs BEGIN SELECT RAISE(ABORT, '注入故障'); END")
      await call(commit(pending.previewToken), true)
      sql.exec('DROP TRIGGER fail_batch')
      sql.close()
    } else {
      assert.throws(() => db.applyTaskBatch(project.id, [
        { id: req.id, kind: 'requirements', fields: { status: 'done' } },
        { id: foreign.id, kind: 'bugs', fields: { status: 'verified' } },
      ]))
    }
    assert.equal(snapshot(), baseline)
    assert.deepEqual(changes, [])
    const fresh = await call(args)
    const saved = await call(commit(fresh.previewToken))
    assert.equal(saved.updatedCount, 2)
    assert.deepEqual(saved.results.map(row => row.result), ['updated', 'updated'])
    const [savedReq] = db.listRequirements(project.id)
    const [savedBug] = db.listBugs(project.id)
    assert.deepEqual([savedReq.status, savedReq.priority, savedReq.tags], ['verifying', 'P1', ['保留']])
    assert.deepEqual([savedBug.status, savedBug.severity, savedBug.category, savedBug.fixVersion], ['pending_verify', 'blocker', '', '0.1.0'])
    if (kind === 'sqlite') assert.deepEqual([savedReq.priorityRank, savedBug.priorityRank], [1, 0])
    await call(commit(fresh.previewToken), true)
    const unchanged = await call({ ...args, items: [{ id: req.id, status: 'verifying' }] })
    assert.equal(unchanged.results[0].result, 'unchanged')
    assert.ok(!unchanged.previewToken)
    assert.deepEqual(changes, ['tasks'])
    // 混合批次只改真正产生差异的任务；原样条目的更新时间也必须保持不变。
    const mixed = { project: project.id, items: [{ id: req.id, status: 'verifying' }, { id: bug.id, category: '体验' }] }
    const diff = await call(mixed)
    assert.deepEqual(diff.results.map(row => row.result), ['unchanged', 'preview'])
    const applied = await call({ ...mixed, mode: 'commit', previewToken: diff.previewToken })
    assert.deepEqual(applied.results.map(row => row.result), ['unchanged', 'updated'])
    assert.equal(applied.updatedCount, 1)
    assert.deepEqual(db.listRequirements(project.id)[0], savedReq)
    assert.equal(db.listBugs(project.id)[0].category, '体验')
    assert.deepEqual(changes, ['tasks', 'tasks'])
    console.log(`批量任务 ${kind}：预览过期、凭证隔离、冲突、整批回滚、混合更新、单次广播通过`)
  } finally {
    for (const connection of connections) await connection.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

verify('sqlite').then(() => verify('memory')).catch(error => { console.error(error); process.exitCode = 1 })
