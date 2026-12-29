'use strict'

// After tsc: ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/verify-discovery-storage.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const out = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '../dist')
const { ProjectDatabase } = require(path.join(out, 'main/db/project-database.js'))
const { discoveryUid } = require(path.join(out, 'shared/discovery.js'))
const { discoveryPresets, isDiscoveryPreset } = require(path.join(out, 'shared/discovery-presets.js'))
const { DiscoveryService } = require(path.join(out, 'main/discovery/service.js'))
const { importDiscoveryRule } = require(path.join(out, 'shared/discovery-transfer.js'))
const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const { defaultDiscoveryPage, discoveryPage } = require(path.join(out, 'shared/discovery-page.js'))

const preset = {
  id: 'example', name: 'Example', type: 'repo', version: '1', enabled: true, interval: '1h',
  domain: 'example.org', apiDomain: 'example.org', path: '/repos/{id}', linkPatterns: [],
  request: { method: 'GET', path: '/repos/{id}' }, map: {}, sample: {}, charts: [], categories: [], tabs: [],
}
const presets = [preset]
const customPage = {
  ...defaultDiscoveryPage(preset), actions: [], toolbar: [], blocks: [], categories: 'tabs', layout: 'grid',
  columns: [{ field: 'stars', label: '收藏数' }, { field: 'title' }],
}
const group = { id: 'saved', name: 'Research', color: '#ab3e01' }
const item = {
  src: preset.id, type: 'repo', id: 'org/repo', uid: discoveryUid(preset.id, 'repo', 'org/repo'),
  title: 'Repo', author: 'org', url: 'https://example.org/org/repo', version: '1.0', addedAt: '2026-01-01',
}
const appleId = '111111'
const appleUid = discoveryUid('apple', 'app', appleId)
const nativeItem = (db, version = '1.0') => {
  const app = db.getSavedAppByAppleId(appleId)
  return {
    uid: appleUid, src: 'apple', type: 'app', id: appleId, country: 'us', title: 'App', author: 'Studio',
    url: 'https://apps.apple.com/us/app/id111111', version, appleSavedId: app.id, note: app.note, tags: app.tags,
  }
}

function seed(db) {
  const repo = db.discovery
  const mutate = action => repo.mutate(action, presets)
  assert.deepEqual(repo.state(presets, []), { rules: presets, items: [], groups: [], events: [], logs: [], rollbackIds: [] })
  mutate({ type: 'toggleRule', id: preset.id, enabled: false })
  assert.equal(repo.rules([{ ...preset, version: '2' }])[0].version, '2')
  assert.equal(repo.rules(presets)[0].enabled, false)
  assert.equal(preset.enabled, true)
  mutate({ type: 'saveRule', rule: { ...preset, version: '3', page: customPage } })
  mutate({ type: 'toggleRule', id: preset.id, enabled: false })
  mutate({ type: 'saveRule', rule: { ...preset, id: 'another' } })
  mutate({ type: 'saveGroup', group })
  assert.throws(() => mutate({ type: 'saveGroup', group: { ...group, id: 'other' } }))
  mutate({ type: 'saveGroup', group: { ...group, name: 'Updated' } })

  const app = db.createSavedApp({ appleId, primaryStorefront: 'us', source: { type: 'link' } })
  db.updateSavedApp(app.id, { note: 'only-native-note', tags: ['only-native-tag'] })
  // An old native favorite may have no discovery row or cached snapshot when the first edit arrives.
  mutate({ type: 'edit', uid: appleUid, patch: { groupIds: [group.id], subscribed: true, note: 'ignored', tags: ['ignored'] } })
  const apple = nativeItem(db)
  const initial = repo.state(presets, [apple])
  assert.deepEqual(initial.items, [{ ...apple, groupIds: [group.id], subscribed: true }])
  assert.equal(initial.events.length, 0)
  mutate({ type: 'save', item })
  mutate({ type: 'edit', uid: item.uid, patch: { note: 'mine', tags: ['v1', 'v1'], groupIds: [group.id, group.id], subscribed: true } })
  const refresh = { ...item, note: '', tags: [], groupIds: [], subscribed: false, addedAt: '2026-03-01', updatedAt: '2026-03-02' }
  mutate({ type: 'save', item: refresh })
  assert.deepEqual(repo.state(presets, [apple]).events, [])
  mutate({ type: 'save', item: { ...refresh, version: '1.1' } })
  mutate({ type: 'save', item: { ...refresh, version: '1.1' } })
  const result = { items: [item], fetchedAt: '2026-03-01', next: 'page2' }
  for (let i = 0; i < 304; i++) {
    repo.putCached(String(i), result)
    repo.log({ source: preset.id, at: '2026-03-01', ok: true, status: String(i) })
  }
  assert.equal(repo.getCached('0'), null)
  repo.putCached('query', result)
  repo.getCached('query').items[0].title = 'mutated'
  repo.findItem(item.uid).groupIds.length = 0
  repo.putDetailTab(item.uid, '内容', { items: [], rows: [{ title: 'cached article' }], fetchedAt: '2026-03-01T00:00:00.000Z' }, '2026-03-01T00:00:00.000Z')
  repo.putDetailTab(item.uid, '评论', { items: [], rows: [{ content: 'cached comment' }] }, '2026-03-01T00:01:00.000Z')
  repo.putMedia({
    uid: item.uid, title: 'Repo', dir: 'Repo-12345678', updatedAt: '2026-03-01T00:00:00.000Z',
    slots: { 'image-0': { kind: 'image', url: 'https://sns-webpic-qc.xhscdn.com/a.jpg?sig=1', urlKey: '/a.jpg', file: 'image-0.jpg', mime: 'image/jpeg', bytes: 3, cachedAt: '2026-03-01T00:00:00.000Z' } },
  })
  db.resetAll()
}

function verify(db) {
  const repo = db.discovery
  const mutate = action => repo.mutate(action, presets)
  assert.deepEqual(repo.rules(presets).map(r => r.id), ['example', 'another'])
  assert.equal(repo.rules(presets)[0].version, '3')
  assert.deepEqual(repo.rules(presets)[0].page, customPage, 'disabled sources retain their layout and explicit empty controls')
  const legacy = repo.rules(presets)[1]
  assert.equal('views' in legacy.page, false, 'stored pages no longer carry hardcoded view tabs')
  assert.equal('views' in discoveryPage(legacy), false)
  const searchable = { ...legacy, searchRequest: { method: 'GET', path: '/search' } }
  assert.equal('views' in discoveryPage(searchable), false)
  const app = db.getSavedAppByAppleId(appleId)
  db.updateSavedApp(app.id, { note: 'native-override', tags: ['new-native-tag'] })
  const apple = nativeItem(db, '1.2')
  mutate({ type: 'save', item: apple })
  const state = () => repo.state(presets, [apple])
  const result = state()
  assert.deepEqual(result.groups, [{ ...group, name: 'Updated' }])
  assert.deepEqual(result.rollbackIds, [preset.id])
  assert.deepEqual(result.events.map(e => [e.uid, e.read]), [[appleUid, false], [item.uid, false]])
  assert.match(result.events[0].detail, /1[.]0.*1[.]2/)
  assert.equal(result.items.length, 2)
  assert.deepEqual(repo.findItem(appleUid), { ...apple, groupIds: [group.id], subscribed: true })
  assert.deepEqual(repo.findItem(item.uid), {
    ...item, version: '1.1', updatedAt: '2026-03-02', groupIds: [group.id], subscribed: true, note: 'mine', tags: ['v1'],
  })
  assert.equal(result.logs.length, 100)
  assert.equal(result.logs[0].status, '303')
  assert.equal(result.logs.at(-1).status, '204')
  assert.deepEqual(repo.getCached('query'), { items: [item], fetchedAt: '2026-03-01', next: 'page2' })
  assert.equal(repo.getCached('missing'), null)
  assert.deepEqual(repo.getDetail(item.uid).tabs['内容'].result.rows, [{ title: 'cached article' }], 'tab snapshots survive restart')
  assert.deepEqual(repo.getDetail(item.uid).tabs['评论'].result.rows, [{ content: 'cached comment' }], 'tabs keep separate snapshots')
  assert.equal(repo.getMedia(item.uid).slots['image-0'].file, 'image-0.jpg', 'media record survives restart')
  assert.equal(repo.listMedia().length, 1)
  repo.putDetailTab(item.uid, '内容', { items: [], rows: [{ title: 'updated article' }] }, '2026-03-02T00:00:00.000Z')
  assert.deepEqual(Object.keys(repo.getDetail(item.uid).tabs), ['内容', '评论'], 'updating one tab keeps the other snapshot')
  assert.equal(repo.getDetail(item.uid).tabs['内容'].result.rows[0].title, 'updated article')
  repo.clearDetailsForSource('other'); assert.ok(repo.getDetail(item.uid), 'another source edit keeps the snapshot')
  repo.clearDetailsForSource(preset.id); assert.equal(repo.getDetail(item.uid), null, 'editing the source request or parser clears its snapshots')
  repo.putDetailTab(item.uid, '内容', { items: [], rows: [{ title: 'stored before remove' }] }, '2026-03-03T00:00:00.000Z')
  if (db.kind === 'sqlite') {
    const sql = db.storage.db
    const row = sql.prepare("SELECT data FROM db_discovery WHERE section = 'apple' AND id = ?").get(appleUid)
    assert.deepEqual(Object.keys(JSON.parse(row.data)).sort(), ['baseline', 'groupIds', 'subscribed', 'uid'])
    assert.equal(sql.prepare("SELECT 1 FROM db_discovery WHERE section = 'item' AND id = ?").get(appleUid), undefined)
    sql.prepare("UPDATE db_discovery SET data = ? WHERE section = 'cache' AND id = ?").run('{', 'query')
    assert.equal(repo.getCached('query'), null)
    sql.exec(`CREATE TEMP TRIGGER stop_event BEFORE INSERT ON db_discovery WHEN NEW.section = 'event'
      BEGIN SELECT RAISE(ABORT, 'event failed'); END`)
    assert.throws(() => mutate({ type: 'save', item: { ...item, version: 'bad' } }), /event failed/)
    sql.exec('DROP TRIGGER stop_event')
    assert.equal(repo.findItem(item.uid).version, '1.1')
  }
  mutate({ type: 'rollbackRule', id: preset.id })
  assert.deepEqual(state().rollbackIds, [])
  assert.deepEqual(repo.rules(presets)[0], { ...preset, enabled: false, page: defaultDiscoveryPage(preset) })
  mutate({ type: 'removeRule', id: 'another' })
  const upgraded = [{ ...preset, params: [{ name: 'locale', type: 'text', default: 'en' }] }]
  assert.deepEqual(repo.rules(upgraded)[0].params, upgraded[0].params, 'old saved rules inherit newly declared dimensions')
  repo.mutate({ type: 'saveRule', rule: { ...preset, params: [] } }, upgraded)
  assert.deepEqual(repo.rules(upgraded)[0].params, [], 'explicitly removed dimensions stay removed')
  mutate({ type: 'removeRule', id: preset.id })
  assert.deepEqual(repo.rules(presets), presets)
  // Simulate the previous client's preset catalogue only for the repository migration cases.
  const builtins = [...discoveryPresets(), ...fixtures.all()]
  const base = builtins.find(rule => rule.id === 'twitter')
  const old = { ...base, name: '旧 X', recipeVersion: 2, enabled: false, browser: undefined, localLink: undefined, auth: undefined, charts: [], page: { ...base.page,
    blocks: base.page.blocks.filter(b => b.filter?.id !== 'view'), toolbar: ['search', 'sort', 'layout'], columns: [{ field: 'title' }] } }
  repo.mutate({ type: 'saveRule', rule: old }, builtins)
  const migrated = repo.rules(builtins).find(r => r.id === 'twitter')
  assert.equal(migrated.enabled, false)
  assert.equal(migrated.name, '旧 X')
  assert.deepEqual(migrated.page.columns, old.page.columns)
  assert.ok(migrated.page.toolbar.includes('charts'))
  assert.equal(migrated.charts.length, base.charts.length)
  repo.mutate({ type: 'removeRule', id: base.id }, builtins)
  const oldApple = structuredClone(builtins.find(rule => rule.id === 'apple'))
  delete oldApple.page
  oldApple.recipeVersion = 2
  oldApple.charts[0].request.path = oldApple.charts[0].path = '/{country}/apps/top-free/{limit}/apps.json'
  oldApple.charts[0].label = 'My chart'
  delete oldApple.charts[0].parser
  oldApple.charts[1].request.query.lang = 'custom'
  oldApple.searchRequest.query.lang = 'custom'
  oldApple.tabs[3].request.query.sort = 'recent'
  oldApple.tabs[4] = { label: 'History', kind: 'versions', enabled: true, path: '', field: '' }
  repo.mutate({ type: 'saveRule', rule: oldApple }, builtins)
  const updated = repo.rules(builtins).find(rule => rule.id === 'apple')
  assert.deepEqual(updated.page, builtins.find(rule => rule.id === 'apple').page, 'old Apple overrides inherit page defaults')
  assert.equal(updated.charts[0].label, 'My chart')
  assert.equal(updated.charts[0].request.path, '/api/v2/{country}/apps/top-free/100/apps.json')
  assert.equal(updated.charts[0].parser.root, 'feed.results')
  assert.equal(updated.charts[1].request.query.lang, 'custom')
  assert.equal(updated.searchRequest.query.lang, 'custom')
  assert.equal(updated.tabs[3].request.query.sort, '{sort}')
  assert.equal(updated.tabs[4].label, 'History')
  assert.equal(updated.tabs[4].apiDomain, 'apps.apple.com')
  repo.mutate({ type: 'saveRule', rule: { ...updated, page: customPage } }, builtins)
  assert.deepEqual(repo.rules(builtins).find(rule => rule.id === 'apple').page, customPage)
  repo.mutate({ type: 'rollbackRule', id: 'apple' }, builtins)
  assert.deepEqual(repo.rules(builtins).find(rule => rule.id === 'apple').page, updated.page)
  repo.mutate({ type: 'removeRule', id: 'apple' }, builtins)
  const oldRed = structuredClone(builtins.find(rule => rule.id === 'red'))
  oldRed.recipeVersion = 2
  oldRed.apiDomain = 'adapi.xiaohongshu.com'
  oldRed.request = { method: 'POST', path: '/api/open/pgy/note/post/data', auth: 'apiKey', credential: 'xhs-brand', headers: { 'Content-Type': 'application/json' }, body: { user_id: '{account}', page_num: '{page}', page_size: '{limit}' }, pagination: { kind: 'page', pageKey: 'page_num', sizeKey: 'page_size', size: 20, nextPath: 'data.total_page' } }
  oldRed.charts = [{ label: '授权笔记', mode: 'source', enabled: true, limit: 100, path: oldRed.request.path, request: oldRed.request, parser: oldRed.parser }]
  delete oldRed.auth
  repo.mutate({ type: 'saveRule', rule: oldRed }, builtins)
  const migratedRed = repo.rules(builtins).find(rule => rule.id === 'red')
  assert.equal(migratedRed.recipeVersion, 4, 'old placeholder Xiaohongshu rule upgrades')
  assert.equal(migratedRed.apiDomain, 'edith.xiaohongshu.com')
  assert.equal(migratedRed.auth.required, undefined, 'upgraded rule no longer requires login')
  assert.equal(migratedRed.charts[0].label, '推荐')
  assert.equal('requiresAccount' in migratedRed.charts[0], false, 'migrated homefeed is guest-capable')
  assert.ok(migratedRed.page.toolbar.includes('charts'))
  repo.mutate({ type: 'removeRule', id: 'red' }, builtins)
  const oldV3Red = structuredClone(builtins.find(rule => rule.id === 'red'))
  oldV3Red.recipeVersion = 3
  oldV3Red.auth.required = true
  oldV3Red.params = oldV3Red.params.filter(param => param.name !== 'noteType') // v3 predates the type filter
  oldV3Red.categories = [] // v3 predates the official explore channels
  delete oldV3Red.charts.find(chart => chart.label === '推荐').requiresAccount // v3 did not mark the signed homefeed as login-only
  for (const chart of oldV3Red.charts) {
    if (!chart.requiresAccount) continue
    chart.autoLoadAll = true
    chart.limit = 100
    if (chart.label !== '我的专辑' && chart.request?.pagination) chart.request.pagination.size = 20
  }
  repo.mutate({ type: 'saveRule', rule: oldV3Red }, builtins)
  const upgradedV3Red = repo.rules(builtins).find(rule => rule.id === 'red')
  assert.equal(upgradedV3Red.recipeVersion, 4, 'stored Xiaohongshu rule upgrades to optional auth')
  assert.equal(upgradedV3Red.auth.required, undefined, 'stored required flag is cleared by the recipe migration')
  assert.equal('requiresAccount' in upgradedV3Red.charts.find(chart => chart.label === '推荐'), false, 'v3 homefeed becomes guest-capable')
  for (const chart of upgradedV3Red.charts.filter(chart => chart.requiresAccount && chart.label !== '推荐')) {
    assert.equal('autoLoadAll' in chart, false, chart.label + ' stays manual-only')
    assert.equal(chart.limit, 5000, chart.label + ' keeps enough pages for manual loading')
  }
  assert.equal(upgradedV3Red.charts.find(chart => chart.label === '我的收藏').request.pagination.size, 10)
  assert.equal(upgradedV3Red.charts.find(chart => chart.label === '推荐').limit, 100, 'homefeed is not treated as an account module')
  assert.equal(upgradedV3Red.charts.find(chart => chart.label === '推荐').request.pagination.size, 20)
  assert.deepEqual(upgradedV3Red.params.map(param => param.name), ['noteType', 'sort'], 'v3 rules inherit the type filter before their old sort param')
  assert.equal(upgradedV3Red.categories.length, 11, 'v3 rules inherit the official explore channels')
  assert.equal(upgradedV3Red.categories.find(category => category.label === '穿搭').value, 'homefeed.fashion_v3')
  repo.mutate({ type: 'removeRule', id: 'red' }, builtins)
  const v4Red = structuredClone(builtins.find(rule => rule.id === 'red'))
  repo.mutate({ type: 'saveRule', rule: v4Red }, builtins)
  const stableV4Red = repo.rules(builtins).find(rule => rule.id === 'red')
  assert.deepEqual(JSON.parse(JSON.stringify(stableV4Red)), JSON.parse(JSON.stringify(v4Red)), 'v4 Xiaohongshu rules round-trip without changing homefeed defaults')
  assert.equal(stableV4Red.charts.find(chart => chart.label === '推荐').limit, 100)
  assert.equal(stableV4Red.charts.find(chart => chart.label === '推荐').request.pagination.size, 20)
  const staleV4 = structuredClone(v4Red)
  delete staleV4.provider
  delete staleV4.guest
  delete staleV4.charts[0].defaultCategory
  staleV4.charts[0].request.body.category = 'homefeed_recommend'
  staleV4.charts.find(chart => chart.label === '推荐').requiresAccount = true
  repo.mutate({ type: 'saveRule', rule: staleV4 }, builtins)
  const legacyRed = repo.rules(builtins).find(rule => rule.id === 'red')
  assert.equal('requiresAccount' in legacyRed.charts.find(chart => chart.label === '推荐'), false, 'v4 rules clear the old homefeed login-only flag')
  assert.equal(legacyRed.provider, 'xiaohongshu')
  assert.equal(legacyRed.guest, 'explore')
  assert.equal(legacyRed.charts[0].request.body.category, '{category}')
  repo.mutate({ type: 'removeRule', id: 'red' }, builtins)
  const noTypeV4 = structuredClone(v4Red)
  delete noTypeV4.provider
  noTypeV4.params = noTypeV4.params.filter(param => param.name !== 'noteType')
  repo.mutate({ type: 'saveRule', rule: noTypeV4 }, builtins)
  assert.deepEqual(repo.rules(builtins).find(rule => rule.id === 'red').params.map(param => param.name), ['noteType', 'sort'], 'v4 rules saved before the filter also inherit it')
  const customRed = { ...v4Red, categories: v4Red.categories.slice(1), guest: undefined }
  repo.mutate({ type: 'saveRule', rule: customRed }, builtins)
  const customized = repo.rules(builtins).find(rule => rule.id === 'red')
  assert.deepEqual(customized.categories, customRed.categories, 'explicitly removed channels are not restored by legacy migrations')
  assert.equal(customized.guest, undefined)
  repo.mutate({ type: 'removeRule', id: 'red' }, builtins)
  mutate({ type: 'read', uid: item.uid })
  assert.deepEqual(state().events.map(e => e.read), [false, true])
  mutate({ type: 'read' })
  assert.deepEqual(state().events.map(e => e.read), [true, true])
  mutate({ type: 'removeGroup', id: group.id })
  assert.deepEqual(state().items.map(i => i.groupIds), [[], []])
  mutate({ type: 'edit', uid: item.uid, patch: { subscribed: false, tags: [], note: '' } })
  mutate({ type: 'save', item: { ...item, version: '1.3' } })
  assert.equal(state().events.length, 2)
  assert.equal(repo.findItem(item.uid).note, '')
  apple.version = '1.4'
  assert.match(state().events[0].detail, /1[.]2.*1[.]4/)
  assert.equal(state().events.length, 3)
  db.deleteSavedApp(app.id)
  assert.deepEqual(repo.state(presets, []).events.map(e => e.uid), [item.uid])
  assert.equal(repo.findItem(appleUid), null)
  const replacement = db.createSavedApp({ appleId, primaryStorefront: 'us', source: { type: 'link' } })
  const restored = repo.state(presets, [nativeItem(db)]).items.find(i => i.uid === appleUid)
  assert.equal(restored.appleSavedId, replacement.id)
  assert.ok(!restored.subscribed)
  db.deleteSavedApp(replacement.id)
  mutate({ type: 'remove', uid: appleUid })
  const intro = 'Intro. '.repeat(40)
  mutate({ type: 'edit', uid: item.uid, patch: { subscribed: true } })
  const current = repo.findItem(item.uid)
  mutate({ type: 'save', item: { ...current, description: intro + 'old' } })
  mutate({ type: 'save', item: { ...current, description: intro + 'new' } })
  assert.match(repo.state(presets, []).events[0].detail, /old.*new/)
  mutate({ type: 'remove', uid: item.uid })
  assert.equal(repo.findItem(item.uid), null)
  assert.equal(repo.getDetail(item.uid), null, 'removing a favorite drops its stored detail snapshots')
  assert.deepEqual(repo.state(presets, []).events, [])
  console.log(`PASS ${db.kind}: discovery rules, favorites, native Apple overlays, updates, cache, logs and reset`)
}

function verifySourceLifecycle(file) {
  const external = fixtures.all()
  const appleOnly = ['apple']
  const allIds = [...appleOnly, ...external.map(rule => rule.id)]
  // Reopen the DB for each check. Only the simulated previous version has legacy presets.
  function open(expected, change) {
    const db = new ProjectDatabase(file)
    assert.equal(db.kind, 'sqlite')
    const service = new DiscoveryService(db, { list: () => [] })
    try {
      const { rules } = service.state()
      assert.deepEqual(rules.map(rule => rule.id), expected)
      assert.deepEqual(rules.filter(isDiscoveryPreset).map(rule => rule.id), appleOnly)
      change?.(db.discovery)
    } finally {
      service.close()
      db.storage.db.close()
    }
  }
  open(appleOnly, repo => {
    const oldPresets = [...discoveryPresets(), ...external]
    for (const rule of external) repo.mutate({ type: 'toggleRule', id: rule.id, enabled: true }, oldPresets)
  })
  open(appleOnly, repo => {
    for (const rule of external) repo.mutate({ type: 'saveRule', rule }, discoveryPresets())
  })
  open(allIds, repo => {
    for (const rule of external) repo.mutate({ type: 'removeRule', id: rule.id }, discoveryPresets())
  })
  open(appleOnly)
  console.log('PASS source lifecycle: only Apple built in; old toggles, installed FBS and removal across restarts')
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-discovery-test-'))
const file = path.join(dir, 'test.sqlite')
let db
try {
  verifySourceLifecycle(path.join(dir, 'sources.sqlite'))
  db = new ProjectDatabase(file)
  assert.equal(db.kind, 'sqlite')
  seed(db)
  db.storage.db.close()
  db = new ProjectDatabase(file)
  assert.equal(db.kind, 'sqlite')
  verify(db)
  db.storage.db.close()
  // A missing parent directory intentionally triggers the original in-memory fallback.
  db = new ProjectDatabase(path.join(dir, 'missing', 'test.sqlite'))
  assert.equal(db.kind, 'memory')
  seed(db)
  verify(db)
} finally {
  if (db?.storage.db?.open) db.storage.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
