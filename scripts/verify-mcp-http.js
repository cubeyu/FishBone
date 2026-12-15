'use strict'

/* 本地 HTTP 端点端到端断言：node scripts/verify-mcp-http.js（需先 build） */
const assert = require('node:assert/strict')
const { CORE_TOOL_NAMES, MCP_TOOLS } = require('../dist/main/mcp/mcp-tools.js')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const electron = require('electron')

const appPath = path.resolve(__dirname, '..')
const token = 'fbk_verify-primary-token-0000000000'
const secondToken = 'fbk_verify-secondary-token-1111111111'
const coreToken = 'fbk_verify-core-token-2222222222'
const port = 47300 + (process.pid % 200)
const timeout = 20_000

function waitForEndpoint(child) {
  return new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`端点未在 ${timeout}ms 内启动：\n${stderr.slice(-2000)}`)), timeout)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      const matched = /\[mcp\] HTTP 端点已启动 (\S+)/.exec(stderr)
      if (matched) {
        clearTimeout(timer)
        resolve({ url: matched[1], stderr: () => stderr })
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`进程提前退出（${code}）：\n${stderr.slice(-2000)}`))
    })
  })
}

async function main() {
  await fs.access(path.join(appPath, 'dist/main/main.js'))
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'fishbone-mcp-http-'))
  const customStorage = path.join(profile, '自定义项目存储')
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ defaultProjectDir: customStorage }))
  await fs.writeFile(path.join(profile, 'mcp.json'), JSON.stringify({
    enabled: true,
    allowWrite: false,
    http: {
      enabled: true,
      port,
      keys: [
        // 没有 profile 的是旧配置：必须按 full 处理，升级不能悄悄收走已接入的工具
        { id: 'k_primary', name: '主客户端', token, createdAt: '2026-12-02T00:00:00.000Z', lastUsedAt: null },
        { id: 'k_second', name: '第二客户端', token: secondToken, allowWrite: false, createdAt: '2026-12-02T00:00:00.000Z', lastUsedAt: null },
        { id: 'k_core', name: '核心档客户端', token: coreToken, profile: 'core', createdAt: '2026-12-02T00:00:00.000Z', lastUsedAt: null },
      ],
    },
  }), { mode: 0o600 })

  const env = { ...process.env, FISHBONE_USER_DATA: profile }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [appPath, `--user-data-dir=${profile}`, '--mcp-http'], { env, cwd: appPath, stdio: ['ignore', 'pipe', 'pipe'] })
  let client
  try {
    const { url } = await waitForEndpoint(child)
    assert.equal(url, `http://127.0.0.1:${port}/mcp`)

    // 未带令牌 / 令牌错误都必须 401，且不泄露任何项目数据
    const anonymous = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(anonymous.status, 401)
    const wrongToken = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{}' })
    assert.equal(wrongToken.status, 401)
    // 无状态模式只接受 POST
    const wrongMethod = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(wrongMethod.status, 405)
    // 非本机 Origin 一律拒绝（挡 DNS 重绑定与浏览器跨站调用）
    const forgedOrigin = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: 'http://evil.example' },
      body: '{}',
    })
    assert.equal(forgedOrigin.status, 403)
    // 超大请求体直接 413，不进内存
    const oversized = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ padding: 'x'.repeat(2 * 1024 * 1024 + 64) }),
    })
    assert.equal(oversized.status, 413)

    const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } })
    client = new Client({ name: 'fishbone-http-verification', version: '1.0.0' })
    await client.connect(transport, { timeout })

    // 第二条凭证同样能通过鉴权：多客户端共用端点、各自可追溯
    const second = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${secondToken}` } } })
    const secondClient = new Client({ name: 'fishbone-http-verification-2', version: '1.0.0' })
    await secondClient.connect(second, { timeout })
    const secondTools = await secondClient.listTools({}, { timeout })

    const { tools } = await client.listTools({}, { timeout })
    const listedNames = tools.map((tool) => tool.name).sort()
    assert.deepEqual(secondTools.tools.map((tool) => tool.name).sort(), listedNames, '第二条凭证应看到同一套工具')
    assert.deepEqual(listedNames, MCP_TOOLS.map(tool => tool.name).sort(), '端点必须暴露完整工具清单')
    for (const name of ['search_knowledge', 'knowledge_index_status', 'outline_document', 'get_skill_manifest', 'get_proposal_status']) assert.ok(listedNames.includes(name))
    assert.ok(tools.every((tool) => tool.description?.trim()), '每个工具都要有描述')

    // 核心档：tools/list 只给高频工具，档位外调用要返回明确出口而不是「未知工具」
    const coreTransport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${coreToken}` } } })
    const coreClient = new Client({ name: 'fishbone-http-verification-core', version: '1.0.0' })
    await coreClient.connect(coreTransport, { timeout })
    const coreTools = (await coreClient.listTools({}, { timeout })).tools.map((tool) => tool.name).sort()
    assert.deepEqual(coreTools, [...CORE_TOOL_NAMES].sort(), '核心档只暴露 CORE_TOOL_NAMES')
    assert.ok(coreTools.includes('get_project_context'))
    assert.ok(!coreTools.includes('batch_update_tasks'))
    assert.equal(tools.find(tool => tool.name === 'batch_update_tasks').annotations.readOnlyHint, false)
    assert.equal(tools.find(tool => tool.name === 'get_project_context').annotations.readOnlyHint, true)
    const blocked = await coreClient.callTool({ name: 'create_document', arguments: {} }, undefined, { timeout })
    assert.equal(blocked.isError, true, '档位外工具应被拒绝')
    assert.match(blocked.content[0].text, /不在当前凭证的「核心」档/, '拒绝理由要说清怎么切档')
    const coreGuide = await coreClient.callTool({ name: 'get_task_field_guide', arguments: {} }, undefined, { timeout })
    assert.notEqual(coreGuide.isError, true, '核心档内工具照常可用')

    // Sequential requests should release their slots and never exhaust the 32-request limit.
    for (let i = 0; i < 40; i++) {
      const projects = await client.callTool({ name: 'list_projects', arguments: {} }, undefined, { timeout })
      assert.notEqual(projects.isError, true)
      assert.deepEqual(projects.structuredContent ?? JSON.parse(projects.content[0].text), [])
    }

    const rules = await client.callTool({ name: 'get_organization_rules', arguments: {} }, undefined, { timeout })
    assert.notEqual(rules.isError, true, '没有项目时仍能读取通用组织规则')
    const guide = await client.callTool({ name: 'get_document_guide', arguments: { type: 'api' } }, undefined, { timeout })
    const text = guide.content.filter((item) => item.type === 'text').map((item) => item.text).join('\n')
    /* 接口规范已改成「OpenAPI 存结构，Markdown 只写约定」：结构不再手抄成 Markdown 表格 */
    assert.match(text, /接口约定/)
    assert.match(text, /OpenAPI 存结构/)
    assert.doesNotMatch(text, /接口详情/)
    /* 分组：一个业务模块一个组，操作名写 summary，不再默认两层 tag */
    assert.match(text, /一个业务模块一个组/)
    assert.match(text, /tag 只写业务模块名/)

    /* 数据库规范：跨平台分文件 vs 同平台多库合并的界线，以及表/字段说明要求 */
    const dbGuide = await client.callTool({ name: 'get_document_guide', arguments: { type: 'database' } }, undefined, { timeout })
    const dbText = dbGuide.content.filter((item) => item.type === 'text').map((item) => item.text).join('\n')
    assert.match(dbText, /一个文件还是多个文件/)
    assert.match(dbText, /一个项目一个/)
    assert.match(dbText, /竞品/)
    assert.doesNotMatch(dbText, /一个平台一个/)
    assert.match(dbText, /表的简介要一眼看懂/)
    assert.match(dbText, /字段说明要能直接用/)
    /* 字段里存 JSON 的结构写法 + 外键靠 note 的 → 表.列（键列无 FK 徽标） */
    assert.match(dbText, /字段里存 JSON/)
    assert.match(dbText, /外键与字段映射/)
    assert.match(dbText, /没有 FK 徽标/)

    const input = { name: 'HTTP 建档', category: '建档回归', types: ['SDK'] }
    const createProject = (args) => client.callTool({ name: 'create_project', arguments: args }, undefined, { timeout })
    const rejected = await createProject(input)
    assert.equal(rejected.isError, true, '只读模式不可创建项目或目录')
    assert.match(rejected.content[0].text, /只读模式/)
    await assert.rejects(fs.stat(customStorage), { code: 'ENOENT' })
    const configPath = path.join(profile, 'mcp.json')
    const config = JSON.parse(await fs.readFile(configPath, 'utf8'))
    await fs.writeFile(configPath, JSON.stringify({ ...config, allowWrite: true }))

    // 全局允许并不意味着每个客户端都能写；只读凭证仍应可读、可查回执。
    for (const [name, args] of [['create_project', input], ['propose_capture', { kind: 'bug', title: '拒绝入队', summary: '只读' }]]) {
      const denied = await secondClient.callTool({ name, arguments: args }, undefined, { timeout })
      assert.equal(denied.isError, true)
      assert.match(denied.content[0].text, /凭证.*只读/)
    }
    await assert.rejects(fs.stat(customStorage), { code: 'ENOENT' })
    assert.notEqual((await secondClient.callTool({ name: 'list_projects', arguments: {} }, undefined, { timeout })).isError, true)

    const created = await createProject(input)
    assert.notEqual(created.isError, true, created.content[0].text)
    const project = JSON.parse(created.content[0].text)
    assert.equal(project.directory, path.join(customStorage, input.name), '省略 directory 时采用客户端默认存储目录')
    // 真实 HTTP 每次请求创建独立 server，预览必须能跨请求复核，不能通过换凭证提交。
    const callJson = async (peer, name, args) => {
      const reply = await peer.callTool({ name, arguments: args }, undefined, { timeout })
      assert.notEqual(reply.isError, true, reply.content[0].text)
      return JSON.parse(reply.content[0].text)
    }
    const task = await callJson(client, 'create_task', { project: project.id, kind: 'bug', title: '跨请求验证', status: 'open' })
    const batch = { project: project.id, items: [{ id: task.id, status: 'in_progress', expectedStatus: 'open' }] }
    const plan = await callJson(client, 'batch_update_tasks', batch)
    assert.ok(plan.previewToken)
    const commit = { ...batch, mode: 'commit', previewToken: plan.previewToken }
    assert.ok((await callJson(secondClient, 'batch_update_tasks', batch)).previewToken)
    assert.match((await secondClient.callTool({ name: 'batch_update_tasks', arguments: commit })).content[0].text, /只读/)
    assert.match((await coreClient.callTool({ name: 'batch_update_tasks', arguments: batch })).content[0].text, /核心/)
    assert.equal((await callJson(coreClient, 'get_project_context', { project: project.name })).bugs.byStatus.open, 1)
    assert.equal((await callJson(client, 'batch_update_tasks', commit)).updatedCount, 1)
    assert.equal((await callJson(coreClient, 'get_project_context', { project: project.id })).bugs.byStatus.in_progress, 1)
    assert.equal((await client.callTool({ name: 'batch_update_tasks', arguments: commit })).isError, true)
    assert.equal((await client.callTool({ name: 'get_project_context', arguments: {} })).isError, true)
    await secondClient.close()
    await coreClient.close()
    const manifestPath = path.join(project.directory, '.fishbone', 'project.json')
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    assert.equal(manifest.id, project.id)
    assert.equal(manifest.name, input.name)
    assert.deepEqual(manifest.types, input.types)
    assert.equal(manifest.app, 'FishBone')
    await assert.rejects(fs.stat(path.join(project.directory, '知识库')), { code: 'ENOENT' })
    const duplicate = await createProject(input)
    assert.equal(duplicate.isError, true, '同名默认目录不可被另一项目采用')
    assert.deepEqual(JSON.parse(await fs.readFile(manifestPath, 'utf8')), manifest)

    const occupied = path.join(customStorage, '外部文件夹')
    await fs.mkdir(occupied)
    await fs.writeFile(path.join(occupied, 'keep.md'), 'existing')
    const occupiedResult = await createProject({ name: '外部文件夹' })
    assert.equal(occupiedResult.isError, true, '默认建档不会自动接管已有文件夹')
    assert.deepEqual(await fs.readdir(occupied), ['keep.md'])

    const explicit = path.join(profile, '指定存储目录')
    await fs.mkdir(explicit)
    const explicitResult = await createProject({ name: '显式指定目录', directory: explicit })
    assert.notEqual(explicitResult.isError, true, explicitResult.content[0].text)
    assert.equal(JSON.parse(explicitResult.content[0].text).directory, explicit)
    const listed = await client.callTool({ name: 'list_projects', arguments: {} }, undefined, { timeout })
    assert.equal(JSON.parse(listed.content[0].text).length, 2, '失败的目录操作不应留下项目记录')
    console.log('MCP default project storage verified: current setting, manifest, occupied folder and explicit directory')

    /* ── 项目资料：update_project 写入 / 空值忽略 / 整体替换 / 清空，list_projects 读回 ── */
    const metaWrite = await client.callTool({ name: 'update_project', arguments: { project: '显式指定目录', meta: { 官网: 'https://example.com', 'Bundle ID': 'com.x.y', 包名: '' } } }, undefined, { timeout })
    assert.notEqual(metaWrite.isError, true, metaWrite.content[0].text)
    const metaWriteBody = JSON.parse(metaWrite.content[0].text)
    assert.equal(metaWriteBody.meta['Bundle ID'], 'com.x.y')
    assert.equal('包名' in metaWriteBody.meta, false, '空值键应被忽略')
    const metaBad = await client.callTool({ name: 'update_project', arguments: { project: '显式指定目录', meta: 'not-an-object' } }, undefined, { timeout })
    assert.equal(metaBad.isError, true, 'meta 不是对象应被拒绝')
    const metaReplace = await client.callTool({ name: 'update_project', arguments: { project: '显式指定目录', meta: { 仓库: 'https://github.com/x/y' } } }, undefined, { timeout })
    assert.equal(JSON.parse(metaReplace.content[0].text).meta['官网'], undefined, 'meta 是整体替换，不是逐键合并')
    const metaListed = await client.callTool({ name: 'list_projects', arguments: {} }, undefined, { timeout })
    assert.equal(JSON.parse(metaListed.content[0].text).find((p) => p.name === '显式指定目录').meta['仓库'], 'https://github.com/x/y')
    const metaClear = await client.callTool({ name: 'update_project', arguments: { project: '显式指定目录', meta: {} } }, undefined, { timeout })
    assert.equal(JSON.parse(metaClear.content[0].text).meta, null, '传 {} 应清空')
    console.log('MCP project meta verified: write, ignore empty values, replace, clear, list round-trip')

    await client.close()
    client = undefined
    console.log(`MCP HTTP verified: bearer auth, 405 for non-POST, ${tools.length} tools（核心档 ${CORE_TOOL_NAMES.length} 个）, stateless requests over ${url}`)
  } finally {
    if (client) await client.close().catch(() => undefined)
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
    assert.equal(path.dirname(profile), path.resolve(os.tmpdir()))
    assert.ok(path.basename(profile).startsWith('fishbone-mcp-http-'))
    await fs.rm(profile, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
