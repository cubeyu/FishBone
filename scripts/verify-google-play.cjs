'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { ProjectDatabase } = require('../dist/main/db/project-database')
const { DiscoveryService } = require('../dist/main/discovery/service')
const { DiscoveryIconCache } = require('../dist/main/discovery/icon-cache')
const { GooglePlayClient } = require('../dist/main/discovery/google-play')
const { queryDiscovery, discoveryRequestHost, prepareDiscoveryQuery } = require('../dist/main/discovery/network')
const { importDiscoveryRule } = require('../dist/shared/discovery-transfer')
const { normalizeRule } = require('../dist/shared/discovery-engine')
const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const rule = fixtures.load('play')
const id = 'org.example.reader'
const link = `https://play.google.com/store/apps/details?id=${id}`
const icon = 'https://play-lh.googleusercontent.com/public-test'
const api = 'https://play.google.com'
const signal = new AbortController().signal
const block = data => `<script>AF_initDataCallback({key: 'ds:72', data:${JSON.stringify(data)}, sideChannel: {}});</script>`
const rpc = (name, payload) => new Response(")]}'\n\n" + JSON.stringify([['wrb.fr', name, JSON.stringify(payload)]]))

function appData(country) {
  const record = []
  record[0] = [`Reader ${country}`]
  record[13] = ['10,000+']
  record[51] = [['4.7', 4.729], [], ['123', 123]]
  record[57] = [[[[[null, [[0, 'USD', '']]]]]]]
  record[68] = ['Reader Studio']
  record[72] = [[null, 'Read &amp; listen<br>Offline']]
  record[77] = [id]
  const images = [icon + '-a', 'https://other.example/tracker', icon + '-b']
  record[78] = [images.map(image => [null, 2, [], [null, null, image]])]
  record[79] = [[['Books']]]
  record[95] = [[null, 2, [], [null, null, icon]]]
  record[140] = country === 'us' ? [[['3.4.0']]] : []
  record[144] = [null, [null, 'Better typography']]
  record[145] = [['date', [1767225600]]]
  return record
}

function card(i) {
  const row = []
  row[0] = [i ? `org.example.app${i}` : id, 7]
  row[1] = [null, 2, [], [null, null, icon]]
  row[3] = `App ${i}`
  row[4] = ['4.6', 4.63]
  row[8] = [null, [[2990000, 'USD', '$2.99']]]
  row[14] = 'Demo'
  return [row]
}

function transport(log) {
  return async (source, init) => {
    const url = new URL(source)
    assert.equal(url.origin, api)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.ok(!init.headers.Authorization && !init.headers.Cookie)
    const country = url.searchParams.get('gl')
    log.push({ url, init })
    if (url.pathname === '/store/apps/details') return new Response(block([[], [null, null, appData(country)]]))
    const section = []
    if (url.pathname === '/store/search') {
      section[22] = [[card(2), card(0), card(3)]]
      const feature = []
      feature[16] = [null, null, appData(country)]
      feature[17] = [[[null, null, null, null, [null, null, `/store/apps/details?id=${id}`]]]]
      section[23] = feature
      return new Response(block([[null, [section]]]))
    }
    assert.equal(url.pathname, '/_/PlayStoreUi/data/batchexecute')
    const [name, payload] = JSON.parse(new URLSearchParams(init.body).get('f.req'))[0][0]
    const request = JSON.parse(payload)
    assert.equal(name, url.searchParams.get('rpcids'))
    if (name === 'vyAe2') {
      assert.deepEqual(request[0][2], [2, 'topselling_paid', 'PRODUCTIVITY'])
      assert.equal(request[0][1][0][1][1], 50)
      section[28] = [Array.from({ length: 24 }, (_, i) => card(i))]
      return rpc(name, [[null, [section]]])
    }
    assert.equal(name, 'oCPfdb')
    assert.deepEqual(request[2], [id, 7])
    const page2 = request[1][2][2] === 'next+/='
    return rpc(name, [[[page2 ? 'second' : 'first', ['Reviewer'], 5, null, 'Useful', [1767225600], 8, [null, 'Thanks']]], [null, page2 ? null : 'next+/=']])
  }
}

test('Play: ranked paging, exact search card, detail mapping and review paging', async () => {
  const log = [], client = new GooglePlayClient()
  const query = q => client.query(rule, { source: rule.id, ...q }, signal, transport(log))
  const q = { kind: 'list', chart: '付费榜', category: '效率', params: { country: 'jp', lang: 'ja' } }
  const first = await query(q)
  assert.equal(first.items.length, 20)
  assert.equal(first.items[0].metric, '4.63')
  assert.equal(first.items[0].raw.price, '$2.99')
  assert.equal((await query({ ...q, cursor: first.next })).items.length, 4)
  assert.equal(log.length, 1)
  assert.equal(log[0].url.searchParams.get('gl'), 'jp')
  assert.equal(log[0].url.searchParams.get('hl'), 'ja')
  const keyword = 'books & apps #1'
  const found = await query({ kind: 'search', keyword })
  assert.equal(log.at(-1).url.searchParams.get('q'), keyword)
  assert.deepEqual(found.items.map(item => item.id), [id, 'org.example.app2', 'org.example.app3'])
  const item = (await query({ kind: 'lookup', url: link + '&utm_source=test' })).items[0]
  assert.equal(item.title, 'Reader us')
  assert.equal(item.version, '3.4.0')
  assert.equal(item.description, 'Read & listen\nOffline')
  assert.equal(item.raw.price, '0')
  assert.doesNotMatch(item.url, /utm_source/)
  const tab = (tab, options) => query({ kind: 'tab', tab, item, ...options })
  assert.equal((await tab('概览')).rows[0].ratings, 123)
  assert.equal((await tab('截图')).rows.length, 2)
  assert.equal((await tab('版本')).rows[0].version, '3.4.0')
  assert.equal(log.length, 3, 'detail views share one response')
  const [other] = (await tab('版本', { params: q.params })).rows
  assert.equal(other.version, undefined)
  assert.equal(other.notes, 'Better typography')
  assert.equal(other.date.slice(0, 10), '2026-01-01')
  const reviews = await tab('评价')
  assert.equal(reviews.rows[0].reply, 'Thanks')
  assert.equal(reviews.next, 'next+/=')
  const second = await tab('评价', { cursor: reviews.next })
  assert.equal(second.rows[0].id, 'second')
  assert.equal(second.next, undefined)
})

test('Play: preparing a query does not fetch; aborted preflight and cached reads stay offline', async () => {
  const log = [], client = new GooglePlayClient()
  const q = { source: rule.id, kind: 'list', chart: '付费榜', category: '效率' }
  const prepare = (args, abortSignal = signal) => prepareDiscoveryQuery(rule, args, abortSignal, transport(log), undefined, client)
  const controller = new AbortController()
  const pending = prepare(q, controller.signal)
  assert.equal(pending.domain, 'play.google.com')
  assert.equal(log.length, 0)
  controller.abort()
  await assert.rejects(pending.run(), { name: 'AbortError' })
  assert.equal(log.length, 0)

  const first = await prepare(q).run()
  assert.equal(log.length, 1)
  const next = await prepare({ ...q, cursor: first.next }).run()
  assert.equal(next.items[0].id, 'org.example.app20')
  assert.equal(log.length, 1)
  await prepare({ ...q, force: true }).run()
  assert.equal(log.length, 2)
  client.clear()
  await prepare(q).run()
  assert.equal(log.length, 3)
})

test('Play: source preflight, invalid rule, redirect, wrong app, size limit and cancellation', async () => {
  const q = { kind: 'lookup', source: 'play', url: link }
  assert.equal(discoveryRequestHost(rule, q), 'play.google.com')
  for (const patch of [{ url: link + '&id=org.other' }, { url: link.replace(id, 'bad') }, { accountId: 'other' }, { params: { lang: 'unknown' } }]) {
    assert.throws(() => discoveryRequestHost(rule, { ...q, ...patch }))
  }
  for (const request of [{ path: '/not-allowed' }, { headers: { Foo: 'bad' } }, { method: 'POST' }, { query: { ...rule.request.query, key2: 'extra' } }]) {
    assert.throws(() => normalizeRule({ ...rule, request: { ...rule.request, ...request } }))
  }
  await assert.rejects(queryDiscovery(rule, q, signal, async () => new Response('redirect', { status: 302 })), /302/)
  await assert.rejects(queryDiscovery(rule, q, signal, async () => new Response('', { headers: { 'content-length': '9000000' } })), /异常/)
  await assert.rejects(queryDiscovery(rule, { ...q, url: link.replace(id, 'org.other') }, signal, transport([])), /包名/)
  await assert.rejects(queryDiscovery(rule, q, AbortSignal.abort(), async () => assert.fail()), { name: 'AbortError' })
})

test('Play: user consent, local media, legacy bookmark upgrade, region isolation and cached fallback', async () => {
  const db = new ProjectDatabase(':memory:')
  const log = []
  let allow = false, offline = false
  const service = new DiscoveryService(db, { list: () => [] }, {
    icons: new DiscoveryIconCache('unused'), confirmHost: async host => allow && host === 'play.google.com',
    fetchImpl: (...args) => offline ? Promise.reject(Error('offline')) : transport(log)(...args),
  })
  try {
    const lookup = { source: 'play', kind: 'lookup', url: link }
    const legacy = normalizeRule({ id: rule.id, name: rule.name, type: rule.type, domain: rule.domain, map: rule.map, sample: rule.sample })
    await service.mutate({ type: 'saveRule', rule: legacy })
    const old = (await service.query(lookup)).items[0]
    assert.equal(old.linkOnly, true)
    await service.mutate({ type: 'save', item: old })
    await service.mutate({ type: 'edit', uid: old.uid, patch: { note: 'keep' } })
    await fixtures.install(service, 'play')
    await assert.rejects(service.query(lookup), /未允许/)
    assert.equal(log.length, 0)
    allow = true
    const item = (await service.query(lookup)).items[0]
    assert.match(item.iconUrl, /^fishbone-media:\/\/discovery-icon\//)
    await service.mutate({ type: 'save', item })
    const saved = service.state().items
    assert.deepEqual(saved.map(row => [row.uid, row.linkOnly, row.note]), [[old.uid, false, 'keep']])
    const tab = { source: 'play', kind: 'tab', tab: '截图', item }
    assert.match((await service.query(tab)).rows[0].image, /^fishbone-media:\/\/discovery-icon\//)
    offline = true
    await assert.rejects(service.query({ ...tab, params: { country: 'jp', lang: 'ja' } }), /无法访问/)
    assert.equal((await service.query(tab)).cached, true)
  } finally { service.close(); db.close?.() }
})
