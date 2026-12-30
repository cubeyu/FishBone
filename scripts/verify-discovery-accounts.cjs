'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { DiscoveryAccountStore } = require('../dist/main/discovery/accounts.js')
const { normalizeRule } = require('../dist/shared/discovery-engine.js')
const { importDiscoveryRule, exportDiscoveryRule } = require('../dist/shared/discovery-transfer.js')
const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const { accountRequestHeaders, queryDiscovery } = require('../dist/main/discovery/network.js')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { DiscoveryService } = require('../dist/main/discovery/service.js')

function cipher() {
  const prefix = 'fishbone-test:'
  return {
    seal(value) { return Buffer.from(prefix + Buffer.from(value, 'utf8').toString('base64'), 'utf8').toString('base64') },
    unseal(value) {
      const outer = Buffer.from(value, 'base64').toString('utf8')
      if (!outer.startsWith(prefix)) throw new Error('bad test cipher')
      return Buffer.from(outer.slice(prefix.length), 'base64').toString('utf8')
    },
  }
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-accounts-'))
  let tick = 1700000000000
  const now = () => tick++
  return { dir, now, ...cipher(), newStore() { return new DiscoveryAccountStore({ dir, now, ...cipher() }) } }
}

const repo = { id: 1296269, full_name: 'octocat/Hello-World', owner: { login: 'octocat' }, stargazers_count: 1, forks_count: 1, html_url: 'https://github.com/octocat/Hello-World', description: 'demo', default_branch: 'main' }
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('account store: multiple accounts, encrypted vault, selection and reload', async () => {
  const ctx = fixture()
  const store = ctx.newStore()
  const first = await store.save({ channel: 'github', name: '工作账号', kind: 'token', capabilities: ['profile', 'saved'], value: 'ghp_secret_value' })
  assert.equal(first.accounts.length, 1)
  assert.equal(first.active.github, first.accounts[0].id)
  assert.equal('value' in first.accounts[0], false)
  assert.equal(JSON.stringify(first).includes('ghp_secret_value'), false)
  const rawAccounts = fs.readFileSync(path.join(ctx.dir, 'discovery-accounts.json'), 'utf8')
  const rawVault = fs.readFileSync(path.join(ctx.dir, 'discovery-accounts.vault'), 'utf8')
  assert.equal(rawAccounts.includes('ghp_secret_value'), false)
  assert.equal(rawVault.includes('ghp_secret_value'), false)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(ctx.dir, 'discovery-accounts.vault')).mode & 0o777, 0o600)
  assert.deepEqual(store.readSecret(first.accounts[0].id), { kind: 'token', value: 'ghp_secret_value' })

  const second = await store.save({ channel: 'github', name: '私人账号', kind: 'token', value: 'Bearer token-2' })
  assert.equal(second.accounts.length, 2)
  assert.equal(second.active.github, first.accounts[0].id, '新增第二个账号不改当前选择')
  assert.deepEqual(store.readSecret(second.accounts[1].id), { kind: 'token', value: 'token-2' })
  const selected = await store.select('github', second.accounts[1].id)
  assert.equal(selected.active.github, second.accounts[1].id)
  await store.save({ channel: 'red', name: '小红书账号', kind: 'cookie', value: 'web_session=abc; a1=1' })
  assert.deepEqual(store.readSecret(store.state().accounts.find(a => a.channel === 'red').id), { kind: 'cookie', value: 'web_session=abc; a1=1' })

  const reloaded = ctx.newStore()
  assert.equal(reloaded.state().accounts.length, 3)
  assert.equal(reloaded.state().active.github, second.accounts[1].id)
  assert.equal(reloaded.readSecret(second.accounts[1].id).value, 'token-2')
  assert.equal(reloaded.readSecret(reloaded.state().accounts.find(a => a.channel === 'red').id).value, 'web_session=abc; a1=1')

  await assert.rejects(() => store.save({ channel: 'github', name: 'x', kind: 'token', value: '' }), /凭据/)
  await assert.rejects(() => store.save({ channel: 'github', name: 'x', kind: 'token', value: 'line1\nline2' }), /单行/)
  await assert.rejects(() => store.select('github', 'missing'), /不匹配/)

  await store.markFailed(second.accounts[1].id, 'expired')
  assert.equal(store.state().accounts.find(a => a.id === second.accounts[1].id).status, 'expired')
  assert.equal(store.activeFor('github').id, first.accounts[0].id, '失效账号回退同渠道活动账号')
  await assert.rejects(() => store.select('github', second.accounts[1].id), /不可用/)
  const repaired = await store.save({ id: second.accounts[1].id, channel: 'github', name: '私人账号', kind: 'token' })
  assert.equal(repaired.accounts.find(a => a.id === second.accounts[1].id).status, 'active')
  await store.remove(first.accounts[0].id)
  assert.equal(store.activeFor('github').id, second.accounts[1].id)
  await store.remove(second.accounts[1].id)
  assert.equal(store.activeFor('github'), null)
  assert.equal(ctx.newStore().state().active.github, null)
})

test('rule auth: declares login metadata without storing credentials or breaking request auth', () => {
  const github = fixtures.load('github')
  assert.equal(github.auth.type, 'token')
  assert.equal(github.request.auth, 'none')
  assert.equal(github.request.credential, '')
  const cookie = normalizeRule({ ...github, id: 'cookie-demo', auth: { type: 'cookie', cookieNames: ['web_session'], capabilities: ['saved'] } })
  assert.deepEqual(cookie.auth.cookieDomains, ['api.github.com', 'github.com'])
  assert.deepEqual(cookie.auth.cookieNames, ['web_session'])
  assert.throws(() => normalizeRule({ ...github, auth: { ...github.auth, loginUrl: 'javascript:alert(1)' } }), /登录地址/)
  assert.throws(() => normalizeRule({ ...github, id: 'cookie-bad', auth: { type: 'cookie', cookieNames: ['bad name'] } }), /Cookie 名称/)
  assert.throws(() => normalizeRule({ ...github, auth: { ...github.auth, value: 'ghp_secret' } }), /账号配置|敏感|凭据/)
  assert.throws(() => normalizeRule({ ...github, request: { ...github.request, headers: { Cookie: 'web_session=abc' } } }), /Cookie|凭据|敏感/)
  assert.throws(() => normalizeRule({ ...github, auth: { ...github.auth, loginUrl: 'https://user:pass@example.com' } }), /登录地址|明文凭据/)
})

test('external sources: clean launch, explicit install, removal and reinstallation preserve saved identities', async () => {
  const db = new ProjectDatabase(':memory:')
  const service = new DiscoveryService(db, { list: () => [] }, {
    fetchImpl: async () => assert.fail('installing sources and looking up legacy Play links must stay offline'),
  })
  const ids = () => service.state().rules.map(r => r.id)
  const q = { source: 'play', kind: 'lookup', url: 'https://play.google.com/store/apps/details?id=org.example.demo' }
  const legacyPlay = normalizeRule({ id: 'play', name: 'Google Play', type: 'app', domain: 'play.google.com',
    request: { method: 'GET', path: '/store/apps/details', query: { id: '{id}' } },
    map: { title: 'title' }, sample: { id: 'org.example.notes', title: 'Example' } })
  try {
    assert.deepEqual(ids(), ['apple'])
    await assert.rejects(service.query(q), /不可用|未安装/)
    await fixtures.install(service, 'github')
    await service.mutate({ type: 'saveRule', rule: legacyPlay })
    for (const id of ['red', 'twitter']) await fixtures.install(service, id)
    assert.deepEqual(ids(), ['apple', 'github', 'play', 'red', 'twitter'])
    const [item] = (await service.query(q)).items
    assert.equal(item.linkOnly, true)
    assert.equal(item.uid, 'play:app:org.example.demo')
    await service.mutate({ type: 'save', item })
    await service.mutate({ type: 'edit', uid: item.uid, patch: { note: 'retain this note', tags: ['kept'] } })
    for (const id of ['github', 'play', 'red', 'twitter']) await service.mutate({ type: 'removeRule', id })
    assert.deepEqual(ids(), ['apple'])
    await assert.rejects(service.query(q), /不可用|未安装/)
    const [saved] = service.state().items
    assert.equal(saved.uid, item.uid)
    assert.equal(saved.note, 'retain this note')
    await service.mutate({ type: 'saveRule', rule: legacyPlay })
    const [again] = (await service.query(q)).items
    assert.equal(again.uid, item.uid)
    await service.mutate({ type: 'save', item: again })
    assert.deepEqual(service.state().items.map(row => [row.uid, row.note, row.tags]), [[item.uid, 'retain this note', ['kept']]])

    // Cover both an in-place upgrade from the old file and a clean install after removal.
    for (const reinstall of [false, true]) {
      if (reinstall) await service.mutate({ type: 'removeRule', id: 'play' })
      await fixtures.install(service, 'play')
      const { rules, items } = service.state()
      assert.deepEqual(rules.map(rule => rule.id), ['apple', 'play'])
      assert.equal(rules[1].provider, 'google-play')
      assert.equal(rules[1].version, '2.0.0')
      assert.deepEqual(items.map(row => [row.uid, row.note, row.tags]), [[item.uid, 'retain this note', ['kept']]])
    }
  } finally { service.close(); db.close?.() }
})

test('batch import validates before writing, requires explicit replacements and preserves rollback per source', async () => {
  const db = new ProjectDatabase(':memory:')
  let changes = 0
  const accounts = fixture().newStore()
  const service = new DiscoveryService(db, { list: () => [] }, { accounts, changed: () => { changes++ } })
  const save = (rules, replaceIds = []) => service.mutate({ type: 'importRules', rules, replaceIds })
  const github = fixtures.load('github'), play = fixtures.load('play'), red = fixtures.load('red')
  const ids = () => service.state().rules.map(r => r.id)
  try {
    await assert.rejects(save([]), /无效/)
    await assert.rejects(save([play, play]), /重复/)
    await assert.rejects(save([play, { ...github, domain: 'wrong.example' }]))
    await assert.rejects(save([github, { ...github, id: 'github-copy' }]), /同一站点/)
    await assert.rejects(save([play, red], ['red']), /变更/)
    assert.deepEqual(ids(), ['apple'])
    assert.equal(changes, 0)
    await save([github, { ...play, enabled: false }])
    assert.deepEqual(ids(), ['apple', 'github', 'play'])
    assert.equal(changes, 1)
    await accounts.save({ channel: 'github', kind: 'token', name: 'Existing', value: 'local-test-value' })
    await assert.rejects(save([red, { ...github, auth: undefined }], ['github']), /账号|登录/)
    await assert.rejects(save([red, play]), /变更/)
    assert.deepEqual(ids(), ['apple', 'github', 'play'])
    assert.equal(changes, 1)
    assert.deepEqual(service.state().rollbackIds, [])
    await save([red, play, { ...github, name: 'New name' }], ['github', 'play'])
    assert.equal(changes, 2)
    assert.deepEqual(new Set(service.state().rollbackIds), new Set(['play', 'github']))
    await service.mutate({ type: 'rollbackRule', id: 'play' })
    assert.equal(service.state().rules.find(r => r.id === 'play').enabled, false)
    assert.equal(service.state().rules.find(r => r.id === 'github').name, 'New name')
    assert.ok(accounts.activeFor('github'))
  } finally { service.close(); db.storage.db.close() }
})

test('external sources: only trusted packages can restore accounts from a previous install', async () => {
  const ctx = fixture()
  const store = ctx.newStore()
  for (const [channel, kind] of [['github', 'token'], ['red', 'cookie'], ['twitter', 'browser']]) {
    await store.save({ channel, name: 'Existing account', kind, value: `fixture-private-${channel}` })
  }
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  const service = new DiscoveryService(db, { list: () => [] }, { accounts })
  try {
    assert.deepEqual(service.state().rules.map(row => row.id), ['apple'])
    for (const id of ['github', 'red', 'twitter']) {
      const accountId = store.activeFor(id).id
      const rule = fixtures.load(id)
      await assert.rejects(service.mutate({ type: 'saveRule', rule: { ...rule, apiDomain: 'other.example' } }))
      await fixtures.install(service, id)
      assert.equal(accounts.activeFor(id).id, accountId)
      await service.mutate({ type: 'toggleRule', id, enabled: false })
      await service.mutate({ type: 'toggleRule', id, enabled: true })
      await service.mutate({ type: 'saveRule', rule: { ...rule, name: 'Updated rule' } })
      assert.equal(accounts.activeFor(id).id, accountId)
      assert.equal(accounts.readSecret(accountId).value, `fixture-private-${id}`)
      const exported = exportDiscoveryRule(service.state().rules.find(row => row.id === id))
      assert.ok(!exported.includes(accountId) && !exported.includes('fixture-private-') && !exported.includes('Existing account'))
      await assert.rejects(service.mutate({ type: 'removeRule', id }), /账号/)
      await service.removeAccount(accountId)
      await service.mutate({ type: 'removeRule', id })
      assert.equal(accounts.readSecret(accountId), null)
      assert.deepEqual(service.state().rules.map(row => row.id), ['apple'])
    }
  } finally { service.close(); db.close?.() }
})

test('X: installed browser rule, account-scoped timelines, session cleanup and expiry', async () => {
  const ctx = fixture()
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  const forgotten = []
  const calls = []
  let login = null
  let expired = false
  const browser = {
    login: async () => login, reset() {}, close() {}, forget: async key => { forgotten.push(key) },
    list: async (rule, chart, account, collectionId, cursor) => {
      calls.push([account.username, chart.chartKey, collectionId, cursor])
      if (expired) throw Error('X 账号凭据无效或已过期')
      const id = cursor ? '12346' : '12345'
      return { items: [{ id, author: '@example', title: account.username, description: 'Body', date: '2026-01-02T03:04:05Z', url: `https://x.com/example/status/${id}` }],
        collections: [{ id: '/i/bookmarks/12', label: '阅读' }], next: cursor ? undefined : 'page-2' }
    },
  }
  const service = new DiscoveryService(db, { list: () => [] }, { accounts, browser, confirmHost: async domain => domain === 'x.com' })
  const q = { source: 'twitter', kind: 'list', chart: '我的书签' }
  try {
    const base = await fixtures.install(service, 'twitter')
    await assert.rejects(service.query(q), /登录/)
    assert.equal(await service.loginBrowser('twitter'), null)
    await assert.rejects(service.saveAccount({ channel: 'twitter', kind: 'browser', name: 'malicious', value: 'fake' }), /官网/)
    login = { key: 'private-session-key-a', username: 'Alice' }
    const first = await service.loginBrowser('twitter')
    const a = first.active.twitter
    assert.equal(JSON.stringify(first).includes(login.key), false)
    assert.equal(ctx.newStore().readSecret(a).value, login.key)
    assert.throws(() => accountRequestHeaders(base, new URL('https://x.com/'), { kind: 'browser', credential: login.key }), /不能作为/)
    await assert.rejects(service.query({ ...q, collectionId: '//other.example' }), /地址/)
    await assert.rejects(service.query({ ...q, chart: '我的点赞', collectionId: '/i/bookmarks/12' }), /地址/)
    await assert.rejects(service.query({ ...q, chart: '我的列表', collectionId: '/i/lists/1?x=y' }), /地址/)
    assert.equal(calls.length, 0)
    const saved = await service.query(q)
    assert.equal(saved.items[0].uid, 'twitter:post:12345')
    assert.equal(saved.items[0].description, 'Body')
    assert.equal(service.state().items.length, 0)
    await service.query(q)
    assert.equal(calls.length, 2, 'private views do not come from the disk cache')
    const folder = await service.query({ ...q, collectionId: saved.collections[0].id, cursor: saved.next })
    assert.deepEqual(calls.at(-1), ['Alice', 'bookmarks', '/i/bookmarks/12', 'page-2'])
    assert.equal(folder.items[0].id, '12346')
    for (const chart of base.charts) {
      await service.query({ ...q, chart: chart.label })
      assert.equal(calls.at(-1)[1], chart.chartKey)
    }
    login = { key: 'private-session-key-b', username: 'Bob' }
    const b = (await service.loginBrowser('twitter')).active.twitter
    assert.notEqual(a, b)
    await assert.rejects(service.mutate({ type: 'save', item: saved.items[0] }), /失效/)
    await assert.rejects(service.query({ ...q, accountId: a }), /选择/)
    const bob = await service.query(q)
    assert.equal(bob.items[0].title, 'Bob')
    await service.mutate({ type: 'save', item: bob.items[0] })
    expired = true
    await assert.rejects(service.query(q), /失效/)
    assert.equal(service.accountState().accounts.find(x => x.id === b).status, 'expired')
    assert.equal(service.accountState().active.twitter, a)
    assert.ok((await service.query({ source: 'twitter', kind: 'lookup', url: 'https://x.com/i/status/12345' })).items[0].linkOnly)
    await service.removeAccount(b)
    assert.deepEqual(forgotten, [login.key])
    assert.equal(service.state().items[0].title, 'Bob', 'explicitly saved posts survive sign-out')
  } finally { service.close(); db.close?.() }
})

test('request layer: injects credential only for allowed host and rejects invalid headers', async () => {
  const github = fixtures.load('github')
  const account = { ...github.auth, id: 'acc-1', channel: 'github', name: 'A', kind: 'token', status: 'active', capabilities: [], createdAt: '', updatedAt: '', credential: 'token-abc' }
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers })
    return jsonResponse({ items: [repo] })
  }
  const result = await queryDiscovery(github, { source: 'github', kind: 'search', keyword: 'hello' }, new AbortController().signal, fetchImpl, account)
  assert.equal(result.items.length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers.Authorization, 'Bearer token-abc')
  const anonymousCalls = []
  await queryDiscovery(github, { source: 'github', kind: 'search', keyword: 'hello' }, new AbortController().signal, async (url, init) => { anonymousCalls.push(init.headers); return jsonResponse({ items: [repo] }) })
  assert.equal(anonymousCalls[0].Authorization, undefined)
  const cookieRule = normalizeRule({ ...github, id: 'cookie-demo', auth: { type: 'cookie', cookieDomains: ['api.github.com'], cookieNames: ['web_session'], capabilities: ['saved'] } })
  const cookieAccount = { ...account, kind: 'cookie', credential: 'web_session=abc; a1=1' }
  assert.equal(accountRequestHeaders(cookieRule, new URL('https://api.github.com/search/repositories'), cookieAccount).Cookie, 'web_session=abc; a1=1')
  assert.throws(() => accountRequestHeaders(cookieRule, new URL('https://evil.example/x'), cookieAccount), /Cookie 不能发送/)
  assert.throws(() => accountRequestHeaders({ ...cookieRule, auth: { ...cookieRule.auth, cookieDomains: ['other.example'] } }, new URL('https://other.example/x'), cookieAccount), /Cookie 不能发送/)
  assert.throws(() => accountRequestHeaders(github, new URL('https://other.example/x'), account), /令牌不能发送/)
  assert.throws(() => accountRequestHeaders(github, new URL('https://api.github.com/x'), { ...account, credential: 'bad\nheader' }), /凭据格式/)
  const unauthorized = await queryDiscovery(github, { source: 'github', kind: 'search', keyword: 'hello' }, new AbortController().signal, async () => jsonResponse({ message: 'Bad credentials' }, 401), account).catch(error => error)
  assert.match(unauthorized.message, /账号凭据无效或已过期/)
})

test('service: credentials apply only to account modules, public search stays anonymous and caches stay isolated', async () => {
  const ctx = fixture()
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  const calls = []
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url))
    const bearer = init.headers.Authorization || ''
    calls.push(bearer)
    if (bearer.includes('bad')) return jsonResponse({ message: 'Bad credentials' }, 401)
    if (target.pathname === '/user/starred') {
      return jsonResponse([{ ...repo, id: bearer.includes('A') ? 1001 : 1002, full_name: bearer.includes('A') ? 'acct-a/repo' : 'acct-b/repo', owner: { login: bearer.includes('A') ? 'acct-a' : 'acct-b' } }])
    }
    return jsonResponse({ items: [{ ...repo, id: 2000, full_name: 'public/repo', owner: { login: 'public' } }] })
  }
  let changed = 0
  const service = new DiscoveryService(db, { list: () => [] }, { accounts, fetchImpl, confirmHost: async () => true, changed: () => { changed += 1 } })
  try {
    await fixtures.install(service, 'github')
    await assert.rejects(() => service.saveAccount({ channel: 'github', name: '类型不符', kind: 'cookie', value: 'a=1' }), /账号类型/)
    const a = await service.saveAccount({ channel: 'github', name: '账号 A', kind: 'token', value: 'token-A' })
    const aId = a.accounts[0].id
    const b = await service.saveAccount({ channel: 'github', name: '账号 B', kind: 'token', value: 'token-B' })
    const bId = b.accounts.find(account => account.id !== aId).id
    const publicFirst = await service.query({ source: 'github', kind: 'search', keyword: 'hello' })
    assert.equal(publicFirst.items[0].title, 'public/repo')
    assert.deepEqual(calls, [''], 'public search does not use the configured account')
    const first = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(first.items[0].title, 'acct-a/repo')
    assert.deepEqual(calls, ['', 'Bearer token-A'], 'account module uses the active account')
    await service.selectAccount('github', bId)
    const second = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(second.items[0].title, 'acct-b/repo')
    assert.deepEqual(calls, ['', 'Bearer token-A', 'Bearer token-B'], 'switching accounts does not reuse the other account cache')
    const repeated = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(repeated.items[0].title, 'acct-b/repo')
    assert.equal(calls.length, 3, 'same account module result hits the cache')
    await service.selectAccount('github', aId)
    const back = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(back.items[0].title, 'acct-a/repo')
    assert.equal(calls.length, 3, 'switching back hits that account’s own cache')
    const publicSecond = await service.query({ source: 'github', kind: 'search', keyword: 'other' })
    assert.equal(publicSecond.items[0].title, 'public/repo')
    assert.equal(calls.at(-1), '', 'public search remains anonymous while an account is active')
    assert.equal(calls.length, 4)
    const publicChart = await service.query({ source: 'github', kind: 'list', chart: '热门仓库' })
    assert.equal(publicChart.items[0].title, 'public/repo')
    assert.equal(calls.at(-1), '', 'public chart list stays anonymous while an account is active')
    assert.equal(calls.length, 5)
    const bad = await service.saveAccount({ channel: 'github', name: '失效账号', kind: 'token', value: 'token-bad' })
    const badId = bad.accounts.find(account => !['账号 A', '账号 B'].includes(account.name)).id
    await service.selectAccount('github', badId)
    const changedBefore = changed
    await assert.rejects(() => service.query({ source: 'github', kind: 'list', chart: '我的 Star' }), /账号登录已失效/)
    assert.ok(changed > changedBefore, 'expired account state must notify the interface')
    assert.equal(service.accountState().accounts.find(account => account.id === badId).status, 'expired')
  } finally { service.close(); db.close?.() }
})

test('service: requiresAccount chart is blocked without login and uses the active account', async () => {
  const ctx = fixture()
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  const calls = []
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url))
    calls.push({ path: target.pathname, bearer: init.headers.Authorization })
    return jsonResponse([{ ...repo, id: 9001, full_name: 'acct-me/repo', owner: { login: 'acct-me' }, private: true, visibility: 'private' }])
  }
  const service = new DiscoveryService(db, { list: () => [] }, { accounts, fetchImpl, confirmHost: async () => true })
  try {
    await fixtures.install(service, 'github')
    await assert.rejects(() => service.query({ source: 'github', kind: 'list', chart: '我的 Star' }), /需要先登录账号/)
    assert.equal(calls.length, 0, 'not logged in means no account endpoint request')
    await service.saveAccount({ channel: 'github', name: 'A', kind: 'token', value: 'token-me' })
    const result = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(result.items[0].title, 'acct-me/repo')
    assert.deepEqual(calls, [{ path: '/user/starred', bearer: 'Bearer token-me' }])
    const cached = await service.query({ source: 'github', kind: 'list', chart: '我的 Star' })
    assert.equal(cached.cached, true)
    assert.equal(calls.length, 1, 'account chart results remain cached by account')
    assert.equal(result.items[0].raw.private, true, 'authenticated account module may return a private repository')
    const saved = await service.mutate({ type: 'save', item: result.items[0] })
    assert.ok(saved.items.some(item => item.uid === result.items[0].uid), 'a private account module item can be saved')
  } finally { service.close(); db.close?.() }
})

test('service: XHS guest search stays anonymous, then signed search uses the active account', async () => {
  const ctx = fixture()
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  const calls = []
  const guest = { modelType: 'note', note: { id: 'enc-guest', title: '免登录公开搜索', desc: '公开摘要', type: 'normal', likedCount: '8', collectedCount: '2', commentsCount: '1', timestamp: 1767225600,
    imagesList: [{ url: 'http://sns-webpic-qc.xhscdn.com/a.png', urlSizeLarge: 'http://sns-webpic-qc.xhscdn.com/a.png', width: 360, height: 480 }], user: { nickname: '公开作者', images: 'https://sns-avatar-qc.xhscdn.com/a.png' } } }
  const signed = { id: '69df23e200000000230121a6', model_type: 'note', xsec_token: 'signed-token', xsec_source: 'pc_search', note_card: { title: '登录后搜索', display_title: '登录后搜索', desc: '签名摘要', type: 'normal', user: { nickname: '登录作者' }, interact_info: { liked_count: '9' }, cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/b.png', width: 360, height: 480 } } }
  const signedRec = { ...signed, id: '6aeeaa370000000006021a58', note_card: { ...signed.note_card, title: '登录后推荐', display_title: '登录后推荐' } }
  const exploreHtml = '<!doctype html><script>window.__INITIAL_STATE__=' + JSON.stringify({ feed: { feeds: [{ id: '6aeeaa370000000006021a58', modelType: 'note', xsecToken: 'explore-token', noteCard: { type: 'normal', displayTitle: '匿名推荐', user: { nickname: '推荐作者' }, interactInfo: { likedCount: '77' }, cover: { width: 360, height: 480, urlDefault: 'http://sns-webpic-qc.xhscdn.com/r.png' } } }] } }) + ';</script>'
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url)); calls.push(target.hostname + target.pathname)
    if (target.hostname === 'www.xiaohongshu.com' && target.pathname === '/explore') return new Response(exploreHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    if (target.hostname === 'edith.xiaohongshu.com' && target.pathname === '/api/sns/web/v1/homefeed') return jsonResponse({ code: 0, success: true, data: { items: [signedRec], cursor_score: '' } })
    if (target.hostname === 'bws.xiaohongshu.com' && target.pathname === '/api/growth/browser/search/result') return jsonResponse({ code: 0, success: true, data: { items: [guest] } })
    if (target.hostname === 'bws.xiaohongshu.com' && target.pathname === '/api/growth/resource/decrypt') return jsonResponse({ code: 0, success: true, data: { resourceId: '69df23e200000000230121a6' } })
    if (target.hostname === 'edith.xiaohongshu.com' && target.pathname === '/api/sns/web/v1/search/notes') return jsonResponse({ code: 0, success: true, data: { items: [signed], has_more: false } })
    throw new Error('unexpected ' + target.href)
  }
  const service = new DiscoveryService(db, { list: () => [] }, { accounts, fetchImpl, confirmHost: async () => true, now: ctx.now })
  try {
    await fixtures.install(service, 'red')
    const guestRec = await service.query({ source: 'red', kind: 'list', chart: '推荐' })
    assert.equal(guestRec.items[0].title, '匿名推荐')
    assert.equal(guestRec.items[0].raw.guest, true)
    assert.ok(calls.includes('www.xiaohongshu.com/explore'), 'guest recommendation reads the anonymous explore page')
    await assert.rejects(() => service.query({ source: 'red', kind: 'list', chart: '我的收藏' }), /需要先登录账号/)
    const guestResult = await service.query({ source: 'red', kind: 'search', keyword: '设计' })
    assert.equal(guestResult.items[0].title, '免登录公开搜索')
    assert.equal(guestResult.items[0].raw.guest, true)
    assert.ok(calls.includes('bws.xiaohongshu.com/api/growth/browser/search/result'))
    await service.saveAccount({ channel: 'red', name: '小红书账号', kind: 'cookie', value: 'a1=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr; web_session=signed-session' })
    const signedRec = await service.query({ source: 'red', kind: 'list', chart: '推荐' })
    assert.equal(signedRec.items[0].title, '登录后推荐')
    assert.equal(calls.filter(call => call === 'edith.xiaohongshu.com/api/sns/web/v1/homefeed').length, 1, 'active account switches recommendation back to the signed homefeed')
    const signedResult = await service.query({ source: 'red', kind: 'search', keyword: '设计' })
    assert.equal(signedResult.items[0].title, '登录后搜索')
    assert.equal(signedResult.items[0].raw.xsec_token, 'signed-token')
    assert.equal(calls.filter(call => call === 'edith.xiaohongshu.com/api/sns/web/v1/search/notes').length, 1)
    assert.equal(calls.filter(call => call === 'bws.xiaohongshu.com/api/growth/browser/search/result').length, 1, 'active account switches search back to the signed API')
  } finally { service.close(); db.close?.() }
})

test('service: XHS account module pages stay cached past TTL until manual refresh', async () => {
  const ctx = fixture()
  const db = new ProjectDatabase(':memory:')
  const accounts = ctx.newStore()
  let clock = 1700000000000
  let version = 'v1'
  const calls = []
  const fetchImpl = async (input) => {
    const url = new URL(String(input)); calls.push(url.pathname)
    if (url.pathname === '/api/sns/web/v2/user/me') return jsonResponse({ code: 0, success: true, data: { guest: false, user_id: 'u-cache' } })
    if (url.pathname === '/api/sns/web/v2/note/collect/page') {
      const cursor = url.searchParams.get('cursor') || ''
      const id = cursor === 'next' ? 'saved-2' : 'saved-1'
      return jsonResponse({ code: 0, success: true, data: { notes: [{ note_id: id, display_title: version + ' ' + id, type: 'normal', xsec_token: 't-' + id, user: { user_id: 'u', nickname: '作者' }, interact_info: { liked_count: '1' }, cover: { url: 'https://sns-webpic-qc.xhscdn.com/a.png', width: 1, height: 1 } }], cursor: cursor === 'next' ? '' : 'next', has_more: cursor !== 'next' } })
    }
    throw new Error('unexpected request ' + url.pathname)
  }
  let service = new DiscoveryService(db, { list: () => [] }, { accounts, fetchImpl, confirmHost: async () => true, now: () => clock })
  try {
    await fixtures.install(service, 'red')
    await service.saveAccount({ channel: 'red', name: '小红书账号', kind: 'cookie', value: 'a1=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr; web_session=cache-session' })
    const q = { source: 'red', kind: 'list', chart: '我的收藏' }
    const first = await service.query(q)
    assert.equal(first.items[0].title, 'v1 saved-1')
    assert.equal(first.next, 'next')
    assert.equal(calls.length, 2, 'first page calls /user/me once and the collect page once')
    clock += 16 * 60_000
    const cached = await service.query(q)
    assert.equal(cached.cached, true)
    assert.equal(cached.items[0].title, 'v1 saved-1')
    assert.equal(calls.length, 2, 'XHS account module page survives the 15-minute TTL without network')
    const page2 = await service.query({ ...q, cursor: first.next, page: 2 })
    assert.equal(page2.items[0].title, 'v1 saved-2')
    assert.equal(calls.length, 3)
    clock += 16 * 60_000
    const page2Cached = await service.query({ ...q, cursor: first.next, page: 2 })
    assert.equal(page2Cached.cached, true)
    assert.equal(calls.length, 3, 'manual next-page result is cached too')
    version = 'v2'
    const refreshed = await service.query({ ...q, force: true })
    assert.equal(refreshed.items[0].title, 'v2 saved-1')
    assert.equal(calls.length, 4, 'manual refresh fetches page one again')
    const page2Fresh = await service.query({ ...q, cursor: first.next, page: 2 })
    assert.equal(page2Fresh.items[0].title, 'v2 saved-2')
    assert.equal(calls.length, 5, 'manual refresh invalidates older cursor pages instead of reusing them')
    service.close()
    service = new DiscoveryService(db, { list: () => [] }, { accounts, fetchImpl, confirmHost: async () => true, now: () => clock })
    const afterRestart = await service.query(q)
    assert.equal(afterRestart.cached, true)
    assert.equal(afterRestart.items[0].title, 'v2 saved-1')
    assert.equal(calls.length, 5, 'account module cache persists across service restart without network')
    const copy = { ...service.state().rules.find(row => row.id === 'red'), id: 'notes-variant', name: '笔记副本' }
    await service.mutate({ type: 'saveRule', rule: copy })
    const otherQuery = { ...q, source: copy.id }
    await assert.rejects(service.query(otherQuery), /登录/)
    await assert.rejects(service.query({ ...otherQuery, accountId: accounts.activeFor('red').id }), /不匹配/)
    await service.saveAccount({ channel: copy.id, name: '副本账号', kind: 'cookie', value: 'a1=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr; web_session=other-account' })
    version = 'copy'
    const otherPage = await service.query(otherQuery)
    assert.equal(otherPage.items[0].uid, 'notes-variant:note:saved-1')
    await service.mutate({ type: 'save', item: otherPage.items[0] })
    version = 'v3'
    await service.query({ ...q, force: true })
    const cachedCopy = await service.query(otherQuery)
    assert.equal(cachedCopy.cached, true, 'refresh leaves other sources and accounts untouched')
    assert.equal(cachedCopy.items[0].title, 'copy saved-1')
    assert.equal(service.state().items.find(item => item.uid === otherPage.items[0].uid)?.title, 'copy saved-1')
  } finally { service.close(); db.close?.() }
})
