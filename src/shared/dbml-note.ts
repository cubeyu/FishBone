/**
 * DBML 字段说明（note）的轻量增强：
 * - 从说明里识别「字段里存的是什么结构」（JSON 对象 / 键清单 / 列表项），转成可展开的字段表；
 * - 识别 `→ 表.列` 形式的引用，供视图做成可跳转链接。
 *
 * DBML 没有 JSON Schema 字段，结构只能写在 note 里，所以这里用宽松解析：
 * 支持围栏块、内联花括号、`- 键: 类型 // 说明` 三种写法，宁可少识别也不误报。
 */

export interface JsonSpecField {
  name: string
  type?: string
  /** `//` 或 `#` 之后的内容 */
  description?: string
  /** 缩进更深的后续子弹点（object 的嵌套子键），按需存在 */
  children?: JsonSpecField[]
}

export interface JsonSpec {
  fields: JsonSpecField[]
  /** 结构写在哪种形式里，便于调试与提示 */
  from: 'fence' | 'braces' | 'bullets'
}

export interface NoteRef {
  /** `→` 后面的原始文本 */
  text: string
  /** 按 `.` 拆开的片段：`books.id` → ['books','id']；`main.users.id` → ['main','users','id'] */
  parts: string[]
}

export interface NoteSegment {
  text: string
  ref?: NoteRef
}

const FENCE = /```(?:jsonc?|javascript|js)?\s*\r?\n?([\s\S]*?)```/i
/** `→ books.id` / `→ main.users.id`；最多三段，后面允许跟中文标点 */
const NOTE_REF = /→\s*([A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*){0,2})/g
const FIELD_NAME = /^[A-Za-z_$][\w$.-]*$|^[\u4e00-\u9fa5][\w\u4e00-\u9fa5.-]*$/

/** 按顶层分隔符切分（忽略引号与嵌套括号内的分隔符） */
function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quote) {
      current += char
      if (char === quote && input[index - 1] !== '\\') quote = null
      continue
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue }
    if (char === '{' || char === '[' || char === '(') depth += 1
    if (char === '}' || char === ']' || char === ')') depth -= 1
    if (char === separator && depth === 0) { parts.push(current); current = ''; continue }
    current += char
  }
  parts.push(current)
  return parts
}

/** 顶层第一个分隔符的位置；没有则 -1 */
function topLevelIndexOf(input: string, target: string): number {
  let depth = 0
  let quote: string | null = null
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quote) {
      if (char === quote && input[index - 1] !== '\\') quote = null
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '{' || char === '[' || char === '(') depth += 1
    else if (char === '}' || char === ']' || char === ')') depth -= 1
    else if (char === target && depth === 0) return index
  }
  return -1
}

/** 前导空白宽度：空格按 1、Tab 按 4。只比较相对深浅，不要求每层步长一致 */
function indentWidth(text: string): number {
  let width = 0
  for (const char of text) width += char === '\t' ? 4 : 1
  return width
}

/** 按前导缩进建树：更深一层的子弹点归到上一条字段的 children，缩进步长不均匀也能配对 */
function nestByIndent(entries: Array<{ indent: number; field: JsonSpecField }>): JsonSpecField[] {
  const roots: JsonSpecField[] = []
  const stack: Array<{ indent: number; field: JsonSpecField }> = []
  for (const { indent, field } of entries) {
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
    if (!stack.length) {
      roots.push(field)
    } else {
      const parent = stack[stack.length - 1].field
      if (!parent.children) parent.children = []
      parent.children.push(field)
    }
    stack.push({ indent, field })
  }
  return roots
}

function cleanName(value: string): string {
  return value.trim().replace(/^["'`]+|["'`]+$/g, '').trim()
}

function cleanValue(value: string): string {
  const trimmed = value.trim().replace(/^["'`]+|["'`]+$/g, '').trim()
  return trimmed
}

/** 一条 `键: 类型 // 说明` 或 `键` */
function parseEntry(raw: string): JsonSpecField | null {
  let entry = raw.trim().replace(/[,;]$/, '').trim()
  if (!entry) return null
  /* 列表项前缀 */
  entry = entry.replace(/^[-*•]\s*/, '').trim()
  const colon = topLevelIndexOf(entry, ':')
  if (colon < 0) {
    const name = cleanName(entry)
    return FIELD_NAME.test(name) ? { name } : null
  }
  const name = cleanName(entry.slice(0, colon))
  if (!name || !FIELD_NAME.test(name)) return null
  const rest = cleanValue(entry.slice(colon + 1))
  /* `//` 随处可分；`#` 只在前后都是空白时才算注释开头，避免吃掉 sRGB #RRGGBB 这类颜色字面量 */
  const [typePart, ...descriptionParts] = rest.split(/\s*\/\/\s*|\s#\s/)
  const type = cleanValue(typePart ?? '')
  const description = descriptionParts.join(' // ').trim()
  const field: JsonSpecField = { name }
  if (type) field.type = type
  if (description) field.description = description
  return field
}

/** 主体内容 → 字段表；识别不到就返回空数组 */
function parseBody(body: string): JsonSpecField[] {
  const text = body.trim().replace(/^\{|\}$/g, '').trim()
  if (!text) return []
  /* 逗号或换行的顶层切分：`{a, b}` 与多行 `a: x\nb: y` 都支持 */
  let segments = splitTopLevel(text, ',')
  if (segments.filter((segment) => segment.trim()).length <= 1 && text.includes('\n')) {
    segments = text.split(/\r?\n/)
  }
  const fields = segments.map(parseEntry).filter((field): field is JsonSpecField => Boolean(field))
  /* 去重（同名只留第一条），避免键清单里重复写 */
  const seen = new Set<string>()
  return fields.filter((field) => (seen.has(field.name) ? false : (seen.add(field.name), true)))
}

/**
 * 从字段说明里提取 JSON 结构。
 * 三种写法都能识别：```json 围栏```、`{a, b}` / `{"a": "string"}` 内联、`- 键: 类型 // 说明` 列表。
 * 不在说明里凭字段名猜（名字带 json 但没有结构时不给假表）。
 */
export function parseJsonSpec(note?: string | null): JsonSpec | null {
  if (!note) return null
  const fence = FENCE.exec(note)
  if (fence) {
    const fields = parseBody(fence[1])
    if (fields.length) return { fields, from: 'fence' }
  }
  const start = note.indexOf('{')
  const end = note.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const fields = parseBody(note.slice(start, end + 1))
    /* 无冒号的纯键清单要有两项以上才算结构：`{a}-{b}` 这类正文不会被当成表 */
    const hasType = fields.some((field) => field.type || field.description)
    if (fields.length >= 2 || (fields.length === 1 && hasType)) return { fields, from: 'braces' }
  }
  const bulletLines = note
    .split(/\r?\n/)
    .map((line) => /^([ \t]*)[-*•]\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => Boolean(match))
  if (bulletLines.length) {
    const parsed = bulletLines
      .map((match) => ({ indent: indentWidth(match[1]), field: parseEntry(match[2]) }))
      .filter((item): item is { indent: number; field: JsonSpecField } => Boolean(item.field))
    /* 列表项必须至少有一条带类型或说明，否则只是普通项目符号 */
    if (parsed.length && parsed.some(({ field }) => field.type || field.description)) {
      return { fields: nestByIndent(parsed), from: 'bullets' }
    }
  }
  return null
}

/** `→ 表.列` 引用切成可点片段；没有引用时返回单段原文 */
export function parseNoteRefs(note?: string | null): NoteSegment[] {
  if (!note) return []
  const segments: NoteSegment[] = []
  let cursor = 0
  NOTE_REF.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = NOTE_REF.exec(note)) !== null) {
    if (match.index > cursor) segments.push({ text: note.slice(cursor, match.index) })
    const [full, token] = match
    segments.push({ text: full, ref: { text: token, parts: token.split('.') } })
    cursor = match.index + full.length
  }
  if (cursor < note.length) segments.push({ text: note.slice(cursor) })
  return segments
}

/**
 * 把 `→` 引用解析成具体表：
 * 三段 = 库.表.列；两段优先按「库.表」解释（库名确实存在时），否则按「表.列」；
 * 一段就是表名。目标表不存在时返回 null（视图里就不做成链接）。
 */
export function resolveNoteRef(
  schema: { schemas: Array<{ name: string }>; tables: Array<{ schema: string; name: string }> },
  ref: NoteRef,
): { schemaName: string; table: string; column?: string } | null {
  const hasTable = (schemaName: string, table: string) => schema.tables.some((item) => item.schema === schemaName && item.name === table)
  const [first, second, third] = ref.parts
  if (third && first && second) {
    return hasTable(first, second) ? { schemaName: first, table: second, column: third } : null
  }
  if (second && first) {
    const firstIsSchema = schema.schemas.some((item) => item.name === first)
    if (firstIsSchema) return hasTable(first, second) ? { schemaName: first, table: second } : null
    const table = schema.tables.find((item) => item.name === first)
    return table ? { schemaName: table.schema, table: first, column: second } : null
  }
  if (!first) return null
  const table = schema.tables.find((item) => item.name === first)
  return table ? { schemaName: table.schema, table: first } : null
}

/**
 * 结构展开到表格后，说明里就不要再重复同一段原文：
 * 去掉围栏块 / 花括号段 / 列表行，只留人写的那句介绍。
 */
export function noteTextWithoutJsonSpec(note?: string | null, spec?: JsonSpec | null): string {
  if (!note) return ''
  if (!spec) return note
  let text = note
  if (spec.from === 'fence') {
    text = text.replace(FENCE, '')
  } else if (spec.from === 'braces') {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) text = `${text.slice(0, start)}${text.slice(end + 1)}`
  } else {
    text = text.split(/\r?\n/).filter((line) => !/^\s*[-*•]\s+/.test(line)).join('\n')
  }
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
