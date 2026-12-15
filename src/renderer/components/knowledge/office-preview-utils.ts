import { knowledgeMessages as t } from '../../messages/knowledge'
import { formatSize } from './format'

/** Office 预览要把整个文件读进内存解析，超过这个体积引导用默认应用打开 */
export const OFFICE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024

export async function fetchPreviewBytes(url: string, maxBytes = OFFICE_PREVIEW_MAX_BYTES): Promise<ArrayBuffer> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(t('readHttpError', { status: response.status }))

  const length = Number(response.headers.get('content-length') || 0)
  if (length > maxBytes) {
    throw new Error(t('previewSizeLimit', { size: formatSize(length), limit: formatSize(maxBytes) }))
  }

  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > maxBytes) {
    throw new Error(t('previewSizeLimit', { size: formatSize(buffer.byteLength), limit: formatSize(maxBytes) }))
  }
  return buffer
}

export function describePreviewError(cause: unknown): string {
  if (cause instanceof Error && cause.message) {
    if (/central directory|zip|corrupt|invalid/i.test(cause.message)) {
      return t('unableToParseThisFileItMayBe')
    }
    if (/password|encrypted/i.test(cause.message)) {
      return t('encryptedFilesCannotBePreviewedOpenThisFile')
    }
    return cause.message
  }
  return t('unableToParseThisFileOpenItIn')
}
