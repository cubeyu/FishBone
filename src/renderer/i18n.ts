import { formatMessage, type LanguageBridge, type LanguageState, type Locale } from '../shared/i18n/locale'

declare global { interface Window { fishboneLanguage?: LanguageBridge } }

/** 每个窗口一个快照；无 Electron 的静态预览沿用中文。 */
const bridge = typeof window === 'undefined' ? undefined : window.fishboneLanguage
let state: LanguageState = { preference: 'system', locale: bridge ? 'en' : 'zh-CN', revision: -1 }
const listeners = new Set<() => void>()

/** 同步首次快照和后续推送，避免切换时重新挂载 UI。 */
export function acceptLanguage(next: LanguageState): void {
  if (!next || next.revision <= state.revision) return
  state = next
  if (typeof document !== 'undefined') document.documentElement.lang = next.locale
  for (const listener of listeners) listener()
}
if (bridge) {
  const unsubscribe = bridge.onChange(acceptLanguage)
  acceptLanguage(bridge.read())
  if (typeof window.addEventListener === 'function') window.addEventListener('unload', unsubscribe, { once: true })
}

/** 订阅界面偏好，返回取消函数，供 React 和独立 DOM 入口共用。 */
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 只读快照的引用在偏好变更时才更新。 */
export function getLanguage(): LanguageState { return state }
/** 取生效语种，供非 React 的格式化函数使用。 */
export function getLocale(): Locale { return state.locale }

/** 每个语义键同时声明中英文，页面仅打包所引用的词表。 */
export function messages<K extends string>(catalog: Record<K, readonly [string, string]>) {
  return (key: K, values?: Record<string, string | number>): string => {
    const pair = catalog[key]
    const text = pair?.[state.locale === 'en' ? 1 : 0] || pair?.[1]
    if (!text) {
      console.error('[i18n] Missing message:', key)
      return state.locale === 'en' ? 'Unavailable' : unavailableZh
    }
    return formatMessage(text, values)
  }
}

/** 词表自身损坏时不可递归调用翻译函数。 */
const unavailableZh = '暂不可用'

/** 固定设备值也用于清单与 MCP，显示映射仅供界面使用。 */
const devices = new Map([
  ['安卓 APP', 'Android app'], ['鸿蒙 APP', 'HarmonyOS app'], ['微信小程序', 'WeChat Mini Program'],
  ['Mac 桌面端', 'macOS app'], ['Windows 桌面端', 'Windows app'], ['安卓桌面端', 'Android desktop'],
])
export function deviceLabel(value: string): string {
  return state.locale === 'en' ? devices.get(value) ?? value : value
}

/** 展示层状态译名，不替换校验器使用的中文别名或存量值。 */
const labels = new Map([
  ['收集箱', 'Inbox'], ['待评估', 'In review'], ['待排期', 'Planned'], ['进行中', 'In progress'],
  ['待验证', 'Pending verification'], ['已完成', 'Done'], ['已放弃', 'Dropped'], ['待修复', 'Open'],
  ['修复中', 'In progress'], ['已验证关闭', 'Verified'], ['无法复现', 'Cannot reproduce'], ['不修复', 'Won’t fix'],
  ['P0 立即做', 'P0 Immediate'], ['P1 本版本', 'P1 This release'], ['P2 常规', 'P2 Normal'], ['P3 以后再说', 'P3 Later'],
  ['紧急', 'Urgent'], ['高', 'High'], ['中', 'Medium'], ['低', 'Low'],
  ['致命', 'Blocker'], ['严重', 'Critical'], ['一般', 'Major'], ['轻微', 'Minor'], ['必现 100%', 'Always (100%)'],
  ['高频 >50%', 'Often (>50%)'], ['偶现 <50%', 'Sometimes (<50%)'], ['仅出现一次', 'Once'],
  ['存储中', 'Saved'], ['已采纳', 'Adopted'], ['规划中', 'Planning'], ['开发中', 'In development'],
  ['测试中', 'Testing'], ['已发布', 'Released'], ['已废弃', 'Deprecated'], ['内测', 'Internal'], ['公测', 'Beta'], ['正式', 'Production'],
])
export function enumLabel(value: string, zhLabel: string): string {
  const label = zhLabel || value
  return state.locale === 'en' ? labels.get(label) ?? label : label
}
