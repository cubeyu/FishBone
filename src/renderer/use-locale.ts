import { useSyncExternalStore } from 'react'
import { getLocale, subscribeLocale } from './i18n'

/** 使记忆化组件只在实际语言变化时刷新派生文案。 */
export function useLocale() {
  return useSyncExternalStore(subscribeLocale, getLocale)
}
