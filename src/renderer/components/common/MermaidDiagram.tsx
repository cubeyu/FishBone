import { taskT } from '../../messages/tasks'
import { useEffect, useRef, useState } from 'react'

interface MermaidDiagramProps {
  /** mermaid 源码（不含 ``` 围栏） */
  source: string
  className?: string
  /** 点击节点（表 / 流程框）时的回调；节点 id 由 mermaid 从标识符生成 */
  onNodeClick?: (nodeId: string) => void
  /** SVG 已插入 DOM 后触发；需要量测尺寸的父组件用它来算缩放 */
  onRendered?: () => void
}

let sequence = 0

/** 跟随 :root[data-theme] 的明暗，mermaid 需要在初始化时指定主题 */
export function useAppTheme(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const [theme, setTheme] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

/**
 * 把 mermaid 源码渲染成内联 SVG。mermaid 体积大，首次用到时才动态加载。
 * 文档内容与同步来的设计数据都来自用户 / Agent，securityLevel 固定 strict（不执行任何脚本）。
 * 节点点击用事件委托读取 data-id，不依赖 mermaid 的 click 回调（strict 下会被剥离）。
 */
export function MermaidDiagram({ source, className, onNodeClick, onRendered }: MermaidDiagramProps) {
  const idRef = useRef<string>(`mermaid-${++sequence}`)
  const theme = useAppTheme()
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const onNodeClickRef = useRef(onNodeClick)
  onNodeClickRef.current = onNodeClick

  useEffect(() => {
    let alive = true
    setSvg(null)
    setError(null)
    const unique = `${idRef.current}-${Date.now()}`
    ;(async () => {
      try {
        const { default: mermaid } = await import('mermaid')
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: theme === 'dark' ? 'dark' : 'neutral',
          fontFamily: '-apple-system, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif',
          fontSize: 13,
          er: { useMaxWidth: false },
          flowchart: { useMaxWidth: false },
        })
        const result = await mermaid.render(unique, source)
        if (alive) setSvg(result.svg)
      } catch (reason) {
        if (alive) setError(reason instanceof Error ? reason.message : String(reason))
      }
    })()
    return () => { alive = false }
  }, [source, theme])

  useEffect(() => {
    if (svg && onRendered) {
      const id = requestAnimationFrame(() => onRendered())
      return () => cancelAnimationFrame(id)
    }
    return undefined
  }, [svg, onRendered])

  if (error) {
    return <pre className={`md-code mermaid-error${className ? ` ${className}` : ''}`}>{taskT('diagramFailed', { error, source })}</pre>
  }
  if (!svg) return <div className={`mermaid-loading${className ? ` ${className}` : ''}`}>{taskT('diagramLoading')}</div>
  /* strict 模式下 mermaid 输出不含脚本；SVG 内的 style 与 click 回调都已剥离 */
  return (
    <div
      className={`mermaid-svg${onNodeClick ? ' clickable' : ''}${className ? ` ${className}` : ''}`}
      dangerouslySetInnerHTML={{ __html: svg }}
      onClick={(event) => {
        const handler = onNodeClickRef.current
        if (!handler) return
        const target = (event.target as HTMLElement).closest('[data-id]')
        const id = target?.getAttribute('data-id')
        if (id) handler(id)
      }}
    />
  )
}
