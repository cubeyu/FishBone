import { randomUUID } from 'node:crypto'
import { discoveryUid, isAppStoreRule, isXhsRule } from '../../shared/discovery'
import { XHS_HOMEFEED_PATH } from '../../shared/discovery-xhs-requests'
import { normalizeRule } from '../../shared/discovery-engine'
import { cleanDiscoveryPage, defaultDiscoveryPage } from '../../shared/discovery-page'
import type {
  DiscoveryAction, DiscoveryChart, DiscoveryEvent, DiscoveryGroup, DiscoveryItem, DiscoveryLog, DiscoveryResult, DiscoveryRule, DiscoveryState,
} from '../../shared/discovery'
import type {
  DiscoveryMediaCacheRecord, DiscoverySavedDetail,
} from '../../shared/discovery-cache'
import type { SqliteConnection } from '../db/project-database'

type UserFields = Extract<DiscoveryAction, { type: 'edit' }>['patch']
type AppleBaseline = Pick<DiscoveryItem, 'country' | 'version' | 'metric'>
interface AppleOverlay {
  uid: string
  groupIds: string[]
  subscribed: boolean
  baseline?: AppleBaseline
}
interface StoredRule {
  id: string
  // A toggle alone should not freeze a built-in recipe across app upgrades.
  rule?: DiscoveryRule
  enabled: boolean
  previous?: DiscoveryRule
}
interface Records {
  rule: StoredRule
  item: DiscoveryItem
  apple: AppleOverlay
  group: DiscoveryGroup
  event: DiscoveryEvent
  log: DiscoveryLog
  cache: DiscoveryResult
  media: DiscoveryMediaCacheRecord
  detail: DiscoverySavedDetail
}
type Section = keyof Records
// Account modules auto-load every cursor page (XHS saved can span 100+ pages), so keep enough rows for a full pass.
const limits: Partial<Record<Section, number>> = { event: 500, log: 100, cache: 300 }
const applePrefix = discoveryUid('apple', 'app', '')

// Keep the same JSON boundary, update order and eviction policy in memory and on disk.
class DiscoveryRows {
  private readonly memory = new Map<Section, Map<string, string>>()

  constructor(private readonly db?: SqliteConnection) {
    db?.exec(`CREATE TABLE IF NOT EXISTS db_discovery (
      section TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(section, id)
    );
    CREATE INDEX IF NOT EXISTS db_discovery_section ON db_discovery(section)`)
  }

  write<T>(fn: () => T): T {
    return this.db ? this.db.transaction(fn).immediate() : fn()
  }

  get<K extends Section>(section: K, id: string): Records[K] | null {
    const row = this.db?.prepare('SELECT data FROM db_discovery WHERE section = ? AND id = ?').get(section, id) as { data: string } | undefined
    const data = this.db ? row?.data : this.memory.get(section)?.get(id)
    return data === undefined ? null : JSON.parse(data)
  }

  list<K extends Section>(section: K): Records[K][] {
    if (!this.db) return Array.from(this.memory.get(section)?.values() ?? [], data => JSON.parse(data))
    const rows = this.db.prepare('SELECT data FROM db_discovery WHERE section = ? ORDER BY rowid').all(section) as { data: string }[]
    return rows.map(row => JSON.parse(row.data))
  }

  set<K extends Section>(section: K, id: string, value: Records[K]): void {
    const data = JSON.stringify(value)
    const limit = limits[section]
    // Refreshing a cache key moves it to the newest position; editing a group or marking an event read must not.
    if (section === 'cache') this.delete(section, id)
    if (this.db) {
      this.db.prepare(`INSERT INTO db_discovery(section, id, data) VALUES (?, ?, ?)
        ON CONFLICT(section, id) DO UPDATE SET data = excluded.data`).run(section, id, data)
      if (limit) this.db.prepare(`DELETE FROM db_discovery WHERE rowid IN (
        SELECT rowid FROM db_discovery WHERE section = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?
      )`).run(section, limit)
      return
    }
    const entries = this.memory.get(section) ?? new Map<string, string>()
    entries.set(id, data)
    if (limit && entries.size > limit) entries.delete(entries.keys().next().value!)
    this.memory.set(section, entries)
  }

  delete(section: Section, id: string): void {
    if (this.db) this.db.prepare('DELETE FROM db_discovery WHERE section = ? AND id = ?').run(section, id)
    else this.memory.get(section)?.delete(id)
  }

  clear(section: Section, prefix = ''): void {
    if (this.db) this.db.prepare('DELETE FROM db_discovery WHERE section = ? AND instr(id, ?) = 1').run(section, prefix)
    else {
      const entries = this.memory.get(section)
      if (entries) for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key)
    }
  }
}

function categoryMigration(rule: DiscoveryRule): DiscoveryRule {
  if (!rule.charts.length || !rule.categories.some(c => !c.chart)) return rule
  return { ...rule, categories: rule.charts.flatMap(chart => rule.categories.filter(c => !c.chart || c.chart === chart.label).map(c => c.chart === chart.label ? c : { ...c, chart: chart.label })) }
}

// Older GitHub overrides predate account modules. Add the new defaults once, never after an explicit edit.
function upgradeGithubRule(rule: DiscoveryRule, preset: DiscoveryRule): DiscoveryRule {
  if ((rule.recipeVersion ?? 0) >= 3) return rule
  const labels = new Set(rule.charts.map(row => row.label))
  const additions = preset.charts.filter(row => row.requiresAccount && !labels.has(row.label))
  return { ...rule, recipeVersion: 3, charts: [...rule.charts, ...additions] }
}

function optionalAuth(auth: DiscoveryRule['auth']): DiscoveryRule['auth'] {
  if (!auth || !auth.required) return auth
  const { required: _required, ...rest } = auth
  return rest
}

function withXhsNoteType(rule: DiscoveryRule, preset: DiscoveryRule): DiscoveryRule {
  if (rule.params?.some(param => param.name === 'noteType')) return rule
  const noteType = preset.params?.find(param => param.name === 'noteType')
  if (!noteType) return rule
  // v3/v4 rules saved before the type filter inherit the new first param, keeping a customized sort.
  return { ...rule, params: rule.params ? [noteType, ...rule.params] : preset.params }
}

function withXhsChannels(rule: DiscoveryRule, preset: DiscoveryRule): DiscoveryRule {
  const channels = preset.categories.filter(category => category.chart === '推荐')
  if (!channels.length) return rule
  const existing = new Set(rule.categories.map(category => `${category.chart ?? ''}\u0000${category.label}`))
  const missing = channels.filter(category => !existing.has(`${category.chart ?? ''}\u0000${category.label}`))
  return missing.length ? { ...rule, categories: [...rule.categories, ...missing] } : rule
}

function withoutXhsHomefeedLogin(rule: DiscoveryRule): DiscoveryRule {
  let changed = false
  const charts = rule.charts.map(chart => {
    if (!chart.requiresAccount || chart.request?.path !== XHS_HOMEFEED_PATH) return chart
    changed = true
    const { requiresAccount: _requiresAccount, ...rest } = chart
    return rest as DiscoveryChart
  })
  return changed ? { ...rule, charts } : rule
}

// The old Xiaohongshu rule was a link-only placeholder backed by a fictional brand endpoint.
// Replace only an untouched placeholder; an edited rule is left alone apart from no longer making login mandatory.
function upgradeRedRule(rule: DiscoveryRule, preset: DiscoveryRule): DiscoveryRule {
  if ((rule.recipeVersion ?? 0) < 3) {
    const placeholder = rule.apiDomain === 'adapi.xiaohongshu.com' || rule.request?.path === '/api/open/pgy/note/post/data'
    if (!placeholder) {
      const auth = optionalAuth(rule.auth)
      const next = auth === rule.auth ? rule : { ...rule, ...(auth ? { auth } : {}) }
      return withXhsChannels(withXhsNoteType(next, preset), preset)
    }
    return { ...preset, enabled: rule.enabled, ...(rule.icon ? { icon: rule.icon } : {}) }
  }
  if ((rule.recipeVersion ?? 0) >= 4) return withXhsChannels(withXhsNoteType(withoutXhsHomefeedLogin(rule), preset), preset)
  // Older saved Xiaohongshu rules predate the account modules. Normalize their paging
  // defaults without invalidating existing account-module caches.
  let charts = rule.charts.map(chart => {
    if (!chart.requiresAccount) return chart
    let next = chart
    if (next.limit < 5000) next = { ...next, limit: 5000 }
    if ('autoLoadAll' in next) {
      const { autoLoadAll: _autoLoadAll, ...rest } = next
      next = rest as DiscoveryChart
    }
    if (next.label !== '我的专辑' && next.request?.pagination?.kind === 'cursor' && next.request.pagination.size !== 10) {
      next = { ...next, request: { ...next.request, pagination: { ...next.request.pagination, size: 10 } } }
    }
    return next
  })
  // Recipe v4: ordinary browsing no longer requires an account. Both the recommendation
  // list and search fall back to anonymous public entry points when signed out.
  const auth = optionalAuth(rule.auth)
  return withXhsChannels(withXhsNoteType(withoutXhsHomefeedLogin({ ...rule, recipeVersion: 4, charts, ...(auth ? { auth } : {}) }), preset), preset)
}

// V2 stored descriptive Apple examples that were never used online. Upgrade known defaults only.
function upgradeAppleRule(rule: DiscoveryRule, preset: DiscoveryRule): DiscoveryRule {
  if ((rule.recipeVersion ?? 0) >= 3) return rule
  const charts = rule.charts.map(row => {
    const original = preset.charts.find(item => item.mode === row.mode)
    if (!original || !row.request || row.request.method !== 'GET') return row
    const oldPath = original.path.replace('/api/v2/', '/').replace('100', '{limit}')
    if (row.path !== oldPath || row.request.path !== oldPath || (row.apiDomain || rule.apiDomain) !== original.apiDomain) return row
    return { ...row, path: original.path, request: { ...row.request, path: original.path }, parser: row.parser ?? original.parser }
  })
  const tabs = rule.tabs.map(row => {
    if (row.kind !== 'reviews' && row.kind !== 'versions') return row
    const original = preset.tabs.find(tab => tab.kind === row.kind)
    if (!original) return row
    if (!row.path && !row.parser && !row.apiDomain && !row.request?.path && !row.request?.credential && !Object.keys(row.request?.query ?? {}).length) {
      return { ...row, apiDomain: original.apiDomain, path: original.path, request: original.request, parser: original.parser }
    }
    const query = row.request?.query
    if (row.kind === 'reviews' && row.path === original.path && row.apiDomain === original.apiDomain && row.request &&
        query?.sort === 'recent' && query.offset === '{offset}' && query.platform === 'web' && query.limit === '20' && Object.keys(query).length === 4) {
      return { ...row, request: { ...row.request, query: { ...query, sort: '{sort}' } } }
    }
    return row
  })
  const search = rule.searchRequest
  const query = search?.query
  const legacySearch = search?.path === '/search' && query?.term === '{keyword}' && query.country === '{country}' &&
    query.entity === 'software' && query.limit === '{limit}' && Object.keys(query).length === 4
  return { ...rule, recipeVersion: 3, charts, tabs, searchRequest: legacySearch ? { ...search, query: preset.searchRequest?.query } : search }
}

function effectiveRule(stored: StoredRule | null, preset?: DiscoveryRule): DiscoveryRule | undefined {
  let rule = stored?.rule ?? preset
  // Old on/off preferences alone never install a retired preset.
  if (!rule) return undefined
  let enabled = stored?.enabled ?? rule.enabled
  if (!preset && ((rule.id === 'red' && !rule.provider) || (rule.id === 'twitter' && !rule.browser && !rule.localLink))) {
    try { rule = normalizeRule(rule) }
    catch { enabled = false }
  }
  if (stored?.rule && preset && isAppStoreRule(preset)) {
    const upgraded = upgradeAppleRule(stored.rule, preset)
    rule = { ...upgraded, provider: preset.provider, brand: preset.brand }
  }
  else if (stored?.rule && preset?.id === 'github') rule = upgradeGithubRule(stored.rule, preset)
  else if (stored?.rule && preset && isXhsRule(preset) && (!stored.rule.provider || (stored.rule.recipeVersion ?? 0) < 4)) {
    const old = upgradeRedRule(stored.rule, preset)
    const charts = old.charts.map(chart => {
      const base = preset.charts.find(c => c.chartKey === chart.chartKey || c.path === chart.path)
      const next = { ...chart, ...(base && base.label === chart.label && { labelEn: base.labelEn }) }
      if (base?.defaultCategory && chart.path === XHS_HOMEFEED_PATH && chart.request?.body?.category === base.defaultCategory) {
        return { ...next, defaultCategory: base.defaultCategory, request: { ...chart.request, body: { ...chart.request.body, category: '{category}' } } }
      }
      return next
    })
    rule = { ...old, charts, provider: preset.provider, brand: preset.brand, card: preset.card, guest: preset.guest,
      albumPath: preset.albumPath, ...(old.name === preset.name && { nameEn: preset.nameEn }) }
  }
  else if (stored?.rule && preset?.browser && !stored.rule.browser && (stored.rule.recipeVersion ?? 0) < 4) {
    const old = stored.rule
    const page = old.page && !old.page.toolbar.includes('charts') && !old.page.blocks?.some(b => b.kind === 'filter' && b.filter.id === 'view') ? {
      ...old.page, toolbar: ['charts' as const, ...old.page.toolbar],
      blocks: old.page.blocks && [{ kind: 'filter' as const, filter: { id: 'view', widget: 'view' as const } }, ...old.page.blocks],
    } : old.page
    const charts = (old.recipeVersion ?? 0) < 3 ? preset.charts : old.charts.map(c => ({
      ...preset.charts.find(row => row.chartKey === c.chartKey), ...c,
    }))
    rule = { ...old, recipeVersion: 4, auth: preset.auth, charts, page, browser: preset.browser, localLink: preset.localLink }
  }
  // Older overrides predate params. An explicit [] is a deliberate removal.
  const params = rule.params ?? preset?.params
  const auth = rule.auth ?? (isXhsRule(stored?.rule) && (stored?.rule?.recipeVersion ?? 0) >= 4 ? undefined : preset?.auth)
  // Inherit the declaration, never a capability-filtered snapshot, including on rollback.
  const page = cleanDiscoveryPage(rule.page ?? preset?.page ?? defaultDiscoveryPage(rule), rule)
  return categoryMigration({ ...rule, ...(params && { params }), ...(auth && { auth }), page, enabled })
}

function baseline({ country, version, metric }: DiscoveryItem): AppleBaseline {
  return { country, version, metric }
}

function changeDetail(before: Partial<DiscoveryItem>, after: DiscoveryItem): string | undefined {
  if (before.country !== after.country) return
  // A re-fetch, missing data, a newly available field or a local edit isn't an update.
  for (const key of ['version', 'metric', 'title', 'author', 'description'] as const) {
    const a = before[key]?.trim()
    const b = after[key]?.trim()
    if (!a || !b || a === b) continue
    let offset = 0
    while (offset < a.length && a[offset] === b[offset]) offset++
    const start = Math.max(0, offset - 40)
    const excerpt = (text: string) => (start ? '…' : '') + text.slice(start, start + 160)
    return `${excerpt(a)} → ${excerpt(b)}`
  }
}

export class DiscoveryRepository {
  private readonly rows: DiscoveryRows
  private apple = new Map<string, DiscoveryItem>()

  constructor(db?: SqliteConnection) {
    this.rows = new DiscoveryRows(db)
  }

  private ruleState(presets: DiscoveryRule[]): Pick<DiscoveryState, 'rules' | 'rollbackIds'> {
    const rules = new Map(structuredClone(presets).map(rule => [rule.id, rule]))
    const rollbackIds: string[] = []
    for (const row of this.rows.list('rule')) {
      const rule = effectiveRule(row, rules.get(row.id))
      if (!rule) continue
      rules.set(row.id, rule)
      if (row.previous) rollbackIds.push(row.id)
    }
    return { rules: [...rules.values()], rollbackIds }
  }

  rules(presets: DiscoveryRule[]): DiscoveryRule[] {
    return this.ruleState(presets).rules
  }

  state(presets: DiscoveryRule[], apple: DiscoveryItem[]): DiscoveryState {
    this.reconcileApple(apple)
    const ruleState = this.ruleState(presets)
    const browserSources = new Set(ruleState.rules.filter(rule => rule.browser).map(rule => rule.id))
    const items = [...this.rows.list('item'), ...structuredClone([...this.apple.values()])]
    for (const item of items) if (!item.linkOnly && browserSources.has(item.src)) item.snapshot = true
    items.sort((a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''))
    return {
      ...ruleState, items, groups: this.rows.list('group'),
      events: this.rows.list('event').reverse(), logs: this.rows.list('log').reverse(),
    }
  }

  findItem(uid: string): DiscoveryItem | null {
    if (!uid.startsWith(applePrefix)) return this.rows.get('item', uid)
    const item = this.apple.get(uid)
    if (!item) return null
    const overlay = this.rows.get('apple', uid)
    return { ...structuredClone(item), subscribed: overlay?.subscribed ?? false, groupIds: overlay?.groupIds ?? [] }
  }

  getCached(key: string): DiscoveryResult | null {
    try {
      const result = this.rows.get('cache', key)
      return Array.isArray(result?.items) ? result : null
    } catch (error) {
      if (error instanceof SyntaxError) return null
      throw error
    }
  }

  putCached(key: string, result: DiscoveryResult): void {
    this.rows.write(() => this.rows.set('cache', key, result))
  }

  /** Manual account-module refresh starts a new paging chain and drops old cursor-page results. */
  clearCache(scope = ''): void { this.rows.clear('cache', scope) }

  /** Tab snapshots are kept separately from the 15-minute query cache so saved details survive offline. */
  getDetail(uid: string): DiscoverySavedDetail | null {
    const detail = this.rows.get('detail', uid)
    return detail && typeof detail.tabs === 'object' ? detail : null
  }

  putDetailTab(uid: string, tab: string, result: DiscoveryResult, at = new Date().toISOString()): void {
    this.rows.write(() => {
      const current = this.getDetail(uid) ?? { uid, tabs: {}, updatedAt: at }
      current.tabs[tab] = { result: structuredClone(result), fetchedAt: result.fetchedAt ?? at }
      current.updatedAt = at
      this.rows.set('detail', uid, current)
    })
  }

  /** Editing a source's request or parser invalidates its saved tab snapshots, not the media cache. */
  clearDetailsForSource(sourceId: string): void {
    const prefix = `${sourceId}:`
    this.rows.write(() => {
      for (const detail of this.rows.list('detail')) {
        if (detail.uid.startsWith(prefix)) this.rows.delete('detail', detail.uid)
      }
    })
  }

  /** Media cache records live in the same SQLite database as favorites; files stay outside the DB. */
  getMedia(uid: string): DiscoveryMediaCacheRecord | null {
    const record = this.rows.get('media', uid)
    return record && record.slots && typeof record.slots === 'object' ? record : null
  }

  putMedia(record: DiscoveryMediaCacheRecord): void {
    this.rows.set('media', record.uid, record)
  }

  listMedia(): DiscoveryMediaCacheRecord[] {
    return this.rows.list('media')
  }

  deleteMedia(uid: string): void {
    this.rows.delete('media', uid)
  }

  log(entry: DiscoveryLog): void {
    this.rows.write(() => this.rows.set('log', randomUUID(), entry))
  }

  mutate(command: DiscoveryAction, presets: DiscoveryRule[]): void {
    this.rows.write(() => {
      switch (command.type) {
        case 'saveRule':
        case 'importRules': {
          const rules = command.type === 'saveRule' ? [command.rule] : command.rules
          const changes = rules.map(rule => ({ id: rule.id, rule, enabled: rule.enabled,
            previous: effectiveRule(this.rows.get('rule', rule.id), presets.find(p => p.id === rule.id)) }))
          for (const change of changes) this.rows.set('rule', change.id, change)
          break
        }
        case 'toggleRule': {
          const row = this.rows.get('rule', command.id)
          if (row || presets.some(p => p.id === command.id)) {
            this.rows.set('rule', command.id, { ...row, id: command.id, enabled: command.enabled })
          }
          break
        }
        case 'rollbackRule': {
          const rule = this.rows.get('rule', command.id)?.previous
          if (rule) this.rows.set('rule', command.id, { id: rule.id, rule, enabled: rule.enabled })
          break
        }
        case 'removeRule':
          this.rows.delete('rule', command.id)
          break
        case 'save':
          this.save(command.item)
          break
        case 'edit':
          this.edit(command.uid, command.patch)
          break
        case 'remove':
          this.remove(command.uid)
          break
        case 'saveGroup': {
          const { id, color } = command.group
          const name = command.group.name.trim()
          if (!id || !name || this.rows.list('group').some(g => g.id !== id && g.name === name)) {
            throw new Error('分组名称为空或已在使用')
          }
          this.rows.set('group', id, { id, name, color })
          break
        }
        case 'removeGroup':
          this.rows.delete('group', command.id)
          for (const section of ['item', 'apple'] as const) {
            for (const item of this.rows.list(section)) {
              if (!item.groupIds?.includes(command.id)) continue
              item.groupIds = item.groupIds.filter(id => id !== command.id)
              this.rows.set(section, item.uid, item)
            }
          }
          break
        case 'read':
          for (const event of this.rows.list('event')) {
            if (!event.read && (command.uid === undefined || event.uid === command.uid)) {
              this.rows.set('event', event.id, { ...event, read: true })
            }
          }
          break
      }
    })
  }

  private groups(ids: string[] = []): string[] {
    if (!ids.length) return []
    const valid = new Set(this.rows.list('group').map(({ id }) => id))
    return [...new Set(ids)].filter(id => valid.has(id))
  }

  private save(item: DiscoveryItem): void {
    const { uid } = item
    if (uid !== discoveryUid(item.src, item.type, item.id)) throw new Error('收藏标识与来源不匹配')
    if (uid.startsWith(applePrefix)) {
      const row = this.rows.get('apple', uid)
      if (row) this.trackApple(row, item)
      else if (item.groupIds?.length || item.subscribed) {
        this.rows.set('apple', uid, {
          uid, groupIds: this.groups(item.groupIds), subscribed: item.subscribed ?? false,
          baseline: item.subscribed ? baseline(item) : undefined,
        })
      }
      return
    }
    const previous = this.rows.get('item', uid)
    const local = previous ?? item
    const saved: DiscoveryItem = {
      ...previous, ...item, addedAt: previous?.addedAt ?? item.addedAt ?? new Date().toISOString(),
      note: local.note ?? '', tags: local.tags ?? [], subscribed: local.subscribed ?? false,
      groupIds: previous?.groupIds ?? this.groups(item.groupIds),
    }
    this.rows.set('item', uid, saved)
    if (previous?.subscribed) this.recordChange(previous, saved)
  }

  private edit(uid: string, patch: UserFields): void {
    if (uid.startsWith(applePrefix)) {
      const row = this.rows.get('apple', uid) ?? { uid, subscribed: false, groupIds: [] }
      if (patch.groupIds !== undefined) row.groupIds = this.groups(patch.groupIds)
      if (patch.subscribed !== undefined && patch.subscribed !== row.subscribed) {
        row.subscribed = patch.subscribed
        const current = this.apple.get(uid)
        row.baseline = current && row.subscribed ? baseline(current) : undefined
      }
      this.rows.set('apple', uid, row)
      return
    }
    const item = this.rows.get('item', uid)
    if (!item) return
    if (patch.note !== undefined) item.note = patch.note
    if (patch.tags !== undefined) item.tags = [...new Set(patch.tags.map(t => t.trim()).filter(Boolean))]
    if (patch.groupIds !== undefined) item.groupIds = this.groups(patch.groupIds)
    if (patch.subscribed !== undefined) item.subscribed = patch.subscribed
    this.rows.set('item', uid, item)
  }

  private remove(uid: string): void {
    this.rows.delete(uid.startsWith(applePrefix) ? 'apple' : 'item', uid)
    this.rows.delete('detail', uid)
    for (const event of this.rows.list('event')) {
      if (event.uid === uid) this.rows.delete('event', event.id)
    }
    this.apple.delete(uid)
  }

  private recordChange(before: Partial<DiscoveryItem>, item: DiscoveryItem): void {
    const detail = changeDetail(before, item)
    if (!detail) return
    const id = randomUUID()
    this.rows.set('event', id, { id, uid: item.uid, title: item.title, detail, at: new Date().toISOString(), read: false })
  }

  private trackApple(row: AppleOverlay, item: DiscoveryItem): void {
    if (!row.subscribed) return
    const previous = row.baseline
    const next = baseline(item)
    if (previous && previous.country === next.country && previous.version === next.version && previous.metric === next.metric) return
    this.rows.write(() => {
      if (previous) this.recordChange(previous, item)
      this.rows.set('apple', row.uid, { ...row, baseline: next })
    })
  }

  // The native library supplies the complete list. Never duplicate its notes, tags or saved IDs on disk.
  private reconcileApple(apple: DiscoveryItem[]): void {
    const current = new Map<string, DiscoveryItem>()
    for (const item of structuredClone(apple)) {
      current.set(item.uid, { ...item, groupIds: [], subscribed: false })
    }
    for (const row of this.rows.list('apple')) {
      const item = current.get(row.uid)
      if (!item) {
        this.rows.write(() => this.remove(row.uid))
        continue
      }
      item.groupIds = row.groupIds
      item.subscribed = row.subscribed
      this.trackApple(row, item)
    }
    this.apple = current
  }
}
