import { getLocale } from '../../i18n'

/** 取路径最后一段（同时兼容 Windows `\` 与 POSIX `/`） */
export const baseName = (value: string): string => {
  const trimmed = value.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || value
}

/** 取小写扩展名（含点）；没有扩展名时返回空串 */
export const extName = (value: string): string => {
  const name = baseName(value)
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index).toLowerCase() : ''
}

/** 知识库页面用到的日期与体积格式化 */
export const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(getLocale()) : '—')

export const formatSize = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
