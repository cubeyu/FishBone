import type { DiscoveryField, DiscoveryParser, DiscoveryValueType } from './discovery'

export type Dict = Record<string, unknown>
export const reserved = (key: string) => key === 'prototype' || Object.hasOwn(Object.prototype, key)
const absent = (v: unknown) => v == null || (typeof v === 'string' && !v.trim())

export function object(value: unknown, label: string): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    throw Error(`${label}应为 JSON 对象`)
  }
  return value as Dict
}

export function choice<const T extends readonly string[]>(value: unknown, options: T, label: string): T[number] {
  if (typeof value !== 'string' || !options.includes(value)) throw Error(`${label}无效`)
  return value
}

export function text(value: unknown, label: string, max = 4096): string {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw Error(`${label}须为不超过 ${max} 字的单行文本`)
  return value.trim()
}

export function scalar(value: unknown): string | number | boolean {
  if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value
  throw Error('需要文本、数字或布尔值')
}

export function decode(text: string): string {
  for (let i = 0; i < 3 && /%[a-f0-9]{2}/i.test(text); i++) {
    try { text = decodeURIComponent(text) } catch { break }
  }
  return text
}

export const credentialRef = /^(?:(?:Bearer|Basic|Token) +)?\{(?:credential|token|api[_-]?key|access[_-]?token)\}$/i
export function sensitive(key: string): boolean {
  const k = decode(key).toLowerCase().replace(/[^a-z0-9]/g, '')
  // XHS per-note navigation tokens are part of a public note link, not account credentials.
  if (k === 'xsectoken' || k === 'xsecsource') return false
  if (k.includes('cookie')) throw Error('禁止使用 Cookie')
  if (['pagetoken', 'nextpagetoken', 'continuationtoken'].includes(k)) return false
  return /(?:authorization|auth|authkey|apikey|accesskey(?:id)?|secret(?:key)?|token|password|passwd|signature|credential|session(?:id)?|privatekey|clientkey)$/.test(k)
    || ['key', 'pass', 'pwd', 'sig', 'jwt', 'bearer'].includes(k)
}

export function checkText(value: string): void {
  const s = decode(value)
  if (/(?:^|[^\w])(?:gh[pousr]_|github_pat_|glpat-|sk[-_](?:proj-)?|xox[baprs]-|AKIA|AIza|eyJ[\w-]+\.)[\w-]+|-----BEGIN [^\n]*PRIVATE KEY|:\/\/[^/?#\s]*@|(?:Bearer|Basic|Token)\s+(?=[A-Za-z0-9._~+/=-]*[0-9])[A-Za-z0-9._~+/=-]{12,}/i.test(s)
    || /(?:^|[^a-z0-9])(?:cookie|(?:api[_-]?)?key|password|secret|(?:access[_-]?)?token|authorization|signature)["']?\s*[:=]\s*["']?[^\s{"']/i.test(s)) {
    throw Error('请移除明文凭据并改用凭证别名')
  }
}

// Validate before reading any property from imported JSON. Never invoke accessors or toJSON.
const accountAuthKeys = new Set(['type', 'label', 'labelEn', 'loginUrl', 'cookieDomains', 'cookieNames', 'capabilities', 'required'])
export function checkData(value: unknown, mode: 'config' | 'sample' | 'request' = 'config', depth = 0, accountMeta = false): void {
  if (depth > 40) throw Error('数据嵌套过深')
  if (value === null || value === undefined) return
  if (typeof value !== 'object') {
    if (typeof scalar(value) === 'string') checkText(String(value))
    return
  }
  const list = Array.isArray(value)
  if (!list) object(value, '配置')
  const descriptors = Object.getOwnPropertyDescriptors(value)
  for (const [key, property] of Object.entries(descriptors)) {
    if (reserved(key) || !('value' in property)) throw Error('数据包含保留字段或访问器')
    if (list && key === 'length') continue
    const v: unknown = property.value
    if (mode === 'config' && accountMeta) {
      if (!list && !accountAuthKeys.has(key)) throw Error('账号配置包含不支持的字段')
      checkData(v, mode, depth + 1, true)
      continue
    }
    if (mode === 'config' && key === 'auth' && v && typeof v === 'object' && !Array.isArray(v)) {
      const kind = Object.getOwnPropertyDescriptor(v, 'type')?.value
      if (kind === 'cookie' || kind === 'token' || kind === 'browser') { checkData(v, mode, depth + 1, true); continue }
    }
    if (mode === 'config') {
      if (/^(?:script|javascript|eval|preRequestScript|postRequestScript|transformScript)$/i.test(key)) throw Error('不支持脚本')
      if (key === 'auth' && ['none', 'bearer', 'oauth2', 'apiKey'].includes(v as string)) continue
      if (key === 'credential' && typeof v === 'string' && v.length <= 32) { checkText(v); continue }
      if (key === 'key' && descriptors.path && descriptors.type && typeof v === 'string') { checkText(v); continue }
    }
    if (sensitive(key) && !absent(v) && !(typeof v === 'string' && credentialRef.test(v))) throw Error('敏感字段不允许明文凭据')
    checkData(v, key === 'sample' ? 'sample' : mode, depth + 1)
  }
}

export function fieldPath(value: unknown): string {
  const path = text(value, '字段路径', 220)
  if (path === '$') return path
  const plain = path.replace(/^\$(?:\.|(?=\[))/, '')
  if (!/^(?:[\p{L}\p{N}_:@$-]+|\[\d+\])(?:\.[\p{L}\p{N}_:@$-]+|\[\d+\])*$/u.test(plain)) throw Error('字段路径无效')
  if (plain.split(/[.\[]/).some(reserved)) throw Error('路径包含保留字段')
  return path
}

// A small, non-executable path grammar: $, $.data[0].name, data[0], [0].id.
function reader(path: string) {
  const parts = fieldPath(path).replace(/^\$(?=\.|\[|$)/, '').split(/[.\[\]]/).filter(Boolean)
  return (obj: unknown) => {
    for (const key of parts) {
      if (!obj || typeof obj !== 'object') return undefined
      obj = Object.getOwnPropertyDescriptor(obj, key)?.value
    }
    return obj
  }
}

export function readMapped(obj: unknown, path: string): unknown {
  return reader(path)(obj)
}

function typed(value: unknown, type: DiscoveryValueType): unknown {
  if (type === 'list' || type === 'json') {
    if (type === 'list' && !Array.isArray(value)) throw Error('应为数组')
    checkData(value, 'sample')
    return value
  }
  const v = scalar(value)
  if (type === 'string') return String(v).trim()
  if (type === 'number') {
    if (!Number.isFinite(Number(v))) throw Error('不是数字')
    return Number(v)
  }
  if ([true, 1, '1', 'true'].includes(v)) return true
  if ([false, 0, '0', 'false'].includes(v)) return false
  throw Error('不是布尔值')
}

function enumMap(arg: string) {
  const result = new Map<string, unknown>()
  if (arg.startsWith('{')) {
    const map = object(parseJSON(arg), '枚举映射')
    for (const [key, value] of Object.entries(map)) result.set(key, scalar(value))
  } else {
    for (const pair of arg.split(/[,，;；\n]/)) {
      const index = pair.indexOf('=')
      const key = pair.slice(0, index).trim()
      if (index < 1 || !key || result.has(key) || reserved(key)) throw Error('枚举映射应为不重复的 key=value')
      result.set(key, pair.slice(index + 1).trim())
    }
  }
  if (!result.size) throw Error('请填写枚举映射')
  return result
}

function parseJSON(input: string): unknown {
  let result: unknown
  try { result = JSON.parse(input) } catch { throw Error('无效的 JSON') }
  checkData(result, 'sample')
  return result
}

function transform(field: DiscoveryField): (value: unknown, row: unknown) => unknown {
  const arg = field.argument?.trim() || ''
  switch (field.transform) {
    case 'base64': return value => {
      try {
        const bytes = Uint8Array.from(atob(String(scalar(value)).replace(/\s/g, '')), c => c.charCodeAt(0))
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch { throw Error('应为 Base64 编码的 UTF-8 文本') }
    }
    case 'compact': {
      const fmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
      return value => fmt.format(typed(value, 'number') as number)
    }
    case 'date': return value => {
      const s = String(scalar(value)).trim()
      const stamp = Number(s)
      const date = new Date(/^-?\d+(?:\.\d+)?$/.test(s) ? (Math.abs(stamp) < 1e11 ? stamp * 1000 : stamp) : s)
      if (!Number.isFinite(date.getTime())) throw Error('不是有效的日期或时间戳')
      const iso = date.toISOString()
      const parts: Record<string, string> = { YYYY: iso.slice(0, 4), MM: iso.slice(5, 7), DD: iso.slice(8, 10), HH: iso.slice(11, 13), mm: iso.slice(14, 16), ss: iso.slice(17, 19) }
      return (arg || 'YYYY-MM-DD').replace(/YYYY|MM|DD|HH|mm|ss/g, key => parts[key])
    }
    case 'enum': {
      const map = enumMap(arg)
      return value => map.get(String(scalar(value))) ?? value
    }
    case 'join': {
      const pick = reader(arg || '$')
      return value => {
        if (!Array.isArray(value)) throw Error('数组拼接需要数组')
        return value.map(pick).filter(v => !absent(v)).map(v => typed(v, 'string')).join('、')
      }
    }
    case 'template': {
      const tokens = /\{\{([^{}]+)\}\}|\{([^{}]+)\}/g
      const refs = new Map<string, ReturnType<typeof reader>>()
      const literal = arg.replace(tokens, (token, a, b) => { refs.set(token, reader(a || b)); return '' })
      if (!refs.size || /[{}]/.test(literal)) throw Error('请使用 {字段路径} 拼接文本')
      return (value, row) => {
        let hit = false
        const result = arg.replace(tokens, (token, a, b) => {
          const v = (a || b).trim() === 'value' ? value : refs.get(token)!(row)
          if (absent(v)) return ''
          hit = true
          return String(typed(v, 'string'))
        })
        return hit ? result : undefined
      }
    }
    default: return value => value
  }
}

function fieldError(error: unknown, fieldIndex: number, prefix: string) {
  const message = error instanceof Error ? error.message : '字段无效'
  return Object.assign(Error(`${prefix}：${message}`), { fieldIndex })
}

function compile(input: unknown) {
  checkData(input)
  const raw = object(input, '字段解析')
  if (!Array.isArray(raw.fields) || !raw.fields.length || raw.fields.length > 32) throw Error('需要 1 到 32 个字段')
  const seen = new Set<string>()
  const fields = raw.fields.map((entry: unknown, i) => {
    try {
      const f = object(entry, '字段')
      const key = text(f.key, '字段名', 40)
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || reserved(key) || key === 'uid' || key === 'src') throw Error('字段名无效')
      if (seen.has(key)) throw Error('字段重复')
      seen.add(key)
      const type = choice(f.type, ['string', 'number', 'boolean', 'list', 'json'], '字段类型')
      if (f.required !== undefined && typeof f.required !== 'boolean') throw Error('必填标记无效')
      const field: DiscoveryField = { key, type, path: fieldPath(f.path), required: f.required === true, fallback: String(scalar(f.fallback ?? '')) }
      const label = text(f.label, '字段标签', 28)
      if (label) field.label = label
      if (f.fallbackPaths !== undefined) {
        if (!Array.isArray(f.fallbackPaths) || f.fallbackPaths.length > 32) throw Error('备用路径应为数组，最多 32 项')
        field.fallbackPaths = f.fallbackPaths.map(fieldPath)
      }
      if (f.transform !== undefined || f.argument !== undefined) {
        field.transform = choice(f.transform ?? 'none', ['none', 'base64', 'date', 'compact', 'enum', 'join', 'template'], '字段转换')
        if (f.argument !== undefined && typeof f.argument !== 'string') throw Error('转换参数应为文本')
        field.argument = f.argument ?? ''
      }
      const fallback = !absent(field.fallback) && (type === 'list' || type === 'json') ? parseJSON(field.fallback) : field.fallback
      return { field, fallback, get: reader(field.path), alternatives: field.fallbackPaths?.map(reader), convert: transform(field) }
    } catch (e) { throw fieldError(e, i, `第 ${i + 1} 个字段`) }
  })
  const parser: DiscoveryParser = { root: fieldPath(raw.root), fields: fields.map(entry => entry.field) }
  if (raw.filter != null) {
    const filter = object(raw.filter, '筛选条件')
    const op = choice(filter.op, ['missing', 'exists', 'equals', 'notEquals'], '记录筛选条件')
    if (filter.path !== '') parser.filter = { op, path: fieldPath(filter.path), value: String(scalar(filter.value ?? '')) }
  }
  if (raw.dedupeKey != null && raw.dedupeKey !== '') parser.dedupeKey = fieldPath(raw.dedupeKey)
  if (raw.sample !== undefined) {
    if (JSON.stringify(raw.sample).length > 45000) throw Error('样例过大，请保留少量记录')
    parser.sample = structuredClone(raw.sample)
  }
  return { parser, fields }
}

export function cleanParser(raw: unknown): DiscoveryParser {
  return compile(raw).parser
}

function passes(filter: NonNullable<DiscoveryParser['filter']>, value: unknown) {
  switch (filter.op) {
    case 'exists': return value != null
    case 'missing': return value == null
    case 'equals': return value != null && String(scalar(value)) === filter.value
    case 'notEquals': return value == null || String(scalar(value)) !== filter.value
  }
}

export function parseResponse(def: DiscoveryParser, sample: unknown) {
  const { parser, fields } = compile(def)
  const node = readMapped(sample, parser.root)
  if (node == null) throw Error(`找不到数据根路径：${parser.root}`)
  const rows = Array.isArray(node) ? node : [node]
  if (rows.length > 5000) throw Error('单次最多解析 5000 条记录')
  const output: Dict[] = []
  const sourceIndexes: number[] = []
  const seen = new Set<string>()
  const filter = parser.filter && reader(parser.filter.path)
  const dedupe = parser.dedupeKey && reader(parser.dedupeKey)
  let filtered = 0, duplicates = 0, skipped = 0, fallbacks = 0, pathFallbacks = 0
  for (const [index, row] of rows.entries()) {
    if (parser.filter && filter && !passes(parser.filter, filter(row))) { filtered++; continue }
    if (dedupe) {
      const value = dedupe(row)
      if (!absent(value)) {
        const id = String(scalar(value))
        if (seen.has(id)) { duplicates++; continue }
        seen.add(id)
      }
    }
    const record: Dict = {}
    for (const [i, { field, get, alternatives, fallback, convert }] of fields.entries()) {
      let path = field.path
      try {
        let value = get(row)
        if (absent(value) && alternatives) {
          for (const [j, pick] of alternatives.entries()) {
            value = pick(row)
            if (!absent(value)) { path = field.fallbackPaths![j]; pathFallbacks++; break }
          }
        }
        if (!absent(value) || field.transform === 'template') value = convert(value, row)
        if (absent(value) && !absent(field.fallback)) { value = fallback; fallbacks++ }
        if (absent(value)) {
          if (field.required) throw Error('必填字段未命中')
          skipped++
          continue
        }
        record[field.key] = typed(value, field.type)
      } catch (e) { throw fieldError(e, i, `第 ${index + 1} 条 · ${field.label || field.key}（${path}）`) }
    }
    output.push(record)
    sourceIndexes.push(index)
  }
  return { output, sourceIndexes, total: rows.length, filtered, duplicates, skipped, fallbacks, pathFallbacks }
}
