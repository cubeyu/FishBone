import type {
  CaptureItem, CapturePreloadApi, CaptureState,
} from '../../shared/capture'
import { BUG_STATUS_OPTIONS, REQUIREMENT_STATUS_OPTIONS, optionLabel } from '../../shared/task-enums'
import { enumLabel, getLocale, messages, subscribeLocale } from '../i18n'
import { companionMessages } from '../messages/companions'

declare global {
  interface Window { fishboneCapture?: CapturePreloadApi }
}

const api = window.fishboneCapture
const root = document.getElementById('app')
if (!root) throw new Error('capture window is missing #app')

/** 词表按稳定类型取值，翻译只发生在展示时。 */
const t = messages(companionMessages)
/** 当前卡片的局部文案刷新器；重建卡片时释放，不遍历用户内容。 */
const textBindings: Array<() => void> = []
/** 将节点的文本或指定属性绑定到译文；返回原节点，不改变焦点与输入值。 */
function localized<T extends HTMLElement>(node: T, read: () => string, attribute?: string): T {
  const refresh = () => { if (attribute) node.setAttribute(attribute, read()); else node.textContent = read() } // 只刷新开发者声明的展示字段。
  textBindings.push(refresh)
  refresh()
  return node
}
const DEFAULT_AUTO_CONFIRM_SECONDS = 5
const CONTENT_MAX_HEIGHT = 220

let state: CaptureState = {
  pending: [],
  collapsed: false,
  theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  autoConfirm: { enabled: true, seconds: DEFAULT_AUTO_CONFIRM_SECONDS },
}
let selectedId: string | undefined
/** 唯一可编辑的字段；身份、类型与状态由主进程保存。 */
let draft: { summary: string } | undefined
let renderedId: string | undefined
let busy = false
/** 按提议隔离失败，翻页后仍阻止该条自动重试。 */
const failures = new Map<string, () => string>()
let autoLabel: HTMLElement | null = null
let autoTimer: number | undefined
let autoRemaining = DEFAULT_AUTO_CONFIRM_SECONDS
let autoSeconds = DEFAULT_AUTO_CONFIRM_SECONDS
let autoItemId: string | undefined
let autoPaused = false
let resizeFrame = 0

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function applyTheme(value: CaptureState): void {
  document.documentElement.dataset.theme = value.theme
}

function selected(): CaptureItem | undefined {
  return state.pending.find((item) => item.id === selectedId) ?? state.pending[0]
}

function indexOf(item: CaptureItem): number {
  return state.pending.findIndex((row) => row.id === item.id)
}

function syncDraft(item: CaptureItem | undefined): void {
  if (!item) {
    renderedId = undefined
    draft = undefined
    return
  }
  if (renderedId === item.id) return
  renderedId = item.id
  selectedId = item.id
  if (item.action === 'capture') {
    draft = { summary: item.summary }
  } else {
    draft = undefined
  }
}

function logo(): HTMLImageElement {
  const image = document.createElement('img')
  image.className = 'logo'
  image.src = './branding/app-icon-dock.png'
  image.alt = 'FishBone'
  return image
}

function kindBadge(item: CaptureItem): HTMLElement {
  const box = el('span', 'kind')
  const dot = el('span', 'dot')
  dot.dataset.kind = item.action === 'close' ? 'close' : item.kind
  box.append(dot, localized(el('span'), () => item.action === 'close' ? t(item.taskKind === 'bug' ? 'closeBug' : item.taskKind === 'requirement' ? 'closeRequirement' : 'closeTask') : t(item.kind)))
  return box
}

function head(item: CaptureItem | undefined): HTMLElement {
  const box = el('div', 'head')
  box.append(logo())
  if (item?.source) box.append(el('span', 'credential', item.source))
  const meta = el('div', 'meta')
  if (item) meta.append(kindBadge(item))
  if (item) {
    const project = localized(el('span', 'project'), () => item.projectName || t('missingProject'))
    localized(project, () => item.projectName || t('missingProject'), 'title')
    meta.append(project)
  }
  box.append(meta)
  return box
}

function select(index: number): void {
  if (busy) return
  const item = state.pending[index]
  if (!item) return
  selectedId = item.id
  renderedId = undefined
  render()
}

function nav(item: CaptureItem): HTMLElement | null {
  if (state.pending.length <= 1) return null
  const box = el('div', 'nav')
  const index = Math.max(0, indexOf(item))
  const prev = el('button', 'nav-button', '‹')
  prev.type = 'button'
  prev.disabled = busy || index === 0
  localized(prev, () => t('previous'), 'aria-label')
  prev.addEventListener('click', () => select(Math.max(0, index - 1)))
  const count = el('span', 'count', `${index + 1}/${state.pending.length}`)
  const next = el('button', 'nav-button', '›')
  next.type = 'button'
  next.disabled = busy || index === state.pending.length - 1
  localized(next, () => t('next'), 'aria-label')
  next.addEventListener('click', () => select(Math.min(state.pending.length - 1, index + 1)))
  box.append(prev, count, next)
  return box
}

function actions(item: CaptureItem, parent: HTMLElement): void {
  const footer = el('div', 'actions')

  const later = localized(el('button', 'button ghost'), () => t('dismiss'))
  later.type = 'button'
  later.disabled = busy
  later.addEventListener('click', () => { void dismiss(item.id) })
  const save = localized(el('button', 'button primary'), () => t(busy ? 'saving' : item.action === 'close' ? 'confirmClose' : 'confirmCapture'))
  save.type = 'button'
  save.disabled = busy || item.interrupted === true || (item.action === 'close' && !canClose(item))
  save.addEventListener('click', () => { void approve(item.id) })
  footer.append(later, save)

  const pager = nav(item)
  if (pager) footer.append(pager)
  footer.append(el('span', 'spacer'))
  if (item.action === 'capture') footer.append(el('span', 'auto'))
  parent.append(footer)
}

function paintAuto(): void {
  if (!autoLabel) return
  if (!state.autoConfirm.enabled || failed(selected())) {
    autoLabel.textContent = ''
    return
  }
  if (autoPaused) {
    autoLabel.textContent = t('editing')
    return
  }
  autoLabel.textContent = autoRemaining > 0
    ? t('countdown', { seconds: autoRemaining })
    : t('autoConfirming')
}

function stopAuto(): void {
  if (autoTimer !== undefined) {
    window.clearInterval(autoTimer)
    autoTimer = undefined
  }
  autoLabel = null
}

function startAuto(item: CaptureItem): void {
  const config = state.autoConfirm
  const seconds = Math.max(1, Math.round(config.seconds || DEFAULT_AUTO_CONFIRM_SECONDS))
  if (autoItemId !== item.id || autoSeconds !== seconds) {
    stopAuto()
    autoItemId = item.id
    autoSeconds = seconds
    autoRemaining = seconds
    autoPaused = false
  }
  if (busy || item.interrupted || item.action !== 'capture' || failed(item) || !config.enabled) {
    stopAuto()
    return
  }
  autoLabel = root?.querySelector<HTMLElement>('.auto') ?? null
  if (autoTimer !== undefined) {
    paintAuto()
    return
  }
  paintAuto()
  autoTimer = window.setInterval(() => {
    if (autoPaused) return
    autoRemaining -= 1
    paintAuto()
    if (autoRemaining <= 0) {
      stopAuto()
      void approve(item.id)
    }
  }, 1000)
}

function fitContent(content: HTMLTextAreaElement): void {
  content.style.height = 'auto'
  const height = Math.min(content.scrollHeight + 2, CONTENT_MAX_HEIGHT)
  content.style.height = `${height}px`
  content.style.overflowY = content.scrollHeight > CONTENT_MAX_HEIGHT ? 'auto' : 'hidden'
}

function scheduleResize(): void {
  if (resizeFrame) return
  resizeFrame = window.requestAnimationFrame(() => {
    resizeFrame = 0
    const card = document.querySelector<HTMLElement>('.card')
    if (!card || !api) return
    // 测量自然高度后交给宿主按屏幕限高，避免当前视口反过来阻止窗口增高。
    card.style.maxHeight = 'none'
    const height = Math.ceil(card.getBoundingClientRect().height + 6) // 包含透明边距的目标窗口高度。
    card.style.maxHeight = ''
    api.resize(height)
  })
}

function captureBody(item: CaptureItem & { action: 'capture' }): HTMLElement {
  const box = el('div', 'body')
  const details = el('div', 'details') // 标题与摘要独立滚动，操作栏固定可用。
  details.append(el('p', 'subject', item.title))
  const content = el('textarea', 'input content')
  content.value = draft?.summary ?? ''
  // 中断提议的写入结果未知，仅保留阅读、滚动和忽略，不能编辑后再次提交。
  content.readOnly = item.interrupted === true
  content.rows = 2
  localized(content, () => t('content'), 'placeholder')
  localized(content, () => t('content'), 'aria-label')
  content.addEventListener('input', () => {
    if (item.interrupted) return
    if (draft) draft.summary = content.value
    fitContent(content)
    scheduleResize()
  })
  content.addEventListener('focus', () => {
    autoPaused = true
    paintAuto()
  })
  content.addEventListener('blur', () => {
    if (failed(item)) return
    autoPaused = false
    autoRemaining = autoSeconds
    paintAuto()
  })
  details.append(content)
  box.append(details)
  if (failed(item)) box.append(localized(el('p', 'error'), () => failed(item)))
  actions(item, box)
  window.requestAnimationFrame(() => fitContent(content))
  return box
}

function closeBody(item: CaptureItem & { action: 'close' }): HTMLElement {
  const box = el('div', 'body')
  const details = el('div', 'details') // 长标题和说明不会把确认按钮挤出窗口。
  details.append(localized(el('p', 'subject'), () => item.title || t('missingTitle')))
  if (item.taskKind && item.expectedStatus && item.targetStatus) {
    const options = item.taskKind === 'bug' ? BUG_STATUS_OPTIONS : REQUIREMENT_STATUS_OPTIONS // 复用任务列表中文状态。
    details.append(localized(el('p', 'subject transition'), () => `${enumLabel(item.expectedStatus!, optionLabel(options, item.expectedStatus!))} → ${enumLabel(item.targetStatus!, optionLabel(options, item.targetStatus!))}`))
  }
  if (item.summary) details.append(el('p', 'subject muted', item.summary))
  box.append(details)
  if (!canClose(item)) box.append(localized(el('p', 'error'), () => t('invalidClose')))
  if (failed(item)) box.append(localized(el('p', 'error'), () => failed(item)))
  actions(item, box)
  return box
}

/** 获取指定提议的错误文案；优先使用已由后台持久化的失败信息。 */
function failed(item: CaptureItem | undefined): string {
  if (item?.interrupted) return item.failure || t('interrupted')
  return item ? item.failure || failures.get(item.id)?.() || '' : ''
}

/** 校验关闭项能否供用户明确审批；缺少身份或中文状态映射时要求重新提交。 */
function canClose(item: CaptureItem & { action: 'close' }): boolean {
  const options = item.taskKind === 'bug' ? BUG_STATUS_OPTIONS : REQUIREMENT_STATUS_OPTIONS // 类型决定合法状态集合。
  return !!(item.taskId && item.project && item.projectName?.trim() && item.title?.trim()
    && (item.taskKind === 'requirement' || item.taskKind === 'bug')
    && options.some(([value]) => value === item.expectedStatus)
    && options.some(([value]) => value === item.targetStatus))
}

function render(): void {
  if (!root) return
  textBindings.length = 0
  applyTheme(state)
  for (const id of failures.keys()) {
    if (!state.pending.some((item) => item.id === id)) failures.delete(id)
  }
  stopAuto()
  if (!api) {
    const card = el('div', 'card')
    card.append(localized(el('p', 'error'), () => t('disconnected')))
    root.replaceChildren(card)
    return
  }
  const item = selected()
  syncDraft(item)
  if (!item) {
    autoItemId = undefined
    root.replaceChildren()
    return
  }
  const card = el('div', 'card')
  card.append(head(item))
  card.append(item.action === 'capture' ? captureBody(item) : closeBody(item))
  root.replaceChildren(card)
  startAuto(item)
  scheduleResize()
}

async function approve(id: string): Promise<void> {
  if (!api || busy) return
  const item = selected() // 事件只能审批当前卡，不能沿用已切换的摘要。
  if (!item || item.id !== id || item.interrupted || (item.action === 'close' && !canClose(item))) return
  if (draft && !draft.summary.trim()) {
    failures.set(id, () => t('emptyContent'))
    render()
    return
  }
  stopAuto()
  busy = true
  failures.delete(id)
  render()
  const patch = draft ? { summary: draft.summary } : undefined // 关闭完全使用主进程绑定的任务与状态。
  try {
    const result = await api.approve(id, patch) // 队列推送可能早于此 Promise 返回。
    if (!result.ok) failures.set(id, () => result.message || t('writeFailed'))
  } catch (cause) {
    failures.set(id, () => cause instanceof Error ? cause.message : t('writeRetry'))
  } finally {
    busy = false
    render()
  }
}

async function dismiss(id: string): Promise<void> {
  if (!api || busy) return
  stopAuto()
  busy = true
  render()
  try {
    const removed = await api.dismiss(id) // 忽略失败也要恢复操作，不能保留 busy 卡。
    if (!removed) failures.set(id, () => t('dismissFailed'))
  } catch (cause) {
    failures.set(id, () => cause instanceof Error ? cause.message : t('dismissFailed'))
  } finally {
    busy = false
    render()
  }
}

/** 语言变更仅就地更新文案并测高，不重建卡片、重置计时或移动焦点。 */
function refreshLanguage(): void {
  document.documentElement.lang = getLocale()
  document.title = t('captureTitle')
  root?.setAttribute('aria-label', t('captureTitle'))
  for (const refresh of textBindings) refresh()
  paintAuto()
  // 首次尚无卡片时不抢先排布局帧，保证正文先自适应高度再测量窗口。
  if (textBindings.length) scheduleResize()
}
/** 窗口关闭时释放语言订阅。 */
const stopLanguage = subscribeLocale(refreshLanguage)
window.addEventListener('pagehide', stopLanguage, { once: true })
refreshLanguage()
if (api) {
  api.onState((next) => {
    state = { ...next, autoConfirm: next.autoConfirm ?? { enabled: true, seconds: DEFAULT_AUTO_CONFIRM_SECONDS } }
    render()
  })
  void api.get().then((next) => {
    state = { ...next, autoConfirm: next.autoConfirm ?? { enabled: true, seconds: DEFAULT_AUTO_CONFIRM_SECONDS } }
    render()
  })
}
render()
