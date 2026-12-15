import { knowledgeMessages as t } from '../messages/knowledge'
import React, { useEffect, useState } from 'react'
import { markdownBlocks, markdownLines } from '../../shared/markdown-outline'
import { MermaidDiagram } from './common/MermaidDiagram'

interface RenderOptions {
  /** 把文档内的相对路径转成可加载的 URL（图片/视频） */
  resolveMedia?: (relativePath: string) => string
  /** 点击媒体：用于放大预览 */
  onMediaClick?: (relativePath: string, kind: 'image' | 'video') => void
  /** 右键媒体：用于弹出上下文菜单 */
  onMediaContextMenu?: (relativePath: string, kind: 'image' | 'video', event: React.MouseEvent) => void
  /** 双链解析：用于判断目标文档是否存在（不存在时降级为不可点样式）；不传则不判断 */
  resolveWikiLink?: (target: string) => { resolved: boolean } | null
  /** 点击双链：target 为文档名，可能带 #标题 */
  onWikiLinkClick?: (target: string) => void
  /** 段落内的单换行保留为换行（详情预览的键值行 / 手写换行更需要原始换行；正文默认拼成一段） */
  softBreaks?: boolean
}

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i

/** 极简 Markdown 渲染：标题 / 列表 / 表格 / 代码 / 引用 / 分割线 / 链接 / 强调 / 双链 / 图片 / 视频 */
export function renderMarkdown(source: string, options: RenderOptions = {}): React.ReactNode[] {
  const lines = markdownLines(source)
  const blocks: React.ReactNode[] = []
  const structure = new Map(Array.from(markdownBlocks(lines), block => [block.start, block] as const))
  let i = 0
  let key = 0

  const pushParagraph = (buffer: string[]) => {
    if (buffer.length === 0) return
    blocks.push(
      <p key={`p${key++}`}>
        {options.softBreaks
          ? buffer.map((line, index) => (
            <React.Fragment key={index}>
              {index > 0 && <br />}
              {inline(line, 0, options)}
            </React.Fragment>
          ))
          : inline(buffer.join(' '), 0, options)}
      </p>,
    )
    buffer.length = 0
  }

  const paragraph: string[] = []

  while (i < lines.length) {
    const line = lines[i]

    const block = structure.get(i)
    if (block?.kind === 'frontmatter') { i = block.end; continue }
    // 搜索定位、右侧目录和正文共用围栏边界与标题 id。
    if (block?.kind === 'fence') {
      pushParagraph(paragraph)
      const [, opening, info] = line.trimStart().match(/^(`{3,}|~{3,})(.*)$/)!
      const lang = info.trim().split(/\s+/)[0]
      const closed = block.end - 1 > i && new RegExp(`^ {0,3}${opening[0]}{${opening.length},}\\s*$`).test(lines[block.end - 1])
      const code = lines.slice(i + 1, closed ? block.end - 1 : block.end)
      i = block.end
      /* mermaid 围栏渲染成图（ER 图 / 流程图 / 时序图）；未闭合的围栏仍按源码展示 */
      if (lang === 'mermaid' && closed && code.join('\n').trim()) {
        blocks.push(<MermaidDiagram key={`m${key++}`} source={code.join('\n')} />)
        continue
      }
      blocks.push(
        <pre key={`c${key++}`} className="md-code">
          {lang && <span className="md-code-lang">{lang}</span>}
          <code>{code.join('\n')}</code>
        </pre>,
      )
      continue
    }

    // 空行
    if (!line.trim()) { pushParagraph(paragraph); i += 1; continue }

    // 分割线
    if (/^(---|\*\*\*|___)\s*$/.test(line)) {
      pushParagraph(paragraph)
      blocks.push(<hr key={`h${key++}`} className="md-hr" />)
      i += 1
      continue
    }

    // 标题
    if (block?.kind === 'heading') {
      pushParagraph(paragraph)
      const meta = block.heading
      const level = meta.level
      const headingText = line.trimStart().replace(/^#{1,6}(?:\s+|$)/, '').replace(/\s+#+\s*$/, '')
      blocks.push(
        React.createElement(
          `h${level}`,
          { key: `t${key++}`, id: meta.id, className: `md-h md-h${level}` },
          inline(headingText, 0, options),
        ),
      )
      i += 1
      continue
    }

    // 引用
    if (/^>\s?/.test(line)) {
      pushParagraph(paragraph)
      const quote: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^>\s?/, '')); i += 1 }
      blocks.push(<blockquote key={`q${key++}`} className="md-quote">{inline(quote.join(' '), 0, options)}</blockquote>)
      continue
    }

    // 有序 / 无序列表（支持缩进嵌套与 - [ ] 任务项）
    if (LIST_ITEM.test(line)) {
      pushParagraph(paragraph)
      const flat: ListItemNode[] = []
      while (i < lines.length) {
        const item = lines[i].match(LIST_ITEM)
        if (item) {
          const marker = item[2]
          const ordered = /\d/.test(marker)
          let text = item[3]
          let task: ListItemNode['task'] = null
          const badge = text.match(/^\[([ xX])\]\s+(.*)$/)
          if (badge) {
            task = badge[1].toLowerCase() === 'x' ? 'done' : 'todo'
            text = badge[2]
          }
          flat.push({
            indent: item[1].replace(/\t/g, '  ').length,
            ordered,
            number: ordered ? Number.parseInt(marker, 10) : 1,
            task,
            text,
            children: [],
          })
          i += 1
          continue
        }
        // 续行：缩进 ≥2 的普通文本并回上一项，保持段落整洁
        const previous = flat[flat.length - 1]
        if (previous && structure.get(i)?.kind === 'line' && lines[i].trim() && /^\s{2,}\S/.test(lines[i])) {
          previous.text = `${previous.text} ${lines[i].trim()}`
          i += 1
          continue
        }
        break
      }
      blocks.push(renderList(nestList(flat), `l${key++}`, options))
      continue
    }

    // 表格（GFM 管道表格：表头 + 分隔行 + 数据行）
    const table = tableAt(lines, i)
    if (table) {
      pushParagraph(paragraph)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      blocks.push(renderTable(table.header, table.align, rows, key++, options))
      continue
    }

    paragraph.push(line)
    i += 1
  }
  pushParagraph(paragraph)
  return blocks
}

const LIST_ITEM = /^(\s*)([-*+]|\d+\.)\s+(.*)$/

interface ListItemNode {
  /** 缩进空格数，用于推断层级 */
  indent: number
  ordered: boolean
  number: number
  task: 'done' | 'todo' | null
  text: string
  children: ListItemNode[]
}

/** 按缩进把扁平列表项组装成层级树 */
function nestList(items: ListItemNode[]): ListItemNode[] {
  const roots: ListItemNode[] = []
  const stack: ListItemNode[] = []
  for (const item of items) {
    while (stack.length > 0 && stack[stack.length - 1].indent >= item.indent) stack.pop()
    if (stack.length === 0) roots.push(item)
    else stack[stack.length - 1].children.push(item)
    stack.push(item)
  }
  return roots
}

/** 渲染列表（含嵌套与任务勾选框；勾选框只读，改状态请编辑 Markdown） */
function renderList(items: ListItemNode[], keyPrefix: string, options: RenderOptions): React.ReactNode {
  if (items.length === 0) return null
  const ordered = items[0].ordered
  const start = ordered && items[0].number > 1 ? items[0].number : undefined
  return React.createElement(
    ordered ? 'ol' : 'ul',
    { key: keyPrefix, className: 'md-list', ...(start ? { start } : {}) },
    items.map((item, index) => (
      <li key={`${keyPrefix}-${index}`} className={item.task ? `md-task-item${item.task === 'done' ? ' done' : ''}` : undefined}>
        {item.task && (
          <span className={`md-task-box${item.task === 'done' ? ' checked' : ''}`} aria-hidden="true">
            {item.task === 'done' ? CHECK_ICON : null}
          </span>
        )}
        <span className="md-li-text">{inline(item.text, 0, options)}</span>
        {item.children.length > 0 && renderList(item.children, `${keyPrefix}-${index}`, options)}
      </li>
    )),
  )
}

const CHECK_ICON = (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
)

type CellAlign = 'left' | 'center' | 'right' | undefined

/** 识别 index 处的管道表格头；返回表头单元格与对齐方式，否则 null */
function tableAt(lines: string[], index: number): { header: string[]; align: CellAlign[] } | null {
  const head = lines[index]
  const delimiter = lines[index + 1]
  if (!head || !delimiter) return null
  if (!head.includes('|') || !delimiter.includes('|')) return null
  if (!/^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(delimiter)) return null
  const header = splitTableRow(head)
  const align = splitTableRow(delimiter).map<CellAlign>((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return undefined
  })
  if (header.length !== align.length) return null
  return { header, align }
}

/** 拆一行表格：支持 \| 转义，去掉首尾管道，单元格内部保留空白 */
function splitTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cell = ''
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (char === '\\' && body[index + 1] === '|') { cell += '|'; index += 1; continue }
    if (char === '|') { cells.push(cell.trim()); cell = ''; continue }
    cell += char
  }
  cells.push(cell.trim())
  return cells
}

/** 渲染表格：表头 + 数据行，列对齐按分隔行定义 */
function renderTable(
  header: string[],
  align: CellAlign[],
  rows: string[][],
  key: number,
  options: RenderOptions,
): React.ReactNode {
  const cell = (tag: 'th' | 'td', text: string, column: number, rowKey: string) =>
    React.createElement(
      tag,
      { key: rowKey, style: align[column] ? { textAlign: align[column] } : undefined },
      inline(text, 0, options),
    )

  return (
    <div key={`tb${key}`} className="md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>{header.map((text, column) => cell('th', text, column, `h${column}`))}</tr>
        </thead>
        {rows.length > 0 && (
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {header.map((_, column) => cell('td', row[column] ?? '', column, `c${column}`))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </div>
  )
}

/** 行内标记：粗体 / 斜体 / 行内代码 / 删除线 / 链接 / [[双链]] */
function inline(text: string, depth = 0, options: RenderOptions = {}): React.ReactNode[] {
  if (depth > 4) return [text]
  const nodes: React.ReactNode[] = []
  const pattern = /(!\[[^\]]*\]\([^)]+\)|\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)|~~[^~]+~~|\*[^*]+\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]

    if (token.startsWith('![')) {
      const media = token.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
      if (media) {
        const alt = media[1]
        const raw = media[2].trim()
        const url = /^(https?:|data:)/i.test(raw) ? raw : (options.resolveMedia?.(raw) ?? raw)
        if (VIDEO_EXT.test(raw)) {
          nodes.push(
            <span
              key={`v${key++}`}
              className="md-media md-media-video"
              onClick={() => options.onMediaClick?.(raw, 'video')}
              onContextMenu={(event) => options.onMediaContextMenu?.(raw, 'video', event)}
            >
              <video src={url} controls preload="metadata" className="md-video" onClick={(event) => event.stopPropagation()} />
              {alt && <span className="md-media-caption">{alt}</span>}
            </span>,
          )
        } else {
          nodes.push(
            <span
              key={`m${key++}`}
              className="md-media md-media-image"
              title={t('clickToEnlarge')}
              onClick={() => options.onMediaClick?.(raw, 'image')}
              onContextMenu={(event) => options.onMediaContextMenu?.(raw, 'image', event)}
            >
              <BrokenImage alt={alt} src={url} />
              {alt && <span className="md-media-caption">{alt}</span>}
            </span>,
          )
        }
      } else nodes.push(token)
    } else if (token.startsWith('**')) nodes.push(<strong key={`b${key++}`}>{token.slice(2, -2)}</strong>)
    else if (token.startsWith('`')) nodes.push(<code key={`i${key++}`} className="md-inline-code">{token.slice(1, -1)}</code>)
    else if (token.startsWith('[[')) {
      // [[文档]] / [[文档|别名]] / [[文档#标题]]
      const body = token.slice(2, -2)
      const [rawTarget, rawAlias] = body.split('|')
      const target = (rawTarget ?? '').trim()
      const docPart = target.split('#')[0].trim()
      const label = (rawAlias ?? '').trim() || docPart
      const exists = options.resolveWikiLink ? options.resolveWikiLink(docPart)?.resolved !== false : true
      const clickable = exists && Boolean(options.onWikiLinkClick)
      nodes.push(
        <span
          key={`w${key++}`}
          className={`md-wikilink${exists ? '' : ' unresolved'}${clickable ? ' clickable' : ''}`}
          role={clickable ? 'link' : undefined}
          tabIndex={clickable ? 0 : undefined}
          title={exists ? t('jumpToDocument', { name: label }) : t('missingDocument', { path: docPart })}
          onClick={clickable ? (event) => { event.stopPropagation(); options.onWikiLinkClick?.(target) } : undefined}
          onKeyDown={clickable ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); options.onWikiLinkClick?.(target) }
          } : undefined}
        >{label}</span>,
      )
    }
    else if (token.startsWith('~~')) nodes.push(<del key={`d${key++}`}>{token.slice(2, -2)}</del>)
    else if (token.startsWith('[')) {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (link) {
        const external = /^(https?:|mailto:)/i.test(link[2])
        nodes.push(
          <a
            key={`a${key++}`}
            href={external ? link[2] : undefined}
            className="md-link"
            onClick={external ? (event) => { event.preventDefault(); window.open(link[2], '_blank') } : undefined}
          >{link[1]}</a>,
        )
      } else nodes.push(token)
    } else nodes.push(<em key={`e${key++}`}>{token.slice(1, -1)}</em>)

    last = match.index + token.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

/** 图片占位：加载失败时显示图标与文件名，图标垂直居中、左右留白 */
function BrokenImage({ src, alt }: { src: string; alt: string }) {
  const [broken, setBroken] = useState(false)

  useEffect(() => { setBroken(false) }, [src])

  if (broken) {
    return (
      <span className="md-image-broken">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="9" cy="10" r="1.6" />
          <path d="m5 19 5.5-5.5a1.4 1.4 0 0 1 2 0L17 18" />
          <path d="M15.5 9.5h.01" />
          <path d="m3 3 18 18" />
        </svg>
        <span className="md-image-broken-name">{alt || t('image')}</span>
      </span>
    )
  }
  return <img src={src} alt={alt} className="md-image" loading="lazy" onError={() => setBroken(true)} />
}
