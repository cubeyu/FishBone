import type { ActivityItem, ActivitySnapshot } from '../../shared/activity'
import { getLocale, messages, subscribeLocale } from '../i18n'
import { companionMessages } from '../messages/companions'

/** 活动提示仅在展示时翻译，保留原活动数据与截止时间。 */
const t = messages(companionMessages)

type State = 'read' | 'write' | 'attention' | 'idle'
declare global {
  interface Window { petActivity?: {
    get(): Promise<ActivitySnapshot>
    onChange(cb: (snapshot: ActivitySnapshot) => void): () => void
    open(): Promise<unknown>
  } }
}
const button = document.querySelector<HTMLButtonElement>('.activity-bookmark')!
const message = button.querySelector('span')!
const api = window.petActivity
const opened = Date.now()
let cursor = -1
let current: ActivitySnapshot | undefined
let timer: number | undefined
let baseline = true
// Accumulate terminal operations only while this window is watching. Reopening the
// pet shows in-flight work, while the panel keeps past work available on demand.
const batch = new Map<string, ActivityItem>()
let lastTerminal = 0
let shownAt = 0
let summary: (() => string) | undefined
let issue = false
let receiptUntil = 0
let held = false

let notifiedDomain: string | undefined
/** 当前提示的文案读取器，切换语言时不重新运行活动状态机。 */
let currentText = () => ''
/** 就地刷新标题、无障碍文字和当前提示；不发送工作状态事件或重置计时。 */
function refreshLanguage(): void {
  document.documentElement.lang = getLocale()
  document.title = t('petTitle')
  document.querySelector('main')?.setAttribute('aria-label', t('petDescription'))
  button.setAttribute('aria-label', t('viewActivity'))
  const text = currentText() // 读取当前活动对应的新译文。
  const changed = message.textContent !== text || button.hidden === !!text // 只在布局实际变化时通知命中区域。
  button.hidden = !text
  message.textContent = text
  button.title = text ? t('activityTitle', { text }) : t('viewActivity')
  if (changed) window.dispatchEvent(new Event('pet-activity-layout'))
}
function paint(state: State, text: () => string = () => '') {
  const domain = document.body.dataset.workDomain
  if (document.body.dataset.workState !== state || domain !== notifiedDomain) {
    notifiedDomain = domain
    document.body.dataset.workState = state
    window.dispatchEvent(new CustomEvent('pet-work-state', { detail: state }))
  }
  currentText = text
  button.dataset.state = state
  refreshLanguage()
}
function summarize(items: ActivityItem[]) {
  const projects = new Set(items.map(row => row.projectId))
  if (projects.size > 1) return t('projectsActive', { count: projects.size })
  const trouble = items.filter(row => row.phase !== 'succeeded')
  const ok = items.filter(row => row.phase === 'succeeded')
  const docs = ok.filter(row => row.subject === 'document')
  const resources = new Set(docs.map(row => row.resourceKey ?? row.id)).size
  const hasVersion = ok.some(row => row.subject === 'version' && row.action === 'create')
  const vault = ok.find(row => row.subject === 'vault')
  const label = resources ? t('documentsChanged', { count: resources }) : hasVersion ? t('versionPlanned') : vault ? t(vault.action === 'bind' ? 'vaultConnected' : 'vaultCreated') : ok.some(row => row.domain === 'knowledge') ? t('knowledgeUpdated') : ok.length ? t('operationsDone', { count: ok.length }) : ''
  return [label, trouble.length ? t('needsReview', { count: trouble.length }) : ''].filter(Boolean).join(' · ')
}
function redraw() {
  clearTimeout(timer)
  const now = Date.now(), active = current?.active ?? []
  const writes = active.filter(row => row.action !== 'read')
  const long = (rows: ActivityItem[], ms: number) => rows.filter(row => now - row.startedAt >= ms)
  const visible = long(writes, 400), reads = long(active.filter(row => row.action === 'read'), 600)
  if (visible.length) {
    const row = visible.find(item => item.domain === 'knowledge') ?? visible[0]
    document.body.dataset.workDomain = row.domain
    paint('write', () => {
      const label = t(row.subject === 'vault' ? row.action === 'bind' ? 'connectingVault' : 'creatingVault' : row.domain === 'knowledge' ? 'updatingKnowledge' : row.subject === 'version' && row.action === 'create' ? 'creatingVersion' : 'writingProject') // 按业务类型选择语义键。
      return writes.length > 1 ? t('concurrentOperations', { text: label, count: writes.length }) : label
    })
  } else if (!writes.length && now < receiptUntil) {
    document.body.dataset.workDomain = 'knowledge'
    paint('write', () => t('knowledgeUpdated'))
  } else if (!writes.length && reads.length) {
    document.body.dataset.workDomain = reads[0].domain
    paint('read', () => t('readingProject'))
  } else if (batch.size && !writes.length && now - lastTerminal >= 2000 && !held) {
    const rows = [...batch.values()]; summary = () => summarize(rows); issue = rows.some(row => row.phase !== 'succeeded'); shownAt = now; batch.clear()
    paint(issue ? 'attention' : 'idle', summary)
  } else if (summary && now - shownAt < 6000) paint(issue ? 'attention' : 'idle', summary)
  else paint('idle')
  // Sleep when idle. Advance only at the next relevant deadline.
  const deadlines = active.map(row => row.startedAt + (row.action === 'read' ? 600 : 400))
  if (batch.size && !writes.length && !held) deadlines.push(lastTerminal + 2000)
  if (receiptUntil > now) deadlines.push(receiptUntil)
  if (summary) deadlines.push(shownAt + 6000)
  const next = Math.min(...deadlines.filter(t => t > now))
  if (Number.isFinite(next)) timer = window.setTimeout(redraw, Math.max(20, next - now + 1))
}
let lastSeen = new Map<string, string>()
function accept(snapshot: ActivitySnapshot) {
  if (snapshot.cursor < cursor) return
  cursor = snapshot.cursor
  for (const item of snapshot.recent) {
    if (item.action === 'read' || item.updatedAt < opened || lastSeen.get(item.id) === item.phase) continue
    if (item.source === 'gui' && item.phase === 'succeeded' && ['task','inspiration'].includes(item.domain)) continue
    if (!baseline || item.startedAt >= opened) {
      if (item.domain === 'knowledge' && item.phase === 'succeeded') receiptUntil = Date.now() + 1800
      batch.set(item.id, item); lastTerminal = Math.max(lastTerminal, item.updatedAt)
    }
  }
  baseline = false
  lastSeen = new Map(snapshot.recent.map(row => [row.id, row.phase]))
  current = snapshot
  redraw()
}
const unsubscribe = api?.onChange(accept)
/** 独立语言订阅在页面退出时释放，初始化即应用同步快照。 */
const stopLanguage = subscribeLocale(refreshLanguage)
refreshLanguage()
void api?.get().then(accept).catch(() => {})
button.addEventListener('click', () => { void api?.open().catch(() => {}) })
window.addEventListener('pet-gesture', (event) => {
  const gesture = (event as CustomEvent).detail
  if (gesture === 'lift' || gesture === 'drop') { held = gesture === 'lift'; redraw() }
})
const feedbackObserver = new MutationObserver(() => window.dispatchEvent(new Event('pet-activity-layout')))
feedbackObserver.observe(document.body, { attributes: true, attributeFilter: ['data-feedback'] })
window.addEventListener('pagehide', () => { stopLanguage(); feedbackObserver.disconnect(); clearTimeout(timer); unsubscribe?.() }, { once: true })
