/** 界面语言和用户偏好分开，跟随系统时不把推导结果写进配置。 */
export type Locale = 'zh-CN' | 'en'
export type LanguagePreference = Locale | 'system'
export interface LanguageState {
  /** 即使手动指定语种，下拉菜单也能说明跟随系统会选择哪种语言。 */
  systemLocale?: Locale
  preference: LanguagePreference
  locale: Locale
  /** 同一次应用运行中单调递增，防止旧响应覆盖新选择。 */
  revision: number
}

/** 沙箱窗口只能读快照与订阅；写入通过主窗专有的 desktopApi。 */
export interface LanguageBridge {
  read(): LanguageState
  onChange(listener: (state: LanguageState) => void): () => void
}

/** 校验来自设置文件或 IPC 的偏好值。 */
export function isPreference(value: unknown): value is LanguagePreference {
  return value === 'system' || value === 'zh-CN' || value === 'en'
}

/** 跟随系统时优先取 Linux 消息环境，未声明则用系统首选语言，未知回退英文。 */
export function resolveLocale(preference: LanguagePreference, platform: string,
  env: Record<string, string | undefined>, preferred: string): Locale {
  if (preference !== 'system') return preference
  const locale = platform === 'linux'
    ? env.LC_ALL?.trim() || env.LC_MESSAGES?.trim() || env.LANG?.trim() || env.LANGUAGE?.split(':')[0].trim() || preferred
    : preferred
  const tag = locale.trim().split(/[.@]/)[0].replace(/_/g, '-')
  return /^zh(?:-[a-z\d]{2,8})*$/i.test(tag) ? 'zh-CN' : 'en'
}

/** 仅替换模板中的命名参数一次；用户输入的花括号、美元符号均按原文保留。 */
export function formatMessage(text: string, values?: Record<string, string | number>): string {
  return values ? text.replace(/\{(\w+)\}/g, (token, name) => Object.hasOwn(values, name) ? String(values[name]) : token) : text
}
