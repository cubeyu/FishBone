/* 隔离验收：只在临时目录构造配置，子进程不继承用户配置位置。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')

// 临时根包含所有输入；退出时删除，不写真实 HOME 或应用数据。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-doctor-test-'))
const home = path.join(root, 'home')
const workspace = path.join(root, 'workspace')
const doctor = path.join(__dirname, 'agent-doctor.py')
const secret = 'DO_NOT_LEAK_credential_7391'
const skill = '---\nname: fishbone-skills\nversion: 33\n---\nfixture\n'
const digest = createHash('sha256').update(skill).digest('hex')

/** 写隔离输入；参数为相对测试根的文件名与内容，无返回值。 */
function put(relative, text) {
  const file = path.join(root, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

/** 记录隔离目录的文件内容与链接目标；参数为目录，返回可比较快照，不跟随链接。 */
function tree(directory) {
  const result = []
  for (const name of fs.readdirSync(directory).sort()) {
    const file = path.join(directory, name)
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) result.push([file, 'link', fs.readlinkSync(file)])
    else if (stat.isDirectory()) result.push(...tree(file))
    else result.push([file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')])
  }
  return result
}

/** 禁用站点扩展、用户模块与字节码缓存；参数为附加选项，返回脱敏报告。 */
function run(extra = [], expectedExit = 0) {
  const before = tree(root)
  const result = spawnSync('python3', ['-I', '-B', '-S', doctor, '--home', home, '--workspace', workspace, ...extra], {
    encoding: 'utf8', env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex') }, timeout: 10000,
  })
  assert.equal(result.status, expectedExit, result.stderr)
  for (const forbidden of [root, home, secret, 'https://', 'Authorization', 'Bearer', 'private-role', 'private-model', 'private-skill']) {
    assert.ok(!`${result.stdout}${result.stderr}`.includes(forbidden), '诊断输出不得包含输入内容或位置')
  }
  assert.equal(result.stderr, '')
  assert.deepEqual(tree(root), before, '每轮诊断必须保持全部 fixture 文件与链接不变')
  return JSON.parse(result.stdout)
}

/** 读取固定编号检查项；参数为报告和检查码，返回该检查项。 */
function check(report, code) {
  const item = report.checks.find(entry => entry.code === code)
  assert.ok(item, code)
  return item
}

try {
  put('workspace/AGENTS.md', '| Role | Model | Reasoning Effort |\n| --- | --- | --- |\n| `private-role` | `private-model` | high |\n')
  put('home/.codex/agents/private-role.toml', 'model = "private-model" # 注释\nmodel_reasoning_effort = \'high\'\ndeveloper_instructions = """\nmodel = "fake"\n[mcp_servers.fake]\n"""\n')
  put('home/.codex/config.toml', `[mcp_servers."fishbone"]\nenabled = true # 注释\nurl = "https://example.invalid/${secret}"\n[mcp_servers.fishbone.http_headers]\nAuthorization = "Bearer ${secret}"\n`)
  put('home/.agents/skills/fishbone-skills/SKILL.md', skill)
  fs.mkdirSync(path.join(home, '.codex/skills'), { recursive: true })
  fs.symlinkSync(path.join(home, '.agents/skills/fishbone-skills'), path.join(home, '.codex/skills/fishbone-skills'), 'dir')
  const tools = put('tools.json', JSON.stringify({ result: { tools: [{ name: 'get_project_context' }, { name: 'batch_update_tasks' }] } }))
  const manifest = put('manifest.json', JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 33, sha256: digest }] }))
  let report = run(['--tools-list', tools, '--manifest', manifest, '--profile', 'full'])
  assert.equal(check(report, 'models').status, 'ok')
  assert.equal(check(report, 'models').source, 'workspace')
  assert.equal(check(report, 'mcp-config').status, 'ok')
  assert.equal(check(report, 'skill-duplicates').aliases, 1)
  assert.equal(check(report, 'skill-duplicates').copies, 0)
  assert.equal(check(report, 'skill-versions').current, 1)
  assert.equal(check(report, 'tool-project-context').status, 'ok')
  assert.equal(check(report, 'tool-batch-update').status, 'ok')
  assert.equal(check(report, 'tool-core-capabilities').status, 'warning')
  assert.ok(check(report, 'tool-core-capabilities').missing.includes('get_skill_manifest'))
  assert.equal(check(run(), 'tool-project-context').status, 'unknown')
  assert.equal(check(run(), 'skill-versions').status, 'unknown')

  put('home/.claude/skills/fishbone-skills/SKILL.md', skill.replace('version: 33', 'version: 32'))
  put('home/.codex/agents/private-role.toml', 'model = "other"\nmodel_reasoning_effort = "low"\n')
  report = run(['--manifest', manifest])
  assert.equal(check(report, 'models').status, 'warning')
  assert.equal(check(report, 'models').drift, 1)
  assert.deepEqual(check(report, 'models').details[0].fields, ['model', 'effort'])
  assert.equal(check(report, 'skill-duplicates').copies, 1)
  assert.equal(check(report, 'skill-versions').outdated, 1)
  assert.equal(check(report, 'skill-duplicates').details[0].variants, 2)

  // 三处入口，两份独立文件：运行版正文相同，只有一份安装记录落后。工作区版本不能替代运行版。
  const dev = skill.replace('version: 33', 'version: 34') // 下一版尚未发布。
  const devHash = createHash('sha256').update(dev).digest('hex') // 本地清单基准。
  put('workspace/desktop-client/skills/manifest.json', JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 34, sha256: devHash }] }))
  put('workspace/desktop-client/skills/fishbone-skills/SKILL.md', dev)
  put('home/.claude/skills/fishbone-skills/SKILL.md', skill)
  const receipt = { skill: 'fishbone-skills', version: 33, sha256: digest, installedAt: '2026-12-01T00:00:00Z', appVersion: '0.19.0' } // 不打印安装信息。
  const receiptPath = put('home/.agents/skills/fishbone-skills/.fishbone-skill.json', JSON.stringify({ ...receipt, version: 28 })) // 故意只留版本差异。
  put('home/.claude/skills/fishbone-skills/.fishbone-skill.json', JSON.stringify(receipt))
  report = run(['--manifest', manifest])
  const versions = check(report, 'skill-versions') // 每份实体文件只计一次，保留固定宿主标识。
  assert.equal(versions.current, 2)
  assert.equal(versions.outdated, 0)
  assert.equal(versions.workspaceVersion, 34)
  assert.equal(versions.snapshotVersion, 33)
  assert.equal(versions.details.length, 2)
  assert.equal(check(report, 'skill-duplicates').details[0].variants, 1)
  const shared = versions.details.find(row => row.hosts.includes('agents')) // 软链接不增加副本数。
  assert.deepEqual(shared.hosts, ['agents', 'codex'])
  assert.equal(shared.receipt, 'mismatch')
  assert.equal(shared.receiptVersion, 28)
  assert.equal(shared.state, 'current')
  assert.equal(versions.details.find(row => row.hosts.includes('claude-code')).receipt, 'matched')
  assert.equal(check(run(), 'skill-versions').snapshotVersion, null)
  put('manifest.json', '{invalid')
  assert.equal(check(run(['--manifest', manifest]), 'skill-versions').unknown, 2, '快照损坏不可回退开发版')
  fs.unlinkSync(receiptPath)
  put('home/.claude/skills/fishbone-skills/SKILL.md', skill.replace('version: 33', 'version: 32'))

  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nenabled = false\n')
  assert.equal(check(run(), 'mcp-config').state, 'disabled')
  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nurl = "ignored"\n')
  assert.equal(check(run(), 'mcp-config').state, 'enabled-by-default')
  put('home/.codex/config.toml', '[mcp_servers.other]\nenabled = true\n')
  assert.equal(check(run(), 'mcp-config').state, 'not-configured')
  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nenabled = true\nenabled = false\n')
  assert.equal(check(run(), 'mcp-config').status, 'unknown')
  put('home/.codex/config.toml', '[mcp_servers]\nfishbone = { enabled = false }\n')
  assert.equal(check(run(), 'mcp-config').state, 'disabled')
  put('home/.codex/config.toml', `[mcp_servers.fishbone]\nhttp_headers = { Authorization = "Bearer ${secret}" }\n`)
  assert.equal(check(run(), 'mcp-config').state, 'enabled-by-default')
  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nenabled = "false"\n')
  assert.equal(check(run(), 'mcp-config').status, 'unknown')
  put('home/.codex/config.toml', `description = """\n[mcp_servers.fishbone]\nenabled = true\n${secret}\n"""\n`)
  assert.equal(check(run(), 'mcp-config').state, 'not-configured')
  put('home/.codex/config.toml', '[mcp_servers."fishbone]\nenabled = true\n')
  assert.equal(check(run(), 'mcp-config').status, 'unknown')
  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nenabled = true\nurl = "ignored" invalid\n')
  assert.equal(check(run(), 'mcp-config').status, 'unknown')
  put('home/.codex/config.toml', '[mcp_servers.fishbone]\nenabled = true\nargs = ["ignored,#", [true, 1],]\n')
  assert.equal(check(run(), 'mcp-config').state, 'enabled')
  put('home/.codex/config.toml', 'mcp_servers."fishbone".enabled = false\n')
  assert.equal(check(run(), 'mcp-config').state, 'disabled')

  put('tools.json', JSON.stringify({ tools: [] }))
  report = run(['--tools-list', tools, '--profile', 'core'])
  // 空快照下应恰好缺少服务端定义的全部核心工具，避免 Python 诊断白名单独自漂移。
  const { CORE_TOOL_NAMES } = require('./verify-mcp-skills-resources.js').loadSource('src/main/mcp/mcp-tools.ts')
  assert.deepEqual(check(report, 'tool-core-capabilities').missing, [...CORE_TOOL_NAMES].sort())
  assert.equal(check(report, 'tool-project-context').status, 'warning')
  assert.ok(check(report, 'tool-core-capabilities').missing.includes('get_project_context'))
  assert.equal(check(report, 'tool-batch-update').status, 'not-applicable')
  assert.equal(check(run(['--tools-list', tools]), 'tool-batch-update').status, 'unknown')
  put('tools.json', JSON.stringify({ tools: [], nextCursor: 'redacted' }))
  assert.equal(check(run(['--tools-list', tools]), 'tool-project-context').status, 'unknown')
  put('tools.json', JSON.stringify({ structuredContent: { tools: [{ name: 'get_project_context' }], nextCursor: 'redacted' } }))
  assert.equal(check(run(['--tools-list', tools]), 'tool-project-context').status, 'ok')
  assert.equal(check(run(['--tools-list', tools]), 'tool-batch-update').status, 'unknown')
  put('tools.json', JSON.stringify({ error: { message: secret } }))
  assert.equal(check(run(['--tools-list', tools]), 'tool-project-context').status, 'unknown')
  put('tools.json', '{ broken ' + secret)
  assert.equal(check(run(['--tools-list', tools]), 'tool-project-context').status, 'unknown')
  put('manifest.json', JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 34, sha256: digest }] }) }] }))
  assert.equal(check(run(['--manifest', manifest]), 'skill-versions').outdated, 2)
  put('manifest.json', JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 33, sha256: 'bad' }] }))
  assert.equal(check(run(['--manifest', manifest]), 'skill-versions').status, 'unknown')
  put('manifest.json', JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 32, sha256: digest }] }))
  report = run(['--manifest', manifest])
  assert.equal(check(report, 'skill-versions').ahead, 1)
  assert.equal(check(report, 'skill-versions').different, 1)
  put('workspace/desktop-client/skills/manifest.json', JSON.stringify({ skills: [{ name: 'fishbone-skills', version: 33, sha256: digest }] }))
  put('workspace/desktop-client/skills/fishbone-skills/SKILL.md', skill)
  assert.equal(check(run(), 'skill-versions').current, 1)
  put('workspace/desktop-client/skills/fishbone-skills/SKILL.md', skill + 'changed')
  assert.equal(check(run(), 'skill-versions').status, 'unknown')
  fs.mkdirSync(path.join(home, '.cursor/skills/fishbone-skills'), { recursive: true })
  fs.linkSync(path.join(home, '.agents/skills/fishbone-skills/SKILL.md'), path.join(home, '.cursor/skills/fishbone-skills/SKILL.md'))
  assert.equal(check(run(), 'skill-duplicates').aliases, 2)
  assert.equal(check(run(), 'skill-duplicates').copies, 1)
  assert.equal(check(run(), 'skill-duplicates').details[0].skill, 'fishbone-skills')
  put('home/.agents/skills/private-skill/SKILL.md', '---\nname: private-skill\n---\n')
  put('home/.claude/skills/private-skill/SKILL.md', '---\nname: private-skill\n---\n')
  assert.ok(check(run(), 'skill-duplicates').details.some(item => /^skill-\d+$/.test(item.skill)))
  put('workspace/AGENTS.md', '| Role | Model | Reasoning Effort |\n| --- | --- | --- |\n| executor | private-model | high |\n| verifier | private-model | high |\n')
  put('home/.codex/agents/executor.toml', 'model = "private-model"\nmodel_reasoning_effort = "low"\n')
  report = run()
  assert.ok(check(report, 'models').details.some(item => item.role === 'executor' && item.state === 'drift'))
  assert.deepEqual(check(report, 'models').details.find(item => item.role === 'executor').fields, ['effort'])
  assert.ok(check(report, 'models').details.some(item => item.role === 'verifier' && item.state === 'missing-role-file'))
  // 恢复模型表，让下一项仅验证重复字段，而非前一项已知漂移。
  put('workspace/AGENTS.md', '| Role | Model | Reasoning Effort |\n| --- | --- | --- |\n| private-role | private-model | high |\n')
  fs.unlinkSync(path.join(home, '.codex/agents/executor.toml'))
  put('home/.codex/agents/private-role.toml', 'model = "private-model"\nmodel = "duplicate"\n')
  assert.equal(check(run(), 'models').status, 'unknown')
  fs.symlinkSync(path.join(home, '.agents/skills'), path.join(home, '.agents/skills/loop'), 'dir')
  run()
  assert.equal(run(['--unrecognized', secret], 2).status, 'error')
  assert.equal(run(['--profile', secret], 2).status, 'error')
  assert.equal(run(['--home', home], 2).status, 'error')
  assert.equal(run(['--manifest'], 2).status, 'error')
  assert.equal(run(['--tools-list', path.join(root, secret)], 0).checks.find(item => item.code === 'tool-project-context').status, 'unknown')
  // 输入内容不变证明诊断没有修复配置或写入侧车。
  assert.equal(fs.readFileSync(path.join(home, '.agents/skills/fishbone-skills/SKILL.md'), 'utf8'), skill)
  assert.ok(!fs.existsSync(path.join(home, '.agents/skills/fishbone-skills/.fishbone-skill.json')))
  console.log('PASS agent-doctor: isolated model/MCP/skill/snapshot/privacy fixtures')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
