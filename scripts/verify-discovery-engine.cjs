'use strict'
const assert = require('node:assert/strict')
const e = require('../dist/shared/discovery-engine.js')
const p = require('../dist/shared/discovery-presets.js')
const { defaultDiscoveryPage, discoveryPage, discoveryPageFields, cleanDiscoveryPage, discoveryPageRequest } = require('../dist/shared/discovery-page.js')
const f = require('../dist/shared/discovery-filters.js')
const { checkText } = require('../dist/shared/discovery-parser.js')
const { importDiscoveryRule } = require('../dist/shared/discovery-transfer.js')
const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)
const builtins = p.discoveryPresets()
assert.deepEqual(builtins.map(r => r.id), ['apple'])
const sources = [...builtins, ...fixtures.all()]
const play = sources.find(rule => rule.id === 'play')
const legacyPlay = e.normalizeRule({ id: 'play', name: 'Google Play', type: 'app', domain: 'play.google.com',
  request: { method: 'GET', path: '/store/apps/details', query: { id: '{id}' } },
  map: { title: 'title' }, sample: { id: 'org.example.notes', title: 'Example' } })

for (const rule of [...sources, legacyPlay]) {
  const url = p.exampleDiscoveryUrl(rule)
  const trial = p.testDiscoveryRule(rule, url)
  // Play v2 supplies its own list columns and filter layout rather than relying on app defaults.
  if (rule === play) assert.deepEqual(rule.page, { actions: ['configure', 'add'], ...JSON.parse(fixtures.read('play')).rule.page,
    toolbar: ['params', 'charts', 'categories', 'search', 'status', 'refresh', 'filter', 'layout'] })
  else assert.deepEqual(rule.page, defaultDiscoveryPage(rule))
  assert.deepEqual(trial.rule.page, rule.page)
  assert.equal(trial.vars.id, e.matchLink(rule, url).id, rule.id + ' link identity')
  assert.ok(trial.fields.title, rule.id + ' sample title')
}

// Legacy V5-style fields: path + missing apiDomain/linkPatterns migrate to declarative link and request.
const github = sources.find(r => r.id === 'github')
const legacy = JSON.parse(JSON.stringify(github))
delete legacy.page
delete legacy.apiDomain; delete legacy.linkPatterns; delete legacy.recipeVersion; legacy.path = '/{owner}/{repo}'
legacy.request = { method: 'GET', path: '/repos/{owner}/{repo}' }
legacy.interval = '每天'
legacy.charts = legacy.charts.filter(c => !c.requiresAccount).map(c => ({ label: c.label, enabled: c.enabled, mode: c.mode, limit: c.limit, path: c.path, request: c.request, parser: c.parser }))
const migrated = e.normalizeRule(legacy)
assert.deepEqual(migrated.page, github.page)
assert.deepEqual(migrated.linkPatterns, ['/{owner}/{repo}'])
assert.equal(migrated.interval, 'daily')
assert.equal(migrated.request.path, '/repos/{owner}/{repo}')
assert.equal(migrated.charts.length, 2)
assert.throws(() => e.normalizeRule({ ...legacy, id: 'library' }), /标识/)
assert.throws(() => e.normalizeRule({ ...legacy, request: { method: 'GET', path: '/x', headers: { Authorization: 'Bearer literal-secret' } } }), /凭据|凭证|敏感|密钥/)

assert.deepEqual(e.matchLink(github, 'https://github.com/octocat/Hello-World'), { owner: 'octocat', repo: 'Hello-World', id: 'octocat/Hello-World' })
assert.equal(e.matchLink(github, 'https://github.com/octocat/Hello-World/releases'), null)
assert.equal(e.matchLink(github, 'https://github.com.evil.example/octocat/Hello-World'), null)
assert.equal(e.matchLink(github, 'https://user:pass@github.com/octocat/Hello-World'), null)
assert.equal(e.matchLink(github, 'http://github.com/octocat/Hello-World'), null)
const twitter = e.normalizeRule(JSON.stringify(sources.find(r => r.id === 'twitter')))
assert.equal(twitter.type, 'post')
assert.deepEqual(discoveryPage(twitter).toolbar, ['charts', 'search', 'refresh', 'sort', 'layout'])
assert.equal(discoveryPageRequest(twitter, twitter.request), false)
assert.equal(twitter.auth.type, 'browser')
assert.deepEqual(twitter.charts.map(c => c.chartKey), ['bookmarks', 'likes', 'posts', 'replies', 'media', 'mentions', 'for-you', 'following', 'lists'])
assert.ok(twitter.charts.every(c => c.requiresAccount && c.parser.root === 'items'))
assert.throws(() => e.normalizeRule({ ...twitter, auth: { ...twitter.auth, loginUrl: 'https://example.org/login' } }), /登录地址/)
const other = e.normalizeRule({ ...twitter, id: 'other', name: 'Other', domain: 'other.org', apiDomain: 'other.org',
  auth: { type: 'browser', loginUrl: 'https://other.org/sign-in' }, linkPatterns: ['/news/{id}'],
  charts: [{ label: '文章', path: '/news' }, { label: '我的', path: '/{account}/saved', requiresAccount: true }] })
assert.deepEqual(other.charts.map(c => c.path), ['/news', '/{account}/saved'])
assert.equal(other.browser.profile.selector, twitter.browser.profile.selector)
for (const patch of [{ path: '//example.org' }, { path: '/{account}/drafts', requiresAccount: false }, { apiDomain: 'other.org' },
  { path: '/items?redirect=other' }, { browser: { click: 'button' } }, { browser: { tabIndex: 25 } }, { request: { method: 'POST' } }]) {
  assert.throws(() => e.normalizeRule({ ...twitter, charts: [{ ...twitter.charts[0], ...patch }] }))
}
for (const patch of [{ version: 2 }, { script: 'alert(1)' }, { item: 'input' }, { title: '[value]' }, { link: 'a:has(b)' },
  { pagination: 'eval' }, { pageSize: 50000 }, { profile: { selector: 'a', path: '//other/{account}' } }]) {
  assert.throws(() => e.normalizeRule({ ...other, browser: { ...other.browser, ...patch } }))
}
const postId = '1891234567890123456'
for (const host of ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'mobile.x.com']) {
  assert.deepEqual(e.matchLink(twitter, `${host}/A_test/status/${postId}/?s=20&t=abc`), { handle: 'A_test', id: postId })
  assert.equal(e.matchLink(twitter, `https://${host}/i/web/status/${postId}`)?.id, postId)
}
for (const link of ['x.com/demo', 'x.com/i/bookmarks', 'x.com/demo/status/0', 'x.com/demo/status/abc',
  'x.com/not-a-user/status/20', 'x.com/u/status/20/photo/0', 'x.com/u/status/20/video/1/extra',
  'x.com/u/status/20/likes', 'x.com.evil.org/u/status/20', 'https://user@x.com/u/status/20', 'http://twitter.com/u/status/20']) {
  assert.equal(e.matchLink(twitter, link), null, link)
}
const apple = builtins[0]
assert.deepEqual(e.matchLink(apple, 'https://apps.apple.com/jp/app/id6448311069'), { country: 'jp', id: '6448311069' })
assert.deepEqual(e.matchLink(apple, 'https://apps.apple.com/us/app/chatgpt/id6448311069'), { country: 'us', slug: 'chatgpt', id: '6448311069' })
assert.equal(e.matchLink(apple, 'https://apps.apple.com/us/app/chatgpt/id6448311069/extra'), null)
const appleCountry = apple.params?.[0]
assert.equal(appleCountry?.name, 'country')
assert.equal(appleCountry?.type, 'select')
assert.equal(appleCountry?.default, 'us')
assert.equal(appleCountry?.options?.length, 175)
assert.equal(appleCountry?.options?.filter(option => option.pinned).length, 6)
assert.equal(appleCountry?.persist, true)
assert.equal(p.discoveryTestVars(apple).country, 'us')
assert.deepEqual(appleCountry.options.filter(o => o.pinned).map(o => o.value), ['us', 'cn', 'jp', 'kr', 'gb', 'de'])
const jpRule = e.normalizeRule({ ...apple, params: [{ ...appleCountry, default: 'jp' }] })
assert.ok(p.exampleDiscoveryUrl(jpRule).startsWith('https://apps.apple.com/jp/'))
assert.match(p.testDiscoveryRule(jpRule, p.exampleDiscoveryUrl(jpRule)).url, /country=jp$/)
assert.throws(() => e.normalizeRule({ ...apple, params: [{ ...appleCountry, default: 'xx', options: [{ value: 'xx' }] }] }), /地区代码/)
const multi = { name: 'topics', type: 'multi-select', default: ['ui', 'db'], options: [{ value: 'ui' }, { value: 'db' }] }
const withParams = e.normalizeRule({ ...p.newDiscoveryRule(), name: 'Example', params: [multi,
  { name: 'score', type: 'number', default: '-1.25' }, { name: 'edition', type: 'text', default: 'pro' }],
  request: { method: 'GET', path: '/item/{id}', query: { topics: '{topics}', score: '{score}', edition: '{edition}' } } })
assert.deepEqual(p.discoveryParamDefaults(withParams), { topics: ['ui', 'db'], score: '-1.25', edition: 'pro' })
assert.equal(p.discoveryTestVars(withParams).topics, 'ui,db')
assert.deepEqual(e.normalizeRule(JSON.stringify(withParams)).params, withParams.params)
assert.deepEqual(Object.fromEntries(new URL(p.testDiscoveryRule(withParams, p.exampleDiscoveryUrl(withParams)).url).searchParams),
  { topics: 'ui,db', score: '-1.25', edition: 'pro' })
for (const invalid of [{ default: ['other'] }, { default: ['ui', 'ui'] }, { default: 'ui' }, { persist: 'yes' },
  { name: 'page' }, { name: 'id' }, { name: 'apiKey' }, { name: 'constructor' }, { options: [{ value: 'x,y' }] }]) {
  assert.throws(() => e.normalizeRule({ ...withParams, params: [{ ...multi, ...invalid }] }))
}
const parameterRule = e.normalizeRule({ ...github, params: [
  { name: 'lang', label: '语言', type: 'select', default: 'ts', options: [{ value: 'ts', label: 'TypeScript', pinned: true }, { value: 'js', label: 'JavaScript' }] },
  { name: 'perPage', label: '每页数量', type: 'number', default: '20' },
], page: { ...github.page, blocks: [
  { kind: 'filter', filter: { id: 'param:lang', widget: 'param', ref: 'lang' } },
  { kind: 'filter', filter: { id: 'param:perPage', widget: 'param', ref: 'perPage' } },
  ...github.page.blocks,
] } })
assert.deepEqual(p.discoveryParamDefaults(parameterRule), { lang: 'ts', perPage: '20' })
assert.equal(parameterRule.params?.[0].options?.[0].pinned, true)
assert.throws(() => e.normalizeRule({ ...github, params: [{ name: 'lang', label: '语言', type: 'select', default: 'go', options: [{ value: 'ts' }] }] }), /默认值/)
assert.throws(() => e.normalizeRule({ ...github, params: [{ name: 'lang', label: '语言', type: 'text' }, { name: 'lang', label: '重复', type: 'text' }] }), /标识/)
assert.throws(() => e.normalizeRule({ ...github, params: [{ name: 'lang', label: '语言', type: 'select', options: [] }] }), /选项/)
assert.deepEqual(apple.charts.map(c => e.buildRequestPlan(c.apiDomain || apple.apiDomain, c.request, { country: 'us', limit: 100, id: '6448311069', offset: 0 }).url), [
  'https://rss.marketingtools.apple.com/api/v2/us/apps/top-free/100/apps.json',
  'https://rss.marketingtools.apple.com/api/v2/us/apps/top-paid/100/apps.json',
  'https://itunes.apple.com/us/rss/topgrossingapplications/limit=100/json',
])
assert.equal(e.buildRequestPlan(apple.apiDomain, apple.searchRequest, { keyword: 'chatgpt', country: 'us' }).url, 'https://itunes.apple.com/search?term=chatgpt&country=us&media=software&entity=software&limit=25')
const appleFeedOut = e.parseResponse(apple.charts[0].parser, apple.charts[0].parser.sample).output[0]
assert.equal(appleFeedOut.id, '6448311069')
assert.equal(appleFeedOut.title, 'ChatGPT')
assert.equal(appleFeedOut.category, 'Productivity')
const appleLegacyOut = e.parseResponse(apple.charts[2].parser, apple.charts[2].parser.sample).output[0]
assert.equal(appleLegacyOut.id, '6448311069')
assert.equal(appleLegacyOut.title, 'ChatGPT')
assert.equal(appleLegacyOut.category, 'Productivity')
assert.equal(apple.tabs[3].apiDomain, 'apps.apple.com')
assert.equal(apple.tabs[3].request.path, '/api/apps/v1/catalog/{country}/apps/{id}/reviews')
assert.equal(e.buildRequestPlan(apple.tabs[3].apiDomain, apple.tabs[3].request, { country: 'us', id: '6448311069', offset: 0, sort: 'recent' }).url, 'https://apps.apple.com/api/apps/v1/catalog/us/apps/6448311069/reviews?platform=web&limit=20&offset=0&sort=recent')
assert.equal(e.buildRequestPlan(apple.tabs[4].apiDomain, apple.tabs[4].request, { country: 'us', id: '6448311069' }).url, 'https://apps.apple.com/api/apps/v1/catalog/us/apps/6448311069?platform=iphone&extend=versionHistory')
assert.equal(e.parseResponse(apple.tabs[3].parser, apple.tabs[3].parser.sample).output[0].content, 'Great experience')
assert.equal(e.parseResponse(apple.tabs[4].parser, apple.tabs[4].parser.sample).output[0].version, '1.0')
const red = sources.find(r => r.id === 'red')
assert.equal(e.matchLink(red, 'https://www.xiaohongshu.com/discovery/item/67fca12045').id, '67fca12045')
assert.equal(red.recipeVersion, 4)
assert.equal(red.apiDomain, 'edith.xiaohongshu.com')
assert.equal(red.auth.type, 'cookie')
assert.notEqual(red.auth.required, true, 'ordinary search/list browsing no longer requires an account')
assert.deepEqual(red.auth.cookieNames, ['a1', 'web_session'])
assert.equal(red.searchRequest.method, 'POST')
assert.equal(red.searchRequest.path, '/api/sns/web/v1/search/notes')
assert.equal(red.searchRequest.body.note_type, '{noteType}')
assert.deepEqual(red.params.map(param => param.name), ['noteType', 'sort'], 'type filter appears before sort in the toolbar')
assert.deepEqual(red.params[0].options.map(option => option.value), ['0', '1', '2'])
assert.equal(red.params[0].default, '0')
assert.equal(red.request.path, '/api/sns/web/v1/feed')
assert.equal(red.charts[0].label, '推荐')
assert.equal(red.charts[0].request.path, '/api/sns/web/v1/homefeed')
assert.equal('requiresAccount' in red.charts[0], false, 'anonymous recommendation feed is guest-capable')
assert.equal(red.parser.root, 'data.items')
assert.deepEqual(red.tabs.map(tab => tab.label), ['内容', '评论', '作者'])
assert.equal(red.tabs[0].kind, 'article')
assert.equal(red.page.detailLayout, 'tabs')
assert.equal(cleanDiscoveryPage({ ...red.page, detailLayout: 'stack' }, red).detailLayout, 'stack')
assert.throws(() => cleanDiscoveryPage({ ...red.page, detailLayout: 'grid' }, red), /详情布局/)
const redParserOut = e.parseResponse(red.parser, red.parser.sample).output
assert.equal(redParserOut.length, 1)
assert.equal(redParserOut[0].category, '图文')
assert.equal(redParserOut[0].author, '示例作者')
assert.equal(redParserOut[0].collected, '348')
assert.equal(redParserOut[0].iconUrl, 'http://sns-webpic-qc.xhscdn.com/sample/cover.webp')
assert.equal(redParserOut[0].authorAvatar, 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp')
const articleOut = e.parseResponse(red.tabs[0].parser, red.tabs[0].parser.sample).output
assert.deepEqual(red.charts.map(chart => chart.label), ['推荐', '我的收藏', '我的点赞', '我的专辑'])
assert.deepEqual(red.categories.map(category => category.label), ['穿搭', '美食', '彩妆', '影视', '职场', '情感', '家居', '游戏', '旅行', '健身', '视频'])
assert.ok(red.categories.every(category => category.chart === '推荐' && category.param === 'channel' && category.value.startsWith('homefeed.')), 'official explore channels are channel categories on the recommendation chart')
assert.equal(red.categories.find(category => category.label === '视频').value, 'homefeed.video_v3')
const savedChart = red.charts.find(chart => chart.label === '我的收藏')
assert.equal(savedChart.requiresAccount, true)
assert.equal(savedChart.limit, 5000)
assert.equal('autoLoadAll' in savedChart, false, 'XHS account modules do not auto-load')
assert.equal(savedChart.request.method, 'GET')
assert.equal(savedChart.request.path, '/api/sns/web/v2/note/collect/page')
assert.equal(savedChart.request.pagination.kind, 'cursor')
assert.equal(savedChart.request.pagination.size, 10)
assert.equal(savedChart.request.pagination.nextPath, 'data.cursor')
assert.equal(discoveryPageRequest(red, savedChart.request), true, 'saved chart is eligible in the signed source page')
assert.equal(red.charts.find(chart => chart.label === '我的点赞').request.path, '/api/sns/web/v1/note/like/page')
const savedOut = e.parseResponse(savedChart.parser, savedChart.parser.sample).output
assert.equal(savedOut.length, 1)
assert.equal(savedOut[0].id, '67fca12045')
assert.equal(savedOut[0].title, '我的收藏示例')
assert.equal(savedOut[0].category, '图文')
assert.equal(savedOut[0].author, '示例作者')
assert.equal(savedOut[0].collected, '348')
const albumChart = red.charts.find(chart => chart.label === '我的专辑')
assert.equal(albumChart.requiresAccount, true)
assert.equal(albumChart.request.path, '/api/sns/web/v1/board/user')
assert.equal(albumChart.request.pagination.kind, 'page')
assert.equal(discoveryPageRequest(red, albumChart.request), true, 'album chart is eligible in the signed source page')
const albumOut = e.parseResponse(albumChart.parser, albumChart.parser.sample).output
assert.equal(albumOut.length, 1)
assert.equal(albumOut[0].title, '我的专辑示例')
assert.equal(albumOut[0].metric, 12)
assert.equal(albumOut[0].albumId, '66687da8000000001703e630')
assert.equal(articleOut.length, 1)
assert.equal(articleOut[0].title, '示例视频笔记')
assert.equal(articleOut[0].content, '示例正文：把零散的灵感整理成可检索的素材库。')
assert.equal(articleOut[0].author, '示例作者')
assert.equal(articleOut[0].authorAvatar, 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp')
assert.equal(articleOut[0].date, '2026-01-01 00:00')
assert.equal(articleOut[0].location, '上海')
assert.deepEqual(articleOut[0].tags.map(tag => tag.name), ['设计', '素材库'])
assert.equal(articleOut[0].likes, '1203')
assert.equal(articleOut[0].collects, '348')
assert.equal(articleOut[0].comments, '12')
assert.equal(articleOut[0].shares, '7')
assert.equal(articleOut[0].images.length, 1)
assert.equal(articleOut[0].video, 'http://sns-video-qc.xhscdn.com/sample/video.mp4')
assert.equal(articleOut[0].videoStreams.h264[0].master_url, 'http://sns-video-qc.xhscdn.com/sample/video.mp4')
assert.equal(articleOut[0].poster, 'http://sns-webpic-qc.xhscdn.com/sample/cover.webp')
assert.equal(articleOut[0].duration, 40)
assert.equal(e.normalizeRule(JSON.stringify(red)).recipeVersion, 4)
assert.equal(e.normalizeRule(JSON.stringify(red)).charts.find(chart => chart.label === '我的收藏').limit, 5000)
assert.equal(e.normalizeRule(JSON.stringify(red)).auth.required, undefined)
assert.doesNotThrow(() => checkText('🎙️ VoxCPM：不需要 Token 的 TTS，听起来更像“真人”'), 'natural-language Token titles are not credentials')
assert.throws(() => checkText('Bearer abcdefghijklmnop1234'), /明文凭据/)
assert.throws(() => checkText('token: supersecret'), /明文凭据/)
assert.equal(e.matchLink(red, 'https://www.xiaohongshu.com/explore/67fca12045?xsec_token=abc&xsec_source=pc_search').id, '67fca12045')

const columnKeys = rule => discoveryPage(rule).columns.map(column => column.field)
for (const rule of sources) assert.equal('views' in rule.page, false, 'page model no longer hardcodes online/saved views')
assert.equal('views' in discoveryPage(apple), false)
assert.equal('initial' in discoveryPage(apple), false)
assert.deepEqual(columnKeys(apple), ['rank', 'title', 'category', 'rating', 'price', 'actions'])
assert.equal(apple.page.categories, 'tabs')
const appleGrid = discoveryPage({ ...apple, page: { ...apple.page, layout: 'grid', blocks: [
  { kind: 'utility', tool: 'layout' }, { kind: 'utility', tool: 'status' }, { kind: 'filter', filter: { id: 'view', widget: 'view' } },
] } })
assert.equal(appleGrid.layout, 'grid')
assert.deepEqual(appleGrid.toolbar, ['layout', 'status', 'charts'])
assert.ok(discoveryPage(apple).toolbar.includes('params'))
assert.ok(!discoveryPage({ ...apple, params: [] }).toolbar.includes('params'))
assert.equal('views' in discoveryPage(github), false)
assert.equal(github.page.columns.find(col => col.field === 'metric').labelEn, 'Stars')
assert.ok(!discoveryPage(github).toolbar.includes('params'))
assert.ok(discoveryPage(parameterRule).toolbar.includes('params'))
assert.ok(discoveryPage(parameterRule).toolbar.includes('search'))
assert.equal(discoveryPage(red).layout, 'grid')
assert.deepEqual(columnKeys(red), ['title', 'author', 'metric', 'category', 'actions'])
for (const tool of ['params', 'charts', 'search', 'status', 'refresh', 'filter', 'layout']) assert.ok(discoveryPage(red).toolbar.includes(tool), 'red toolbar includes ' + tool)
assert.ok(discoveryPage(red).toolbar.includes('charts'), 'signed Xiaohongshu charts are eligible online')
assert.ok(discoveryPage(red).toolbar.includes('search'), 'signed Xiaohongshu search is eligible online')
assert.equal(discoveryPage({ ...red, enabled: false }).toolbar.some(tool => ['charts', 'search', 'status', 'refresh'].includes(tool)), false)

assert.deepEqual(p.discoveryParamDefaults(play), { country: 'us', lang: 'en' })
assert.ok(play.params.every(param => param.persist && param.options.every(option => option.label && option.labelEn)))
assert.deepEqual(play.charts.map(chart => chart.chartKey), ['free', 'paid', 'grossing'])
assert.deepEqual(play.tabs.map(tab => tab.kind), ['overview', 'gallery', 'reviews', 'versions'])
assert.ok(play.categories.length <= 60 && play.categories.every(category => category.chart && category.labelEn))
assert.deepEqual(columnKeys(play), ['rank', 'title', 'metric', 'price', 'actions'])
assert.equal(discoveryPageRequest(play, play.request), true)
assert.equal(discoveryPageRequest(legacyPlay, legacyPlay.request), false)

// Unified filter blocks: layout order and visibility are declared, not hardcoded by source id.
{
  const ids = blocks => blocks.filter(block => block.kind === 'filter').map(block => block.filter.id)
  const playBlocks = discoveryPage(play).blocks
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(playBlocks, { context: 'list' })), ['param:country', 'param:lang', 'view', 'category', 'search', 'local'])
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(playBlocks, { context: 'search' })), ['param:country', 'param:lang', 'search', 'local'])
  const guestList = f.resolveDiscoveryBlocks(discoveryPage(red).blocks, { context: 'list', chartKey: 'recommend', chartLabel: '推荐', signedIn: false })
  assert.deepEqual(ids(guestList), ['category', 'search', 'local'], '推荐 lives in the category row; the account chart switcher is hidden on recommendation')
  const guestSearch = f.resolveDiscoveryBlocks(discoveryPage(red).blocks, { context: 'search', chartKey: 'recommend', chartLabel: '推荐', signedIn: false })
  assert.deepEqual(ids(guestSearch), ['param:noteType', 'search', 'local'])
  const signedSearch = f.resolveDiscoveryBlocks(discoveryPage(red).blocks, { context: 'search', chartKey: 'recommend', chartLabel: '推荐', signedIn: true })
  assert.deepEqual(ids(signedSearch), ['param:noteType', 'param:sort', 'search', 'local'])
  const signedList = f.resolveDiscoveryBlocks(discoveryPage(red).blocks, { context: 'list', chartKey: 'recommend', chartLabel: '推荐', signedIn: true })
  assert.deepEqual(ids(signedList), ['category', 'search', 'local'])
  const accountList = f.resolveDiscoveryBlocks(discoveryPage(red).blocks, { context: 'list', chartKey: 'saved', chartLabel: '我的收藏', signedIn: true })
  assert.deepEqual(ids(accountList), ['view', 'category', 'search', 'local'], 'account chart exposes the view switcher again')
  const conditional = [
    { kind: 'filter', filter: { id: 'a', widget: 'search', when: { chartKeys: ['推荐'] } } },
    { kind: 'filter', filter: { id: 'b', widget: 'search', when: { chartKeys: ['其他'] } } },
    { kind: 'filter', filter: { id: 'c', widget: 'search', when: { account: 'signedOut' } } },
    { kind: 'filter', filter: { id: 'd', widget: 'search', when: { capability: 'search' } } },
  ]
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(conditional, { context: 'list', chartKey: '推荐', signedIn: true, capability: 'search' })), ['a', 'd'])
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(conditional, { context: 'list', chartKey: '其他', signedIn: false })), ['b', 'c'])
  const legacyRed = JSON.parse(JSON.stringify(red))
  delete legacyRed.page.blocks
  const migratedRed = e.normalizeRule(legacyRed)
  assert.deepEqual(migratedRed.page.blocks, red.page.blocks, 'legacy red toolbar migrates to conditional blocks')
  assert.equal(migratedRed.page.blocks.find(block => block.filter?.id === 'param:sort').filter.when.account, 'signedIn')
  for (const rule of [apple, github, red]) assert.ok(rule.charts.every(chart => chart.chartKey), rule.id + ' charts have stable keys')
  assert.deepEqual(e.normalizeRule(JSON.stringify(github)).charts.map(chart => chart.chartKey), github.charts.map(chart => chart.chartKey), 'chart keys survive JSON round trip')
  const keyCondition = [{ kind: 'filter', filter: { id: 'stable', widget: 'search', when: { chartKeys: ['recommend'] } } }]
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(keyCondition, { context: 'list', chartKey: 'recommend', chartLabel: '推荐' })), ['stable'])
  const legacyCondition = [{ kind: 'filter', filter: { id: 'legacy', widget: 'search', when: { chartKeys: ['推荐'] } } }]
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(legacyCondition, { context: 'list', chartKey: 'recommend', chartLabel: '推荐' })), ['legacy'], 'legacy label chart condition still resolves')
  assert.deepEqual(ids(f.resolveDiscoveryBlocks(keyCondition, { context: 'list', chartKey: 'saved', chartLabel: '我的收藏' })), [])
  const blockById = (rule, id) => discoveryPage(rule).blocks.find(block => block.kind === 'filter' && block.filter.id === id)
  assert.equal(blockById(github, 'category').filter.control, 'select')
  assert.equal(blockById(github, 'category').filter.zone, 'toolbar')
  assert.equal(blockById(red, 'category').filter.control, 'tabs')
  assert.equal(blockById(red, 'category').filter.zone, 'row')
  assert.equal(blockById(red, 'category').filter.allLabel, '推荐')
  assert.equal(blockById(red, 'view').filter.zone, 'row')
  assert.deepEqual(blockById(red, 'view').filter.when.chartKeys, ['saved', 'liked', 'albums'])
  assert.equal(blockById(apple, 'category').filter.control, 'tabs')
  assert.equal(blockById(apple, 'category').filter.zone, 'row')
  const preserved = f.blocksFromToolbar(red, { toolbar: red.page.toolbar, categories: 'tabs' }, discoveryPage(red).blocks)
  assert.deepEqual(preserved.find(block => block.filter?.id === 'param:sort').filter.when, { context: ['search'], account: 'signedIn' }, 'toolbar rebuild preserves block conditions')
  const appleBlocks = discoveryPage(apple).blocks
  const appleList = f.resolveDiscoveryBlocks(appleBlocks, { context: 'list', signedIn: true })
  const appleSearch = f.resolveDiscoveryBlocks(appleBlocks, { context: 'search', signedIn: true })
  assert.deepEqual(ids(appleList), ['param:country', 'view', 'category', 'search', 'local'])
  assert.deepEqual(ids(appleSearch), ['param:country', 'view', 'search', 'local'])
  assert.deepEqual(f.toolbarFromBlocks(appleSearch), ['params', 'charts', 'search', 'status', 'refresh', 'filter'], 'Apple ranking toolbar follows resolved block order and hides categories during search')
  const reordered = { ...github, page: { ...github.page, blocks: [...github.page.blocks].reverse() } }
  assert.equal(discoveryPage(reordered).blocks[0].kind === 'filter' ? discoveryPage(reordered).blocks[0].filter.id : '', '')
  assert.equal(discoveryPage(reordered).blocks[0].tool, 'layout', 'block array order drives toolbar order')
  assert.throws(() => cleanDiscoveryPage({ ...github.page, blocks: [{ kind: 'filter', filter: { id: 'x', widget: 'search' } }, { kind: 'filter', filter: { id: 'x', widget: 'search' } }] }, github), /筛选器标识不能重复/)
}

// Layout is declarative. A link-only source stays offline; replacing a Xiaohongshu request with a non-XHS endpoint is not online.
{
  const forced = { ...legacyPlay, page: apple.page, charts: github.charts, searchRequest: github.searchRequest }
  assert.ok(!discoveryPage(forced).toolbar.some(tool => ['charts', 'categories', 'refresh', 'status', 'bulk'].includes(tool)))
  assert.equal('views' in discoveryPage(forced), false)
}
{
  const forced = { ...red, page: apple.page, charts: github.charts, searchRequest: github.searchRequest }
  assert.ok(!discoveryPage(forced).toolbar.some(tool => ['charts', 'categories', 'status', 'bulk'].includes(tool)))
  assert.equal('views' in discoveryPage(forced), false)
}
{
  const forced = { ...github, enabled: false, page: apple.page, charts: github.charts, searchRequest: github.searchRequest }
  assert.ok(!discoveryPage(forced).toolbar.some(tool => ['charts', 'categories', 'refresh', 'status', 'bulk'].includes(tool)))
}
const custom = { ...p.newDiscoveryRule(), name: 'Custom' }
assert.deepEqual(custom.page, defaultDiscoveryPage(custom))
const offline = e.normalizeRule({ ...custom, page: undefined, searchRequest: undefined })
assert.equal('views' in discoveryPage(offline), false)
for (const invalid of [{ method: 'POST' }, { auth: 'bearer', credential: 'alias' }, { headers: { Test: 'x' } }, { body: { q: 'x' } }]) {
  assert.equal(discoveryPage({ ...offline, searchRequest: { ...custom.searchRequest, ...invalid } }).toolbar.includes('charts'), false)
}
assert.equal('views' in discoveryPage({ ...github, page: { ...github.page, toolbar: [], blocks: [] } }), false)
const legacyViews = e.normalizeRule({ ...github, page: { ...github.page, views: [{ kind: 'saved', label: '旧收藏' }], initial: 'saved' } })
assert.equal('views' in legacyViews.page, false, 'old view declarations are dropped on save')
assert.equal('initial' in legacyViews.page, false)
assert.deepEqual(discoveryPage(legacyViews).toolbar, discoveryPage(github).toolbar)
const ignoredJunkViews = e.normalizeRule({ ...github, page: { ...github.page, views: [{ kind: 'script' }], initial: 'script' } })
assert.equal('views' in ignoredJunkViews.page, false, 'legacy view values are ignored rather than validated')

// Keep explicitly empty controls, order, names and temporarily inactive parser keys across JSON round trips.
const configured = e.normalizeRule({ ...github, page: {
  actions: [], toolbar: ['search', 'categories', 'charts', 'params'], categories: 'tabs', layout: 'grid',
  columns: [{ field: 'forks', label: '分叉', labelEn: 'Forks' }, { field: 'title' }, { field: 'rank' }],
} })
assert.deepEqual(e.normalizeRule(JSON.stringify(configured)).page, configured.page)
assert.deepEqual(discoveryPage(configured).actions, [])
assert.deepEqual(discoveryPage(configured).toolbar, ['search', 'categories', 'charts'])
assert.deepEqual(columnKeys(configured), ['forks', 'title', 'rank'])
assert.deepEqual(columnKeys({ ...offline, page: configured.page }), ['title'])
assert.deepEqual(columnKeys({ ...offline, page: configured.page, charts: github.charts }), ['forks', 'title', 'rank'])
assert.ok(discoveryPageFields(apple).includes('releaseDate'))
assert.ok(!discoveryPageFields(apple).includes('content')) // detail-only field
assert.ok(discoveryPageFields({ ...offline, categories: [{ kind: 'list', parser: github.parser }] }).includes('forks'))
assert.deepEqual(e.normalizeRule({ ...github, page: { toolbar: [] } }).page.toolbar, [])
for (const page of [
  { actions: ['add', 'add'] }, { toolbar: ['fetch'] },
  { columns: [] }, { columns: [{ field: 'title' }, { field: 'constructor' }] }, { layout: 'html' },
  { columns: [{ field: 'title', label: 'x'.repeat(25) }] }, { columns: [{ field: 'title', script: 'noop' }] },
  { columns: [{ field: 'title' }, { field: 'raw.title' }] },
]) assert.throws(() => e.normalizeRule({ ...github, page }))


// Account-required modules: configurable in the rule and only valid with an account declaration.
const starred = github.charts.find(c => c.label === '我的 Star')
const ownRepos = github.charts.find(c => c.label === '我的项目')
assert.equal(starred.requiresAccount, true)
assert.equal(starred.request.path, '/user/starred')
assert.equal(starred.parser.root, '$')
assert.equal(ownRepos.requiresAccount, true)
assert.equal(ownRepos.request.path, '/user/repos')
const configuredAccountChart = e.normalizeRule({ ...github, categories: [], charts: [{ ...starred }] })
assert.equal(configuredAccountChart.charts[0].requiresAccount, true)
assert.throws(() => e.normalizeRule({ ...github, categories: [], auth: undefined, charts: [{ ...starred }] }), /需要登录的模块必须配置账号接入/)
assert.throws(() => e.normalizeRule({ ...github, categories: [], charts: [{ ...starred, requiresAccount: 'yes' }] }), /登录要求/)
assert.equal('requiresAccount' in e.normalizeRule({ ...github, categories: [], charts: [{ ...starred, requiresAccount: false }] }).charts[0], false)

const parser = { root: 'items', filter: { path: 'pull_request', op: 'missing', value: '' }, dedupeKey: 'number', fields: [
  { key: 'id', path: 'number', type: 'number', required: true, fallback: '' },
  { key: 'title', path: 'title', type: 'string', required: true, fallback: '' },
  { key: 'alt', path: 'missing', type: 'string', required: false, fallback: '默认标题', fallbackPaths: ['alt'] },
  { key: 'b64', path: 'b64', type: 'string', required: false, fallback: '', transform: 'base64' },
  { key: 'compact', path: 'n', type: 'string', required: false, fallback: '', transform: 'compact' },
  { key: 'date', path: 't', type: 'string', required: false, fallback: '', transform: 'date', argument: 'YYYY-MM-DD' },
  { key: 'state', path: 'state', type: 'string', required: false, fallback: '', transform: 'enum', argument: 'open=开启,closed=关闭' },
  { key: 'tags', path: 'labels', type: 'string', required: false, fallback: '', transform: 'join', argument: 'name' },
  { key: 'tpl', path: 'title', type: 'string', required: false, fallback: '', transform: 'template', argument: '{title} / {state}' },
] }
const rows = [
  { number: 1, title: 'First', alt: '备用标题', b64: Buffer.from('你好，世界').toString('base64'), n: 12345, t: '2025-01-02T03:04:05Z', state: 'open', labels: [{ name: 'bug' }, { name: 'docs' }] },
  { number: 2, title: 'PR hidden', pull_request: {} },
  { number: 1, title: 'Duplicate' },
  { number: 3, title: 'Third', state: 'closed' },
]
const out = e.parseResponse(parser, { items: rows })
assert.equal(out.total, 4)
assert.equal(out.filtered, 1)
assert.equal(out.duplicates, 1)
assert.equal(out.output.length, 2)
assert.deepEqual(out.sourceIndexes, [0, 3])
assert.equal(out.output[0].alt, '备用标题')
assert.equal(out.output[0].b64, '你好，世界')
assert.equal(out.output[0].compact, '12.3K')
assert.equal(out.output[0].date, '2025-01-02')
assert.equal(out.output[0].state, '开启')
assert.equal(out.output[0].tags, 'bug、docs')
assert.equal(out.output[0].tpl, 'First / open')
assert.equal(out.output[1].alt, '默认标题')
assert.equal(out.output[1].state, '关闭')
assert.equal(e.parseResponse(parser, { items: [] }).output.length, 0)
assert.throws(() => e.parseResponse({ root: 'missing', fields: parser.fields }, { items: [] }), /数据根路径/)
assert.equal(e.readMapped({ a: { b: [{ c: 7 }] } }, 'a.b[0].c'), 7)

const req = e.cleanRequest({ method: 'POST', path: '/repos/{owner}/{repo}/issues', query: { q: '{keyword}', page: '{page}' }, headers: { 'X-Demo': 'yes' }, body: { body: '{keyword}', page: '{page}' }, auth: 'bearer', credential: 'demo-alias', pagination: { kind: 'page', pageKey: 'page', sizeKey: 'per_page', size: 20 } })
const plan = e.buildRequestPlan('api.example.org', req, { owner: 'octocat', repo: 'Hello-World', keyword: 'hello world', page: 2 })
assert.equal(plan.method, 'POST')
assert.equal(plan.url, 'https://api.example.org/repos/octocat/Hello-World/issues?q=hello+world&page=2&per_page=20')
assert.equal(plan.headers['X-Demo'], 'yes')
assert.equal(plan.headers.Authorization, 'Bearer {credential}')
assert.deepEqual(plan.body, { body: 'hello world', page: 2 })
assert.throws(() => e.cleanRequest({ method: 'GET', path: '/x', headers: { Authorization: 'Bearer actual-secret' } }), /敏感|凭据/)
assert.throws(() => e.cleanRequest({ method: 'POST', path: '/x', headers: { Cookie: 'sid=actual' } }), /禁止|Cookie/)
const encoded = e.buildRequestPlan('api.example.org', e.cleanRequest({ method: 'GET', path: '/x', query: { page: 'https://evil.example/' } }), {})
assert.equal(new URL(encoded.url).origin, 'https://api.example.org')
assert.ok(encoded.url.includes('https%3A%2F%2Fevil.example'))
const alwaysOn = e.normalizeRule({ ...github, charts: github.charts.map(c => ({ ...c, enabled: false })), categories: github.categories.map(c => ({ ...c, enabled: false })), tabs: github.tabs.map(t => ({ ...t, enabled: false })) })
assert.ok([...alwaysOn.charts, ...alwaysOn.categories, ...alwaysOn.tabs].every(block => block.enabled), 'all added blocks should always be enabled after removing switches')

console.log('PASS discovery engine: page declarations and capabilities, presets, migration, links, transforms, filters, dedupe, request plans and credential guards')
