import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { hasLocalDiscoveryLinks, type DiscoveryRule } from '../shared/discovery'
import { RULE_ICON_BYTES } from '../shared/discovery-icon'
import { newDiscoveryRule } from '../shared/discovery-presets'
import {
  DiscoveryTransferError, discoveryEnvelope, discoveryRuleTargets, discoveryTransferLimit,
  exportDiscoveryRule, importDiscoveryRule, trialDiscoveryRule,
} from '../shared/discovery-transfer'

const usage = {
  schema: 'schema --json',
  init: 'init <file.json|file.fbs> [--template api|browser|link] [--id ID] [--name NAME] [--domain HOST] [--type TYPE]',
  inspect: 'inspect <file>',
  validate: 'validate <file>',
  test: 'test <file> [--url URL]',
  pack: 'pack <rule.json> --out <file.fbs>',
  unpack: 'unpack <file.fbs> --out <rule.json>',
}
type Action = keyof typeof usage
export const sourceCommands: string[] = [...Object.keys(usage), 'help', '--help', '-h']

const examples = [
  'fishbone source schema --json',
  'fishbone source init demo.json --id demo --name Demo --domain example.org',
  'fishbone source validate demo.json --json',
  'fishbone source test demo.json --url https://example.org/item/demo --json',
  'fishbone source pack demo.json -o demo.fbs',
  'fishbone source inspect demo.fbs --json',
  'fishbone source unpack demo.fbs -o editable.json',
]
const offlineNote = '仅使用文件内样例和模拟变量，不联网、不启动浏览器，不验证真实页面、接口或登录状态。'
const help = [
  'FishBone FBS · 离线来源开发（所有命令支持 --json）',
  ...Object.values(usage).map(line => `  fishbone source ${line}`),
  'init 默认使用 api 模板；.json 为可编辑规则，.fbs 为标准单来源文件。',
  'inspect 查看来源、域名与栏目摘要；validate 和 pack 同时执行样例校验。',
  `test 可指定与样例 ID 对应的链接。${offlineNote}`,
  '读入 UTF-8 的单条规则或 FBS，最大 2 MiB。仅新建文件，不覆盖；--out 可写作 -o 或第二个路径。',
  '请勿写入密钥、Cookie、账号数据或脚本；分享前检查样例和参数。',
  '', '示例：', ...examples.map(line => `  ${line}`),
].join('\n')

const templates = ['api', 'browser', 'link']

// Keep editable drafts small. In particular, let the engine derive the page after the author adds charts.
function starter(template: string, options: { id?: string; name?: string; type?: string; domain?: string } = {}) {
  if (!templates.includes(template)) throw new Error('--template 应为 api、browser 或 link')
  const base = newDiscoveryRule()
  const common = {
    id: options.id ?? `example-${template}`, name: options.name ?? '示例来源', type: options.type ?? base.type,
    domain: options.domain ?? base.domain, interval: base.interval, linkPatterns: base.linkPatterns,
  }
  if (template === 'api') return { ...common, request: base.request, searchRequest: base.searchRequest, map: base.map, sample: base.sample }
  const local = { ...common, map: { title: 'title' }, sample: { id: 'demo', title: '示例内容' } }
  if (template === 'link') return { ...local, localLink: { titlePrefix: '条目 ·' } }
  return {
    ...local, browser: { version: 1, item: 'article', link: 'h2 a', title: 'h2', pagination: 'none' },
    charts: [{ label: '最新', path: '/' }],
  }
}

/** JSON Schema for authoring canonical FBS v1, not a second runtime validator. */
function sourceSchema() {
  const text = { type: 'string' }, flag = { type: 'boolean' }
  const oneOf = (...values: string[]) => ({ enum: values })
  const ref = (name: string) => ({ $ref: `#/definitions/${name}` })
  const object = (properties: Record<string, unknown>, ...required: string[]) => ({
    type: 'object', properties, ...(required.length && { required }),
  })
  const list = (items: unknown, maxItems: number, minItems = 0) => ({ type: 'array', items, maxItems, minItems })
  const domain = { ...text, description: '纯域名，不含协议、端口或路径', maxLength: 253 }
  const path = { ...text, description: '以 / 开头的同站路径；变量如 {id}、{keyword}、{page}、{limit}' }
  const selector = { ...text, maxLength: 240, description: '受限静态选择器，例如 article.card 或 h3 a；不支持脚本、表单或伪类' }
  const card = { item: selector, link: selector, title: selector, author: selector, description: selector, date: selector, image: selector }
  const block = { label: text, apiDomain: domain, path, request: ref('request'), parser: ref('parser') }
  const provider = oneOf('app-store', 'google-play', 'xiaohongshu')
  const schema = {
    $schema: 'http://json-schema.org/draft-07/schema#', title: `FishBone Source v${discoveryEnvelope.schemaVersion}`,
    ...object({ format: { const: discoveryEnvelope.format }, schemaVersion: { const: discoveryEnvelope.schemaVersion }, rule: ref('rule') },
      'format', 'schemaVersion', 'rule'), additionalProperties: false,
    definitions: {
      rule: {
        ...object({
          id: { ...text, pattern: '^[a-z][a-z0-9-]{1,30}$' }, name: { ...text, minLength: 1, maxLength: 32 },
          type: oneOf('article', 'post', 'note', 'app', 'repo'), domain, apiDomain: domain,
          version: text, recipeVersion: { type: 'integer' }, enabled: flag, interval: oneOf('manual', 'hourly', 'daily', 'weekly'),
          nameEn: text, icon: { ...text, description: '公网 HTTPS 图片或内嵌 Base64 图片，最多 512 KiB' },
          provider, brand: provider, card: oneOf('standard', 'note'), guest: { const: 'explore' }, albumPath: path,
          linkPatterns: { ...list(text, 16, 1), description: '相对路径或 HTTPS 模板，含 {id} 或 {owner}/{repo}；首条用于生成样例链接' },
          path, request: ref('request'), searchRequest: ref('request'), sample: { description: '脱敏后的基础响应，应解析出一条标题非空的记录' },
          map: { type: 'object', additionalProperties: text }, parser: ref('parser'),
          charts: list(ref('chart'), 60), categories: list(ref('category'), 60), tabs: list(ref('tab'), 60, 1),
          params: list(ref('param'), 20), page: ref('page'), auth: ref('auth'), browser: ref('browser'), localLink: ref('localLink'),
        }, 'id', 'name', 'type', 'domain'),
        allOf: [
          { anyOf: [{ required: ['map'], properties: { map: { type: 'object', required: ['title'] } } }, { required: ['parser'] }] },
          { anyOf: [{ required: ['sample'] }, { required: ['parser'], properties: { parser: { type: 'object', required: ['sample'] } } }] },
        ],
      },
      request: object({
        method: oneOf('GET', 'POST'), path, query: { type: 'object' }, headers: { type: 'object' }, body: { type: 'object' },
        auth: oneOf('none', 'apiKey', 'bearer', 'oauth2'), credential: { ...text, description: '短别名，禁止明文密钥' }, dependsOn: text,
        pagination: object({ kind: oneOf('none', 'page', 'offset', 'cursor', 'link'), pageKey: text, sizeKey: text,
          size: { type: 'integer', minimum: 1, maximum: 1000 }, nextPath: text }),
      }),
      parser: object({
        root: { ...text, description: '非执行路径，例如 $、data.items、results[0]' }, fields: list(ref('field'), 32, 1),
        sample: {}, dedupeKey: text, filter: object({ path: text, op: oneOf('missing', 'exists', 'equals', 'notEquals'), value: text }, 'path', 'op'),
      }, 'root', 'fields'),
      field: object({
        key: text, label: text, path: text, type: oneOf('string', 'number', 'boolean', 'list', 'json'), required: flag,
        fallback: {}, fallbackPaths: list(text, 32), transform: oneOf('none', 'base64', 'date', 'compact', 'enum', 'join', 'template'), argument: text,
      }, 'key', 'path', 'type'),
      chart: object({
        ...block, chartKey: text, labelEn: text, mode: oneOf('source', 'free', 'paid', 'rating', 'count', 'metric', 'recent', 'name'),
        limit: { type: 'integer', minimum: 1, maximum: 5000 }, requiresAccount: flag, defaultCategory: text,
        browser: object({ ...card, tabIndex: { type: 'integer', minimum: 0, maximum: 15 }, alternatePaths: list(path, 32, 1),
          collection: object({ selector, paths: list(path, 32, 1), label: text, labelEn: text, numeric: flag, indexOnly: flag }, 'selector', 'paths', 'label') }),
      }, 'label'),
      category: object({ ...block, kind: oneOf('filter', 'list'), chart: text, field: text, value: text, param: text, limit: { type: 'integer' } }, 'label'),
      tab: object({ ...block, field: text, when: text, kind: oneOf('overview', 'compare', 'ranking', 'reviews', 'versions', 'revenue', 'readme',
        'release', 'issues', 'body', 'article', 'comments', 'author', 'gallery', 'video', 'trend', 'text', 'fields', 'json') }, 'label', 'kind'),
      param: object({ name: text, label: text, labelEn: text, type: oneOf('select', 'multi-select', 'text', 'number'), persist: flag,
        default: {}, options: list(object({ value: text, label: text, labelEn: text, pinned: flag }, 'value'), 300, 1) }, 'name'),
      page: object({ layout: oneOf('list', 'grid'), categories: oneOf('tabs', 'menu'), detailLayout: oneOf('tabs', 'stack'),
        columns: list(object({ field: text, label: text, labelEn: text }, 'field'), 16, 1), actions: list(oneOf('configure', 'add'), 2),
        toolbar: list(oneOf('params', 'charts', 'categories', 'search', 'status', 'refresh', 'bulk', 'filter', 'sort', 'layout'), 10),
        blocks: list(object({ kind: oneOf('filter', 'utility'), enabled: flag, filter: { type: 'object' }, tool: text }, 'kind'), 80) }),
      auth: { ...object({ type: oneOf('cookie', 'token', 'browser'), label: text, labelEn: text, loginUrl: text,
        cookieDomains: list(domain, 16), cookieNames: list(text, 24), capabilities: list(text, 16), required: flag }, 'type'), additionalProperties: false },
      browser: { ...object({ ...card, version: { const: 1 }, root: selector, exclude: selector, empty: selector, loading: selector, error: selector,
        pagination: oneOf('none', 'scroll'), pageSize: { type: 'integer', minimum: 1, maximum: 60 },
        profile: object({ selector, path, signedOut: selector, loginPaths: list(path, 32, 1) }, 'selector', 'path') }, 'version', 'item', 'link'), additionalProperties: false },
      localLink: object({ titlePrefix: text, idFormat: oneOf('number', 'package'), handleMaxLength: { type: 'integer', minimum: 1, maximum: 80 },
        ignoreHandles: list(text, 32, 1), stripSuffixes: list(path, 32, 1) }),
    },
  }
  return {
    ...discoveryEnvelope, encoding: 'UTF-8', maxBytes: discoveryTransferLimit, maxIconBytes: RULE_ICON_BYTES, schema,
    examples: Object.fromEntries(templates.map(key => [key, { ...discoveryEnvelope, rule: starter(key) }])), commands: examples,
    guidance: [
      '每份 FBS 仅包含一条规则。裸规则对应 schema.definitions.rule；保存前请运行 validate 进行引擎和样例校验。',
      '基础映射使用 map.title 或 parser 的 title 字段。通用 API 使用匿名 HTTPS GET；列表设置 mode、limit 和解析 id、title 的 parser。',
      'browser 使用同域路径、页面分类和本地搜索，分类解析根为 items。纯 localLink 不声明在线栏目、搜索请求或账号。',
      'provider 仅适用于受限官方协议。不要嵌入脚本、凭据、账号或未脱敏的样例。', offlineNote,
    ],
  }
}

function argumentsFor(action: Action, args: string[]) {
  const str = { type: 'string' } as const
  const allowed = action === 'init' ? ['template', 'id', 'name', 'type', 'domain', 'out']
    : action === 'test' ? ['url'] : action === 'pack' || action === 'unpack' ? ['out'] : []
  const invalid = new Error(`用法：fishbone source ${usage[action]}`)
  try {
    const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true,
      options: { template: str, id: str, name: str, type: str, domain: str, url: str, out: { ...str, short: 'o' } } })
    const keys = Object.keys(values)
    if (keys.some(key => !allowed.includes(key)) || keys.length !== tokens.filter(token => token.kind === 'option').length ||
        Object.values(values).some(v => !v?.trim()) || positionals.some(p => !p.trim())) throw invalid
    if (values.out) positionals.push(values.out)
    const count = action === 'schema' ? 0 : action === 'pack' || action === 'unpack' ? 2 : 1
    if (positionals.length !== count || positionals.some(p => /^(?:[a-z]+:\/\/|[\\/]{2})/i.test(p))) throw invalid
    return { values, file: positionals[0], out: positionals[1] }
  } catch { throw invalid }
}

async function readSource(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('请输入本地普通文件')
    if (stat.size > discoveryTransferLimit) throw new DiscoveryTransferError('tooLarge')
    // Cap the actual read too, even if another process appends after stat().
    const data = new Uint8Array(stat.size + 1)
    let size = 0
    while (size < data.length) {
      const { bytesRead } = await file.read(data, size, data.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size !== stat.size) throw new Error('读取时文件大小发生变化，请重试')
    return importDiscoveryRule(data.buffer.slice(0, size))
  } finally { await file.close() }
}

async function createSource(output: string, text: string, rule: DiscoveryRule, packed: boolean) {
  const bytes = Buffer.byteLength(text)
  if (bytes > discoveryTransferLimit) throw new DiscoveryTransferError('tooLarge')
  await writeFile(output, text, { flag: 'wx', mode: 0o600 })
  return { output, id: rule.id, bytes, ...(packed ? discoveryEnvelope : { format: 'rule' }) }
}

function summary(rule: DiscoveryRule) {
  const { id, name, type, version, enabled, domain, apiDomain, provider, recipeVersion } = rule
  return {
    id, name, type, version, enabled, domain, apiDomain, provider, recipeVersion, targets: discoveryRuleTargets(rule),
    mode: rule.browser ? 'browser' : hasLocalDiscoveryLinks(rule) ? 'link' : 'api', auth: rule.auth?.type ?? 'none',
    charts: rule.charts.length, categories: rule.categories.length, tabs: rule.tabs.length,
  }
}

function sourceError(error: unknown) {
  if (error instanceof DiscoveryTransferError) {
    const reasons = { tooLarge: '来源文件超过 2 MiB', invalidEncoding: '来源文件必须是 UTF-8', badJson: '来源 JSON 无效',
      batchTooLarge: '批量来源超过大小限制', tooManyRules: '批量来源数量超过限制',
      invalidRuleFormat: `需要单条来源规则或 ${discoveryEnvelope.format} v${discoveryEnvelope.schemaVersion} 文件` }
    return new Error(reasons[error.code])
  }
  if (error instanceof Error && 'code' in error) {
    return new Error(error.code === 'EEXIST' ? '目标文件已存在，不会覆盖' : '无法读写本地文件，请检查路径与权限')
  }
  // Parser failures may contain author-provided labels, object keys or paths. Return only the diagnostic.
  if (error instanceof Error && error.constructor === Error) {
    const message = error.message
    if (message.includes('缺少可用的试算变量：')) return new Error('缺少可用的试算变量，请检查请求模板和样例')
    if (message.includes(': ') || message.includes(' · ')) return new Error('样例试算失败，请检查模块请求、解析路径及必填字段')
    return new Error(message.split('：', 1)[0])
  }
  return new Error('来源规则无效，请检查文件和链接格式')
}

export async function runSource(args: string[]): Promise<unknown> {
  const [action, ...rest] = args
  if (!action || action === 'help' || args.includes('--help') || args.includes('-h')) return help
  if (!Object.hasOwn(usage, action)) throw new Error('未知来源命令，请运行 fishbone source help')
  const { values, file, out } = argumentsFor(action as Action, rest)
  if (action === 'schema') return sourceSchema()
  try {
    if (action === 'init') {
      if (!/\.(json|fbs)$/i.test(file)) throw new Error('请指定 .json 或 .fbs 文件')
      const draft = JSON.stringify(starter(values.template ?? 'api', values), null, 2)
      const rule = importDiscoveryRule(draft)
      trialDiscoveryRule(rule)
      const packed = /\.fbs$/i.test(file)
      return await createSource(file, packed ? exportDiscoveryRule(rule) : draft, rule, packed)
    }
    const rule = await readSource(file)
    if (action === 'inspect') return summary(rule)
    if (action === 'unpack') return await createSource(out, exportDiscoveryRule(rule, 'rule'), rule, false)
    const result = trialDiscoveryRule(rule, values.url)
    if (action === 'pack') return await createSource(out, exportDiscoveryRule(rule), rule, true)
    const report = { valid: true, offline: true, network: false, ...summary(rule) }
    if (action === 'validate') return report
    return {
      ...report, sampleOnly: true, note: offlineNote, captures: Object.keys(result.vars),
      fields: Object.entries(result.fields).map(([key, value]) => ({ key, type: Array.isArray(value) ? 'list' : typeof value })),
    }
  } catch (error) { throw sourceError(error) }
}
