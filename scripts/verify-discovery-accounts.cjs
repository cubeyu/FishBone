'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { DiscoveryAccountStore } = require('../dist/main/discovery/accounts.js')
const { normalizeRule } = require('../dist/shared/discovery-engine.js')
const { discoveryPresets } = require('../dist/shared/discovery-presets.js')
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
  const github = normalizeRule(discoveryPresets().find(rule => rule.id === 'github'))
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

test('request layer: injects credential only for allowed host and rejects invalid headers', async () => {
  const github = discoveryPresets().find(rule => rule.id === 'github')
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
  } finally { service.close(); db.close?.() }
})
