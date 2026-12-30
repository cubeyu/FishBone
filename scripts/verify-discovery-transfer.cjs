'use strict'

// Exercise the source directly without a build, a renderer or network access.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const previous = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions }).outputText, filename)
}
const { normalizeRule } = require('../src/shared/discovery-engine.ts')
const { discoveryPresets, isDiscoveryPreset, newDiscoveryRule } = require('../src/shared/discovery-presets.ts')
const { importDiscoveryRule, exportDiscoveryRule, importDiscoveryRules, exportDiscoveryRules, discoveryRuleTargets, discoveryRuleConflict,
  trialDiscoveryRule, discoveryTransferLimit, discoveryBatchCount, discoveryBatchLimit } = require('../src/shared/discovery-transfer.ts')
if (previous) require.extensions['.ts'] = previous
else delete require.extensions['.ts']

const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const builtins = discoveryPresets()
assert.deepEqual(builtins.map(rule => rule.id), ['apple'])
assert.ok(isDiscoveryPreset(builtins[0]))
const external = fixtures.all()
const rules = [...builtins, ...external]
const envelope = rule => ({ format: 'fishbone-source', schemaVersion: 1, rule })
for (const source of external) {
  assert.equal(isDiscoveryPreset(source), false)
  const file = fixtures.read(source.id)
  const data = JSON.parse(file)
  assert.deepEqual(data, envelope(data.rule))
  assert.ok(Buffer.byteLength(file) <= discoveryTransferLimit)
  assert.match(source.icon, /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/)
  assert.equal(source.icon, data.rule.icon, `${source.id}: source icon is retained on import`)
  assert.equal(importDiscoveryRule(exportDiscoveryRule(source)).icon, source.icon)
  assert.equal(discoveryRuleConflict(source, builtins), undefined)
}
const x = fixtures.load('twitter')
for (const recipeVersion of [2, 3]) {
  const old = importDiscoveryRule(JSON.stringify({ ...x, recipeVersion, browser: undefined, localLink: undefined,
    auth: recipeVersion === 2 ? undefined : x.auth, charts: recipeVersion === 2 ? [] : x.charts }))
  assert.equal(old.browser, undefined)
  assert.equal(old.auth, undefined)
  assert.equal(old.localLink.idFormat, 'number')
  assert.equal(old.charts.length, 0)
  assert.equal(trialDiscoveryRule(old).vars.id, x.sample.id)
  const restored = fixtures.load('twitter', [old])
  assert.equal(restored.charts.length, 9)
  assert.equal(restored.auth.type, 'browser')
}
const legacyPlay = importDiscoveryRule(JSON.stringify(envelope({ id: 'play', name: 'Google Play', type: 'app', domain: 'play.google.com',
  request: { method: 'GET', path: '/store/apps/details', query: { id: '{id}' } },
  map: { title: 'title' }, sample: { id: 'org.example.notes', title: 'Example' } })))
assert.equal(importDiscoveryRule(exportDiscoveryRule(legacyPlay)).provider, undefined, 'a legacy Play link rule must not opt into network access')
const play = fixtures.load('play', [legacyPlay])
assert.equal(play.provider, 'google-play')
assert.equal(play.brand, play.provider)
assert.equal(discoveryRuleConflict(play, [legacyPlay]), undefined)
assert.deepEqual(discoveryRuleTargets(play), ['play.google.com'])
assert.deepEqual(trialDiscoveryRule(play).vars, trialDiscoveryRule(legacyPlay).vars)
for (const source of [builtins[0], fixtures.load('red'), play]) {
  const { provider } = source
  const copy = { ...source, id: `${provider}-extra`, name: '我的副本' }
  const imported = importDiscoveryRule(exportDiscoveryRule(copy), rules)
  assert.deepEqual(imported, copy)
  assert.equal(discoveryRuleConflict(imported, rules), undefined)
  assert.equal(trialDiscoveryRule(imported).rule.provider, provider)
  if (provider !== 'google-play') assert.equal(importDiscoveryRule(JSON.stringify({ ...source, provider: undefined })).provider, provider)
  for (const patch of [{ domain: 'foreign.example' }, { apiDomain: 'wrong.example' }, { provider: 'fake' },
    { linkPatterns: ['https://other.example/read/{id}'] }, { charts: [{ ...copy.charts[0], apiDomain: 'other.example' }] }]) {
    assert.throws(() => importDiscoveryRule(JSON.stringify({ ...copy, ...patch })))
  }
  if (provider === 'xiaohongshu') {
    assert.ok(discoveryRuleTargets(imported).includes('bws.xiaohongshu.com'))
    assert.throws(() => normalizeRule({ ...copy, auth: { ...copy.auth, loginUrl: 'https://other.example/' } }))
    assert.throws(() => normalizeRule({ ...copy, auth: { ...copy.auth, cookieDomains: ['other.example'] } }))
    assert.throws(() => normalizeRule({ ...copy, albumPath: '//other.example/{id}' }))
    assert.throws(() => normalizeRule({ ...copy, request: { method: 'POST', path: '/api/write' } }))
  } else if (provider === 'google-play') {
    assert.throws(() => normalizeRule({ ...copy, auth: { type: 'token' } }))
    assert.throws(() => normalizeRule({ ...copy, request: { ...copy.request, method: 'POST' } }))
    assert.throws(() => normalizeRule({ ...copy, searchRequest: { ...copy.searchRequest, path: '/other' } }))
  } else {
    assert.throws(() => normalizeRule({ ...copy, auth: { type: 'token' } }))
    assert.throws(() => normalizeRule({ ...copy, params: [{ name: 'country', type: 'select', options: [{ value: 'xx' }] }] }))
  }
}
for (const name of ['books', 'hacker-news']) {
  const example = importDiscoveryRule(readFileSync(require.resolve(`../docs/discovery-rules/${name}.json`), 'utf8'))
  assert.equal(discoveryRuleConflict(example, rules), undefined)
  assert.deepEqual(trialDiscoveryRule(importDiscoveryRule(exportDiscoveryRule(example))).rule, example)
}
for (const rule of rules) {
  const runtime = { ...rule, iconPreview: 'fishbone-media://discovery-icon/private', accounts: [{ name: 'private-account' }],
    items: [{ note: 'private-note' }], logs: ['private-log'] }
  const text = exportDiscoveryRule(runtime)
  const normalized = normalizeRule(rule)
  assert.deepEqual(JSON.parse(text), envelope(JSON.parse(JSON.stringify(normalized))))
  const bare = exportDiscoveryRule(runtime, 'rule')
  assert.deepEqual(JSON.parse(bare), JSON.parse(text).rule)
  assert.doesNotMatch(text + bare, /private-(?:account|note|log)|iconPreview|fishbone-media:/)
  assert.ok(Buffer.byteLength(text) <= discoveryTransferLimit)
  assert.deepEqual(importDiscoveryRule(JSON.stringify(normalized)), normalized)
  assert.deepEqual(importDiscoveryRule('\uFEFF' + text), normalized)
  const decoded = importDiscoveryRule(new TextEncoder().encode('\uFEFF' + text).buffer)
  assert.deepEqual(decoded, normalized)
  assert.equal(trialDiscoveryRule(decoded).rule.id, rule.id)
}
const rule = { ...newDiscoveryRule(), name: 'Demo', enabled: false, apiDomain: 'api.example.org',
  linkPatterns: ['/item/{id}', 'https://other.example.org/item/{id}'],
  auth: { type: 'cookie', loginUrl: 'https://id.example.org/sign-in', cookieDomains: ['account.example.org'] },
  charts: [{ label: 'New', path: '/new', apiDomain: 'new.example.org', limit: 50, mode: 'source' }],
  categories: [{ label: 'Design', apiDomain: 'design.example.org', field: 'topic', value: 'design' }],
  tabs: [{ label: 'Detail', apiDomain: 'detail.example.org', kind: 'overview' }] }
const parsed = importDiscoveryRule(exportDiscoveryRule(rule))
const remoteIcon = 'https://example.org/assets/source.png'
assert.equal(importDiscoveryRule(exportDiscoveryRule({ ...rule, icon: remoteIcon })).icon, remoteIcon)
assert.deepEqual(discoveryRuleTargets(parsed), ['example.org', 'api.example.org', 'other.example.org', 'new.example.org',
  'design.example.org', 'detail.example.org', 'account.example.org', 'id.example.org'])
assert.equal(parsed.enabled, false)
assert.equal(importDiscoveryRule(JSON.stringify({ ...rule, enabled: undefined }), [parsed]).enabled, false)
assert.equal(importDiscoveryRule(JSON.stringify(envelope({ ...rule, enabled: undefined })), [parsed]).enabled, false)
assert.equal(importDiscoveryRule(JSON.stringify({ ...rule, id: ` ${rule.id} `, enabled: undefined }), [parsed]).enabled, false)
assert.equal(importDiscoveryRule(JSON.stringify({ ...rule, enabled: true }), [parsed]).enabled, true)
assert.equal(discoveryRuleConflict(parsed, [parsed]), undefined)
assert.equal(discoveryRuleConflict({ ...parsed, id: 'other', domain: 'www.example.org' }, [parsed]).code, 'domainConflict')
assert.equal(discoveryRuleConflict({ ...parsed, domain: 'elsewhere.org' }, [parsed]).code, 'idConflict')
assert.equal(discoveryRuleConflict({ ...parsed, type: 'app' }, [parsed]).code, 'typeConflict')
const legacy = importDiscoveryRule(JSON.stringify({ ...rule, request: undefined, auth: 'bearer', credential: 'service',
  headers: { Accept: 'application/json' }, query: { lang: 'en' }, interval: '每天' }))
assert.equal(legacy.request.auth, 'bearer')
assert.equal(legacy.request.credential, 'service')
assert.equal(legacy.interval, 'daily')
assert.deepEqual(legacy.request.query, { lang: 'en' })
assert.deepEqual(legacy.request.headers, { Accept: 'application/json' })
assert.throws(() => importDiscoveryRule('{'), { code: 'badJson' })
assert.throws(() => importDiscoveryRule(new Uint8Array([0xff]).buffer), { code: 'invalidEncoding' })
assert.throws(() => importDiscoveryRule('\u4e2d'.repeat(discoveryTransferLimit / 2)), { code: 'tooLarge' })
assert.throws(() => importDiscoveryRule(new ArrayBuffer(discoveryTransferLimit + 1)), { code: 'tooLarge' })
const packet = envelope(rule)
for (const value of [null, [], 1, 'text', { rules: [rule] }, { ...rule, format: 'unknown' },
  { ...packet, format: 'other' }, { ...packet, format: undefined }, { ...packet, schemaVersion: undefined },
  { ...packet, schemaVersion: 0 }, { ...packet, schemaVersion: 2 }, { ...packet, schemaVersion: '1' },
  { ...packet, rule: undefined }, envelope(null), envelope([]), envelope(packet), { ...packet, accounts: [] }]) {
  assert.throws(() => importDiscoveryRule(JSON.stringify(value)), { code: 'invalidRuleFormat' })
}
const packetText = JSON.stringify(packet)
const atLimit = packetText + ' '.repeat(discoveryTransferLimit - Buffer.byteLength(packetText))
assert.deepEqual(importDiscoveryRule(atLimit), parsed)
assert.throws(() => importDiscoveryRule(atLimit + ' '), { code: 'tooLarge' })
assert.throws(() => exportDiscoveryRule({ ...rule, sample: { title: '中'.repeat(discoveryTransferLimit / 2) } }), { code: 'tooLarge' })
assert.throws(() => importDiscoveryRule(JSON.stringify(envelope({ ...rule, sample: { access_token: 'private' } }))))
assert.throws(() => importDiscoveryRule(JSON.stringify({ ...rule, auth: { type: 'token', value: 'private' } })))
assert.throws(() => exportDiscoveryRule({ ...rule, sample: { access_token: 'private' } }))
const bundle = exportDiscoveryRules(rules.map(r => ({ ...r, iconPreview: 'fishbone-media://discovery-icon/local',
  items: [{ note: 'not-portable' }], accounts: [{ name: 'local-user' }], logs: ['local-log'] })))
assert.doesNotMatch(bundle, /iconPreview|fishbone-media:|not-portable|local-user|local-log/)
assert.deepEqual(importDiscoveryRules(new TextEncoder().encode('\uFEFF' + bundle).buffer), rules.map(r => normalizeRule(r)))
assert.deepEqual(importDiscoveryRules(fixtures.read('play')), [play])
assert.deepEqual(importDiscoveryRules(JSON.stringify({ ...rule, enabled: undefined }), [parsed]), [parsed])
assert.equal(exportDiscoveryRules([play]), exportDiscoveryRule(play))
assert.throws(() => importDiscoveryRule(bundle), { code: 'invalidRuleFormat' })
const pack = JSON.parse(bundle)
assert.equal(pack.format, 'fishbone-sources')
const mixed = importDiscoveryRules(JSON.stringify({ ...pack, rules: [null, { ...rule, sample: { access_token: 'private' } }, packet, rule] }))
assert.ok(mixed.slice(0, 3).every(r => r instanceof Error))
assert.deepEqual(mixed[3], parsed)
for (const invalid of [{ ...pack, rules: [] }, { ...pack, rules: {} }, { ...pack, schemaVersion: 2 }, { ...pack, extra: true }, [rule]]) {
  assert.throws(() => importDiscoveryRules(JSON.stringify(invalid)), { code: 'invalidRuleFormat' })
}
assert.throws(() => importDiscoveryRules(new ArrayBuffer(discoveryBatchLimit + 1)), { code: 'batchTooLarge' })
assert.throws(() => importDiscoveryRules(JSON.stringify({ ...pack, rules: Array(discoveryBatchCount + 1).fill(null) })), { code: 'tooManyRules' })
assert.throws(() => importDiscoveryRules(atLimit + ' '), { code: 'tooLarge' })
assert.throws(() => exportDiscoveryRules([play, play]), { code: 'invalidRuleFormat' })
assert.throws(() => exportDiscoveryRules([]), { code: 'invalidRuleFormat' })
const bulk = ['bulk-a', 'bulk-b'].map(id => ({ ...rule, id, domain: `${id}.example.org`, sample: { title: 'x'.repeat(1100000) } }))
const large = exportDiscoveryRules(bulk)
assert.ok(Buffer.byteLength(large) > discoveryTransferLimit)
assert.deepEqual(importDiscoveryRules(large).map(r => r.id), ['bulk-a', 'bulk-b'])
console.log('PASS batch transfer: single and bundle round-trip, partial diagnostics, size limits and privacy')
console.log(`PASS rule transfer: ${builtins.length} built-in, ${external.length} FBS sources, icons, schema, UTF-8, legacy fields, conflicts, target hosts, size and privacy`)
