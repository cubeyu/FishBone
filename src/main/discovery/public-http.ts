import { lookup } from 'node:dns'
import { get as httpsGet, request as httpsRequest } from 'node:https'
import { BlockList, isIPv4, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'

const maxBytes = 2 * 1024 * 1024
const blocked = new BlockList()
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24', '192.88.99.0/24',
  '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24',
  '224.0.0.0/4', '240.0.0.0/4', '168.63.129.16/32', // Azure platform virtual IP
]) {
  const [address, prefix] = cidr.split('/')
  blocked.addSubnet(address, Number(prefix))
}

export function publicIPv4(address: string) { return isIPv4(address) && !blocked.check(address) }

// Pin the actual socket to a checked DNS answer. No second lookup, pooled connection,
// DNS search suffix, IPv6 transition address or fallback to a different address family.
const publicLookup: LookupFunction = (hostname, options, done) => {
  lookup(`${hostname}.`, { family: 4, all: true }, (err, answers) => {
    if (err || !answers.length || answers.some(a => a.family !== 4 || !publicIPv4(a.address))) {
      done(new Error('没有安全的公网 IPv4 地址'), '')
      return
    }
    done(null, options.all ? [answers[0]] : answers[0].address, 4)
  })
}

export function publicTarget(input: string, domain: string): URL {
  const host = domain.toLowerCase()
  const origin = `https://${host}`
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:localhost|local|localdomain|internal|home|lan|corp|arpa|onion)$/.test(host) ||
      input.length > 4096 || !input.startsWith(origin + '/') || /[\\#\x00-\x1f\x7f]/.test(input)) {
    throw new Error('仅允许已配置的公网 HTTPS 域名和默认端口')
  }
  const url = new URL(input)
  if (url.origin !== origin || url.username || url.password || url.pathname.startsWith('//') ||
      origin + url.pathname !== input.split('?')[0]) throw new Error('请求地址与站点配置不符')
  return url
}

function responseHeadersFromNode(res: import('node:http').IncomingMessage): Headers {
  const headers = new Headers()
  for (const key of ['content-type', 'content-length', 'link', 'x-ratelimit-remaining']) {
    const value = res.headers[key]
    if (typeof value === 'string') headers.set(key, value)
  }
  return headers
}

function pinnedRequest(url: URL, headers: Record<string, string>, signal: AbortSignal, method: 'GET' | 'POST' = 'GET', body?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const callback = (res: import('node:http').IncomingMessage) => {
      if (res.statusCode !== 200) {
        res.destroy()
        const status = res.statusCode || 500
        resolve(new Response(null, { status: status >= 200 && status <= 599 ? status : 500 }))
        return
      }
      const body = Readable.toWeb(res, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>
      resolve(new Response(body, { headers: responseHeadersFromNode(res) }))
    }
    const options = {
      method, headers, signal, agent: false, family: 4, lookup: publicLookup, rejectUnauthorized: true,
    }
    const req = method === 'GET' ? httpsGet(url, options, callback) : httpsRequest(url, options, callback)
    req.once('error', reject)
    if (method === 'POST') req.end(body ?? '')
  })
}

/** Rule icons use the same public-address pinning as discovery JSON, without any account headers. */
export function publicIconResponse(src: string, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<Response> {
  const url = publicTarget(src, new URL(src).hostname)
  const headers = { 'User-Agent': 'FishBone-Discovery', 'Accept-Encoding': 'identity', Accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml' }
  return fetchImpl ? fetchImpl(url.href, {
    method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', headers, signal,
  }) : pinnedRequest(url, headers, signal)
}

async function readJson(response: Response, site: string, authenticated = false): Promise<unknown> {
  const { status, headers } = response
  if (response.redirected || (status >= 300 && status < 400)) throw new Error('不允许站点请求重定向')
  if (status === 401 || status === 403) throw new Error(authenticated ? `${site} 账号凭据无效或已过期` : `${site} 匿名访问受限，请稍后再试`)
  if (status === 429) throw new Error(`${site} 请求受限，请稍后再试`)
  if (status === 461 || status === 471) throw new Error(`${site} 触发了安全验证，请先在浏览器打开小红书完成验证后再试`)
  if (status === 404) throw new Error('找不到公开的对象或对应内容')
  if (status === 422) throw new Error('请检查搜索条件或页码')
  if (status !== 200) throw new Error(`${site} 请求失败（HTTP ${status}）`)
  const invalid = new Error(`${site} 返回的数据格式不符，需要 UTF-8 JSON`)
  const tooLarge = new Error('响应超过 2 MiB，请减少每页数量')
  if (Number(headers.get('content-length')) > maxBytes) throw tooLarge
  if (!response.body || !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(headers.get('content-type') ?? '')) throw invalid
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0, text = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw tooLarge
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error === tooLarge ? tooLarge : invalid
  } finally { reader.releaseLock() }
}

export interface PublicJsonOptions {
  method?: 'GET' | 'POST'
  body?: string
  /** Human-readable site name used in error messages. */
  site?: string
}

export async function publicJson(url: URL, signal: AbortSignal, fetchImpl?: typeof fetch, extraHeaders: Record<string, string> = {}, options: PublicJsonOptions = {}) {
  const method = options.method ?? 'GET'
  const github = url.hostname === 'api.github.com'
  const site = options.site ?? (github ? 'GitHub' : '站点')
  const headers: Record<string, string> = {
    'User-Agent': 'FishBone-Discovery', 'Accept-Encoding': 'identity',
    Accept: github ? 'application/vnd.github+json' : 'application/json',
    ...extraHeaders,
  }
  if (options.body !== undefined && !Object.keys(headers).some(key => key.toLowerCase() === 'content-length')) {
    headers['Content-Length'] = String(Buffer.byteLength(options.body, 'utf8'))
  }
  const cancelled = new DOMException('请求已取消', 'AbortError')
  if (signal.aborted) throw cancelled
  const controller = new AbortController()
  const abort = () => controller.abort()
  const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => {
    reject(signal.aborted ? cancelled : new Error(`${site} 请求超时，请重试`))
  }, { once: true }))
  const timer = setTimeout(abort, 12000)
  signal.addEventListener('abort', abort, { once: true })
  async function request() {
    let response: Response
    try {
      // Only main-process tests inject fetch. Production never delegates DNS to an unpinned fetch.
      response = await (fetchImpl ? fetchImpl(url.href, {
        method, ...(options.body !== undefined ? { body: options.body } : {}),
        credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        cache: 'no-store', headers, signal: controller.signal,
      }) : pinnedRequest(url, headers, controller.signal, method, options.body))
    } catch { throw new Error(`无法连接${site}，请检查网络与公网 IPv4 地址`) }
    const data = await readJson(response, site, Boolean(extraHeaders.Authorization || extraHeaders.Cookie))
    return { data, headers: response.headers }
  }
  try { return await Promise.race([request(), stopped]) }
  catch (error) { abort(); throw error }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort) }
}
