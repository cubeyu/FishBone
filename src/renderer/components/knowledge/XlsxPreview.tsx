import { knowledgeMessages as t } from '../../messages/knowledge'
import { useEffect, useState } from 'react'
import { PreviewShell, type PreviewStatus } from './PreviewShell'
import type { PagePreviewProps } from './page-preview-props'
import { describePreviewError, fetchPreviewBytes } from './office-preview-utils'

const MAX_ROWS = 500
const MAX_COLS = 60
const MAX_SHEETS = 20

interface SheetTable {
  name: string
  rows: string[][]
  columns: number
  truncated: boolean
}

/** .xlsx / .xls 用 SheetJS 解析，按工作表渲染成 HTML 表格 */
export function XlsxPreview({ url, error }: PagePreviewProps) {
  const [status, setStatus] = useState<PreviewStatus>('loading')
  const [message, setMessage] = useState('')
  const [sheets, setSheets] = useState<SheetTable[]>([])
  const [active, setActive] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!url) {
      setStatus(error ? 'error' : 'loading')
      setMessage(error)
      return
    }

    let cancelled = false
    setStatus('loading')
    setMessage('')
    setSheets([])
    setActive(0)

    void (async () => {
      try {
        const buffer = await fetchPreviewBytes(url)
        const XLSX = await import('xlsx')
        if (cancelled) return

        const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' })
        const parsed = workbook.SheetNames.slice(0, MAX_SHEETS).map((name): SheetTable => {
          const sheet = workbook.Sheets[name]
          const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
            header: 1,
            raw: false,
            defval: '',
            blankrows: false,
          })
          const rows = matrix.slice(0, MAX_ROWS).map((row) => (
            row.slice(0, MAX_COLS).map((cell) => (cell == null ? '' : String(cell)))
          ))
          const columns = rows.reduce((max, row) => Math.max(max, row.length), 0)
          return {
            name,
            rows,
            columns,
            truncated: matrix.length > MAX_ROWS || matrix.some((row) => row.length > MAX_COLS),
          }
        })
        if (parsed.length === 0) throw new Error(t('noWorksheetsInThisWorkbook'))
        if (!cancelled) {
          setSheets(parsed)
          setStatus('ready')
        }
      } catch (cause) {
        if (cancelled) return
        setStatus('error')
        setMessage(describePreviewError(cause))
      }
    })()

    return () => { cancelled = true }
  }, [url, reloadKey, error])

  const current = sheets[active]

  return (
    <PreviewShell
      label={t('spreadsheet')}
      hint={t('readOnlyPreview')}
      status={status}
      error={message}
      onReload={() => setReloadKey((key) => key + 1)}
    >
      <div className="kb-xlsx">
        {sheets.length > 1 && (
          <div className="kb-sheet-tabs">
            {sheets.map((sheet, index) => (
              <button
                key={sheet.name}
                type="button"
                className={`kb-sheet-tab${index === active ? ' on' : ''}`}
                onClick={() => setActive(index)}
              >{sheet.name}</button>
            ))}
          </div>
        )}
        <div className="kb-sheet-scroll">
          {current && current.rows.length > 0 ? (
            <table className="kb-sheet-table">
              <thead>
                <tr>
                  <th className="kb-sheet-corner" />
                  {Array.from({ length: current.columns }, (_, index) => (
                    <th key={index}>{columnName(index)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {current.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    <th>{rowIndex + 1}</th>
                    {Array.from({ length: current.columns }, (_, columnIndex) => (
                      <td key={columnIndex}>{row[columnIndex] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : status === 'ready' ? (
            <div className="kb-page-empty">{t('emptyWorksheet')}</div>
          ) : null}
        </div>
        {current?.truncated && (
          <p className="kb-sheet-note">{t('sheetTruncated', { rows: MAX_ROWS, columns: MAX_COLS })}</p>
        )}
      </div>
    </PreviewShell>
  )
}

/** 0 → A，25 → Z，26 → AA */
function columnName(index: number): string {
  let value = index
  let name = ''
  do {
    name = String.fromCharCode(65 + (value % 26)) + name
    value = Math.floor(value / 26) - 1
  } while (value >= 0)
  return name
}
