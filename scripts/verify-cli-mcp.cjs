'use strict'
// Real FishBone stateless HTTP, with a temporary database, binding and knowledge base.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { VaultService } = require('../dist/main/vault/vault-service.js')
const { VaultPermissionService } = require('../dist/main/vault/vault-permissions.js')
const { startMcpHttpServer } = require('../dist/main/mcp/mcp-http.js')
const { CORE_TOOL_NAMES, MCP_TOOLS, createMcpAccessKey, setMcpRuntime, writeMcpConfig } = require('../dist/main/mcp/mcp-server.js')

async function main() {
  const tmp = fs.realpathSync(os.tmpdir())
  const home = fs.mkdtempSync(path.join(tmp, 'fishbone-cli-service-'))
  setMcpRuntime({ userDataDir: home, version: '1.2.3-test' })
  const db = new ProjectDatabase(path.join(home, 'test.sqlite'))
  const vault = new VaultService(db)
  const vaultPermissions = new VaultPermissionService(db)
  const key = createMcpAccessKey('CLI fixture', 'core', false)
  const root = path.join(home, 'projects')
  const changes = []
  let server
  try {
    server = await startMcpHttpServer({ database: db, vault, vaultPermissions, defaultProjectDir: () => root,
      onDataChanged: domain => changes.push(domain) }, { port: 0, keys: () => [key] })
    const save = allowWrite => writeMcpConfig({ enabled: true, allowWrite, http: { enabled: true, port: server.port, keys: [key] } })
    await save(true)
    const env = { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1',
      FISHBONE_MCP_URL: server.url, FISHBONE_MCP_TOKEN: key.token }
    let cwd = home
    async function fb(args, error) {
      const result = await exec(process.execPath, [path.resolve(__dirname, '../dist/bin/fb'), ...args, '--json'], { env, cwd, timeout: 15000 }).catch(e => e)
      assert.ok(!`${result.stderr}${result.stdout}`.includes(key.token))
      if (error) {
        assert.ok(result.code && result.stderr, 'expected CLI rejection for ' + args.join(' '))
        const failure = JSON.parse(result.stderr).error
        assert.equal(failure.code, error, failure.message)
        return failure
      }
      assert.equal(result.stderr, '', `command failed: ${args.join(' ')}`)
      return JSON.parse(result.stdout)
    }
    const first = await fb(['capabilities'])
    assert.equal(first.profile, 'core')
    assert.equal(first.appVersion, '1.2.3-test')
    assert.equal(first.allowWrite, false)
    assert.equal(first.tools.length, CORE_TOOL_NAMES.length)
    await fb(['project', 'create', 'Demo', '--yes'], 'unknown_command')
    await fb(['bug', 'add', 'Test', '--project', 'Demo', '--yes'], 'read_only')
    key.profile = 'full'; key.allowWrite = true
    await save(false)
    assert.equal((await fb(['capabilities'])).allowWrite, false)
    await save(true)
    const full = await fb(['capabilities'])
    assert.equal(full.tools.length, MCP_TOOLS.length)
    assert.ok(full.tools.every(t => t.commands.length && t.annotations && t.inputSchema))
    const paths = full.tools.flatMap(t => t.commands.map(c => c.path))
    assert.equal(new Set(paths).size, paths.length)
    const project = await fb(['project', 'create', 'CLI Demo', '--yes'])
    const id = project.id
    assert.ok(id && (await fb(['project', 'list'])).some(row => row.id === id))
    cwd = path.join(db.getProject(id).directory, 'sub')
    fs.mkdirSync(cwd)
    assert.equal((await fb(['project', 'context'])).project.id, id)
    await fb(['task', 'add', 'A', '--yes'], 'arguments')
    const task = await fb(['task', 'add', 'Requirement', '--project', id, '--priority', 'P1', '--yes'])
    const bug = await fb(['bug', 'add', 'Defect', '--project', id, '--severity', 'major', '--yes'])
    assert.ok((await fb(['task', 'list'])).requirements.some(row => row.id === task.id))
    assert.ok((await fb(['bug', 'list'])).bugs.some(row => row.id === bug.id))
    assert.equal((await fb(['task', 'show', task.id])).task.id, task.id)
    await fb(['task', 'update', task.id, '--status', 'done', '--expected-status', 'doing', '--yes'], 'status_conflict')
    const items = JSON.stringify([{ id: task.id, priority: 'P0' }])
    const preview = await fb(['task', 'batch', '--items', items])
    assert.ok(preview.previewToken && !preview.updatedCount)
    const commit = ['task', 'batch', '--items', items, '--project', id, '--mode', 'commit', '--preview-token', preview.previewToken, '--yes']
    assert.equal((await fb(commit)).updatedCount, 1)
    await fb(commit, 'tool')
    const doc = 'CLI.md'
    const create = ['doc', 'create', doc, '--project', id, '--content', 'start', '--yes']
    assert.match((await fb(create, 'tool')).message, /未绑定知识库/)
    await vault.createInProject(id)
    await fb(create)
    const original = await fb(['doc', 'read', doc])
    assert.ok(original.revision)
    const update = ['doc', 'update', doc, '--project', id, '--expected-revision', original.revision, '--content', 'edit', '--yes']
    await fb(update)
    assert.equal((await fb(['doc', 'read', doc])).content, 'edit')
    await fb(update, 'revision_conflict')
    assert.ok(['projects', 'tasks', 'knowledge'].every(domain => changes.includes(domain)))
    console.log(`PASS FishBone CLI: ${full.tools.length} tools, profile changes, local project, tasks, bugs, batch preview and document conflict`)
  } finally {
    await server?.close()
    db.close?.()
    assert.equal(path.dirname(fs.realpathSync(home)), tmp)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
