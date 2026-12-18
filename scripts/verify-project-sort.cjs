/** 在内存中转译当前 TS 源码，验证项目栏三种排序与本地偏好读取。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const source = path.resolve(__dirname, '../src/renderer/project-sort.ts')
const compiled = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const moduleScope = { exports: {} }
new Function('exports', 'require', 'module', compiled)(moduleScope.exports, require, moduleScope)
const { PROJECT_SORT_STORAGE_KEY, loadProjectSort, saveProjectSort, sortProjects } = moduleScope.exports

function project(id, name, createdAt, updatedAt) {
  return { id, name, description: '', status: 'active', createdAt, updatedAt }
}

const projects = [
  project('a', '香蕉', '2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'),
  project('b', '项目 10', '2026-02-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  project('c', 'beta', '2026-03-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
  project('d', 'Alpha', '2025-12-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'),
  project('e', '苹果', '2026-03-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
  project('f', '项目 2', '2025-11-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
  project('g', '白桦', '2025-10-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z'),
]
const ids = sort => sortProjects(projects, sort, 'zh-CN').map((item) => item.id)

assert.deepEqual(ids('updated'), ['g', 'd', 'a', 'e', 'c', 'f', 'b'])
assert.deepEqual(ids('created'), ['e', 'c', 'b', 'a', 'd', 'f', 'g'])
assert.deepEqual(ids('name'), ['g', 'e', 'a', 'f', 'b', 'd', 'c'])
assert.deepEqual(projects.map((item) => item.id), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], '排序不修改输入数组')

const tied = [
  project('z', '同名', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  project('y', '同名', '2026-02-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
]
assert.deepEqual(sortProjects(tied, 'updated', 'zh-CN').map((item) => item.id), ['y', 'z'], '修改时间相同则较新创建在前')
assert.deepEqual(sortProjects(tied, 'name', 'zh-CN').map((item) => item.id), ['y', 'z'], '名称相同则较新创建在前')

const store = new Map()
global.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
}
assert.equal(loadProjectSort(), 'updated')
saveProjectSort('name')
assert.equal(store.get(PROJECT_SORT_STORAGE_KEY), 'name')
assert.equal(loadProjectSort(), 'name')
store.set(PROJECT_SORT_STORAGE_KEY, 'unknown')
assert.equal(loadProjectSort(), 'updated')
delete global.localStorage
assert.equal(loadProjectSort(), 'updated')
console.log('PASS project sort: updated, created, name (locale/numeric) and persisted preference')
