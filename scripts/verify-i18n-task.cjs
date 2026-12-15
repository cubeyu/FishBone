/** 任务国际化回归：源码在内存转译，模拟语言切换，不读取 dist 或写入业务数据。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
/** 当前测试语言；翻译桩遵循宿主提供的公开 API。 */
let locale = 'zh-CN'
/** 仅组件事件测试启用的 Hook 容器；保留槽位以模拟同一组件语言切换。 */
let activeHarness = null
const testReact = new Proxy(React, { get(target, key) { return activeHarness?.hooks[key] ?? target[key] } })
const root = path.resolve(__dirname, '../src/renderer')
const cache = new Map()
/** 内存加载源码模块，保留模块缓存以验证切语言不会固化译文。 */
function load(relative) {
  const filename = path.resolve(root, relative)
  if (cache.has(filename)) return cache.get(filename).exports
  const module = { exports: {} }
  cache.set(filename, module)
  const source = fs.readFileSync(filename, 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText
  const localRequire = (name) => {
    if (name === 'react') return testReact
    if (name.endsWith('.css')) return {}
    if (name.endsWith('/knowledge/FileFormatIcon')) return { FileFormatIcon: () => null }
    if (name.endsWith('/i18n')) return {
      getLocale: () => locale,
      messages: (table) => (key, params = {}) => {
        assert.ok(table[key], `缺少词条 ${key}`)
        return table[key][locale === 'zh-CN' ? 0 : 1].replace(/\{(\w+)\}/g, (_, key) => String(params[key]))
      },
      deviceLabel: (value) => locale === 'en' && value === 'Mac 桌面端' ? 'Mac desktop' : value,
      enumLabel: (value, label) => locale === 'en' ? ({ 收集箱: 'Inbox', 紧急: 'Urgent', 一般: 'Major' }[label] ?? label) : label,
    }
    if (name.endsWith('/use-locale')) return { useLocale: () => locale }
    if (name.endsWith('/versions/VersionPanel')) return { VERSION_STATUS_LABELS: {} }
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(filename), name)
      const target = [base + '.ts', base + '.tsx'].find(fs.existsSync)
      if (target) return load(path.relative(root, target))
    }
    return require(name)
  }
  new Function('require', 'module', 'exports', js)(localRequire, module, module.exports)
  return module.exports
}
/** 基础词条及导出常量在同一个模块实例中切换语言。 */
const { taskT, taskSourceLabel } = load('messages/tasks.ts')
assert.equal(taskT('save'), '保存')
locale = 'en'
assert.equal(taskT('save'), 'Save')
assert.equal(taskT('attachmentSkipped', { name: '用户原文.png' }), '“用户原文.png” is not an image or video and was skipped')
assert.equal(taskSourceLabel('邮件'), 'Email')
assert.equal(taskSourceLabel('自定义来源'), '自定义来源')
const { ConfirmDeleteButton } = load('components/common/ui.tsx')
assert.match(renderToStaticMarkup(React.createElement(ConfirmDeleteButton, { resetKey: '1', onConfirm() {} })), /Delete project/)
const { CODE_SERIES, TREND_RANGES, relativeTime } = load('components/common/git-stats.ts')
assert.equal(CODE_SERIES[0].label, 'Commits')
assert.equal(TREND_RANGES[1].label, '7 days')
assert.match(relativeTime(Date.now() - 120000), /2 minutes ago/)
locale = 'zh-CN'
assert.equal(CODE_SERIES[0].label, '提交')
assert.equal(TREND_RANGES[1].label, '7 天')
const editor = load('components/tasks/TaskEditor.tsx')
const enums = load('../shared/task-enums.ts')
assert.equal(editor.REQUIREMENT_STATUS, enums.REQUIREMENT_STATUS_OPTIONS)
assert.equal(editor.BUG_STATUS, enums.BUG_STATUS_OPTIONS)
const ui = fs.readFileSync(path.join(root, 'components/common/ui.tsx'), 'utf8')
assert.match(ui, /value: 'linked'/)
assert.match(ui, /value: 'unlinked'/)
assert.doesNotMatch(ui, /inspFilter === '有关联灵感'/)
assert.match(ui, /taskRankLabel/)
const editorSource = fs.readFileSync(path.join(root, 'components/tasks/TaskEditor.tsx'), 'utf8')
assert.match(editorSource, /projectTypes: types/)
assert.match(editorSource, /紧急: 'P0', 高: 'P1', 中: 'P2', 低: 'P3'/)
const meta = load('components/tasks/taskMeta.ts')
assert.equal(meta.DEFAULT_TASK_META.reqCategories[0], '新功能')
assert.ok(meta.DEFAULT_TASK_META.tags.includes('用户反馈'))
/** 对实际分页纯函数验证重要程度顺序、中文别名及关联筛选语义。 */
const { pageTaskRows } = load('../shared/task-page.ts')
const rankedRows = ['低', 'P0', '高', '中'].map((priority, index) => ({ id: String(index), title: priority, priority }))
const pageQuery = { kind: 'requirements', sortKey: 'priority', sortDir: 'desc', limit: 30, offset: 0 }
for (const language of ['zh-CN', 'en']) {
  locale = language
  assert.deepEqual(pageTaskRows(rankedRows, pageQuery).rows.map((row) => row.priority), ['P0', '高', '中', '低'])
  assert.deepEqual(pageTaskRows(rankedRows, { ...pageQuery, inspiration: 'linked' }, { inspirationCountOf: (id) => id === '0' ? 1 : 0 }).rows.map((row) => row.id), ['0'])
  assert.equal(pageTaskRows(rankedRows, { ...pageQuery, inspiration: 'unlinked' }, { inspirationCountOf: (id) => id === '0' ? 1 : 0 }).total, 3)
}
locale = 'zh-CN'
/** 最小 Hook 容器只执行本地组件逻辑，不挂载 DOM、不执行网络副作用。 */
function harness(component, props) {
  const slots = []
  let cursor = 0
  const hooks = {
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
    },
    useRef(initial) { const [ref] = hooks.useState(() => ({ current: initial })); return ref },
    useContext(context) { return context._currentValue },
    useEffect() {},
    useMemo(factory, deps) {
      const index = cursor++
      if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) slots[index] = { deps, value: factory() }
      return slots[index].value
    },
  }
  /** 返回渲染入口并暴露测试槽位，用于注入已经加载的业务数据。 */
  const render = () => {
    cursor = 0
    activeHarness = { hooks }
    try { return component(props) } finally { activeHarness = null }
  }
  render.slots = slots
  return render
}
/** 遍历组件返回的元素树，保留子组件 props 以直接断言交互契约。 */
function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements)
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...elements(tree.props?.children)]
}
global.localStorage = { getItem: () => null }
global.window = { desktopApi: {} }
let submitted
const renderEditor = harness(editor.TaskEditor, {
  open: true, kind: 'requirements', meta: meta.DEFAULT_TASK_META, onMetaChange() {},
  row: { id: 'r1', projectId: 'p1', title: '用户标题', description: '用户原文', priority: '高', category: '自定义分类', source: '邮件', status: 'inbox', projectTypes: ['Mac 桌面端'] },
  versions: [], busy: false, onClose() {}, onSubmit(input) { submitted = input },
})
let nodes = elements(renderEditor())
const titleInput = nodes.find((node) => node.type === 'input' && node.props.value === '用户标题')
titleInput.props.onChange({ target: { value: '未保存标题' } })
locale = 'en'
nodes = elements(renderEditor())
assert.ok(nodes.some((node) => node.type === 'input' && node.props.value === '未保存标题'))
assert.ok(nodes.some((node) => node.type === 'textarea' && node.props.value === '用户原文'))
assert.ok(nodes.some((node) => node.props?.title === 'Mac desktop'))
const statusSelect = nodes.find((node) => node.props?.value === 'inbox' && node.props.options)
assert.equal(statusSelect.props.options[0].label, 'Inbox')
const sourceCombo = nodes.find((node) => node.props?.value === '邮件' && node.props.optionLabel)
assert.equal(sourceCombo.props.optionLabel('邮件'), 'Email')
nodes.find((node) => node.type === 'button' && node.props.children === 'Save').props.onClick()
assert.equal(submitted.title, '未保存标题')
assert.equal(submitted.description, '用户原文')
assert.equal(submitted.source, '邮件')
assert.equal(submitted.category, '自定义分类')
assert.equal(submitted.priority, 'P1')
assert.deepEqual(submitted.projectTypes, ['Mac 桌面端'])
titleInput.props.onChange({ target: { value: '' } })
nodes = elements(renderEditor())
nodes.find((node) => node.type === 'button' && node.props.children === 'Save').props.onClick()
locale = 'zh-CN'
nodes = elements(renderEditor())
const notice = nodes.find((node) => node.props?.className === 'form-error')
assert.equal(notice.props.children, '请填写标题')
const { WorkList } = load('components/common/ui.tsx')
const renderList = harness(WorkList, { projectId: 'p1', rows: [], kind: 'requirements', inspirationCountOf: () => 1 })
nodes = elements(renderList())
const table = nodes.find((node) => node.props?.toolbar)
const filter = elements(table.props.toolbar).find((node) => node.props?.options?.some((option) => option.value === 'linked'))
filter.props.onChange('linked')
locale = 'en'
nodes = elements(renderList())
const englishTable = nodes.find((node) => node.props?.toolbar)
const englishFilter = elements(englishTable.props.toolbar).find((node) => node.props?.value === 'linked')
assert.equal(englishFilter.props.options[0].label, 'With linked ideas')
assert.equal(englishFilter.props.value, 'linked')
const { ComboBox } = load('components/common/Select.tsx')
let sourceValue
const renderCombo = harness(ComboBox, { value: '邮件', options: ['邮件'], optionLabel: taskSourceLabel, onChange(value) { sourceValue = value } })
nodes = elements(renderCombo())
assert.equal(nodes.find((node) => node.type === 'input').props.value, 'Email')
nodes.find((node) => node.type === 'button' && node.props.className.includes('menu-item')).props.onClick()
assert.equal(sourceValue, '邮件')
/** 同一搜索实例保留查询、正文结果和目录缓存，只重算译文。 */
const { GlobalSearch } = load('components/GlobalSearch.tsx')
const dialog = GlobalSearch({ open: true, project: { id: 'p1', name: '用户项目', vaultRoot: '/用户路径' }, onClose() {}, onOpen() {} })
const renderSearch = harness(dialog.type, dialog.props)
locale = 'zh-CN'
renderSearch()
renderSearch.slots[1] = '用户'
renderSearch.slots[3] = { docs: [], reqs: [{ id: 'r1', title: '用户标题', status: 'inbox' }], bugs: [], versions: [] }
renderSearch.slots[4] = { query: '用户', hits: [{ path: '用户.md', title: '用户文档', matchLine: 12, headingId: '', headingPath: [], lineRange: [12, 12], snippet: '用户原文' }] }
nodes = elements(renderSearch())
assert.ok(nodes.some((node) => node.props?.className === 'gs-row-meta' && node.props.children === '需求 · 收集箱'))
locale = 'en'
nodes = elements(renderSearch())
assert.ok(nodes.some((node) => node.props?.className === 'gs-row-meta' && node.props.children === 'Requirement · Inbox'))
assert.ok(nodes.some((node) => node.props?.className === 'gs-row-meta' && node.props.children === 'Line 12 · 用户.md'))
assert.ok(nodes.some((node) => node.props?.className === 'gs-input' && node.props.value === '用户'))
assert.ok(nodes.some((node) => node.props?.className === 'gs-hit-snippet' && node.props.children === '用户原文'))
/** 使用宿主实际 messages 实现复验全词表，检查占位符对齐与用户原文插值。 */
const actualI18n = load('i18n.ts')
const dictionaryPath = path.join(root, 'messages/tasks.ts')
const dictionarySource = fs.readFileSync(dictionaryPath, 'utf8')
const dictionaryModule = { exports: {} }
const dictionaryJs = ts.transpileModule(dictionarySource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
let checkedMessages = 0
new Function('require', 'module', 'exports', dictionaryJs)(() => ({ messages(catalog) {
  for (const [key, pair] of Object.entries(catalog)) {
    assert.ok(pair[0] && pair[1], `空词条 ${key}`)
    const parameters = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    assert.deepEqual(parameters(pair[0]), parameters(pair[1]), `占位符不一致 ${key}`)
    const values = Object.fromEntries(parameters(pair[0]).map((name) => [name, '用户 {name} $&']))
    const translate = actualI18n.messages({ [key]: pair })
    for (const [index, lang] of ['zh-CN', 'en'].entries()) {
      actualI18n.acceptLanguage({ locale: lang, preference: lang, revision: ++checkedMessages })
      assert.equal(translate(key, values), pair[index].replace(/\{(\w+)\}/g, (_, name) => values[name]))
    }
  }
  return actualI18n.messages(catalog)
} }), dictionaryModule, dictionaryModule.exports)
assert.ok(checkedMessages > 200)
/** 仅允许业务兼容值中的中文；新增 JSX 原文及模板文案必须进入词表。 */
const scopedFiles = ['components/tasks/TaskEditor.tsx', 'components/GlobalSearch.tsx', 'components/Modal.tsx',
  ...fs.readdirSync(path.join(root, 'components/common')).map((name) => `components/common/${name}`)]
for (const relative of scopedFiles) {
  const text = fs.readFileSync(path.join(root, relative), 'utf8')
  const source = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const visit = (node) => {
    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const value = node.getText(source)
      if (/[\u3400-\u9fff]/.test(value)) {
        const position = node.getStart(source)
        const legacyEditor = relative.endsWith('TaskEditor.tsx') && (
          position < text.indexOf('interface Props') ||
          position > text.indexOf('const [description,') && position < text.indexOf('const [status,') ||
          position > text.indexOf('const [environment,') && position < text.indexOf('const [attachments,') || value === "'其他'"
        )
        const compatibility = relative.endsWith('deviceTypeIcons.ts') || relative.endsWith('git-stats.ts') && ts.isStringLiteral(node)
          && ts.isArrayLiteralExpression(node.parent) && node.parent.parent.name?.getText(source) === 'DAY_LABEL'
        assert.ok(legacyEditor || compatibility, `界面中文未进入词表: ${relative}:${source.getLineAndCharacterOfPosition(position).line + 1} ${value}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
console.log(`PASS: ${checkedMessages / 2} bilingual messages; live constants/search/errors; retained drafts/filters; raw source/category/device writes`)
