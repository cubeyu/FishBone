'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { DiscoveryIconCache } = require('../dist/main/discovery/icon-cache.js')
const { cleanDiscoveryIcon, RULE_ICON_BYTES } = require('../dist/shared/discovery-icon.js')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { DiscoveryService } = require('../dist/main/discovery/service.js')
const { discoveryPresets } = require('../dist/shared/discovery-presets.js')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xL5kAAAAASUVORK5CYII=', 'base64')
const ICON = 'https://is1-ssl.mzstatic.com/image/thumb/App/100x100bb.jpg'
const RULE_URL = 'https://assets.example.org/icons/logo.svg?v=2'
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#f30"/><text x="4" y="15">小红</text></svg>'

test('rule icons: normalize public HTTPS, raw Base64 and supported image types', () => {
  assert.equal(cleanDiscoveryIcon(''), undefined)
  assert.equal(cleanDiscoveryIcon('HTTPS://ASSETS.Example.org/icons/logo.svg?v=2'), RULE_URL)
  for (const [type, bytes] of [['png', PNG], ['svg+xml', Buffer.from(svg)],
    ['webp', Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')],
    ['gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')]]) {
    const raw = bytes.toString('base64')
    const uri = `data:image/${type};base64,${raw}`
    assert.equal(cleanDiscoveryIcon(raw), uri)
    assert.equal(cleanDiscoveryIcon(uri), uri)
  }
})

test('source icons: App Store and external FBS files embed distinct square PNGs for offline use', () => {
  const { importDiscoveryRule, exportDiscoveryRule } = require('../dist/shared/discovery-transfer.js')
  const external = require('./discovery-source-fixtures.cjs')(importDiscoveryRule).all()
  const rules = [...discoveryPresets(), ...external]
  assert.equal(new Set(rules.map(rule => rule.icon)).size, rules.length)
  for (const rule of rules) {
    assert.match(rule.icon, /^data:image\/png;base64,/, rule.id)
    const png = Buffer.from(rule.icon.split(',')[1], 'base64')
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
    assert.ok(width === height && width >= 96, `${rule.id}: ${width}x${height}`)
    assert.equal(importDiscoveryRule(exportDiscoveryRule(rule)).icon, rule.icon, rule.id)
  }
})

test('rule icons: reject credentials, non-public destinations, fake images and active SVG', () => {
  for (const bad of [false, {}, 'http://example.org/x', 'file:///icon.png', 'https://user@assets.example/x',
    'https://local/x', 'https://localhost/x', 'https://dev.lan/x', 'https://a.internal/x', 'https://a.local/x',
    'https://127.0.0.1/x', 'https://[::1]/x', 'https://10.3.4.5/x', 'https://0x7f000001/x', 'https://example.org:443/x',
    'https://example.org:8080/x', 'https://example.org/x#key', 'https://example.org/%0a', 'https://example.org/x?%74oken=x',
    'https://example.org/x\r\n', 'https://example.org/%252Fsecret', 'https://example.org/%0d%0aQuery',
    'https://example.org/x?cookie=x', 'https://example.org/x?xsec_token=x', 'https://example.org/x?X-Amz-Signature=x',
    'data:image/gif;base64,' + PNG.toString('base64'), 'data:image/png;base64,not-a-png!', PNG.subarray(0, 8).toString('base64'),
    Buffer.from(PNG.toString('latin1').replace('IDAT', 'TEXT'), 'latin1').toString('base64'),
    Buffer.alloc(RULE_ICON_BYTES + 1).toString('base64')]) assert.throws(() => cleanDiscoveryIcon(bad))
  for (const xml of ['<svg onload="alert(1)"/>', '<svg><image href="https://example.org/i"/></svg>',
    '<svg><script>alert(1)</script></svg>', '<svg><foreignObject/></svg>', '<svg><animate/></svg>',
    '<svg><path style="fill: url(https://example.org/x)"/></svg>', '<svg><rect fill="url(https://example.org/x)"/></svg>',
    '<svg><path fill="u&#114;l(#a)"/></svg>', '<!DOCTYPE svg><svg/>', '<svg><text>ok</svg>', '<svg/><svg/>']) {
    assert.throws(() => cleanDiscoveryIcon(Buffer.from(xml).toString('base64')), /图标/)
  }
})

test('rule icons: no network until used, no URL in protocol, stable cache after restart, revocable grants', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-rule-icons-'))
  let calls = 0
  const cache = new DiscoveryIconCache(root, async (url, opts) => {
    calls++
    assert.equal(url, RULE_URL)
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.referrerPolicy, 'no-referrer')
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(Object.keys(opts.headers).sort(), ['Accept', 'Accept-Encoding', 'User-Agent'])
    return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } })
  })
  assert.equal(cache.ruleUrl('https://127.0.0.1/a'), '')
  assert.equal(cache.localUrl(RULE_URL), RULE_URL)
  const local = cache.ruleUrl(RULE_URL)
  assert.match(local, /^fishbone-media:\/\/discovery-icon\/[a-f0-9]{64}$/)
  assert.equal((await cache.response(new URL(local + '?src=' + Buffer.from(RULE_URL).toString('base64url')))).status, 400)
  assert.equal((await cache.response(new URL(local.replace(/\w{64}$/, '0'.repeat(64))))).status, 404)
  assert.equal(calls, 0)
  const pair = await Promise.all([cache.response(new URL(local)), cache.response(new URL(local))])
  assert.equal(calls, 1)
  for (const image of pair) {
    assert.equal(image.headers.get('content-type'), 'image/svg+xml')
    assert.match(image.headers.get('content-security-policy'), /default-src 'none'/)
    assert.equal(await image.text(), svg)
  }
  const restarted = new DiscoveryIconCache(root, async () => { calls++; throw Error('must not download') })
  assert.equal((await restarted.response(new URL(local))).status, 404, 'disk cache alone never grants permission')
  restarted.replaceRuleIcons([RULE_URL])
  assert.equal((await restarted.response(new URL(local))).status, 200)
  restarted.replaceRuleIcons([])
  assert.equal((await restarted.response(new URL(local))).status, 404)
  assert.equal(calls, 1)
})

test('rule icons: validation on download, size limits and in-flight revocation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-rule-reject-'))
  for (const result of [new Response(svg, { status: 302 }), new Response(PNG, { headers: { 'content-length': String(RULE_ICON_BYTES + 1) } }),
    new Response(Buffer.alloc(RULE_ICON_BYTES + 1)), new Response('<svg onload="alert(1)"/>'),
    new Response('<html/>', { headers: { 'content-type': 'image/png' } })]) {
    const cache = new DiscoveryIconCache(root, async () => result)
    assert.equal((await cache.response(new URL(cache.ruleUrl(RULE_URL)))).status, 404)
  }
  const started = Promise.withResolvers()
  const cache = new DiscoveryIconCache(root, async (_, opts) => {
    started.resolve(opts.signal)
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Error('revoked')), { once: true }))
  })
  const pending = cache.response(new URL(cache.ruleUrl(RULE_URL)))
  const signal = await started.promise
  cache.replaceRuleIcons([])
  assert.equal(signal.aborted, true)
  assert.equal((await pending).status, 404)
  assert.deepEqual(fs.readdirSync(root), [])
})

test('icon cache: downloads once, persists locally, validates URL and bytes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-icons-'))
  let calls = 0
  const cache = new DiscoveryIconCache(root, async () => { calls += 1; return new Response(PNG, { headers: { 'content-type': 'image/png' } }) })
  const local = cache.localUrl(ICON)
  assert.match(local, /^fishbone-media:\/\/discovery-icon\/[a-f0-9]{64}\?src=/)
  assert.equal(cache.localUrl('data:image/png;base64,' + PNG.toString('base64')), 'data:image/png;base64,' + PNG.toString('base64'))
  assert.equal(cache.localUrl('https://evil.example/icon.png'), 'https://evil.example/icon.png')
  assert.equal(cache.localUrl('http://is1-ssl.mzstatic.com/icon.png'), 'http://is1-ssl.mzstatic.com/icon.png')

  const [first, concurrent] = await Promise.all([cache.response(new URL(local)), cache.response(new URL(local))])
  assert.equal(first.status, 200)
  assert.equal(concurrent.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/png')
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(PNG), 'serves original image bytes')
  assert.equal(calls, 1, 'concurrent icon requests share one download')
  assert.ok(fs.readdirSync(root).some(name => name.endsWith('.png')), 'icon written to disk')

  const xhsIcon = 'https://sns-webpic-qc.xhscdn.com/2026/cover.webp'
  const xhsLocal = cache.localUrl(xhsIcon)
  assert.match(xhsLocal, /^fishbone-media:\/\/discovery-icon\//, 'official Xiaohongshu CDN cover is allowed')
  assert.equal((await cache.response(new URL(xhsLocal))).status, 200, 'cached Xiaohongshu cover can be served')
  assert.equal(cache.localUrl('http://sns-webpic-qc.xhscdn.com/2026/cover.webp'), 'http://sns-webpic-qc.xhscdn.com/2026/cover.webp', 'plain HTTP covers are not trusted directly')

  const restarted = new DiscoveryIconCache(root, async () => { throw new Error('must not fetch cached icon again') })
  const afterRestart = await restarted.response(new URL(local))
  assert.equal(afterRestart.status, 200)
  assert.ok(Buffer.from(await afterRestart.arrayBuffer()).equals(PNG), 'restart reads icon from disk')

  const badHash = 'fishbone-media://discovery-icon/' + 'a'.repeat(64) + '?src=' + Buffer.from('https://evil.example/x.png').toString('base64url')
  assert.equal((await cache.response(new URL(badHash))).status, 400, 'rejects disallowed source host')
  const tampered = local.replace(/src=.*/, 'src=' + Buffer.from('https://is1-ssl.mzstatic.com/image/other.png').toString('base64url'))
  assert.equal((await cache.response(new URL(tampered))).status, 400, 'hash and source must match')
  assert.equal((await cache.response(new URL('fishbone-media://saved-app/123/icon-00000000000000000000'))).status, 404, 'does not serve saved app images')

  let badCalls = 0
  const bad = new DiscoveryIconCache(fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-icons-bad-')), async () => {
    badCalls += 1
    return new Response('<html>not an image</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  })
  const invalid = await bad.response(new URL(bad.localUrl(ICON)))
  assert.equal(invalid.status, 404, 'invalid image bytes are rejected')
  assert.equal(invalid.headers.get('cache-control'), 'no-store', 'failed icon response is not cached')
  assert.equal((await bad.response(new URL(bad.localUrl(ICON)))).status, 404, 'failed downloads are not cached')
  assert.equal(badCalls, 2, 'failed download may retry later')
})

test('discovery service localizes returned icon URLs without changing cached source data', async () => {
  const db = new ProjectDatabase(':memory:')
  const icons = new DiscoveryIconCache(fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-icons-service-')), async () => new Response(PNG, { headers: { 'content-type': 'image/png' } }))
  let chartCalls = 0
  const entry = {
    appleId: '1000000001', rank: 1, name: 'Alpha Notes', developer: 'Alpha Labs', iconUrl: ICON, genre: 'Productivity',
    rating: 4.7, ratingCount: 10, price: 0, priceText: 'Free', releaseDate: '2026-01-01', storeUrl: 'https://apps.apple.com/us/app/id1000000001',
  }
  const apple = {
    list: () => [],
    chart: async () => { chartCalls += 1; return { country: 'us', chart: 'top-free', entries: [entry], fetchedAt: new Date(1760000000000).toISOString(), source: 'marketing-tools', fromCache: false } },
    search: async () => [], previewApp: async () => null, reviews: async () => ({ reviews: [] }), versions: async () => ({ versions: [] }),
  }
  const service = new DiscoveryService(db, apple, { icons, confirmHost: async () => true, now: () => 1760000000000 })
  try {
    const rule = discoveryPresets().find(r => r.id === 'apple')
    const chart = rule.charts.find(c => c.enabled)
    const query = { source: 'apple', kind: 'list', chart: chart.label, params: { country: 'us' } }
    const first = await service.query(query)
    assert.equal(first.items.length, 1)
    assert.equal(first.items[0].iconUrl, icons.localUrl(ICON), 'renderer receives local icon cache URL')
    assert.ok(first.items[0].iconUrl.startsWith('fishbone-media://discovery-icon/'))
    assert.ok(!first.items[0].iconUrl.includes('mzstatic.com'), 'remote URL is hidden behind the local cache URL')
    const cached = await service.query(query)
    assert.equal(chartCalls, 1, 'second query uses result cache')
    assert.equal(cached.cached, true)
    assert.equal(cached.items[0].iconUrl, first.items[0].iconUrl, 'cached results still get a local icon URL')
    const image = await icons.response(new URL(cached.items[0].iconUrl))
    assert.equal(image.status, 200)
    assert.ok(Buffer.from(await image.arrayBuffer()).equals(PNG))
  } finally { service.close(); db.close?.() }
})
