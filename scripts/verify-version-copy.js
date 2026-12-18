#!/usr/bin/env node
/* 版本级 App Store 文案（多语言版本新增内容）：来源哈希 / 语言列表 / 状态 / 超限 / 人工保护 / 清理 */
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const {
  buildVersionAppStoreCopyView,
  listVersionAppStoreCopyViews,
  listVersionAppStoreCopyTasks,
  saveVersionAppStoreCopy,
} = require('../dist/main/appstore-copy.js')
const {
  appStoreCopyChars,
  appStoreCopyEnabled,
  appStoreCopyOverallState,
  appStoreCopyTargetLocales,
  normalizeAppStoreSource,
} = require('../dist/shared/appstore-copy.js')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-appstore-copy-'))
const dbPath = path.join(tmp, 'copy.sqlite')
const app = new ProjectDatabase(dbPath)
assert.equal(app.kind, 'sqlite', '应为 sqlite 存储')

const project = app.createProject({ name: '文案测试项目', types: ['iOS', 'Web'] }, { seedSampleData: false })
const pid = project.id

/* ── 开关条件：只有版本 deviceTypes 含 iOS 才启用 ── */
assert.equal(appStoreCopyEnabled(['iOS']), true)
assert.equal(appStoreCopyEnabled(['Web']), false)
assert.equal(appStoreCopyEnabled(undefined), false)

const plain = app.createVersionContainer(pid, { version: '1.0.0', notes: '网页版说明', deviceTypes: ['Web'] })
assert.equal(buildVersionAppStoreCopyView(app, plain), null, '未勾 iOS 的版本没有 App Store 文案视图')

/* ── 没配置项目支持语言：兜底 en-US（兼容之前只有英文） ── */
assert.deepEqual(appStoreCopyTargetLocales(undefined), ['en-US'])
assert.deepEqual(appStoreCopyTargetLocales([]), ['en-US'])
assert.deepEqual(appStoreCopyTargetLocales(['zh-Hans', 'ja', 'en-US', 'ja']), ['ja', 'en-US'])
assert.deepEqual(appStoreCopyTargetLocales(['zh-Hans']), [], '只选了中文 → 没有译文语言')

/* ── 建版本：写入 notes → pending；空说明 → empty ── */
const v = app.createVersionContainer(pid, { version: '1.0.1', notes: '优化了导入体验', deviceTypes: ['iOS'] })
let view = buildVersionAppStoreCopyView(app, v)
assert.equal(view.enabled, true)
assert.equal(view.field, 'whatsNew')
assert.equal(view.limit, 4000)
assert.equal(view.sourceChars, appStoreCopyChars('优化了导入体验'))
assert.deepEqual(view.locales, ['en-US'], '未配置支持语言时兜底 en-US')
assert.equal(view.translations.length, 1)
assert.equal(view.translations[0].locale, 'en-US')
assert.equal(view.translations[0].state, 'pending')
assert.equal(view.translations[0].copy, null)
assert.equal(appStoreCopyOverallState(view), 'pending')

const empty = app.createVersionContainer(pid, { version: '1.0.2', notes: '', deviceTypes: ['iOS'] })
assert.equal(buildVersionAppStoreCopyView(app, empty).translations[0].state, 'empty')
assert.equal(listVersionAppStoreCopyTasks(app, pid).some((t) => t.versionId === empty.id), false, '空中文不排任务')

/* ── 项目支持语言 = 版本语言下拉/译文目标语言：zh-Hans + en-US + ja → 译文 en-US、ja ── */
app.updateProject(pid, { languages: ['zh-Hans', 'en-US', 'ja'] })
view = buildVersionAppStoreCopyView(app, v)
assert.deepEqual(view.locales, ['en-US', 'ja'])
assert.deepEqual(view.translations.map((item) => item.locale), ['en-US', 'ja'])
assert.deepEqual(view.translations.map((item) => item.state), ['pending', 'pending'])

const views = listVersionAppStoreCopyViews(app, pid)
assert.equal(views.length, 2, '只有两个 iOS 版本有视图')
assert.equal(views.some((row) => row.versionId === plain.id), false)
let tasks = listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id)
assert.deepEqual(tasks.map((item) => item.locale), ['en-US', 'ja'], '一个版本×语言一条任务')
assert.equal(tasks[0].auto, true)
assert.equal(tasks[0].sourceText, '优化了导入体验')

/* ── 交稿：哈希不符被拒；不支持的语言被拒；中文源不能当译文 ── */
assert.throws(() => saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: 'Improved import.', sourceHash: 'wrong' }), /中文内容已更新/)
assert.throws(() => saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'fr-FR', text: 'x', sourceHash: view.sourceHash }), /不在这个项目的支持语言里/)
assert.throws(() => saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'zh-Hans', text: 'x', sourceHash: view.sourceHash }), /中文原文/)

/* 只交英文 → 英文 ready，日文仍 pending → 聚合 partial */
const firstText = 'This update improves the import experience.'
let saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: firstText, sourceHash: view.sourceHash })
assert.equal(saved.translations.find((item) => item.locale === 'en-US').state, 'ready')
assert.equal(saved.translations.find((item) => item.locale === 'ja').state, 'pending')
assert.equal(appStoreCopyOverallState(saved), 'partial')
assert.equal(saved.translations.find((item) => item.locale === 'en-US').copy.text, firstText)
assert.equal(saved.translations.find((item) => item.locale === 'en-US').copy.origin, 'agent')
assert.equal(saved.translations.find((item) => item.locale === 'en-US').copy.chars, appStoreCopyChars(firstText))
tasks = listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id)
assert.deepEqual(tasks.map((item) => item.locale), ['ja'], '英文交完只剩日文任务')

/* 交日文 → 全部 ready，不再有任务 */
saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'ja', text: 'インポート体験を改善しました。', sourceHash: view.sourceHash })
assert.equal(appStoreCopyOverallState(saved), 'ready')
assert.equal(listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id).length, 0)

/* 同一源重复保存仍是 ready，不会产生第二份 */
saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: firstText, sourceHash: view.sourceHash })
assert.equal(app.listVersionCopies(v.id).length, 2, '两个语言各一行')

/* 超限拒绝 + 码点计数（emoji 算 1） */
assert.equal(appStoreCopyChars('a😀b'), 3)
assert.throws(() => saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: 'a'.repeat(4001), sourceHash: view.sourceHash }), /超过 4000 上限/)
assert.equal(appStoreCopyOverallState(buildVersionAppStoreCopyView(app, v)), 'ready', '超限被拒后旧译文不动')
assert.equal(normalizeAppStoreSource('  a\r\nb  '), 'a\nb')

/* ── 中文更新 → 所有语言 needs-update，auto 仍为 true（人工未改过） ── */
const changed = app.updateVersionContainer(v.id, { notes: '优化了导入与分享体验' })
view = buildVersionAppStoreCopyView(app, changed)
assert.deepEqual(view.translations.map((item) => item.state), ['needs-update', 'needs-update'])
assert.equal(view.translations[0].copy.text, firstText, '旧译文还在，界面标它过期')
tasks = listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id)
assert.equal(tasks.length, 2)
assert.equal(tasks[0].state, 'needs-update')
assert.equal(tasks[0].auto, true)
assert.throws(() => saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: 'stale write', sourceHash: 'old' }), /中文内容已更新/)

/* 只重交英文：英文 ready，日文仍 needs-update → 聚合 needs-update */
const second = 'This update improves importing and sharing.'
saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: second, sourceHash: view.sourceHash })
assert.equal(saved.translations.find((item) => item.locale === 'en-US').state, 'ready')
assert.equal(saved.translations.find((item) => item.locale === 'ja').state, 'needs-update')
assert.equal(appStoreCopyOverallState(saved), 'needs-update')

/* ── 人工改写：以后中文变了不自动覆盖（tasks.auto=false） ── */
saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'ja', text: '手で直した日本語。', sourceHash: view.sourceHash, edited: true })
assert.equal(saved.translations.find((item) => item.locale === 'ja').copy.origin, 'user')
const changed2 = app.updateVersionContainer(v.id, { notes: '优化了导入、分享和搜索体验' })
view = buildVersionAppStoreCopyView(app, changed2)
assert.deepEqual(view.translations.map((item) => item.state), ['needs-update', 'needs-update'])
tasks = listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id)
const jaTask = tasks.find((item) => item.locale === 'ja')
const enTask = tasks.find((item) => item.locale === 'en-US')
assert.equal(jaTask.auto, false, '人工改过的日文不自动覆盖')
assert.equal(jaTask.currentCopy.origin, 'user')
assert.equal(enTask.auto, true)
saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'en-US', text: 'Retranslated after the source change.', sourceHash: view.sourceHash })
assert.equal(saved.translations.find((item) => item.locale === 'en-US').state, 'ready')
saved = saveVersionAppStoreCopy(app, { versionId: v.id, locale: 'ja', text: '原文変更後の再翻訳。', sourceHash: view.sourceHash })
assert.equal(appStoreCopyOverallState(saved), 'ready')
assert.equal(listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id).length, 0)

/* ── 只选了中文：没有译文语言，不下发任务 ── */
app.updateProject(pid, { languages: ['zh-Hans'] })
view = buildVersionAppStoreCopyView(app, changed2)
assert.deepEqual(view.locales, [])
assert.deepEqual(view.translations, [])
assert.equal(listVersionAppStoreCopyTasks(app, pid).filter((item) => item.versionId === v.id).length, 0)

/* ── 删除版本：译文一起清掉，无孤儿 ── */
app.removeVersionContainer(v.id)
assert.equal(app.listVersionCopies(v.id).length, 0)

/* ── 重开数据库：旧库也自动建表、数据还在 ── */
app.updateProject(pid, { languages: ['zh-Hans', 'en-US'] })
const keep = app.createVersionContainer(pid, { version: '1.0.3', notes: '修复了崩溃问题', deviceTypes: ['iOS'] })
const keepView = buildVersionAppStoreCopyView(app, keep)
saveVersionAppStoreCopy(app, { versionId: keep.id, locale: 'en-US', text: 'Fixed a crash.', sourceHash: keepView.sourceHash })
const reopened = new ProjectDatabase(dbPath)
assert.equal(reopened.listVersionCopies(keep.id).length, 1, '重开后译文还在')
assert.equal(buildVersionAppStoreCopyView(reopened, reopened.getReleaseVersion(keep.id)).translations[0].state, 'ready')

/* ── 项目支持语言（languages 字段）持久化：新增列 / coalesce 更新 / 清空 ── */
reopened.updateProject(pid, { languages: ['zh-Hans', 'en-US'] })
assert.deepEqual(reopened.getProject(pid).languages, ['zh-Hans', 'en-US'])
reopened.updateProject(pid, { description: 'change other field' })
assert.deepEqual(reopened.getProject(pid).languages, ['zh-Hans', 'en-US'], '未传 languages 不改')
reopened.updateProject(pid, { languages: [] })
assert.deepEqual(reopened.getProject(pid).languages, [], '传 [] 可清空')
assert.deepEqual(buildVersionAppStoreCopyView(reopened, reopened.getReleaseVersion(keep.id)).locales, ['en-US'], '清空后回到兜底 en-US')

/* 内存回退路径同语义（含多语言） */
const mem = new ProjectDatabase(path.join(tmp, 'missing-dir', 'memory.sqlite'))
assert.equal(mem.kind, 'memory')
const mp = mem.createProject({ name: 'memory-langs', types: ['iOS'], languages: ['zh-Hans', 'en-US', 'ja'] }, { seedSampleData: false })
assert.deepEqual(mp.languages, ['zh-Hans', 'en-US', 'ja'])
const mv = mem.createVersionContainer(mp.id, { version: '2.0.0', notes: '中文原文', deviceTypes: ['iOS'] })
assert.deepEqual(buildVersionAppStoreCopyView(mem, mv).locales, ['en-US', 'ja'])
assert.equal(listVersionAppStoreCopyTasks(mem, mp.id).length, 2)
assert.equal(appStoreCopyOverallState(saveVersionAppStoreCopy(mem, { versionId: mv.id, locale: 'ja', text: '日本語', sourceHash: buildVersionAppStoreCopyView(mem, mv).sourceHash })), 'partial')
mem.updateProject(mp.id, { description: 'x' })
assert.deepEqual(mem.getProject(mp.id).languages, ['zh-Hans', 'en-US', 'ja'])
mem.updateProject(mp.id, { languages: ['ja'] })
assert.deepEqual(mem.getProject(mp.id).languages, ['ja'])

console.log('[verify-version-copy] ok')
