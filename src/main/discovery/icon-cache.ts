import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { cleanDiscoveryIcon, RULE_ICON_BYTES, ruleImageType } from '../../shared/discovery-icon'
import { publicIconResponse } from './public-http'
import { playImage } from '../../shared/discovery-play'
import { playFetch, playImagePool } from './google-play-http'

const PREFIX = 'fishbone-media://discovery-icon/'
const HASH = /^[a-f0-9]{64}$/
const MAX_BYTES = 4 * 1024 * 1024
const EXTENSIONS = ['png', 'jpg', 'webp', 'gif', 'avif', 'svg'] as const
type Extension = typeof EXTENSIONS[number]
type Image = { bytes: Buffer; ext: Extension }
type RuleGrant = { url: string; controller: AbortController }

const MIME: Record<Extension, string> = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml',
}

/** Remote icon URLs currently allowed by both the main cache and the renderer. */
export function isRemoteDiscoveryIcon(url: string): boolean {
  try {
    const parsed = new URL(url)
    const xhsCdn = parsed.hostname === 'xhscdn.com' || parsed.hostname.endsWith('.xhscdn.com')
    return parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password &&
      (parsed.hostname === 'avatars.githubusercontent.com' || parsed.hostname.endsWith('.mzstatic.com') || xhsCdn || !!playImage(url))
  } catch { return false }
}

function signature(bytes: Buffer): Extension | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6))) return 'gif'
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(bytes.toString('latin1', 8, 12))) return 'avif'
  return null
}

async function download(url: string, fetchImpl?: typeof fetch, grant?: RuleGrant): Promise<Image> {
  if (!grant && !isRemoteDiscoveryIcon(url)) throw new Error('Invalid discovery icon URL')
  const limit = grant ? RULE_ICON_BYTES : MAX_BYTES
  const timeout = AbortSignal.timeout(15000)
  const signal = grant ? AbortSignal.any([timeout, grant.controller.signal]) : timeout
  const response = grant ? await publicIconResponse(url, signal, fetchImpl)
    : await (fetchImpl ?? globalThis.fetch)(url, {
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
    })
  if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new Error('Invalid discovery icon response')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing discovery icon body')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('Discovery icon too large')
      chunks.push(value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  }
  const bytes = Buffer.concat(chunks, size)
  const ext = grant ? ruleImageType(bytes) : signature(bytes)
  if (!ext) throw new Error('Unsupported discovery icon format')
  return { bytes, ext }
}

// Chromium shares per-host sockets. Reserve a separate pool for open galleries and
// start the request timeout only once the download can actually run.
function imageQueue(pool: 'icon' | 'screenshot', max: number) {
  const waiting: Array<() => void> = []
  let slots = max
  return async (url: string, fetchImpl?: typeof fetch) => {
    if (slots > 0) slots--
    else await new Promise<void>(resolve => waiting.push(resolve))
    try { return await download(url, fetchImpl ?? playFetch(pool)) }
    finally {
      const next = waiting.shift()
      if (next) next()
      else slots++
    }
  }
}

/**
 * Item covers retain their original allowlisted ?src URL. Rule icons have a distinct hash namespace
 * and are resolved only through the main process's current installed-source grants.
 */
export class DiscoveryIconCache {
  private readonly root: string
  private readonly fetchImpl?: typeof fetch
  private readonly pending = new Map<string, Promise<Image | null>>()
  private readonly rules = new Map<string, RuleGrant>()
  private readonly playQueues = { icon: imageQueue('icon', 6), screenshot: imageQueue('screenshot', 4) }

  constructor(root: string, fetchImpl?: typeof fetch) {
    this.root = root
    this.fetchImpl = fetchImpl
  }

  private hash(url: string): string { return createHash('sha256').update(url).digest('hex') }

  localUrl(src: string): string {
    const url = src.trim()
    if (!isRemoteDiscoveryIcon(url)) return src
    return `${PREFIX}${this.hash(url)}?src=${Buffer.from(url, 'utf8').toString('base64url')}`
  }

  ruleUrl(src: string): string {
    let url: string | undefined
    try { url = cleanDiscoveryIcon(src) } catch { return '' }
    if (!url || url.startsWith('data:')) return url ?? ''
    const hash = this.hash(`rule:${url}`)
    if (!this.rules.has(hash)) this.rules.set(hash, { url, controller: new AbortController() })
    return PREFIX + hash
  }

  replaceRuleIcons(urls: string[]): void {
    const active = new Set(urls.filter(src => /^https:/i.test(src)).map(src => this.ruleUrl(src)))
    for (const [hash, grant] of this.rules) {
      if (active.has(PREFIX + hash)) continue
      this.rules.delete(hash)
      this.pending.delete(hash)
      grant.controller.abort()
    }
  }

  private async read(hash: string, grant?: RuleGrant): Promise<Image | null> {
    for (const ext of EXTENSIONS) {
      if (!grant && ext === 'svg') continue
      try {
        const file = path.join(this.root, `${hash}.${ext}`)
        const bytes = await fs.readFile(file)
        if (bytes.byteLength > MAX_BYTES || (grant ? ruleImageType(bytes) : signature(bytes)) !== ext) continue
        return { bytes, ext }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return null
  }

  private async write(hash: string, bytes: Buffer, ext: Extension): Promise<void> {
    await fs.mkdir(this.root, { recursive: true })
    const file = path.join(this.root, `${hash}.${ext}`)
    const temp = `${file}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
    await fs.writeFile(temp, bytes, { mode: 0o600 })
    try { await fs.rename(temp, file) }
    catch (error) { await fs.unlink(temp).catch(() => {}); throw error }
  }

  private load(hash: string, url: string, grant?: RuleGrant): Promise<Image | null> {
    const existing = this.pending.get(hash)
    if (existing) return existing
    const task = (async () => {
      const cached = await this.read(hash, grant)
      if (cached) return cached
      try {
        grant?.controller.signal.throwIfAborted()
        const pool = !grant && playImagePool(url)
        const image = pool
          ? await this.playQueues[pool](url, this.fetchImpl)
          : await download(url, this.fetchImpl, grant)
        grant?.controller.signal.throwIfAborted()
        await this.write(hash, image.bytes, image.ext)
        return image
      } catch { return null }
    })().finally(() => { if (this.pending.get(hash) === task) this.pending.delete(hash) })
    this.pending.set(hash, task)
    return task
  }

  async response(url: URL): Promise<Response> {
    const miss = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
    try {
      if (url.protocol !== 'fishbone-media:' || url.hostname !== 'discovery-icon') return miss(404)
      const hash = url.pathname.slice(1)
      if (!HASH.test(hash)) return miss(400)
      if (url.href === PREFIX + hash) {
        const grant = this.rules.get(hash)
        if (!grant) return miss(404)
        const image = await this.load(hash, grant.url, grant)
        if (!image || this.rules.get(hash) !== grant) return miss(404)
        return new Response(image.bytes as BodyInit, { headers: {
          'Content-Type': MIME[image.ext], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        } })
      }
      const encoded = url.searchParams.get('src')
      if (!encoded) return miss(400)
      let source = ''
      try { source = Buffer.from(encoded, 'base64url').toString('utf8') } catch { /* invalid base64url */ }
      if (!isRemoteDiscoveryIcon(source) || this.localUrl(source) !== url.href) return miss(400)
      const image = await this.load(hash, source)
      if (!image) return miss(404)
      return new Response(image.bytes as BodyInit, { headers: {
        'Content-Type': MIME[image.ext], 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
      } })
    } catch { return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } }) }
  }
}
