import { knowledgeMessages as t } from '../../messages/knowledge'
import { useEffect, useMemo, useRef } from 'react'
import {
  highlightTextLines, TEXT_PREVIEW_MAX_LINES, type TextToken,
} from '../../../shared/text-highlight'
import { textLanguage } from '../../../shared/file-types'
import { extName } from './format'

/**
 * 只读文本预览：行号 + YAML/JSON 键与注释高亮，超大文本按行数截断。
 * reveal：传一段文本时滚到第一次命中的行并标出来（DBML 切库时定位到该库的段落）。
 */
export function TextFileView({ path, content, reveal }: { path: string; content: string; reveal?: string }) {
  const view = useMemo(() => {
    const ext = extName(path)
    const language = textLanguage(ext)
    // 去掉 BOM、统一换行，再按行切分；末尾换行不额外占一行
    const normalized = (content.charCodeAt(0) === 0xfeff ? content.slice(1) : content).replace(/\r\n?/g, '\n')
    const all = normalized.split('\n')
    if (all.length > 1 && all[all.length - 1] === '') all.pop()
    const lines = all.slice(0, TEXT_PREVIEW_MAX_LINES)
    return {
      label: (ext.replace('.', '') || 'TEXT').toUpperCase(),
      total: all.length,
      lines,
      tokens: highlightTextLines(lines, language),
    }
  }, [path, content])

  const truncated = view.lines.length < view.total
  const scrollRef = useRef<HTMLDivElement>(null)
  /* 命中的第一行：后续切库换成新的一组行，滚动位置跟着走 */
  const revealLine = useMemo(() => {
    if (!reveal) return 0
    const index = view.lines.findIndex((line) => line.includes(reveal))
    return index < 0 ? 0 : index + 1
  }, [reveal, view])

  useEffect(() => {
    const root = scrollRef.current
    if (!root || !revealLine) return
    const target = root.querySelector<HTMLElement>(`[data-line="${revealLine}"]`)
    if (!target) return
    /* 手动算位置而不是 scrollIntoView：后者会连带滚动外层容器，把整页跳走 */
    root.scrollTo({ top: Math.max(target.offsetTop - root.clientHeight / 3, 0), behavior: 'smooth' })
  }, [revealLine])

  return (
    <div className="kb-text">
      <div className="kb-text-bar">
        <span className="kb-text-lang">{view.label}</span>
        <span className="kb-text-count">{t('lineCount', { count: view.total })}</span>
        <span className="kb-text-readonly">{t('readOnlyPreview')}</span>
      </div>

      <div className="kb-text-scroll" ref={scrollRef}>
        <pre className="kb-text-code" aria-label={t('fileContent', { type: view.label })}>
          {view.lines.map((_, index) => (
            <span
              className={`kb-text-line${revealLine === index + 1 ? ' is-reveal' : ''}`}
              key={index}
              data-line={index + 1}
            >
              <span className="kb-text-ln" aria-hidden="true">{index + 1}</span>
              <span className="kb-text-src">
                {renderTokens(view.tokens[index])}
              </span>
            </span>
          ))}
        </pre>
      </div>

      {truncated && (
        <p className="kb-text-note">{t('textTruncated', { count: TEXT_PREVIEW_MAX_LINES, total: view.total })}</p>
      )}
    </div>
  )
}

/** 普通文本不带包装类，只有键 / 注释 / 结构性符号需要着色 */
function renderTokens(tokens: TextToken[]) {
  return tokens.map((token, index) => (
    token.kind === 'plain'
      ? <span key={index}>{token.text}</span>
      : <span key={index} className={`kb-tk-${token.kind}`}>{token.text}</span>
  ))
}
