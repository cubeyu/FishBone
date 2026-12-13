'use strict'

/**
 * DBML 字段说明增强的纯逻辑验证：JSON 结构识别（三种写法 + 误报边界）与 `→ 表.列` 引用切分。
 * 运行前先 `pnpm run build`（需要 dist/shared/dbml-note.js）。
 */

const assert = require('assert')
const { parseJsonSpec, parseNoteRefs, resolveNoteRef, noteTextWithoutJsonSpec } = require('../dist/shared/dbml-note.js')

/* ── 内联花括号：键清单（真实数据：locator 字段） ── */
assert.deepStrictEqual(parseJsonSpec('续读位置载荷 JSON：{cfi, chapter, offset}'), {
  from: 'braces',
  fields: [{ name: 'cfi' }, { name: 'chapter' }, { name: 'offset' }],
})

/* ── 内联花括号：带类型与说明 ── */
assert.deepStrictEqual(parseJsonSpec('{"theme": "string // 主题色", "fontSize": "integer // 字号"}'), {
  from: 'braces',
  fields: [
    { name: 'theme', type: 'string', description: '主题色' },
    { name: 'fontSize', type: 'integer', description: '字号' },
  ],
})

/* ── 围栏块 + 多行 ── */
const fenced = [
  '封面结构：',
  '```json',
  '{',
  '  "url": "string // 图片地址",',
  '  "width": "integer",',
  '  "height": "integer"',
  '}',
  '```',
].join('\n')
assert.deepStrictEqual(parseJsonSpec(fenced), {
  from: 'fence',
  fields: [
    { name: 'url', type: 'string', description: '图片地址' },
    { name: 'width', type: 'integer' },
    { name: 'height', type: 'integer' },
  ],
})

/* ── 列表项写法 ── */
const bullets = 'JSON 对象；json_type 校验\n- theme: string // 主题色\n- fontSize: integer // 字号'
assert.deepStrictEqual(parseJsonSpec(bullets), {
  from: 'bullets',
  fields: [
    { name: 'theme', type: 'string', description: '主题色' },
    { name: 'fontSize', type: 'integer', description: '字号' },
  ],
})

/* ── 列表项嵌套：缩进更深的子弹点归到上一条字段，允许隔层跳缩进 ── */
const nested = [
  '完整排版 JSON：',
  '- body: object // 正文排版',
  '  - fontSizePt: number // 字号',
  '  - font: object // 字型来源',
  '    - kind: string // system / named / asset',
  '  - alignment: string // 对齐',
  '- page: object // 页边距',
  '    - topMarginPt: number // 步长不均匀也算子键',
].join('\n')
assert.deepStrictEqual(parseJsonSpec(nested), {
  from: 'bullets',
  fields: [
    {
      name: 'body', type: 'object', description: '正文排版',
      children: [
        { name: 'fontSizePt', type: 'number', description: '字号' },
        {
          name: 'font', type: 'object', description: '字型来源',
          children: [{ name: 'kind', type: 'string', description: 'system / named / asset' }],
        },
        { name: 'alignment', type: 'string', description: '对齐' },
      ],
    },
    {
      name: 'page', type: 'object', description: '页边距',
      children: [{ name: 'topMarginPt', type: 'number', description: '步长不均匀也算子键' }],
    },
  ],
})

/* 首行就缩进、没有父级时当根字段；解析失败的子弹点不影响其余行 */
const orphan = '- a: object // 外层\n      - b: string // 首行就缩进'
assert.deepStrictEqual(parseJsonSpec(orphan), {
  from: 'bullets',
  fields: [{ name: 'a', type: 'object', description: '外层', children: [{ name: 'b', type: 'string', description: '首行就缩进' }] }],
})

/* 平铺列表不产生 children 键（deepStrictEqual 会区分 undefined） */
assert.strictEqual(parseJsonSpec(bullets)?.fields[0].children, undefined)

/* ── `#` 只有前后都是空白才算注释分隔，颜色字面量不拆说明 ── */
assert.deepStrictEqual(parseJsonSpec('- paperColor: string // 纸色，sRGB #RRGGBB'), {
  from: 'bullets',
  fields: [{ name: 'paperColor', type: 'string', description: '纸色，sRGB #RRGGBB' }],
})
assert.deepStrictEqual(parseJsonSpec('- theme: string # 主题色'), {
  from: 'bullets',
  fields: [{ name: 'theme', type: 'string', description: '主题色' }],
})

/* ── 误报边界：只是提到 JSON、普通箭头说明、正文花括号、普通列表 ── */
for (const note of [
  'JSON 对象；json_type 校验',
  'NULL → 自动取内置封面',
  '格式 {a}-{b}',
  'unread / reading / finished / on_hold / abandoned',
  '- 只是普通列表\n- 没有类型也没有说明',
  '',
  null,
  undefined,
]) {
  assert.strictEqual(parseJsonSpec(note), null, `不应识别：${JSON.stringify(note)}`)
}

/* ── 引用切分 ── */
const segments = parseNoteRefs('→ books.id；一个书架记录对应一个原件')
assert.strictEqual(segments.length, 2)
assert.deepStrictEqual(segments[0], { text: '→ books.id', ref: { text: 'books.id', parts: ['books', 'id'] } })
assert.strictEqual(segments[1].text, '；一个书架记录对应一个原件')

/* 带库前缀：三段都保留 */
assert.deepStrictEqual(parseNoteRefs('→ main.users.id'), [
  { text: '→ main.users.id', ref: { text: 'main.users.id', parts: ['main', 'users', 'id'] } },
])

/* 引用解析：两段默认按「表.列」，库名存在时按「库.表」；目标不存在返回 null */
const fixture = {
  schemas: [{ name: 'main' }, { name: 'cache' }],
  tables: [{ schema: 'main', name: 'books' }, { schema: 'main', name: 'users' }, { schema: 'cache', name: 'tokens' }],
}
const resolve = (text) => resolveNoteRef(fixture, parseNoteRefs(text)[0].ref)
assert.deepStrictEqual(resolve('→ books.id'), { schemaName: 'main', table: 'books', column: 'id' })
assert.deepStrictEqual(resolve('→ main.users'), { schemaName: 'main', table: 'users' })
assert.deepStrictEqual(resolve('→ main.users.id'), { schemaName: 'main', table: 'users', column: 'id' })
assert.deepStrictEqual(resolve('→ cache.tokens'), { schemaName: 'cache', table: 'tokens' })
assert.strictEqual(resolve('→ missing.id'), null)

/* 没有引用时原样返回一段 */
assert.deepStrictEqual(parseNoteRefs('只有说明没有引用'), [{ text: '只有说明没有引用' }])
assert.deepStrictEqual(parseNoteRefs(''), [])
assert.deepStrictEqual(parseNoteRefs(null), [])

/* ── 展开后从说明里去掉重复的结构原文 ── */
const locatorNote = '续读位置载荷 JSON：{cfi, chapter, offset}'
assert.strictEqual(noteTextWithoutJsonSpec(locatorNote, parseJsonSpec(locatorNote)), '续读位置载荷 JSON：')

const coverNote = '封面结构：\n```json\n{ "url": "string" }\n```'
assert.strictEqual(noteTextWithoutJsonSpec(coverNote, parseJsonSpec(coverNote)), '封面结构：')

const bulletNote = 'JSON 对象；json_type 校验\n- theme: string // 主题色\n  - kind: string // 缩进子键\n- fontSize: integer'
assert.strictEqual(noteTextWithoutJsonSpec(bulletNote, parseJsonSpec(bulletNote)), 'JSON 对象；json_type 校验')

/* 没有结构时不改动原文 */
assert.strictEqual(noteTextWithoutJsonSpec('JSON 对象；json_type 校验', null), 'JSON 对象；json_type 校验')
assert.strictEqual(noteTextWithoutJsonSpec('', null), '')

console.log('verify-dbml-note: OK')
