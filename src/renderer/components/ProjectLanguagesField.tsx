import { useMemo, useState } from 'react'
import { APPLE_STORE_LANGUAGES, appleStoreLanguageName } from '../../shared/apple-store-languages'
import { getLocale } from '../i18n'
import { shellT } from '../messages/shell'
import { useLocale } from '../use-locale'

interface Props {
  /** 已选的 Apple locale shortcode（如 zh-Hans / en-US） */
  value: string[]
  onChange: (next: string[]) => void
}

/** 编辑项目 → 设备与语言：从 Apple App Store 本地化语言里多选支持语言 */
export function ProjectLanguagesField({ value, onChange }: Props) {
  useLocale()
  const [query, setQuery] = useState('')
  const locale = getLocale()
  const selected = useMemo(() => new Set(value), [value])
  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? APPLE_STORE_LANGUAGES.filter((item) =>
      item.en.toLowerCase().includes(keyword)
      || item.zh.toLowerCase().includes(keyword)
      || item.code.toLowerCase().includes(keyword))
    : APPLE_STORE_LANGUAGES

  const toggle = (code: string) => {
    onChange(selected.has(code) ? value.filter((item) => item !== code) : [...value, code])
  }

  return (
    <div className="field project-languages-field">
      <label>{shellT('supportedLanguages')}</label>
      <p className="field-hint">{shellT('supportedLanguagesHint')}</p>
      <div className="project-langs-bar">
        <input
          type="search"
          className="project-langs-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={shellT('languagesPlaceholder')}
          aria-label={shellT('languagesSearch')}
        />
        <span className="project-langs-count">{shellT('languagesSelected', { count: value.length })}</span>
        {value.length > 0 && (
          <button type="button" className="btn-soft project-langs-clear" onClick={() => onChange([])}>{shellT('clear')}</button>
        )}
      </div>
      <div className="project-langs-list" role="group" aria-label={shellT('supportedLanguages')}>
        {filtered.map((item) => {
          const on = selected.has(item.code)
          return (
            <button
              key={item.code}
              type="button"
              className={`project-lang${on ? ' active' : ''}`}
              aria-pressed={on}
              title={`${item.en} · ${item.code}`}
              onClick={() => toggle(item.code)}
            >
              <span className="project-lang-name">{appleStoreLanguageName(item, locale)}</span>
              <span className="project-lang-code">{item.code}</span>
            </button>
          )
        })}
        {filtered.length === 0 && <p className="project-langs-empty">{shellT('languagesNoMatch')}</p>}
      </div>
    </div>
  )
}
