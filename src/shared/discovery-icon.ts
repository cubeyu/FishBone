import { checkText, decode, sensitive } from './discovery-parser'

export const RULE_ICON_BYTES = 512 * 1024
const MAX_BASE64 = Math.ceil(RULE_ICON_BYTES / 3) * 4
const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' } as const
type RuleImage = keyof typeof MIME

function iconUrl(input: string): string {
  const invalid = new Error('图标地址仅支持不带凭据和端口的公网 HTTPS 链接')
  // Check the original authority, too: URL silently removes :443 and empty userinfo.
  if (input.length > 4096 || !/^https:\/\/[a-z0-9.-]+(?:[/?]|$)/i.test(input) || /[\s\\#<>"{}\x00-\x1f\x7f]|%(?![\da-f]{2})/i.test(input)) throw invalid
  let url: URL
  try { url = new URL(input) } catch { throw invalid }
  const host = url.hostname
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:localhost|local|localdomain|internal|home|lan|corp|arpa|onion)$/.test(host) || url.href.length > 4096) throw invalid
  const decoded = decode(input)
  if (/[\\<>"{}\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(decoded) || /\/\.{1,2}(?:[/?]|$)/.test(decoded) || decode(url.pathname).startsWith('//')) throw invalid
  checkText(input)
  for (const [name, value] of url.searchParams) {
    const key = decode(name).replace(/[^a-z\d]/gi, '')
    if (sensitive(name) || /(?:token|secret|authorization|signature|apikey|password|session|credential|passwd|accesskey|auth|bearer|jwt|sig)$/i.test(key)) throw invalid
    checkText(value)
  }
  return url.href
}

const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath'])
const attributes = new Set([
  'xmlns', 'viewBox', 'version', 'preserveAspectRatio', 'id', 'class', 'role', 'aria-hidden', 'aria-label', 'focusable',
  'x', 'y', 'dx', 'dy', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'd', 'points', 'cx', 'cy', 'r', 'rx', 'ry',
  'fill', 'fill-rule', 'fill-opacity', 'opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'transform', 'color', 'vector-effect',
  'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing',
  'clip-path', 'clip-rule', 'gradientUnits', 'gradientTransform', 'offset', 'stop-color', 'stop-opacity', 'fx', 'fy',
])

// A deliberately small XML subset usable in both Electron main and the renderer, without parsing
// active documents. Only quoted attributes, fixed SVG names and local paint references are valid.
function staticSvg(bytes: Uint8Array): boolean {
  let xml: string
  try { xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim() } catch { return false }
  xml = xml.replace(/^<\?xml\s+version=["']1\.0["'](?:\s+encoding=["']utf-8["'])?(?:\s+standalone=["'](?:yes|no)["'])?\s*\?>\s*/i, '')
  if (!xml.startsWith('<svg') || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(xml)) return false
  const token = /<\/?([a-zA-Z]+)\b|\s+([a-zA-Z][\w-]*)\s*=\s*(?:"([^"<&]*)"|'([^'<&]*)')|\s*(\/?>)|([^<]+)/y
  const stack: string[] = []
  const names = new Set<string>()
  let index = 0, opening = false
  while (index < xml.length) {
    token.lastIndex = index
    const m = token.exec(xml)
    if (!m) return false
    index = token.lastIndex
    const [, tag, attr, double, single, end, content] = m
    if (tag) {
      if (opening || !tags.has(tag)) return false
      if (m[0].startsWith('</')) {
        if (stack.pop() !== tag || xml[index++] !== '>') return false
      } else {
        if ((tag === 'svg') !== (stack.length === 0) || stack.length >= 32) return false
        stack.push(tag); names.clear(); opening = true
      }
    } else if (attr) {
      if (!opening || !attributes.has(attr) || names.has(attr)) return false
      names.add(attr)
      const value = double ?? single
      if (attr === 'xmlns') {
        if (value !== 'http://www.w3.org/2000/svg') return false
      } else if (!/^url\(#[\w-]+\)$/.test(value) && /[\\:;@/]|url\s*\(/i.test(value)) return false
    } else if (end) {
      if (!opening) return false
      if (end === '/>') stack.pop()
      opening = false
    } else if (opening || (content.trim() && !['text', 'tspan', 'title', 'desc'].includes(stack.at(-1)!))) return false
    if (!stack.length && index !== xml.length) return false
  }
  return !opening && stack.length === 0
}

/** Check the actual format rather than trusting a data URI, filename or HTTP content type. */
export function ruleImageType(bytes: Uint8Array): RuleImage | null {
  const size = bytes.length
  if (!size || size > RULE_ICON_BYTES) return null
  const at = (start: number, len: number) => String.fromCharCode(...bytes.subarray(start, start + len))
  const data = new DataView(bytes.buffer, bytes.byteOffset, size)
  if (size >= 57 && at(0, 8) === '\x89PNG\r\n\x1a\n' && data.getUint32(8) === 13 && at(12, 4) === 'IHDR' && data.getUint32(16) && data.getUint32(20)) {
    let pixels = false
    for (let i = 33; i + 12 <= size;) {
      const length = data.getUint32(i), kind = at(i + 4, 4)
      if (kind === 'IDAT' && length) pixels = true
      if (kind === 'IEND') return pixels && !length && i + 12 === size ? 'png' : null
      i += length + 12
    }
  }
  if (size >= 32 && at(0, 3) === '\xff\xd8\xff' && at(size - 2, 2) === '\xff\xd9') {
    let frame = false
    for (let i = 2; i + 4 <= size && bytes[i] === 0xff;) {
      const marker = bytes[i + 1], length = data.getUint16(i + 2)
      if (marker === 0xff) { i++; continue }
      if (length < 2 || i + length + 2 >= size) return null
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 8 && data.getUint16(i + 5) && data.getUint16(i + 7)) frame = true
      if (marker === 0xda) return frame ? 'jpg' : null
      i += length + 2
    }
  }
  if (size >= 26 && ['GIF87a', 'GIF89a'].includes(at(0, 6)) && data.getUint16(6) && data.getUint16(8) &&
      bytes.includes(0x2c, 13) && bytes[size - 1] === 0x3b) return 'gif'
  if (size >= 24 && at(0, 4) === 'RIFF' && data.getUint32(4, true) + 8 === size && at(8, 4) === 'WEBP') {
    for (let i = 12; i + 8 <= size;) {
      const kind = at(i, 4), length = data.getUint32(i + 4, true)
      if (i + 8 + length > size) return null
      if ((kind === 'VP8 ' && length >= 10 && at(i + 11, 3) === '\x9d\x01\x2a') ||
          (kind === 'VP8L' && length >= 5 && bytes[i + 8] === 0x2f) || (kind === 'ANMF' && length >= 24)) return 'webp'
      i += length + 8 + length % 2
    }
  }
  return staticSvg(bytes) ? 'svg' : null
}

export function cleanDiscoveryIcon(value: unknown): string | undefined {
  if (value == null || value === '') return undefined
  if (typeof value !== 'string') throw Error('来源图标必须为 HTTPS 链接或 Base64 图片')
  if (value.length > MAX_BASE64 + 64) throw Error('来源图标不能超过 512 KiB')
  if (/[\x00-\x1f\x7f]/.test(value)) throw Error('来源图标含异常字符')
  const input = value.trim()
  if (!input) return undefined
  if (/^https:/i.test(input)) return iconUrl(input)
  const header = /^data:(image\/(?:png|jpe?g|gif|webp|svg\+xml));base64,/i.exec(input)
  const base64 = input.slice(header?.[0].length ?? 0)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1 || base64.length > MAX_BASE64) throw Error('来源图标的 Base64 编码无效')
  let binary: string
  try { binary = atob(base64) } catch { throw Error('来源图标的 Base64 编码无效') }
  if (binary.length > RULE_ICON_BYTES) throw Error('来源图标不能超过 512 KiB')
  const type = ruleImageType(Uint8Array.from(binary, c => c.charCodeAt(0)))
  if (!type || (header && header[1].toLowerCase().replace('image/jpg', 'image/jpeg') !== MIME[type])) throw Error('来源图标格式无效或含不安全的 SVG 内容')
  return `data:${MIME[type]};base64,${btoa(binary)}`
}
