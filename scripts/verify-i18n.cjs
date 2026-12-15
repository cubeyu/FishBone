/** 用临时配置与内存桥验证语言，不连接真实窗口、项目或网络。构建后运行。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
// Vite 会清理 dist/renderer，直接在隔离的测试进程转译当前 TypeScript 源码。
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => {
  assert.ok(filename.startsWith(path.resolve(__dirname, '../src') + path.sep))
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
}
const { resolveLocale, formatMessage } = require('../src/shared/i18n/locale')
const { AppSettings } = require('../src/main/app-settings')

/** 三平台共用一套偏好；Linux 明确的消息语言先于系统候选。 */
for (const [env, expected] of [
  [{ LC_ALL: 'C', LANG: 'zh_CN.UTF-8', LANGUAGE: 'zh' }, 'en'],
  [{ LANG: 'C.UTF-8' }, 'en'], [{ LANG: 'POSIX' }, 'en'],
  [{ LC_MESSAGES: 'zh_TW.UTF-8', LANG: 'en_US' }, 'zh-CN'],
  [{ LANGUAGE: 'zh-Hant-HK:en' }, 'zh-CN'], [{ LANG: 'ZH_cn@abc' }, 'zh-CN'],
  [{ LANG: 'zhxyz' }, 'en'], [{ LANG: 'de_DE' }, 'en'], [{}, 'zh-CN'],
]) {
  assert.equal(resolveLocale('system', 'linux', env, 'zh'), expected)
  assert.equal(resolveLocale('en', 'linux', env, 'zh'), 'en')
  assert.equal(resolveLocale('zh-CN', 'linux', env, 'en'), 'zh-CN')
}
for (const platform of ['darwin', 'win32']) {
  assert.equal(resolveLocale('system', platform, { LANG: 'C' }, 'zh-Hant'), 'zh-CN')
  assert.equal(resolveLocale('system', platform, { LANG: 'zh' }, 'fr'), 'en')
  assert.equal(resolveLocale('system', platform, {}, ''), 'en')
}
assert.equal(formatMessage('Hello {name}: {count}', { name: '$&{count}', count: 0 }), 'Hello $&{count}: 0')

/** 模拟写入失败与旧配置升级，确认不会写坏其他设置。 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-language-'))
try {
  const file = path.join(root, 'settings.json')
  assert.equal(new AppSettings(root).language(), 'system')
  fs.writeFileSync(file, JSON.stringify({ language: 'fr', captureAutoConfirm: false, other: 7 }))
  const settings = new AppSettings(root)
  assert.equal(settings.language(), 'system')
  settings.setLanguage('en')
  assert.equal(new AppSettings(root).language(), 'en')
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { language: 'en', captureAutoConfirm: false, other: 7 })
  fs.mkdirSync(`${file}.tmp`)
  assert.throws(() => settings.setLanguage('zh-CN'))
  assert.equal(settings.language(), 'en')
  assert.equal(new AppSettings(root).language(), 'en')
} finally { fs.rmSync(root, { force: true, recursive: true }) }

/** 模拟订阅晚到和多次切换，验证已创建的词表不捕获旧语言。 */
let notify
global.window = { fishboneLanguage: {
  onChange(callback) { notify = callback; return () => {} },
  read() { return { preference: 'system', locale: 'en', revision: 0 } },
} }
const { messages, getLocale, deviceLabel, enumLabel, subscribeLocale } = require('../src/renderer/i18n')
const t = messages({ saved: ['已保存 {name}', 'Saved {name}'] })
assert.equal(t('saved', { name: '原文' }), 'Saved 原文')
assert.equal(deviceLabel('安卓 APP'), 'Android app')
assert.equal(enumLabel('done', '已完成'), 'Done')
assert.equal(deviceLabel('未知类型'), '未知类型')
let count = 0
const off = subscribeLocale(() => { count++ })
notify({ preference: 'zh-CN', locale: 'zh-CN', revision: 2 })
notify({ preference: 'en', locale: 'en', revision: 1 })
assert.equal(getLocale(), 'zh-CN')
assert.equal(t('saved', { name: 'test' }), '已保存 test')
off()
notify({ preference: 'en', locale: 'en', revision: 3 })
assert.equal(count, 1)

/** 用本地日历构造跨月数据，语种只影响星期、周汇总标题，不影响计数。 */
const { buildTrendSeries } = require('../src/renderer/trendSeries')
const { versionError } = require('../src/renderer/messages/versions')
const today = new Date(2026, 2, 1, 12)
const lastMonth = new Date(2026, 1, 28, 12)
const input = { series: { req: [lastMonth.toISOString(), today.toISOString(), today.toISOString(), 'invalid', undefined] }, now: +today }
const daily = buildTrendSeries({ ...input, windowDays: 7 })
const weekly = buildTrendSeries({ ...input, windowDays: 90 })
assert.deepEqual(daily.spark7.req.slice(-3), [0, 1, 2])
assert.deepEqual(daily.trend.slice(-2).map(row => [row.label, row.weekday]), [['2/28', 'Sat'], ['3/1', 'Sun']])
assert.equal(weekly.trend.at(-1).weekday, 'Week total')
assert.equal(weekly.trend.at(-1).req, 3)
const conflict = "Error invoking remote method 'versions:create': Error: 该项目已有版本 v1.2.3（versionId=abc），直接复用它：追加说明用 update_version"
assert.equal(versionError(conflict, 'createFailed'), 'Version v1.2.3 already exists. Edit the existing version instead.')
assert.match(versionError('版本号格式应为三段数字，例如 0.2.0（可带 v 前缀）', 'createFailed'), /three numbers/)
assert.equal(versionError('目标版本 v1.2.3已有 Build $&{count}，请改用其他序号', 'saveFailed'), 'Build $&{count} already exists in v1.2.3. Choose another build number.')
assert.equal(versionError('SQLite: 原始错误', 'saveFailed'), 'SQLite: 原始错误')
notify({ preference: 'zh-CN', locale: 'zh-CN', revision: 4 })
assert.equal(versionError(conflict, 'createFailed'), '版本 v1.2.3 已存在，请编辑已有版本。')
for (const [windowDays, reference, heading] of [[7, daily, '周日'], [90, weekly, '当周合计']]) {
  const localized = buildTrendSeries({ ...input, windowDays })
  assert.equal(localized.trend.at(-1).weekday, heading)
  assert.deepEqual(localized.spark7, reference.spark7)
  const buckets = result => result.trend.map(({ key, req }) => [key, req])
  assert.deepEqual(buckets(localized), buckets(reference))
}
console.log('i18n: locale selection, settings rollback, stale snapshots, messages, version errors and calendar buckets passed')
