#!/usr/bin/env node
/* 版本两层模型冒烟（无锁定约束版）：
   v1 旧库 → 迁移 → 容器/发布记录 CRUD → 无状态限制的自由编辑 → 迁移备份 */
const assert = require('node:assert')
const Database = require('../node_modules/better-sqlite3')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')

const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const dbPath = join(fs.mkdtempSync(join(tmpdir(), 'fishbone-ver-smoke-')), 'legacy.sqlite')

// ── 1. 造一个 v1 形状的旧库 ──
const legacy = new Database(dbPath)
legacy.exec(`
  CREATE TABLE db_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon TEXT, status TEXT NOT NULL DEFAULT 'active', createTime TEXT NOT NULL, updateTime TEXT NOT NULL);
  CREATE TABLE db_requirements (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, title TEXT NOT NULL, priority TEXT, status TEXT, versionId TEXT, version TEXT, createTime TEXT NOT NULL, updateTime TEXT NOT NULL);
  CREATE TABLE db_bugs (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, title TEXT NOT NULL, severity TEXT, status TEXT, versionId TEXT, version TEXT, createTime TEXT NOT NULL, updateTime TEXT NOT NULL);
  CREATE TABLE db_versions (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, version TEXT NOT NULL, channel TEXT NOT NULL, status TEXT NOT NULL, releaseAt TEXT, notes TEXT, createTime TEXT NOT NULL, updateTime TEXT NOT NULL);
`)
const now = new Date().toISOString()
const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString()
legacy.prepare('INSERT INTO db_projects VALUES (?,?,?,?,?,?,?)').run('p1', '漂亮书', '', null, 'active', now, now)
legacy.prepare('INSERT INTO db_versions VALUES (?,?,?,?,?,?,?,?,?)').run('v1old', 'p1', 'v0.1.0', 'test', '已发布', weekAgo, '首个内测', now, now)
legacy.prepare('INSERT INTO db_versions VALUES (?,?,?,?,?,?,?,?,?)').run('v2old', 'p1', 'v0.2.0', 'production', 'draft', null, '生产版计划', now, now)
legacy.prepare('INSERT INTO db_requirements VALUES (?,?,?,?,?,?,?,?,?)').run('r1', 'p1', '需求溯源', 'P1', 'backlog', 'v2old', 'v0.2.0', now, now)
legacy.prepare('INSERT INTO db_requirements VALUES (?,?,?,?,?,?,?,?,?)').run('r3', 'p1', '旧中文状态需求', 'P2', '待处理', null, null, now, now)
legacy.prepare('INSERT INTO db_bugs VALUES (?,?,?,?,?,?,?,?,?)').run('b1', 'p1', '列表不刷新', 'major', 'resolved', 'missing-id', 'v0.1.0', now, now)
legacy.prepare('INSERT INTO db_bugs VALUES (?,?,?,?,?,?,?,?,?)').run('b2', 'p1', '旧中文状态BUG', 'minor', '待修复', null, null, now, now)
legacy.close()

// ── 2. 打开（触发迁移 + 备份） ──
const app = new ProjectDatabase(dbPath)
console.log('[smoke] storage =', app.kind)

const versions = app.listVersions('p1')
assert.equal(app.kind, 'sqlite', '应为 sqlite')
assert.equal(versions.length, 2, `迁移后应有 2 个容器，实际 ${versions.length}`)
const v1 = versions.find(v => v.version === '0.1.0')
const v2 = versions.find(v => v.version === '0.2.0')
assert(v1 && v2, '容器版本号应为 0.1.0 / 0.2.0（去 v 前缀）')
assert.equal(v1.status, 'released', 'v0.1.0 → released')
assert.equal(v1.builds.length, 1, 'v0.1.0 应生成 1 条发布记录')
assert.equal(v1.builds[0].kind, 'internal', 'test 通道 → internal')
assert.equal(v1.channelType, undefined, '旧版本未填写分发渠道')
assert.equal(v1.builds[0].channelType, undefined, '旧测试包未填写分发渠道')
assert.equal(app.updateVersionContainer(v1.id, { channelType: 'App Store' }).channelType, 'App Store')
assert.equal(app.updateVersionBuild(v1.builds[0].id, { channelType: 'TestFlight' }).channelType, 'App Store', '旧内测记录沿用正式版本渠道')
assert.equal(v2.status, 'planning', 'draft → planning')
assert.equal(v2.builds.length, 0, '无发布痕迹的草稿不生成发布记录')
assert.equal(require('node:fs').existsSync(dbPath + '.bak-migrate-v2'), true, '应生成迁移备份')
assert(v1.updatedAt, '容器应带 updatedAt（列名映射）')

// 需求重映射：r1 指向 v2old（= 新 v2 容器）；b1 按文本回退到 v1
const reqs = app.listRequirements('p1')
const bugs = app.listBugs('p1')
assert.equal(reqs[0].versionId, v2.id, 'r1 应重映射到合并后的容器')
assert.equal(bugs[0].versionId, v1.id, 'b1 应按 version 文本回退匹配到 v0.1.0')
const statusOf = (list, idValue) => list.find((item) => item.id === idValue)?.status
assert.equal(statusOf(app.listRequirements('p1'), 'r1'), 'inbox', '旧枚举 backlog → inbox')
assert.equal(statusOf(app.listRequirements('p1'), 'r3'), 'planned', '中文 待处理 → planned')
assert.equal(statusOf(app.listBugs('p1'), 'b1'), 'pending_verify', '旧枚举 resolved(BUG) → pending_verify')
assert.equal(statusOf(app.listBugs('p1'), 'b2'), 'open', '中文 待修复 → open')

// ── 3. CRUD ──
/** 以冲突的版本 ID 及库内记录为准，不依赖面向用户的具体措辞。 */
function assertVersionConflict(version, existingId) {
  const before = app.listVersions('p1')
  assert.throws(() => app.createVersionContainer('p1', { version }),
    error => error.message.includes(`versionId=${existingId}）`), '重复版本应指明已有的版本 ID')
  assert.deepStrictEqual(app.listVersions('p1'), before, '拒绝重复版本后原版本与发布记录均应保持不变')
}
assertVersionConflict('v0.1.0', v1.id)
const v3 = app.createVersionContainer('p1', { version: '0.3.0', plannedAt: '2026-12-20' })
assert.equal(v3.status, 'planning')
app.addVersionBuild({ versionId: v3.id, kind: 'internal', notes: 'b1' })
let v3b = app.listVersions('p1').find(v => v.id === v3.id)
assert.equal(v3b.status, 'testing', '首条内测 → testing')

// ── 3.5 列表固定按版本号排序（没有可编辑的排序位次）+ 测试包换归属正式版 ──
assert.deepEqual(app.listVersions('p1').map(v => v.version), ['0.3.0', '0.2.0', '0.1.0'], '列表按版本号从大到小')
const v4 = app.createVersionContainer('p1', { version: '0.1.5' })
assert.deepEqual(app.listVersions('p1').map(v => v.version), ['0.3.0', '0.2.0', '0.1.5', '0.1.0'], '新建版本按版本号自动落位，不依赖排序字段')
app.updateVersionContainer(v4.id, { version: '0.4.0' })
assert.deepEqual(app.listVersions('p1').map(v => v.version), ['0.4.0', '0.3.0', '0.2.0', '0.1.0'], '改版本号后按新版本号重排')
app.removeVersionContainer(v4.id)
app.updateVersionContainer(v3.id, { version: '0.3.0' })

const movable = app.addVersionBuild({ versionId: v3.id, kind: 'internal', buildNumber: 'mv-1' })
app.linkBuildItems({ buildId: movable.id, requirementIds: ['r3'], bugIds: [] })
const movedBuild = app.updateVersionBuild(movable.id, { versionId: v1.id })
assert.equal(movedBuild.versionId, v1.id, '测试包可换到另一个正式版')
assert.equal(app.listVersions('p1').find(v => v.id === v3.id).builds.some(b => b.id === movable.id), false, '原版本不再包含该测试包')
assert.equal(app.listVersions('p1').find(v => v.id === v1.id).builds.some(b => b.id === movable.id), true, '目标版本包含该测试包')
assert.equal(app.listRequirements('p1').find(r => r.id === 'r3').versionId, v1.id, '挂在测试包上的需求跟着换正式版')

// ── 4. 无锁定：类型/Build/发布时间自由修正，已发布版本也可改 ──
const b1 = app.addVersionBuild({ versionId: v3.id, kind: 'internal' })
const edited = app.updateVersionBuild(b1.id, { kind: 'beta', buildNumber: '5', releasedAt: '2026-12-01T00:00:00.000Z' })
assert.equal(edited.kind, 'beta', '内测可改为公测')
assert.equal(edited.buildNumber, '5', 'Build 号可修正（统一为字符串）')
assert.throws(() => app.updateVersionBuild(b1.id, { buildNumber: '   ' }), /不能为空/, 'Build 号不能为空')
const b2 = app.addVersionBuild({ versionId: v3.id, kind: 'internal' })
assert.throws(() => app.updateVersionBuild(b1.id, { buildNumber: b2.buildNumber }), /序号/, 'Build 号不可重复')

// 正式包仍自动置 released，但一切字段照改不误
app.addVersionBuild({ versionId: v3.id, kind: 'production' })
v3b = app.listVersions('p1').find(v => v.id === v3.id)
assert.equal(v3b.status, 'released', '正式包 → released')
app.updateVersionContainer(v3.id, { status: 'testing', version: '0.3.1' })
v3b = app.listVersions('p1').find(v => v.id === v3.id)
assert.equal(v3b.status, 'testing', '状态可自由回改（无锁定）')
assert.equal(v3b.version, '0.3.1', '已发布容器版本号也可改')
app.updateVersionBuild(b1.id, { kind: 'production' })
assert.throws(() => app.updateVersionBuild(b1.id, { versionId: v1.id }), /正式包/, '正式包不能换版本')
// 唯一性仍保留
assertVersionConflict('0.3.1', v3.id)

// ── 5. 自由结转与级联删除 ──
app.transferVersionItems({ requirementIds: ['r1'], bugIds: [], targetVersionId: v2.id })
assert.equal(app.listRequirements('p1')[0].versionId, v2.id, '结转生效')
const changelog = app.generateVersionChangelog(v2.id)
assert.equal(changelog.added.length, 1, 'changelog added')

// 删除有关联项的容器：关联项退回未分配池，包记录级联删除
app.removeVersionContainer(v2.id)
assert.equal(app.listVersions('p1').some(v => v.id === v2.id), false, '容器已删除')
assert.equal(app.listRequirements('p1')[0].versionId ?? null, null, 'r1 退回未分配池')

// ── 6. sortOrder 字段已退休：老库升级时删列，列表顺序不受影响 ──
const beforeDeleteOrder = app.listVersions('p1').map(v => v.version)
const tableColumns = new Database(dbPath).prepare('PRAGMA table_info(db_versions)').all().map((col) => col.name)
assert.equal(tableColumns.includes('sortOrder'), false, '老库升级后 db_versions 不再有 sortOrder 列')
const reopened = new ProjectDatabase(dbPath)
assert.deepEqual(reopened.listVersions('p1').map(v => v.version), beforeDeleteOrder, '删列后顺序仍按版本号，不变')

console.log('[smoke] ALL PASS ✓')
