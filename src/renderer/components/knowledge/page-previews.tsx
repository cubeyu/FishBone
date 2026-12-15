import { knowledgeMessages as t } from '../../messages/knowledge'
import { lazy, type ComponentType } from 'react'
import type { VaultFileType } from '../../../shared/file-types'
import { HtmlPreview } from './HtmlPreview'
import { PdfPreview } from './PdfPreview'
import { DocxPreview } from './DocxPreview'
import { XlsxPreview } from './XlsxPreview'
import { PptxPreview } from './PptxPreview'
import { DbmlPreview } from './DbmlPreview'
import type { PagePreviewProps } from './page-preview-props'

export type { PagePreviewProps } from './page-preview-props'

export interface PagePreviewDefinition {
  /** 对应 shared/file-types.ts 里的 type id */
  id: string
  Component: ComponentType<PagePreviewProps>
  /** 视图切换按钮文案 */
  pageLabel?: string
  sourceLabel?: string
  /** 是否需要向主进程要 fishbone-preview:// URL，默认需要 */
  needsPreviewUrl?: boolean
}

/** 标签通过 getter 读取当前语言，保持预览注册对象和组件引用稳定，不重建文档视图。 */
export const PAGE_PREVIEWS: Record<string, PagePreviewDefinition> = {
  html: {
    id: 'html',
    Component: HtmlPreview,
    get pageLabel() { return t('webPage') },
    get sourceLabel() { return t('source') },
    needsPreviewUrl: true,
  },
  pdf: {
    id: 'pdf',
    Component: PdfPreview,
    pageLabel: 'PDF',
    needsPreviewUrl: true,
  },
  docx: {
    id: 'docx',
    Component: DocxPreview,
    pageLabel: 'Word',
    needsPreviewUrl: true,
  },
  xlsx: {
    id: 'xlsx',
    Component: XlsxPreview,
    get pageLabel() { return t('spreadsheet') },
    needsPreviewUrl: true,
  },
  pptx: {
    id: 'pptx',
    Component: PptxPreview,
    get pageLabel() { return t('slides') },
    needsPreviewUrl: true,
  },
  /* 数据库结构：表结构 / ER 图两种视图，源码走面板统一切换；解析器在组件内懒加载 */
  dbml: {
    id: 'dbml',
    Component: DbmlPreview,
    get pageLabel() { return t('structure') },
    get sourceLabel() { return t('source') },
    needsPreviewUrl: false,
  },
}

/** 只有 file-types 里声明 preview: 'page' 且注册了组件时才走网页/预览视图 */
export function pagePreviewForType(type: VaultFileType | null): PagePreviewDefinition | null {
  if (!type) return null
  if (type.id === 'openapi') return OPENAPI_PREVIEW
  if (type.preview !== 'page') return null
  return PAGE_PREVIEWS[type.id] ?? null
}

/* OpenAPI 按「扩展名 + 文件名/正文特征」识别，不是单独的扩展名，所以单独注册；组件按需加载 */
const LazyOpenApiPreview = lazy(async () => {
  const module = await import('./OpenApiPreview')
  return { default: module.OpenApiPreview }
})

/** API 预览同样延迟取标签，语言切换只更新显示，不重新导入或解析文件。 */
export const OPENAPI_PREVIEW: PagePreviewDefinition = {
  id: 'openapi',
  Component: LazyOpenApiPreview as unknown as ComponentType<PagePreviewProps>,
  get pageLabel() { return t('endpoints2') },
  get sourceLabel() { return t('source') },
  needsPreviewUrl: false,
}
