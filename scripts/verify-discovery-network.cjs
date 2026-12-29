'use strict'

// Exercise the current TypeScript without compiling to dist or contacting any site.
const assert = require('node:assert/strict')
const dns = require('node:dns')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const https = require('node:https')
const { Readable } = require('node:stream')
const test = require('node:test')
const ts = require('typescript')
const previous = require.extensions['.ts']
require.extensions['.ts'] = (module, filename) => {
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions }).outputText, filename)
}
const { discoveryRequestHost, filterCategory, queryDiscovery } = require('../src/main/discovery/network.ts')
const { checkXhsRequest, verifyXhsLogin, xhsImageUrl, xhsShareUrl } = require('../src/main/discovery/xiaohongshu.ts')
const { xhsRequestAllowed } = require('../src/shared/discovery-xhs-requests.ts')
const { discoveryPresets, newDiscoveryRule } = require('../src/shared/discovery-presets.ts')
const { normalizeRule } = require('../src/shared/discovery-engine.ts')
const { importDiscoveryRule } = require('../src/shared/discovery-transfer.ts')
const { AppleStoreClient } = require('../src/main/appstore/apple-client.ts')
if (previous) require.extensions['.ts'] = previous
else delete require.extensions['.ts']

const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const apple = normalizeRule(discoveryPresets().find(r => r.id === 'apple'))
const { github, red, twitter } = Object.fromEntries(fixtures.all().map(r => [r.id, r]))
const sample = { id: 451, full_name: 'Octo/demo', owner: { login: 'Octo' }, language: 'Swift',
  stargazers_count: 120, forks_count: 4, description: '中文', html_url: 'javascript:invalid', extra: true }
const origin = 'https://api.github.com'
const lookup = { kind: 'lookup', url: 'https://github.com/Octo/demo' }
const list = { kind: 'list', chart: '热门仓库', category: 'Swift' }
const search = { kind: 'search', keyword: 'deploy & test' }
const request = (rule, q, fetchImpl, signal = new AbortController().signal) =>
  queryDiscovery(rule, { source: rule.id, ...q }, signal, fetchImpl)
const reply = (data, headers) => async () => Response.json(data, { headers })
const gh = (q, data, headers) => request(github, q, reply(data, headers))
const repo = async () => (await gh(lookup, sample)).items[0]

test('anonymous GET, canonical repository identity, source fields and URL lookup', async () => {
  assert.equal(discoveryRequestHost(github, { source: 'github', ...lookup }), 'api.github.com')
  const result = await request(github, lookup, async (url, options) => {
    assert.equal(url, origin + '/repos/Octo/demo')
    assert.equal(options.method, 'GET')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Accept-Encoding', 'User-Agent'])
    return Response.json(sample)
  })
  const [item] = result.items
  assert.equal(item.uid, 'github:repo:451')
  assert.equal(item.url, lookup.url)
  assert.equal(item.title, sample.full_name)
  assert.equal(item.author, sample.owner.login)
  assert.equal(item.metric, '120')
  assert.equal(item.raw.id, sample.id)
  assert.equal(item.raw.html_url, lookup.url)
  assert.equal(item.raw.extra, undefined)
  assert.equal(item.extra.find(x => x.key === 'forks').value, '4')
  for (const patch of [{ id: 0 }, { private: true }, { visibility: 'internal' }, { owner: {} },
    { full_name: 'Octo/other' }, { forks_count: -1 }]) await assert.rejects(gh(lookup, { ...sample, ...patch }))
})

test('chart, language and keyword are encoded; duplicates keep the source ID', async () => {
  const result = await request(github, list, async input => {
    const url = new URL(input)
    assert.equal(url.origin + url.pathname, origin + '/search/repositories')
    assert.deepEqual(Object.fromEntries(url.searchParams), { q: 'stars:>10000 language:Swift', sort: 'stars', order: 'desc', page: '1', per_page: '12' })
    url.searchParams.set('page', '2')
    return Response.json({ items: [sample, sample, { ...sample, id: 472, full_name: 'Octo/next' }] }, { headers: { link: `<${url}>; rel="next"` } })
  })
  assert.deepEqual(result.items.map(item => item.uid), ['github:repo:451', 'github:repo:472'])
  assert.equal(result.filtered, 1)
  assert.equal(result.next, '2')
  await request(github, { ...search, cursor: result.next }, async input => {
    assert.deepEqual(Object.fromEntries(new URL(input).searchParams), { q: search.keyword, page: '2', per_page: '12' })
    return Response.json({ items: [] })
  })
  const base = origin + '/search/repositories?page='
  for (const url of ['https://elsewhere.example/?page=2', base + '2&q=other', base + '3', base + '2&page=2', base + '2#fragment']) {
    assert.equal((await gh(list, { items: [] }, { link: `<${url}>; rel=next` })).next, undefined)
  }
})

test('detail tabs decode README, map releases, drop PRs and accept same-repo numeric links', async () => {
  const item = await repo()
  const tab = { kind: 'tab', item, tab: 'README' }
  const content = '# 中文 README'
  const docs = await gh(tab, { encoding: 'base64', content: Buffer.from(content).toString('base64') })
  assert.deepEqual(docs.rows, [{ description: content }])
  const releases = await gh({ ...tab, tab: '版本发布' }, [{ tag_name: 'v1', body: 'fix' }])
  assert.deepEqual(releases.rows, [{ version: 'v1', notes: 'fix' }])
  const issues = { ...tab, tab: 'Issues' }
  const result = await gh(issues, [{ pull_request: {}, title: 'PR' }, { title: 'Fix', id: 67, number: 12, comments: 0 }],
    { link: `<${origin}/repositories/451/issues?page=2>; rel=next` })
  assert.deepEqual(result.rows, [{ title: 'Fix', id: '12', category: 'Issue', count: 0 }])
  assert.equal(result.filtered, 1)
  assert.equal(result.next, '2')
  assert.equal((await gh(issues, [], { link: `<${origin}/repositories/452/issues?page=2>; rel=next` })).next, undefined)
  await request(github, { ...issues, cursor: result.next }, async input => {
    const url = new URL(input)
    assert.equal(url.pathname, '/repos/Octo/demo/issues')
    assert.equal(url.searchParams.get('state'), 'all')
    assert.equal(url.searchParams.get('page'), '2')
    return Response.json([])
  })
})

test('GitHub account modules require login, allow own repositories and keep anonymous limits', async () => {
  const account = { id: 'acc-1', channel: 'github', name: 'A', kind: 'token', status: 'active', capabilities: ['profile', 'saved', 'owned'], createdAt: '', updatedAt: '', credential: 'token-abc' }
  const mods = github.charts.filter(c => c.requiresAccount).map(c => c.label)
  assert.deepEqual(mods, ['我的 Star', '我的项目'])
  assert.equal(github.charts.find(c => c.label === '我的 Star').requiresAccount, true)
  const starQuery = { source: 'github', kind: 'list', chart: '我的 Star' }
  await assert.rejects(queryDiscovery(github, starQuery, new AbortController().signal, async () => { throw new Error('must not fetch') }), /仅允许当前 GitHub 公开仓库或已登录账号/)
  assert.throws(() => discoveryRequestHost(github, starQuery), /仅允许/)
  assert.equal(discoveryRequestHost(github, starQuery, true), 'api.github.com')

  const own = { ...sample, id: 452, full_name: 'Octo/private', private: true, visibility: 'private' }
  const calls = []
  const fetchOwn = async (url, init) => {
    const target = new URL(url)
    calls.push({ url: target, headers: init.headers })
    return Response.json(target.pathname === '/user/repos' ? [own, sample] : [sample, own])
  }
  const stars = await queryDiscovery(github, starQuery, new AbortController().signal, fetchOwn, account)
  assert.equal(calls.at(-1).url.pathname, '/user/starred')
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer token-abc')
  assert.deepEqual(stars.items.map(i => i.title), ['Octo/demo', 'Octo/private'])
  assert.deepEqual(stars.items.map(i => i.uid), ['github:repo:451', 'github:repo:452'])
  assert.equal(stars.items[1].raw.private, true, 'authenticated starred list may include a private repository')

  const repos = await queryDiscovery(github, { source: 'github', kind: 'list', chart: '我的项目' }, new AbortController().signal, fetchOwn, account)
  assert.equal(calls.at(-1).url.pathname, '/user/repos')
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer token-abc')
  assert.equal(calls.at(-1).url.searchParams.get('visibility'), 'all')
  assert.equal(repos.items.length, 2)

  const privateSearch = await queryDiscovery(github, { source: 'github', kind: 'search', keyword: 'demo' }, new AbortController().signal, async () => Response.json({ items: [own] }), account)
  assert.equal(privateSearch.items.length, 1, 'authenticated search may include private repositories')
  await assert.rejects(queryDiscovery(github, { source: 'github', kind: 'list', chart: '我的 Star' }, new AbortController().signal, async () => Response.json({ items: [sample] }), { ...account, credential: 'bad\nvalue' }), /凭据格式/)
})

test('input and edited rules cannot redirect calls, change repository or inject credentials', async () => {
  let calls = 0
  const denied = (q, rule = github) => assert.rejects(request(rule, q, async () => { calls++; return Response.json(sample) }))
  for (const cursor of ['https://other.example', '2&secret=x', '-1', '1.5', '010', '1001']) await denied({ ...list, cursor })
  for (const patch of [{ source: 'other' }, { url: 'https://github.com/a/b/issues' }, { url: 'https://github.com.example/a/b' }]) await denied({ ...lookup, ...patch })
  for (const apiDomain of ['localhost', 'github.com', 'api.github.com.example', 'api.github.com:443', 'api.github.com@other.example']) await denied(lookup, { ...github, apiDomain })
  for (const patch of [{ path: '/user' }, { path: '/repos/Octo/other' }, { query: { access_token: '{credential}' } },
    { method: 'POST' }, { headers: { Authorization: 'Bearer {credential}' } }, { query: { page: 1 } }]) {
    await denied(lookup, { ...github, request: { ...github.request, ...patch } })
  }
  const item = await repo()
  const tab = { kind: 'tab', tab: 'Issues', item }
  for (const patch of [{ id: '1' }, { title: 'Octo/other' }, { uid: 'github:repo:3' }, { url: 'https://github.com/Octo/other' },
    { raw: { ...item.raw, full_name: 'Octo/other' } }, { raw: { ...item.raw, id: 72 } }]) await denied({ ...tab, item: { ...item, ...patch } })
  const changed = structuredClone(github)
  const issues = changed.tabs.find(t => t.kind === 'issues')
  issues.path = issues.request.path = '/repos/Octo/other/issues'
  await denied(tab, changed)
  assert.equal(calls, 0)
})

const custom = normalizeRule({ ...newDiscoveryRule(), name: 'Articles', apiDomain: 'api.example.org' })
const article = { kind: 'lookup', url: 'https://example.org/item/alpha?tracking=drop' }

test('link-only sites do not need consent or network, and never substitute sample responses', async () => {
  let calls = 0
  const disabled = { ...custom, request: { method: 'POST', path: '/posts', auth: 'bearer', credential: 'test' } }
  const legacyPlay = normalizeRule({ id: 'play', name: 'Google Play', type: 'app', domain: 'play.google.com',
    request: { method: 'GET', path: '/store/apps/details', query: { id: '{id}' } },
    map: { title: 'title' }, sample: { id: 'org.example.notes', title: 'Example' } })
  assert.equal(legacyPlay.provider, undefined)
  for (const [rule, url, id] of [[disabled, article.url, 'alpha'], [legacyPlay, 'https://play.google.com/store/apps/details?id=org.sample.app&hl=en', 'org.sample.app']]) {
    const q = { kind: 'lookup', url, source: rule.id }
    assert.equal(discoveryRequestHost(rule, q), null)
    const { items: [item] } = await request(rule, q, async () => { calls++ })
    assert.equal(item.uid, `${rule.id}:${rule.type}:${id}`)
    assert.equal(item.linkOnly, true)
    assert.equal(item.title, id)
    assert.equal(item.raw, undefined)
    assert.doesNotMatch(item.url, /tracking|xsec_token|hl=/)
  }
  await assert.rejects(request(legacyPlay, search, async () => { calls++ }))
  assert.equal(calls, 0)
})

test('X links use the post ID across domains, share parameters and media views without going online', async () => {
  const id = '1891234567890123456'
  let calls = 0
  for (const [url, handle] of [
    [`https://twitter.com/Dev_1/status/${id}/photo/2?s=20&t=private`, 'Dev_1'],
    [`https://mobile.x.com/Dev_1/status/${id}/video/1#fragment`, 'Dev_1'],
    [`https://x.com/i/status/${id}`, 'i'],
    [`https://twitter.com/i/web/status/${id}?ref_src=share`, 'i/web'],
  ]) {
    const q = { source: twitter.id, kind: 'lookup', url }
    assert.equal(discoveryRequestHost(twitter, q), null)
    const { items: [item] } = await request(twitter, q, async () => { calls++ })
    assert.equal(item.uid, `twitter:post:${id}`)
    assert.equal(item.url, `https://x.com/${handle}/status/${id}`)
    assert.equal(item.author, handle === 'Dev_1' ? '@Dev_1' : '')
    assert.ok(item.title.includes(id))
    assert.equal(item.linkOnly, true)
    assert.equal(item.raw, undefined)
  }
  await assert.rejects(request(twitter, search, async () => { calls++ }))
  assert.equal(calls, 0)
})

const xhsAccount = { id: 'xhs-1', channel: 'red', name: '小红书账号', kind: 'cookie', status: 'active', capabilities: ['search', 'feed'],
  createdAt: '', updatedAt: '', credential: 'a1=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr; web_session=session-1; webBuild=6.57.6' }
function xhsNote() {
  return { id: '67fca12045', model_type: 'note', xsec_token: 'tok123==', xsec_source: 'pc_search', note_card: {
    type: 'normal', title: '如何搭建自己的设计素材库', display_title: '如何搭建自己的设计素材库', desc: '把零散的灵感变成可以随时查找的参考。',
    user: { nickname: '示例作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interact_info: { liked_count: '1.2万', collected_count: '348', comment_count: '12' },
    cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/2026/cover.webp', url_pre: 'http://sns-webpic-qc.xhscdn.com/2026/cover-pre.webp' },
  } }
}
const xhsQuery = (q, fetchImpl, account = xhsAccount) => queryDiscovery(red, { source: 'red', ...q }, new AbortController().signal, fetchImpl, account)

test('renamed Xiaohongshu rules keep JSON paths, channel selection, search sessions and detail identity', async () => {
  const rule = normalizeRule({ ...red, id: 'notes-reader', name: '笔记浏览', linkPatterns: ['/discovery/item/{id}'], albumPath: '/albums/{id}' })
  const account = { ...xhsAccount, channel: rule.id, credential: xhsAccount.credential.replace('session-1', 'session-reader') }
  const calls = []
  const fetchImpl = async (input, init) => {
    const url = new URL(input)
    const body = init.body && JSON.parse(init.body)
    calls.push({ url, init, body })
    const data = url.pathname.endsWith('/user/me') ? { user_id: 'reader' }
      : url.pathname.endsWith('/board/user') ? { boards: [{ id: 'album-7', name: '专辑' }] }
      : { items: [xhsNote()], has_more: true, cursor_score: 'next-cursor' }
    return Response.json({ code: 0, success: true, data })
  }
  const query = (q, who = account) => queryDiscovery(rule, { source: rule.id, ...q }, new AbortController().signal, fetchImpl, who)
  const feed = { kind: 'list', chart: '推荐', category: '穿搭' }
  const first = await query(feed)
  assert.equal(first.items[0].uid, 'notes-reader:note:67fca12045')
  assert.equal(first.items[0].url, 'https://www.xiaohongshu.com/discovery/item/67fca12045?xsec_token=tok123%3D%3D&xsec_source=pc_search')
  assert.equal(calls[0].body.category, 'homefeed.fashion_v3')
  await query({ ...feed, cursor: first.next, page: 2 })
  assert.equal(calls.at(-1).body.cursor_score, 'next-cursor')
  const chart = rule.charts.find(c => c.label === feed.chart)
  chart.request.body.channel_id = '{category}'
  delete chart.request.body.category
  await query(feed)
  assert.equal(calls.at(-1).body.channel_id, 'homefeed.fashion_v3')
  assert.equal(calls.at(-1).body.category, undefined, 'the adapter must not add a second category field')
  const search = { kind: 'search', keyword: '设计' }
  const result = await query(search)
  const session = calls.at(-1).body.search_id
  await query({ ...search, cursor: result.next })
  assert.equal(calls.at(-1).body.search_id, session)
  await query(search, { ...account, id: 'xhs-2' })
  assert.notEqual(calls.at(-1).body.search_id, session, 'search IDs are per account')
  const lookup = await query({ kind: 'lookup', url: result.items[0].url })
  assert.equal(lookup.items[0].src, rule.id)
  const detail = await query({ kind: 'tab', item: lookup.items[0], tab: '内容' })
  assert.equal(detail.rows[0].content, xhsNote().note_card.desc)
  assert.equal(calls.at(-1).body.source_note_id, '67fca12045')
  const albums = await query({ kind: 'list', chart: '我的专辑' })
  assert.equal(albums.items[0].url, 'https://www.xiaohongshu.com/albums/album-7')
  assert.equal(calls.at(-1).url.searchParams.get('user_id'), 'reader')
  assert.ok(calls.every(c => c.url.origin === 'https://edith.xiaohongshu.com' && c.init.headers.Cookie === account.credential))
  await query(search, null)
  assert.equal(calls.at(-1).url.origin, 'https://bws.xiaohongshu.com')
  assert.equal(calls.at(-1).init.headers.Cookie, undefined)
  assert.throws(() => discoveryRequestHost(rule, { source: rule.id, kind: 'tab', item: lookup.items[0], tab: '内容' }), /未登录/)
})

test('Xiaohongshu provider cannot borrow accounts, leak link tokens or bypass the shared read policy', async () => {
  const rule = normalizeRule({ ...red, id: 'notes-reader' })
  const owned = { ...xhsAccount, channel: rule.id }
  let calls = 0
  const run = (source, q, account = owned) => queryDiscovery(source, { source: source.id, ...q }, new AbortController().signal, async () => { calls++ }, account)
  const query = { kind: 'search', keyword: '设计' }
  for (const account of [xhsAccount, { ...owned, status: 'expired' }, { ...owned, kind: 'token' }]) {
    await assert.rejects(run(rule, { kind: 'list', chart: '我的收藏' }, account), /账号/)
  }
  await assert.rejects(run(rule, { ...query, accountId: 'wrong' }), /账号/)
  await assert.rejects(run({ ...rule, guest: undefined }, query, null), /登录/)
  await assert.rejects(run({ ...rule, guest: undefined }, { kind: 'list', chart: '推荐' }, null), /登录/)
  await assert.rejects(run({ ...rule, auth: { ...rule.auth, cookieDomains: ['other.org'] } }, query), /Cookie/)
  await assert.rejects(run({ ...rule, searchRequest: { ...rule.searchRequest, path: '/api/sns/web/v1/homefeed' } }, query), /模块/)
  await assert.rejects(run({ ...rule, apiDomain: 'other.org' }, query), /小红书/)
  await assert.rejects(run({ ...rule, domain: 'other.org' }, query), /小红书/)
  await assert.rejects(run({ ...rule, provider: undefined }, { kind: 'list', chart: '我的收藏' }), /小红书/)
  assert.equal(calls, 0)
  const request = rule.request
  assert.equal(xhsRequestAllowed(request), true)
  assert.equal(xhsRequestAllowed(request, 'lookup'), true)
  assert.equal(xhsRequestAllowed(request, 'tab', 'article'), true)
  assert.equal(xhsRequestAllowed(request, 'tab', 'comments'), false)
  assert.equal(xhsRequestAllowed(request, 'search'), false)
  assert.equal(xhsRequestAllowed({ ...request, method: 'GET' }), false)
  assert.equal(xhsRequestAllowed({ method: 'GET', path: '/api/sns/web/v2/user/me' }), false)
  assert.equal(xhsRequestAllowed(undefined), false)
  const url = new URL('https://edith.xiaohongshu.com' + request.path)
  assert.throws(() => checkXhsRequest(rule, request, url, 'POST', 'tab', 'comments'), /页签/)
  assert.throws(() => checkXhsRequest(rule, request, url, 'GET', 'lookup'), /方法/)
  assert.throws(() => checkXhsRequest(rule, request, new URL('https://edith.xiaohongshu.com:8443' + request.path), 'POST', 'lookup'), /只能访问/)
  assert.throws(() => xhsShareUrl('https://other.org/item', xhsNote()), /站内/)
})

test('Xiaohongshu search signs the POST request, filters non-note cards and carries xsec tokens', async () => {
  const calls = []
  const fetchImpl = async (input, init) => {
    const url = new URL(input); const body = JSON.parse(init.body); calls.push({ url, init, body })
    return Response.json({ code: 0, success: true, data: { items: [xhsNote(), { id: 'hot-1', model_type: 'hot_query' }], has_more: true } })
  }
  const result = await xhsQuery({ kind: 'search', keyword: '设计', params: { sort: 'popularity_descending' } }, fetchImpl)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url.href, 'https://edith.xiaohongshu.com/api/sns/web/v1/search/notes')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].body.keyword, '设计')
  assert.equal(calls[0].body.page, 1)
  assert.equal(calls[0].body.page_size, 20)
  assert.equal(calls[0].body.sort, 'popularity_descending')
  assert.equal(calls[0].body.note_type, '0', 'default search asks for every note type')
  assert.match(calls[0].body.search_id, /^[a-z0-9]{21}$/)
  assert.deepEqual(calls[0].body.image_formats, ['jpg', 'webp', 'avif'])
  assert.equal(calls[0].init.headers['x-s'].startsWith('XYS_'), true)
  assert.equal(calls[0].init.headers['x-rap-param'].startsWith('ByQ'), true)
  for (const name of ['x-s-common', 'x-t', 'x-b3-traceid', 'x-xray-traceid']) assert.ok(calls[0].init.headers[name], name + ' header is present')
  assert.match(calls[0].init.headers.Cookie, /a1=abcdefghijklmnopqrstuvwxyz/)
  assert.match(calls[0].init.headers.Cookie, /web_session=session-1/)
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json;charset=UTF-8')
  assert.equal(Number(calls[0].init.headers['Content-Length']), Buffer.byteLength(calls[0].init.body))
  assert.equal(result.items.length, 1)
  assert.equal(result.filtered, 1)
  assert.equal(result.items[0].title, '如何搭建自己的设计素材库')
  assert.equal(result.items[0].author, '示例作者')
  assert.equal(result.items[0].metric, '1.2万')
  assert.equal(result.items[0].category, '图文')
  assert.equal(result.items[0].iconUrl, 'https://sns-webpic-qc.xhscdn.com/2026/cover.webp', 'XHS cover becomes an HTTPS trusted icon URL')
  assert.equal(result.items[0].authorAvatar, 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png')
  assert.equal(xhsImageUrl('http://sns-webpic-qc.xhscdn.com/a.jpg'), 'https://sns-webpic-qc.xhscdn.com/a.jpg')
  assert.equal(xhsImageUrl('https://evil.example/a.jpg'), '')
  assert.equal(result.items[0].extra.find(x => x.key === 'collected').value, '348')
  assert.match(result.items[0].url, /\/explore\/67fca12045\?xsec_token=tok123%3D%3D&xsec_source=pc_search$/)
  assert.equal(result.next, '2')
  const page2 = await xhsQuery({ kind: 'search', keyword: '设计', params: { sort: 'popularity_descending' }, cursor: result.next }, async (input, init) => {
    calls.push({ url: new URL(input), init, body: JSON.parse(init.body) })
    return Response.json({ code: 0, success: true, data: { items: [], has_more: false } })
  })
  assert.equal(calls[1].body.page, 2)
  assert.equal(calls[1].body.keyword, '设计')
  assert.equal(calls[1].body.search_id, calls[0].body.search_id, 'search_id is reused across pagination')
  assert.equal(page2.next, undefined)
  await xhsQuery({ kind: 'search', keyword: '设计', params: { sort: 'popularity_descending', noteType: '1' } }, async (input, init) => {
    calls.push({ url: new URL(input), init, body: JSON.parse(init.body) })
    return Response.json({ code: 0, success: true, data: { items: [xhsNote()], has_more: false } })
  })
  assert.equal(calls[2].body.note_type, '1', 'signed search carries the selected type filter')
})

test('Xiaohongshu homefeed paginates by cursor and switches refresh_type', async () => {
  const calls = []
  const fake = async (input, init) => {
    const body = JSON.parse(init.body); calls.push({ url: new URL(input), body })
    return Response.json({ code: 0, success: true, data: { items: [xhsNote()], cursor_score: 'next-cursor' } })
  }
  const first = await xhsQuery({ kind: 'list', chart: '推荐' }, fake)
  assert.equal(calls[0].url.pathname, '/api/sns/web/v1/homefeed')
  assert.equal(calls[0].body.cursor_score, '')
  assert.equal(calls[0].body.refresh_type, 1)
  assert.equal(calls[0].body.num, 20)
  assert.equal(calls[0].body.category, 'homefeed_recommend')
  assert.equal(first.items[0].id, '67fca12045')
  assert.equal(first.next, 'next-cursor')
  await xhsQuery({ kind: 'list', chart: '推荐', cursor: first.next, page: 2 }, fake)
  assert.equal(calls[1].body.cursor_score, 'next-cursor')
  assert.equal(calls[1].body.refresh_type, 3)
})

test('Xiaohongshu guest search uses the anonymous browser gateway and decrypts note IDs', async () => {
  const calls = []
  const plainId = i => i.toString(16).padStart(24, '0')
  const encrypted = i => 'ENC-' + i
  const guestNote = i => ({
    modelType: 'note', note: {
      id: encrypted(i), title: '公开搜索：鱼骨裙撑 ' + i, desc: '公开搜索摘要正文', type: i === 3 ? 'video' : 'normal',
      likedCount: '321', collectedCount: '9', commentsCount: '4', sharedCount: '2', timestamp: 1767225600,
      tagList: [{ name: '设计' }],
      imagesList: [{ url: 'http://sns-webpic-qc.xhscdn.com/2026/guest-cover.png', urlSizeLarge: 'http://sns-webpic-qc.xhscdn.com/2026/guest-cover-big.png', width: 360, height: 480 }],
      user: { userid: 'encrypted-user', nickname: '公开作者', images: 'https://sns-avatar-qc.xhscdn.com/2026/guest-avatar.png' },
    },
  })
  const page1 = Array.from({ length: 20 }, (_, i) => i === 2 ? { modelType: 'ads', ads: { adTag: '广告' } } : guestNote(i))
  const searchBodies = []
  const fetchImpl = async (input, init) => {
    const url = new URL(input); const body = JSON.parse(init.body); calls.push({ url, init, body })
    if (url.pathname === '/api/growth/browser/search/result') {
      searchBodies.push(body)
      return Response.json({ code: 0, success: true, data: { items: body.page === 2 ? [page1[0]] : page1 } })
    }
    if (url.pathname === '/api/growth/resource/decrypt') {
      const index = Number(body.resourceId.replace('ENC-', ''))
      return Response.json({ code: 0, success: true, data: { resourceId: plainId(index) } })
    }
    throw new Error('unexpected guest request ' + url.pathname)
  }
  const first = await xhsQuery({ kind: 'search', keyword: '鱼骨' }, fetchImpl, null)
  const searchCall = calls.find(call => call.url.pathname === '/api/growth/browser/search/result')
  assert.equal(searchCall.url.href, 'https://bws.xiaohongshu.com/api/growth/browser/search/result')
  assert.equal(searchCall.init.method, 'POST')
  assert.equal(searchCall.body.keyword, '鱼骨')
  assert.equal(searchCall.body.page, 1)
  assert.equal(searchCall.body.pageSize, 20)
  assert.equal(searchCall.body.pagePos, 0)
  assert.equal(searchCall.body.scene, 'ecology')
  assert.equal(searchCall.body.source, 'ecology')
  assert.equal(searchCall.body.xhsBrowserChannel, 'default')
  assert.equal('sort' in searchCall.body, false, 'hidden sort filter is not forwarded to the anonymous gateway')
  assert.equal(searchCall.body.note_type, '0')
  assert.equal(searchCall.init.headers.Cookie, undefined, 'guest search sends no account cookie')
  assert.equal(searchCall.init.headers['x-s'], undefined, 'guest search does not need a signature')
  assert.match(searchCall.init.headers['User-Agent'], /Chrome\//)
  assert.equal(searchCall.init.headers['Content-Type'], 'application/json;charset=UTF-8')
  assert.equal(searchCall.init.headers.uuid, '000000')
  const decryptCalls = calls.filter(call => call.url.pathname === '/api/growth/resource/decrypt')
  assert.equal(decryptCalls.length, 19, 'every note ID is decrypted once; ads are skipped')
  assert.deepEqual(decryptCalls[0].body, { resourceId: 'ENC-0', resourceType: 1 })
  assert.equal(first.items.length, 19)
  assert.equal(first.filtered, 1, 'ads are filtered out')
  assert.equal(first.next, '2')
  const item = first.items[0]
  assert.equal(item.id, plainId(0))
  assert.equal(item.uid, 'red:note:' + plainId(0))
  assert.equal(item.title, '公开搜索：鱼骨裙撑 0')
  assert.equal(item.author, '公开作者')
  assert.equal(item.metric, '321')
  assert.equal(item.category, '图文')
  assert.equal(item.description, '公开搜索摘要正文')
  assert.equal(item.iconUrl, 'https://sns-webpic-qc.xhscdn.com/2026/guest-cover-big.png')
  assert.equal(item.authorAvatar, 'https://sns-avatar-qc.xhscdn.com/2026/guest-avatar.png')
  assert.equal(item.url, 'https://www.xiaohongshu.com/explore/' + plainId(0))
  assert.equal(item.extra.find(field => field.key === 'collected').value, '9')
  assert.equal(item.extra.find(field => field.key === 'comments').value, '4')
  assert.equal(item.raw.guest, true)
  assert.equal(item.raw.note_card.type, 'normal')
  assert.equal(item.raw.note_card.image_list[0].url_default, 'http://sns-webpic-qc.xhscdn.com/2026/guest-cover-big.png')
  const second = await xhsQuery({ kind: 'search', keyword: '鱼骨', cursor: first.next }, fetchImpl, null)
  assert.equal(searchBodies.length, 2)
  assert.equal(searchBodies[1].page, 2)
  assert.equal(searchBodies[1].pagePos, 20)
  assert.equal(searchBodies[1].searchId, searchBodies[0].searchId, 'searchId is reused across pages')
  assert.equal(second.items.length, 1)
  assert.equal(second.next, undefined)
  const videoOnly = await xhsQuery({ kind: 'search', keyword: '鱼骨', params: { noteType: '1' } }, fetchImpl, null)
  assert.equal(searchBodies.at(-1).note_type, '1')
  assert.deepEqual(videoOnly.items.map(x => x.title), ['公开搜索：鱼骨裙撑 3'], 'guest type 1 keeps video notes only')
  assert.equal(videoOnly.items[0].category, '视频')
  assert.equal(videoOnly.next, '2', 'a filtered page still offers the next page')
  const imageOnly = await xhsQuery({ kind: 'search', keyword: '鱼骨', params: { noteType: '2' } }, fetchImpl, null)
  assert.equal(searchBodies.at(-1).note_type, '2')
  assert.equal(imageOnly.items.length, 18, 'guest type 2 keeps image notes only')
  assert.ok(imageOnly.items.every(x => x.category === '图文'))
  const before = calls.length
  await assert.rejects(xhsQuery({ kind: 'list', chart: '我的收藏' }, fetchImpl, null), /未登录时只能查看小红书匿名推荐或搜索/)
  await assert.rejects(xhsQuery({ kind: 'tab', item, tab: '内容' }, fetchImpl, null), /未登录搜索结果|详情凭证/)
  assert.equal(calls.length, before, 'unsupported guest queries fail before the network')
  await assert.rejects(xhsQuery({ kind: 'search', keyword: '鱼骨' }, async () => Response.json({ code: -1, success: false, msg: '内部错误' }), null), /公开搜索失败：内部错误/)
})

test('Xiaohongshu guest recommendation reads the explore SSR feed without login', async () => {
  const feed = [
    { id: '6aeeaa370000000006021a58', modelType: 'note', xsecToken: 'explore-tok-1', noteCard: { type: 'normal', displayTitle: '探索推荐：设计素材', user: { nickname: '推荐作者', nickName: '推荐作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/rec-avatar.png' }, interactInfo: { likedCount: '123' }, cover: { width: 360, height: 480, urlDefault: 'http://sns-webpic-qc.xhscdn.com/2026/rec-1.png', infoList: [] } } },
    { id: '6aeeaa370000000006021a59', modelType: 'note', xsecToken: 'explore-tok-2', noteCard: { type: 'video', displayTitle: '探索推荐：视频灵感', user: { nickname: '视频作者', nickName: '视频作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/rec-avatar.png' }, interactInfo: { likedCount: '456' }, cover: { width: 360, height: 480, urlDefault: 'http://sns-webpic-qc.xhscdn.com/2026/rec-2.png', infoList: [] } } },
    { id: 'skip-ad', modelType: 'ads', noteCard: null },
  ]
  const state = JSON.stringify({ feed: { feeds: feed }, other: null }).replace('"other":null', '"other":undefined')
  const html = '<!doctype html><script>window.__INITIAL_STATE__=' + state + ';</script>'
  const calls = []
  const fetchImpl = async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
  }
  const result = await xhsQuery({ kind: 'list', chart: '推荐' }, fetchImpl, null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://www.xiaohongshu.com/explore')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.credentials, 'omit')
  assert.equal(result.items.length, 2)
  const [normal, video] = result.items
  assert.equal(normal.id, '6aeeaa370000000006021a58')
  assert.equal(normal.title, '探索推荐：设计素材')
  assert.equal(normal.author, '推荐作者')
  assert.equal(normal.metric, '123')
  assert.equal(normal.category, '图文')
  assert.equal(normal.iconUrl, 'https://sns-webpic-qc.xhscdn.com/2026/rec-1.png')
  assert.match(normal.url, /\/explore\/6aeeaa370000000006021a58\?xsec_token=explore-tok-1&xsec_source=pc_feed$/)
  assert.equal(normal.raw.guest, true)
  assert.equal(normal.raw.xsec_token, 'explore-tok-1')
  assert.equal(normal.raw.note_card.image_list.length, 1)
  assert.equal(video.category, '视频')
  assert.equal(video.title, '探索推荐：视频灵感')
  assert.equal(result.next, '2', 'anonymous explore advertises the next cursor page')
  const channel = await xhsQuery({ kind: 'list', chart: '推荐', category: '穿搭' }, fetchImpl, null)
  assert.equal(calls.at(-1).url, 'https://www.xiaohongshu.com/explore?channel_id=homefeed.fashion_v3')
  assert.equal(channel.items.length, 2, 'channel category reloads the matching anonymous explore feed')
  const imported = normalizeRule({ ...red, id: 'notes-reader' })
  const importedGuest = await request(imported, { kind: 'list', chart: '推荐', category: '穿搭' }, fetchImpl)
  assert.equal(calls.at(-1).url, 'https://www.xiaohongshu.com/explore?channel_id=homefeed.fashion_v3')
  assert.equal(importedGuest.items[0].uid, `notes-reader:note:${normal.id}`)
  assert.equal(importedGuest.next, '2')
  const signedBodies = []
  await xhsQuery({ kind: 'list', chart: '推荐', category: '穿搭' }, async (input, init) => {
    signedBodies.push(JSON.parse(init.body))
    return Response.json({ code: 0, success: true, data: { items: [], cursor_score: '' } })
  })
  assert.equal(signedBodies[0].category, 'homefeed.fashion_v3', 'signed homefeed carries the channel id')
  const before = calls.length
  await assert.rejects(xhsQuery({ kind: 'tab', item: normal, tab: '内容' }, fetchImpl, null), /未登录时只能查看/)
  assert.equal(calls.length, before, 'guest recommendation details still require sign-in')
})

test('Xiaohongshu lookup, article media, and comments use signed per-note requests', async () => {
  const searchCall = await xhsQuery({ kind: 'search', keyword: '设计' }, async () => Response.json({ code: 0, success: true, data: { items: [xhsNote()], has_more: false } }))
  const item = searchCall.items[0]
  const calls = []
  const fake = async (input, init) => {
    const url = new URL(input); const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ url, init, body })
    if (url.pathname === '/api/sns/web/v1/feed') return Response.json({ code: 0, success: true, data: { items: [{ id: '67fca12045', model_type: 'note', note_card: {
      ...xhsNote().note_card, type: 'video', title: '详情标题', desc: '详情正文', ip_location: '上海', time: 1767225600000,
      interact_info: { liked_count: '1.2万', collected_count: '348', comment_count: '12', share_count: '7' },
      tag_list: [{ name: '设计' }, { name: '素材库' }],
      image_list: [{ url_default: 'https://sns-webpic-qc.xhscdn.com/2026/1.webp', width: 1181, height: 1575 }, { url_default: 'https://sns-webpic-qc.xhscdn.com/2026/2.webp', width: 1080, height: 1440 }],
      video: { capa: { duration: 40 }, media: { stream: {
        EF5: [{ stream_type: 3117, format: 'fmp4', master_url: 'https://sns-video-qc.xhscdn.com/stream/sample.m4s', audio_codec: '' }],
        EF4: [{ stream_type: 259, format: 'mp4', master_url: 'https://sns-video-qc.xhscdn.com/stream/sample.mp4', audio_codec: 'aac', audio_channels: 2 }],
      } } },
    } }] } })
    if (url.pathname === '/api/sns/web/v2/comment/page') return Response.json({ code: 0, success: true, data: { comments: [{ id: 'c1', content: '好看', user_info: { nickname: '评论者' }, like_count: '3', create_time: 1767139200 }] } })
    throw new Error('unexpected request ' + url.pathname)
  }
  const lookup = await xhsQuery({ kind: 'lookup', url: item.url }, fake)
  assert.equal(lookup.items.length, 1)
  assert.equal(lookup.items[0].title, '详情标题')
  assert.equal(lookup.items[0].description, '详情正文')
  assert.equal(calls[0].body.source_note_id, '67fca12045')
  assert.equal(calls[0].body.xsec_token, 'tok123==')
  assert.equal(calls[0].body.xsec_source, 'pc_search')
  assert.ok(calls[0].init.headers['x-rap-param'])
  const article = await xhsQuery({ kind: 'tab', item: lookup.items[0], tab: '内容' }, fake)
  assert.equal(article.rows.length, 1)
  const row = article.rows[0]
  assert.equal(row.title, '详情标题')
  assert.equal(row.content, '详情正文')
  assert.equal(row.author, '示例作者')
  assert.equal(row.authorAvatar, 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png')
  assert.equal(row.date, '2026-01-01 00:00')
  assert.equal(row.location, '上海')
  assert.deepEqual(row.tags.map(tag => tag.name), ['设计', '素材库'])
  assert.equal(row.likes, '1.2万')
  assert.equal(row.collects, '348')
  assert.equal(row.comments, '12')
  assert.equal(row.shares, '7')
  assert.equal(row.images.length, 2)
  assert.equal(row.video, undefined, 'realtime EF4/EF5 stream groups are not matched by the legacy h264 path')
  assert.equal(row.videoStreams.EF4[0].master_url, 'https://sns-video-qc.xhscdn.com/stream/sample.mp4')
  assert.equal(row.videoStreams.EF5[0].format, 'fmp4')
  assert.equal(row.poster, 'http://sns-webpic-qc.xhscdn.com/2026/cover.webp')
  assert.equal(row.duration, 40)
  const comments = await xhsQuery({ kind: 'tab', item, tab: '评论' }, fake)
  assert.equal(comments.rows.length, 1)
  assert.equal(comments.rows[0].content, '好看')
  assert.equal(comments.rows[0].author, '评论者')
  const commentCall = calls.at(-1)
  assert.equal(commentCall.init.method, 'GET')
  assert.equal(commentCall.url.searchParams.get('xsec_token'), 'tok123==')
  assert.equal(commentCall.init.headers['x-rap-param'], undefined)
  assert.ok(commentCall.init.headers['x-s'])
})

test('Xiaohongshu account modules read saved notes, likes and albums with the signed-in user id', async () => {
  const account = { ...xhsAccount, id: 'xhs-modules', credential: 'a1=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr; web_session=modules-session; webBuild=6.57.6' }
  const calls = []
  const flatNote = (id, title) => ({ note_id: id, display_title: title, type: 'video', xsec_token: 'saved-token', user: { user_id: 'u-1', nickname: '小红书用户', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/a.png' }, interact_info: { liked_count: '12', collected_count: '3', comment_count: '1', share_count: '2' }, cover: { url: 'http://sns-webpic-qc.xhscdn.com/2026/saved.png', width: 360, height: 480 } })
  const boards = Array.from({ length: 30 }, (_, i) => ({ id: 'board-' + i, name: '专辑 ' + (i + 1), desc: '示例专辑', total: 12 + i, images: ['http://sns-na-i1.xhscdn.com/2026/board.png'], user: { userid: 'u-1', nickname: '小红书用户', images: 'https://sns-avatar-qc.xhscdn.com/2026/a.png' } }))
  const fetchImpl = async (input, init) => {
    const url = new URL(input); calls.push({ url, init })
    if (url.pathname === '/api/sns/web/v2/user/me') return Response.json({ code: 0, success: true, data: { guest: false, user_id: 'u-1', nickname: '小红书用户' } })
    if (url.pathname === '/api/sns/web/v2/note/collect/page') return Response.json({ code: 0, success: true, data: { notes: [flatNote('saved-1', '收藏的笔记')], cursor: 'collect-next', has_more: true } })
    if (url.pathname === '/api/sns/web/v1/note/like/page') return Response.json({ code: 0, success: true, data: { notes: [flatNote('liked-1', '点赞的笔记')], cursor: '', has_more: false } })
    if (url.pathname === '/api/sns/web/v1/board/user') return Response.json({ code: 0, success: true, data: { board_count: 31, boards: url.searchParams.get('page') === '1' ? boards : [{ ...boards[0], id: 'board-last', name: '最后的专辑' }] } })
    throw new Error('unexpected request ' + url.pathname)
  }
  const saved = await xhsQuery({ kind: 'list', chart: '我的收藏' }, fetchImpl, account)
  assert.equal(calls[0].url.pathname, '/api/sns/web/v2/user/me')
  assert.ok(calls[0].init.headers['x-s'])
  const collectCall = calls.find(call => call.url.pathname === '/api/sns/web/v2/note/collect/page')
  assert.equal(collectCall.url.searchParams.get('user_id'), 'u-1')
  assert.equal(collectCall.url.searchParams.get('num'), '10')
  assert.equal(collectCall.url.searchParams.get('cursor'), '')
  assert.equal(collectCall.init.method, 'GET')
  assert.ok(collectCall.init.headers['x-s'])
  assert.equal(saved.items.length, 1)
  assert.equal(saved.items[0].title, '收藏的笔记')
  assert.equal(saved.items[0].category, '视频')
  assert.equal(saved.items[0].metric, '12')
  assert.equal(saved.items[0].iconUrl, 'https://sns-webpic-qc.xhscdn.com/2026/saved.png')
  assert.equal(saved.items[0].authorAvatar, 'https://sns-avatar-qc.xhscdn.com/2026/a.png')
  assert.match(saved.items[0].url, /xsec_token=saved-token/)
  assert.equal(saved.next, 'collect-next')
  const savedPage2 = await xhsQuery({ kind: 'list', chart: '我的收藏', cursor: saved.next, page: 2 }, fetchImpl, account)
  assert.equal(savedPage2.items[0].id, 'saved-1')
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v2/user/me').length, 1, 'self user id is cached across pages')
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v2/note/collect/page').at(-1).url.searchParams.get('cursor'), 'collect-next')
  const liked = await xhsQuery({ kind: 'list', chart: '我的点赞' }, fetchImpl, account)
  assert.equal(liked.items[0].title, '点赞的笔记')
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v1/note/like/page').at(-1).url.searchParams.get('user_id'), 'u-1')
  const albums = await xhsQuery({ kind: 'list', chart: '我的专辑' }, fetchImpl, account)
  assert.equal(albums.items.length, 30)
  assert.equal(albums.items[0].title, '专辑 1')
  assert.equal(albums.items[0].metric, '12')
  assert.equal(albums.items[0].iconUrl, 'https://sns-na-i1.xhscdn.com/2026/board.png')
  assert.equal(albums.items[0].url, 'https://www.xiaohongshu.com/board/board-0')
  assert.equal(albums.items[0].extra.find(field => field.key === 'albumId').value, 'board-0')
  assert.equal(albums.next, '2')
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v1/board/user').at(-1).url.searchParams.get('user_id'), 'u-1')
  const albumsPage2 = await xhsQuery({ kind: 'list', chart: '我的专辑', page: 2, cursor: albums.next }, fetchImpl, account)
  assert.equal(albumsPage2.items[0].title, '最后的专辑')
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v1/board/user').at(-1).url.searchParams.get('page'), '2')
  assert.equal(albumsPage2.next, undefined)
  assert.equal(calls.filter(call => call.url.pathname === '/api/sns/web/v2/user/me').length, 1, 'self user id is resolved once per credential')
})

test('Xiaohongshu login verification requires a non-guest session and returns the nickname', async () => {
  const calls = []
  const verify = await verifyXhsLogin(xhsAccount.credential, async (input, init) => {
    const url = new URL(input); calls.push({ url, init })
    assert.equal(url.pathname, '/api/sns/web/v2/user/me')
    assert.ok(init.headers['x-s'])
    return Response.json({ code: 0, success: true, data: { guest: false, user_id: 'u-1', nickname: '小红书用户' } })
  })
  assert.equal(verify.username, '小红书用户')
  await assert.rejects(verifyXhsLogin(xhsAccount.credential, async () => Response.json({ code: 0, success: true, data: { guest: true } })), /登录尚未完成/)
  await assert.rejects(verifyXhsLogin(xhsAccount.credential, async () => Response.json({ code: -101, success: false })), /账号凭据无效或已过期/)
  assert.equal(calls.length, 1)
})

test('Xiaohongshu enforces account cookies, read-only endpoints and friendly API errors', async () => {
  let calls = 0
  const fetchImpl = async () => { calls++; return Response.json({ code: 0, success: true, data: { items: [] } }) }
  await assert.rejects(xhsQuery({ kind: 'list', chart: '我的收藏' }, fetchImpl, null), /未登录时只能查看小红书匿名推荐或搜索/)
  await assert.rejects(xhsQuery({ kind: 'search', keyword: '设计' }, fetchImpl, { ...xhsAccount, credential: 'web_session=session-1' }), /账号凭据无效或已过期/)
  await assert.rejects(xhsQuery({ kind: 'search', keyword: '设计' }, async () => { calls++; return Response.json({ code: -101, success: false, msg: '无登录信息' }) }), /账号凭据无效或已过期/)
  await assert.rejects(xhsQuery({ kind: 'search', keyword: '设计' }, async () => { calls++; return Response.json({ code: -1, success: false }) }), /请求校验失败/)
  assert.equal(calls, 2, 'cookie validation happens before any network request; API failures are not retried here')
  const badPath = { ...red, searchRequest: { ...red.searchRequest, path: '/api/sns/web/v1/note/like' } }
  const badHost = { ...red, apiDomain: 'evil.example.org' }
  const badHeaders = { ...red, searchRequest: { ...red.searchRequest, headers: { 'X-Test': '1' } } }
  for (const rule of [badPath, badHost, badHeaders]) {
    await assert.rejects(queryDiscovery(rule, { source: 'red', kind: 'search', keyword: '设计' }, new AbortController().signal, fetchImpl, xhsAccount), /小红书|只读接口|请求头/)
  }
  assert.throws(() => discoveryRequestHost(red, { source: 'red', kind: 'lookup', url: 'https://www.xiaohongshu.com/explore/67fca12045' }), /xsec_token/)
  assert.equal(calls, 2)
})

test('custom rules honor the approved host, field mapping and page boundaries', async () => {
  const feed = normalizeRule({ ...custom, charts: [{ label: 'Feed', mode: 'source', enabled: true, limit: 3, apiDomain: 'feed.example.org',
    path: '/feed', request: { method: 'GET', path: '/feed', pagination: { kind: 'page', size: 2, nextPath: 'pages' } },
    parser: { root: 'rows', fields: [{ key: 'id', path: 'code', type: 'string' }, { key: 'title', path: 'name', type: 'string' }],
      filter: { path: 'hidden', op: 'missing' } } }] })
  const query = { source: custom.id, kind: 'list', chart: 'Feed' }
  assert.equal(discoveryRequestHost(feed, query), 'feed.example.org')
  const result = await request(feed, query, async input => {
    assert.equal(input, 'https://feed.example.org/feed?page=1&limit=2')
    return Response.json({ rows: [{ hidden: true }, { name: 'Second', code: '中+文' }], pages: 4 })
  })
  assert.equal(result.items[0].uid, 'custom:article:%E4%B8%AD%2B%E6%96%87')
  assert.equal(result.items[0].raw.name, 'Second')
  assert.equal(result.next, '2')
  const next = await request(feed, { ...query, cursor: result.next }, reply({ rows: [{ code: 'x', name: 'Third' }, { code: 'y', name: 'Fourth' }], pages: 4 }))
  assert.equal(next.next, undefined)
  assert.equal(next.items.length, 1)
  const result2 = await request(custom, article, reply({ data: { id: 'alpha', title: 'Title', author: { name: 'Name' } } }))
  assert.equal(result2.items[0].title, 'Title')
  assert.equal(result2.items[0].author, 'Name')
  assert.equal(result2.items[0].url, 'https://example.org/item/alpha')
  await assert.rejects(request(custom, article, reply({ data: { id: 'beta', title: 'Wrong' } })), /不一致/)
  for (const apiDomain of ['localhost', 'test.local', '192.168.1.1', '127.0.0.1', 'api.github.com', '[::1]', 'api.example.org:8443']) {
    assert.throws(() => discoveryRequestHost({ ...custom, apiDomain }, { ...article, source: custom.id }))
  }
})

test('production HTTPS checks DNS on the connecting socket and fails closed for unsafe or mixed answers', async t => {
  let addresses, resolution, lookups = 0
  t.mock.method(dns, 'lookup', (host, options, done) => {
    assert.equal(host, 'api.example.org.')
    assert.deepEqual(options, { family: 4, all: true })
    lookups++
    done(null, addresses.map(address => ({ address, family: 4 })))
  })
  t.mock.method(https, 'get', (url, options, respond) => {
    assert.equal(url.href, 'https://api.example.org/item/alpha')
    assert.equal(options.agent, false)
    assert.equal(options.family, 4)
    assert.equal(options.rejectUnauthorized, true)
    const req = new EventEmitter()
    options.lookup(url.hostname, {}, (error, pin) => {
      resolution = pin
      if (error) return queueMicrotask(() => req.emit('error', error))
      const content = Buffer.from(JSON.stringify({ data: { id: 'alpha', title: 'One' } }))
      respond(Object.assign(Readable.from([content]), { statusCode: 200, headers: { 'content-type': 'application/json' } }))
    })
    return req
  })
  assert.equal(discoveryRequestHost(custom, { source: custom.id, ...article }), 'api.example.org')
  assert.equal(lookups, 0)
  addresses = ['8.8.8.8', '1.1.1.1']
  assert.equal((await request(custom, article)).items[0].id, 'alpha')
  assert.equal(lookups, 1)
  assert.equal(resolution, addresses[0])
  for (const address of ['127.0.0.1', '0.0.0.0', '10.0.0.1', '172.16.5.7', '192.168.0.2', '100.64.0.1', '169.254.169.254',
    '168.63.129.16', '224.0.0.1', '198.18.0.1', '::1', '::ffff:127.0.0.1']) {
    addresses = ['8.8.8.8', address]
    await assert.rejects(request(custom, article), /公网 IPv4/)
    assert.equal(resolution, '')
  }
})

test('reject redirects, invalid data, oversized streams, HTTP errors, and abort a stalled fetch', async () => {
  for (const [status, message] of [[302, /重定向/], [403, /受限/], [404, /找不到/], [429, /受限/], [422, /页码/], [503, /失败/]]) {
    await assert.rejects(request(github, lookup, async () => new Response('untrusted', { status })), message)
  }
  await assert.rejects(request(github, lookup, async () => new Response('<html>')), /格式/)
  await assert.rejects(gh(lookup, sample, { 'content-length': '2097153' }), /2 MiB/)
  let cancelled = false
  const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1048576)) }, cancel() { cancelled = true } })
  await assert.rejects(request(github, lookup, async () => new Response(stream, { headers: { 'content-type': 'application/json' } })), /2 MiB/)
  assert.equal(cancelled, true)
  let signal
  const controller = new AbortController()
  const pending = request(github, lookup, (_, options) => { signal = options.signal; return new Promise(() => {}) }, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(signal.aborted, true)
  await assert.rejects(request(github, lookup, reply(sample), controller.signal), { name: 'AbortError' })
})

test('category parser matches the mapped item, not a filtered array position', async () => {
  const category = { label: 'Swift only', value: 'swift', parser: { root: 'items', fields: [{ key: 'match', path: 'lang', type: 'string' }] } }
  const rule = normalizeRule({ ...github, categories: [category] })
  const rows = [{ ...sample, id: 89, language: 'Go' }, sample]
  const result = await request(rule, { ...list, category: category.label }, reply({ items: rows }))
  assert.deepEqual(result.items.map(r => r.uid), ['github:repo:451'])
  assert.equal(result.filtered, 1)
})

test('secondary categories belong to their chart only', async () => {
  const category = { label: 'Recent only', value: 'swift', chart: '最近更新', parser: { root: 'items', fields: [{ key: 'match', path: 'lang', type: 'string' }] } }
  const rule = normalizeRule({ ...github, categories: [category] })
  assert.deepEqual(rule.categories.map(c => c.chart), ['最近更新'])
  await assert.rejects(request(rule, { kind: 'list', chart: '热门仓库', category: 'Recent only' }, reply({ items: [sample] })), /站点未配置或已停用该栏目/)
  const result = await request(rule, { kind: 'list', chart: '最近更新', category: 'Recent only' }, reply({ items: [sample] }))
  assert.equal(result.items.length, 1)
  assert.ok(github.categories.every(c => c.chart) && github.categories.length === 12, 'preset categories should be chart-scoped')
})

test('independent list categories use their own request, parser and limit', async () => {
  const parser = { root: 'data.items', fields: [{ key: 'id', path: 'id', type: 'string', required: true }, { key: 'title', path: 'name', type: 'string', required: true }] }
  const chart = { label: '全部', mode: 'source', limit: 10, path: '/list', request: { method: 'GET', path: '/list' }, parser }
  const category = { label: '独立列表', chart: '全部', kind: 'list', limit: 2, request: { method: 'GET', path: '/category-list', query: { lang: 'swift' } }, parser }
  const rule = normalizeRule({ ...custom, charts: [chart], categories: [category] })
  assert.equal(rule.categories[0].kind, 'list')
  let seen = ''
  const result = await request(rule, { kind: 'list', chart: '全部', category: '独立列表' }, async url => {
    seen = url
    return Response.json({ data: { items: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }] } })
  })
  assert.equal(new URL(seen).pathname, '/category-list')
  assert.equal(new URL(seen).searchParams.get('lang'), 'swift')
  assert.equal(result.items.length, 2)
  assert.deepEqual(result.items.map(item => item.id), ['x', 'y'])
})

test('custom detail can use remote fields but cannot expand local metadata or credentials', async () => {
  const { items: [item] } = await request(custom, article, reply({ data: { id: 'alpha', title: 'Visible' } }))
  const local = { tags: ['tag'], note: 'private', groupIds: ['g'], subscribed: true, stats: { count: 1 } }
  Object.assign(item, local)
  Object.assign(item.raw, local)
  const q = { kind: 'tab', item, tab: 'Text' }
  const path = '/detail/{id}'
  const config = variable => normalizeRule({ ...custom, tabs: [{ kind: 'text', field: 'body', label: 'Text', path,
    request: { path, method: 'GET', query: { label: variable } } }] })
  const result = await request(config('{detail.data.title}'), q, async input => {
    assert.equal(input, 'https://api.example.org/detail/alpha?label=Visible')
    return Response.json({ body: 'Body' })
  })
  assert.deepEqual(result.rows, [{ value: 'Body' }])
  let calls = 0
  for (const variable of ['{note}', '{detail.note}', '{detail.tags[0]}', '{detail.groupIds[0]}', '{detail.subscribed}',
    '{detail.stats.count}', 'prefix-{credential}']) {
    await assert.rejects(request(config(variable), q, async () => { calls++ }))
  }
  assert.equal(calls, 0)
})

test('timeout cancels an in-flight stream even when the endpoint stops sending bytes', async t => {
  let expire, signal
  const original = setTimeout
  t.mock.method(global, 'setTimeout', (fn, delay, ...rest) => {
    if (delay !== 12000) return original(fn, delay, ...rest)
    expire = fn
  })
  const pending = request(github, lookup, async (_, options) => {
    signal = options.signal
    const stream = new ReadableStream({ start(c) { signal.addEventListener('abort', () => c.error(new Error('abort'))) } })
    return new Response(stream, { headers: { 'content-type': 'application/json' } })
  })
  await Promise.resolve()
  expire()
  await assert.rejects(pending, /超时/)
  assert.equal(signal.aborted, true)
})

test('generic params drive request templates and validate overrides', async () => {
  const paramGithub = normalizeRule({
    ...structuredClone(github),
    params: [
      { name: 'lang', label: '语言', type: 'select', default: 'TypeScript', options: [{ value: 'TypeScript', label: 'TS' }, { value: 'Rust', label: 'Rust' }] },
      { name: 'minStars', label: '最少星标', type: 'number', default: '100' },
    ],
    searchRequest: { ...github.searchRequest, query: { ...github.searchRequest.query, q: '{keyword} language:{lang} stars:>={minStars}' } },
  })
  const seen = []
  const fake = async input => { seen.push(new URL(input).searchParams.get('q')); return Response.json({ items: [] }) }
  await request(paramGithub, { kind: 'search', keyword: 'deploy' }, fake)
  await request(paramGithub, { kind: 'search', keyword: 'deploy', params: { lang: 'Rust', minStars: '50' } }, fake)
  assert.deepEqual(seen, ['deploy language:TypeScript stars:>=100', 'deploy language:Rust stars:>=50'])
  await assert.rejects(request(paramGithub, { kind: 'search', keyword: 'deploy', params: { lang: 'Go' } }, fake), /选项/)
  await assert.rejects(request(paramGithub, { kind: 'search', keyword: 'deploy', params: { nope: 'x' } }, fake), /未知查询参数/)
  await assert.rejects(request(paramGithub, { kind: 'search', keyword: 'deploy', params: { minStars: 'abc' } }, fake), /数字/)
})

test('custom sources carry params through links, pagination and details', async () => {
  const feed = normalizeRule({ ...custom, linkPatterns: ['/{market}/item/{id}'],
    params: [
      { name: 'market', type: 'select', default: 'gb', options: [{ value: 'gb' }, { value: 'jp' }] },
      { name: 'topics', type: 'multi-select', default: [], options: [{ value: 'UI' }, { value: 'C++' }] },
      { name: 'edition', type: 'text', default: 'all' },
    ],
    request: { method: 'GET', path: '/{market}/item/{id}' },
    charts: [{ label: 'Feed', mode: 'source', limit: 3, path: '/{market}/feed',
      request: { method: 'GET', query: { topics: '{topics}', edition: '{edition}' }, pagination: { kind: 'page', size: 1 } },
      parser: { root: 'rows', fields: [{ key: 'id', path: 'id', type: 'string' }, { key: 'title', path: 'title', type: 'string' }] } }],
    tabs: [{ kind: 'text', field: 'body', label: 'Body', path: '/{market}/item/{id}/body', request: { method: 'GET' } }],
  })
  const params = { market: 'jp', topics: ['C++', 'UI'], edition: 'a & b' }
  const hits = []
  const fake = async input => { hits.push(new URL(input)); return Response.json({ rows: [{ id: 'a', title: 'A' }], body: 'B', data: { id: 'a', title: 'A' } }) }
  const result = await request(feed, { kind: 'list', params }, fake)
  assert.equal(result.items[0].url, 'https://example.org/jp/item/a')
  assert.equal(hits[0].pathname, '/jp/feed')
  assert.deepEqual(Object.fromEntries(hits[0].searchParams), { topics: 'C++,UI', edition: 'a & b', page: '1', limit: '1' })
  await request(feed, { kind: 'list', params, cursor: result.next }, fake)
  assert.equal(hits[1].searchParams.get('page'), '2')
  await request(feed, { kind: 'tab', item: result.items[0], tab: 'Body', params }, fake)
  assert.equal(hits[2].pathname, '/jp/item/a/body')
  await request(feed, { kind: 'lookup', url: result.items[0].url }, fake)
  assert.equal(hits[3].pathname, '/jp/item/a')
  await assert.rejects(request(feed, { kind: 'lookup', url: 'https://example.org/xx/item/a' }, fake), /选项/)
  for (const invalid of [{ topics: ['UI', 'UI'] }, { topics: 'UI' }, { topics: ['missing'] }, { edition: 'x'.repeat(129) }, []]) {
    await assert.rejects(request(feed, { kind: 'list', params: invalid }, fake))
  }
  assert.equal(hits.length, 4)
})

test('renamed App Store rules keep native charts, exact genre filters, search and lookup', async () => {
  const rule = normalizeRule({ ...apple, id: 'store-reader' })
  const urls = []
  const client = new AppleStoreClient({ minIntervalMs: 0, retryDelaysMs: [], fetchImpl: async input => {
    const url = new URL(input)
    urls.push(url)
    if (url.pathname.endsWith('/apps.json')) return Response.json({ feed: { results: [{ id: '1234567', name: 'Name', artistName: 'Studio' }] } })
    return Response.json({ results: [{ trackId: 1234567, trackName: 'Name', artistName: 'Studio', averageUserRating: 4.2 }] })
  } })
  const context = { rule, params: { country: 'jp' } }
  const chart = await client.chart('jp', 'top-free', context)
  assert.equal(chart.entries[0].appleId, '1234567')
  assert.equal((await client.search('demo', 'jp', context))[0].name, 'Name')
  assert.equal((await client.lookup(['1234567'], 'jp', { context, fresh: true }))[0].appleId, '1234567')
  assert.ok(urls.some(url => url.hostname === 'rss.marketingtools.apple.com' && url.pathname.includes('/jp/apps/top-free/')))
  assert.ok(urls.some(url => url.pathname === '/search' && url.searchParams.get('term') === 'demo'))
  assert.ok(urls.some(url => url.pathname === '/lookup' && url.searchParams.get('country') === 'jp'))
  const rows = [{ category: 'Productivity' }, { category: 'Productivity Plus' }]
  assert.deepEqual(filterCategory(rule, rows, rule.request, { field: 'category', value: 'Productivity' }), [rows[0]])
})

test('Apple independent lists, lookup, reviews and version history execute stored requests and field mappings', async () => {
  const calls = []
  const client = new AppleStoreClient({ minIntervalMs: 0, retryDelaysMs: [], fetchImpl: async (input, options) => {
    const url = new URL(input)
    calls.push(url)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    if (url.pathname.endsWith('/reviews')) return Response.json({ data: [{ id: 'r', attributes: { title: 'Review title', review: 'Original' } }] })
    if (url.hostname === 'apps.apple.com') return Response.json({ data: [{ attributes: { platformAttributes: { ios: { versionHistory: [{ externalVersionId: 42, releaseNotes: 'new', other: 'Mapped notes' }] } } } }] })
    return Response.json({ results: [{ trackId: 1234567, trackName: 'Name', artistName: 'Studio', sellerName: 'Mapped title' }] })
  } })
  const rule = normalizeRule(apple)
  rule.params.push({ name: 'language', label: 'Language', type: 'text', default: 'en' })
  rule.categories.push({ label: 'Other', enabled: true, kind: 'list', chart: '免费榜', limit: 1, apiDomain: 'itunes.apple.com',
    request: { method: 'GET', path: '/search', query: { country: '{country}', lang: '{language}', term: 'writing' } }, parser: structuredClone(rule.parser) })
  rule.categories.at(-1).parser.fields.find(f => f.key === 'title').path = 'artistName'
  rule.request.query.lang = '{language}'
  rule.parser.fields.find(f => f.key === 'title').path = 'sellerName'
  const ctx = { rule, params: { country: 'jp', language: 'ja' } }
  const chart = await client.chart('jp', 'top-free', { ...ctx, chart: '免费榜', category: 'Other' })
  assert.equal(chart.entries[0].name, 'Studio')
  assert.equal(calls[0].href, 'https://itunes.apple.com/search?country=jp&lang=ja&term=writing')
  assert.equal((await client.lookup(['1234567'], 'jp', { context: ctx }))[0].name, 'Mapped title')
  assert.equal(calls[1].searchParams.get('lang'), 'ja')
  const reviews = rule.tabs.find(t => t.kind === 'reviews')
  reviews.request.query.lang = '{language}'
  reviews.parser.fields.find(f => f.key === 'content').path = 'attributes.title'
  const reviewPage = await client.reviews('1234567', 'jp', { sort: 'helpful', offset: 20, context: { ...ctx, tab: reviews.label } })
  assert.equal(reviewPage.reviews[0].content, 'Review title')
  assert.equal(calls[2].searchParams.get('sort'), 'helpful')
  assert.equal(calls[2].searchParams.get('offset'), '20')
  assert.equal(calls[2].searchParams.get('lang'), 'ja')
  const versions = rule.tabs.find(t => t.kind === 'versions')
  versions.parser.fields.find(f => f.key === 'notes').path = 'other'
  const history = await client.versions('1234567', 'jp', { ...ctx, tab: versions.label })
  assert.equal(history.versions[0].version, '42')
  assert.equal(history.versions[0].releaseNotes, 'Mapped notes')
  assert.equal(calls.length, 4)
})

test('Apple rules cannot send credentials, POST or access a foreign host and do not fall back to the preset', async () => {
  let calls = 0
  const client = new AppleStoreClient({ retryDelaysMs: [], fetchImpl: async () => { calls++; return Response.json({ results: [] }) } })
  for (const patch of [{ method: 'POST' }, { path: '/elsewhere' }, { auth: 'bearer', credential: 'demo' }, { headers: { 'X-Extra': '1' } }]) {
    await assert.rejects(client.search('demo', 'us', { rule: { ...apple, searchRequest: { ...apple.searchRequest, ...patch } } }))
  }
  await assert.rejects(client.search('demo', 'us', { rule: { ...apple, searchRequest: undefined } }))
  await assert.rejects(client.chart('us', 'top-free', { rule: { ...apple, charts: [{ ...apple.charts[0], apiDomain: 'other.example.org' }] } }))
  assert.equal(calls, 0)
})
