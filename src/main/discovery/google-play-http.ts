import { PLAY_DETAILS, PLAY_HOST, PLAY_SEARCH, playImage } from '../../shared/discovery-play'

const origin = `https://${PLAY_HOST}`
const rpcPath = '/_/PlayStoreUi/data/batchexecute'
const maxBytes = 6 * 1024 * 1024
const timeoutMs = 20_000
const screenshotSize = '=w720-h1280-rw'
const partitions = {
  store: 'discovery-google-play',
  icon: 'discovery-play-icons',
  screenshot: 'discovery-play-screens',
} as const

/** Keep public store requests and the two image queues out of signed-in sessions. */
export function playFetch(pool: keyof typeof partitions = 'store'): typeof fetch {
  if (process.versions.electron && process.type === 'browser') {
    const electron = require('electron') as typeof import('electron')
    const session = electron.session.fromPartition(partitions[pool], { cache: false })
    return session.fetch.bind(session) as typeof fetch
  }
  return globalThis.fetch
}

export function playImageUrl(value: unknown, kind: 'icon' | 'screenshot') {
  const src = playImage(value)
  if (!src || !src.startsWith('https://play-lh.googleusercontent.com/')) return src
  return src.split('=')[0] + (kind === 'screenshot' ? screenshotSize : '=s128-rw')
}

export function playImagePool(url: string) {
  if (!playImage(url)) return
  return url.endsWith(screenshotSize) ? 'screenshot' : 'icon'
}

export type PlayMarket = { country: string; lang: string }

function storeUrl(path: string, { country, lang }: PlayMarket, query: Record<string, string>) {
  const url = new URL(path, origin)
  url.search = new URLSearchParams({ ...query, hl: lang, gl: country }).toString()
  return url
}

export const playAppUrl = (market: PlayMarket, id: string) => storeUrl(PLAY_DETAILS, market, { id })
export const playSearchUrl = (market: PlayMarket, keyword: string) => storeUrl(PLAY_SEARCH, market, { q: keyword, c: 'apps' })

async function readBody(response: Response, signal: AbortSignal) {
  if (response.redirected || response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {})
    if (response.status === 404) throw Error('Google Play 未找到应用，可能未在所选地区上架')
    if (response.status === 429) throw Error('Google Play 请求过于频繁，请稍后再试')
    throw Error(`Google Play 响应异常（HTTP ${response.status}）`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, result = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) throw Error('Google Play 响应超过 6 MiB')
      result += decoder.decode(value, { stream: true })
    }
    signal.throwIfAborted()
    return result + decoder.decode()
  } finally { void reader.cancel().catch(() => {}) }
}

async function request(url: URL, signal: AbortSignal, fetchImpl: typeof fetch, body?: string) {
  const allowed = body ? url.pathname === rpcPath : url.pathname === PLAY_DETAILS || url.pathname === PLAY_SEARCH
  if (!allowed || url.origin !== origin || url.username || url.password) throw Error('Google Play 请求地址无效')
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = AbortSignal.any([signal, timeout])
  try {
    const response = await fetchImpl(url.href, {
      method: body ? 'POST' : 'GET', body, signal: combined,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' } : { Accept: 'text/html' },
    })
    return await readBody(response, combined)
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) throw Error('Google Play 请求超时，请检查网络后重试')
    if (error instanceof Error && error.message.startsWith('Google Play ')) throw error
    throw Error('无法访问 Google Play，请检查网络和系统代理')
  }
}

export function playTransport(market: PlayMarket, signal: AbortSignal, fetchImpl = playFetch()) {
  return {
    page: (url: URL) => request(url, signal, fetchImpl),
    rpc(name: 'vyAe2' | 'oCPfdb', payload: unknown) {
      const body = new URLSearchParams({ 'f.req': JSON.stringify([[[name, JSON.stringify(payload), null, 'generic']]]) })
      return request(storeUrl(rpcPath, market, { rpcids: name }), signal, fetchImpl, body.toString())
    },
  }
}
