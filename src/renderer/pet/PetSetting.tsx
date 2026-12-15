import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getLocale, messages, subscribeLocale } from '../i18n'
import { companionMessages } from '../messages/companions'

/** 仅保存设置错误的语义键，切换语言后可立即刷新已显示的错误。 */
const t = messages(companionMessages)

export function PetSetting() {
  // 语言订阅只触发 React 更新，不改变 effect 依赖或重新读取桌宠状态。
  useSyncExternalStore(subscribeLocale, getLocale, getLocale)
  const api = window.desktopApi?.pet
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'petReadFailed' | 'petUpdateFailed' | ''>('')
  const revision = useRef(0)

  useEffect(() => {
    if (!api) return
    const refresh = async () => {
      const current = ++revision.current
      try {
        const value = await api.get()
        if (current === revision.current) { setEnabled(value); setError('') }
      } catch {
        if (current === revision.current) setError('petReadFailed')
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { revision.current++; window.removeEventListener('focus', refresh) }
  }, [api])

  async function toggle() {
    if (!api || enabled === null || busy) return
    ++revision.current
    setBusy(true)
    try { setEnabled(await api.set(!enabled)); setError('') }
    catch { setError('petUpdateFailed') }
    finally { setBusy(false) }
  }

  return <>
    <div className="set-caption">{t('petSettings')}</div>
    <div className="set-group"><div className="set-item">
      <div><div className="t">{t('showPet')}</div>
        <div className="d" role="status">{error ? t(error) : t(api ? 'petHelp' : 'petDesktopOnly')}</div>
      </div>
      <button type="button" role="switch" aria-label={t('showPet')} aria-checked={enabled === true}
        className={`switch${enabled ? ' on' : ''}`} disabled={!api || enabled === null || busy} onClick={toggle}>
        <span className="switch-knob" />
      </button>
    </div></div>
  </>
}
