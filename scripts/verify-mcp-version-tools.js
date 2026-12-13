/* Run after TypeScript compilation: ELECTRON_RUN_AS_NODE=1 electron scripts/verify-mcp-version-tools.js */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { versionTools, VERSION_GUIDE_SUMMARY } = require('../dist/main/mcp/mcp-versions.js')
const { MCP_TOOLS } = require('../dist/main/mcp/mcp-tools.js')

function verify(db) {
  db.resetAll()
  const project = db.createProject({ name: '发布工具项目', types: ['iOS', 'Web'] })
  const other = db.createProject({ name: '独立项目' })
  const tools = new Map(versionTools.map((tool) => [tool.name, tool]))
  const call = (name, args = {}) => tools.get(name).run(db, { project: project.id, ...args })
  for (const name of ['list_versions', 'get_version', 'list_version_scope', 'generate_version_changelog']) {
    assert.equal(tools.get(name).write, false)
  }
  for (const tool of versionTools) assert.equal(tool.group, 'versions')

  /* 版本要挂条目才算数：建版本 / 发版 / 改状态的描述都要给出「先查再挂」的路径，
   * 否则 Agent 会发出空版本，之后没人知道这版改了什么 */
  const desc = (name) => MCP_TOOLS.find((tool) => tool.name === name).description
  for (const name of ['create_version', 'add_version_build']) {
    assert.match(desc(name), /list_tasks/, `${name} 应提示先查待关联条目`)
    assert.match(desc(name), /link_build_items/, `${name} 应提示用 link_build_items 挂条目`)
  }
  assert.match(VERSION_GUIDE_SUMMARY, /版本要挂条目/, 'MCP instructions 应含挂条目规则')
  assert.match(VERSION_GUIDE_SUMMARY, /list_tasks/, 'MCP instructions 应给出查条目的工具')

  const initialVersions = call('list_versions').versions.length
  const version = call('create_version', { project: project.name, version: 'v4.2.0', plannedAt: '2026-12-10', channelType: ' App Store ', deviceTypes: ['iOS', 'Web'] })
  const next = call('create_version', { version: '4.3.0' })
  const foreignVersion = call('create_version', { project: other.id, version: '4.2.0' })
  assert.equal(version.version, '4.2.0')
  assert.equal(version.status, 'planning')
  assert.ok(version.createdAt, 'create_version 应返回模型字段 createdAt')
  assert.equal(call('list_versions').versions.length, initialVersions + 2)
  /* 重复版本号：报错必须说清「复用哪个」，否则 Agent 会换个号再建一次 */
  assert.throws(() => call('create_version', { version: '4.2.0' }), /已有版本 v4\.2\.0/)
  assert.throws(() => call('create_version', { version: '4.2.0' }), /link_build_items/)
  assert.throws(() => call('create_version', { version: '4.2.0' }), /不要换版本号新建/)
  assert.equal(call('list_versions').versions.length, initialVersions + 2, '重复创建不应产生新版本')
  /* 建版本时就能带说明，免得建完再补一次 update（减少「建了又建」的诱惑） */
  const notesVersion = call('create_version', { version: '4.4.0', notes: '一句话概述\n\n### 新增\n\n- 建版本即带说明' })
  assert.equal(notesVersion.notes, '一句话概述\n\n### 新增\n\n- 建版本即带说明')
  assert.throws(() => call('get_version', { versionId: foreignVersion.id }), /找不到版本/)
  assert.throws(() => call('update_version', { versionId: foreignVersion.id, notes: '越界' }), /找不到版本/)

  assert.equal(version.channelType, 'App Store')
  assert.equal(next.channelType, undefined)
  assert.equal(call('update_version', { versionId: next.id, channelType: '官网直装' }).channelType, '官网直装')
  assert.equal(call('update_version', { versionId: next.id, channelType: '' }).channelType, undefined)
  const build = call('add_version_build', { versionId: version.id, kind: 'beta', channelType: 'TestFlight', deviceTypes: ['iOS'] })
  assert.equal(build.channelType, 'TestFlight')
  assert.deepEqual(version.deviceTypes, ['iOS', 'Web'])
  assert.deepEqual(build.deviceTypes, ['iOS'])
  assert.throws(() => call('update_version', { versionId: version.id, deviceTypes: ['SDK'] }), /当前项目/)
  assert.throws(() => call('update_version_build', { buildId: build.id, deviceTypes: ['SDK'] }), /当前项目/)
  assert.deepEqual(call('update_version', { versionId: version.id, deviceTypes: ['Web', 'iOS', 'Web'] }).deviceTypes, ['Web', 'iOS'])
  assert.equal(call('update_version_build', { buildId: build.id, deviceTypes: [] }).deviceTypes, undefined)
  /* 兼容旧参数：单值 deviceType 仍可用 */
  assert.deepEqual(call('update_version_build', { buildId: build.id, deviceType: 'iOS' }).deviceTypes, ['iOS'])
  assert.equal(call('update_version_build', { buildId: build.id, channelType: '内部分发' }).channelType, '内部分发')
  assert.equal(call('get_version', { versionId: version.id }).builds[0].channelType, '内部分发')
  assert.equal(call('update_version_build', { buildId: build.id, channelType: '' }).channelType, undefined)
  const inherited = call('add_version_build', { versionId: next.id, kind: 'internal', channelType: '忽略独立渠道', deviceTypes: ['iOS'] })
  assert.equal(inherited.channelType, undefined)
  assert.equal(inherited.deviceTypes, undefined)
  call('update_version', { versionId: next.id, channelType: '官网直装', deviceTypes: ['Web', 'iOS'] })
  const inheritedDetails = call('get_version', { versionId: next.id }).builds.find(({ id }) => id === inherited.id)
  assert.equal(inheritedDetails.channelType, '官网直装')
  assert.deepEqual(inheritedDetails.deviceTypes, ['Web', 'iOS'])
  assert.deepEqual(call('update_version_build', { buildId: inherited.id, deviceTypes: ['iOS'] }).deviceTypes, ['Web', 'iOS'])
  const nextBuild = call('add_version_build', { versionId: next.id, kind: 'beta', buildNumber: '7' })
  const foreignBuild = call('add_version_build', { project: other.id, versionId: foreignVersion.id, kind: 'production', releasedAt: '2026-12-01' })
  /* 正式包带设备类型而容器没选时，add_version_build 应补齐空缺容器（2026-12-13 用户报的「正式版本没选设备类型」）：列表/筛选/内测继承都以容器为准 */
  const prodSync = call('create_version', { version: '4.5.0' })
  call('add_version_build', { versionId: prodSync.id, kind: 'production', releasedAt: '2026-12-13', channelType: 'GitHub Releases', deviceTypes: ['iOS', 'Web'] })
  const synced = call('get_version', { versionId: prodSync.id })
  assert.deepEqual(synced.deviceTypes, ['iOS', 'Web'], '正式包的设备类型应补齐空缺容器')
  assert.equal(synced.status, 'released')
  const prodKeep = call('create_version', { version: '4.6.0', deviceTypes: ['Web'] })
  call('add_version_build', { versionId: prodKeep.id, kind: 'production', deviceTypes: ['iOS', 'Web'] })
  assert.deepEqual(call('get_version', { versionId: prodKeep.id }).deviceTypes, ['Web'], '容器已有设备类型时不覆盖')
  call('delete_version', { versionId: prodSync.id })
  call('delete_version', { versionId: prodKeep.id })
  assert.equal(build.buildNumber, '1')
  assert.equal(typeof build.buildNumber, 'string', 'Build 号应统一为字符串')
  assert.ok(build.createdAt)
  assert.equal(call('get_version', { versionId: version.id }).status, 'testing')
  assert.equal(call('get_version', { project: other.id, versionId: foreignVersion.id }).releaseAt, '2026-12-01')
  assert.equal(call('update_version_build', { buildId: build.id, notes: '测试包更新', status: 'testing' }).notes, '测试包更新')
  assert.throws(() => call('delete_version_build', { buildId: foreignBuild.id }), /找不到发布记录/)
  assert.throws(() => call('list_version_scope', { versionId: version.id, buildId: nextBuild.id }), /不属于指定版本/)

  /* 列表固定按版本号排序（不再有可编辑的排序位次与 reorder 工具） */
  assert.equal(tools.has('reorder_versions'), false, 'reorder_versions 已随排序位次一起移除')
  /* 4.4.0 是后面单独建的（验证创建时带 notes），排序基准取前三 */
  const byVersion = [notesVersion.id, next.id, version.id]
  assert.deepEqual(call('list_versions').versions.slice(0, 3).map(({ id }) => id), byVersion, 'list_versions 默认按版本号从大到小')
  assert.deepEqual(call('list_versions', { sort: 'version' }).versions.slice(0, 3).map(({ id }) => id), byVersion, 'sort=version 与默认一致')

  /* 测试包换归属正式版：update_version_build 支持 versionId（Build 号按目标版本判重） */
  const movedBuild = call('update_version_build', { buildId: nextBuild.id, versionId: version.id })
  assert.equal(movedBuild.versionId, version.id, '测试包可换到另一个正式版')
  assert.equal(call('get_version', { versionId: version.id }).builds.some(({ id }) => id === nextBuild.id), true)
  assert.throws(() => call('update_version_build', { buildId: build.id, versionId: next.id }), /已有 Build/, '目标版本 Build 号冲突时应拒绝')
  assert.throws(() => call('update_version_build', { buildId: foreignBuild.id, versionId: version.id }), /找不到发布记录/)
  call('update_version_build', { buildId: nextBuild.id, versionId: next.id })
  assert.equal(call('get_version', { versionId: next.id }).builds.some(({ id }) => id === nextBuild.id), true, '可再移回原版本')

  const requirement = db.createRequirement(project.id, { title: '新增选项' })
  const improvement = db.createRequirement(project.id, { title: '性能优化', category: '性能' })
  const bug = db.createBug(project.id, { title: '修复闪退' })
  const foreignBug = db.createBug(other.id, { title: '其他项目缺陷' })
  const req = () => db.listRequirements(project.id).find((row) => row.id === requirement.id)
  const bugRow = () => db.listBugs(project.id).find((row) => row.id === bug.id)

  // 验证工具层与桌面数据库入口均拒绝跨项目批量操作且不会部分写入。
  assert.throws(() => call('link_build_items', { buildId: build.id, requirementIds: [requirement.id], bugIds: [foreignBug.id] }), /找不到BUG/)
  assert.throws(() => call('link_build_items', { buildId: build.id }), /至少提供一个/)
  assert.throws(() => db.linkBuildItems({ buildId: build.id, requirementIds: [requirement.id], bugIds: [foreignBug.id] }), /不能跨项目/)
  assert.equal(req().buildId ?? null, null)
  assert.throws(() => db.transferVersionItems({ targetVersionId: version.id, requirementIds: [requirement.id], bugIds: [foreignBug.id] }), /不能跨项目/)
  assert.equal(req().versionId ?? null, null)

  call('link_build_items', { buildId: build.id, requirementIds: [requirement.id, requirement.id, improvement.id], bugIds: [bug.id] })
  assert.equal(req().version, '4.2.0')
  assert.equal(bugRow().version, '4.2.0')
  const scope = call('list_version_scope', { versionId: version.id, buildId: build.id })
  assert.equal(scope.requirements.length, 2)
  assert.equal(scope.bugs.length, 1)
  const versionDetails = call('get_version', { versionId: version.id })
  assert.equal(versionDetails.requirementCount, 2)
  assert.equal(versionDetails.bugCount, 1)
  assert.equal(versionDetails.notes ?? null, null)
  const draft = call('generate_version_changelog', { versionId: version.id })
  assert.deepEqual(draft.added, ['新增选项'])
  assert.deepEqual(draft.improved, ['性能优化'])
  assert.deepEqual(draft.fixed, ['修复闪退'])
  assert.equal(draft.notes, '新增\n- 新增选项\n\n优化\n- 性能优化\n\n修复\n- 修复闪退')
  assert.equal(call('get_version', { versionId: version.id }).notes ?? null, null, '生成草稿不应保存')
  const released = call('update_version', { versionId: version.id, notes: draft.notes, status: 'released' })
  assert.equal(released.notes, draft.notes)
  assert.ok(released.updatedAt, 'update_version 应返回模型字段 updatedAt')
  /* 只推状态不传时间：自动补当前时间（桌面端「标记已发布」同款行为） */
  const autoReleaseAt = call('get_version', { versionId: version.id }).releaseAt
  assert.ok(autoReleaseAt, '标 released 时应自动填 releaseAt')
  /* 已有发布时间：再改状态或改别的字段都不能覆盖它 */
  assert.equal(call('update_version', { versionId: version.id, status: 'released' }).releaseAt, autoReleaseAt, '重复标记已发布不应改写发布时间')
  assert.equal(call('update_version', { versionId: version.id, downloadUrl: 'https://example.com/app' }).releaseAt || autoReleaseAt, autoReleaseAt, '改其他字段不应动发布时间')
  /* 补历史发布时间：显式传才生效（回填旧版本用） */
  assert.equal(call('update_version', { versionId: version.id, status: 'released', releaseAt: '2026-11-20' }).releaseAt, '2026-11-20', '显式传 releaseAt 应能回填历史时间')
  assert.equal(call('update_version', { versionId: version.id, status: 'released', releaseAt: autoReleaseAt }).releaseAt, autoReleaseAt)
  assert.throws(() => call('create_version', { version: '4.9.0', plannedAt: '2026-02-30' }), /有效的 ISO 8601/)
  assert.throws(() => call('update_version_build', { buildId: build.id, releasedAt: 'tomorrow' }), /有效的 ISO 8601/)
  assert.equal(call('get_version', { versionId: version.id }).plannedAt, '2026-12-10')
  const versionIds = (filter) => call('list_versions', filter).versions.map(({ id }) => id)
  assert.deepEqual(versionIds({ tab: 'released', query: '修复闪退' }), [version.id])
  assert.ok(!versionIds({ tab: 'open' }).includes(version.id))
  assert.deepEqual(versionIds({ status: 'testing', query: 'v4.3' }), [next.id])
  assert.deepEqual(versionIds({ requirementId: requirement.id, bugId: bug.id }), [version.id])
  assert.deepEqual(versionIds({ bugId: foreignBug.id }), [])
  for (const sort of ['created_asc', 'created_desc']) {
    const dates = call('list_versions', { sort }).versions.map(({ createdAt }) => createdAt)
    const expected = [...dates].sort()
    if (sort === 'created_desc') expected.reverse()
    assert.deepEqual(dates, expected)
  }

  call('transfer_version_items', { targetVersionId: version.id, requirementIds: [requirement.id] })
  assert.equal(req().buildId, build.id)
  assert.throws(() => call('transfer_version_items', { targetVersionId: foreignVersion.id, requirementIds: [requirement.id] }), /找不到版本/)
  call('transfer_version_items', { targetVersionId: next.id, requirementIds: [requirement.id] })
  assert.equal(req().versionId, next.id)
  assert.equal(req().version, '4.3.0')
  assert.equal(req().buildId ?? null, null, '结转应清除不属于目标版本的发布记录')
  call('link_build_items', { buildId: nextBuild.id, requirementIds: [requirement.id] })
  call('transfer_version_items', { targetVersionId: null, requirementIds: [requirement.id] })
  assert.equal(req().versionId ?? null, null)
  assert.equal(req().buildId ?? null, null)
  call('link_build_items', { buildId: null, bugIds: [bug.id] })
  assert.equal(bugRow().version ?? null, null)
  assert.equal(bugRow().buildId ?? null, null)

  call('link_build_items', { buildId: nextBuild.id, requirementIds: [requirement.id] })
  call('delete_version_build', { buildId: nextBuild.id })
  assert.equal(req().buildId ?? null, null)
  assert.equal(req().versionId, next.id, '删除发布记录保留版本范围')
  call('link_build_items', { buildId: build.id, requirementIds: [requirement.id], bugIds: [bug.id] })
  call('delete_version', { versionId: version.id })
  assert.equal(req().versionId ?? null, null)
  assert.equal(req().buildId ?? null, null)
  assert.equal(bugRow().buildId ?? null, null)
  assert.throws(() => call('get_version', { versionId: version.id }), /找不到版本/)
  assert.throws(() => call('update_version_build', { buildId: build.id, notes: '已删除' }), /找不到发布记录/)
  /* 删掉 4.2.0 后剩 4.3.0 与 4.4.0 */
  assert.equal(call('list_versions').versions.length, initialVersions + 2)
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-version-tools-'))
try {
  const sqlite = new ProjectDatabase(path.join(temporary, 'state.sqlite'))
  assert.equal(sqlite.kind, 'sqlite')
  verify(sqlite)
  const fallback = new ProjectDatabase(path.join(temporary, 'state.sqlite', 'unavailable.sqlite'))
  assert.equal(fallback.kind, 'memory')
  verify(fallback)
  console.log('MCP version/build/scope/notes parity passed with SQLite and in-memory fallback')
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
