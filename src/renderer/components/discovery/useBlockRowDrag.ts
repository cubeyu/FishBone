import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'

/** Flat-list pointer drag for filter layout blocks, modeled on the project meta field grip. */
function gapAt(list: HTMLElement[], y: number) {
  for (let i = 0; i < list.length; i++) {
    const rect = list[i].getBoundingClientRect()
    if (y < rect.top + rect.height / 2) return i
  }
  return list.length
}

function moveBlock<T>(blocks: T[], from: number, gap: number) {
  if (!blocks[from] || gap < 0 || gap > blocks.length) return null
  const position = gap > from ? gap - 1 : gap
  if (position === from) return null
  const next = blocks.slice()
  next.splice(from, 1)
  next.splice(position, 0, blocks[from])
  return { blocks: next, position }
}

function createDragPreview(source: HTMLElement, rect: DOMRect) {
  const preview = source.cloneNode(true) as HTMLElement
  preview.classList.add('dash-meta-drag-preview', 'dr-block-drag-preview')
  preview.inert = true
  preview.setAttribute('aria-hidden', 'true')
  preview.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'))
  preview.style.width = `${rect.width}px`
  preview.style.height = `${rect.height}px`
  const inputs = source.querySelectorAll('input')
  preview.querySelectorAll('input').forEach((input, index) => { input.value = inputs[index].value })
  const line = document.createElement('div')
  line.className = 'dash-meta-drop-line'
  line.setAttribute('aria-hidden', 'true')
  document.body.append(preview, line)
  return { preview, line }
}

interface BlockRowDragOptions {
  rowSelector?: string
  editorSelector?: string
  scrollerSelector?: string
}

export function useBlockRowDrag<T>(
  blocks: T[],
  onMove: (next: T[], at: number) => void,
  options: BlockRowDragOptions = {},
) {
  const rowSelector = options.rowSelector ?? '.dr-block-row'
  const editorSelector = options.editorSelector ?? '.dr-block-editor'
  const scrollerSelector = options.scrollerSelector ?? '.dr-workbench-body'
  const cancel = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => cancel.current?.(), [blocks])

  function step(from: number, direction: -1 | 1) {
    if (cancel.current) return
    const result = moveBlock(blocks, from, from + (direction > 0 ? 2 : -1))
    if (result) onMove(result.blocks, result.position)
  }

  function begin(event: ReactPointerEvent<HTMLButtonElement>, from: number) {
    if (event.button !== 0 || !event.isPrimary || cancel.current) return
    const handle: HTMLButtonElement = event.currentTarget
    const source = handle.closest<HTMLElement>(rowSelector)
    const editor = handle.closest<HTMLElement>(editorSelector)
    const scroller = handle.closest<HTMLElement>(scrollerSelector)
    if (!source || !editor || !scroller) return
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    editor.classList.add('dr-block-dragging')
    handle.focus({ preventScroll: true })
    const { pointerId, clientX: startX, clientY: startY } = event
    const rect = source.getBoundingClientRect()
    const offsetX = startX - rect.left, offsetY = startY - rect.top
    try { handle.setPointerCapture(pointerId) } catch { /* synthetic pointer probes */ }
    const controller = new AbortController()
    const { signal } = controller
    let x = startX, y = startY, frame = 0
    let overlay: ReturnType<typeof createDragPreview> | null = null
    let move: ReturnType<typeof moveBlock<T>> = null
    let gap = -1
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false

    function rows() { return Array.from(editor!.querySelectorAll<HTMLElement>(rowSelector)) }

    function clearTarget() {
      gap = -1
      move = null
      if (overlay) overlay.line.hidden = true
    }

    function locate() {
      const element = document.elementFromPoint(x, y)
      if (!element || !editor!.contains(element)) { clearTarget(); return }
      const list = rows()
      const nextGap = gapAt(list, y)
      if (nextGap === gap) return
      gap = nextGap
      move = moveBlock(blocks, from, gap)
      if (!overlay) return
      if (!move) { overlay.line.hidden = true; return }
      const target = list[gap] ?? list[list.length - 1]
      if (!target) { overlay.line.hidden = true; return }
      const targetRect = target.getBoundingClientRect()
      const edge = gap < list.length ? targetRect.top - 4 : targetRect.bottom + 4
      const extension = 12
      overlay.line.hidden = false
      overlay.line.style.width = `${targetRect.width + 2 * extension}px`
      overlay.line.style.transform = `translate3d(${targetRect.left - extension}px, ${edge - 1}px, 0)`
    }

    function paint() {
      frame = 0
      if (!overlay) return
      const bounds = scroller!.getBoundingClientRect()
      if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const edge = Math.max(0, y - bounds.bottom + 36) - Math.max(0, bounds.top + 36 - y)
        const before = scroller!.scrollTop
        if (edge) scroller!.scrollTop += edge / 3
        if (before !== scroller!.scrollTop) frame = requestAnimationFrame(paint)
      }
      locate()
      const left = Math.max(0, Math.min(x - offsetX, window.innerWidth - rect.width))
      const top = rect.height > window.innerHeight ? y - offsetY : Math.max(0, Math.min(y - offsetY, window.innerHeight - rect.height))
      overlay.preview.style.translate = `${left}px ${top}px`
    }

    function finish() {
      controller.abort()
      cancelAnimationFrame(frame)
      overlay?.preview.remove()
      overlay?.line.remove()
      source!.classList.remove('meta-drag-source')
      editor!.classList.remove('dr-block-dragging')
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      cancel.current = null
    }

    cancel.current = finish
    handle.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      x = e.clientX; y = e.clientY
      window.getSelection()?.removeAllRanges()
      if (!overlay) {
        if (Math.hypot(x - startX, y - startY) < 4) return
        overlay = createDragPreview(source, rect)
        source.classList.add('meta-drag-source')
        if (!reducedMotion) requestAnimationFrame(() => overlay?.preview.classList.add('lifted'))
        paint()
        return
      }
      if (!frame) frame = requestAnimationFrame(paint)
    }, { signal })
    handle.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return
      x = e.clientX; y = e.clientY
      if (overlay) locate()
      const result = move
      finish()
      if (result) onMove(result.blocks, result.position)
    }, { signal })
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      handle.addEventListener(type, e => { if (e.pointerId === pointerId) finish() }, { signal })
    }
    window.addEventListener('blur', () => finish(), { signal })
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation(); finish()
    }, { capture: true, signal })
  }

  return { begin, step }
}
