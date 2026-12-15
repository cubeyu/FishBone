/* 内置技能资源：--source 验证资源源码；--integration-source 在内存转译完整服务，无需 build。 */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')

/** 同一进程复用源码模块，保持服务运行时配置与类身份一致。 */
const sourceModules = new Map()

/** 仅在内存转译指定源码及其相对依赖并返回导出；不生成 dist。 */
function loadSource(relative) {
  const Module = require('node:module')
  const ts = require('typescript')
  const filename = path.resolve(__dirname, '..', relative)
  if (sourceModules.has(filename)) return sourceModules.get(filename).exports
  const source = require('node:fs').readFileSync(filename, 'utf8')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  sourceModules.set(filename, loaded)
  loaded.require = (name) => {
    if (name.startsWith('.')) {
      const dependency = path.resolve(path.dirname(filename), name)
      const sourceFile = [dependency, `${dependency}.ts`, `${dependency}.tsx`, path.join(dependency, 'index.ts')]
        .find((file) => /\.tsx?$/.test(file) && require('node:fs').existsSync(file))
      if (sourceFile) return loadSource(sourceFile)
    }
    return Module.prototype.require.call(loaded, name)
  }
  loaded._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }, fileName: filename }).outputText, filename)
  return loaded.exports
}

/** 从源码验证资源分发与拒绝路径；临时目录模拟打包资源，不接触用户数据。 */
async function verifySourceResources() {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js')
  const { registerSkillResources } = loadSource('src/main/mcp/mcp-skills.ts')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fishbone-resource-source-'))
  const server = new Server({ name: 'skills-source', version: '1' }, { capabilities: { resources: {} } })
  const client = new Client({ name: 'skills-source-test', version: '1' })
  try {
    const packageInfo = require('../package.json')
    assert.ok(packageInfo.build.extraResources.some(({ from, to, filter }) => from === 'skills' && to === 'skills' && !filter),
      '打包配置完整分发 skills 目录，包含 references 与 manifest')
    await fs.cp(path.resolve(__dirname, '../skills'), root, { recursive: true })
    await fs.mkdir(path.join(root, 'fishbone-skills/references'), { recursive: true })
    await fs.writeFile(path.join(root, 'fishbone-skills/references/private.md'), '不得暴露')
    await fs.writeFile(path.join(root, 'secret.md'), '不得读取')
    registerSkillResources(server, root)
    const [left, right] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(right), client.connect(left)])
    const { resources } = await client.listResources()
    const entry = 'fishbone://skills/fishbone-skills'
    const text = await fs.readFile(path.join(root, 'fishbone-skills/SKILL.md'), 'utf8')
    assert.match(text, /^version: [1-9]\d*$/m)
    assert.ok(text.length < 4500, '入口只保留简明路由')
    for (const tool of ['get_skill_manifest', 'propose_close', 'get_proposal_status', 'add_attachment']) {
      assert.ok(text.includes(tool), `核心入口说明包含 ${tool}`)
    }
    assert.match(text, /核心档不支持 remove_attachment/)
    assert.match(text, /明确登记与提议二选一/)
    assert.match(text, /已知当前 App 和技能版本时不用反复自检/)
    assert.match(text, /侧车存在且指纹匹配/)
    assert.equal((await client.readResource({ uri: entry })).contents[0].text, text, '旧入口 URI 保持兼容')
    assert.equal(resources.find(({ uri }) => uri === entry)._meta.sha256,
      createHash('sha256').update(text).digest('hex'), '入口指纹仍只计算 SKILL.md')
    const references = resources.filter(({ uri }) => uri.startsWith(`${entry}/references/`))
    assert.equal(references.length, 6, '只列出六个显式白名单专题')
    for (const reference of references) {
      const result = await client.readResource({ uri: reference.uri })
      assert.equal(result.contents[0].text,
        await fs.readFile(path.join(root, 'fishbone-skills/references', reference.uri.split('/').pop()), 'utf8'))
      assert.equal(reference.mimeType, 'text/markdown')
      assert.ok(text.includes(reference.uri), '独立入口给出每个专题完整 MCP URI')
      assert.equal(reference._meta.sha256, createHash('sha256').update(result.contents[0].text).digest('hex'))
    }
    const tasks = (await client.readResource({ uri: `${entry}/references/tasks.md` })).contents[0].text
    for (const field of ['proposalId', 'pending', 'approved', 'dismissed', 'failed', 'taskId', 'kind', 'title', 'taskStatus']) {
      assert.ok(tasks.includes(field), `提议协议覆盖 ${field}`)
    }
    for (const suffix of ['references/private.md', 'references/../SKILL.md', 'references/%2e%2e/secret.md',
      'references/connection.md?x=1', 'references/connection.md/extra', '../secret.md']) {
      assert.deepEqual((await client.readResource({ uri: `${entry}/${suffix}` })).contents, [], suffix)
    }
    // 白名单文件若被替换成指向目录外的链接，也不能作为资源读取。
    await fs.unlink(path.join(root, 'fishbone-skills/references/connection.md'))
    await fs.symlink(path.join(root, 'secret.md'), path.join(root, 'fishbone-skills/references/connection.md'))
    assert.deepEqual((await client.readResource({ uri: `${entry}/references/connection.md` })).contents, [])
    assert.ok(!(await client.listResources()).resources.some(({ uri }) => uri.endsWith('/connection.md')))
    // 没有本地专题仍可安装入口；服务端缺少专题时返回空，不报文件系统异常。
    await fs.rm(path.join(root, 'fishbone-skills/references'), { recursive: true })
    assert.deepEqual((await client.readResource({ uri: `${entry}/references/tasks.md` })).contents, [])
    assert.equal((await client.readResource({ uri: entry })).contents[0].text, text)
    // 在隔离副本验证专题改动也会触发清单漂移，同时入口指纹不变。
    const fixture = path.join(root, 'manifest-fixture')
    await fs.mkdir(path.join(fixture, 'scripts'), { recursive: true })
    await fs.copyFile(path.join(__dirname, 'gen-skills-manifest.mjs'), path.join(fixture, 'scripts/gen-skills-manifest.mjs'))
    await fs.cp(path.resolve(__dirname, '../skills'), path.join(fixture, 'skills'), { recursive: true })
    const { spawnSync } = require('node:child_process')
    const runManifest = (...args) => spawnSync(process.execPath, [path.join(fixture, 'scripts/gen-skills-manifest.mjs'), ...args], { encoding: 'utf8' })
    assert.equal(runManifest('--check').status, 0)
    await fs.appendFile(path.join(fixture, 'skills/fishbone-skills/references/tasks.md'), '\n验证专题漂移\n')
    const drift = runManifest('--check')
    assert.equal(drift.status, 1)
    assert.match(drift.stderr, /专题指纹与 manifest 不一致/)
    assert.equal(runManifest().status, 0)
    assert.equal(runManifest('--check').status, 0)
    const regenerated = JSON.parse(await fs.readFile(path.join(fixture, 'skills/manifest.json'), 'utf8'))
    assert.equal(regenerated.skills.find(({ name }) => name === 'fishbone-skills').sha256,
      createHash('sha256').update(text).digest('hex'), '专题改动不改变入口侧车的指纹语义')
    console.log('source skills resources verified: 6 references, legacy URI/hash, whitelist and symlink boundaries')
  } finally {
    await client.close()
    await server.close()
    await fs.rm(root, { recursive: true, force: true })
  }
}

async function main() {
  // 可选源码模式保留原集成断言，同时避免使用或生成 dist。
  const loadMain = (relative) => process.argv.includes('--integration-source')
    ? loadSource(`src/main/${relative}.ts`) : require(`../dist/main/${relative}.js`)
  const { ProjectDatabase } = loadMain('db/project-database')
  const { VaultService } = loadMain('vault/vault-service')
  const { VaultPermissionService } = loadMain('vault/vault-permissions')
  const { createFishboneMcpServer, setMcpRuntime } = loadMain('mcp/mcp-server')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fishbone-skills-resources-'))
  const skillsDir = path.join(root, 'skills')
  await fs.mkdir(path.join(skillsDir, 'demo-skill'), { recursive: true })
  await fs.writeFile(path.join(skillsDir, 'demo-skill', 'SKILL.md'), [
    '---',
    'name: demo-skill',
    'description: 演示技能，用来验证 resources 暴露',
    '---',
    '',
    '# Demo',
    '',
    '正文内容 marker-42',
    '',
  ].join('\n'))
  const bundledSkill = path.join(__dirname, '../skills/fishbone-skills/SKILL.md')
  await fs.mkdir(path.join(skillsDir, 'fishbone-skills'))
  await fs.copyFile(bundledSkill, path.join(skillsDir, 'fishbone-skills', 'SKILL.md'))
  /* 版本号以文件 frontmatter 为准：断言不写死，技能改版时不用改测试 */
  const bundledText = await fs.readFile(bundledSkill, 'utf8')
  const bundledVersion = Number(/^version:\s*(\d+)$/m.exec(bundledText)?.[1])
  assert.ok(Number.isInteger(bundledVersion) && bundledVersion >= 1, '内置技能必须在 frontmatter 声明 version')
  const bundledSha = createHash('sha256').update(bundledText, 'utf8').digest('hex')
  // 只有目录没有 SKILL.md 的应被忽略
  await fs.mkdir(path.join(skillsDir, 'empty-dir'), { recursive: true })
  await fs.writeFile(path.join(root, 'mcp.json'), JSON.stringify({ enabled: true, allowWrite: false }), { mode: 0o600 })
  setMcpRuntime({ version: 'verify', userDataDir: root, exit: (code) => process.exit(code) })

  const db = new ProjectDatabase(path.join(root, 'fishbone.sqlite'))
  const server = createFishboneMcpServer(db, new VaultService(db), new VaultPermissionService(db), { skillsDir })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'skills-resources-verification', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

  const instructions = client.getInstructions()
  assert.match(instructions, /登记需求或 BUG 用 create_task/)
  assert.match(instructions, /整理开发进度、列出需求模块或汇总时，应只读查询/)
  // 版本自检：instructions 首行给出 App 版本与本机内置技能版本
  assert.match(instructions, /当前 FishBone verify/)
  assert.ok(instructions.includes(`fishbone-skills@v${bundledVersion}`), 'instructions 带内置技能版本')
  assert.match(instructions, /仅当侧车存在且指纹匹配时，才可用 fishbone:\/\/skills\/<name> 覆盖本地副本/)
  const { tools } = await client.listTools()
  assert.match(tools.find(({ name }) => name === 'create_task').description, /写入需求/)
  assert.match(tools.find(({ name }) => name === 'create_document').description, /用户要求保存为知识库文档/)

  const listed = await client.listResources({}, { timeout: 10_000 })
  assert.deepEqual(listed.resources.map(({ uri }) => uri).sort(), [
    'fishbone://skills/demo-skill', 'fishbone://skills/fishbone-skills',
  ], '只有带 SKILL.md 的目录才是技能')
  assert.match(listed.resources.find(({ uri }) => uri.endsWith('/demo-skill')).description, /演示技能/, '描述取自 frontmatter')

  // 资源带版本与内容指纹：安装副本据此判断落后或被人改过
  const fishboneResource = listed.resources.find(({ uri }) => uri.endsWith('/fishbone-skills'))
  assert.ok(fishboneResource.description.startsWith(`v${bundledVersion} · `), '描述前缀是版本号')
  assert.equal(fishboneResource._meta.version, bundledVersion)
  assert.equal(fishboneResource._meta.sha256, bundledSha, 'sha256 与磁盘上的 SKILL.md 一致')
  assert.equal(listed.resources.find(({ uri }) => uri.endsWith('/demo-skill'))._meta.version, 0, '没写 version 的历史技能记为 0')

  // get_skill_manifest：技能自检的入口，返回版本、指纹与侧车写法
  const manifestResult = await client.callTool({ name: 'get_skill_manifest', arguments: {} })
  assert.ok(!manifestResult.isError, 'get_skill_manifest 应成功')
  const manifest = JSON.parse(manifestResult.content[0].text)
  assert.equal(manifest.appVersion, 'verify')
  const listedSkill = manifest.skills.find(({ name }) => name === 'fishbone-skills')
  assert.equal(listedSkill.version, bundledVersion)
  assert.equal(listedSkill.sha256, bundledSha)
  assert.equal(manifest.sidecar.fileName, '.fishbone-skill.json')
  assert.deepEqual(manifest.sidecar.required, ['skill', 'version', 'sha256', 'installedAt', 'appVersion'])
  assert.match(manifest.refresh, /fishbone:\/\/skills\//, '刷新指引里写明资源地址')

  const bundled = await client.readResource({ uri: 'fishbone://skills/fishbone-skills' })
  assert.equal(bundled.contents[0].text, await fs.readFile(bundledSkill, 'utf8'))
  assert.match(bundled.contents[0].text, /需求模块全部列出来[^\n]*只读查询/)
  assert.match(bundled.contents[0].text, /写入需求[^\n]*create_task（kind=requirement）/)

  const read = await client.readResource({ uri: 'fishbone://skills/demo-skill' }, { timeout: 10_000 })
  assert.match(read.contents[0].text, /marker-42/, '应返回 SKILL.md 全文')

  const missing = await client.readResource({ uri: 'fishbone://skills/not-exist' }, { timeout: 10_000 })
  assert.deepEqual(missing.contents, [], '不存在的技能返回空内容')

  // 核心档也能发现版本与查询回执，但不得暴露附件删除能力。
  const coreServer = createFishboneMcpServer(db, new VaultService(db), new VaultPermissionService(db), { skillsDir, toolProfile: 'core' })
  const coreClient = new Client({ name: 'core-skills-verification', version: '1' })
  const [coreLeft, coreRight] = InMemoryTransport.createLinkedPair()
  try {
    await Promise.all([coreServer.connect(coreRight), coreClient.connect(coreLeft)])
    const coreTools = (await coreClient.listTools()).tools.map(({ name }) => name)
    // 核心档数量与完整清单都要一致，只检查几个新增工具无法发现文案漂移。
    const documented = bundledText.split('\n').find(line => line.startsWith('核心档共 '))
    assert.ok(documented?.includes(`**${coreTools.length} 个**`))
    assert.deepEqual([...documented.matchAll(/`([a-z_]+)`/g)].map(match => match[1]).sort(), coreTools.sort())
    for (const name of ['get_skill_manifest', 'propose_close', 'get_proposal_status', 'add_attachment']) assert.ok(coreTools.includes(name), name)
    assert.ok(!coreTools.includes('remove_attachment'))
    assert.ok(!(await coreClient.callTool({ name: 'get_skill_manifest', arguments: {} })).isError)
  } finally {
    await coreClient.close()
    await coreServer.close()
  }

  await client.close()
  await server.close()
  db.close?.()
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
  await fs.rm(root, { recursive: true, force: true })
  console.log('skills resources verified: list from bundled dir, read full markdown, unknown uri returns empty')
}

module.exports = { loadSource }
if (require.main === module) (process.argv.includes('--source') ? verifySourceResources() : main()).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
