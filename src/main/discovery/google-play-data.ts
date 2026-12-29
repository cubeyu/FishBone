import { PLAY_DETAILS, playPackage } from '../../shared/discovery-play'
import { playImageUrl } from './google-play-http'

type Row = Record<string, unknown>

// Play publishes positional arrays in page data and in its read-only list responses.
// Only JSON is decoded; no downloaded script, HTML or rule is executed.
function at(value: unknown, ...path: number[]): unknown {
  for (const index of path) {
    if (!Array.isArray(value)) return
    value = value[index]
  }
  return value
}

function text(value: unknown, limit = 512): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function stars(value: unknown) {
  const rating = number(value)
  if (rating && rating <= 5) return Math.round(rating * 100) / 100
}

function date(seconds: unknown) {
  const value = number(seconds)
  return value && value < 253402300800 ? new Date(value * 1000).toISOString() : ''
}

function price(value: unknown) {
  return at(value, 0) === 0 ? '0' : text(at(value, 2), 64)
}

const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }
function description(value: unknown) {
  return text(value, 32000).replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]{1,512}>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, key: string) => {
      if (key[0] !== '#') return entities[key.toLowerCase()] ?? entity
      const n = Number(key.slice(1).replace(/^x/i, '0x'))
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity
    }).trim().slice(0, 16000)
}

function* datasets(html: string) {
  for (const fragment of html.split('AF_initDataCallback(').slice(1)) {
    const end = fragment.indexOf('</script>')
    if (end < 0) continue
    const script = fragment.slice(0, end)
    const start = /\bdata\s*:\s*/.exec(script)
    const stop = script.lastIndexOf('sideChannel:')
    if (!start || stop <= start.index) continue
    try {
      const data = JSON.parse(script.slice(start.index + start[0].length, stop).replace(/,\s*$/, ''))
      if (Array.isArray(data)) yield data
    } catch { /* Ignore unrelated page fragments. */ }
  }
}

export function playRpcData(response: string, rpc: string): unknown {
  const body = response.replace(/^\)\]\}'\s*/, '')
  for (const line of body.split('\n')) {
    if (!line.startsWith('[[')) continue
    try {
      const records: unknown = JSON.parse(line)
      if (!Array.isArray(records)) continue
      const entry = records.find(record => record?.[0] === 'wrb.fr' && record[1] === rpc)
      if (typeof entry?.[2] === 'string') return JSON.parse(entry[2])
    } catch { /* The next frame may contain the requested record. */ }
  }
  throw Error('Google Play 返回格式有变化，无法读取商店数据')
}

function card(value: unknown) {
  const id = at(value, 0, 0)
  const title = text(at(value, 3))
  if (!playPackage(id) || !title) return
  return { id, title, iconUrl: playImageUrl(at(value, 1, 3, 2), 'icon'), author: text(at(value, 14)),
    rating: stars(at(value, 4, 1)), price: price(at(value, 8, 1, 0)), description: description(at(value, 13, 1)) }
}

function cards(rows: unknown) {
  if (!Array.isArray(rows)) throw Error('Google Play 榜单或列表格式无效')
  const apps = rows.map(row => card(at(row, 0))).filter(row => !!row)
  if (rows.length && !apps.length) throw Error('未能识别 Google Play 应用卡片')
  return apps
}

export function playChart(data: unknown) {
  return cards(at(data, 0, 1, 0, 28, 0))
}

function appInfo(value: unknown, id: string) {
  const title = text(at(value, 0, 0))
  if (!title) throw Error('Google Play 应用缺少标题')
  const tail = Array.isArray(value) ? value.at(-1) : undefined
  const optional = (index: number) => at(value, index) ?? (tail && typeof tail === 'object' && !Array.isArray(tail) ? tail[index + 1] : undefined)
  const version = text(at(optional(140), 0, 0, 0), 128)
  const androidVersion = text(at(optional(140), 1, 1, 0, 0, 1), 128)
  const updatedAt = date(at(optional(145), 0, 1, 0)) || text(at(optional(145), 0, 0), 64)
  const releaseNotes = description(at(optional(144), 1, 1))
  const images = at(value, 78, 0)
  const screens = Array.isArray(images) ? images.slice(0, 32).flatMap(entry => {
    const image = playImageUrl(at(entry, 3, 2), 'screenshot')
    return image ? [{ image }] : []
  }) : []
  return { id, title, author: text(at(value, 68, 0)), description: description(at(value, 72, 0, 1) || at(value, 73, 0, 1)),
    iconUrl: playImageUrl(at(value, 95, 0, 3, 2), 'icon'), category: text(at(value, 79, 0, 0, 0)),
    rating: stars(at(value, 51, 0, 1)), ratings: number(at(value, 51, 2, 1)), installs: text(at(value, 13, 0), 80),
    price: price(at(value, 57, 0, 0, 0, 0, 1, 0)), version, androidVersion, updatedAt, releaseNotes, screens,
    versions: version || androidVersion || updatedAt || releaseNotes ? [{ version, androidVersion, date: updatedAt, notes: releaseNotes }] : [] }
}

function featuredId(section: unknown) {
  const id = at(section, 23, 16, 3, 12, 0, 0)
  if (playPackage(id)) return id
  const link = text(at(section, 23, 17, 0, 0, 4, 2))
  if (!link.startsWith(`${PLAY_DETAILS}?`)) return
  const params = new URLSearchParams(link.slice(link.indexOf('?') + 1))
  const pkg = params.get('id')
  if (params.getAll('id').length === 1 && playPackage(pkg)) return pkg
}

export function playSearch(html: string) {
  for (const data of datasets(html)) {
    const sections = at(data, 0, 1)
    if (!Array.isArray(sections)) continue
    const results = sections.find(section => Array.isArray(at(section, 22, 0)))
    const apps = results ? cards(at(results, 22, 0)) : []
    for (const section of sections) {
      const id = featuredId(section)
      if (!id) continue
      const info = at(section, 23, 16, 2)
      if (!text(at(info, 0, 0))) return apps
      return [appInfo(info, id), ...apps.filter(app => app.id !== id)]
    }
    if (results) return apps
  }
  // An empty search page still has a result section, not a challenge / consent page.
  if (/\bds:4\b/.test(html) && /(?:no results|did not match|couldn.t find|未找到|没有找到|見つかりません)/i.test(html)) return []
  throw Error('无法识别 Google Play 搜索结果，请检查商店访问状态')
}

export function playDetails(html: string, id: string) {
  for (const data of datasets(html)) {
    const info = at(data, 1, 2)
    if (at(info, 77, 0) === id) return appInfo(info, id)
  }
  throw Error('Google Play 未返回此包名的应用详情，请确认应用和地区')
}

export function playReviews(data: unknown) {
  const rows = at(data, 0)
  if (!Array.isArray(rows) && rows != null) throw Error('Google Play 评价格式无效')
  const reviews: Row[] = []
  for (const row of rows ?? []) {
    const content = text(at(row, 4), 8192)
    if (!content) continue
    reviews.push({ id: text(at(row, 0)), author: text(at(row, 1, 0)), stars: stars(at(row, 2)), content,
      date: date(at(row, 5, 0)), version: text(at(row, 10), 128), thumbsUp: number(at(row, 6)), reply: text(at(row, 7, 1), 8192) })
  }
  return { reviews, cursor: at(data, 1, 1) }
}
